#!/usr/bin/env node
// The "no Node" check (VW-1301): every file listed in scripts/portable-entries.json
// must be able to run on a phone. It follows the run-time imports of each one
// (import, re-export, import(), require and `import x = require()`) and fails,
// in every file it reaches, on:
//   - an import of a Node module (by `node:` or bare name) or of the MCP SDK
//   - any name the file does not declare, unless it is part of the JavaScript
//     language or in APP_GLOBALS (so Buffer, process, require, __filename,
//     clearImmediate, global and whatever Node adds next)
//   - any use of globalThis other than reading one of those names from it
//   - any use of import.meta
//   - any access to a member written as .unref or ['unref']
//   - a relative or @/ import it cannot resolve, or a dynamic import whose
//     target is not a string literal
// Type-only imports and type annotations are dropped before the check.
//
// NOT checked:
//   - installed packages are checked by name only; their code is not read
//   - whether Hermes really has each name the language defines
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

// Names the language does not define that shared code may still use. Read from
// Hermes 260318099.0.5 and React Native 0.88.2, the versions app/ installs.
// Hermes defines none of them; React Native installs each one, at the file cited.
// Keep it short.
const APP_GLOBALS = [
  // react-native/Libraries/Core/setUpXHR.js
  'AbortController',
  'AbortSignal',
  // react-native/Libraries/Core/setUpTimers.js
  'clearInterval',
  'clearTimeout',
  'queueMicrotask',
  'setInterval',
  'setTimeout',
  // @react-native/js-polyfills/console.js
  'console',
];
// Not in Hermes, and left off the list on purpose: the app has them only through
// a polyfill, so shared code takes a swap instead. globalThis is Hermes's own
// (lib/VM/JSLib/GlobalObject.cpp) and needs no entry here.
const SWAPS = {
  structuredClone: 'copy the fields in the code',
  performance: 'use Date.now(), or take a clock from the host',
  URL: 'parse the address in a host file the app swaps',
  URLSearchParams: 'build the query in a host file the app swaps',
};
const NODE_BUILTINS = new Set(builtinModules);

/** globalThis reaches every global, so only a listed name may be read from it. */
function globalThisRule(context) {
  return {
    'Program:exit'() {
      const declared = context.sourceCode.scopeManager.globalScope.set;
      for (const { identifier } of declared.get('globalThis').references) {
        const { parent } = identifier;
        const isRead = parent.type === 'MemberExpression' && parent.object === identifier;
        const { property, computed } = isRead ? parent : {};
        const name = computed ? property.value : property?.name;
        if (name !== undefined && declared.has(name)) continue;
        const message = name === undefined ? 'uses globalThis as a value' : `uses ${name}`;
        context.report({ node: identifier, message });
      }
    },
  };
}

const LINT_CONFIG = {
  languageOptions: {
    // 'latest' declares the names the language defines.
    ecmaVersion: 'latest',
    sourceType: 'module',
    globals: {
      ...Object.fromEntries(APP_GLOBALS.map((name) => [name, 'readonly'])),
    },
  },
  plugins: { portable: { rules: { 'global-this': { create: globalThisRule } } } },
  // A disable comment written for the repo's own lint must not silence this check.
  linterOptions: { noInlineConfig: true },
  rules: {
    'no-undef': ['error', { typeof: true }],
    'portable/global-this': 'error',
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
    .map(({ message }) => withSwap(message.replace(/^'(.+)' is not defined\.$/, 'uses $1')));
}

function withSwap(reason) {
  const name = reason.replace(/^uses /, '');
  return Object.hasOwn(SWAPS, name) ? `${reason} (not in Hermes: ${SWAPS[name]})` : reason;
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
function walk(root, entry) {
  const start = join(root, entry);
  if (!existsSync(start)) return [`${entry}: entry file not found`];
  const chains = new Map([[start, [entry]]]);
  const faults = [];
  // A Map visits keys added during iteration, so it doubles as the queue.
  for (const [file, chain] of chains) {
    const { reasons, next } = inspect(root, file);
    faults.push(...reasons.map((reason) => `${chain.join(' -> ')}: ${reason}`));
    for (const target of next) {
      if (!chains.has(target)) chains.set(target, [...chain, relative(root, target)]);
    }
  }
  return faults;
}

export function findPortabilityFaults(root, entries) {
  const realRoot = realpathSync(root);
  return entries.flatMap((entry) => walk(realRoot, entry));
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
