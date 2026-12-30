import { lstatSync, realpathSync, unlinkSync } from 'fs';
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

export type SizeBudget =
  | { state: 'disabled' | 'active-only' | 'retry' }
  | { state: 'tracking'; activeSizeLimit: number };

function oldestFirst(left: ManagedFile, right: ManagedFile): number {
  return (
    left.date.getTime() - right.date.getTime() ||
    left.index - right.index ||
    left.name.localeCompare(right.name)
  );
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function removeFile(file: StoredFile) {
  try {
    unlinkSync(file.path);
    console.warn('Removed old file:', file.name);
  } catch (error) {
    // Another cleanup may already have removed this file.
    if (!isMissing(error)) {
      throw error;
    }
  }
}

function isSeparateArchiveDirectory(directory: string, logDirectory: string) {
  let archivePath: string;
  try {
    archivePath = realpathSync.native(directory);
  } catch (error) {
    // The archive directory is created lazily on the first compression.
    if (isMissing(error)) {
      return false;
    }
    throw error;
  }
  return archivePath !== realpathSync.native(logDirectory);
}

function cleanDirectory(
  directory: string,
  options: CleanupOptions,
  cutoff: Date | null,
): StoredFile[] {
  const { filename, logDirectory, activeLogFilename, maxFiles } = options;
  const files = listManagedFiles(directory, filename);
  const expired: StoredFile[] = [];
  const remaining: StoredFile[] = [];
  for (const file of files) {
    const active =
      directory === logDirectory && file.name === activeLogFilename;
    const stored = { ...file, path: join(directory, file.name), active };
    if (!active && cutoff && file.date < cutoff) {
      expired.push(stored);
    } else {
      remaining.push(stored);
    }
  }

  for (const file of expired.sort(oldestFirst)) {
    removeFile(file);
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

function enforceSizeLimit(files: StoredFile[], maxBytes: number): SizeBudget {
  let activeBytes = 0;
  let retainedBytes = 0;
  const closed = [];
  for (const file of files) {
    const stats = lstatSync(file.path);
    if (!stats.isFile()) {
      continue;
    }
    if (file.active) {
      activeBytes = stats.size;
    } else {
      retainedBytes += stats.size;
      closed.push({ ...file, size: stats.size });
    }
  }

  let remaining = closed.length;
  if (activeBytes + retainedBytes > maxBytes) {
    for (const file of closed.sort(oldestFirst)) {
      removeFile(file);
      remaining--;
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
  return remaining === 0
    ? { state: 'active-only' }
    : { state: 'tracking', activeSizeLimit: maxBytes - retainedBytes };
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
export function cleanupOldFiles(options: CleanupOptions): SizeBudget {
  const { logDirectory, archiveDirectory, retentionDays, maxTotalBytes } =
    options;
  const cutoff = normalizeRetentionDays(retentionDays);
  if (
    !cutoff &&
    options.maxFiles === undefined &&
    maxTotalBytes === undefined
  ) {
    return { state: 'disabled' };
  }

  const directories = new Set([logDirectory, archiveDirectory || logDirectory]);
  let files: StoredFile[] = [];
  let complete = true;
  for (const directory of directories) {
    try {
      if (
        directory !== logDirectory &&
        !isSeparateArchiveDirectory(directory, logDirectory)
      ) {
        continue;
      }
      files = files.concat(cleanDirectory(directory, options, cutoff));
    } catch (error) {
      complete = false;
      console.error(`Error cleaning up ${directory}:`, error);
    }
  }

  if (maxTotalBytes === undefined) {
    return { state: 'disabled' };
  }
  // Only local policies are safe while part of the inventory is unknown.
  if (!complete) {
    return { state: 'retry' };
  }
  try {
    return enforceSizeLimit(files, maxTotalBytes);
  } catch (error) {
    console.error('Error enforcing maxTotalSizeMB:', error);
    return { state: 'retry' };
  }
}
