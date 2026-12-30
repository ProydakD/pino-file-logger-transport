import { once } from 'events';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { onTestFinished } from 'vitest';
import fileTransport from '../src/transport';

export function createLogDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'pino-file-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export async function closeTransport(
  transport: ReturnType<typeof fileTransport>,
) {
  const closed = once(transport, 'close');
  transport.end();
  await closed;
}
