import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { openTaskLog } from '../src/server/service/log-sink';
import { cleanupAll, tempDir } from './support';

afterEach(cleanupAll);

describe('bounded task log', () => {
  test('keeps the header, the head and the last lines with a truncation marker', async () => {
    const root = tempDir('ffbeacon-logsink-');
    const path = join(root, 't_bound.log');
    const sink = openTaskLog(path, ['HEADER build 0.2.0', 'argv ffmpeg -i in.mp4'], {
      headBytes: 1024,
      tailBytes: 256,
    });
    const encoder = new TextEncoder();
    for (let index = 0; index < 100; index += 1) {
      sink.write(encoder.encode(`line-${index.toString().padStart(3, '0')} ${'x'.repeat(48)}\n`));
    }
    await sink.end('===== exit 1');

    const text = readFileSync(path, 'utf8');
    expect(text.startsWith('HEADER build 0.2.0\nargv ffmpeg -i in.mp4\n')).toBe(true);
    expect(text).toContain('[log truncated:');
    expect(text).toContain('line-099');
    expect(text.trimEnd().endsWith('===== exit 1')).toBe(true);
    // Header + 1 KiB head + marker + 256 B tail + footer, not 100 lines.
    expect(statSync(path).size).toBeLessThan(2048);
  });

  test('a retry appends a new header instead of erasing the first attempt', async () => {
    const root = tempDir('ffbeacon-logsink-append-');
    const path = join(root, 't_retry.log');
    const first = openTaskLog(path, ['HEADER attempt 1']);
    first.write(new TextEncoder().encode('first attempt output\n'));
    await first.end();

    const second = openTaskLog(path, ['HEADER attempt 2'], { append: true });
    second.write(new TextEncoder().encode('second attempt output\n'));
    await second.end();

    const text = readFileSync(path, 'utf8');
    expect(text.indexOf('HEADER attempt 1')).toBeLessThan(text.indexOf('first attempt output'));
    expect(text.indexOf('first attempt output')).toBeLessThan(text.indexOf('HEADER attempt 2'));
    expect(text).toContain('second attempt output');
  });

  test('a body that fits in the head plus tail has no truncation marker', async () => {
    const root = tempDir('ffbeacon-logsink-small-');
    const path = join(root, 't_small.log');
    const sink = openTaskLog(path, ['HEADER'], { headBytes: 64, tailBytes: 64 });
    sink.write(new TextEncoder().encode('head-'.repeat(8)));
    sink.write(new TextEncoder().encode('tail-'.repeat(8)));
    await sink.end('===== exit 0');

    const text = readFileSync(path, 'utf8');
    expect(text).not.toContain('[log truncated');
    expect(text).toContain('tail-tail-');
  });

  test('the marker counts only omitted bytes, not the retained tail', async () => {
    const root = tempDir('ffbeacon-logsink-count-');
    const path = join(root, 't_count.log');
    const sink = openTaskLog(path, [], { headBytes: 32, tailBytes: 32 });
    sink.write(new Uint8Array(32).fill(0x41));
    // 100 bytes after the head, 32 of them retained as tail: 68 omitted.
    sink.write(new Uint8Array(100).fill(0x42));
    await sink.end();

    const text = readFileSync(path, 'utf8');
    expect(text).toContain(
      '[log truncated: 68 bytes omitted; kept first 32 bytes and last 32 bytes]',
    );
  });
});
