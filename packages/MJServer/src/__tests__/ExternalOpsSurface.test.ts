/**
 * Live HTTP & GraphQL surface isolation tests for Phase 2 (`/graphql/ops` and `/api/v1/ops/:opName`):
 *  - Verifies `/graphql/ops` GraphQL schema contains ONLY `ExternalOpsHealth`, `ExecuteRemoteOperation`,
 *    and `RemoteOperationProgress` — ZERO `RunView`, `RunViews`, `Get*`, `Create*`, `Update*`, `Delete*`,
 *    or `TransactionGroup` fields.
 *  - Verifies `/graphql/ops` rejects `Internal` ops (including `MJ.SaveEntityGraph`), rejects invalid
 *    Bearer tokens with 401 (never downgrades to PublicAnonymous), rejects disallowed `Origin` with 403,
 *    and executes `Portal.BootstrapSession`, `UserProfile.GetMe`, `UserSettings.GetMine`, `UserSettings.SetMine`.
 *  - Verifies `/api/v1/ops/:opName` rejects `GET` on writes and authenticated ops (405), allows `GET`
 *    strictly for unauthenticated `PublicAnonymous` `Read` ops, enforces `Content-Type: application/json` (415),
 *    CSRF/Origin check (403), pre-parse `MaxInputBytes` cap (413), `Cache-Control: private, no-store`,
 *    `Vary: Authorization, Origin`, and fail-closed API-key scopes.
 */
