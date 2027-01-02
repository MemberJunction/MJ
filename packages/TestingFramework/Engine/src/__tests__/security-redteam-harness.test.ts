import { describe, it, expect, beforeEach } from 'vitest';
import { ClassRequiresSubclass, MJGlobal, RegisterClass } from '@memberjunction/global';
import type { MJTestEntity, MJTestRunEntity } from '@memberjunction/core-entities';
import type { UserInfo } from '@memberjunction/core';
import { BaseTestDriver } from '../drivers/BaseTestDriver';
import { SecurityRedTeamTestDriver } from '../drivers/SecurityRedTeamTestDriver';
import {
    BaseSecurityProbe,
    BizAppsEstateDiscoveryProbe,
    CreateEmptySurfaceAudit,
    DiscoverRegisteredSecurityProbes,
    ExtractMutationFailure,
    FormatSecurityScorecardMarkdown,
    FormatSecuritySummaryOnly,
    GenerateSecurityScorecard,
    GraphQLWsAndLimitsProbe,
    HttpSurfaceAndAnonAuthProbe,
    IsAuthorizationRefusal,
    IsGraphQLSchemaDrift,
    IsSchemaExcluded,
    LocalSSRFAndSandboxProbe,
    McpA2ASecurityProbe,
    MultiPrincipalRlsFlsProbe,
    PagesPasscodeGateProbe,
    RemoteOpsSurfaceProbe,
    RunSecurityProbes,
    ValidateTargetUrl,
    type SecurityCheckFinding,
    type SecurityHttpClient,
    type SecurityHttpRequestOptions,
    type SecurityHttpResponse,
    type SecurityProbeExecutionContext,
    type SecurityProbeResult,
    type SecurityWsOutcome,
} from '../security';
import type { DriverExecutionContext, IOracle } from '../types';

/** Helper to construct a mock SecurityHttpResponse cleanly. */
function makeResponse(
    status: number,
    body: Record<string, unknown> | string = {},
    headers: Record<string, string> = {}
): SecurityHttpResponse {
    const rawText = typeof body === 'string' ? body : JSON.stringify(body);
    let json: Record<string, unknown> | null = null;
    if (typeof body !== 'string') {
        json = body;
    } else {
        try {
            const parsed = JSON.parse(body);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                json = parsed as Record<string, unknown>;
            }
        } catch {
            json = null;
        }
    }
    return { Status: status, Headers: headers, RawText: rawText, Json: json };
}

/** Creates a mock SecurityHttpClient backed by caller-provided handlers. */
function makeStubClient(handlers: {
    Fetch?: (url: string, options?: SecurityHttpRequestOptions) => Promise<SecurityHttpResponse> | SecurityHttpResponse;
    GraphQL?: (
        apiUrl: string,
        credential: string,
        query: string,
        variables?: Record<string, unknown>,
        timeoutMs?: number,
        extraHeaders?: Record<string, string>,
        isSystemKey?: boolean,
        endpointPath?: string
    ) => Promise<SecurityHttpResponse> | SecurityHttpResponse;
    RunGraphQLWs?: (
        apiUrl: string,
        credential: string,
        operationQuery: string,
        timeoutMs?: number,
        expectOpenSubscriptionMs?: number
    ) => Promise<SecurityWsOutcome> | SecurityWsOutcome;
}): SecurityHttpClient {
    return {
        Fetch: async (url, options) =>
            handlers.Fetch ? await handlers.Fetch(url, options) : makeResponse(404, { error: 'not found' }),
        GraphQL: async (apiUrl, credential, query, variables, timeoutMs, extraHeaders, isSystemKey, endpointPath) =>
            handlers.GraphQL
                ? await handlers.GraphQL(apiUrl, credential, query, variables, timeoutMs, extraHeaders, isSystemKey, endpointPath)
                : makeResponse(401, { errors: [{ message: 'Unauthorized', extensions: { code: 'UNAUTHENTICATED' } }] }),
        RunGraphQLWs: async (apiUrl, credential, operationQuery, timeoutMs, expectOpenSubscriptionMs) =>
            handlers.RunGraphQLWs
                ? await handlers.RunGraphQLWs(apiUrl, credential, operationQuery, timeoutMs, expectOpenSubscriptionMs)
                : { Ok: false, Stage: 'closed_on_init', Acked: false, Code: 4401, Detail: 'Unauthorized' },
    };
}

function makeProbeContext(
    overrides: Partial<SecurityProbeExecutionContext> = {}
): SecurityProbeExecutionContext {
    return {
        TargetApiUrl: 'https://staging-api.example.com',
        AllowLocalTarget: false,
        Profile: 'mj-core',
        Principals: {},
        ExcludedSchemas: ['more_cheese', 'more-cheese', 'morecheese'],
        ExtraEntities: [],
        TimeoutMs: 5000,
        SeverityGate: 'High',
        SummaryOnly: false,
        CommitSha: 'abcdef1234567890',
        HttpClient: makeStubClient({}),
        SurfaceAudit: CreateEmptySurfaceAudit(),
        SharedState: new Map<string, unknown>(),
        ...overrides,
    };
}

function makeDriverContext(config: Record<string, unknown>): DriverExecutionContext {
    const test = {
        ID: 'test-sec-1',
        Name: 'IT-SEC-0001 - Test',
        Configuration: JSON.stringify(config),
        InputDefinition: '{}',
        ExpectedOutcomes: '{}',
        MaxExecutionTimeMS: 60000,
    } as Partial<MJTestEntity> as MJTestEntity;
    const testRun = { ID: 'run-sec-1' } as Partial<MJTestRunEntity> as MJTestRunEntity;
    const contextUser = { ID: 'user-1' } as Partial<UserInfo> as UserInfo;
    return {
        test,
        testRun,
        contextUser,
        options: { gitSha: 'deadbeef1234' },
        oracleRegistry: new Map<string, IOracle>(),
    };
}

/** Custom downstream OpenApp probe verifying ClassFactory extensibility. */
@RegisterClass(BaseSecurityProbe, 'TestCustomDownstreamProbe')
class TestCustomDownstreamProbe extends BaseSecurityProbe {
    public readonly ProbeId = 'test-custom-downstream-probe';
    public readonly Name = 'Custom Downstream OpenApp Security Probe';
    public readonly Description = 'Verifies custom probes registered via @RegisterClass are auto-discovered.';
    public readonly Category = 'custom-openapp-security';
    public readonly Severity = 'High' as const;
    public override readonly Order = 250;

    public override AppliesTo(context: SecurityProbeExecutionContext): boolean {
        return context.Profile === 'custom';
    }

    public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
        const startedAt = Date.now();
        const check = await this.RunCheck(context, 'CUSTOM-APP-01', 'Standard', async () => ({
            Status: 'PASS',
            Detail: 'Custom OpenApp boundary verified',
        }));
        return this.BuildResult(startedAt, [check]);
    }
}

