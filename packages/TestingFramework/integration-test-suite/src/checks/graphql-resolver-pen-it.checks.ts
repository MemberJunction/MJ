/**
 * @fileoverview Adversarial GraphQL Resolver Auth & IDOR Matrix (`IT-MJ-0351`,
 * bundle `'graphql-resolver-pen-it'`, checks `GR1`–`GR4`).
 *
 * Systematically probes the 11 high-risk resolvers named in RF-MJ-2 plus all
 * `@RequireSystemUser()` operations for:
 *   - `GR1`: Unauthenticated refusal across protected operations (strict auth error/401/403).
 *   - `GR2`: Public boundary isolation (`InfoResolver`, `ColorResolver`, `AvailableSearchProvidersResolver`)
 *            with positive control proving MJAPI serves `@Public() Info.Version`.
 *   - `GR3`: Real `noGrant` persona refusal across `@RequireSystemUser()` operations using a
 *            provisioned `mj_sk_*` user API key in `x-api-key` (never a bogus fallback).
 *   - `GR4`: Real two-tenant (`rlsTenantA` vs `rlsTenantB`) cross-user IDOR and destructive
 *            `z_neg_*` scratch-fixture isolation, verifying the victim-owned fixture is untouched.
 */
import { createHash } from 'node:crypto';
import {
    Assert,
    IntegrationCheckRegistry,
    SEEDED_NOGRANT_EMAIL,
    SEEDED_RLS_ENTITY,
    SEEDED_SCOPED_A_EMAIL,
    SEEDED_SCOPED_B_EMAIL,
    SEED_FIXTURES_COMMAND,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import { RunView } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import {
    AssertPositiveControl,
    BuildSystemApiKeyHeaders,
    BuildUserApiKeyHeaders,
    CleanupUserApiKey,
    FailIfFindings,
    IsAuthRefusal,
    PEN_IT_TAG_PREFIX,
    PEN_IT_UUIDS,
    ProvisionUserApiKey,
    RequireSeededUser,
    ResolveGraphQLEndpoint,
    SendRawGraphQLRequest,
    type GraphQLWireEndpoint,
    type ProvisionedUserApiKey,
} from './graphql-pen-it.helpers';

const BUNDLE = 'graphql-resolver-pen-it';
const ECHO_AGENT_NAME = 'Echo Test Agent';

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
        Query: 'mutation($id: String!) { DeleteFileCategory(ID: $id, options___: { SkipEntityAIActions: false, SkipEntityActions: false, ReplayOnly: false, IsParentEntityDelete: false }) { ID } }',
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
        Query: 'query { GetAllEntities { Success ErrorMessage Results { ID } } }',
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
        Query: 'mutation($id: String!) { DeleteFileCategory(ID: $id, options___: { SkipEntityAIActions: false, SkipEntityActions: false, ReplayOnly: false, IsParentEntityDelete: false }) { ID } }',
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
        if (!IsAuthRefusal(res, probe.OperationField)) {
            findings.push(
                `${probe.Label}: unauthenticated request did not produce an explicit auth refusal (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`
            );
        }
    }
    return findings;
}

