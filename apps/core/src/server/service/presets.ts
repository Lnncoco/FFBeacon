import type { Database } from 'bun:sqlite';
import {
  expandParams,
  type ParamsFieldIssue,
  type PresetUpdate,
  presetCreateSchema,
  presetUpdateSchema,
} from '@ffbeacon/contract';
import { AppError } from '../../infra/errors';
import { withWriteTx } from '../db';
import {
  deletePreset as deletePresetRow,
  getPresetById,
  insertPreset,
  type PresetRow,
  updatePreset as updatePresetRow,
} from '../repo/presets';

/**
 * Preset writes are a human action (interface.md §8): the UI stores the
 * *input* params, not the expanded form, so a later params-contract change
 * re-validates instead of silently reusing old semantics. Built-in seed rows
 * are read-only.
 */
export function createPreset(
  db: Database,
  input: unknown,
  now: () => number = Date.now,
): PresetRow {
  const parsed = presetCreateSchema.safeParse(input);
  if (!parsed.success) {
    throw invalidFields(
      parsed.error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.map(String).join('.') : 'body',
        reason: issue.code,
      })),
    );
  }
  const value = parsed.data;
  assertParamsUsable(value.params);
  assertNameFree(db, value.name, null);

  const stamp = new Date(now()).toISOString();
  const row: PresetRow = {
    id: `p_${randomId(12)}`,
    seq: 0,
    name: value.name,
    description: value.description,
    params_json: JSON.stringify(value.params),
    builtin: 0,
    created_at: stamp,
    updated_at: stamp,
  };
  withWriteTx(db, (seq) => {
    insertPreset(db, seq, {
      id: row.id,
      name: row.name,
      description: row.description,
      params_json: row.params_json,
      builtin: false,
      created_at: stamp,
      updated_at: stamp,
    });
    row.seq = seq;
  });
  return row;
}

export function updatePreset(
  db: Database,
  id: string,
  input: unknown,
  now: () => number = Date.now,
): PresetRow {
  const existing = requireCustomPreset(db, id);
  const parsed = presetUpdateSchema.safeParse(input);
  if (!parsed.success) {
    throw invalidFields(
      parsed.error.issues.map((issue) => ({
        field: issue.path.length > 0 ? issue.path.map(String).join('.') : 'body',
        reason: issue.code,
      })),
    );
  }
  const value: PresetUpdate = parsed.data;
  if (value.params !== undefined) {
    assertParamsUsable(value.params);
  }
  const name = value.name ?? existing.name;
  assertNameFree(db, name, existing.id);

  const row: PresetRow = {
    ...existing,
    name,
    description: value.description ?? existing.description,
    params_json: value.params === undefined ? existing.params_json : JSON.stringify(value.params),
    updated_at: new Date(now()).toISOString(),
  };
  updatePresetRow(db, existing.id, {
    name: row.name,
    description: row.description,
    params_json: row.params_json,
    updated_at: row.updated_at,
  });
  return row;
}

export function removePreset(db: Database, id: string): void {
  const existing = requireCustomPreset(db, id);
  deletePresetRow(db, existing.id);
}

function requireCustomPreset(db: Database, id: string): PresetRow {
  const row = getPresetById(db, id);
  if (!row) {
    throw new AppError(
      'not_found',
      'The preset does not exist.',
      'Reload the preset list, then retry.',
      { reason: 'preset_not_found' },
    );
  }
  if (row.builtin === 1) {
    throw new AppError(
      'state_conflict',
      'Built-in presets are read-only.',
      'Create a custom preset from the parameters you want instead of changing the seed rows.',
      { reason: 'builtin_preset' },
    );
  }
  return row;
}

/** Names drive `--preset <name>`, so duplicates are refused, including case. */
function assertNameFree(db: Database, name: string, exceptId: string | null): void {
  const conflict = db
    .query<{ id: string }, [string, string | null, string | null]>(
      'SELECT id FROM presets WHERE name = ? COLLATE NOCASE AND (? IS NULL OR id <> ?)',
    )
    .get(name, exceptId, exceptId);
  if (conflict) {
    throw invalidFields(
      [{ field: 'name', reason: 'already_exists' }],
      'Pick another name; preset names match case-insensitively.',
    );
  }
}

/** A preset that cannot compile must not be saved in the first place. */
function assertParamsUsable(params: unknown): void {
  const expanded = expandParams(params);
  if (!expanded.ok) {
    throw invalidFields(expanded.fields, expanded.hint);
  }
}

function invalidFields(fields: ParamsFieldIssue[], hint?: string): AppError {
  return new AppError(
    'parameter_invalid',
    'Some preset fields are not valid.',
    hint ?? 'Fix every field listed in details.fields and retry.',
    { fields },
  );
}

function randomId(length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64url').replaceAll('-', '').replaceAll('_', '');
}
