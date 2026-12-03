export const FINGERPRINT_VERSION = 'v2';

const SAMPLE_BYTES = 1024 * 1024;
const SAMPLE_COUNT = 4;

/**
 * Content fingerprint for dedupe: byte size plus four 1 MiB samples (head,
 * two interior thirds, tail), SHA-256 over the lot. Reading a multi-gigabyte
 * source end to end made the first probe of a file — or a folder — take
 * minutes on a local disk and far longer on a network share. Sampling keeps a
 * copy of the same bytes recognizable at disk speed. Files no larger than the
 * samples are read whole; a short read throws instead of storing a partial
 * digest.
 *
 * The `v2:` prefix marks the sampling scheme. Rows written before it hold a
 * full-file digest and are upgraded in place by the next probe.
 */
export async function hashFileSampled(filePath: string): Promise<string> {
  const file = Bun.file(filePath);
  const size = file.size;
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(`size:${size}\n`);

  if (size <= SAMPLE_BYTES * SAMPLE_COUNT) {
    for await (const chunk of file.stream()) {
      hasher.update(chunk);
    }
    return `${FINGERPRINT_VERSION}:${hasher.digest('hex')}`;
  }

  const tail = size - SAMPLE_BYTES;
  const offsets = [0, Math.floor(size / 3), Math.floor((size * 2) / 3), tail];
  for (const offset of offsets) {
    const chunk = new Uint8Array(await file.slice(offset, offset + SAMPLE_BYTES).arrayBuffer());
    if (chunk.byteLength !== SAMPLE_BYTES) {
      throw new Error(`short read at ${offset} of ${filePath}`);
    }
    hasher.update(chunk);
  }
  return `${FINGERPRINT_VERSION}:${hasher.digest('hex')}`;
}

/** True when a stored fingerprint was computed by the current scheme. */
export function isCurrentFingerprint(value: string | null): boolean {
  return value?.startsWith(`${FINGERPRINT_VERSION}:`) ?? false;
}
