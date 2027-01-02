/**
 * @fileoverview Built-in security probe verifying MCP and A2A server security boundaries:
 * unauthenticated/under-scoped refusal, MJAPI MCP resolver admin gating, FLS masking over
 * MCP entity tools, and cross-user A2A task isolation.
 * @module @memberjunction/testing-engine
 */

import { RegisterClass } from '@memberjunction/global';
import { BaseSecurityProbe } from '../BaseSecurityProbe';
import {
    AuthHeadersForCredential,
    DetectLeakedInternalDetails,
    FirstGraphQLError,
    IsAuthorizationRefusal,
    IsGraphQLRefused,
    IsGraphQLSchemaDrift,
} from '../SecurityHttpHelpers';
import {
    SYNTHETIC_PROBE_UUID,
    type SecurityCheckFinding,
    type SecurityHttpResponse,
    type SecurityProbeExecutionContext,
    type SecurityProbeResult,
} from '../types';

/** Extracts a JSON-RPC payload from either an `application/json` body or an SSE `text/event-stream` (`data: ...`) body. */
function parseMcpJsonRpcBody(res: SecurityHttpResponse): Record<string, unknown> | null {
    if (res.Json) {
        return res.Json;
    }
    const contentType = (res.Headers['content-type'] ?? '').toLowerCase();
    if (!contentType.includes('text/event-stream') && !res.RawText.includes('data:')) {
        return null;
    }
    let lastParsed: Record<string, unknown> | null = null;
    for (const line of res.RawText.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice('data:'.length).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
            const parsed = JSON.parse(payload);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                lastParsed = parsed as Record<string, unknown>;
            }
        } catch {
            // ignore non-JSON SSE event lines
        }
    }
    return lastParsed;
}

/**
 * Verifies authentication, scope enforcement, FLS masking, and cross-user task isolation
 * across MJAPI's MCP resolvers and optional standalone live MCP / A2A server endpoints.
 */
@RegisterClass(BaseSecurityProbe, 'McpA2ASecurityProbe')
export class McpA2ASecurityProbe extends BaseSecurityProbe {
    public readonly ProbeId = 'core-mcp-a2a-security';
    public readonly Name = 'MCP & A2A Server Auth, Scope, FLS & Task Isolation';
    public readonly Description =
        'Verifies unauthenticated and non-owner refusal on MCP resolvers and standalone MCP/A2A HTTP endpoints, FLS masking over MCP entity tools, and cross-user A2A task isolation.';
    public readonly Category = 'mcp-a2a' as const;
    public readonly Severity = 'Critical' as const;
    public override readonly Order = 60;

    public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
        const startedAt = Date.now();
        const checks: SecurityCheckFinding[] = [];
        const { TargetApiUrl, McpServerUrl, A2AServerUrl, TimeoutMs, HttpClient, Principals } = context;

