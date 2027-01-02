// Which requests the remote listener admits (VW-854).
//
// The remote port exists only for `tailscale serve`. The pairing cookie is the
// authentication. The proxy checks before it catch a wrong Serve setup and DNS rebinding;
// a local process can forge all of them, and still has no cookie.
//
// Everything is refused unless this file admits it, so a route added to `server.ts` is
// closed to an unpaired device without anyone remembering to close it.

import type { IncomingHttpHeaders } from 'node:http';

import {
  checkRemoteOrigin,
  type WriteGuardHeaders,
  type WriteGuardRejection,
} from '../write-guard.js';
import type { PairedDevice } from './paired-devices.js';
import { PAIRING_LIFETIME_MS } from './pairing-lifetime.js';

const DEVICE_COOKIE = '__Host-vmcp_device';

/** Where the pairing page posts its code. */
export const PAIR_PATH = '/api/pair';

/** An unpaired device gets the pairing page here; a paired one gets the dashboard. */
export const PAIR_PAGE_PATHS: ReadonlySet<string> = new Set(['/', '/app']);

/**
 * Files any tailnet device may read. Exact paths, never a prefix. A browser fetches the
 * manifest without cookies, so these cannot need pairing, and must hold nothing personal.
 */
export const PUBLIC_ASSETS: ReadonlySet<string> = new Set([
  '/app/manifest.webmanifest',
  '/app/icons/icon-192.png',
  '/app/icons/icon-512.png',
  '/app/icons/icon-maskable-512.png',
  '/app/icons/apple-touch-icon.png',
]);

export interface GateRequest {
  readonly method: string | undefined;
  readonly pathname: string;
  readonly headers: IncomingHttpHeaders;
}

export interface GateRules {
  /** The configured `ts.net` name, lower-cased. */
  readonly host: string;
  authenticate(credential: string, login: string): PairedDevice | null;
}

export type Verdict =
  | { kind: 'refused'; rejection: WriteGuardRejection }
  /** The proxy setup is wrong, which the owner needs to hear about. */
  | { kind: 'misconfigured'; rejection: WriteGuardRejection }
  | { kind: 'public_asset' }
  | { kind: 'pair_page' }
  | { kind: 'pair'; login: string }
  | { kind: 'paired'; device: PairedDevice; stillPaired: () => boolean };

export function judgeRequest(request: GateRequest, rules: GateRules): Verdict {
  const { method, pathname, headers } = request;
  const misconfigured = checkProxy(headers, rules.host);
  if (misconfigured !== null) return { kind: 'misconfigured', rejection: misconfigured };
  const login = single(headers['tailscale-user-login']);
  if (login === undefined) return { kind: 'misconfigured', rejection: LOGIN_REQUIRED };

  if (method === 'GET' && PUBLIC_ASSETS.has(pathname)) return { kind: 'public_asset' };
  if (method === 'POST' && pathname === PAIR_PATH) {
    const rejection = checkRemoteOrigin(originHeaders(headers), remoteOrigin(rules.host));
    return rejection === null ? { kind: 'pair', login } : { kind: 'refused', rejection };
  }

  const credential = readDeviceCookie(headers.cookie);
  const device = credential === null ? null : rules.authenticate(credential, login);
  if (credential !== null && device !== null) {
    const stillPaired = (): boolean => rules.authenticate(credential, login) !== null;
    return { kind: 'paired', device, stillPaired };
  }
  if (method === 'GET' && PAIR_PAGE_PATHS.has(pathname)) return { kind: 'pair_page' };
  return { kind: 'refused', rejection: NOT_PAIRED };
}

export function remoteOrigin(host: string): string {
  return `https://${host}`;
}

/** `Lax`, because `Strict` can drop the cookie when another app opens the page. */
export function deviceCookie(credential: string): string {
  const maxAge = PAIRING_LIFETIME_MS / 1000;
  return `${DEVICE_COOKIE}=${credential}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

/** The configured name, lower-cased, or `null` unless it is a plain DNS name. */
export function parseRemoteHost(raw: string): string | null {
  const host = raw.trim().toLowerCase();
  const label = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
  // The last label starts with a letter, which keeps an IP address out.
  const dnsName = new RegExp(`^(${label}\\.)+(?=[a-z])${label}$`);
  return host.length <= 253 && dnsName.test(host) ? host : null;
}

function checkProxy(headers: IncomingHttpHeaders, host: string): WriteGuardRejection | null {
  if (headers['tailscale-funnel-request'] !== undefined) {
    return refusal('funnel_request', 'the dashboard is not available over the public internet');
  }
  const named = [headers.host, single(headers['x-forwarded-host'])];
  if (named.some((name) => name?.toLowerCase() !== host)) {
    return refusal('foreign_host', 'the dashboard does not answer on this host');
  }
  if (single(headers['x-forwarded-proto']) !== 'https') {
    return refusal('https_required', 'the dashboard answers only over https');
  }
  return null;
}

const LOGIN_REQUIRED = refusal('login_required', 'the request carries no tailnet user');

const NOT_PAIRED: WriteGuardRejection = {
  status: 401,
  error: 'not_paired',
  message: 'this device is not paired',
};

function refusal(error: string, message: string): WriteGuardRejection {
  return { status: 403, error, message };
}

function originHeaders(
  headers: IncomingHttpHeaders,
): Pick<WriteGuardHeaders, 'origin' | 'contentType'> {
  return { origin: headers.origin, contentType: headers['content-type'] };
}

function single(raw: string | string[] | undefined): string | undefined {
  return typeof raw === 'string' && raw !== '' ? raw : undefined;
}

/** Null unless the cookie is there exactly once: two values mean one was planted. */
function readDeviceCookie(header: string | undefined): string | null {
  const values = (header ?? '')
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(`${DEVICE_COOKIE}=`))
    .map((pair) => pair.slice(DEVICE_COOKIE.length + 1));
  return values.length === 1 ? values[0] : null;
}
