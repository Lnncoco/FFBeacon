import { describe, expect, test } from 'bun:test';
import {
  buildSchemaData,
  COMMAND_SPECS,
  configSchema,
  DEFAULT_CONFIG,
  type DoctorData,
  deriveTaskState,
  doctorDataSchema,
  ENVELOPE_SCHEMA_VERSION,
  envelopeSchema,
  errorEnvelope,
  formatTaskBuild,
  fsDataSchema,
  genericEnvelopeSchema,
  getCommandSpec,
  infoDataSchema,
  isTerminalTaskStatus,
  makeError,
  mediaFactsSchema,
  nextActionForTaskStatus,
  okEnvelope,
  PARAMS_CONTRACT,
  probeDataSchema,
  probeRequestSchema,
  publicInfoSchema,
  rawDataSchema,
  rawRequestSchema,
  schemaDataSchema,
  serverFileSchema,
  type TaskSummary,
  taskBuildsDiffer,
  taskDetailSchema,
  taskListDataSchema,
  taskSummarySchema,
  verifyDataSchema,
  waitDataSchema,
} from '../src/index';

describe('output envelope', () => {
  test('success envelope has schema 1, data and no error', () => {
    const envelope = okEnvelope({ value: 42 });
    expect(envelope.schema).toBe(ENVELOPE_SCHEMA_VERSION);
    expect(envelope.ok).toBe(true);
    expect(envelope.error).toBeNull();
    expect(genericEnvelopeSchema.parse(envelope).data).toEqual({ value: 42 });
  });

  test('failure envelope carries the unified error shape', () => {
    const envelope = errorEnvelope(
      makeError('not_found', 'Task not found.', 'Check the id.', { id: 't_1' }),
    );
    const parsed = genericEnvelopeSchema.parse(envelope);
    expect(parsed.ok).toBe(false);
    expect(parsed.data).toBeNull();
    expect(parsed.error).toEqual({
      code: 'not_found',
      message: 'Task not found.',
      hint: 'Check the id.',
      details: { id: 't_1' },
    });
  });

  test('rejects an ok envelope that also carries an error', () => {
    const invalid = {
      ...okEnvelope({ value: 1 }),
      error: makeError('unknown', 'boom', 'retry'),
    };
    expect(genericEnvelopeSchema.safeParse(invalid).success).toBe(false);
  });

  test('rejects a failed envelope without data:null', () => {
    const invalid = {
      schema: 1,
      ok: false,
      data: { leaked: true },
      warnings: [],
      error: makeError('unknown', 'boom', 'retry'),
    };
    expect(genericEnvelopeSchema.safeParse(invalid).success).toBe(false);
  });

  test('rejects unknown error codes', () => {
    const invalid = {
      schema: 1,
      ok: false,
      data: null,
      warnings: [],
      error: { code: 'made_up', message: 'x', hint: 'y', details: {} },
    };
    expect(genericEnvelopeSchema.safeParse(invalid).success).toBe(false);
  });

  test('typed envelope parses matching data and rejects a mismatch', () => {
    const schema = envelopeSchema(infoDataSchema);
    const wrong = okEnvelope({ version: 1 });
    expect(schema.safeParse(wrong).success).toBe(false);
  });
});

