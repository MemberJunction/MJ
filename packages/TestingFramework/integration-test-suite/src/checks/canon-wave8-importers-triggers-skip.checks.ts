/**
 * @fileoverview Canon Wave 8 Dual-DB Integration Test Bundle (`IT228`):
 * - **W8_1**: Slices 8.1 & 8.4 — Portable Canon Bundle export/import (`MJ#6811`), W3C SKOS import,
 *   and Apache Ossie `0.1.1` import (dry run by default, writes ONLY `Proposed` rows through the
 *   one ledger, validates against `MJ: Graph Edge Type Endpoints`, refuses invalid Ossie schema).
 * - **W8_2**: Slice 8.2 — Canon Metric Threshold Triggers (`MJ: Graph Metric Triggers` +
 *   `MJ: Graph Metric Trigger Events`): A61 server `GraphID` derivation, `#7191 ADV-4` PG
 *   case-insensitive duplicate trigger-name check, threshold breach -> ONE `Breached` (`Open`) event,
 *   cooldown suppression, A60 `Graph.AcknowledgeMetricTriggerEvent` Remote Operation, recovery ->
 *   `Recovered` (`Resolved`, S13/S19), and A55 per-graph Read isolation.
 * - **W8_3**: Slice 8.3 (D40) — Skip Canon Context Resolver Bridge (`BuildSkipCanonContextPayload`)
 *   delivering status-labelled concepts + `NO_MATCH` + `AMBIGUOUS_CONCEPT` + `ACCESS_DENIED`.
 */

