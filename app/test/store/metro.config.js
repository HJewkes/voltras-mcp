// Bundles browser-suite.ts in place of the app. Used by scripts/check-store.mjs only.
const path = require('node:path');

const config = require('../../metro.config');
const { APP_DIR } = require('../../bundler/shared-code');

const APP_ENTRY = path.join(APP_DIR, 'index.ts');
const SUITE = path.join(__dirname, 'browser-suite.ts');
const STAND_INS = path.join(__dirname, 'node-stand-ins.js');
const REPLACED = ['node:async_hooks', 'node:crypto', 'node:sqlite'];

const { resolveRequest } = config.resolver;
config.resolver.assetExts.push('wasm');
// Expo hides every __tests__ folder, and the contract suite is in one.
config.resolver.blockList = [config.resolver.blockList]
  .flat()
  .filter((pattern) => !pattern.source.includes('__tests__'));
config.resolver.resolveRequest = (context, name, platform) => {
  if (REPLACED.includes(name)) return { type: 'sourceFile', filePath: STAND_INS };
  const found = resolveRequest(context, name, platform);
  return found.filePath === APP_ENTRY ? { ...found, filePath: SUITE } : found;
};

module.exports = config;