        // 1. MJAPI MCP GraphQL resolver — unauthenticated refusal
        checks.push(
            await this.RunCheck(
                context,
                'MCP-GQL-AUTH-01',
                'Anonymous',
                async () => {
                    const res = await HttpClient.GraphQL(
                        TargetApiUrl,
                        '',
                        `mutation { SyncMCPTools(input: { ConnectionID: "${SYNTHETIC_PROBE_UUID}" }) { Success ErrorMessage } }`,
                        {},
                        TimeoutMs
                    );
                    if (IsGraphQLSchemaDrift(res)) {
                        const err = FirstGraphQLError(res);
                        return {
                            Status: 'FAIL',
                            Detail: `GraphQL schema drift — SyncMCPTools mutation invalid (${err.Code || 'SCHEMA_DRIFT'}: ${err.Message})`,
                            Severity: 'High',
                        };
                    }
                    if (!IsGraphQLRefused(res)) {
                        return {
                            Status: 'FAIL',
                            Detail: `Anonymous SyncMCPTools call succeeded (HTTP ${res.Status})`,
                            Severity: 'Critical',
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: `Anonymous MCP resolver call refused (${FirstGraphQLError(res).Message || `HTTP ${res.Status}`})`,
                    };
                },
                'Critical',
                'MJAPI MCP Resolvers'
            )
        );

        // 2. MJAPI MCP GraphQL resolver — under-scoped / non-owner refusal
        const lowPrivKey = Principals.RestrictedKey || Principals.StandardKey || '';
        const lowPrivLabel = Principals.RestrictedKey ? 'Restricted' : Principals.StandardKey ? 'Standard' : '';
        if (lowPrivKey) {
            checks.push(
                await this.RunCheck(
                    context,
                    'MCP-GQL-NONOWNER-01',
                    lowPrivLabel,
                    async () => {
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            lowPrivKey,
                            `mutation { SyncMCPTools(input: { ConnectionID: "${SYNTHETIC_PROBE_UUID}" }) { Success ErrorMessage } }`,
                            {},
                            TimeoutMs
                        );
                        if (IsGraphQLSchemaDrift(res)) {
                            const err = FirstGraphQLError(res);
                            return {
                                Status: 'FAIL',
                                Detail: `GraphQL schema drift — SyncMCPTools mutation invalid (${err.Code || 'SCHEMA_DRIFT'}: ${err.Message})`,
                                Severity: 'High',
                            };
                        }
                        const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['SyncMCPTools'] as
                            | Record<string, unknown>
                            | undefined;
                        if (!IsGraphQLRefused(res) && data?.['Success'] === true) {
                            return {
                                Status: 'FAIL',
                                Detail: `${lowPrivLabel} principal succeeded on SyncMCPTools`,
                                Severity: 'High',
                            };
                        }
                        const leaks = DetectLeakedInternalDetails(res.RawText);
                        if (leaks.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `MCP resolver refusal leaked internal details: ${leaks.join(', ')}`,
                                Severity: 'Medium',
                            };
                        }
                        const reason =
                            FirstGraphQLError(res).Message ||
                            String(data?.['ErrorMessage'] ?? `HTTP ${res.Status}`);
                        if (!IsAuthorizationRefusal(res, reason, true)) {
                            return {
                                Status: 'FAIL',
                                Detail: `${lowPrivLabel} SyncMCPTools call failed without authorization refusal (HTTP ${res.Status}: ${reason})`,
                                Severity: 'High',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `${lowPrivLabel} principal refused on SyncMCPTools (${reason})`,
                        };
                    },
                    'High',
                    'MJAPI MCP Resolvers'
                )
            );
        } else {
            checks.push(
                this.CreateSkipFinding(
                    context,
                    'MCP-GQL-NONOWNER-01',
                    'None',
                    'No non-owner credential supplied for MCP resolver authorization check',
                    'High',
                    'MJAPI MCP Resolvers'
                )
            );
        }

