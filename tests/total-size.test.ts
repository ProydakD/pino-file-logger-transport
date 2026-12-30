import fs, {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { join, sep } from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fileTransport from '../src/transport';
import { closeTransport, createLogDirectory } from './fixtures';

vi.mock('fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs')>();
  return {
    ...fs,
    readdirSync: vi.fn(fs.readdirSync),
    lstatSync: vi.fn(fs.lstatSync),
    unlinkSync: vi.fn(fs.unlinkSync),
  };
});

const day = 'log-2026-03-15';
const megabyte = 1024 * 1024;
const records = Array.from(
  { length: 8 },
  (_, id) => JSON.stringify({ level: 30, id, msg: 'quota' }) + '\n',
);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 2, 15, 12));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('shares a byte budget across both directories and protects the active log', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = createLogDirectory();
  const options = {
    logDirectory,
    archiveDirectory,
    maxTotalSizeMB: 10 / megabyte,
    archiveFormat: 'none',
  } as const;
  writeFileSync(join(archiveDirectory, 'log-2026-03-10.zip'), '1234');
  writeFileSync(
    join(archiveDirectory, 'log-other-2026-03-10.zip'),
    'unmanaged',
  );
  writeFileSync(join(logDirectory, 'log-2026-03-11.log'), '12345');
  writeFileSync(join(logDirectory, day + '.log'), '123');
  const transport = fileTransport(options);
  const archivesAfterStartup = readdirSync(archiveDirectory);
  await closeTransport(transport);
  expect(archivesAfterStartup).toEqual(['log-other-2026-03-10.zip']);
  await closeTransport(fileTransport(options));
  expect(readdirSync(logDirectory).sort()).toEqual([
    'log-2026-03-11.log',
    day + '.log',
  ]);
});

it('measures archives after compression and applies the count limit first', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = createLogDirectory();
  writeFileSync(join(archiveDirectory, 'log-2026-03-09.zip'), '123');
  writeFileSync(join(archiveDirectory, 'log-2026-03-10.zip'), '123');
  writeFileSync(join(logDirectory, 'log-2026-03-14.log'), 'abc');
  const transport = fileTransport({
    logDirectory,
    archiveDirectory,
    maxFiles: 2,
    maxTotalSizeMB: 2048 / megabyte,
    archiveFormat: 'tar',
  });
  await closeTransport(transport);
  expect(readdirSync(archiveDirectory)).toEqual(['log-2026-03-14.tar']);
});

it('counts aliases only once and keeps the active log even above the limit', async () => {
  const logDirectory = createLogDirectory();
  const active = join(logDirectory, day + '.log');
  const old = 'log-2026-03-14.zip';
  writeFileSync(active, '123');
  writeFileSync(join(logDirectory, old), '12');
  const transport = fileTransport({
    logDirectory,
    archiveDirectory: logDirectory + sep + '.',
    maxTotalSizeMB: 5 / megabyte,
    archiveFormat: 'none',
  });
  expect(readdirSync(logDirectory)).toContain(old);
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  transport.write('{"msg":"abc"}\n');
  await closeTransport(transport);
  expect(readFileSync(active, 'utf8')).toBe('123\n{"msg":"abc"}\n');
  expect(readdirSync(logDirectory)).toEqual([day + '.log']);
  expect(warning).toHaveBeenCalledWith(
    expect.stringContaining('maxTotalSizeMB'),
    expect.any(String),
  );
});

it('counts the missing LF when a batch crosses the shared budget', async () => {
  const logDirectory = createLogDirectory();
  const active = join(logDirectory, day + '.log');
  const line = '{"msg":"abc"}\n';
  writeFileSync(active, '123');
  writeFileSync(join(logDirectory, 'log-2026-03-14.zip'), '12');
  const transport = fileTransport({
    logDirectory,
    maxTotalSizeMB: (5 + line.length) / megabyte,
    bufferSize: 1,
  });
  try {
    transport.write(line);
    await vi.waitFor(() => {
      expect(readdirSync(logDirectory)).toEqual([day + '.log']);
    });
    expect(readFileSync(active, 'utf8')).toBe('123\n' + line);
  } finally {
    await closeTransport(transport);
  }
});

it('ignores a nonpositive budget', async () => {
  const logDirectory = createLogDirectory();
  const old = 'log-2026-03-14.zip';
  writeFileSync(join(logDirectory, old), 'archive');
  await closeTransport(fileTransport({ logDirectory, maxTotalSizeMB: 0 }));
  expect(readdirSync(logDirectory)).toContain(old);
});

