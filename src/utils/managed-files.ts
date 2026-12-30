import { readdirSync } from 'fs';

export interface ManagedFile {
  name: string;
  date: Date;
  index: number;
}

const suffix =
  /^(\d{4})-(\d{2})-(\d{2})(?:-([1-9]\d*))?\.(?:log|zip|tar\.gz|tar)$/;

export function listManagedFiles(
  directory: string,
  filename: string,
): ManagedFile[] {
  const prefix = filename + '-';
  const files: ManagedFile[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.startsWith(prefix)) {
      continue;
    }

    const match = suffix.exec(entry.name.slice(prefix.length));
    if (!match) {
      continue;
    }

    const [, year, month, day, segment] = match;
    const date = new Date(Number(year), Number(month) - 1, Number(day));
    const index = Number(segment ?? 0);
    // Date normalizes out-of-range values such as February 31.
    if (
      date.getFullYear() === Number(year) &&
      date.getMonth() === Number(month) - 1 &&
      date.getDate() === Number(day) &&
      Number.isSafeInteger(index)
    ) {
      files.push({ name: entry.name, date, index });
    }
  }
  return files;
}

/** Resume the newest writable segment, skipping indexes already archived. */
export function findSegmentIndex(
  logDirectory: string,
  filename: string,
  date: string,
  archiveDirectory?: string,
): number {
  let index = 0;
  const directories = new Set([logDirectory, archiveDirectory || logDirectory]);
  for (const directory of directories) {
    try {
      for (const file of listManagedFiles(directory, filename)) {
        if (!file.name.startsWith(`${filename}-${date}`)) {
          continue;
        }
        if (file.name.endsWith('.log')) {
          if (directory === logDirectory) {
            index = Math.max(index, file.index);
          }
        } else {
          index = Math.max(index, file.index + 1);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`Error reading segments in ${directory}:`, error);
      }
    }
  }
  return index;
}
