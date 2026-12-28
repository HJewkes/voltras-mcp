// The dashboard's second port, for paired devices over `tailscale serve` (VW-854).
//
// It binds loopback, like the first port, and Serve is the only thing meant to reach it.
// Which port a request arrives on decides its rules, so a mistake in reading a header here
// can refuse a request but cannot give it loopback trust.
//
// It never moves to another port: Serve would then reach whatever took this one. When it
// cannot start it stays off and `server.health` says why. The server runs on regardless.

import { createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Config } from '../../config.js';
import { log } from '../../logger.js';
import type { RemoteAccessStatus } from '../../state/server-state.js';
import {
  DEFAULT_DASHBOARD_HOST,
  isAddressInUse,
  listenOnPort,
  readJsonBody,
  requestUrl,
  sendHtml,
  sendJson,
  sendRejection,
  serveDashboardRequest,
  serveSpaAsset,
  type DashboardServerState,
  type ListenerHandle,
} from '../server.js';
import type { RemoteAccess } from '../write-guard.js';
import { deviceCookie, judgeRequest, parseRemoteHost, remoteOrigin } from './gate.js';
import { renderPairPage } from './pair-page.js';
import type { PairedDevice, PairedDevices } from './paired-devices.js';
import type { PairingCodes } from './pairing-codes.js';
import type { Pairing } from './pairing-routes.js';

/** How long an open response can outlive a revoke or an expiry. */
export const PAIRING_RECHECK_MS = 5000;

/** One warning per failed check per minute, so a wrong setup cannot flood the log. */
const REFUSAL_LOG_INTERVAL_MS = 60_000;

export interface RemoteListenerOptions {
  /** A name {@link parseRemoteHost} accepted. */
  host: string;
  port: number;
  state: DashboardServerState;
  devices: PairedDevices;
  codes: PairingCodes;
  recheckMs?: number;
}

interface RemoteContext extends Required<RemoteListenerOptions> {
  readonly startedAt: number;
  readonly writeTokenKey: Buffer;
  readonly warnRefused: (check: string) => void;
}

export function startRemoteListener(opts: RemoteListenerOptions): Promise<ListenerHandle> {
  const context: RemoteContext = {
    recheckMs: PAIRING_RECHECK_MS,
    ...opts,
    startedAt: Date.now(),
    writeTokenKey: randomBytes(32),
    warnRefused: refusalWarner(),
  };
  return listenOnPort(opts.port, DEFAULT_DASHBOARD_HOST, (req, res) =>
    handleRemoteRequest(req, res, context),
  );
}

export interface RemoteAccessHandle {
  readonly status: RemoteAccessStatus;
  close(): Promise<void>;
}

/**
 * Start the remote listener if the config asks for it. Never throws. `pairing` is the same
 * object the Mac's own routes hold, so a code made there works here.
 */
export async function startRemoteAccess(
  config: Pick<Config, 'remoteHost' | 'remotePort'>,
  state: DashboardServerState,
  dashboardUp: boolean,
  pairing: Pairing,
): Promise<RemoteAccessHandle> {
  if (config.remoteHost === undefined) return off('not_configured');
  if (!dashboardUp) return failed('dashboard_off', 'the dashboard is not running');
  const host = parseRemoteHost(config.remoteHost);
  if (host === null) return failed('invalid_host', 'VMCP_REMOTE_HOST is not a plain host name');
  if (config.remotePort === null) {
    return failed('invalid_port', 'VMCP_REMOTE_PORT is not a port number');
  }
  const port = config.remotePort;
  try {
    const listener = await startRemoteListener({ host, port, state, ...pairing });
    log.info(`remote access listening on ${DEFAULT_DASHBOARD_HOST}:${listener.port}`);
    return {
      status: { listening: true, port: listener.port, reason: null },
      close: listener.close,
    };
  } catch (err) {
    if (isAddressInUse(err)) return failed('port_in_use', `port ${port} is already in use`);
    return failed('bind_failed', `port ${port} could not be opened`);
  }
}

type OffReason = NonNullable<RemoteAccessStatus['reason']>;

function off(reason: OffReason): RemoteAccessHandle {
  return { status: { listening: false, port: null, reason }, close: () => Promise.resolve() };
}

function failed(reason: OffReason, why: string): RemoteAccessHandle {
  log.error(`remote access is off: ${why}`);
  return off(reason);
}

async function handleRemoteRequest(
  req: IncomingMessage,
  res: ServerResponse,
  context: RemoteContext,
): Promise<void> {
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('x-content-type-options', 'nosniff');
  const url = requestUrl(req);
  const { method, headers } = req;
  const verdict = judgeRequest(
    { method, headers, pathname: url.pathname },
    { host: context.host, authenticate: (...claim) => context.devices.authenticate(...claim) },
  );
  switch (verdict.kind) {
    case 'misconfigured':
      context.warnRefused(verdict.rejection.error);
      return sendRejection(res, verdict.rejection);
    case 'refused':
      return sendRejection(res, verdict.rejection);
    case 'public_asset':
      return serveSpaAsset(res, url.pathname);
    case 'pair_page':
      return sendPairPage(res);
    case 'pair':
      return pairDevice(req, res, context, verdict.login);
    case 'paired': {
      closeWhenUnpaired(res, verdict.stillPaired, context.recheckMs);
      const access = accessFor(verdict.device, context);
      const runtime = { startedAt: context.startedAt, access };
      return serveDashboardRequest(req, res, url, context.state, runtime);
    }
  }
}

function accessFor(device: PairedDevice, context: RemoteContext): RemoteAccess {
  const writeToken = createHmac('sha256', context.writeTokenKey).update(device.id).digest('hex');
  return { via: 'remote', writeToken, origin: remoteOrigin(context.host), device };
}

function sendPairPage(res: ServerResponse): void {
  const page = renderPairPage(randomBytes(16).toString('base64'));
  res.setHeader('content-security-policy', page.contentSecurityPolicy);
  sendHtml(res, 200, page.html);
}

/** Every wrong, expired, used, missing or unreadable code gets the same answer. */
async function pairDevice(
  req: IncomingMessage,
  res: ServerResponse,
  { codes, devices }: RemoteContext,
  login: string,
): Promise<void> {
  const body = await readJsonBody(req).catch((): Record<string, unknown> => ({}));
  const offer = codes.redeem(body.code);
  if (offer === null) {
    sendJson(res, 403, { error: 'pairing_refused', message: 'that code did not work' });
    return;
  }
  const { device, credential } = devices.pair({ ...offer, login });
  res.setHeader('set-cookie', deviceCookie(credential));
  sendJson(res, 200, { ok: true, label: device.label });
}

/** Covers every response rather than the stream alone, so a second long one is covered too. */
function closeWhenUnpaired(
  res: ServerResponse,
  stillPaired: () => boolean,
  recheckMs: number,
): void {
  const timer = setInterval(() => {
    if (!stillPaired()) res.destroy();
  }, recheckMs);
  timer.unref();
  res.once('close', () => clearInterval(timer));
}

function refusalWarner(): (check: string) => void {
  const lastWarnedAt = new Map<string, number>();
  return (check) => {
    const now = Date.now();
    if (now - (lastWarnedAt.get(check) ?? -Infinity) < REFUSAL_LOG_INTERVAL_MS) return;
    lastWarnedAt.set(check, now);
    log.warn(`remote access refused a request: ${check}. Check the Serve setup.`);
  };
}
