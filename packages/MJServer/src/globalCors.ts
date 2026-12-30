import cors from 'cors';
import type { Request, RequestHandler, Response } from 'express';
import { IsPathUnderServerExtensionRoot, SkipForServerExtensionRoots } from '@memberjunction/server-extensions-core';
import type { CorsConfig } from './config.js';
import {
    BUNDLED_DESKTOP_SHELL_ORIGIN,
    IsLocalDevDesktopCorsOriginAllowed,
} from './auth/desktopShellDevOrigin.js';

/** Response headers exposed to browsers on GraphQL and global CORS responses. */
export const GRAPHQL_CORS_EXPOSED_HEADERS: readonly string[] = [
    'X-MJ-Cache-Seq',
    'X-MJ-Server-ID',
    'X-MJ-Trace-ID',
    'X-MJ-Diagnostic-Trigger',
    'Server-Timing',
    'ETag',
];

/**
 * Express middleware that merges `headers` into `Access-Control-Expose-Headers` WITHOUT
 * altering `Access-Control-Allow-Origin` or `Access-Control-Allow-Credentials`.
 * Used on `graphqlRootPath` instead of bare `cors({ exposedHeaders })`, which previously
 * overwrote `ACAO` with `*` and broke credentialed CORS for allowed origins (SEC-29).
 */
export function CreateExposeHeadersMiddleware(headers: readonly string[]): RequestHandler {
    return (_req, res, next) => {
        const existing = res.getHeader('Access-Control-Expose-Headers');
        const currentRaw = Array.isArray(existing) ? existing.join(',') : existing === undefined ? '' : String(existing);
        const parts = currentRaw.split(',').map((p) => p.trim()).filter((p) => p.length > 0);
        const seen = new Set(parts.map((p) => p.toLowerCase()));
        for (const h of headers) {
            if (!seen.has(h.toLowerCase())) {
                parts.push(h);
                seen.add(h.toLowerCase());
            }
        }
        if (parts.length > 0) {
            res.setHeader('Access-Control-Expose-Headers', parts.join(', '));
        }
        next();
    };
}

/**
 * The `cors` section of the MJServer config that the global CORS middleware reads: `allowedOrigins`
 * (`['*']` by default — every origin, without credentials), `allowCredentials` (ignored, always
 * false, under the wildcard) and `maxAge` (preflight cache lifetime in seconds, 86400 by default).
 * Partial, because tests and hosts may pass only the keys they care about.
 */
export type GlobalCorsSettings = Partial<CorsConfig>;

/**
 * Resolves whether local dev auth is enabled. The default reads only `MJ_DEV_AUTH_ENABLED`
 * (`true` or `1`). The server entry passes `IsLocalDevAuthEnabled` so `mj.config.cjs`
 * `devAuth.enabled` is honored without this module importing server config.
 */
export type LocalDevAuthEnabledResolver = (env: NodeJS.ProcessEnv) => boolean;

function defaultLocalDevAuthEnabled(env: NodeJS.ProcessEnv): boolean {
    const rawEnv = env.MJ_DEV_AUTH_ENABLED?.trim().toLowerCase();
    return rawEnv === 'true' || rawEnv === '1';
}

function isDesktopShellDevCorsOrigin(origin: string | undefined, isLocalDevAuthEnabled: LocalDevAuthEnabledResolver): boolean {
    return IsLocalDevDesktopCorsOriginAllowed(origin, process.env, isLocalDevAuthEnabled(process.env));
}

function readHeaderToken(value: number | string | readonly string[] | undefined): string | undefined {
    if (typeof value === 'string') {
        return value;
    }
    if (Array.isArray(value)) {
        const first = value[0];
        return typeof first === 'string' ? first : undefined;
    }
    return undefined;
}

function appendVaryOrigin(res: Response): void {
    const current = res.getHeader('Vary');
    const raw = Array.isArray(current) ? current.join(',') : current === undefined ? '' : String(current);
    const parts = raw.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
    if (parts.some((part) => part.toLowerCase() === 'origin')) {
        return;
    }
    parts.push('Origin');
    res.setHeader('Vary', parts.join(', '));
}

