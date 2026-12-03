/**
 * @fileoverview Integration check bundle `'canon-wave3-access-control'` (`IT211`) — Real-database
 * deterministic security checks for Canon Factory Run Wave 3 ("Tests that cannot be traded away"
 * #1–#6, #10 + D6, D7, D31, D43, Finding 298, and batched `'Visibility Evaluation'` audit logs)
 * running on BOTH SQL Server and PostgreSQL as restricted non-Owner users.
 */

import { randomUUID } from 'node:crypto';
import {
    FlushPendingVisibilityAuditWrites,
    FormatVisibilityNodeKey,
    ResolveVisibility,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    UserRoleInfo,
    VISIBILITY_AUDIT_LOG_TYPE_NAME,
} from '@memberjunction/core';
import {
    CanonGraphEngine,
    GetRegisteredGraphExpansionService,
    GraphEngine,
    MJCompanyEntity,
    MJEntityPermissionEntity,
    MJGraphConceptEntity,
    MJGraphEntity,
    MJGraphLinkEntity,
    MJGraphPermissionEntity,
    MJRoleEntity,
    MJUserEntity,
    MJUserRoleEntity,
    NeutralGraphNodeLabel,
    RegisterGraphExpansionService,
} from '@memberjunction/core-entities';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams } from '@memberjunction/actions-base';
import { SearchEngine } from '@memberjunction/search-engine';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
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

                const alice = await CreateRestrictedRoleAndUser(ctx, cleanups, {
                    Tag: `w3a1_alice_${suffix}`,
                    ReadEntities: W3_STANDARD_READ_ENTITIES,
                    RlsFiltersByEntity: { 'MJ: Companies': companyRlsFilter },
                    GraphGrantIDs: [graph.ID],
                });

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
];

for (const check of CanonWave3AccessControlChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
