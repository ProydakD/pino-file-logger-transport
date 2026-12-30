import { once } from 'events';
import { mkdirSync, existsSync, openSync, closeSync, fstatSync } from 'fs';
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

function openDestination(path: string) {
  // Startup cleanup is synchronous. Reserve a slot only after opening the file.
  const fd = openSync(path, 'a');
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) {
      throw new Error(`Expected a regular log file: ${path}`);
    }
    return { stream: new SonicBoom({ fd }), size: stats.size };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function createLogFileStream(logFilePath: string) {
  let destination: SonicBoom | undefined;
  let initialSize = 0;
  try {
    const opened = openDestination(logFilePath);
    destination = opened.stream;
    initialSize = opened.size;
  } catch (error) {
    console.error('Error opening log file:', error);
  }

  async function close(discard = false) {
    const stream = destination;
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
    initialSize,
    get isOpen() {
      return destination !== undefined;
    },
    async write(chunk: string) {
      if (destination) {
        try {
          destination.write(chunk);
          // Keep this batch available until the async write succeeds.
          await once(destination, 'drain');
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

export type LogFileStream = ReturnType<typeof createLogFileStream>;
