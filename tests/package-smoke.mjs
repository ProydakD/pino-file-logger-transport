// Run from a clean consumer directory containing the installed npm tarball.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { inflateRawSync } from 'node:zlib';
import pino from 'pino';
import fileTransport from 'pino-file-logger-transport';

const commonJS = createRequire(import.meta.url);
const target = 'pino-file-logger-transport';
const slowArchive = new URL('./slow-archive.mjs', import.meta.url);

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

function readZippedLog(path) {
  const zip = readFileSync(path);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  const offset = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28);
  return inflateRawSync(zip.subarray(offset)).toString();
}

for (const { name, count, maxFiles, slow } of [
  { name: 'keeps the last ZIP and log', count: 500, maxFiles: 1 },
  { name: 'preserves every segment in order', count: 500, maxFiles: 500 },
  { name: 'waits for slow drain', count: 500, maxFiles: 1, slow: true },
  { name: 'waits for slow close', count: 2, maxFiles: 1, slow: true },
]) {
  test(
    `named worker ${name} on immediate end`,
    { timeout: 90000 },
    async (t) => {
      const logDirectory = createDirectory(t);
      const archiveDirectory = createDirectory(t);
      const transport = pino.transport({
        target,
        worker: slow ? { execArgv: ['--import', slowArchive.href] } : {},
        options: {
          logDirectory,
          archiveDirectory,
          maxFileSizeMB: 1 / 1024,
          maxFiles,
          archiveOnRotation: true,
          archiveFormat: 'zip',
          bufferSize: 100,
        },
      });
      await once(transport, 'ready');
      transport.ref();
      t.after(() => transport.unref());
      // Even on error, wait for the worker to stop before inspecting its files.
      const errors = [];
      transport.on('error', (error) => errors.push(error.message));
      const closed = new Promise((resolve) => transport.once('close', resolve));
      const logger = pino({ base: null, timestamp: false }, transport);
      const msg = 'z'.repeat(900);
      const start = performance.now();
      for (let id = 0; id < count; id++) {
        logger.info({ id }, msg);
      }
      transport.end();
      await closed;
      // ThreadStream queues errors with setImmediate. Worker termination can
      // emit close first, before that queued error reaches the listener.
      await setImmediate();

      const logs = readdirSync(logDirectory);
      const archives = readdirSync(archiveDirectory);
      t.diagnostic(`Logs: ${logs.join(', ')}. Archives: ${archives.length}`);
      assert.deepEqual(errors, []);
      if (slow) {
        assert.ok(performance.now() - start > 10000);
      }
      assert.equal(logs.length, 1);
      const last = count - 1;
      const suffix = `-${last}.log`;
      assert.ok(logs[0].endsWith(suffix));
      const base = logs[0].slice(0, -suffix.length);
      const first = Math.max(0, last - maxFiles);
      const expected = (id) => JSON.stringify({ level: 30, id, msg }) + '\n';
      assert.equal(archives.length, last - first);
      for (let id = first; id < last; id++) {
        const name = id === 0 ? base : `${base}-${id}`;
        const line = readZippedLog(join(archiveDirectory, name + '.zip'));
        assert.equal(line, expected(id));
      }
      assert.equal(
        readFileSync(join(logDirectory, logs[0]), 'utf8'),
        expected(last),
      );
    },
  );
}
