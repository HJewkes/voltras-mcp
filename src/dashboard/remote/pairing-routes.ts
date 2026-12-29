// The Mac's own routes for pairing, listing and revoking phones and iPads (VW-854).
//
// Only the loopback listener is given these. The remote listener has no way to reach them,
// so a paired device cannot pair or revoke another.
//
// The code is in one reply, to the POST that made it. No GET returns it, and it is never
// logged or put in an address.

import type { IncomingMessage, ServerResponse } from 'node:http';

import type { RemoteAccessStatus } from '../../state/server-state.js';
import {
  readJsonBody,
  sendJson,
  sendRejection,
  writeGuardHeaders,
  type LoopbackRoutes,
} from '../server.js';
import { checkWriteAccess, type RequestAccess } from '../write-guard.js';
import { parseRemoteHost, remoteOrigin } from './gate.js';
import type { DeviceKind, PairedDevice, PairedDevices } from './paired-devices.js';
import type { IssuedPairingCode, PairingCodes } from './pairing-codes.js';

const DEVICES_PATH = '/api/devices';
const CODE_PATH = `${DEVICES_PATH}/code`;

const KIND_LABELS: Readonly<Record<DeviceKind, string>> = { phone: 'Phone', ipad: 'iPad' };

/** What the listener and these routes must share: one set of codes, one device list. */
export interface Pairing {
  readonly devices: PairedDevices;
  readonly codes: PairingCodes;
}

export interface PairingRoutesOptions extends Pairing {
  /** `VMCP_REMOTE_HOST` as set. */
  remoteHost: string | undefined;
  /** Undefined until the remote listener has tried to start. */
  status: () => RemoteAccessStatus | undefined;
}

/** `GET /api/devices`. */
export interface DevicesReply {
  remoteAccess: Pick<RemoteAccessStatus, 'listening' | 'reason'> | null;
  /** What the QR code holds: the address and nothing else. Null while remote access is off. */
  address: string | null;
  /** When the live code ends; null when there is none. Tells the page its code was used. */
  codeExpiresAt: string | null;
  devices: ListedDevice[];
}

export interface ListedDevice extends PairedDevice {
  /** ISO-8601, or null when it has not been seen since this server started. */
  lastSeenAt: string | null;
}

/** `POST /api/devices/code`. */
export type CodeReply = IssuedPairingCode;

export function pairingRoutes(options: PairingRoutesOptions): LoopbackRoutes {
  return (req, res, { pathname }, access) =>
    pathname === DEVICES_PATH || pathname.startsWith(`${DEVICES_PATH}/`)
      ? answer(req, res, pathname, access, options)
      : null;
}

async function answer(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  access: RequestAccess,
  options: PairingRoutesOptions,
): Promise<void> {
  if (req.method === 'GET' && pathname === DEVICES_PATH) {
    return sendJson(res, 200, listDevices(options));
  }
  return changeDevices(req, res, pathname, access, options);
}

async function changeDevices(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  access: RequestAccess,
  options: PairingRoutesOptions,
): Promise<void> {
  const rejection = checkWriteAccess(writeGuardHeaders(req), access);
  if (rejection !== null) return sendRejection(res, rejection);
  if (req.method === 'POST' && pathname === CODE_PATH) return issueCode(req, res, options);
  const id = pathname.slice(DEVICES_PATH.length + 1);
  if (req.method === 'DELETE' && options.devices.revoke(id)) {
    return sendJson(res, 200, { ok: true });
  }
  sendJson(res, 404, { error: 'not_found' });
}

function listDevices({ devices, codes, remoteHost, status }: PairingRoutesOptions): DevicesReply {
  const remote = status();
  return {
    remoteAccess: remote ? { listening: remote.listening, reason: remote.reason } : null,
    address: remote?.listening === true ? addressOf(remoteHost) : null,
    codeExpiresAt: codes.liveUntil(),
    devices: devices
      .list()
      .map((device) => ({ ...device, lastSeenAt: devices.lastSeenAt(device.id) })),
  };
}

/** `/app` rather than `/`, so the page added to the Home Screen is inside the app's scope. */
function addressOf(remoteHost: string | undefined): string | null {
  const host = parseRemoteHost(remoteHost ?? '');
  return host === null ? null : `${remoteOrigin(host)}/app`;
}

async function issueCode(
  req: IncomingMessage,
  res: ServerResponse,
  { devices, codes, status }: PairingRoutesOptions,
): Promise<void> {
  if (status()?.listening !== true) {
    return sendJson(res, 409, { error: 'remote_access_off', message: 'remote access is off' });
  }
  const { kind } = await readJsonBody(req).catch((): Record<string, unknown> => ({}));
  if (kind !== 'phone' && kind !== 'ipad') {
    return sendJson(res, 400, { error: 'invalid_input', message: 'kind must be phone or ipad' });
  }
  const reply: CodeReply = codes.issue({ kind, label: nextLabel(kind, devices.list()) });
  sendJson(res, 200, reply);
}

/** "Phone", then "Phone 2": the first name no paired device has. */
function nextLabel(kind: DeviceKind, paired: PairedDevice[]): string {
  const taken = new Set(paired.map((device) => device.label));
  const base = KIND_LABELS[kind];
  let label = base;
  for (let n = 2; taken.has(label); n += 1) label = `${base} ${n}`;
  return label;
}