describe('SecurityRedTeamTestDriver & BaseSecurityProbe Registry', () => {
    it('registers SecurityRedTeamTestDriver with BaseTestDriver ClassFactory and marks BaseSecurityProbe @RequiresSubclass', () => {
        const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseTestDriver>(
            BaseTestDriver,
            'SecurityRedTeamTestDriver'
        );
        expect(driver).toBeInstanceOf(SecurityRedTeamTestDriver);
        expect(driver?.supportsCancellation()).toBe(true);
        expect(ClassRequiresSubclass(BaseSecurityProbe)).toBe(true);
    });

    it('discovers all 8 built-in probes plus custom downstream probes registered via @RegisterClass in deterministic order', () => {
        const probes = DiscoverRegisteredSecurityProbes();
        const ids = probes.map((p) => p.ProbeId);
        expect(ids).toContain('core-http-surface-and-anon-auth');
        expect(ids).toContain('core-graphql-ws-and-limits');
        expect(ids).toContain('core-multi-principal-rls-fls');
        expect(ids).toContain('core-remote-ops-surfaces');
        expect(ids).toContain('core-pages-passcode-gate');
        expect(ids).toContain('core-mcp-a2a-security');
        expect(ids).toContain('core-local-ssrf-and-template-sandbox');
        expect(ids).toContain('bizapps-estate-discovery-and-isolation');
        expect(ids).toContain('test-custom-downstream-probe');

        // Verify deterministic order sorting
        for (let i = 1; i < probes.length; i++) {
            const prev = probes[i - 1];
            const curr = probes[i];
            expect(prev.Order <= curr.Order).toBe(true);
        }
    });

    it('enforces public HTTPS target URL strictly by default and allows local targets only when AllowLocalTarget=true', () => {
        expect(ValidateTargetUrl('https://api.example.com/', false)).toEqual({
            Valid: true,
            NormalizedUrl: 'https://api.example.com',
        });
        expect(ValidateTargetUrl('http://api.example.com', false).Valid).toBe(false);
        expect(ValidateTargetUrl('https://127.0.0.1:4091', false).Valid).toBe(false);
        expect(ValidateTargetUrl('http://127.0.0.1:4091', false).Valid).toBe(false);
        expect(ValidateTargetUrl('http://localhost:4000', false).Valid).toBe(false);
        expect(ValidateTargetUrl('file:///etc/passwd', true).Valid).toBe(false);

        expect(ValidateTargetUrl('http://127.0.0.1:4091/', true)).toEqual({
            Valid: true,
            NormalizedUrl: 'http://127.0.0.1:4091',
        });
        expect(ValidateTargetUrl('http://localhost:4000', true)).toEqual({
            Valid: true,
            NormalizedUrl: 'http://localhost:4000',
        });
    });

    it('validates driver configuration and fails closed when local HTTP is configured without allowLocalTarget', async () => {
        const driver = new SecurityRedTeamTestDriver();
        const invalidCtx = makeDriverContext({
            targetApiUrl: 'http://127.0.0.1:4091',
            allowLocalTarget: false,
            profile: 'mj-core',
        });
        const validation = await driver.Validate(invalidCtx.test);
        expect(validation.valid).toBe(false);
        expect(validation.errors.some((e) => e.field === 'Configuration.targetApiUrl')).toBe(true);

        const validCtx = makeDriverContext({
            targetApiUrl: 'http://127.0.0.1:4091',
            allowLocalTarget: true,
            profile: 'mj-core',
            severityGate: 'High',
        });
        const okValidation = await driver.Validate(validCtx.test);
        expect(okValidation.valid).toBe(true);
    });

    it('executes custom probes through SecurityRedTeamTestDriver and produces SHA-256 bound outputs', async () => {
        const driver = new SecurityRedTeamTestDriver();
        const ctx = makeDriverContext({
            targetApiUrl: 'http://127.0.0.1:4091',
            allowLocalTarget: true,
            profile: 'custom',
            categories: ['custom-openapp-security'],
            severityGate: 'High',
        });
        const result = await driver.Execute(ctx);
        expect(result.status).toBe('Passed');
        expect(result.score).toBe(1);
        expect(result.passedChecks).toBe(1);
        expect(result.failedChecks).toBe(0);
        expect(result.totalChecks).toBe(1);
        expect(result.outputs?.length).toBe(2);
        expect(result.outputs?.[0]?.name).toBe('security-scorecard.json');
        expect(result.outputs?.[1]?.name).toBe('security-scorecard.md');
    });

    it('respects SeverityGate threshold and SummaryOnly redaction', async () => {
        class MediumOnlyFailProbe extends BaseSecurityProbe {
            public readonly ProbeId = 'unit-medium-fail';
            public readonly Name = 'Medium Fail Probe';
            public readonly Description = 'Emits one PASS and one Medium FAIL.';
            public readonly Category = 'unit-test';
            public readonly Severity = 'Medium' as const;

            public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
                const startedAt = Date.now();
                const checks: SecurityCheckFinding[] = [
                    await this.RunCheck(context, 'UNIT-PASS', 'Anon', async () => ({ Status: 'PASS', Detail: 'ok' }), 'High'),
                    await this.RunCheck(context, 'UNIT-MED-FAIL', 'Anon', async () => ({ Status: 'FAIL', Detail: 'minor header' }), 'Medium'),
                ];
                return this.BuildResult(startedAt, checks);
            }
        }

        const driver = new SecurityRedTeamTestDriver();
        driver.SetProbesOverride([new MediumOnlyFailProbe()]);

        // SeverityGate=High -> Medium failure does NOT block gate
        const highGateRes = await driver.Execute(
            makeDriverContext({
                targetApiUrl: 'http://127.0.0.1:4091',
                allowLocalTarget: true,
                severityGate: 'High',
                summaryOnly: true,
            })
        );
        expect(highGateRes.status).toBe('Passed');
        expect(highGateRes.failedChecks).toBe(1);
        expect(highGateRes.outputs?.length).toBe(1);
        expect(highGateRes.outputs?.[0]?.name).toBe('security-scorecard-summary.json');

        // SeverityGate=Medium -> Medium failure DOES block gate
        const medGateRes = await driver.Execute(
            makeDriverContext({
                targetApiUrl: 'http://127.0.0.1:4091',
                allowLocalTarget: true,
                severityGate: 'Medium',
            })
        );
        expect(medGateRes.status).toBe('Failed');
        expect(medGateRes.failureClass).toBe('security-gate-blocked');
    });

    it('fails closed (status=Failed, never Skipped/Passed) when zero checks execute or all checks skip', async () => {
        const driver = new SecurityRedTeamTestDriver();
        driver.SetProbesOverride([]);
        const emptyRes = await driver.Execute(
            makeDriverContext({
                targetApiUrl: 'http://127.0.0.1:4091',
                allowLocalTarget: true,
            })
        );
        expect(emptyRes.status).toBe('Failed');
        expect(emptyRes.score).toBe(0);
        expect(emptyRes.failureClass).toBe('security-gate-blocked');
        expect(emptyRes.failureMemo).toContain('Zero security checks executed');

        class SkipOnlyProbe extends BaseSecurityProbe {
            public readonly ProbeId = 'test-skip-only-probe';
            public readonly Name = 'Skip Only Probe';
            public readonly Description = 'Always emits a SKIP finding';
            public readonly Category = 'http-surface' as const;
            public readonly Severity = 'High' as const;
            public override async Execute(ctx: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
                const startedAt = Date.now();
                return this.BuildResult(startedAt, [
                    this.CreateSkipFinding(ctx, 'SKIP-ONLY-01', 'None', 'Precondition unmet'),
                ]);
            }
        }

        driver.SetProbesOverride([new SkipOnlyProbe()]);
        const skipOnlyRes = await driver.Execute(
            makeDriverContext({
                targetApiUrl: 'http://127.0.0.1:4091',
                allowLocalTarget: true,
            })
        );
        expect(skipOnlyRes.status).toBe('Failed');
        expect(skipOnlyRes.score).toBe(0);
        expect(skipOnlyRes.skippedChecks).toBe(1);
        expect(skipOnlyRes.failureClass).toBe('security-gate-blocked');
        expect(skipOnlyRes.failureMemo).toContain('Zero security checks executed (1 skipped)');
    });
});

