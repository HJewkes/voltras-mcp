// Runs scripts/install-chromium-deps.sh with stub `sudo`, `npx` and `dpkg` on
// PATH and the real `timeout`, so a stall is really stopped (VW-1187).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(REPO_ROOT, 'scripts/install-chromium-deps.sh');
const WORKFLOW = join(REPO_ROOT, '.github/workflows/captures-check.yml');

// macOS ships no `timeout`; the script only ever runs on the Linux runner.
const hasTimeout = spawnSync('timeout', ['--version']).status === 0;

let dir: string;

function stub(name: string, body: string): void {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function lines(name: string): string[] {
  const file = join(dir, name);
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
}

/** Run the script with an installer whose first `stalls` tries hang in a child process. */
function runWithStalls(stalls: number): { status: number | null; stdout: string } {
  stub('sudo', 'exec "$@"');
  stub('dpkg', `echo "$@" >> "${dir}/repairs"`);
  stub(
    'npx',
    `echo "$@" >> "${dir}/tries"
[ "$(wc -l < "${dir}/tries")" -gt ${stalls} ] && exit 0
sleep 60 &
echo $! >> "${dir}/children"
wait`,
  );
  const { status, stdout } = spawnSync('bash', [SCRIPT], {
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH ?? ''}`,
      INSTALL_DEPS_LIMIT_SECONDS: '0.5',
    },
    encoding: 'utf8',
    timeout: 15_000,
  });
  return { status, stdout };
}

function isRunning(pid: string): boolean {
  const { stdout } = spawnSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' });
  return stdout.trim() !== '' && !stdout.trim().startsWith('Z');
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'install-deps-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!hasTimeout)('installing the Chromium system packages', () => {
  it('installs once when nothing stalls', () => {
    const { status, stdout } = runWithStalls(0);

    expect(status).toBe(0);
    expect(lines('tries')).toEqual(['playwright-core install-deps chromium']);
    expect(lines('repairs')).toEqual([]);
    expect(stdout).not.toContain('::warning::');
  });

  it('stops a stalled try, repairs dpkg and tries again', () => {
    const { status, stdout } = runWithStalls(1);

    expect(status).toBe(0);
    expect(lines('tries')).toHaveLength(2);
    expect(lines('repairs')).toEqual(['--configure -a']);
    expect(stdout).toContain('::warning::install-deps attempt 1 ');
    expect(lines('children').filter(isRunning)).toEqual([]);
  });

  it('fails after three stalled tries', () => {
    const { status } = runWithStalls(3);

    expect(status).toBe(1);
    expect(lines('tries')).toHaveLength(3);
    expect(lines('children').filter(isRunning)).toEqual([]);
  });
});

describe('the captures check workflow', () => {
  it('installs the system packages through the retrying script only', () => {
    const workflow = readFileSync(WORKFLOW, 'utf8');

    expect(workflow).toContain('run: bash scripts/install-chromium-deps.sh\n');
    expect(workflow).not.toContain('install-deps chromium');
  });
});