import { randomUUID } from 'node:crypto';
import {
    CompositeKey,
    type DatabaseProviderBase,
    DispatchRemoteOperationInProcess,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    UserRoleInfo,
} from '@memberjunction/core';
import {
    ActionEngineServer,
} from '@memberjunction/actions';
import { RunActionParams } from '@memberjunction/actions-base';
import {
    APACHE_OSSIE_PINNED_SPEC_VERSION,
    ApacheOssieCanonImporter,
    CanonBundleImporter,
    CanonGraphEngine,
    ExportCanonGraphBundle,
    GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION,
    GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
    GRAPH_METRIC_TRIGGERS_ENTITY,
    GraphEngine,
    MJAIAgentLearningCycleProposalEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphMetricTriggerEntity,
    MJGraphMetricTriggerEventEntity,
    MJQueryEntity,
    MJQueryPermissionEntity,
    MJRoleEntity,
    MJScheduledJobEntity,
    MJScheduledJobRunEntity,
    MJUserNotificationEntity,
    MJUserRoleEntity,
    MJUserSettingEntity,
    PROPOSAL_LEDGER_ENTITY,
    QueryEngine,
    RunCanonTaxonomyImport,
    SettleCanonProposal,
    SkosCanonImporter,
    type GraphAcknowledgeMetricTriggerEventInput,
    type GraphAcknowledgeMetricTriggerEventOutput,
    type ISemanticConceptSearchProvider,
} from '@memberjunction/core-entities';
import {
    GRAPH_TRIGGER_IMMUTABLE_SCOPE_ERROR,
    GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR,
    LoadGraphMetricTriggerServerGuards,
} from '@memberjunction/core-entities-server';
import { BuildSkipCanonContextPayload } from '@memberjunction/ai-agents';
import { EvaluateCanonMetricTriggersForGraph } from '@memberjunction/core-actions';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    DeleteRecordChangesForEntityRecord,
    ExecDialectSQL,
    IsPostgresProvider,
    QuoteIdent,
    QuoteTable,
} from './canon-wave2-security.fixtures';
import { FixtureQuerySaveOptions } from './query-fixture-save-options';
import {
    CleanupWave5Fixtures,
    CreateWave5Concept,
    CreateWave5Graph,
    CreateWave5TeardownTracker,
    CreateWave5User,
    GrantWave5GraphPermission,
    ResolveWave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';

const BUNDLE = 'canon-wave8-importers-triggers-skip';

async function checkW8_1_ImportersAndBundles(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = randomUUID().slice(0, 8);
    const tracker: Wave5TeardownTracker = CreateWave5TeardownTracker();
    const writtenProposalIds: string[] = [];
    let failed = false;
    try {
        const lookups = await ResolveWave5Lookups(ctx);
        const sourceGraph = await CreateWave5Graph(ctx, lookups, `W8 Source Graph ${suffix}`, tracker);
        const targetGraph = await CreateWave5Graph(ctx, lookups, `W8 Target Graph ${suffix}`, tracker);

        await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: sourceGraph.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Gross Margin ${suffix}`,
                Status: 'Approved',
                Origin: 'Declared',
                Description: 'Revenue minus COGS divided by revenue.',
            },
            tracker,
        );
        await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: sourceGraph.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Operating Expense ${suffix}`,
                Status: 'Approved',
                Origin: 'Declared',
                Description: 'Non-COGS operating costs.',
            },
            tracker,
        );

        // 1. Export portable bundle from Source Graph
        const exported = await ExportCanonGraphBundle(sourceGraph.ID, ctx.User, ctx.Provider);
        Assert(exported.Success && exported.Bundle !== null, 'W8_1: portable bundle export must succeed');
        AssertEqual(exported.Bundle!.Concepts.length, 2, 'W8_1: exported bundle must contain both Approved concepts');

        // 2. Dry run (default!) imports into Target Graph writing ZERO rows
        const bundleImporter = new CanonBundleImporter();
        const dryRunRes = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify(exported.Bundle!),
            { TargetGraphNameOrID: targetGraph.ID, ImportBatchKey: `w8-bundle-${suffix}` },
            ctx.User,
            ctx.Provider,
        );
        Assert(dryRunRes.Success, `W8_1: bundle dry run failed: ${dryRunRes.ErrorMessage ?? ''}`);
        AssertEqual(dryRunRes.DryRun, true, 'W8_1: DryRun must default to true');
        AssertEqual(dryRunRes.WrittenProposalCount, 0, 'W8_1: dry run must write 0 rows');
        AssertEqual(dryRunRes.PlannedProposalCount, 2, 'W8_1: dry run must plan 2 concept proposals');

        // 3. Real bundle import (DryRun=false) writes Proposed rows through ledger ONLY (0 Approved concepts!)
        const bundleImport = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify(exported.Bundle!),
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false, ImportBatchKey: `w8-bundle-${suffix}` },
            ctx.User,
            ctx.Provider,
        );
        Assert(bundleImport.Success, `W8_1: bundle import failed: ${bundleImport.ErrorMessage ?? ''}`);
        AssertEqual(bundleImport.WrittenProposalCount, 2, 'W8_1: bundle import must write 2 ledger proposals');
        for (const c of bundleImport.ConceptOutcomes) {
            if (c.ProposalID) {
                writtenProposalIds.push(c.ProposalID);
            }
        }

        // Verify 0 Approved concepts were created in targetGraph directly
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const targetConcepts = await rv.RunView<MJGraphConceptEntity>(
            {
                EntityName: 'MJ: Graph Concepts',
                ExtraFilter: `[GraphID] = '${EscapeSQLString(targetGraph.ID)}'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        AssertEqual(targetConcepts.Results?.length ?? 0, 0, 'W8_1: bundle import must NOT directly create GraphConcept rows');

        // 4. W3C SKOS import (DryRun=false) -> Proposed ledger rows
        const skosRes = await RunCanonTaxonomyImport(
            new SkosCanonImporter(),
            {
                '@graph': [
                    { '@id': 'urn:w8:parent', '@type': 'skos:Concept', 'skos:prefLabel': `SKOS Parent ${suffix}` },
                    {
                        '@id': 'urn:w8:child',
                        '@type': 'skos:Concept',
                        'skos:prefLabel': `SKOS Child ${suffix}`,
                        'skos:broader': { '@id': 'urn:w8:parent' },
                    },
                ],
            },
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false, ImportBatchKey: `w8-skos-${suffix}` },
            ctx.User,
            ctx.Provider,
        );
        Assert(skosRes.Success && skosRes.WrittenProposalCount >= 2, 'W8_1: SKOS import must write Proposed rows through ledger');
        for (const c of skosRes.ConceptOutcomes) {
            if (c.ProposalID) {
                writtenProposalIds.push(c.ProposalID);
            }
        }
        for (const e of skosRes.EdgeOutcomes) {
            if (e.ProposalID) {
                writtenProposalIds.push(e.ProposalID);
            }
        }

        // 5. Apache Ossie 0.1.1 import: dry run writes 0; invalid version refused; DryRun=false writes Proposed rows only
        const ossie = new ApacheOssieCanonImporter();
        const badOssie = await RunCanonTaxonomyImport(
            ossie,
            { version: '0.9.0', name: 'Wrong Version', datasets: [] },
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false },
            ctx.User,
            ctx.Provider,
        );
        Assert(
            !badOssie.Success && badOssie.ValidationErrors.length > 0 && badOssie.WrittenProposalCount === 0,
            'W8_1: invalid Ossie version must be refused',
        );

        const ossiePayload = {
            version: APACHE_OSSIE_PINNED_SPEC_VERSION,
            semantic_model: {
                name: `Ossie Demo ${suffix}`,
                datasets: [
                    {
                        name: `invoices_${suffix}`,
                        source: 'dw.invoices',
                        fields: [{ name: 'amount_usd', description: 'Invoice USD total' }],
                    },
                ],
                metrics: [
                    {
                        name: `Open AR ${suffix}`,
                        dataset: `invoices_${suffix}`,
                        expression: 'SUM(amount_usd)',
                    },
                ],
            },
        };
        const ossieDry = await RunCanonTaxonomyImport(
            ossie,
            ossiePayload,
            { TargetGraphNameOrID: targetGraph.ID, ImportBatchKey: `w8-ossie-${suffix}` },
            ctx.User,
            ctx.Provider,
        );
        Assert(
            ossieDry.Success && ossieDry.DryRun && ossieDry.WrittenProposalCount === 0 && ossieDry.PlannedProposalCount >= 3,
            'W8_1: Ossie dry run must write 0 rows',
        );

        const ossieWrite = await RunCanonTaxonomyImport(
            ossie,
            ossiePayload,
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false, ImportBatchKey: `w8-ossie-${suffix}` },
            ctx.User,
            ctx.Provider,
        );
        Assert(ossieWrite.Success && ossieWrite.WrittenProposalCount >= 3, 'W8_1: Ossie 0.1.1 import must write Proposed rows through ledger');
        for (const c of ossieWrite.ConceptOutcomes) {
            if (c.ProposalID) {
                writtenProposalIds.push(c.ProposalID);
            }
        }
        for (const e of ossieWrite.EdgeOutcomes) {
            if (e.ProposalID) {
                writtenProposalIds.push(e.ProposalID);
            }
        }

        // Verify EVERY written ledger proposal is in Awaiting Approval (never Approved/Applied)
        const propCheck = await rv.RunView<MJAIAgentLearningCycleProposalEntity>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                ExtraFilter: `[ID] IN (${writtenProposalIds.map((id: string) => `'${EscapeSQLString(id)}'`).join(',')})`,
                Fields: ['ID', 'Status', 'SamplerStrategy'],
                ResultType: 'simple',
            },
            ctx.User,
        );
        Assert(propCheck.Success && propCheck.Results.length === writtenProposalIds.length, 'W8_1: all written proposals must exist in ledger');
        for (const p of propCheck.Results) {
            AssertEqual(
                p.Status,
                'Awaiting Approval',
                `W8_1: imported proposals must land as Awaiting Approval (Proposed), never Draft/Approved/Applied (got '${p.Status}')`,
            );
            AssertEqual(p.SamplerStrategy, 'Taxonomy Import', 'W8_1: imported proposals must tag SamplerStrategy = Taxonomy Import');
        }

        // 6. ADV-1: End-to-end approval of imported SKOS concepts AND the Subsets edge between them
        // by a separate approver user (proposer separation!) — proves materializer creates real concepts & edge!
        const approver = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w8_approver', suffix, tracker);
        await GrantWave5GraphPermission(ctx, targetGraph.ID, approver.ID, 'Approve', tracker);
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const settleById = async (proposalId: string, decision: 'Approved' | 'Rejected'): Promise<void> => {
            const prop = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                PROPOSAL_LEDGER_ENTITY,
                ctx.User,
            );
            Assert(await prop.Load(proposalId), `W8_1 (ADV-1): failed loading proposal ${proposalId}`);
            const settled = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () =>
                SettleCanonProposal(prop, decision, approver, ctx.Provider),
            );
            if (decision === 'Approved') {
                Assert(
                    settled.ProposalStatus === 'Applied',
                    `W8_1 (ADV-1): expected Applied after approval, got ${settled.ProposalStatus}`,
                );
                if (settled.TargetRecordID && settled.TargetEntityName === 'MJ: Graph Concepts') {
                    const conceptId = settled.TargetRecordID;
                    tracker.ConceptIDs.push(conceptId);
                    tracker.Cleanups.push(async () => {
                        const c = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                        if (await c.Load(conceptId)) {
                            await c.Delete();
                        }
                    });
                }
                if (settled.TargetRecordID && settled.TargetEntityName === 'MJ: Graph Edges') {
                    const edgeId = settled.TargetRecordID;
                    tracker.EdgeIDs.push(edgeId);
                    tracker.Cleanups.push(async () => {
                        const e = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                        if (await e.Load(edgeId)) {
                            await e.Delete();
                        }
                    });
                }
            } else {
                AssertEqual(settled.ProposalStatus, 'Rejected', 'W8_1 (ADV-4): expected Rejected status');
            }
        };

        const skosParentPropId = skosRes.ConceptOutcomes.find((c) => c.Name === `SKOS Parent ${suffix}`)?.ProposalID;
        const skosChildPropId = skosRes.ConceptOutcomes.find((c) => c.Name === `SKOS Child ${suffix}`)?.ProposalID;
        const skosEdgePropId = skosRes.EdgeOutcomes[0]?.ProposalID;
        Assert(Boolean(skosParentPropId && skosChildPropId && skosEdgePropId), 'W8_1 (ADV-1): SKOS concept & edge proposal IDs must exist');

        await settleById(skosParentPropId!, 'Approved');
        await settleById(skosChildPropId!, 'Approved');
        await settleById(skosEdgePropId!, 'Approved');

        const materializedEdges = await rv.RunView<MJGraphEdgeEntity>(
            {
                EntityName: 'MJ: Graph Edges',
                ExtraFilter: `[GraphID] = '${EscapeSQLString(targetGraph.ID)}' AND [Status] = 'Approved'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        Assert(
            (materializedEdges.Results?.length ?? 0) >= 1,
            'W8_1 (ADV-1): approving imported concept-to-concept edge proposal must materialize an Approved MJ: Graph Edges row',
        );

        // 7. ADV-4: Reject one imported concept proposal and verify D68 suppresses re-import
        // even under a DIFFERENT ImportBatchKey AND a DIFFERENT importer format (Bundle -> SKOS)!
        const rejectedConceptName = `Gross Margin ${suffix}`;
        const rejectPropId = bundleImport.ConceptOutcomes.find((c) => c.Name === rejectedConceptName)?.ProposalID;
        Assert(Boolean(rejectPropId), 'W8_1 (ADV-4): expected bundle concept proposal ID');
        await settleById(rejectPropId!, 'Rejected');

        const reimportRes = await RunCanonTaxonomyImport(
            new SkosCanonImporter(),
            {
                '@graph': [{ '@id': 'urn:w8:gm-retry', '@type': 'skos:Concept', 'skos:prefLabel': rejectedConceptName }],
            },
            { TargetGraphNameOrID: targetGraph.ID, DryRun: true, ImportBatchKey: `completely-different-batch-${suffix}` },
            ctx.User,
            ctx.Provider,
        );
        Assert(reimportRes.Success, `W8_1 (ADV-4): re-import dry run failed: ${reimportRes.ErrorMessage ?? ''}`);
        AssertEqual(
            reimportRes.ConceptOutcomes[0]?.Status,
            'SkippedRejected',
            'W8_1 (ADV-4): D68 rejection must suppress re-import across different ImportBatchKey and different format',
        );
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(BUNDLE, ctx, tracker, failed);
    }
}

