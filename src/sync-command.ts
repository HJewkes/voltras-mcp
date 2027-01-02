// `voltras-mcp sync` (VW-1304): pair this computer with a sync server, see how sync is doing, and
// unpair it. The key is never printed.

import { rmSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { loadConfig, type Config } from './config.js';
import { driverOn } from './store/node-driver.js';
import { openReadOnly } from './store/portable/snapshot.js';
import { readServerAddress, redeemCode } from './sync/host/node/http-sync-server.js';
import { lastRunPath, readLastRun, type LastRun } from './sync/host/node/last-run.js';
import { draftKeyFile, readKeyFile, type KeyFileDraft } from './sync/host/node/sync-key.js';
import { RUN_PROBLEMS } from './sync/host/node/sync-runner.js';
import { OFF_REASONS, readSyncSetup } from './sync/host/node/sync-setup.js';
import { countWaiting } from './sync/store/waiting.js';
import { SyncRefusedError } from './sync/version-server.js';

const USAGE = `Usage:
  voltras-mcp sync status                      show whether this computer syncs
  voltras-mcp sync pair <address> <code>       pair it, with a code from the sync server
  voltras-mcp sync pair <address> <code> --replace
                                               pair it again and replace its key
  voltras-mcp sync unpair                      delete its key and stop syncing`;

export interface SyncCommandOutcome {
  readonly isOk: boolean;
  readonly message: string;
}

/** Called from `bin.ts`. */
export async function runSync(args: readonly string[]): Promise<void> {
  const { isOk, message } = await syncCommand(args, loadConfig());
  (isOk ? process.stdout : process.stderr).write(`${message}\n`);
  process.exitCode = isOk ? 0 : 1;
}

export async function syncCommand(
  args: readonly string[],
  config: Config,
): Promise<SyncCommandOutcome> {
  const words = readWords(args);
  const [command, address, code] = words?.positionals ?? [];
  const given = `${command} ${words?.positionals.length}`;
  if (given === 'pair 3') return pair(config, address!, code!, words!.replace);
  if (words?.replace) return failed(USAGE);
  if (given === 'status 1') return done(status(config));
  if (given === 'unpair 1') return unpair(config.syncKeyPath);
  return failed(USAGE);
}

function readWords(args: readonly string[]): { positionals: string[]; replace: boolean } | null {
  try {
    const { positionals, values } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: { replace: { type: 'boolean', default: false } },
    });
    return { positionals, replace: values.replace };
  } catch {
    return null;
  }
}

const done = (message: string): SyncCommandOutcome => ({ isOk: true, message });
const failed = (message: string): SyncCommandOutcome => ({ isOk: false, message });

async function pair(
  config: Config,
  address: string,
  code: string,
  replace: boolean,
): Promise<SyncCommandOutcome> {
  const path = config.syncKeyPath;
  const origin = readServerAddress(address);
  if (origin === null) {
    return failed('That is not an https address, such as https://server.example.ts.net.');
  }
  const old = readKeyFile(path);
  if (old === 'not_a_key') return failed(notAKey(path));
  if (old !== 'missing' && !replace) {
    return failed(
      `This computer is already paired with ${old.server}. Nothing was changed.\n` +
        'To pair it again and replace its key, add --replace.',
    );
  }
  const problem = await fetchKey(path, origin, code);
  if (problem !== null) return failed(problem);
  const isSet = config.syncServer !== undefined && readServerAddress(config.syncServer) === origin;
  return done(
    [
      `Paired with ${origin}. The key is in ${path}, and only you can read it.`,
      isSet
        ? 'Restart Voltras to start syncing.'
        : `To start syncing, set VMCP_SYNC_SERVER to ${origin} and restart Voltras.`,
      ...(old === 'missing' ? [] : [revokeHint(old.deviceId)]),
    ].join('\n'),
  );
}

