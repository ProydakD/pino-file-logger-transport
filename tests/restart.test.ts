import { readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fileTransport from '../src/transport';
import { closeTransport, createLogDirectory } from './fixtures';

const base = 'log-2026-03-15';
const line = '{"msg":"abc"}\n';
const maxFileSizeMB = (2 * Buffer.byteLength(line)) / 1024 / 1024;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 2, 15, 12));
});
afterEach(() => {
  vi.useRealTimers();
});

it('preserves the latest partial segment across idle and active restarts', async () => {
  const logDirectory = createLogDirectory();
  const options = { logDirectory, maxFileSizeMB, maxFiles: 1 };
  const last = join(logDirectory, base + '-7.log');
  writeFileSync(last, line);
  await closeTransport(fileTransport(options));
  expect(readFileSync(last, 'utf8')).toBe(line);

  const transport = fileTransport(options);
  transport.write(line);
  await closeTransport(transport);
  expect(readFileSync(last, 'utf8')).toBe(line.repeat(2));
  expect(readdirSync(logDirectory)).toEqual([base + '-7.log']);
});

it('checks the actual size of the highest numeric segment before appending', async () => {
  const logDirectory = createLogDirectory();
  for (const suffix of ['', '-1', '-9', '-10']) {
    writeFileSync(join(logDirectory, base + suffix + '.log'), line.repeat(2));
  }
  const transport = fileTransport({
    logDirectory,
    maxFileSizeMB,
    archiveFormat: 'none',
  });
  transport.write(line);
  await closeTransport(transport);
  expect(readFileSync(join(logDirectory, base + '-11.log'), 'utf8')).toBe(line);
  expect(readFileSync(join(logDirectory, base + '-1.log'), 'utf8')).toBe(
    line.repeat(2),
  );
});

it('skips archived indexes in a separate directory and ignores other days', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = createLogDirectory();
  writeFileSync(join(archiveDirectory, base + '-10.tar.gz'), 'archive');
  writeFileSync(join(archiveDirectory, 'log-2026-03-14-20.zip'), 'older');
  const transport = fileTransport({
    logDirectory,
    maxFileSizeMB,
    archiveDirectory,
  });
  transport.write(line);
  await closeTransport(transport);
  expect(readFileSync(join(logDirectory, base + '-11.log'), 'utf8')).toBe(line);
});

it('protects the existing segment when changing to a previously used date', async () => {
  const logDirectory = createLogDirectory();
  const next = join(logDirectory, 'log-2026-03-16-3.log');
  writeFileSync(next, line);
  const transport = fileTransport({
    logDirectory,
    maxFileSizeMB,
    archiveOnRotation: true,
  });
  vi.setSystemTime(new Date(2026, 2, 16, 1));
  transport.write(line);
  await closeTransport(transport);
  expect(readFileSync(next, 'utf8')).toBe(line.repeat(2));
});

it.each([undefined, 1])(
  'preserves a partial UTF-8 character and separates the next record on date change (size %s)',
  async (maxFileSizeMB) => {
    const logDirectory = createLogDirectory();
    const next = join(logDirectory, 'log-2026-03-16.log');
    const prefix = Buffer.from('{"msg":"ж').subarray(0, -1);
    writeFileSync(next, prefix);
    const transport = fileTransport({
      logDirectory,
      maxFileSizeMB,
      archiveFormat: 'none',
      bufferSize: 1,
    });
    vi.setSystemTime(new Date(2026, 2, 16, 1));
    transport.write(line.repeat(2));
    await closeTransport(transport);
    expect(readFileSync(next)).toEqual(
      Buffer.concat([prefix, Buffer.from('\n' + line.repeat(2))]),
    );
  },
);

it('leaves an incomplete segment alone on idle and filtered restarts', async () => {
  const logDirectory = createLogDirectory();
  const path = join(logDirectory, base + '-7.log');
  const prefix = 'x'.repeat(28);
  writeFileSync(path, prefix);
  const options = { logDirectory, maxFileSizeMB };
  await closeTransport(fileTransport(options));
  const transport = fileTransport(options);
  transport.write('{"level":10}\n');
  await closeTransport(transport);
  expect(readFileSync(path, 'utf8')).toBe(prefix);
  expect(readdirSync(logDirectory)).toEqual([base + '-7.log']);
});

it.each([0, 1])(
  'includes a missing LF in the size check (%i byte overflow)',
  async (overflow) => {
    const logDirectory = createLogDirectory();
    const path = join(logDirectory, base + '-1.log');
    const prefix = line.slice(0, -1) + 'x'.repeat(overflow);
    writeFileSync(path, prefix);
    const transport = fileTransport({
      logDirectory,
      maxFileSizeMB,
      archiveFormat: 'none',
    });
    transport.write(line.repeat(2));
    await closeTransport(transport);
    expect(readFileSync(path, 'utf8')).toBe(overflow ? prefix : line.repeat(2));
    expect(readFileSync(join(logDirectory, base + '-2.log'), 'utf8')).toBe(
      overflow ? line.repeat(2) : line,
    );
  },
);
