import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseRemotableOperation, RemoteOpServerContext } from '../generic/baseRemotableOperation';
import { DispatchRemoteOperationInProcess } from '../generic/remoteOperationDispatch';
import {
    ComputeEffectiveRemoteOpPolicy,
    DEFAULT_FALLBACK_API_KEY_SCOPE,
    EvaluateRemoteOpInvokability,
    GetProviderIsolationKey,
    IsValidRemoteOpInvokeMode,
    NormalizeRemoteOpInvokeMode,
    PublicRemoteOperationError,
    REMOTE_OP_RESULT_CODES,
    RemoteOperationGovernanceRegistry,
    SanitizeRemoteOpInput,
    type RemoteOpAuditEvent,
    type RemoteOpMetadataSnapshot,
} from '../generic/remoteOperationGovernance';
import { SaveEntityGraphOperation } from '../generic/saveEntityGraphOperation';
import { UserInfo } from '../generic/securityInfo';
import type { IMetadataProvider, RemoteOpScopeAuthorizerParams } from '../generic/interfaces';

function makeUser(overrides: Partial<UserInfo> & { AuthMethod?: UserInfo['AuthMethod'] } = {}): UserInfo {
    const u = {
        ID: '11111111-1111-1111-1111-111111111111',
        Name: 'Test User',
        Email: 'test@example.com',
        IsActive: true,
        Type: 'User',
        UserRoles: [{ RoleID: 'role-ui', Role: 'UI' }],
        IsMagicLinkAnonymous: false,
        MagicLinkScope: undefined,
        ...overrides,
    } as unknown as UserInfo;
    return u;
}

function makeProvider(overrides: Partial<IMetadataProvider> = {}): IMetadataProvider {
    return {
        Authorizations: [],
        Entities: [],
        EntityByName: () => undefined,
        ...overrides,
    } as unknown as IMetadataProvider;
}

class TestInternalOp extends BaseRemotableOperation<{ value?: string }, { echoed?: string }> {
    public readonly OperationKey = 'GovTest.Internal';
    public readonly ExecutionMode = 'Sync' as const;
    public override readonly ExposureTier = 'Internal' as const;
    public override readonly SideEffectClass = 'Write' as const;
    public ScopeCalls = 0;

    public override GetScopeResourceIds(_input: { value?: string }): string[] {
        this.ScopeCalls++;
        return ['res-1'];
    }

    protected override async InternalExecute(input: { value?: string }): Promise<{ echoed?: string }> {
        return { echoed: input?.value };
    }
}

class TestExternalReadOp extends BaseRemotableOperation<{ q?: string }, { ok: boolean; q?: string }> {
    public readonly OperationKey = 'GovTest.ExternalRead';
    public readonly ExecutionMode = 'Sync' as const;
    public override readonly ExposureTier = 'AuthenticatedExternal' as const;
    public override readonly SideEffectClass = 'Read' as const;
    public override readonly RequiredScope = 'govtest:read';

    protected override async InternalExecute(input: { q?: string }): Promise<{ ok: boolean; q?: string }> {
        return { ok: true, q: input?.q };
    }
}

class TestPublicReadOp extends BaseRemotableOperation<{ ping?: string }, { pong: string }> {
    public readonly OperationKey = 'GovTest.PublicRead';
    public readonly ExecutionMode = 'Sync' as const;
    public override readonly ExposureTier = 'PublicAnonymous' as const;
    public override readonly SideEffectClass = 'Read' as const;
    public override readonly AllowedPrincipalClasses = ['PublicAnonymous', 'UserJWT'] as const;

    protected override async InternalExecute(input: { ping?: string }): Promise<{ pong: string }> {
        return { pong: input?.ping ?? 'pong' };
    }
}

class TestSlowSqlFailOp extends BaseRemotableOperation<{ delayMs?: number; failSql?: boolean; failPublic?: boolean }, { done: boolean }> {
    public readonly OperationKey = 'GovTest.SlowOrFail';
    public readonly ExecutionMode = 'Sync' as const;
    public override readonly ExposureTier = 'AuthenticatedExternal' as const;
    public override readonly TimeoutMS = 60;
    public override readonly MaxConcurrency = 1;

