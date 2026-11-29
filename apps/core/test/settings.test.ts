import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  configSchema,
  DEFAULT_CONFIG,
  settingsUpdateDataSchema,
  settingsViewSchema,
} from '@ffbeacon/contract';
import { AppError } from '../src/server/errors';
import { applySettings, readSettings } from '../src/server/service/settings';
import { bearer, cleanupAll, makeHarness, readEnvelope } from './support';

afterEach(cleanupAll);

const cookie = { Cookie: 'ffbeacon_session=test-token' };

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { 'Content-Type': 'application/json', ...extra };
}

describe('GET /api/settings', () => {
  test('requires a credential', async () => {
    const { app } = makeHarness();
    const response = await app.request('/api/settings');
    expect(response.status).toBe(401);
    expect((await readEnvelope(response)).error?.code).toBe('unauthorized');
  });

  test('returns the safe view with either credential', async () => {
    const { app, ctx } = makeHarness();
    for (const headers of [bearer, cookie]) {
      const response = await app.request('/api/settings', { headers });
      expect(response.status).toBe(200);
      const view = settingsViewSchema.parse((await readEnvelope(response)).data);
      expect(view.path).toBe(ctx.configPath);
      expect(view.ffmpeg).toEqual({ path: null, ffprobe_path: null });
      expect(view.execution).toEqual({
        trial_concurrency: DEFAULT_CONFIG.execution.trial_concurrency,
        render_concurrency: DEFAULT_CONFIG.execution.render_concurrency,
        max_temp_bytes: DEFAULT_CONFIG.execution.max_temp_bytes,
      });
      expect(view.output.default_dir).toBeNull();
      expect(view.warnings).toEqual([]);
    }
  });
});

describe('PATCH /api/settings', () => {
  test('rejects a Bearer token with human_only, not 401', async () => {
    const { app } = makeHarness();
    const response = await app.request('/api/settings', {
      method: 'PATCH',
      headers: jsonHeaders(bearer),
      body: JSON.stringify({ execution: { trial_concurrency: 2 } }),
    });
    expect(response.status).toBe(403);
    expect((await readEnvelope(response)).error?.code).toBe('human_only');
  });

  test('applies execution limits live with the UI session cookie', async () => {
    const { app, ctx } = makeHarness();
    const response = await app.request('/api/settings', {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        execution: { trial_concurrency: 3, render_concurrency: 1, max_temp_bytes: 8 * 1024 * 1024 },
      }),
    });
    expect(response.status).toBe(200);
    const data = settingsUpdateDataSchema.parse((await readEnvelope(response)).data);
    expect(data.restart_required).toBe(false);
    expect(data.execution.trial_concurrency).toBe(3);
    // The running queue reads the same object, so no restart is needed.
    expect(ctx.execution.trial_concurrency).toBe(3);
    expect(ctx.execution.render_concurrency).toBe(1);
    expect(ctx.execution.max_temp_bytes).toBe(8 * 1024 * 1024);
  });

  test('sets the default output directory for the next draft', async () => {
    const { app, ctx } = makeHarness();
    const response = await app.request('/api/settings', {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ output: { default_dir: ctx.dataDir } }),
    });
    expect(response.status).toBe(200);
    expect(ctx.outputDir).toBe(ctx.dataDir);
  });

  test('reports restart_required when an ffmpeg path changes', async () => {
    const { app, root } = makeHarness();
    const fakeFfmpeg = join(root, 'ffmpeg.exe');
    writeFileSync(fakeFfmpeg, 'binary');

    const response = await app.request('/api/settings', {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ ffmpeg: { path: fakeFfmpeg } }),
    });
    expect(response.status).toBe(200);
    const data = settingsUpdateDataSchema.parse((await readEnvelope(response)).data);
    expect(data.restart_required).toBe(true);
    expect(data.ffmpeg.path).toBe(fakeFfmpeg);
  });

  test('rejects a missing ffmpeg file and an unwritable output dir', async () => {
    const { app, root } = makeHarness();
    const missing = await app.request('/api/settings', {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ ffmpeg: { path: join(root, 'nope.exe') } }),
    });
    expect(missing.status).toBe(400);
    const missingBody = await readEnvelope(missing);
    expect(missingBody.error?.code).toBe('parameter_invalid');
    expect(JSON.stringify(missingBody.error?.details)).toContain('ffmpeg.path');

    const relative = await app.request('/api/settings', {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ output: { default_dir: 'relative/dir' } }),
    });
    expect(relative.status).toBe(400);
    expect(JSON.stringify((await readEnvelope(relative)).error?.details)).toContain(
      'output.default_dir',
    );
  });

  test('a broken config.json is never overwritten', async () => {
    const { app, ctx } = makeHarness();
    writeFileSync(ctx.configPath, '{not json', 'utf8');
    const response = await app.request('/api/settings', {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ execution: { trial_concurrency: 2 } }),
    });
    expect(response.status).toBe(409);
    expect((await readEnvelope(response)).error?.code).toBe('config_invalid');
    expect(readFileSync(ctx.configPath, 'utf8')).toBe('{not json');
  });
});

describe('applySettings (service)', () => {
  test('preserves unknown keys and unedited sections', () => {
    const { root } = makeHarness();
    const configPath = join(root, 'config.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        ...DEFAULT_CONFIG,
        server: { port: 8123, open_browser: false },
        unknown_key: { keep: true },
      }),
      'utf8',
    );

    applySettings(configPath, { execution: { trial_concurrency: 4 } });

    const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>;
    expect(raw.unknown_key).toEqual({ keep: true });
    expect(raw.server).toEqual({ port: 8123, open_browser: false });
    expect(configSchema.parse(raw).execution.trial_concurrency).toBe(4);
    expect(configSchema.parse(raw).execution.render_concurrency).toBe(
      DEFAULT_CONFIG.execution.render_concurrency,
    );
  });

  test('creates config.json with defaults when it is missing', () => {
    const { root } = makeHarness();
    const configPath = join(root, 'nested', 'config.json');
    mkdirSync(join(root, 'nested'));

    const view = readSettings(configPath);
    expect(view.execution).toEqual({
      trial_concurrency: DEFAULT_CONFIG.execution.trial_concurrency,
      render_concurrency: DEFAULT_CONFIG.execution.render_concurrency,
      max_temp_bytes: DEFAULT_CONFIG.execution.max_temp_bytes,
    });
    expect(configSchema.parse(JSON.parse(readFileSync(configPath, 'utf8')))).toEqual(
      DEFAULT_CONFIG,
    );
  });

  test('an unknown key in the patch is a parameter_invalid', () => {
    const { root } = makeHarness();
    const configPath = join(root, 'config.json');
    let caught: unknown;
    try {
      applySettings(configPath, { server: { port: 1 } });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).code).toBe('parameter_invalid');
  });
});
