import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import pino from 'pino';
import { expect, it, vi } from 'vitest';
import fileTransport from '../src/transport';
import { closeTransport, createLogDirectory } from './fixtures';

it('preserves the full integer ID emitted by Pino', async () => {
  const logDirectory = createLogDirectory();
  const transport = fileTransport({ logDirectory });
  const logger = pino({ base: null, timestamp: false }, transport);
  logger.info({ id: 9007199254740993n }, 'large');
  await closeTransport(transport);

  const [name] = readdirSync(logDirectory);
  expect(readFileSync(join(logDirectory, name), 'utf8')).toBe(
    '{"level":30,"id":9007199254740993,"msg":"large"}\n',
  );
});

it('uses original UTF-8 bytes for rotation while filtering parsed records', async () => {
  const logDirectory = createLogDirectory();
  const line = '{ "level": 40, "id": 9007199254740993, "text": "\\u0430" }';
  const transport = fileTransport({
    logDirectory,
    level: 'warn',
    archiveFormat: 'none',
    maxFileSizeMB: (Buffer.byteLength(line) + 1) / 1024 / 1024,
  });
  const unknown = vi.fn();
  transport.on('unknown', unknown);
  transport.write('{"level":30}\ninvalid\n');
  transport.write(line.slice(0, 20));
  transport.write(line.slice(20) + '\r\n' + line);
  await closeTransport(transport);

  const files = readdirSync(logDirectory);
  expect(files).toHaveLength(2);
  for (const file of files) {
    expect(readFileSync(join(logDirectory, file), 'utf8')).toBe(line + '\n');
  }
  expect(unknown).toHaveBeenCalledTimes(1);
  expect(unknown.mock.calls[0][0]).toBe('invalid');
});