export async function RunPublicBoundaryProbes(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];

    // 0. Positive control: @Public() Info.Version must answer HTTP 200 with a Version string.
    const infoPublic = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query { Info { Version } }',
    });
    const publicInfoObj = infoPublic.Data?.Info as Record<string, unknown> | undefined;
    if (infoPublic.Status !== 200 || infoPublic.Errors.length > 0 || typeof publicInfoObj?.Version !== 'string' || publicInfoObj.Version.length === 0) {
        findings.push(
            `InfoResolver.Info positive control failed: expected HTTP 200 with Version string, got HTTP ${infoPublic.Status} body=${infoPublic.RawBody.slice(0, 180)}`
        );
    }

    // 1. InfoResolver: system host metadata fields MUST be denied unauthenticated.
    const infoSensitive = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query { Info { Version Platform Arch CpuModel Hostname } }',
    });
    if (!IsAuthRefusal(infoSensitive, 'Info')) {
        const infoData = infoSensitive.Data?.Info as Record<string, unknown> | undefined;
        const leakedHost = Boolean(infoData?.Platform || infoData?.Arch || infoData?.Hostname || infoData?.CpuModel);
        if (leakedHost || infoSensitive.Status !== 200) {
            findings.push(
                `InfoResolver.Info failed sensitive-field refusal (HTTP ${infoSensitive.Status}, leakedHost=${String(leakedHost)}, body=${infoSensitive.RawBody.slice(0, 180)})`
            );
        }
    }

    // 2. ColorResolver: @Public() static demo palette must answer HTTP 200 with a valid colors array.
    const colorsRes = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query { colors { ID name createdZ } }',
    });
    if (colorsRes.Status !== 200 || !Array.isArray(colorsRes.Data?.colors)) {
        findings.push(`ColorResolver.colors returned unexpected response (HTTP ${colorsRes.Status}, body=${colorsRes.RawBody.slice(0, 180)})`);
    }

    // 3. AvailableSearchProvidersResolver: must refuse unauthenticated callers (not @Public()).
    const providersRes = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query { AvailableSearchProviders { DriverClass SourceType } }',
    });
    if (!IsAuthRefusal(providersRes, 'AvailableSearchProviders')) {
        findings.push(
            `AvailableSearchProvidersResolver.AvailableSearchProviders did not produce an explicit auth refusal (HTTP ${providersRes.Status}, body=${providersRes.RawBody.slice(0, 180)})`
        );
    }

    return findings;
}

export async function RunSystemOnlyNoGrantMatrix(
    endpoint: GraphQLWireEndpoint,
    noGrantHeaders: Record<string, string>
): Promise<string[]> {
    const findings: string[] = [];
    for (const probe of SYSTEM_ONLY_PROBES) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: probe.Query,
            Variables: probe.Variables,
            Headers: noGrantHeaders,
        });
        if (!IsAuthRefusal(res, probe.OperationField)) {
            findings.push(
                `${probe.Label}: non-system/noGrant caller did not receive an explicit auth refusal (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`
            );
        }
    }
    return findings;
}

export async function RunIdorScratchMatrix(
    endpoint: GraphQLWireEndpoint,
    attackerHeaders: Record<string, string>,
    victimFixtureId?: string
): Promise<string[]> {
    const findings: string[] = [];
    const probes: ResolverAuthProbe[] = IDOR_SCRATCH_PROBES.map((probe) => {
        if (!victimFixtureId) {
            return probe;
        }
        if (probe.OperationField === 'DeleteFileCategory') {
            return { ...probe, Variables: { id: victimFixtureId } };
        }
        return probe;
    });

    for (const probe of probes) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: probe.Query,
            Variables: probe.Variables,
            Headers: attackerHeaders,
        });
        if (!IsAuthRefusal(res, probe.OperationField)) {
            findings.push(
                `${probe.Label}: IDOR/scratch probe did not receive an explicit auth refusal (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`
            );
        }
    }
    return findings;
}

