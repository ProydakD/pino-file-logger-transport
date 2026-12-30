import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'fs';
import { join, sep } from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fileTransport from '../src/transport';
import { closeTransport, createLogDirectory } from './fixtures';

vi.mock('fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs')>();
  return { ...fs, unlinkSync: vi.fn(fs.unlinkSync) };
});

const day = 'log-2026-03-15';
const megabyte = 1024 * 1024;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 2, 15, 12));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('shares a byte budget across both directories and protects the active log', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = createLogDirectory();
  const options = {
    logDirectory,
    archiveDirectory,
    maxTotalSizeMB: 10 / megabyte,
    archiveFormat: 'none',
  } as const;
  writeFileSync(join(archiveDirectory, 'log-2026-03-10.zip'), '1234');
  writeFileSync(
    join(archiveDirectory, 'log-other-2026-03-10.zip'),
    'unmanaged',
  );
  writeFileSync(join(logDirectory, 'log-2026-03-11.log'), '12345');
  writeFileSync(join(logDirectory, day + '.log'), '123');
  const transport = fileTransport(options);
  const archivesAfterStartup = readdirSync(archiveDirectory);
  await closeTransport(transport);
  expect(archivesAfterStartup).toEqual(['log-other-2026-03-10.zip']);
  await closeTransport(fileTransport(options));
  expect(readdirSync(logDirectory).sort()).toEqual([
    'log-2026-03-11.log',
    day + '.log',
  ]);
});

it('measures archives after compression and applies the count limit first', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = createLogDirectory();
  writeFileSync(join(archiveDirectory, 'log-2026-03-09.zip'), '123');
  writeFileSync(join(archiveDirectory, 'log-2026-03-10.zip'), '123');
  writeFileSync(join(logDirectory, 'log-2026-03-14.log'), 'abc');
  const transport = fileTransport({
    logDirectory,
    archiveDirectory,
    maxFiles: 2,
    maxTotalSizeMB: 2048 / megabyte,
    archiveFormat: 'tar',
  });
  await closeTransport(transport);
  expect(readdirSync(archiveDirectory)).toEqual(['log-2026-03-14.tar']);
});

it('counts aliases only once and keeps the active log even above the limit', async () => {
  const logDirectory = createLogDirectory();
  const active = join(logDirectory, day + '.log');
  const old = 'log-2026-03-14.zip';
  writeFileSync(active, '123');
  writeFileSync(join(logDirectory, old), '12');
  const transport = fileTransport({
    logDirectory,
    archiveDirectory: logDirectory + sep + '.',
    maxTotalSizeMB: 5 / megabyte,
    archiveFormat: 'none',
  });
  expect(readdirSync(logDirectory)).toContain(old);
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  transport.write('{"msg":"abc"}\n');
  await closeTransport(transport);
  expect(readFileSync(active, 'utf8')).toBe('123\n{"msg":"abc"}\n');
  expect(readdirSync(logDirectory)).toEqual([day + '.log']);
  expect(warning).toHaveBeenCalledWith(
    expect.stringContaining('maxTotalSizeMB'),
    expect.any(String),
  );
});

it('counts the missing LF when a batch crosses the shared budget', async () => {
  const logDirectory = createLogDirectory();
  const active = join(logDirectory, day + '.log');
  const line = '{"msg":"abc"}\n';
  writeFileSync(active, '123');
  writeFileSync(join(logDirectory, 'log-2026-03-14.zip'), '12');
  const transport = fileTransport({
    logDirectory,
    maxTotalSizeMB: (5 + line.length) / megabyte,
    bufferSize: 1,
  });
  try {
    transport.write(line);
    await vi.waitFor(() => {
      expect(readdirSync(logDirectory)).toEqual([day + '.log']);
    });
    expect(readFileSync(active, 'utf8')).toBe('123\n' + line);
  } finally {
    await closeTransport(transport);
  }
});

it('ignores a nonpositive budget', async () => {
  const logDirectory = createLogDirectory();
  const old = 'log-2026-03-14.zip';
  writeFileSync(join(logDirectory, old), 'archive');
  await closeTransport(fileTransport({ logDirectory, maxTotalSizeMB: 0 }));
  expect(readdirSync(logDirectory)).toContain(old);
});

it('evicts the oldest segments while the active file grows', async () => {
  const logDirectory = createLogDirectory();
  const line = '{"msg":"abc"}\n';
  const size = Buffer.byteLength(line) / megabyte;
  const transport = fileTransport({
    logDirectory,
    archiveFormat: 'none',
    maxFileSizeMB: size,
    maxTotalSizeMB: size * 2,
    bufferSize: 1,
  });
  transport.write(line.repeat(4));
  try {
    await vi.waitFor(() => {
      expect(readdirSync(logDirectory).sort()).toEqual([
        day + '-2.log',
        day + '-3.log',
      ]);
    });
  } finally {
    await closeTransport(transport);
  }
  expect(readFileSync(join(logDirectory, day + '-3.log'), 'utf8')).toBe(line);
});

it('stops eviction on a filesystem error and retries at the next cleanup', async () => {
  const logDirectory = createLogDirectory();
  const older = 'log-2026-03-10.zip';
  const recent = 'log-2026-03-11.zip';
  for (const name of [older, recent]) {
    writeFileSync(join(logDirectory, name), '1234');
  }
  const options = { logDirectory, maxTotalSizeMB: 5 / megabyte };
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(unlinkSync).mockImplementationOnce(() => {
    throw Object.assign(new Error('locked'), { code: 'EACCES' });
  });
  const transport = fileTransport(options);
  const files = readdirSync(logDirectory);
  await closeTransport(transport);
  expect(error).toHaveBeenCalled();
  expect(files).toEqual(expect.arrayContaining([older, recent]));
  expect(readdirSync(logDirectory).sort()).toEqual([recent, day + '.log']);
});