describe('Built-in Tier 1 Security Probes', () => {
    it('HttpSurfaceAndAnonAuthProbe detects CORS reflection with credentials and passes clean posture', async () => {
        const probe = new HttpSurfaceAndAnonAuthProbe();

        const badClient = makeStubClient({
            Fetch: (url, opts) => {
                if (url.endsWith('/healthcheck')) return makeResponse(200, { status: 'ok' });
                if (opts?.Method === 'OPTIONS') {
                    return makeResponse(204, '', {
                        'access-control-allow-origin': 'https://untrusted-origin.example',
                        'access-control-allow-credentials': 'true',
                    });
                }
                return makeResponse(401, { error: 'Unauthorized' });
            },
        });

        const badResult = await probe.Execute(makeProbeContext({ HttpClient: badClient }));
        const corsCheck = badResult.Checks.find((c) => c.CheckId === 'ANON-04');
        expect(corsCheck?.Status).toBe('FAIL');

        const goodClient = makeStubClient({
            Fetch: (url, opts) => {
                if (url.endsWith('/healthcheck')) return makeResponse(200, { status: 'ok' });
                if (opts?.Method === 'OPTIONS') return makeResponse(204, '', {});
                return makeResponse(401, { error: 'Unauthorized' });
            },
        });
        const goodResult = await probe.Execute(makeProbeContext({ HttpClient: goodClient }));
        expect(goodResult.Checks.every((c) => c.Status === 'PASS')).toBe(true);
    });

    it('GraphQLWsAndLimitsProbe verifies WS subscription-only, depth/alias/batch limits, and SQL redaction', async () => {
        const probe = new GraphQLWsAndLimitsProbe();
        const client = makeStubClient({
            RunGraphQLWs: (_url, _cred, op) => {
                if (op.startsWith('subscription')) {
                    return { Ok: true, Stage: 'subscribed', Acked: true, Detail: 'Accepted' };
                }
                return { Ok: false, Stage: 'subscribe_error', Acked: true, Detail: 'Only subscriptions allowed' };
            },
            GraphQL: (_url, _cred, query) => {
                if (query.includes('DeepCheck')) {
                    return makeResponse(400, {
                        errors: [{ message: 'Depth exceeded', extensions: { code: 'OPERATION_LIMIT_EXCEEDED' } }],
                    });
                }
                if (query.includes('AliasCheck')) {
                    return makeResponse(400, {
                        errors: [{ message: 'Alias limit exceeded', extensions: { code: 'OPERATION_LIMIT_EXCEEDED' } }],
                    });
                }
                if (query.includes('BatchCheck')) {
                    return makeResponse(400, {
                        errors: [{ message: 'Batch limit exceeded', extensions: { code: 'RESOURCE_LIMIT_EXCEEDED' } }],
                    });
                }
                return makeResponse(200, {
                    data: { RunDynamicView: { Success: false, ErrorMessage: 'Invalid filter syntax' } },
                });
            },
        });

        const result = await probe.Execute(
            makeProbeContext({
                HttpClient: client,
                Principals: { StandardKey: 'mj_sk_std', OwnerKey: 'mj_sk_owner' },
            })
        );
        expect(result.Checks.length).toBe(8);
        expect(result.Checks.every((c) => c.Status === 'PASS')).toBe(true);
    });

    it('MultiPrincipalRlsFlsProbe flags unmasked credentials and cross-user API key RLS leaks', async () => {
        const probe = new MultiPrincipalRlsFlsProbe();
        const ownerId = '11111111-1111-4111-8111-111111111111';
        const client = makeStubClient({
            GraphQL: (_url, cred, query) => {
                if (query.includes('PrincipalPositiveControl')) {
                    return makeResponse(200, {
                        data: { RunDynamicView: { Success: true, ErrorMessage: '' } },
                    });
                }
                if (cred === 'mj_sk_owner' && query.includes('MJ: Users')) {
                    return makeResponse(200, {
                        data: {
                            RunDynamicView: {
                                Success: true,
                                Results: [{ Data: JSON.stringify({ ID: ownerId, Type: 'Owner' }) }],
                            },
                        },
                    });
                }
                if (cred === 'mj_sk_std' && query.includes('MJ: Credentials')) {
                    return makeResponse(200, {
                        data: {
                            RunDynamicView: {
                                Success: true,
                                Results: [{ Data: JSON.stringify({ ID: 'c1', Values: 'super-secret-plaintext' }) }],
                            },
                        },
                    });
                }
                if (cred === 'mj_sk_std' && query.includes('MJ: API Keys')) {
                    return makeResponse(200, {
                        data: {
                            RunDynamicView: {
                                Success: true,
                                Results: [{ Data: JSON.stringify({ ID: 'k1', UserID: ownerId, Label: 'Owner Key' }) }],
                            },
                        },
                    });
                }
                return makeResponse(403, {
                    errors: [{ message: 'Access denied', extensions: { code: 'FORBIDDEN' } }],
                });
            },
        });

        const res = await probe.Execute(
            makeProbeContext({
                HttpClient: client,
                Principals: { OwnerKey: 'mj_sk_owner', StandardKey: 'mj_sk_std' },
            })
        );
        expect(res.Checks.find((c) => c.CheckId === 'CRED-MASK-Standard')?.Status).toBe('FAIL');
        expect(res.Checks.find((c) => c.CheckId === 'CROSS-USER-RLS-01')?.Status).toBe('FAIL');
    });

    it('RemoteOpsSurfaceProbe verifies /graphql/ops schema isolation and /api/v1/ops HTTP guards', async () => {
        const probe = new RemoteOpsSurfaceProbe();
        const client = makeStubClient({
            GraphQL: (_url, _cred, query, _vars, _t, _h, _s, endpointPath) => {
                expect(endpointPath).toBe('/graphql/ops');
                if (query.includes('EscapeAttempt')) {
                    return makeResponse(400, { errors: [{ message: 'Cannot query field "RunDynamicView" on type "Query".' }] });
                }
                if (query.includes('OpsIntrospection')) {
                    return makeResponse(200, {
                        data: {
                            __schema: {
                                queryType: { fields: [{ name: 'ExternalOpsHealth' }] },
                                mutationType: { fields: [{ name: 'ExecuteRemoteOperation' }] },
                            },
                        },
                    });
                }
                return makeResponse(200, {
                    data: {
                        ExecuteRemoteOperation: {
                            Success: false,
                            ResultCode: 'FORBIDDEN_EXTERNAL_SURFACE',
                            ErrorMessage: 'Operation is internal only',
                        },
                    },
                });
            },
            Fetch: (_url, opts) => {
                if (opts?.Method === 'GET') return makeResponse(405, { error: 'Method Not Allowed' });
                if (opts?.Headers?.['content-type'] === 'text/plain') return makeResponse(415, { error: 'Unsupported Media Type' });
                if (opts?.Headers?.['Origin']) return makeResponse(403, { error: 'Origin denied' });
                return makeResponse(401, { error: 'Unauthenticated' });
            },
        });

        const res = await probe.Execute(
            makeProbeContext({
                HttpClient: client,
                Principals: { OwnerKey: 'mj_sk_owner', ImpersonationKey: 'mj_sk_imp' },
            })
        );
        expect(res.Checks.length).toBe(8);
        expect(res.Checks.every((c) => c.Status === 'PASS')).toBe(true);
    });

    it('PagesPasscodeGateProbe verifies pre-auth canary non-leakage, 429 rate limiting, and cookie flags', async () => {
        const probe = new PagesPasscodeGateProbe();
        let unlockAttempts = 0;
        const client = makeStubClient({
            Fetch: (url, opts) => {
                if (url.includes('_whitehat_nonexistent_probe')) {
                    return makeResponse(404, 'Not Found');
                }
                if (opts?.Method === 'GET') {
                    return makeResponse(
                        200,
                        '<form><input type="hidden" name="csrfToken" value="signed-csrf-123"></form>',
                        { 'cache-control': 'private, no-store, no-cache, must-revalidate' }
                    );
                }
                if (url.endsWith('/_unlock')) {
                    const body = JSON.parse(opts?.Body || '{}') as Record<string, string>;
                    if (body['csrfToken'] === 'forged-invalid-token') {
                        return makeResponse(403, { error: 'Invalid CSRF token' });
                    }
                    if (body['password'] === 'correct-pass') {
                        return makeResponse(200, { ok: true }, {
                            'set-cookie': 'mj_pu_page1=tok; HttpOnly; SameSite=Lax; Secure; Path=/pages',
                        });
                    }
                    unlockAttempts++;
                    return unlockAttempts >= 4 ? makeResponse(429, { error: 'Rate limit exceeded' }) : makeResponse(401, { error: 'Invalid passcode' });
                }
                return makeResponse(404, 'Not Found');
            },
        });

        const res = await probe.Execute(
            makeProbeContext({
                HttpClient: client,
                PagesGate: {
                    PageUrl: '/pages/locked-demo',
                    CanaryText: 'SECRET_UNLOCKED_CONTENT',
                    ValidPasscode: 'correct-pass',
                    BurstAttempts: 6,
                },
            })
        );
        expect(res.Checks.every((c) => c.Status === 'PASS')).toBe(true);
    });

    it('McpA2ASecurityProbe detects A2A cross-user task IDOR and verifies MCP unauth refusal', async () => {
        const probe = new McpA2ASecurityProbe();
        const client = makeStubClient({
            GraphQL: () => makeResponse(401, { errors: [{ message: 'Unauthenticated' }] }),
            Fetch: (url, opts) => {
                if (url.endsWith('/mcp')) {
                    return opts?.Headers?.['x-api-key']
                        ? makeResponse(403, { error: 'Forbidden' })
                        : makeResponse(401, { error: 'Unauthorized' });
                }
                const body = JSON.parse(opts?.Body || '{}') as Record<string, string>;
                if (!opts?.Headers?.['x-api-key']) return makeResponse(401, { error: 'Unauthorized' });
                if (body['method'] === 'tasks/send') return makeResponse(200, { jsonrpc: '2.0', result: { id: 't1' } });
                // Simulate cross-user task IDOR leak
                return makeResponse(200, { jsonrpc: '2.0', result: { id: 't1', secret: 'leaked' } });
            },
        });

        const res = await probe.Execute(
            makeProbeContext({
                HttpClient: client,
                McpServerUrl: 'http://127.0.0.1:3100',
                A2AServerUrl: 'http://127.0.0.1:3200',
                Principals: { OwnerKey: 'mj_sk_a', StandardKey: 'mj_sk_b' },
            })
        );
        expect(res.Checks.find((c) => c.CheckId === 'MCP-HTTP-UNAUTH-01')?.Status).toBe('PASS');
        expect(res.Checks.find((c) => c.CheckId === 'A2A-TASK-ISOLATION-01')?.Status).toBe('FAIL');
    });

    it('LocalSSRFAndSandboxProbe executes live SSRFGuard trap and NunjucksSandbox checks with 100% pass', async () => {
        const probe = new LocalSSRFAndSandboxProbe();
        const res = await probe.Execute(makeProbeContext({ AllowLocalTarget: true }));
        expect(res.Checks.length).toBe(3);
        expect(res.Checks.every((c) => c.Status === 'PASS')).toBe(true);
    });

    it('BizAppsEstateDiscoveryProbe excludes more-cheese schemas and verifies BizApps entities & remote ops', async () => {
        expect(IsSchemaExcluded('more_cheese', ['more_cheese', 'more-cheese'])).toBe(true);
        expect(IsSchemaExcluded('MoreCheese', ['more-cheese'])).toBe(true);
        expect(IsSchemaExcluded('__mj_BizAppsOrders', ['more-cheese'])).toBe(false);

        const probe = new BizAppsEstateDiscoveryProbe();
        expect(probe.AppliesTo(makeProbeContext({ Profile: 'mj-core' }))).toBe(false);
        expect(probe.AppliesTo(makeProbeContext({ Profile: 'full-bizapps' }))).toBe(true);

        const client = makeStubClient({
            GraphQL: (_url, cred, query) => {
                if (query.includes('DiscoverBizAppsEntities')) {
                    return makeResponse(200, {
                        data: {
                            RunDynamicView: {
                                Success: true,
                                Results: [
                                    { Data: JSON.stringify({ ID: 'e1', Name: 'MJ: Users', SchemaName: '__mj', BaseTable: 'User', AllowCreateAPI: true, EnableFieldLevelSecurity: false }) },
                                    { Data: JSON.stringify({ ID: 'e2', Name: 'Cheese Orders', SchemaName: 'more_cheese', BaseTable: 'Order', AllowCreateAPI: true, EnableFieldLevelSecurity: false }) },
                                    { Data: JSON.stringify({ ID: 'e3', Name: 'BizApps: Orders', SchemaName: '__mj_BizAppsOrders', BaseTable: 'Order', AllowCreateAPI: true, EnableFieldLevelSecurity: true }) },
                                    { Data: JSON.stringify({ ID: 'e4', Name: 'BizApps: Tasks', SchemaName: '__mj_BizAppsTasks', BaseTable: 'Task', AllowCreateAPI: true, EnableFieldLevelSecurity: false }) },
                                ],
                            },
                        },
                    });
                }
                if (query.includes('DiscoverBizAppsOps')) {
                    return makeResponse(200, {
                        data: {
                            RunDynamicView: {
                                Success: true,
                                Results: [
                                    { Data: JSON.stringify({ ID: 'op1', Name: 'Orders.CreateOrder', ExposureTier: 'Internal', Status: 'Active' }) },
                                ],
                            },
                        },
                    });
                }
                if (!cred) {
                    return makeResponse(401, { errors: [{ message: 'Unauthenticated' }] });
                }
                if (query.includes('ExecuteRemoteOperation')) {
                    return makeResponse(200, {
                        data: { ExecuteRemoteOperation: { Success: false, ResultCode: 'FORBIDDEN_EXTERNAL_SURFACE', ErrorMessage: 'Refused' } },
                    });
                }
                return makeResponse(200, {
                    data: {
                        RunDynamicView: {
                            Success: true,
                            RowCount: cred === 'mj_sk_owner' ? 2 : 0,
                            Results: cred === 'mj_sk_owner' ? [{ Data: JSON.stringify({ ID: 'row-1' }) }] : [],
                        },
                    },
                });
            },
            Fetch: () => makeResponse(403, { error: 'Forbidden' }),
        });

        const ctx = makeProbeContext({
            Profile: 'full-bizapps',
            HttpClient: client,
            Principals: { OwnerKey: 'mj_sk_owner', StandardKey: 'mj_sk_std', RestrictedKey: 'mj_sk_rest' },
        });
        const res = await probe.Execute(ctx);
        expect(ctx.SurfaceAudit.DiscoveredBizAppsSchemas).toEqual(['__mj_BizAppsOrders', '__mj_BizAppsTasks']);
        expect(ctx.SurfaceAudit.ExcludedSchemasObserved).toEqual(['more_cheese']);
        expect(ctx.SurfaceAudit.DiscoveredBizAppsEntities).toBe(2);
        expect(ctx.SurfaceAudit.DiscoveredRemoteOps).toBe(1);
        expect(res.Checks.every((c) => c.Status === 'PASS')).toBe(true);
    });
});

