import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { type CopySettings } from '../backup/due-copies.js';
import { type ProxyRules } from '../http/gate.js';
import { parseRemoteHost } from '../../../../src/dashboard/remote/gate.js';

type Environment = Readonly<Record<string, string | undefined>>;

/** A setting is missing or wrong. The message names the setting and never quotes its value. */
export class SettingsError extends Error {}

export function readDbPath(env: Environment): string {
  return required(env, 'SYNC_SERVER_DB_PATH', 'the server file');
}

/** Everything `serve` needs. None has a default: a guess here would open the wrong door. */
export function readListenerSettings(env: Environment): { port: number; proxy: ProxyRules } {
  const rawPort = required(env, 'SYNC_SERVER_PORT', 'the port that Tailscale Serve passes to');
  const port = /^\d{1,5}$/.test(rawPort) ? Number(rawPort) : Number.NaN;
  if (!(port <= 65_535)) throw new SettingsError('SYNC_SERVER_PORT is not a port number');
  const host = parseRemoteHost(
    required(env, 'SYNC_SERVER_HOST', "this computer's private-network name"),
  );
  if (host === null) throw new SettingsError('SYNC_SERVER_HOST is not a plain host name');
  const login = required(env, 'SYNC_SERVER_LOGIN', "the owner's Tailscale login");
  return { port, proxy: { host, login } };
}

/** Where copies go. The network folder is optional; its key is not, once there is one. */
export function readCopySettings(env: Environment): CopySettings {
  const folder = required(env, 'SYNC_SERVER_COPIES_DIR', 'the folder for nightly copies');
  // Old copies are removed by name, so the server's own file must not be among them.
  if (realPath(dirname(readDbPath(env))) === realPath(folder)) {
    throw new SettingsError('SYNC_SERVER_COPIES_DIR must not be the folder of the server file');
  }
  const nasFolder = env['SYNC_SERVER_NAS_DIR']?.trim();
  return { folder, nas: nasFolder ? { folder: nasFolder, keyPath: readKeyPath(env) } : null };
}

export function readKeyPath(env: Environment): string {
  return required(env, 'SYNC_SERVER_NAS_KEY_PATH', 'the file with the key for network copies');
}

function realPath(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    return full === dirname(full) ? full : join(realPath(dirname(full)), basename(full));
  }
}

function required(env: Environment, name: string, what: string): string {
  const value = env[name]?.trim();
  if (!value) throw new SettingsError(`${name} is not set: ${what}`);
  return value;
}
