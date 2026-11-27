/**
 * `-progress pipe:1` key=value stream parser (design.md §6 `进度`).
 *
 * ffmpeg writes one block of `key=value` lines per interval and closes each
 * block with `progress=continue|end`. Only the completion line advances the
 * snapshot, so a half-written block never leaks a partial value.
 *
 * Negative values, `N/A` and values above 100% are ignored: the previous
 * snapshot stays until a sane one arrives.
 */

export interface ProgressState {
  /** 0..1 of the trimmed output duration; `null` until a sane sample arrives. */
  progress: number | null;
  /** Encoder speed multiplier (2.1 == 2.1x encoding speed). */
  speed: number | null;
  output_bytes: number | null;
  ended: boolean;
}

export interface ProgressTracker {
  /** Consumes one stdout line; true when a complete progress block arrived. */
  consume(line: string): boolean;
  state(): ProgressState;
}

export function createProgressTracker(durationMs: number | null): ProgressTracker {
  const snapshot: ProgressState = {
    progress: null,
    speed: null,
    output_bytes: null,
    ended: false,
  };

  let outTimeUs: number | null = null;
  let outTimeMs: number | null = null;
  let speed: number | null = null;
  let totalSize: number | null = null;

  return {
    consume(line: string): boolean {
      const pair = parseProgressLine(line);
      if (!pair) {
        return false;
      }
      switch (pair.key) {
        case 'out_time_us':
          outTimeUs = nonNegativeNumber(pair.value);
          break;
        case 'out_time_ms':
          outTimeMs = nonNegativeNumber(pair.value);
          break;
        case 'speed':
          speed = parseSpeed(pair.value);
          break;
        case 'total_size':
          totalSize = nonNegativeInteger(pair.value);
          break;
        case 'progress': {
          // `out_time_ms` is historically microseconds as well; prefer the
          // explicitly named microsecond key when ffmpeg reports both.
          const micros = outTimeUs ?? outTimeMs;
          if (micros !== null && durationMs !== null && durationMs > 0) {
            const fraction = micros / 1000 / durationMs;
            if (Number.isFinite(fraction) && fraction >= 0 && fraction <= 1) {
              snapshot.progress = Number(fraction.toFixed(4));
            }
          }
          if (speed !== null) {
            snapshot.speed = speed;
          }
          if (totalSize !== null) {
            snapshot.output_bytes = totalSize;
          }
          if (pair.value === 'end') {
            snapshot.ended = true;
            snapshot.progress = 1;
          }
          outTimeUs = null;
          outTimeMs = null;
          speed = null;
          totalSize = null;
          return true;
        }
        default:
          break;
      }
      return false;
    },
    state(): ProgressState {
      return { ...snapshot };
    },
  };
}

export interface ProgressPair {
  key: string;
  value: string;
}

/** `out_time_us=123000` -> `{key:'out_time_us',value:'123000'}`. */
export function parseProgressLine(line: string): ProgressPair | null {
  const trimmed = line.trim();
  if (trimmed === '') {
    return null;
  }
  const equals = trimmed.indexOf('=');
  if (equals <= 0) {
    return null;
  }
  const key = trimmed.slice(0, equals);
  if (!/^[a-z0-9_]+$/.test(key)) {
    return null;
  }
  return { key, value: trimmed.slice(equals + 1).trim() };
}

/** `N/A` -> null, `-1` -> null, `2.1x` -> 2.1. */
export function parseSpeed(value: string): number | null {
  const raw = value.trim();
  if (raw === '' || raw.toUpperCase() === 'N/A') {
    return null;
  }
  const match = raw.match(/^(-?\d+(?:\.\d+)?)x?$/);
  if (!match) {
    return null;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function nonNegativeNumber(value: string): number | null {
  const raw = value.trim();
  if (raw === '' || raw.toUpperCase() === 'N/A') {
    return null;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function nonNegativeInteger(value: string): number | null {
  const parsed = nonNegativeNumber(value);
  return parsed === null ? null : Math.floor(parsed);
}
