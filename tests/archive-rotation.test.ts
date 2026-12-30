import { readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fileTransport from '../src/transport';
import { closeTransport, createLogDirectory } from './fixtures';

const base = 'log-2026-03-15';
const line = '{"msg":"abc"}\n';
const maxFileSizeMB = Buffer.byteLength(line) / 1024 / 1024;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 2, 15, 12));
});
afterEach(() => {
  vi.useRealTimers();
});

it('archives a full segment before maxFiles evicts it from the log directory', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = createLogDirectory();
  const transport = fileTransport({
    logDirectory,
    archiveDirectory,
    maxFileSizeMB,
    maxFiles: 1,
    bufferSize: 1,
    archiveOnRotation: true,
    archiveFormat: 'tar',
  });
  transport.write(line.repeat(2));
  try {
    await vi.waitFor(() => {
      expect(readdirSync(archiveDirectory)).toEqual([base + '.tar']);
    });
    const archive = readFileSync(join(archiveDirectory, base + '.tar'));
    expect(archive.subarray(512, 512 + line.length).toString()).toBe(line);
    transport.write(line);
  } finally {
    await closeTransport(transport);
  }
  expect(readdirSync(archiveDirectory)).toEqual([base + '-1.tar']);
  expect(readdirSync(logDirectory)).toEqual([base + '-2.log']);
});

it('keeps the previous day in a separate archive with maxFiles one', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = createLogDirectory();
  writeFileSync(join(logDirectory, base + '.log'), line);
  const transport = fileTransport({
    logDirectory,
    archiveDirectory,
    archiveOnRotation: true,
    maxFiles: 1,
  });
  vi.setSystemTime(new Date(2026, 2, 16, 1));
  transport.write(line);
  await closeTransport(transport);
  expect(readdirSync(archiveDirectory)).toEqual([base + '.zip']);
  expect(readdirSync(logDirectory)).toEqual(['log-2026-03-16.log']);
});

it('reapplies the archive directory limit after close', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = createLogDirectory();
  for (const day of [11, 12]) {
    writeFileSync(
      join(archiveDirectory, 'log-2026-03-' + day + '.zip'),
      'older',
    );
  }
  writeFileSync(join(logDirectory, 'log-2026-03-14.log'), line);
  const transport = fileTransport({
    logDirectory,
    archiveDirectory,
    maxFiles: 2,
  });
  await closeTransport(transport);
  expect(readdirSync(archiveDirectory).sort()).toEqual([
    'log-2026-03-12.zip',
    'log-2026-03-14.zip',
  ]);
});
