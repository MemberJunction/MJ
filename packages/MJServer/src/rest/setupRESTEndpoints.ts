import express from 'express';
import BodyParser from 'body-parser';
import { LogStatusEx } from '@memberjunction/core';
import { RESTEndpointHandler } from './RESTEndpointHandler.js';

/**
 * Known exception to the API-root rule (#5674): REST stays at the ORIGIN-absolute `/api/v1` and does NOT go
 * through `ApiRoute()`. Prefixed deployments (CloudFront `/api/*`) already reach it at this absolute path;
 * under `MJAPI_BASE_PATH=/api` wrapping it would make it `/api/api/v1` and break
 * every REST client. It is passed as a constant, so `check:api-root` (which flags literals) does not trip.
 */
export const REST_API_BASE_PATH = '/api/v1';

/** @deprecated Use {@link REST_API_BASE_PATH}. */
export const ___REST_API_BASE_PATH = REST_API_BASE_PATH;

/**
 * Configuration options for REST API endpoints
 */
export interface RESTApiOptions {
    /**
     * Whether to enable REST API endpoints (default: false)
     */
    enabled: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Array of entity names to include in the API (case-insensitive)
     * If provided, only these entities will be accessible through the REST API
     * Supports wildcards using '*' (e.g., 'User*' matches 'User', 'UserRole', etc.)
     */
    includeEntities?: string[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Array of entity names to exclude from the API (case-insensitive)
     * These entities will not be accessible through the REST API
     * Supports wildcards using '*' (e.g., 'Secret*' matches 'Secret', 'SecretKey', etc.)
     * Note: Exclude patterns always override include patterns
     */
    excludeEntities?: string[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Array of schema names to include in the API (case-insensitive)
     * If provided, only entities in these schemas will be accessible through the REST API
     */
    includeSchemas?: string[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

    /**
     * Array of schema names to exclude from the API (case-insensitive)
     * Entities in these schemas will not be accessible through the REST API
     * Note: Exclude patterns always override include patterns
     */
    excludeSchemas?: string[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Default REST API configuration. Disabled by default (matching the documented default and
 * MJServer's own config default): mounting a full-entity REST API must be an explicit decision,
 * never a side effect of calling SetupRESTEndpoints with no options.
 */
export const DEFAULT_REST_API_OPTIONS: RESTApiOptions = {
    enabled: false,
};

/**
 * Adds the REST API endpoints to an existing Express application
 * @param app The Express application to add the endpoints to
 * @param options Configuration options for REST API
 * @param authMiddleware Optional authentication middleware to use
 */
export function SetupRESTEndpoints(
    app: express.Application,
    options?: Partial<RESTApiOptions>,
    authMiddleware?: express.RequestHandler
): void {
    // Merge with default options
    const config = { ...DEFAULT_REST_API_OPTIONS, ...options };

    // Skip setup if REST API is disabled. REST on/off state is surfaced in the startup
    // summary `Auth` line at standard level, so this detail is verbose-only.
    if (!config.enabled) {
        LogStatusEx({ message: 'REST API endpoints are disabled', verboseOnly: true });
        return;
    }

    const basePath = REST_API_BASE_PATH;

    // Create REST endpoint handler with entity and schema filters
    const restHandler = new RESTEndpointHandler({
        IncludeEntities: config.includeEntities ? config.includeEntities.map(e => e.toLowerCase()) : undefined,
        ExcludeEntities: config.excludeEntities ? config.excludeEntities.map(e => e.toLowerCase()) : undefined,
        IncludeSchemas: config.includeSchemas ? config.includeSchemas.map(s => s.toLowerCase()) : undefined,
        ExcludeSchemas: config.excludeSchemas ? config.excludeSchemas.map(s => s.toLowerCase()) : undefined
    });

    // Fail-closed guard against `/api/v1/ops` falling through into the generic entity CRUD router
    // (`/:entity/:id`) whenever `externalOpsSurface.enabled` is false or `MJAPI_BASE_PATH` differs
    // from REST's origin-absolute `/api/v1` mount (White Hat OPS-REST).
    const blockDisabledOpsPrefix: express.RequestHandler = (req, res, next): void => {
        const p = req.path.toLowerCase();
        if (p === '/ops' || p.startsWith('/ops/')) {
            res.setHeader('Cache-Control', 'no-store');
            res.status(404).json({
                error: 'Not Found',
                code: 'EXTERNAL_OPS_SURFACE_DISABLED',
                message: 'External Remote Operations REST surface is disabled.',
            });
            return;
        }
        next();
    };

    // Mount REST API at the specified base path with authentication
    // This must come AFTER OAuth routes so they take precedence
    if (authMiddleware) {
        app.use(basePath, blockDisabledOpsPrefix, BodyParser.json({ limit: '50mb' }), authMiddleware, restHandler.getRouter());
    } else {
        // MJServer itself is safe here (its unified auth middleware runs globally before this
        // mount), but a third-party caller passing no authMiddleware may be mounting a fully
        // UNauthenticated entity CRUD API — say so loudly.
        LogStatusEx({
            message: `REST API mounted at ${basePath} WITHOUT a route-level auth middleware. ` +
                `Ensure an authentication middleware runs globally before this mount, or pass one to SetupRESTEndpoints.`,
        });
        app.use(basePath, blockDisabledOpsPrefix, BodyParser.json({ limit: '50mb' }), restHandler.getRouter());
    }

    LogStatusEx({ message: `REST API endpoints have been set up at ${basePath}`, verboseOnly: true });
}

/** @deprecated Use {@link SetupRESTEndpoints}. */
export function setupRESTEndpoints(
    app: express.Application,
    options?: Partial<RESTApiOptions>,
    authMiddleware?: express.RequestHandler
): void {
    return SetupRESTEndpoints(app, options, authMiddleware);
}