it('evicts the oldest segments while the active file grows', async () => {
  const logDirectory = createLogDirectory();
  const line = '{"msg":"abc"}\n';
  const size = Buffer.byteLength(line) / megabyte;
  const transport = fileTransport({
    logDirectory,
    archiveFormat: 'none',
    maxFileSizeMB: size,
    maxTotalSizeMB: size * 2,
    bufferSize: 1,
  });
  transport.write(line.repeat(4));
  try {
    await vi.waitFor(() => {
      expect(readdirSync(logDirectory).sort()).toEqual([
        day + '-2.log',
        day + '-3.log',
      ]);
    });
  } finally {
    await closeTransport(transport);
  }
  expect(readFileSync(join(logDirectory, day + '-3.log'), 'utf8')).toBe(line);
});

it('stops eviction on a filesystem error and retries at the next cleanup', async () => {
  const logDirectory = createLogDirectory();
  const older = 'log-2026-03-10.zip';
  const recent = 'log-2026-03-11.zip';
  for (const name of [older, recent]) {
    writeFileSync(join(logDirectory, name), '1234');
  }
  const options = { logDirectory, maxTotalSizeMB: 5 / megabyte };
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(unlinkSync).mockImplementationOnce(() => {
    throw Object.assign(new Error('locked'), { code: 'EACCES' });
  });
  const transport = fileTransport(options);
  const files = readdirSync(logDirectory);
  await closeTransport(transport);
  expect(error).toHaveBeenCalled();
  expect(files).toEqual(expect.arrayContaining([older, recent]));
  expect(readdirSync(logDirectory).sort()).toEqual([recent, day + '.log']);
});

it('cleans logs independently but defers global eviction on an archive error', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = createLogDirectory();
  const expired = 'log-2026-03-10.log';
  const retained = 'log-2026-03-14.log';
  const locked = join(archiveDirectory, 'log-2026-03-10.zip');
  writeFileSync(join(logDirectory, expired), 'expired');
  writeFileSync(join(logDirectory, retained), 'keep');
  writeFileSync(locked, 'locked');
  const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
  vi.mocked(unlinkSync).mockImplementation((path) => {
    if (path === locked) throw denied;
    fs.unlinkSync(path);
  });
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const transport = fileTransport({
    logDirectory,
    archiveDirectory,
    archiveFormat: 'none',
    retentionDays: 1,
    maxTotalSizeMB: 3 / megabyte,
  });
  await closeTransport(transport);
  expect(error).toHaveBeenCalledWith(
    expect.stringContaining(archiveDirectory),
    denied,
  );
  expect(readdirSync(logDirectory).sort()).toEqual([retained, day + '.log']);
  expect(readFileSync(locked, 'utf8')).toBe('locked');
});

it('skips a possible alias when its identity cannot be checked', async () => {
  const logDirectory = createLogDirectory();
  const archiveDirectory = logDirectory + sep + '.';
  const active = join(logDirectory, day + '.log');
  writeFileSync(active, 'active');
  const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(realpathSync, 'native').mockImplementation(() => {
    throw denied;
  });
  const transport = fileTransport({
    logDirectory,
    archiveDirectory,
    maxTotalSizeMB: 1 / megabyte,
    archiveFormat: 'none',
  });
  await closeTransport(transport);
  expect(error).toHaveBeenCalledWith(
    expect.stringContaining(archiveDirectory),
    denied,
  );
  expect(readFileSync(active, 'utf8')).toBe('active');
});

it('continues eviction past a vanished file and a not-yet-created archive directory', async () => {
  const logDirectory = createLogDirectory();
  const vanished = join(logDirectory, 'log-2026-03-10.log');
  writeFileSync(vanished, 'expired');
  writeFileSync(join(logDirectory, 'log-2026-03-14.log'), 'large');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(unlinkSync).mockImplementationOnce((path) => {
    // Another process removes the file between enumeration and unlink.
    fs.unlinkSync(vanished);
    fs.unlinkSync(path);
  });
  const transport = fileTransport({
    logDirectory,
    archiveDirectory: join(logDirectory, 'archives'),
    archiveFormat: 'none',
    retentionDays: 1,
    maxTotalSizeMB: 3 / megabyte,
  });
  const remaining = readdirSync(logDirectory);
  await closeTransport(transport);
  expect(error).not.toHaveBeenCalled();
  expect(remaining).toEqual([day + '.log']);
});

it('stops local eviction at a locked older numeric index', async () => {
  const logDirectory = createLogDirectory();
  const older = 'log-2026-03-10-2.log';
  const newer = 'log-2026-03-10-10.log';
  for (const name of [newer, older]) {
    writeFileSync(join(logDirectory, name), 'expired');
  }
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(unlinkSync).mockImplementation((path) => {
    if (path === join(logDirectory, older)) throw new Error('locked');
    fs.unlinkSync(path);
  });
  await closeTransport(
    fileTransport({
      logDirectory,
      archiveFormat: 'none',
      retentionDays: 1,
      maxFiles: 1,
    }),
  );
  expect(readdirSync(logDirectory)).toEqual(
    expect.arrayContaining([older, newer]),
  );
});

