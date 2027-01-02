// Metro config for MJ Mobile inside the MemberJunction monorepo.
// Resolves @memberjunction/* packages from the workspace and applies ADR-3 bundle-diet
// stubs so server/desktop-only modules do not inflate the Hermes .hbc entry bundle.

const { getDefaultConfig } = require('expo/metro-config');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { CreateMobileBundleDietResolver } = require('./src/config/metro-bundle-diet.cjs');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// Tie Metro's persistent cache key to the bundle-diet resolver & entity transformer so
// adding/removing kept workspace files (e.g. `@memberjunction/viewing-core` exports)
// automatically invalidates stale Metro caches instead of serving old stubbed barrels.
const cacheHasher = crypto.createHash('sha256');
for (const relPath of [
  'src/config/metro-bundle-diet.cjs',
  'src/config/metro-entity-transformer.cjs',
]) {
  const fullPath = path.resolve(projectRoot, relPath);
  if (fs.existsSync(fullPath)) {
    cacheHasher.update(fs.readFileSync(fullPath));
  }
}
config.cacheVersion = `${config.cacheVersion ?? '1'}-${cacheHasher.digest('hex').slice(0, 12)}`;

const extraNodeModulesPaths = (process.env.MJ_EXTRA_NODE_MODULES_PATH || '')
  .split(path.delimiter)
  .map((p) => p.trim())
  .filter(Boolean);

// Watch the workspace root so changes in @memberjunction/* packages trigger reloads.
config.watchFolders = [workspaceRoot, ...extraNodeModulesPaths];

// Tell Metro to resolve modules from both the local node_modules and the workspace root.
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
  ...extraNodeModulesPaths,
];

// Prefer symlinked workspace packages over hoisted copies.
config.resolver.disableHierarchicalLookup = false;

// Apply ADR-3 Hermes bundle-diet resolver rules for server/desktop-only transitive modules.
const bundleDietResolver = CreateMobileBundleDietResolver();
const webNativeRtcStub = path.resolve(
  projectRoot,
  'src/config/web-native-rtc-stub.cjs',
);
const WEB_ONLY_NATIVE_RTC_MODULES = new Set([
  '@livekit/react-native',
  '@livekit/react-native-webrtc',
]);

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    platform === 'web' &&
    (WEB_ONLY_NATIVE_RTC_MODULES.has(moduleName) ||
      moduleName.startsWith('@livekit/react-native-webrtc/'))
  ) {
    return { type: 'sourceFile', filePath: webNativeRtcStub };
  }
  return bundleDietResolver(context, moduleName, platform);
};

// Trim unreferenced admin/server-only generated entity boilerplate from MJCoreEntities
// while keeping all mobile/engine/extended entity subclasses intact with @RegisterClass.
config.transformer.babelTransformerPath = path.resolve(
  projectRoot,
  'src/config/metro-entity-transformer.cjs',
);

module.exports = config;
