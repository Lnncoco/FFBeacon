import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { doctorDataSchema } from '@ffbeacon/contract';
import type { ProcessResult } from '../src/server/process';
import {
  DOCTOR_TTL_MS,
  type DoctorIo,
  doctorCachePath,
  getDoctor,
  loadCapabilitySnapshot,
  parseEncoders,
  parseFilters,
  parseHwaccels,
} from '../src/server/service/doctor';
import { bearer, cleanupAll, makeHarness, readEnvelope, tempDir } from './support';

afterEach(cleanupAll);

const ENCODERS_TEXT = [
  'Encoders:',
  ' V..... = Video',
  ' A..... = Audio',
  ' V..... libx264              libx264 H.264',
  ' V....D h264_nvenc           NVIDIA NVENC H.264',
  ' A....D aac                  AAC',
].join('\n');

const FILTERS_TEXT = [
  'Filters:',
  ' T.. = Timeline support',
  ' .S. = Slice threading',
  ' .. scale            V->V       Scale the input video size.',
  ' .. setsar           V->V       Set the pixel sample aspect ratio.',
  ' ... fps              V->V       Force constant frame rate.',
  ' .. zscale           V->V       Apply a resize algorithm to the video.',
  ' .. tonemap          V->V       Tone map colors to different colorspace.',
].join('\n');

const HWACCELS_TEXT = ['Hardware acceleration methods:', 'cuda', 'qsv'].join('\n');

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function ok(stdout = ''): ProcessResult {
  return {
    exitCode: 0,
    stdout: bytes(stdout),
    stderrTail: '',
    timedOut: false,
    spawnError: null,
  };
}

interface FakeCalls {
  count: number;
  commands: string[][];
}

function fakeIo(options: {
  now?: () => number;
  mtimeMs?: number;
  failedEncoders?: string[];
  timedOutEncoders?: string[];
  calls?: FakeCalls;
}): DoctorIo {
  const calls = options.calls ?? { count: 0, commands: [] };
  return {
    now: options.now,
    statMtimeMs: () => options.mtimeMs ?? 1000,
    run: async (cmd) => {
      calls.count += 1;
      calls.commands.push(cmd);
      if (cmd.includes('-encoders')) {
        return ok(ENCODERS_TEXT);
      }
      if (cmd.includes('-filters')) {
        return ok(FILTERS_TEXT);
      }
      if (cmd.includes('-hwaccels')) {
        return ok(HWACCELS_TEXT);
      }
      const encoder = cmd[cmd.indexOf('-c:v') + 1] ?? '';
      if (options.timedOutEncoders?.includes(encoder)) {
        return { ...ok(), exitCode: 1, timedOut: true };
      }
      if (options.failedEncoders?.includes(encoder)) {
        return {
          ...ok(),
          exitCode: 1,
          stderrTail: 'No NVENC capable devices found',
        };
      }
      return ok();
    },
  };
}

const ffmpeg = { path: 'C:/ffmpeg/bin/ffmpeg.exe', version: '9.0', ffprobe: 'ffprobe.exe' };

