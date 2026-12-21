import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('type-graphql', () => {
    const decoratorFactory = (..._args: unknown[]) => (..._decorated: unknown[]) => undefined;
    const exportNames = [
        'Resolver', 'Query', 'Mutation', 'Subscription', 'Arg', 'Args', 'ArgsType', 'Ctx', 'Root',
        'Info', 'Field', 'FieldResolver', 'ObjectType', 'InputType', 'InterfaceType', 'Authorized',
        'UseMiddleware', 'Extensions', 'Directive', 'ID', 'Int', 'Float', 'GraphQLISODateTime',
        'GraphQLTimestamp', 'registerEnumType', 'createMethodDecorator', 'createParamDecorator',
        'buildSchema', 'buildSchemaSync', 'PubSub',
    ];
    return {
        ...Object.fromEntries(exportNames.map((name) => [name, decoratorFactory])),
        AuthorizationError: class AuthorizationError extends Error {},
        AuthenticationError: class AuthenticationError extends Error {},
    };
});

vi.mock('../config.js', () => ({
    configInfo: {
        databaseSettings: {
            requestTimeout: 30000,
        },
    },
}));

import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    BaseEntity,
    EntityInfo,
    RunView,
    UserInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJGlobal } from '@memberjunction/global';
import type { Request, Response, NextFunction } from 'express';
import {
    BaseImpersonationTargetPolicy,
    DefaultImpersonationTargetPolicy,
    EvaluateImpersonationTargetPolicy,
    FilterImpersonationCandidatesByPolicy,
    ResolveImpersonationScopeModeByPolicy,
    ResolveImpersonationTargetPolicy,
    type ImpersonationPolicyActor,
    type ImpersonationPolicyContext,
    type ImpersonationPolicyTarget,
} from '../auth/impersonationTargetPolicy.js';
import {
    CreateImpersonationHttpGuardMiddleware,
    IMPERSONATION_CONVERSATION_DETAIL_CHILD_ENTITIES,
    IMPERSONATION_CONVERSATION_DIRECT_CHILD_ENTITIES,
    IMPERSONATION_FORBIDDEN_ENTITY_NAMES,
    IsSavedQueryForbiddenDuringImpersonation,
    ImpersonationPostRunViewHook,
    ImpersonationPreDeleteHook,
    ImpersonationPreRunViewHook,
    ImpersonationPreSaveHook,
    IsConversationAllowedDuringImpersonation,
    IsEntityForbiddenDuringImpersonation,
    IsEntityWriteForbiddenDuringImpersonation,
    RunWithImpersonationSession,
    StampImpersonationSession,
    USER_IMPERSONATION_AUTHORIZATION_NAME,
} from '../auth/impersonationGuard.js';
import { CloneUserForSessionContext } from '../auth/sessionUserClone.js';
import {
    BuildEffectiveImpersonationEntityDenyPattern,
    BuildEffectiveImpersonationEntityDenyPatterns,
    MAX_IMPERSONATION_DENY_PATTERN_LENGTH,
    RegisterServerUserImpersonationConfig,
    ResolveUserImpersonationConfig,
    UserImpersonationConfigSchema,
    UserImpersonationDefaultsFromEnv,
} from '../userImpersonationConfigUnits.js';
import {
    IMPERSONATION_SENSITIVE_ENTITY_DENY_PATTERN,
    UserImpersonationResolver,
    USER_IMPERSONATION_AUDIT_LOG_TYPES,
} from '../resolvers/UserImpersonationResolver.js';
import { HomeConversationResolver } from '../resolvers/HomeConversationResolver.js';
import { SearchKnowledgeStreamResolver } from '../resolvers/SearchKnowledgeStreamResolver.js';
import type { AppContext, UserPayload } from '../types.js';

const SYSTEM_ID = '00000000-0000-4000-8000-000000000001';
const ACTOR_T1_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_T1_ID = '22222222-2222-4222-8222-222222222222';
const TARGET_T2_ID = '33333333-3333-4333-8333-333333333333';
const TARGET_T1_T2_ID = '44444444-4444-4444-8444-444444444444';
const ADMIN_USER_ID = '55555555-5555-4555-8555-555555555555';
const AUTH_ID = '66666666-6666-4666-8666-666666666666';
const SUPPORT_ROLE_ID = '77777777-7777-4777-8777-777777777777';
const USER_ROLE_ID = '77777777-7777-4777-8777-777777777778';
const ADMIN_ROLE_ID = '77777777-7777-4777-8777-777777777779';
const API_KEY_ID = '88888888-8888-4888-8888-888888888888';
const MJAPI_APP_ID = '99999999-9999-4999-8999-999999999999';
const SCOPE_VIEW_RUN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const SCOPE_ENTITY_READ_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const AUDIT_TYPE_STARTED_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const AUDIT_TYPE_DENIED_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const CONV_UNANCHORED_TARGET_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const CONV_ANCHORED_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const CONV_UNANCHORED_OTHER_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';

function makeUser(opts: {
    id: string;
    name: string;
    email: string;
    type?: string;
    isActive?: boolean;
    roles?: Array<{ RoleID: string; Role: string }>;
}): UserInfo {
    return new UserInfo(null, {
        ID: opts.id,
        Name: opts.name,
        Email: opts.email,
        Type: opts.type ?? 'User',
        IsActive: opts.isActive ?? true,
        UserRoles: (opts.roles ?? []).map((r) => ({
            UserID: opts.id,
            RoleID: r.RoleID,
            Role: r.Role,
        })),
    });
}

function registerTempPolicy(policyClass: new () => BaseImpersonationTargetPolicy): () => void {
    const cf = MJGlobal.Instance.ClassFactory;
    cf.Register(BaseImpersonationTargetPolicy, policyClass, 'test-policy', 100);
    return () => {
        const allRegs = cf.GetAllRegistrations(BaseImpersonationTargetPolicy);
        const idx = allRegs.findIndex((r) => r.SubClass === policyClass);
        // Clean up via internal registrations array removal if exposed; otherwise re-register no-op
        const raw = cf as unknown as { _registrations?: Array<{ BaseClass: unknown; SubClass: unknown }>; _indexesDirty?: boolean; _byBaseClass?: Map<unknown, unknown>; _byBaseAndKey?: Map<unknown, unknown> };
        if (Array.isArray(raw._registrations)) {
            raw._registrations = raw._registrations.filter(
                (r) => !(r.BaseClass === BaseImpersonationTargetPolicy && r.SubClass === policyClass)
            );
            raw._indexesDirty = true;
            raw._byBaseClass?.clear();
            raw._byBaseAndKey?.clear();
        } else if (idx !== -1) {
            allRegs.splice(idx, 1);
        }
    };
}

