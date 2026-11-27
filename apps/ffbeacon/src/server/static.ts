import { existsSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';

/** A file found under the web root, tagged with the MIME family it resolves to. */
export interface WebAsset {
  response: Response;
  /**
   * True when the response is an HTML document. Callers must treat every such
   * file as the SPA shell, whatever spelling of the path resolved to it.
   */
  html: boolean;
}

/**
 * Serves a file from the web root. Returns null when the path escapes the root
 * or does not exist.
 */
export async function readWebAsset(webRoot: string, requestPath: string): Promise<WebAsset | null> {
  const root = resolve(webRoot);
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) {
    return null;
  }
  const candidate = resolve(root, `.${decoded.startsWith('/') ? decoded : `/${decoded}`}`);
  if (candidate !== root && !candidate.startsWith(root + sep)) {
    return null;
  }
  const file = Bun.file(candidate);
  if (!(await file.exists())) {
    return null;
  }
  // Embedded assets do not expose stat() in the compiled binary; `exists()`
  // plus the path containment check is enough for a read-only asset server.
  const response = new Response(file);
  const relative = candidate
    .slice(root.length)
    .replace(/^[\\/]+/, '')
    .split(sep)
    .join('/');
  // The MIME family, not the requested spelling, decides how a file is cached:
  // `/index%2Ehtml`, `//index.html` and `/assets/../index.html` all resolve to
  // the SPA shell and must never be sent as an immutable asset.
  const html = (response.headers.get('content-type') ?? '').toLowerCase().startsWith('text/html');
  let cache = 'no-cache';
  if (html) {
    cache = 'no-store';
  } else if (relative.startsWith('assets/')) {
    // Vite fingerprints everything under assets/.
    cache = 'public, max-age=31536000, immutable';
  }
  response.headers.set('Cache-Control', cache);
  return { response, html };
}

export function looksLikeAsset(requestPath: string): boolean {
  return extname(requestPath) !== '';
}

export function webIndexPath(webRoot: string): string {
  return join(webRoot, 'index.html');
}

export function webAssetsReady(webRoot: string): boolean {
  return existsSync(webIndexPath(webRoot));
}
