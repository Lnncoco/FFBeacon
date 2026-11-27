import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  API_INFO_PATH,
  DEFAULT_PORT,
  genericEnvelopeSchema,
  type PublicInfoData,
  publicInfoSchema,
  type ServerFile,
} from '@ffbeacon/contract';
import { dataPaths, resolveDataDir, resolveExecutableDir } from '../server/paths';
import { readServerFile } from '../server/server-json';

/** One `server.json` on disk, in lookup priority order. */
export interface ServerCandidate {
  file: ServerFile;
  url: string;
}

/** Static lookup result: candidates only, no network yet. */
export interface ServerDiscovery {
  /** Normalized `FFBEACON_SERVER` URL, when the variable is set. */
  envUrl: string | null;
  candidates: ServerCandidate[];
  /** Data directories probed for server.json, in priority order. */
  dataDirs: string[];
}

/** A verified live instance plus the token from its own server.json. */
export interface ServerLocation {
  url: string;
  token: string;
  source: 'env' | 'server.json';
  dataDirs: string[];
}

/** Candidate identity exposed in errors; never carries the token. */
export interface CandidateSummary {
  url: string;
  pid: number;
  boot_id: string;
}

export type ServerResolution =
  | { status: 'found'; server: ServerLocation }
  | {
      status: 'unauthorized';
      url: string;
      source: 'env' | 'server.json' | 'default';
      dataDirs: string[];
    }
  | {
      status: 'unreachable';
      url: string | null;
      candidates: CandidateSummary[];
      dataDirs: string[];
    };

export interface DiscoveryInput {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  home?: string;
  execDir?: string;
  portable?: boolean;
  markerExists?: (path: string) => boolean;
}

/** Returns the public `/api/info` payload, or null when nothing answers. */
export type ServerProbe = (url: string) => Promise<PublicInfoData | null>;

/**
 * interface.md §4.3 lookup order: FFBEACON_SERVER -> server.json -> default
 * port. Both the portable data directory (next to the executable) and the
 * per-user data directory are searched, so an instance started with
 * `--portable` (or with a `portable.marker`) is found from any working
 * directory. The token is only ever read from server.json.
 */
export function discoverServer(input: DiscoveryInput = {}): ServerDiscovery {
  const env = input.env ?? process.env;
  const dataDirs = candidateDataDirs(input);
  const candidates: ServerCandidate[] = [];
  for (const dir of dataDirs) {
    const file = readServerFile(dataPaths(dir).serverFile);
    if (file) {
      candidates.push({ file, url: `http://127.0.0.1:${file.port}` });
    }
  }

  const explicit = env.FFBEACON_SERVER?.trim();
  return {
    envUrl: explicit ? normalizeBaseUrl(explicit) : null,
    candidates,
    dataDirs,
  };
}

/**
 * Probes every candidate with the public `/api/info` and adopts the first one
 * whose live `boot_id` and pid match its own server.json. A stale file in the
 * default data directory therefore no longer shadows a live portable instance,
 * and a token is never sent to a process it does not belong to.
 *
 * `FFBEACON_SERVER` goes through the same check: the URL is probed first and
 * the token is taken from the server.json describing exactly that boot. A live
 * service with no matching file is reported as `unauthorized`, not as down.
 */
export async function resolveServer(
  input: DiscoveryInput = {},
  probe: ServerProbe = probePublicInfo,
): Promise<ServerResolution> {
  const discovery = discoverServer(input);
  const tried = discovery.candidates.map(summary);

  if (discovery.envUrl) {
    const url = discovery.envUrl;
    const info = await probe(url);
    if (!info) {
      return { status: 'unreachable', url, candidates: tried, dataDirs: discovery.dataDirs };
    }
    const match = discovery.candidates.find(
      (candidate) =>
        candidate.file.boot_id === info.server.boot_id && candidate.file.pid === info.server.pid,
    );
    if (!match) {
      return { status: 'unauthorized', url, source: 'env', dataDirs: discovery.dataDirs };
    }
    return {
      status: 'found',
      server: { url, token: match.file.token, source: 'env', dataDirs: discovery.dataDirs },
    };
  }

  let liveUrl: string | null = null;
  for (const candidate of discovery.candidates) {
    const info = await probe(candidate.url);
    if (!info) {
      continue;
    }
    liveUrl ??= candidate.url;
    if (info.server.boot_id === candidate.file.boot_id && info.server.pid === candidate.file.pid) {
      return {
        status: 'found',
        server: {
          url: candidate.url,
          token: candidate.file.token,
          source: 'server.json',
          dataDirs: discovery.dataDirs,
        },
      };
    }
  }

  if (liveUrl) {
    return {
      status: 'unauthorized',
      url: liveUrl,
      source: 'server.json',
      dataDirs: discovery.dataDirs,
    };
  }

  // Nothing on disk answered; a service may still be running on the default
  // port without a server.json we can read (no token available then).
  const defaultUrl = `http://127.0.0.1:${DEFAULT_PORT}`;
  if (await probe(defaultUrl)) {
    return {
      status: 'unauthorized',
      url: defaultUrl,
      source: 'default',
      dataDirs: discovery.dataDirs,
    };
  }
  return {
    status: 'unreachable',
    url: defaultUrl,
    candidates: tried,
    dataDirs: discovery.dataDirs,
  };
}

export const probePublicInfo: ServerProbe = async (url) => {
  try {
    const response = await fetch(`${url}${API_INFO_PATH}`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) {
      return null;
    }
    const envelope = genericEnvelopeSchema.safeParse(await response.json());
    if (!envelope.success || !envelope.data.ok) {
      return null;
    }
    const info = publicInfoSchema.safeParse(envelope.data.data);
    return info.success ? info.data : null;
  } catch {
    return null;
  }
};

function summary(candidate: ServerCandidate): CandidateSummary {
  return {
    url: candidate.url,
    pid: candidate.file.pid,
    boot_id: candidate.file.boot_id,
  };
}

/**
 * Data directories in lookup order. A `--portable` request or an on-disk
 * `portable.marker` puts the executable-adjacent directory first; otherwise
 * the per-user directory wins, with the portable one still as a fallback for
 * an instance that was started with an explicit `--portable`.
 */
export function candidateDataDirs(input: DiscoveryInput = {}): string[] {
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  const home = input.home ?? homedir();
  const execDir = input.execDir ?? defaultExecDir();
  const shared = { platform, env, home, execDir, markerExists: input.markerExists };
  const portableDir = resolveDataDir({ ...shared, portable: true });
  const defaultDir = resolveDataDir({ ...shared, portable: false });
  const markerPresent = (input.markerExists ?? existsSync)(join(execDir, 'portable.marker'));
  const ordered =
    input.portable === true || markerPresent
      ? [portableDir, defaultDir]
      : [defaultDir, portableDir];
  return ordered.filter((dir, index) => ordered.indexOf(dir) === index);
}

/** Compiled binaries use the exe directory; `bun run src/main.ts` uses the app. */
export function defaultExecDir(): string {
  return resolveExecutableDir(process.execPath, join(import.meta.dir, '..', '..'));
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `http://${trimmed}`;
}
