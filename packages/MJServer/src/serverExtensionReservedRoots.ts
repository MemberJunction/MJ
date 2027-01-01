/**
 * Core HTTP prefixes MJServer mounts — many of them PRE-AUTH — that an Open App
 * server extension must not claim.
 *
 * Every value is relative to MJAPI's base path (`ApiRoute()` composes the real mount path).
 *
 * Kept as literals (not imported `*_MOUNT_PATH` constants) so this module cannot
 * pull `config.ts` / telephony routers into every importer. Values MUST stay in
 * lockstep with the `export const *_MOUNT_PATH` declarations and the `app.use` /
 * `app.get` calls in `src/coreRoutes.ts`. The companion unit tests read the constants'
 * source and boot those mounts (`apiRootBoot.test.ts`), failing if either drifts.
 *
 * `serve()` passes the result into `prepareServerExtensionConfigs({ extraReservedRoots })`.
 *
 * If you add a pre-auth core mount, add its prefix here.
 */

/** Core mounts that have no exported `*_MOUNT_PATH` constant. */
export const CORE_STATIC_RESERVED_SERVER_EXTENSION_ROOTS: readonly string[] = [
    '/healthcheck',
    '/esignature',
    '/comms',
    '/media',
    '/livekit',
    '/oauth',
    '/health',
    '/realtime',
    '/realtime-proxy',
    '/collaboration',
];

/**
 * Values of the exported `*_MOUNT_PATH` constants. Duplicated here as strings
 * so this file stays import-safe; the unit test asserts they still match source.
 */
export const CORE_CONSTANT_RESERVED_SERVER_EXTENSION_ROOTS: readonly string[] = [
    '/auth',                  // AUTH_CATALOG_MOUNT_PATH
    '/client-version-policy', // CLIENT_VERSION_POLICY_MOUNT_PATH
    '/magic-link',            // MAGIC_LINK_MOUNT_PATH
    '/widget',                // WIDGET_MOUNT_PATH
    '/engagement',            // ENGAGEMENT_BEACON_MOUNT_PATH
    '/pages',                 // PAGES_MOUNT_PATH
    '/book',                  // BOOKING_PAGE_MOUNT_PATH
    '/booking',               // BOOKING_API_MOUNT_PATH
    '/graphql/ops',           // EXTERNAL_OPS_GRAPHQL_MOUNT_PATH
];

/**
 * Reserved roots for the running process, relative to MJAPI's base path like every extension RootPath.
 * `graphqlRootPath` is no longer reserved: it is only Apollo's path, and Apollo mounts last, so an extension
 * route registered before it always wins (`prepareServerExtensionConfigs({ apiRootPath })` composes the
 * mount path).
 */
export function CoreReservedServerExtensionRoots(): string[] {
    return [...CORE_CONSTANT_RESERVED_SERVER_EXTENSION_ROOTS, ...CORE_STATIC_RESERVED_SERVER_EXTENSION_ROOTS];
}

/** @deprecated Use {@link CoreReservedServerExtensionRoots}. The argument is ignored. */
export function coreReservedServerExtensionRoots(_graphqlRootPath?: string): string[] {
    return CoreReservedServerExtensionRoots();
}
