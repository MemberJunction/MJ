/**
 * @fileoverview Integration check bundle `'canon-wave3-access-control'` (`IT211`) — Real-database
 * deterministic security checks for Canon Factory Run Wave 3 ("Tests that cannot be traded away"
 * #1–#6, #10 + D6, D7, D31, D43, Finding 298, and batched `'Visibility Evaluation'` audit logs)
 * running on BOTH SQL Server and PostgreSQL as restricted non-Owner users.
 */

import { randomUUID } from 'node:crypto';
import {
    EntityPermissionType,
    FlushPendingVisibilityAuditWrites,
    FormatVisibilityNodeKey,
    ResolveVisibility,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    UserRoleInfo,
    VISIBILITY_AUDIT_LOG_TYPE_NAME,
    type APIKeyRowFilterBinding,
} from '@memberjunction/core';
import {
    CanonGraphEngine,
    EntityReadRLSExemptOrMatchesFilterOnly,
    EntityReadRLSMatchesFilterOnly,
    GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID,
    GetRegisteredGraphExpansionService,
    GraphEngine,
    MJCompanyEntity,
    MJEntityPermissionEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    MJGraphLinkEntity,
    MJGraphPermissionEntity,
    MJRoleEntity,
    MJRowLevelSecurityFilterEntity,
    MJUserEntity,
    MJUserRoleEntity,
    NeutralGraphNodeLabel,
    RegisterGraphExpansionService,
    UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID,
} from '@memberjunction/core-entities';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams } from '@memberjunction/actions-base';
import { SearchEngine } from '@memberjunction/search-engine';
import { CanonApplicationSettingsRlsChecks } from './canon-application-settings-rls.checks';
import { EscapeSQLString, GroupByUUID, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    CreateRestrictedRoleAndUser,
    DeleteRecordChangesForEntityRecord,
    DeleteRecordChangesForUser,
    ExecDialectSQL,
    IsPostgresProvider,
    QuoteIdent,
    QuoteTable,
    type SecurityCleanupFn,
} from './canon-wave2-security.fixtures';
import {
    CreateArtifactWithChunk,
    CreateConceptWithSources,
    CreateWave3ContentSource,
    CreateWave3Graph,
    FilterSearchHitsForAudience,
    GetWave3SeededIds,
    InstallWave3SecurityHooks,
    MakeConceptSearchHit,
    PrepareWave3ArtifactRlsReconcile,
    RunWave3Cleanups,
    ShareArtifactWithUser,
    W3_STANDARD_READ_ENTITIES,
} from './canon-wave3-access-control.fixtures';

export const CANON_WAVE3_ACCESS_CONTROL_BUNDLE = 'canon-wave3-access-control';
const BUNDLE = CANON_WAVE3_ACCESS_CONTROL_BUNDLE;