/**
 * Rewrites a wildcard or already-exact desktop ACAO into the exact bundled origin and turns
 * credentials on. Never sets credentials while ACAO is still `*`, and never touches any other
 * origin. Route-level `cors()` mounts (`/auth`, GraphQL) overwrite ACAO to `*` after the global
 * middleware; this runs at `writeHead` / `end`, so the final headers are what get upgraded.
 */
function upgradeDesktopShellCorsHeaders(res: Response): void {
    if (res.headersSent) {
        return;
    }
    const allowOrigin = readHeaderToken(res.getHeader('Access-Control-Allow-Origin'));
    if (allowOrigin !== '*' && allowOrigin !== BUNDLED_DESKTOP_SHELL_ORIGIN) {
        return;
    }
    res.setHeader('Access-Control-Allow-Origin', BUNDLED_DESKTOP_SHELL_ORIGIN);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    appendVaryOrigin(res);
}

function armDesktopShellCredentialUpgrade(res: Response): void {
    const originalEnd = res.end;
    const originalWriteHead = res.writeHead;
    res.writeHead = function (...args: Parameters<typeof originalWriteHead>): ReturnType<typeof originalWriteHead> {
        upgradeDesktopShellCorsHeaders(res);
        return Reflect.apply(originalWriteHead, this, args) as ReturnType<typeof originalWriteHead>;
    } as typeof res.writeHead;
    res.end = function (...args: Parameters<typeof originalEnd>): ReturnType<typeof originalEnd> {
        upgradeDesktopShellCorsHeaders(res);
        return Reflect.apply(originalEnd, this, args) as ReturnType<typeof originalEnd>;
    } as typeof res.end;
}

/**
 * Builds MJServer's global CORS middleware, mounted before auth so 401 responses carry CORS
 * headers (without them the browser hides the error code and the client never refreshes its token).
 *
 * `extensionOwnedRoots` are the RootPaths of server extensions that declare `OwnsCORS: true`
 * (see `GetCorsOwningServerExtensionRoots`). The global middleware skips requests under those
 * roots entirely, so it neither reflects an origin onto the extension's responses nor answers
 * its preflights; the extension's own CORS handling runs instead.
 *
 * When `MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN=true`, `NODE_ENV` is not production, and local dev auth
 * is enabled, the exact origin `app://mj-shell` is allowed with credentials so the bundled
 * Electron shell can call `/auth/dev-login`, `/auth/dev-users`, and GraphQL. Credentials are
 * never paired with `*`.
 */
function extractOriginFromUrl(url: string | undefined): string | undefined {
    if (!url) {
        return undefined;
    }
    try {
        const parsed = new URL(url);
        return parsed.origin !== 'null' ? parsed.origin.toLowerCase() : undefined;
    } catch {
        return undefined;
    }
}

function isRequestSelfOrigin(
    req: Request,
    origin: string | undefined,
    configuredSelfOrigins: ReadonlySet<string>,
): boolean {
    if (!origin) {
        return false;
    }
    const normalizedOrigin = origin.trim().toLowerCase();
    if (configuredSelfOrigins.has(normalizedOrigin)) {
        return true;
    }
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
    if (!hostHeader) {
        return false;
    }
    const protocol = (req.protocol || 'http').toLowerCase();
    return normalizedOrigin === `${protocol}://${hostHeader.toLowerCase()}`;
}

