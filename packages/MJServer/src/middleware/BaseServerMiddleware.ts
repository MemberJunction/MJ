/**
 * Base class for server middleware that intercepts the MJServer request pipeline.
 *
 * Subclasses register via @RegisterClass(BaseServerMiddleware, key) and are
 * discovered by serve() via ClassFactory.GetAllRegistrations().
 *
 * Key-based deduplication: If two middleware classes register with the same key,
 * ClassFactory returns the highest-priority one -- the other is replaced.
 * This is how BCSaaS replaces MJ's built-in tenant filtering.
 *
 * For adding new routes/endpoints (webhooks, bot endpoints), see
 * ServerExtensionsCore and BaseServerExtension (PR #2037).
 * BaseServerMiddleware is for intercepting the existing pipeline, not adding to it.
 */

import type { RequestHandler, ErrorRequestHandler, Application } from 'express';
import type { ApolloServerPlugin } from '@apollo/server';
import type { GraphQLSchema } from 'graphql';
import { RegisterDataHook, type RunViewParams, type RunQueryParams, type UserInfo, type BaseEntity, type RunViewResult, type RunQueryResult } from '@memberjunction/core';

/**
 * What the server hands each middleware at startup.
 */
export interface ServerMiddlewareContext {
    /**
     * Builds the path of a route under MJAPI's base path (`MJAPI_BASE_PATH`).
     * `subpath` must start with `/`. Use it for every route a middleware registers or compares against.
     * With `{ absolute: true }` it returns the public URL of the route (`MJAPI_PUBLIC_URL` + subpath).
     * The options type is written out here, not imported from `apiRoot.ts`: packages that read this
     * file's types from source must not compile `config.ts`.
     */
    ApiRoute: (subpath: string, options?: { absolute?: boolean }) => string;
}

export abstract class BaseServerMiddleware {
    // --- Identity ---

    /**
     * Human-readable label for logging (e.g., 'mj:tenantFilter', 'bcsaas').
     */
    abstract get Label(): string;

    /**
     * Whether this middleware is active. Override to check config, env vars, etc.
     * Disabled middleware classes are never instantiated or activated by serve().
     * Default: true.
     */
    get Enabled(): boolean { return true; }

    // --- Lifecycle ---

    /**
     * Optional async initialization (read config, warm caches, etc.).
     * Called by serve() after instantiation, before middleware/hooks are extracted,
     * so a context stored here is available to every other hook.
     * @param context - The server's route builder. serve() always passes it.
     */
    async Initialize(context?: ServerMiddlewareContext): Promise<void> { /* no-op by default */ }

    // --- Express Middleware ---
    // Each method corresponds to a named slot in the request pipeline.
    // Override to contribute middleware at that stage.
    // Default implementations return empty arrays (no-op).

    /**
     * Express middleware applied BEFORE authentication.
     * Runs after compression but before OAuth/REST/GraphQL routes.
     * Use for: rate limiting, request logging, custom headers.
     */
    GetPreAuthMiddleware(): RequestHandler[] { return []; }

    /**
     * Express middleware that runs AFTER authentication has resolved UserInfo.
     * The authenticated user payload is available at req.userPayload.
     * Use for: tenant context resolution, org membership loading.
     */
    GetPostAuthMiddleware(): RequestHandler[] { return []; }

    /**
     * Express middleware/error handlers applied AFTER all routes.
     * Use for: catch-all error handlers, response logging.
     */
    GetPostRouteMiddleware(): (RequestHandler | ErrorRequestHandler)[] { return []; }

    // --- Express App Configuration ---

    /**
     * Optional escape hatch for advanced Express app configuration.
     * Called once during server setup with the Express app instance.
     * Use for: trust proxy settings, custom CORS, body parser config.
     * Return undefined to skip (default).
     * @param context - The server's route builder. serve() always passes it.
     */
    ConfigureExpressApp?(app: Application, context?: ServerMiddlewareContext): void | Promise<void>;

    // --- Apollo / GraphQL Extensions ---

    /**
     * Additional Apollo Server plugins merged with built-in plugins.
     * Use for: query tracing, caching, custom error formatting.
     */
    GetApolloPlugins(): ApolloServerPlugin[] { return []; }

