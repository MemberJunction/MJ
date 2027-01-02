import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PubSubEngine } from 'type-graphql';

vi.mock('../config.js', () => ({
    configInfo: {},
}));

import { RegisterClass } from '@memberjunction/global';
import { WorkflowPreviewServerOperation } from '@memberjunction/task-graph';
import {
    BaseRemotableOperation,
    RemoteOperationError,
    type IMetadataProvider,
    type RemoteOpInvokeOptions,
    type RemoteOpResult,
    UserInfo,
    type RemoteOpServerContext,
} from '@memberjunction/core';
import { RemoteOperationEngineBase } from '@memberjunction/core-entities';
import { DispatchRemoteOperationInProcess, RemoteOperationGovernanceRegistry, type RemoteOpScopeAuthorizer, type RemoteOpScopeAuthorizerParams } from '@memberjunction/core';
import {
    ExecuteRemoteOperationResolver,
    ExecuteRemoteOperationInput,
    RemoteOperationProgressFilter,
    type RemoteOperationProgressTopicPayload,
} from '../resolvers/ExecuteRemoteOperationResolver.js';
import { InstallRemoteOperationServerGovernance } from '../operations/RemoteOperationServerGovernance.js';
import type { AppContext } from '../types.js';

interface TestOpInput {
    message: string;
}

interface TestOpOutput {
    echoed: string;
    origin?: string;
    ip?: string;
    sessionId?: string;
    apiKeyHash?: string;
}

@RegisterClass(BaseRemotableOperation, 'TestServer.ContextEcho')
class ContextEchoOperation extends BaseRemotableOperation<TestOpInput, TestOpOutput> {
    public readonly OperationKey = 'TestServer.ContextEcho';
    public override readonly ContractFingerprint = 'ro_fp_expected12345678';
    public override readonly AllowScopeLimitedPrincipals = true;

    protected override async Authorize(
        _input: TestOpInput,
        _user: UserInfo,
        context?: RemoteOpServerContext,
    ): Promise<boolean> {
        return context?.requestOrigin !== 'https://evil.example.com';
    }

    public static ExecuteCount = 0;

    protected override async InternalExecute(
        input: TestOpInput,
        _provider: IMetadataProvider,
        _user: UserInfo,
        context: RemoteOpServerContext,
    ): Promise<TestOpOutput> {
        ContextEchoOperation.ExecuteCount++;
        return {
            echoed: input.message,
            origin: context.requestOrigin,
            ip: context.clientIp,
            sessionId: context.sessionId,
            apiKeyHash: context.apiKeyHash,
        };
    }
}
void ContextEchoOperation;

@RegisterClass(BaseRemotableOperation, 'TestServer.StructuredFailure')
class StructuredFailureOperation extends BaseRemotableOperation<TestOpInput, TestOpOutput> {
    public readonly OperationKey = 'TestServer.StructuredFailure';

    protected override async InternalExecute(): Promise<TestOpOutput> {
        throw new RemoteOperationError('CUSTOM_DOMAIN_CODE', 'Structured domain validation rejected request');
    }
}
void StructuredFailureOperation;

@RegisterClass(BaseRemotableOperation, 'TestServer.ArtifactMagicBlocked')
class ArtifactMagicBlockedOperation extends BaseRemotableOperation<{ ArtifactID?: string }, TestOpOutput> {
    public readonly OperationKey = 'TestServer.ArtifactMagicBlocked';
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }
    public override get RequiredScope(): string {
        return 'artifact:read';
    }
    public override GetScopeResourceIds(input: { ArtifactID?: string }): string[] {
        return input?.ArtifactID ? [input.ArtifactID] : [];
    }

    protected override async InternalExecute(input: { ArtifactID?: string }): Promise<TestOpOutput> {
        return { echoed: input.ArtifactID ?? 'ok' };
    }
}
void ArtifactMagicBlockedOperation;

