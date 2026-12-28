/** What the `#/devices` page says, worked out from the server's reply. Pure; no DOM. */
import type { CodeReply, DevicesReply, ListedDevice } from '../../remote/pairing-routes.js';

type OffReason = NonNullable<NonNullable<DevicesReply['remoteAccess']>['reason']>;

/** Why remote access is off, and what to do. The same reasons as `docs/remote-access.md`. */
export const OFF_REASONS: Readonly<Record<OffReason, { why: string; fix: string }>> = {
  not_configured: {
    why: 'This Mac has no address for phones to use.',
    fix: 'Set VMCP_REMOTE_HOST to its full Tailscale name, then restart voltras-mcp.',
  },
  dashboard_off: {
    why: 'The dashboard was not running when voltras-mcp started.',
    fix: 'Remove VMCP_DASHBOARD_PORT=off if you set it, then restart voltras-mcp.',
  },
  invalid_host: {
    why: 'VMCP_REMOTE_HOST is not a plain name.',
    fix: 'Use the bare name, such as mac.example.ts.net, then restart voltras-mcp.',
  },
  invalid_port: {
    why: 'VMCP_REMOTE_PORT is not a port number.',
    fix: 'Remove it, or set it to a number from 1 to 65535, then restart voltras-mcp.',
  },
  port_in_use: {
    why: 'Another program has the port phones connect to.',
    fix: 'It is often a second voltras-mcp. Close it, then restart this one.',
  },
  bind_failed: {
    why: 'The port phones connect to could not be opened.',
    fix: 'Restart voltras-mcp. If it happens again, read the server log.',
  },
};

/** The page's own host names on the Mac. Empty is a page with no address, as in a test. */
const MAC_HOSTS = new Set(['', 'localhost', '127.0.0.1', '[::1]']);

export function isOnTheMac(): boolean {
  return typeof window === 'undefined' || MAC_HOSTS.has(window.location.hostname);
}

/** Split in two halves for reading aloud. The phone accepts it with or without the space. */
export function formatCode(code: string): string {
  return `${code.slice(0, 4)} ${code.slice(4)}`;
}

/** The address as someone would type it. */
export function typedAddress(address: string): string {
  return address.replace(/^https:\/\//, '');
}

export function countdown(expiresAt: string, now: number): string {
  const seconds = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export type CodeState = 'live' | 'expired' | 'spent';

/** Spent: used, replaced from another tab, or stopped by five wrong tries. */
export function codeStateOf(
  code: Pick<CodeReply, 'expiresAt'>,
  reply: Pick<DevicesReply, 'codeExpiresAt'>,
  now: number,
): CodeState {
  if (now >= Date.parse(code.expiresAt)) return 'expired';
  return reply.codeExpiresAt === code.expiresAt ? 'live' : 'spent';
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** When it was last seen, else when it was paired: the server forgets the first on a restart. */
export function deviceDetail(device: ListedDevice, now: number): string {
  if (device.lastSeenAt !== null) return `Last seen ${ago(now - Date.parse(device.lastSeenAt))}`;
  const paired = new Date(device.createdAt);
  return `Paired ${paired.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

function ago(ms: number): string {
  if (ms < MINUTE_MS) return 'just now';
  if (ms < HOUR_MS) return plural(Math.floor(ms / MINUTE_MS), 'minute');
  if (ms < DAY_MS) return plural(Math.floor(ms / HOUR_MS), 'hour');
  return plural(Math.floor(ms / DAY_MS), 'day');
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
}
