import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AppContext } from '../types.js';

const h = vi.hoisted(() => ({
    config: vi.fn(async () => undefined),
    getPendingClaimsForEmail: vi.fn(async () => []),
    getClaimTypeByID: vi.fn(() => undefined),
    redeemClaim: vi.fn(async () => ({ Success: true, Data: { ok: true } })),
    autoClaimForUser: vi.fn(async () => []),
    checkScope: vi.fn(async () => undefined),
    getReadWriteProvider: vi.fn(() => ({})),
}));

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop,
        Query: noop,
        Mutation: noop,
        Arg: noop,
        Ctx: noop,
        Field: noop,
        ObjectType: noop,
    };
});

vi.mock('@memberjunction/core-entities-server', () => ({
    IdentityClaimEngineServer: {
        Instance: {
            Config: h.config,
            GetPendingClaimsForEmail: h.getPendingClaimsForEmail,
            GetClaimTypeByID: h.getClaimTypeByID,
            RedeemClaim: h.redeemClaim,
            AutoClaimForUser: h.autoClaimForUser,
        },
    },
}));

vi.mock('../util.js', () => ({
    GetReadWriteProvider: h.getReadWriteProvider,
}));

vi.mock('../generic/ResolverBase.js', () => ({
    ResolverBase: class {
        public CheckAPIKeyScopeAuthorization = h.checkScope;
    },
}));

import { IdentityClaimRedemptionResolver } from '../resolvers/IdentityClaimRedemptionResolver.js';

function makeCtx(overrides: Partial<AppContext['userPayload']> & { omitted?: boolean } = {}): AppContext {
    if (overrides.omitted) {
        return { providers: [] } as unknown as AppContext;
    }
    return {
        providers: [],
        userPayload: {
            email: 'alice@example.com',
            sessionId: 'sess-1',
            userRecord: { ID: 'user-alice-1', Email: 'alice@example.com' },
            emailVerified: true,
            ...overrides,
        },
    } as unknown as AppContext;
}

describe('IdentityClaimRedemptionResolver', () => {
    let resolver: IdentityClaimRedemptionResolver;

    beforeEach(() => {
        resolver = new IdentityClaimRedemptionResolver();
        vi.clearAllMocks();
        h.config.mockResolvedValue(undefined);
        h.getPendingClaimsForEmail.mockResolvedValue([]);
        h.redeemClaim.mockResolvedValue({ Success: true, Data: { ok: true } });
        h.autoClaimForUser.mockResolvedValue([]);
        h.checkScope.mockResolvedValue(undefined);
    });

    describe('authentication guards', () => {
        it('rejects missing userPayload, missing userRecord, or missing user ID on all operations', async () => {
            const invalidContexts = [
                makeCtx({ omitted: true }),
                makeCtx({ userRecord: undefined }),
                makeCtx({ userRecord: { Email: 'alice@example.com' } }),
            ];

            for (const ctx of invalidContexts) {
                await expect(resolver.GetMyPendingIdentityClaims(ctx)).rejects.toThrow('User is not authenticated');
                await expect(resolver.RedeemIdentityClaim('claim-1', ctx, 'tok')).rejects.toThrow('User is not authenticated');
                await expect(resolver.AutoClaimPendingIdentityClaims(ctx)).rejects.toThrow('User is not authenticated');
            }
            expect(h.getPendingClaimsForEmail).not.toHaveBeenCalled();
            expect(h.redeemClaim).not.toHaveBeenCalled();
            expect(h.autoClaimForUser).not.toHaveBeenCalled();
        });
    });

    describe('GetMyPendingIdentityClaims', () => {
        it('returns mapped pending claims and checks API key scope', async () => {
            const expiresAt = new Date('2027-01-01T00:00:00.000Z');
            h.getPendingClaimsForEmail.mockResolvedValueOnce([
                {
                    ID: 'claim-1',
                    ClaimTypeID: 'type-1',
                    EntityID: 'ent-1',
                    RecordID: 'rec-1',
                    Status: 'Pending',
                    ExpiresAt: expiresAt,
                },
            ]);
            h.getClaimTypeByID.mockReturnValueOnce({ Name: 'Workspace Invite' });

            const result = await resolver.GetMyPendingIdentityClaims(makeCtx());

            expect(h.checkScope).toHaveBeenCalledWith('identity:claims', 'read', expect.anything());
            expect(result).toEqual([
                {
                    ID: 'claim-1',
                    ClaimTypeID: 'type-1',
                    ClaimTypeName: 'Workspace Invite',
                    EntityID: 'ent-1',
                    RecordID: 'rec-1',
                    Status: 'Pending',
                    ExpiresAt: expiresAt,
                },
            ]);
        });
    });

    describe('RedeemIdentityClaim', () => {
        it('forwards EmailVerified and token to engine and serializes result data', async () => {
            const result = await resolver.RedeemIdentityClaim('claim-1', makeCtx({ emailVerified: false }), 'secret-tok');

            expect(h.checkScope).toHaveBeenCalledWith('identity:claims', 'claim-1', expect.anything());
            expect(h.redeemClaim).toHaveBeenCalledWith(
                'claim-1',
                { ID: 'user-alice-1', Email: 'alice@example.com' },
                {},
                'secret-tok',
                { EmailVerified: false }
            );
            expect(result).toEqual({
                Success: true,
                ErrorMessage: undefined,
                ClaimID: 'claim-1',
                Data: JSON.stringify({ ok: true }),
            });
        });

        it('rate limits excessive redemption attempts per user', async () => {
            const ctx = makeCtx({ userRecord: { ID: 'user-ratelimit-test', Email: 'rl@example.com' } });
            for (let i = 0; i < 10; i++) {
                const res = await resolver.RedeemIdentityClaim(`claim-${i}`, ctx);
                expect(res.Success).toBe(true);
            }
            const blocked = await resolver.RedeemIdentityClaim('claim-11', ctx);
            expect(blocked.Success).toBe(false);
            expect(blocked.ErrorMessage).toContain('Too many redemption attempts');
            expect(h.redeemClaim).toHaveBeenCalledTimes(10);
        });
    });

    describe('AutoClaimPendingIdentityClaims', () => {
        it('returns per-claim redemption results', async () => {
            h.autoClaimForUser.mockResolvedValueOnce([
                { Success: true, Data: { role: 'Viewer' } },
                { Success: false, ErrorMessage: 'Expired' },
            ]);

            const results = await resolver.AutoClaimPendingIdentityClaims(makeCtx({ userRecord: { ID: 'user-auto-1', Email: 'auto@example.com' } }));

            expect(results).toEqual([
                { Success: true, ErrorMessage: undefined, Data: JSON.stringify({ role: 'Viewer' }) },
                { Success: false, ErrorMessage: 'Expired', Data: undefined },
            ]);
        });
    });
});
