import { closeSync, openSync, rmSync, writeSync } from 'node:fs';

/**
 * A task log is bounded at write time (interface.md §8): the head keeps the
 * run header, argv and early ffmpeg output, a small rolling tail keeps the
 * final/failing lines, and everything in between is dropped with an explicit
 * marker. Both readers benefit: an agent pages the file with `log`, a human
 * opens the same file and can still see why the last attempt failed.
 *
 * The file is written through a plain fd (not `Bun.file().writer()`, which
 * truncates on open) so a retried attempt appends to the same file.
 */
export const LOG_HEAD_BYTES = 4 * 1024 * 1024;
export const LOG_TAIL_BYTES = 128 * 1024;

export interface TaskLogSink {
  write(chunk: Uint8Array): void;
  /** Closes the file, appending the truncation marker, tail and a footer. */
  end(footer?: string): Promise<void>;
}

export interface TaskLogOptions {
  headBytes?: number;
  tailBytes?: number;
  /** Retries append to the same file so the first attempt stays inspectable. */
  append?: boolean;
}

export function openTaskLog(
  path: string,
  header: string[],
  options: TaskLogOptions = {},
): TaskLogSink {
  const headCap = options.headBytes ?? LOG_HEAD_BYTES;
  const tailCap = options.tailBytes ?? LOG_TAIL_BYTES;
  if (!options.append) {
    try {
      rmSync(path, { force: true });
    } catch {
      // The open below reports the real permission/path problem.
    }
  }
  const fd = openSync(path, options.append ? 'a' : 'w');
  const encoder = new TextEncoder();
  let head = 0;
  let dropped = 0;
  const tail: Uint8Array[] = [];
  let tailBytes = 0;
  let closed = false;
  let failed = false;

  const writeFd = (bytes: Uint8Array): void => {
    let offset = 0;
    while (offset < bytes.length) {
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
    }
  };
  const writeHead = (bytes: Uint8Array): void => {
    writeFd(bytes);
    head += bytes.length;
  };
  const rememberTail = (bytes: Uint8Array): void => {
    dropped += bytes.length;
    tail.push(bytes.slice());
    tailBytes += bytes.length;
    while (tailBytes > tailCap && tail.length > 1) {
      const first = tail.shift();
      if (first) {
        tailBytes -= first.length;
      }
    }
    if (tailBytes > tailCap && tail.length === 1) {
      const only = tail[0];
      if (only) {
        const cut = only.subarray(only.length - tailCap);
        tail[0] = cut;
        tailBytes = cut.length;
      }
    }
  };

  if (header.length > 0) {
    try {
      writeHead(encoder.encode(`${header.join('\n')}\n`));
    } catch (error) {
      // Without a header there is no usable log; report it as an open failure
      // instead of leaking the fd.
      try {
        closeSync(fd);
      } catch {
        // The open error is the useful one.
      }
      throw error;
    }
  }

  return {
    write(chunk: Uint8Array): void {
      // A full disk must never stall the encoder: stop writing, keep draining.
      if (closed || failed || chunk.length === 0) {
        return;
      }
      try {
        let rest = chunk;
        if (head < headCap) {
          const room = headCap - head;
          if (chunk.length <= room) {
            writeHead(chunk);
            return;
          }
          writeHead(chunk.subarray(0, room));
          rest = chunk.subarray(room);
        }
        rememberTail(rest);
      } catch {
        failed = true;
      }
    },
    async end(footer?: string): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      try {
        if (!failed) {
          // `dropped` counts every byte after the head, including the tail that
          // is still kept; only the difference was actually omitted.
          const omitted = dropped - tailBytes;
          if (omitted > 0) {
            writeFd(
              encoder.encode(
                `\n[log truncated: ${omitted} bytes omitted; kept first ${sizeLabel(headCap)} and last ${sizeLabel(tailCap)}]\n`,
              ),
            );
          }
          if (tailBytes > 0) {
            const combined = concat(tail, tailBytes);
            const newline = combined.indexOf(0x0a);
            // After a truncation start on a line boundary so the retained tail
            // is readable; when nothing was dropped keep every byte.
            const body =
              omitted > 0 && newline >= 0 && newline + 1 < combined.length
                ? combined.subarray(newline + 1)
                : combined;
            if (body.length > 0) {
              writeFd(body);
            }
          }
          if (footer !== undefined) {
            writeFd(encoder.encode(`\n${footer}\n`));
          }
        }
      } catch {
        // The truncation marker must never change the task result.
      }
      try {
        closeSync(fd);
      } catch {
        // A failed close leaves a short log; the task state is already decided.
      }
    },
  };
}

function concat(parts: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) {
    return `${bytes / (1024 * 1024)} MiB`;
  }
  if (bytes >= 1024 && bytes % 1024 === 0) {
    return `${bytes / 1024} KiB`;
  }
  return `${bytes} bytes`;
}
