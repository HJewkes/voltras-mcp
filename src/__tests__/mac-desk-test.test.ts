// The Mac desk test (VW-1283), as far as it can be tested without a Mac: its scan with a made-up
// radio, and build.sh with stubs for Apple's tools. No Swift is compiled and no unit is looked for.
//
// MUTATION CONTROL: `mac-desk-test.test.mutations.json`.

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCE = join(REPO_ROOT, 'tools/mac-desk-test');
const SOURCES = ['.gitignore', 'Info.plist', 'VoltrasTest.swift', 'build.sh', 'scan.mjs'];

interface Look {
  radio: { state: string };
  makeManager: () => unknown;
  say: (text: string) => void;
  sleep: () => Promise<void>;
}
const { look, plainError } = (await import(pathToFileURL(join(SOURCE, 'scan.mjs')).href)) as {
  look: (parts: Look) => Promise<void>;
  plainError: (err: unknown) => string;
};

describe('nothing in the desk test', () => {
  it('can do more than look, as it has no word for opening a link, sending or adding weight', () => {
    expect(
      readdirSync(SOURCE)
        .filter((name) => name !== 'out')
        .sort(),
    ).toEqual([...SOURCES].sort());
    const forbidden = /connect|\bdial|write|load|weight|guided|record|setMode|startSet/i;
    for (const name of SOURCES) {
      const lines = readFileSync(join(SOURCE, name), 'utf8').split('\n');
      expect(
        lines.filter((line) => forbidden.test(line)),
        name,
      ).toEqual([]);
    }
  });
});

describe('the scan', () => {
  /** Runs it with these radio states, one per wait; the last one stays. */
  async function run(states: string[], units = 0): Promise<{ said: string[]; used: string[] }> {
    const said: string[] = [];
    const used: string[] = [];
    const radio = { state: states[0] };
    const manager = new Proxy(
      {},
      {
        get: (_target, name) => (options: unknown) => {
          used.push(`${String(name)} ${JSON.stringify(options)}`);
          return Promise.resolve(Array(units).fill({ id: 'unit' }));
        },
      },
    );
    let waits = 0;
    const sleep = async (): Promise<void> => {
      waits += 1;
      radio.state = states[Math.min(waits, states.length - 1)];
    };
    await look({ radio, makeManager: () => manager, say: (text) => said.push(text), sleep });
    return { said, used };
  }

  it.each([
    [0, 'No units found.'],
    [1, '1 unit found.'],
    [2, '2 units found.'],
  ])('counts the units and uses nothing of the SDK but its scan (%i)', async (count, text) => {
    const { said, used } = await run(['unknown', 'poweredOn'], count);
    expect(said.at(-1)).toContain(text);
    expect(used).toEqual(['scan {"timeout":10000}']);
  });

  it('never starts while Bluetooth is not allowed, and says what to do', async () => {
    const { said, used } = await run(['unauthorized']);
    expect(used).toEqual([]);
    expect(said).toEqual([expect.stringContaining('Bluetooth is not allowed for Voltras Test')]);
  });

  it('goes on by itself once Bluetooth is turned on', async () => {
    const { said } = await run(['poweredOff', 'poweredOff', 'poweredOn'], 2);
    expect(said).toEqual([
      expect.stringContaining('Bluetooth is off'),
      expect.stringContaining('Looking for units'),
      '2 units found.',
    ]);
  });

  it('never starts when macOS gives no answer', async () => {
    const { said, used } = await run(['unknown']);
    expect(used).toEqual([]);
    expect(said).toEqual([expect.stringContaining('macOS did not say')]);
  });

  it('says in plain words what went wrong', () => {
    const missing = Object.assign(new Error('x'), { code: 'ERR_MODULE_NOT_FOUND' });
    expect(plainError(missing)).toContain('Keep this app in the folder');
    expect(plainError(new Error('radio busy'))).toBe('The scan did not work: radio busy');
  });
});

