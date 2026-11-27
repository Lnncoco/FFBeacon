import { okEnvelope, presetListDataSchema } from '@ffbeacon/contract';
import type { Context } from 'hono';
import type { ServerContext } from '../app';
import { json } from '../http';
import { listPresets } from '../repo/presets';

/** `GET /api/presets` — saved presets, seed rows included (interface.md §5.3). */
export function presetsRoute(_c: Context, ctx: ServerContext): Response {
  const data = presetListDataSchema.parse({
    presets: listPresets(ctx.db).map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      builtin: row.builtin === 1,
      params: JSON.parse(row.params_json) as unknown,
    })),
  });
  return json(okEnvelope(data));
}
