import express from 'express';
import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CreateGraphQLRoute } from '../httpErrorResponses.js';

const mockConfig = vi.hoisted(() => ({
    configInfo: {
        apiBasePath: '/',
        graphqlRootPath: '/',
        publicUrl: '',
        externalOpsSurface: { enabled: false as boolean, restPath: '/api/v1/ops', graphqlPath: '/graphql/ops' },
    } as Record<string, unknown>,
}));

vi.mock('../config.js', () => mockConfig);

import {
    CreateDisabledExternalOpsHandler,
    IsAllowedPrimaryGraphQLSubpath,
    MountExternalOpsRESTRoute,
} from '../coreRoutes.js';
import { SetupRESTEndpoints } from '../rest/setupRESTEndpoints.js';

async function request(
    app: express.Application,
    method: 'GET' | 'POST',
    path: string,
    headers?: Record<string, string>,
    body?: string
): Promise<{ status: number; body: Record<string, unknown> }> {
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise<void>(resolve => server.once('listening', () => resolve()));
        const { port } = server.address() as AddressInfo;
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
            method,
            headers: { 'content-type': 'application/json', ...(headers ?? {}) },
            body: method === 'POST' ? body ?? '{}' : undefined,
        });
        const text = await res.text();
        let parsed: Record<string, unknown> = {};
        try {
            parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
            parsed = { raw: text };
        }
        return { status: res.status, body: parsed };
    } finally {
        server.close();
    }
}

describe('White Hat OPS-GQL-ISOLATION-01 & OPS-REST fail-closed routing', () => {
    const log = { LogIf: () => undefined };

    beforeEach(() => {
        mockConfig.configInfo.apiBasePath = '/';
        mockConfig.configInfo.graphqlRootPath = '/';
        mockConfig.configInfo.externalOpsSurface = {
            enabled: false,
            restPath: '/api/v1/ops',
            graphqlPath: '/graphql/ops',
        };
    });

    it('OPS-GQL-ISOLATION-01: returns 404 for POST /graphql/ops and /graphql/ops/* when disabled instead of falling through to primary GraphQL', async () => {
        const app = express();
        let primaryGraphqlCalled = false;

        app.use('/graphql/ops', CreateDisabledExternalOpsHandler('GraphQL'));
        app.use(
            '/',
            CreateGraphQLRoute(
                (req, _res, next) => {
                    if (!IsAllowedPrimaryGraphQLSubpath(req.path, '/')) {
                        next('router');
                        return;
                    }
                    next();
                },
                (_req, res) => {
                    primaryGraphqlCalled = true;
                    res.status(200).json({ data: { leaked: true } });
                }
            )
        );

        const opsRes = await request(app, 'POST', '/graphql/ops', undefined, '{"query":"{ __typename }"}');
        expect(opsRes.status).toBe(404);
        expect(opsRes.body.code).toBe('EXTERNAL_OPS_SURFACE_DISABLED');
        expect(primaryGraphqlCalled).toBe(false);

        const nestedRes = await request(app, 'POST', '/graphql/ops/extra', undefined, '{"query":"{ __typename }"}');
        expect(nestedRes.status).toBe(404);
        expect(primaryGraphqlCalled).toBe(false);

        // Unexpected subpath under primary GraphQL also never invokes Apollo
        const bogusRes = await request(app, 'POST', '/graphql/unexpected', undefined, '{"query":"{ __typename }"}');
        expect(bogusRes.status).toBe(404);
        expect(primaryGraphqlCalled).toBe(false);

        // Exact primary GraphQL path and `/graphql` alias (when mounted at `/`) both succeed
        const rootRes = await request(app, 'POST', '/', undefined, '{"query":"{ __typename }"}');
        expect(rootRes.status).toBe(200);
        expect(primaryGraphqlCalled).toBe(true);

        primaryGraphqlCalled = false;
        const graphqlAliasRes = await request(app, 'POST', '/graphql', undefined, '{"query":"{ __typename }"}');
        expect(graphqlAliasRes.status).toBe(200);
        expect(primaryGraphqlCalled).toBe(true);

        // When graphqlRootPath is already `/graphql`, nested `/graphql/graphql` is refused
        expect(IsAllowedPrimaryGraphQLSubpath('/', '/graphql')).toBe(true);
        expect(IsAllowedPrimaryGraphQLSubpath('/graphql', '/graphql')).toBe(false);
        expect(IsAllowedPrimaryGraphQLSubpath('/ops', '/graphql')).toBe(false);
    });

    it('OPS-REST: returns 404 for GET and cross-origin POST /api/v1/ops/:opName when disabled instead of falling through to /api/v1/:entity/:id', async () => {
        const app = express();
        const mounted = MountExternalOpsRESTRoute(app, [], log);
        expect(mounted).toBeUndefined();
        SetupRESTEndpoints(app, { enabled: true });

        const getRes = await request(app, 'GET', '/api/v1/ops/MJ.SaveEntityGraph');
        expect(getRes.status).toBe(404);
        expect(getRes.body.code).toBe('EXTERNAL_OPS_SURFACE_DISABLED');

        const postRes = await request(
            app,
            'POST',
            '/api/v1/ops/MJ.SaveEntityGraph',
            { Origin: 'https://untrusted-origin.example' },
            '{}'
        );
        expect(postRes.status).toBe(404);
        expect(postRes.body.code).toBe('EXTERNAL_OPS_SURFACE_DISABLED');
    });

    it('OPS-REST: still blocks /api/v1/ops/:opName inside SetupRESTEndpoints even if MountExternalOpsRESTRoute was mounted under /api prefix', async () => {
        mockConfig.configInfo.apiBasePath = '/api';
        const app = express();
        MountExternalOpsRESTRoute(app, [], log);
        SetupRESTEndpoints(app, { enabled: true });

        const directRes = await request(app, 'GET', '/api/v1/ops/MJ.SaveEntityGraph');
        expect(directRes.status).toBe(404);
        expect(directRes.body.code).toBe('EXTERNAL_OPS_SURFACE_DISABLED');

        const prefixedRes = await request(app, 'POST', '/api/api/v1/ops/MJ.SaveEntityGraph');
        expect(prefixedRes.status).toBe(404);
        expect(prefixedRes.body.code).toBe('EXTERNAL_OPS_SURFACE_DISABLED');
    });
});
