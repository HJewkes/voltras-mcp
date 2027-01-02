import { createHash } from 'node:crypto';

import { startListener } from '../http/listener.js';
import { writeLogLine } from '../log.js';
import { openVersionsDatabase } from '../versions/database.js';
import { createVersionStore } from '../versions/version-store.js';
import { type CommandContext } from './commands.js';
import { readDbPath, readListenerSettings } from './settings.js';

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Serves until the process is told to stop, then finishes the requests it has. */
export async function serve({ env, now }: CommandContext): Promise<number> {
  const { port, proxy } = readListenerSettings(env);
  const log = writeLogLine;
  const db = openVersionsDatabase(readDbPath(env));
  try {
    const versions = createVersionStore({ db, sha256, now, log });
    // No copies are made yet, and "unknown" is what a device must be told until they are.
    const copyAges = () => ({ nightlyCopyAgeSec: null, nasCopyAgeSec: null });
    const stopped = stopSignal();
    const listener = await startListener({ port, proxy, db, versions, copyAges, now, log });
    log({ event: 'listening', port: listener.port });
    await stopped;
    await listener.close();
    log({ event: 'stopped' });
    return 0;
  } finally {
    db.close();
  }
}

function stopSignal(): Promise<void> {
  return new Promise((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => resolve());
  });
}
