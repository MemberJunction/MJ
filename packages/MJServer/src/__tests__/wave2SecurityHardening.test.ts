import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildSchema, parse, validate } from 'graphql';
import type { PubSubEngine } from 'type-graphql';

const { capturedSubscriptionFilters } = vi.hoisted(() => {
    process.env.DB_HOST = process.env.DB_HOST || 'localhost';
    process.env.DB_DATABASE = process.env.DB_DATABASE || 'mj_unit_test';
    process.env.DB_USERNAME = process.env.DB_USERNAME || 'mj_unit_test_user';
    process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'mj_unit_test_pw';
    return {
        capturedSubscriptionFilters: new Map<string, (data: { payload: unknown; args: unknown; context?: unknown }) => boolean>(),
    };
});

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Resolver: noopDecorator, Mutation: noopDecorator, Query: noopDecorator,
        Subscription: (_returnType: unknown, options?: { filter?: (data: { payload: unknown; args: unknown; context?: unknown }) => boolean }) =>
            (target: { constructor: { name: string } }, propertyKey: string | symbol) => {
                if (options?.filter) {
                    capturedSubscriptionFilters.set(`${target.constructor.name}.${String(propertyKey)}`, options.filter);
                }
            },
        ObjectType: noopDecorator, InputType: noopDecorator, ArgsType: noopDecorator,
        Field: noopDecorator, FieldResolver: noopDecorator, Arg: noopDecorator, Args: noopDecorator,
        Ctx: noopDecorator, Info: noopDecorator, PubSub: noopDecorator, Root: noopDecorator,
        Directive: noopDecorator, Authorized: noopDecorator, UseMiddleware: noopDecorator,
        registerEnumType: () => undefined,
        createUnionType: () => class {},
        AuthorizationError: class AuthorizationError extends Error {},
        AuthenticationError: class AuthenticationError extends Error {},
        PubSubEngine: class {},
        Float: Number, Int: Number, ID: String,
    };
});

vi.mock('../generated/generated.js', async () => {
    const { ResolverBase } = await import('../generic/ResolverBase.js');
    return {
        MJFile_: class {},
        MJFileResolver: ResolverBase,
        CreateMJFileInput: class {},
        UpdateMJFileInput: class {},
        DeleteOptionsInput: class {},
    };
});

import {
    EntityFieldInfo,
    EntityInfo,
    EntityPermissionInfo,
    Metadata,
    RunView,
    UserInfo,
    UserRoleInfo,
    type DatabaseProviderBase,
    type IMetadataProvider,
} from '@memberjunction/core';
import { MCPClientManager } from '@memberjunction/ai-mcp-client';
import { RemoteBrowserEngine } from '@memberjunction/remote-browser-server';
import { SearchEngine } from '@memberjunction/search-engine';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    IsVerifiedMagicLinkToken,
    ScreenTokenEmailClaims,
} from '../auth/tokenEmailScreen.js';
import { EvaluateExternalEmailVerification } from '../auth/inviteOnlyPolicy.js';
import { MAGIC_LINK_PROVIDER_NAME, SetRegisteredMagicLinkIssuerForTesting } from '../auth/magicLink/MagicLinkRouter.js';
import { CreateGraphQLQueryLimitValidationRules } from '../apolloServer/graphqlQueryLimits.js';
import { CreateExposeHeadersMiddleware, CreateGlobalCorsMiddleware, GRAPHQL_CORS_EXPOSED_HEADERS } from '../globalCors.js';
import { ComputeWebSocketCloseAtMs, MAX_WS_TIMEOUT_MS, ValidateWebSocketSessionActive } from '../graphqlWsLifecycle.js';
import { BuildMagicLinkSessionUser } from '../context.js';
import { MCPResolver, type MCPOAuthEventPayload } from '../resolvers/MCPResolver.js';
import { RemoteBrowserActionResolver } from '../resolvers/RemoteBrowserActionResolver.js';
import { FileResolver } from '../resolvers/FileResolver.js';
import { RunAIAgentResolver } from '../resolvers/RunAIAgentResolver.js';
import { SearchKnowledgeStreamResolver } from '../resolvers/SearchKnowledgeStreamResolver.js';
import { RESTEndpointHandler } from '../rest/RESTEndpointHandler.js';
import type { AppContext, UserPayload } from '../types.js';
import type { Request, Response } from 'express';

