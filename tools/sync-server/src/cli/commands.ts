import { parseArgs } from 'node:util';

import { listDevices, revokeDevice, type SyncDevice } from '../auth/devices.js';
import { issuePairCode } from '../auth/pair-codes.js';
import { CopyRefusedError } from '../backup/refused.js';
import { withDatabase, type CommandContext } from './context.js';
import { copy, makeKey, restore } from './copy-commands.js';
import { serve } from './serve.js';
import { SettingsError } from './settings.js';

const USAGE = `usage:
  sync-server serve                  pass workouts between paired devices
  sync-server pair --label "iPad"    show a code that pairs one device
  sync-server devices                list the devices
  sync-server revoke <device id>     stop one device from syncing
  sync-server copy                   make the copies that are due now
  sync-server make-key               make the key for network copies
  sync-server restore <copy> --to <new file>
                                     make a new server file from a copy`;

/** Runs one command and gives the exit code. `serve` runs until it is told to stop. */
export async function runCommand(
  args: readonly string[],
  context: CommandContext,
): Promise<number> {
  const [name, ...rest] = args;
  try {
    switch (name) {
      case 'serve':
        parseArgs({ args: rest, options: {} });
        return await serve(context);
      case 'pair':
        return await pair(rest, context);
      case 'devices':
        parseArgs({ args: rest, options: {} });
        return await withDatabase(context, (db) => printDevices(listDevices(db), context));
      case 'revoke':
        return await revoke(rest, context);
      case 'copy':
        parseArgs({ args: rest, options: {} });
        return await withDatabase(context, (db) => copy(db, context));
      case 'make-key':
        parseArgs({ args: rest, options: {} });
        return await makeKey(context);
      case 'restore':
        return await restore(rest, context);
      default:
        context.print(USAGE);
        return 2;
    }
  } catch (error) {
    if (!isOwnersMistake(error)) throw error;
    context.print(error.message);
    return 2;
  }
}

function pair(args: string[], context: CommandContext): Promise<number> {
  const { values } = parseArgs({ args, options: { label: { type: 'string' } } });
  const { label } = values;
  if (label === undefined) throw new SettingsError('pair needs --label, such as --label "iPad"');
  return withDatabase(context, (db) => {
    const { code, expiresAt } = issuePairCode(db, label, context.now());
    context.print(`Code for ${label}: ${code.slice(0, 4)}-${code.slice(4)}`);
    context.print(`It works once, until ${expiresAt.toLocaleTimeString()}.`);
    return 0;
  });
}

function revoke(args: string[], context: CommandContext): Promise<number> {
  const { positionals } = parseArgs({ args, options: {}, allowPositionals: true });
  const [id] = positionals;
  if (id === undefined || positionals.length > 1) {
    throw new SettingsError('revoke needs one device id; see: sync-server devices');
  }
  return withDatabase(context, (db) => {
    if (revokeDevice(db, id, context.now())) {
      context.print('Revoked. The device keeps its history and can be paired again.');
      return 0;
    }
    context.print('No paired device has that id.');
    return 1;
  });
}

function printDevices(devices: readonly SyncDevice[], { print }: CommandContext): number {
  if (devices.length === 0) print('No device has been paired.');
  for (const { id, label, createdAt, revokedAt, lastSeenAt } of devices) {
    const state =
      revokedAt === null ? `last seen ${lastSeenAt ?? 'never'}` : `revoked ${revokedAt}`;
    print(`${id}  ${label}  paired ${createdAt}  ${state}`);
  }
  return 0;
}

function isOwnersMistake(error: unknown): error is Error {
  if ([SettingsError, RangeError, CopyRefusedError].some((kind) => error instanceof kind)) {
    return true;
  }
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  if (code === 'EADDRINUSE' || code === 'EEXIST' || code === 'ENOENT') return true;
  return code?.startsWith('ERR_PARSE_ARGS') ?? false;
}
