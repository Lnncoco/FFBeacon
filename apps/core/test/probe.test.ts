import type { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { openDatabase } from '../src/server/db';
import { AppError } from '../src/server/errors';
import { type ProbeFileStat, type ProbeIo, probeMedia } from '../src/server/service/probe';
import { cleanupAll, tempDir } from './support';

afterEach(cleanupAll);

function factsJson(overrides: Record<string, unknown> = {}): unknown {
  return {
    streams: [
      {
        index: 0,
        codec_type: 'video',
        codec_name: 'h264',
        width: 1920,
        height: 1080,
        pix_fmt: 'yuv420p',
        sample_aspect_ratio: '1:1',
        display_aspect_ratio: '16:9',
        r_frame_rate: '30/1',
        avg_frame_rate: '30/1',
        ...overrides,
      },
      {
        index: 1,
        codec_type: 'audio',
        codec_name: 'aac',
        channels: 2,
        sample_rate: '48000',
        tags: { language: 'eng' },
      },
    ],
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '2.0',
      size: '250000',
      bit_rate: '1000000',
    },
  };
}

interface FakeIo {
  io: ProbeIo;
  calls: { stat: number; hash: number; probe: number };
  statValue: ProbeFileStat | null;
  hashValue: string;
  probeJson: unknown;
  probeFailure: { exitCode: number; stderrTail: string } | null;
}

function fakeIo(): FakeIo {
  const state: FakeIo = {
    calls: { stat: 0, hash: 0, probe: 0 },
    statValue: { size: 1000, mtimeMs: 100, isFile: true, realPath: 'C:/v/a.mp4' },
    hashValue: 'v2:hash-1',
    probeJson: factsJson(),
    probeFailure: null,
    io: {
      statFile() {
        state.calls.stat += 1;
        return state.statValue;
      },
      async hashFile() {
        state.calls.hash += 1;
        return state.hashValue;
      },
      async runProbe() {
        state.calls.probe += 1;
        if (state.probeFailure) {
          return {
            ok: false,
            exitCode: state.probeFailure.exitCode,
            json: null,
            stderrTail: state.probeFailure.stderrTail,
            timedOut: false,
          };
        }
        return {
          ok: true,
          exitCode: 0,
          json: state.probeJson,
          stderrTail: '',
          timedOut: false,
        };
      },
      now: () => Date.UTC(2026, 10, 19, 12, 0, 0),
    },
  };
  return state;
}

function setup(): { db: Database; dir: string; source: string; fake: FakeIo } {
  const dir = tempDir('ffbeacon-probe-');
  const db = openDatabase(join(dir, 'test.db'));
  return { db, dir, source: join(dir, 'a.mp4'), fake: fakeIo() };
}

function mediaCount(db: Database): number {
  return db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM media').get()?.n ?? 0;
}

function expectError(error: unknown, code: AppError['code']): AppError {
  expect(error).toBeInstanceOf(AppError);
  const appError = error as AppError;
  expect(appError.code).toBe(code);
  return appError;
}