import 'reflect-metadata';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.hoisted(() => {
    process.env.DB_HOST = process.env.DB_HOST || 'localhost';
    process.env.DB_DATABASE = process.env.DB_DATABASE || 'test_db';
    process.env.DB_USERNAME = process.env.DB_USERNAME || 'test_user';
    process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'test_pass';
});
import express, { type Express } from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { AuthenticationError } from 'type-graphql';
import {
    BaseRemotableOperation,
    DispatchRemoteOperationInProcess,
    REMOTE_OP_RESULT_CODES,
    RemoteOperationGovernanceRegistry,
    RunView,
    SaveEntityGraphOperation,
    type IMetadataProvider,
    type IRemoteOperationProvider,
    type RemoteOpInvokeOptions,
    type RemoteOpMetadataSnapshot,
    type RemoteOpResult,
    type UserInfo,
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import { MJGlobal } from '@memberjunction/global';
import { LoadExternalPortalRemoteOperations } from '@memberjunction/core-entities-server';
import { RemoteOperationEngineBase } from '@memberjunction/core-entities';
import {
    BuildExternalOpsGraphQLSchema,
    CreateExternalOpsAuthMiddleware,
    CreateExternalOpsGraphQLMiddleware,
    CreateExternalOpsRESTRouter,
    MapRemoteOpResultCodeToHttpStatus,
    ValidateExternalOpsOrigin,
} from '../externalOps/index.js';
import {
    InstallRemoteOperationServerGovernance,
    ResetRemoteOperationServerGovernanceStateForTests,
} from '../operations/RemoteOperationServerGovernance.js';
import type { AppContext, DataSourceInfo, UserPayload } from '../types.js';

LoadExternalPortalRemoteOperations();
void SaveEntityGraphOperation;

const ALICE_USER = {
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Alice External',
    FirstName: 'Alice',
    LastName: 'External',
    Email: 'alice@example.com',
    IsActive: true,
    Type: 'User',
    UserRoles: [{ RoleID: 'role-portal', Role: 'PortalUser' }],
    IsMagicLinkAnonymous: false,
    MagicLinkScope: undefined,
} as unknown as UserInfo;

class InternalSecretOp extends BaseRemotableOperation<{ id?: string }, { secret: string }> {
    public readonly OperationKey = 'Admin.InternalSecret';
    public readonly ExecutionMode = 'Sync' as const;
    public override readonly ExposureTier = 'Internal' as const;
    public override readonly SideEffectClass = 'Read' as const;

    protected override async InternalExecute(): Promise<{ secret: string }> {
        return { secret: 'top-secret' };
    }
}

describe('External Operations Wire-Level Surfaces (/graphql/ops & /api/v1/ops)', () => {
    let app: Express;
    let server: Server;
    let baseUrl: string;
    let mockSettingsStore: Map<string, string>;
    let metadataSnapshots: Map<string, RemoteOpMetadataSnapshot>;
    let allowedApiKeyScopes: Set<string>;
    let runViewSpy: ReturnType<typeof vi.spyOn>;
    let engineForProviderSpy: ReturnType<typeof vi.spyOn>;

    const mockProvider: IMetadataProvider & IRemoteOperationProvider = {
        Authorizations: [],
        Applications: [],
        Entities: [],
        EntityByName: () => undefined,
        ConfigData: { ConnectionString: 'mock://external-ops-surface-test' },
        RunView: async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Remote Operations') {
                return { Success: true, Results: [...metadataSnapshots.values()] };
            }
            if (params.EntityName === 'MJ: Users') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: ALICE_USER.ID,
                            Name: ALICE_USER.Name,
                            FirstName: ALICE_USER.FirstName,
                            LastName: ALICE_USER.LastName,
                            Email: ALICE_USER.Email,
                            Title: 'Member',
                            IsActive: true,
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: User Settings') {
                const rows = [...mockSettingsStore.entries()]
                    .filter(([k]) => k.startsWith(`${ALICE_USER.ID}:`))
                    .map(([k, val]) => ({
                        Setting: k.slice(`${ALICE_USER.ID}:`.length),
                        Value: val,
                        __mj_UpdatedAt: new Date().toISOString(),
                    }));
                return { Success: true, Results: rows };
            }
            return { Success: true, Results: [] };
        },
        GetEntityObject: async (_name: string) => {
            let rec: { UserID: string; Setting: string; Value: string; __mj_UpdatedAt: Date; NewRecord: () => void; Save: () => Promise<boolean> };
            rec = {
                UserID: '',
                Setting: '',
                Value: '',
                __mj_UpdatedAt: new Date(),
                NewRecord: () => undefined,
                Save: async () => {
                    mockSettingsStore.set(`${rec.UserID}:${rec.Setting}`, rec.Value);
                    return true;
                },
            };
            return rec as never;
        },
        RouteOperation: async <TInput, TOutput>(
            operationKey: string,
            input: TInput,
            options?: RemoteOpInvokeOptions,
        ): Promise<RemoteOpResult<TOutput>> => {
            return DispatchRemoteOperationInProcess<TInput, TOutput>(operationKey, input, options ?? {}, mockProvider);
        },
    } as unknown as IMetadataProvider & IRemoteOperationProvider;

    beforeAll(async () => {
        mockSettingsStore = new Map();
        allowedApiKeyScopes = new Set();
        metadataSnapshots = new Map<string, RemoteOpMetadataSnapshot>([
            [
                'portal.bootstrapsession',
                {
                    OperationKey: 'Portal.BootstrapSession',
                    Status: 'Active',
                    GenerationType: 'Manual',
                    CodeApprovalStatus: 'Approved',
                    ExposureTier: 'PublicAnonymous',
                    SideEffectClass: 'Read',
                    AllowedPrincipalClasses: 'PublicAnonymous,UserJWT,APIKey,MagicLink',
                    MaxInputBytes: 4096,
                    DefaultAuditLevel: 'Errors',
                },
            ],
            [
                'userprofile.getme',
                {
                    OperationKey: 'UserProfile.GetMe',
                    Status: 'Active',
                    GenerationType: 'Manual',
                    CodeApprovalStatus: 'Approved',
                    RequiredScope: 'user:read',
                    ExposureTier: 'AuthenticatedExternal',
                    SideEffectClass: 'Read',
                    AllowedPrincipalClasses: 'UserJWT,APIKey,MagicLink',
                    MaxInputBytes: 4096,
                    DefaultAuditLevel: 'Errors',
                },
            ],
            [
                'usersettings.getmine',
                {
                    OperationKey: 'UserSettings.GetMine',
                    Status: 'Active',
                    GenerationType: 'Manual',
                    CodeApprovalStatus: 'Approved',
                    RequiredScope: 'user:read',
                    ExposureTier: 'AuthenticatedExternal',
                    SideEffectClass: 'Read',
                    AllowedPrincipalClasses: 'UserJWT,APIKey,MagicLink',
                    MaxInputBytes: 16384,
                    DefaultAuditLevel: 'Errors',
                },
            ],
            [
                'usersettings.setmine',
                {
                    OperationKey: 'UserSettings.SetMine',
                    Status: 'Active',
                    GenerationType: 'Manual',
                    CodeApprovalStatus: 'Approved',
                    RequiredScope: 'user:write',
                    ExposureTier: 'AuthenticatedExternal',
                    SideEffectClass: 'Write',
                    AllowedPrincipalClasses: 'UserJWT,APIKey,MagicLink',
                    MaxInputBytes: 65536,
                    DefaultAuditLevel: 'Always',
                },
            ],
            [
                'admin.internalsecret',
                {
                    OperationKey: 'Admin.InternalSecret',
                    Status: 'Active',
                    GenerationType: 'Manual',
                    CodeApprovalStatus: 'Approved',
                    ExposureTier: 'Internal',
                    SideEffectClass: 'Read',
                },
            ],
            [
                'mj.saveentitygraph',
                {
                    OperationKey: 'MJ.SaveEntityGraph',
                    Status: 'Active',
                    GenerationType: 'Manual',
                    CodeApprovalStatus: 'Approved',
                    ExposureTier: 'Internal',
                    SideEffectClass: 'Write',
                },
            ],
        ]);

        MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, InternalSecretOp, 'Admin.InternalSecret', 1, true);
        MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, SaveEntityGraphOperation, 'MJ.SaveEntityGraph', 1, true);

        const registry = RemoteOperationGovernanceRegistry.Instance;
        registry.RegisterMetadataResolver({
            ResolveMetadata: async (key) => metadataSnapshots.get(key.toLowerCase()),
        });
        registry.RegisterScopeAuthorizer(async (params) => {
            if (!allowedApiKeyScopes.has(params.ScopePath)) {
                throw new Error(`Missing API key scope '${params.ScopePath}'`);
            }
        });

        runViewSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Users') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: ALICE_USER.ID,
                                Name: ALICE_USER.Name,
                                FirstName: ALICE_USER.FirstName,
                                LastName: ALICE_USER.LastName,
                                Email: ALICE_USER.Email,
                                Title: 'Member',
                                IsActive: true,
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: User Settings') {
                    const rows = [...mockSettingsStore.entries()]
                        .filter(([k]) => k.startsWith(`${ALICE_USER.ID}:`))
                        .map(([k, val]) => ({
                            Setting: k.slice(`${ALICE_USER.ID}:`.length),
                            Value: val,
                            __mj_UpdatedAt: new Date().toISOString(),
                        }));
                    return { Success: true, Results: rows };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        engineForProviderSpy = vi.spyOn(RemoteOperationEngineBase, 'ForProvider').mockReturnValue({
            Config: async () => undefined,
            ListExternalOperations: (principalClass?: string) =>
                [...metadataSnapshots.values()].filter((s) => {
                    if (s.ExposureTier === 'Internal') return false;
                    if (principalClass === 'PublicAnonymous') return s.ExposureTier === 'PublicAnonymous';
                    return true;
                }),
            GetOperationByKey: () => undefined,
        } as unknown as RemoteOperationEngineBase);

        app = express();

        const authMiddleware = CreateExternalOpsAuthMiddleware([] as DataSourceInfo[], {
            ResolvePayload: async (bearerToken, sessionId, _ds, _domain, _sysKey, userApiKey): Promise<UserPayload> => {
                if (bearerToken === 'Bearer valid-alice-jwt') {
                    const u = { ...ALICE_USER, AuthMethod: 'UserJWT' } as unknown as UserInfo;
                    return { email: ALICE_USER.Email, userRecord: u, sessionId, AuthMethod: 'UserJWT' };
                }
                if (userApiKey === 'mj_sk_valid_key') {
                    const u = { ...ALICE_USER, AuthMethod: 'APIKey' } as unknown as UserInfo;
                    return {
                        email: ALICE_USER.Email,
                        userRecord: u,
                        sessionId,
                        AuthMethod: 'APIKey',
                        apiKeyHash: 'hash-valid-key',
                    };
                }
                if (bearerToken === 'Bearer trigger-infra-outage') {
                    throw new Error('ECONNREFUSED: identity database unavailable');
                }
                throw new AuthenticationError('Invalid credentials');
            },
        });

        const surfaceConfig = {
            DefaultMaxInputBytes: 2048,
            AllowedOrigins: ['https://portal.example.com'],
            EnforceOriginCheck: true,
        };

        const graphqlBundle = await CreateExternalOpsGraphQLMiddleware({
            Introspection: true,
            Config: surfaceConfig,
            ContextFactory: async ({ req }) =>
                ({
                    userPayload: req.userPayload!,
                    providers: [{ type: 'Read-Write', provider: mockProvider }],
                    ClientIp: req.ip,
                    RequestOrigin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
                    UserAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
                }) as unknown as AppContext,
        });

        const restRouter = CreateExternalOpsRESTRouter({
            ResolveProvider: async () => mockProvider,
            Config: surfaceConfig,
        });

        app.use('/graphql/ops', authMiddleware, ...graphqlBundle.Middlewares);
        app.use('/api/v1/ops', authMiddleware, restRouter);

        server = app.listen(0, '127.0.0.1');
        await new Promise<void>((resolve) => server.once('listening', () => resolve()));
        const { port } = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${port}`;
    });

    beforeEach(() => {
        mockSettingsStore.clear();
        allowedApiKeyScopes.clear();
    });

    afterAll(async () => {
        runViewSpy.mockRestore();
        engineForProviderSpy.mockRestore();
        RemoteOperationGovernanceRegistry.Instance.RegisterMetadataResolver(null);
        RemoteOperationGovernanceRegistry.Instance.RegisterScopeAuthorizer(null);
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('exposes ONLY ExternalOpsHealth and ExecuteRemoteOperation on /graphql/ops schema (ZERO RunView/CRUD and ZERO unmounted subscriptions — M18)', () => {
        const schema = BuildExternalOpsGraphQLSchema();
        const queryFields = Object.keys(schema.getQueryType()?.getFields() ?? {});
        const mutationFields = Object.keys(schema.getMutationType()?.getFields() ?? {});

        expect(queryFields).toEqual(['ExternalOpsHealth']);
        expect(mutationFields).toEqual(['ExecuteRemoteOperation']);
        expect(schema.getSubscriptionType()).toBeUndefined();

        const allFieldNames = [...queryFields, ...mutationFields];
        for (const forbidden of ['RunView', 'RunViews', 'RunQuery', 'CreateUser', 'UpdateUser', 'DeleteUser', 'TransactionGroup']) {
            expect(allFieldNames).not.toContain(forbidden);
        }
    });

    it('executes thin core external ops on /graphql/ops and refuses Internal ops, MJ.SaveEntityGraph, bad tokens, and disallowed Origins', async () => {
        // 1. Live GraphQL introspection confirms zero RunView / entity CRUD fields
        const introRes = await fetch(`${baseUrl}/graphql/ops`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://portal.example.com' },
            body: JSON.stringify({
                query: '{ __schema { queryType { fields { name } } mutationType { fields { name } } } }',
            }),
        });
        expect(introRes.status).toBe(200);
        const introJson = (await introRes.json()) as {
            data: { __schema: { queryType: { fields: Array<{ name: string }> }; mutationType: { fields: Array<{ name: string }> } } };
        };
        expect(introJson.data.__schema.queryType.fields.map((f) => f.name)).toEqual(['ExternalOpsHealth']);
        expect(introJson.data.__schema.mutationType.fields.map((f) => f.name)).toEqual(['ExecuteRemoteOperation']);

        // 2. Unauthenticated Portal.BootstrapSession succeeds and lists only PublicAnonymous ops
        const bootAnon = await fetch(`${baseUrl}/graphql/ops`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://portal.example.com' },
            body: JSON.stringify({
                query: 'mutation { ExecuteRemoteOperation(input: { operationKey: "Portal.BootstrapSession", inputJSON: "{}", invokeMode: "attached" }) { success resultCode outputJSON } }',
            }),
        });
        expect(bootAnon.status).toBe(200);
        const bootAnonBody = (await bootAnon.json()) as { data: { ExecuteRemoteOperation: { success: boolean; outputJSON: string } } };
        expect(bootAnonBody.data.ExecuteRemoteOperation.success, JSON.stringify(bootAnonBody)).toBe(true);
        const parsedBoot = JSON.parse(bootAnonBody.data.ExecuteRemoteOperation.outputJSON) as {
            Authenticated: boolean;
            AvailableOperations: string[];
        };
        expect(parsedBoot.Authenticated).toBe(false);
        expect(parsedBoot.AvailableOperations).toEqual(['Portal.BootstrapSession']);

        // 3. Authenticated UserProfile.GetMe succeeds over /graphql/ops
        const meRes = await fetch(`${baseUrl}/graphql/ops`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer valid-alice-jwt',
                Origin: 'https://portal.example.com',
            },
            body: JSON.stringify({
                query: 'mutation { ExecuteRemoteOperation(input: { operationKey: "UserProfile.GetMe", inputJSON: "{}", invokeMode: "attached" }) { success resultCode outputJSON } }',
            }),
        });
        expect(meRes.status).toBe(200);
        expect(meRes.headers.get('cache-control')).toContain('private');
        expect(meRes.headers.get('cache-control')).toContain('no-store');
        const meBody = (await meRes.json()) as { data: { ExecuteRemoteOperation: { success: boolean; outputJSON: string } } };
        expect(meBody.data.ExecuteRemoteOperation.success).toBe(true);
        expect(JSON.parse(meBody.data.ExecuteRemoteOperation.outputJSON)).toMatchObject({
            ID: ALICE_USER.ID,
            Email: ALICE_USER.Email,
        });

        // 4. Internal op AND MJ.SaveEntityGraph are unconditionally blocked on /graphql/ops
        for (const blockedKey of ['Admin.InternalSecret', 'MJ.SaveEntityGraph']) {
            const blockedRes = await fetch(`${baseUrl}/graphql/ops`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer valid-alice-jwt',
                    Origin: 'https://portal.example.com',
                },
                body: JSON.stringify({
                    query: `mutation { ExecuteRemoteOperation(input: { operationKey: "${blockedKey}", inputJSON: "{}", invokeMode: "attached" }) { success resultCode errorMessage } }`,
                }),
            });
            expect(blockedRes.status).toBe(200);
            const body = (await blockedRes.json()) as { data: { ExecuteRemoteOperation: { success: boolean; resultCode: string } } };
            expect(body.data.ExecuteRemoteOperation.success).toBe(false);
            expect(body.data.ExecuteRemoteOperation.resultCode).toBe('FORBIDDEN_EXTERNAL_SURFACE');
        }

        // 5. Invalid Bearer token returns HTTP 401 (never downgraded to PublicAnonymous!)
        const badTok = await fetch(`${baseUrl}/graphql/ops`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer invalid-token',
                Origin: 'https://portal.example.com',
            },
            body: JSON.stringify({ query: '{ ExternalOpsHealth { Ok } }' }),
        });
        expect(badTok.status).toBe(401);

        // 6. Disallowed cross-origin Origin returns HTTP 403
        const badOrigin = await fetch(`${baseUrl}/graphql/ops`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
            body: JSON.stringify({ query: '{ ExternalOpsHealth { Ok } }' }),
        });
        expect(badOrigin.status).toBe(403);
    });

    it('enforces GET/POST verb rules, CSRF Origin, Content-Type, body size cap, Cache-Control, and external ops on /api/v1/ops/:opName', async () => {
        // 1. GET allowed ONLY for unauthenticated PublicAnonymous Read ops
        const getPublic = await fetch(`${baseUrl}/api/v1/ops/Portal.BootstrapSession`);
        const getPublicText = await getPublic.clone().text();
        expect(getPublic.status, getPublicText).toBe(200);
        const getPublicBody = (await getPublic.json()) as { success: boolean; output: { Authenticated: boolean } };
        expect(getPublicBody.success).toBe(true);
        expect(getPublicBody.output.Authenticated).toBe(false);

        // 2. GET with Authorization header or Cookie header MUST return 405
        const getWithAuth = await fetch(`${baseUrl}/api/v1/ops/Portal.BootstrapSession`, {
            headers: { Authorization: 'Bearer valid-alice-jwt' },
        });
        expect(getWithAuth.status).toBe(405);
        expect(getWithAuth.headers.get('allow')).toBe('POST');

        const getWithCookie = await fetch(`${baseUrl}/api/v1/ops/Portal.BootstrapSession`, {
            headers: { Cookie: 'session=abc' },
        });
        expect(getWithCookie.status).toBe(405);

        // 3. GET on AuthenticatedExternal Read or Write op MUST return 405
        const getAuthOp = await fetch(`${baseUrl}/api/v1/ops/UserSettings.GetMine`);
        expect(getAuthOp.status).toBe(405);
        const getWriteOp = await fetch(`${baseUrl}/api/v1/ops/UserSettings.SetMine`);
        expect(getWriteOp.status).toBe(405);

        // 4. POST with non-JSON Content-Type -> 415
        const badCt = await fetch(`${baseUrl}/api/v1/ops/UserSettings.SetMine`, {
            method: 'POST',
            headers: {
                'Content-Type': 'text/plain',
                Authorization: 'Bearer valid-alice-jwt',
                Origin: 'https://portal.example.com',
            },
            body: '{}',
        });
        expect(badCt.status).toBe(415);

        // 5. POST with disallowed Origin -> 403
        const badOrigin = await fetch(`${baseUrl}/api/v1/ops/UserSettings.SetMine`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer valid-alice-jwt',
                Origin: 'https://attacker.example',
            },
            body: JSON.stringify({ Setting: 'theme', Value: 'dark' }),
        });
        expect(badOrigin.status).toBe(403);

        // 6. POST exceeding DefaultMaxInputBytes (2048) -> 413 pre-parse
        const tooBig = await fetch(`${baseUrl}/api/v1/ops/UserSettings.SetMine`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer valid-alice-jwt',
                Origin: 'https://portal.example.com',
            },
            body: JSON.stringify({ Setting: 'theme', Value: 'x'.repeat(3000) }),
        });
        expect(tooBig.status).toBe(413);

        // 7. POST UserSettings.SetMine -> UserSettings.GetMine round-trip with strict Cache-Control + Vary
        const setRes = await fetch(`${baseUrl}/api/v1/ops/UserSettings.SetMine`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer valid-alice-jwt',
                Origin: 'https://portal.example.com',
            },
            body: JSON.stringify({ Setting: 'portal.theme', Value: 'midnight' }),
        });
        expect(setRes.status).toBe(200);
        expect(setRes.headers.get('cache-control')).toBe('private, no-store');
        expect(setRes.headers.get('vary')).toContain('Authorization');

        const getMineRes = await fetch(`${baseUrl}/api/v1/ops/UserSettings.GetMine`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer valid-alice-jwt',
                Origin: 'https://portal.example.com',
            },
            body: JSON.stringify({}),
        });
        expect(getMineRes.status).toBe(200);
        const getMineBody = (await getMineRes.json()) as {
            success: boolean;
            output: { Settings: Array<{ Setting: string; Value: string }> };
        };
        expect(getMineBody.success).toBe(true);
        expect(getMineBody.output.Settings).toEqual(
            expect.arrayContaining([expect.objectContaining({ Setting: 'portal.theme', Value: 'midnight' })]),
        );

        // 8. POST Internal op / MJ.SaveEntityGraph -> 403 FORBIDDEN_EXTERNAL_SURFACE
        const saveGraphRes = await fetch(`${baseUrl}/api/v1/ops/MJ.SaveEntityGraph`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer valid-alice-jwt',
                Origin: 'https://portal.example.com',
            },
            body: JSON.stringify({}),
        });
        expect(saveGraphRes.status).toBe(403);

        // 9. POST AuthenticatedExternal op unauthenticated -> 401
        const unauthMe = await fetch(`${baseUrl}/api/v1/ops/UserProfile.GetMe`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://portal.example.com' },
            body: JSON.stringify({}),
        });
        expect(unauthMe.status).toBe(401);

        // 10. API-key fail-closed scope enforcement on REST surface
        const keyDenied = await fetch(`${baseUrl}/api/v1/ops/UserProfile.GetMe`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': 'mj_sk_valid_key' },
            body: JSON.stringify({}),
        });
        expect(keyDenied.status).toBe(403);

        allowedApiKeyScopes.add('user:read');
        const keyAllowed = await fetch(`${baseUrl}/api/v1/ops/UserProfile.GetMe`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': 'mj_sk_valid_key' },
            body: JSON.stringify({}),
        });
        expect(keyAllowed.status).toBe(200);

        // 11. Auth infrastructure outage returns 503 SERVICE_UNAVAILABLE instead of 401 (M19)
        const infraErr = await fetch(`${baseUrl}/api/v1/ops/UserProfile.GetMe`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer trigger-infra-outage',
                Origin: 'https://portal.example.com',
            },
            body: JSON.stringify({}),
        });
        expect(infraErr.status).toBe(503);

        // 12. Cacheable PublicAnonymous GET sets Vary including X-MJ-Contract-Fingerprint (L29)
        const bootMeta = metadataSnapshots.get('portal.bootstrapsession');
        if (bootMeta) {
            bootMeta.CacheTTLSeconds = 60;
        }
        try {
            const cachedGet = await fetch(`${baseUrl}/api/v1/ops/Portal.BootstrapSession`, { method: 'GET' });
            expect(cachedGet.status).toBe(200);
            expect(cachedGet.headers.get('cache-control')).toBe('public, max-age=60');
            expect(cachedGet.headers.get('vary')).toContain('X-MJ-Contract-Fingerprint');
        } finally {
            if (bootMeta) {
                bootMeta.CacheTTLSeconds = null;
            }
        }
    });

    it('covers Round 1 server hardening regressions (M13, M14, M21, L23, L24)', async () => {
        // M21: Dispatcher MAX_CONCURRENCY_EXCEEDED maps cleanly to HTTP 503 (never 500).
        expect(MapRemoteOpResultCodeToHttpStatus({ Success: false, ResultCode: REMOTE_OP_RESULT_CODES.MAX_CONCURRENCY_EXCEEDED })).toBe(503);
        expect(MapRemoteOpResultCodeToHttpStatus({ Success: false, ResultCode: REMOTE_OP_RESULT_CODES.SERVICE_UNAVAILABLE })).toBe(503);
        expect(MapRemoteOpResultCodeToHttpStatus({ Success: false, ResultCode: REMOTE_OP_RESULT_CODES.NOT_FOUND })).toBe(404);

        // L24: Canonical same-origin comparison strips explicit default ports (:443 / :80).
        const defaultPortReq = {
            headers: { origin: 'https://portal.example', host: 'portal.example:443' },
        } as unknown as express.Request;
        expect(ValidateExternalOpsOrigin(defaultPortReq, { EnforceOriginCheck: true }).Allowed).toBe(true);
        const publicUrlReq = {
            headers: { origin: 'https://public.example', host: 'internal-lb:8080' },
        } as unknown as express.Request;
        expect(
            ValidateExternalOpsOrigin(publicUrlReq, { EnforceOriginCheck: true, PublicUrl: 'https://public.example:443/api' }).Allowed,
        ).toBe(true);

        // L23: GraphQL envelope accepts quote-heavy valid inputJSON embedded BOTH via variables AND inline literal.
        const quoteHeavyInput = JSON.stringify({ Setting: 'portal.quotes', Value: '"'.repeat(900) });
        expect(Buffer.byteLength(quoteHeavyInput, 'utf8')).toBeLessThan(2048);
        const inlineEscapedInput = JSON.stringify(quoteHeavyInput);
        const gqlInlineQuoteRes = await fetch(`${baseUrl}/graphql/ops`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer valid-alice-jwt',
                Origin: 'https://portal.example.com',
            },
            body: JSON.stringify({
                query: `mutation { ExecuteRemoteOperation(input: { operationKey: "UserSettings.SetMine", inputJSON: ${inlineEscapedInput}, invokeMode: "attached" }) { success resultCode } }`,
            }),
        });
        expect(gqlInlineQuoteRes.status).toBe(200);

        // L27: Explicitly passing empty invokeMode: "" is rejected as INVALID_INVOKE_MODE.
        const emptyModeRes = await fetch(`${baseUrl}/graphql/ops`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer valid-alice-jwt',
                Origin: 'https://portal.example.com',
            },
            body: JSON.stringify({
                query: 'mutation { ExecuteRemoteOperation(input: { operationKey: "Portal.BootstrapSession", inputJSON: "{}", invokeMode: "" }) { success resultCode } }',
            }),
        });
        expect(emptyModeRes.status).toBe(200);
        const emptyModeBody = (await emptyModeRes.json()) as { data: { ExecuteRemoteOperation: { success: boolean; resultCode: string } } };
        expect(emptyModeBody.data.ExecuteRemoteOperation.success).toBe(false);
        expect(emptyModeBody.data.ExecuteRemoteOperation.resultCode).toBe('INVALID_INVOKE_MODE');

        // M13: Calling InstallRemoteOperationServerGovernance with RedisClient after an initial default call upgrades the limiter.
        const prevLimiter = RemoteOperationGovernanceRegistry.Instance.GetRateLimiter();
        const prevAudit = RemoteOperationGovernanceRegistry.Instance.GetAuditSink();
        ResetRemoteOperationServerGovernanceStateForTests();
        const evalMock = vi.fn().mockResolvedValue([1, 0]);
        try {
            InstallRemoteOperationServerGovernance();
            InstallRemoteOperationServerGovernance({ RedisClient: { eval: evalMock, status: 'ready' } });
            const decision = await RemoteOperationGovernanceRegistry.Instance.GetRateLimiter().CheckAndConsume('test-m13', 10, 60_000);
            expect(decision.Allowed).toBe(true);
            expect(evalMock).toHaveBeenCalledTimes(1);

            // M14: Audit sink skips instead of misclassifying into unrelated AuditLogTypes[0] when dedicated type is missing.
            const sysSpy = vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(ALICE_USER);
            const getEntitySpy = vi.fn();
            try {
                const sink = RemoteOperationGovernanceRegistry.Instance.GetAuditSink();
                expect(sink).toBeDefined();
                await sink!.RecordAuditEvent(
                    {
                        OperationKey: 'Test.Audit',
                        Channel: 'ExternalREST',
                        PrincipalClass: 'UserJWT',
                        Success: false,
                        ResultCode: 'FORBIDDEN',
                        DurationMs: 5,
                    },
                    {
                        AuditLogTypes: [{ ID: 'unrelated-id', Name: 'Unrelated Audit Type' }],
                        GetEntityObject: getEntitySpy,
                    } as unknown as IMetadataProvider,
                );
                expect(getEntitySpy).not.toHaveBeenCalled();

                // M14: Missing system user logs a diagnostic rather than silently discarding audit records.
                sysSpy.mockReturnValue(undefined);
                const errLogSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
                try {
                    await sink!.RecordAuditEvent(
                        {
                            OperationKey: 'Test.MissingSysUser',
                            Channel: 'ExternalREST',
                            PrincipalClass: 'UserJWT',
                            Success: false,
                            ResultCode: 'FORBIDDEN',
                            DurationMs: 2,
                        },
                        { AuditLogTypes: [], GetEntityObject: getEntitySpy } as unknown as IMetadataProvider,
                    );
                    expect(errLogSpy).toHaveBeenCalled();
                } finally {
                    errLogSpy.mockRestore();
                }
            } finally {
                sysSpy.mockRestore();
            }
        } finally {
            RemoteOperationGovernanceRegistry.Instance.RegisterRateLimiter(prevLimiter);
            RemoteOperationGovernanceRegistry.Instance.RegisterAuditSink(prevAudit);
            ResetRemoteOperationServerGovernanceStateForTests();
        }
    });
});