describe('command registry', () => {
  test('registers every implemented command in contract order', () => {
    expect(COMMAND_SPECS.map((spec) => spec.name)).toEqual([
      'serve',
      'info',
      'schema',
      'config',
      'doctor',
      'guide',
      'probe',
      'inspect',
      'status',
      'show',
      'presets',
      'suggest',
      'trial',
      'render',
      'cancel',
      'log',
      'wait',
      'verify',
      'raw',
    ]);
  });

  test('every command declares the full permission matrix', () => {
    for (const spec of COMMAND_SPECS) {
      expect(typeof spec.writes).toBe('boolean');
      expect(typeof spec.executes).toBe('boolean');
      expect(typeof spec.requires_confirmation).toBe('boolean');
      expect(typeof spec.human_only).toBe('boolean');
      expect(typeof spec.dangerous).toBe('boolean');
      expect(typeof spec.token_only).toBe('boolean');
    }
  });

  test('serve accepts port/open/portable and no REST route', () => {
    const serve = getCommandSpec('serve');
    expect(serve).toBeDefined();
    expect(serve?.args.map((arg) => arg.name)).toEqual(['port', 'open', 'portable']);
    expect(serve?.args.find((arg) => arg.name === 'open')?.negated).toBe(true);
    expect(serve?.rest).toEqual([]);
  });

  test('info exposes its REST route and schema has none', () => {
    expect(getCommandSpec('info')?.rest).toEqual([
      { method: 'GET', path: '/api/info', human_only: false, token_only: false },
    ]);
    expect(getCommandSpec('doctor')?.rest).toEqual([
      { method: 'GET', path: '/api/doctor', human_only: false, token_only: false },
    ]);
    // `schema` is a local command; a REST mirror would drift from the CLI.
    expect(getCommandSpec('schema')?.rest).toEqual([]);
  });

  test('doctor data carries one stable digest and per-encoder verification', () => {
    const data: DoctorData = {
      ffmpeg: { path: 'C:/ffmpeg/bin/ffmpeg.exe', version: '9.0' },
      os: 'win32-x64',
      capability_digest: 'a'.repeat(64),
      verified_at: '2026-11-28T00:00:00.000Z',
      expires_at: '2026-11-29T00:00:00.000Z',
      cached: false,
      hwaccels: ['cuda', 'qsv'],
      encoders: [
        {
          name: 'h264_nvenc',
          codec: 'h264',
          hwaccel: 'nvenc',
          present: true,
          verified: false,
          quality_option: '-cq',
          quality_range: { min: 0, max: 51 },
          speed_map: {
            fastest: 'p1',
            fast: 'p3',
            medium: 'p4',
            slow: 'p6',
            slowest: 'p7',
          },
          containers: ['mp4', 'mkv'],
          error: 'No NVENC capable devices found',
        },
      ],
      filters: [{ name: 'scale', present: true }],
    };
    expect(doctorDataSchema.parse(data)).toEqual(data);
    expect(doctorDataSchema.safeParse({ ...data, capability_digest: 'short' }).success).toBe(false);
  });

  test('schema data is self-describing and can be filtered', () => {
    const all = buildSchemaData();
    expect(all).not.toBeNull();
    expect(schemaDataSchema.parse(all)).toMatchObject({
      schema: ENVELOPE_SCHEMA_VERSION,
      params_contract: PARAMS_CONTRACT,
    });
    expect(all?.commands).toHaveLength(19);
    expect(all?.global_args.map((arg) => arg.name)).toEqual(['json']);

    const one = buildSchemaData('info');
    expect(one?.commands.map((spec) => spec.name)).toEqual(['info']);
    expect(buildSchemaData('made_up')).toBeNull();

    // The schema spelling must be the flag commander actually accepts; a pinned
    // `flag` (`--argv`) must not be re-derived from the snake_case identifier.
    const raw = buildSchemaData('raw')?.commands[0];
    expect(raw?.args.find((arg) => arg.name === 'argv_json')?.flag).toBe('--argv');
  });
});

