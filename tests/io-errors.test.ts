import fs, { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, expect, it, vi } from 'vitest';
import fileTransport from '../src/transport';
import { getCurrentDate } from '../src/utils/file-system';
import { closeTransport, createLogDirectory } from './fixtures';

afterEach(() => {
  vi.restoreAllMocks();
});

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

it('switches to stderr after an asynchronous write failure', async () => {
  const logDirectory = createLogDirectory();
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const transport = fileTransport({ logDirectory, bufferSize: 1 });
  const failure = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  vi.spyOn(fs, 'write').mockImplementationOnce((...args) => {
    const callback = args[args.length - 1];
    if (typeof callback !== 'function') {
      throw new Error('Expected asynchronous fs.write');
    }
    process.nextTick(callback, failure, 0, args[1]);
  });
  const line = '{"msg":"fallback"}\n';
  transport.write(line);
  transport.write(line);
  await closeTransport(transport);
  expect(error).toHaveBeenCalledWith('Error writing log file:', failure);
  expect(error.mock.calls.filter(([tag]) => tag === 'FALLBACK:')).toEqual([
    ['FALLBACK:', line],
    ['FALLBACK:', line],
  ]);
});
