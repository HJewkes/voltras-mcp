const {
  APP_ORIGIN,
  SHARED_DIR,
  appHostFile,
  assertFromApp,
  isInside,
  isPackage,
  withoutJsExtension,
} = require('./shared-code');

const isTitan = (name) => /^@titan-design\/react-ui(\/|$)/.test(name);

/** Titan's source on the web too, so a browser picture shows the code the phone runs. */
function withTitanSource(context) {
  const conditions = context.unstable_conditionNames;
  return { ...context, unstable_conditionNames: ['react-native', ...conditions] };
}

/** Sends every package import made by shared code to app/node_modules. */
function resolveRequest(context, name, platform) {
  if (!isPackage(name)) {
    const isShared = isInside(SHARED_DIR, context.originModulePath);
    if (!isShared) return context.resolveRequest(context, name, platform);
    const found = context.resolveRequest(context, withoutJsExtension(name), platform);
    if (found.type !== 'sourceFile') return found;
    return { ...found, filePath: appHostFile(context.originModulePath, found.filePath) };
  }
  const isShared = isInside(SHARED_DIR, context.originModulePath);
  const fromApp = isShared ? { ...context, originModulePath: APP_ORIGIN } : context;
  const found = context.resolveRequest(
    isTitan(name) ? withTitanSource(fromApp) : fromApp,
    name,
    platform,
  );
  if (found.type === 'sourceFile') assertFromApp(name, found.filePath);
  return found;
}

module.exports = { resolveRequest };