/** Swaps the code for a key and saves it. Gives what went wrong, or `null`. */
async function fetchKey(path: string, origin: string, code: string): Promise<string | null> {
  let draft: KeyFileDraft;
  try {
    draft = draftKeyFile(path);
  } catch {
    return `A key cannot be saved at ${path}. The code was not used.`;
  }
  try {
    const credential = await redeemCode(origin, code);
    try {
      draft.save({ server: origin, ...credential });
      return null;
    } catch {
      return `The code was used, but the key could not be saved at ${path}.\n${revokeHint(credential.deviceId, 'lost')}`;
    }
  } catch (error) {
    return `${whyNotPaired(error, origin)}\nNothing was changed on this computer.`;
  } finally {
    draft.discard();
  }
}

function whyNotPaired(error: unknown, origin: string): string {
  if (!(error instanceof SyncRefusedError)) {
    return (
      `No sync server answered at ${origin}. Check the address and that the server is running, ` +
      'then try again. If the code no longer works, make a new one.'
    );
  }
  if (error.code !== 'pairing_refused') {
    return 'The sync server answered but would not pair this computer. Its own log says why.';
  }
  return (
    'That code did not work. It may be mistyped, used already or more than 5 minutes old. ' +
    'Make a new one on the server.'
  );
}

const notAKey = (path: string): string =>
  `${path} holds something that is not a key, so it was left alone. Move it away first.`;

const revokeHint = (deviceId: string, which = 'old'): string =>
  `The server still accepts the ${which} key. To end it, run this there: sync-server revoke ${deviceId}`;

function unpair(path: string): SyncCommandOutcome {
  const key = readKeyFile(path);
  if (key === 'missing') return done('This computer is not paired.');
  if (key === 'not_a_key') return failed(notAKey(path));
  rmSync(path);
  rmSync(lastRunPath(path), { force: true });
  return done(
    'This computer is unpaired and its key is deleted. If Voltras is running, it makes no new ' +
      'sync run. Your workouts stay here, and what was sent stays on the server.\n' +
      revokeHint(key.deviceId),
  );
}

function status(config: Config): string {
  const setup = readSyncSetup(config);
  const key = readKeyFile(config.syncKeyPath);
  return [
    typeof setup === 'string'
      ? `Sync is off: ${OFF_REASONS[setup]}.`
      : 'Sync is on while Voltras is running.',
    ...(typeof key === 'string' ? [] : [`This computer is paired with ${key.server}.`]),
    ...describeLastRun(readLastRun(lastRunPath(config.syncKeyPath))),
    describeWaiting(config.dbPath),
    'This is by the settings of this terminal. A server that Claude starts may have others.',
  ].join('\n');
}

function describeLastRun(run: LastRun | null): string[] {
  if (run === null) return ['Last sync: none yet.'];
  const { at, outcome, doneAt } = run;
  if (outcome === 'done') return [`Last sync: ${asTime(at)}.`];
  return [
    `Last try: ${asTime(at)}. ${asSentence(problemWith(outcome))}`,
    `Last sync: ${doneAt === null ? 'none yet' : asTime(doneAt)}.`,
  ];
}

function problemWith(outcome: Exclude<LastRun['outcome'], 'done'>): string {
  if (outcome === 'workout_open') return 'a workout was open, so it waited';
  if (outcome === 'failed') return 'it failed and will try again';
  return RUN_PROBLEMS[outcome];
}

const asSentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

const asTime = (iso: string): string => new Date(iso).toLocaleString();

function describeWaiting(dbPath: string): string {
  try {
    const db = driverOn(openReadOnly(dbPath));
    try {
      const { workouts, rigs } = countWaiting(db);
      if (workouts + rigs === 0) return 'Nothing is waiting to be sent.';
      return `Waiting to be sent: ${count(workouts, 'workout')} and ${count(rigs, 'rig')}.`;
    } finally {
      db.close();
    }
  } catch {
    return `How much is waiting is not known: ${dbPath} is missing or older than sync.`;
  }
}

const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