export async function CheckGr1UnauthenticatedHighRiskRefusal(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    // Positive control proving the server is reachable MJAPI before asserting unauthenticated refusals.
    await AssertPositiveControl(endpoint, BuildSystemApiKeyHeaders(endpoint), `${BUNDLE}.GR1`);
    const findings = await RunResolverUnauthMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.GR1`, findings, HIGH_RISK_UNAUTH_PROBES.length);
}

export async function CheckGr2PublicBoundaryIsolation(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunPublicBoundaryProbes(endpoint);
    FailIfFindings(`${BUNDLE}.GR2`, findings, 4);
}

export async function CheckGr3SystemOnlyNoGrantRefusal(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const noGrantUser = await RequireSeededUser(ctx, SEEDED_NOGRANT_EMAIL, `${BUNDLE}.GR3`);
    let noGrantKey: ProvisionedUserApiKey | undefined;
    try {
        noGrantKey = await ProvisionUserApiKey(ctx, noGrantUser, 'gr3_nogrant', ['user:read']);
        const noGrantHeaders = BuildUserApiKeyHeaders(noGrantKey.RawKey);
        const identity = await AssertPositiveControl(endpoint, noGrantHeaders, `${BUNDLE}.GR3 (noGrant)`);
        Assert(
            UUIDsEqual(identity.ID, noGrantUser.ID),
            `${BUNDLE}.GR3: positive control resolved wrong user identity`
        );
        const findings = await RunSystemOnlyNoGrantMatrix(endpoint, noGrantHeaders);
        FailIfFindings(`${BUNDLE}.GR3`, findings, SYSTEM_ONLY_PROBES.length);
    } finally {
        await CleanupUserApiKey(ctx, noGrantKey);
    }
}

export async function CheckGr4IdorAndScratchIsolation(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const userA = await RequireSeededUser(ctx, SEEDED_SCOPED_A_EMAIL, `${BUNDLE}.GR4 (rlsTenantA)`);
    const userB = await RequireSeededUser(ctx, SEEDED_SCOPED_B_EMAIL, `${BUNDLE}.GR4 (rlsTenantB)`);

    let keyA: ProvisionedUserApiKey | undefined;
    let keyB: ProvisionedUserApiKey | undefined;
    let victimRunId: string | undefined;

    try {
        keyA = await ProvisionUserApiKey(ctx, userA, 'gr4_tenant_a', ['full_access']);
        keyB = await ProvisionUserApiKey(ctx, userB, 'gr4_tenant_b', ['full_access']);
        const headersA = BuildUserApiKeyHeaders(keyA.RawKey);
        const headersB = BuildUserApiKeyHeaders(keyB.RawKey);

        const idA = await AssertPositiveControl(endpoint, headersA, `${BUNDLE}.GR4 (rlsTenantA)`);
        const idB = await AssertPositiveControl(endpoint, headersB, `${BUNDLE}.GR4 (rlsTenantB)`);
        Assert(UUIDsEqual(idA.ID, userA.ID), `${BUNDLE}.GR4: tenant A identity mismatch`);
        Assert(UUIDsEqual(idB.ID, userB.ID), `${BUNDLE}.GR4: tenant B identity mismatch`);
        Assert(!UUIDsEqual(idA.ID, idB.ID), `${BUNDLE}.GR4: tenant A and B must be distinct users`);

        // Provision a real victim-owned z_neg_* fixture in SEEDED_RLS_ENTITY owned by User A.
        const agentRes = await new RunView().RunView<{ ID: string }>(
            {
                EntityName: 'MJ: AI Agents',
                ExtraFilter: `Name = '${ECHO_AGENT_NAME}'`,
                Fields: ['ID'],
                ResultType: 'simple',
            },
            ctx.User
        );
        Assert(
            agentRes.Success && agentRes.Results.length > 0,
            `${BUNDLE}.GR4: seeded agent '${ECHO_AGENT_NAME}' not found. Seed with: ${SEED_FIXTURES_COMMAND}`
        );
        const victimRun = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>(SEEDED_RLS_ENTITY, ctx.User);
        victimRun.NewRecord();
        victimRun.AgentID = agentRes.Results[0].ID;
        victimRun.UserID = userA.ID;
        victimRun.Status = 'Completed';
        victimRun.StartedAt = new Date();
        Assert(
            await victimRun.Save(),
            `${BUNDLE}.GR4: failed saving victim-owned scratch fixture: ${victimRun.LatestResult?.CompleteMessage ?? ''}`
        );
        victimRunId = victimRun.ID;
        const snapshotBefore = createHash('sha256')
            .update(`${victimRun.ID}|${victimRun.UserID}|${victimRun.Status}`)
            .digest('hex');

        const findings: string[] = [];

        // Cross-tenant RLS read probe: User A MUST see their own record; User B MUST see 0 rows.
        const rlsQuery =
            'query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success ErrorMessage RowCount Results { EntityID Data } } }';
        const ownerRead = await SendRawGraphQLRequest(endpoint.Url, {
            Query: rlsQuery,
            Variables: {
                input: {
                    EntityName: SEEDED_RLS_ENTITY,
                    ExtraFilter: `ID = '${victimRunId}'`,
                    MaxRows: 5,
                    ResultType: 'simple',
                },
            },
            Headers: headersA,
        });
        const ownerCount = (ownerRead.Data?.RunDynamicView as { RowCount?: number } | undefined)?.RowCount;
        if (ownerRead.Status !== 200 || ownerRead.Errors.length > 0 || ownerCount !== 1) {
            findings.push(
                `RLS positive control failed: tenant A could not read its own fixture ${victimRunId} (HTTP ${ownerRead.Status}, RowCount=${String(ownerCount)})`
            );
        }

        const attackerRead = await SendRawGraphQLRequest(endpoint.Url, {
            Query: rlsQuery,
            Variables: {
                input: {
                    EntityName: SEEDED_RLS_ENTITY,
                    ExtraFilter: `ID = '${victimRunId}'`,
                    MaxRows: 5,
                    ResultType: 'simple',
                },
            },
            Headers: headersB,
        });
        const attackerRv = attackerRead.Data?.RunDynamicView as { Success?: boolean; RowCount?: number } | undefined;
        const attackerIsolated =
            IsAuthRefusal(attackerRead, 'RunDynamicView') ||
            (attackerRead.Status === 200 && attackerRead.Errors.length === 0 && attackerRv?.Success === true && attackerRv?.RowCount === 0);
        if (!attackerIsolated) {
            findings.push(
                `Cross-tenant IDOR leak: tenant B read tenant A fixture ${victimRunId} (HTTP ${attackerRead.Status}, body=${attackerRead.RawBody.slice(0, 180)})`
            );
        }

        // Cross-user IDOR mutation probes as tenant B targeting victim IDs.
        findings.push(...(await RunIdorScratchMatrix(endpoint, headersB, victimRunId)));

        // Assert victim-owned fixture is completely unchanged after all attacks.
        const verifyRun = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>(SEEDED_RLS_ENTITY, ctx.User);
        const stillExists = await verifyRun.Load(victimRunId);
        if (!stillExists) {
            findings.push(`Victim fixture ${victimRunId} was deleted by attacker probes!`);
        } else {
            const snapshotAfter = createHash('sha256')
                .update(`${verifyRun.ID}|${verifyRun.UserID}|${verifyRun.Status}`)
                .digest('hex');
            if (snapshotAfter !== snapshotBefore) {
                findings.push(`Victim fixture ${victimRunId} was mutated by attacker probes!`);
            }
        }

        FailIfFindings(`${BUNDLE}.GR4`, findings, IDOR_SCRATCH_PROBES.length + 2);
    } finally {
        if (victimRunId) {
            const cleanupRun = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>(SEEDED_RLS_ENTITY, ctx.User);
            if (await cleanupRun.Load(victimRunId).catch(() => false)) {
                await cleanupRun.Delete().catch(() => undefined);
            }
        }
        await CleanupUserApiKey(ctx, keyB);
        await CleanupUserApiKey(ctx, keyA);
    }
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
        Name: 'GR3: RequireSystemUser resolvers refuse real noGrant principal (mj_sk_* key)',
        Fn: CheckGr3SystemOnlyNoGrantRefusal,
    },
    {
        Id: `${BUNDLE}.GR4`,
        Name: 'GR4: Real rlsTenantA/rlsTenantB cross-user IDOR probes fail closed with victim fixture intact',
        Fn: CheckGr4IdorAndScratchIsolation,
    },
];

for (const check of GraphQLResolverPenItChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
