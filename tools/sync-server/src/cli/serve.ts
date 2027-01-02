import { createHash } from 'node:crypto';

import { keepCopies } from '../backup/due-copies.js';
import { nasCopyAgeSec } from '../backup/nas.js';
import { nightlyCopyAgeSec } from '../backup/nightly.js';
import { startListener } from '../http/listener.js';
import { writeLogLine } from '../log.js';
import { openVersionsDatabase } from '../versions/database.js';
import { createVersionStore } from '../versions/version-store.js';
import { type CommandContext } from './context.js';
import { readCopySettings, readDbPath, readListenerSettings } from './settings.js';

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Serves until the process is told to stop, then finishes the requests it has. */
export async function serve({ env, now }: CommandContext): Promise<number> {
  const { port, proxy } = readListenerSettings(env);
  const copies = readCopySettings(env);
  const log = writeLogLine;
  const db = openVersionsDatabase(readDbPath(env));
  try {
    const versions = createVersionStore({ db, sha256, now, log });
    const copyAges = () => ({
      nightlyCopyAgeSec: nightlyCopyAgeSec(copies.folder, now()),
      nasCopyAgeSec: nasCopyAgeSec(db, now()),
    });
    const stopped = stopSignal();
    const listener = await startListener({ port, proxy, db, versions, copyAges, now, log });
    log({ event: 'listening', port: listener.port });
    const stopCopies = keepCopies({ db, copies, now, log });
    await stopped;
    await Promise.all([listener.close(), stopCopies()]);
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