export function CreateGlobalCorsMiddleware(
    settings: GlobalCorsSettings | undefined,
    extensionOwnedRoots: readonly string[] = [],
    additionalSkippedRoots: readonly string[] = [],
    isLocalDevAuthEnabled: LocalDevAuthEnabledResolver = defaultLocalDevAuthEnabled,
    selfOrigins: readonly string[] = [],
): RequestHandler {
    const corsAllowed = settings?.allowedOrigins ?? ['*'];
    const corsWildcard = corsAllowed.includes('*');
    const normalizedSelfOrigins = new Set<string>();
    for (const candidate of selfOrigins) {
        const parsed = extractOriginFromUrl(candidate);
        if (parsed) {
            normalizedSelfOrigins.add(parsed);
        }
    }
    const allowCredentials = corsWildcard ? false : (settings?.allowCredentials ?? true);
    const maxAge = settings?.maxAge ?? 86400;
    const exposedHeaders = [...GRAPHQL_CORS_EXPOSED_HEADERS];
    // SECURITY: never combine credentials with a wildcard/reflect-any-origin policy. When
    // allowedOrigins is ['*'] the origin callback reflects the caller's Origin, and pairing that
    // with Access-Control-Allow-Credentials: true lets any site a signed-in user visits make
    // credentialed cross-origin reads. MJ's primary auth is a Bearer token (not auto-sent
    // cross-origin), so dropping credentials under the wildcard default is safe; deployments that
    // genuinely need credentialed CORS must configure an explicit allowedOrigins list.
    // The bundled desktop shell is the one exception, and only as the exact origin string.
    // Same-origin requests (browsers send `Origin` on same-origin POST form submissions from
    // MJAPI's own hosted pages such as magic-link sign-in, identity verification, and comms
    // preference confirmation) are always permitted even with an explicit allowedOrigins list.
    const globalCors = cors<Request>((req, callback) => {
        const originHeader = req.headers.origin;
        const origin = typeof originHeader === 'string' ? originHeader : undefined;
        if (isDesktopShellDevCorsOrigin(origin, isLocalDevAuthEnabled)) {
            callback(null, {
                origin: BUNDLED_DESKTOP_SHELL_ORIGIN,
                credentials: true,
                maxAge,
                exposedHeaders,
            });
            return;
        }
        if (
            corsWildcard ||
            !origin ||
            corsAllowed.includes(origin) ||
            isRequestSelfOrigin(req, origin, normalizedSelfOrigins)
        ) {
            callback(null, {
                origin: true,
                credentials: allowCredentials,
                maxAge,
                exposedHeaders,
            });
            return;
        }
        callback(new Error(`Origin ${origin} not allowed by CORS`));
    }) as RequestHandler;
    const skippedRoots = additionalSkippedRoots.length > 0
        ? [...extensionOwnedRoots, ...additionalSkippedRoots]
        : extensionOwnedRoots;
    const inner = SkipForServerExtensionRoots(globalCors, skippedRoots);
    const wrapped: RequestHandler = (req, res, next) => {
        const originHeader = req.headers.origin;
        const origin = typeof originHeader === 'string' ? originHeader : undefined;
        if (isDesktopShellDevCorsOrigin(origin, isLocalDevAuthEnabled)) {
            armDesktopShellCredentialUpgrade(res);
        }
        inner(req, res, next);
    };
    return wrapped;
}

/**
 * Terminates a preflight under an extension-owned root that no extension answered.
 *
 * Mount it after every server extension (both phases) and before the core routes. Without it, an
 * unanswered `OPTIONS` request falls through to the next CORS-enabled mount — the GraphQL endpoint
 * at `/` by default, whose `cors()` approves every origin with `Access-Control-Allow-Origin: *` —
 * so an extension that owns its CORS but forgets an `OPTIONS` handler would be opened to every
 * origin rather than closed. The answer is a bare 404 with no CORS headers, which the browser
 * treats as a refused preflight.
 *
 * @param extensionOwnedRoots - RootPaths of extensions that declare `OwnsCORS: true`
 */
export function CreateExtensionOwnedPreflightFallback(extensionOwnedRoots: readonly string[]): RequestHandler {
    return (req, res, next) => {
        if (req.method === 'OPTIONS' && IsPathUnderServerExtensionRoot(req.path, extensionOwnedRoots)) {
            res.status(404).end();
            return;
        }
        next();
    };
}
