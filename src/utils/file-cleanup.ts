import { existsSync, lstatSync, realpathSync, unlinkSync } from 'fs';
import { join } from 'path';
import { listManagedFiles, type ManagedFile } from './managed-files';

interface CleanupOptions {
  logDirectory: string;
  archiveDirectory?: string;
  filename: string;
  activeLogFilename: string;
  retentionDays: number;
  maxFiles?: number;
  maxTotalBytes?: number;
}

interface StoredFile extends ManagedFile {
  path: string;
  active: boolean;
}

function oldestFirst(left: ManagedFile, right: ManagedFile): number {
  return (
    left.date.getTime() - right.date.getTime() ||
    left.index - right.index ||
    left.name.localeCompare(right.name)
  );
}

function removeFile(file: StoredFile) {
  try {
    unlinkSync(file.path);
    console.warn('Removed old file:', file.name);
  } catch (error) {
    // Another cleanup may already have removed this file.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}

function cleanDirectory(
  directory: string,
  options: CleanupOptions,
  cutoff: Date | null,
): StoredFile[] {
  const { filename, logDirectory, activeLogFilename, maxFiles } = options;
  const files = listManagedFiles(directory, filename);
  const remaining: StoredFile[] = [];
  for (const file of files) {
    const active =
      directory === logDirectory && file.name === activeLogFilename;
    const stored = { ...file, path: join(directory, file.name), active };
    if (!active && cutoff && file.date < cutoff) {
      removeFile(stored);
    } else {
      remaining.push(stored);
    }
  }

  if (maxFiles === undefined || remaining.length <= maxFiles) {
    return remaining;
  }

  const closed = remaining.filter((file) => !file.active).sort(oldestFirst);
  const excess = remaining.length - maxFiles;
  for (const file of closed.splice(0, excess)) {
    removeFile(file);
  }
  return closed.concat(remaining.filter((file) => file.active));
}

function enforceSizeLimit(files: StoredFile[], maxBytes: number) {
  let activeBytes = 0;
  let retainedBytes = 0;
  const closed = [];
  for (const file of files) {
    const stats = lstatSync(file.path, { throwIfNoEntry: false });
    if (!stats?.isFile()) {
      continue;
    }
    if (file.active) {
      activeBytes = stats.size;
    } else {
      retainedBytes += stats.size;
      closed.push({ ...file, size: stats.size });
    }
  }

  if (activeBytes + retainedBytes > maxBytes) {
    for (const file of closed.sort(oldestFirst)) {
      removeFile(file);
      retainedBytes -= file.size;
      if (activeBytes + retainedBytes <= maxBytes) {
        break;
      }
    }
  }
  if (activeBytes > maxBytes) {
    console.warn('Active log exceeds maxTotalSizeMB:', `${activeBytes} bytes`);
  }
  // With only the active log left, there is nothing to evict until rotation.
  return retainedBytes > 0 ? maxBytes - retainedBytes : undefined;
}

function calculateCutoffDate(retentionDays: number): Date {
  const now = new Date();
  const cutoffDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  cutoffDate.setDate(cutoffDate.getDate() - retentionDays);
  return cutoffDate;
}

function normalizeRetentionDays(retentionDays: number): Date | null {
  if (!Number.isFinite(retentionDays) || retentionDays < 0) {
    console.warn(
      'Invalid retentionDays value, skipping retention cleanup:',
      retentionDays,
    );
    return null;
  }

  return calculateCutoffDate(retentionDays);
}

/** Apply age and count per directory, then the combined size budget. */
export function cleanupOldFiles(options: CleanupOptions): number | undefined {
  const { logDirectory, archiveDirectory, retentionDays, maxTotalBytes } =
    options;
  const cutoff = normalizeRetentionDays(retentionDays);
  if (
    !cutoff &&
    options.maxFiles === undefined &&
    maxTotalBytes === undefined
  ) {
    return;
  }

  try {
    let files = cleanDirectory(logDirectory, options, cutoff);
    if (
      archiveDirectory &&
      archiveDirectory !== logDirectory &&
      existsSync(archiveDirectory) &&
      realpathSync.native(archiveDirectory) !==
        realpathSync.native(logDirectory)
    ) {
      files = files.concat(cleanDirectory(archiveDirectory, options, cutoff));
    }
    if (maxTotalBytes !== undefined) {
      return enforceSizeLimit(files, maxTotalBytes);
    }
  } catch (error) {
    // Stop before evicting newer records if an older file cannot be inspected or removed.
    console.error('Error cleaning up old files:', error);
  }
  return undefined;
}
