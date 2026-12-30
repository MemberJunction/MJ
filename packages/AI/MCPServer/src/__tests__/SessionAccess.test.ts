/**
 * The rules applied to each request on an MCP session: who may use a session, what the session
 * then knows about its caller, and how recent the users and roles behind that answer are.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import type { UserInfo } from '@memberjunction/core';
import type { MCPSessionContext } from '../auth/types.js';
import { AdmitToSession, SendSessionNotFound, UserCacheFreshness } from '../SessionAccess.js';

const ALICE_ID = 'A11CE000-0000-4000-8000-000000000001';
const BOB_ID = 'B0B00000-0000-4000-8000-000000000002';

function user(id: string, roles: string[]): UserInfo {
    return { ID: id, Email: `${id}@test.com`, IsActive: true, UserRoles: roles.map((Role) => ({ Role })) } as unknown as UserInfo;
}

describe('AdmitToSession', () => {
    it("admits the session's own user and switches the session to that user's current record", () => {
        const session: MCPSessionContext = { user: user(ALICE_ID, ['Editor']), authMethod: 'oauth', scopes: ['full_access'] };
        const current = user(ALICE_ID, ['Viewer']);

        const admitted = AdmitToSession(session, { user: current, authMethod: 'oauth', scopes: ['entity:read'] });

        expect(admitted).toBe(true);
        expect(session.user).toBe(current);
        expect(session.scopes).toEqual(['entity:read']);
    });

    it('matches the user regardless of the letter case the database returned the ID in', () => {
        const session: MCPSessionContext = { user: user(ALICE_ID.toUpperCase(), []), authMethod: 'oauth' };

        expect(AdmitToSession(session, { user: user(ALICE_ID.toLowerCase(), []), authMethod: 'oauth' })).toBe(true);
    });

    it('turns away a different user and leaves the session as it was', () => {
        const alice = user(ALICE_ID, ['Editor']);
        const session: MCPSessionContext = { user: alice, authMethod: 'oauth', scopes: ['full_access'] };

        const admitted = AdmitToSession(session, { user: user(BOB_ID, ['Admin']), authMethod: 'oauth', scopes: ['admin'] });

        expect(admitted).toBe(false);
        expect(session.user).toBe(alice);
        expect(session.scopes).toEqual(['full_access']);
    });

    it('drops what the previous credential carried when the same user presents a different kind', () => {
        const alice = user(ALICE_ID, []);
        const session: MCPSessionContext = {
            user: alice, authMethod: 'apiKey', apiKey: 'mj_sk_old', apiKeyId: 'key-1', apiKeyHash: 'hash-1', scopes: ['full_access'],
        };
        const oauth = { issuer: 'urn:mj:mcp-server', subject: 'alice', email: 'alice@test.com', tokenExpiresAt: new Date(0) };

        AdmitToSession(session, { user: alice, authMethod: 'oauth', scopes: ['entity:read'], oauth });

        expect(session).toEqual({
            user: alice, authMethod: 'oauth', scopes: ['entity:read'], oauth,
            apiKey: undefined, apiKeyId: undefined, apiKeyHash: undefined,
        });
    });
});

describe('SendSessionNotFound', () => {
    it('answers 404 with a JSON-RPC error, which tells an MCP client to start a new session', () => {
        const json = vi.fn();
        const status = vi.fn(() => ({ json }));

        SendSessionNotFound({ status } as unknown as Response);

        expect(status).toHaveBeenCalledWith(404);
        expect(json).toHaveBeenCalledWith({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
    });
});

describe('UserCacheFreshness', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    function setup(maxAgeMs: number) {
        const clock = { now: 1_000_000 };
        const refresh = vi.fn(async () => false);
        const freshness = new UserCacheFreshness({ MaxAgeMs: maxAgeMs, Refresh: refresh, Now: () => clock.now });
        return { clock, refresh, freshness };
    }

    it('does not check while the cache is younger than the limit', async () => {
        const { clock, refresh, freshness } = setup(60_000);

        clock.now += 59_999;
        await freshness.EnsureFresh();

        expect(refresh).not.toHaveBeenCalled();
    });

    it('checks once the cache reaches the limit, then not again until it does once more', async () => {
        const { clock, refresh, freshness } = setup(60_000);

        clock.now += 60_000;
        await freshness.EnsureFresh();
        await freshness.EnsureFresh();
        expect(refresh).toHaveBeenCalledTimes(1);

        clock.now += 60_000;
        await freshness.EnsureFresh();
        expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('makes a request wait for the check, so it is never answered from a cache older than the limit', async () => {
        const { clock, refresh, freshness } = setup(60_000);
        let finishCheck: (reloaded: boolean) => void = () => undefined;
        refresh.mockImplementation(() => new Promise<boolean>((resolve) => { finishCheck = resolve; }));
        clock.now += 60_000;
        let settled = false;

        const waiting = freshness.EnsureFresh().then(() => { settled = true; });
        await Promise.resolve();
        expect(settled).toBe(false);

        finishCheck(true);
        await waiting;
        expect(settled).toBe(true);
    });

    it('runs one check for requests that arrive together', async () => {
        const { clock, refresh, freshness } = setup(60_000);
        clock.now += 60_000;

        await Promise.all([freshness.EnsureFresh(), freshness.EnsureFresh(), freshness.EnsureFresh()]);

        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('never checks when the limit is 0', async () => {
        const { clock, refresh, freshness } = setup(0);

        clock.now += 10 * 60_000;
        await freshness.EnsureFresh();

        expect(refresh).not.toHaveBeenCalled();
    });

    it('lets the request go on when the check itself fails, and tries again after the limit', async () => {
        const { clock, refresh, freshness } = setup(60_000);
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        refresh.mockRejectedValueOnce(new Error('database unreachable'));
        clock.now += 60_000;

        await expect(freshness.EnsureFresh()).resolves.toBeUndefined();
        expect(logged).toHaveBeenCalledTimes(1);

        clock.now += 60_000;
        await freshness.EnsureFresh();
        expect(refresh).toHaveBeenCalledTimes(2);
    });
});
