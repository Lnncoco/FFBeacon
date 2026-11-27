import { describe, expect, test } from 'bun:test';
import {
  buildSchemaData,
  COMMAND_SPECS,
  configSchema,
  DEFAULT_CONFIG,
  deriveTaskState,
  ENVELOPE_SCHEMA_VERSION,
  envelopeSchema,
  errorEnvelope,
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
  schemaDataSchema,
  serverFileSchema,
  type TaskSummary,
  taskDetailSchema,
  taskListDataSchema,
  taskSummarySchema,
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
      'probe',
      'status',
      'show',
      'presets',
      'trial',
      'render',
      'cancel',
      'log',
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
    // `schema` is a local command; a REST mirror would drift from the CLI.
    expect(getCommandSpec('schema')?.rest).toEqual([]);
  });

  test('schema data is self-describing and can be filtered', () => {
    const all = buildSchemaData();
    expect(all).not.toBeNull();
    expect(schemaDataSchema.parse(all)).toMatchObject({
      schema: ENVELOPE_SCHEMA_VERSION,
      params_contract: PARAMS_CONTRACT,
    });
    expect(all?.commands).toHaveLength(11);
    expect(all?.global_args.map((arg) => arg.name)).toEqual(['json']);

    const one = buildSchemaData('info');
    expect(one?.commands.map((spec) => spec.name)).toEqual(['info']);
    expect(buildSchemaData('doctor')).toBeNull();
  });
});

describe('public vs full /api/info payloads', () => {
  test('public info carries identity without local paths', () => {
    const publicInfo = {
      version: '0.1.0-phase0',
      schema: ENVELOPE_SCHEMA_VERSION,
      params_contract: PARAMS_CONTRACT,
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
      version: '0.1.0-phase0',
      schema: ENVELOPE_SCHEMA_VERSION,
      params_contract: PARAMS_CONTRACT,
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
      version: '0.1.0-phase0',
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
  video_codec: 'hevc',
  audio: [{ codec: 'aac', channels: 2, sample_rate: 48000, language: 'eng' }],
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
      params: null,
      params_hash: null,
      params_contract: null,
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
      params: { video: { codec: 'h264' } },
      params_hash: 'hash',
      params_contract: 1,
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
