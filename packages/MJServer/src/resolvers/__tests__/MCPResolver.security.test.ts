import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PubSubEngine } from 'type-graphql';

const {
    runViewMock,
    initiateAuthorizationFlowMock,
    revokeCredentialsMock,
    getImpersonationSessionMock,
    mockConfigInfo,
    systemUserRef,
} = vi.hoisted(() => ({
    runViewMock: vi.fn(),
    initiateAuthorizationFlowMock: vi.fn(),
    revokeCredentialsMock: vi.fn(),
    getImpersonationSessionMock: vi.fn(() => null),
    mockConfigInfo: {
        publicUrl: 'https://api.example.com',
        cors: { allowedOrigins: ['*'] as string[] },
    },
    systemUserRef: { current: null as { ID: string; Email: string; Name: string } | null },
}));

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    const passthrough = () => (target: unknown) => target;
    return {
        Resolver: passthrough,
        Mutation: noop,
        Query: noop,
        Subscription: noop,
        Arg: noop,
        Args: noop,
        Ctx: noop,
        Root: noop,
        PubSub: noop,
        ObjectType: passthrough,
        InputType: passthrough,
        ArgsType: passthrough,
        Field: noop,
        Directive: noop,
        UseMiddleware: noop,
        registerEnumType: () => undefined,
        Float: Number,
        Int: Number,
        ID: String,
        AuthorizationError: class AuthorizationError extends Error {},
    };
});

vi.mock('../../config.js', () => ({
    configInfo: mockConfigInfo,
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogStatus: vi.fn(),
        LogStatusEx: vi.fn(),
        LogError: vi.fn(),
        RunView: class MockRunView {
            public RunView(...args: unknown[]): Promise<unknown> {
                return runViewMock(...args);
            }
        },
    };
});

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return {
        ...actual,
        UserCache: {
            get Users() {
                return [];
            },
            Instance: {
                GetSystemUser: () => systemUserRef.current,
            },
        },
    };
});

vi.mock('@memberjunction/ai-mcp-client', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-mcp-client')>();
    return {
        ...actual,
        OAuthManager: class MockOAuthManager {
            public initiateAuthorizationFlow(...args: unknown[]): Promise<unknown> {
                return initiateAuthorizationFlowMock(...args);
            }
            public getConnectionStatus = vi.fn();
            public getAccessToken = vi.fn();
        },
        TokenManager: class MockTokenManager {
            public revokeCredentials(...args: unknown[]): Promise<unknown> {
                return revokeCredentialsMock(...args);
            }
        },
    };
});

vi.mock('../../auth/impersonationGuard.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../auth/impersonationGuard.js')>();
    return {
        ...actual,
        GetImpersonationSession: (...args: unknown[]) => getImpersonationSessionMock(...args),
    };
});

