/**
 * MJ#4172 — no error response may carry a stack trace, whatever NODE_ENV is.
 *
 * Both libraries decide this from NODE_ENV when left alone: Apollo includes `extensions.stacktrace` unless
 * NODE_ENV is `production` or `test`, and Express's default error handler renders `err.stack` as HTML unless
 * it is `production`. Vitest sets NODE_ENV=test, which hides the Apollo half, so every test here runs with
 * NODE_ENV UNSET — the state of a host that forgot to set it.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import BodyParser from 'body-parser';
import { createServer, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { expressMiddleware } from '@as-integrations/express5';

// buildApolloServer's own imports reach the whole server; keep them out — only the Apollo options matter here.
vi.mock('../config.js', () => ({ enableIntrospection: false, configInfo: {} }));
vi.mock('../auth/impersonationGuard.js', () => ({ CreateImpersonationApolloPlugin: () => ({}) }));
// Capture what the handlers log; everything else in core stays real.
const logged = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock('@memberjunction/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core')>()),
    LogStatus: (message: string) => logged.lines.push(message),
    LogError: (message: string) => logged.lines.push(message),
}));

import buildApolloServer from '../apolloServer/index.js';

// Apollo loads graphql's CommonJS build; an ESM `import` here would hand it a schema from the other copy
// ("Cannot use GraphQLSchema from another module or realm"). Take the schema builder from the same copy.
const { buildSchema } = createRequire(import.meta.url)('graphql') as typeof import('graphql');
import { CreateGraphQLRoute, CreateTerminalJsonErrorHandler } from '../httpErrorResponses.js';

/** A stack frame (`at fn (/abs/path/file.js:12:34)`), a node_modules path, or a pinned `pkg@1.2.3`. */
const INTERNALS = [/stacktrace/i, /node_modules/, /\bat .*:\d+:\d+/, /@\d+\.\d+\.\d+/];

function expectNoInternals(body: string): void {
    for (const pattern of INTERNALS) {
        expect(body, `response leaks ${pattern}`).not.toMatch(pattern);
    }
}

