const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');
const { resolveRequest } = require('./bundler/metro-resolver');
const { SHARED_DIR } = require('./bundler/shared-code');

const config = getDefaultConfig(__dirname);
config.watchFolders = [...config.watchFolders, SHARED_DIR];
config.resolver.resolveRequest = resolveRequest;
// The database in a browser.
config.resolver.assetExts.push('wasm');

module.exports = withNativeWind(config, { input: './global.css' });
