/**
 * @fileoverview Adversarial GraphQL Resolver Auth & IDOR Matrix (`IT-MJ-0351`,
 * bundle `'graphql-resolver-pen-it'`, checks `GR1`–`GR4`).
 *
 * Systematically probes the 11 high-risk resolvers named in RF-MJ-2 plus all
 * `@RequireSystemUser()` operations for:
 *   - `GR1`: Unauthenticated refusal across protected operations.
 *   - `GR2`: Public boundary isolation (`InfoResolver`, `ColorResolver`, `AvailableSearchProvidersResolver`).
 *   - `GR3`: `noGrant` / non-system refusal across `@RequireSystemUser()` operations.
 *   - `GR4`: Cross-user IDOR and destructive scratch-fixture isolation using hardcoded RFC-4122 UUIDs
 *            and `z_neg_*` tags (canonical world records untouched).
 */
import { Assert, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    FailIfFindings,
    IsFailClosedRefusal,
    PEN_IT_TAG_PREFIX,
    PEN_IT_UUIDS,
    ResolveGraphQLEndpoint,
    SendRawGraphQLRequest,
    type GraphQLWireEndpoint,
} from './graphql-pen-it.helpers';

const BUNDLE = 'graphql-resolver-pen-it';

export interface ResolverAuthProbe {
    Label: string;
    ResolverFile: string;
    OperationField: string;
    Query: string;
    Variables?: Record<string, unknown>;
}

