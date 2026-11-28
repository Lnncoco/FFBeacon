import { afterEach, describe, expect, test } from 'bun:test';
import {
  BUILTIN_PRESETS,
  presetDeleteDataSchema,
  presetListDataSchema,
  presetSummarySchema,
} from '@ffbeacon/contract';
import { bearer, cleanupAll, makeHarness, readEnvelope } from './support';

afterEach(cleanupAll);

const cookie = { Cookie: 'ffbeacon_session=test-token' };

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { 'Content-Type': 'application/json', ...extra };
}

const validParams = {
  video: { codec: 'h264', quality: 26, speed: 'fast', resolution: '720p' },
  audio: { mode: 'encode', codec: 'aac', bitrate: 96000 },
  container: 'mp4',
};

describe('GET /api/presets', () => {
  test('requires auth', async () => {
    const { app } = makeHarness();
    const response = await app.request('/api/presets');
    expect(response.status).toBe(401);
    const body = await readEnvelope(response);
    expect(body.ok).toBe(false);
    expect(body.error?.code).toBe('unauthorized');
  });

  test('lists the seed presets with parsed params', async () => {
    const { app } = makeHarness();
    const response = await app.request('/api/presets', { headers: bearer });
    expect(response.status).toBe(200);
    const body = await readEnvelope(response);
    expect(body.ok).toBe(true);
    const data = presetListDataSchema.parse(body.data);
    expect(data.presets.map((preset) => preset.name)).toEqual(
      BUILTIN_PRESETS.map((preset) => preset.name),
    );
    expect(data.presets.every((preset) => preset.builtin)).toBe(true);
    expect(data.presets[0]?.params.video?.quality).toBe(23);
  });
});

describe('preset writes (human only)', () => {
  test('a Bearer token gets human_only on every write', async () => {
    const { app } = makeHarness();
    const post = await app.request('/api/presets', {
      method: 'POST',
      headers: jsonHeaders(bearer),
      body: JSON.stringify({ name: 'x', params: validParams }),
    });
    expect(post.status).toBe(403);
    expect((await readEnvelope(post)).error?.code).toBe('human_only');

    const del = await app.request('/api/presets/p_web-1080p', {
      method: 'DELETE',
      headers: bearer,
    });
    expect(del.status).toBe(403);
  });

  test('creates, renames and deletes a custom preset with the session cookie', async () => {
    const { app } = makeHarness();
    const created = await app.request('/api/presets', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ name: 'quick-720p', description: 'fast', params: validParams }),
    });
    expect(created.status).toBe(201);
    const preset = presetSummarySchema.parse((await readEnvelope(created)).data);
    expect(preset.builtin).toBe(false);
    expect(preset.name).toBe('quick-720p');
    expect(preset.params.video?.resolution).toBe('720p');

    const renamed = await app.request(`/api/presets/${preset.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ name: 'faster-720p' }),
    });
    expect(renamed.status).toBe(200);
    expect(presetSummarySchema.parse((await readEnvelope(renamed)).data).name).toBe('faster-720p');

    const removed = await app.request(`/api/presets/${preset.id}`, {
      method: 'DELETE',
      headers: cookie,
    });
    expect(removed.status).toBe(200);
    expect(presetDeleteDataSchema.parse((await readEnvelope(removed)).data).deleted).toBe(
      preset.id,
    );

    const list = await app.request('/api/presets', { headers: bearer });
    const names = presetListDataSchema
      .parse((await readEnvelope(list)).data)
      .presets.map((item) => item.name);
    expect(names).not.toContain('faster-720p');
    expect(names).toContain('web-1080p');
  });

  test('rejects duplicate names case-insensitively, including seed names', async () => {
    const { app } = makeHarness();
    for (const name of ['Web-1080p', 'WEB-1080P']) {
      const response = await app.request('/api/presets', {
        method: 'POST',
        headers: jsonHeaders(cookie),
        body: JSON.stringify({ name, params: validParams }),
      });
      expect(response.status).toBe(400);
      const fields = (await readEnvelope(response)).error?.details.fields;
      expect(JSON.stringify(fields)).toContain('already_exists');
    }
  });

  test('rejects params that cannot compile', async () => {
    const { app } = makeHarness();
    const response = await app.request('/api/presets', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        name: 'bad',
        params: { ...validParams, subtitles: 'copy' },
      }),
    });
    expect(response.status).toBe(400);
    const body = await readEnvelope(response);
    expect(body.error?.code).toBe('parameter_invalid');
    expect(JSON.stringify(body.error?.details.fields)).toContain('subtitles');
  });

  test('built-in rows cannot be changed or deleted', async () => {
    const { app } = makeHarness();
    const patch = await app.request('/api/presets/p_web-1080p', {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ description: 'changed' }),
    });
    expect(patch.status).toBe(409);
    expect((await readEnvelope(patch)).error?.code).toBe('state_conflict');

    const del = await app.request('/api/presets/p_web-1080p', {
      method: 'DELETE',
      headers: cookie,
    });
    expect(del.status).toBe(409);
    expect((await readEnvelope(del)).error?.code).toBe('state_conflict');
  });

  test('an unknown preset id is not_found and bad fields are parameter_invalid', async () => {
    const { app } = makeHarness();
    const missing = await app.request('/api/presets/p_nope', {
      method: 'DELETE',
      headers: cookie,
    });
    expect(missing.status).toBe(404);
    expect((await readEnvelope(missing)).error?.code).toBe('not_found');

    const bad = await app.request('/api/presets', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ name: '', params: validParams }),
    });
    expect(bad.status).toBe(400);
    expect(JSON.stringify((await readEnvelope(bad)).error?.details.fields)).toContain('name');

    const unknownParam = await app.request('/api/presets', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ name: 'ok', params: { ...validParams, extra: true } }),
    });
    expect(unknownParam.status).toBe(400);
  });
});
