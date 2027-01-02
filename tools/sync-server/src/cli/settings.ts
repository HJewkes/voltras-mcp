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

function required(env: Environment, name: string, what: string): string {
  const value = env[name]?.trim();
  if (!value) throw new SettingsError(`${name} is not set: ${what}`);
  return value;
}