describe('error responses carry no stack trace when NODE_ENV is unset (MJ#4172)', () => {
    const savedNodeEnv = process.env.NODE_ENV;
    let server: Server;
    let base: string;
    let stopApollo: (() => Promise<void>) | undefined;
    const postRouteErrors: string[] = [];

    beforeAll(async () => {
        // Before building anything: Apollo and Express both read NODE_ENV when they are constructed.
        delete process.env.NODE_ENV;

        const app = express();
        server = createServer(app);
        const apollo = buildApolloServer(
            { schema: buildSchema('type Query { ping: String }'), rootValue: { ping: () => 'pong' } },
            { httpServer: server, serverCleanup: { dispose: async () => undefined } }
        );
        await apollo.start();
        stopApollo = () => apollo.stop();

        // Routes MJServer and extensions mount before the GraphQL route, in src/index.ts's order.
        // A non-GraphQL route that parses JSON, as magic-link, REST and the webhooks do.
        app.post('/rest', BodyParser.json(), (_req, res) => {
            res.json({ ok: true });
        });
        app.get('/boom', () => {
            throw new Error('database password is hunter2');
        });
        // An unavailable dependency, and a file `res.sendFile` could not find (send marks it expose: false).
        app.get('/unavailable', () => {
            throw Object.assign(new Error('pool exhausted on db-7'), {
                status: 503,
                headers: { 'Retry-After': '5', 'Set-Cookie': 'upstream-session=abc', 'X-Internal-Host': 'db-7' },
            });
        });
        app.get('/missing-file', () => {
            throw Object.assign(new Error("ENOENT: no such file, stat '/srv/app/bundle.js'"), { status: 404, expose: false });
        });
        mountReviewEdgeCaseRoutes(app);
        // A second GraphQL route with a tiny body limit, to reach 413 without a 50 MB request.
        app.use('/limited', CreateGraphQLRoute(BodyParser.json({ limit: '1kb' }), expressMiddleware(apollo)));
        // The GraphQL chain, on the default root '/' so every path reaches it — minus the cache headers.
        app.use(
            '/',
            CreateGraphQLRoute(
                BodyParser.json({ limit: '50mb' }),
                (req, _res, next) => {
                    if (req.body === undefined) req.body = {};
                    next();
                },
                expressMiddleware(apollo)
            )
        );
        // An extension's post-route error handler: it must still see errors from the routes above.
        app.use((err: Error, req: express.Request, _res: express.Response, next: express.NextFunction) => {
            postRouteErrors.push(`${req.path}: ${err.name}`);
            next(err);
        });
        app.use(CreateTerminalJsonErrorHandler());

        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
        await stopApollo?.();
        if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
        // Assigning undefined would store the string 'undefined'.
        if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = savedNodeEnv;
    });

    const postJson = (path: string, body: string) =>
        fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });

    describe('GraphQL route', () => {
        it('answers an empty JSON body with BAD_REQUEST and no stacktrace', async () => {
            const res = await postJson('/', '{}');
            const body = await res.text();

            expect(res.status).toBe(400);
            expectNoInternals(body);
            expect(JSON.parse(body)).toEqual({
                errors: [{ message: expect.any(String), extensions: { code: 'BAD_REQUEST' } }],
            });
        });

        it('answers a body that is not JSON with a GraphQL-shaped JSON error, not an HTML stack page', async () => {
            postRouteErrors.length = 0;
            const res = await postJson('/', 'this is not json');
            const body = await res.text();

            expect(res.status).toBe(400);
            expect(res.headers.get('content-type')).toContain('application/json');
            expectNoInternals(body);
            expect(JSON.parse(body)).toEqual({
                errors: [{ message: 'Request body could not be parsed.', extensions: { code: 'BAD_REQUEST' } }],
            });
            expect(postRouteErrors, "extensions' post-route handlers still see GraphQL-route errors").toEqual(['/: SyntaxError']);
        });

        it('keeps the status of a body that is too large', async () => {
            const res = await postJson('/limited', JSON.stringify({ query: '{ ping }', pad: 'x'.repeat(2048) }));
            const body = await res.text();

            expect(res.status).toBe(413);
            expectNoInternals(body);
            expect(JSON.parse(body)).toEqual({
                errors: [{ message: 'Request body is too large.', extensions: { code: 'BAD_REQUEST' } }],
            });
        });

        it('still answers a valid query', async () => {
            const res = await postJson('/', JSON.stringify({ query: '{ ping }' }));
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ data: { ping: 'pong' } });
        });

        it('leaves no stacktrace on a validation error inside the request pipeline either', async () => {
            const res = await postJson('/', JSON.stringify({ query: '{ nope }' }));
            const body = await res.text();

            expect(res.status).toBe(400);
            expectNoInternals(body);
            expect(JSON.parse(body).errors).toEqual([expect.objectContaining({ extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } })]);
        });
    });

    describe('every other route (terminal handler)', () => {
        it('answers a body that is not JSON with a JSON error and its 400 status', async () => {
            const res = await postJson('/rest', 'this is not json');
            const body = await res.text();

            expect(res.status).toBe(400);
            expect(res.headers.get('content-type')).toContain('application/json');
            expectNoInternals(body);
            expect(JSON.parse(body)).toEqual({ error: 'Request body could not be parsed.' });
        });

        it('hides the message of an unexpected server error', async () => {
            const res = await fetch(`${base}/boom`);
            const body = await res.text();

            expect(postRouteErrors, 'the post-route handler saw the error first').toContain('/boom: Error');
            expect(res.status).toBe(500);
            expectNoInternals(body);
            expect(body).not.toContain('hunter2');
            expect(JSON.parse(body)).toEqual({ error: 'Internal Server Error' });
        });

        it('keeps the status of a server error but not its message', async () => {
            const res = await fetch(`${base}/unavailable`);
            const body = await res.text();

            expect(res.status).toBe(503);
            expect(res.headers.get('retry-after')).toBe('5');
            expect(res.headers.get('set-cookie'), 'only allowlisted error headers are forwarded').toBeNull();
            expect(res.headers.get('x-internal-host')).toBeNull();
            expect(body).not.toContain('db-7');
            expect(JSON.parse(body)).toEqual({ error: 'Service Unavailable' });
        });

        it('keeps a 404 the caller may not see the reason for, without the reason', async () => {
            const res = await fetch(`${base}/missing-file`);
            const body = await res.text();

            expect(res.status).toBe(404);
            expect(body).not.toContain('/srv/app');
            expect(JSON.parse(body)).toEqual({ error: 'Not Found' });
        });

        it('logs the rejection without the query string or the body', async () => {
            logged.lines.length = 0;
            await postJson('/rest?token=secret-magic-link-token', 'this is not json');

            expect(logged.lines).toEqual(['[HTTP] Rejected POST /rest with 400 (entity.parse.failed)']);
        });

        it('leaves a route that succeeds untouched', async () => {
            const res = await postJson('/rest', '{"a":1}');
            expect(await res.json()).toEqual({ ok: true });
        });
    });

    describe('edge cases from review', () => {
        const get = async (path: string) => {
            const res = await fetch(`${base}${path}`);
            return { res, body: await res.text() };
        };

        it('drops an error header whose value cannot be sent, instead of falling back to the HTML stack page', async () => {
            const { res, body } = await get('/edge/bad-header-value');

            expect(res.status).toBe(503);
            expect(res.headers.get('content-type')).toContain('application/json');
            expect(res.headers.get('retry-after')).toBeNull();
            expectNoInternals(body);
            expect(JSON.parse(body)).toEqual({ error: 'Service Unavailable' });
        });

        it('drops an undefined error header and sends a numeric one as text', async () => {
            expect((await get('/edge/undefined-header')).res.headers.get('retry-after')).toBeNull();
            expect((await get('/edge/numeric-retry-after')).res.headers.get('retry-after')).toBe('120');
        });

        it('answers a bare 500 JSON when building the answer itself throws', async () => {
            const { res, body } = await get('/edge/throwing-getter');

            expect(res.status).toBe(500);
            expect(res.headers.get('content-type')).toContain('application/json');
            expectNoInternals(body);
            expect(JSON.parse(body)).toEqual({ error: 'Internal Server Error' });
        });

        it('never forwards a body-parser verify() failure message', async () => {
            const res = await postJson('/edge/verify', '{}');
            const body = await res.text();

            expect(res.status).toBe(403);
            expect(body).not.toContain('/etc/secrets');
            expect(JSON.parse(body)).toEqual({ error: 'Forbidden' });
        });

        it('never forwards a decompression error or an echoed charset', async () => {
            const gzip = await fetch(`${base}/edge/json`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
                body: 'not gzip at all',
            });
            expect(gzip.status).toBe(400);
            expect(await gzip.json()).toEqual({ error: 'Bad Request' });

            const charset = await fetch(`${base}/edge/json`, {
                method: 'POST',
                headers: { 'content-type': 'application/json; charset=klingon' },
                body: '{}',
            });
            expect(charset.status).toBe(415);
            expect(await charset.json()).toEqual({ error: 'Unsupported charset.' });
        });

        it('gives a form route a message that does not say JSON', async () => {
            const res = await fetch(`${base}/edge/form`, {
                method: 'POST',
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
                body: 'a=1&b=2&c=3',
            });
            expect(res.status).toBe(413);
            expect(await res.json()).toEqual({ error: 'Too many parameters.' });
        });

        it('never forwards even an exposed 4xx message', async () => {
            const { res, body } = await get('/edge/exposed-message');
            expect(res.status).toBe(400);
            expect(JSON.parse(body)).toEqual({ error: 'Bad Request' });
        });

        it('takes statusCode when status is not an HTTP error status', async () => {
            const { res, body } = await get('/edge/status-string');
            expect(res.status).toBe(503);
            expect(JSON.parse(body)).toEqual({ error: 'Service Unavailable' });
        });

        it('ignores a type that names an Object.prototype member, and an empty message', async () => {
            expect(JSON.parse((await get('/edge/proto-type')).body)).toEqual({ error: 'Bad Request' });
            expect(JSON.parse((await get('/edge/empty-message')).body)).toEqual({ error: 'Bad Request' });
        });

        it('answers a thrown non-Error with a 500', async () => {
            const { res, body } = await get('/edge/raw-string');
            expect(res.status).toBe(500);
            expect(JSON.parse(body)).toEqual({ error: 'Internal Server Error' });
        });

        it('clears content headers a failed route left behind, so the JSON can be read', async () => {
            const { res, body } = await get('/edge/stale-headers');

            expect(res.status).toBe(500);
            expect(res.headers.get('content-encoding')).toBeNull();
            expect(res.headers.get('content-range')).toBeNull();
            expect(res.headers.get('content-language')).toBeNull();
            expect(JSON.parse(body)).toEqual({ error: 'Internal Server Error' });
        });

        it('leaves a response that already started to Express, which closes the connection', async () => {
            await expect(get('/edge/headers-sent')).rejects.toThrow();
        });

        it('still serves a gzip body that is valid', async () => {
            const res = await fetch(`${base}/edge/json`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
                body: gzipSync('{"a":1}'),
            });
            expect(await res.json()).toEqual({ ok: true });
        });
    });
});

