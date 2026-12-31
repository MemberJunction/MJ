/**
 * @fileoverview Shared mount path constants and runtime configuration types for the isolated
 * external Remote Operations surfaces (`/graphql/ops` and `/api/v1/ops`).
 *
 * @module @memberjunction/server
 */

/** Default relative mount path for the pruned external operations GraphQL surface (composed via `ApiRoute()`). */
export const EXTERNAL_OPS_GRAPHQL_MOUNT_PATH = '/graphql/ops';

/** Default relative mount path for the hardened external operations REST surface (composed via `ApiRoute()`). */
export const EXTERNAL_OPS_REST_MOUNT_PATH = '/api/v1/ops';

/** Runtime options passed when mounting the external Remote Operations surfaces. */
export interface ExternalOpsSurfaceOptions {
    /** Relative GraphQL mount path (defaults to `/graphql/ops`). */
    GraphQLPath?: string;
    /** Relative REST mount path (defaults to `/api/v1/ops`). */
    RestPath?: string;
    /** Default serialized input payload byte cap (defaults to 65,536 bytes). */
    DefaultMaxInputBytes?: number;
    /** Normalized allowlist of browser `Origin` values permitted for cross-origin POSTs. */
    AllowedOrigins?: ReadonlyArray<string>;
    /** Whether to reject disallowed cross-origin `Origin` headers (defaults to `true`). */
    EnforceOriginCheck?: boolean;
    /** Optional configured public base URL (e.g., `configInfo.publicUrl`) used to canonicalize same-origin checks. */
    PublicUrl?: string;
}