describe('ExecuteRemoteOperationResolver', () => {
    const fakeUser = { ID: 'user-1', Email: 'ada@example.com' } as UserInfo;
    const pubSub: PubSubEngine = {
        publish: vi.fn(async () => undefined),
        subscribe: vi.fn(async () => 1),
        unsubscribe: vi.fn(),
        asyncIterator: vi.fn(),
    } as PubSubEngine;

    let previousScopeAuthorizer: RemoteOpScopeAuthorizer | undefined;
    let scopeAuthorizerMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        ContextEchoOperation.ExecuteCount = 0;
        vi.spyOn(RemoteOperationEngineBase.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(RemoteOperationEngineBase.Instance, 'IsInvokable').mockReturnValue({ Invokable: true });
        vi.spyOn(RemoteOperationEngineBase.Instance, 'GetContractFingerprint').mockReturnValue(undefined);
        InstallRemoteOperationServerGovernance();
        previousScopeAuthorizer = RemoteOperationGovernanceRegistry.Instance.GetScopeAuthorizer();
        scopeAuthorizerMock = vi.fn(async (_params: RemoteOpScopeAuthorizerParams): Promise<void> => undefined);
        RemoteOperationGovernanceRegistry.Instance.RegisterScopeAuthorizer(scopeAuthorizerMock);
    });

    afterEach(() => {
        RemoteOperationGovernanceRegistry.Instance.RegisterScopeAuthorizer(previousScopeAuthorizer);
    });

    function buildContext(overrides: Partial<AppContext> = {}): {
        ctx: AppContext;
        capturedOptions: RemoteOpInvokeOptions[];
    } {
        const capturedOptions: RemoteOpInvokeOptions[] = [];
        const provider = {
            RouteOperation: async <TIn, TOut>(
                key: string,
                opInput: TIn,
                options: RemoteOpInvokeOptions = {},
            ): Promise<RemoteOpResult<TOut>> => {
                capturedOptions.push(options);
                return DispatchRemoteOperationInProcess<TIn, TOut>(
                    key,
                    opInput,
                    options,
                    provider as IMetadataProvider,
                    fakeUser,
                );
            },
        };

        const ctx: AppContext = {
            dataSource: {} as AppContext['dataSource'],
            dataSources: [],
            providers: [{ provider: provider as AppContext['providers'][number]['provider'], type: 'Read-Write' }],
            userPayload: {
                email: 'ada@example.com',
                userRecord: fakeUser,
                sessionId: 'sess-abc-123',
                apiKeyHash: 'hash-xyz-987',
            },
            RequestOrigin: 'https://app.example.com',
            ClientIp: '198.51.100.24',
            ...overrides,
        };
        return { ctx, capturedOptions };
    }

    it('blocks a workflow:read-only API key from enabling paid workflow previews before execution', async () => {
        scopeAuthorizerMock.mockImplementation(async (params: RemoteOpScopeAuthorizerParams): Promise<void> => {
            if (params.ScopePath !== 'workflow:read') {
                throw new Error('Missing scope ' + params.ScopePath);
            }
        });
        const { ctx } = buildContext();
        const result = await new ExecuteRemoteOperationResolver().ExecuteRemoteOperation({
            operationKey: new WorkflowPreviewServerOperation().OperationKey,
            inputJSON: JSON.stringify({ ArtifactID: 'artifact', AllowAIExecution: true, MaxBudgetUSD: 0.25 }),
            invokeMode: 'attached',
        }, ctx, pubSub);
        expect(result.success).toBe(false);
        expect(result.resultCode).toBe('SCOPE_DENIED');
        expect(scopeAuthorizerMock).toHaveBeenCalledWith(expect.objectContaining({ ScopePath: 'workflow:write' }));
    });

    it('forwards RequestOrigin, ClientIp, sessionId, and apiKeyHash into RouteOperation and Authorize/InternalExecute', async () => {
        const resolver = new ExecuteRemoteOperationResolver();
        const { ctx, capturedOptions } = buildContext();

        const input: ExecuteRemoteOperationInput = {
            operationKey: 'TestServer.ContextEcho',
            inputJSON: JSON.stringify({ message: 'hi' }),
            invokeMode: 'attached',
            contractFingerprint: 'ro_fp_expected12345678',
        };

        const res = await resolver.ExecuteRemoteOperation(input, ctx, pubSub);
        expect(res.success).toBe(true);
        expect(res.resultCode).toBe('SUCCESS');
        expect(capturedOptions).toHaveLength(1);
        expect(capturedOptions[0].requestOrigin).toBe('https://app.example.com');
        expect(capturedOptions[0].clientIp).toBe('198.51.100.24');
        expect(capturedOptions[0].sessionId).toBe('sess-abc-123');
        expect(capturedOptions[0].apiKeyHash).toBe('hash-xyz-987');

        const parsed = JSON.parse(res.outputJSON!) as TestOpOutput;
        expect(parsed).toEqual({
            echoed: 'hi',
            origin: 'https://app.example.com',
            ip: '198.51.100.24',
            sessionId: 'sess-abc-123',
            apiKeyHash: 'hash-xyz-987',
        });
    });

    it('enforces Authorize against context.requestOrigin', async () => {
        const resolver = new ExecuteRemoteOperationResolver();
        const { ctx } = buildContext({ RequestOrigin: 'https://evil.example.com' });

        const res = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'TestServer.ContextEcho',
                inputJSON: JSON.stringify({ message: 'hi' }),
                invokeMode: 'attached',
            },
            ctx,
            pubSub,
        );
        expect(res.success).toBe(false);
        expect(res.resultCode).toBe('FORBIDDEN');
    });

    it('rejects stale client contractFingerprint with CONTRACT_MISMATCH before running operation', async () => {
        const resolver = new ExecuteRemoteOperationResolver();
        const { ctx, capturedOptions } = buildContext();

        const res = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'TestServer.ContextEcho',
                inputJSON: JSON.stringify({ message: 'hi' }),
                invokeMode: 'attached',
                contractFingerprint: 'ro_fp_stale00000000000',
            },
            ctx,
            pubSub,
        );
        expect(res.success).toBe(false);
        expect(res.resultCode).toBe('CONTRACT_MISMATCH');
        expect(ContextEchoOperation.ExecuteCount).toBe(0);
    });

    it('surfaces custom RemoteOperationError ResultCodes on the GraphQL result', async () => {
        const resolver = new ExecuteRemoteOperationResolver();
        const { ctx } = buildContext();

        const res = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'TestServer.StructuredFailure',
                inputJSON: JSON.stringify({ message: 'check' }),
                invokeMode: 'attached',
            },
            ctx,
            pubSub,
        );
        expect(res.success).toBe(false);
        expect(res.resultCode).toBe('CUSTOM_DOMAIN_CODE');
        expect(res.errorMessage).toBe('Structured domain validation rejected request');
    });

    it('N1 / S4: allows non-artifact Magic Link remote ops, rejects DisallowMagicLinkScope ops, and rejects empty GetScopeResourceIds without key fallback', async () => {
        const resolver = new ExecuteRemoteOperationResolver();
        const { ctx, capturedOptions } = buildContext();
        const magicUser = new UserInfo(undefined, {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Guest',
            Email: 'guest@magic-link.local',
            IsActive: true,
        });
        magicUser.IsMagicLinkAnonymous = true;
        ctx.userPayload = { ...ctx.userPayload!, userRecord: magicUser };

        // Non-artifact op (DisallowMagicLinkScope === false) still works for Magic Link sessions (e.g. Open Apps visitor ops)
        const allowedMagicRes = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'TestServer.ContextEcho',
                inputJSON: JSON.stringify({ message: 'visitor-ok' }),
                invokeMode: 'attached',
            },
            ctx,
            pubSub,
        );
        expect(allowedMagicRes.success).toBe(true);
        expect(capturedOptions).toHaveLength(1);

        // Ops opting into DisallowMagicLinkScope (all 5 artifact server ops) are rejected for Magic Link sessions
        const blockedMagicRes = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'TestServer.ArtifactMagicBlocked',
                inputJSON: JSON.stringify({ ArtifactID: '11111111-2222-4333-8444-555555555555' }),
                invokeMode: 'attached',
            },
            ctx,
            pubSub,
        );
        expect(blockedMagicRes.success).toBe(false);
        expect(blockedMagicRes.resultCode).toBe('FORBIDDEN');
        expect(blockedMagicRes.errorMessage).toContain('Magic Link');
        expect(ContextEchoOperation.ExecuteCount).toBe(1);

        // S4: Normal user invoking an op whose GetScopeResourceIds returns [] fails closed with INVALID_INPUT
        scopeAuthorizerMock.mockClear();
        const { ctx: normalCtx } = buildContext();
        const emptyScopeRes = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'TestServer.ArtifactMagicBlocked',
                inputJSON: JSON.stringify({}),
                invokeMode: 'attached',
            },
            normalCtx,
            pubSub,
        );
        expect(emptyScopeRes.success).toBe(false);
        expect(emptyScopeRes.resultCode).toBe('INVALID_INPUT');
        expect(scopeAuthorizerMock).not.toHaveBeenCalled();
    });

    it('F-12: RemoteOperationProgressFilter isolates named users and anonymous magic-link guests sharing SHARED_ANONYMOUS_USER_ID, and strips OwnerKey', () => {
        const ALICE_ID = '11111111-1111-4111-8111-111111111111';
        const BOB_ID = '22222222-2222-4222-8222-222222222222';
        const SHARED_ANON_ID = '33333333-3333-4333-8333-333333333333';

        const alice = { ID: ALICE_ID, Email: 'alice@example.com' } as UserInfo;
        const bob = { ID: BOB_ID, Email: 'bob@example.com' } as UserInfo;
        const guestA = {
            ID: SHARED_ANON_ID,
            Email: 'guest@magic-link.local',
            IsMagicLinkAnonymous: true,
            MagicLinkScope: { ResourceID: 'artifact-A' },
        } as unknown as UserInfo;
        const guestB = {
            ID: SHARED_ANON_ID,
            Email: 'guest@magic-link.local',
            IsMagicLinkAnonymous: true,
            MagicLinkScope: { ResourceID: 'artifact-B' },
        } as unknown as UserInfo;
        const guestUnscoped = {
            ID: SHARED_ANON_ID,
            Email: 'guest@magic-link.local',
            IsMagicLinkAnonymous: true,
        } as unknown as UserInfo;

        const ctxFor = (u: UserInfo | undefined): AppContext => ({
            userPayload: u ? { email: u.Email, userRecord: u } : undefined,
        } as unknown as AppContext);

        // Named user isolation
        const namedPayload: RemoteOperationProgressTopicPayload = {
            ChannelId: 'chan-1',
            ProgressJSON: '{"percent":50}',
            OwnerKey: ALICE_ID,
        };
        expect(RemoteOperationProgressFilter({ payload: namedPayload, args: { channelId: 'chan-1' }, context: ctxFor(alice) })).toBe(true);
        expect(RemoteOperationProgressFilter({ payload: namedPayload, args: { channelId: 'chan-1' }, context: ctxFor(bob) })).toBe(false);
        expect(RemoteOperationProgressFilter({ payload: namedPayload, args: { channelId: 'chan-2' }, context: ctxFor(alice) })).toBe(false);

        // Anonymous magic-link guest isolation despite identical SHARED_ANONYMOUS_USER_ID
        const anonPayload: RemoteOperationProgressTopicPayload = {
            ChannelId: 'chan-anon',
            ProgressJSON: '{"percent":75}',
            OwnerKey: `${SHARED_ANON_ID.toLowerCase()}|artifact-A`,
        };
        expect(RemoteOperationProgressFilter({ payload: anonPayload, args: { channelId: 'chan-anon' }, context: ctxFor(guestA) })).toBe(true);
        expect(RemoteOperationProgressFilter({ payload: anonPayload, args: { channelId: 'chan-anon' }, context: ctxFor(guestB) })).toBe(false);
        expect(RemoteOperationProgressFilter({ payload: anonPayload, args: { channelId: 'chan-anon' }, context: ctxFor(guestUnscoped) })).toBe(false);

        // Strips OwnerKey on GraphQL projection
        const projected = new ExecuteRemoteOperationResolver().RemoteOperationProgress(anonPayload, 'chan-anon');
        expect('OwnerKey' in projected).toBe(false);
        expect(projected).toEqual({ ChannelId: 'chan-anon', ProgressJSON: '{"percent":75}' });
    });
});
