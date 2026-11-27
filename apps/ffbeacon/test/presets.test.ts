import { afterEach, describe, expect, test } from 'bun:test';
import { BUILTIN_PRESETS, presetListDataSchema } from '@ffbeacon/contract';
import { bearer, cleanupAll, makeHarness, readEnvelope } from './support';

afterEach(cleanupAll);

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
