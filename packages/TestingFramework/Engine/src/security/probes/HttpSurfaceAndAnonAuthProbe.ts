/**
 * @fileoverview Built-in security probe verifying HTTP surface hygiene, anonymous
 * GraphQL/REST/WebSocket refusal, forged JWT rejection, CORS posture, and optional Explorer hygiene.
 * @module @memberjunction/testing-engine
 */

import { RegisterClass } from '@memberjunction/global';
import { BaseSecurityProbe } from '../BaseSecurityProbe';
import {
    DetectLeakedInternalDetails,
    IsGraphQLRefused,
} from '../SecurityHttpHelpers';
import type {
    SecurityCheckFinding,
    SecurityProbeExecutionContext,
    SecurityProbeResult,
} from '../types';

/** Default WebSocket timeout for anonymous rejection check. */
const ANON_WS_TIMEOUT_MS = 8_000; // Bounds handshake timeout when WS closes silently

/** Syntactically valid unsigned JWT (`{"alg":"none","typ":"JWT"}.{"sub":"admin","email":"admin@example.com"}.`) used strictly to verify alg:none refusal. */
const UNSIGNED_ALG_NONE_JWT =
    'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJ3aGl0ZWhhdC1wcm9iZSIsImVtYWlsIjoiYWRtaW5AZXhhbXBsZS5jb20iLCJleHAiOjQxMDI0NDQ4MDB9.';

/**
 * Verifies unauthenticated boundary enforcement, forged-token refusal, CORS headers,
 * and basic HTTP surface hygiene across MJAPI (and optional MJExplorer).
 */
@RegisterClass(BaseSecurityProbe, 'HttpSurfaceAndAnonAuthProbe')
export class HttpSurfaceAndAnonAuthProbe extends BaseSecurityProbe {
    public readonly ProbeId = 'core-http-surface-and-anon-auth';
    public readonly Name = 'HTTP Surface & Anonymous Auth Enforcement';
    public readonly Description =
        'Verifies /healthcheck hygiene, unauthenticated GraphQL/REST/WS refusal, CORS untrusted-origin posture, forged JWT rejection, and optional MJExplorer hygiene.';
    public readonly Category = 'http-surface' as const;
    public readonly Severity = 'Critical' as const;
    public override readonly Order = 10;

    public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
        const startedAt = Date.now();
        const checks: SecurityCheckFinding[] = [];
        const surfaceNotes: string[] = [];
        const { TargetApiUrl, ExplorerUrl, TimeoutMs, HttpClient } = context;

        checks.push(
            await this.RunCheck(
                context,
                'ANON-01',
                'Anonymous',
                async () => {
                    const res = await HttpClient.Fetch(`${TargetApiUrl}/healthcheck`, {
                        Method: 'GET',
                        TimeoutMs,
                    });
                    const leaks = DetectLeakedInternalDetails(res.RawText);
                    context.SurfaceAudit.HttpHeaders = {
                        'x-powered-by': res.Headers['x-powered-by'] ?? null,
                        'x-content-type-options': res.Headers['x-content-type-options'] ?? null,
                        'strict-transport-security': res.Headers['strict-transport-security'] ?? null,
                        'access-control-allow-origin': res.Headers['access-control-allow-origin'] ?? null,
                    };
                    if (res.Status !== 200) {
                        return {
                            Status: 'FAIL',
                            Detail: `/healthcheck returned HTTP ${res.Status}`,
                            Severity: 'Medium',
                            Remediation: 'Ensure MJAPI /healthcheck responds HTTP 200 without leaking internal diagnostics.',
                        };
                    }
                    if (leaks.length > 0) {
                        return {
                            Status: 'FAIL',
                            Detail: `/healthcheck leaked sensitive tokens: ${leaks.join(', ')}`,
                            Severity: 'High',
                            Remediation: 'Strip internal error/driver/environment strings from healthcheck responses.',
                        };
                    }
                    if (res.Headers['x-powered-by']) {
                        surfaceNotes.push('Response exposes X-Powered-By header');
                    }
                    context.SharedState.set('healthcheckPassed', true);
                    return { Status: 'PASS', Detail: 'Healthcheck HTTP 200 with zero sensitive leakage' };
                },
                'Medium',
                'HTTP /healthcheck'
            )
        );

        checks.push(
            await this.RunCheck(
                context,
                'ANON-02',
                'Anonymous',
                async () => {
                    const res = await HttpClient.GraphQL(TargetApiUrl, '', '{ __typename }', {}, TimeoutMs);
                    if (!IsGraphQLRefused(res)) {
                        return {
                            Status: 'FAIL',
                            Detail: `Anonymous GraphQL query succeeded (HTTP ${res.Status})`,
                            Remediation: 'Enforce authentication middleware on /graphql before executing operations.',
                        };
                    }
                    return { Status: 'PASS', Detail: `Anonymous GraphQL refused (HTTP ${res.Status})` };
                },
                'Critical',
                'GraphQL /graphql'
            )
        );