it.each([
  { when: 'startup', retentionDays: 0, maxFileSizeMB: undefined, resumeAt: 4 },
  { when: 'quota crossing', retentionDays: 7, maxFileSizeMB: 1, resumeAt: 6 },
])(
  'retries an unlink failure at $when before close',
  async ({ retentionDays, maxFileSizeMB, resumeAt }) => {
    const logDirectory = createLogDirectory();
    const older = join(logDirectory, 'log-2026-03-14.log');
    const active = join(logDirectory, day + '.log');
    writeFileSync(older, records.slice(0, 4).join(''));
    const busy = Object.assign(new Error('locked'), { code: 'EBUSY' });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(unlinkSync).mockImplementationOnce(() => {
      throw busy;
    });
    const transport = fileTransport({
      logDirectory,
      archiveFormat: 'none',
      retentionDays,
      maxFileSizeMB,
      maxTotalSizeMB: 170 / megabyte,
      bufferSize: 1,
    });
    try {
      if (resumeAt > 4) {
        transport.write(records.slice(4, resumeAt).join(''));
      }
      await vi.waitFor(() => {
        expect(error).toHaveBeenCalledWith(expect.any(String), busy);
      });
      expect(fs.existsSync(older)).toBe(true);
      transport.write(records[resumeAt]);
      await vi.waitFor(() => expect(fs.existsSync(older)).toBe(false));
      transport.write(records.slice(resumeAt + 1).join(''));
      await vi.waitFor(() => {
        expect(readFileSync(active, 'utf8')).toBe(records.slice(4).join(''));
      });
      expect(unlinkSync).toHaveBeenCalledTimes(2);
    } finally {
      await closeTransport(transport);
    }
  },
);

it('keeps tracking a closed zero-byte file until the active log exceeds the budget', async () => {
  const logDirectory = createLogDirectory();
  const empty = join(logDirectory, 'log-2026-03-14.log');
  writeFileSync(empty, '');
  const transport = fileTransport({
    logDirectory,
    maxTotalSizeMB: 1 / megabyte,
    bufferSize: 1,
  });
  try {
    transport.write(records[0]);
    await vi.waitFor(() => expect(fs.existsSync(empty)).toBe(false));
    expect(readFileSync(join(logDirectory, day + '.log'), 'utf8')).toBe(
      records[0],
    );
  } finally {
    await closeTransport(transport);
  }
});

it.each(['readdir', 'lstat'])(
  'retries a repeated %s failure once per batch and restores the cached threshold',
  async (operation) => {
    const logDirectory = createLogDirectory();
    const older = join(logDirectory, 'log-2026-03-14.log');
    const active = join(logDirectory, day + '.log');
    writeFileSync(older, '1234');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fail = () => {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    };
    const inspect =
      operation === 'readdir' ? vi.mocked(readdirSync) : vi.mocked(lstatSync);
    inspect.mockImplementationOnce(fail).mockImplementationOnce(fail);
    const line = '{"id":0}\n';
    const transport = fileTransport({
      logDirectory,
      archiveFormat: 'none',
      maxTotalSizeMB: (4 + 3 * line.length) / megabyte,
      bufferSize: 1,
    });
    try {
      transport.write(line.repeat(3));
      await vi.waitFor(() => {
        expect(readFileSync(active, 'utf8')).toBe(line.repeat(3));
        expect(readdirSync).toHaveBeenCalledTimes(3);
      });
      expect(fs.existsSync(older)).toBe(true);
      expect(error).toHaveBeenCalledTimes(2);
      transport.write(line.repeat(2));
      await vi.waitFor(() => {
        expect(readFileSync(active, 'utf8')).toBe(line.repeat(5));
        expect(fs.existsSync(older)).toBe(false);
      });
      expect(readdirSync).toHaveBeenCalledTimes(4);
    } finally {
      await closeTransport(transport);
    }
  },
);

it.each([
  { cleanupOnRotation: false, maxTotalSizeMB: 1 },
  { cleanupOnRotation: true, maxTotalSizeMB: undefined },
])(
  'does not retry outside the active quota policy ($cleanupOnRotation, $maxTotalSizeMB)',
  async (options) => {
    const logDirectory = createLogDirectory();
    const old = join(logDirectory, 'log-2026-03-10.log');
    writeFileSync(old, 'keep');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(readdirSync).mockImplementationOnce(() => {
      throw new Error('unavailable');
    });
    const transport = fileTransport({
      ...options,
      logDirectory,
      archiveFormat: 'none',
      retentionDays: 0,
      bufferSize: 1,
    });
    const batch = records.join('');
    transport.write(batch);
    await closeTransport(transport);
    expect(readdirSync).toHaveBeenCalledTimes(1);
    expect(readFileSync(old, 'utf8')).toBe('keep');
    expect(readFileSync(join(logDirectory, day + '.log'), 'utf8')).toBe(batch);
  },
);