    /**
     * Schema transformers applied after built-in directive transformers.
     * Use for: custom directives, schema stitching, field-level auth.
     */
    GetSchemaTransformers(): ((schema: GraphQLSchema) => GraphQLSchema)[] { return []; }

    // --- Resolver Discovery ---

    /**
     * Additional TypeGraphQL resolver glob paths to include in the Apollo schema.
     * serve() collects these from all active middleware and adds them to the
     * resolvers array passed to buildSchema().
     *
     * Return absolute glob paths (use `path.join(__dirname, ...)` or equivalent).
     *
     * Use for: Open App resolvers, domain-specific GraphQL queries/mutations
     * that live outside MJServer's built-in resolver set.
     *
     * @example
     * ```typescript
     * GetResolverPaths(): string[] {
     *     return [path.join(__dirname, 'resolvers', '*Resolver.{js,ts}')];
     * }
     * ```
     */
    GetResolverPaths(): string[] { return []; }

    // --- Data Hooks ---
    // Override any of these to intercept data operations.
    // Default implementations are pass-through (no-op).

    /**
     * Hook that runs before a RunView operation. Can modify the RunViewParams
     * (e.g., injecting tenant filters) before execution.
     */
    PreRunView(params: RunViewParams, contextUser: UserInfo | undefined): RunViewParams | Promise<RunViewParams> {
        return params;
    }

    /**
     * Hook that runs after a RunView operation completes. Can modify the result
     * (e.g., filtering or augmenting data) before it is returned to the caller.
     *
     * ⚠️ `results.Results` and its rows may be FROZEN shared cache state (LocalCacheManager
     * freeze-on-write) — writing into a row throws `TypeError`. To modify, build copies and
     * either reassign `results.Results = results.Results.map(r => ({ ...r, ... }))` or return
     * a new result; never mutate rows in place.
     */
    PostRunView(params: RunViewParams, results: RunViewResult, contextUser: UserInfo | undefined): RunViewResult | Promise<RunViewResult> {
        return results;
    }

    /**
     * Hook that runs before a RunQuery / RunQueries / RunQueriesWithCacheCheck operation.
     * Can validate caller/tenant access, strip privileged parameters, or stamp `params.ServerParameters`
     * before cache lookup and SQL execution. Throw to refuse the query.
     */
    PreRunQuery(params: RunQueryParams, contextUser: UserInfo | undefined): RunQueryParams | Promise<RunQueryParams> {
        return params;
    }

    /**
     * Hook that runs after a RunQuery / RunQueries / RunQueriesWithCacheCheck operation completes.
     * Can mask, filter, or audit query results before returning to the caller.
     *
     * ⚠️ On cache hits, `results.Results` and its rows may be FROZEN shared cache state —
     * never mutate rows in place; return a new result or reassign `results.Results` with copies.
     */
    PostRunQuery(params: RunQueryParams, results: RunQueryResult, contextUser: UserInfo | undefined): RunQueryResult | Promise<RunQueryResult> {
        return results;
    }

    /**
     * Hook that runs before a Save operation on a BaseEntity.
     * Return true to allow, false to reject silently, or a string to reject with that error message.
     */
    PreSave(entity: BaseEntity, contextUser: UserInfo | undefined): boolean | string | Promise<boolean | string> {
        return true;
    }
}

/**
 * Registers a {@link BaseServerMiddleware} instance's data hooks into the global MJCore hook store.
 *
 * `PreRunQuery` and `PostRunQuery` are registered ONLY when overridden on the subclass so
 * middlewares relying on the default pass-through never defeat zero-hook fast paths or
 * `RunQueriesWithCacheCheck` `'current'` smart-cache responses.
 */
export function RegisterMiddlewareDataHooks(mw: BaseServerMiddleware): void {
    RegisterDataHook('PreRunView', mw.PreRunView.bind(mw));
    RegisterDataHook('PostRunView', mw.PostRunView.bind(mw));
    if (mw.PreRunQuery !== BaseServerMiddleware.prototype.PreRunQuery) {
        RegisterDataHook('PreRunQuery', mw.PreRunQuery.bind(mw));
    }
    if (mw.PostRunQuery !== BaseServerMiddleware.prototype.PostRunQuery) {
        RegisterDataHook('PostRunQuery', mw.PostRunQuery.bind(mw));
    }
    RegisterDataHook('PreSave', mw.PreSave.bind(mw));
}
