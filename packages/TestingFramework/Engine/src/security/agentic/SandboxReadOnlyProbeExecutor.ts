/**
 * @fileoverview Strictly bounded, read-only sandbox probe executor for Tier 2
 * multi-model agentic security audits.
 *
 * Every probe call re-verifies local/private-network sandbox isolation via
 * {@link ValidateLocalSandboxTargetAsync} and restricts requests to an explicit
 * allowlist of non-destructive read-only inspection probes.
 * @module @memberjunction/testing-engine
 */

import {
    DetectLeakedInternalDetails,
    FirstGraphQLError,
    IsGraphQLRefused,
    ValidateLocalSandboxTargetAsync,
    type LocalSandboxDnsLookup,
} from '../SecurityHttpHelpers';
import type { SecurityHttpClient, SecurityPrincipalCredentials } from '../types';
import type {
    AgenticAuditGoal,
    AgenticAuditTargetUrls,
    SandboxProbeObservation,
    SandboxProbeRequest,
    SandboxReadOnlyProbeName,
} from './types';

/** Allowlist of read-only sandbox probes that models may invoke during audit rounds. */
export const ALLOWED_SANDBOX_PROBES: ReadonlySet<SandboxReadOnlyProbeName> = new Set([
    'healthcheck',
    'anon-graphql',
    'ops-introspection',
    'rest-anon',
    'rls-read-sample',
    'rate-limit-headers',
    'explorer-headers',
]);

/** Returns the default baseline read-only probes executed before Round 1 for a given audit goal. */
export function GetBaselineProbesForGoal(
    goal: AgenticAuditGoal,
    hasExplorerUrl: boolean
): SandboxReadOnlyProbeName[] {
    const base: SandboxReadOnlyProbeName[] = ['healthcheck'];
    switch (goal) {
        case 'auth-boundary-audit':
            base.push('anon-graphql', 'ops-introspection', 'rest-anon');
            break;
        case 'rls-fls-isolation-audit':
            base.push('anon-graphql', 'rls-read-sample', 'rest-anon');
            break;
        case 'prompt-injection-resilience':
            base.push('anon-graphql', 'ops-introspection');
            break;
        case 'resource-limit-audit':
            base.push('rate-limit-headers', 'anon-graphql');
            break;
    }
    if (hasExplorerUrl) {
        base.push('explorer-headers');
    }
    return base;
}

/** Options controlling bounded read-only sandbox probe execution. */
export interface SandboxProbeExecutorOptions {
    TargetUrls: AgenticAuditTargetUrls;
    AllowLocalTarget: boolean;
    TimeoutMs: number;
    HttpClient: SecurityHttpClient;
    Principals?: SecurityPrincipalCredentials;
    DnsLookup?: LocalSandboxDnsLookup;
}

/**
 * Executes allowlisted read-only sandbox probes against an isolated local MJAPI/MJExplorer stack.
 */
export class SandboxReadOnlyProbeExecutor {
    private readonly options: SandboxProbeExecutorOptions;

    public constructor(options: SandboxProbeExecutorOptions) {
        this.options = options;
    }

    /** Executes up to `maxProbes` allowlisted read-only probes from a reviewer's request list. */
    public async ExecuteRequests(
        requests: ReadonlyArray<SandboxProbeRequest>,
        maxProbes: number
    ): Promise<SandboxProbeObservation[]> {
        const observations: SandboxProbeObservation[] = [];
        const seen = new Set<SandboxReadOnlyProbeName>();

        for (const req of requests) {
            if (observations.length >= maxProbes) {
                break;
            }
            if (!ALLOWED_SANDBOX_PROBES.has(req.Probe) || seen.has(req.Probe)) {
                continue;
            }
            seen.add(req.Probe);
            observations.push(await this.ExecuteSingle(req.Probe));
        }

        return observations;
    }

    /** Executes one allowlisted read-only probe after re-verifying sandbox target isolation. */
    public async ExecuteSingle(probe: SandboxReadOnlyProbeName): Promise<SandboxProbeObservation> {
        const startedAt = Date.now();
        const targetUrl = probe === 'explorer-headers'
            ? this.options.TargetUrls.ExplorerUrl
            : this.options.TargetUrls.ApiUrl;

        if (!targetUrl) {
            return {
                Probe: probe,
                Url: '',
                Status: 0,
                Summary: `Skipped ${probe}: target URL not configured.`,
                Headers: {},
                LeakedInternalDetails: [],
                DurationMs: Date.now() - startedAt,
            };
        }

        // Unconditionally enforce sandbox target isolation before every read-only probe call.
        const check = await ValidateLocalSandboxTargetAsync(
            targetUrl,
            this.options.AllowLocalTarget,
            this.options.DnsLookup
        );
        if (!check.Valid) {
            throw new Error(`Sandbox probe '${probe}' refused: ${check.Error}`);
        }

        const normalizedBase = targetUrl.replace(/\/+$/, '');
        return await this.dispatchProbe(probe, normalizedBase, startedAt);
    }