import { WellKnownUserSource, type DatabaseProviderBase, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { MCPClientManager } from '@memberjunction/ai-mcp-client';
import {
    ResourcePermissionEngine,
    UserViewEngine,
    type MJUserViewEntityExtended,
} from '@memberjunction/core-entities';
import {
    MCPResolver,
    MCPOAuthEventFilter,
    PublishMCPOAuthEvent,
    type MCPOAuthEventPayload,
} from '../MCPResolver.js';
import {
    MatchesIntegrationSubscription,
    type IntegrationProgressTopicPayload,
} from '../IntegrationProgressResolver.js';
import {
    ExecuteRemoteOperationResolver,
    RemoteOperationProgressFilter,
    type RemoteOperationProgressTopicPayload,
} from '../ExecuteRemoteOperationResolver.js';
import { IsRefusedToImpersonationSessions, IsRefusedToScopeLimitedPrincipals } from '../../auth/scopeLimitedAccess.js';
import type { AppContext, UserPayload } from '../../types.js';
import type { RunViewByIDInput, RunViewByNameInput } from '../../generic/RunViewResolver.js';
import type { RunViewGenericParams } from '../../generic/ResolverBase.js';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const SYSTEM_ID = '33333333-3333-4333-8333-333333333333';
const CONN_ID = '44444444-4444-4444-8444-444444444444';
const SERVER_ID = '55555555-5555-4555-8555-555555555555';
const VIEW_ALICE_ID = '66666666-6666-4666-8666-666666666666';
const VIEW_BOB_ID = '77777777-7777-4777-8777-777777777777';
const VIEW_SHARED_ID = '88888888-8888-4888-8888-888888888888';
const RESOURCE_TYPE_USER_VIEWS_ID = '99999999-9999-4999-8999-999999999999';

const ALICE: UserInfo = { ID: ALICE_ID, Email: 'alice@example.com', Name: 'Alice', Type: 'User' } as UserInfo;
const BOB: UserInfo = { ID: BOB_ID, Email: 'bob@example.com', Name: 'Bob', Type: 'User' } as UserInfo;
const SYSTEM: UserInfo = { ID: SYSTEM_ID, Email: 'system@example.com', Name: 'System', Type: 'Owner' } as UserInfo;

function makeCtx(user: UserInfo | undefined, isSystemUser = false): AppContext {
    return {
        providers: [],
        dataSources: [],
        dataSource: {} as AppContext['dataSource'],
        userPayload: {
            email: user?.Email ?? '',
            userRecord: user,
            sessionId: 'sess-1',
            isSystemUser,
        },
    } as unknown as AppContext;
}

describe('MCPResolver — F-11 OAuth Hardening & F-12 Subscription Principal Scoping', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        systemUserRef.current = SYSTEM;
        getImpersonationSessionMock.mockReturnValue(null);
        mockConfigInfo.publicUrl = 'https://api.example.com';
        mockConfigInfo.cors.allowedOrigins = ['https://app.example.com'];
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('F-12: onMCPOAuthEvent owner scoping', () => {
        const samplePayload: MCPOAuthEventPayload = {
            eventType: 'AUTHORIZATION_REQUIRED',
            connectionId: CONN_ID,
            ownerKey: ALICE_ID,
            timestamp: new Date().toISOString(),
            authorizationUrl: 'https://idp.example.com/authorize?state=s1',
            stateParameter: 's1',
        };

        it('delivers only to the matching authenticated owner and blocks other users', () => {
            expect(MCPOAuthEventFilter({ payload: samplePayload, context: makeCtx(ALICE) })).toBe(true);
            expect(MCPOAuthEventFilter({ payload: samplePayload, context: makeCtx(BOB) })).toBe(false);
        });

        it('fails closed when ownerKey, subscriber, or full session is missing/restricted', () => {
            expect(MCPOAuthEventFilter({ payload: { ...samplePayload, ownerKey: '' }, context: makeCtx(ALICE) })).toBe(false);
            expect(MCPOAuthEventFilter({ payload: samplePayload, context: makeCtx(undefined) })).toBe(false);

            const anonAlice = { ...ALICE, IsMagicLinkAnonymous: true } as UserInfo;
            expect(MCPOAuthEventFilter({ payload: samplePayload, context: makeCtx(anonAlice) })).toBe(false);

            getImpersonationSessionMock.mockReturnValueOnce({ isImpersonating: true });
            expect(MCPOAuthEventFilter({ payload: samplePayload, context: makeCtx(ALICE) })).toBe(false);
        });

        it('PublishMCPOAuthEvent refuses to publish when no ownerKey/ownerUserId is supplied', async () => {
            const publish = vi.fn(async () => undefined);
            const pubSub = { publish } as unknown as PubSubEngine;

            await PublishMCPOAuthEvent(pubSub, {
                eventType: 'AUTHORIZATION_REQUIRED',
                connectionId: CONN_ID,
            });
            expect(publish).not.toHaveBeenCalled();

            await PublishMCPOAuthEvent(pubSub, {
                eventType: 'AUTHORIZATION_REQUIRED',
                connectionId: CONN_ID,
                ownerUserId: ALICE_ID,
            });
            expect(publish).toHaveBeenCalledTimes(1);
            expect(publish).toHaveBeenCalledWith(
                'MCP_OAUTH_EVENTS',
                expect.objectContaining({ ownerKey: ALICE_ID, connectionId: CONN_ID }),
            );
        });

        it('onMCPOAuthEvent strips internal ownerKey from GraphQL notification output', () => {
            const resolver = new MCPResolver();
            const notification = resolver.onMCPOAuthEvent(samplePayload);
            expect('ownerKey' in notification).toBe(false);
            expect(notification.ConnectionID).toBe(CONN_ID);
            expect(notification.EventType).toBe('AUTHORIZATION_REQUIRED');
        });
    });

    describe('F-11: Principal guards, UUID validation, state ownership, and redirect allowlist', () => {
        it('registers @RefuseScopeLimitedPrincipals and @RefuseImpersonationSessions on MCP OAuth operations', () => {
            for (const op of ['InitiateMCPOAuth', 'RevokeMCPOAuth', 'RefreshMCPOAuthToken', 'GetMCPOAuthStatus', 'GetMCPOAuthConnectionStatus', 'onMCPOAuthEvent']) {
                expect(IsRefusedToScopeLimitedPrincipals(MCPResolver, op)).toBe(true);
                expect(IsRefusedToImpersonationSessions(MCPResolver, op)).toBe(true);
            }
        });

        it('rejects scope-limited and impersonated callers on InitiateMCPOAuth and RevokeMCPOAuth', async () => {
            const resolver = new MCPResolver();
            const anonUser = { ...ALICE, IsMagicLinkAnonymous: true } as UserInfo;

            const anonInit = await resolver.InitiateMCPOAuth({ ConnectionID: CONN_ID }, makeCtx(anonUser));
            expect(anonInit.Success).toBe(false);
            expect(anonInit.ErrorMessage).toContain('scope-limited');

            getImpersonationSessionMock.mockReturnValue({ isImpersonating: true });
            const impInit = await resolver.InitiateMCPOAuth({ ConnectionID: CONN_ID }, makeCtx(ALICE));
            expect(impInit.Success).toBe(false);
            expect(impInit.ErrorMessage).toContain('impersonation');

            const impRevoke = await resolver.RevokeMCPOAuth({ ConnectionID: CONN_ID }, makeCtx(ALICE));
            expect(impRevoke.Success).toBe(false);
            expect(impRevoke.ErrorMessage).toContain('impersonation');
            expect(revokeCredentialsMock).not.toHaveBeenCalled();
        });

        it('rejects non-UUID ConnectionID on InitiateMCPOAuth and RevokeMCPOAuth', async () => {
            const resolver = new MCPResolver();
            const badId = "1' OR '1'='1";

            const initRes = await resolver.InitiateMCPOAuth({ ConnectionID: badId }, makeCtx(ALICE));
            expect(initRes.Success).toBe(false);
            expect(initRes.ErrorMessage).toContain('UUID');

            const revokeRes = await resolver.RevokeMCPOAuth({ ConnectionID: badId }, makeCtx(ALICE));
            expect(revokeRes.Success).toBe(false);
            expect(revokeRes.ErrorMessage).toContain('UUID');
            expect(runViewMock).not.toHaveBeenCalled();
        });

        it('rejects javascript: and non-allowlisted FrontendCallbackUrl even when CORS allowedOrigins is ["*"]', async () => {
            mockConfigInfo.cors.allowedOrigins = ['*'];
            const resolver = new MCPResolver();
            vi.spyOn(resolver as unknown as { CheckAPIKeyScopeAuthorization: () => Promise<void> }, 'CheckAPIKeyScopeAuthorization').mockResolvedValue(undefined);

            const jsRes = await resolver.InitiateMCPOAuth(
                { ConnectionID: CONN_ID, FrontendCallbackUrl: 'javascript:alert(1)' },
                makeCtx(ALICE),
            );
            expect(jsRes.Success).toBe(false);
            expect(jsRes.ErrorMessage).toContain('not an allowed redirect target');

            const evilRes = await resolver.InitiateMCPOAuth(
                { ConnectionID: CONN_ID, FrontendCallbackUrl: 'https://evil.test/steal' },
                makeCtx(ALICE),
            );
            expect(evilRes.Success).toBe(false);
            expect(evilRes.ErrorMessage).toContain('not an allowed redirect target');
            expect(initiateAuthorizationFlowMock).not.toHaveBeenCalled();
        });

        it('allows explicitly allowlisted FrontendCallbackUrl on InitiateMCPOAuth', async () => {
            mockConfigInfo.cors.allowedOrigins = ['https://app.example.com'];
            const resolver = new MCPResolver();
            vi.spyOn(resolver as unknown as { CheckAPIKeyScopeAuthorization: () => Promise<void> }, 'CheckAPIKeyScopeAuthorization').mockResolvedValue(undefined);
            runViewMock
                .mockResolvedValueOnce({ Success: true, Results: [{ MCPServerID: SERVER_ID }] })
                .mockResolvedValueOnce({
                    Success: true,
                    Results: [{ OAuthIssuerURL: 'https://idp.example.com', OAuthRequirePKCE: true }],
                });
            initiateAuthorizationFlowMock.mockResolvedValueOnce({
                success: true,
                authorizationUrl: 'https://idp.example.com/authorize?state=s1',
                stateParameter: 's1',
            });

            const res = await resolver.InitiateMCPOAuth(
                { ConnectionID: CONN_ID, FrontendCallbackUrl: 'https://app.example.com/mcp/cb' },
                makeCtx(ALICE),
            );
            expect(res.Success).toBe(true);
            expect(initiateAuthorizationFlowMock).toHaveBeenCalledTimes(1);
        });

        it('GetMCPOAuthStatus refuses another user state and omits CodeVerifier from queried Fields', async () => {
            const resolver = new MCPResolver();
            runViewMock.mockResolvedValueOnce({
                Success: true,
                Results: [{
                    ID: 'state-row-1',
                    MCPServerConnectionID: CONN_ID,
                    UserID: ALICE_ID,
                    Status: 'Pending',
                    InitiatedAt: new Date(),
                    CompletedAt: null,
                    ErrorCode: null,
                    ErrorDescription: null,
                }],
            });

            const bobStatus = await resolver.GetMCPOAuthStatus({ StateParameter: 'alice-state' }, makeCtx(BOB));
            expect(bobStatus.Success).toBe(false);
            expect(bobStatus.ErrorMessage).toContain('not found');

            const queryArgs = runViewMock.mock.calls[0]?.[0] as { Fields?: string[] };
            expect(queryArgs?.Fields).toBeDefined();
            expect(queryArgs?.Fields).not.toContain('CodeVerifier');
        });

        it('P1-9: RevokeMCPOAuth checks connection read/execute permission and disconnects the user cached OAuth2 transport immediately', async () => {
            const resolver = new MCPResolver();
            vi.spyOn(resolver as unknown as { CheckAPIKeyScopeAuthorization: () => Promise<void> }, 'CheckAPIKeyScopeAuthorization').mockResolvedValue(undefined);
            const permSpy = vi.spyOn(MCPClientManager.Instance, 'CheckConnectionPermission');
            const disconnectSpy = vi.spyOn(MCPClientManager.Instance, 'disconnect').mockResolvedValue(undefined);

            // 1. Caller cannot read the connection -> denied before revoking or disconnecting
            runViewMock.mockResolvedValueOnce({ Success: true, Results: [] });
            const noReadRes = await resolver.RevokeMCPOAuth({ ConnectionID: CONN_ID }, makeCtx(BOB));
            expect(noReadRes.Success).toBe(false);
            expect(noReadRes.ErrorMessage).toMatch(/not found|access denied/i);
            expect(revokeCredentialsMock).not.toHaveBeenCalled();
            expect(disconnectSpy).not.toHaveBeenCalled();

            // 2. Caller can read connection metadata, but lacks execute permission -> denied before revoking or disconnecting
            runViewMock
                .mockResolvedValueOnce({ Success: true, Results: [{ MCPServerID: SERVER_ID }] })
                .mockResolvedValueOnce({ Success: true, Results: [{ OAuthIssuerURL: 'https://idp.example.com' }] });
            permSpy.mockResolvedValueOnce(false);
            const noExecRes = await resolver.RevokeMCPOAuth({ ConnectionID: CONN_ID }, makeCtx(BOB));
            expect(noExecRes.Success).toBe(false);
            expect(noExecRes.ErrorMessage).toMatch(/Permission denied/i);
            expect(revokeCredentialsMock).not.toHaveBeenCalled();
            expect(disconnectSpy).not.toHaveBeenCalled();

            // 3. Authorized caller -> revokes credentials AND evicts cached OAuth2 transport via disconnect
            runViewMock
                .mockResolvedValueOnce({ Success: true, Results: [{ MCPServerID: SERVER_ID }] })
                .mockResolvedValueOnce({ Success: true, Results: [{ OAuthIssuerURL: 'https://idp.example.com' }] });
            permSpy.mockResolvedValueOnce(true);
            revokeCredentialsMock.mockResolvedValueOnce(undefined);

            const okRes = await resolver.RevokeMCPOAuth({ ConnectionID: CONN_ID, Reason: 'User disconnected' }, makeCtx(ALICE));
            expect(okRes.Success).toBe(true);
            expect(permSpy).toHaveBeenCalledWith(CONN_ID, ALICE, 'execute');
            expect(revokeCredentialsMock).toHaveBeenCalledWith(CONN_ID, ALICE);
            expect(disconnectSpy).toHaveBeenCalledWith(CONN_ID, { contextUser: ALICE, force: true });
        });
    });
});

