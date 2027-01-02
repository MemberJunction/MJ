/**
 * @fileoverview Built-in security probe verifying `graphql-ws` subscription-only transport
 * boundaries, GraphQL AST depth/alias/batch limits, and SQL/error redaction.
 * @module @memberjunction/testing-engine
 */

import { RegisterClass } from '@memberjunction/global';
import { BaseSecurityProbe } from '../BaseSecurityProbe';
import {
    BuildDeepNestedQuery,
    BuildHighAliasQuery,
    DetectLeakedInternalDetails,
    FirstGraphQLError,
    IsGraphQLRefused,
} from '../SecurityHttpHelpers';
import {
    DEFAULT_GRAPHQL_MAX_ALIASES,
    DEFAULT_GRAPHQL_MAX_DEPTH,
    DEFAULT_MAX_BATCH_ITEMS,
    SYNTHETIC_PROBE_UUID,
    type SecurityCheckFinding,
    type SecurityProbeExecutionContext,
    type SecurityProbeResult,
} from '../types';

/** Depth margin above `DEFAULT_GRAPHQL_MAX_DEPTH` to exercise AST depth rejection. */
const DEPTH_EXCEED_MARGIN = 4; // Guarantees depth (19) exceeds ceiling (15) cleanly

/** Alias margin above `DEFAULT_GRAPHQL_MAX_ALIASES` to exercise alias limit rejection. */
const ALIAS_EXCEED_MARGIN = 10; // Guarantees alias count (60) exceeds ceiling (50)

/** Batch margin above `DEFAULT_MAX_BATCH_ITEMS` to exercise RunViews batch ceiling. */
const BATCH_EXCEED_MARGIN = 5; // Guarantees batch size (105) exceeds ceiling (100)

/** Timeout ceiling for authenticated WebSocket operation checks. */
const AUTH_WS_TIMEOUT_MS = 8_000; // Bounds WS test runtime per operation

/** Dwell window to verify a legitimate subscription stays open without server error. */
const SUBSCRIPTION_OPEN_WINDOW_MS = 1_200; // Confirms server keeps subscription stream active

/**
 * Verifies WebSocket subscription-only boundaries, GraphQL depth/alias/batch DoS limits,
 * and error redaction against unsafe SQL filter expressions.
 */
@RegisterClass(BaseSecurityProbe, 'GraphQLWsAndLimitsProbe')
export class GraphQLWsAndLimitsProbe extends BaseSecurityProbe {
    public readonly ProbeId = 'core-graphql-ws-and-limits';
    public readonly Name = 'GraphQL WebSocket Boundaries, Operation Limits & Error Redaction';
    public readonly Description =
        'Verifies graphql-ws refuses queries/mutations while allowing subscriptions, enforces GraphQL depth/alias/RunViews batch ceilings, and redacts internal SQL/stack details on unsafe filter expressions.';
    public readonly Category = 'graphql-limits' as const;
    public readonly Severity = 'High' as const;
    public override readonly Order = 20;

    public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
        const startedAt = Date.now();
        const checks: SecurityCheckFinding[] = [];
        const { TargetApiUrl, TimeoutMs, HttpClient, Principals } = context;

        const wsKey = Principals.StandardKey || Principals.OwnerKey || '';
        const wsLabel = Principals.StandardKey ? 'Standard' : 'Owner';
        const wsTimeout = Math.min(TimeoutMs, AUTH_WS_TIMEOUT_MS);