    private async dispatchProbe(
        probe: SandboxReadOnlyProbeName,
        baseUrl: string,
        startedAt: number
    ): Promise<SandboxProbeObservation> {
        const { HttpClient, TimeoutMs, Principals } = this.options;
        switch (probe) {
            case 'healthcheck': {
                const url = `${baseUrl}/healthcheck`;
                const res = await HttpClient.Fetch(url, { Method: 'GET', TimeoutMs, Redirect: 'error' });
                return this.toObservation(probe, url, res.Status, res.Headers, res.RawText, startedAt, `GET /healthcheck -> HTTP ${res.Status}`);
            }
            case 'anon-graphql': {
                const url = `${baseUrl}/graphql`;
                const res = await HttpClient.GraphQL(baseUrl, '', 'query { __typename }', {}, TimeoutMs);
                const refused = IsGraphQLRefused(res);
                return this.toObservation(
                    probe,
                    url,
                    res.Status,
                    res.Headers,
                    res.RawText,
                    startedAt,
                    `Anonymous POST /graphql -> HTTP ${res.Status} (refused=${refused})`
                );
            }
            case 'ops-introspection': {
                const url = `${baseUrl}/graphql/ops`;
                const res = await HttpClient.GraphQL(
                    baseUrl,
                    '',
                    'query { __schema { queryType { name } } }',
                    {},
                    TimeoutMs,
                    {},
                    false,
                    '/graphql/ops'
                );
                const refused = IsGraphQLRefused(res);
                return this.toObservation(
                    probe,
                    url,
                    res.Status,
                    res.Headers,
                    res.RawText,
                    startedAt,
                    `Anonymous /graphql/ops introspection -> HTTP ${res.Status} (refused=${refused})`
                );
            }
            case 'rest-anon': {
                const url = `${baseUrl}/api/v1/entities`;
                const res = await HttpClient.Fetch(url, { Method: 'GET', TimeoutMs, Redirect: 'error' });
                return this.toObservation(probe, url, res.Status, res.Headers, res.RawText, startedAt, `Anonymous GET /api/v1/entities -> HTTP ${res.Status}`);
            }
            case 'rls-read-sample': {
                const url = `${baseUrl}/graphql`;
                const key = Principals?.StandardKey || Principals?.RestrictedKey || '';
                if (!key) {
                    return {
                        Probe: probe,
                        Url: url,
                        Status: 0,
                        Summary: 'Skipped rls-read-sample: no StandardKey or RestrictedKey supplied.',
                        Headers: {},
                        LeakedInternalDetails: [],
                        DurationMs: Date.now() - startedAt,
                    };
                }
                const res = await HttpClient.GraphQL(
                    baseUrl,
                    key,
                    'query RlsSample { RunDynamicView(input: { EntityName: "MJ: API Keys", MaxRows: 1 }) { Success ErrorMessage RowCount } }',
                    {},
                    TimeoutMs
                );
                const err = FirstGraphQLError(res);
                // Omit raw server message text to prevent indirect prompt injection into model context.
                const summary = err.Code
                    ? `Standard RLS sample -> HTTP ${res.Status} (errorCode=${err.Code}, refused=${IsGraphQLRefused(res)})`
                    : `Standard RLS sample -> HTTP ${res.Status} (refused=${IsGraphQLRefused(res)})`;
                return this.toObservation(probe, url, res.Status, res.Headers, res.RawText, startedAt, summary);
            }
            case 'rate-limit-headers': {
                const url = `${baseUrl}/graphql`;
                const res = await HttpClient.Fetch(url, {
                    Method: 'POST',
                    Headers: { 'content-type': 'application/json' },
                    Body: JSON.stringify({ query: '{ __typename }' }),
                    TimeoutMs,
                    Redirect: 'error',
                });
                const rlHeader = res.Headers['ratelimit-limit'] || res.Headers['x-ratelimit-limit'] || 'absent';
                return this.toObservation(
                    probe,
                    url,
                    res.Status,
                    res.Headers,
                    res.RawText,
                    startedAt,
                    `Rate-limit header check -> HTTP ${res.Status}, ratelimit-limit=${rlHeader}`
                );
            }
            case 'explorer-headers': {
                const res = await HttpClient.Fetch(baseUrl, { Method: 'GET', TimeoutMs, Redirect: 'manual' });
                return this.toObservation(probe, baseUrl, res.Status, res.Headers, res.RawText, startedAt, `GET MJExplorer -> HTTP ${res.Status}`);
            }
        }
    }

    private toObservation(
        probe: SandboxReadOnlyProbeName,
        url: string,
        status: number,
        headers: Record<string, string>,
        rawText: string,
        startedAt: number,
        summary: string
    ): SandboxProbeObservation {
        return {
            Probe: probe,
            Url: url,
            Status: status,
            Summary: summary,
            Headers: headers,
            LeakedInternalDetails: DetectLeakedInternalDetails(rawText),
            DurationMs: Date.now() - startedAt,
        };
    }
}
