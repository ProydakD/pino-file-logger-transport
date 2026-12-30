// Preload only in the worker. Delay the first ZIP publication past both
// ThreadStream waits without changing the stream or its backpressure.
import fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const link = fs.link;
fs.link = async (source, target) => {
  fs.link = link;
  await delay(11000);
  return link(source, target);
};
