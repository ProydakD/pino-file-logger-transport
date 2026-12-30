import { join } from 'path';
import type { FileTransportOptions } from '../transport';
import { archiveLogFiles, archiveSingleLogFile } from './archiver';
import { cleanupOldFiles, type SizeBudget } from './file-cleanup';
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

  const maxFileSizeBytes = sizeInBytes(maxFileSizeMB, 'maxFileSizeMB');
  const maxTotalBytes = sizeInBytes(options.maxTotalSizeMB, 'maxTotalSizeMB');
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
  let currentFileSize = stream.appendOffset;

  let budget: SizeBudget = { state: 'disabled' };

  function cleanup() {
    budget = cleanupOldFiles({
      logDirectory,
      filename,
      retentionDays,
      archiveDirectory,
      maxFiles: normalizedMaxFiles,
      maxTotalBytes,
      activeLogFilename,
    });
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
    currentFileSize = stream.appendOffset;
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

  async function writeBatch(batch: string) {
    await stream.write(batch);
    // A failed scan gets one new attempt per successful batch.
    const due =
      budget.state === 'retry' ||
      (budget.state === 'tracking' && currentFileSize > budget.activeSizeLimit);
    if (stream.isOpen && cleanupOnRotation && due) {
      cleanup();
    }
  }

  async function write(currentBuffer: string[]) {
    if (maxFileSizeBytes === undefined) {
      const batch = currentBuffer.join('');
      if (budget.state === 'tracking' || budget.state === 'retry') {
        currentFileSize += Buffer.byteLength(batch);
      }
      await writeBatch(batch);
      return;
    }

    let batch = '';
    for (const entry of currentBuffer) {
      const bytes = Buffer.byteLength(entry);
      if (currentFileSize > 0 && currentFileSize + bytes > maxFileSizeBytes) {
        if (batch) {
          await writeBatch(batch);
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
    await writeBatch(batch);
  }

  async function close() {
    if (!stream.isOpen) {
      return;
    }
    await stream.close();
    await archiveClosedFiles();
    const checkArchiveCount =
      archiveFormat !== 'none' && normalizedMaxFiles !== undefined;
    if (
      cleanupOnRotation &&
      (checkArchiveCount || maxTotalBytes !== undefined)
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

function sizeInBytes(value: number | undefined, name: string) {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isFinite(value) || value <= 0) {
    console.warn(`Invalid ${name} value, limit disabled:`, value);
    return undefined;
  }
  return Math.max(1, Math.floor(value * 1024 * 1024));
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
