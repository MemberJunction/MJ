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
    DispatchRemoteOperationInProcess,
    RunView,
    ServerOperationScopeManager,
} from '@memberjunction/core';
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
    PROPOSAL_LEDGER_ENTITY,
    RunCanonTaxonomyImport,
    SettleCanonProposal,
    SkosCanonImporter,
    type GraphAcknowledgeMetricTriggerEventInput,
    type GraphAcknowledgeMetricTriggerEventOutput,
    type ISemanticConceptSearchProvider,
} from '@memberjunction/core-entities';
import { LoadGraphMetricTriggerServerGuards } from '@memberjunction/core-entities-server';
import { BuildSkipCanonContextPayload } from '@memberjunction/ai-agents';
import { EvaluateCanonMetricTriggersForGraph } from '@memberjunction/core-actions';
import { EscapeSQLString } from '@memberjunction/global';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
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
    let failed = false;

    try {
        const lookups = await ResolveWave5Lookups(ctx);
        const graphA = await CreateWave5Graph(ctx, lookups, `W8 Trigger Graph A ${suffix}`, tracker);
        const graphB = await CreateWave5Graph(ctx, lookups, `W8 Trigger Graph B ${suffix}`, tracker);
        const uiNoAccess = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'w8_noaccess', suffix, tracker);
        const uiReaderA = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'w8_reader', suffix, tracker);
        await GrantWave5GraphPermission(ctx, graphA.ID, uiReaderA.ID, 'Read', tracker);
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const metric = await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: graphA.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: `Daily Churn Rate ${suffix}`,
                Status: 'Approved',
                Origin: 'Declared',
                Description: 'Daily customer churn percentage.',
            },
            tracker,
        );

        // 1. A61: Cross-graph mismatch must be refused
        const badTrigger = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
        badTrigger.NewRecord();
        badTrigger.GraphID = graphB.ID;
        badTrigger.GraphConceptID = metric.ID;
        badTrigger.RunAsUserID = ctx.User.ID;
        badTrigger.Name = `Cross Graph Bad ${suffix}`;
        badTrigger.ValueFieldName = 'churn_pct';
        badTrigger.ComparisonOperator = 'Greater Than';
        badTrigger.ThresholdValue = 5;
        badTrigger.Severity = 'Warning';
        badTrigger.CooldownMinutes = 60;
        badTrigger.IsActive = true;
        const badSaved = await badTrigger.Save();
        Assert(!badSaved, 'W8_2 (A61): trigger with mismatched GraphID must be refused');

        // 2. Valid trigger: A61 auto-derives GraphID from GraphConceptID
        const trigger = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
        trigger.NewRecord();
        trigger.GraphConceptID = metric.ID;
        trigger.RunAsUserID = ctx.User.ID;
        trigger.Name = `High Churn Alert ${suffix}`;
        trigger.ValueFieldName = 'churn_pct';
        trigger.ComparisonOperator = 'Greater Than';
        trigger.ThresholdValue = 5;
        trigger.Severity = 'Critical';
        trigger.CooldownMinutes = 60;
        trigger.IsActive = true;
        const saved = await trigger.Save();
        Assert(saved, `W8_2: valid trigger save failed: ${trigger.LatestResult?.CompleteMessage ?? ''}`);
        triggerIds.push(trigger.ID);
        AssertEqual(trigger.GraphID.toLowerCase(), graphA.ID.toLowerCase(), 'W8_2 (A61): server must derive GraphID from GraphConceptID');

        // 3. #7191 ADV-4: Case-insensitive duplicate trigger name on same concept refused on BOTH SQL Server and PostgreSQL
        const dupTrigger = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
        dupTrigger.NewRecord();
        dupTrigger.GraphConceptID = metric.ID;
        dupTrigger.RunAsUserID = ctx.User.ID;
        dupTrigger.Name = `HIGH CHURN ALERT ${suffix.toUpperCase()}`;
        dupTrigger.ValueFieldName = 'churn_pct';
        dupTrigger.ComparisonOperator = 'Greater Than';
        dupTrigger.ThresholdValue = 10;
        dupTrigger.Severity = 'Warning';
        dupTrigger.CooldownMinutes = 60;
        dupTrigger.IsActive = true;
        const dupSaved = await dupTrigger.Save();
        Assert(!dupSaved, 'W8_2 (ADV-4): case-insensitive duplicate trigger name on same concept must be refused on PG and SQL Server');

        // 4. Evaluate crossing threshold -> raises ONE Breached (Open) event
        let currentMetricValue = 7.5;
        const mockExecutor = async () => ({
            Success: true,
            Results: [{ churn_pct: currentMetricValue }],
        });
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const qRes = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Queries', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
            ctx.User,
        );
        const validQueryId = qRes.Results?.[0]?.ID;
        Assert(Boolean(validQueryId), 'W8_2: at least one MJ: Queries row must exist for FK test');
        trigger.QueryID = validQueryId!;
        Assert(await trigger.Save(), `W8_2: failed setting QueryID on trigger: ${trigger.LatestResult?.CompleteMessage ?? ''}`);

        const breachRun = await EvaluateCanonMetricTriggersForGraph(
            { GraphID: graphA.ID, TriggerID: trigger.ID, QueryExecutor: mockExecutor },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(breachRun.BreachedCount, 1, 'W8_2: crossing threshold must raise exactly ONE Breached event');
        const breachEventId = breachRun.Outcomes[0]?.EventID;
        Assert(Boolean(breachEventId), 'W8_2: Breached outcome must return EventID');

        // Cooldown suppression on immediate repeat breach
        const repeatRun = await EvaluateCanonMetricTriggersForGraph(
            { GraphID: graphA.ID, TriggerID: trigger.ID, QueryExecutor: mockExecutor },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(repeatRun.BreachedCount, 0, 'W8_2: repeat breach inside cooldown must be suppressed');
        AssertEqual(repeatRun.Outcomes[0]?.Outcome, 'CooldownSuppressed', 'W8_2: outcome must be CooldownSuppressed');

        // 5. A60 Remote Operation: Acknowledge event -> stamps AcknowledgedByUserID & AcknowledgedAt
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

        // 6. Recovery -> raises ONE Recovered event with Status = Resolved (S13/S19)
        currentMetricValue = 2.0;
        const recoverRun = await EvaluateCanonMetricTriggersForGraph(
            { GraphID: graphA.ID, TriggerID: trigger.ID, QueryExecutor: mockExecutor },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(recoverRun.RecoveredCount, 1, 'W8_2: returning within bounds must raise ONE Recovered event');
        const recoverEventId = recoverRun.Outcomes[0]?.EventID;
        Assert(Boolean(recoverEventId), 'W8_2: Recovered outcome must return EventID');
        const evCheck = await rv.RunView<MJGraphMetricTriggerEventEntity>(
            {
                EntityName: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                ExtraFilter: `[ID] = '${EscapeSQLString(recoverEventId!)}'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        AssertEqual(evCheck.Results?.[0]?.Status, 'Resolved', 'W8_2 (S13/S19): Recovered event must have Status = Resolved');

        // 7. A55 read-security: user without graph Read sees 0 trigger events; reader sees them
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
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        for (const tid of triggerIds) {
            const t = await ctx.Provider.GetEntityObject<MJGraphMetricTriggerEntity>(GRAPH_METRIC_TRIGGERS_ENTITY, ctx.User);
            if (await t.Load(tid)) {
                await t.Delete();
            }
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