describe('build.sh', () => {
  let root: string;
  let folder: string;
  let bin: string;

  const stub = (name: string, body: string): void =>
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >>"${root}/calls"\n${body}\n`, {
      mode: 0o755,
    });

  beforeEach(() => {
    // A space, because the owner's folder may have one.
    root = realpathSync(mkdtempSync(join(tmpdir(), 'vmcp desk-')));
    folder = join(root, 'tools/mac-desk-test');
    bin = join(root, 'bin');
    mkdirSync(folder, { recursive: true });
    mkdirSync(bin);
    for (const name of SOURCES) cpSync(join(SOURCE, name), join(folder, name));
    chmodSync(join(folder, 'build.sh'), 0o755);
    symlinkSync(join(REPO_ROOT, 'node_modules'), join(root, 'node_modules'));
    stub('uname', '[ "$1" = "-m" ] && echo arm64 || echo Darwin');
    stub('sw_vers', 'echo 26.1');
    stub('xcode-select', 'echo /Library/Developer/CommandLineTools');
    stub('swiftc', 'while [ "$1" != "-o" ]; do shift; done; echo program >"$2"');
    stub('codesign', '');
    stub('plutil', '');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function build(...args: string[]): { status: number | null; text: string } {
    const { status, stdout, stderr } = spawnSync('bash', [join(folder, 'build.sh'), ...args], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
      encoding: 'utf8',
      timeout: 15_000,
    });
    return { status, text: stdout + stderr };
  }
  const inApp = (number: number, path: string): string =>
    readFileSync(join(folder, `out/build ${number}/Voltras Test.app/Contents`, path), 'utf8');
  const calls = (): string => readFileSync(join(root, 'calls'), 'utf8');

  it('makes two copies that differ only in their build number', () => {
    expect(build()).toMatchObject({ status: 0, text: expect.stringContaining('Done.') });
    const plists = [1, 2].map((number) => inApp(number, 'Info.plist'));
    for (const [index, plist] of plists.entries()) {
      expect(plist).toContain(`<string>${index + 1}</string>`);
      expect(plist).toContain('NSBluetoothAlwaysUsageDescription');
      expect(plist).toContain('NSMicrophoneUsageDescription');
    }
    expect(plists[1].replace('<string>2</string>', '<string>1</string>')).toBe(plists[0]);
    expect(inApp(1, 'MacOS/VoltrasTest')).toBe('program\n');
    expect(inApp(2, 'Resources/scan.mjs')).toBe(readFileSync(join(SOURCE, 'scan.mjs'), 'utf8'));
  });

  it('saves the full path of the Node that really runs', () => {
    build();
    const real = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' });
    expect(inApp(1, 'Resources/node-path')).toBe(real.stdout.trim());
    expect(existsSync(inApp(1, 'Resources/node-path'))).toBe(true);
  });

  it('changes nothing outside its output folder', () => {
    build();
    expect(readdirSync(folder).sort()).toEqual([...SOURCES, 'out'].sort());
    expect(readdirSync(join(folder, 'out')).sort()).toEqual(['build 1', 'build 2', 'build.log']);
    expect(calls()).toMatch(/swiftc .*-module-cache-path .*\/out\/tmp\/modules/);
  });

  it('signs without an account, or with the identity it is given', () => {
    build();
    expect(calls()).toContain('--sign - ');
    rmSync(join(root, 'calls'));
    build('--sign', 'Apple Development: Example');
    expect(calls()).toContain('--sign Apple Development: Example ');
    expect(calls()).not.toContain('--sign - ');
  });

  describe('stops with one block to send', () => {
    const block = /SEND EVERYTHING BELOW THIS LINE =====\n([\s\S]*)\n===== SEND EVERYTHING ABOVE/;
    const report = (...args: string[]): string => {
      const { status, text } = build(...args);
      expect(status).toBe(1);
      return block.exec(text)![1];
    };

    it("says that Apple's tools are missing, and never calls swiftc", () => {
      stub('xcode-select', 'exit 2');
      expect(report()).toContain('Run: xcode-select --install');
      expect(calls()).not.toContain('swiftc');
    });

    it("names the step that failed and shows the compiler's own words", () => {
      stub('swiftc', 'echo "VoltrasTest.swift:1:1: error: example" >&2; exit 1');
      const text = report();
      expect(text).toContain('Step:  Building the app');
      expect(text).toContain('error: example');
      expect(text).toContain('macOS: 26.1 on arm64');
    });

    it('says how to get the Voltras packages', () => {
      rmSync(join(root, 'node_modules'));
      expect(report()).toContain('npm ci --ignore-scripts');
    });

    it('refuses another kind of computer, and an option it does not know', () => {
      expect(report('--other')).toContain('Use ./build.sh');
      stub('uname', 'echo Linux');
      expect(report()).toContain('This runs only on a Mac.');
      expect(existsSync(join(folder, 'out'))).toBe(false);
    });
  });
});
