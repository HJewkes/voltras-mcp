// The compiled server as a child process that cannot outlive its test. A server left behind
// keeps its port and, as `serve`, its units, and later runs then fail for no visible reason.
//
// `stopServers` in an `afterEach` covers a test that failed or timed out. `end-with-parent.mjs`
// covers a runner that was killed.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '../../..');
export const BIN_PATH = resolve(REPO_ROOT, 'dist/bin.js');
const END_WITH_PARENT = pathToFileURL(resolve(HERE, 'end-with-parent.mjs')).href;

const running = new Set<ChildProcessWithoutNullStreams>();

/** The fourth pipe is the one `end-with-parent.mjs` watches. */
export const BOUND_STDIO: 'pipe'[] = ['pipe', 'pipe', 'pipe', 'pipe'];
/** Node arguments that end the process with its parent, given {@link BOUND_STDIO}. */
export const boundArgs = (args: string[]): string[] => ['--import', END_WITH_PARENT, ...args];

/** `VOLTRA_ADAPTER=mock` skips real BLE bootstrap. Ask `freePort` for a dashboard port. */
export function spawnServer(
  env: Record<string, string> = {},
  args: string[] = [],
): ChildProcessWithoutNullStreams {
  return spawnNode([BIN_PATH, ...args], env);
}

/** Any Node program, with a practice server's environment. */
export function spawnNode(
  args: string[],
  env: Record<string, string>,
): ChildProcessWithoutNullStreams {
  const child = spawn(process.execPath, boundArgs(args), {
    stdio: BOUND_STDIO,
    env: { ...process.env, VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:', ...env },
  }) as ChildProcessWithoutNullStreams;
  running.add(child);
  child.once('exit', () => running.delete(child));
  return child;
}

/** Kill every process still running, and wait until each one is gone. */
export async function stopServers(): Promise<void> {
  const gone = [...running].map((child) => once(child, 'exit'));
  for (const child of running) child.kill('SIGKILL');
  await Promise.all(gone);
}

/**
 * A loopback port that was free a moment ago. `serve` takes no port 0, which means "off", so it
 * cannot be asked to pick one itself.
 */
export async function freePort(): Promise<string> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return String(port);
}
