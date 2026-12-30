import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { expect, it } from 'vitest';
import fileTransport from '../src/transport';
import { closeTransport, createLogDirectory } from './fixtures';

it('archives only dated log files owned by this transport', async () => {
  const logDirectory = createLogDirectory();
  const neighbors = [
    'apiary.log',
    'api-worker-2024-02-29.log',
    'api-2024-02-31.log',
    'api-2024-02-29-01.log',
    'api-2024-02-29.log.bak',
  ];
  for (const name of [...neighbors, 'api-2024-02-29-2.log']) {
    writeFileSync(join(logDirectory, name), name);
  }
  mkdirSync(join(logDirectory, 'api-2024-02-28.log'));

  await closeTransport(
    fileTransport({
      logDirectory,
      filename: 'api',
      retentionDays: 36500,
    }),
  );

  for (const name of neighbors) {
    expect(readFileSync(join(logDirectory, name), 'utf8')).toBe(name);
  }
  const files = readdirSync(logDirectory);
  expect(files.filter((file) => file.endsWith('.zip'))).toEqual([
    'api-2024-02-29-2.zip',
  ]);
  expect(files).not.toContain('api-2024-02-29-2.log');
});

it('counts only regular files with a literal basename and a real date', async () => {
  const logDirectory = createLogDirectory();
  const neighbors = [
    'a.b-2023-02-29.zip',
    'a.b-2024-01-01-0.tar.gz',
    'axb-2024-01-01.log',
  ];
  for (const name of [...neighbors, 'a.b-2024-01-01-2.tar.gz']) {
    writeFileSync(join(logDirectory, name), name);
  }
  mkdirSync(join(logDirectory, 'a.b-2023-01-01.log'));
  await closeTransport(
    fileTransport({
      logDirectory,
      filename: 'a.b',
      maxFiles: 1,
      archiveFormat: 'none',
    }),
  );
  const files = readdirSync(logDirectory);
  expect(files).toEqual(expect.arrayContaining(neighbors));
  expect(files).not.toContain('a.b-2024-01-01-2.tar.gz');
});