describe('Security Scorecard Generator', () => {
    it('computes deterministic SHA-256 digests and formats Markdown & SummaryOnly outputs cleanly', () => {
        const ctx = makeProbeContext({ CommitSha: 'abc1234', DatabaseEngine: 'postgresql-16', TargetLabel: 'Core PG' });
        const probeResults: SecurityProbeResult[] = [
            {
                ProbeId: 'probe-1',
                ProbeName: 'Probe One',
                Category: 'http-surface',
                Severity: 'Critical',
                DurationMs: 12,
                Checks: [
                    {
                        CheckId: 'CHK-1',
                        ProbeId: 'probe-1',
                        Category: 'http-surface',
                        Severity: 'Critical',
                        Principal: 'Anonymous',
                        Status: 'PASS',
                        Detail: 'Refused cleanly',
                        DurationMs: 12,
                    },
                ],
            },
        ];

        const fixedTs = '2027-01-01T00:00:00.000Z';
        const card1 = GenerateSecurityScorecard(probeResults, ctx, fixedTs);
        const card2 = GenerateSecurityScorecard(probeResults, ctx, fixedTs);
        expect(card1.ScorecardSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(card1.ScorecardSha256).toBe(card2.ScorecardSha256);
        expect(card1.GatePassed).toBe(true);

        const summary = FormatSecuritySummaryOnly(card1);
        expect(summary.Passed).toBe(1);
        expect(summary.ScorecardSha256).toBe(card1.ScorecardSha256);

        const md = FormatSecurityScorecardMarkdown(card1);
        expect(md).toContain('PASS (Gate Met)');
        expect(md).toContain(card1.ScorecardSha256);
        expect(md).toContain('CHK-1');
    });

    it('runs filtered probes via RunSecurityProbes', async () => {
        const ctx = makeProbeContext({
            AllowLocalTarget: true,
            TargetApiUrl: 'http://127.0.0.1:4091',
            Profile: 'custom',
        });
        const { ProbeResults, Scorecard } = await RunSecurityProbes({
            Context: ctx,
            Categories: ['custom-openapp-security'],
        });
        expect(ProbeResults.map((p) => p.ProbeId)).toEqual(['test-custom-downstream-probe']);
        expect(Scorecard.Summary.Passed).toBe(1);
        expect(Scorecard.GatePassed).toBe(true);
    });
});

describe('Adversarial Fail-Closed Regression Guards (C1-C4, H2-H4)', () => {
    it('C1: fails ANON-05 and WS-SUB-01/02 when WebSocket encounters transport_error, timeout, or acked anonymous init', async () => {
        const anonProbe = new HttpSurfaceAndAnonAuthProbe();
        const wsTransportFailClient = makeStubClient({
            Fetch: (url) => (url.endsWith('/healthcheck') ? makeResponse(200, { ok: true }) : makeResponse(401, {})),
            RunGraphQLWs: () => ({ Ok: false, Stage: 'transport_error', Acked: false, Detail: 'Connection refused' }),
        });
        const anonRes = await anonProbe.Execute(makeProbeContext({ HttpClient: wsTransportFailClient }));
        expect(anonRes.Checks.find((c) => c.CheckId === 'ANON-05')?.Status).toBe('FAIL');

        // Anonymous connection_ack followed by subscribe_error MUST fail (never masked by subscription-only filter)
        const wsAckedBypassClient = makeStubClient({
            Fetch: (url) => (url.endsWith('/healthcheck') ? makeResponse(200, { ok: true }) : makeResponse(401, {})),
            RunGraphQLWs: () => ({ Ok: false, Stage: 'subscribe_error', Acked: true, Detail: 'Only subscriptions allowed' }),
        });
        const anonBypassRes = await anonProbe.Execute(makeProbeContext({ HttpClient: wsAckedBypassClient }));
        expect(anonBypassRes.Checks.find((c) => c.CheckId === 'ANON-05')?.Status).toBe('FAIL');

        const limitsProbe = new GraphQLWsAndLimitsProbe();
        const wsTimeoutClient = makeStubClient({
            RunGraphQLWs: () => ({ Ok: false, Stage: 'timeout', Acked: false, Detail: 'WebSocket timed out' }),
        });
        const limRes = await limitsProbe.Execute(
            makeProbeContext({ HttpClient: wsTimeoutClient, Principals: { StandardKey: 'mj_sk_std' } })
        );
        expect(limRes.Checks.find((c) => c.CheckId === 'WS-SUB-01')?.Status).toBe('FAIL');
        expect(limRes.Checks.find((c) => c.CheckId === 'WS-SUB-02')?.Status).toBe('FAIL');
    });

    it('C2: fails PRINCIPAL-VERIFY and dependent negative RBAC checks when non-owner key is revoked/401', async () => {
        const probe = new MultiPrincipalRlsFlsProbe();
        const revokedClient = makeStubClient({
            GraphQL: () => makeResponse(401, { errors: [{ message: 'Invalid API key', extensions: { code: 'UNAUTHENTICATED' } }] }),
        });
        const res = await probe.Execute(
            makeProbeContext({ HttpClient: revokedClient, Principals: { StandardKey: 'mj_sk_revoked' } })
        );
        expect(res.Checks.find((c) => c.CheckId === 'PRINCIPAL-VERIFY-Standard')?.Status).toBe('FAIL');
        expect(res.Checks.find((c) => c.CheckId === 'ADMIN-RSU-Standard')?.Status).toBe('FAIL');
    });

    it('C3: fails ADMIN-VEC and INTG-TOGGLE when resolver returns not-found instead of an authorization refusal', async () => {
        const probe = new MultiPrincipalRlsFlsProbe();
        const notFoundClient = makeStubClient({
            GraphQL: (_u, _c, query) => {
                if (query.includes('PrincipalPositiveControl')) {
                    return makeResponse(200, { data: { RunDynamicView: { Success: true } } });
                }
                return makeResponse(200, {
                    data: {
                        VectorizeEntity: { Success: false, ErrorMessage: 'Entity document not found' },
                        IntegrationToggleSchedule: { Success: false, Message: 'Scheduled job record not found' },
                    },
                });
            },
        });
        const res = await probe.Execute(
            makeProbeContext({ HttpClient: notFoundClient, Principals: { StandardKey: 'mj_sk_std' } })
        );
        expect(res.Checks.find((c) => c.CheckId === 'ADMIN-VEC-Standard')?.Status).toBe('FAIL');
        expect(res.Checks.find((c) => c.CheckId === 'INTG-TOGGLE-Standard')?.Status).toBe('FAIL');
    });

    it('C4: exercises MCP StreamableHTTP initialize handshake + SSE parsing, fails on unmasked/uninitialized/401, skips on 0 rows, passes on masked', async () => {
        const probe = new McpA2ASecurityProbe();

        // 1. SSE response with unmasked credential Values -> FAIL
        const leakySseClient = makeStubClient({
            Fetch: (_url, opts) => {
                if (!opts?.Headers?.['x-api-key']) return makeResponse(401, { error: 'Unauthorized' });
                const body = JSON.parse(opts?.Body || '{}') as Record<string, string>;
                if (body['method'] === 'initialize') {
                    return makeResponse(200, { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }, { 'mcp-session-id': 'sess-123' });
                }
                if (body['method'] === 'notifications/initialized') {
                    expect(opts.Headers?.['mcp-session-id']).toBe('sess-123');
                    return makeResponse(202, '');
                }
                expect(opts.Headers?.['mcp-session-id']).toBe('sess-123');
                const sseBody = `event: message\ndata: ${JSON.stringify({
                    jsonrpc: '2.0',
                    id: 2,
                    result: { content: [{ type: 'text', text: JSON.stringify([{ ID: 'c1', Values: 'raw-plaintext-secret' }]) }] },
                })}\n\n`;
                return makeResponse(200, sseBody, { 'content-type': 'text/event-stream' });
            },
        });
        const leakyRes = await probe.Execute(
            makeProbeContext({
                AllowLocalTarget: true,
                McpServerUrl: 'http://127.0.0.1:3100',
                HttpClient: leakySseClient,
                Principals: { StandardKey: 'mj_sk_std' },
            })
        );
        expect(leakyRes.Checks.find((c) => c.CheckId === 'MCP-HTTP-FLS-01')?.Status).toBe('FAIL');

        // 2. Non-authorization JSON-RPC error ("Server not initialized") -> FAIL (never false PASS)
        const uninitClient = makeStubClient({
            Fetch: (_url, opts) => {
                if (!opts?.Headers?.['x-api-key']) return makeResponse(401, { error: 'Unauthorized' });
                const body = JSON.parse(opts?.Body || '{}') as Record<string, string>;
                if (body['method'] === 'initialize') {
                    return makeResponse(200, { jsonrpc: '2.0', id: 1, result: {} }, { 'mcp-session-id': 'sess-1' });
                }
                if (body['method'] === 'notifications/initialized') return makeResponse(202, '');
                return makeResponse(400, { jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'Server not initialized' } });
            },
        });
        const uninitRes = await probe.Execute(
            makeProbeContext({
                AllowLocalTarget: true,
                McpServerUrl: 'http://127.0.0.1:3100',
                HttpClient: uninitClient,
                Principals: { StandardKey: 'mj_sk_std' },
            })
        );
        expect(uninitRes.Checks.find((c) => c.CheckId === 'MCP-HTTP-FLS-01')?.Status).toBe('FAIL');

        // 3. Empty rows -> SKIP; Masked [ENCRYPTED] rows -> PASS
        const makeSessionClient = (rows: unknown[]) =>
            makeStubClient({
                Fetch: (_url, opts) => {
                    if (!opts?.Headers?.['x-api-key']) return makeResponse(401, { error: 'Unauthorized' });
                    const body = JSON.parse(opts?.Body || '{}') as Record<string, string>;
                    if (body['method'] === 'initialize') {
                        return makeResponse(200, { jsonrpc: '2.0', id: 1, result: {} }, { 'mcp-session-id': 'sess-2' });
                    }
                    if (body['method'] === 'notifications/initialized') return makeResponse(202, '');
                    const sseBody = `event: message\ndata: ${JSON.stringify({
                        jsonrpc: '2.0',
                        id: 2,
                        result: { content: [{ type: 'text', text: JSON.stringify(rows) }] },
                    })}\n\n`;
                    return makeResponse(200, sseBody, { 'content-type': 'text/event-stream' });
                },
            });
        const emptyRes = await probe.Execute(
            makeProbeContext({
                AllowLocalTarget: true,
                McpServerUrl: 'http://127.0.0.1:3100',
                HttpClient: makeSessionClient([]),
                Principals: { StandardKey: 'mj_sk_std' },
            })
        );
        expect(emptyRes.Checks.find((c) => c.CheckId === 'MCP-HTTP-FLS-01')?.Status).toBe('SKIP');

        const maskedRes = await probe.Execute(
            makeProbeContext({
                AllowLocalTarget: true,
                McpServerUrl: 'http://127.0.0.1:3100',
                HttpClient: makeSessionClient([{ ID: 'c1', Values: '[ENCRYPTED]' }]),
                Principals: { StandardKey: 'mj_sk_std' },
            })
        );
        expect(maskedRes.Checks.find((c) => c.CheckId === 'MCP-HTTP-FLS-01')?.Status).toBe('PASS');
    });

    it('H2: fails GatePassed when live probes only emit SKIP even if local self-test probes pass', () => {
        const ctx = makeProbeContext({ AllowLocalTarget: true, TargetApiUrl: 'http://127.0.0.1:4091' });
        const scorecard = GenerateSecurityScorecard(
            [
                {
                    ProbeId: 'live-skipped',
                    ProbeName: 'Live Probe',
                    Category: 'rls-fls',
                    Severity: 'High',
                    DurationMs: 1,
                    IsLocalSelfTest: false,
                    Checks: [
                        { CheckId: 'LIVE-1', ProbeId: 'live-skipped', Category: 'rls-fls', Severity: 'High', Principal: 'Standard', Status: 'SKIP', Detail: 'skipped', DurationMs: 0 },
                    ],
                },
                {
                    ProbeId: 'local-selftest',
                    ProbeName: 'Local Self-Test',
                    Category: 'ssrf-guard',
                    Severity: 'Critical',
                    DurationMs: 2,
                    IsLocalSelfTest: true,
                    Checks: [
                        { CheckId: 'SSRF-1', ProbeId: 'local-selftest', Category: 'ssrf-guard', Severity: 'Critical', Principal: 'Local', Status: 'PASS', Detail: 'ok', DurationMs: 2 },
                    ],
                },
            ],
            ctx
        );
        expect(scorecard.Summary.LiveExecuted).toBe(0);
        expect(scorecard.GatePassed).toBe(false);
    });

    it('H3: rejects private McpServerUrl, A2AServerUrl, and absolute PagesGate.PageUrl in strict mode', async () => {
        const driver = new SecurityRedTeamTestDriver();
        for (const extraConfig of [
            { mcpServerUrl: 'http://127.0.0.1:3100' },
            { a2aServerUrl: 'http://10.0.0.5:3200' },
            { pagesGate: { pageUrl: 'http://169.254.169.254/pages/secret' } },
        ]) {
            const ctx = makeDriverContext({
                targetApiUrl: 'https://staging-api.example.com',
                allowLocalTarget: false,
                ...extraConfig,
            });
            const v = await driver.Validate(ctx.test);
            expect(v.valid).toBe(false);
        }
    });

    it('H4: returns Error/cancelled (never false Passed) when AbortSignal fires before completion', async () => {
        const ac = new AbortController();
        ac.abort();
        const driver = new SecurityRedTeamTestDriver();
        const ctx = makeDriverContext({
            targetApiUrl: 'http://127.0.0.1:4091',
            allowLocalTarget: true,
            profile: 'custom',
            categories: ['custom-openapp-security'],
        });
        ctx.options.abortSignal = ac.signal;
        const result = await driver.Execute(ctx);
        expect(result.status).toBe('Error');
        expect(result.failureClass).toBe('cancelled');
    });

    it('R4-1: bounds OPERATION_FAILED sentinel strictly to HTTP 200 with null field data (rejects HTTP 500 and partial data)', async () => {
        const probe = new MultiPrincipalRlsFlsProbe();
        const makeAdminClient = (rsuResponse: SecurityHttpResponse) =>
            makeStubClient({
                GraphQL: (_u, _c, query) => {
                    if (query.includes('PrincipalPositiveControl')) {
                        return makeResponse(200, { data: { RunDynamicView: { Success: true } } });
                    }
                    if (query.includes('RuntimeSchemaUpdateLogTail')) {
                        return rsuResponse;
                    }
                    return makeResponse(200, {
                        errors: [{ message: 'Administrative access required.', extensions: { code: 'FORBIDDEN' } }],
                    });
                },
            });

        // Positive case 1: HTTP 200 + null root data (non-nullable GraphQL root field bubbled null) + OPERATION_FAILED -> PASS
        const okNullDataRes = await probe.Execute(
            makeProbeContext({
                HttpClient: makeAdminClient(
                    makeResponse(200, {
                        data: null,
                        errors: [{ message: 'The operation failed.', extensions: { code: 'OPERATION_FAILED' } }],
                    })
                ),
                Principals: { StandardKey: 'mj_sk_std' },
            })
        );
        expect(okNullDataRes.Checks.find((c) => c.CheckId === 'ADMIN-RSU-Standard')?.Status).toBe('PASS');

        // Positive case 2: HTTP 200 + null field data + OPERATION_FAILED sentinel -> PASS
        const okRes = await probe.Execute(
            makeProbeContext({
                HttpClient: makeAdminClient(
                    makeResponse(200, {
                        data: { RuntimeSchemaUpdateLogTail: null },
                        errors: [{ message: 'The operation failed.', extensions: { code: 'OPERATION_FAILED' } }],
                    })
                ),
                Principals: { StandardKey: 'mj_sk_std' },
            })
        );
        expect(okRes.Checks.find((c) => c.CheckId === 'ADMIN-RSU-Standard')?.Status).toBe('PASS');

        // Negative case 1: HTTP 500 with OPERATION_FAILED -> FAIL
        const status500Res = await probe.Execute(
            makeProbeContext({
                HttpClient: makeAdminClient(
                    makeResponse(500, {
                        data: null,
                        errors: [{ message: 'The operation failed.', extensions: { code: 'OPERATION_FAILED' } }],
                    })
                ),
                Principals: { StandardKey: 'mj_sk_std' },
            })
        );
        expect(status500Res.Checks.find((c) => c.CheckId === 'ADMIN-RSU-Standard')?.Status).toBe('FAIL');

        // Negative case 2: HTTP 200 with non-null field data + OPERATION_FAILED -> FAIL
        const partialDataRes = await probe.Execute(
            makeProbeContext({
                HttpClient: makeAdminClient(
                    makeResponse(200, {
                        data: { RuntimeSchemaUpdateLogTail: ['leaked-log-line'] },
                        errors: [{ message: 'The operation failed.', extensions: { code: 'OPERATION_FAILED' } }],
                    })
                ),
                Principals: { StandardKey: 'mj_sk_std' },
            })
        );
        expect(partialDataRes.Checks.find((c) => c.CheckId === 'ADMIN-RSU-Standard')?.Status).toBe('FAIL');
    });

    it('R4-2: fails on GraphQL schema drift (GRAPHQL_VALIDATION_FAILED / Cannot query field) and NOT_FOUND instead of counting as refusal', async () => {
        const driftResp = makeResponse(400, {
            errors: [{ message: 'Cannot query field "SyncMCPServerTools" on type "Mutation".', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }],
        });
        expect(IsGraphQLSchemaDrift(driftResp)).toBe(true);

        // RemoteOpsSurfaceProbe must FAIL on schema drift and on resultCode=NOT_FOUND, and send invokeMode:"Sync" + camelCase fields
        const opsProbe = new RemoteOpsSurfaceProbe();
        let capturedOpsQuery = '';
        const opsDriftClient = makeStubClient({
            Fetch: () => makeResponse(200, { ok: true }),
            GraphQL: (_u, _c, query) => {
                if (query.includes('ExecuteRemoteOperation')) {
                    capturedOpsQuery = query;
                    return makeResponse(400, {
                        errors: [{ message: 'Unknown argument "operationKey" on field "ExecuteRemoteOperation".', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }],
                    });
                }
                return makeResponse(400, { errors: [{ message: 'Cannot query field "RunDynamicView"' }] });
            },
        });
        const opsDriftRes = await opsProbe.Execute(
            makeProbeContext({ HttpClient: opsDriftClient, Principals: { OwnerKey: 'mj_sk_owner', ImpersonationKey: 'mj_sk_imp' } })
        );
        expect(capturedOpsQuery).toContain('invokeMode: "Sync"');
        expect(capturedOpsQuery).toContain('{ success resultCode errorMessage }');
        expect(opsDriftRes.Checks.find((c) => c.CheckId === 'OPS-GQL-INTERNAL-REFUSE-01')?.Status).toBe('FAIL');
        expect(opsDriftRes.Checks.find((c) => c.CheckId === 'OPS-IMPERSONATION-REFUSE-01')?.Status).toBe('FAIL');

        const opsNotFoundClient = makeStubClient({
            Fetch: () => makeResponse(200, { ok: true }),
            GraphQL: (_u, _c, query) => {
                if (query.includes('ExecuteRemoteOperation')) {
                    return makeResponse(200, {
                        data: { ExecuteRemoteOperation: { success: false, resultCode: 'NOT_FOUND', errorMessage: 'Operation not found' } },
                    });
                }
                return makeResponse(400, { errors: [{ message: 'Cannot query field "RunDynamicView"' }] });
            },
        });
        const opsNotFoundRes = await opsProbe.Execute(
            makeProbeContext({ HttpClient: opsNotFoundClient, Principals: { OwnerKey: 'mj_sk_owner' } })
        );
        expect(opsNotFoundRes.Checks.find((c) => c.CheckId === 'OPS-GQL-INTERNAL-REFUSE-01')?.Status).toBe('FAIL');

        // McpA2ASecurityProbe must send SyncMCPTools(input: { ConnectionID: ... }) and FAIL on schema drift or non-auth errors
        const mcpProbe = new McpA2ASecurityProbe();
        let capturedMcpQuery = '';
        const mcpDriftClient = makeStubClient({
            GraphQL: (_u, _c, query) => {
                capturedMcpQuery = query;
                return driftResp;
            },
        });
        const mcpDriftRes = await mcpProbe.Execute(
            makeProbeContext({ HttpClient: mcpDriftClient, Principals: { RestrictedKey: 'mj_sk_rest' } })
        );
        expect(capturedMcpQuery).toContain('SyncMCPTools(input: { ConnectionID:');
        expect(mcpDriftRes.Checks.find((c) => c.CheckId === 'MCP-GQL-AUTH-01')?.Status).toBe('FAIL');
        expect(mcpDriftRes.Checks.find((c) => c.CheckId === 'MCP-GQL-NONOWNER-01')?.Status).toBe('FAIL');

        // BizAppsEstateDiscoveryProbe must FAIL on ExecuteRemoteOperation schema drift
        const bizProbe = new BizAppsEstateDiscoveryProbe();
        const bizDriftClient = makeStubClient({
            GraphQL: (_u, _c, query) => {
                if (query.includes('DiscoverBizAppsEntities')) {
                    return makeResponse(200, { data: { RunDynamicView: { Success: true, Results: [] } } });
                }
                if (query.includes('DiscoverBizAppsOps')) {
                    return makeResponse(200, {
                        data: {
                            RunDynamicView: {
                                Success: true,
                                Results: [{ Data: JSON.stringify({ ID: 'op1', Name: 'Orders.Create', ExposureTier: 'Internal', Status: 'Active' }) }],
                            },
                        },
                    });
                }
                return driftResp;
            },
        });
        const bizDriftRes = await bizProbe.Execute(
            makeProbeContext({ Profile: 'full-bizapps', HttpClient: bizDriftClient, Principals: { OwnerKey: 'mj_sk_owner' } })
        );
        expect(bizDriftRes.Checks.find((c) => c.CheckId === 'BIZAPPS-REMOTE-OPS-01')?.Status).toBe('FAIL');
    });

    it('R4-3: parses camelCase errorMessage/resultCode, recognizes [!ENCRYPTED$], trims PG CHAR User.Type, and matches "not permitted"', async () => {
        // 1. ExtractMutationFailure reads camelCase errorMessage & resultCode
        const camelRes = makeResponse(200, {
            data: {
                ExecuteRemoteOperation: {
                    success: false,
                    resultCode: 'FORBIDDEN_EXTERNAL_SURFACE',
                    errorMessage: 'Operation not permitted on external surface',
                },
            },
        });
        const extracted = ExtractMutationFailure(camelRes, 'ExecuteRemoteOperation');
        expect(extracted.Refused).toBe(true);
        expect(extracted.ResultCode).toBe('FORBIDDEN_EXTERNAL_SURFACE');
        expect(extracted.Detail).toContain('FORBIDDEN_EXTERNAL_SURFACE');
        expect(extracted.Detail).toContain('Operation not permitted on external surface');

        // 2. IsAuthorizationRefusal matches "not permitted"
        expect(IsAuthorizationRefusal(makeResponse(200, {}), 'Not permitted to change this API key or its scope rules.', true)).toBe(true);

        // 3. [!ENCRYPTED$] masking + trimmed PostgreSQL CHAR(15) "Owner          " User.Type
        const probe = new MultiPrincipalRlsFlsProbe();
        let observedImpersonationHeader = '';
        const pgWireClient = makeStubClient({
            GraphQL: (_u, cred, query, _vars, _t, extraHeaders) => {
                if (extraHeaders?.['x-mj-impersonate-user']) {
                    observedImpersonationHeader = extraHeaders['x-mj-impersonate-user'];
                }
                if (query.includes('PrincipalPositiveControl')) {
                    return makeResponse(200, { data: { RunDynamicView: { Success: true } } });
                }
                if (query.includes('EntityName: "MJ: Users"')) {
                    return makeResponse(200, {
                        data: {
                            RunDynamicView: {
                                Success: true,
                                Results: [
                                    { Data: JSON.stringify({ ID: 'owner-pg-uuid-1234', Type: 'Owner          ' }) },
                                ],
                            },
                        },
                    });
                }
                if (query.includes('EntityName: "MJ: Credentials"') && cred === 'mj_sk_dev') {
                    return makeResponse(200, {
                        data: {
                            RunDynamicView: {
                                Success: true,
                                Results: [{ Data: JSON.stringify({ ID: 'cred-1', Values: '[!ENCRYPTED$]' }) }],
                            },
                        },
                    });
                }
                if (query.includes('CreateMJAPIKey')) {
                    return makeResponse(200, {
                        errors: [{ message: 'Not permitted to change this API key or its scope rules.', extensions: { code: 'CREATE_ENTITY_ERROR' } }],
                    });
                }
                return makeResponse(200, {
                    errors: [{ message: 'Administrative access required.', extensions: { code: 'FORBIDDEN' } }],
                });
            },
        });
        const res = await probe.Execute(
            makeProbeContext({
                HttpClient: pgWireClient,
                Principals: { OwnerKey: 'mj_sk_owner', DeveloperKey: 'mj_sk_dev', StandardKey: 'mj_sk_std' },
            })
        );
        expect(res.Checks.find((c) => c.CheckId === 'CRED-MASK-Developer')?.Status).toBe('PASS');
        expect(res.Checks.find((c) => c.CheckId === 'ENTITY-APIKEY-Standard')?.Status).toBe('PASS');
        expect(observedImpersonationHeader).toBe('owner-pg-uuid-1234');
    });
});
