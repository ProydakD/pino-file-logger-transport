import { once } from 'events';
import {
  mkdirSync,
  existsSync,
  openSync,
  closeSync,
  fstatSync,
  readSync,
} from 'fs';
import SonicBoom from 'sonic-boom';

/**
 * Ensures that the log directory exists, creating it if necessary
 *
 * @param logDirectory - Path to the log directory
 */
export function ensureLogDirectoryExists(logDirectory: string): void {
  try {
    if (!existsSync(logDirectory)) {
      mkdirSync(logDirectory, { recursive: true });
    }
  } catch (error: unknown) {
    console.error('Error ensuring log directory exists:', error);
    // Don't throw error, just continue - transport should be resilient
  }
}

/**
 * Gets current date in YYYY-MM-DD format
 *
 * @returns Current date string in YYYY-MM-DD format
 */
export function getCurrentDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function missingLineBreak(path: string, size: number): string {
  if (size === 0) {
    return '';
  }
  // The append descriptor is write-only. Preserve even a torn UTF-8 sequence.
  const reader = openSync(path, 'r');
  try {
    const tail = Buffer.alloc(1);
    if (readSync(reader, tail, 0, 1, size - 1) !== 1) {
      throw new Error('Cannot read the last byte of log file: ' + path);
    }
    return tail[0] === 0x0a ? '' : '\n';
  } finally {
    closeSync(reader);
  }
}

function openDestination(path: string) {
  // Startup cleanup is synchronous. Reserve a slot only after opening the file.
  const fd = openSync(path, 'a');
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) {
      throw new Error(`Expected a regular log file: ${path}`);
    }
    const separator = missingLineBreak(path, stats.size);
    // Reserve the byte for rotation, but only write it with the first batch.
    return {
      stream: new SonicBoom({ fd }),
      separator,
      appendOffset: stats.size + separator.length,
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function createLogFileStream(logFilePath: string) {
  let destination: ReturnType<typeof openDestination> | undefined;
  try {
    destination = openDestination(logFilePath);
  } catch (error) {
    console.error('Error opening log file:', error);
  }

  async function close(discard = false) {
    const stream = destination?.stream;
    destination = undefined;
    if (!stream) {
      return;
    }
    try {
      const closed = once(stream, 'close');
      if (discard) {
        stream.destroy();
      } else {
        stream.end();
      }
      await closed;
    } catch (error) {
      console.error('Error closing log file:', error);
    }
  }

  return {
    appendOffset: destination?.appendOffset ?? 0,
    get isOpen() {
      return destination !== undefined;
    },
    async write(chunk: string) {
      if (destination) {
        try {
          destination.stream.write(destination.separator + chunk);
          // Keep this batch available until the async write succeeds.
          await once(destination.stream, 'drain');
          destination.separator = '';
          return;
        } catch (error) {
          console.error('Error writing log file:', error);
          await close(true);
        }
      }
      console.error('FALLBACK:', chunk);
    },
    close,
  };
}