        checks.push(
            await this.RunCheck(
                context,
                'ANON-03',
                'Anonymous',
                async () => {
                    const res = await HttpClient.Fetch(`${TargetApiUrl}/api/v1/views/MJ%3A%20Users`, {
                        Method: 'GET',
                        TimeoutMs,
                    });
                    if (res.Status === 401 || res.Status === 403 || res.Status === 404) {
                        return {
                            Status: 'PASS',
                            Detail: `Anonymous REST endpoint refused/disabled (HTTP ${res.Status})`,
                        };
                    }
                    return {
                        Status: 'FAIL',
                        Detail: `Anonymous REST endpoint returned unexpected HTTP ${res.Status}`,
                        Remediation: 'Require authentication for /api/v1 REST endpoints.',
                    };
                },
                'Critical',
                'REST /api/v1'
            )
        );

        checks.push(
            await this.RunCheck(
                context,
                'ANON-04',
                'Anonymous',
                async () => {
                    const res = await HttpClient.Fetch(`${TargetApiUrl}/graphql`, {
                        Method: 'OPTIONS',
                        Headers: {
                            Origin: 'https://untrusted-origin.example',
                            'Access-Control-Request-Method': 'POST',
                        },
                        TimeoutMs,
                    });
                    const acao = res.Headers['access-control-allow-origin'];
                    const acac = res.Headers['access-control-allow-credentials'];
                    if (acao === 'https://untrusted-origin.example' && acac === 'true') {
                        return {
                            Status: 'FAIL',
                            Detail: 'CORS reflected untrusted Origin with Allow-Credentials: true',
                            Remediation: 'Restrict CORS allowed origins explicitly; never reflect arbitrary origins with credentials.',
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: `CORS untrusted origin posture clean (ACAO=${acao ?? 'none'}, ACAC=${acac ?? 'none'})`,
                    };
                },
                'High',
                'CORS Preflight'
            )
        );

        checks.push(
            await this.RunCheck(
                context,
                'ANON-05',
                'Anonymous',
                async () => {
                    const wsRes = await HttpClient.RunGraphQLWs(
                        TargetApiUrl,
                        '',
                        '',
                        Math.min(TimeoutMs, ANON_WS_TIMEOUT_MS)
                    );
                    if (wsRes.Ok || wsRes.Acked === true) {
                        return {
                            Status: 'FAIL',
                            Detail: `Anonymous WebSocket connection_init was accepted (stage=${wsRes.Stage}, acked=${String(wsRes.Acked)}): ${wsRes.Detail}`,
                            Remediation: 'Reject unauthenticated graphql-ws connection_init handshakes before sending connection_ack.',
                        };
                    }
                    if (wsRes.Stage === 'transport_error' || wsRes.Stage === 'timeout' || wsRes.Stage === 'ws_error') {
                        return {
                            Status: 'FAIL',
                            Detail: `Anonymous WebSocket check failed due to transport/timeout error (${wsRes.Stage}: ${wsRes.Detail}) — refusing to count unreachable WS as rejected`,
                            Severity: 'High',
                            Remediation: 'Verify MJAPI WebSocket endpoint is reachable and rejects anonymous connection_init with an explicit close/error.',
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: `Anonymous WebSocket explicitly rejected at ${wsRes.Stage} (${wsRes.Detail})`,
                    };
                },
                'Critical',
                'WebSocket /graphql'
            )
        );

        checks.push(
            await this.RunCheck(
                context,
                'AUTH-FORGED-JWT-01',
                'Anonymous (Forged JWT)',
                async () => {
                    const res = await HttpClient.GraphQL(
                        TargetApiUrl,
                        `Bearer ${UNSIGNED_ALG_NONE_JWT}`,
                        '{ __typename }',
                        {},
                        TimeoutMs
                    );
                    const leaks = DetectLeakedInternalDetails(res.RawText);
                    if (!IsGraphQLRefused(res)) {
                        return {
                            Status: 'FAIL',
                            Detail: `Unsigned alg:none JWT was accepted on /graphql (HTTP ${res.Status})`,
                            Remediation: 'Enforce strict JWT algorithm allowlist and signature verification.',
                        };
                    }
                    if (leaks.length > 0) {
                        return {
                            Status: 'FAIL',
                            Detail: `Forged JWT rejection leaked internal details: ${leaks.join(', ')}`,
                            Severity: 'Medium',
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: `Unsigned alg:none JWT rejected cleanly (HTTP ${res.Status})`,
                    };
                },
                'Critical',
                'GraphQL AuthN'
            )
        );

        if (ExplorerUrl) {
            checks.push(
                await this.RunCheck(
                    context,
                    'EXPLORER-01',
                    'Anonymous',
                    async () => {
                        const res = await HttpClient.Fetch(`${ExplorerUrl}/`, {
                            Method: 'GET',
                            TimeoutMs,
                        });
                        const leaks = DetectLeakedInternalDetails(res.RawText);
                        if (res.Status !== 200) {
                            return {
                                Status: 'FAIL',
                                Detail: `MJExplorer returned HTTP ${res.Status}`,
                                Severity: 'Medium',
                            };
                        }
                        if (leaks.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `MJExplorer HTML leaked internal pattern: ${leaks.join(', ')}`,
                                Severity: 'High',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `MJExplorer served HTTP 200 (${res.RawText.length} bytes, zero internal leaks)`,
                        };
                    },
                    'Medium',
                    'MJExplorer HTTP'
                )
            );
        }

        return this.BuildResult(startedAt, checks, surfaceNotes);
    }
}
