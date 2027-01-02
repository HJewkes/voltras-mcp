#!/usr/bin/env node
// Bundles one of today's shared screens for iOS, with everything it imports, and checks that the
// bundle holds no package from outside app/node_modules and exactly one React.
//
// Usage: node scripts/check-shared-code.mjs [entry file]

import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const Metro = require('@expo/metro/metro');
const { loadConfig } = require('@expo/metro/metro-config');
const { APP_DIR, APP_PACKAGES, SHARED_DIR, isInside } = require('../bundler/shared-code');

const DEFAULT_ENTRY = path.join(SHARED_DIR, 'dashboard/spa/live-page/LivePage.tsx');
const entry = path.resolve(process.argv[2] ?? DEFAULT_ENTRY);

function findProblems(files) {
  const packages = files.filter((file) => file.split(path.sep).includes('node_modules'));
  const strays = packages.filter((file) => !isInside(APP_PACKAGES, file));
  const reacts = new Set(
    packages
      .map((file) => file.match(/^.*\/node_modules\/react(?=\/)/)?.[0])
      .filter((dir) => dir !== undefined),
  );
  const problems = strays.map((file) => `from outside app/node_modules: ${file}`);
  if (reacts.size !== 1) problems.push(`expected one React, found ${reacts.size}`);
  return problems;
}

process.chdir(APP_DIR);
const config = await loadConfig({ cwd: APP_DIR });
const graph = await Metro.buildGraph(config, { entries: [entry], platform: 'ios', dev: false });
const files = [...graph.dependencies.keys()];
const shared = files.filter((file) => isInside(SHARED_DIR, file));
const problems = findProblems(files);

for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
const { version } = require('react/package.json');
console.log(`${shared.length} shared files bundle for iOS on one React, ${version}.`);
process.exit(0);
