import { type DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

import { makeDueCopies } from '../backup/due-copies.js';
import { nasCopyAgeSec } from '../backup/nas.js';
import { nightlyCopyAgeSec } from '../backup/nightly.js';
import { restoreCopy } from '../backup/restore.js';
import { makeKeyFile, readKeyFile } from '../backup/sealed-file.js';
import { writeLogLine } from '../log.js';
import { type CommandContext } from './context.js';
import { readCopySettings, readDbPath, readKeyPath, SettingsError } from './settings.js';

export async function copy(db: DatabaseSync, { env, now, print }: CommandContext): Promise<number> {
  const copies = readCopySettings(env);
  const failures = await makeDueCopies({ db, copies, now, log: writeLogLine });
  for (const error of failures) print(`Failed: ${(error as Error).message}`);
  const age = (seconds: number | null): string =>
    seconds === null ? 'none' : `${Math.floor(seconds / 3600)} hours old`;
  print(`Nightly copy: ${age(nightlyCopyAgeSec(copies.folder, now()))}.`);
  print(`Network copy: ${copies.nas ? age(nasCopyAgeSec(db, now())) : 'not set up'}.`);
  return failures.length === 0 ? 0 : 1;
}

export async function makeKey({ env, print }: CommandContext): Promise<number> {
  const { folder, nas } = readCopySettings(env);
  const path = readKeyPath(env);
  await makeKeyFile(path, nas ? [folder, nas.folder] : [folder]);
  print(`Made ${path}. Keep a second copy of it away from this computer and from the network`);
  print('folder: without the key, nobody can open the network copies, you included.');
  return 0;
}

export async function restore(args: string[], context: CommandContext): Promise<number> {
  const { env, print } = context;
  const options = { to: { type: 'string' } } as const;
  const { positionals, values } = parseArgs({ args, options, allowPositionals: true });
  const [from] = positionals;
  if (from === undefined || positionals.length > 1 || !values.to) {
    throw new SettingsError('restore needs a copy and a new file: restore <copy> --to <new file>');
  }
  const readKey = () => readKeyFile(readKeyPath(env), []);
  const current = readDbPath(env);
  const result = await restoreCopy({ copy: from, target: values.to, current, readKey });
  print(`Restored ${result.versions} versions. To use it, stop the server, set`);
  print('SYNC_SERVER_DB_PATH to the new file, and start the server again.');
  if (result.revokedAgain === null) {
    print('The file in use does not say which devices were revoked after this copy was made.');
    print('Run `sync-server devices` on the new file, and revoke those again.');
  } else if (result.revokedAgain > 0) {
    print(`Devices revoked since the copy was made are revoked here too: ${result.revokedAgain}.`);
  }
  print('A device paired after the copy was made has to be paired again.');
  return 0;
}