describe('public vs full /api/info payloads', () => {
  test('public info carries identity without local paths', () => {
    const publicInfo = {
      version: '0.2.0',
      commit: 'e2205f4',
      schema: ENVELOPE_SCHEMA_VERSION,
      params_contract: PARAMS_CONTRACT,
      web_assets: true,
      server: {
        url: 'http://127.0.0.1:7701',
        port: 7701,
        pid: 1234,
        boot_id: 'boot',
        uptime: 3,
      },
      counts: { drafts: 0, queued: 0, running: 0 },
      ffmpeg: { present: true, version: '7.1' },
      config: {
        warnings: [],
        documents: { ffmpeg_download: 'https://ffmpeg.org/download.html' },
      },
    };
    expect(publicInfoSchema.parse(publicInfo)).toEqual(publicInfo);
    expect(publicInfoSchema.safeParse({ ...publicInfo, server: undefined }).success).toBe(false);
  });

  test('full info adds seq, paths and the ffmpeg probe path', () => {
    const fullInfo = {
      version: '0.2.0',
      commit: 'e2205f4',
      schema: ENVELOPE_SCHEMA_VERSION,
      params_contract: PARAMS_CONTRACT,
      web_assets: true,
      seq: 7,
      server: {
        url: 'http://127.0.0.1:7701',
        port: 7701,
        pid: 1234,
        boot_id: 'boot',
        uptime: 3,
      },
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '7.1', ffprobe: 'C:/bin/ffprobe.exe' },
      counts: { drafts: 0, queued: 0, running: 0 },
      config: {
        path: 'C:/data/config.json',
        warnings: [],
        documents: { ffmpeg_download: null },
      },
      data_dir: 'C:/data',
    };
    expect(infoDataSchema.parse(fullInfo)).toEqual(fullInfo);
  });
});

describe('config and server.json shapes', () => {
  test('default config is valid', () => {
    expect(configSchema.parse(DEFAULT_CONFIG)).toEqual(DEFAULT_CONFIG);
  });

  test('server.json requires the boot identity and token', () => {
    const file = {
      schema: 1 as const,
      port: 7701,
      token: 'secret',
      pid: 1234,
      boot_id: 'boot',
      started_at: '2026-11-19T00:00:00.000Z',
      version: '0.2.0',
      params_contract: 1,
    };
    expect(serverFileSchema.parse(file)).toEqual(file);
    expect(serverFileSchema.safeParse({ ...file, token: '' }).success).toBe(false);
  });
});

const sampleFacts = {
  duration_ms: 2000,
  width: 1920,
  height: 1080,
  display_width: 1080,
  display_height: 1920,
  rotation: 90 as const,
  sar: '1:1',
  dar: '16:9',
  fps: 29.97,
  avg_fps: 29.97,
  vfr: false,
  pix_fmt: 'yuv420p10le',
  bit_depth: 10,
  hdr: false,
  color: {
    primaries: null,
    transfer: null,
    matrix: null,
    range: null,
  },
  mastering_display: null,
  max_cll: null,
  video_codec: 'hevc',
  audio: [{ codec: 'aac', channels: 2, sample_rate: 48000, bitrate: 128000, language: 'eng' }],
  subtitle_count: 1,
  container: 'mov,mp4,m4a,3gp,3g2,mj2',
  bitrate: 1200000,
  size: 300000,
};

function sampleSummary(overrides: Record<string, unknown> = {}) {
  const summary: TaskSummary = {
    id: 't_1',
    seq: 12,
    kind: 'trial',
    status: 'running',
    terminal: false,
    next_action: 'wait',
    group_id: 'g_1',
    source_name: 'a.mp4',
    output_name: 'a.ffbeacon.mp4',
    params_label: 'H.264 · CRF 23',
    progress: 0.42,
    phase: 'encoding',
    speed: 2.1,
    eta_seconds: 95,
    output_bytes: null,
    ssim: null,
    error_code: null,
    created_by: 'cli',
    created_at: '2026-11-19T00:00:00.000Z',
    finished_at: null,
    pinned: false,
  };
  return { ...summary, ...overrides };
}

