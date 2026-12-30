import { randomUUID } from 'crypto';
import {
  constants,
  createReadStream,
  existsSync,
  type Stats,
  type WriteStream,
} from 'fs';
import { copyFile, link, lstat, mkdir, open, unlink } from 'fs/promises';
import { pipeline } from 'stream/promises';
import { join } from 'path';
import archiver from 'archiver';
import type { ArchiveFormat } from '../types';
import { listManagedFiles } from './managed-files';

/** Archive closed segments one at a time so a single failure stays local. */
export async function archiveLogFiles(
  logDirectory: string,
  filename: string,
  currentDate: string,
  archiveFormat: ArchiveFormat = 'zip',
  compressionLevel: number = 6,
  archiveDirectory?: string,
  activeLogFilename?: string,
): Promise<void> {
  try {
    if (archiveFormat === 'none' || !existsSync(logDirectory)) {
      return;
    }

    for (const { name } of listManagedFiles(logDirectory, filename)) {
      if (
        !name.endsWith('.log') ||
        name === `${filename}-${currentDate}.log` ||
        name === activeLogFilename
      ) {
        continue;
      }

      await archiveSingleLogFile(
        logDirectory,
        name,
        archiveFormat,
        compressionLevel,
        archiveDirectory || logDirectory,
      );
    }
  } catch (error) {
    console.error('Error archiving log files:', error);
  }
}

type CompressionFormat = Exclude<ArchiveFormat, 'none'>;

const extensions = { zip: '.zip', gzip: '.tar.gz', tar: '.tar' };

function createArchive(format: CompressionFormat, level: number) {
  switch (format) {
    case 'zip':
      return archiver('zip', { zlib: { level } });
    case 'gzip':
      return archiver('tar', { gzip: true, gzipOptions: { level } });
    case 'tar':
      return archiver('tar');
    default:
      throw new Error(`Unsupported archive format: ${format}`);
  }
}

async function publishArchive(staging: string, destination: string) {
  try {
    await link(staging, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'ENOSYS') {
      throw error;
    }
    // Volumes without hard links can still guarantee no overwrites.
    await copyFile(staging, destination, constants.COPYFILE_EXCL);
  }
}

async function writeArchive(
  archive: archiver.Archiver,
  output: WriteStream,
  source: string,
  logFile: string,
  stats: Stats,
) {
  const input = createReadStream(source);
  const writing = pipeline(archive, output);
  input.on('error', (error) => archive.destroy(error));
  archive.on('warning', (error) => archive.destroy(error));
  try {
    archive.append(input, { name: logFile, stats, date: stats.mtime });
    await Promise.all([archive.finalize(), writing]);
  } finally {
    input.destroy();
    archive.destroy();
    // A rejected finalize can precede the output file closing.
    await writing;
  }
}

export async function archiveSingleLogFile(
  logDirectory: string,
  logFile: string,
  format: CompressionFormat,
  level: number,
  archiveDirectory: string,
): Promise<void> {
  const source = join(logDirectory, logFile);
  const target = join(
    archiveDirectory,
    logFile.replace(/\.log$/, extensions[format]),
  );
  const staging = join(archiveDirectory, `.pino-${randomUUID()}.part`);

  try {
    const stats = await lstat(source);
    if (!stats.isFile()) {
      return;
    }

    const archive = createArchive(format, level);
    await mkdir(archiveDirectory, { recursive: true });
    const handle = await open(staging, 'wx');
    try {
      await writeArchive(
        archive,
        handle.createWriteStream(),
        source,
        logFile,
        stats,
      );
      const latest = await lstat(source);
      if (
        latest.ino !== stats.ino ||
        latest.size !== stats.size ||
        latest.mtimeMs !== stats.mtimeMs
      ) {
        throw new Error('Log changed during archiving');
      }

      await publishArchive(staging, target);
      await unlink(source);
    } finally {
      await unlink(staging);
    }
  } catch (error) {
    console.error(`Error archiving file ${logFile}:`, error);
  }
}
