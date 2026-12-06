/**
 * The JSON error responses MJServer sends when a request fails before (or outside) a route's own error
 * handling — a body parser rejecting the body, a router throwing. They exist so that no response ever
 * carries a stack trace, filesystem path or dependency version (MJ#4172).
 *
 * Without them those errors fall through to Express's default handler (`finalhandler`), which renders
 * `err.stack` as an HTML page whenever NODE_ENV is not exactly `production`. A host that boots with NODE_ENV
 * unset then serves its internals to any caller, while looking healthy. These handlers make the safe answer
 * the only answer, independent of NODE_ENV.
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler, type Response, type NextFunction } from 'express';
import { LogError, LogStatus } from '@memberjunction/core';

/** What a caller may be told about a failed request. Never includes the error's stack or internal message. */
interface ClientSafeError {
    Status: number;
    Message: string;
    /** Response headers the error asks for (e.g. `Allow` on a 405), as `finalhandler` would send them. */
    Headers: Record<string, string>;
}

/** Shape of the errors `body-parser` and `http-errors` throw; any other thrown value has none of these. */
interface HttpErrorFields {
    status?: number;
    statusCode?: number;
    expose?: boolean;
    type?: string;
    headers?: Record<string, string>;
}

const INTERNAL_ERROR_MESSAGE = 'Internal server error';

/**
 * body-parser's own messages for a parse failure quote the caller's body back
 * (`Unexpected token 't', "this is not json" is not valid JSON`); a fixed message is clearer and reflects nothing.
 */
const MESSAGE_BY_BODY_PARSER_TYPE: Record<string, string> = {
    'entity.parse.failed': 'Request body is not valid JSON.',
};

/**
 * Decides what a caller is told. A 4xx error that `http-errors` marks `expose` (the caller's own mistake:
 * malformed body, body too large, unsupported charset) keeps its status and message. Everything else is a
 * 500 with a fixed message, because its message is the server's business, not the caller's.
 */
function toClientSafeError(err: unknown): ClientSafeError {
    const fields: HttpErrorFields = typeof err === 'object' && err !== null ? (err as HttpErrorFields) : {};
    const status = fields.status ?? fields.statusCode;
    const isClientError = typeof status === 'number' && status >= 400 && status < 500 && fields.expose === true;
    if (!isClientError) {
        return { Status: 500, Message: INTERNAL_ERROR_MESSAGE, Headers: {} };
    }
    const message = (fields.type && MESSAGE_BY_BODY_PARSER_TYPE[fields.type]) ?? (err instanceof Error ? err.message : 'Bad request');
    return { Status: status, Message: message, Headers: fields.headers ?? {} };
}

/**
 * Logs the full error server-side, so hiding it from the caller never hides it from the operator. A client
 * error is the caller's mistake, so it logs one status line; a server error logs the error itself, stack included.
 */
function logRequestError(err: unknown, req: Request, safe: ClientSafeError): void {
    const where = `${req.method} ${req.originalUrl}`;
    if (safe.Status >= 500) {
        LogError(`[HTTP] Unhandled error on ${where}`, null, err);
    } else {
        LogStatus(`[HTTP] Rejected ${where} with ${safe.Status}: ${err instanceof Error ? err.message : String(err)}`);
    }
}

/**
 * Builds an Express error handler that answers with `body(safeError)` as JSON. When the response has already
 * started, it can no longer be replaced, so the error goes on to Express, which closes the connection.
 */
function createJsonErrorHandler(buildBody: (safe: ClientSafeError) => object): ErrorRequestHandler {
    return (err: unknown, req: Request, res: Response, next: NextFunction): void => {
        if (res.headersSent) {
            next(err);
            return;
        }
        const safe = toClientSafeError(err);
        logRequestError(err, req, safe);
        res.set(safe.Headers).status(safe.Status).json(buildBody(safe));
    };
}

/**
 * Answers in the shape Apollo uses for its own bad requests, so a client sees one error format whichever
 * layer rejected the request.
 */
const graphQLRequestErrorHandler = createJsonErrorHandler((safe) => ({
    errors: [{ message: safe.Message, extensions: { code: safe.Status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BAD_REQUEST' } }],
}));

/**
 * Builds the GraphQL route: `handlers` in order (CORS, body parser, Apollo's `expressMiddleware`, ...)
 * followed by an error handler that answers a failure inside them — a body the JSON parser rejects never
 * reaches Apollo — in Apollo's error shape, with no stack.
 *
 * A Router, not a list passed to `app.use`: the GraphQL root is usually `/`, and an error handler mounted on
 * `/` would also catch errors from every route mounted before it, answering them in GraphQL's shape and
 * hiding them from extensions' post-route error handlers. Express skips a Router for an error raised outside
 * it, so this handler only ever sees the GraphQL chain's own errors.
 */
export function CreateGraphQLRoute(...handlers: RequestHandler[]): Router {
    const route = Router();
    route.use(...handlers, graphQLRequestErrorHandler);
    return route;
}

/**
 * The app's last error handler, mounted after every MJServer route and every extension's post-route
 * middleware (which keep the first chance to answer). Answers `{ error }`, the shape MJServer's REST and auth
 * routes already use.
 */
export function CreateTerminalJsonErrorHandler(): ErrorRequestHandler {
    return createJsonErrorHandler((safe) => ({ error: safe.Message }));
}
