import { existsSync, readFileSync } from 'node:fs';
import { type Config, configSchema, DEFAULT_CONFIG, type Warning } from '@ffbeacon/contract';
import { writeJsonAtomic } from './fs-json';

export interface LoadedConfig {
  config: Config;
  warnings: Warning[];
  created: boolean;
}

/**
 * Reads config.json once at startup (interface.md §4.6). A broken or unknown
 * file never blocks boot: defaults are used and a warning is surfaced through
 * `info.config.warnings`.
 */
export function loadConfig(configPath: string): LoadedConfig {
  if (!existsSync(configPath)) {
    writeJsonAtomic(configPath, DEFAULT_CONFIG);
    return { config: structuredClone(DEFAULT_CONFIG), warnings: [], created: true };
  }

  let text: string;
  try {
    text = readFileSync(configPath, 'utf8');
  } catch {
    // The raw error carries the absolute path; keep the public warning generic.
    return {
      config: structuredClone(DEFAULT_CONFIG),
      warnings: [
        {
          code: 'config_invalid',
          message: 'config.json could not be read; defaults are in effect.',
        },
      ],
      created: false,
    };
  }

  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try {
    const parsed = configSchema.safeParse(JSON.parse(withoutBom));
    if (!parsed.success) {
      return {
        config: structuredClone(DEFAULT_CONFIG),
        warnings: [
          {
            code: 'config_invalid',
            message: `config.json does not match the known schema; defaults are in effect (${parsed.error.issues[0]?.path.join('.') ?? 'schema'}).`,
          },
        ],
        created: false,
      };
    }
    return { config: parsed.data, warnings: [], created: false };
  } catch {
    return {
      config: structuredClone(DEFAULT_CONFIG),
      warnings: [
        {
          code: 'config_invalid',
          message: 'config.json is not valid JSON; defaults are in effect.',
        },
      ],
      created: false,
    };
  }
}
