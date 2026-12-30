/**
 * Schedules buffer flush with timeout
 *
 * @param flushTimer - Current flush timer
 * @param flushBuffer - Function to flush buffer
 * @param flushInterval - Flush interval in milliseconds
 * @returns New flush timer
 */
export function scheduleFlush(
  flushTimer: NodeJS.Timeout | null,
  flushBuffer: () => void,
  flushInterval: number
): NodeJS.Timeout {
  if (flushTimer) {
    clearTimeout(flushTimer);
  }

  return setTimeout(() => {
    flushBuffer();
  }, flushInterval);
}