/**
 * M10: ResolverBase User View authorization tests (exercised via MCPResolver, which extends ResolverBase).
 * Verifies RunViewByIDGeneric, RunViewByNameGeneric, RunViewsGeneric, and SaveViewResults authorization
 * against cached UserViewEngine instances so private views cannot be read or mutated cross-user.
 */
describe('M10: ResolverBase saved User View authorization', () => {
    const pubSub = { publish: vi.fn() } as unknown as PubSubEngine;

    function makeView(overrides: Partial<MJUserViewEntityExtended> & { ID: string; Name: string; UserID: string }): MJUserViewEntityExtended {
        return {
            EntityID: 'entity-widgets',
            Entity: 'Widgets',
            IsShared: false,
            WhereClause: 'Status = 1',
            GridState: null,
            SortState: null,
            ...overrides,
        } as unknown as MJUserViewEntityExtended;
    }

    function makeProvider(runViewSpy: ReturnType<typeof vi.fn>): DatabaseProviderBase {
        const entityMeta = {
            ID: 'entity-widgets',
            Name: 'Widgets',
            PrimaryKeys: [{ Name: 'ID', CodeName: 'ID' }],
            Fields: [
                { Name: 'ID', CodeName: 'ID', AllowInView: true, DefaultInView: true, IsBinaryFieldType: false },
                { Name: 'Name', CodeName: 'Name', AllowInView: true, DefaultInView: true, IsBinaryFieldType: false },
            ],
            EncryptedFields: [],
            GetUserPermisions: () => ({ CanRead: true }),
        };
        return {
            Entities: [entityMeta],
            EntityByName: () => entityMeta,
            EntityByID: () => entityMeta,
            RunView: runViewSpy,
            GetEntityObject: vi.fn(async () => ({
                Load: vi.fn(async () => false),
            })),
        } as unknown as DatabaseProviderBase;
    }

    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u?.ID && u.ID === SYSTEM_ID),
        );
        vi.spyOn(ResourcePermissionEngine.Instance, 'ResourceTypes', 'get').mockReturnValue([
            { ID: RESOURCE_TYPE_USER_VIEWS_ID, Entity: 'MJ: User Views' } as never,
        ]);
        vi.spyOn(ResourcePermissionEngine.Instance, 'GetUserResourcePermissionLevel').mockReturnValue(null);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('RunViewByIDGeneric denies Bob from executing Alice private cached view, and allows Alice and shared/granted views', async () => {
        const alicePrivate = makeView({ ID: VIEW_ALICE_ID, Name: 'Secret Pipeline', UserID: ALICE_ID, IsShared: false });
        const sharedView = makeView({ ID: VIEW_SHARED_ID, Name: 'Shared Pipeline', UserID: ALICE_ID, IsShared: true });

        vi.spyOn(UserViewEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(UserViewEngine.Instance, 'GetViewById').mockImplementation((id: string) =>
            id === VIEW_ALICE_ID ? alicePrivate : id === VIEW_SHARED_ID ? sharedView : undefined,
        );

        const runViewSpy = vi.fn(async (_p: RunViewParams) => ({
            Success: true,
            Results: [{ ID: 'w-1', Name: 'Row' }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        }));
        const provider = makeProvider(runViewSpy);
        const resolver = new MCPResolver();

        // Bob cannot execute Alice's private view
        const bobBlocked = await resolver.RunViewByIDGeneric(
            { ViewID: VIEW_ALICE_ID } as RunViewByIDInput,
            provider,
            { email: BOB.Email, userRecord: BOB } as UserPayload,
            pubSub,
        );
        expect(bobBlocked).toBeNull();
        expect(runViewSpy).not.toHaveBeenCalled();

        // Alice can execute her own private view
        const aliceAllowed = await resolver.RunViewByIDGeneric(
            { ViewID: VIEW_ALICE_ID } as RunViewByIDInput,
            provider,
            { email: ALICE.Email, userRecord: ALICE } as UserPayload,
            pubSub,
        );
        expect(aliceAllowed?.Success).toBe(true);
        expect(runViewSpy).toHaveBeenCalledTimes(1);

        // Bob CAN execute Alice's shared view
        const bobShared = await resolver.RunViewByIDGeneric(
            { ViewID: VIEW_SHARED_ID } as RunViewByIDInput,
            provider,
            { email: BOB.Email, userRecord: BOB } as UserPayload,
            pubSub,
        );
        expect(bobShared?.Success).toBe(true);
        expect(runViewSpy).toHaveBeenCalledTimes(2);
    });

    it('RunViewByNameGeneric prefers caller own view, falls back to shared view, and never executes another user private view', async () => {
        const alicePrivate = makeView({ ID: VIEW_ALICE_ID, Name: 'My View', UserID: ALICE_ID, IsShared: false });
        const bobOwn = makeView({ ID: VIEW_BOB_ID, Name: 'My View', UserID: BOB_ID, IsShared: false });
        const aliceOnlyPrivate = makeView({ ID: VIEW_SHARED_ID, Name: 'Alice Only', UserID: ALICE_ID, IsShared: false });

        vi.spyOn(UserViewEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(UserViewEngine.Instance, 'AllViews', 'get').mockReturnValue([alicePrivate, bobOwn, aliceOnlyPrivate]);

        const capturedParams: RunViewParams[] = [];
        const runViewSpy = vi.fn(async (p: RunViewParams) => {
            capturedParams.push(p);
            return {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        });
        const provider = makeProvider(runViewSpy);
        const resolver = new MCPResolver();

        // Bob requesting 'My View' resolves Bob's own view even though Alice's view appears earlier in AllViews
        const bobOwnRes = await resolver.RunViewByNameGeneric(
            { ViewName: 'My View' } as RunViewByNameInput,
            provider,
            { email: BOB.Email, userRecord: BOB } as UserPayload,
            pubSub,
        );
        expect(bobOwnRes?.Success).toBe(true);
        expect(capturedParams[0]?.ViewEntity?.ID).toBe(VIEW_BOB_ID);

        // Bob requesting 'Alice Only' is denied
        const bobDenied = await resolver.RunViewByNameGeneric(
            { ViewName: 'Alice Only' } as RunViewByNameInput,
            provider,
            { email: BOB.Email, userRecord: BOB } as UserPayload,
            pubSub,
        );
        expect(bobDenied).toBeNull();
        expect(runViewSpy).toHaveBeenCalledTimes(1);
    });

    it('RunViewGenericInternal denies SaveViewResults for read-only viewer on a shared view, and allows Edit/Owner grant or owner', async () => {
        const sharedView = makeView({ ID: VIEW_SHARED_ID, Name: 'Shared Pipeline', UserID: ALICE_ID, IsShared: true });

        vi.spyOn(UserViewEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(UserViewEngine.Instance, 'GetViewById').mockReturnValue(sharedView);

        const runViewSpy = vi.fn(async () => ({
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        }));
        const provider = makeProvider(runViewSpy);
        const resolver = new MCPResolver();

        // Bob has read access via IsShared=true, NOT Edit permission -> SaveViewResults MUST fail closed
        const bobSaveDenied = await resolver.RunViewByIDGeneric(
            { ViewID: VIEW_SHARED_ID, SaveViewResults: true } as RunViewByIDInput,
            provider,
            { email: BOB.Email, userRecord: BOB } as UserPayload,
            pubSub,
        );
        expect(bobSaveDenied?.Success).toBe(false);
        expect(bobSaveDenied?.ErrorMessage).toContain('cannot save view results');
        expect(runViewSpy).not.toHaveBeenCalled();

        // Grant Bob 'Edit' permission -> SaveViewResults now succeeds
        vi.spyOn(ResourcePermissionEngine.Instance, 'GetUserResourcePermissionLevel').mockReturnValue('Edit');
        const bobSaveAllowed = await resolver.RunViewByIDGeneric(
            { ViewID: VIEW_SHARED_ID, SaveViewResults: true } as RunViewByIDInput,
            provider,
            { email: BOB.Email, userRecord: BOB } as UserPayload,
            pubSub,
        );
        expect(bobSaveAllowed?.Success).toBe(true);
        expect(runViewSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects IsShared and seeded system views for scope-limited principals and blocks anonymous guests', async () => {
        const SEEDED_VIEW_ID = 'f0b4d1b4-1f45-4c8d-98f6-25614a092427';
        const sharedView = makeView({ ID: VIEW_SHARED_ID, Name: 'Shared Pipeline', UserID: ALICE_ID, IsShared: true });
        const seededView = makeView({ ID: SEEDED_VIEW_ID, Name: 'Seeded System View', UserID: SYSTEM_ID, IsShared: false });
        const aliceOwn = makeView({ ID: VIEW_ALICE_ID, Name: 'Alice Own', UserID: ALICE_ID, IsShared: false });

        vi.spyOn(UserViewEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(UserViewEngine.Instance, 'GetViewById').mockImplementation((id: string) => {
            if (id === VIEW_SHARED_ID) return sharedView;
            if (id === SEEDED_VIEW_ID) return seededView;
            if (id === VIEW_ALICE_ID) return aliceOwn;
            return undefined;
        });

        const runViewSpy = vi.fn(async () => ({
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        }));
        const provider = makeProvider(runViewSpy);
        const resolver = new MCPResolver();

        const scopedAlice = { ...ALICE, MagicLinkScope: { ResourceID: 'res-1' } } as UserInfo;
        const apiKeyScopedBob = { ...BOB, APIKeyRowFilters: [{ EntityName: 'Widgets', Filter: '1=0' }] } as unknown as UserInfo;
        const anonGuest = { ...ALICE, IsMagicLinkAnonymous: true } as UserInfo;

        // Scope-limited principals MUST NOT access IsShared or seeded system views
        expect(await resolver.RunViewByIDGeneric({ ViewID: VIEW_SHARED_ID } as RunViewByIDInput, provider, { email: BOB.Email, userRecord: apiKeyScopedBob } as UserPayload, pubSub)).toBeNull();
        expect(await resolver.RunViewByIDGeneric({ ViewID: SEEDED_VIEW_ID } as RunViewByIDInput, provider, { email: ALICE.Email, userRecord: scopedAlice } as UserPayload, pubSub)).toBeNull();
        // Anonymous guest cannot even execute a view matching its synthetic UserID
        expect(await resolver.RunViewByIDGeneric({ ViewID: VIEW_ALICE_ID } as RunViewByIDInput, provider, { email: ALICE.Email, userRecord: anonGuest } as UserPayload, pubSub)).toBeNull();
        expect(runViewSpy).not.toHaveBeenCalled();

        // Non-anonymous scope-limited principal CAN still run its own explicitly owned view
        const ownAllowed = await resolver.RunViewByIDGeneric(
            { ViewID: VIEW_ALICE_ID } as RunViewByIDInput,
            provider,
            { email: ALICE.Email, userRecord: scopedAlice } as UserPayload,
            pubSub,
        );
        expect(ownAllowed?.Success).toBe(true);
        expect(runViewSpy).toHaveBeenCalledTimes(1);
    });

    it('RunViewsGenericInternal enforces per-slot saved view read & SaveViewResults authorization in batch execution', async () => {
        const alicePrivate = makeView({ ID: VIEW_ALICE_ID, Name: 'Alice Private', UserID: ALICE_ID, IsShared: false });
        const sharedView = makeView({ ID: VIEW_SHARED_ID, Name: 'Shared Pipeline', UserID: ALICE_ID, IsShared: true });

        const runViewsSpy = vi.fn(async (params: RunViewParams[]) =>
            params.map(() => ({
                Success: true,
                Results: [{ ID: 'w-1', Name: 'Row' }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            })),
        );
        const provider = {
            ...makeProvider(vi.fn()),
            RunViews: runViewsSpy,
        } as unknown as DatabaseProviderBase;
        const resolver = new MCPResolver() as unknown as {
            RunViewsGenericInternal(params: RunViewGenericParams[]): Promise<Array<{ Success: boolean; ErrorMessage?: string }>>;
        };
        const bobPayload = { email: BOB.Email, userRecord: BOB } as UserPayload;

        const batchResults = await resolver.RunViewsGenericInternal([
            { viewInfo: alicePrivate, provider, userPayload: bobPayload },
            { viewInfo: sharedView, provider, userPayload: bobPayload, saveViewResults: true },
            { viewInfo: sharedView, provider, userPayload: bobPayload, saveViewResults: false },
        ]);

        expect(batchResults).toHaveLength(3);
        expect(batchResults[0]?.Success).toBe(false);
        expect(batchResults[0]?.ErrorMessage).toMatch(/access denied/i);
        expect(batchResults[1]?.Success).toBe(false);
        expect(batchResults[1]?.ErrorMessage).toContain('cannot save view results');
        expect(batchResults[2]?.Success).toBe(true);
        // Only the 1 authorized slot should reach provider.RunViews
        expect(runViewsSpy).toHaveBeenCalledTimes(1);
        expect(runViewsSpy.mock.calls[0]?.[0]).toHaveLength(1);
    });
});

describe('P2-2 & P2-3: IntegrationProgressResolver & ExecuteRemoteOperationResolver subscription hardening', () => {
    function makeIntegrationContext(user: UserInfo | undefined, canReadRuns = true, isSystemUser = false): AppContext {
        const fakeProvider = {
            EntityByName: () => ({
                GetUserPermisions: () => ({ CanRead: canReadRuns }),
            }),
        };
        return {
            providers: [{ type: 'Read-Only', provider: fakeProvider }],
            dataSources: [],
            dataSource: {} as AppContext['dataSource'],
            userPayload: {
                email: user?.Email ?? '',
                userRecord: user,
                sessionId: 'sess-1',
                isSystemUser,
            },
        } as unknown as AppContext;
    }

    beforeEach(() => {
        vi.clearAllMocks();
        getImpersonationSessionMock.mockReturnValue(null);
    });

    it('P2-2: IntegrationProgressResolver uses .every() on CompanyIntegrationIDs and requires Owner/System role for topic-only or unscoped payloads', () => {
        const ownerUser = { ...ALICE, Type: 'Owner' } as UserInfo;
        const systemRoleUser = { ...BOB, Type: 'User', UserRoles: [{ Role: 'System' }] } as unknown as UserInfo;

        // Multi-connector payload must NOT leak to a subscriber filtered to only one connector
        const multiConnectorPayload: IntegrationProgressTopicPayload = {
            RunID: 'run-1',
            CompanyIntegrationID: 'ci-1',
            CompanyIntegrationIDs: ['ci-1', 'ci-secret-2'],
            Kind: 'SyncRun',
            Topic: 'Sync',
            EventType: 'Progress',
            Seq: 1,
            Message: 'syncing',
            Level: 'Info',
        };
        expect(
            MatchesIntegrationSubscription(multiConnectorPayload, { companyIntegrationID: 'ci-1' }, makeIntegrationContext(ALICE))
        ).toBe(false);

        // Single-connector payload matching exact subscribed connector succeeds for authorized reader
        const singleConnectorPayload: IntegrationProgressTopicPayload = {
            ...multiConnectorPayload,
            CompanyIntegrationIDs: ['ci-1'],
        };
        expect(
            MatchesIntegrationSubscription(singleConnectorPayload, { companyIntegrationID: 'ci-1' }, makeIntegrationContext(ALICE))
        ).toBe(true);

        // Topic-only subscription requires Owner or System role unless payload.OwnerUserID matches caller
        expect(
            MatchesIntegrationSubscription(singleConnectorPayload, { topic: 'Sync' }, makeIntegrationContext(ALICE))
        ).toBe(false);
        expect(
            MatchesIntegrationSubscription(singleConnectorPayload, { topic: 'Sync' }, makeIntegrationContext(ownerUser))
        ).toBe(true);
        expect(
            MatchesIntegrationSubscription(singleConnectorPayload, { topic: 'Sync' }, makeIntegrationContext(systemRoleUser))
        ).toBe(true);
        expect(
            MatchesIntegrationSubscription(
                { ...singleConnectorPayload, OwnerUserID: ALICE_ID },
                { topic: 'Sync' },
                makeIntegrationContext(ALICE),
            )
        ).toBe(true);

        // Unscoped payload (no CompanyIntegrationID and no OwnerUserID) requires Owner/System role even when filtered by runID
        const unscopedPayload: IntegrationProgressTopicPayload = {
            RunID: 'run-global',
            Kind: 'RSU',
            Topic: 'RSU',
            EventType: 'Progress',
            Seq: 1,
            Message: 'global rsu',
            Level: 'Info',
        };
        expect(
            MatchesIntegrationSubscription(unscopedPayload, { runID: 'run-global' }, makeIntegrationContext(ALICE))
        ).toBe(false);
        expect(
            MatchesIntegrationSubscription(unscopedPayload, { runID: 'run-global' }, makeIntegrationContext(ownerUser))
        ).toBe(true);
    });

    it('P2-3: ExecuteRemoteOperationResolver refuses impersonation sessions on RemoteOperationProgress', () => {
        expect(IsRefusedToImpersonationSessions(ExecuteRemoteOperationResolver, 'RemoteOperationProgress')).toBe(true);

        const payload: RemoteOperationProgressTopicPayload = {
            ChannelId: 'chan-1',
            ProgressJSON: '{"percent":50}',
            OwnerKey: ALICE_ID.toLowerCase(),
        };
        const ctx = makeCtx(ALICE);

        expect(RemoteOperationProgressFilter({ payload, args: { channelId: 'chan-1' }, context: ctx })).toBe(true);

        getImpersonationSessionMock.mockReturnValueOnce({ isImpersonating: true });
        expect(RemoteOperationProgressFilter({ payload, args: { channelId: 'chan-1' }, context: ctx })).toBe(false);
    });
});
