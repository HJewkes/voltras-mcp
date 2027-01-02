const path = require('node:path');

const reactNativeResolver = require('@react-native/jest-preset/jest/resolver');
const {
  APP_DIR,
  SHARED_DIR,
  appHostFile,
  assertFromApp,
  isInside,
  isPackage,
  withoutJsExtension,
} = require('./shared-code');

/** Our own packages have no CommonJS build. Jest compiles them, and asks only for `require`. */
const isModuleOnly = (name) => name.startsWith('@voltras/');

/** The same rules as metro-resolver.js, for tests. */
module.exports = (name, options) => {
  if (!isInside(SHARED_DIR, options.basedir + '/')) return reactNativeResolver(name, options);
  if (!isPackage(name)) {
    const file = reactNativeResolver(withoutJsExtension(name), options);
    return appHostFile(path.join(options.basedir, 'any'), file);
  }
  const found = reactNativeResolver(name, {
    ...options,
    basedir: APP_DIR,
    conditions: isModuleOnly(name) ? [...options.conditions, 'import'] : options.conditions,
  });
  assertFromApp(name, found);
  return found;
};
