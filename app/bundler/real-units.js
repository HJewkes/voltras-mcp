const path = require('node:path');

const { APP_DIR, isInside } = require('./shared-code');

const LIBRARY = 'react-native-ble-plx';
const NO_LIBRARY = path.join(__dirname, 'no-bluetooth-library.js');
const PRACTICE = path.join(APP_DIR, 'runtime/practice-units.ts');
const NO_PRACTICE = path.join(__dirname, 'no-practice-units.js');
const BLUETOOTH_DIR = path.join(APP_DIR, 'bluetooth');

/** The same words as in runtime/real-units.ts. Any other value counts as off. */
const isOn = (level) => level === 'workout' || level === 'load';

/**
 * Keeps the Bluetooth library out of a build, unless real units are switched on and `bluetooth/`
 * asks for it. The SDK asks for it too, as soon as it is imported, for an adapter that connects
 * again by itself: that one never gets it.
 *
 * Keeps the practice units out of a build with real units on.
 */
const withRealUnits = (level, resolveRequest) => (context, name, platform) => {
  const isAllowed = isOn(level) && isInside(BLUETOOTH_DIR, context.originModulePath);
  if (name === LIBRARY && !isAllowed) return { type: 'sourceFile', filePath: NO_LIBRARY };
  const found = resolveRequest(context, name, platform);
  return isOn(level) && found.filePath === PRACTICE ? { ...found, filePath: NO_PRACTICE } : found;
};

module.exports = { withRealUnits };
