/**
 * Full-file SHA-256, streamed so a multi-gigabyte source never lands in memory.
 * The hash is only accepted when every chunk was read; callers fail open (treat
 * the file as a new source / report `input_unreadable`) instead of storing a
 * truncated digest.
 */
export async function hashFileSha256(filePath: string): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');
  const stream = Bun.file(filePath).stream();
  for await (const chunk of stream) {
    hasher.update(chunk);
  }
  return hasher.digest('hex');
}
