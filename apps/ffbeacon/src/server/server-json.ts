import { existsSync, readFileSync } from 'node:fs';
import { type ServerFile, serverFileSchema } from '@ffbeacon/contract';
import { writeJsonAtomic } from './fs-json';

export function writeServerFile(filePath: string, info: ServerFile): void {
  writeJsonAtomic(filePath, info);
}

export function readServerFile(filePath: string): ServerFile | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    const parsed = serverFileSchema.safeParse(JSON.parse(readFileSync(filePath, 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function serverUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}
