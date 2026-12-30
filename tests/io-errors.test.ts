import fs, {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import { afterEach, expect, it, vi } from 'vitest';
import fileTransport from '../src/transport';
import { getCurrentDate } from '../src/utils/file-system';
import { closeTransport, createLogDirectory } from './fixtures';

vi.mock('fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs')>();
  return {
    ...fs,
    openSync: vi.fn(fs.openSync),
    closeSync: vi.fn(fs.closeSync),
    readSync: vi.fn(fs.readSync),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

function simulateDiskFull(prefixBytes = 0) {
  const failure = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  const write = vi.spyOn(fs, 'write');
  if (prefixBytes > 0) {
    write.mockImplementationOnce((fd, chunk, ...args) => {
      const callback = args[args.length - 1];
      if (typeof callback !== 'function') throw new Error('Expected fs.write');
      const written = fs.writeSync(
        fd,
        Buffer.from(chunk).subarray(0, prefixBytes),
      );
      process.nextTick(callback, null, written, chunk);
    });
  }
  write.mockImplementationOnce((...args) => {
    const callback = args[args.length - 1];
    if (typeof callback !== 'function') throw new Error('Expected fs.write');
    process.nextTick(callback, failure, 0, args[1]);
  });
  return failure;
}

it.each([undefined, 1])(
  'closes after a failed open and sends accepted records to stderr (size %s)',
  async (maxFileSizeMB) => {
    const parent = createLogDirectory();
    const blocked = join(parent, 'regular-file');
    writeFileSync(blocked, 'keep');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const transport = fileTransport({
      logDirectory: blocked,
      maxFileSizeMB,
      level: 'warn',
      bufferSize: 1,
    });
    const entry =
      JSON.stringify({
        level: 50,
        msg: 'accepted',
        padding: 'x'.repeat(20000),
      }) + '\n';
    transport.write('{"level":30,"msg":"filtered"}\n');
    transport.write(entry);
    transport.write('{"level":40,"msg":"next"}\n');
    await closeTransport(transport);

    const fallback = error.mock.calls.filter(([tag]) => tag === 'FALLBACK:');
    expect(fallback.map(([, message]) => message).join('')).toBe(
      entry + '{"level":40,"msg":"next"}\n',
    );
    expect(readFileSync(blocked, 'utf8')).toBe('keep');
    expect(readdirSync(parent)).toEqual(['regular-file']);
  },
);

it('closes an empty failed destination', async () => {
  const blocked = join(createLogDirectory(), 'regular-file');
  writeFileSync(blocked, '');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await closeTransport(fileTransport({ logDirectory: blocked }));
  expect(error).toHaveBeenCalled();
});

it('does not evict the last log if the new destination cannot open', async () => {
  const logDirectory = createLogDirectory();
  const previous = join(logDirectory, 'log-2024-01-01.log');
  writeFileSync(previous, 'history');
  mkdirSync(join(logDirectory, 'log-' + getCurrentDate() + '.log'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const transport = fileTransport({ logDirectory, maxFiles: 1 });
  await closeTransport(transport);
  expect(readFileSync(previous, 'utf8')).toBe('history');
});

it.each(['', 'partial'])(
  'sends only the batch to stderr on write failure (prefix "%s")',
  async (prefix) => {
    const logDirectory = createLogDirectory();
    const path = join(logDirectory, 'log-' + getCurrentDate() + '.log');
    if (prefix) writeFileSync(path, prefix);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const transport = fileTransport({ logDirectory, bufferSize: 1 });
    const failure = simulateDiskFull();
    const line = '{"msg":"fallback"}\n';
    transport.write(line);
    transport.write(line);
    await closeTransport(transport);
    expect(error).toHaveBeenCalledWith('Error writing log file:', failure);
    expect(readFileSync(path, 'utf8')).toBe(prefix);
    expect(error.mock.calls.filter(([tag]) => tag === 'FALLBACK:')).toEqual([
      ['FALLBACK:', line],
      ['FALLBACK:', line],
    ]);
  },
);

it('separates the next JSON record after a short write, ENOSPC and restart', async () => {
  const logDirectory = createLogDirectory();
  const base = join(logDirectory, 'log-' + getCurrentDate());
  const options = {
    logDirectory,
    bufferSize: 1,
    maxFileSizeMB: 128 / 1048576,
    archiveFormat: 'none',
  } as const;
  const record = (id: number) =>
    JSON.stringify({ level: 30, id, msg: 'A'.repeat(50) }) + '\n';
  const first = record(0);
  const failed = record(1);
  const next = '{"level":30,"id":2,"msg":"OK"}\n';
  writeFileSync(base + '.log', first);
  const transport = fileTransport(options);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const full = simulateDiskFull(20);
  transport.write(failed);
  await closeTransport(transport);
  expect(error).toHaveBeenCalledWith('Error writing log file:', full);
  expect(error).toHaveBeenCalledWith('FALLBACK:', failed);
  const segment = base + '-1.log';
  expect(readFileSync(segment, 'utf8')).toBe(failed.slice(0, 20));

  const restarted = fileTransport(options);
  restarted.write(next);
  await closeTransport(restarted);
  expect(readFileSync(base + '.log', 'utf8')).toBe(first);
  expect(readFileSync(segment, 'utf8')).toBe(failed.slice(0, 20) + '\n' + next);
});

it.each(['EACCES', 'EOF'])(
  'closes both descriptors and defers cleanup when the last byte is unreadable (%s)',
  async (reason) => {
    const logDirectory = createLogDirectory();
    const base = join(logDirectory, 'log-' + getCurrentDate());
    const old = join(logDirectory, 'log-2024-01-01.log');
    writeFileSync(old, 'history');
    writeFileSync(base + '.log', 'partial');
    vi.mocked(readSync).mockImplementationOnce(() => {
      if (reason === 'EOF') return 0;
      throw Object.assign(new Error('denied'), { code: reason });
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const line = '{"id":1}\n';
    vi.mocked(openSync).mockClear();
    vi.mocked(closeSync).mockClear();
    const transport = fileTransport({
      logDirectory,
      archiveFormat: 'none',
      maxFileSizeMB: line.length / 1048576,
      maxFiles: 1,
      bufferSize: 1,
    });
    expect(error).toHaveBeenCalledWith(
      'Error opening log file:',
      expect.any(Error),
    );
    expect(readFileSync(old, 'utf8')).toBe('history');
    expect(readFileSync(base + '.log', 'utf8')).toBe('partial');
    expect(openSync).toHaveBeenCalledTimes(2);
    for (const result of vi.mocked(openSync).mock.results) {
      expect(closeSync).toHaveBeenCalledWith(result.value);
    }
    transport.write(line + '{"id":2}\n');
    await closeTransport(transport);
    expect(error).toHaveBeenCalledWith('FALLBACK:', line);
    expect(readFileSync(base + '-1.log', 'utf8')).toBe('{"id":2}\n');
  },
);
