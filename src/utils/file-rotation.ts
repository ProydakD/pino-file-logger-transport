import { join } from 'path';
import type { FileTransportOptions } from '../transport';
import { archiveLogFiles, archiveSingleLogFile } from './archiver';
import { cleanupOldFiles } from './file-cleanup';
import { createLogFileStream } from './file-system';
import { findSegmentIndex } from './managed-files';

export function createRotatingFile(
  options: FileTransportOptions,
  filename: string,
  initialDate: string,
) {
  const {
    logDirectory,
    retentionDays = 7,
    archiveFormat = 'zip',
    compressionLevel = 6,
    archiveDirectory,
    cleanupOnRotation = true,
    archiveOnRotation = false,
    maxFileSizeMB,
    maxFiles,
  } = options;

  const normalizedMaxFileSizeMB = normalizeMaxFileSizeMB(maxFileSizeMB);
  const maxFileSizeBytes =
    normalizedMaxFileSizeMB !== undefined
      ? Math.max(1, Math.floor(normalizedMaxFileSizeMB * 1024 * 1024))
      : undefined;
  const normalizedMaxFiles = normalizeMaxFiles(maxFiles);
  const getInitialIndex = (date: string) =>
    maxFileSizeBytes === undefined
      ? 0
      : findSegmentIndex(logDirectory, filename, date, archiveDirectory);

  let currentDate = initialDate;
  let currentFileIndex = getInitialIndex(currentDate);
  let activeLogFilename = formatLogFilename(
    filename,
    currentDate,
    currentFileIndex,
  );
  const getActiveLogPath = () => join(logDirectory, activeLogFilename);

  let stream = createLogFileStream(getActiveLogPath());
  let currentFileSize = stream.initialSize;

  function cleanup() {
    cleanupOldFiles(
      logDirectory,
      filename,
      retentionDays,
      archiveDirectory,
      normalizedMaxFiles,
      [activeLogFilename],
    );
  }

  if (stream.isOpen) {
    cleanup();
  }

  function archiveClosedFiles() {
    return archiveLogFiles(
      logDirectory,
      filename,
      currentDate,
      archiveFormat,
      compressionLevel,
      archiveDirectory,
      activeLogFilename,
    );
  }

  async function rotate(nextDate: string, nextIndex: number) {
    const previous = activeLogFilename;
    const dateChanged = nextDate !== currentDate;
    await stream.close();
    currentDate = nextDate;
    currentFileIndex = nextIndex;
    activeLogFilename = formatLogFilename(filename, nextDate, nextIndex);
    stream = createLogFileStream(getActiveLogPath());
    currentFileSize = stream.initialSize;
    if (!stream.isOpen) {
      return;
    }

    if (archiveOnRotation && archiveFormat !== 'none') {
      if (dateChanged) {
        await archiveClosedFiles();
      } else {
        // Only the just-closed segment needs compression on a size rollover.
        await archiveSingleLogFile(
          logDirectory,
          previous,
          archiveFormat,
          compressionLevel,
          archiveDirectory || logDirectory,
        );
      }
    }
    if (cleanupOnRotation) {
      cleanup();
    }
  }

  async function write(currentBuffer: string[]) {
    if (maxFileSizeBytes === undefined) {
      await stream.write(currentBuffer.join(''));
      return;
    }

    let batch = '';
    for (const entry of currentBuffer) {
      const bytes = Buffer.byteLength(entry);
      if (currentFileSize > 0 && currentFileSize + bytes > maxFileSizeBytes) {
        if (batch) {
          await stream.write(batch);
          batch = '';
        }
        await rotate(currentDate, currentFileIndex + 1);
      }
      if (bytes > maxFileSizeBytes) {
        console.warn(
          'Log entry exceeds maxFileSizeMB and will be written as a single chunk.',
        );
      }
      batch += entry;
      currentFileSize += bytes;
    }
    await stream.write(batch);
  }

  async function close() {
    if (!stream.isOpen) {
      return;
    }
    await stream.close();
    await archiveClosedFiles();
    if (
      cleanupOnRotation &&
      archiveFormat !== 'none' &&
      normalizedMaxFiles !== undefined
    ) {
      cleanup();
    }
  }

  return {
    get date() {
      return currentDate;
    },
    write,
    close,
    rotateByDate(date: string) {
      return rotate(date, getInitialIndex(date));
    },
  };
}

function formatLogFilename(
  filename: string,
  currentDate: string,
  index: number,
): string {
  if (index <= 0) {
    return `${filename}-${currentDate}.log`;
  }

  return `${filename}-${currentDate}-${index}.log`;
}

function normalizeMaxFileSizeMB(value: number | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!Number.isFinite(value) || value <= 0) {
    console.warn('Invalid maxFileSizeMB value, size rotation disabled:', value);
    return undefined;
  }

  return value;
}

function normalizeMaxFiles(value: number | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!Number.isFinite(value) || value < 1) {
    console.warn('Invalid maxFiles value, max files cleanup disabled:', value);
    return undefined;
  }

  return Math.floor(value);
}
