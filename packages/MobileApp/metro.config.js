// Metro config for MJ Mobile inside the MemberJunction monorepo.
// Resolves @memberjunction/* packages from the workspace and applies ADR-3 bundle-diet
// stubs so server/desktop-only modules do not inflate the Hermes .hbc entry bundle.

const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');
const { CreateMobileBundleDietResolver } = require('./src/config/metro-bundle-diet.cjs');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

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