describe('probeMedia', () => {
  test('a first probe stores facts, hashes once and returns cached:false', async () => {
    const { db, source, fake } = setup();
    const data = await probeMedia(
      db,
      { path: source, refresh: false },
      { ffprobePath: 'ffprobe.exe' },
      fake.io,
    );

    expect(data.cached).toBe(false);
    expect(data.media_id.startsWith('m_')).toBe(true);
    expect(data.facts.width).toBe(1920);
    expect(data.facts.duration_ms).toBe(2000);
    expect(data.facts.audio).toHaveLength(1);
    expect(fake.calls.hash).toBe(1);
    expect(fake.calls.probe).toBe(1);
    expect(mediaCount(db)).toBe(1);

    const row = db
      .query<{ path: string; fingerprint_sha256: string; size: number; seq: number }, []>(
        'SELECT path, fingerprint_sha256, size, seq FROM media',
      )
      .get();
    expect(row?.path).toBe(source);
    expect(row?.fingerprint_sha256).toBe('v2:hash-1');
    expect(row?.size).toBe(1000);
    expect(row?.seq).toBe(1);
  });

  test('the same path+size+mtime is served from cache with the same media_id', async () => {
    const { db, source, fake } = setup();
    const first = await probeMedia(
      db,
      { path: source, refresh: false },
      { ffprobePath: 'ffprobe.exe' },
      fake.io,
    );
    const second = await probeMedia(
      db,
      { path: source, refresh: false },
      { ffprobePath: 'ffprobe.exe' },
      fake.io,
    );

    expect(second.cached).toBe(true);
    expect(second.media_id).toBe(first.media_id);
    expect(second.facts).toEqual(first.facts);
    expect(fake.calls.probe).toBe(1);
    expect(fake.calls.hash).toBe(1);
    expect(mediaCount(db)).toBe(1);
  });

  test('a legacy full-file fingerprint is upgraded in place', async () => {
    const { db, source, fake } = setup();
    fake.hashValue = 'legacy-full-file-hash';
    const first = await probeMedia(
      db,
      { path: source, refresh: false },
      { ffprobePath: 'ffprobe.exe' },
      fake.io,
    );

    fake.hashValue = 'v2:sampled-hash';
    const upgraded = await probeMedia(
      db,
      { path: source, refresh: false },
      { ffprobePath: 'ffprobe.exe' },
      fake.io,
    );

    // Only the digest scheme changes; the facts still describe these bytes, so
    // the fast path re-hashes and skips the second ffprobe.
    expect(upgraded.cached).toBe(true);
    expect(upgraded.media_id).toBe(first.media_id);
    expect(fake.calls.probe).toBe(1);
    expect(mediaCount(db)).toBe(1);
    const fingerprint = db
      .query<{ fingerprint_sha256: string }, []>('SELECT fingerprint_sha256 FROM media')
      .get()?.fingerprint_sha256;
    expect(fingerprint).toBe('v2:sampled-hash');
  });

  test('--refresh re-runs ffprobe, re-hashes and keeps the media_id', async () => {
    const { db, source, fake } = setup();
    const first = await probeMedia(
      db,
      { path: source, refresh: false },
      { ffprobePath: 'ffprobe.exe' },
      fake.io,
    );
    const refreshed = await probeMedia(
      db,
      { path: source, refresh: true },
      { ffprobePath: 'ffprobe.exe' },
      fake.io,
    );

    expect(refreshed.cached).toBe(false);
    expect(refreshed.media_id).toBe(first.media_id);
    expect(fake.calls.probe).toBe(2);
    expect(fake.calls.hash).toBe(2);
    expect(mediaCount(db)).toBe(1);
    const seq = db.query<{ seq: number }, []>('SELECT seq FROM media').get()?.seq;
    expect(seq).toBe(2);
  });

  test('a changed source gets a new media row and leaves the old facts intact', async () => {
    const { db, source, fake } = setup();
    const first = await probeMedia(
      db,
      { path: source, refresh: false },
      { ffprobePath: 'ffprobe.exe' },
      fake.io,
    );

    fake.statValue = { size: 2000, mtimeMs: 200, isFile: true, realPath: 'C:/v/a.mp4' };
    fake.hashValue = 'hash-2';
    fake.probeJson = factsJson({ width: 1280, height: 720 });
    const changed = await probeMedia(
      db,
      { path: source, refresh: false },
      { ffprobePath: 'ffprobe.exe' },
      fake.io,
    );

    expect(changed.cached).toBe(false);
    expect(changed.media_id).not.toBe(first.media_id);
    expect(changed.facts.width).toBe(1280);
    expect(mediaCount(db)).toBe(2);
    const old = db
      .query<{ facts_json: string }, [string]>('SELECT facts_json FROM media WHERE id = ?')
      .get(first.media_id);
    expect(JSON.parse(old?.facts_json ?? '{}').width).toBe(1920);
  });

  test('a source that changes during hashing is media_changed and writes nothing', async () => {
    const { db, source, fake } = setup();
    fake.io.hashFile = async () => {
      fake.statValue = { size: 1001, mtimeMs: 101, isFile: true, realPath: 'C:/v/a.mp4' };
      return 'hash-1';
    };

    await expect(
      probeMedia(db, { path: source, refresh: false }, { ffprobePath: 'ffprobe.exe' }, fake.io),
    ).rejects.toMatchObject({ code: 'media_changed' });
    expect(mediaCount(db)).toBe(0);
  });

  test('a source that vanishes during hashing is source_vanished and writes nothing', async () => {
    const { db, source, fake } = setup();
    fake.io.hashFile = async () => {
      fake.statValue = null;
      return 'hash-1';
    };

    await expect(
      probeMedia(db, { path: source, refresh: false }, { ffprobePath: 'ffprobe.exe' }, fake.io),
    ).rejects.toMatchObject({
      code: 'input_unreadable',
      details: { reason: 'source_vanished' },
    });
    expect(mediaCount(db)).toBe(0);
  });

  test('a relative source path is parameter_invalid instead of using the server cwd', async () => {
    const { db, fake } = setup();
    await expect(
      probeMedia(db, { path: 'rel.mp4', refresh: false }, { ffprobePath: 'ffprobe.exe' }, fake.io),
    ).rejects.toMatchObject({ code: 'parameter_invalid' });
    expect(fake.calls.stat).toBe(0);
  });

  test('a corrupt cache row is re-probed instead of served', async () => {
    const { db, source, fake } = setup();
    await probeMedia(db, { path: source, refresh: false }, { ffprobePath: 'ffprobe.exe' }, fake.io);
    db.run("UPDATE media SET facts_json = '{not json'");

    const data = await probeMedia(
      db,
      { path: source, refresh: false },
      { ffprobePath: 'ffprobe.exe' },
      fake.io,
    );
    expect(data.cached).toBe(false);
    expect(fake.calls.probe).toBe(2);
  });

  test('hash failure is an explicit input_unreadable and writes nothing', async () => {
    const { db, source, fake } = setup();
    fake.io.hashFile = async () => {
      throw new Error('EACCES');
    };

    try {
      await probeMedia(
        db,
        { path: source, refresh: false },
        { ffprobePath: 'ffprobe.exe' },
        fake.io,
      );
      throw new Error('expected probe to fail');
    } catch (error) {
      const appError = expectError(error, 'input_unreadable');
      expect(appError.details.reason).toBe('hash_failed');
    }
    expect(mediaCount(db)).toBe(0);
  });

  test('missing or non-file sources are input_unreadable', async () => {
    const { db, source, fake } = setup();
    fake.statValue = null;
    await expect(
      probeMedia(db, { path: source, refresh: false }, { ffprobePath: 'ffprobe.exe' }, fake.io),
    ).rejects.toMatchObject({ code: 'input_unreadable' });

    fake.statValue = { size: 1, mtimeMs: 1, isFile: false, realPath: source };
    await expect(
      probeMedia(db, { path: source, refresh: false }, { ffprobePath: 'ffprobe.exe' }, fake.io),
    ).rejects.toMatchObject({ code: 'input_unreadable' });
    expect(mediaCount(db)).toBe(0);
  });

  test('an empty path is parameter_invalid', async () => {
    const { db, fake } = setup();
    await expect(
      probeMedia(db, { path: '   ', refresh: false }, { ffprobePath: 'ffprobe.exe' }, fake.io),
    ).rejects.toMatchObject({ code: 'parameter_invalid' });
  });

  test('a missing ffprobe is ffmpeg_missing', async () => {
    const { db, source, fake } = setup();
    await expect(
      probeMedia(db, { path: source, refresh: false }, { ffprobePath: null }, fake.io),
    ).rejects.toMatchObject({ code: 'ffmpeg_missing' });
  });

  test('a missing moov atom maps to input_incomplete', async () => {
    const { db, source, fake } = setup();
    fake.probeFailure = {
      exitCode: 1,
      stderrTail: 'moov atom not found\nC:/v/a.mp4: Invalid data found when processing input',
    };
    try {
      await probeMedia(
        db,
        { path: source, refresh: false },
        { ffprobePath: 'ffprobe.exe' },
        fake.io,
      );
      throw new Error('expected probe to fail');
    } catch (error) {
      const appError = expectError(error, 'input_incomplete');
      expect(appError.details.reason).toBe('moov_missing');
    }
    expect(mediaCount(db)).toBe(0);
  });

  test('other ffprobe failures are input_unreadable with an exit code', async () => {
    const { db, source, fake } = setup();
    fake.probeFailure = { exitCode: 2, stderrTail: 'Invalid data found when processing input' };
    try {
      await probeMedia(
        db,
        { path: source, refresh: false },
        { ffprobePath: 'ffprobe.exe' },
        fake.io,
      );
      throw new Error('expected probe to fail');
    } catch (error) {
      const appError = expectError(error, 'input_unreadable');
      expect(appError.details.exit_code).toBe(2);
    }
  });

  test('unparseable ffprobe JSON is input_unreadable, not a crash', async () => {
    const { db, source, fake } = setup();
    fake.probeJson = { streams: 'nope' };
    await expect(
      probeMedia(db, { path: source, refresh: false }, { ffprobePath: 'ffprobe.exe' }, fake.io),
    ).rejects.toMatchObject({ code: 'input_unreadable' });
  });
});
