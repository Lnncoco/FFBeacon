export interface DropPayload {
  text: string;
  uriList: string;
  fileCount: number;
}

export type DroppedPath =
  | { kind: 'path'; path: string }
  | { kind: 'files-only' }
  | { kind: 'multiple' }
  | { kind: 'none' };

/**
 * Browsers never expose the absolute path of a dropped `File`, so the only
 * usable drop content is path text: `text/uri-list` file URIs or a plain-text
 * path (Explorer "Copy as path", address bars, editors). A bare `Files` drop is
 * reported separately so the UI can explain the browser limitation.
 */
export function parseDroppedPath(payload: DropPayload): DroppedPath {
  const uriPaths = payload.uriList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map(pathFromFileUri)
    .filter((value): value is string => value !== null);
  if (uriPaths.length > 1) {
    return { kind: 'multiple' };
  }
  if (uriPaths.length === 1) {
    return { kind: 'path', path: uriPaths[0] as string };
  }

  const lines = payload.text
    .split(/\r?\n/)
    .map((line) => unquote(line.trim()))
    .filter((line) => line !== '');
  if (lines.length > 1) {
    return { kind: 'multiple' };
  }
  if (lines.length === 1) {
    const line = lines[0] as string;
    const fromUri = pathFromFileUri(line);
    if (fromUri !== null) {
      return { kind: 'path', path: fromUri };
    }
    if (looksLikePath(line)) {
      return { kind: 'path', path: line };
    }
  }

  return payload.fileCount > 0 ? { kind: 'files-only' } : { kind: 'none' };
}

/** `file:///D:/clips/a%20b.mp4` and `file://nas/media/a.mp4` to native paths. */
export function pathFromFileUri(raw: string): string | null {
  if (!/^file:/i.test(raw)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    pathname = url.pathname;
  }
  if (url.hostname !== '') {
    return `\\\\${url.hostname}${pathname.replaceAll('/', '\\')}`;
  }
  if (/^\/[a-zA-Z]:(\/|$)/.test(pathname)) {
    return pathname.slice(1).replaceAll('/', '\\');
  }
  return pathname === '' ? null : pathname;
}

function looksLikePath(value: string): boolean {
  return (
    /^[a-zA-Z]:[\\/]/.test(value) ||
    value.startsWith('\\\\') ||
    value.startsWith('//') ||
    value.startsWith('/') ||
    value.startsWith('~')
  );
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote)) {
      return value.slice(1, -1).trim();
    }
  }
  return value;
}
