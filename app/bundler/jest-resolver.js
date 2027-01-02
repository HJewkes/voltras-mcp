const reactNativeResolver = require('@react-native/jest-preset/jest/resolver');
const {
  APP_DIR,
  SHARED_DIR,
  assertFromApp,
  isInside,
  isPackage,
  withoutJsExtension,
} = require('./shared-code');

/** The same rules as metro-resolver.js, for tests. */
module.exports = (name, options) => {
  if (!isInside(SHARED_DIR, options.basedir + '/')) return reactNativeResolver(name, options);
  if (!isPackage(name)) return reactNativeResolver(withoutJsExtension(name), options);
  const found = reactNativeResolver(name, { ...options, basedir: APP_DIR });
  assertFromApp(name, found);
  return found;
};
