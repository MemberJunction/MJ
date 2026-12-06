/**
 * The JSON error responses MJServer sends when a request fails before (or outside) a route's own error
 * handling — a body parser rejecting the body, a router throwing. They exist so that no response ever
 * carries a stack trace, filesystem path or dependency version (MJ#4172).
 *
 * Without them those errors fall through to Express's default handler (`finalhandler`), which renders
 * `err.stack` as an HTML page whenever NODE_ENV is not exactly `production`. A host that boots with NODE_ENV
 * unset then serves its internals to any caller, while looking healthy. These handlers make the safe answer
 * the only answer, independent of NODE_ENV.
 *
 * Two pieces, used together:
 * - {@link CreateGraphQLRoute} wraps the GraphQL chain and marks its errors as GraphQL ones.
 * - {@link CreateTerminalJsonErrorHandler} is the app's last error handler and renders every error, in the
 *   GraphQL shape when marked. Rendering last is what lets extensions' post-route error handlers (error
 *   reporting, response logging) see every error first, the GraphQL route's included.
 */
import { STATUS_CODES } from 'node:http';
import { Router, type ErrorRequestHandler, type Request, type RequestHandler, type Response, type NextFunction } from 'express';
import { LogError, LogStatus } from '@memberjunction/core';

/** What a caller may be told about a failed request. Never includes the error's stack or internal message. */
interface ClientSafeError {
    Status: number;
    Message: string;
    /** The caller's own mistake (an `expose`d 4xx): expected traffic, logged as one status line. */
    IsCallerMistake: boolean;
    /** Response headers the error asks for (`Allow` on a 405, `Retry-After` on a 503), from an allowlist. */
    Headers: Record<string, string>;
}

/** Shape of the errors `body-parser`, `send` and `http-errors` throw; any other thrown value has none of these. */
interface HttpErrorFields {
    status?: number;
    statusCode?: number;
    expose?: boolean;
    type?: string;
    headers?: Record<string, string>;
}

/**
 * The only error headers forwarded to the caller, compared case-insensitively. An error can carry an upstream
 * response's headers (undici's `ResponseStatusCodeError` does), and copying those would reflect `Set-Cookie` or
 * internal headers; these two are the ones an HTTP error legitimately asks for (405 and 429/503).
 */
const FORWARDED_ERROR_HEADERS = new Set(['allow', 'retry-after']);

/** `res.locals` key set by the GraphQL route on its own errors, read by the terminal handler. */
const GRAPHQL_ERROR_LOCALS_KEY = 'mjRenderErrorAsGraphQL';

/**
 * body-parser's own messages for a parse failure quote the caller's body back
 * (`Unexpected token 't', "this is not json" is not valid JSON`); a fixed message is clearer and reflects nothing.
 */
const MESSAGE_BY_BODY_PARSER_TYPE: Record<string, string> = {
    'entity.parse.failed': 'Request body is not valid JSON.',
};

/** The error's headers that may reach the caller, from {@link FORWARDED_ERROR_HEADERS} only. */
function forwardedErrorHeaders(headers: Record<string, string> | undefined): Record<string, string> {
    return Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => FORWARDED_ERROR_HEADERS.has(name.toLowerCase())));
}

function httpErrorFields(err: unknown): HttpErrorFields {
    return typeof err === 'object' && err !== null ? (err as HttpErrorFields) : {};
}

/** True for an HTTP error status, the only range `finalhandler` takes from an error too. */
function isErrorStatus(status: number | undefined): status is number {
    return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599;
}

/**
 * Decides what a caller is told. The error's own HTTP status is kept, as `finalhandler` keeps it; an error
 * without one is a 500. Only a 4xx that `http-errors` marks `expose` (the caller's own mistake: malformed
 * body, body too large, unsupported charset) keeps its message. Every other error gets its status's standard
 * text, because its message is the server's business, not the caller's.
 */
function toClientSafeError(err: unknown): ClientSafeError {
    const fields = httpErrorFields(err);
    const rawStatus = fields.status ?? fields.statusCode;
    const status = isErrorStatus(rawStatus) ? rawStatus : 500;
    const isCallerMistake = status < 500 && fields.expose === true;
    const message = isCallerMistake
        ? (fields.type && MESSAGE_BY_BODY_PARSER_TYPE[fields.type]) ?? (err instanceof Error ? err.message : STATUS_CODES[status] ?? 'Bad Request')
        : STATUS_CODES[status] ?? 'Internal Server Error';
    const headers = isErrorStatus(rawStatus) ? forwardedErrorHeaders(fields.headers) : {};
    return { Status: status, Message: message, IsCallerMistake: isCallerMistake, Headers: headers };
}

/**
 * Logs the error server-side, so hiding it from the caller never hides it from the operator. A caller's
 * mistake logs one status line; anything else logs the error itself, stack included.
 *
 * Never logs the query string (it can carry a token, e.g. a magic-link `?token=`) or a caller mistake's
 * message (body-parser's quotes the caller's body back). The path, status and error type say what happened.
 */
function logRequestError(err: unknown, req: Request, safe: ClientSafeError): void {
    const where = `${req.method} ${req.baseUrl}${req.path}`;
    if (safe.IsCallerMistake) {
        const kind = httpErrorFields(err).type ?? (err instanceof Error ? err.name : typeof err);
        LogStatus(`[HTTP] Rejected ${where} with ${safe.Status} (${kind})`);
    } else {
        LogError(`[HTTP] Error on ${where}, answered ${safe.Status}`, null, err);
    }
}

/**
 * Builds the GraphQL route: `handlers` in order (CORS, body parser, Apollo's `expressMiddleware`, ...),
 * followed by a handler that marks a failure inside them — a body the JSON parser rejects never reaches
 * Apollo — so {@link CreateTerminalJsonErrorHandler} answers it in Apollo's error shape. The error itself goes
 * on, so post-route error handlers still see it. Mount the terminal handler too, or nothing renders it.
 *
 * A Router, not a list passed to `app.use`: the GraphQL root is usually `/`, and an error handler mounted on
 * `/` would also see errors from every route mounted before it and mark them as GraphQL ones. Express skips
 * a Router for an error raised outside it, so only the GraphQL chain's own errors are marked.
 */
export function CreateGraphQLRoute(...handlers: RequestHandler[]): Router {
    const route = Router();
    const markAsGraphQLError: ErrorRequestHandler = (err: unknown, _req: Request, res: Response, next: NextFunction): void => {
        res.locals[GRAPHQL_ERROR_LOCALS_KEY] = true;
        next(err);
    };
    route.use(...handlers, markAsGraphQLError);
    return route;
}

/**
 * The app's last error handler, mounted after every MJServer route and every extension's post-route
 * middleware. Answers any error nothing else answered as JSON with no stack: in Apollo's error shape for the
 * GraphQL route (so a client sees one error format whichever layer rejected its request), and `{ error }`,
 * the shape MJServer's REST and auth routes already use, everywhere else.
 *
 * When the response has already started it can no longer be replaced, so the error goes on to Express, which
 * closes the connection.
 */
export function CreateTerminalJsonErrorHandler(): ErrorRequestHandler {
    return (err: unknown, req: Request, res: Response, next: NextFunction): void => {
        if (res.headersSent) {
            next(err);
            return;
        }
        const safe = toClientSafeError(err);
        logRequestError(err, req, safe);
        const body = res.locals[GRAPHQL_ERROR_LOCALS_KEY] === true
            ? { errors: [{ message: safe.Message, extensions: { code: safe.Status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BAD_REQUEST' } }] }
            : { error: safe.Message };
        res.set(safe.Headers).status(safe.Status).json(body);
    };
}