const USER_A_ID = 'A1111111-1111-4111-8111-111111111111';
const USER_B_ID = 'B2222222-2222-4222-8222-222222222222';
const CONN_ID = 'C3333333-3333-4333-8333-333333333333';
const ROLE_UI_ID = 'D4444444-4444-4444-8444-444444444444';

const USER_A = new UserInfo(null, {
    ID: USER_A_ID,
    Name: 'Alice',
    Email: 'alice@tenant-a.example',
    Type: 'User',
    IsActive: true,
    UserRoles: [new UserRoleInfo({ UserID: USER_A_ID, RoleID: ROLE_UI_ID, Role: 'UI' })],
});

const USER_B = new UserInfo(null, {
    ID: USER_B_ID,
    Name: 'Bob',
    Email: 'bob@tenant-b.example',
    Type: 'User',
    IsActive: true,
    UserRoles: [new UserRoleInfo({ UserID: USER_B_ID, RoleID: ROLE_UI_ID, Role: 'UI' })],
});

describe('Wave 2 MJServer Security Hardening (SEC-25, 26, 27, 29, 38, 54, 55, 56, 67)', () => {
    const originalProvider = Metadata.Provider;

    beforeEach(() => {
        vi.restoreAllMocks();
        SetRegisteredMagicLinkIssuerForTesting(undefined);
    });

    afterEach(() => {
        Metadata.Provider = originalProvider;
        SetRegisteredMagicLinkIssuerForTesting(undefined);
        vi.restoreAllMocks();
    });

    describe('SEC-25: Magic-link issuer & provider verification', () => {
        it('rejects mj_magic_link email-verification bypass from non-magic-link providers or wrong issuer', () => {
            const expectedIssuer = 'https://api.example.com';
            SetRegisteredMagicLinkIssuerForTesting(expectedIssuer);

            // Forged mj_magic_link from Auth0 is rejected
            expect(
                IsVerifiedMagicLinkToken({ iss: 'https://tenant.auth0.com/', mj_magic_link: true }, 'auth0')
            ).toBe(false);
            const auth0Screen = ScreenTokenEmailClaims(
                { iss: 'https://tenant.auth0.com/', email: 'alice@corp.example', mj_magic_link: true },
                { email: 'alice@corp.example' },
                true,
                'auth0'
            );
            expect(auth0Screen.Claims).toBeNull();

            const auth0InvitePolicy = EvaluateExternalEmailVerification({
                Payload: { iss: 'https://tenant.auth0.com/', email: 'alice@corp.example', mj_magic_link: true },
                UserHandling: { requireVerifiedEmail: true },
                ProviderName: 'auth0',
                Issuer: 'https://tenant.auth0.com/',
            });
            expect(auth0InvitePolicy.Allowed).toBe(false);

            // Spoofed magic-link issuer even with ProviderName === 'magic-link' is rejected by EvaluateExternalEmailVerification (SEC-25)
            const wrongIssuerInvitePolicy = EvaluateExternalEmailVerification({
                Payload: { iss: 'https://evil.attacker.example', email: 'alice@corp.example', mj_magic_link: true },
                UserHandling: { requireVerifiedEmail: true },
                ProviderName: MAGIC_LINK_PROVIDER_NAME,
                Issuer: 'https://evil.attacker.example',
            });
            expect(wrongIssuerInvitePolicy.Allowed).toBe(false);

            // Matching registered magic-link issuer passes EvaluateExternalEmailVerification
            const validMlInvitePolicy = EvaluateExternalEmailVerification({
                Payload: { iss: expectedIssuer, email: 'alice@corp.example', mj_magic_link: true },
                UserHandling: { requireVerifiedEmail: true },
                ProviderName: MAGIC_LINK_PROVIDER_NAME,
                Issuer: expectedIssuer,
            });
            expect(validMlInvitePolicy.Allowed).toBe(true);

            // Genuine magic-link provider with matching issuer passes
            expect(
                IsVerifiedMagicLinkToken({ iss: expectedIssuer, mj_magic_link: true }, MAGIC_LINK_PROVIDER_NAME)
            ).toBe(true);
            const mlScreen = ScreenTokenEmailClaims(
                { iss: expectedIssuer, email: 'alice@corp.example', mj_magic_link: true },
                { email: 'alice@corp.example' },
                true,
                MAGIC_LINK_PROVIDER_NAME
            );
            expect(mlScreen.Claims).toEqual({ email: 'alice@corp.example' });
        });
    });

    describe('SEC-26: MCPResolver onMCPOAuthEvent filter & RevokeMCPOAuth modify gate', () => {
        it('filters onMCPOAuthEvent strictly to the initiating userId', () => {
            const filterFn = capturedSubscriptionFilters.get('MCPResolver.onMCPOAuthEvent');
            expect(filterFn).toBeDefined();

            const payload: MCPOAuthEventPayload = {
                eventType: 'authorizationRequired',
                connectionId: CONN_ID,
                userId: USER_A_ID,
                timestamp: new Date().toISOString(),
                authorizationUrl: 'https://idp.example/auth',
                stateParameter: 'secret-state',
            };

            const ctxAlice = { userPayload: { userRecord: USER_A } } as unknown as AppContext;
            const ctxBob = { userPayload: { userRecord: USER_B } } as unknown as AppContext;

            expect(filterFn!({ payload, args: {}, context: ctxAlice })).toBe(true);
            expect(filterFn!({ payload, args: {}, context: ctxBob })).toBe(false);
            expect(filterFn!({ payload: { ...payload, userId: undefined }, args: {}, context: ctxAlice })).toBe(false);
        });

        it('RevokeMCPOAuth enforces modify permission and blocks impersonation sessions', async () => {
            class TestMCPResolver extends MCPResolver {
                protected override async CheckAPIKeyScopeAuthorization(): Promise<void> {}
            }
            const resolver = new TestMCPResolver();
            vi.spyOn(MCPClientManager.Instance, 'CheckPermission').mockResolvedValue(false);

            const ctx = {
                providers: [{ type: 'Read-Write', provider: {} }],
                userPayload: { email: USER_B.Email, userRecord: USER_B, sessionId: 's1' },
            } as unknown as AppContext;

            const denied = await resolver.RevokeMCPOAuth({ ConnectionID: CONN_ID }, ctx);
            expect(denied.Success).toBe(false);
            expect(denied.ErrorMessage).toMatch(/modify access is required/i);

            const impersonationCtx = {
                providers: [{ type: 'Read-Write', provider: {} }],
                userPayload: {
                    email: USER_A.Email,
                    userRecord: USER_A,
                    sessionId: 's2',
                    impersonationSession: { apiKeyId: 'k1', mode: 'ViewAs', actorUserId: USER_B_ID, targetUserId: USER_A_ID },
                },
            } as unknown as AppContext;
            await expect(resolver.RevokeMCPOAuth({ ConnectionID: CONN_ID }, impersonationCtx)).rejects.toThrow(/impersonation/i);
        });

        it('passes user.ID to MCPClientManager.IsConnected and user to GetConnectionInfo so a second OAuth2 user connects cleanly', async () => {
            class TestMCPResolver extends MCPResolver {
                protected override async CheckAPIKeyScopeAuthorization(): Promise<void> {}
            }
            const resolver = new TestMCPResolver();
            vi.spyOn(MCPClientManager.Instance, 'initialize').mockResolvedValue(undefined);
            const isConnectedSpy = vi.spyOn(MCPClientManager.Instance, 'IsConnected').mockReturnValue(false);
            const connectSpy = vi.spyOn(MCPClientManager.Instance, 'connect').mockResolvedValue({} as never);
            const getInfoSpy = vi.spyOn(MCPClientManager.Instance, 'GetConnectionInfo').mockReturnValue({
                serverName: 'Bob OAuth Server',
                connectionName: 'Shared Conn',
                connectedAt: new Date(),
            });
            vi.spyOn(MCPClientManager.Instance, 'syncTools').mockResolvedValue({
                success: true,
                added: 1,
                updated: 0,
                deprecated: 0,
                total: 1,
            } as never);
            vi.spyOn(MCPClientManager.Instance, 'callTool').mockResolvedValue({
                success: true,
                content: [],
                durationMs: 1,
            } as never);

            const ctxBob = {
                providers: [{ type: 'Read-Write', provider: {} }],
                userPayload: { email: USER_B.Email, userRecord: USER_B, sessionId: 's-bob' },
            } as unknown as AppContext;
            const pubSub = { publish: vi.fn().mockResolvedValue(undefined) } as unknown as PubSubEngine;

            const syncRes = await resolver.SyncMCPTools({ ConnectionID: CONN_ID }, ctxBob, pubSub);
            expect(syncRes.Success).toBe(true);
            expect(syncRes.ServerName).toBe('Bob OAuth Server');
            expect(isConnectedSpy).toHaveBeenCalledWith(CONN_ID, USER_B.ID);
            expect(connectSpy).toHaveBeenCalledWith(CONN_ID, { contextUser: USER_B });
            expect(getInfoSpy).toHaveBeenCalledWith(CONN_ID, USER_B);

            const execRes = await resolver.ExecuteMCPTool(
                { ConnectionID: CONN_ID, ToolName: 'search', InputArgs: '{}' } as never,
                ctxBob,
            );
            expect(execRes.Success).toBe(true);
            expect(isConnectedSpy).toHaveBeenLastCalledWith(CONN_ID, USER_B.ID);
        });
    });

    describe('SEC-27: RemoteBrowserActionResolver applies private-network restrictions across all scopes', () => {
        it('calls RestrictPrivateNetworkForAgentSession even when scope.IsConversation is false', async () => {
            const resolver = new RemoteBrowserActionResolver();
            const restrictSpy = vi
                .spyOn(RemoteBrowserEngine.Instance, 'RestrictPrivateNetworkForAgentSession')
                .mockResolvedValue(undefined);
            vi.spyOn(RemoteBrowserEngine.Instance, 'GetSessionForAgentSession').mockReturnValue(undefined);
            const startSpy = vi
                .spyOn(RemoteBrowserEngine.Instance, 'StartSessionForAgentSession')
                .mockResolvedValue({} as never);

            const startBrowser = (resolver as unknown as {
                startBrowser: (
                    id: string,
                    scope: { ID: string; AgentID: string | null; Config_: null; IsConversation: boolean },
                    user: UserInfo,
                    providerName: string | undefined
                ) => Promise<unknown>;
            }).startBrowser.bind(resolver);

            await startBrowser('sess-non-conv', { ID: 'sess-non-conv', AgentID: 'agent-1', Config_: null, IsConversation: false }, USER_A, undefined);

            expect(restrictSpy).toHaveBeenCalledTimes(1);
            expect(restrictSpy).toHaveBeenCalledWith('sess-non-conv', expect.any(Array));
            expect(startSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('SEC-29: GraphQL depth & alias validation rules + CORS Expose-Headers middleware', () => {
        const testSchema = buildSchema(`
            type Query {
                node: Node
            }
            type Node {
                id: ID!
                child: Node
            }
        `);

        it('rejects queries exceeding maxDepth and maxAliases while allowing normal queries', () => {
            const rules = CreateGraphQLQueryLimitValidationRules({ MaxDepth: 3, MaxAliases: 2 });

            const okDoc = parse('query { a1: node { id child { id } } }');
            expect(validate(testSchema, okDoc, rules)).toHaveLength(0);

            // Depth 4 > 3 (via fragment spread too)
            const deepDoc = parse('query { node { ...F } } fragment F on Node { child { child { id } } }');
            const deepErrors = validate(testSchema, deepDoc, rules);
            expect(deepErrors.length).toBeGreaterThan(0);
            expect(deepErrors[0].extensions?.code).toBe('GRAPHQL_DEPTH_LIMIT_EXCEEDED');

            // 3 aliases > 2
            const aliasDoc = parse('query { a1: node { id } a2: node { id } a3: node { id } }');
            const aliasErrors = validate(testSchema, aliasDoc, rules);
            expect(aliasErrors.length).toBeGreaterThan(0);
            expect(aliasErrors[0].extensions?.code).toBe('GRAPHQL_ALIAS_LIMIT_EXCEEDED');

            // Disabled returns no rules
            expect(CreateGraphQLQueryLimitValidationRules({ Enabled: false })).toHaveLength(0);
        });

        it('validates a 30-fragment binary DAG in O(V + E) linear time without exponential CPU blowup', () => {
            const testSchema = buildSchema(`
                type Node { id: ID! child: Node }
                type Query { node: Node }
            `);
            const rules = CreateGraphQLQueryLimitValidationRules({ MaxDepth: 15, MaxAliases: 50 });

            // 30-level binary DAG with 0 aliases: 2^30 expanded paths, must validate in well under 250ms
            const zeroAliasFrags: string[] = ['fragment F0 on Node { id }'];
            for (let i = 1; i <= 30; i++) {
                zeroAliasFrags.push(`fragment F${i} on Node { ...F${i - 1} ...F${i - 1} }`);
            }
            const zeroAliasDoc = parse(`query { node { ...F30 } }\n${zeroAliasFrags.join('\n')}`);
            const t0 = performance.now();
            const zeroAliasErrors = validate(testSchema, zeroAliasDoc, rules);
            const elapsedZero = performance.now() - t0;
            expect(zeroAliasErrors).toHaveLength(0);
            expect(elapsedZero).toBeLessThan(250);

            // 30-level binary DAG with 1 alias in leaf F0: 2^30 effective aliases, must reject immediately in < 250ms
            const ampFrags: string[] = ['fragment F0 on Node { a: id }'];
            for (let i = 1; i <= 30; i++) {
                ampFrags.push(`fragment F${i} on Node { ...F${i - 1} ...F${i - 1} }`);
            }
            const ampDoc = parse(`query { node { ...F30 } }\n${ampFrags.join('\n')}`);
            const t1 = performance.now();
            const ampErrors = validate(testSchema, ampDoc, rules);
            const elapsedAmp = performance.now() - t1;
            expect(ampErrors.length).toBeGreaterThan(0);
            expect(ampErrors[0].extensions?.code).toBe('GRAPHQL_ALIAS_LIMIT_EXCEEDED');
            expect(elapsedAmp).toBeLessThan(250);
        });

        it('CreateExposeHeadersMiddleware preserves existing ACAO/ACAC headers while exposing GraphQL headers', () => {
            const headers = new Map<string, string>([
                ['access-control-allow-origin', 'https://app.tenant.example'],
                ['access-control-allow-credentials', 'true'],
            ]);
            const res = {
                getHeader: (k: string) => headers.get(k.toLowerCase()),
                setHeader: (k: string, v: string) => headers.set(k.toLowerCase(), v),
            } as unknown as Response;
            const next = vi.fn();

            CreateExposeHeadersMiddleware(GRAPHQL_CORS_EXPOSED_HEADERS)({} as Request, res, next);
            expect(next).toHaveBeenCalledTimes(1);
            expect(headers.get('access-control-allow-origin')).toBe('https://app.tenant.example');
            expect(headers.get('access-control-allow-credentials')).toBe('true');
            expect(headers.get('access-control-expose-headers')).toContain('X-MJ-Diagnostic-Trigger');
            expect(headers.get('access-control-expose-headers')).toContain('X-MJ-Cache-Seq');
        });
    });

    describe('SEC-38: FileResolver checks boolean return of fileEntity.Load()', () => {
        it('UpdateFile throws and DeleteFile returns null when Load returns false', async () => {
            class TestFileResolver extends FileResolver {
                protected override GetUserFromPayload(p: UserPayload): UserInfo | undefined {
                    return p.userRecord;
                }
            }
            const loadMock = vi.fn().mockResolvedValue(false);
            const checkPermsMock = vi.fn();
            const provider = {
                GetEntityObject: vi.fn().mockResolvedValue({
                    Load: loadMock,
                    CheckPermissions: checkPermsMock,
                    Name: 'secret.pdf',
                    Status: 'Uploaded',
                }),
            } as unknown as DatabaseProviderBase;
            const ctx = {
                providers: [{ type: 'Read-Write', provider }],
                userPayload: { email: USER_A.Email, userRecord: USER_A, sessionId: 's1' },
            } as unknown as AppContext;
            const resolver = new TestFileResolver();

            await expect(
                resolver.UpdateFile({ ID: 'file-1', Name: 'renamed.pdf' } as never, ctx, {} as PubSubEngine)
            ).rejects.toThrow(/not found or access denied/i);

            const deleted = await resolver.DeleteFile('file-1', {} as never, ctx, {} as PubSubEngine);
            expect(deleted).toBeNull();
            expect(checkPermsMock).toHaveBeenCalledTimes(1); // Only UpdateFile called CheckPermissions before Load; DeleteFile returned early
        });
    });

    describe('SEC-54: RunAIAgentResolver request API-key scopes and cross-tenant reassignment guard', () => {
        it('enforces agent:execute API-key scope on RespondToAgentRequest and ReassignAgentRequest, and blocks unreadable target user before SystemUser elevation', async () => {
            const scopeCalls: Array<{ scope: string; resource: string }> = [];
            class TestAgentResolver extends RunAIAgentResolver {
                public RejectScope = false;
                protected override GetUserFromPayload(p: UserPayload): UserInfo | undefined {
                    return p.userRecord;
                }
                protected override async CheckAPIKeyScopeAuthorization(scopePath: string, resource: string): Promise<void> {
                    scopeCalls.push({ scope: scopePath, resource });
                    if (this.RejectScope) {
                        throw new Error(`Missing scope ${scopePath}`);
                    }
                }
            }

            const getEntityObject = vi.fn();
            const resolver = new TestAgentResolver();
            const ctx = {
                providers: [{ type: 'Read-Write', provider: { GetEntityObject: getEntityObject } }],
                userPayload: { email: USER_A.Email, userRecord: USER_A, sessionId: 's1' },
            } as unknown as AppContext;

            resolver.RejectScope = true;
            const respDenied = await resolver.RespondToAgentRequest('req-1', 'Approved', ctx);
            expect(respDenied.success).toBe(false);
            expect(respDenied.errorMessage).toContain('Missing scope agent:execute');

            const reassignDenied = await resolver.ReassignAgentRequest('req-1', USER_B_ID, ctx);
            expect(reassignDenied.success).toBe(false);
            expect(reassignDenied.errorMessage).toContain('Missing scope agent:execute');
            expect(scopeCalls).toEqual([
                { scope: 'agent:execute', resource: '*' },
                { scope: 'agent:execute', resource: '*' },
            ]);

            // Scope passes, but currentUser cannot read target newUserID -> refused BEFORE loading request or elevating to SystemUser
            resolver.RejectScope = false;
            vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
                Success: true,
                Results: [],
                ErrorMessage: '',
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
            });

            const crossTenant = await resolver.ReassignAgentRequest('req-1', USER_B_ID, ctx);
            expect(crossTenant.success).toBe(false);
            expect(crossTenant.errorMessage).toMatch(/Target user not found or access denied/i);
            expect(getEntityObject).not.toHaveBeenCalled();
        });
    });

    describe('SEC-55: SearchKnowledgeStreamResolver binds OwnerUserID and filters subscription by owner', () => {
        it('publishes OwnerUserID and rejects another user subscribing with the exact StreamID', async () => {
            const filterFn = capturedSubscriptionFilters.get('SearchKnowledgeStreamResolver.SearchStreamEvents');
            expect(filterFn).toBeDefined();

            const published: Array<Record<string, unknown>> = [];
            const pubSub = {
                publish: vi.fn(async (_topic: string, payload: Record<string, unknown>) => {
                    published.push(payload);
                }),
            } as unknown as PubSubEngine;

            vi.spyOn(SearchEngine.Instance, 'streamSearch').mockImplementation(async function* () {
                yield { phase: 'final', results: [], sourceCounts: { Vector: 0, FullText: 0, Entity: 0, Storage: 0 }, elapsedMs: 1 } as never;
            });

            class TestStreamResolver extends SearchKnowledgeStreamResolver {
                protected override GetUserFromPayload(p: UserPayload): UserInfo | undefined {
                    return p.userRecord;
                }
                protected override async CheckAPIKeyScopeAuthorization(): Promise<void> {}
            }

            const start = await new TestStreamResolver().StreamScopedSearch(
                'budget',
                10,
                undefined,
                undefined,
                undefined,
                undefined,
                pubSub,
                { userPayload: { email: USER_A.Email, userRecord: USER_A, sessionId: 's1' } } as AppContext
            );
            expect(start.Success).toBe(true);
            await vi.waitFor(() => expect(published.length).toBeGreaterThan(0));

            const ev = published[0];
            expect(ev.OwnerUserID).toBe(USER_A_ID);

            const ctxAlice = { userPayload: { userRecord: USER_A } } as unknown as AppContext;
            const ctxBob = { userPayload: { userRecord: USER_B } } as unknown as AppContext;
            expect(filterFn!({ payload: ev, args: { streamID: start.StreamID }, context: ctxAlice })).toBe(true);
            expect(filterFn!({ payload: ev, args: { streamID: start.StreamID }, context: ctxBob })).toBe(false);
        });
    });

    describe('SEC-56: WebSocket max lifetime & active session re-validation', () => {
        it('bounds non-expiring API keys to maxLifetimeMs and rejects inactive users or revoked keys', async () => {
            const now = 1_700_000_000_000;
            const maxLife = 3_600_000; // 1 hour test ceiling
            // Non-expiring API key (both jwt and apiKey undefined) is bounded to now + maxLife
            expect(ComputeWebSocketCloseAtMs(undefined, undefined, now, maxLife)).toBe(now + maxLife);
            // Very large maxLifetimeMs is capped at Node's signed 32-bit setTimeout limit (2^31 - 1 ms)
            expect(ComputeWebSocketCloseAtMs(undefined, undefined, now, 10_000_000_000)).toBe(now + MAX_WS_TIMEOUT_MS);
            // Earlier JWT exp wins over maxLife
            expect(ComputeWebSocketCloseAtMs(now + 60_000, undefined, now, maxLife)).toBe(now + 60_000);
            // Earlier API key exp wins over JWT exp
            expect(ComputeWebSocketCloseAtMs(now + 600_000, now + 30_000, now, maxLife)).toBe(now + 30_000);

            const payload: UserPayload = {
                email: USER_A.Email,
                userRecord: USER_A,
                sessionId: 'ws-1',
                apiKeyHash: 'hash-1',
            };

            // Deactivated user is rejected
            const inactiveUser = new UserInfo(null, { ...USER_A, IsActive: false });
            const inactiveCheck = await ValidateWebSocketSessionActive(payload, 'mj_sk_raw', {
                FindCachedUser: () => inactiveUser,
                RevalidateApiKey: async () => true,
            });
            expect(inactiveCheck.Valid).toBe(false);
            expect(inactiveCheck.Reason).toMatch(/inactive/i);

            // Revoked API key is rejected
            const revokedCheck = await ValidateWebSocketSessionActive(payload, 'mj_sk_raw', {
                FindCachedUser: () => USER_A,
                RevalidateApiKey: async () => false,
            });
            expect(revokedCheck.Valid).toBe(false);
            expect(revokedCheck.Reason).toMatch(/revoked/i);

            // Demoted user roles are detected and rejected so stale elevated roles cannot persist
            const demotedUser = new UserInfo(null, { ...USER_A, UserRoles: [] });
            const demotedCheck = await ValidateWebSocketSessionActive(payload, 'mj_sk_raw', {
                FindCachedUser: () => demotedUser,
                RevalidateApiKey: async () => true,
            });
            expect(demotedCheck.Valid).toBe(false);
            expect(demotedCheck.Reason).toMatch(/roles changed/i);

            // Valid active user + valid API key passes
            const okCheck = await ValidateWebSocketSessionActive(payload, 'mj_sk_raw', {
                FindCachedUser: () => USER_A,
                RevalidateApiKey: async () => true,
            });
            expect(okCheck.Valid).toBe(true);
        });

        it('keeps anonymous magic-link/widget guest WebSockets open despite synthesized roles not existing on the shared Anonymous DB user', async () => {
            const ANON_USER_ID = 'F5555555-5555-4555-8555-555555555555';
            const GUEST_ROLE_ID = 'E6666666-6666-4666-8666-666666666666';
            const dbAnonymousUser = new UserInfo(null, {
                ID: ANON_USER_ID,
                Name: 'Anonymous',
                Email: 'anonymous@example.com',
                Type: 'User',
                IsActive: true,
                UserRoles: [],
            });
            const mdStub = {
                Roles: [{ ID: GUEST_ROLE_ID, Name: 'Widget Guest' }],
            } as unknown as IMetadataProvider;
            Metadata.Provider = mdStub;

            const expectedIssuer = 'https://api.example.com';
            SetRegisteredMagicLinkIssuerForTesting(expectedIssuer);
            const guestSessionUser = BuildMagicLinkSessionUser(
                dbAnonymousUser,
                {
                    iss: expectedIssuer,
                    mj_magic_link: true,
                    mj_anon: true,
                    mj_sid: 'guest-sid-1',
                    mj_role: 'Widget Guest',
                    mj_scopes: [{ role: 'Widget Guest', resourceId: 'res-1' }],
                },
                MAGIC_LINK_PROVIDER_NAME,
                expectedIssuer,
            );
            expect(guestSessionUser.IsMagicLinkAnonymous).toBe(true);
            expect(guestSessionUser.UserRoles.length).toBe(1);

            const guestPayload: UserPayload = {
                email: guestSessionUser.Email,
                userRecord: guestSessionUser,
                sessionId: 'ws-guest-1',
            };

            const validGuest = await ValidateWebSocketSessionActive(guestPayload, undefined, {
                FindCachedUser: () => dbAnonymousUser,
            });
            expect(validGuest.Valid).toBe(true);

            // Deactivating the shared Anonymous DB user still terminates guest sockets
            const inactiveAnon = new UserInfo(null, { ...dbAnonymousUser, IsActive: false });
            const inactiveGuest = await ValidateWebSocketSessionActive(guestPayload, undefined, {
                FindCachedUser: () => inactiveAnon,
            });
            expect(inactiveGuest.Valid).toBe(false);
            expect(inactiveGuest.Reason).toMatch(/inactive/i);
        });
    });

    describe('SEC-67: RESTEndpointHandler strips FLS-denied fields and avoids raw 500 error reflection', () => {
        it('omits FLS-denied fields from getEntityFieldMetadata and returns generic 500 error on failure', async () => {
            const entity = new EntityInfo({
                ID: 'E1111111-1111-4111-8111-111111111111',
                Name: 'Employees',
                SchemaName: 'dbo',
                BaseTable: 'Employee',
                BaseView: 'vwEmployees',
                Fields: [
                    new EntityFieldInfo({ ID: 'f1', EntityID: 'E1111111-1111-4111-8111-111111111111', Sequence: 1, Name: 'Name', Entity: 'Employees', Type: 'nvarchar', AllowsNull: false }),
                    new EntityFieldInfo({ ID: 'f2', EntityID: 'E1111111-1111-4111-8111-111111111111', Sequence: 2, Name: 'SSN', Entity: 'Employees', Type: 'nvarchar', AllowsNull: true }),
                ],
                Permissions: [
                    new EntityPermissionInfo({ EntityID: 'E1111111-1111-4111-8111-111111111111', RoleID: ROLE_UI_ID, CanRead: true }),
                ],
            });
            vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['ssn']));
            Metadata.Provider = {
                Entities: [entity],
                EntityByName: (name: string) => (name === 'Employees' ? entity : undefined),
            } as unknown as IMetadataProvider;

            const handler = new RESTEndpointHandler({} as never, { enabled: true });
            const json = vi.fn();
            const status = vi.fn().mockReturnValue({ json });
            const res = { json, status } as unknown as Response;
            const req = { params: { entityName: 'Employees' }, mjUser: USER_A } as unknown as Request;

            await (handler as unknown as { getEntityFieldMetadata: (r: Request, s: Response) => Promise<void> }).getEntityFieldMetadata(req, res);
            expect(json).toHaveBeenCalledTimes(1);
            const returnedFields = json.mock.calls[0][0] as Array<{ Name: string }>;
            expect(returnedFields.map((f) => f.Name)).toEqual(['Name']);

            // Trigger an unexpected error and verify raw SQL/internal message is NOT reflected
            Metadata.Provider = {
                EntityByName: () => {
                    throw new Error('SQL Server internal table dbo.SecretCreds failed');
                },
            } as unknown as IMetadataProvider;
            json.mockClear();
            status.mockClear();
            await (handler as unknown as { getEntityFieldMetadata: (r: Request, s: Response) => Promise<void> }).getEntityFieldMetadata(req, res);
            expect(status).toHaveBeenCalledWith(500);
            expect(json).toHaveBeenCalledWith({ error: 'Internal server error' });
        });
    });

    describe('SEC-29: CreateGlobalCorsMiddleware same-origin form POSTs with explicit allowedOrigins', () => {
        it('permits same-origin and configured selfOrigins while rejecting foreign origins', async () => {
            const mw = CreateGlobalCorsMiddleware(
                { allowedOrigins: ['https://app.example.com'], allowCredentials: true },
                [],
                [],
                undefined,
                ['https://api.example.com/v1'],
            );
            const runCors = (origin: string, host = 'api.internal:4000', protocol = 'http'): Promise<Error | undefined> =>
                new Promise((resolve) => {
                    const headers = new Map<string, unknown>();
                    const req = {
                        method: 'POST',
                        path: '/magic-link/redeem',
                        originalUrl: '/magic-link/redeem',
                        protocol,
                        headers: { origin, host },
                    } as unknown as Request;
                    const res = {
                        headersSent: false,
                        getHeader: (k: string) => headers.get(k.toLowerCase()),
                        setHeader: (k: string, v: unknown) => headers.set(k.toLowerCase(), v),
                        end: vi.fn(),
                        writeHead: vi.fn(),
                    } as unknown as Response;
                    mw(req, res, (err?: unknown) => resolve(err as Error | undefined));
                });

            // Same-origin matching request protocol://host
            expect(await runCors('http://api.internal:4000')).toBeUndefined();
            // Same-origin matching configured publicUrl origin (TLS proxy)
            expect(await runCors('https://api.example.com')).toBeUndefined();
            // Explicitly allowlisted SPA origin
            expect(await runCors('https://app.example.com')).toBeUndefined();
            // Foreign origin is rejected
            const foreignErr = await runCors('https://evil.example.com');
            expect(foreignErr).toBeInstanceOf(Error);
            expect(foreignErr?.message).toMatch(/not allowed by CORS/i);
        });
    });
});
