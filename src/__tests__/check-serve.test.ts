// The Serve setup check (scripts/check-serve.mjs, VW-854). Every status here is synthetic.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { findServeFaults, portsFrom } from '../../scripts/check-serve.mjs';

const HOST = 'mac.example.ts.net';
const SCRIPT = resolve(import.meta.dirname, '../../scripts/check-serve.mjs');

const proxy = (target: string, mount = '/') => ({ Handlers: { [mount]: { Proxy: target } } });

/** What `tailscale serve --bg --https=443 http://127.0.0.1:7724` leaves behind. */
const CORRECT = {
  TCP: { '443': { HTTPS: true } },
  Web: { [`${HOST}:443`]: proxy('http://127.0.0.1:7724') },
};

/** The correct setup plus one more TCP entry, and optionally one more site. */
function plus(tcp: object, web: object = {}) {
  return { ...CORRECT, TCP: { ...CORRECT.TCP, ...tcp }, Web: { ...CORRECT.Web, ...web } };
}

describe('a safe setup', () => {
  it('passes with only the handler to the remote port', () => {
    expect(findServeFaults(CORRECT)).toEqual([]);
  });

  it('passes beside unrelated entries', () => {
    const status = plus(
      {
        '22': { TCPForward: '127.0.0.1:2222' },
        '2000': { TCPForward: 'unix:/run/other.sock' },
        '8443': { HTTPS: true },
        '8444': { HTTPS: true },
      },
      {
        [`${HOST}:8443`]: proxy('unix:/run/example.sock'),
        [`${HOST}:8444`]: {
          Handlers: {
            '/': { Proxy: 'http://127.0.0.1:8770' },
            '/remote': { Proxy: 'https://service.example' },
            '/text': { Text: 'hello' },
          },
        },
      },
    );

    expect(findServeFaults(status)).toEqual([]);
  });

  it('passes while the handler runs in the foreground', () => {
    expect(findServeFaults({ Foreground: { session1: CORRECT } })).toEqual([]);
  });
});

describe('something reaches the dashboard port', () => {
  it.each(['127.0.0.1:7723', 'localhost:7723', '[::1]:7723', '100.64.0.1:7723', '127.0.0.1:07723'])(
    'refuses a TCP forward to %s',
    (target) => {
      const faults = findServeFaults(plus({ '9000': { TCPForward: target } }));

      expect(faults).toEqual([
        "The TCP forward on port 9000 goes to the dashboard's own port 7723. Remove it.",
      ]);
    },
  );

  it('refuses a TLS-terminated TCP forward', () => {
    const forward = { TCPForward: '127.0.0.1:7723', TerminateTLS: HOST };

    expect(findServeFaults(plus({ '9000': forward }))).toHaveLength(1);
  });

  it.each([
    'http://127.0.0.1:7723',
    'https+insecure://localhost:7723/app',
    'localhost:7723',
    '7723',
  ])('refuses a handler to %s', (target) => {
    const web = { [`${HOST}:8443`]: proxy(target, '/x') };

    expect(findServeFaults(plus({ '8443': { HTTPS: true } }, web))).toEqual([
      'The handler "/x" goes to the dashboard\'s own port 7723. Remove it.',
    ]);
  });

  it.each(['Services', 'Foreground'])('refuses a TCP forward nested under %s', (section) => {
    const nested = { one: { TCP: { '9000': { TCPForward: '127.0.0.1:7723' } } } };

    expect(findServeFaults({ ...CORRECT, [section]: nested })).toHaveLength(1);
  });

  it('refuses a custom dashboard port and still refuses the default', () => {
    const ports = portsFrom({ VMCP_DASHBOARD_PORT: '9123' });
    const status = plus({
      '9000': { TCPForward: '127.0.0.1:9123' },
      '9001': { TCPForward: '127.0.0.1:7723' },
    });

    expect(findServeFaults(status, ports)).toHaveLength(2);
  });
});

