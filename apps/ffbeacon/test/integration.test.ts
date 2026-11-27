import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeDataSchema, taskDetailSchema, taskListDataSchema } from '@ffbeacon/contract';
import { bearer, cleanupAll, makeHarness, readEnvelope, tempDir } from './support';

const ffmpegPath = Bun.which('ffmpeg');
const ffprobePath = Bun.which('ffprobe');
const available = ffmpegPath !== null && ffprobePath !== null;

let workDir = '';
let videoPath = '';

afterEach(cleanupAll);
afterAll(() => {
  cleanupAll();
  if (workDir !== '') {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

beforeAll(() => {
  if (!available) {
    return;
  }
  workDir = mkdtempSync(join(tmpdir(), 'ffbeacon-integration-'));
  videoPath = join(workDir, 'sample.mp4');
  const result = Bun.spawnSync({
    cmd: [
      ffmpegPath as string,
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x180:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      videoPath,
    ],
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `ffmpeg could not build the fixture: ${new TextDecoder().decode(result.stderr)}`,
    );
  }
});

describe.skipIf(!available)('end-to-end preview path with real ffmpeg', () => {
  test('probe -> status/show -> fs -> Range -> thumbnail', async () => {
    expect(ffmpegPath).not.toBeNull();
    expect(ffprobePath).not.toBeNull();
    const harness = makeHarness({
      ffmpeg: { path: ffmpegPath, version: '9.0', ffprobe: ffprobePath },
      homeDir: workDir,
    });

    // 1. probe: real ffprobe against a 2 s synthetic clip.
    const probeResponse = await harness.app.request('/api/probe', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: videoPath }),
    });
    expect(probeResponse.status).toBe(200);
    const probe = probeDataSchema.parse((await readEnvelope(probeResponse)).data);
    expect(probe.facts.width).toBe(320);
    expect(probe.facts.height).toBe(180);
    expect(probe.facts.duration_ms).toBeGreaterThan(1900);
    expect(probe.facts.duration_ms).toBeLessThan(2100);
    expect(probe.facts.video_codec).toBe('h264');
    expect(probe.facts.audio).toHaveLength(1);
    expect(probe.facts.size).toBe(statSync(videoPath).size);
    expect(probe.cached).toBe(false);

    const refreshed = probeDataSchema.parse(
      (
        await readEnvelope(
          await harness.app.request('/api/probe', {
            method: 'POST',
            headers: { ...bearer, 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: videoPath, refresh: true }),
          }),
        )
      ).data,
    );
    expect(refreshed.cached).toBe(false);
    expect(refreshed.media_id).toBe(probe.media_id);

    // 2. a task row that references the probed media, then status/show.
    harness.ctx.db.run(
      `INSERT INTO tasks (id, seq, kind, status, group_id, media_id, source_path_snapshot, output_path, created_at)
       VALUES ('t_1', 1, 'trial', 'done', 'g_1', ?, ?, ?, '2026-11-19T00:00:00.000Z')`,
      [probe.media_id, videoPath, join(workDir, 'sample.ffbeacon.mp4')],
    );
    const page = taskListDataSchema.parse(
      (await readEnvelope(await harness.app.request('/api/tasks', { headers: bearer }))).data,
    );
    expect(page.tasks.map((task) => task.id)).toEqual(['t_1']);
    expect(page.tasks[0]?.terminal).toBe(true);
    const detail = taskDetailSchema.parse(
      (await readEnvelope(await harness.app.request('/api/tasks/t_1', { headers: bearer }))).data,
    );
    expect(detail.media?.media_id).toBe(probe.media_id);
    expect(detail.media?.facts.width).toBe(320);

    // 3. the real /api/fs listing sees the source video.
    const listing = await harness.app.request('/api/fs?mode=files', { headers: bearer });
    expect(listing.status).toBe(200);
    const listingBody = (await readEnvelope(listing)).data as {
      entries: Array<{ name: string; kind: string }>;
    };
    expect(listingBody.entries).toContainEqual(expect.objectContaining({ name: 'sample.mp4' }));

    // 4. Range over the real file.
    const ranged = await harness.app.request(`/api/media/${probe.media_id}/file`, {
      headers: { ...bearer, Range: 'bytes=0-3' },
    });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toMatch(/^bytes 0-3\/\d+$/);
    expect((await ranged.arrayBuffer()).byteLength).toBe(4);

    // 5. a real ffmpeg thumbnail is a JPEG.
    const thumb = await harness.app.request(`/api/media/${probe.media_id}/thumbnail`, {
      headers: bearer,
    });
    expect(thumb.status).toBe(200);
    expect(thumb.headers.get('content-type')).toBe('image/jpeg');
    const bytes = new Uint8Array(await thumb.arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(100);
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1]).toBe(0xd8);

    // 6. info and the HTML shell keep working.
    const info = await harness.app.request('/api/info');
    expect(info.status).toBe(200);
    expect((await readEnvelope(info)).ok).toBe(true);
    const shell = await harness.app.request('/');
    expect(shell.status).toBe(200);
    expect(shell.headers.get('set-cookie')).toContain('ffbeacon_session=');
    expect(await shell.text()).toContain('FFBeacon test');
  }, 60_000);

  test('a truncated file still reports input_incomplete, not a crash', async () => {
    const dir = tempDir('ffbeacon-truncated-');
    const broken = join(dir, 'broken.mp4');
    // Copy only the first 2 KB of a valid file: the moov atom is missing.
    const head = readFileSync(videoPath).subarray(0, 2048);
    writeFileSync(broken, head);

    const harness = makeHarness({
      ffmpeg: { path: ffmpegPath, version: '9.0', ffprobe: ffprobePath },
    });
    const response = await harness.app.request('/api/probe', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: broken }),
    });
    expect(response.status).toBe(400);
    const error = (await readEnvelope(response)).error;
    expect(error?.code).toBe('input_incomplete');
  }, 30_000);
});