function buildMockHarness(opts?: {
    auditRecords?: Array<Record<string, unknown>>;
    scopeDenyPatterns?: string[];
}) {
    const auditRecords = opts?.auditRecords ?? [];
    const scopeDenyPatterns = opts?.scopeDenyPatterns ?? [];
    const actorUser = makeUser({
        id: ACTOR_T1_ID,
        name: 'T1 Tenant Admin',
        email: 't1admin@example.com',
        roles: [{ RoleID: SUPPORT_ROLE_ID, Role: 'Support Impersonator' }],
    });
    const systemUser = makeUser({
        id: SYSTEM_ID,
        name: 'System',
        email: 'system@example.com',
        type: 'System',
    });

    const auth = new AuthorizationInfo({
        ID: AUTH_ID,
        Name: USER_IMPERSONATION_AUTHORIZATION_NAME,
        IsActive: true,
        AuthorizationRoles: [],
    });
    const authRole = new AuthorizationRoleInfo({
        ID: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
        AuthorizationID: AUTH_ID,
        RoleID: SUPPORT_ROLE_ID,
        Role: 'Support Impersonator',
        Type: 'Allow',
    });

    const dbUsers = [
        { ID: ACTOR_T1_ID, Name: 'T1 Tenant Admin', Email: 't1admin@example.com', Type: 'User', IsActive: true },
        { ID: TARGET_T1_ID, Name: 'Alice T1', Email: 'alice@t1.example', Type: 'User', IsActive: true },
        { ID: TARGET_T2_ID, Name: 'Bob T2', Email: 'bob@t2.example', Type: 'User', IsActive: true },
        { ID: TARGET_T1_T2_ID, Name: 'Carol T1T2', Email: 'carol@both.example', Type: 'User', IsActive: true },
        { ID: ADMIN_USER_ID, Name: 'Platform Admin', Email: 'admin@platform.example', Type: 'User', IsActive: true },
    ];
    const dbRoles = [
        { UserID: ACTOR_T1_ID, RoleID: SUPPORT_ROLE_ID, Role: 'Support Impersonator' },
        { UserID: TARGET_T1_ID, RoleID: USER_ROLE_ID, Role: 'UI' },
        { UserID: TARGET_T2_ID, RoleID: USER_ROLE_ID, Role: 'UI' },
        { UserID: TARGET_T1_T2_ID, RoleID: USER_ROLE_ID, Role: 'UI' },
        { UserID: ADMIN_USER_ID, RoleID: ADMIN_ROLE_ID, Role: 'Administrator' },
    ];

    const fakeEngine = {
        Config: vi.fn().mockResolvedValue(true),
        RefreshCache: vi.fn().mockResolvedValue(true),
        Scopes: [
            { ID: SCOPE_VIEW_RUN_ID, FullPath: 'view:run' },
            { ID: SCOPE_ENTITY_READ_ID, FullPath: 'entity:read' },
        ],
        Applications: [{ ID: MJAPI_APP_ID, Name: 'MJAPI', IsActive: true }],
        CreateAPIKey: vi.fn().mockResolvedValue({
            Success: true,
            APIKeyId: API_KEY_ID,
            RawKey: 'mj_sk_test_impersonation_key',
        }),
        RevokeAPIKey: vi.fn().mockResolvedValue(true),
    };

    const provider = {
        Entities: [
            { ID: 'e-users', Name: 'MJ: Users' },
            { ID: 'e-audit', Name: 'MJ: Audit Logs' },
        ],
        Roles: [
            { ID: SUPPORT_ROLE_ID, Name: 'Support Impersonator' },
            { ID: USER_ROLE_ID, Name: 'UI' },
            { ID: ADMIN_ROLE_ID, Name: 'Administrator' },
        ],
        Authorizations: [auth],
        AuthorizationRoles: [authRole],
        AuditLogTypes: [
            { ID: AUDIT_TYPE_STARTED_ID, Name: USER_IMPERSONATION_AUDIT_LOG_TYPES.Started },
            { ID: AUDIT_TYPE_DENIED_ID, Name: USER_IMPERSONATION_AUDIT_LOG_TYPES.Denied },
        ],
        EntityByName: (name: string) => provider.Entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
        GetEntityObject: vi.fn(async (entityName: string) => {
            const state: Record<string, unknown> = {};
            return new Proxy(state, {
                get(target, prop) {
                    if (prop === 'NewRecord') return () => undefined;
                    if (prop === 'Save') {
                        return async () => {
                            if (entityName === 'MJ: Audit Logs') {
                                auditRecords.push({ ...target });
                            } else if (entityName === 'MJ: API Key Scopes' && target.IsDeny === true && typeof target.ResourcePattern === 'string') {
                                scopeDenyPatterns.push(target.ResourcePattern);
                            }
                            return true;
                        };
                    }
                    if (prop === 'Delete') return async () => true;
                    return target[prop as string];
                },
                set(target, prop, value) {
                    target[prop as string] = value;
                    return true;
                },
            });
        }),
    } as unknown as IMetadataProvider;

    const fakeRunView = {
        RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Users') {
                const matchId = /ID = '([^']+)'/i.exec(params.ExtraFilter ?? '')?.[1];
                const rows = matchId
                    ? dbUsers.filter((u) => u.ID.toLowerCase() === matchId.toLowerCase())
                    : dbUsers;
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length } as RunViewResult;
            }
            if (params.EntityName === 'MJ: User Roles') {
                const matchId = /UserID = '([^']+)'/i.exec(params.ExtraFilter ?? '')?.[1];
                const rows = matchId
                    ? dbRoles.filter((r) => r.UserID.toLowerCase() === matchId.toLowerCase())
                    : dbRoles;
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length } as RunViewResult;
            }
            if (params.EntityName === 'MJ: Authorizations') {
                return {
                    Success: true,
                    Results: [{ ID: AUTH_ID, Name: USER_IMPERSONATION_AUTHORIZATION_NAME, IsActive: true }],
                    RowCount: 1,
                    TotalRowCount: 1,
                } as RunViewResult;
            }
            if (params.EntityName === 'MJ: Authorization Roles') {
                return {
                    Success: true,
                    Results: [{ ID: 'ar-1', AuthorizationID: AUTH_ID, RoleID: SUPPORT_ROLE_ID, Role: 'Support Impersonator', Type: 'Allow' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                } as RunViewResult;
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 } as RunViewResult;
        }),
    };

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(fakeRunView as unknown as RunView);

    const resolver = new UserImpersonationResolver();
    (resolver as unknown as { getApiKeyEngine: () => unknown }).getApiKeyEngine = () => fakeEngine;
    (resolver as unknown as { resolvePrivilegedUser: () => Promise<UserInfo> }).resolvePrivilegedUser = async () => systemUser;
    (resolver as unknown as { GetUserFromPayload: () => UserInfo }).GetUserFromPayload = () => actorUser;

    const context = {
        providers: [{ type: 'Read-Write', provider }],
        userPayload: {
            userRecord: actorUser,
            email: actorUser.Email,
            sessionId: 'sess-1',
        } as UserPayload,
        ClientIp: '127.0.0.1',
        UserAgent: 'Vitest',
        RequestOrigin: 'http://localhost:4201',
    } as unknown as AppContext;

    return { resolver, context, provider, actorUser, systemUser, auditRecords, scopeDenyPatterns, fakeEngine };
}