describe('other unsafe entries', () => {
  it('refuses Funnel on any address', () => {
    const status = { ...CORRECT, AllowFunnel: { [`${HOST}:8443`]: true } };

    expect(findServeFaults(status)).toEqual([expect.stringContaining('Funnel is on')]);
  });

  it('refuses Funnel in a foreground session', () => {
    const session1 = { AllowFunnel: { [`${HOST}:443`]: true } };

    expect(findServeFaults({ ...CORRECT, Foreground: { session1 } })).toHaveLength(1);
  });

  it('refuses a TCP forward to the remote port', () => {
    const faults = findServeFaults(plus({ '9000': { TCPForward: '127.0.0.1:7724' } }));

    expect(faults).toEqual([expect.stringContaining('without saying who is asking')]);
  });

  it('refuses a TCP forward whose target it cannot read', () => {
    const faults = findServeFaults(plus({ '9000': { TCPForward: 'localhost:name' } }));

    expect(faults).toEqual([expect.stringContaining('cannot read')]);
  });
});

describe('no usable handler to the remote port', () => {
  const https = { '443': { HTTPS: true } };
  it.each([
    ['an empty setup', {}],
    ['no setup at all', null],
    ['only a TCP forward on 443', { TCP: { '443': { TCPForward: '127.0.0.1:7000' } } }],
    [
      'another HTTPS port',
      {
        TCP: { '8443': { HTTPS: true } },
        Web: { [`${HOST}:8443`]: proxy('http://127.0.0.1:7724') },
      },
    ],
    ['plain HTTP', { ...CORRECT, TCP: { '443': { HTTP: true } } }],
    ['a path other than /', { TCP: https, Web: { [`${HOST}:443`]: proxy('7724', '/x') } }],
    ['another computer', { TCP: https, Web: { [`${HOST}:443`]: proxy('http://192.0.2.1:7724') } }],
  ])('refuses %s', (_name, status) => {
    expect(findServeFaults(status)).toEqual([expect.stringContaining('No HTTPS handler')]);
  });

  it('follows a custom remote port', () => {
    const ports = portsFrom({ VMCP_REMOTE_PORT: '7800' });

    expect(findServeFaults(CORRECT, ports)).toEqual([expect.stringContaining('127.0.0.1:7800')]);
  });
});

describe('the command', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'check-serve-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function check(content: string, env: Record<string, string> = {}) {
    const file = join(dir, 'status.json');
    writeFileSync(file, content);
    return spawnSync(process.execPath, [SCRIPT, file], { encoding: 'utf8', env });
  }

  it('exits 0 on a safe setup', () => {
    const run = check(JSON.stringify(CORRECT));

    expect([run.status, run.stderr]).toEqual([0, '']);
    expect(run.stdout).toContain('OK');
  });

  it('exits 1 on a fault, without printing the computer name', () => {
    const run = check(JSON.stringify(plus({ '9000': { TCPForward: '127.0.0.1:7723' } })));

    expect([run.status, run.stdout]).toEqual([1, '']);
    expect(run.stderr).toContain('FAIL');
    expect(run.stderr).not.toContain(HOST);
  });

  it.each(['not json', '[]', '"text"'])('exits 2 when the status is %s', (content) => {
    const run = check(content);

    expect(run.status).toBe(2);
    expect(run.stderr).toContain('NOT CHECKED');
  });

  it('exits 2 on a bad remote port', () => {
    expect(check(JSON.stringify(CORRECT), { VMCP_REMOTE_PORT: 'x' }).status).toBe(2);
  });

  it('only asks tailscale for the status', () => {
    const fake = join(dir, 'tailscale');
    const body = `[ "$*" = "serve status --json" ] || exit 9\necho '${JSON.stringify(CORRECT)}'`;
    writeFileSync(fake, `#!/bin/sh\n${body}\n`);
    chmodSync(fake, 0o755);

    const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { PATH: dir } });

    expect([run.status, run.stderr]).toEqual([0, '']);
  });
});