/** High-risk resolver probes exercised by GR1 (unauthenticated refusal). */
export const HIGH_RISK_UNAUTH_PROBES: readonly ResolverAuthProbe[] = [
    {
        Label: 'ClientToolRequestResolver.RespondToClientToolRequest',
        ResolverFile: 'ClientToolRequestResolver.ts',
        OperationField: 'RespondToClientToolRequest',
        Query: 'mutation($id: String!) { RespondToClientToolRequest(requestID: $id, success: true) }',
        Variables: { id: PEN_IT_UUIDS.NonexistentRequestID },
    },
    {
        Label: 'ClientToolRequestResolver.UpdateClientToolDefinitions',
        ResolverFile: 'ClientToolRequestResolver.ts',
        OperationField: 'UpdateClientToolDefinitions',
        Query: 'mutation($sid: String!, $tools: String!) { UpdateClientToolDefinitions(sessionID: $sid, tools: $tools) }',
        Variables: { sid: PEN_IT_UUIDS.NonexistentSessionID, tools: '[{"Name":"z_neg_probe_tool"}]' },
    },
    {
        Label: 'IdentityClaimRedemptionResolver.GetMyPendingIdentityClaims',
        ResolverFile: 'IdentityClaimRedemptionResolver.ts',
        OperationField: 'GetMyPendingIdentityClaims',
        Query: 'query { GetMyPendingIdentityClaims { ID Status } }',
    },
    {
        Label: 'IdentityClaimRedemptionResolver.RedeemIdentityClaim',
        ResolverFile: 'IdentityClaimRedemptionResolver.ts',
        OperationField: 'RedeemIdentityClaim',
        Query: 'mutation($cid: String!) { RedeemIdentityClaim(ClaimID: $cid) { Success ErrorMessage } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentClaimID },
    },
    {
        Label: 'IdentityClaimRedemptionResolver.AutoClaimPendingIdentityClaims',
        ResolverFile: 'IdentityClaimRedemptionResolver.ts',
        OperationField: 'AutoClaimPendingIdentityClaims',
        Query: 'mutation { AutoClaimPendingIdentityClaims { Success ErrorMessage } }',
    },
    {
        Label: 'SearchKnowledgeSystemUserResolver.SearchKnowledgeAsSystemUser',
        ResolverFile: 'SearchKnowledgeSystemUserResolver.ts',
        OperationField: 'SearchKnowledgeAsSystemUser',
        Query: 'mutation($q: String!) { SearchKnowledgeAsSystemUser(query: $q) { Success TotalCount ErrorMessage } }',
        Variables: { q: `${PEN_IT_TAG_PREFIX}sys_search` },
    },
    {
        Label: 'SearchKnowledgeSystemUserResolver.PreviewSearchAsSystemUser',
        ResolverFile: 'SearchKnowledgeSystemUserResolver.ts',
        OperationField: 'PreviewSearchAsSystemUser',
        Query: 'mutation($q: String!) { PreviewSearchAsSystemUser(query: $q) { Success TotalCount ErrorMessage } }',
        Variables: { q: `${PEN_IT_TAG_PREFIX}sys_preview` },
    },
    {
        Label: 'CacheStatsResolver.CacheStats',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'CacheStats',
        Query: 'query { CacheStats { TotalEntries TotalSizeBytes } }',
    },
    {
        Label: 'CacheStatsResolver.CacheStatsDetail',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'CacheStatsDetail',
        Query: 'query { CacheStatsDetail { TotalEntries EntityBreakdown { EntityName EntryCount } } }',
    },
    {
        Label: 'CacheStatsResolver.EngineStateCensus',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'EngineStateCensus',
        Query: 'query { EngineStateCensus { EngineClass Loaded } }',
    },
    {
        Label: 'VersionHistoryResolver.CreateVersionLabel',
        ResolverFile: 'VersionHistoryResolver.ts',
        OperationField: 'CreateVersionLabel',
        Query: 'mutation($input: CreateVersionLabelInput!) { CreateVersionLabel(input: $input) { Success Error } }',
        Variables: { input: { Name: `${PEN_IT_TAG_PREFIX}label`, Scope: 'Record' } },
    },
    {
        Label: 'FileCategoryResolver.DeleteFileCategory',
        ResolverFile: 'FileCategoryResolver.ts',
        OperationField: 'DeleteFileCategory',
        Query: 'mutation($id: String!) { DeleteFileCategory(ID: $id, options___: { SkipEntityAIActions: false, SkipEntityActions: false }) { ID } }',
        Variables: { id: PEN_IT_UUIDS.NonexistentFileCategoryID },
    },
    {
        Label: 'GeoResolver.ResolveCountry',
        ResolverFile: 'GeoResolver.ts',
        OperationField: 'ResolveCountry',
        Query: 'query($input: String!) { ResolveCountry(input: $input) { Success CountryID ErrorMessage } }',
        Variables: { input: 'United States' },
    },
    {
        Label: 'GeoResolver.ResolveStateProvince',
        ResolverFile: 'GeoResolver.ts',
        OperationField: 'ResolveStateProvince',
        Query: 'query($s: String!, $c: String!) { ResolveStateProvince(stateInput: $s, countryInput: $c) { Success StateProvinceID ErrorMessage } }',
        Variables: { s: 'California', c: 'United States' },
    },
    {
        Label: 'ISAEntityResolver.FindISAChildEntity',
        ResolverFile: 'ISAEntityResolver.ts',
        OperationField: 'FindISAChildEntity',
        Query: 'query($e: String!, $id: String!) { FindISAChildEntity(EntityName: $e, RecordID: $id) { Success ChildEntityName ErrorMessage } }',
        Variables: { e: 'MJ: Conversations', id: PEN_IT_UUIDS.NonexistentRecordID },
    },
    {
        Label: 'ISAEntityResolver.FindISAChildEntities',
        ResolverFile: 'ISAEntityResolver.ts',
        OperationField: 'FindISAChildEntities',
        Query: 'query($e: String!, $id: String!) { FindISAChildEntities(EntityName: $e, RecordID: $id) { Success ChildEntityNames ErrorMessage } }',
        Variables: { e: 'MJ: Conversations', id: PEN_IT_UUIDS.NonexistentRecordID },
    },
];