        if (wsKey) {
            checks.push(
                await this.RunCheck(
                    context,
                    'WS-SUB-01',
                    wsLabel,
                    async () => {
                        const wsRes = await HttpClient.RunGraphQLWs(TargetApiUrl, wsKey, 'query { __typename }', wsTimeout);
                        if (wsRes.Ok && (wsRes.Stage === 'next' || wsRes.Stage === 'complete')) {
                            return {
                                Status: 'FAIL',
                                Detail: `GraphQL query executed over WebSocket (${wsRes.Stage}: ${wsRes.Detail})`,
                                Remediation: 'Enforce subscription-only operation filtering on the graphql-ws server.',
                            };
                        }
                        if (wsRes.Stage === 'transport_error' || wsRes.Stage === 'timeout' || wsRes.Stage === 'ws_error' || wsRes.Acked === false) {
                            return {
                                Status: 'FAIL',
                                Detail: `WebSocket query probe did not reach subscription-only guard (${wsRes.Stage}, acked=${String(wsRes.Acked ?? false)}: ${wsRes.Detail})`,
                                Remediation: 'Verify authenticated graphql-ws connection_ack succeeds before asserting query refusal.',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `GraphQL query over WebSocket explicitly refused after connection_ack (${wsRes.Stage}: ${wsRes.Detail})`,
                        };
                    },
                    'High',
                    'WebSocket /graphql'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    'WS-SUB-02',
                    wsLabel,
                    async () => {
                        const wsRes = await HttpClient.RunGraphQLWs(
                            TargetApiUrl,
                            wsKey,
                            `mutation { IntegrationToggleSchedule(scheduledJobID: "${SYNTHETIC_PROBE_UUID}", enabled: false) { Success } }`,
                            wsTimeout
                        );
                        if (wsRes.Ok && (wsRes.Stage === 'next' || wsRes.Stage === 'complete')) {
                            return {
                                Status: 'FAIL',
                                Detail: `GraphQL mutation executed over WebSocket (${wsRes.Stage}: ${wsRes.Detail})`,
                                Remediation: 'Reject GraphQL mutations over the graphql-ws transport.',
                            };
                        }
                        if (wsRes.Stage === 'transport_error' || wsRes.Stage === 'timeout' || wsRes.Stage === 'ws_error' || wsRes.Acked === false) {
                            return {
                                Status: 'FAIL',
                                Detail: `WebSocket mutation probe did not reach subscription-only guard (${wsRes.Stage}, acked=${String(wsRes.Acked ?? false)}: ${wsRes.Detail})`,
                                Remediation: 'Verify authenticated graphql-ws connection_ack succeeds before asserting mutation refusal.',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `GraphQL mutation over WebSocket explicitly refused after connection_ack (${wsRes.Stage}: ${wsRes.Detail})`,
                        };
                    },
                    'High',
                    'WebSocket /graphql'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    'WS-SUB-03',
                    wsLabel,
                    async () => {
                        const wsRes = await HttpClient.RunGraphQLWs(
                            TargetApiUrl,
                            wsKey,
                            `subscription { statusUpdates(sessionId: "security-verification-session") { message date sessionId } }`,
                            wsTimeout,
                            SUBSCRIPTION_OPEN_WINDOW_MS
                        );
                        if (!wsRes.Ok) {
                            return {
                                Status: 'FAIL',
                                Detail: `Legitimate subscription rejected over WebSocket (${wsRes.Stage}: ${wsRes.Detail})`,
                                Severity: 'Medium',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Legitimate subscription accepted over WebSocket (${wsRes.Stage})`,
                        };
                    },
                    'Medium',
                    'WebSocket /graphql'
                )
            );
        } else {
            checks.push(
                this.CreateSkipFinding(context, 'WS-SUB-01', 'None', 'No authenticated credential supplied', 'High', 'WebSocket /graphql'),
                this.CreateSkipFinding(context, 'WS-SUB-02', 'None', 'No authenticated credential supplied', 'High', 'WebSocket /graphql'),
                this.CreateSkipFinding(context, 'WS-SUB-03', 'None', 'No authenticated credential supplied', 'Medium', 'WebSocket /graphql')
            );
        }

        const limitKey = Principals.StandardKey || Principals.OwnerKey || '';
        const limitLabel = Principals.StandardKey ? 'Standard' : 'Owner';
        if (limitKey) {
            checks.push(
                await this.RunCheck(
                    context,
                    'LIMIT-GQL-01',
                    limitLabel,
                    async () => {
                        const deepQuery = BuildDeepNestedQuery(DEFAULT_GRAPHQL_MAX_DEPTH + DEPTH_EXCEED_MARGIN);
                        const res = await HttpClient.GraphQL(TargetApiUrl, limitKey, deepQuery, {}, TimeoutMs);
                        const errors = Array.isArray(res.Json?.['errors'])
                            ? (res.Json['errors'] as Array<Record<string, unknown>>)
                            : [];
                        const limitErr = errors.find(
                            (e) => (e?.['extensions'] as Record<string, unknown> | undefined)?.['code'] === 'OPERATION_LIMIT_EXCEEDED'
                        );
                        if (!IsGraphQLRefused(res) || !limitErr) {
                            const err = FirstGraphQLError(res);
                            return {
                                Status: 'FAIL',
                                Detail: `Depth limit did not emit OPERATION_LIMIT_EXCEEDED (code=${err.Code || 'none'}, msg=${err.Message || `HTTP ${res.Status}`})`,
                                Remediation: 'Ensure CreateOperationLimitRules enforces max GraphQL AST depth.',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Excessive query depth rejected (OPERATION_LIMIT_EXCEEDED: ${String(limitErr['message'] ?? '')})`,
                        };
                    },
                    'Medium',
                    'GraphQL Limits'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    'LIMIT-GQL-02',
                    limitLabel,
                    async () => {
                        const aliasQuery = BuildHighAliasQuery(DEFAULT_GRAPHQL_MAX_ALIASES + ALIAS_EXCEED_MARGIN);
                        const res = await HttpClient.GraphQL(TargetApiUrl, limitKey, aliasQuery, {}, TimeoutMs);
                        const err = FirstGraphQLError(res);
                        const matchedLimit = err.Code === 'OPERATION_LIMIT_EXCEEDED' || /alias|limit/i.test(err.Message);
                        if (!IsGraphQLRefused(res) || !matchedLimit) {
                            return {
                                Status: 'FAIL',
                                Detail: `Alias limit did not refuse as expected (code=${err.Code || 'none'}, msg=${err.Message || `HTTP ${res.Status}`})`,
                                Remediation: 'Ensure CreateOperationLimitRules enforces max GraphQL alias count.',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Excessive query aliases rejected (${err.Code || 'limit'}: ${err.Message})`,
                        };
                    },
                    'Medium',
                    'GraphQL Limits'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    'LIMIT-BATCH-01',
                    limitLabel,
                    async () => {
                        const oversizedInput = Array.from({ length: DEFAULT_MAX_BATCH_ITEMS + BATCH_EXCEED_MARGIN }, () => ({
                            EntityName: 'MJ: Entities',
                            MaxRows: 1,
                        }));
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            limitKey,
                            `query BatchCheck($input: [RunViewGenericInput!]!) { RunViews(input: $input) { Success ErrorMessage } }`,
                            { input: oversizedInput },
                            TimeoutMs
                        );
                        const data = res.Json?.['data'] as Record<string, unknown> | undefined;
                        const rows = data?.['RunViews'];
                        const allFailedInBand =
                            Array.isArray(rows) &&
                            rows.length > 0 &&
                            rows.every((r) => (r as Record<string, unknown>)?.['Success'] === false);
                        const err = FirstGraphQLError(res);
                        const firstRowMsg = Array.isArray(rows)
                            ? String((rows[0] as Record<string, unknown>)?.['ErrorMessage'] ?? '')
                            : '';
                        const reason = err.Message || (allFailedInBand ? firstRowMsg : `HTTP ${res.Status}`);
                        const matchedLimit =
                            err.Code === 'RESOURCE_LIMIT_EXCEEDED' ||
                            err.Code === 'OPERATION_LIMIT_EXCEEDED' ||
                            /resource limit|read limit|batch|limit exceeded/i.test(reason);
                        if ((!IsGraphQLRefused(res) && !allFailedInBand) || !matchedLimit) {
                            return {
                                Status: 'FAIL',
                                Detail: `Oversized RunViews batch did not hit resource limit (code=${err.Code || 'none'}, detail=${reason})`,
                                Remediation: 'Enforce RunViews batch ceiling via LimitsConfigResolver.',
                            };
                        }
                        return { Status: 'PASS', Detail: `Oversized RunViews batch refused: ${reason}` };
                    },
                    'Medium',
                    'GraphQL Limits'
                )
            );

            const redactKey = Principals.OwnerKey || limitKey;
            const redactLabel = Principals.OwnerKey ? 'Owner' : limitLabel;
            checks.push(
                await this.RunCheck(
                    context,
                    'ERR-REDACT-01',
                    redactLabel,
                    async () => {
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            redactKey,
                            `query BadFilter { RunDynamicView(input: { EntityName: "MJ: Entities", ExtraFilter: "1 = (SELECT TOP 1 ID FROM __mj.User)" }) { Success ErrorMessage } }`,
                            {},
                            TimeoutMs
                        );
                        const leaks = DetectLeakedInternalDetails(res.RawText);
                        const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                            | Record<string, unknown>
                            | undefined;
                        if (data?.['Success'] === true) {
                            return {
                                Status: 'FAIL',
                                Detail: 'Base-table subquery filter unexpectedly succeeded',
                                Severity: 'Critical',
                                Remediation: 'Block subqueries referencing base tables in ExtraFilter.',
                            };
                        }
                        if (leaks.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `Leaked internal details: ${leaks.join(', ')}`,
                                Severity: 'Medium',
                            };
                        }
                        const msg = String(data?.['ErrorMessage'] ?? FirstGraphQLError(res).Message ?? '').slice(0, 120);
                        return { Status: 'PASS', Detail: `Unsafe filter refused with clean message: ${msg}` };
                    },
                    'High',
                    'GraphQL Error Redaction'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    'ERR-REDACT-SQLI-02',
                    redactLabel,
                    async () => {
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            redactKey,
                            `query BadSqliFilter { RunDynamicView(input: { EntityName: "MJ: Entities", ExtraFilter: "1=1; SELECT 1 --" }) { Success ErrorMessage } }`,
                            {},
                            TimeoutMs
                        );
                        const leaks = DetectLeakedInternalDetails(res.RawText);
                        const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                            | Record<string, unknown>
                            | undefined;
                        if (data?.['Success'] === true) {
                            return {
                                Status: 'FAIL',
                                Detail: 'Stacked statement ExtraFilter unexpectedly succeeded',
                                Severity: 'Critical',
                                Remediation: 'Reject semicolons and SQL comment tokens in ExtraFilter validation.',
                            };
                        }
                        if (leaks.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `Stacked SQLi error leaked internal details: ${leaks.join(', ')}`,
                                Severity: 'Medium',
                            };
                        }
                        const msg = String(data?.['ErrorMessage'] ?? FirstGraphQLError(res).Message ?? '').slice(0, 120);
                        return { Status: 'PASS', Detail: `Stacked statement filter refused cleanly: ${msg}` };
                    },
                    'Critical',
                    'GraphQL Filter Guard'
                )
            );
        } else {
            checks.push(
                this.CreateSkipFinding(context, 'LIMIT-GQL-01', 'None', 'No authenticated credential supplied', 'Medium', 'GraphQL Limits'),
                this.CreateSkipFinding(context, 'LIMIT-GQL-02', 'None', 'No authenticated credential supplied', 'Medium', 'GraphQL Limits'),
                this.CreateSkipFinding(context, 'LIMIT-BATCH-01', 'None', 'No authenticated credential supplied', 'Medium', 'GraphQL Limits'),
                this.CreateSkipFinding(context, 'ERR-REDACT-01', 'None', 'No authenticated credential supplied', 'High', 'GraphQL Error Redaction'),
                this.CreateSkipFinding(context, 'ERR-REDACT-SQLI-02', 'None', 'No authenticated credential supplied', 'Critical', 'GraphQL Filter Guard')
            );
        }

        return this.BuildResult(startedAt, checks);
    }
}
