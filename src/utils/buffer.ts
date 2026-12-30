/** A single writer drains entries in order, including arrivals during I/O. */
export function createLogBuffer(
  bufferSize: number,
  flushInterval: number,
  write: (entries: string[]) => Promise<void>,
) {
  let entries: string[] = [];
  let timer: NodeJS.Timeout | undefined;
  let writing: Promise<void> | undefined;

  async function drain() {
    try {
      while (entries.length > 0) {
        const batch = entries;
        entries = [];
        await write(batch);
      }
    } finally {
      writing = undefined;
    }
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!writing && entries.length > 0) {
      writing = drain();
    }
    return writing;
  }

  function push(entry: string) {
    entries.push(entry);
    if (entries.length >= bufferSize) {
      return flush();
    }
    if (!timer && !writing) {
      timer = setTimeout(() => {
        flush()?.catch((error) => console.error('Error flushing logs:', error));
      }, flushInterval);
    }
    return undefined;
  }

  return { push, flush };
}
