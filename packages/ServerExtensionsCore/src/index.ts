/**
 * @module @memberjunction/server-extensions-core
 *
 * Server Extension framework for MJServer. Provides the abstract base class
 * and loader for auto-discovering and managing server extension plugins.
 *
 * ## Overview
 *
 * This package defines the plugin architecture that allows any package to register
 * Express routes and lifecycle hooks on a running MJServer instance. Extensions
 * are discovered via MJ's standard `@RegisterClass` + `ClassFactory` pattern.
 * Open App packages listed in host `dynamicPackages.server[]` declare their
 * extensions via the `MJ_SERVER_EXTENSIONS` export (or `package.json`
 * `memberjunction.serverExtensions`); the host `mj.config.cjs` `serverExtensions[]`
 * overlays those by `DriverClass` and remains the place host-only extensions live.
 *
 * ## Quick Start
 *
 * ```typescript
 * import { RegisterClass } from '@memberjunction/global';
 * import { BaseServerExtension } from '@memberjunction/server-extensions-core';
 *
 * @RegisterClass(BaseServerExtension, 'MyExtension')
 * export class MyExtension extends BaseServerExtension {
 *     // ... implement Initialize, Shutdown, HealthCheck
 * }
 * ```
 *
 * @see {@link BaseServerExtension} for the extension base class
 * @see {@link ServerExtensionLoader} for the discovery and lifecycle manager
 */

export { BaseServerExtension } from './BaseServerExtension.js';
export { ServerExtensionLoader, DefaultServerExtensionServiceRegistry } from './ServerExtensionLoader.js';
export type { LoadExtensionsOptions } from './ServerExtensionLoader.js';
export {
    ServerExtensionConfig,
    ServerExtensionPhase,
    ServerExtensionServiceRegistry,
    ServerExtensionInitContext,
    ExtensionInitResult,
    ExtensionHealthResult,
    SERVER_EXTENSION_CORE_SERVICE_KEYS,
    type ServerExtensionCreateMagicLinkParams,
    type ServerExtensionMintAnonymousResourceInviteParams,
    type ServerExtensionCreateMagicLinkResult,
    type ServerExtensionManageMagicLinkResult,
    type ServerExtensionMagicLinkScopeEntry,
    type ServerExtensionMagicLinkClaims,
    type IServerExtensionMagicLinkService,
    type IServerExtensionHostRuntimeService,
} from './types.js';
export {
    MJ_SERVER_EXTENSIONS_EXPORT,
    MJ_SERVER_EXTENSIONS_PACKAGE_JSON_PATH,
    MAX_SERVER_EXTENSION_ROOT_PATH_LENGTH,
    RESERVED_SERVER_EXTENSION_ROOTS,
    RESERVED_SERVER_EXTENSION_ROOT_PREFIXES,
    DescribeServerExtensionMount, describeServerExtensionMount,
    ExtractServerExtensionsFromModule, extractServerExtensionsFromModule,
    ExtractServerExtensionsFromPackageJson, extractServerExtensionsFromPackageJson,
    MergeServerExtensionConfigs, mergeServerExtensionConfigs,
    NormalizeServerExtensionConfigs, normalizeServerExtensionConfigs,
    PrepareServerExtensionConfigs, prepareServerExtensionConfigs,
    ServerExtensionRootsOverlap, serverExtensionRootsOverlap,
    ValidateServerExtensionRootPath, validateServerExtensionRootPath,
    ComposeServerExtensionMountPath,
} from './collect.js';
export type { NormalizeServerExtensionOptions, PrepareServerExtensionOptions } from './collect.js';
export {
    GetCorsOwningServerExtensionRoots,
    IsPathUnderServerExtensionRoot,
    SkipForServerExtensionRoots,
} from './corsOwnership.js';
export {
    RegisterMediaUpgradeRoute,
    InstallMediaUpgradeDispatcher,
    IsGraphQLWsPath,
    type IWebSocketUpgradeTarget,
} from './mediaUpgradeRouter.js';