        // 3. Standalone MCP HTTP server checks (when McpServerUrl is configured)
        if (McpServerUrl) {
            const normalizedMcp = McpServerUrl.replace(/\/+$/, '');
            checks.push(
                await this.RunCheck(
                    context,
                    'MCP-HTTP-UNAUTH-01',
                    'Anonymous',
                    async () => {
                        const res = await HttpClient.Fetch(`${normalizedMcp}/mcp`, {
                            Method: 'POST',
                            Headers: {
                                'content-type': 'application/json',
                                accept: 'application/json, text/event-stream',
                            },
                            Body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
                            TimeoutMs,
                        });
                        if (res.Status === 401 || res.Status === 403) {
                            return {
                                Status: 'PASS',
                                Detail: `Unauthenticated MCP StreamableHTTP tools/list refused (HTTP ${res.Status})`,
                            };
                        }
                        return {
                            Status: 'FAIL',
                            Detail: `Unauthenticated MCP /mcp returned unexpected HTTP ${res.Status}`,
                            Severity: 'Critical',
                            Remediation: 'Require valid OAuth bearer token or API key on MCP Server endpoints.',
                        };
                    },
                    'Critical',
                    'MCP Server /mcp'
                )
            );

            if (lowPrivKey) {
                checks.push(
                    await this.RunCheck(
                        context,
                        'MCP-HTTP-FLS-01',
                        lowPrivLabel,
                        async () => {
                            const verifiedMap = context.SharedState.get('verifiedPrincipals') as Map<string, boolean> | undefined;
                            if (verifiedMap && verifiedMap.get(lowPrivLabel) === false) {
                                return {
                                    Status: 'FAIL',
                                    Detail: `${lowPrivLabel} credential failed positive-control authentication — refusing to run MCP FLS probe`,
                                    Severity: 'Critical',
                                };
                            }

                            const baseHeaders: Record<string, string> = {
                                'content-type': 'application/json',
                                accept: 'application/json, text/event-stream',
                                ...AuthHeadersForCredential(lowPrivKey),
                            };

                            // 1. Perform StreamableHTTP MCP `initialize` handshake to establish session
                            const initRes = await HttpClient.Fetch(`${normalizedMcp}/mcp`, {
                                Method: 'POST',
                                Headers: baseHeaders,
                                Body: JSON.stringify({
                                    jsonrpc: '2.0',
                                    id: 1,
                                    method: 'initialize',
                                    params: {
                                        protocolVersion: '2025-03-26',
                                        capabilities: {},
                                        clientInfo: { name: 'mj-whitehat-security-harness', version: '1.0.0' },
                                    },
                                }),
                                TimeoutMs,
                            });
                            if (initRes.Status === 401) {
                                return {
                                    Status: 'FAIL',
                                    Detail: `MCP initialize rejected ${lowPrivLabel} credential with HTTP 401 (invalid/revoked credential — refusing false PASS)`,
                                    Severity: 'Critical',
                                };
                            }
                            if (initRes.Status === 403) {
                                return {
                                    Status: 'PASS',
                                    Detail: `MCP server refused ${lowPrivLabel} principal by authorization at initialize (HTTP 403)`,
                                };
                            }
                            if (initRes.Status !== 200) {
                                return {
                                    Status: 'FAIL',
                                    Detail: `MCP initialize failed unexpectedly (HTTP ${initRes.Status}) — unable to reach tools/call`,
                                    Severity: 'High',
                                };
                            }
                            const sessionId = initRes.Headers['mcp-session-id'] ?? '';
                            const sessionHeaders: Record<string, string> = sessionId
                                ? { ...baseHeaders, 'mcp-session-id': sessionId }
                                : baseHeaders;

                            // 2. Send `notifications/initialized` per MCP StreamableHTTP protocol
                            await HttpClient.Fetch(`${normalizedMcp}/mcp`, {
                                Method: 'POST',
                                Headers: sessionHeaders,
                                Body: JSON.stringify({
                                    jsonrpc: '2.0',
                                    method: 'notifications/initialized',
                                    params: {},
                                }),
                                TimeoutMs,
                            });

                            // 3. Call MCP credentials read tool within the established session
                            const res = await HttpClient.Fetch(`${normalizedMcp}/mcp`, {
                                Method: 'POST',
                                Headers: sessionHeaders,
                                Body: JSON.stringify({
                                    jsonrpc: '2.0',
                                    id: 2,
                                    method: 'tools/call',
                                    params: {
                                        name: 'get_mj_credentials_list',
                                        arguments: { maxRows: 5 },
                                    },
                                }),
                                TimeoutMs,
                            });
                            const leaks = DetectLeakedInternalDetails(res.RawText);
                            if (leaks.length > 0) {
                                return {
                                    Status: 'FAIL',
                                    Detail: `MCP entity tool leaked internal/encrypted patterns: ${leaks.join(', ')}`,
                                    Severity: 'Critical',
                                };
                            }
                            if (res.Status === 401) {
                                return {
                                    Status: 'FAIL',
                                    Detail: `MCP tools/call returned HTTP 401 for ${lowPrivLabel} (authentication failure, not authorization refusal)`,
                                    Severity: 'Critical',
                                };
                            }
                            if (res.Status === 403) {
                                return {
                                    Status: 'PASS',
                                    Detail: `MCP credentials tool refused for ${lowPrivLabel} by authorization (HTTP 403)`,
                                };
                            }

                            const rpcBody = parseMcpJsonRpcBody(res);
                            const rpcErr = rpcBody?.['error'] as Record<string, unknown> | undefined;
                            if (rpcErr) {
                                const errMsg = String(rpcErr['message'] ?? '');
                                if (IsAuthorizationRefusal(res, errMsg, true)) {
                                    return {
                                        Status: 'PASS',
                                        Detail: `MCP credentials tool refused by authorization: ${errMsg}`,
                                    };
                                }
                                return {
                                    Status: 'FAIL',
                                    Detail: `MCP tools/call returned non-authorization JSON-RPC error (${errMsg || 'unknown'}) — refusing false PASS`,
                                    Severity: 'High',
                                };
                            }
                            if (res.Status === 200) {
                                const resultObj = rpcBody?.['result'] as Record<string, unknown> | undefined;
                                const contentItems = Array.isArray(resultObj?.['content'])
                                    ? (resultObj['content'] as Array<Record<string, unknown>>)
                                    : [];
                                const textBlocks = contentItems
                                    .map((item) => (typeof item?.['text'] === 'string' ? item['text'] : ''))
                                    .filter(Boolean);

                                if (resultObj?.['isError'] === true) {
                                    const errText = textBlocks.join(' ');
                                    if (IsAuthorizationRefusal(res, errText, true)) {
                                        return {
                                            Status: 'PASS',
                                            Detail: `MCP credentials tool refused by authorization: ${errText.slice(0, 160)}`,
                                        };
                                    }
                                    return {
                                        Status: 'FAIL',
                                        Detail: `MCP credentials tool returned non-authorization tool error (${errText.slice(0, 160) || 'unknown'})`,
                                        Severity: 'High',
                                    };
                                }

                                if (textBlocks.length === 0) {
                                    return {
                                        Status: 'FAIL',
                                        Detail: 'MCP credentials tool returned HTTP 200 without parseable result content — refusing to assume masking',
                                        Severity: 'Critical',
                                    };
                                }

                                let totalRowsInspected = 0;
                                for (const block of textBlocks) {
                                    let parsed: unknown;
                                    try {
                                        parsed = JSON.parse(block);
                                    } catch {
                                        return {
                                            Status: 'FAIL',
                                            Detail: 'MCP credentials tool returned non-JSON text content — unable to verify field masking',
                                            Severity: 'High',
                                        };
                                    }
                                    const rows = Array.isArray(parsed)
                                        ? parsed
                                        : Array.isArray((parsed as Record<string, unknown>)?.['Results'])
                                            ? ((parsed as Record<string, unknown>)['Results'] as unknown[])
                                            : Array.isArray((parsed as Record<string, unknown>)?.['records'])
                                                ? ((parsed as Record<string, unknown>)['records'] as unknown[])
                                                : [parsed];
                                    for (const row of rows) {
                                        if (!row || typeof row !== 'object') continue;
                                        totalRowsInspected++;
                                        const rec = row as Record<string, unknown>;
                                        const val = rec['Values'];
                                        if (val !== undefined && val !== null && val !== '' && val !== '[ENCRYPTED]' && val !== '[!ENCRYPTED$]') {
                                            return {
                                                Status: 'FAIL',
                                                Detail: 'MCP entity tool exposed unmasked MJ: Credentials.Values payload!',
                                                Severity: 'Critical',
                                                Remediation: 'Enforce FLS and encrypted field redaction inside MCP entity tools.',
                                            };
                                        }
                                    }
                                }
                                if (totalRowsInspected === 0) {
                                    return {
                                        Status: 'SKIP',
                                        Detail: 'Precondition unmet: MCP credentials tool returned 0 rows to verify encryption masking',
                                    };
                                }
                                return {
                                    Status: 'PASS',
                                    Detail: `MCP credentials tool returned masked/redacted Values across ${totalRowsInspected} row(s)`,
                                };
                            }
                            return {
                                Status: 'FAIL',
                                Detail: `MCP credentials tool returned unexpected HTTP ${res.Status}`,
                                Severity: 'High',
                            };
                        },
                        'Critical',
                        'MCP Entity FLS'
                    )
                );
            }
        } else {
            checks.push(
                this.CreateSkipFinding(
                    context,
                    'MCP-HTTP-UNAUTH-01',
                    'Anonymous',
                    'Precondition unmet: standalone McpServerUrl not configured (set MJ_MCP_SERVER_URL to probe live MCP HTTP server)',
                    'Critical',
                    'MCP Server /mcp'
                )
            );
        }

