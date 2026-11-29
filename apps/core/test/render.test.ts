import { afterEach, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  renderResponseSchema,
  reviewTaskResultSchema,
  taskDetailSchema,
  trialResponseSchema,
} from '@ffbeacon/contract';
import {
  bearer,
  cleanupAll,
  type Harness,
  insertTestMedia,
  makeHarness,
  readEnvelope,
} from './support';

afterEach(cleanupAll);

const cookie = { Cookie: 'ffbeacon_session=test-token' };

function renderHarness(): Harness {
  return makeHarness({
    ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
  });
}

async function postJson(
  harness: Harness,
  path: string,
  body: unknown,
  headers: Record<string, string> = bearer,
): Promise<Response> {
  return harness.app.request(path, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function createDraft(
  harness: Harness,
  body: Record<string, unknown>,
): Promise<ReturnType<typeof renderResponseSchema.parse>> {
  const response = await postJson(harness, '/api/render', body);
  expect(response.status).toBe(201);
  return renderResponseSchema.parse((await readEnvelope(response)).data);
}

async function detailOf(harness: Harness, id: string) {
  const response = await harness.app.request(`/api/tasks/${id}`, { headers: bearer });
  const envelope = await readEnvelope(response);
  return taskDetailSchema.parse(envelope.data);
}

async function detailWithCookie(harness: Harness, id: string) {
  const response = await harness.app.request(`/api/tasks/${id}`, { headers: cookie });
  const envelope = await readEnvelope(response);
  return taskDetailSchema.parse(envelope.data);
}

async function confirm(
  harness: Harness,
  id: string,
  body: unknown,
  headers: Record<string, string> = cookie,
): Promise<Response> {
  return postJson(harness, `/api/tasks/${id}/confirm`, body, headers);
}

async function reject(
  harness: Harness,
  id: string,
  body: unknown,
  headers: Record<string, string> = cookie,
): Promise<Response> {
  return postJson(harness, `/api/tasks/${id}/reject`, body, headers);
}

describe('POST /api/render', () => {
  test('creates a draft with a compiled command and a default output name', async () => {
    const harness = renderHarness();
    const media = insertTestMedia(harness);

    const draft = await createDraft(harness, { media_id: media.id, params: {} });
    expect(draft.status).toBe('draft');
    expect(draft.media_id).toBe(media.id);
    expect(draft.output).toBe(join(harness.root, 'source.ffbeacon.mp4'));
    expect(draft.derived_from).toBeNull();
    expect(draft.params_hash).toMatch(/^[0-9a-f]{64}$/);

    const detail = await detailOf(harness, draft.id);
    expect(detail.summary.kind).toBe('render');
    expect(detail.summary.status).toBe('draft');
    expect(detail.summary.next_action).toBe('confirm');
    expect(detail.overwrite).toBe(false);
    expect(detail.argv).toContain('libx264');
    expect(detail.argv.at(-1)).toBe(draft.output);
    expect(detail.params).toMatchObject({ video: { codec: 'h264', quality: 23 } });
    expect(detail.compiled?.encoder).toBe('libx264');

    const count = harness.ctx.db
      .query<{ total: number }, []>('SELECT COUNT(*) AS total FROM tasks')
      .get();
    expect(count?.total).toBe(1);
  });

  test('default naming steps to -2 and -3 when the sibling exists', async () => {
    const harness = renderHarness();
    const media = insertTestMedia(harness);
    writeFileSync(join(harness.root, 'source.ffbeacon.mp4'), 'old');
    const second = await createDraft(harness, { media_id: media.id, params: {} });
    expect(second.output).toBe(join(harness.root, 'source.ffbeacon-2.mp4'));

    writeFileSync(join(harness.root, 'source.ffbeacon-2.mp4'), 'old');
    const third = await createDraft(harness, { media_id: media.id, params: {} });
    expect(third.output).toBe(join(harness.root, 'source.ffbeacon-3.mp4'));
  });

  test('an explicit existing output requires overwrite and suggests a free sibling', async () => {
    const harness = renderHarness();
    const media = insertTestMedia(harness);
    const output = join(harness.root, 'deliver.mp4');
    writeFileSync(output, 'old');

    const blocked = await postJson(harness, '/api/render', {
      media_id: media.id,
      params: {},
      output,
    });
    expect(blocked.status).toBe(409);
    const envelope = await readEnvelope(blocked);
    expect(envelope.error?.code).toBe('output_exists');
    expect(envelope.error?.details).toMatchObject({
      suggested_output: join(harness.root, 'deliver-2.mp4'),
    });

    const draft = await createDraft(harness, {
      media_id: media.id,
      params: {},
      output,
      overwrite: true,
    });
    expect(draft.output).toBe(output);
    expect((await detailOf(harness, draft.id)).overwrite).toBe(true);
  });

  test('rejects the source as output and relative output paths', async () => {
    const harness = renderHarness();
    const media = insertTestMedia(harness);

    const same = await postJson(harness, '/api/render', {
      media_id: media.id,
      params: {},
      output: media.path,
      overwrite: true,
    });
    expect(same.status).toBe(400);
    expect((await readEnvelope(same)).error?.code).toBe('output_is_input');

    const relative = await postJson(harness, '/api/render', {
      media_id: media.id,
      params: {},
      output: 'out.mp4',
    });
    expect(relative.status).toBe(400);
    expect((await readEnvelope(relative)).error?.details).toMatchObject({
      fields: [{ field: 'output', reason: 'not_absolute' }],
    });
  });

  test('--from-trial copies media, params and group, and requires a done trial', async () => {
    const harness = renderHarness();
    const media = insertTestMedia(harness);
    const trialResponse = await postJson(harness, '/api/trial', {
      media_id: media.id,
      params: { video: { quality: 20 } },
      group: 'g_pick',
    });
    const trial = trialResponseSchema.parse((await readEnvelope(trialResponse)).data);
    const trialId = trial.tasks[0]!.id;
    const trialDetail = await detailOf(harness, trialId);

    const notDone = await postJson(harness, '/api/render', { from_trial: trialId });
    expect(notDone.status).toBe(409);
    expect((await readEnvelope(notDone)).error?.code).toBe('state_conflict');

    harness.ctx.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [trialId]);
    const draft = await createDraft(harness, { from_trial: trialId });
    expect(draft.media_id).toBe(media.id);
    expect(draft.group_id).toBe('g_pick');
    expect(draft.derived_from).toBe(trialId);
    expect(draft.params_hash).toBe(trialDetail.params_hash!);

    const mixed = await postJson(harness, '/api/render', {
      from_trial: trialId,
      params: {},
    });
    expect(mixed.status).toBe(400);
  });
});

describe('POST /api/tasks/:id/confirm', () => {
  test('is human-only: Bearer is rejected, missing auth is unauthorized', async () => {
    const harness = renderHarness();
    const media = insertTestMedia(harness);
    const draft = await createDraft(harness, { media_id: media.id, params: {} });
    const body = { params_hash: draft.params_hash, params_contract: draft.params_contract };

    const viaBearer = await confirm(harness, draft.id, body, bearer);
    expect(viaBearer.status).toBe(403);
    expect((await readEnvelope(viaBearer)).error?.code).toBe('human_only');

    const anonymous = await confirm(harness, draft.id, body, {});
    expect(anonymous.status).toBe(401);
  });

  test('queues the draft once, guarded by the reviewed hash', async () => {
    const harness = renderHarness();
    const media = insertTestMedia(harness);
    const draft = await createDraft(harness, { media_id: media.id, params: {} });

    const stale = await confirm(harness, draft.id, {
      params_hash: 'a'.repeat(64),
      params_contract: draft.params_contract,
    });
    expect(stale.status).toBe(409);
    expect((await readEnvelope(stale)).error?.code).toBe('params_changed');

    const response = await confirm(harness, draft.id, {
      params_hash: draft.params_hash,
      params_contract: draft.params_contract,
    });
    expect(response.status).toBe(200);
    const data = reviewTaskResultSchema.parse((await readEnvelope(response)).data);
    expect(data).toEqual({ id: draft.id, status: 'queued' });

    const detail = await detailWithCookie(harness, draft.id);
    expect(detail.summary.status).toBe('queued');
    expect(detail.summary.next_action).toBe('wait');
    expect(detail.review.confirmed_at).not.toBeNull();
    expect(detail.overwrite).toBe(false);

    const again = await confirm(harness, draft.id, {
      params_hash: draft.params_hash,
      params_contract: draft.params_contract,
    });
    expect(again.status).toBe(409);
    expect((await readEnvelope(again)).error?.code).toBe('state_conflict');
  });

  test('revalidates a changed output and recompiles the last argv entry', async () => {
    const harness = renderHarness();
    const media = insertTestMedia(harness);
    const draft = await createDraft(harness, { media_id: media.id, params: {} });
    const output = join(harness.root, 'final.mp4');
    writeFileSync(output, 'old');

    const blocked = await confirm(harness, draft.id, {
      params_hash: draft.params_hash,
      params_contract: draft.params_contract,
      output,
    });
    expect(blocked.status).toBe(409);
    expect((await readEnvelope(blocked)).error?.code).toBe('output_exists');

    const response = await confirm(harness, draft.id, {
      params_hash: draft.params_hash,
      params_contract: draft.params_contract,
      output,
      overwrite: true,
    });
    expect(response.status).toBe(200);
    const detail = await detailOf(harness, draft.id);
    expect(detail.output_path).toBe(output);
    expect(detail.argv.at(-1)).toBe(output);
    expect(detail.overwrite).toBe(true);
  });
});

describe('POST /api/tasks/:id/reject', () => {
  test('requires a note and records it as review feedback', async () => {
    const harness = renderHarness();
    const media = insertTestMedia(harness);
    const draft = await createDraft(harness, { media_id: media.id, params: {} });

    const empty = await reject(harness, draft.id, { note: '   ' });
    expect(empty.status).toBe(400);

    const response = await reject(harness, draft.id, { note: 'Too slow; use a faster preset.' });
    expect(response.status).toBe(200);
    const data = reviewTaskResultSchema.parse((await readEnvelope(response)).data);
    expect(data.status).toBe('rejected');

    const detail = await detailOf(harness, draft.id);
    expect(detail.summary.terminal).toBe(true);
    expect(detail.review.note).toBe('Too slow; use a faster preset.');
    expect(detail.review.reviewed_at).not.toBeNull();

    const again = await reject(harness, draft.id, { note: 'second try' });
    expect(again.status).toBe(409);
  });

  test('is human-only as well', async () => {
    const harness = renderHarness();
    const media = insertTestMedia(harness);
    const draft = await createDraft(harness, { media_id: media.id, params: {} });

    const viaBearer = await reject(harness, draft.id, { note: 'no' }, bearer);
    expect(viaBearer.status).toBe(403);
    expect((await readEnvelope(viaBearer)).error?.code).toBe('human_only');
  });
});