describe('media facts (interface.md §5.3)', () => {
  test('accepts the documented fact set and keeps unknown keys out', () => {
    expect(mediaFactsSchema.parse(sampleFacts)).toEqual(sampleFacts);
    expect(mediaFactsSchema.safeParse({ ...sampleFacts, guessed: true }).success).toBe(false);
  });

  test('missing values are null, not invented', () => {
    const minimal = {
      ...sampleFacts,
      width: null,
      height: null,
      display_width: null,
      display_height: null,
      rotation: null,
      fps: null,
      avg_fps: null,
      pix_fmt: null,
      bit_depth: null,
      video_codec: null,
      container: null,
      bitrate: null,
      size: null,
      duration_ms: null,
      sar: null,
      dar: null,
      audio: [],
      subtitle_count: 0,
    };
    expect(mediaFactsSchema.parse(minimal)).toEqual(minimal);
    expect(mediaFactsSchema.safeParse({ ...minimal, bit_depth: '8' }).success).toBe(false);
  });

  test('rotation only accepts the four right-angle values', () => {
    for (const rotation of [0, 90, 180, 270]) {
      expect(mediaFactsSchema.safeParse({ ...sampleFacts, rotation }).success).toBe(true);
    }
    expect(mediaFactsSchema.safeParse({ ...sampleFacts, rotation: 45 }).success).toBe(false);
  });
});

describe('probe payloads', () => {
  test('ProbeData carries media_id, cached and facts', () => {
    const data = { media_id: 'm_1', cached: true, facts: sampleFacts };
    expect(probeDataSchema.parse(data)).toEqual(data);
    expect(probeDataSchema.safeParse({ ...data, path: 'C:/a.mp4' }).success).toBe(false);
  });

  test('probe request defaults refresh to false and rejects unknown keys', () => {
    expect(probeRequestSchema.parse({ path: 'C:/a.mp4' })).toEqual({
      path: 'C:/a.mp4',
      refresh: false,
    });
    expect(probeRequestSchema.parse({ path: 'C:/a.mp4', refresh: true }).refresh).toBe(true);
    expect(probeRequestSchema.safeParse({ path: 'C:/a.mp4', force: true }).success).toBe(false);
    expect(probeRequestSchema.safeParse({ path: '' }).success).toBe(false);
  });
});