class TenantT1OnlyPolicy extends BaseImpersonationTargetPolicy {
    public override async FilterCandidates(
        _actor: ImpersonationPolicyActor,
        candidates: ReadonlyArray<ImpersonationPolicyTarget>,
        _context: ImpersonationPolicyContext
    ): Promise<ReadonlyArray<ImpersonationPolicyTarget>> {
        // Deliberately ALSO return ADMIN_USER_ID to prove FilterImpersonationCandidatesByPolicy
        // can NEVER widen Layer 3!
        const allowed = candidates.filter(
            (c) => c.ID === TARGET_T1_ID || c.ID === TARGET_T1_T2_ID
        );
        return [
            ...allowed,
            {
                ID: ADMIN_USER_ID,
                Email: 'admin@platform.example',
                Name: 'Platform Admin',
                Type: 'User',
                RoleNames: ['Administrator'],
                RoleIDs: new Set([ADMIN_ROLE_ID]),
            },
        ];
    }

    public override async CanImpersonate(
        _actor: ImpersonationPolicyActor,
        target: ImpersonationPolicyTarget,
        _context: ImpersonationPolicyContext
    ): Promise<boolean> {
        return target.ID === TARGET_T1_ID || target.ID === TARGET_T1_T2_ID;
    }

    public override async ResolveScopeMode(
        _actor: ImpersonationPolicyActor,
        _target: ImpersonationPolicyTarget,
        _configuredScopeMode: 'target' | 'targetWithinActor',
        _context: ImpersonationPolicyContext
    ): Promise<'target' | 'targetWithinActor'> {
        return 'targetWithinActor';
    }
}

class ThrowingPolicy extends BaseImpersonationTargetPolicy {
    public override async FilterCandidates(): Promise<ReadonlyArray<ImpersonationPolicyTarget>> {
        throw new Error('policy db unreachable');
    }
    public override async CanImpersonate(): Promise<boolean> {
        throw new Error('policy db unreachable');
    }
    public override async ResolveScopeMode(): Promise<'target' | 'targetWithinActor'> {
        throw new Error('policy scope boom');
    }
}

class WeakeningPolicy extends BaseImpersonationTargetPolicy {
    public override async CanImpersonate(): Promise<boolean> {
        return true;
    }
    public override async ResolveScopeMode(): Promise<'target' | 'targetWithinActor'> {
        return 'target';
    }
}

