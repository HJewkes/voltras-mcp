import { existsSync } from 'node:fs';
import { type DatabaseSync } from 'node:sqlite';

import { openVersionsDatabase } from '../versions/database.js';
import { readDbPath, SettingsError } from './settings.js';

export interface CommandContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly now: () => Date;
  /** Answers for the owner's own screen. They may hold a label or a code; the log never does. */
  readonly print: (line: string) => void;
}

/** Only `serve` may make the file: a mistyped path would otherwise pair with an empty server. */
export async function withDatabase(
  context: CommandContext,
  work: (db: DatabaseSync) => number | Promise<number>,
): Promise<number> {
  const path = readDbPath(context.env);
  if (!existsSync(path)) {
    throw new SettingsError('SYNC_SERVER_DB_PATH names no file; start the server once first');
  }
  const db = openVersionsDatabase(path);
  try {
    return await work(db);
  } finally {
    db.close();
  }
}
