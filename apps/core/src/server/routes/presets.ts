import {
  okEnvelope,
  presetDeleteDataSchema,
  presetListDataSchema,
  presetSummarySchema,
} from '@ffbeacon/contract';
import type { Context } from 'hono';
import type { ServerContext } from '../app';
import { json, readJsonBody } from '../reply';
import { listPresets, type PresetRow } from '../repo/presets';
import { createPreset, removePreset, updatePreset } from '../service/presets';

/**
 * `GET /api/presets` is readable with either credential; POST/PATCH/DELETE are
 * cookie-only through the registry's `human_only` flag (interface.md §8).
 */
export async function presetsRoute(c: Context, ctx: ServerContext): Promise<Response> {
  if (c.req.method === 'GET') {
    const data = presetListDataSchema.parse({
      presets: listPresets(ctx.db).map(summaryOf),
    });
    return json(okEnvelope(data));
  }

  if (c.req.method === 'POST') {
    const row = createPreset(ctx.db, await readJsonBody(c));
    return json(okEnvelope(presetSummarySchema.parse(summaryOf(row))), 201);
  }

  const id = c.req.param('id') ?? '';
  if (c.req.method === 'PATCH') {
    const row = updatePreset(ctx.db, id, await readJsonBody(c));
    return json(okEnvelope(presetSummarySchema.parse(summaryOf(row))));
  }

  removePreset(ctx.db, id);
  return json(okEnvelope(presetDeleteDataSchema.parse({ deleted: id })));
}

function summaryOf(row: PresetRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    builtin: row.builtin === 1,
    params: JSON.parse(row.params_json) as unknown,
  };
}
