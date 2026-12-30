import fs, { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { expect, it, vi } from 'vitest';
import fileTransport from '../src/transport';
import { getCurrentDate } from '../src/utils/file-system';
import { closeTransport, createLogDirectory } from './fixtures';

it('batches whole records up to each UTF-8 byte limit', async () => {
  const logDirectory = createLogDirectory();
  const lines = ['ё', 'я', 'ж', '🛠'.repeat(20), 'щ', 'н'].map(
    (msg, id) => JSON.stringify({ msg, id }) + '\n',
  );
  const limit = Buffer.byteLength(lines[0] + lines[1]);
  const base = 'log-' + getCurrentDate();
  const transport = fileTransport({
    logDirectory,
    maxFileSizeMB: limit / 1024 / 1024,
    archiveFormat: 'none',
    bufferSize: lines.length,
  });

  const writes = vi.spyOn(fs, 'write');
  try {
    transport.write(lines.join(''));
    await closeTransport(transport);
    expect(writes).toHaveBeenCalledTimes(4);
  } finally {
    writes.mockRestore();
  }

  const files = readdirSync(logDirectory);
  expect(files).toHaveLength(4);
  const segments = ['', '-1', '-2', '-3'].map((suffix) =>
    readFileSync(join(logDirectory, base + suffix + '.log'), 'utf8'),
  );
  expect(segments).toEqual([
    lines[0] + lines[1],
    lines[2],
    lines[3],
    lines[4] + lines[5],
  ]);
});
