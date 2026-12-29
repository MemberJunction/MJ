import { UserInfo } from '@memberjunction/core';
import express from 'express';
import { createServer } from 'node:http';
import { duplexPair } from 'node:stream';
import { ApiRootPath, ApiRoute } from '../../apiRoot.js';
import { configInfo } from '../../config.js';
import { PagesEdgeRouter, PAGES_MOUNT_PATH } from '../../pages/PagesEdgeRouter.js';
import { PublicEdgeGuard } from '../../publicEdge/PublicEdgeGuard.js';
import { InMemoryPublicRateLimiter } from '../../publicEdge/InMemoryPublicRateLimiter.js';
import { Fixture, NOW } from '../artifactHosting/fixture.js';

/** Real Node HTTP parser and Express routing over a local pair of streams, with no TCP listener. */
export function DeliveryFixture(useConfiguredPrincipal = false) {
    const world = Fixture();
    const contextUser = new UserInfo(world.provider, { ID: '90000000-1111-4111-8111-111111111111', Type: 'User', IsActive: true, Name: 'Pages' });
    world.provider.Options.HideRows = (entity, user) => entity === 'MJ: Artifact Renditions' && user === contextUser;
    const router = new PagesEdgeRouter({
        CreateRequestContext: useConfiguredPrincipal ? undefined : async () => ({ Provider: world.provider, ContextUser: contextUser }),
        ApiBasePath: ApiRootPath(),
        PublicPagesBaseURL: ApiRoute(PAGES_MOUNT_PATH, { absolute: true }),
        ExplorerBaseUrl: configInfo.magicLink?.explorerUrl,
        Guard: new PublicEdgeGuard({ RateLimiter: new InMemoryPublicRateLimiter() }),
        BrandResolver: { Resolve: async () => null }, Now: () => NOW
    });
    const http = InMemoryRequests(express().use(ApiRoute(PAGES_MOUNT_PATH), router.CreateRouter()), () => router.WhenIdle());
    return { ...world, ...http, contextUser };
}

export function InMemoryRequests(app: express.Express, idle?: () => Promise<void>) {
    const server = createServer(app);
    const open = (url = ApiRoute(PAGES_MOUNT_PATH + '/report'), headers: Record<string, string> = {}) => {
        const [client, local] = duplexPair();
        Object.assign(local, { remoteAddress: '127.0.0.1', setTimeout: () => local, setNoDelay: () => local });
        server.emit('connection', local);
        const lines = Object.entries(headers).map(([key, value]) => key + ': ' + value);
        client.write(['GET ' + url + ' HTTP/1.1', 'Host: pages.example.org', 'Connection: close', ...lines, '', ''].join('\r\n'));
        return client;
    };
    const get = async (url = ApiRoute(PAGES_MOUNT_PATH + '/report'), headers: Record<string, string> = {}) => {
        const client = open(url, headers);
        let text = '';
        for await (const chunk of client) text += String(chunk);
        await idle?.();
        const [head, ...body] = text.split('\r\n\r\n');
        const [status, ...pairs] = head.split('\r\n');
        const out = new Headers();
        for (const pair of pairs) out.append(pair.slice(0, pair.indexOf(':')), pair.slice(pair.indexOf(':') + 1).trim());
        return { Status: Number(status.split(' ')[1]), Headers: out, Body: body.join('\r\n\r\n') };
    };
    return { get, open };
}
