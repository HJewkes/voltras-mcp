#!/usr/bin/env node
// The "no Node" check (VW-1301): every file listed in scripts/portable-entries.json
// must be able to run on a phone. It follows run-time imports from each one and
// fails on anything only Node has. Imports of installed packages are checked by
// name but not followed. The files in HOST_FILES are the one exception: the app
// build swaps each for its own version, so the walk stops there.
//
// Usage: node scripts/check-portable.mjs

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Linter } from 'eslint';
import ts from 'typescript';

/** Exact paths, never the folder: a new file there is checked until it is listed here. */
export const HOST_FILES = [
  'src/host/bytes.ts',
  'src/host/call-scope.ts',
  'src/host/database.ts',
  'src/host/environment.ts',
  'src/host/hash.ts',
  'src/host/ids.ts',
  'src/host/text-file.ts',
  'src/host/timers.ts',
];

const NODE_ONLY_GLOBALS = ['Buffer', 'process', 'setImmediate', '__dirname'];
const NODE_BUILTINS = new Set(builtinModules);

const LINT_CONFIG = {
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  // A disable comment written for the repo's own lint must not silence this check.
  linterOptions: { noInlineConfig: true },
  rules: {
    'no-restricted-globals': [
      'error',
      {
        globals: NODE_ONLY_GLOBALS.map((name) => ({ name, message: `uses ${name}` })),
        checkGlobalObject: true,
      },
    ],
    'no-restricted-syntax': [
      'error',
      // A phone's timer may be a plain number, which has no unref.
      { selector: 'CallExpression[callee.property.name="unref"]', message: 'calls .unref()' },
      {
        selector: 'ImportExpression[source.type!="Literal"]',
        message: 'has a dynamic import that cannot be followed',
      },
    ],
  },
};

/** The JavaScript a bundler sees: types and type-only imports are gone. */
function runtimeCode(file) {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  return outputText;
}

function bannedUses(code) {
  const messages = new Linter().verify(code, LINT_CONFIG);
  // The rule wraps a custom message in its own sentence; keep only ours.
  // Severity 1 is only the note that a disable comment was ignored.
  return messages
    .filter(({ severity }) => severity === 2)
    .map(({ message }) => message.replace(/^Unexpected use of '.*?'\. /, ''));
}

function isNodeOnly(specifier) {
  return (
    specifier.startsWith('node:') ||
    NODE_BUILTINS.has(specifier) ||
    specifier.startsWith('@modelcontextprotocol/sdk')
  );
}

function isSourcePath(specifier) {
  return specifier.startsWith('.') || specifier.startsWith('@/');
}

function resolveSource(root, specifier, from) {
  const options = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    baseUrl: root,
    paths: { '@/*': ['./src/*'] },
    resolveJsonModule: true,
    allowJs: true,
  };
  const found = ts.resolveModuleName(specifier, from, options, ts.sys).resolvedModule;
  // A declaration file holds no code, so what would run is unknown.
  if (!found || /\.d\.[cm]?ts$/.test(found.resolvedFileName)) return undefined;
  return found.resolvedFileName;
}

/** What is wrong in one file, and the source files it imports at run time. */
function inspect(root, file) {
  if (file.endsWith('.json')) return { reasons: [], next: [] };
  const code = runtimeCode(file);
  const reasons = bannedUses(code);
  const next = [];
  for (const { fileName: specifier } of ts.preProcessFile(code, true, true).importedFiles) {
    if (isNodeOnly(specifier)) reasons.push(`imports ${specifier}`);
    else if (isSourcePath(specifier)) {
      const target = resolveSource(root, specifier, file);
      if (target) next.push(target);
      else reasons.push(`cannot follow ${specifier}`);
    }
  }
  return { reasons: [...new Set(reasons)], next };
}

/** Breadth first, so the path reported for a file is a shortest one. */
function walk(root, entry, inspectOnce) {
  const start = join(root, entry);
  if (!existsSync(start)) return [`${entry}: entry file not found`];
  const chains = new Map([[start, [entry]]]);
  const faults = [];
  // A Map visits keys added during iteration, so it doubles as the queue.
  for (const [file, chain] of chains) {
    const { reasons, next } = inspectOnce(file);
    faults.push(...reasons.map((reason) => `${chain.join(' -> ')}: ${reason}`));
    for (const target of next) {
      const path = relative(root, target);
      if (HOST_FILES.includes(path)) continue;
      if (!chains.has(target)) chains.set(target, [...chain, path]);
    }
  }
  return faults;
}

export function findPortabilityFaults(root, entries) {
  const realRoot = realpathSync(root);
  // The entries share most of what they reach, so each file is read once.
  const inspected = new Map();
  const inspectOnce = (file) => {
    if (!inspected.has(file)) inspected.set(file, inspect(realRoot, file));
    return inspected.get(file);
  };
  return entries.flatMap((entry) => walk(realRoot, entry, inspectOnce));
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const entries = JSON.parse(readFileSync(join(root, 'scripts/portable-entries.json'), 'utf8'));
  if (entries.length === 0) {
    console.error('check-portable: no entry files listed');
    return 1;
  }
  const faults = findPortabilityFaults(root, entries);
  for (const fault of faults) console.error(fault);
  if (faults.length > 0) {
    console.error(
      `\ncheck-portable: ${faults.length} fault(s). These files must run without Node.`,
    );
    return 1;
  }
  console.log(`check-portable: OK (${entries.length} entry file(s))`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main();
}
