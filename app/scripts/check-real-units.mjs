#!/usr/bin/env node
// Checks that real units are off in what is committed, and that the Bluetooth library is in no build
// then. It bundles the engine itself, because no screen uses it yet, and also reads what
// `npm run bundle` built. Last it bundles with the switch on, to show that the check can fail, and
// that no practice unit is in a build for real ones.
//
// Usage: node scripts/check-real-units.mjs, after npm run bundle

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const Metro = require('@expo/metro/metro');
const { loadConfig } = require('@expo/metro/metro-config');
const { resolveRequest } = require('../bundler/metro-resolver');
const { withRealUnits } = require('../bundler/real-units');
const { APP_DIR } = require('../bundler/shared-code');

const ENTRY = path.join(APP_DIR, 'runtime/runtime.ts');
const BUILT = path.join(APP_DIR, 'dist/_expo/static/js');
/** One of the library's own messages. Names are shortened in a compiled bundle, and texts are not. */
const LIBRARY_TEXT = 'BluetoothLE is powered off';

/** The name of a made-up unit, for the other way round. */
const PRACTICE_TEXT = 'Practice unit 1';

const problems = [];
const check = (isRight, problem) => isRight || problems.push(problem);
const hasLibrary = (code) => code.includes(LIBRARY_TEXT);
const hasPractice = (code) => code.includes(PRACTICE_TEXT);

async function bundle(platform, level) {
  const config = await loadConfig({ cwd: APP_DIR });
  if (level !== undefined) config.resolver.resolveRequest = withRealUnits(level, resolveRequest);
  const options = { entry: ENTRY, platform, dev: false, minify: false };
  const { code } = await Metro.runBuild(config, options);
  check(code.includes('real units: '), `${platform}: the bundle does not hold the switch`);
  return code;
}

function builtFiles() {
  if (!existsSync(BUILT)) return [];
  return readdirSync(BUILT, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(js|hbc)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

process.chdir(APP_DIR);
const { level } = JSON.parse(readFileSync('real-units.json', 'utf8'));
check(level === 'off', `real-units.json must say "off", and says ${JSON.stringify(level)}`);

for (const platform of ['ios', 'web']) {
  const code = await bundle(platform);
  check(!hasLibrary(code), `${platform}: the Bluetooth library is in the bundle`);
  check(hasPractice(code), `${platform}: the practice units are not in the bundle`);
}
const real = await bundle('ios', 'load');
check(hasLibrary(real), 'the library was not found with real units on');
check(!hasPractice(real), 'the practice units are in the bundle with real units on');

const built = builtFiles();
check(
  built.some((file) => file.endsWith('.hbc')),
  'no iOS bundle: run npm run bundle first',
);
for (const file of built) {
  const isIn = hasLibrary(readFileSync(file, 'latin1'));
  check(!isIn, `the Bluetooth library is in ${path.relative(APP_DIR, file)}`);
}

for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
console.log(`Real units are off, and the library is in none of ${built.length + 2} bundles.`);
process.exit(0);
