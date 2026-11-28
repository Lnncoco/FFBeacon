import { afterAll, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashFileSampled } from '../src/server/hash';

const dir = mkdtempSync(join(tmpdir(), 'ffbeacon-hash-'));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(name: string, bytes: Uint8Array): string {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

describe('sampled fingerprint', () => {
  test('small files are hashed whole', async () => {
    const a = write('small-a.bin', new Uint8Array(1024).fill(1));
    const b = write('small-b.bin', new Uint8Array(1024).fill(2));
    expect(await hashFileSampled(a)).toBe(await hashFileSampled(a));
    expect(await hashFileSampled(a)).not.toBe(await hashFileSampled(b));
  });

  test('copies of a large file share a fingerprint', async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = index % 251;
    }
    const original = write('large.bin', bytes);
    const copy = join(dir, 'large-copy.bin');
    copyFileSync(original, copy);
    expect(await hashFileSampled(copy)).toBe(await hashFileSampled(original));
  });

  test('exactly four samples are still read whole', async () => {
    const bytes = new Uint8Array(4 * 1024 * 1024);
    const original = write('edge-exact.bin', bytes);
    const before = await hashFileSampled(original);
    bytes[bytes.length - 1] = 7;
    const edited = write('edge-exact-edited.bin', bytes);
    expect(before.startsWith('v2:')).toBe(true);
    expect(await hashFileSampled(edited)).not.toBe(before);
  });

  test('one byte past the whole-file branch switches to sampling', async () => {
    const bytes = new Uint8Array(4 * 1024 * 1024 + 1);
    const original = write('edge-plus-one.bin', bytes);
    const copy = join(dir, 'edge-plus-one-copy.bin');
    copyFileSync(original, copy);
    expect(await hashFileSampled(copy)).toBe(await hashFileSampled(original));
  });

  test('a change outside the samples is a known blind spot', async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024);
    const original = write('outside-a.bin', bytes);
    const before = await hashFileSampled(original);

    // 1.2 MiB sits after the head sample and before the interior one; the
    // trade-off of sampling is that such a change is not part of the digest.
    bytes[Math.floor(1.2 * 1024 * 1024)] = 255;
    const edited = write('outside-b.bin', bytes);
    expect(await hashFileSampled(edited)).toBe(before);
  });

  test('a change inside any sample changes the fingerprint', async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024);
    const original = write('edit-a.bin', bytes);
    const before = await hashFileSampled(original);

    // One byte in the middle third, outside an untouched copy's head sample.
    bytes[Math.floor(bytes.length / 2)] = 255;
    const edited = write('edit-b.bin', bytes);
    expect(await hashFileSampled(edited)).not.toBe(before);
  });
});
