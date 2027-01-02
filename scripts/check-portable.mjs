#!/usr/bin/env node
// The "no Node" check (VW-1301): every file listed in scripts/portable-entries.json
// must be able to run on a phone. It follows the run-time imports of each one
// (import, re-export, import(), require and `import x = require()`) and fails,
// in every file it reaches, on:
//   - an import of a Node module (by `node:` or bare name) or of the MCP SDK
//   - any name the file does not declare, unless it is part of the JavaScript
//     language or in ENGINE_GLOBALS (so Buffer, process, require, __filename,
//     clearImmediate, global and whatever Node adds next)
//   - any use of globalThis or of import.meta
//   - any access to a member written as .unref or ['unref']
//   - a relative or @/ import it cannot resolve, or a dynamic import whose
//     target is not a string literal
// The walk stops at the files in HOST_FILES: the app build swaps each for its own
// version. Type-only imports and type annotations are dropped before the check.
//
// NOT checked:
//   - installed packages are checked by name only; their code is not read
//   - whether every engine really has each name the language defines
//   - a member reached through a computed name, such as timer[name]
//   - code built from a string (eval, Function)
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
  'src/host/web.ts',
];

// Names every engine has that the language itself does not define. Keep it short.
const ENGINE_GLOBALS = [
  'AbortController',
  'AbortSignal',
  'clearInterval',
  'clearTimeout',
  'console',
  'queueMicrotask',
  'setInterval',
  'setTimeout',
];
const NODE_BUILTINS = new Set(builtinModules);

const LINT_CONFIG = {
  languageOptions: {
    // 'latest' declares the names the language defines.
    ecmaVersion: 'latest',
    sourceType: 'module',
    globals: {
      ...Object.fromEntries(ENGINE_GLOBALS.map((name) => [name, 'readonly'])),
      // Off, because every Node global is also reachable as a member of it.
      globalThis: 'off',
    },
  },
  // A disable comment written for the repo's own lint must not silence this check.
  linterOptions: { noInlineConfig: true },
  rules: {
    'no-undef': ['error', { typeof: true }],
    'no-restricted-syntax': [
      'error',
      { selector: 'MetaProperty[meta.name="import"]', message: 'uses import.meta' },
      // A phone's timer may be a plain number, which has no unref.
      { selector: 'MemberExpression[property.name="unref"]', message: 'uses .unref' },
      { selector: 'MemberExpression[property.value="unref"]', message: 'uses .unref' },
      {
        selector: 'ImportExpression[source.type!="Literal"]',
        message: 'has a dynamic import that cannot be followed',
      },
    ],
  },
};

/** The JavaScript a bundler sees: types and type-only imports are gone. */
function runtimeCode(file, source) {
  const { outputText } = ts.transpileModule(source, {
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
  // Severity 1 is only the note that a disable comment was ignored.
  return messages
    .filter(({ severity }) => severity === 2)
    .map(({ message }) => message.replace(/^'(.+)' is not defined\.$/, 'uses $1'));
}

/** The module a node loads at run time, when it names one with a literal. */
function loadedModule(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportEqualsDeclaration(node)) {
    if (node.isTypeOnly || !ts.isExternalModuleReference(node.moduleReference)) return undefined;
    return node.moduleReference.expression;
  }
  if (!ts.isCallExpression(node)) return undefined;
  const { expression } = node;
  const loads =
    expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(expression) && expression.text === 'require');
  return loads ? node.arguments[0] : undefined;
}

function moduleNames(fileName, code, keep = () => true) {
  const names = [];
  const visit = (node) => {
    const loaded = keep(node) ? loadedModule(node) : undefined;
    if (loaded && ts.isStringLiteralLike(loaded)) names.push(loaded.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest));
  return names;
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
  const source = readFileSync(file, 'utf8');
  const code = runtimeCode(file, source);
  const reasons = bannedUses(code);
  const next = [];
  const specifiers = [
    ...moduleNames('emitted.js', code),
    // The transpile deletes `import x = require()`, so it is read from the source.
    ...moduleNames(file, source, ts.isImportEqualsDeclaration),
  ];
  for (const specifier of specifiers) {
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