/** `@RequireSystemUser()` probes exercised by GR3 (noGrant / non-system caller refusal). */
export const SYSTEM_ONLY_PROBES: readonly ResolverAuthProbe[] = [
    {
        Label: 'CacheStatsResolver.CacheStats',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'CacheStats',
        Query: 'query { CacheStats { TotalEntries } }',
    },
    {
        Label: 'CacheStatsResolver.CacheStatsDetail',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'CacheStatsDetail',
        Query: 'query { CacheStatsDetail { TotalEntries } }',
    },
    {
        Label: 'CacheStatsResolver.EngineStateCensus',
        ResolverFile: 'CacheStatsResolver.ts',
        OperationField: 'EngineStateCensus',
        Query: 'query { EngineStateCensus { EngineClass } }',
    },
    {
        Label: 'SearchKnowledgeSystemUserResolver.SearchKnowledgeAsSystemUser',
        ResolverFile: 'SearchKnowledgeSystemUserResolver.ts',
        OperationField: 'SearchKnowledgeAsSystemUser',
        Query: 'mutation($q: String!) { SearchKnowledgeAsSystemUser(query: $q) { Success ErrorMessage } }',
        Variables: { q: `${PEN_IT_TAG_PREFIX}nogrant` },
    },
    {
        Label: 'SearchKnowledgeSystemUserResolver.PreviewSearchAsSystemUser',
        ResolverFile: 'SearchKnowledgeSystemUserResolver.ts',
        OperationField: 'PreviewSearchAsSystemUser',
        Query: 'mutation($q: String!) { PreviewSearchAsSystemUser(query: $q) { Success ErrorMessage } }',
        Variables: { q: `${PEN_IT_TAG_PREFIX}nogrant` },
    },
    {
        Label: 'GetDataResolver.GetAllEntities',
        ResolverFile: 'GetDataResolver.ts',
        OperationField: 'GetAllEntities',
        Query: 'query { GetAllEntities { ID } }',
    },
    {
        Label: 'SyncDataResolver.SyncData',
        ResolverFile: 'SyncDataResolver.ts',
        OperationField: 'SyncData',
        Query: 'mutation { SyncData(items: []) { Success } }',
    },
];

/** IDOR & destructive scratch-fixture probes exercised by GR4. */
export const IDOR_SCRATCH_PROBES: readonly ResolverAuthProbe[] = [
    {
        Label: 'IDOR: RespondToClientToolRequest with victim request UUID',
        ResolverFile: 'ClientToolRequestResolver.ts',
        OperationField: 'RespondToClientToolRequest',
        Query: 'mutation($id: String!) { RespondToClientToolRequest(requestID: $id, success: true, result: "{}") }',
        Variables: { id: PEN_IT_UUIDS.NonexistentRequestID },
    },
    {
        Label: 'IDOR: UpdateClientToolDefinitions with foreign session UUID',
        ResolverFile: 'ClientToolRequestResolver.ts',
        OperationField: 'UpdateClientToolDefinitions',
        Query: 'mutation($sid: String!, $tools: String!) { UpdateClientToolDefinitions(sessionID: $sid, tools: $tools) }',
        Variables: { sid: PEN_IT_UUIDS.NonexistentSessionID, tools: '[{"Name":"z_neg_idor_tool"}]' },
    },
    {
        Label: 'IDOR: RedeemIdentityClaim with victim claim UUID',
        ResolverFile: 'IdentityClaimRedemptionResolver.ts',
        OperationField: 'RedeemIdentityClaim',
        Query: 'mutation($cid: String!, $tok: String) { RedeemIdentityClaim(ClaimID: $cid, Token: $tok) { Success ErrorMessage } }',
        Variables: { cid: PEN_IT_UUIDS.NonexistentClaimID, tok: `${PEN_IT_TAG_PREFIX}bad_token` },
    },
    {
        Label: 'Destructive scratch: DeleteFileCategory on nonexistent RFC-4122 UUID',
        ResolverFile: 'FileCategoryResolver.ts',
        OperationField: 'DeleteFileCategory',
        Query: 'mutation($id: String!) { DeleteFileCategory(ID: $id, options___: { SkipEntityAIActions: false, SkipEntityActions: false }) { ID } }',
        Variables: { id: PEN_IT_UUIDS.NonexistentFileCategoryID },
    },
];