export const CanonWave3AccessControlChecks: NamedCheck[] = [
    // =========================================================================
    // W3A1: Frozen Tests #1, #2, #3 + D7 (Hidden, Redacted, Delegated MJ 6970)
    // =========================================================================
    {
        Id: `${BUNDLE}.W3A1`,
        Name: 'W3A1: Frozen Tests #1, #2, #3 + D7 — hidden-source, partial-source redacted, and MJ 6970 delegated concepts enforced across ResolveVisibility, GraphEngine, Get Graph Context, plain RunView, Entity.Load, RenderCanonDocument, and SearchEngine',
        Fn: async (ctx: IntegrationCheckContext) => {
            InstallWave3SecurityHooks();
            const cleanups: SecurityCleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

            try {
                const seeds = await GetWave3SeededIds(ctx);
                const graph = await CreateWave3Graph(ctx, 'Knowledge', `w3a1-${suffix}`, cleanups);
                const srcID = await CreateWave3ContentSource(ctx, seeds, `w3a1-${suffix}`, cleanups);

                const hostHidden = await ctx.Provider.GetEntityObject<MJCompanyEntity>('MJ: Companies', ctx.User);
                hostHidden.NewRecord();
                hostHidden.Name = `W3_HiddenHost_${suffix}`;
                hostHidden.Description = `W3 hidden delegated host company ${suffix}`;
                Assert(await hostHidden.Save(), `Failed saving hostHidden: ${hostHidden.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Companies', hostHidden.ID);
                    await hostHidden.Delete();
                });

                const hostVisible = await ctx.Provider.GetEntityObject<MJCompanyEntity>('MJ: Companies', ctx.User);
                hostVisible.NewRecord();
                hostVisible.Name = `W3_VisibleHost_${suffix}`;
                hostVisible.Description = `W3 visible delegated host company ${suffix}`;
                Assert(await hostVisible.Save(), `Failed saving hostVisible: ${hostVisible.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Companies', hostVisible.ID);
                    await hostVisible.Delete();
                });

                const companyRlsFilter = IsPostgresProvider(ctx)
                    ? `"ID" = '${EscapeSQLString(hostVisible.ID)}'`
                    : `[ID] = '${EscapeSQLString(hostVisible.ID)}'`;

                const syncArtifactRls = await PrepareWave3ArtifactRlsReconcile(ctx, cleanups);
                const alice = await CreateRestrictedRoleAndUser(ctx, cleanups, {
                    Tag: `w3a1_alice_${suffix}`,
                    ReadEntities: W3_STANDARD_READ_ENTITIES,
                    RlsFiltersByEntity: { 'MJ: Companies': companyRlsFilter },
                    GraphGrantIDs: [graph.ID],
                });
                await syncArtifactRls();

                const companiesEntity = ctx.Provider.EntityByName('MJ: Companies')!;
                const artPrivate = await CreateArtifactWithChunk(ctx, seeds, srcID, `W3 Private Doc ${suffix}`, cleanups);
                const artShared = await CreateArtifactWithChunk(ctx, seeds, srcID, `W3 Shared Doc ${suffix}`, cleanups);
                await ShareArtifactWithUser(ctx, artShared.Artifact.ID, alice.User.ID, cleanups);

                const artDelegHidden = await CreateArtifactWithChunk(
                    ctx,
                    seeds,
                    srcID,
                    `W3 Delegated Hidden ${suffix}`,
                    cleanups,
                    { EntityID: companiesEntity.ID, RecordID: hostHidden.ID },
                );
                const artDelegVisible = await CreateArtifactWithChunk(
                    ctx,
                    seeds,
                    srcID,
                    `W3 Delegated Visible ${suffix}`,
                    cleanups,
                    { EntityID: companiesEntity.ID, RecordID: hostVisible.ID },
                );

                const secretToken = `SecretAlpha${suffix}`;
                const secretSyn = `SecretSyn${suffix}`;
                const secretSpec = `SecretSpec${suffix}`;
                const partialToken = `PartialBeta${suffix}`;
                const partialSpec = `PartialSpec${suffix}`;
                const delegHiddenToken = `DelegHidden${suffix}`;
                const delegVisibleToken = `DelegVisible${suffix}`;

                const cHidden = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: graph.ID,
                        Name: secretToken,
                        Synonyms: JSON.stringify([secretSyn]),
                        Description: `Hidden desc ${secretToken}`,
                        Specification: secretSpec,
                        Status: 'Approved',
                        Origin: 'Inferred',
                        ChunkIDs: [artPrivate.ChunkID],
                    },
                    cleanups,
                );
                const cPartial = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: graph.ID,
                        Name: partialToken,
                        Synonyms: JSON.stringify([`PARTIAL_SYN_${suffix}`]),
                        Description: `Partial desc ${partialToken}`,
                        Specification: partialSpec,
                        Status: 'Approved',
                        Origin: 'Inferred',
                        ChunkIDs: [artPrivate.ChunkID, artShared.ChunkID],
                    },
                    cleanups,
                );
                const cDelegHidden = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: graph.ID,
                        Name: delegHiddenToken,
                        Synonyms: '[]',
                        Description: `Delegated hidden ${delegHiddenToken}`,
                        Specification: `Spec ${delegHiddenToken}`,
                        Status: 'Approved',
                        Origin: 'Inferred',
                        ChunkIDs: [artDelegHidden.ChunkID],
                    },
                    cleanups,
                );
                const cDelegVisible = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: graph.ID,
                        Name: delegVisibleToken,
                        Synonyms: '[]',
                        Description: `Delegated visible ${delegVisibleToken}`,
                        Specification: `Spec ${delegVisibleToken}`,
                        Status: 'Approved',
                        Origin: 'Inferred',
                        ChunkIDs: [artDelegVisible.ChunkID],
                    },
                    cleanups,
                );

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const conceptEntity = ctx.Provider.EntityByName('MJ: Graph Concepts')!;
                const refs = [cHidden, cPartial, cDelegHidden, cDelegVisible].map((c) => ({
                    EntityName: 'MJ: Graph Concepts',
                    EntityID: conceptEntity.ID,
                    RecordID: c.ID,
                }));

                // 1. Core ResolveVisibility
                const vis = await ResolveVisibility(refs, alice.User, { Provider: ctx.Provider, Caller: 'IT211.W3A1' });
                AssertEqual(vis.get(FormatVisibilityNodeKey(refs[0], ctx.Provider))?.Outcome, 'Hidden', 'Frozen #1: hidden-source concept must be Hidden');
                AssertEqual(vis.get(FormatVisibilityNodeKey(refs[1], ctx.Provider))?.Outcome, 'Redacted', 'Frozen #2: partial-source concept must be Redacted');
                AssertEqual(vis.get(FormatVisibilityNodeKey(refs[2], ctx.Provider))?.Outcome, 'Hidden', 'Frozen #3: delegated hidden-host concept must be Hidden');
                AssertEqual(vis.get(FormatVisibilityNodeKey(refs[3], ctx.Provider))?.Outcome, 'Allowed', 'Frozen #3: delegated visible-host concept must be Allowed');

                // 2. GraphEngine.FilterNodesForUser
                const geNodes = await GraphEngine.Instance.FilterNodesForUser(refs, alice.User, undefined, { Provider: ctx.Provider });
                const geById = new Map(Array.from(geNodes.values()).map((v) => [v.RecordID.toLowerCase(), v]));
                Assert(!geById.has(cHidden.ID.toLowerCase()), 'GraphEngine must omit hidden-source concept');
                Assert(!geById.has(cDelegHidden.ID.toLowerCase()), 'GraphEngine must omit MJ 6970 hidden-host concept');
                AssertEqual(geById.get(cPartial.ID.toLowerCase())?.Label, NeutralGraphNodeLabel('MJ: Graph Concepts', cPartial.ID), 'GraphEngine must redact partial-source concept label');
                AssertEqual(geById.get(cPartial.ID.toLowerCase())?.Description, null, 'GraphEngine must null partial-source concept description');
                AssertEqual(geById.get(cDelegVisible.ID.toLowerCase())?.Label, delegVisibleToken, 'GraphEngine must allow MJ 6970 visible-host concept');

                // 3. Plain RunView on MJ: Graph Concepts (D7)
                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const plainRes = await rv.RunView<{ ID: string; Name: string; Synonyms: string | null; Description: string | null; Specification: string | null }>(
                    {
                        EntityName: 'MJ: Graph Concepts',
                        ExtraFilter: `GraphID = '${EscapeSQLString(graph.ID)}'`,
                        Fields: ['ID', 'Name', 'Synonyms', 'Description', 'Specification'],
                        ResultType: 'simple',
                    },
                    alice.User,
                );
                Assert(plainRes.Success, `Plain RunView failed: ${plainRes.ErrorMessage}`);
                const plainJson = JSON.stringify(plainRes.Results);
                Assert(!plainJson.includes(secretToken) && !plainJson.includes(secretSyn) && !plainJson.includes(secretSpec), 'D7 plain RunView MUST NOT leak hidden concept text');
                Assert(!plainJson.includes(partialToken) && !plainJson.includes(partialSpec), 'D7 plain RunView MUST NOT leak redacted concept text');
                Assert(!plainJson.includes(delegHiddenToken), 'D7 plain RunView MUST NOT leak MJ 6970 hidden-host concept text');
                const plainPartial = plainRes.Results.find((r) => UUIDsEqual(r.ID, cPartial.ID));
                Assert(plainPartial != null, 'D7 plain RunView keeps partial-source row in redacted form');
                AssertEqual(plainPartial!.Name, NeutralGraphNodeLabel('MJ: Graph Concepts', cPartial.ID), 'D7 plain RunView neutralizes partial concept Name');
                AssertEqual(plainPartial!.Specification, null, 'D7 plain RunView nulls partial concept Specification');
                Assert(plainRes.Results.some((r) => UUIDsEqual(r.ID, cDelegVisible.ID) && r.Name === delegVisibleToken), 'D7 plain RunView returns visible delegated concept');

                // 4. Direct Entity.Load (MJGraphConceptEntityServer.InnerLoad — D7)
                const loadHidden = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', alice.User);
                AssertEqual(await loadHidden.Load(cHidden.ID), false, 'Direct Load() must refuse hidden-source concept');
                const loadDelegHidden = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', alice.User);
                AssertEqual(await loadDelegHidden.Load(cDelegHidden.ID), false, 'Direct Load() must refuse MJ 6970 hidden-host concept');
                const loadPartial = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', alice.User);
                AssertEqual(await loadPartial.Load(cPartial.ID), true, 'Direct Load() succeeds in redacted mode for partial-source concept');
                AssertEqual(loadPartial.Name, NeutralGraphNodeLabel('MJ: Graph Concepts', cPartial.ID), 'Direct Load() neutralizes Name on partial concept');
                AssertEqual(loadPartial.Specification, null, 'Direct Load() nulls Specification on partial concept');
                const loadDelegVisible = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', alice.User);
                AssertEqual(await loadDelegVisible.Load(cDelegVisible.ID), true, 'Direct Load() allows MJ 6970 visible-host concept');
                AssertEqual(loadDelegVisible.Name, delegVisibleToken, 'Direct Load() preserves Name on visible delegated concept');

                // 5. RenderCanonDocument & Get Graph Context action (Frozen #1 & #2)
                const rendered = await CanonGraphEngine.Instance.RenderCanonDocument(alice.User, {
                    GraphName: graph.Name,
                    Provider: ctx.Provider,
                });
                Assert(!rendered.includes(secretToken) && !rendered.includes(secretSpec) && !rendered.includes(partialToken) && !rendered.includes(delegHiddenToken), 'RenderCanonDocument must never leak hidden or redacted concept text');

                await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
                const getCtxAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Get Graph Context');
                Assert(getCtxAction != null, 'Finding 381: seeded Get Graph Context action must exist and be exercised');
                const actionParams = new RunActionParams();
                actionParams.Action = getCtxAction!;
                actionParams.ContextUser = alice.User;
                actionParams.Params = [
                    { Name: 'Question', Value: secretToken, Type: 'Input' },
                    { Name: 'GraphName', Value: graph.Name, Type: 'Input' },
                ];
                const actionRes = await ActionEngineServer.Instance.RunAction(actionParams);
                cleanups.push(async () => {
                    await ExecDialectSQL(
                        ctx,
                        `DELETE FROM ${QuoteTable(ctx, 'ActionExecutionLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(alice.User.ID)}'`,
                    );
                });
                const outputParams = (actionRes.Params ?? []).filter((p) => p.Type !== 'Input');
                const actionJson = JSON.stringify({ OutputParams: outputParams, Message: actionRes.Message ?? '' });
                Assert(!actionJson.includes(secretToken) && !actionJson.includes(secretSpec), 'Get Graph Context must never leak hidden concept text');

                // 6. Findings 375 & 394: MJ: Record Changes enforces per-concept visibility (non-vacuous: Owner sees >=1 row first!)
                const ownerHiddenRc = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Record Changes',
                        ExtraFilter: `EntityID = '${EscapeSQLString(conceptEntity.ID)}' AND RecordID LIKE '%${EscapeSQLString(cHidden.ID)}%'`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(
                    ownerHiddenRc.Success && ownerHiddenRc.Results.length >= 1,
                    'Finding 394 non-vacuity: Owner must see at least 1 Record Change row for cHidden',
                );
                const ownerPartialRc = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Record Changes',
                        ExtraFilter: `EntityID = '${EscapeSQLString(conceptEntity.ID)}' AND RecordID LIKE '%${EscapeSQLString(cPartial.ID)}%'`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(
                    ownerPartialRc.Success && ownerPartialRc.Results.length >= 1,
                    'Finding 394 non-vacuity: Owner must see at least 1 Record Change row for cPartial',
                );

                const hiddenRc = await rv.RunView<{ ID: string; FullRecordJSON: string | null; ChangesJSON: string | null }>(
                    {
                        EntityName: 'MJ: Record Changes',
                        ExtraFilter: `EntityID = '${EscapeSQLString(conceptEntity.ID)}' AND RecordID LIKE '%${EscapeSQLString(cHidden.ID)}%'`,
                        Fields: ['ID', 'FullRecordJSON', 'ChangesJSON'],
                        ResultType: 'simple',
                    },
                    alice.User,
                );
                Assert(hiddenRc.Success && hiddenRc.Results.length === 0, 'Finding 375: Record Changes must hide hidden-source concept history');
                const partialRc = await rv.RunView<{
                    ID: string;
                    FullRecordJSON: string | null;
                    ChangesJSON: string | null;
                    ChangesDescription: string | null;
                    Comments: string | null;
                    ErrorLog: string | null;
                }>(
                    {
                        EntityName: 'MJ: Record Changes',
                        ExtraFilter: `EntityID = '${EscapeSQLString(conceptEntity.ID)}' AND RecordID LIKE '%${EscapeSQLString(cPartial.ID)}%'`,
                        Fields: ['ID', 'FullRecordJSON', 'ChangesJSON', 'ChangesDescription', 'Comments', 'ErrorLog'],
                        ResultType: 'simple',
                    },
                    alice.User,
                );
                Assert(partialRc.Success && partialRc.Results.length >= 1, `Record Changes lookup for partial concept failed or returned 0 rows: ${partialRc.ErrorMessage}`);
                const partialRcJson = JSON.stringify(partialRc.Results);
                Assert(
                    !partialRcJson.includes(partialToken) && !partialRcJson.includes(partialSpec),
                    'Finding 375/394: Record Changes must never leak redacted concept text',
                );
                for (const row of partialRc.Results) {
                    AssertEqual(row.FullRecordJSON, null, 'Finding 394: Redacted concept Record Change must null FullRecordJSON');
                    AssertEqual(row.ChangesJSON, null, 'Finding 394: Redacted concept Record Change must null ChangesJSON');
                    AssertEqual(row.ChangesDescription, null, 'Finding 394: Redacted concept Record Change must null ChangesDescription');
                    AssertEqual(row.Comments, null, 'Finding 394: Redacted concept Record Change must null Comments');
                    AssertEqual(row.ErrorLog, null, 'Finding 394: Redacted concept Record Change must null ErrorLog');
                }

                // 7. Finding 392: Searching redacted concept's real name confirms nothing in FindConcepts, ExplainConcept, or SearchEngine
                const findPartialByName = await CanonGraphEngine.Instance.FindConcepts(partialToken, alice.User, {
                    GraphNames: [graph.Name],
                    Provider: ctx.Provider,
                });
                Assert(
                    !findPartialByName.some((n) => UUIDsEqual(n.RecordID, cPartial.ID)),
                    'Finding 392: FindConcepts searching redacted concept real name must return no result for it',
                );
                const explainPartialByName = await CanonGraphEngine.Instance.ExplainConcept(partialToken, alice.User, {
                    GraphNames: [graph.Name],
                    Provider: ctx.Provider,
                });
                AssertEqual(
                    explainPartialByName.Status,
                    'NoMatch',
                    'Finding 392: ExplainConcept searching redacted concept real name must return NoMatch',
                );

                // 8. Finding 381: Real SearchEngine.Search(...) over live DB + GraphSearchProvider + EntitySearchProvider
                const priorExpansionSvc = GetRegisteredGraphExpansionService();
                RegisterGraphExpansionService(CanonGraphEngine.Instance.AsExpansionService());
                cleanups.push(async () => {
                    RegisterGraphExpansionService(priorExpansionSvc);
                    await ExecDialectSQL(
                        ctx,
                        `DELETE FROM ${QuoteTable(ctx, 'SearchExecutionLog')} WHERE ${QuoteIdent(ctx, 'Query')} LIKE '%${EscapeSQLString(suffix)}%'`,
                    );
                });
                await SearchEngine.Instance.Config({}, ctx.User);
                const searchFilters = { EntityNames: ['MJ: Graph Concepts'], SourceTypes: ['entity', 'SemanticGraph'] };

                // Control: Owner finds hidden concept via real SearchEngine.Search (proves search is non-vacuous)
                const ownerSecretSearch = await SearchEngine.Instance.Search(
                    { Query: secretToken, Filters: searchFilters, MaxResults: 10 },
                    ctx.User,
                );
                Assert(
                    ownerSecretSearch.Success && ownerSecretSearch.Results.some((r) => UUIDsEqual(r.RecordID, cHidden.ID)),
                    `Finding 381 control: Owner real SearchEngine.Search must find '${secretToken}' (got ${ownerSecretSearch.Results.length} hits)`,
                );

                // Alice real SearchEngine.Search on hidden concept -> 0 hits, 0 leaked text
                const aliceHiddenSearch = await SearchEngine.Instance.Search(
                    { Query: secretToken, Filters: searchFilters, MaxResults: 10 },
                    alice.User,
                );
                Assert(aliceHiddenSearch.Success, `Alice hidden SearchEngine.Search failed: ${aliceHiddenSearch.ErrorMessage}`);
                const aliceHiddenSearchJson = JSON.stringify(aliceHiddenSearch.Results);
                Assert(
                    !aliceHiddenSearch.Results.some((r) => UUIDsEqual(r.RecordID, cHidden.ID)),
                    'Finding 381: real SearchEngine.Search must hide hidden-source concept from Alice',
                );
                Assert(
                    !aliceHiddenSearchJson.includes(secretToken) && !aliceHiddenSearchJson.includes(secretSpec),
                    'Finding 381: real SearchEngine.Search must not leak hidden concept text',
                );

                // Alice real SearchEngine.Search on partial/redacted concept -> 0 results for cPartial AND 0 leaked text (Finding 392)
                const alicePartialSearch = await SearchEngine.Instance.Search(
                    { Query: partialToken, Filters: searchFilters, MaxResults: 10 },
                    alice.User,
                );
                Assert(alicePartialSearch.Success, `Alice partial SearchEngine.Search failed: ${alicePartialSearch.ErrorMessage}`);
                const alicePartialSearchJson = JSON.stringify(alicePartialSearch.Results);
                Assert(
                    !alicePartialSearch.Results.some((r) => UUIDsEqual(r.RecordID, cPartial.ID)),
                    'Finding 392: real SearchEngine.Search for redacted concept real name must return no result for it',
                );
                Assert(
                    !alicePartialSearchJson.includes(partialToken) && !alicePartialSearchJson.includes(partialSpec),
                    'Finding 381/392: real SearchEngine.Search must not leak redacted concept text',
                );

                // Alice real SearchEngine.Search on visible delegated concept -> succeeds and returns cDelegVisible
                const aliceVisibleSearch = await SearchEngine.Instance.Search(
                    { Query: delegVisibleToken, Filters: searchFilters, MaxResults: 10 },
                    alice.User,
                );
                Assert(
                    aliceVisibleSearch.Success && aliceVisibleSearch.Results.some((r) => UUIDsEqual(r.RecordID, cDelegVisible.ID)),
                    `Finding 381: real SearchEngine.Search must return visible delegated concept '${delegVisibleToken}' to Alice`,
                );

                // Plus external-provider hit redaction parity (Frozen #1, #2, #3)
                const filteredHits = await FilterSearchHitsForAudience(
                    [cHidden, cPartial, cDelegHidden, cDelegVisible].map(MakeConceptSearchHit),
                    alice.User,
                    undefined,
                    ctx.Provider,
                );
                const keptHitById = new Map(filteredHits.map((h) => [h.RecordID.toLowerCase(), h]));
                Assert(!keptHitById.has(cHidden.ID.toLowerCase()), 'SearchEngine must hide hidden-source concept');
                Assert(!keptHitById.has(cDelegHidden.ID.toLowerCase()), 'SearchEngine must hide MJ 6970 hidden-host concept');
                Assert(keptHitById.has(cDelegVisible.ID.toLowerCase()), 'SearchEngine must keep MJ 6970 visible-host concept');
                const redactedHit = keptHitById.get(cPartial.ID.toLowerCase());
                Assert(redactedHit != null, 'SearchEngine keeps partial-source concept in redacted form');
                AssertEqual(redactedHit!.Title, NeutralGraphNodeLabel('MJ: Graph Concepts', cPartial.ID), 'SearchEngine neutralizes Title on redacted concept');
                AssertEqual(redactedHit!.Snippet, '', 'SearchEngine blanks Snippet on redacted concept');
                AssertEqual(redactedHit!.Tags.length, 0, 'SearchEngine clears Tags on redacted concept');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunWave3Cleanups(BUNDLE, cleanups, failed);
            }
        },
    },

    // =========================================================================
    // W3A2: Frozen Test #4 — Shared Room Audience Intersection
    // =========================================================================
    {
        Id: `${BUNDLE}.W3A2`,
        Name: 'W3A2: Frozen Test #4 — shared room audience intersection hides disjoint-source concepts and shows shared-source concepts identically across ResolveVisibility, GraphEngine, and SearchEngine',
        Fn: async (ctx: IntegrationCheckContext) => {
            InstallWave3SecurityHooks();
            const cleanups: SecurityCleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

            try {
                const seeds = await GetWave3SeededIds(ctx);
                const graph = await CreateWave3Graph(ctx, 'Knowledge', `w3a2-${suffix}`, cleanups);
                const srcID = await CreateWave3ContentSource(ctx, seeds, `w3a2-${suffix}`, cleanups);

                const syncArtifactRls = await PrepareWave3ArtifactRlsReconcile(ctx, cleanups);
                const alice = await CreateRestrictedRoleAndUser(ctx, cleanups, {
                    Tag: `w3a2_alice_${suffix}`,
                    ReadEntities: W3_STANDARD_READ_ENTITIES,
                    GraphGrantIDs: [graph.ID],
                });
                const bob = await CreateRestrictedRoleAndUser(ctx, cleanups, {
                    Tag: `w3a2_bob_${suffix}`,
                    ReadEntities: W3_STANDARD_READ_ENTITIES,
                    GraphGrantIDs: [graph.ID],
                });
                await syncArtifactRls();

                const artAlice = await CreateArtifactWithChunk(ctx, seeds, srcID, `W3 Alice Only ${suffix}`, cleanups);
                const artBob = await CreateArtifactWithChunk(ctx, seeds, srcID, `W3 Bob Only ${suffix}`, cleanups);
                const artBoth = await CreateArtifactWithChunk(ctx, seeds, srcID, `W3 Shared Both ${suffix}`, cleanups);
                await ShareArtifactWithUser(ctx, artAlice.Artifact.ID, alice.User.ID, cleanups);
                await ShareArtifactWithUser(ctx, artBob.Artifact.ID, bob.User.ID, cleanups);
                await ShareArtifactWithUser(ctx, artBoth.Artifact.ID, alice.User.ID, cleanups);
                await ShareArtifactWithUser(ctx, artBoth.Artifact.ID, bob.User.ID, cleanups);

                const cDisjoint = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: graph.ID,
                        Name: `DISJOINT_ROOM_${suffix}`,
                        Synonyms: '[]',
                        Description: 'Alice sees doc A, Bob sees doc B — 0 shared sources',
                        Specification: 'Disjoint spec',
                        Status: 'Approved',
                        Origin: 'Inferred',
                        ChunkIDs: [artAlice.ChunkID, artBob.ChunkID],
                    },
                    cleanups,
                );
                const cShared = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: graph.ID,
                        Name: `SHARED_ROOM_${suffix}`,
                        Synonyms: '[]',
                        Description: 'Both Alice and Bob see shared doc',
                        Specification: 'Shared spec',
                        Status: 'Approved',
                        Origin: 'Inferred',
                        ChunkIDs: [artBoth.ChunkID],
                    },
                    cleanups,
                );

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const conceptEntity = ctx.Provider.EntityByName('MJ: Graph Concepts')!;
                const refs = [cDisjoint, cShared].map((c) => ({
                    EntityName: 'MJ: Graph Concepts',
                    EntityID: conceptEntity.ID,
                    RecordID: c.ID,
                }));

                const aliceSolo = await ResolveVisibility([refs[0]], alice.User, { Provider: ctx.Provider, Caller: 'IT211.W3A2.Alice' });
                const bobSolo = await ResolveVisibility([refs[0]], bob.User, { Provider: ctx.Provider, Caller: 'IT211.W3A2.Bob' });
                AssertEqual(aliceSolo.get(FormatVisibilityNodeKey(refs[0], ctx.Provider))?.Outcome, 'Redacted', 'Alice alone sees disjoint concept Redacted');
                AssertEqual(bobSolo.get(FormatVisibilityNodeKey(refs[0], ctx.Provider))?.Outcome, 'Redacted', 'Bob alone sees disjoint concept Redacted');

                const roomVis = await ResolveVisibility(refs, [alice.User, bob.User], { Provider: ctx.Provider, Caller: 'IT211.W3A2.Room' });
                AssertEqual(roomVis.get(FormatVisibilityNodeKey(refs[0], ctx.Provider))?.Outcome, 'Hidden', 'Frozen #4: shared room must hide disjoint-source concept');
                AssertEqual(roomVis.get(FormatVisibilityNodeKey(refs[1], ctx.Provider))?.Outcome, 'Allowed', 'Frozen #4: shared room must show shared-source concept');

                const geRoom = await GraphEngine.Instance.FilterNodesForUser(refs, alice.User, [bob.User], { Provider: ctx.Provider });
                const geRoomIds = new Set(Array.from(geRoom.values()).map((v) => v.RecordID.toLowerCase()));
                Assert(!geRoomIds.has(cDisjoint.ID.toLowerCase()), 'GraphEngine room must hide disjoint-source concept');
                Assert(geRoomIds.has(cShared.ID.toLowerCase()), 'GraphEngine room must keep shared-source concept');

                const searchRoom = await FilterSearchHitsForAudience(
                    [MakeConceptSearchHit(cDisjoint), MakeConceptSearchHit(cShared)],
                    alice.User,
                    [bob.User],
                    ctx.Provider,
                );
                const searchIds = new Set(searchRoom.map((h) => h.RecordID.toLowerCase()));
                Assert(!searchIds.has(cDisjoint.ID.toLowerCase()), 'SearchEngine room must hide disjoint-source concept');
                Assert(searchIds.has(cShared.ID.toLowerCase()), 'SearchEngine room must keep shared-source concept');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunWave3Cleanups(BUNDLE, cleanups, failed);
            }
        },
    },

    // =========================================================================
    // W3A3: Frozen Tests #5 & #6 + Finding 298 — Per-Graph Read/Approve + Record Changes
    // =========================================================================
    {
        Id: `${BUNDLE}.W3A3`,
        Name: 'W3A3: Frozen Tests #5 & #6 + Finding 298 — per-graph Read isolation across lookup, traversal, RLS, and Record Changes; per-graph Approve isolation across graphs',
        Fn: async (ctx: IntegrationCheckContext) => {
            InstallWave3SecurityHooks();
            const cleanups: SecurityCleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

            try {
                const seeds = await GetWave3SeededIds(ctx);
                const graphA = await CreateWave3Graph(ctx, 'Canon', `w3a3-A-${suffix}`, cleanups);
                const graphB = await CreateWave3Graph(ctx, 'Canon', `w3a3-B-${suffix}`, cleanups);

                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const rlsRes = await rv.RunView<{ ID: string; Name: string }>(
                    {
                        EntityName: 'MJ: Row Level Security Filters',
                        ExtraFilter: `Name IN ('UI: Accessible Graphs', 'Graph: Accessible Concepts', 'Graph: Accessible Edges', 'UI: Accessible Graph Links')`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(rlsRes.Success && rlsRes.Results.length === 4, `Expected all 4 seeded Wave 3 graph RLS filters, got ${rlsRes.Results.length}`);
                const rlsByName = new Map(rlsRes.Results.map((r) => [r.Name, r.ID]));

                cleanups.push(async () => {
                    await ctx.Provider.Refresh();
                });

                const role = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
                role.NewRecord();
                role.Name = `IT_w3a3_writer_${suffix}`;
                role.Description = 'Temporary Wave 3 per-graph writer role';
                Assert(await role.Save(), `Failed creating role: ${role.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Roles', role.ID);
                    await role.Delete();
                });

                const rlsByEntity: Record<string, string | undefined> = {
                    'MJ: Graphs': rlsByName.get('UI: Accessible Graphs'),
                    'MJ: Graph Concepts': rlsByName.get('Graph: Accessible Concepts'),
                    'MJ: Graph Edges': rlsByName.get('Graph: Accessible Edges'),
                    'MJ: Graph Links': rlsByName.get('UI: Accessible Graph Links'),
                };
                const roleEntities = [
                    'MJ: Graphs',
                    'MJ: Graph Concepts',
                    'MJ: Graph Edges',
                    'MJ: Graph Links',
                    'MJ: Graph Types',
                    'MJ: Graph Concept Types',
                    'MJ: Graph Edge Types',
                    'MJ: Graph Edge Type Endpoints',
                    'MJ: Record Changes',
                ];
                for (const entName of roleEntities) {
                    const ent = ctx.Provider.EntityByName(entName)!;
                    const ep = await ctx.Provider.GetEntityObject<MJEntityPermissionEntity>('MJ: Entity Permissions', ctx.User);
                    ep.NewRecord();
                    ep.EntityID = ent.ID;
                    ep.RoleID = role.ID;
                    ep.CanRead = true;
                    const isWritableGraph = entName === 'MJ: Graph Concepts' || entName === 'MJ: Graph Edges' || entName === 'MJ: Graph Links';
                    ep.CanCreate = isWritableGraph;
                    ep.CanUpdate = isWritableGraph;
                    ep.CanDelete = isWritableGraph;
                    const rlsId = rlsByEntity[entName];
                    if (rlsId) {
                        ep.ReadRLSFilterID = rlsId;
                        if (isWritableGraph) {
                            ep.UpdateRLSFilterID = rlsId;
                            ep.DeleteRLSFilterID = rlsId;
                        }
                    }
                    Assert(await ep.Save(), `Failed creating EntityPermission on '${entName}': ${ep.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Entity Permissions', ep.ID);
                        await ep.Delete();
                    });
                }

                const createRoleUser = async (tag: string): Promise<UserInfo> => {
                    const u = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                    u.NewRecord();
                    u.Name = `it-${tag}-${suffix}`;
                    u.FirstName = 'IT';
                    u.LastName = tag;
                    u.Email = `it-${tag}-${suffix}@integration.test`;
                    u.Type = 'User';
                    u.IsActive = true;
                    Assert(await u.Save(), `Failed creating user ${tag}: ${u.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForUser(ctx, u.ID);
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', u.ID);
                        await u.Delete();
                    });
                    const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
                    ur.NewRecord();
                    ur.UserID = u.ID;
                    ur.RoleID = role.ID;
                    Assert(await ur.Save(), `Failed assigning role: ${ur.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', ur.ID);
                        await ur.Delete();
                    });
                    return new UserInfo(ctx.Provider, {
                        ID: u.ID,
                        Name: u.Name,
                        Email: u.Email,
                        Type: 'User',
                        IsActive: true,
                        UserRoles: [new UserRoleInfo({ UserID: u.ID, RoleID: role.ID, Role: role.Name })],
                    });
                };

                const alice = await createRoleUser('w3a3-alice');
                const bob = await createRoleUser('w3a3-bob');

                const grantGraph = async (graphID: string, userID: string, level: MJGraphPermissionEntity['PermissionLevel']) => {
                    const gp = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                    gp.NewRecord();
                    gp.GraphID = graphID;
                    gp.UserID = userID;
                    gp.RoleID = null;
                    gp.PermissionLevel = level;
                    Assert(await gp.Save(), `Failed granting ${level}: ${gp.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Permissions', gp.ID);
                        await gp.Delete();
                    });
                };

                await grantGraph(graphA.ID, alice.ID, 'Approve');
                await grantGraph(graphB.ID, alice.ID, 'Read');
                await grantGraph(graphB.ID, bob.ID, 'Approve');
                await ctx.Provider.Refresh();

                const conceptA = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: graphA.ID,
                        Name: `W3A3 Concept A ${suffix}`,
                        Synonyms: '[]',
                        Description: 'Graph A concept',
                        Specification: 'Spec A',
                        Status: 'Approved',
                        Origin: 'Declared',
                        ChunkIDs: [],
                    },
                    cleanups,
                );
                const graphsEntity = ctx.Provider.EntityByName('MJ: Graphs')!;
                const linkA = await ctx.Provider.GetEntityObject<MJGraphLinkEntity>('MJ: Graph Links', ctx.User);
                linkA.NewRecord();
                linkA.GraphID = graphA.ID;
                linkA.EntityID = graphsEntity.ID;
                linkA.RecordID = graphA.ID;
                linkA.Description = `Secret Graph A Link ${suffix}`;
                Assert(await linkA.Save(), `Failed saving linkA: ${linkA.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Links', linkA.ID);
                    await linkA.Delete();
                });

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                // Frozen #5: Bob has NO Read on Graph A
                AssertEqual(await GraphEngine.Instance.GetGraphForUser(graphA.Name, bob, undefined, ctx.Provider), undefined, 'Frozen #5: Bob must NOT resolve Graph A by name');
                const bobSubA = await GraphEngine.Instance.Subgraph(
                    graphA.Name,
                    [{ EntityName: 'MJ: Graph Concepts', RecordID: conceptA.ID }],
                    {},
                    bob,
                    ctx.Provider,
                );
                AssertEqual(bobSubA.Nodes.length, 0, 'Frozen #5: Bob must NOT traverse Graph A');

                const bobPathA = await CanonGraphEngine.Instance.FindPathBetween(
                    graphA.Name,
                    { Concept: conceptA.Name },
                    { Concept: conceptA.Name },
                    {},
                    bob,
                    ctx.Provider,
                );
                AssertEqual(bobPathA.Status, 'GraphNotFound', 'Frozen #5: unauthorized graph returns GraphNotFound');

                const bobGraphsRv = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graphs', ExtraFilter: `ID = '${EscapeSQLString(graphA.ID)}'`, Fields: ['ID'], ResultType: 'simple' },
                    bob,
                );
                Assert(bobGraphsRv.Success && bobGraphsRv.Results.length === 0, 'Frozen #5: RLS must hide Graph A from Bob');

                const bobLinksRv = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Links', ExtraFilter: `GraphID = '${EscapeSQLString(graphA.ID)}'`, Fields: ['ID'], ResultType: 'simple' },
                    bob,
                );
                Assert(bobLinksRv.Success && bobLinksRv.Results.length === 0, 'Frozen #5: RLS must hide Graph A links from Bob');

                // Finding 298: MJ: Record Changes must hide Graph A link history from Bob
                const linksEntity = ctx.Provider.EntityByName('MJ: Graph Links')!;
                const bobRc = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Record Changes',
                        ExtraFilter: `EntityID = '${EscapeSQLString(linksEntity.ID)}' AND RecordID LIKE '%${EscapeSQLString(linkA.ID)}%'`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                    },
                    bob,
                );
                Assert(bobRc.Success && bobRc.Results.length === 0, 'Finding 298: Bob must see 0 Record Changes rows for unreadable Graph A links');

                // Frozen #6: Alice holds Approve on Graph A (succeeds) and Read-only on Graph B (refused)
                const aliceApprovedInA = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', alice);
                aliceApprovedInA.NewRecord();
                aliceApprovedInA.GraphID = graphA.ID;
                aliceApprovedInA.ConceptTypeID = seeds.ConceptTypeID;
                aliceApprovedInA.Name = `W3A3 Alice Approved A ${suffix}`;
                aliceApprovedInA.Description = 'Approved via per-graph Approve on Graph A';
                aliceApprovedInA.Status = 'Approved';
                aliceApprovedInA.Origin = 'Declared';
                const savedInA = await aliceApprovedInA.Save();
                if (savedInA) {
                    cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Concepts', aliceApprovedInA.ID);
                        const cleanupObj = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                        if (await cleanupObj.Load(aliceApprovedInA.ID)) {
                            await cleanupObj.Delete();
                        }
                    });
                }
                Assert(savedInA, `Frozen #6: Alice with Approve on Graph A must be allowed to approve in Graph A: ${aliceApprovedInA.LatestResult?.CompleteMessage}`);

                aliceApprovedInA.Status = 'Deprecated';
                Assert(await aliceApprovedInA.Save(), `Frozen #6: Alice with Approve on Graph A must be allowed to deprecate in Graph A: ${aliceApprovedInA.LatestResult?.CompleteMessage}`);

                const aliceDeniedInB = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', alice);
                aliceDeniedInB.NewRecord();
                aliceDeniedInB.GraphID = graphB.ID;
                aliceDeniedInB.ConceptTypeID = seeds.ConceptTypeID;
                aliceDeniedInB.Name = `W3A3 Alice Denied B ${suffix}`;
                aliceDeniedInB.Description = 'Must be refused in Graph B';
                aliceDeniedInB.Status = 'Approved';
                aliceDeniedInB.Origin = 'Declared';
                const savedInB = await aliceDeniedInB.Save();
                if (savedInB) {
                    cleanups.push(async () => {
                        await aliceDeniedInB.Delete();
                    });
                }
                Assert(!savedInB, 'Frozen #6: Alice with Approve only on Graph A MUST be refused approving in Graph B');

                const conceptB = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: graphB.ID,
                        Name: `W3A3 Concept B ${suffix}`,
                        Synonyms: '[]',
                        Description: 'Graph B concept',
                        Specification: 'Spec B',
                        Status: 'Approved',
                        Origin: 'Declared',
                        ChunkIDs: [],
                    },
                    cleanups,
                );
                const aliceEditB = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', alice);
                Assert(await aliceEditB.Load(conceptB.ID), 'Alice has Read on Graph B so Load() succeeds');
                aliceEditB.Status = 'Deprecated';
                Assert(!(await aliceEditB.Save()), 'Frozen #6: Alice MUST be refused deprecating a concept in Graph B');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunWave3Cleanups(BUNDLE, cleanups, failed);
            }
        },
    },

    // =========================================================================
    // W3A4: Frozen Test #10 + D31 PublishNonHumanApprovals + D43 + Audit Events
    // =========================================================================
    {
        Id: `${BUNDLE}.W3A4`,
        Name: 'W3A4: Frozen Test #10 + D31 + D43 + visibility audit events — Policy-approved Canon concepts stay source-bound while PublishNonHumanApprovals=false, publish when toggled true, and write Visibility Evaluation audit logs',
        Fn: async (ctx: IntegrationCheckContext) => {
            InstallWave3SecurityHooks();
            const cleanups: SecurityCleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

            try {
                const seeds = await GetWave3SeededIds(ctx);
                const canonGraph = await CreateWave3Graph(ctx, 'Canon', `w3a4-${suffix}`, cleanups);
                AssertEqual(canonGraph.PublishNonHumanApprovals, false, 'D31: PublishNonHumanApprovals must default to false');

                const srcID = await CreateWave3ContentSource(ctx, seeds, `w3a4-${suffix}`, cleanups);
                const artPrivate = await CreateArtifactWithChunk(ctx, seeds, srcID, `W3 D31 Private ${suffix}`, cleanups);
                const alice = await CreateRestrictedRoleAndUser(ctx, cleanups, {
                    Tag: `w3a4_alice_${suffix}`,
                    ReadEntities: W3_STANDARD_READ_ENTITIES,
                    GraphGrantIDs: [canonGraph.ID],
                });

                const policyToken = `D31_POLICY_${suffix}`;
                const orphanPolicyToken = `D43_ORPHAN_${suffix}`;

                const cPolicy = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: canonGraph.ID,
                        Name: policyToken,
                        Synonyms: '[]',
                        Description: `Policy approved ${policyToken}`,
                        Specification: `Spec ${policyToken}`,
                        Status: 'Approved',
                        Origin: 'Inferred',
                        ChunkIDs: [artPrivate.ChunkID],
                        ForceApprovalMode: 'Policy',
                    },
                    cleanups,
                );
                const cOrphanPolicy = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: canonGraph.ID,
                        Name: orphanPolicyToken,
                        Synonyms: '[]',
                        Description: `Zero-source policy approved ${orphanPolicyToken}`,
                        Specification: `Spec ${orphanPolicyToken}`,
                        Status: 'Approved',
                        Origin: 'Inferred',
                        ChunkIDs: [],
                        ForceApprovalMode: 'AI Reviewer',
                    },
                    cleanups,
                );

                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const conceptEntity = ctx.Provider.EntityByName('MJ: Graph Concepts')!;
                const refs = [cPolicy, cOrphanPolicy].map((c) => ({
                    EntityName: 'MJ: Graph Concepts',
                    EntityID: conceptEntity.ID,
                    RecordID: c.ID,
                }));

                const beforeVis = await ResolveVisibility(refs, alice.User, { Provider: ctx.Provider, Caller: `IT211.W3A4.${suffix}` });
                AssertEqual(beforeVis.get(FormatVisibilityNodeKey(refs[0], ctx.Provider))?.Outcome, 'Hidden', 'Frozen #10 / D31: Policy-approved concept stays hidden when PublishNonHumanApprovals=false');
                AssertEqual(beforeVis.get(FormatVisibilityNodeKey(refs[1], ctx.Provider))?.Outcome, 'Hidden', 'D43: 0-source AI Reviewer concept stays hidden from non-approver when PublishNonHumanApprovals=false');

                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const beforePlain = await rv.RunView<{ ID: string; Name: string }>(
                    { EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${EscapeSQLString(canonGraph.ID)}'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
                    alice.User,
                );
                Assert(beforePlain.Success && beforePlain.Results.length === 0, 'D31 + D7: plain RunView must return 0 rows while PublishNonHumanApprovals=false');

                // Finding 380 (D31): Agent runs (RunAsServerWork) and non-approvers MUST be refused toggling PublishNonHumanApprovals.
                canonGraph.PublishNonHumanApprovals = true;
                const savedInServerWork = await ServerOperationScopeManager.Instance.RunAsServerWork(() => canonGraph.Save());
                AssertEqual(savedInServerWork, false, 'Finding 380 / D31: agent run (RunAsServerWork) MUST be refused enabling PublishNonHumanApprovals');

                const aliceGraph = await ctx.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', alice.User);
                const aliceLoadedGraph = await aliceGraph.Load(canonGraph.ID);
                Assert(aliceLoadedGraph, 'Finding 380 / D31: Alice with Read on canonGraph must be able to load the graph before testing refusal');
                aliceGraph.PublishNonHumanApprovals = true;
                const aliceSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => aliceGraph.Save());
                AssertEqual(aliceSaved, false, 'Finding 380 / D31: non-approver MUST be refused enabling PublishNonHumanApprovals');

                // Direct person request from Owner enables PublishNonHumanApprovals cleanly
                canonGraph.PublishNonHumanApprovals = true;
                const enabledByOwner = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => canonGraph.Save());
                Assert(enabledByOwner, `Failed enabling PublishNonHumanApprovals: ${canonGraph.LatestResult?.CompleteMessage}`);
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const afterVis = await ResolveVisibility([refs[0]], alice.User, { Provider: ctx.Provider, Caller: `IT211.W3A4.After.${suffix}` });
                AssertEqual(afterVis.get(FormatVisibilityNodeKey(refs[0], ctx.Provider))?.Outcome, 'Allowed', 'D31: Policy-approved concept becomes Allowed once PublishNonHumanApprovals=true');

                const afterPlain = await rv.RunView<{ ID: string; Name: string }>(
                    { EntityName: 'MJ: Graph Concepts', ExtraFilter: `ID = '${EscapeSQLString(cPolicy.ID)}'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
                    alice.User,
                );
                Assert(
                    afterPlain.Success && afterPlain.Results.length === 1 && afterPlain.Results[0].Name === policyToken,
                    'D31 + D7: plain RunView returns Policy-approved concept once PublishNonHumanApprovals=true',
                );

                // Flush fire-and-forget visibility audit writes (Finding 352) before asserting the DB row
                await FlushPendingVisibilityAuditWrites();

                const auditTypeRes = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Audit Log Types',
                        ExtraFilter: `Name = '${EscapeSQLString(VISIBILITY_AUDIT_LOG_TYPE_NAME)}'`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(auditTypeRes.Success && auditTypeRes.Results.length === 1, `Seeded '${VISIBILITY_AUDIT_LOG_TYPE_NAME}' AuditLogType must exist`);
                const auditLogsRes = await rv.RunView<{ ID: string; Description: string | null; Details: string | null }>(
                    {
                        EntityName: 'MJ: Audit Logs',
                        ExtraFilter: `AuditLogTypeID = '${EscapeSQLString(auditTypeRes.Results[0].ID)}' AND Details LIKE '%IT211.W3A4.${EscapeSQLString(suffix)}%'`,
                        Fields: ['ID', 'Description', 'Details'],
                        MaxRows: 5,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(
                    auditLogsRes.Success && auditLogsRes.Results.length >= 1,
                    `ResolveVisibility must persist batched '${VISIBILITY_AUDIT_LOG_TYPE_NAME}' audit log row`,
                );
                for (const al of auditLogsRes.Results) {
                    cleanups.push(async () => {
                        await ExecDialectSQL(
                            ctx,
                            `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(al.ID)}'`,
                        );
                    });
                }
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunWave3Cleanups(BUNDLE, cleanups, failed);
            }
        },
    },

    // =========================================================================
    // W3A5: Real-DB Parity Matrix — RLS Filters vs Graph-Permission Equivalence + API Key
    // =========================================================================
    {
        Id: `${BUNDLE}.W3A5`,
        Name: 'W3A5: Real-DB parity matrix comparing UI: Accessible Graphs and Graph: Accessible Edges RLS against FilterReadableGraphs, CheckGraphPermission, preload edge cache, and ExplainEntity cold/warm across Owner, Admin, direct None deny, role grants, no grant, and API-key filters',
        Fn: async (ctx: IntegrationCheckContext) => {
            InstallWave3SecurityHooks();
            const cleanups: SecurityCleanupFn[] = [];
            const suffix = randomUUID().slice(0, 8);
            let failed = false;

            try {
                const seeds = await GetWave3SeededIds(ctx);
                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const describesRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Graph Edge Types', ExtraFilter: `Name = 'Describes'`, MaxRows: 1, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(describesRes.Success && describesRes.Results.length === 1, 'W3A5: Seeded Describes edge type required');
                const describesTypeId = describesRes.Results[0].ID;

                const g1 = await CreateWave3Graph(ctx, 'Canon', `w3a5-g1-${suffix}`, cleanups);
                g1.LoadMode = 'Preload';
                Assert(await g1.Save(), `W3A5: failed setting g1 LoadMode=Preload: ${g1.LatestResult?.CompleteMessage}`);
                const g2 = await CreateWave3Graph(ctx, 'Canon', `w3a5-g2-${suffix}`, cleanups);
                g2.LoadMode = 'Preload';
                Assert(await g2.Save(), `W3A5: failed setting g2 LoadMode=Preload: ${g2.LatestResult?.CompleteMessage}`);

                const c1 = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: g1.ID,
                        Name: `W3A5_C1_${suffix}`,
                        Synonyms: '[]',
                        Description: 'W3A5 Concept 1',
                        Specification: 'Spec 1',
                        Status: 'Approved',
                        Origin: 'Declared',
                        ChunkIDs: [],
                    },
                    cleanups,
                );
                const c2 = await CreateConceptWithSources(
                    ctx,
                    seeds,
                    {
                        GraphID: g2.ID,
                        Name: `W3A5_C2_${suffix}`,
                        Synonyms: '[]',
                        Description: 'W3A5 Concept 2',
                        Specification: 'Spec 2',
                        Status: 'Approved',
                        Origin: 'Declared',
                        ChunkIDs: [],
                    },
                    cleanups,
                );

                const companiesEntity = ctx.Provider.EntityByName('MJ: Companies')!;
                const entitiesMeta = ctx.Provider.EntityByName('MJ: Entities')!;
                const conceptsMeta = ctx.Provider.EntityByName('MJ: Graph Concepts')!;

                const createEdge = async (graphId: string, conceptId: string): Promise<MJGraphEdgeEntity> => {
                    const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                    edge.NewRecord();
                    edge.GraphID = graphId;
                    edge.EdgeTypeID = describesTypeId;
                    edge.SourceEntityID = entitiesMeta.ID;
                    edge.SourceRecordID = companiesEntity.ID;
                    edge.TargetEntityID = conceptsMeta.ID;
                    edge.TargetRecordID = conceptId;
                    edge.Weight = 1.0;
                    edge.Origin = 'Declared';
                    edge.Status = 'Approved';
                    Assert(await edge.Save(), `W3A5: failed saving Describes edge: ${edge.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Edges', edge.ID);
                        await edge.Delete();
                    });
                    return edge;
                };
                const e1 = await createEdge(g1.ID, c1.ID);
                const e2 = await createEdge(g2.ID, c2.ID);

                const rlsRes = await rv.RunView<{ ID: string; Name: string }>(
                    {
                        EntityName: 'MJ: Row Level Security Filters',
                        ExtraFilter: `Name IN ('UI: Accessible Graphs', 'Graph: Accessible Concepts', 'Graph: Accessible Edges', 'UI: Accessible Graph Links')`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(rlsRes.Success && rlsRes.Results.length === 4, `W3A5: expected all 4 Wave 3 RLS filters, got ${rlsRes.Results.length}`);
                const rlsByName = new Map(rlsRes.Results.map((r) => [r.Name, r.ID]));
                Assert(
                    UUIDsEqual(rlsByName.get('UI: Accessible Graphs'), UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID),
                    `W3A5: UI: Accessible Graphs ID mismatch: got ${rlsByName.get('UI: Accessible Graphs')}`,
                );
                Assert(
                    UUIDsEqual(rlsByName.get('Graph: Accessible Edges'), GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID),
                    `W3A5: Graph: Accessible Edges ID mismatch: got ${rlsByName.get('Graph: Accessible Edges')}`,
                );

                cleanups.push(async () => {
                    await ctx.Provider.Refresh();
                });

                const rlsByEntity: Record<string, string | undefined> = {
                    'MJ: Graphs': rlsByName.get('UI: Accessible Graphs'),
                    'MJ: Graph Concepts': rlsByName.get('Graph: Accessible Concepts'),
                    'MJ: Graph Edges': rlsByName.get('Graph: Accessible Edges'),
                    'MJ: Graph Links': rlsByName.get('UI: Accessible Graph Links'),
                };
                const roleEntities = [
                    'MJ: Graphs',
                    'MJ: Graph Concepts',
                    'MJ: Graph Edges',
                    'MJ: Graph Links',
                    'MJ: Graph Types',
                    'MJ: Graph Concept Types',
                    'MJ: Graph Edge Types',
                    'MJ: Graph Edge Type Endpoints',
                    'MJ: Entities',
                    'MJ: Companies',
                ];

                const bindRolePermissions = async (roleId: string, roleName: string, applyRls = true): Promise<void> => {
                    for (const entName of roleEntities) {
                        const ent = ctx.Provider.EntityByName(entName)!;
                        const ep = await ctx.Provider.GetEntityObject<MJEntityPermissionEntity>('MJ: Entity Permissions', ctx.User);
                        ep.NewRecord();
                        ep.EntityID = ent.ID;
                        ep.RoleID = roleId;
                        ep.CanRead = true;
                        ep.CanCreate = false;
                        ep.CanUpdate = false;
                        ep.CanDelete = false;
                        const rlsId = applyRls ? rlsByEntity[entName] : undefined;
                        if (rlsId) {
                            ep.ReadRLSFilterID = rlsId;
                        }
                        Assert(await ep.Save(), `W3A5: failed saving EntityPermission '${entName}' for '${roleName}': ${ep.LatestResult?.CompleteMessage}`);
                        cleanups.push(async () => {
                            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Entity Permissions', ep.ID);
                            await ep.Delete();
                        });
                    }
                };

                const createRoleWithPermissions = async (name: string, applyRls = true): Promise<MJRoleEntity> => {
                    const role = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
                    role.NewRecord();
                    role.Name = name;
                    role.Description = applyRls
                        ? 'Temporary W3A5 per-graph RLS role (safe to delete)'
                        : 'Temporary W3A5 unfiltered entity-read role (safe to delete)';
                    Assert(await role.Save(), `W3A5: failed creating role '${name}': ${role.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Roles', role.ID);
                        await role.Delete();
                    });
                    await bindRolePermissions(role.ID, role.Name, applyRls);
                    return role;
                };
                const createRlsRole = (name: string): Promise<MJRoleEntity> => createRoleWithPermissions(name, true);

                const createUserWithRoles = async (tag: string, roles: Array<{ ID: string; Name: string }>): Promise<UserInfo> => {
                    const u = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
                    u.NewRecord();
                    u.Name = `it-w3a5-${tag}-${suffix}`;
                    u.FirstName = 'IT';
                    u.LastName = tag;
                    u.Email = `it-w3a5-${tag}-${suffix}@integration.test`;
                    u.Type = 'User';
                    u.IsActive = true;
                    Assert(await u.Save(), `W3A5: failed creating user '${tag}': ${u.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForUser(ctx, u.ID);
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', u.ID);
                        await u.Delete();
                    });
                    for (const role of roles) {
                        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
                        ur.NewRecord();
                        ur.UserID = u.ID;
                        ur.RoleID = role.ID;
                        Assert(await ur.Save(), `W3A5: failed linking role '${role.Name}': ${ur.LatestResult?.CompleteMessage}`);
                        cleanups.push(async () => {
                            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', ur.ID);
                            await ur.Delete();
                        });
                    }
                    return new UserInfo(ctx.Provider, {
                        ID: u.ID,
                        Name: u.Name,
                        Email: u.Email,
                        Type: 'User',
                        IsActive: true,
                        UserRoles: roles.map((r) => new UserRoleInfo({ UserID: u.ID, RoleID: r.ID, Role: r.Name })),
                    });
                };

                const grantGraphRole = async (graphId: string, roleId: string, level: MJGraphPermissionEntity['PermissionLevel']) => {
                    const gp = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                    gp.NewRecord();
                    gp.GraphID = graphId;
                    gp.RoleID = roleId;
                    gp.UserID = null;
                    gp.PermissionLevel = level;
                    Assert(await gp.Save(), `W3A5: failed saving role grant ${level}: ${gp.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Permissions', gp.ID);
                        await gp.Delete();
                    });
                };

                const grantGraphUser = async (graphId: string, userId: string, level: MJGraphPermissionEntity['PermissionLevel']) => {
                    const gp = await ctx.Provider.GetEntityObject<MJGraphPermissionEntity>('MJ: Graph Permissions', ctx.User);
                    gp.NewRecord();
                    gp.GraphID = graphId;
                    gp.RoleID = null;
                    gp.UserID = userId;
                    gp.PermissionLevel = level;
                    Assert(await gp.Save(), `W3A5: failed saving user grant ${level}: ${gp.LatestResult?.CompleteMessage}`);
                    cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Permissions', gp.ID);
                        await gp.Delete();
                    });
                };

                const denyGraphUser = async (graphId: string, userId: string) => grantGraphUser(graphId, userId, 'None');

                const roleNoGrant = await createRlsRole(`IT_w3a5_none_${suffix}`);
                const roleUnfiltered = await createRoleWithPermissions(`IT_w3a5_unfiltered_${suffix}`, false);
                const roleReadG1 = await createRlsRole(`IT_w3a5_read_${suffix}`);
                const roleUseG1 = await createRlsRole(`IT_w3a5_use_${suffix}`);
                const roleApproveG1 = await createRlsRole(`IT_w3a5_approve_${suffix}`);
                const roleReadBoth = await createRlsRole(`IT_w3a5_both_${suffix}`);

                await grantGraphRole(g1.ID, roleReadG1.ID, 'Read');
                await grantGraphRole(g1.ID, roleUseG1.ID, 'Use');
                await grantGraphRole(g1.ID, roleApproveG1.ID, 'Approve');
                await grantGraphRole(g1.ID, roleReadBoth.ID, 'Read');
                await grantGraphRole(g2.ID, roleReadBoth.ID, 'Read');

                const noGrantUser = await createUserWithRoles('nogrant', [{ ID: roleNoGrant.ID, Name: roleNoGrant.Name }]);
                const directUserRead = await createUserWithRoles('userread', [{ ID: roleNoGrant.ID, Name: roleNoGrant.Name }]);
                await grantGraphUser(g1.ID, directUserRead.ID, 'Read');
                const directUserUse = await createUserWithRoles('useruse', [{ ID: roleNoGrant.ID, Name: roleNoGrant.Name }]);
                await grantGraphUser(g1.ID, directUserUse.ID, 'Use');
                const mixedUnfilteredUser = await createUserWithRoles('mixed', [
                    { ID: roleUnfiltered.ID, Name: roleUnfiltered.Name },
                    { ID: roleReadG1.ID, Name: roleReadG1.Name },
                ]);
                const exemptFullAccessUser = await createUserWithRoles('exempt', [
                    { ID: roleUnfiltered.ID, Name: roleUnfiltered.Name },
                ]);
                await grantGraphUser(g1.ID, exemptFullAccessUser.ID, 'Read');
                await grantGraphUser(g2.ID, exemptFullAccessUser.ID, 'Read');
                const readUser = await createUserWithRoles('read', [{ ID: roleReadG1.ID, Name: roleReadG1.Name }]);
                const useUser = await createUserWithRoles('use', [{ ID: roleUseG1.ID, Name: roleUseG1.Name }]);
                const approveUser = await createUserWithRoles('approve', [{ ID: roleApproveG1.ID, Name: roleApproveG1.Name }]);
                const directDenyUser = await createUserWithRoles('directdeny', [{ ID: roleReadBoth.ID, Name: roleReadBoth.Name }]);
                await denyGraphUser(g2.ID, directDenyUser.ID);

                // Admin role: SQL RLS filters match exact admin role names ('Administration', 'Admin',
                // 'System Administrator', 'Administrator'). Never omit DB parity silently: pick the first
                // unused name on the list to create a temporary non-exempt RLS-bound role (or reuse one that
                // already carries the exact Graph RLS bindings), and fail loudly if DB parity cannot run.
                const adminCandidateNames = ['Administration', 'Admin', 'System Administrator', 'Administrator'] as const;
                const existingAdminRolesRes = await rv.RunView<{ ID: string; Name: string }>(
                    {
                        EntityName: 'MJ: Roles',
                        ExtraFilter: `Name IN ('Administration', 'Admin', 'System Administrator', 'Administrator')`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(existingAdminRolesRes.Success, `W3A5: failed querying existing admin roles: ${existingAdminRolesRes.ErrorMessage}`);
                const existingByLowerName = new Map(existingAdminRolesRes.Results.map((r) => [r.Name.trim().toLowerCase(), r]));
                let adminRoleInfo: { ID: string; Name: string } | null = null;
                for (const candidateName of adminCandidateNames.slice(0, 3)) {
                    if (!existingByLowerName.has(candidateName.toLowerCase())) {
                        const tempAdminRole = await createRlsRole(candidateName);
                        adminRoleInfo = { ID: tempAdminRole.ID, Name: tempAdminRole.Name };
                        break;
                    }
                }
                if (!adminRoleInfo) {
                    const graphsEnt = ctx.Provider.EntityByName('MJ: Graphs')!;
                    const edgesEnt = ctx.Provider.EntityByName('MJ: Graph Edges')!;
                    const gPermsByRole = GroupByUUID(
                        graphsEnt.Permissions.filter((p) => !p.IsDeny && p.CanRead && UUIDsEqual(p.ReadRLSFilterID, UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID)),
                        (p) => p.RoleID ?? '',
                    );
                    const gUnfilteredByRole = GroupByUUID(
                        graphsEnt.Permissions.filter((p) => !p.IsDeny && p.CanRead && !p.ReadRLSFilterID),
                        (p) => p.RoleID ?? '',
                    );
                    const ePermsByRole = GroupByUUID(
                        edgesEnt.Permissions.filter((p) => !p.IsDeny && p.CanRead && UUIDsEqual(p.ReadRLSFilterID, GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID)),
                        (p) => p.RoleID ?? '',
                    );
                    const eUnfilteredByRole = GroupByUUID(
                        edgesEnt.Permissions.filter((p) => !p.IsDeny && p.CanRead && !p.ReadRLSFilterID),
                        (p) => p.RoleID ?? '',
                    );
                    for (const existingRole of existingAdminRolesRes.Results) {
                        const graphsRlsBound = (gPermsByRole.Get(existingRole.ID)?.length ?? 0) > 0 && (gUnfilteredByRole.Get(existingRole.ID)?.length ?? 0) === 0;
                        const edgesRlsBound = (ePermsByRole.Get(existingRole.ID)?.length ?? 0) > 0 && (eUnfilteredByRole.Get(existingRole.ID)?.length ?? 0) === 0;
                        if (graphsRlsBound && edgesRlsBound) {
                            adminRoleInfo = existingRole;
                            break;
                        }
                    }
                }
                Assert(
                    adminRoleInfo != null,
                    'W3A5: DB parity for Admin-direct-None-deny requires a non-exempt RLS-bound admin role (none of Administration/Admin/System Administrator was unused and no existing admin role carries strict Graph RLS bindings)',
                );
                const resolvedAdminRole = adminRoleInfo!;
                const adminAllowedUser = await createUserWithRoles('adminok', [resolvedAdminRole]);
                const adminDeniedUser = await createUserWithRoles('admindny', [resolvedAdminRole]);
                await denyGraphUser(g2.ID, adminDeniedUser.ID);

                // Temporary RLS filters to simulate API-key row filters narrowing reads to g1 only.
                const apiGraphFilter = await ctx.Provider.GetEntityObject<MJRowLevelSecurityFilterEntity>(
                    'MJ: Row Level Security Filters',
                    ctx.User,
                );
                apiGraphFilter.NewRecord();
                apiGraphFilter.Name = `IT_W3A5_API_G1_${suffix}`;
                apiGraphFilter.Description = 'Temporary W3A5 API-key graph filter (safe to delete)';
                apiGraphFilter.FilterText = `${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(g1.ID)}'`;
                Assert(await apiGraphFilter.Save(), `W3A5: failed saving API graph filter: ${apiGraphFilter.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Row Level Security Filters', apiGraphFilter.ID);
                    await apiGraphFilter.Delete();
                });

                const apiEdgeFilter = await ctx.Provider.GetEntityObject<MJRowLevelSecurityFilterEntity>(
                    'MJ: Row Level Security Filters',
                    ctx.User,
                );
                apiEdgeFilter.NewRecord();
                apiEdgeFilter.Name = `IT_W3A5_API_E1_${suffix}`;
                apiEdgeFilter.Description = 'Temporary W3A5 API-key edge filter (safe to delete)';
                apiEdgeFilter.FilterText = `${QuoteIdent(ctx, 'GraphID')} = '${EscapeSQLString(g1.ID)}'`;
                Assert(await apiEdgeFilter.Save(), `W3A5: failed saving API edge filter: ${apiEdgeFilter.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => {
                    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Row Level Security Filters', apiEdgeFilter.ID);
                    await apiEdgeFilter.Delete();
                });

                await ctx.Provider.Refresh();
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const bothUserBase = await createUserWithRoles('apikeybase', [{ ID: roleReadBoth.ID, Name: roleReadBoth.Name }]);
                const graphsMeta = ctx.Provider.EntityByName('MJ: Graphs')!;
                const edgesMeta = ctx.Provider.EntityByName('MJ: Graph Edges')!;
                const apiKeyBindings: APIKeyRowFilterBinding[] = [
                    { EntityID: graphsMeta.ID, PermissionType: EntityPermissionType.Read, FilterID: apiGraphFilter.ID },
                    { EntityID: edgesMeta.ID, PermissionType: EntityPermissionType.Read, FilterID: apiEdgeFilter.ID },
                ];
                const apiKeyUser = new UserInfo(ctx.Provider, {
                    ...bothUserBase,
                    UserRoles: bothUserBase.UserRoles,
                    APIKeyRowFilters: apiKeyBindings,
                });
                const exemptApiKeyUser = new UserInfo(ctx.Provider, {
                    ...exemptFullAccessUser,
                    UserRoles: exemptFullAccessUser.UserRoles,
                    APIKeyRowFilters: apiKeyBindings,
                });

                // Warm preload edge caches on BOTH g1 and g2 as Owner BEFORE testing restricted/denied callers.
                const seedNode = { EntityName: 'MJ: Entities', RecordID: companiesEntity.ID };
                const warmup1 = await GraphEngine.Instance.Subgraph(g1.Name, [seedNode], { Depth: 1, EdgeTypes: ['Describes'] }, ctx.User, ctx.Provider);
                const warmup2 = await GraphEngine.Instance.Subgraph(g2.Name, [seedNode], { Depth: 1, EdgeTypes: ['Describes'] }, ctx.User, ctx.Provider);
                Assert(warmup1.Edges.some((e) => UUIDsEqual(e.ID, e1.ID)), 'W3A5: Owner warmup must load e1 into preload cache');
                Assert(warmup2.Edges.some((e) => UUIDsEqual(e.ID, e2.ID)), 'W3A5: Owner warmup must load e2 into preload cache');

                const normalizeSortedIds = (ids: readonly string[]) => Array.from(new Set(ids.map((id) => id.toLowerCase()))).sort();

                const assertParity = async (
                    label: string,
                    principal: UserInfo,
                    expectedGraphs: readonly string[],
                    expectedEdges: readonly string[],
                ): Promise<void> => {
                    const expectedGraphJson = JSON.stringify(normalizeSortedIds(expectedGraphs));
                    const expectedEdgeJson = JSON.stringify(normalizeSortedIds(expectedEdges));

                    const inCodeGraphs = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs([g1.Name, g2.Name], principal, {
                        Provider: ctx.Provider,
                    });
                    const inCodeGraphJson = JSON.stringify(normalizeSortedIds(inCodeGraphs.map((g) => g.ID)));

                    const inCodeEdges: string[] = [];
                    for (const gName of [g1.Name, g2.Name]) {
                        const sub = await GraphEngine.Instance.Subgraph(gName, [seedNode], { Depth: 1, EdgeTypes: ['Describes'] }, principal, ctx.Provider);
                        for (const e of sub.Edges) {
                            if (UUIDsEqual(e.ID, e1.ID) || UUIDsEqual(e.ID, e2.ID)) {
                                inCodeEdges.push(e.ID);
                            }
                        }
                    }
                    const inCodeEdgeJson = JSON.stringify(normalizeSortedIds(inCodeEdges));

                    const dbGraphsRes = await rv.RunView<{ ID: string }>(
                        {
                            EntityName: 'MJ: Graphs',
                            ExtraFilter: `ID IN ('${EscapeSQLString(g1.ID)}', '${EscapeSQLString(g2.ID)}')`,
                            Fields: ['ID'],
                            ResultType: 'simple',
                        },
                        principal,
                    );
                    Assert(dbGraphsRes.Success, `W3A5 ${label}: DB RunView MJ: Graphs failed: ${dbGraphsRes.ErrorMessage}`);
                    const dbGraphJson = JSON.stringify(normalizeSortedIds(dbGraphsRes.Results.map((r) => r.ID)));
                    AssertEqual(
                        dbGraphJson,
                        inCodeGraphJson,
                        `W3A5 ${label}: DB RLS MJ: Graphs diverged from ResolveReadableActiveGraphs`,
                    );
                    AssertEqual(inCodeGraphJson, expectedGraphJson, `W3A5 ${label}: ResolveReadableActiveGraphs mismatch`);

                    const dbEdgesRes = await rv.RunView<{ ID: string }>(
                        {
                            EntityName: 'MJ: Graph Edges',
                            ExtraFilter: `ID IN ('${EscapeSQLString(e1.ID)}', '${EscapeSQLString(e2.ID)}')`,
                            Fields: ['ID'],
                            ResultType: 'simple',
                        },
                        principal,
                    );
                    Assert(dbEdgesRes.Success, `W3A5 ${label}: DB RunView MJ: Graph Edges failed: ${dbEdgesRes.ErrorMessage}`);
                    const dbEdgeJson = JSON.stringify(normalizeSortedIds(dbEdgesRes.Results.map((r) => r.ID)));
                    AssertEqual(
                        dbEdgeJson,
                        inCodeEdgeJson,
                        `W3A5 ${label}: DB RLS MJ: Graph Edges diverged from GraphEngine.Subgraph`,
                    );
                    AssertEqual(inCodeEdgeJson, expectedEdgeJson, `W3A5 ${label}: GraphEngine.Subgraph edges mismatch`);
                };

                await assertParity('Owner', ctx.User, [g1.ID, g2.ID], [e1.ID, e2.ID]);
                await assertParity('Admin-allowed', adminAllowedUser, [g1.ID, g2.ID], [e1.ID, e2.ID]);
                await assertParity('Admin-direct-None-deny', adminDeniedUser, [g1.ID], [e1.ID]);
                await assertParity('Direct-None-deny-over-role-Read', directDenyUser, [g1.ID], [e1.ID]);
                await assertParity('Direct-user-Read-no-role-grant', directUserRead, [g1.ID], [e1.ID]);
                await assertParity('Direct-user-Use-no-role-grant', directUserUse, [g1.ID], [e1.ID]);
                await assertParity('Role-Read', readUser, [g1.ID], [e1.ID]);
                await assertParity('Role-Use', useUser, [g1.ID], [e1.ID]);
                await assertParity('Role-Approve', approveUser, [g1.ID], [e1.ID]);
                await assertParity('No-grant', noGrantUser, [], []);
                await assertParity('API-key-filter', apiKeyUser, [g1.ID], [e1.ID]);

                // Non-Owner, non-Admin caller exempt from RLS via unfiltered entity-read role:
                // EntityReadRLSMatchesFilterOnly rejects the exemption (strict), while graph-permission
                // equivalence on graph lookup and preload edges admits exempt principals without an API-key
                // row filter and matches DB.
                AssertEqual(
                    graphsMeta.UserExemptFromRowLevelSecurity(exemptFullAccessUser, EntityPermissionType.Read),
                    true,
                    'W3A5 Exempt-unfiltered-role: expected MJ: Graphs RLS exemption',
                );
                AssertEqual(
                    EntityReadRLSMatchesFilterOnly(graphsMeta, exemptFullAccessUser, UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID),
                    false,
                    'W3A5 Exempt-unfiltered-role: EntityReadRLSMatchesFilterOnly MUST reject exempt user',
                );
                AssertEqual(
                    EntityReadRLSExemptOrMatchesFilterOnly(graphsMeta, exemptFullAccessUser, UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID),
                    true,
                    'W3A5 Exempt-unfiltered-role: EntityReadRLSExemptOrMatchesFilterOnly MUST admit exempt user without API-key filter',
                );
                AssertEqual(
                    EntityReadRLSExemptOrMatchesFilterOnly(edgesMeta, exemptFullAccessUser, GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID),
                    true,
                    'W3A5 Exempt-unfiltered-role: EntityReadRLSExemptOrMatchesFilterOnly MUST admit exempt user on MJ: Graph Edges',
                );
                await assertParity('Exempt-unfiltered-role', exemptFullAccessUser, [g1.ID, g2.ID], [e1.ID, e2.ID]);

                // Exempt user carrying an API-key row filter MUST fail EntityReadRLSExemptOrMatchesFilterOnly and match DB.
                AssertEqual(
                    EntityReadRLSExemptOrMatchesFilterOnly(graphsMeta, exemptApiKeyUser, UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID),
                    false,
                    'W3A5 Exempt-with-API-key-filter: EntityReadRLSExemptOrMatchesFilterOnly MUST reject API-key filtered exempt user on MJ: Graphs',
                );
                AssertEqual(
                    EntityReadRLSExemptOrMatchesFilterOnly(edgesMeta, exemptApiKeyUser, GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID),
                    false,
                    'W3A5 Exempt-with-API-key-filter: EntityReadRLSExemptOrMatchesFilterOnly MUST reject API-key filtered exempt user on MJ: Graph Edges',
                );
                await assertParity('Exempt-with-API-key-filter', exemptApiKeyUser, [g1.ID], [e1.ID]);

                // Mixed user holding BOTH an unfiltered role and an RLS-bound role: SQL RLS is lifted on DB
                // (`UserExemptFromRowLevelSecurity === true`), so EntityReadRLSMatchesFilterOnly MUST turn
                // this user away, EntityReadRLSExemptOrMatchesFilterOnly admits graph-permission equivalence
                // cleanly, and per-graph permissions restrict ResolveReadableActiveGraphs/Subgraph identically (g1 only).
                AssertEqual(
                    graphsMeta.UserExemptFromRowLevelSecurity(mixedUnfilteredUser, EntityPermissionType.Read),
                    true,
                    'W3A5 Mixed-unfiltered-and-RLS-role: expected MJ: Graphs RLS exemption',
                );
                AssertEqual(
                    edgesMeta.UserExemptFromRowLevelSecurity(mixedUnfilteredUser, EntityPermissionType.Read),
                    true,
                    'W3A5 Mixed-unfiltered-and-RLS-role: expected MJ: Graph Edges RLS exemption',
                );
                AssertEqual(
                    EntityReadRLSMatchesFilterOnly(graphsMeta, mixedUnfilteredUser, UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID),
                    false,
                    'W3A5 Mixed-unfiltered-and-RLS-role: EntityReadRLSMatchesFilterOnly MUST reject exempt user on MJ: Graphs',
                );
                AssertEqual(
                    EntityReadRLSMatchesFilterOnly(edgesMeta, mixedUnfilteredUser, GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID),
                    false,
                    'W3A5 Mixed-unfiltered-and-RLS-role: EntityReadRLSMatchesFilterOnly MUST reject exempt user on MJ: Graph Edges',
                );
                AssertEqual(
                    EntityReadRLSExemptOrMatchesFilterOnly(graphsMeta, mixedUnfilteredUser, UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID),
                    true,
                    'W3A5 Mixed-unfiltered-and-RLS-role: EntityReadRLSExemptOrMatchesFilterOnly MUST admit exempt mixed user on MJ: Graphs',
                );
                AssertEqual(
                    EntityReadRLSExemptOrMatchesFilterOnly(edgesMeta, mixedUnfilteredUser, GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID),
                    true,
                    'W3A5 Mixed-unfiltered-and-RLS-role: EntityReadRLSExemptOrMatchesFilterOnly MUST admit exempt mixed user on MJ: Graph Edges',
                );
                const mixedDbGraphsRes = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Graphs',
                        ExtraFilter: `ID IN ('${EscapeSQLString(g1.ID)}', '${EscapeSQLString(g2.ID)}')`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                    },
                    mixedUnfilteredUser,
                );
                Assert(mixedDbGraphsRes.Success, `W3A5 Mixed: DB RunView MJ: Graphs failed: ${mixedDbGraphsRes.ErrorMessage}`);
                AssertEqual(
                    JSON.stringify(normalizeSortedIds(mixedDbGraphsRes.Results.map((r) => r.ID))),
                    JSON.stringify(normalizeSortedIds([g1.ID, g2.ID])),
                    'W3A5 Mixed: unfiltered role exempts SQL RLS on MJ: Graphs',
                );
                const mixedDbEdgesRes = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Graph Edges',
                        ExtraFilter: `ID IN ('${EscapeSQLString(e1.ID)}', '${EscapeSQLString(e2.ID)}')`,
                        Fields: ['ID'],
                        ResultType: 'simple',
                    },
                    mixedUnfilteredUser,
                );
                Assert(mixedDbEdgesRes.Success, `W3A5 Mixed: DB RunView MJ: Graph Edges failed: ${mixedDbEdgesRes.ErrorMessage}`);
                AssertEqual(
                    JSON.stringify(normalizeSortedIds(mixedDbEdgesRes.Results.map((r) => r.ID))),
                    JSON.stringify(normalizeSortedIds([e1.ID, e2.ID])),
                    'W3A5 Mixed: unfiltered role exempts SQL RLS on MJ: Graph Edges',
                );
                const mixedInCodeGraphs = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs([g1.Name, g2.Name], mixedUnfilteredUser, {
                    Provider: ctx.Provider,
                });
                AssertEqual(
                    JSON.stringify(normalizeSortedIds(mixedInCodeGraphs.map((g) => g.ID))),
                    JSON.stringify(normalizeSortedIds([g1.ID])),
                    'W3A5 Mixed: ResolveReadableActiveGraphs must still enforce per-graph permissions (g1 only)',
                );
                const mixedAuditedGraphs = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs([g1.Name, g2.Name], mixedUnfilteredUser, {
                    Provider: ctx.Provider,
                    AuditCollector: new Map(),
                });
                AssertEqual(
                    JSON.stringify(normalizeSortedIds(mixedAuditedGraphs.map((g) => g.ID))),
                    JSON.stringify(normalizeSortedIds([g1.ID])),
                    'W3A5 Mixed: ResolveReadableActiveGraphs full audited filter path must match graph-permission equivalence result (g1 only)',
                );
                const mixedInCodeEdges: string[] = [];
                for (const gName of [g1.Name, g2.Name]) {
                    const sub = await GraphEngine.Instance.Subgraph(gName, [seedNode], { Depth: 1, EdgeTypes: ['Describes'] }, mixedUnfilteredUser, ctx.Provider);
                    for (const e of sub.Edges) {
                        if (UUIDsEqual(e.ID, e1.ID) || UUIDsEqual(e.ID, e2.ID)) {
                            mixedInCodeEdges.push(e.ID);
                        }
                    }
                }
                AssertEqual(
                    JSON.stringify(normalizeSortedIds(mixedInCodeEdges)),
                    JSON.stringify(normalizeSortedIds([e1.ID])),
                    'W3A5 Mixed: GraphEngine.Subgraph must still enforce per-graph permissions (e1 only)',
                );

                // Non-admin ExplainEntity cold vs warm output must be byte-identical across preload & concept caches.
                await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const coldExplain = await CanonGraphEngine.Instance.ExplainEntity('MJ: Companies', readUser, {
                    GraphNames: [g1.Name, g2.Name],
                    Provider: ctx.Provider,
                });
                const warmExplain = await CanonGraphEngine.Instance.ExplainEntity('MJ: Companies', readUser, {
                    GraphNames: [g1.Name, g2.Name],
                    Provider: ctx.Provider,
                });
                Assert(
                    coldExplain.DescribedConcepts.some((c) => UUIDsEqual(c.RecordID, c1.ID)) &&
                        !coldExplain.DescribedConcepts.some((c) => UUIDsEqual(c.RecordID, c2.ID)),
                    'W3A5: non-admin ExplainEntity must include G1 concept and exclude G2 concept',
                );
                AssertEqual(
                    JSON.stringify(warmExplain),
                    JSON.stringify(coldExplain),
                    'W3A5: non-admin ExplainEntity cold vs warm output must be identical',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunWave3Cleanups(BUNDLE, cleanups, failed);
            }
        },
    },
    ...CanonApplicationSettingsRlsChecks,
];

for (const check of CanonWave3AccessControlChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