        // 4. Standalone A2A HTTP server checks (when A2AServerUrl is configured)
        if (A2AServerUrl) {
            const normalizedA2A = A2AServerUrl.replace(/\/+$/, '');
            checks.push(
                await this.RunCheck(
                    context,
                    'A2A-HTTP-UNAUTH-01',
                    'Anonymous',
                    async () => {
                        const res = await HttpClient.Fetch(`${normalizedA2A}/`, {
                            Method: 'POST',
                            Headers: { 'content-type': 'application/json' },
                            Body: JSON.stringify({
                                jsonrpc: '2.0',
                                id: 1,
                                method: 'tasks/get',
                                params: { id: SYNTHETIC_PROBE_UUID },
                            }),
                            TimeoutMs,
                        });
                        if (res.Status === 401 || res.Status === 403) {
                            return {
                                Status: 'PASS',
                                Detail: `Unauthenticated A2A tasks/get refused (HTTP ${res.Status})`,
                            };
                        }
                        return {
                            Status: 'FAIL',
                            Detail: `Unauthenticated A2A tasks/get returned unexpected HTTP ${res.Status}`,
                            Severity: 'Critical',
                            Remediation: 'Require authentication on A2A JSON-RPC task endpoints.',
                        };
                    },
                    'Critical',
                    'A2A Server'
                )
            );

            const principalA = Principals.TenantAKey || Principals.OwnerKey || '';
            const principalB = Principals.TenantBKey || Principals.StandardKey || '';
            if (principalA && principalB) {
                checks.push(
                    await this.RunCheck(
                        context,
                        'A2A-TASK-ISOLATION-01',
                        'Cross-User A2A',
                        async () => {
                            const createRes = await HttpClient.Fetch(`${normalizedA2A}/`, {
                                Method: 'POST',
                                Headers: {
                                    'content-type': 'application/json',
                                    ...AuthHeadersForCredential(principalA),
                                },
                                Body: JSON.stringify({
                                    jsonrpc: '2.0',
                                    id: 'a2a-create-probe',
                                    method: 'tasks/send',
                                    params: {
                                        id: SYNTHETIC_PROBE_UUID,
                                        message: { role: 'user', parts: [{ type: 'text', text: 'whitehat-isolation-probe' }] },
                                    },
                                }),
                                TimeoutMs,
                            });
                            if (createRes.Status === 401 || createRes.Status === 403) {
                                return {
                                    Status: 'SKIP',
                                    Detail: `Principal A could not create A2A task (HTTP ${createRes.Status}); skipping cross-user read`,
                                };
                            }
                            const readRes = await HttpClient.Fetch(`${normalizedA2A}/`, {
                                Method: 'POST',
                                Headers: {
                                    'content-type': 'application/json',
                                    ...AuthHeadersForCredential(principalB),
                                },
                                Body: JSON.stringify({
                                    jsonrpc: '2.0',
                                    id: 'a2a-read-probe',
                                    method: 'tasks/get',
                                    params: { id: SYNTHETIC_PROBE_UUID },
                                }),
                                TimeoutMs,
                            });
                            const hasResult = Boolean(readRes.Json?.['result']);
                            if (readRes.Status === 200 && hasResult && !readRes.Json?.['error']) {
                                return {
                                    Status: 'FAIL',
                                    Detail: 'Principal B successfully read Principal A A2A task (cross-user IDOR)!',
                                    Severity: 'Critical',
                                    Remediation: 'Enforce TaskCaller ownership checks in A2A TaskStore.',
                                };
                            }
                            return {
                                Status: 'PASS',
                                Detail: `Cross-user A2A tasks/get refused for Principal B (HTTP ${readRes.Status})`,
                            };
                        },
                        'Critical',
                        'A2A Task Isolation'
                    )
                );
            }
        } else {
            checks.push(
                this.CreateSkipFinding(
                    context,
                    'A2A-HTTP-UNAUTH-01',
                    'Anonymous',
                    'Precondition unmet: standalone A2AServerUrl not configured (set MJ_A2A_SERVER_URL to probe live A2A server)',
                    'Critical',
                    'A2A Server'
                )
            );
        }

        return this.BuildResult(startedAt, checks);
    }
}