describe('doctor probe and cache', () => {
  test('probes lists and verifies every present encoder with a real frame', async () => {
    const root = tempDir('ffbeacon-doctor-');
    const calls: FakeCalls = { count: 0, commands: [] };
    const now = () => Date.UTC(2026, 10, 28);
    const data = await getDoctor(
      root,
      ffmpeg,
      {},
      fakeIo({ now, failedEncoders: ['h264_nvenc'], calls }),
    );

    expect(doctorDataSchema.safeParse(data).success).toBe(true);
    expect(data.cached).toBe(false);
    expect(data.hwaccels).toEqual(['cuda', 'qsv']);
    expect(data.capability_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(data.verified_at).toBe('2026-11-28T00:00:00.000Z');
    expect(data.expires_at).toBe(new Date(Date.UTC(2026, 10, 28) + DOCTOR_TTL_MS).toISOString());

    const x264 = data.encoders.find((row) => row.name === 'libx264');
    expect(x264).toMatchObject({ present: true, verified: true, error: null });
    const nvenc = data.encoders.find((row) => row.name === 'h264_nvenc');
    expect(nvenc).toMatchObject({
      present: true,
      verified: false,
      error: 'No NVENC capable devices found',
      quality_option: '-cq',
      quality_range: { min: 0, max: 51 },
      containers: ['mp4', 'mkv'],
    });
    const x265 = data.encoders.find((row) => row.name === 'libx265');
    expect(x265).toMatchObject({ present: false, verified: false });
    expect(x265?.error).toContain('not present');
    expect(data.filters).toEqual([
      { name: 'scale', present: true },
      { name: 'setsar', present: true },
      { name: 'fps', present: true },
      { name: 'zscale', present: true },
      { name: 'tonemap', present: true },
    ]);

    // The three list probes plus one trial per present encoder (x264, nvenc).
    expect(calls.commands.filter((cmd) => cmd.includes('-c:v'))).toHaveLength(2);
    expect(calls.commands.some((cmd) => cmd.includes('-hwaccels'))).toBe(true);
  });

  test('a timed-out verification is a report row, not a service error', async () => {
    const root = tempDir('ffbeacon-doctor-');
    const data = await getDoctor(root, ffmpeg, {}, fakeIo({ timedOutEncoders: ['libx264'] }));
    const x264 = data.encoders.find((row) => row.name === 'libx264');
    expect(x264).toMatchObject({ present: true, verified: false });
    expect(x264?.error).toContain('timed out');
  });

  test('a cache write failure still serves the snapshot from memory', async () => {
    const root = tempDir('ffbeacon-doctor-');
    const io: DoctorIo = {
      ...fakeIo({ mtimeMs: 777 }),
      writeFile: () => {
        throw new Error('disk full');
      },
    };
    const data = await getDoctor(root, ffmpeg, {}, io);
    expect(data.capability_digest).toMatch(/^[a-f0-9]{64}$/);

    // The disk copy is absent, but this process keeps the fresh snapshot.
    expect(loadCapabilitySnapshot(root, ffmpeg, fakeIo({ mtimeMs: 777 }))).toMatchObject({
      digest: data.capability_digest,
    });
  });

  test('serves the disk cache until the TTL expires', async () => {
    const root = tempDir('ffbeacon-doctor-');
    let nowMs = Date.UTC(2026, 10, 28);
    const io = fakeIo({ now: () => nowMs });
    const first = await getDoctor(root, ffmpeg, {}, io);

    const cachedFile = JSON.parse(readFileSync(doctorCachePath(root), 'utf8')) as unknown;
    expect(cachedFile).toMatchObject({ key: expect.any(String), data: expect.any(Object) });

    const cached = await getDoctor(root, ffmpeg, {}, io);
    expect(cached.cached).toBe(true);
    expect(cached.capability_digest).toBe(first.capability_digest);

    const snapshot = loadCapabilitySnapshot(root, ffmpeg, io);
    expect(snapshot).toMatchObject({
      digest: first.capability_digest,
      encoders: { libx264: true, h264_nvenc: true },
      filters: { scale: true, setsar: true, fps: true, zscale: true, tonemap: true },
    });

    nowMs += DOCTOR_TTL_MS + 1;
    expect(loadCapabilitySnapshot(root, ffmpeg, io)).toBeNull();
    const refreshed = await getDoctor(root, ffmpeg, {}, io);
    expect(refreshed.cached).toBe(false);
    expect(refreshed.verified_at).not.toBe(first.verified_at);
    expect(loadCapabilitySnapshot(root, ffmpeg, io)).not.toBeNull();
  });

  test('--refresh bypasses a fresh cache and the digest ignores timestamps', async () => {
    const root = tempDir('ffbeacon-doctor-');
    let nowMs = Date.UTC(2026, 10, 28);
    const calls: FakeCalls = { count: 0, commands: [] };
    const io = fakeIo({ now: () => nowMs, calls });
    const first = await getDoctor(root, ffmpeg, {}, io);
    const before = calls.count;

    nowMs += 1000;
    const again = await getDoctor(root, ffmpeg, { refresh: true }, io);
    expect(calls.count).toBeGreaterThan(before);
    expect(again.cached).toBe(false);
    expect(again.capability_digest).toBe(first.capability_digest);
  });

  test('a different ffmpeg mtime or version invalidates the snapshot', async () => {
    const root = tempDir('ffbeacon-doctor-');
    const now = () => Date.UTC(2026, 10, 28);
    await getDoctor(root, ffmpeg, {}, fakeIo({ now, mtimeMs: 111 }));

    expect(loadCapabilitySnapshot(root, ffmpeg, fakeIo({ now, mtimeMs: 111 }))).not.toBeNull();
    expect(loadCapabilitySnapshot(root, ffmpeg, fakeIo({ now, mtimeMs: 222 }))).toBeNull();
    expect(
      loadCapabilitySnapshot(root, { ...ffmpeg, version: '10.0' }, fakeIo({ now, mtimeMs: 111 })),
    ).toBeNull();
  });

  test('a failing ffmpeg list is an AppError, not a fake capability row', async () => {
    const root = tempDir('ffbeacon-doctor-');
    const io: DoctorIo = {
      ...fakeIo({}),
      run: async (cmd) =>
        cmd.includes('-encoders')
          ? { ...ok(), exitCode: 1, stderrTail: 'not an ffmpeg binary' }
          : ok(),
    };
    await expect(getDoctor(root, ffmpeg, {}, io)).rejects.toMatchObject({
      code: 'ffmpeg_unsupported',
    });
    await expect(getDoctor(root, { ...ffmpeg, path: null }, {}, io)).rejects.toMatchObject({
      code: 'ffmpeg_missing',
    });
  });
});

describe('GET /api/doctor', () => {
  test('requires auth, caches and honors refresh', async () => {
    const { app } = makeHarness({
      ffmpeg,
      deps: { doctorIo: fakeIo({}) },
    });

    const denied = await app.request('/api/doctor');
    expect(denied.status).toBe(401);

    const first = await app.request('/api/doctor', { headers: bearer });
    expect(first.status).toBe(200);
    const envelope = await readEnvelope(first);
    expect(envelope.ok).toBe(true);
    const data = doctorDataSchema.parse(envelope.data);
    expect(data.cached).toBe(false);
    expect(data.encoders.find((row) => row.name === 'libx264')?.verified).toBe(true);

    const cached = await app.request('/api/doctor', { headers: bearer });
    expect(doctorDataSchema.parse((await readEnvelope(cached)).data).cached).toBe(true);

    const refreshed = await app.request('/api/doctor?refresh=1', { headers: bearer });
    expect(doctorDataSchema.parse((await readEnvelope(refreshed)).data).cached).toBe(false);
  });
});

describe('doctor output parsers', () => {
  test('parses encoders, filters and hwaccels from ffmpeg listings', () => {
    expect([...parseEncoders(ENCODERS_TEXT)].sort()).toEqual(['aac', 'h264_nvenc', 'libx264']);
    expect(parseEncoders(ENCODERS_TEXT).has('=')).toBe(false);
    expect([...parseFilters(FILTERS_TEXT)].sort()).toEqual([
      'fps',
      'scale',
      'setsar',
      'tonemap',
      'zscale',
    ]);
    expect(parseFilters(FILTERS_TEXT).has('=')).toBe(false);
    expect(parseHwaccels(HWACCELS_TEXT)).toEqual(['cuda', 'qsv']);
    expect(parseHwaccels('Hardware acceleration methods:\n\n')).toEqual([]);
    expect(parseEncoders('Encoders:\n')).toEqual(new Set());
    expect(parseFilters('Filters:\n')).toEqual(new Set());
  });

  test('accepts two- and three-character filter flags', () => {
    // ffmpeg 7+ prints two flag columns; ffmpeg 6 printed three.
    const modern = ['Filters:', ' .. scale  V->V', ' TS overlay  VV->V', ' .. vflip V->V'].join(
      '\n',
    );
    expect([...parseFilters(modern)].sort()).toEqual(['overlay', 'scale', 'vflip']);
    const legacy = ['Filters:', ' ..C setsar  V->V', ' ... fps  V->V'].join('\n');
    expect([...parseFilters(legacy)].sort()).toEqual(['fps', 'setsar']);
  });
});
