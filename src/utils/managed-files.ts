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
