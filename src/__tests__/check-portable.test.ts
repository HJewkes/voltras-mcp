// The "no Node" check (scripts/check-portable.mjs, VW-1301). Every fixture here is made up.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { findPortabilityFaults } from '../../scripts/check-portable.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const SCRIPT = join(REPO_ROOT, 'scripts/check-portable.mjs');
const ENTRIES_FILE = join(REPO_ROOT, 'scripts/portable-entries.json');

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'check-portable-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(files: Record<string, string>): void {
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
  }
}

function faultsFor(files: Record<string, string>): string[] {
  write(files);
  return findPortabilityFaults(root, ['src/entry.ts']);
}

describe('each banned thing', () => {
  it.each([
    ["import { readFileSync } from 'node:fs';\nreadFileSync('x');", 'imports node:fs'],
    ["import { join } from 'path';\njoin('a');", 'imports path'],
    ["import { readFile } from 'fs/promises';\nreadFile('x');", 'imports fs/promises'],
    [
      "import { Server } from '@modelcontextprotocol/sdk/server/index.js';\nnew Server();",
      'imports @modelcontextprotocol/sdk/server/index.js',
    ],
    ["export const a = Buffer.from('x');", 'uses Buffer'],
    ['export const a = process.env.HOME;', 'uses process'],
    ['export const a = globalThis.process;', 'uses process'],
    ["export const a = globalThis['Buffer'];", 'uses Buffer'],
    ['export const a = (name: string) => (globalThis as any)[name];', 'uses globalThis as a value'],
    ['const g = globalThis;\nexport const a = g;', 'uses globalThis as a value'],
    ['setImmediate(() => {});', 'uses setImmediate'],
    ['export const a = __dirname;', 'uses __dirname'],
    ['const t = setTimeout(() => {}, 1);\nt.unref();', 'uses .unref'],
    ['const t = setTimeout(() => {}, 1);\nt.unref?.();', 'uses .unref'],
    ["const t = setTimeout(() => {}, 1);\nt['unref']();", 'uses .unref'],
    ['export const a = import.meta.dirname;', 'uses import.meta'],
    ['export const a = import.meta.filename;', 'uses import.meta'],
    ['export const a = import.meta.url;', 'uses import.meta'],
    ['export const a = __filename;', 'uses __filename'],
    ['clearImmediate(1);', 'uses clearImmediate'],
    ['export const a = global.process;', 'uses global'],
    ['export const { process: p } = globalThis;', 'uses globalThis as a value'],
    ['export const a = typeof process;', 'uses process'],
    ['declare const Bun: { version: string };\nexport const a = Bun.version;', 'uses Bun'],
    ["export const a = require('node:fs');", 'uses require'],
  ])('fails on %j', (source, reason) => {
    const faults = faultsFor({ 'src/entry.ts': source });

    expect(faults).toContain(`src/entry.ts: ${reason}`);
  });

  it.each([
    "import fs = require('node:fs');\nfs.readFileSync('x');",
    "export import fs = require('node:fs');",
  ])('fails on an import assignment: %j', (source) => {
    const faults = faultsFor({ 'src/entry.ts': source });

    // The transpile deletes the statement, so the name it declared is reported as well.
    expect(faults).toContain('src/entry.ts: imports node:fs');
  });

  it.each([
    ['structuredClone({});', 'structuredClone'],
    ['globalThis.structuredClone({});', 'structuredClone'],
    ['export const a = performance.now();', 'performance'],
    ["export const a = new URL('http://example.test');", 'URL'],
    ['export const a = new URLSearchParams();', 'URLSearchParams'],
  ])('names the swap for what Hermes lacks: %j', (source, name) => {
    const faults = faultsFor({ 'src/entry.ts': source });

    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatch(new RegExp(`^src/entry.ts: uses ${name} \\(not in Hermes: .+\\)$`));
  });

  it('allows a listed name read from globalThis', () => {
    const faults = faultsFor({
      'src/entry.ts':
        'export const a = () => globalThis.setTimeout(() => globalThis.Math.random());',
    });

    expect(faults).toEqual([]);
  });

  it('allows the language and the timers every engine has', () => {
    const faults = faultsFor({
      'src/entry.ts': [
        'export const a = new Map([[Math.max(1, 2), JSON.stringify(new Date())]]);',
        'export const b = () => clearTimeout(setTimeout(() => console.warn(a), 1));',
        'export const c = new Intl.NumberFormat();',
      ].join('\n'),
    });

    expect(faults).toEqual([]);
  });

  it('is not silenced by a lint directive in the file', () => {
    const faults = faultsFor({
      'src/entry.ts': '/* eslint-disable */\nexport const a = process.pid;',
    });

    expect(faults).toEqual(['src/entry.ts: uses process']);
  });
});

