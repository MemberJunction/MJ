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
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { expressMiddleware } from '@as-integrations/express5';

// buildApolloServer's own imports reach the whole server; keep them out — only the Apollo options matter here.
vi.mock('../config.js', () => ({ enableIntrospection: false }));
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
        process.env.NODE_ENV = savedNodeEnv;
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
                errors: [{ message: 'Request body is not valid JSON.', extensions: { code: 'BAD_REQUEST' } }],
            });
            expect(postRouteErrors, "extensions' post-route handlers still see GraphQL-route errors").toEqual(['/: SyntaxError']);
        });

        it('keeps the status of a body that is too large', async () => {
            const res = await fetch(`${base}/`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ query: '{ ping }', pad: 'x'.repeat(51 * 1024 * 1024) }),
            });
            const body = await res.text();

            expect(res.status).toBe(413);
            expectNoInternals(body);
            expect(JSON.parse(body).errors[0].extensions.code).toBe('BAD_REQUEST');
        });

        it('still answers a valid query', async () => {
            const res = await postJson('/', JSON.stringify({ query: '{ ping }' }));
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ data: { ping: 'pong' } });
        });

        it('leaves no stacktrace on a validation error inside the request pipeline either', async () => {
            const res = await postJson('/', JSON.stringify({ query: '{ nope }' }));
            expectNoInternals(await res.text());
        });
    });

    describe('every other route (terminal handler)', () => {
        it('answers a body that is not JSON with a JSON error and its 400 status', async () => {
            const res = await postJson('/rest', 'this is not json');
            const body = await res.text();

            expect(res.status).toBe(400);
            expect(res.headers.get('content-type')).toContain('application/json');
            expectNoInternals(body);
            expect(JSON.parse(body)).toEqual({ error: 'Request body is not valid JSON.' });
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
});
