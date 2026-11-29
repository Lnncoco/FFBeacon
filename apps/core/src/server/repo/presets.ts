import type { Database } from 'bun:sqlite';

export interface PresetRow {
  id: string;
  seq: number;
  name: string;
  description: string;
  params_json: string;
  builtin: number;
  created_at: string;
  updated_at: string;
}

export interface PresetWrite {
  id: string;
  name: string;
  description: string;
  params_json: string;
  builtin: boolean;
  created_at: string;
  updated_at: string;
}

export function countPresets(db: Database): number {
  const row = db.query<{ count: number }, []>('SELECT COUNT(*) AS count FROM presets').get();
  return row?.count ?? 0;
}

export function listPresets(db: Database): PresetRow[] {
  return db.query<PresetRow, []>('SELECT * FROM presets ORDER BY seq ASC').all();
}

export function getPresetByName(db: Database, name: string): PresetRow | null {
  // Names are unique case-insensitively (docs/spec.md §4.8), so the lookup
  // matches the same rule the write path enforces.
  return (
    db
      .query<PresetRow, [string]>('SELECT * FROM presets WHERE name = ? COLLATE NOCASE')
      .get(name) ?? null
  );
}

export function getPresetById(db: Database, id: string): PresetRow | null {
  return db.query<PresetRow, [string]>('SELECT * FROM presets WHERE id = ?').get(id) ?? null;
}

export function insertPreset(db: Database, seq: number, value: PresetWrite): void {
  db.run(
    `INSERT INTO presets (id, seq, name, description, params_json, builtin, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      value.id,
      seq,
      value.name,
      value.description,
      value.params_json,
      value.builtin ? 1 : 0,
      value.created_at,
      value.updated_at,
    ],
  );
}

export function updatePreset(
  db: Database,
  id: string,
  value: { name: string; description: string; params_json: string; updated_at: string },
): void {
  db.run(
    `UPDATE presets SET name = ?, description = ?, params_json = ?, updated_at = ? WHERE id = ?`,
    [value.name, value.description, value.params_json, value.updated_at, id],
  );
}

export function deletePreset(db: Database, id: string): void {
  db.run('DELETE FROM presets WHERE id = ?', [id]);
}