describe('MJ#7804 — Multi-Tenant User Impersonation Options', () => {
    const originalEnv = { ...process.env };
    let cleanups: Array<() => void> = [];

    beforeEach(() => {
        cleanups = [];
        vi.restoreAllMocks();
        delete process.env.MJ_ENABLE_USER_IMPERSONATION;
        delete process.env.MJ_USER_IMPERSONATION_ALLOW_WRITES;
        delete process.env.MJ_USER_IMPERSONATION_SCOPE_MODE;
        delete process.env.MJ_USER_IMPERSONATION_BLOCK_UNANCHORED_CONVERSATIONS;
        RegisterServerUserImpersonationConfig(null);
        UserImpersonationResolver.ResetDeniedAuditRateLimitForTests();
    });

    afterEach(() => {
        for (const fn of cleanups.reverse()) {
            fn();
        }
        process.env = { ...originalEnv };
        RegisterServerUserImpersonationConfig(null);
    });

    describe('Config schema & env defaults (backwards compatible)', () => {
        it('keeps all three new options strictly opt-in by default', () => {
            const parsed = UserImpersonationConfigSchema.parse({});
            expect(parsed.scopeMode).toBe('target');
            expect(parsed.additionalBlockedEntities).toEqual([]);
            expect(parsed.blockUnanchoredConversations).toBe(false);

            const fromEnv = UserImpersonationDefaultsFromEnv({});
            expect(fromEnv.scopeMode).toBe('target');
            expect(fromEnv.additionalBlockedEntities).toEqual([]);
            expect(fromEnv.blockUnanchoredConversations).toBe(false);
        });

        it('rejects invalid scopeMode in Zod schema and fails closed on invalid env value', () => {
            expect(() => UserImpersonationConfigSchema.parse({ scopeMode: 'anything' })).toThrow();

            const resolved = ResolveUserImpersonationConfig(
                { enabled: true, scopeMode: 'target' },
                { MJ_USER_IMPERSONATION_SCOPE_MODE: 'typo_mode' }
            );
            expect(resolved.scopeMode).toBe('targetWithinActor');
        });

        it('deduplicates additionalBlockedEntities and builds additive sanitized API-key deny pattern', () => {
            const resolved = ResolveUserImpersonationConfig({
                enabled: true,
                additionalBlockedEntities: ['  MJ: AI Agent Notes  ', 'mj: ai agent notes', 'Custom, Secret\nEntity'],
            });
            expect(resolved.additionalBlockedEntities).toEqual(['MJ: AI Agent Notes', 'Custom, Secret\nEntity']);

            const pattern = BuildEffectiveImpersonationEntityDenyPattern('MJ: API Key*,MJ: Users', resolved);
            expect(pattern).toContain('MJ: API Key*');
            expect(pattern).toContain('MJ: Users');
            expect(pattern).toContain('MJ: AI Agent Notes');
            expect(pattern).toContain('Custom SecretEntity');
            expect(pattern).not.toContain('\n');
        });

        it('requires exact true string for MJ_USER_IMPERSONATION_BLOCK_UNANCHORED_CONVERSATIONS', () => {
            expect(ResolveUserImpersonationConfig({ enabled: true }, { MJ_USER_IMPERSONATION_BLOCK_UNANCHORED_CONVERSATIONS: '1' }).blockUnanchoredConversations).toBe(false);
            expect(ResolveUserImpersonationConfig({ enabled: true }, { MJ_USER_IMPERSONATION_BLOCK_UNANCHORED_CONVERSATIONS: 'true' }).blockUnanchoredConversations).toBe(true);
        });
    });

    describe('Option 1 — BaseImpersonationTargetPolicy (server-side narrowing, fail-closed)', () => {
        it('returns DefaultImpersonationTargetPolicy when no custom policy is registered', async () => {
            const { policy, isCustomPolicy } = ResolveImpersonationTargetPolicy();
            expect(isCustomPolicy).toBe(false);
            expect(policy).toBeInstanceOf(DefaultImpersonationTargetPolicy);

            RegisterServerUserImpersonationConfig({ enabled: true });
            const { resolver, context } = buildMockHarness();
            const list = await resolver.MJListImpersonatableUsers(undefined, context);
            expect(list.Authorized).toBe(true);
            // All 3 non-admin, non-self users appear in default single-tenant mode
            expect(list.Users.map((u) => u.UserID).sort()).toEqual(
                [TARGET_T1_ID, TARGET_T2_ID, TARGET_T1_T2_ID].sort()
            );
        });

        it('filters MJListImpersonatableUsers by tenant policy and NEVER widens Layer 3', async () => {
            cleanups.push(registerTempPolicy(TenantT1OnlyPolicy));
            RegisterServerUserImpersonationConfig({ enabled: true });
            const { resolver, context } = buildMockHarness();

            const list = await resolver.MJListImpersonatableUsers(undefined, context);
            expect(list.Authorized).toBe(true);
            expect(list.Users.map((u) => u.UserID).sort()).toEqual(
                [TARGET_T1_ID, TARGET_T1_T2_ID].sort()
            );
            expect(list.Users.some((u) => u.UserID === TARGET_T2_ID)).toBe(false);
            expect(list.Users.some((u) => u.UserID === ADMIN_USER_ID)).toBe(false);
        });

        it('refuses T2-only target in MJStartUserImpersonation with FORBIDDEN_TARGET + Denied audit row', async () => {
            cleanups.push(registerTempPolicy(TenantT1OnlyPolicy));
            RegisterServerUserImpersonationConfig({ enabled: true });
            const { resolver, context, auditRecords } = buildMockHarness();

            const res = await resolver.MJStartUserImpersonation({ TargetUserID: TARGET_T2_ID }, context);
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('FORBIDDEN_TARGET');
            expect(res.RawApiKey).toBeUndefined();

            const denied = auditRecords.find((r) => r.AuditLogTypeID === AUDIT_TYPE_DENIED_ID);
            expect(denied).toBeDefined();
            expect(denied?.Status).toBe('Failed');
            expect(denied?.RecordID).toBe(TARGET_T2_ID);
        });

        it('allows T1/dual-tenant target, tightens ScopeMode via policy, adds extra blocked entities to deny scopes, and records audit metadata', async () => {
            cleanups.push(registerTempPolicy(TenantT1OnlyPolicy));
            RegisterServerUserImpersonationConfig({
                enabled: true,
                scopeMode: 'target',
                additionalBlockedEntities: ['MJ: AI Agent Notes'],
                blockUnanchoredConversations: true,
            });
            const { resolver, context, auditRecords, scopeDenyPatterns } = buildMockHarness();

            const res = await resolver.MJStartUserImpersonation({ TargetUserID: TARGET_T1_T2_ID }, context);
            expect(res.Success).toBe(true);
            expect(res.ScopeMode).toBe('targetWithinActor');
            expect(scopeDenyPatterns.length).toBeGreaterThan(0);
            expect(scopeDenyPatterns.every((p) => p.includes('MJ: AI Agent Notes'))).toBe(true);

            const started = auditRecords.find((r) => r.AuditLogTypeID === AUDIT_TYPE_STARTED_ID);
            expect(started).toBeDefined();
            const details = JSON.parse(String(started?.Details));
            expect(details.scopeMode).toBe('targetWithinActor');
            expect(details.blockUnanchoredConversations).toBe(true);
        });

        it('fails closed on policy exceptions for list, start (with Denied audit), and ResolveScopeMode', async () => {
            cleanups.push(registerTempPolicy(ThrowingPolicy));
            RegisterServerUserImpersonationConfig({ enabled: true });
            const { resolver, context, auditRecords } = buildMockHarness();

            const list = await resolver.MJListImpersonatableUsers(undefined, context);
            expect(list.Authorized).toBe(false);
            expect(list.Users).toEqual([]);

            const start = await resolver.MJStartUserImpersonation({ TargetUserID: TARGET_T1_ID }, context);
            expect(start.Success).toBe(false);
            expect(start.ResultCode).toBe('POLICY_ERROR');
            expect(auditRecords.some((r) => r.AuditLogTypeID === AUDIT_TYPE_DENIED_ID)).toBe(true);

            const scope = await ResolveImpersonationScopeModeByPolicy(
                new ThrowingPolicy(),
                { ID: ACTOR_T1_ID, RoleNames: [], User: makeUser({ id: ACTOR_T1_ID, name: 'A', email: 'a@x.test' }) },
                { ID: TARGET_T1_ID, RoleNames: [], RoleIDs: new Set() },
                'target',
                { Provider: {} as IMetadataProvider, PrivilegedUser: makeUser({ id: SYSTEM_ID, name: 'S', email: 's@x.test', type: 'System' }) }
            );
            expect(scope).toBe('targetWithinActor');
        });

        it('never lets a policy weaken configured targetWithinActor back to target and rejects non-boolean CanImpersonate', async () => {
            const scope = await ResolveImpersonationScopeModeByPolicy(
                new WeakeningPolicy(),
                { ID: ACTOR_T1_ID, RoleNames: [], User: makeUser({ id: ACTOR_T1_ID, name: 'A', email: 'a@x.test' }) },
                { ID: TARGET_T1_ID, RoleNames: [], RoleIDs: new Set() },
                'targetWithinActor',
                { Provider: {} as IMetadataProvider, PrivilegedUser: makeUser({ id: SYSTEM_ID, name: 'S', email: 's@x.test', type: 'System' }) }
            );
            expect(scope).toBe('targetWithinActor');

            const truthyPolicy = {
                CanImpersonate: async () => ('yes' as unknown as boolean),
            } as BaseImpersonationTargetPolicy;
            const decision = await EvaluateImpersonationTargetPolicy(
                truthyPolicy,
                { ID: ACTOR_T1_ID, RoleNames: [], User: makeUser({ id: ACTOR_T1_ID, name: 'A', email: 'a@x.test' }) },
                { ID: TARGET_T1_ID, RoleNames: [], RoleIDs: new Set() },
                { Provider: {} as IMetadataProvider, PrivilegedUser: makeUser({ id: SYSTEM_ID, name: 'S', email: 's@x.test', type: 'System' }) }
            );
            expect(decision.allowed).toBe(false);

            // Empty candidate list short-circuit
            const empty = await FilterImpersonationCandidatesByPolicy(
                new WeakeningPolicy(),
                { ID: ACTOR_T1_ID, RoleNames: [], User: makeUser({ id: ACTOR_T1_ID, name: 'A', email: 'a@x.test' }) },
                [],
                { Provider: {} as IMetadataProvider, PrivilegedUser: makeUser({ id: SYSTEM_ID, name: 'S', email: 's@x.test', type: 'System' }) }
            );
            expect(empty).toEqual([]);
        });
    });

    describe('Option 3 — additionalBlockedEntities & blockUnanchoredConversations', () => {
        it('blocks additionalBlockedEntities across helpers, hooks, and REST middleware while keeping built-ins non-subtractive', async () => {
            RegisterServerUserImpersonationConfig({
                enabled: true,
                allowWrites: true,
                additionalBlockedEntities: ['MJ: AI Agent Notes'],
            });
            const actor = makeUser({ id: ACTOR_T1_ID, name: 'Actor', email: 'a@x.test' });
            const target = makeUser({ id: TARGET_T1_ID, name: 'Target', email: 't@x.test' });
            StampImpersonationSession(target, {
                apiKeyId: API_KEY_ID,
                mode: 'ActAs',
                readOnly: false,
                actorUserId: ACTOR_T1_ID,
                targetUserId: TARGET_T1_ID,
            });

            expect(IsEntityForbiddenDuringImpersonation('MJ: AI Agent Notes', target)).toBe(true);
            expect(IsEntityForbiddenDuringImpersonation('  mj: ai agent notes  ', target)).toBe(true);
            expect(IsEntityWriteForbiddenDuringImpersonation('MJ: AI Agent Notes', target)).toBe(true);
            // Built-in forbidden list stays intact
            expect(IsEntityForbiddenDuringImpersonation(IMPERSONATION_FORBIDDEN_ENTITY_NAMES[0], target)).toBe(true);

            // PreRunView refuses during impersonation, allows outside impersonation
            expect(() =>
                ImpersonationPreRunViewHook({ EntityName: 'MJ: AI Agent Notes' }, target)
            ).toThrow();
            expect(
                ImpersonationPreRunViewHook({ EntityName: 'MJ: AI Agent Notes' }, actor)
            ).toEqual({ EntityName: 'MJ: AI Agent Notes' });

            // PreSave & PreDelete refuse in ActAs mode
            const fakeNote = { EntityInfo: { Name: 'MJ: AI Agent Notes' } as EntityInfo, IsSaved: true } as unknown as BaseEntity;
            expect(typeof (await ImpersonationPreSaveHook(fakeNote, target))).toBe('string');
            expect(typeof (await ImpersonationPreDeleteHook(fakeNote, target))).toBe('string');

            // REST HTTP guard refuses
            const mw = CreateImpersonationHttpGuardMiddleware('/graphql');
            let statusCode = 200;
            const res = {
                status(code: number) { statusCode = code; return res; },
                json() { return res; },
            } as unknown as Response;
            const req = {
                path: '/api/v1/entities/MJ%3A%20AI%20Agent%20Notes',
                method: 'GET',
                userPayload: { userRecord: target } as UserPayload,
            } as unknown as Request;
            const next = vi.fn() as unknown as NextFunction;
            mw(req, res, next);
            expect(statusCode).toBe(403);
            expect(next).not.toHaveBeenCalled();
        });

        it('keeps default unanchored conversation behavior (target-only) when blockUnanchoredConversations is false', () => {
            RegisterServerUserImpersonationConfig({ enabled: true, blockUnanchoredConversations: false });
            expect(IsConversationAllowedDuringImpersonation({ UserID: TARGET_T1_ID, AnchorType: null }, TARGET_T1_ID)).toBe(true);
            expect(IsConversationAllowedDuringImpersonation({ UserID: TARGET_T2_ID, AnchorType: null }, TARGET_T1_ID)).toBe(false);
            expect(IsConversationAllowedDuringImpersonation({ UserID: TARGET_T2_ID, AnchorType: 'Record' }, TARGET_T1_ID)).toBe(true);

            const target = makeUser({ id: TARGET_T1_ID, name: 'Target', email: 't@x.test' });
            StampImpersonationSession(target, {
                apiKeyId: API_KEY_ID,
                mode: 'ViewAs',
                readOnly: true,
                actorUserId: ACTOR_T1_ID,
                targetUserId: TARGET_T1_ID,
            });
            const params = ImpersonationPreRunViewHook({ EntityName: 'MJ: Conversations' }, target);
            expect(params.ExtraFilter).toContain(`UserID = '${TARGET_T1_ID}'`);
        });

        it('blocks ALL unanchored conversations (even target own) and details when blockUnanchoredConversations is true', async () => {
            RegisterServerUserImpersonationConfig({
                enabled: true,
                allowWrites: true,
                blockUnanchoredConversations: true,
            });
            const target = makeUser({ id: TARGET_T1_ID, name: 'Target', email: 't@x.test' });
            StampImpersonationSession(target, {
                apiKeyId: API_KEY_ID,
                mode: 'ActAs',
                readOnly: false,
                actorUserId: ACTOR_T1_ID,
                targetUserId: TARGET_T1_ID,
            });

            expect(IsConversationAllowedDuringImpersonation({ UserID: TARGET_T1_ID, AnchorType: null }, TARGET_T1_ID)).toBe(false);
            expect(IsConversationAllowedDuringImpersonation({ UserID: TARGET_T1_ID, AnchorType: '   ' }, TARGET_T1_ID)).toBe(false);
            expect(IsConversationAllowedDuringImpersonation({ UserID: TARGET_T2_ID, AnchorType: 'Record' }, TARGET_T1_ID)).toBe(true);

            const params = ImpersonationPreRunViewHook({ EntityName: 'MJ: Conversations' }, target);
            expect(params.ExtraFilter).toContain("AnchorType IS NOT NULL");
            expect(params.ExtraFilter).toContain("LTRIM(RTRIM(");
            expect(params.ExtraFilter).not.toContain(TARGET_T1_ID);

            const filtered = await ImpersonationPostRunViewHook(
                { EntityName: 'MJ: Conversations' },
                {
                    Success: true,
                    Results: [
                        { ID: CONV_UNANCHORED_TARGET_ID, UserID: TARGET_T1_ID, AnchorType: null },
                        { ID: CONV_ANCHORED_ID, UserID: TARGET_T2_ID, AnchorType: 'Record' },
                        { ID: CONV_UNANCHORED_OTHER_ID, UserID: TARGET_T2_ID, AnchorType: '' },
                    ],
                    RowCount: 3,
                    TotalRowCount: 3,
                } as RunViewResult,
                target
            );
            expect(filtered.Results).toHaveLength(1);
            expect((filtered.Results[0] as { ID: string }).ID).toBe(CONV_ANCHORED_ID);

            const unanchoredEntity = {
                EntityInfo: { Name: 'MJ: Conversations' } as EntityInfo,
                IsSaved: true,
                Fields: [{ Name: 'AnchorType', Value: null, OldValue: null, Dirty: false }],
            } as unknown as BaseEntity;
            expect(typeof (await ImpersonationPreSaveHook(unanchoredEntity, target))).toBe('string');
            expect(typeof (await ImpersonationPreDeleteHook(unanchoredEntity, target))).toBe('string');

            const anchoredEntity = {
                EntityInfo: { Name: 'MJ: Conversations' } as EntityInfo,
                IsSaved: true,
                Fields: [{ Name: 'AnchorType', Value: 'Record', OldValue: 'Record', Dirty: false }],
            } as unknown as BaseEntity;
            expect(await ImpersonationPreSaveHook(anchoredEntity, target)).toBe(true);
        });
    });

    describe('Option 2 — targetWithinActor stamping, cloning, and ALS fail-closed', () => {
        it('requires un-impersonated actorUser on StampImpersonationSession and preserves it on CloneUserForSessionContext', () => {
            const target = makeUser({ id: TARGET_T1_ID, name: 'Target', email: 't@x.test' });
            expect(() =>
                StampImpersonationSession(target, {
                    apiKeyId: API_KEY_ID,
                    mode: 'ViewAs',
                    readOnly: true,
                    actorUserId: ACTOR_T1_ID,
                    targetUserId: TARGET_T1_ID,
                    scopeMode: 'targetWithinActor',
                })
            ).toThrow();

            const actor = makeUser({ id: ACTOR_T1_ID, name: 'Actor', email: 'a@x.test' });
            const session = StampImpersonationSession(target, {
                apiKeyId: API_KEY_ID,
                mode: 'ViewAs',
                readOnly: true,
                actorUserId: ACTOR_T1_ID,
                targetUserId: TARGET_T1_ID,
                scopeMode: 'targetWithinActor',
                actorUser: actor,
            });
            expect(session.scopeMode).toBe('targetWithinActor');
            expect(target.ImpersonationContext?.ScopeMode).toBe('targetWithinActor');
            expect(target.ImpersonationActorUser).toBe(actor);

            const cloned = CloneUserForSessionContext(target);
            expect(cloned.ImpersonationContext?.ScopeMode).toBe('targetWithinActor');
            expect(cloned.ImpersonationActorUser).toBe(actor);
        });

        it('fails closed in PreRunView/PreSave/PreDelete when ALS has targetWithinActor but UserInfo lost actorUser', async () => {
            RegisterServerUserImpersonationConfig({ enabled: true, allowWrites: true });
            const unstampedTarget = makeUser({ id: TARGET_T1_ID, name: 'Target', email: 't@x.test' });
            const session = {
                isImpersonating: true as const,
                apiKeyId: API_KEY_ID,
                mode: 'ActAs' as const,
                readOnly: false,
                actorUserId: ACTOR_T1_ID,
                targetUserId: TARGET_T1_ID,
                scopeMode: 'targetWithinActor' as const,
            };

            await RunWithImpersonationSession(session, async () => {
                expect(() =>
                    ImpersonationPreRunViewHook({ EntityName: 'Tenant Records' }, unstampedTarget)
                ).toThrow();

                const entity = { EntityInfo: { Name: 'Tenant Records' } as EntityInfo, IsSaved: true } as unknown as BaseEntity;
                expect(typeof (await ImpersonationPreSaveHook(entity, unstampedTarget))).toBe('string');
                expect(typeof (await ImpersonationPreDeleteHook(entity, unstampedTarget))).toBe('string');
            });
        });
    });

    describe('Phase 2 Security Review Fixes (Blockers 2-4 & P2-2/P2-3)', () => {
        it('Blocker 2: IsSavedQueryForbiddenDuringImpersonation unions additionalBlockedEntities and honors explicit MJ: Users block', () => {
            const allEntities = [
                { Name: 'MJ: Users', SchemaName: '__mj', BaseView: 'vwUsers', BaseTable: 'User' },
                { Name: 'MJ: Credentials', SchemaName: '__mj', BaseView: 'vwCredentials', BaseTable: 'Credential' },
                { Name: 'MJ: AI Agent Notes', SchemaName: '__mj', BaseView: 'vwAIAgentNotes', BaseTable: 'AIAgentNote' },
            ];
            RegisterServerUserImpersonationConfig({ enabled: true, additionalBlockedEntities: [] });
            expect(IsSavedQueryForbiddenDuringImpersonation({ Entities: [{ Entity: 'MJ: Users' }] }, allEntities)).toBe(false);
            expect(IsSavedQueryForbiddenDuringImpersonation({ SQL: 'SELECT ID FROM __mj.vwUsers' }, allEntities)).toBe(false);
            expect(IsSavedQueryForbiddenDuringImpersonation({ Entities: [{ Entity: 'MJ: Credentials' }] }, allEntities)).toBe(true);
            expect(IsSavedQueryForbiddenDuringImpersonation({ SQL: 'SELECT ID FROM __mj.vwCredentials' }, allEntities)).toBe(true);
            expect(IsSavedQueryForbiddenDuringImpersonation({ Entities: [{ Entity: 'MJ: AI Agent Notes' }] }, allEntities)).toBe(false);
            expect(IsSavedQueryForbiddenDuringImpersonation({ SQL: 'SELECT ID FROM __mj.vwAIAgentNotes' }, allEntities)).toBe(false);

            RegisterServerUserImpersonationConfig({
                enabled: true,
                additionalBlockedEntities: ['MJ: AI Agent Notes', '  MJ: Users  '],
            });
            expect(IsSavedQueryForbiddenDuringImpersonation({ Entities: [{ Entity: 'MJ: AI Agent Notes' }] }, allEntities)).toBe(true);
            expect(IsSavedQueryForbiddenDuringImpersonation({ Entities: [{ Entity: '  mj: ai agent notes ' }] }, allEntities)).toBe(true);
            expect(IsSavedQueryForbiddenDuringImpersonation({ SQL: 'SELECT ID FROM __mj.vwAIAgentNotes' }, allEntities)).toBe(true);
            expect(IsSavedQueryForbiddenDuringImpersonation({ Entities: [{ Entity: 'MJ: Users' }] }, allEntities)).toBe(true);
            expect(IsSavedQueryForbiddenDuringImpersonation({ SQL: 'SELECT ID FROM __mj.vwUsers' }, allEntities)).toBe(true);
            // Built-in secret entities remain blocked
            expect(IsSavedQueryForbiddenDuringImpersonation({ Entities: [{ Entity: 'MJ: Credentials' }] }, allEntities)).toBe(true);
        });

        it('Blocker 3a: pushes dialect-safe subquery ExtraFilter for ALL direct & detail conversation children incl. count_only, fails closed if metadata missing', () => {
            RegisterServerUserImpersonationConfig({ enabled: true, blockUnanchoredConversations: true });

            const makeProvider = (platform: 'sqlserver' | 'postgresql', withMeta: boolean): IMetadataProvider => ({
                PlatformKey: platform,
                Entities: withMeta
                    ? [
                          { Name: 'MJ: Conversations', SchemaName: '__mj', BaseView: 'vwConversations' },
                          { Name: 'MJ: Conversation Details', SchemaName: '__mj', BaseView: 'vwConversationDetails' },
                      ]
                    : [],
                EntityByName(name: string) {
                    return (this.Entities as Array<{ Name: string }>).find((e) => e.Name.toLowerCase() === name.toLowerCase());
                },
            } as unknown as IMetadataProvider);

            const targetSql = makeUser({ id: TARGET_T1_ID, name: 'Target', email: 't@x.test' });
            Object.defineProperty(targetSql, 'OwningProvider', { configurable: true, value: makeProvider('sqlserver', true) });
            StampImpersonationSession(targetSql, {
                apiKeyId: API_KEY_ID,
                mode: 'ViewAs',
                readOnly: true,
                actorUserId: ACTOR_T1_ID,
                targetUserId: TARGET_T1_ID,
            });

            // SQL Server count_only on root closes tab/CR/LF whitespace bypass
            const rootSql = ImpersonationPreRunViewHook({ EntityName: 'MJ: Conversations', ResultType: 'count_only' }, targetSql);
            expect(rootSql.ExtraFilter).toContain('CHAR(9)');
            expect(rootSql.ExtraFilter).toContain('CHAR(10)');
            expect(rootSql.ExtraFilter).toContain('CHAR(13)');

            // Every direct child gets subquery against [__mj].[vwConversations]
            for (const directChild of IMPERSONATION_CONVERSATION_DIRECT_CHILD_ENTITIES) {
                const res = ImpersonationPreRunViewHook({ EntityName: directChild, ResultType: 'count_only' }, targetSql);
                expect(res.ExtraFilter).toContain('ConversationID IN (SELECT ID FROM [__mj].[vwConversations]');
            }

            // Every detail child gets nested subquery against vwConversationDetails -> vwConversations
            for (const detailChild of IMPERSONATION_CONVERSATION_DETAIL_CHILD_ENTITIES) {
                const res = ImpersonationPreRunViewHook({ EntityName: detailChild, ResultType: 'count_only' }, targetSql);
                expect(res.ExtraFilter).toContain('ConversationDetailID IN (SELECT ID FROM [__mj].[vwConversationDetails]');
                expect(res.ExtraFilter).toContain('[__mj].[vwConversations]');
            }

            // PostgreSQL uses quoted identifiers and BTRIM
            const targetPg = makeUser({ id: TARGET_T1_ID, name: 'Target', email: 't@x.test' });
            Object.defineProperty(targetPg, 'OwningProvider', { configurable: true, value: makeProvider('postgresql', true) });
            StampImpersonationSession(targetPg, {
                apiKeyId: API_KEY_ID,
                mode: 'ViewAs',
                readOnly: true,
                actorUserId: ACTOR_T1_ID,
                targetUserId: TARGET_T1_ID,
            });
            const pgChild = ImpersonationPreRunViewHook({ EntityName: 'MJ: Conversation Details', ResultType: 'count_only' }, targetPg);
            expect(pgChild.ExtraFilter).toContain('"__mj"."vwConversations"');
            expect(pgChild.ExtraFilter).toContain('BTRIM(AnchorType');

            // Missing metadata fails closed to (1=0)
            const targetNoMeta = makeUser({ id: TARGET_T1_ID, name: 'Target', email: 't@x.test' });
            Object.defineProperty(targetNoMeta, 'OwningProvider', { configurable: true, value: makeProvider('sqlserver', false) });
            StampImpersonationSession(targetNoMeta, {
                apiKeyId: API_KEY_ID,
                mode: 'ViewAs',
                readOnly: true,
                actorUserId: ACTOR_T1_ID,
                targetUserId: TARGET_T1_ID,
            });
            expect(ImpersonationPreRunViewHook({ EntityName: 'MJ: Conversation Details', ResultType: 'count_only' }, targetNoMeta).ExtraFilter).toBe('(1=0)');
            expect(ImpersonationPreRunViewHook({ EntityName: 'MJ: Conversation Detail Attachments', ResultType: 'count_only' }, targetNoMeta).ExtraFilter).toBe('(1=0)');
        });

        it('Blocker 3b: blocks whitespace-only AnchorType, ActAs re-anchor & child mutations, and HomeConversationResolver', async () => {
            RegisterServerUserImpersonationConfig({ enabled: true, allowWrites: true, blockUnanchoredConversations: true });
            expect(IsConversationAllowedDuringImpersonation({ UserID: TARGET_T1_ID, AnchorType: '\t\n  ' }, TARGET_T1_ID)).toBe(false);

            const target = makeUser({ id: TARGET_T1_ID, name: 'Target', email: 't@x.test' });
            StampImpersonationSession(target, {
                apiKeyId: API_KEY_ID,
                mode: 'ActAs',
                readOnly: false,
                actorUserId: ACTOR_T1_ID,
                targetUserId: TARGET_T1_ID,
            });

            // Re-anchoring an existing unanchored conversation must be refused
            const reanchorAttempt = {
                EntityInfo: { Name: 'MJ: Conversations' } as EntityInfo,
                IsSaved: true,
                Fields: [{ Name: 'AnchorType', Value: 'Record', OldValue: null, Dirty: true }],
            } as unknown as BaseEntity;
            expect(typeof (await ImpersonationPreSaveHook(reanchorAttempt, target))).toBe('string');

            // Creating a direct child without valid anchored ConversationID must be refused
            const missingConvChild = {
                EntityInfo: { Name: 'MJ: Conversation Details' } as EntityInfo,
                IsSaved: false,
                Fields: [{ Name: 'ConversationID', Value: '', OldValue: null, Dirty: true }],
            } as unknown as BaseEntity;
            expect(typeof (await ImpersonationPreSaveHook(missingConvChild, target))).toBe('string');

            // Creating a detail child referencing an unanchored conversation must be refused via RunView lookup
            const runViewSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
                RunView: vi.fn(async (params: RunViewParams) => {
                    if (params.EntityName === 'MJ: Conversations') {
                        return {
                            Success: true,
                            Results: [{ ID: CONV_UNANCHORED_TARGET_ID, UserID: TARGET_T1_ID, AnchorType: '  \t ' }],
                            RowCount: 1,
                            TotalRowCount: 1,
                        } as RunViewResult;
                    }
                    return {
                        Success: true,
                        Results: [{ ID: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', ConversationID: CONV_UNANCHORED_TARGET_ID }],
                        RowCount: 1,
                        TotalRowCount: 1,
                    } as RunViewResult;
                }),
            } as unknown as RunView);
            try {
                const sys = makeUser({ id: SYSTEM_ID, name: 'Sys', email: 'sys@x.test', type: 'System' });
                const md = { Entities: [] } as unknown as IMetadataProvider;
                Object.defineProperty(target, 'OwningProvider', { configurable: true, value: md });
                vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(sys);

                const unanchoredDetail = {
                    EntityInfo: { Name: 'MJ: Conversation Details' } as EntityInfo,
                    IsSaved: false,
                    Fields: [{ Name: 'ConversationID', Value: CONV_UNANCHORED_TARGET_ID, OldValue: null, Dirty: true }],
                } as unknown as BaseEntity;
                expect(typeof (await ImpersonationPreSaveHook(unanchoredDetail, target))).toBe('string');
                expect(typeof (await ImpersonationPreDeleteHook(unanchoredDetail, target))).toBe('string');

                const unanchoredAttachment = {
                    EntityInfo: { Name: 'MJ: Conversation Detail Attachments' } as EntityInfo,
                    IsSaved: true,
                    Fields: [{ Name: 'ConversationDetailID', Value: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', OldValue: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', Dirty: false }],
                } as unknown as BaseEntity;
                expect(typeof (await ImpersonationPreDeleteHook(unanchoredAttachment, target))).toBe('string');
            } finally {
                runViewSpy.mockRestore();
            }

            // HomeConversationResolver refuses Get/ResolveOrCreate/Set during impersonation when blockUnanchoredConversations=true
            const homeResolver = new HomeConversationResolver();
            const ctx = {
                userPayload: { userRecord: target, email: target.Email, sessionId: 's-home' },
                providers: [{ type: 'Read-Write', provider: {} as IMetadataProvider }],
            } as unknown as AppContext;
            const getRes = await homeResolver.GetHomeConversation('', ctx);
            expect(getRes.Success).toBe(false);
            expect(getRes.ConversationID).toBeNull();
            const resolveRes = await homeResolver.ResolveOrCreateHomeConversation('', null, null, ctx);
            expect(resolveRes.Success).toBe(false);
            const setRes = await homeResolver.SetHomeConversation('', CONV_UNANCHORED_TARGET_ID, ctx);
            expect(setRes.Success).toBe(false);
        });

        it('Blocker 4: BuildEffectiveImpersonationEntityDenyPatterns chunks >700-char lists and saves one deny scope row per chunk', async () => {
            const manyEntities = Array.from({ length: 15 }, (_, i) => `TenantApp: VeryLongSensitiveEntityName_${i}_Secret`);
            RegisterServerUserImpersonationConfig({
                enabled: true,
                additionalBlockedEntities: manyEntities,
            });
            const chunks = BuildEffectiveImpersonationEntityDenyPatterns(IMPERSONATION_SENSITIVE_ENTITY_DENY_PATTERN);
            expect(chunks.length).toBeGreaterThan(1);
            for (const chunk of chunks) {
                expect(chunk.length).toBeLessThanOrEqual(MAX_IMPERSONATION_DENY_PATTERN_LENGTH);
            }
            const flattened = chunks.flatMap((c) => c.split(',').map((s) => s.trim().toLowerCase()));
            for (const ent of manyEntities) {
                expect(flattened).toContain(ent.toLowerCase());
            }

            // Verify StartUserImpersonation writes one ResourcePattern chunk row per chunk per scope action
            const savedPatterns: string[] = [];
            const { resolver, context } = buildMockHarness({ scopeDenyPatterns: savedPatterns });
            const startRes = await resolver.MJStartUserImpersonation({ TargetUserID: TARGET_T1_ID, Reason: 'chunk test' }, context);
            expect(startRes.Success).toBe(true);
            for (const pat of savedPatterns) {
                expect(pat.length).toBeLessThanOrEqual(MAX_IMPERSONATION_DENY_PATTERN_LENGTH);
            }
            expect(savedPatterns.length).toBeGreaterThanOrEqual(chunks.length);
            for (const chunk of chunks) {
                expect(savedPatterns).toContain(chunk);
            }
        });

        it('P2-2: throwing policy constructor fails closed with POLICY_ERROR and writes Denied audit row', async () => {
            RegisterServerUserImpersonationConfig({ enabled: true });
            class BrokenCtorPolicy extends BaseImpersonationTargetPolicy {
                constructor() {
                    super();
                    throw new Error('policy init exploded');
                }
            }
            cleanups.push(registerTempPolicy(BrokenCtorPolicy));

            const auditRecords: Array<Record<string, unknown>> = [];
            const { resolver, context } = buildMockHarness({ auditRecords });
            const startRes = await resolver.MJStartUserImpersonation({ TargetUserID: TARGET_T1_ID, Reason: 'ctor boom' }, context);
            expect(startRes.Success).toBe(false);
            expect(startRes.ResultCode).toBe('POLICY_ERROR');
            expect(auditRecords.some((r) => r.AuditLogTypeID === AUDIT_TYPE_DENIED_ID)).toBe(true);
        });

        it('P2-3: SearchKnowledgeStreamResolver enforces search:execute API key scope authorization', async () => {
            const resolver = new SearchKnowledgeStreamResolver();
            const scopeSpy = vi
                .spyOn(resolver as unknown as { CheckAPIKeyScopeAuthorization: (...args: unknown[]) => Promise<void> }, 'CheckAPIKeyScopeAuthorization')
                .mockRejectedValue(new Error('Forbidden: missing search:execute scope'));
            const payload = {
                email: 't@x.test',
                sessionId: 's-search',
                userRecord: makeUser({ id: TARGET_T1_ID, name: 'Target', email: 't@x.test' }),
            } as unknown as UserPayload;
            const res = await resolver.StreamScopedSearch(
                'secret query',
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                { userPayload: payload } as unknown as AppContext
            );
            expect(scopeSpy).toHaveBeenCalledWith('search:execute', '*', payload);
            expect(res.Success).toBe(false);
            expect(res.ErrorMessage).toContain('search:execute');
        });
    });
});
