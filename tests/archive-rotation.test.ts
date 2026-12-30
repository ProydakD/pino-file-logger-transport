import fs, { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'fs';
import { unlink } from 'fs/promises';
import { join } from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fileTransport from '../src/transport';
import { closeTransport, createLogDirectory } from './fixtures';

vi.mock('fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs')>();
  return { ...fs, unlinkSync: vi.fn(fs.unlinkSync) };
});

vi.mock('fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs/promises')>();
  return { ...fs, unlink: vi.fn(fs.unlink) };
});

const base = 'log-2026-03-15';
const line = '{"msg":"abc"}\n';
const maxFileSizeMB = Buffer.byteLength(line) / 1024 / 1024;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 2, 15, 12));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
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

it('cleans archives at startup, rotation and close while an old log is locked', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = createLogDirectory();
  const locked = join(logDirectory, 'log-2026-03-11.log');
  writeFileSync(locked, line);
  writeFileSync(join(archiveDirectory, 'log-2026-03-10.zip'), 'expired');
  const busy = Object.assign(new Error('locked'), { code: 'EBUSY' });
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  // The same external lock affects both cleanup and source removal at close.
  vi.mocked(unlinkSync).mockImplementation((path) => {
    if (path === locked) throw busy;
    fs.unlinkSync(path);
  });
  vi.mocked(unlink).mockImplementation(async (path) => {
    if (path === locked) throw busy;
    await fs.promises.unlink(path);
  });
  const options = {
    logDirectory,
    archiveDirectory,
    retentionDays: 1,
    maxFiles: 1,
    maxFileSizeMB,
    bufferSize: 1,
    archiveOnRotation: true,
    archiveFormat: 'zip',
  } as const;
  const transport = fileTransport(options);
  const last = join(logDirectory, base + '-3.log');
  try {
    expect(readdirSync(archiveDirectory)).toEqual([]);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(logDirectory),
      busy,
    );
    transport.write(line.repeat(4));
    await vi.waitFor(() => {
      expect(readFileSync(last, 'utf8')).toBe(line);
    });
    expect(readdirSync(archiveDirectory)).toEqual([base + '-2.zip']);
  } finally {
    await closeTransport(transport);
  }
  expect(readFileSync(locked, 'utf8')).toBe(line);
  expect(readFileSync(last, 'utf8')).toBe(line);
  expect(readdirSync(archiveDirectory)).toEqual([base + '-2.zip']);

  vi.mocked(unlinkSync).mockRestore();
  await closeTransport(fileTransport(options));
  expect(readdirSync(logDirectory)).toEqual([base + '-3.log']);
});