async function checkW8_2_MetricTriggersAndGuards(ctx: IntegrationCheckContext): Promise<void> {
    LoadGraphMetricTriggerServerGuards();
    const suffix = randomUUID().slice(0, 8);
    const tracker: Wave5TeardownTracker = CreateWave5TeardownTracker();
    const triggerIds: string[] = [];
    const createdEventIds: string[] = [];
    const seededRecordChangeIds: string[] = [];
    const extraCleanups: Array<() => Promise<void>> = [];
    let failed = false;

    try {
        const lookups = await ResolveWave5Lookups(ctx);
        const graphA = await CreateWave5Graph(ctx, lookups, `W8 Trigger Graph A ${suffix}`, tracker);
        const graphB = await CreateWave5Graph(ctx, lookups, `W8 Trigger Graph B ${suffix}`, tracker);
        const uiNoAccess = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'w8_noaccess', suffix, tracker);
        const uiReaderA = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'w8_reader', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graphA.ID, uiReaderA.ID, 'Read', tracker);

        // Refresh provider AFTER temporary roles/memberships are removed (CleanupWave5Fixtures executes LIFO).
        tracker.Cleanups.push(async () => {
            await ctx.Provider.Refresh();
        });

        // Role for RunAsUser (Query Permissions) and NotifyRole (contains BOTH reader + non-reader)
        const runnerRole = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
        runnerRole.NewRecord();
        runnerRole.Name = `IT_W8_Runner_${suffix}`;
        runnerRole.Description = 'Temporary W8_2 metric query runner role';
        Assert(await runnerRole.Save(), `W8_2: failed creating runner role: ${runnerRole.LatestResult?.CompleteMessage ?? ''}`);
        tracker.Cleanups.push(async () => {
            const r = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
            if (await r.InnerLoad(CompositeKey.FromID(runnerRole.ID))) { // first-pk-ok: MJ: Roles single PK ID
                await r.Delete();
            }
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Roles', runnerRole.ID);
        });
        const runAsUser = await CreateWave5User(ctx, runnerRole.ID, runnerRole.Name, 'w8_runner', suffix, tracker);

        const notifyRole = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
        notifyRole.NewRecord();
        notifyRole.Name = `IT_W8_Notify_${suffix}`;
        notifyRole.Description = 'Temporary W8_2 metric notify role';
        Assert(await notifyRole.Save(), `W8_2: failed creating notify role: ${notifyRole.LatestResult?.CompleteMessage ?? ''}`);
        tracker.Cleanups.push(async () => {
            const r = await ctx.Provider.GetEntityObject<MJRoleEntity>('MJ: Roles', ctx.User);
            if (await r.InnerLoad(CompositeKey.FromID(notifyRole.ID))) { // first-pk-ok: MJ: Roles single PK ID
                await r.Delete();
            }
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Roles', notifyRole.ID);
        });
        for (const memberId of [uiReaderA.ID, uiNoAccess.ID]) {
            const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
            ur.NewRecord();
            ur.UserID = memberId;
            ur.RoleID = notifyRole.ID;
            Assert(await ur.Save(), `W8_2: failed assigning notify role: ${ur.LatestResult?.CompleteMessage ?? ''}`);
            tracker.Cleanups.push(async () => {
                const loadedUr = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
                if (await loadedUr.InnerLoad(CompositeKey.FromID(ur.ID))) { // first-pk-ok: MJ: User Roles single PK ID
                    await loadedUr.Delete();
                }
                await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', ur.ID);
            });
        }
        await ctx.Provider.Refresh();
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        // Clean up any notifications written for our test users BEFORE CleanupWave5Fixtures deletes those users.
        extraCleanups.push(async () => {
            const notifTable = QuoteTable(ctx, 'UserNotification');
            const uidCol = QuoteIdent(ctx, 'UserID');
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${notifTable} WHERE ${uidCol} IN ('${EscapeSQLString(uiReaderA.ID)}', '${EscapeSQLString(uiNoAccess.ID)}')`,
            );
        });

        const metric = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.MetricConceptTypeID,
                Name: `Daily Churn Rate ${suffix}`,
                Status: 'Approved',
                Origin: 'Declared',
                Description: 'Daily customer churn percentage.',
            },
            tracker,
        );
        const secondaryMetric = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.MetricConceptTypeID,
                Name: `Secondary Metric ${suffix}`,
                Status: 'Approved',
                Origin: 'Declared',
                Description: 'Secondary Metric concept for non-reader-only notification test.',
            },
            tracker,
        );
        const termConcept = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Non-Metric Term ${suffix}`,
                Status: 'Approved',
                Origin: 'Declared',
                Description: 'Glossary term concept (not a Metric).',
            },
            tracker,
        );

        // 1. Slice 4: Triggers must reference a Metric concept on BOTH create and update
        const nonMetricCreate = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
        nonMetricCreate.NewRecord();
        nonMetricCreate.GraphConceptID = termConcept.ID;
        nonMetricCreate.RunAsUserID = runAsUser.ID;
        nonMetricCreate.Name = `Non Metric Create ${suffix}`;
        nonMetricCreate.ValueFieldName = 'churn_pct';
        nonMetricCreate.ComparisonOperator = 'Greater Than';
        nonMetricCreate.ThresholdValue = 5;
        nonMetricCreate.Severity = 'Warning';
        nonMetricCreate.CooldownMinutes = 0;
        nonMetricCreate.IsActive = true;
        Assert(!(await nonMetricCreate.Save()), 'W8_2 (Slice 4): creating trigger on a non-Metric (Term) concept must be refused');
        Assert(
            Boolean(nonMetricCreate.LatestResult?.CompleteMessage?.includes(GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR)),
            `W8_2 (Slice 4 / 1360): expected exact Metric-concept refusal message on create, got '${nonMetricCreate.LatestResult?.CompleteMessage ?? ''}'`,
        );

        // Seed a legacy trigger row on a Term concept directly in SQL and verify:
        // (a) editing its threshold reaches the Metric guard and is refused with GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR,
        // (b) evaluating it in a sweep skips query/notification/action and flags an Error event,
        // (c) purely deactivating it (IsActive = false) succeeds, and re-activating it refuses with Metric error.
        const legacyTermTriggerId = randomUUID();
        const trigTable = QuoteTable(ctx, 'GraphMetricTrigger');
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${trigTable} (${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'GraphID')}, ${QuoteIdent(ctx, 'GraphConceptID')}, ${QuoteIdent(ctx, 'RunAsUserID')}, ${QuoteIdent(ctx, 'Name')}, ${QuoteIdent(ctx, 'ValueFieldName')}, ${QuoteIdent(ctx, 'ComparisonOperator')}, ${QuoteIdent(ctx, 'ThresholdValue')}, ${QuoteIdent(ctx, 'Severity')}, ${QuoteIdent(ctx, 'CooldownMinutes')}, ${QuoteIdent(ctx, 'IsActive')}) VALUES ('${EscapeSQLString(legacyTermTriggerId)}', '${EscapeSQLString(graphA.ID)}', '${EscapeSQLString(termConcept.ID)}', '${EscapeSQLString(runAsUser.ID)}', 'Legacy Term Trigger ${EscapeSQLString(suffix)}', 'churn_pct', 'Greater Than', 5, 'Warning', 0, ${IsPostgresProvider(ctx) ? 'TRUE' : '1'})`,
        );
        triggerIds.push(legacyTermTriggerId);
        const legacyTermTrigger = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
        Assert(await legacyTermTrigger.Load(legacyTermTriggerId), 'W8_2 (Slice 4): failed loading seeded legacy Term trigger');
        legacyTermTrigger.ThresholdValue = 12;
        Assert(!(await legacyTermTrigger.Save()), 'W8_2 (Slice 4): updating threshold on an existing non-Metric (Term) trigger must be refused');
        Assert(
            Boolean(legacyTermTrigger.LatestResult?.CompleteMessage?.includes(GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR)),
            `W8_2 (Slice 4 / 1360): expected Metric-concept refusal when editing legacy Term trigger threshold, got '${legacyTermTrigger.LatestResult?.CompleteMessage ?? ''}'`,
        );

        const nonMetricSweepRun = await EvaluateCanonMetricTriggersForGraph(
            { GraphID: graphA.ID, TriggerID: legacyTermTrigger.ID },
            ctx.User,
            ctx.Provider,
        );
        if (nonMetricSweepRun.Outcomes[0]?.EventID) {
            createdEventIds.push(nonMetricSweepRun.Outcomes[0].EventID);
        }
        AssertEqual(nonMetricSweepRun.ErrorCount, 1, 'W8_2 (Should-Fix 3): sweep must skip/flag active trigger whose concept is non-Metric');
        AssertEqual(nonMetricSweepRun.Outcomes[0]?.Outcome, 'Error', 'W8_2 (Should-Fix 3): non-Metric trigger sweep outcome must be Error');

        Assert(await legacyTermTrigger.Load(legacyTermTriggerId), 'W8_2 (Should-Fix 3): failed reloading legacy Term trigger');
        legacyTermTrigger.IsActive = false;
        Assert(
            await legacyTermTrigger.Save(),
            `W8_2 (Should-Fix 3): pure deactivation (IsActive = false) of non-Metric trigger must succeed: ${legacyTermTrigger.LatestResult?.CompleteMessage ?? ''}`,
        );

        Assert(await legacyTermTrigger.Load(legacyTermTriggerId), 'W8_2 (Should-Fix 3): failed reloading deactivated Term trigger');
        legacyTermTrigger.IsActive = true;
        Assert(!(await legacyTermTrigger.Save()), 'W8_2 (Should-Fix 3): re-activating non-Metric trigger must be refused');
        Assert(
            Boolean(legacyTermTrigger.LatestResult?.CompleteMessage?.includes(GRAPH_TRIGGER_METRIC_CONCEPT_REQUIRED_ERROR)),
            `W8_2 (Should-Fix 3): re-activating Term trigger must fail with Metric-concept refusal, got '${legacyTermTrigger.LatestResult?.CompleteMessage ?? ''}'`,
        );

        // 2. A61: Cross-graph mismatch on Metric concept must be refused
        const badTrigger = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
        badTrigger.NewRecord();
        badTrigger.GraphID = graphB.ID;
        badTrigger.GraphConceptID = metric.ID;
        badTrigger.RunAsUserID = runAsUser.ID;
        badTrigger.Name = `Cross Graph Bad ${suffix}`;
        badTrigger.ValueFieldName = 'churn_pct';
        badTrigger.ComparisonOperator = 'Greater Than';
        badTrigger.ThresholdValue = 5;
        badTrigger.Severity = 'Warning';
        badTrigger.CooldownMinutes = 0;
        badTrigger.IsActive = true;
        Assert(!(await badTrigger.Save()), 'W8_2 (A61): trigger with mismatched GraphID must be refused');

        // 3. Valid trigger on Metric concept: A61 auto-derives GraphID from GraphConceptID
        const trigger = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
        trigger.NewRecord();
        trigger.GraphConceptID = metric.ID;
        trigger.RunAsUserID = uiNoAccess.ID;
        trigger.Name = `High Churn Alert ${suffix}`;
        trigger.ValueFieldName = 'churn_pct';
        trigger.ComparisonOperator = 'Greater Than';
        trigger.ThresholdValue = 5;
        trigger.Severity = 'Critical';
        trigger.CooldownMinutes = 0;
        trigger.IsActive = true;
        Assert(await trigger.Save(), `W8_2: valid trigger save failed: ${trigger.LatestResult?.CompleteMessage ?? ''}`);
        triggerIds.push(trigger.ID);
        AssertEqual(trigger.GraphID.toLowerCase(), graphA.ID.toLowerCase(), 'W8_2 (A61): server must derive GraphID from GraphConceptID');

        // Updating GraphConceptID of an existing valid trigger to a Term concept is refused by immutable-scope guard (A61)
        trigger.GraphConceptID = termConcept.ID;
        Assert(!(await trigger.Save()), 'W8_2 (A61): updating trigger GraphConceptID after creation must be refused');
        Assert(
            Boolean(trigger.LatestResult?.CompleteMessage?.includes(GRAPH_TRIGGER_IMMUTABLE_SCOPE_ERROR)),
            `W8_2 (1360): expected immutable-scope refusal on GraphConceptID change, got '${trigger.LatestResult?.CompleteMessage ?? ''}'`,
        );
        Assert(await trigger.Load(trigger.ID), 'W8_2: failed reloading valid trigger');

        // 4. #7191 ADV-4: Case-insensitive duplicate trigger name on same concept refused on BOTH SQL Server and PostgreSQL
        const dupTrigger = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
        dupTrigger.NewRecord();
        dupTrigger.GraphConceptID = metric.ID;
        dupTrigger.RunAsUserID = runAsUser.ID;
        dupTrigger.Name = `HIGH CHURN ALERT ${suffix.toUpperCase()}`;
        dupTrigger.ValueFieldName = 'churn_pct';
        dupTrigger.ComparisonOperator = 'Greater Than';
        dupTrigger.ThresholdValue = 10;
        dupTrigger.Severity = 'Warning';
        dupTrigger.CooldownMinutes = 60;
        dupTrigger.IsActive = true;
        Assert(!(await dupTrigger.Save()), 'W8_2 (ADV-4): case-insensitive duplicate trigger name on same concept must be refused on PG and SQL Server');

        // 5. Real Approved MJ: Queries row + MJ: Query Permissions (runnerRole only) + Measures edge
        const dialect = (ctx.Provider as unknown as DatabaseProviderBase).Dialect;
        const metricSettingPrefix = `mj.it228.w8_2.${suffix}.`;
        const metricSql =
            `SELECT COUNT(*) AS ${dialect.QuoteIdentifier('churn_pct')} ` +
            `FROM ${QuoteTable(ctx, 'vwUserSettings')} ` +
            `WHERE ${dialect.QuoteIdentifier('Setting')} LIKE '${EscapeSQLString(metricSettingPrefix)}%'`;

        const metricQuery = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
        metricQuery.NewRecord();
        metricQuery.Name = `W8_2 Churn Metric Query ${suffix}`;
        metricQuery.Status = 'Approved';
        metricQuery.SQL = metricSql;
        Assert(await metricQuery.Save(FixtureQuerySaveOptions()), `W8_2: failed saving metric query: ${metricQuery.LatestResult?.CompleteMessage ?? ''}`);

        const queryPerm = await ctx.Provider.GetEntityObject<MJQueryPermissionEntity>('MJ: Query Permissions', ctx.User);
        queryPerm.NewRecord();
        queryPerm.QueryID = metricQuery.ID;
        queryPerm.RoleID = runnerRole.ID;
        Assert(await queryPerm.Save(), `W8_2: failed saving query permission: ${queryPerm.LatestResult?.CompleteMessage ?? ''}`);

        extraCleanups.push(async () => {
            const loadedPerm = await ctx.Provider.GetEntityObject<MJQueryPermissionEntity>('MJ: Query Permissions', ctx.User);
            if (await loadedPerm.InnerLoad(CompositeKey.FromID(queryPerm.ID))) { // first-pk-ok: MJ: Query Permissions single PK ID
                await loadedPerm.Delete();
            }
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Query Permissions', queryPerm.ID);
            const loadedQuery = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
            if (await loadedQuery.InnerLoad(CompositeKey.FromID(metricQuery.ID))) { // first-pk-ok: MJ: Queries single PK ID
                await loadedQuery.Delete(FixtureQuerySaveOptions());
            }
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Queries', metricQuery.ID);
            await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });
        await QueryEngine.Instance.Config(true, ctx.User, ctx.Provider);

        // Insert 8 metric rows (so COUNT(*) = 8 > ThresholdValue 5)
        const metricSettingIds: string[] = [];
        const breachSettingCount = 8;
        for (let i = 0; i < breachSettingCount; i += 1) {
            const setting = await ctx.Provider.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', ctx.User);
            setting.NewRecord();
            setting.UserID = ctx.User.ID;
            setting.Setting = `${metricSettingPrefix}row_${i}`;
            setting.Value = '1';
            Assert(await setting.Save(), `W8_2: failed saving metric setting row ${i}: ${setting.LatestResult?.CompleteMessage ?? ''}`);
            metricSettingIds.push(setting.ID);
        }
        extraCleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'UserSetting')} WHERE ${QuoteIdent(ctx, 'Setting')} LIKE '${EscapeSQLString(metricSettingPrefix)}%'`,
            );
        });

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const edgeTypesRes = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Graph Edge Types', ExtraFilter: "[Name] = 'Measures'", Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            ctx.User,
        );
        const measuresEdgeTypeId = edgeTypesRes.Results?.[0]?.ID;
        const queriesEntityId = ctx.Provider.EntityByName('MJ: Queries')?.ID;
        Assert(Boolean(measuresEdgeTypeId && queriesEntityId), 'W8_2: Measures edge type and MJ: Queries entity must exist');

        // 5a. Proposed Measures edge alone (trigger.QueryID = null) must NOT resolve a query -> Error
        const measuresEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        measuresEdge.NewRecord();
        measuresEdge.GraphID = graphA.ID;
        measuresEdge.EdgeTypeID = measuresEdgeTypeId!;
        measuresEdge.SourceEntityID = queriesEntityId!;
        measuresEdge.SourceRecordID = metricQuery.ID;
        measuresEdge.TargetEntityID = lookups.ConceptsEntityID;
        measuresEdge.TargetRecordID = metric.ID;
        measuresEdge.Weight = 1.0;
        measuresEdge.Origin = 'Declared';
        measuresEdge.Status = 'Proposed';
        Assert(await measuresEdge.Save(), `W8_2: failed saving Proposed Measures edge: ${measuresEdge.LatestResult?.CompleteMessage ?? ''}`);
        tracker.EdgeIDs.push(measuresEdge.ID);
        tracker.Cleanups.push(async () => {
            const loadedEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
            if (await loadedEdge.InnerLoad(CompositeKey.FromID(measuresEdge.ID))) { // first-pk-ok: MJ: Graph Edges single PK ID
                await loadedEdge.Delete();
            }
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Graph Edges', measuresEdge.ID);
        });

        const proposedEdgeRun = await EvaluateCanonMetricTriggersForGraph(
            { GraphID: graphA.ID, TriggerID: trigger.ID },
            ctx.User,
            ctx.Provider,
        );
        if (proposedEdgeRun.Outcomes[0]?.EventID) {
            createdEventIds.push(proposedEdgeRun.Outcomes[0].EventID);
        }
        AssertEqual(proposedEdgeRun.ErrorCount, 1, 'W8_2: Proposed Measures edge must NOT resolve measuring query');
        AssertEqual(proposedEdgeRun.Outcomes[0]?.Outcome, 'Error', 'W8_2: expected Error outcome when only Proposed Measures edge exists');

        // 5b. Approve Measures edge -> QueryID resolved, but RunAsUser (uiNoAccess, without runnerRole) is refused by real RunQuery (S10)
        measuresEdge.Status = 'Approved';
        Assert(await measuresEdge.Save(), `W8_2: failed approving Measures edge: ${measuresEdge.LatestResult?.CompleteMessage ?? ''}`);

        const deniedQueryRun = await EvaluateCanonMetricTriggersForGraph(
            { GraphID: graphA.ID, TriggerID: trigger.ID },
            ctx.User,
            ctx.Provider,
        );
        if (deniedQueryRun.Outcomes[0]?.EventID) {
            createdEventIds.push(deniedQueryRun.Outcomes[0].EventID);
        }
        AssertEqual(deniedQueryRun.ErrorCount, 1, 'W8_2 (S10): trigger RunAsUser without QueryPermission must fail real RunQuery rather than escalate to caller');
        AssertEqual(deniedQueryRun.Outcomes[0]?.QueryID?.toLowerCase(), metricQuery.ID.toLowerCase(), 'W8_2: Approved Measures edge must resolve QueryID even when RunAsUser lacks query permission');

        // 6. Configure valid RunAsUser (runnerRole), NotifyUserID + NotifyRoleID (Q7), ActionID, and ScheduledJobRunID context
        await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
        const evalAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Evaluate Canon Metric Triggers');
        const targetAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Get Entity List');
        Assert(Boolean(evalAction && targetAction), 'W8_2: seeded actions Evaluate Canon Metric Triggers and Get Entity List must exist');

        const jobsRes = await rv.RunView<MJScheduledJobEntity>(
            { EntityName: 'MJ: Scheduled Jobs', ExtraFilter: "[Name] = 'Canon Metric Triggers'", Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            ctx.User,
        );
        const scheduledJobId = jobsRes.Results?.[0]?.ID;
        Assert(Boolean(scheduledJobId), 'W8_2: Canon Metric Triggers scheduled job must exist');

        const jobRun = await ctx.Provider.GetEntityObject<MJScheduledJobRunEntity>('MJ: Scheduled Job Runs', ctx.User);
        jobRun.NewRecord();
        jobRun.ScheduledJobID = scheduledJobId!;
        jobRun.Status = 'Completed';
        jobRun.Success = true;
        jobRun.StartedAt = new Date();
        jobRun.CompletedAt = new Date();
        jobRun.ExecutedByUserID = ctx.User.ID;
        Assert(await jobRun.Save(), `W8_2: failed saving ScheduledJobRun fixture: ${jobRun.LatestResult?.CompleteMessage ?? ''}`);
        extraCleanups.push(async () => {
            const loadedRun = await ctx.Provider.GetEntityObject<MJScheduledJobRunEntity>('MJ: Scheduled Job Runs', ctx.User);
            if (await loadedRun.InnerLoad(CompositeKey.FromID(jobRun.ID))) { // first-pk-ok: MJ: Scheduled Job Runs single PK ID
                await loadedRun.Delete();
            }
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Scheduled Job Runs', jobRun.ID);
        });

        trigger.RunAsUserID = runAsUser.ID;
        trigger.NotifyUserID = uiReaderA.ID;
        trigger.NotifyRoleID = notifyRole.ID;
        trigger.ActionID = targetAction!.ID;
        trigger.CooldownMinutes = 60;
        Assert(await trigger.Save(), `W8_2: failed updating trigger with RunAsUser/Notify/Action: ${trigger.LatestResult?.CompleteMessage ?? ''}`);

        // Invoke Evaluate Canon Metric Triggers action with Context.ScheduledJobRunID (ActionScheduledJobDriver contract)
        const evalParams = new RunActionParams();
        evalParams.Action = evalAction!;
        evalParams.ContextUser = ctx.User;
        evalParams.Provider = ctx.Provider;
        evalParams.Filters = [];
        evalParams.Context = { ScheduledJobRunID: jobRun.ID };
        evalParams.Params = [
            { Name: 'GraphName', Value: graphA.Name, Type: 'Input' },
            { Name: 'TriggerID', Value: trigger.ID, Type: 'Input' },
            { Name: 'GraphsEvaluatedCount', Value: null, Type: 'Output' },
            { Name: 'BreachedCount', Value: null, Type: 'Output' },
            { Name: 'RecoveredCount', Value: null, Type: 'Output' },
            { Name: 'ErrorCount', Value: null, Type: 'Output' },
            { Name: 'ResultsJSON', Value: null, Type: 'Output' },
        ];
        const evalActionResult = await ActionEngineServer.Instance.RunAction(evalParams);
        if (evalActionResult.LogEntryPersisted) {
            await evalActionResult.LogEntryPersisted;
        }
        Assert(evalActionResult.Success, `W8_2: Evaluate Canon Metric Triggers action failed: ${evalActionResult.Message}`);

        const breachedParamVal = evalParams.Params.find((p) => p.Name === 'BreachedCount')?.Value;
        AssertEqual(breachedParamVal, 1, 'W8_2: real RunQuery crossing threshold via Approved Measures edge must raise ONE Breached event');
        const resultsJson = JSON.parse(String(evalParams.Params.find((p) => p.Name === 'ResultsJSON')?.Value ?? '[]')) as Array<{
            Outcomes: Array<{ EventID: string | null; Outcome: string; QueryID: string | null }>;
        }>;
        const breachOutcome = resultsJson[0]?.Outcomes?.[0];
        const breachEventId = breachOutcome?.EventID;
        Assert(Boolean(breachEventId), 'W8_2: Breached outcome must return EventID');
        createdEventIds.push(breachEventId!);
        AssertEqual(breachOutcome?.QueryID?.toLowerCase(), metricQuery.ID.toLowerCase(), 'W8_2: outcome must record Measures-edge QueryID');

        // Verify persisted Breached event row: ScheduledJobRunID, QueryID, MeasuredValue, Q7 notification audit, ActionExecution
        const breachEvRes = await rv.RunView<MJGraphMetricTriggerEventEntity>(
            {
                EntityName: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                ExtraFilter: `[ID] = '${EscapeSQLString(breachEventId!)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        const breachEv = breachEvRes.Results?.[0];
        Assert(Boolean(breachEv), 'W8_2: persisted Breached event row must exist');
        AssertEqual(breachEv!.ScheduledJobRunID?.toLowerCase(), jobRun.ID.toLowerCase(), 'W8_2 (Slice 4): Breached event must record Context.ScheduledJobRunID');
        AssertEqual(Number(breachEv!.MeasuredValue), breachSettingCount, 'W8_2: Breached event must record live RunQuery value');

        const breachDetails = JSON.parse(breachEv!.Details ?? '{}') as {
            scheduledJobRunId?: string | null;
            notifications?: {
                NotifiedCount?: number;
                SkippedCount?: number;
                Notified?: Array<{ UserID: string; Sources: string[]; NotificationID: string | null; UsedDirectFallback?: boolean }>;
                Skipped?: Array<{ UserID: string | null; Reason: string }>;
            };
            actionExecution?: {
                ActionID: string;
                ExecutedAsUserID: string;
                Success: boolean;
                ActionExecutionLogID: string | null;
            };
        };
        AssertEqual(breachDetails.notifications?.NotifiedCount, 1, 'W8_2 (Q7): reader matched by BOTH NotifyUserID & NotifyRoleID must receive exactly 1 notification');
        AssertEqual(breachDetails.notifications?.Notified?.[0]?.UserID.toLowerCase(), uiReaderA.ID.toLowerCase(), 'W8_2 (Q7): reader must be recorded in Notified');
        AssertEqual(
            breachDetails.notifications?.Notified?.[0]?.UsedDirectFallback,
            false,
            'W8_2 (Q7): seeded Canon Metric Trigger notification type must deliver through NotificationEngine without direct fallback',
        );
        AssertEqual(breachDetails.notifications?.SkippedCount, 1, 'W8_2 (Q7): non-reader in NotifyRoleID must be skipped');
        AssertEqual(breachDetails.notifications?.Skipped?.[0]?.UserID?.toLowerCase(), uiNoAccess.ID.toLowerCase(), 'W8_2 (Q7): non-reader skip must be recorded on event Details');
        Assert(Boolean(breachDetails.notifications?.Skipped?.[0]?.Reason?.includes('Read')), 'W8_2 (Q7): skip reason must explain missing Read access');
        Assert(Boolean(breachDetails.actionExecution?.Success && breachDetails.actionExecution.ActionExecutionLogID), 'W8_2 (Slice 4): action execution must succeed and record ActionExecutionLogID');

        // Clean up action execution log rows created during eval & breach dispatch
        const actionLogIdsToDelete = [evalActionResult.LogEntry?.ID, breachDetails.actionExecution?.ActionExecutionLogID].filter(
            (id): id is string => Boolean(id),
        );
        if (actionLogIdsToDelete.length > 0) {
            extraCleanups.push(async () => {
                await ExecDialectSQL(
                    ctx,
                    `DELETE FROM ${QuoteTable(ctx, 'ActionExecutionLog')} WHERE ${QuoteIdent(ctx, 'ID')} IN (${actionLogIdsToDelete.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                );
            });
        }

        // Verify DB MJ: Action Execution Logs row stamped with runAsUser.ID
        const actionLogRes = await rv.RunView<{ ID: string; ActionID: string; UserID: string; ResultCode: string | null }>(
            {
                EntityName: 'MJ: Action Execution Logs',
                ExtraFilter: `[ID] = '${EscapeSQLString(breachDetails.actionExecution!.ActionExecutionLogID!)}'`,
                Fields: ['ID', 'ActionID', 'UserID', 'ResultCode'],
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        AssertEqual(actionLogRes.Results?.length ?? 0, 1, 'W8_2 (Slice 4): breach action execution must persist an ActionExecutionLog row');
        AssertEqual(actionLogRes.Results?.[0]?.UserID.toLowerCase(), runAsUser.ID.toLowerCase(), 'W8_2 (Slice 4): ActionExecutionLog.UserID must match RunAsUserID');
        AssertEqual(actionLogRes.Results?.[0]?.ActionID.toLowerCase(), targetAction!.ID.toLowerCase(), 'W8_2 (Slice 4): ActionExecutionLog.ActionID must match trigger.ActionID');

        // Verify DB MJ: User Notifications rows: 1 for reader with Canon Metric Trigger type, 0 for non-reader (Q7)
        const [notifTypeRes, readerNotifsRes, noAccessNotifsRes] = await Promise.all([
            rv.RunView<{ ID: string; Name: string }>(
                {
                    EntityName: 'MJ: User Notification Types',
                    ExtraFilter: "[Name] = 'Canon Metric Trigger'",
                    Fields: ['ID', 'Name'],
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                ctx.User,
            ),
            rv.RunView<MJUserNotificationEntity>(
                {
                    EntityName: 'MJ: User Notifications',
                    ExtraFilter: `[UserID] = '${EscapeSQLString(uiReaderA.ID)}' AND [ResourceRecordID] = '${EscapeSQLString(breachEventId!)}'`,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                ctx.User,
            ),
            rv.RunView<MJUserNotificationEntity>(
                {
                    EntityName: 'MJ: User Notifications',
                    ExtraFilter: `[UserID] = '${EscapeSQLString(uiNoAccess.ID)}'`,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                ctx.User,
            ),
        ]);
        const seededNotifTypeId = notifTypeRes.Results?.[0]?.ID;
        Assert(Boolean(seededNotifTypeId), 'W8_2 (Slice 4): seeded Canon Metric Trigger notification type must exist');
        AssertEqual(readerNotifsRes.Results?.length ?? 0, 1, 'W8_2 (Q7): reader must have 1 persisted UserNotification for breach event');
        AssertEqual(
            readerNotifsRes.Results?.[0]?.NotificationTypeID?.toLowerCase(),
            seededNotifTypeId!.toLowerCase(),
            'W8_2 (Q7): persisted notification must reference Canon Metric Trigger type',
        );
        AssertEqual(noAccessNotifsRes.Results?.length ?? 0, 0, 'W8_2 (Q7): non-reader must receive 0 UserNotifications');

        // 7. Non-reader-only trigger produces ZERO notifications (Q7)
        const noReaderTrigger = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
        noReaderTrigger.NewRecord();
        noReaderTrigger.GraphConceptID = secondaryMetric.ID;
        noReaderTrigger.QueryID = metricQuery.ID;
        noReaderTrigger.RunAsUserID = runAsUser.ID;
        noReaderTrigger.NotifyUserID = uiNoAccess.ID;
        noReaderTrigger.Name = `Non Reader Only Trigger ${suffix}`;
        noReaderTrigger.ValueFieldName = 'churn_pct';
        noReaderTrigger.ComparisonOperator = 'Greater Than';
        noReaderTrigger.ThresholdValue = 1;
        noReaderTrigger.Severity = 'Info';
        noReaderTrigger.CooldownMinutes = 0;
        noReaderTrigger.IsActive = true;
        Assert(await noReaderTrigger.Save(), `W8_2: failed saving secondary trigger: ${noReaderTrigger.LatestResult?.CompleteMessage ?? ''}`);
        triggerIds.push(noReaderTrigger.ID);

        const noReaderBreach = await EvaluateCanonMetricTriggersForGraph(
            { GraphID: graphA.ID, TriggerID: noReaderTrigger.ID },
            ctx.User,
            ctx.Provider,
        );
        if (noReaderBreach.Outcomes[0]?.EventID) {
            createdEventIds.push(noReaderBreach.Outcomes[0].EventID);
        }
        AssertEqual(noReaderBreach.BreachedCount, 1, 'W8_2 (Q7): secondary trigger must raise 1 Breached event');
        AssertEqual(noReaderBreach.Outcomes[0]?.NotificationSummary?.NotifiedCount, 0, 'W8_2 (Q7): non-reader-only trigger must notify nobody');
        const noAccessNotifsAfter = await rv.RunView<MJUserNotificationEntity>(
            { EntityName: 'MJ: User Notifications', ExtraFilter: `[UserID] = '${EscapeSQLString(uiNoAccess.ID)}'`, ResultType: 'simple', BypassCache: true },
            ctx.User,
        );
        AssertEqual(noAccessNotifsAfter.Results?.length ?? 0, 0, 'W8_2 (Q7): non-reader must STILL have 0 UserNotifications');

        // 8. Repeat breach inside CooldownMinutes (60m) -> CooldownSuppressed (preserving open EventID);
        //    once cooldown expires (CooldownMinutes = 0), ongoing breach stays ONE open event (StillBreached, #7253).
        const repeatRun = await EvaluateCanonMetricTriggersForGraph(
            { GraphID: graphA.ID, TriggerID: trigger.ID },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(repeatRun.BreachedCount, 0, 'W8_2: repeat breach inside cooldown must be suppressed');
        AssertEqual(repeatRun.Outcomes[0]?.Outcome, 'CooldownSuppressed', 'W8_2: outcome inside cooldown must be CooldownSuppressed');
        AssertEqual(repeatRun.Outcomes[0]?.EventID?.toLowerCase(), breachEventId!.toLowerCase(), 'W8_2 (Nit 5): CooldownSuppressed must still reference active open breach event');

        trigger.CooldownMinutes = 0;
        Assert(await trigger.Save(), `W8_2: failed clearing CooldownMinutes: ${trigger.LatestResult?.CompleteMessage ?? ''}`);
        const stillBreachedRun = await EvaluateCanonMetricTriggersForGraph(
            { GraphID: graphA.ID, TriggerID: trigger.ID, ScheduledJobRunID: jobRun.ID },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(stillBreachedRun.BreachedCount, 0, 'W8_2 (#7253): ongoing breach past cooldown must NOT create a duplicate breach');
        AssertEqual(stillBreachedRun.ErrorCount, 0, 'W8_2 (#7253): ongoing breach past cooldown must NOT fail with UX_GraphMetricTrigEvt_OpenBreach');
        AssertEqual(stillBreachedRun.Outcomes[0]?.Outcome, 'StillBreached', 'W8_2 (#7253): outcome past cooldown must be StillBreached');
        AssertEqual(stillBreachedRun.Outcomes[0]?.EventID?.toLowerCase(), breachEventId!.toLowerCase(), 'W8_2 (#7253): StillBreached must point to existing open breach event');

        trigger.CooldownMinutes = 60;
        Assert(await trigger.Save(), `W8_2: failed restoring CooldownMinutes: ${trigger.LatestResult?.CompleteMessage ?? ''}`);

        // 9. A60 Remote Operation: Acknowledge event -> stamps AcknowledgedByUserID & AcknowledgedAt
        const ackRes = await DispatchRemoteOperationInProcess<
            GraphAcknowledgeMetricTriggerEventInput,
            GraphAcknowledgeMetricTriggerEventOutput
        >(
            GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION,
            { EventID: breachEventId!, TargetStatus: 'Acknowledged', Note: 'Investigating spike' },
            {},
            ctx.Provider,
            ctx.User,
        );
        Assert(
            ackRes.Success && ackRes.Output?.Success === true,
            `W8_2 (A60): acknowledgement Remote Operation failed: ${ackRes.ErrorMessage ?? ackRes.Output?.ErrorMessage ?? ''}`,
        );
        AssertEqual(ackRes.Output?.Status, 'Acknowledged', 'W8_2 (A60): event status must transition to Acknowledged');
        AssertEqual(ackRes.Output?.AcknowledgedByUserID?.toLowerCase(), ctx.User.ID.toLowerCase(), 'W8_2 (A60): server must stamp caller ID');

        // 10. Recovery via real RunQuery -> delete 6 of 8 rows so COUNT(*) = 2 <= 5 -> ONE Recovered event (Status = Resolved, S13/S19)
        const rowsToDelete = 6;
        for (let i = 0; i < rowsToDelete; i += 1) {
            const s = await ctx.Provider.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', ctx.User);
            if (await s.Load(metricSettingIds[i])) {
                Assert(await s.Delete(), `W8_2: failed deleting UserSetting row ${i}: ${s.LatestResult?.CompleteMessage ?? ''}`);
            }
        }
        const recoverRun = await EvaluateCanonMetricTriggersForGraph(
            { GraphID: graphA.ID, TriggerID: trigger.ID },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(recoverRun.RecoveredCount, 1, 'W8_2: returning within bounds must raise ONE Recovered event');
        const recoverEventId = recoverRun.Outcomes[0]?.EventID;
        Assert(Boolean(recoverEventId), 'W8_2: Recovered outcome must return EventID');
        createdEventIds.push(recoverEventId!);
        const evCheck = await rv.RunView<MJGraphMetricTriggerEventEntity>(
            {
                EntityName: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                ExtraFilter: `[ID] = '${EscapeSQLString(recoverEventId!)}'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        AssertEqual(evCheck.Results?.[0]?.Status, 'Resolved', 'W8_2 (S13/S19): Recovered event must have Status = Resolved');

        // 11. A55 read-security: user without graph Read sees 0 trigger events; reader sees them
        const noAccessEvents = await rv.RunView<MJGraphMetricTriggerEventEntity>(
            {
                EntityName: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                ExtraFilter: `[MetricTriggerID] = '${EscapeSQLString(trigger.ID)}'`,
                ResultType: 'simple',
            },
            uiNoAccess,
        );
        AssertEqual(noAccessEvents.Results?.length ?? 0, 0, 'W8_2 (A55): user without graph Read must see 0 trigger events');

        const readerEvents = await rv.RunView<MJGraphMetricTriggerEventEntity>(
            {
                EntityName: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                ExtraFilter: `[MetricTriggerID] = '${EscapeSQLString(trigger.ID)}'`,
                ResultType: 'simple',
            },
            uiReaderA,
        );
        Assert((readerEvents.Results?.length ?? 0) >= 2, 'W8_2 (A55): user with graph Read must see trigger events');

        // 12. A55 Record Changes read filtering on BOTH MJ: Graph Metric Triggers and MJ: Graph Metric Trigger Events
        const triggerEventsEntity = ctx.Provider.EntityByName(GRAPH_METRIC_TRIGGER_EVENTS_ENTITY);
        const triggersEntity = ctx.Provider.EntityByName(GRAPH_METRIC_TRIGGERS_ENTITY);
        Assert(Boolean(triggerEventsEntity && triggersEntity), 'W8_2 (A55): trigger & event entities must exist in metadata');

        const rcPayloadId = randomUUID();
        const rcLiveId = randomUUID();
        seededRecordChangeIds.push(rcPayloadId, rcLiveId);
        const rcTable = QuoteTable(ctx, 'RecordChange');
        const insertRcCols =
            `${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'EntityID')}, ${QuoteIdent(ctx, 'RecordID')}, ` +
            `${QuoteIdent(ctx, 'UserID')}, ${QuoteIdent(ctx, 'Type')}, ${QuoteIdent(ctx, 'Source')}, ` +
            `${QuoteIdent(ctx, 'ChangesJSON')}, ${QuoteIdent(ctx, 'ChangesDescription')}, ` +
            `${QuoteIdent(ctx, 'FullRecordJSON')}, ${QuoteIdent(ctx, 'Status')}`;
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${rcTable} (${insertRcCols}) VALUES ('${EscapeSQLString(rcPayloadId)}', '${EscapeSQLString(triggerEventsEntity!.ID)}', '${EscapeSQLString(breachEventId!)}', '${EscapeSQLString(ctx.User.ID)}', 'Create', 'Internal', '{"EventType":"Breached"}', 'Trigger breach event audit probe', '${EscapeSQLString(JSON.stringify({ ID: breachEventId, GraphID: graphA.ID }))}', 'Complete')`,
        );
        await ExecDialectSQL(
            ctx,
            `INSERT INTO ${rcTable} (${insertRcCols}) VALUES ('${EscapeSQLString(rcLiveId)}', '${EscapeSQLString(triggerEventsEntity!.ID)}', '${EscapeSQLString(breachEventId!)}', '${EscapeSQLString(ctx.User.ID)}', 'Update', 'Internal', '{"Status":"Resolved"}', 'Trigger event live GraphID lookup probe', '{}', 'Complete')`,
        );

        const triggerRcFilter = `[EntityID] = '${EscapeSQLString(triggersEntity!.ID)}' AND [RecordID] LIKE '%${EscapeSQLString(trigger.ID)}%'`;
        const eventRcFilter = `[ID] IN ('${EscapeSQLString(rcPayloadId)}', '${EscapeSQLString(rcLiveId)}')`;
        for (const [label, filterText] of [
            ['MJ: Graph Metric Triggers', triggerRcFilter],
            ['MJ: Graph Metric Trigger Events', eventRcFilter],
        ] as const) {
            const noAccessRcSimple = await rv.RunView<{ ID: string; Type: string }>(
                {
                    EntityName: 'MJ: Record Changes',
                    Fields: ['ID', 'Type'],
                    ExtraFilter: filterText,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                uiNoAccess,
            );
            AssertEqual(noAccessRcSimple.Results?.length ?? 0, 0, `W8_2 (A55): non-reader must see 0 ${label} Record Changes`);

            const noAccessRcCount = await rv.RunView(
                {
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: filterText,
                    ResultType: 'count_only',
                    BypassCache: true,
                },
                uiNoAccess,
            );
            AssertEqual(noAccessRcCount.TotalRowCount ?? 0, 0, `W8_2 (A55): non-reader count_only must return 0 for ${label} Record Changes`);

            const readerRcSimple = await rv.RunView<{ ID: string; Type: string }>(
                {
                    EntityName: 'MJ: Record Changes',
                    Fields: ['ID', 'Type'],
                    ExtraFilter: filterText,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                uiReaderA,
            );
            Assert((readerRcSimple.Results?.length ?? 0) >= 1, `W8_2 (A55): graph reader must see ${label} Record Changes`);
            if (label === 'MJ: Graph Metric Trigger Events') {
                const visibleIds = new UUIDSet((readerRcSimple.Results ?? []).map((r) => r.ID));
                Assert(
                    visibleIds.Has(rcPayloadId) && visibleIds.Has(rcLiveId),
                    'W8_2 (A55): graph reader must see both payload-GraphID and live-lookup MJ: Graph Metric Trigger Events Record Changes',
                );
            }
        }
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        if (seededRecordChangeIds.length > 0) {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'RecordChange')} WHERE ${QuoteIdent(ctx, 'ID')} IN (${seededRecordChangeIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            );
        }
        const eventIdsToPurge = new UUIDSet(createdEventIds);
        if (triggerIds.length > 0) {
            const eventRowsRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>(
                {
                    EntityName: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                    ExtraFilter: `[MetricTriggerID] IN (${triggerIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                    Fields: ['ID'],
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                ctx.User,
            );
            for (const row of eventRowsRes.Results ?? []) {
                if (row.ID) {
                    eventIdsToPurge.Add(row.ID);
                }
            }
        }
        for (let i = triggerIds.length - 1; i >= 0; i -= 1) {
            const tid = triggerIds[i];
            const t = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
            if (await t.Load(tid)) {
                await t.Delete();
            }
            await DeleteRecordChangesForEntityRecord(ctx, GRAPH_METRIC_TRIGGERS_ENTITY, tid);
        }
        for (const eid of eventIdsToPurge) {
            await DeleteRecordChangesForEntityRecord(ctx, GRAPH_METRIC_TRIGGER_EVENTS_ENTITY, eid);
        }
        for (let i = extraCleanups.length - 1; i >= 0; i -= 1) {
            await extraCleanups[i]();
        }
        await CleanupWave5Fixtures(BUNDLE, ctx, tracker, failed);
    }
}

async function checkW8_3_SkipCanonBridge(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = randomUUID().slice(0, 8);
    const tracker: Wave5TeardownTracker = CreateWave5TeardownTracker();
    const priorProvider = CanonGraphEngine.Instance.GetSemanticSearchProvider();
    let failed = false;
    try {
        const lookups = await ResolveWave5Lookups(ctx);
        const graphA = await CreateWave5Graph(ctx, lookups, `W8 Skip Graph A ${suffix}`, tracker);
        const uiNoUse = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'w8_skip_read', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graphA.ID, uiNoUse.ID, 'Read', tracker);

        const retentionConcept = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Skip Quantum Retention ${suffix}`,
                Status: 'Approved',
                Origin: 'Declared',
                Description: 'Approved retention metric for Skip D40 verification.',
            },
            tracker,
        );
        const ambigA = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Active Member Billing ${suffix}`,
                Status: 'Approved',
                Origin: 'Declared',
                Description: 'Billing definition of active member.',
            },
            tracker,
        );
        const ambigB = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Active Member Engagement ${suffix}`,
                Status: 'Approved',
                Origin: 'Declared',
                Description: 'Engagement definition of active member.',
            },
            tracker,
        );
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        // Deterministic semantic provider (D63/D64 — CanonContextResolver has zero silent lexical fallback)
        const semanticProvider: ISemanticConceptSearchProvider = {
            SearchConcepts: async ({ QueryText }) => {
                const q = QueryText.toLowerCase();
                if (q.includes('quantum') || q.includes('retention')) {
                    return {
                        Ok: true,
                        Hits: [{ ConceptID: retentionConcept.ID, GraphID: graphA.ID, Score: 0.94 }],
                    };
                }
                if (q.includes('ambiguous') || q.includes('active member')) {
                    return {
                        Ok: true,
                        Hits: [
                            { ConceptID: ambigA.ID, GraphID: graphA.ID, Score: 0.88 },
                            { ConceptID: ambigB.ID, GraphID: graphA.ID, Score: 0.87 },
                        ],
                    };
                }
                return { Ok: true, Hits: [] };
            },
        };
        CanonGraphEngine.Instance.RegisterSemanticSearchProvider(semanticProvider);

        // 1. Authorized caller receives status-labelled [Approved Canon] concept through CanonContextResolver
        const matched = await BuildSkipCanonContextPayload(
            { Question: `What is Skip Quantum Retention ${suffix}?`, GraphName: graphA.Name },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(matched.ResolutionStatus, 'Matched', `W8_3: expected Matched, got ${matched.ResolutionStatus} (${matched.Message})`);
        Assert(
            matched.Concepts.some((c) => c.StatusLabel === '[Approved Canon]' && c.IsApprovedCanon),
            'W8_3: Skip payload must label Approved concepts as [Approved Canon]',
        );
        Assert(matched.RenderedPromptNote.includes('[Approved Canon]'), 'W8_3: Skip rendered prompt note must carry explicit status label');

        // 2. AMBIGUOUS_CONCEPT handling when two concepts score comparably
        const ambiguous = await BuildSkipCanonContextPayload(
            { Question: `Define active member ${suffix}`, GraphName: graphA.Name },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(ambiguous.ResolutionStatus, 'AMBIGUOUS_CONCEPT', `W8_3: expected AMBIGUOUS_CONCEPT, got ${ambiguous.ResolutionStatus}`);
        Assert(ambiguous.AmbiguousCandidates.length >= 2, 'W8_3: AMBIGUOUS_CONCEPT must return disambiguation candidates');
        Assert(ambiguous.RenderedPromptNote.includes('AMBIGUOUS_CONCEPT'), 'W8_3: rendered note must flag AMBIGUOUS_CONCEPT');

        // 3. NO_MATCH handling
        const noMatch = await BuildSkipCanonContextPayload(
            { Question: `Nonexistent Xylophone Widget ${suffix}`, GraphName: graphA.Name },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(noMatch.ResolutionStatus, 'NO_MATCH', 'W8_3: unmatched question must return NO_MATCH');
        Assert(noMatch.RenderedPromptNote.includes('NO_MATCH'), 'W8_3: rendered note must document NO_MATCH');

        // 4. Read-only user (lacking Use per A36) gets ACCESS_DENIED
        const denied = await BuildSkipCanonContextPayload(
            { Question: `What is Skip Quantum Retention ${suffix}?`, GraphName: graphA.Name },
            uiNoUse,
            ctx.Provider,
        );
        AssertEqual(denied.ResolutionStatus, 'ACCESS_DENIED', 'W8_3 (A36): Read-only user without Use must get ACCESS_DENIED');
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        CanonGraphEngine.Instance.RegisterSemanticSearchProvider(priorProvider);
        await CleanupWave5Fixtures(BUNDLE, ctx, tracker, failed);
    }
}

export const CanonWave8ImportersTriggersSkipChecks: readonly NamedCheck[] = [
    {
        Id: `${BUNDLE}.W8_1`,
        Name: 'W8_1: Portable Canon Bundles (MJ#6811), SKOS & Apache Ossie 0.1.1 importers (dry-run default, Proposed-only ledger, schema validation)',
        Fn: checkW8_1_ImportersAndBundles,
    },
    {
        Id: `${BUNDLE}.W8_2`,
        Name: 'W8_2: Metric Threshold Triggers (A61 GraphID derivation, ADV-4 CI uniqueness, Breach/Cooldown/A60 Ack/Recovered S19, A55 Read isolation)',
        Fn: checkW8_2_MetricTriggersAndGuards,
    },
    {
        Id: `${BUNDLE}.W8_3`,
        Name: 'W8_3: Skip Canon Context Resolver Bridge (D40 status-labelled concepts, NO_MATCH, ACCESS_DENIED)',
        Fn: checkW8_3_SkipCanonBridge,
    },
];

for (const check of CanonWave8ImportersTriggersSkipChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
