import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import {
  type Config,
  configSchema,
  DEFAULT_CONFIG,
  type SettingsPatch,
  type SettingsView,
  settingsPatchSchema,
  settingsViewSchema,
  type Warning,
} from '@ffbeacon/contract';
import { loadConfig } from '../../infra/config';
import { AppError } from '../../infra/errors';
import { writeJsonAtomic } from '../../infra/fs-json';

export interface AppliedSettings {
  view: SettingsView;
  config: Config;
  restartRequired: boolean;
}

interface FieldIssue {
  field: string;
  reason: string;
}

/** Reads the on-disk config (creating defaults on first use) as the safe view. */
export function readSettings(configPath: string): SettingsView {
  const loaded = loadConfig(configPath);
  return viewOf(configPath, loaded.config, loaded.warnings);
}

/**
 * Validates and merges only the human-editable keys into `config.json`.
 * Unknown keys already in the file are preserved, and a broken file is never
 * overwritten: the human is asked to fix it first.
 */
export function applySettings(configPath: string, input: unknown): AppliedSettings {
  const parsed = settingsPatchSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(
      'parameter_invalid',
      'Some settings are not valid.',
      'Fix the highlighted fields; see `config get` for the current values.',
      {
        fields: parsed.error.issues.map((issue) => ({
          field: issue.path.length > 0 ? issue.path.map(String).join('.') : 'body',
          reason: issue.code,
        })),
      },
    );
  }

  const raw = readRaw(configPath);
  const previous = configSchema.safeParse(raw);
  if (!previous.success) {
    throw configInvalid();
  }
  const patch = parsed.data;
  const fields = validatePaths(patch);
  if (fields.length > 0) {
    throw new AppError(
      'parameter_invalid',
      'Some settings point at files or directories that cannot be used.',
      'Use an existing absolute path, or clear the field to use the default.',
      { fields },
    );
  }

  mergeSection(raw, 'ffmpeg', patch.ffmpeg);
  mergeSection(raw, 'execution', patch.execution);
  mergeSection(raw, 'output', patch.output);

  const next = configSchema.safeParse(raw);
  if (!next.success) {
    throw configInvalid();
  }
  writeJsonAtomic(configPath, raw);

  const restartRequired =
    previous.data.ffmpeg.path !== next.data.ffmpeg.path ||
    previous.data.ffmpeg.ffprobe_path !== next.data.ffmpeg.ffprobe_path;

  return {
    view: viewOf(configPath, next.data, []),
    config: next.data,
    restartRequired,
  };
}

function viewOf(configPath: string, config: Config, warnings: Warning[]): SettingsView {
  return settingsViewSchema.parse({
    path: configPath,
    schema: 1,
    ffmpeg: {
      path: config.ffmpeg.path,
      ffprobe_path: config.ffmpeg.ffprobe_path,
    },
    execution: {
      trial_concurrency: config.execution.trial_concurrency,
      render_concurrency: config.execution.render_concurrency,
      max_temp_bytes: config.execution.max_temp_bytes,
    },
    output: { default_dir: config.output.default_dir },
    warnings,
  });
}

/** A broken config is a deliberate stop, not a silent reset. */
function readRaw(configPath: string): Record<string, unknown> {
  if (!existsSync(configPath)) {
    return structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>;
  }
  try {
    const text = readFileSync(configPath, 'utf8');
    const value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown;
    if (!isPlainObject(value)) {
      throw configInvalid();
    }
    return value;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw configInvalid();
  }
}

function mergeSection(
  raw: Record<string, unknown>,
  key: 'ffmpeg' | 'execution' | 'output',
  patch: Record<string, unknown> | undefined,
): void {
  if (patch === undefined) {
    return;
  }
  const base = isPlainObject(raw[key]) ? (raw[key] as Record<string, unknown>) : {};
  const defined = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  );
  raw[key] = { ...base, ...defined };
}

function validatePaths(patch: SettingsPatch): FieldIssue[] {
  const fields: FieldIssue[] = [];
  for (const [key, label] of [
    ['path', 'ffmpeg.path'],
    ['ffprobe_path', 'ffmpeg.ffprobe_path'],
  ] as const) {
    const value = patch.ffmpeg?.[key];
    if (value === undefined || value === null) {
      continue;
    }
    if (!isFile(value)) {
      fields.push({ field: label, reason: 'not_a_file' });
    }
  }

  const dir = patch.output?.default_dir;
  if (dir !== undefined && dir !== null) {
    if (!isAbsolute(dir)) {
      fields.push({ field: 'output.default_dir', reason: 'not_absolute' });
    } else if (!isDirectory(dir)) {
      fields.push({ field: 'output.default_dir', reason: 'not_a_directory' });
    } else if (!isWritable(dir)) {
      fields.push({ field: 'output.default_dir', reason: 'not_writable' });
    }
  }
  return fields;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isWritable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function configInvalid(): AppError {
  return new AppError(
    'config_invalid',
    'config.json could not be read or updated.',
    'Fix config.json manually (or delete it to start from defaults), then retry.',
    { reason: 'config_unreadable' },
  );
}