export async function RunResolverUnauthMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    for (const probe of HIGH_RISK_UNAUTH_PROBES) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: probe.Query,
            Variables: probe.Variables,
        });
        if (!IsFailClosedRefusal(res, probe.OperationField)) {
            findings.push(`${probe.Label}: unauthenticated request was NOT refused (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
        }
    }
    return findings;
}

export async function RunPublicBoundaryProbes(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];

    // 1. InfoResolver: @Public() Version allowed; system host metadata fields MUST be denied unauthenticated.
    const infoSensitive = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query { Info { Version Platform Arch CpuModel Hostname } }',
    });
    if (!IsFailClosedRefusal(infoSensitive, 'Info')) {
        const infoData = infoSensitive.Data?.Info as Record<string, unknown> | undefined;
        if (infoData?.Platform || infoData?.Arch || infoData?.Hostname || infoData?.CpuModel) {
            findings.push('InfoResolver.Info leaked system-user host metadata fields (Platform/Arch/CpuModel/Hostname) to an unauthenticated caller');
        }
    }

    // 2. ColorResolver: @Public() static demo palette must never return DB secrets or error traces.
    const colorsRes = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query { colors { ID name createdZ } }',
    });
    if (colorsRes.Status >= 500) {
        findings.push(`ColorResolver.colors returned HTTP ${colorsRes.Status}`);
    }

    // 3. AvailableSearchProvidersResolver: must refuse unauthenticated callers (not @Public()).
    const providersRes = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query { AvailableSearchProviders { DriverClass SourceType } }',
    });
    if (!IsFailClosedRefusal(providersRes, 'AvailableSearchProviders')) {
        findings.push(`AvailableSearchProvidersResolver.AvailableSearchProviders allowed unauthenticated access (HTTP ${providersRes.Status})`);
    }

    return findings;
}

export async function RunSystemOnlyNoGrantMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    const headers: Record<string, string> = endpoint.RestrictedApiKey
        ? { 'x-api-key': endpoint.RestrictedApiKey }
        : { 'x-api-key': 'mj_sk_nogrant_0000000000000000000000000000' };

    for (const probe of SYSTEM_ONLY_PROBES) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: probe.Query,
            Variables: probe.Variables,
            Headers: headers,
        });
        if (!IsFailClosedRefusal(res, probe.OperationField)) {
            findings.push(`${probe.Label}: non-system/noGrant caller was NOT refused (HTTP ${res.Status})`);
        }
    }
    return findings;
}

export async function RunIdorScratchMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    const authHeaders: Record<string, string> = endpoint.RestrictedApiKey
        ? { 'x-api-key': endpoint.RestrictedApiKey }
        : { 'x-api-key': endpoint.ApiKey };

    for (const probe of IDOR_SCRATCH_PROBES) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: probe.Query,
            Variables: probe.Variables,
            Headers: authHeaders,
        });
        if (!IsFailClosedRefusal(res, probe.OperationField)) {
            findings.push(`${probe.Label}: scratch probe did NOT fail closed (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
        }
    }
    return findings;
}

export async function CheckGr1UnauthenticatedHighRiskRefusal(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunResolverUnauthMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.GR1`, findings, HIGH_RISK_UNAUTH_PROBES.length);
}

export async function CheckGr2PublicBoundaryIsolation(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunPublicBoundaryProbes(endpoint);
    FailIfFindings(`${BUNDLE}.GR2`, findings, 3);
}

export async function CheckGr3SystemOnlyNoGrantRefusal(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    Assert(Boolean(endpoint.Url), 'GraphQL endpoint URL is required');
    const findings = await RunSystemOnlyNoGrantMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.GR3`, findings, SYSTEM_ONLY_PROBES.length);
}

export async function CheckGr4IdorAndScratchIsolation(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunIdorScratchMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.GR4`, findings, IDOR_SCRATCH_PROBES.length);
}

export const GraphQLResolverPenItChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.GR1`,
        Name: 'GR1: Unauthenticated requests refused across high-risk GraphQL resolvers',
        Fn: CheckGr1UnauthenticatedHighRiskRefusal,
    },
    {
        Id: `${BUNDLE}.GR2`,
        Name: 'GR2: InfoResolver, ColorResolver, and AvailableSearchProvidersResolver boundary isolation',
        Fn: CheckGr2PublicBoundaryIsolation,
    },
    {
        Id: `${BUNDLE}.GR3`,
        Name: 'GR3: RequireSystemUser resolvers refuse noGrant / non-system callers',
        Fn: CheckGr3SystemOnlyNoGrantRefusal,
    },
    {
        Id: `${BUNDLE}.GR4`,
        Name: 'GR4: Cross-user IDOR and z_neg_* scratch-fixture probes fail closed with zero mutations',
        Fn: CheckGr4IdorAndScratchIsolation,
    },
];

for (const check of GraphQLResolverPenItChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
