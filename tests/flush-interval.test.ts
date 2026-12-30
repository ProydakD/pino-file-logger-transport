import fs, { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { setImmediate } from 'timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { createLogBuffer } from '../src/utils/buffer';
import fileTransport from '../src/transport';
import { closeTransport, createLogDirectory } from './fixtures';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('starts flushing from the oldest buffered entry under steady traffic', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const directory = createLogDirectory();
  const writes = vi.spyOn(fs, 'write');
  const transport = fileTransport({
    logDirectory: directory,
    flushInterval: 1000,
    bufferSize: 100,
  });
  const line = '{"msg":"line"}\n';
  try {
    transport.write(line);
    await setImmediate();
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(300);
      transport.write(line);
      await setImmediate();
    }
    await vi.advanceTimersByTimeAsync(99);
    expect(writes).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toHaveBeenCalledTimes(1);
    transport.write(line);
  } finally {
    await closeTransport(transport);
  }
  expect(vi.getTimerCount()).toBe(0);
  const name = readdirSync(directory)[0];
  expect(readFileSync(join(directory, name), 'utf8')).toBe(line.repeat(5));
});

it('serializes a full batch behind a timer flush and clears the timer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const write = vi.fn(async () => {}).mockReturnValueOnce(blocked);
  const buffer = createLogBuffer(2, 1000, write);
  buffer.push('first');
  await vi.advanceTimersByTimeAsync(1000);
  buffer.push('second');
  const pending = buffer.push('third');
  await vi.advanceTimersByTimeAsync(2000);
  expect(write.mock.calls).toEqual([[['first']]]);
  release();
  await pending;
  expect(write.mock.calls).toEqual([[['first']], [['second', 'third']]]);
  expect(vi.getTimerCount()).toBe(0);
});