describe('task read model (interface.md §4.7)', () => {
  test('derives terminal and next_action from status', () => {
    expect(deriveTaskState('draft')).toEqual({ terminal: false, next_action: 'confirm' });
    expect(deriveTaskState('queued')).toEqual({ terminal: false, next_action: 'wait' });
    expect(deriveTaskState('running')).toEqual({ terminal: false, next_action: 'wait' });
    for (const done of ['done', 'failed', 'canceled', 'rejected'] as const) {
      expect(deriveTaskState(done)).toEqual({ terminal: true, next_action: null });
      expect(isTerminalTaskStatus(done)).toBe(true);
      expect(nextActionForTaskStatus(done)).toBeNull();
    }
  });

  test('TaskSummary parses and enforces the derived fields', () => {
    const summary = sampleSummary();
    expect(taskSummarySchema.parse(summary)).toEqual(summary);
    expect(taskSummarySchema.safeParse(sampleSummary({ next_action: 'confirm' })).success).toBe(
      false,
    );
    expect(taskSummarySchema.safeParse(sampleSummary({ terminal: true })).success).toBe(false);
    expect(taskSummarySchema.safeParse(sampleSummary({ source_path: 'C:/a.mp4' })).success).toBe(
      false,
    );
  });

  test('TaskDetail keeps every field stable with empty Phase 1A values', () => {
    const summary = sampleSummary({ status: 'draft', next_action: 'confirm' });
    const detail = {
      summary,
      media: null,
      output_media: null,
      params: null,
      params_hash: null,
      params_contract: null,
      derived_params_hash: null,
      build: { created: null, runner: null },
      compiled: null,
      argv: [],
      metrics: null,
      warnings: [],
      error: null,
      review: { note: null, reviewed_at: null, confirmed_at: null },
      log_tail: [],
      log_path: null,
      source_path: null,
      output_path: null,
      overwrite: false,
      derived_from_task_id: null,
    };
    expect(taskDetailSchema.parse(detail)).toEqual(detail);
    expect(taskDetailSchema.safeParse({ ...detail, unexpected: 1 }).success).toBe(false);
  });

  test('TaskDetail embeds media facts and the flattened compiled view', () => {
    const summary = sampleSummary({ status: 'done', terminal: true, next_action: null });
    const detail = taskDetailSchema.parse({
      summary,
      media: {
        media_id: 'm_1',
        path: 'C:/v/a.mp4',
        fingerprint_sha256: 'abc',
        facts: sampleFacts,
      },
      output_media: null,
      params: { video: { codec: 'h264' } },
      params_hash: 'hash',
      params_contract: 1,
      derived_params_hash: null,
      build: {
        created: { version: '0.2.0', commit: 'e2205f4', boot_id: 'boot-1' },
        runner: { version: '0.2.0', commit: 'e2205f4', boot_id: 'boot-2' },
      },
      compiled: {
        encoder: 'libx264',
        quality_option: '-crf',
        quality_value: 23,
        speed_option: '-preset',
        speed_value: 'medium',
        derived_flags: [],
        advanced_flags: [],
        compiler_version: 1,
        ffmpeg_path: 'C:/bin/ffmpeg.exe',
        ffmpeg_version: '9.0',
        capability_digest: 'digest',
      },
      argv: ['-hide_banner'],
      metrics: {
        output_bytes: 10,
        bitrate_kbps: 20,
        ssim: null,
        psnr: null,
        reference: {},
        target_hit: null,
        measured_at: null,
      },
      warnings: [{ code: 'vfr_converted', message: 'converted' }],
      error: null,
      review: { note: null, reviewed_at: null, confirmed_at: null },
      log_tail: [],
      log_path: null,
      source_path: 'C:/v/a.mp4',
      output_path: 'C:/v/a.ffbeacon.mp4',
      overwrite: false,
      derived_from_task_id: null,
    });
    expect(detail.media?.facts.rotation).toBe(90);
    expect(detail.compiled?.quality_value).toBe(23);
  });

  test('status page shape carries next_seq and has_more', () => {
    const page = { next_seq: 12, has_more: false, tasks: [sampleSummary()] };
    expect(taskListDataSchema.parse(page)).toEqual(page);
    expect(taskListDataSchema.safeParse({ ...page, next_seq: -1 }).success).toBe(false);
  });
});

describe('fs browser shape (interface.md §5.5)', () => {
  test('parses the documented entry list', () => {
    const data = {
      path: 'D:\\v',
      parent: 'D:\\',
      roots: [
        { name: 'C:', path: 'C:\\' },
        { name: 'D:', path: 'D:\\' },
      ],
      entries: [
        {
          name: 'a.mp4',
          path: 'D:\\v\\a.mp4',
          kind: 'file' as const,
          size: 123,
          mtime_ms: 0,
          ext: '.mp4',
        },
        {
          name: 'out',
          path: 'D:\\v\\out',
          kind: 'dir' as const,
          size: null,
          mtime_ms: 0,
          ext: null,
        },
      ],
      truncated: false,
    };
    expect(fsDataSchema.parse(data)).toEqual(data);
    expect(fsDataSchema.safeParse({ ...data, parent: undefined }).success).toBe(false);
    expect(fsDataSchema.safeParse({ ...data, truncated: undefined }).success).toBe(false);
    expect(
      fsDataSchema.safeParse({ ...data, entries: [{ ...data.entries[0], mode: 'x' }] }).success,
    ).toBe(false);
  });
});

