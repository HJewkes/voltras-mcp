const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');
const { resolveRequest } = require('./bundler/metro-resolver');
const { withRealUnits } = require('./bundler/real-units');
const { SHARED_DIR } = require('./bundler/shared-code');
const { level } = require('./real-units.json');

const config = getDefaultConfig(__dirname);
config.watchFolders = [...config.watchFolders, SHARED_DIR];
config.resolver.resolveRequest = withRealUnits(level, resolveRequest);
// The database in a browser.
config.resolver.assetExts.push('wasm');

module.exports = withNativeWind(config, { input: './global.css' });
