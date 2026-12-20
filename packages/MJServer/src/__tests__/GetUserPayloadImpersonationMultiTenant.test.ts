import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
    mockGetReadOnlyDS,
    mockGetReadWriteDS,
    mockGetAPIKeyEngine,
    mockGetSystemUser,
} = vi.hoisted(() => ({
    mockGetReadOnlyDS: vi.fn(),
    mockGetReadWriteDS: vi.fn(),
    mockGetAPIKeyEngine: vi.fn(),
    mockGetSystemUser: vi.fn(),
}));

vi.mock('../util.js', () => ({
    GetReadOnlyDataSource: mockGetReadOnlyDS,
    GetReadWriteDataSource: mockGetReadWriteDS,
}));

vi.mock('../auth/index.js', () => ({
    GetSigningKeys: vi.fn(),
    GetSystemUser: mockGetSystemUser,
    GetValidationOptions: vi.fn(),
    VerifyUserRecord: vi.fn(),
    ExtractUserInfoFromPayload: vi.fn(),
}));

vi.mock('../config.js', () => ({
    configInfo: {
        baseUrl: 'http://localhost',
        graphqlPort: 4001,
        graphqlRootPath: '/',
        databaseSettings: { metadataCacheRefreshInterval: 0 },
    },
    userEmailMap: {},
    apiKey: 'system-test-key',
    mj_core_schema: '__mj',
}));

vi.mock('@memberjunction/api-keys', () => ({
    GetAPIKeyEngine: mockGetAPIKeyEngine,
}));

import { UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import { GetUserPayload } from '../context.js';
import { BuildImpersonationKeyLabel } from '../auth/impersonationGuard.js';
import { BaseImpersonationTargetPolicy } from '../auth/impersonationTargetPolicy.js';
import { RegisterServerUserImpersonationConfig } from '../userImpersonationConfigUnits.js';
import type { DataSourceInfo } from '../types.js';

const ACTOR_USER_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_USER_ID = '22222222-2222-4222-8222-222222222222';
const KEY_ID = '66666666-6666-4666-8666-666666666666';

function makeUser(opts: { id: string; name: string; email: string; type?: string; isActive?: boolean }): UserInfo {
    return new UserInfo(null, {
        ID: opts.id,
        Name: opts.name,
        Email: opts.email,
        Type: opts.type ?? 'User',
        IsActive: opts.isActive ?? true,
        UserRoles: [],
    });
}

function registerTempPolicy(policyClass: new () => BaseImpersonationTargetPolicy): () => void {
    const cf = MJGlobal.Instance.ClassFactory;
    cf.Register(BaseImpersonationTargetPolicy, policyClass, 'test-policy', 100);
    return () => {
        const raw = cf as unknown as { _registrations?: Array<{ BaseClass: unknown; SubClass: unknown }>; _indexesDirty?: boolean; _byBaseClass?: Map<unknown, unknown>; _byBaseAndKey?: Map<unknown, unknown> };
        if (Array.isArray(raw._registrations)) {
            raw._registrations = raw._registrations.filter(
                (r) => !(r.BaseClass === BaseImpersonationTargetPolicy && r.SubClass === policyClass)
            );
            raw._indexesDirty = true;
            raw._byBaseClass?.clear();
            raw._byBaseAndKey?.clear();
        }
    };
}

let policyShouldAllow = true;
class DynamicTogglePolicy extends BaseImpersonationTargetPolicy {
    public override async CanImpersonate(): Promise<boolean> {
        return policyShouldAllow;
    }
    public override async ResolveScopeMode(): Promise<'target' | 'targetWithinActor'> {
        return 'targetWithinActor';
    }
}

describe('GetUserPayload — Multi-Tenant Policy & targetWithinActor Per-Request Enforcement', () => {
    const mockDataSources: DataSourceInfo[] = [];
    let cleanups: Array<() => void> = [];

    beforeEach(() => {
        cleanups = [];
        policyShouldAllow = true;
        vi.restoreAllMocks();
        delete process.env.MJ_ENABLE_USER_IMPERSONATION;
        delete process.env.MJ_USER_IMPERSONATION_SCOPE_MODE;
        RegisterServerUserImpersonationConfig({ enabled: true, scopeMode: 'target' });
        mockGetReadOnlyDS.mockReturnValue({});
        mockGetReadWriteDS.mockReturnValue({});
        mockGetSystemUser.mockReturnValue(
            makeUser({ id: '00000000-0000-4000-8000-000000000001', name: 'System', email: 'sys@x.test', type: 'System' })
        );
    });

    afterEach(() => {
        for (const fn of cleanups.reverse()) fn();
        RegisterServerUserImpersonationConfig(null);
    });

    it('refuses a legacy impersonation key lacking actorUserId when scopeMode is targetWithinActor', async () => {
        RegisterServerUserImpersonationConfig({ enabled: true, scopeMode: 'targetWithinActor' });
        const target = makeUser({ id: TARGET_USER_ID, name: 'Target', email: 't@x.test' });
        vi.spyOn(UserCache.Instance, 'UserByID').mockReturnValue(target);
        mockGetAPIKeyEngine.mockReturnValue({
            ValidateAPIKey: vi.fn().mockResolvedValue({
                IsValid: true,
                User: target,
                APIKeyId: KEY_ID,
                APIKeyHash: 'hash',
                APIKey: { Label: 'MJ-Impersonation:legacy-no-actor', ExpiresAt: new Date(Date.now() + 600_000) },
            }),
            GetRowFilterBindingsForKey: vi.fn().mockReturnValue([]),
        });

        await expect(
            GetUserPayload('', 'sess', mockDataSources, 'http://localhost/', undefined, 'mj_sk_legacy')
        ).rejects.toThrow();
    });

    it('fails closed when the impersonating actor is inactive or missing in UserCache', async () => {
        RegisterServerUserImpersonationConfig({ enabled: true, scopeMode: 'targetWithinActor' });
        const target = makeUser({ id: TARGET_USER_ID, name: 'Target', email: 't@x.test' });
        const inactiveActor = makeUser({ id: ACTOR_USER_ID, name: 'Actor', email: 'a@x.test', isActive: false });
        vi.spyOn(UserCache.Instance, 'UserByID').mockImplementation((id) =>
            id.toLowerCase() === TARGET_USER_ID ? target : inactiveActor
        );
        mockGetAPIKeyEngine.mockReturnValue({
            ValidateAPIKey: vi.fn().mockResolvedValue({
                IsValid: true,
                User: target,
                APIKeyId: KEY_ID,
                APIKeyHash: 'hash',
                APIKey: {
                    Label: BuildImpersonationKeyLabel('ViewAs', ACTOR_USER_ID, TARGET_USER_ID),
                    ExpiresAt: new Date(Date.now() + 600_000),
                },
            }),
            GetRowFilterBindingsForKey: vi.fn().mockReturnValue([]),
        });

        await expect(
            GetUserPayload('', 'sess', mockDataSources, 'http://localhost/', undefined, 'mj_sk_test')
        ).rejects.toThrow();
    });

    it('stamps ScopeMode and cloned ImpersonationActorUser on allowed request, and revokes mid-session when policy flips false', async () => {
        cleanups.push(registerTempPolicy(DynamicTogglePolicy));
        const target = makeUser({ id: TARGET_USER_ID, name: 'Target', email: 't@x.test' });
        const actor = makeUser({ id: ACTOR_USER_ID, name: 'Actor', email: 'a@x.test' });
        vi.spyOn(UserCache.Instance, 'UserByID').mockImplementation((id) =>
            id.toLowerCase() === TARGET_USER_ID ? target : actor
        );
        mockGetAPIKeyEngine.mockReturnValue({
            ValidateAPIKey: vi.fn().mockResolvedValue({
                IsValid: true,
                User: target,
                APIKeyId: KEY_ID,
                APIKeyHash: 'hash',
                APIKey: {
                    Label: BuildImpersonationKeyLabel('ViewAs', ACTOR_USER_ID, TARGET_USER_ID),
                    ExpiresAt: new Date(Date.now() + 600_000),
                },
            }),
            GetRowFilterBindingsForKey: vi.fn().mockReturnValue([]),
        });

        const payload = await GetUserPayload('', 'sess', mockDataSources, 'http://localhost/', undefined, 'mj_sk_test');
        expect(payload.impersonationSession?.scopeMode).toBe('targetWithinActor');
        expect(payload.userRecord?.ImpersonationContext?.ScopeMode).toBe('targetWithinActor');
        expect(payload.userRecord?.ImpersonationActorUser?.ID).toBe(ACTOR_USER_ID);
        // Must be a clone, never the shared UserCache actor instance
        expect(payload.userRecord?.ImpersonationActorUser).not.toBe(actor);

        // Simulate mid-session revocation (e.g. actor removed from tenant T1)
        policyShouldAllow = false;
        await expect(
            GetUserPayload('', 'sess', mockDataSources, 'http://localhost/', undefined, 'mj_sk_test')
        ).rejects.toThrow();
    });
});
