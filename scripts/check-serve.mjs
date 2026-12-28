#!/usr/bin/env node
// Checks that `tailscale serve` can reach the dashboard's paired-device port and nothing
// else of ours (VW-854). Read-only: it runs `tailscale serve status --json` and never
// changes the setup. The owner's steps are in docs/remote-access.md.
//
//   node scripts/check-serve.mjs                 check this computer
//   node scripts/check-serve.mjs <status.json>   check a saved status file
//
// Exit 0: safe. Exit 1: a fault. Exit 2: the setup could not be read, so nothing was checked.
//
// The server cannot see a raw TCP forward to the dashboard port, because it adds no headers.
// This script is the only thing that finds one.

import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DASHBOARD_PORT = 7723;
const REMOTE_PORT = 7724;
/** The remote listener refuses a `Host` with a port in it, so only the default port works. */
const HTTPS_PORT = '443';

/** The Mac app does not put its command on the PATH. */
const TAILSCALE_COMMANDS = ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];
const STATUS_TIMEOUT_MS = 15_000;

/**
 * Every fault in a parsed Serve status, as one plain line each. Empty means safe.
 * Lines carry ports and paths, never the computer's name.
 */
export function findServeFaults(status, ports = portsFrom({})) {
  if (status !== null && !isObject(status)) throw new Error('the status is not a JSON object');
  const faults = [...entriesIn(status)].flatMap((entry) => faultsInEntry(entry, ports));
  if (!hasRemoteHandler(status, ports.remote)) {
    faults.push(
      `No HTTPS handler on port ${HTTPS_PORT} sends "/" to http://127.0.0.1:${ports.remote}.`,
    );
  }
  return faults;
}

/** A custom dashboard port is refused as well as the default, never instead of it. */
export function portsFrom(env) {
  const custom = readPort(env.VMCP_DASHBOARD_PORT);
  const remote = env.VMCP_REMOTE_PORT ? readPort(env.VMCP_REMOTE_PORT) : REMOTE_PORT;
  if (remote === null) throw new Error('VMCP_REMOTE_PORT is not a port number');
  return { dashboard: new Set([DASHBOARD_PORT, custom ?? DASHBOARD_PORT]), remote };
}

/**
 * Walks the whole status instead of its known sections, because background, foreground and
 * per-service setups each nest the same entries at a different depth.
 */
function* entriesIn(node, path = []) {
  if (!isObject(node)) return;
  for (const [key, value] of Object.entries(node)) {
    const where = path.at(-1) ?? '';
    if (key === 'AllowFunnel') yield { kind: 'funnel', count: Object.keys(value ?? {}).length };
    else if (key === 'TCPForward') yield { kind: 'tcp', where, target: value };
    else if (key === 'Proxy') yield { kind: 'handler', where, target: value };
    else yield* entriesIn(value, [...path, key]);
  }
}

function faultsInEntry(entry, ports) {
  if (entry.kind === 'funnel') {
    return entry.count === 0
      ? []
      : ['Funnel is on, which puts an address on the public internet. Turn it off.'];
  }
  const label =
    entry.kind === 'tcp'
      ? `The TCP forward on port ${entry.where}`
      : `The handler "${entry.where}"`;
  const port = targetPort(entry.target);
  if (port === null && entry.kind === 'tcp' && !isUnixSocket(entry.target)) {
    return [`${label} has a target this script cannot read.`];
  }
  if (ports.dashboard.has(port)) {
    return [`${label} goes to the dashboard's own port ${port}. Remove it.`];
  }
  if (entry.kind === 'tcp' && port === ports.remote) {
    return [`${label} goes to port ${port} without saying who is asking. Remove it.`];
  }
  return [];
}

/** The handler must sit beside its own HTTPS port, so each setup is searched on its own. */
function hasRemoteHandler(status, remotePort) {
  const setups = [status, ...Object.values(status?.Foreground ?? {})];
  return setups.some((setup) => {
    if (setup?.TCP?.[HTTPS_PORT]?.HTTPS !== true) return false;
    return Object.entries(setup.Web ?? {}).some(
      ([name, site]) =>
        name.endsWith(`:${HTTPS_PORT}`) && isRemoteTarget(site?.Handlers?.['/']?.Proxy, remotePort),
    );
  });
}

function isRemoteTarget(target, remotePort) {
  const match = /^(?:http:\/\/)?(?:127\.0\.0\.1|localhost):(\d+)\/?$/.exec(target ?? '');
  return match !== null && Number(match[1]) === remotePort;
}

/** Tailscale accepts `7723`, `localhost:7723` and a full URL. Null when no port is named. */
function targetPort(target) {
  if (typeof target !== 'string' || isUnixSocket(target)) return null;
  const authority = target.replace(/^[^/]*:\/\//, '').split(/[/?#]/)[0];
  const match = /(?:^|:)(\d+)$/.exec(authority);
  return match === null ? null : Number(match[1]);
}

function isUnixSocket(target) {
  return typeof target === 'string' && target.startsWith('unix:');
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPort(raw) {
  const port = /^\d{1,5}$/.test(raw ?? '') ? Number(raw) : 0;
  return port >= 1 && port <= 65535 ? port : null;
}

function readStatus(file) {
  if (file !== undefined) return readFileSync(file, 'utf8');
  for (const command of TAILSCALE_COMMANDS) {
    const run = spawnSync(command, ['serve', 'status', '--json'], {
      encoding: 'utf8',
      timeout: STATUS_TIMEOUT_MS,
    });
    if (run.error?.code === 'ENOENT') continue;
    if (run.error !== undefined) throw run.error;
    if (run.status !== 0) throw new Error(`tailscale failed: ${run.stderr.trim()}`);
    return run.stdout;
  }
  throw new Error('the tailscale command was not found');
}

function main() {
  let faults;
  let ports;
  try {
    ports = portsFrom(process.env);
    faults = findServeFaults(JSON.parse(readStatus(process.argv[2])), ports);
  } catch (error) {
    console.error(`NOT CHECKED: ${error.message}`);
    return 2;
  }
  for (const fault of faults) console.error(`FAIL: ${fault}`);
  if (faults.length > 0) return 1;
  console.log(
    `OK: Serve reaches port ${ports.remote}, and nothing reaches the dashboard's own port.`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main();
}