describe('what the entry file reaches', () => {
  it('names the path through two imports', () => {
    const faults = faultsFor({
      'src/entry.ts': "import { a } from './one.js';\nexport const b = a;",
      'src/one.ts': "import { c } from './deep/two.js';\nexport const a = c;",
      'src/deep/two.ts': "import { hostname } from 'node:os';\nexport const c = hostname();",
    });

    expect(faults).toEqual(['src/entry.ts -> src/one.ts -> src/deep/two.ts: imports node:os']);
  });

  it.each([
    ['a re-export', "export { a } from './bad.js';"],
    ['a star re-export', "export * from './bad.js';"],
    ['a dynamic import', "export const load = () => import('./bad.js');"],
    ['a side-effect import', "import './bad.js';"],
    ['the @/ alias', "export { a } from '@/bad';"],
  ])('follows %s', (_name, source) => {
    const faults = faultsFor({ 'src/entry.ts': source, 'src/bad.ts': 'export const a = process;' });

    expect(faults).toEqual(['src/entry.ts -> src/bad.ts: uses process']);
  });

  it('follows an import assignment', () => {
    const faults = faultsFor({
      'src/entry.ts': "import bad = require('./bad.js');\nexport const a = bad;",
      'src/bad.ts': 'export const a = process;',
    });

    expect(faults).toContain('src/entry.ts -> src/bad.ts: uses process');
  });

  it('sees an import after a regex that holds a lone backtick', () => {
    const faults = faultsFor({
      'src/entry.ts': "export const tick = /`/;\nexport * from './bad.js';",
      'src/bad.ts': 'export const a = process;',
    });

    expect(faults).toEqual(['src/entry.ts -> src/bad.ts: uses process']);
  });

  it('stops on an import cycle', () => {
    const faults = faultsFor({
      'src/entry.ts': "import { a } from './one.js';\nexport const b = () => a;",
      'src/one.ts': "import { b } from './entry.js';\nexport const a = () => b;",
    });

    expect(faults).toEqual([]);
  });

  it('fails on a relative import it cannot find', () => {
    const faults = faultsFor({ 'src/entry.ts': "export * from './gone.js';" });

    expect(faults).toEqual(['src/entry.ts: cannot follow ./gone.js']);
  });

  it('fails on a dynamic import whose target is not a literal', () => {
    const faults = faultsFor({
      'src/entry.ts': 'export const load = (name: string) => import(name);',
    });

    expect(faults).toEqual(['src/entry.ts: has a dynamic import that cannot be followed']);
  });

  it('fails on an entry file that does not exist', () => {
    expect(findPortabilityFaults(root, ['src/entry.ts'])).toEqual([
      'src/entry.ts: entry file not found',
    ]);
  });
});

describe('what it ignores', () => {
  it('ignores type-only imports and types', () => {
    const faults = faultsFor({
      'src/entry.ts': [
        "import type { Stats } from 'node:fs';",
        "import { type Server } from './bad.js';",
        "export type { Socket } from 'node:net';",
        "export type Os = typeof import('node:os');",
        'export const size = (s: Stats, b: Buffer, x?: Server) => [s, b, x];',
      ].join('\n'),
      'src/bad.ts': 'export type Server = string;\nexport const a = process;',
    });

    expect(faults).toEqual([]);
  });

  it('ignores a property or local that only shares a banned name', () => {
    const faults = faultsFor({
      'src/entry.ts': [
        'export const a = (job: { process: () => void }) => job.process();',
        'export const b = (process: number) => ({ Buffer: process, unref: 1 });',
      ].join('\n'),
    });

    expect(faults).toEqual([]);
  });
});

describe('the repository list', () => {
  const text = readFileSync(ENTRIES_FILE, 'utf8');
  const entries = JSON.parse(text) as string[];

  it('is sorted, one entry per line', () => {
    const lines = [...new Set(entries)].sort().map((entry) => `  "${entry}"`);

    expect(text).toBe(`[\n${lines.join(',\n')}\n]\n`);
  });

  it('holds the six pure rule files', () => {
    expect(entries).toEqual(
      expect.arrayContaining([
        'src/analytics/deload-ladder.ts',
        'src/analytics/re-entry.ts',
        'src/plan/block-calendar.ts',
        'src/plan/lint-plan.ts',
        'src/plan/muscle-frequency.ts',
        'src/plan/specialization.ts',
      ]),
    );
  });

  it('passes the command as CI runs it', () => {
    const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });

    expect(run.stderr).toBe('');
    expect(run.stdout).toContain(`${entries.length} entry file(s)`);
    expect(run.status).toBe(0);
  });
});