describe('wait / raw / verify contracts', () => {
  test('wait is CLI-only and reports pending_review, timeout and elapsed time', () => {
    const wait = getCommandSpec('wait');
    expect(wait?.rest).toEqual([]);
    expect(wait?.args.map((arg) => arg.name)).toEqual(['id', 'timeout', 'interval']);

    const data = {
      pending_review: false,
      timed_out: true,
      waited_ms: 4000,
      tasks: [sampleSummary({ status: 'done', terminal: true, next_action: null })],
    };
    expect(waitDataSchema.parse(data)).toEqual(data);
    expect(waitDataSchema.safeParse({ ...data, waited_ms: -1 }).success).toBe(false);
  });

  test('raw is dangerous and Bearer-only, with exactly one argv source', () => {
    const raw = getCommandSpec('raw');
    expect(raw?.dangerous).toBe(true);
    expect(raw?.token_only).toBe(true);
    expect(raw?.executes).toBe(true);
    expect(raw?.rest).toEqual([
      { method: 'POST', path: '/api/raw', human_only: false, token_only: true },
    ]);

    expect(rawRequestSchema.parse({ argv: ['-version'] })).toMatchObject({
      argv: ['-version'],
      dry_run: false,
      timeout: 600,
    });
    expect(rawRequestSchema.safeParse({ from_task: 't_1', tool: 'ffprobe' }).success).toBe(false);
    expect(rawRequestSchema.safeParse({ argv: ['-version'], from_task: 't_1' }).success).toBe(
      false,
    );
    expect(rawRequestSchema.safeParse({}).success).toBe(false);
    expect(rawRequestSchema.safeParse({ argv: [] }).success).toBe(false);
    expect(rawRequestSchema.safeParse({ argv: ['x'], timeout: 0 }).success).toBe(false);

    const data = {
      raw_id: 'raw_1',
      tool: 'ffmpeg' as const,
      argv: ['-version'],
      dry_run: false,
      exit_code: 0,
      duration_ms: 12,
      timed_out: false,
      log_path: 'C:/data/logs/raw/raw_1.log',
      from_task: null,
      stderr_tail: '',
    };
    expect(rawDataSchema.parse(data)).toEqual(data);
    expect(rawDataSchema.safeParse({ ...data, exit_code: null }).success).toBe(true);
    expect(rawDataSchema.safeParse({ ...data, guessed: true }).success).toBe(false);
  });

  test('verify exposes a read-only GET and never invents a pass', () => {
    const verify = getCommandSpec('verify');
    expect(verify?.writes).toBe(false);
    expect(verify?.executes).toBe(false);
    expect(verify?.rest).toEqual([
      { method: 'GET', path: '/api/tasks/:id/verify', human_only: false, token_only: false },
    ]);

    const data = {
      task_id: 't_1',
      output_path: 'C:/v/out.mp4',
      file_bytes: 100,
      source_bytes: 200,
      size_ratio: 0.5,
      passed: false,
      checks: [
        {
          name: 'encoder' as const,
          severity: 'not_applicable' as const,
          expected: null,
          actual: 'h264',
        },
        {
          name: 'faststart' as const,
          severity: 'fail' as const,
          expected: 'moov before mdat',
          actual: 'mdat before moov',
        },
      ],
    };
    expect(verifyDataSchema.parse(data)).toEqual(data);
    expect(
      verifyDataSchema.safeParse({
        ...data,
        checks: [{ name: 'made_up', severity: 'pass' }],
      }).success,
    ).toBe(false);
    expect(
      verifyDataSchema.safeParse({
        ...data,
        checks: [{ name: 'encoder', severity: 'maybe' }],
      }).success,
    ).toBe(false);
  });
});

describe('task build identity', () => {
  const build = { version: '0.2.0', commit: 'abcdef1234567890', boot_id: 'boot-123456789' };

  test('formats one identity phrase for CLI, UI and logs', () => {
    expect(formatTaskBuild(build)).toBe('0.2.0+abcdef1 · boot boot-123');
    expect(formatTaskBuild({ version: '0.2.0', commit: null, boot_id: null })).toBe('0.2.0');
  });

  test('diffs by version or commit, never by boot id', () => {
    expect(taskBuildsDiffer(build, { ...build, boot_id: 'other' })).toBe(false);
    expect(taskBuildsDiffer(build, { ...build, commit: 'ffff' })).toBe(true);
    expect(taskBuildsDiffer(null, build)).toBe(false);
  });
});
