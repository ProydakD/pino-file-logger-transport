import { join } from 'path';
import type { ArchiveFormat } from '../types';
import { archiveLogFiles } from './archiver';
import { createLogFileStream, type LogFileStream } from './file-system';
import { cleanupOldFiles } from './file-cleanup';

export async function rotateLogFile(
  stream: LogFileStream,
  logDirectory: string,
  filename: string,
  next: { date: string; name: string },
  retentionDays: number,
  archiveFormat: ArchiveFormat = 'zip',
  compressionLevel: number = 6,
  archiveDirectory?: string,
  cleanupOnRotation: boolean = true,
  archiveOnRotation: boolean = false,
  maxFiles?: number,
): Promise<LogFileStream> {
  await stream.close();
  const nextStream = createLogFileStream(join(logDirectory, next.name));
  if (nextStream.isOpen) {
    // Clean up old files based on retentionDays if enabled
    if (cleanupOnRotation) {
      cleanupOldFiles(
        logDirectory,
        filename,
        retentionDays,
        archiveDirectory,
        maxFiles,
        [next.name],
      );
    }

    // Optionally archive old log files if enabled
    if (archiveOnRotation) {
      await archiveLogFiles(
        logDirectory,
        filename,
        next.date,
        archiveFormat,
        compressionLevel,
        archiveDirectory,
        next.name,
      );
    }
  }
  return nextStream;
}
