import { createHash } from 'node:crypto';

import { keepCopies } from '../backup/due-copies.js';
import { nasCopyAgeSec } from '../backup/nas.js';
import { nightlyCopyAgeSec } from '../backup/nightly.js';
import { createFirstCopyStore, type FirstCopyStore } from '../first-copy/first-copy-store.js';
import { startListener } from '../http/listener.js';
import { errorKind, writeLogLine, type ServerLog } from '../log.js';
import { openVersionsDatabase } from '../versions/database.js';
import { createVersionStore } from '../versions/version-store.js';
import { type CommandContext } from './context.js';
import { readCopySettings, readDbPath, readListenerSettings } from './settings.js';

const TIDY_EVERY_MS = 60 * 60 * 1000;

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Serves until the process is told to stop, then finishes the requests it has. */
export async function serve({ env, now }: CommandContext): Promise<number> {
  const { port, proxy } = readListenerSettings(env);
  const copies = readCopySettings(env);
  const dbPath = readDbPath(env);
  const log = writeLogLine;
  const db = openVersionsDatabase(dbPath);
  try {
    const versions = createVersionStore({ db, sha256, now, log });
    const firstCopy = createFirstCopyStore({ folder: `${dbPath}.first-copy`, now });
    const copyAges = () => ({
      nightlyCopyAgeSec: nightlyCopyAgeSec(copies.folder, now()),
      nasCopyAgeSec: nasCopyAgeSec(db, now()),
    });
    const stopped = stopSignal();
    const listener = await startListener({
      port,
      proxy,
      db,
      versions,
      firstCopy,
      copyAges,
      now,
      log,
    });
    log({ event: 'listening', port: listener.port });
    const stopCopies = keepCopies({ db, copies, now, log });
    const stopTidying = keepTidy(firstCopy, log);
    await stopped;
    stopTidying();
    await Promise.all([listener.close(), stopCopies()]);
    log({ event: 'stopped' });
    return 0;
  } finally {
    db.close();
  }
}

/** Removes an unused first copy within an hour of its day being over. Returns what stops it. */
function keepTidy(firstCopy: FirstCopyStore, log: ServerLog): () => void {
  const tidy = async (): Promise<void> => {
    try {
      const count = await firstCopy.tidy();
      if (count > 0) log({ event: 'first_copy_expired', count });
    } catch (error) {
      log({ event: 'request_failed', route: 'first_copy_tidy', error: errorKind(error) });
    }
  };
  void tidy();
  const timer = setInterval(() => void tidy(), TIDY_EVERY_MS);
  return () => clearInterval(timer);
}

function stopSignal(): Promise<void> {
  return new Promise((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => resolve());
  });
}
