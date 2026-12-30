// Run from a clean consumer directory containing the installed npm tarball.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pino from 'pino';
import fileTransport from 'pino-file-logger-transport';

const commonJS = createRequire(import.meta.url);
const target = 'pino-file-logger-transport';

function createDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'pino-package-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test(
  'ESM and CommonJS expose the same factory',
  { timeout: 15000 },
  async (t) => {
    assert.equal(fileTransport, commonJS(target).default);
    const logDirectory = createDirectory(t);
    const transport = fileTransport({ logDirectory });
    const closed = once(transport, 'close');
    transport.end('{"level":30,"id":9007199254740993}\n');
    await closed;
    const [name] = readdirSync(logDirectory);
    assert.equal(
      readFileSync(join(logDirectory, name), 'utf8'),
      '{"level":30,"id":9007199254740993}\n',
    );
  },
);

test(
  'named worker drains the final partial batch',
  { timeout: 15000 },
  async (t) => {
    const logDirectory = createDirectory(t);
    const transport = pino.transport({
      target,
      options: {
        logDirectory,
        bufferSize: 100,
        flushInterval: 60000,
        level: 'warn',
      },
    });
    await once(transport, 'ready');
    // Pino unrefs the worker on ready. Keep the test alive through close.
    transport.ref();
    t.after(() => transport.unref());
    const logger = pino(transport);
    logger.info({ id: -1 }, 'filtered');
    const ids = Array.from({ length: 151 }, (_, id) => id);
    for (const id of ids) {
      logger.warn({ id }, 'worker');
    }
    const closed = once(transport, 'close');
    transport.end();
    await closed;

    const files = readdirSync(logDirectory);
    assert.equal(files.length, 1);
    const text = readFileSync(join(logDirectory, files[0]), 'utf8');
    assert.deepEqual(
      text
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line).id),
      ids,
    );
  },
);