/** Routes that fail in the ways a review found the terminal handler mishandled. */
function mountReviewEdgeCaseRoutes(app: express.Express): void {
    const failWith = (fields: Record<string, unknown>, message = 'internal detail /srv/secret') => () => {
        throw Object.assign(new Error(message), fields);
    };
    app.get('/edge/bad-header-value', failWith({ status: 503, headers: { 'Retry-After': 'x\r\ny' } }));
    app.get('/edge/undefined-header', failWith({ status: 503, headers: { 'Retry-After': undefined } }));
    app.get('/edge/numeric-retry-after', failWith({ status: 503, headers: { 'Retry-After': 120 } }));
    app.get('/edge/throwing-getter', () => {
        const err = new Error('x');
        Object.defineProperty(err, 'status', { get: () => { throw new Error('getter blew up at /srv/app/x.js:1:1'); } });
        throw err;
    });
    app.post('/edge/verify', BodyParser.json({ verify: () => { throw new Error("ENOENT: open '/etc/secrets/hmac.key'"); } }), (_req, res) => {
        res.json({ ok: true });
    });
    app.post('/edge/json', BodyParser.json(), (_req, res) => {
        res.json({ ok: true });
    });
    app.post('/edge/form', BodyParser.urlencoded({ extended: false, parameterLimit: 1 }), (_req, res) => {
        res.json({ ok: true });
    });
    app.get('/edge/exposed-message', failWith({ status: 400, expose: true }, 'lookup failed in tenant_42'));
    app.get('/edge/status-string', failWith({ status: 'error', statusCode: 503 }));
    app.get('/edge/proto-type', failWith({ status: 400, expose: true, type: 'toString' }));
    app.get('/edge/empty-message', failWith({ status: 400, expose: true }, ''));
    app.get('/edge/raw-string', () => {
        throw 'raw string from /srv/app';
    });
    app.get('/edge/stale-headers', (_req, res, next) => {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Range', 'bytes 0-1/2');
        res.setHeader('Content-Language', 'fr');
        next(new Error('stream failed'));
    });
    app.get('/edge/headers-sent', (_req, res, next) => {
        res.write('partial');
        next(new Error('failed mid-stream'));
    });
}
