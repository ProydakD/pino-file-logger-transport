/**
 * Pino File Logger Transport
 *
 * A transport for Pino that writes logs to files with rotation and archiving capabilities.
 */

import { basename } from 'path';
import build from 'pino-abstract-transport';

import type { ArchiveFormat, LogLevel } from './types';
import { createLogBuffer } from './utils/buffer';
import { ensureLogDirectoryExists, getCurrentDate } from './utils/file-system';
import { PinoLogEntry, shouldWriteLog } from './utils/level-filter';
import { createRotatingFile } from './utils/file-rotation';

export interface FileTransportOptions {
  /**
   * Path to the log directory
   */
  logDirectory: string;

  /**
   * Base filename for log files (without extension)
   * @default 'log'
   */
  filename?: string;

  /**
   * Number of days to retain log files
   * @default 7
   */
  retentionDays?: number;

  /**
   * Buffer size for batching log writes
   * @default 100
   */
  bufferSize?: number;

  /**
   * Milliseconds from the first buffered entry until a flush is scheduled
   * @default 1000
   */
  flushInterval?: number;

  /**
   * Minimum log level to write to file
   * @default 'info'
   */
  level?: LogLevel;

  /**
   * Archive format for old log files
   * @default 'zip'
   */
  archiveFormat?: ArchiveFormat;

  /**
   * Compression level for archives (0-9, where 9 is maximum compression)
   * @default 6
   */
  compressionLevel?: number;

  /**
   * Directory for storing archives (if different from log directory)
   * @default same as logDirectory
   */
  archiveDirectory?: string;

  /**
   * Whether to clean up after rotation
   * @default true
   */
  cleanupOnRotation?: boolean;

  /**
   * Whether to archive files on date or size rotation
   * @default false
   */
  archiveOnRotation?: boolean;

  /**
   * Maximum file size in MB before rotating to indexed file in current day
   * @default undefined (disabled)
   */
  maxFileSizeMB?: number;

  /**
   * Maximum amount of managed files to keep per directory
   * @default undefined (disabled)
   */
  maxFiles?: number;

  /**
   * Combined size budget for logs and archives in MiB, including the active file.
   * Checked during cleanup. The active file is never removed.
   * @default undefined (disabled)
   */
  maxTotalSizeMB?: number;
}

/**
 * Creates a file transport for Pino logger
 *
 * @param options - Configuration options for the transport
 * @returns A writable stream that can be used as a Pino transport
 */
export function fileTransport(options: FileTransportOptions) {
  const {
    logDirectory,
    filename = 'log',
    bufferSize = 100,
    flushInterval = 1000,
    level = 'info',
  } = options;

  ensureLogDirectoryExists(logDirectory);
  const file = createRotatingFile(
    options,
    normalizeFilename(filename, 'log'),
    getCurrentDate(),
  );
  const buffer = createLogBuffer(bufferSize, flushInterval, file.write);

  // Keep the parsed record available to Pino metadata and level filtering.
  // Serializing it again would round integers outside the safe JS range.
  const originalLines = new WeakMap<object, string>();

  async function consume(source: AsyncIterable<PinoLogEntry>) {
    for await (const obj of source) {
      try {
        // Check if log should be written based on level
        if (!shouldWriteLog(obj, level)) {
          continue; // Skip this log entry
        }

        // Check if date has changed
        const nextDate = getCurrentDate();
        if (nextDate !== file.date) {
          // Flush buffer before rotating
          await buffer.flush();
          await file.rotateByDate(nextDate);
        }

        const line = originalLines.get(obj) ?? JSON.stringify(obj);
        const pending = buffer.push(line + '\n');
        if (pending) {
          await pending;
        }
      } catch (error) {
        console.error('Error processing log entry:', error);
        // Continue processing other log entries
      }
    }
  }

  let processing: Promise<void>;
  const transport = build(
    (source) => {
      processing = consume(source);
      return processing;
    },
    {
      parseLine(line) {
        const record: unknown = JSON.parse(line);
        if (record !== null && typeof record === 'object') {
          originalLines.set(record, line);
        }
        return record;
      },
      async close() {
        try {
          // The last entry can still be rotating when the input emits end.
          if (transport.readableEnded) {
            await processing;
          }
          await buffer.flush();

          await file.close();
        } catch (error) {
          console.error('Error closing transport:', error);
        }
      },
    },
  );
  return transport;
}

export default fileTransport;

function normalizeFilename(filename: string, fallback: string): string {
  const base = basename(filename);
  if (!base || base === '.' || base === '..') {
    console.warn('Invalid filename, using fallback:', filename);
    return fallback;
  }

  if (base !== filename) {
    console.warn(
      'Filename contains path separators, using basename:',
      filename,
    );
  }

  return base;
}
