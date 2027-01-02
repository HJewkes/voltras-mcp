const path = require('node:path');

const APP_DIR = path.resolve(__dirname, '..');
const SHARED_DIR = path.resolve(APP_DIR, '../src');
const APP_PACKAGES = path.join(APP_DIR, 'node_modules');
// Any file directly in app/ will do: lookups that start here reach app/node_modules first.
const APP_ORIGIN = path.join(APP_DIR, 'index.ts');

const isInside = (dir, file) => file.startsWith(dir + path.sep);
const isRelative = (name) => name.startsWith('.');
const isPackage = (name) => !isRelative(name) && !name.startsWith('#') && !path.isAbsolute(name);

/** The shared source names its TypeScript files `./x.js`, as Node needs; a bundler looks for `./x`. */
function withoutJsExtension(name) {
  return isRelative(name) ? name.replace(/\.js$/, '') : name;
}

/** Fails when a package was found outside app/node_modules, such as the root's own React. */
function assertFromApp(name, filePath) {
  const isInstalled = filePath.split(path.sep).includes('node_modules');
  if (!isInstalled || isInside(APP_PACKAGES, filePath)) return;
  throw new Error(`"${name}" is not installed in app/. Add it to app/package.json.`);
}

module.exports = {
  APP_DIR,
  APP_ORIGIN,
  APP_PACKAGES,
  SHARED_DIR,
  assertFromApp,
  isInside,
  isPackage,
  withoutJsExtension,
};
