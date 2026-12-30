import { ReadStream, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { gunzipSync, inflateRawSync } from 'zlib';
import { expect, it, vi } from 'vitest';
import { archiveLogFiles } from '../src/utils/archiver';
import { createLogDirectory } from './fixtures';

const base = 'web-2025-03-04-3';
const contents = 'archived record\n';

it('keeps both files on collision and removes its staging file', async () => {
  const logs = createLogDirectory();
  const archives = createLogDirectory();
  const log = join(logs, base + '.log');
  const archive = join(archives, base + '.zip');
  writeFileSync(log, contents);
  writeFileSync(archive, 'previous archive');

  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await archiveLogFiles(logs, 'web', '2025-03-05', 'zip', 6, archives);
    expect(error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ code: 'EEXIST' }),
    );
  } finally {
    error.mockRestore();
  }

  expect(readFileSync(archive, 'utf8')).toBe('previous archive');
  expect(readFileSync(log, 'utf8')).toBe(contents);
  expect(readdirSync(archives)).toEqual([base + '.zip']);
});

it.each([
  ['zip', '.zip'],
  ['tar', '.tar'],
  ['gzip', '.tar.gz'],
] as const)(
  'publishes a complete %s archive before removing the source',
  async (format, extension) => {
    const logs = createLogDirectory();
    writeFileSync(join(logs, base + '.log'), contents);

    await archiveLogFiles(logs, 'web', '2025-03-05', format);

    expect(readdirSync(logs)).toEqual([base + extension]);
    const bytes = readFileSync(join(logs, base + extension));
    if (format === 'zip') {
      expect(bytes.readUInt32LE(bytes.length - 22)).toBe(0x06054b50);
      const offset = 30 + bytes.readUInt16LE(26) + bytes.readUInt16LE(28);
      expect(inflateRawSync(bytes.subarray(offset)).toString()).toBe(contents);
    } else {
      const tar = format === 'gzip' ? gunzipSync(bytes) : bytes;
      expect(tar.subarray(512, 512 + contents.length).toString()).toBe(
        contents,
      );
    }
  },
);

it('retains the source when the output directory cannot be created', async () => {
  const logs = createLogDirectory();
  const log = join(logs, base + '.log');
  const blocked = join(logs, 'archives');
  writeFileSync(log, contents);
  writeFileSync(blocked, 'regular file');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await archiveLogFiles(logs, 'web', '2025-03-05', 'zip', 6, blocked);
    expect(error).toHaveBeenCalled();
    expect(readFileSync(log, 'utf8')).toBe(contents);
    expect(readFileSync(blocked, 'utf8')).toBe('regular file');
  } finally {
    error.mockRestore();
  }
});

it('discards partial output after a read error and can retry', async () => {
  const logs = createLogDirectory();
  const log = join(logs, base + '.log');
  writeFileSync(log, contents);
  const failure = new Error('read failed');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const read = vi
    .spyOn(ReadStream.prototype, '_read')
    .mockImplementationOnce(function (this: ReadStream) {
      this.destroy(failure);
    });
  try {
    await archiveLogFiles(logs, 'web', '2025-03-05');
    expect(error).toHaveBeenCalledWith(expect.any(String), failure);
    expect(readdirSync(logs)).toEqual([base + '.log']);
    expect(readFileSync(log, 'utf8')).toBe(contents);
  } finally {
    read.mockRestore();
    error.mockRestore();
  }
  await archiveLogFiles(logs, 'web', '2025-03-05');
  expect(readdirSync(logs)).toEqual([base + '.zip']);
});