    protected override async InternalExecute(
        input: { delayMs?: number; failSql?: boolean; failPublic?: boolean },
        _provider: IMetadataProvider,
        _user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<{ done: boolean }> {
        if (input?.failSql) {
            throw new Error("SELECT SecretHash FROM [__mj].[User] WHERE ID='abc' -- invalid column SecretHash");
        }
        if (input?.failPublic) {
            throw new PublicRemoteOperationError('VALIDATION_FAILED', 'Please provide a valid display name.');
        }
        if (input?.delayMs) {
            await new Promise((r) => setTimeout(r, input.delayMs));
        }
        return { done: true };
    }
}

function dispatch<TIn, TOut>(
    provider: IMetadataProvider,
    operationKey: string,
    input: TIn,
    options: Parameters<typeof DispatchRemoteOperationInProcess>[2],
) {
    return DispatchRemoteOperationInProcess<TIn, TOut>(operationKey, input, options, provider);
}

describe('Remote Operation Governance (Phase 0 & Phase 1)', () => {
    const registry = RemoteOperationGovernanceRegistry.Instance;
    let metadataByKey: Map<string, RemoteOpMetadataSnapshot>;
    let auditEvents: RemoteOpAuditEvent[];

    beforeAll(() => {
        const cf = MJGlobal.Instance.ClassFactory;
        cf.Register(BaseRemotableOperation, TestInternalOp, 'GovTest.Internal', 1, true);
        cf.Register(BaseRemotableOperation, TestExternalReadOp, 'GovTest.ExternalRead', 1, true);
        cf.Register(BaseRemotableOperation, TestPublicReadOp, 'GovTest.PublicRead', 1, true);
        cf.Register(BaseRemotableOperation, TestSlowSqlFailOp, 'GovTest.SlowOrFail', 1, true);
    });

    beforeEach(() => {
        metadataByKey = new Map();
        auditEvents = [];
        registry.RegisterMetadataResolver({
            ResolveMetadata: async (key) => metadataByKey.get(key.toLowerCase()),
        });
        registry.RegisterScopeAuthorizer(null);
        registry.RegisterRateLimiter(null);
        registry.RegisterAuditSink({
            RecordAuditEvent: async (ev) => {
                auditEvents.push(ev);
            },
        });


    });

    afterEach(() => {
        registry.RegisterMetadataResolver(null);
        registry.RegisterScopeAuthorizer(null);
        registry.RegisterRateLimiter(null);
        registry.RegisterAuditSink(null);
    });

    describe('ComputeEffectiveRemoteOpPolicy (Code Floor ∩ Release Metadata ∩ Operator Override)', () => {
        it('never allows metadata to widen beyond the Code Floor', () => {
            const policy = ComputeEffectiveRemoteOpPolicy(
                { OperationKey: 'GovTest.Internal', ExposureTier: 'Internal', SideEffectClass: 'Write' },
                {
                    OperationKey: 'GovTest.Internal',
                    Status: 'Active',
                    GenerationType: 'Manual',
                    CodeApprovalStatus: 'Approved',
                    ExposureTier: 'PublicAnonymous',
                    SideEffectClass: 'Read',
                },
            );
            expect(policy.ExposureTier).toBe('Internal');
            expect(policy.SideEffectClass).toBe('Write');
        });

        it('applies OperatorExposureOverride demotion and OperatorIsInvokableOverride kill-switch', () => {
            const demoted = ComputeEffectiveRemoteOpPolicy(
                { OperationKey: 'GovTest.PublicRead', ExposureTier: 'PublicAnonymous', SideEffectClass: 'Read' },
                {
                    OperationKey: 'GovTest.PublicRead',
                    Status: 'Active',
                    GenerationType: 'Manual',
                    CodeApprovalStatus: 'Approved',
                    ExposureTier: 'PublicAnonymous',
                    OperatorExposureOverride: 'Internal',
                    MaxCallsPerMinute: 100,
                    OperatorMaxCallsPerMinuteOverride: 10,
                },
            );
            expect(demoted.ExposureTier).toBe('Internal');
            expect(demoted.MaxCallsPerMinute).toBe(10);

            const killed = ComputeEffectiveRemoteOpPolicy(
                { OperationKey: 'GovTest.PublicRead', ExposureTier: 'PublicAnonymous' },
                {
                    OperationKey: 'GovTest.PublicRead',
                    Status: 'Active',
                    GenerationType: 'Manual',
                    CodeApprovalStatus: 'Approved',
                    ExposureTier: 'PublicAnonymous',
                    OperatorIsInvokableOverride: false,
                },
            );
            expect(killed.Invokable).toBe(false);
            expect(killed.UnavailableResultCode).toBe('OPERATION_DISABLED');
        });

        it('fails closed to Internal exposure for uncataloged code-only operations', () => {
            const policy = ComputeEffectiveRemoteOpPolicy(
                { OperationKey: 'Uncataloged.Op', ExposureTier: 'PublicAnonymous' },
                undefined,
            );
            expect(policy.ExposureTier).toBe('Internal');
        });
    });

    describe('Unified Dispatch Governance Gates', () => {
        it('fails closed for API-key callers when RequiredScope is unset (enforces remoteop:execute)', async () => {
            const checked: RemoteOpScopeAuthorizerParams[] = [];
            const res = await dispatch(
                makeProvider(),
                'GovTest.Internal',
                { value: 'hi' },
                {
                    user: makeUser(),
                    Channel: 'GraphQL',
                    AuthMethod: 'APIKey',
                    apiKeyHash: 'hash-unscoped',
                    ScopeAuthorizer: async (p) => {
                        checked.push(p);
                        throw new Error('Scope denied');
                    },
                },
            );
            expect(res.Success).toBe(false);
            expect(res.ResultCode).toBe('SCOPE_DENIED');
            expect(checked).toHaveLength(1);
            expect(checked[0].ScopePath).toBe(DEFAULT_FALLBACK_API_KEY_SCOPE);
        });

        it('runs IsInvokable and MaxInputBytes BEFORE GetScopeResourceIds', async () => {
            const opSpy = vi.spyOn(TestInternalOp.prototype, 'GetScopeResourceIds');
            metadataByKey.set('govtest.internal', {
                OperationKey: 'GovTest.Internal',
                Status: 'Disabled',
                GenerationType: 'Manual',
                CodeApprovalStatus: 'Approved',
            });

            const disabledRes = await dispatch(
                makeProvider(),
                'GovTest.Internal',
                { value: 'test' },
                { user: makeUser(), Channel: 'InProcess', apiKeyHash: 'hash-1', ScopeAuthorizer: async () => undefined },
            );
            expect(disabledRes.Success).toBe(false);
            expect(disabledRes.ResultCode).toBe('OPERATION_DISABLED');
            expect(opSpy).not.toHaveBeenCalled();

            metadataByKey.set('govtest.internal', {
                OperationKey: 'GovTest.Internal',
                Status: 'Active',
                GenerationType: 'Manual',
                CodeApprovalStatus: 'Approved',
                MaxInputBytes: 10,
            });
            const tooLargeRes = await dispatch(
                makeProvider(),
                'GovTest.Internal',
                { value: '0123456789abcdef' },
                { user: makeUser(), Channel: 'InProcess', apiKeyHash: 'hash-1', ScopeAuthorizer: async () => undefined },
            );
            expect(tooLargeRes.Success).toBe(false);
            expect(tooLargeRes.ResultCode).toBe('INPUT_TOO_LARGE');
            expect(opSpy).not.toHaveBeenCalled();
            opSpy.mockRestore();
        });

        it('blocks Internal operations on ExternalGraphQL and ExternalREST channels', async () => {
            const resGql = await dispatch(
                makeProvider(),
                'GovTest.Internal',
                {},
                { user: makeUser(), Channel: 'ExternalGraphQL', AuthMethod: 'UserJWT' },
            );
            expect(resGql.Success).toBe(false);
            expect(resGql.ResultCode).toBe('FORBIDDEN_EXTERNAL_SURFACE');

            const resRest = await dispatch(
                makeProvider(),
                'GovTest.Internal',
                {},
                { user: makeUser(), Channel: 'ExternalREST', AuthMethod: 'UserJWT' },
            );
            expect(resRest.Success).toBe(false);
            expect(resRest.ResultCode).toBe('FORBIDDEN_EXTERNAL_SURFACE');
        });

        it('enforces AllowedPrincipalClasses and PublicAnonymous authentication boundary', async () => {
            metadataByKey.set('govtest.publicread', {
                OperationKey: 'GovTest.PublicRead',
                Status: 'Active',
                GenerationType: 'Manual',
                CodeApprovalStatus: 'Approved',
                ExposureTier: 'PublicAnonymous',
                SideEffectClass: 'Read',
                AllowedPrincipalClasses: 'PublicAnonymous,UserJWT',
            });

            const anonOk = await dispatch(
                makeProvider(),
                'GovTest.PublicRead',
                { ping: 'hello' },
                { Channel: 'ExternalREST', AuthMethod: 'PublicAnonymous' },
            );
            expect(anonOk.Success).toBe(true);
            expect(anonOk.Output).toEqual({ pong: 'hello' });

            const apiKeyRefused = await dispatch(
                makeProvider(),
                'GovTest.PublicRead',
                { ping: 'hello' },
                { user: makeUser(), Channel: 'ExternalREST', AuthMethod: 'APIKey', apiKeyHash: 'h1', ScopeAuthorizer: async () => undefined },
            );
            expect(apiKeyRefused.Success).toBe(false);
            expect(apiKeyRefused.ResultCode).toBe('FORBIDDEN_PRINCIPAL_CLASS');

            metadataByKey.set('govtest.externalread', {
                OperationKey: 'GovTest.ExternalRead',
                Status: 'Active',
                GenerationType: 'Manual',
                CodeApprovalStatus: 'Approved',
                ExposureTier: 'AuthenticatedExternal',
                SideEffectClass: 'Read',
            });
            const anonDenied = await dispatch(
                makeProvider(),
                'GovTest.ExternalRead',
                {},
                { Channel: 'ExternalREST', AuthMethod: 'PublicAnonymous' },
            );
            expect(anonDenied.Success).toBe(false);
            expect(anonDenied.ResultCode).toBe('UNAUTHENTICATED');
        });

        it('enforces MaxCallsPerMinute, TimeoutMS, MaxConcurrency, DefaultAuditLevel, and SQL error redaction', async () => {
            metadataByKey.set('govtest.sloworfail', {
                OperationKey: 'GovTest.SlowOrFail',
                Status: 'Active',
                GenerationType: 'Manual',
                CodeApprovalStatus: 'Approved',
                ExposureTier: 'AuthenticatedExternal',
                MaxCallsPerMinute: 100,
                DefaultAuditLevel: 'Always',
            });

            // SQL error redaction
            const sqlFail = await dispatch(
                makeProvider(),
                'GovTest.SlowOrFail',
                { failSql: true },
                { user: makeUser(), Channel: 'ExternalREST', AuthMethod: 'UserJWT' },
            );
            expect(sqlFail.Success).toBe(false);
            expect(sqlFail.ErrorMessage).not.toContain('SELECT SecretHash');
            expect(auditEvents.length).toBeGreaterThanOrEqual(1);

            // PublicRemoteOperationError passes clean user-facing message through
            const pubFail = await dispatch(
                makeProvider(),
                'GovTest.SlowOrFail',
                { failPublic: true },
                { user: makeUser(), Channel: 'ExternalREST', AuthMethod: 'UserJWT' },
            );
            expect(pubFail.Success).toBe(false);
            expect(pubFail.ResultCode).toBe('VALIDATION_FAILED');
            expect(pubFail.ErrorMessage).toBe('Please provide a valid display name.');

            // TimeoutMS enforcement
            const timedOut = await dispatch(
                makeProvider(),
                'GovTest.SlowOrFail',
                { delayMs: 250 },
                { user: makeUser(), Channel: 'ExternalREST', AuthMethod: 'UserJWT' },
            );
            expect(timedOut.Success).toBe(false);
            expect(timedOut.ResultCode).toBe('TIMEOUT');

            // Rate limit enforcement
            metadataByKey.set('govtest.externalread', {
                OperationKey: 'GovTest.ExternalRead',
                Status: 'Active',
                GenerationType: 'Manual',
                CodeApprovalStatus: 'Approved',
                ExposureTier: 'AuthenticatedExternal',
                MaxCallsPerMinute: 1,
            });
            const uRl = makeUser({ ID: '22222222-2222-2222-2222-222222222222' });
            const rateProvider = makeProvider();
            const r1 = await dispatch(rateProvider, 'GovTest.ExternalRead', { q: '1' }, { user: uRl, Channel: 'ExternalREST', AuthMethod: 'UserJWT' });
            const r2 = await dispatch(rateProvider, 'GovTest.ExternalRead', { q: '2' }, { user: uRl, Channel: 'ExternalREST', AuthMethod: 'UserJWT' });
            expect(r1.Success).toBe(true);
            expect(r2.Success).toBe(false);
            expect(r2.ResultCode).toBe('RATE_LIMIT_EXCEEDED');
        });

        it('strips prototype-pollution keys during SanitizeRemoteOpInput', () => {
            const raw = JSON.parse('{"safe":"ok","__proto__":{"polluted":true},"nested":{"constructor":{"x":1},"keep":42}}') as Record<string, unknown>;
            const sanitized = SanitizeRemoteOpInput(raw) as Record<string, unknown>;
            expect(sanitized.safe).toBe('ok');
            expect(Object.prototype.hasOwnProperty.call(sanitized, '__proto__')).toBe(false);
            expect((sanitized.nested as Record<string, unknown>).keep).toBe(42);
            expect(Object.prototype.hasOwnProperty.call(sanitized.nested as object, 'constructor')).toBe(false);
        });
    });

    describe('SaveEntityGraphOperation security hardening', () => {
        it('hard-locks ExposureTier to Internal and derives per-entity CRUD scopes recursively', async () => {
            const op = new SaveEntityGraphOperation();
            expect(op.ExposureTier).toBe('Internal');

            const scopes = await op.GetRequiredScopes({
                EntityName: 'Orders',
                IsExistingRecord: false,
                Fields: { Name: 'Order 1' },
                Companions: [
                    {
                        Name: 'OrderItems',
                        Data: {
                            Items: [{ EntityName: 'Order Items', IsNew: true, Fields: { Qty: 1 } }],
                            Removed: [{ ID: 'item-1' }],
                        },
                    },
                    {
                        Name: 'ShippingAddress',
                        Data: {
                            EntityName: 'Addresses',
                            IsNew: false,
                            Fields: { City: 'Austin' },
                        },
                    },
                ],
            });

            expect(scopes).toEqual(
                expect.arrayContaining([
                    { Scope: 'entity:create', ResourceIds: expect.arrayContaining(['Orders', 'Order Items']) },
                    { Scope: 'entity:delete', ResourceIds: ['Order Items'] },
                    { Scope: 'entity:update', ResourceIds: ['Addresses'] },
                ]),
            );
        });

        it('propagates GetEntityObject failures instead of substituting parent entity name for companion removals (M11)', async () => {
            const op = new SaveEntityGraphOperation();
            const failingProvider = {
                GetEntityObject: async () => {
                    throw new Error('Metadata store unavailable');
                },
            } as unknown as IMetadataProvider;

            await expect(
                op.GetRequiredScopes(
                    {
                        EntityName: 'Orders',
                        IsExistingRecord: true,
                        Fields: { ID: 'ord-1' },
                        Companions: [
                            {
                                Name: 'Lines',
                                Data: {
                                    Items: [],
                                    Removed: [{ ID: 'line-1' }],
                                },
                            },
                        ],
                    },
                    { provider: failingProvider, user: { ID: 'user-1' } as UserInfo },
                ),
            ).rejects.toThrow('Metadata store unavailable');
        });
    });

    describe('Round 1 hardening regressions (H3, M7, M10, M12, L27)', () => {
        it('holds concurrency slot until timed-out work actually settles (H3)', async () => {
            let resolveWork!: () => void;
            const workGate = new Promise<void>((r) => {
                resolveWork = r;
            });

            class SlowSingleSlotOp extends BaseRemotableOperation<{ step: number }, { ok: boolean }> {
                public readonly OperationKey = 'GovTest.SlowSingleSlot';
                public readonly ExecutionMode = 'Sync' as const;
                public override readonly MaxConcurrency = 1;
                public override readonly TimeoutMS = 35;

                protected override async InternalExecute(input: { step: number }): Promise<{ ok: boolean }> {
                    if (input.step === 1) {
                        await workGate;
                    }
                    return { ok: true };
                }
            }
            MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, SlowSingleSlotOp, 'GovTest.SlowSingleSlot', 100);

            const provider = { ConfigData: { ConnectionString: 'conn://h3-timeout-test' } } as unknown as IMetadataProvider;
            const user = { ID: 'user-h3' } as UserInfo;

            // Call 1 hits TIMEOUT, but its underlying workGate has NOT resolved yet.
            const res1 = await DispatchRemoteOperationInProcess(
                'GovTest.SlowSingleSlot',
                { step: 1 },
                { user, Channel: 'GraphQL' },
                provider,
            );
            expect(res1.Success).toBe(false);
            expect(res1.ResultCode).toBe(REMOTE_OP_RESULT_CODES.TIMEOUT);

            // Call 2 MUST be refused with MAX_CONCURRENCY_EXCEEDED while Call 1's underlying work is still running.
            const res2 = await DispatchRemoteOperationInProcess(
                'GovTest.SlowSingleSlot',
                { step: 2 },
                { user, Channel: 'GraphQL' },
                provider,
            );
            expect(res2.Success).toBe(false);
            expect(res2.ResultCode).toBe(REMOTE_OP_RESULT_CODES.MAX_CONCURRENCY_EXCEEDED);

            // Once Call 1's underlying work finally settles, the slot releases and Call 3 succeeds.
            resolveWork();
            await new Promise((r) => setTimeout(r, 20));
            const res3 = await DispatchRemoteOperationInProcess(
                'GovTest.SlowSingleSlot',
                { step: 3 },
                { user, Channel: 'GraphQL' },
                provider,
            );
            expect(res3.Success).toBe(true);
        });

        it('catches pre-execution infrastructure throws inside dispatch and still invokes audit sink (M10)', async () => {
            class SimpleOp extends BaseRemotableOperation<Record<string, never>, { ok: boolean }> {
                public readonly OperationKey = 'GovTest.PreExecError';
                public readonly ExecutionMode = 'Sync' as const;
                public override readonly DefaultAuditLevel = 'Errors' as const;

                protected override async InternalExecute(): Promise<{ ok: boolean }> {
                    return { ok: true };
                }
            }
            MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, SimpleOp, 'GovTest.PreExecError', 100);

            const auditEvents: Array<{ OperationKey: string; ResultCode: string }> = [];
            RemoteOperationGovernanceRegistry.Instance.RegisterAuditSink({
                RecordAuditEvent: async (ev) => {
                    auditEvents.push({ OperationKey: ev.OperationKey, ResultCode: ev.ResultCode });
                },
            });
            RemoteOperationGovernanceRegistry.Instance.RegisterMetadataResolver({
                ResolveMetadata: async () => {
                    throw new Error('SELECT * FROM __mj.RemoteOperation failed on socket reset');
                },
            });

            try {
                const res = await DispatchRemoteOperationInProcess(
                    'GovTest.PreExecError',
                    {},
                    { user: { ID: 'u-m10' } as UserInfo, Channel: 'ExternalREST' },
                    {} as IMetadataProvider,
                );
                expect(res.Success).toBe(false);
                expect(res.ResultCode).toBe(REMOTE_OP_RESULT_CODES.EXECUTION_ERROR);
                expect(res.ErrorMessage).not.toContain('SELECT * FROM');
                expect(auditEvents).toHaveLength(1);
                expect(auditEvents[0].OperationKey).toBe('GovTest.PreExecError');
            } finally {
                RemoteOperationGovernanceRegistry.Instance.RegisterMetadataResolver(null);
                RemoteOperationGovernanceRegistry.Instance.RegisterAuditSink(null);
            }
        });

        it('isolates rate-limit buckets across distinct database providers (M12)', async () => {
            class RateLimitedOp extends BaseRemotableOperation<Record<string, never>, { ok: boolean }> {
                public readonly OperationKey = 'GovTest.PerProviderRateLimit';
                public readonly ExecutionMode = 'Sync' as const;
                public override readonly MaxCallsPerMinute = 1;

                protected override async InternalExecute(): Promise<{ ok: boolean }> {
                    return { ok: true };
                }
            }
            MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, RateLimitedOp, 'GovTest.PerProviderRateLimit', 100);

            const providerA = { ConfigData: { ConnectionString: 'conn://tenant-alpha' } } as unknown as IMetadataProvider;
            const providerB = { ConfigData: { ConnectionString: 'conn://tenant-beta' } } as unknown as IMetadataProvider;
            const sameUser = { ID: 'same-user-uuid' } as UserInfo;

            const a1 = await DispatchRemoteOperationInProcess('GovTest.PerProviderRateLimit', {}, { user: sameUser }, providerA);
            const a2 = await DispatchRemoteOperationInProcess('GovTest.PerProviderRateLimit', {}, { user: sameUser }, providerA);
            const b1 = await DispatchRemoteOperationInProcess('GovTest.PerProviderRateLimit', {}, { user: sameUser }, providerB);

            expect(a1.Success).toBe(true);
            expect(a2.Success).toBe(false);
            expect(a2.ResultCode).toBe(REMOTE_OP_RESULT_CODES.RATE_LIMIT_EXCEEDED);
            expect(b1.Success).toBe(true);
        });

        it('enforces shared invokability for pending Default rows and strict RemoteOpInvokeMode values (M7, L27)', () => {
            const pendingDefault = EvaluateRemoteOpInvokability('Demo.DefaultPending', {
                OperationKey: 'Demo.DefaultPending',
                Status: 'Active',
                GenerationType: 'Default',
                CodeApprovalStatus: 'Pending',
            });
            expect(pendingDefault.Invokable).toBe(false);
            expect(pendingDefault.UnavailableResultCode).toBe(REMOTE_OP_RESULT_CODES.OPERATION_NOT_APPROVED);

            expect(IsValidRemoteOpInvokeMode('attached')).toBe(true);
            expect(IsValidRemoteOpInvokeMode('detached')).toBe(true);
        expect(IsValidRemoteOpInvokeMode('sync')).toBe(true);
        expect(IsValidRemoteOpInvokeMode('Sync')).toBe(true);
        expect(NormalizeRemoteOpInvokeMode('sync')).toBe('attached');
        expect(NormalizeRemoteOpInvokeMode('Sync')).toBe('attached');
        expect(NormalizeRemoteOpInvokeMode('detached')).toBe('detached');
            expect(IsValidRemoteOpInvokeMode(undefined)).toBe(true);
            expect(IsValidRemoteOpInvokeMode('')).toBe(false);
            expect(IsValidRemoteOpInvokeMode('LongRunning')).toBe(false);
            expect(IsValidRemoteOpInvokeMode('bogus')).toBe(false);
            expect(IsValidRemoteOpInvokeMode('Sync')).toBe(true);
            expect(IsValidRemoteOpInvokeMode('sync')).toBe(true);
            expect(NormalizeRemoteOpInvokeMode('Sync')).toBe('attached');
            expect(NormalizeRemoteOpInvokeMode('sync')).toBe('attached');
        });

        it('catches throwing provider connection getters inside dispatch with audit finalization (M10) and preserves case-significant provider keys (M12)', async () => {
            const pUpper = { ConfigData: { ConnectionString: 'postgres://h/MyDB' } } as unknown as IMetadataProvider;
            const pLower = { ConfigData: { ConnectionString: 'postgres://h/mydb' } } as unknown as IMetadataProvider;
            expect(GetProviderIsolationKey(pUpper)).not.toBe(GetProviderIsolationKey(pLower));

            const pAnon1 = {} as unknown as IMetadataProvider;
            const pAnon2 = {} as unknown as IMetadataProvider;
            const k1 = GetProviderIsolationKey(pAnon1);
            const k2 = GetProviderIsolationKey(pAnon2);
            expect(k1).not.toBe(k2);
            expect(k1).not.toBe('inst-1'); // random opaque token, never predictable cross-worker counter

            const auditEvents: Array<{ OperationKey: string; ResultCode: string }> = [];
            RemoteOperationGovernanceRegistry.Instance.RegisterAuditSink({
                RecordAuditEvent: async (ev) => {
                    auditEvents.push({ OperationKey: ev.OperationKey, ResultCode: ev.ResultCode });
                },
            });
            const throwingProvider = {
                get InstanceConnectionString(): string {
                    throw new Error('SELECT password FROM vault failed');
                },
            } as unknown as IMetadataProvider;
            try {
                const res = await DispatchRemoteOperationInProcess(
                    'GovTest.PreExecError',
                    {},
                    { user: { ID: 'u-m10-getter' } as UserInfo, Channel: 'ExternalREST' },
                    throwingProvider,
                );
                expect(res.Success).toBe(false);
                expect(res.ResultCode).toBe(REMOTE_OP_RESULT_CODES.EXECUTION_ERROR);
                expect(res.ErrorMessage).not.toContain('SELECT password');
                expect(auditEvents).toHaveLength(1);
            } finally {
                RemoteOperationGovernanceRegistry.Instance.RegisterAuditSink(null);
            }
        });

        it('rejects missing or incomplete companion descriptors (missing OnRemove) for child removals when provider is present (M11)', async () => {
            const op = new SaveEntityGraphOperation();
            const providerIncompleteCompanion = {
                GetEntityObject: async () => ({
                    GetCompanion: () => ({ RelatedEntityName: 'Order Items' }), // missing authoritative OnRemove
                }),
            } as unknown as IMetadataProvider;

            await expect(
                op.GetRequiredScopes(
                    {
                        EntityName: 'Orders',
                        IsExistingRecord: true,
                        Fields: { ID: 'ord-1' },
                        Companions: [
                            {
                                Name: 'Lines',
                                Data: {
                                    Items: [{ EntityName: 'Order Items', IsNew: false, Fields: {} }],
                                    Removed: [{ ID: 'line-1' }],
                                },
                            },
                        ],
                    },
                    { provider: providerIncompleteCompanion, user: { ID: 'u-1' } as UserInfo },
                ),
            ).rejects.toThrow(/Authoritative companion descriptor 'Lines'/);
        });

        it('uses deployment-wide ProviderIdentityResolver consistently across workers when providers omit ConnectionString (M12)', () => {
            RemoteOperationGovernanceRegistry.Instance.RegisterProviderIdentityResolver(() => 'dbhost.internal:5432/ProdDB');
            try {
                const workerAProvider = {} as unknown as IMetadataProvider;
                const workerBProvider = {} as unknown as IMetadataProvider;
                expect(GetProviderIsolationKey(workerAProvider)).toBe(GetProviderIsolationKey(workerBProvider));
                expect(GetProviderIsolationKey(workerAProvider)).toMatch(/^host-/);
            } finally {
                RemoteOperationGovernanceRegistry.Instance.RegisterProviderIdentityResolver(null);
            }
        });
    });
});
