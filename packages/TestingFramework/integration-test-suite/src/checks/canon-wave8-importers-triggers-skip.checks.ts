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
    ResolveVisibility,
    RunView,
    ServerOperationScopeManager,
    TransactionVariable,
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
    ApplyAutomaticProposalPromotion,
    CANON_BUNDLE_FORMAT,
    CANON_BUNDLE_SCHEMA_VERSION,
    CanonBundleImporter,
    CanonGraphEngine,
    ExportCanonGraphBundle,
    GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS,
    GRAPH_METRIC_TRIGGER_ACK_EVENT_OPERATION,
    GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
    GRAPH_METRIC_TRIGGERS_ENTITY,
    GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION,
    GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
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
    PROPOSAL_SOURCE_ENTITY,
    PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
    QueryEngine,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
    RecordCanonProposal,
    RunCanonTaxonomyImport,
    SettleCanonProposal,
    SkosCanonImporter,
    TAXONOMY_IMPORT_SAMPLER_STRATEGY,
    type GraphAcknowledgeMetricTriggerEventInput,
    type GraphAcknowledgeMetricTriggerEventOutput,
    type ISemanticConceptSearchProvider,
} from '@memberjunction/core-entities';
import {
    EnsureCanonProposalAndContextReadHooksRegistered,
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
    CreateRestrictedRoleAndUser,
    DeleteRecordChangesForEntityRecord,
    ExecDialectSQL,
    IsPostgresProvider,
    QuoteIdent,
    QuoteTable,
} from './canon-wave2-security.fixtures';
import { InstallWave3SecurityHooks, W3_STANDARD_READ_ENTITIES } from './canon-wave3-access-control.fixtures';
import { FixtureQuerySaveOptions } from './query-fixture-save-options';
import {
    CleanupWave5Fixtures,
    CreateWave5Concept,
    CreateWave5Graph,
    CreateWave5TeardownTracker,
    CreateWave5User,
    GrantWave5GraphPermission,
    ResolveWave5Lookups,
    SaveDecisionClassRow,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import {
    AttemptRawConceptAutoApprovalSave,
    CreateAIReviewedConceptProposal,
    CreateW5P2SourceChunk,
} from './canon-wave5-promotion-w5p2.helpers';

const BUNDLE = 'canon-wave8-importers-triggers-skip';

async function checkW8_1_ImportersAndBundles(ctx: IntegrationCheckContext): Promise<void> {
    InstallWave3SecurityHooks();
    EnsureCanonProposalAndContextReadHooksRegistered();
    const suffix = randomUUID().slice(0, 8);
    const tracker: Wave5TeardownTracker = CreateWave5TeardownTracker();
    const writtenProposalIds: string[] = [];
    let failed = false;
    try {
        const lookups = await ResolveWave5Lookups(ctx);
        const sourceGraph = await CreateWave5Graph(ctx, lookups, `W8 Source Graph ${suffix}`, tracker);
        const targetGraph = await CreateWave5Graph(ctx, lookups, `W8 Target Graph ${suffix}`, tracker);
        const approver = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w8_approver', suffix, tracker);
        const designatedApprover = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w8_desig', suffix, tracker);
        const importerUser = await CreateWave5User(ctx, lookups.DeveloperRoleID, 'Developer', 'w8_importer', suffix, tracker);
        await GrantWave5GraphPermission(ctx, targetGraph.ID, approver.ID, 'Approve', tracker);
        await GrantWave5GraphPermission(ctx, targetGraph.ID, designatedApprover.ID, 'Approve', tracker);
        await GrantWave5GraphPermission(ctx, targetGraph.ID, importerUser.ID, 'Use', tracker);
        const reader = await CreateRestrictedRoleAndUser(ctx, tracker.Cleanups, {
            Tag: `w8_reader_${suffix}`,
            ReadEntities: [
                ...W3_STANDARD_READ_ENTITIES,
                PROPOSAL_LEDGER_ENTITY,
                PROPOSAL_SOURCE_ENTITY,
            ],
            GraphGrantIDs: [targetGraph.ID],
        });
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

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

        // 2. Restricted Read-only user: DryRun=true works cleanly (writes 0 rows); DryRun=false without Use is refused!
        const bundleImporter = new CanonBundleImporter();
        const readerDryRun = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify(exported.Bundle!),
            { TargetGraphNameOrID: targetGraph.ID, ImportBatchKey: `w8-bundle-reader-${suffix}` },
            reader.User,
            ctx.Provider,
        );
        Assert(readerDryRun.Success, `W8_1 (Slice 5): reader dry run failed: ${readerDryRun.ErrorMessage ?? ''}`);
        AssertEqual(readerDryRun.DryRun, true, 'W8_1: DryRun must default to true');
        AssertEqual(readerDryRun.WrittenProposalCount, 0, 'W8_1: dry run must write 0 rows');
        AssertEqual(readerDryRun.PlannedProposalCount, 2, 'W8_1 (Slice 5): reader dry run must plan 2 concept proposals');

        const readerWriteRefused = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify(exported.Bundle!),
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false, ImportBatchKey: `w8-bundle-refused-${suffix}` },
            reader.User,
            ctx.Provider,
        );
        Assert(
            !readerWriteRefused.Success &&
                readerWriteRefused.WrittenProposalCount === 0 &&
                /Use permission/i.test(readerWriteRefused.ErrorMessage ?? ''),
            `W8_1 (Slice 5): importer without Use permission must be refused (got: ${readerWriteRefused.ErrorMessage ?? ''})`,
        );

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const countOpenProposalsInTarget = async (): Promise<number> => {
            const res = await rv.RunView<{ ID: string }>(
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    Fields: ['ID'],
                    ExtraFilter:
                        `[PrimaryScopeRecordID] = '${EscapeSQLString(targetGraph.ID)}' AND ` +
                        `[Status] IN ('Draft', 'Verifying', 'Awaiting Approval', 'Approved')`,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                ctx.User,
            );
            Assert(res.Success, `W8_1: failed counting open target graph proposals: ${res.ErrorMessage ?? ''}`);
            return res.Results?.length ?? 0;
        };
        AssertEqual(await countOpenProposalsInTarget(), 0, 'W8_1 (Slice 5): reader dry run & refused write must leave 0 ledger proposals');

        // 3. Real bundle import by importerUser (Use permission, DryRun=false) -> ONE open proposal per concept
        const bundleImport = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify(exported.Bundle!),
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false, ImportBatchKey: `w8-bundle-${suffix}` },
            importerUser,
            ctx.Provider,
        );
        Assert(bundleImport.Success, `W8_1: bundle import failed: ${bundleImport.ErrorMessage ?? ''}`);
        AssertEqual(bundleImport.WrittenProposalCount, 2, 'W8_1: bundle import must write 2 ledger proposals');
        for (const c of bundleImport.ConceptOutcomes) {
            if (c.ProposalID) {
                writtenProposalIds.push(c.ProposalID);
            }
        }
        AssertEqual(await countOpenProposalsInTarget(), 2, 'W8_1 (Slice 5): expected exactly 2 open proposals after first import');

        // Repeat import of the SAME bundle before approval -> suppresses BOTH via ClaimHash (0 new rows, ledger stays at 2!)
        const bundleDuplicate = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify(exported.Bundle!),
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false, ImportBatchKey: `w8-bundle-second-${suffix}` },
            importerUser,
            ctx.Provider,
        );
        Assert(bundleDuplicate.Success, `W8_1 (Slice 5): duplicate bundle import failed: ${bundleDuplicate.ErrorMessage ?? ''}`);
        AssertEqual(bundleDuplicate.WrittenProposalCount, 0, 'W8_1 (Slice 5): duplicate import must write 0 new proposals');
        AssertEqual(bundleDuplicate.PlannedProposalCount, 0, 'W8_1 (Slice 5): duplicate import must plan 0 new proposals');
        AssertEqual(bundleDuplicate.SkippedCount, 2, 'W8_1 (Slice 5): duplicate import must skip both open concepts');
        Assert(
            bundleDuplicate.ConceptOutcomes.every(
                (o) => o.Status === 'SkippedOpenProposal' && Boolean(o.ProposalID),
            ),
            'W8_1 (Slice 5): proposer repeat import must report SkippedOpenProposal with matching ProposalID',
        );
        AssertEqual(await countOpenProposalsInTarget(), 2, 'W8_1 (Slice 5): ledger must still hold ONE open proposal per concept');

        // Cross-user dry run by reader (neither proposer nor graph Approve) skips open proposals without leaking details or proposal status
        const readerOpenDryRun = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify(exported.Bundle!),
            { TargetGraphNameOrID: targetGraph.ID, DryRun: true, ImportBatchKey: `w8-bundle-crossuser-${suffix}` },
            reader.User,
            ctx.Provider,
        );
        Assert(readerOpenDryRun.Success, `W8_1 (Slice 5): reader duplicate dry run failed: ${readerOpenDryRun.ErrorMessage ?? ''}`);
        AssertEqual(readerOpenDryRun.PlannedProposalCount, 0, 'W8_1 (Slice 5): cross-user dry run must plan 0 proposals for open claims');
        Assert(
            readerOpenDryRun.ConceptOutcomes.every(
                (o) =>
                    o.Status === 'SkippedExisting' &&
                    o.ProposalID == null &&
                    o.Name === '[Not Visible]' &&
                    (o.Reason ?? '').includes('exists, not visible to you') &&
                    !(o.Reason ?? '').includes('open proposal'),
            ),
            'W8_1 (Slice 5 H4): reader dry run on another user open proposals must report uniform exists, not visible to you without ProposalID/status oracle',
        );

        // Verify 0 Approved concepts were created in targetGraph directly
        const targetConcepts = await rv.RunView<MJGraphConceptEntity>(
            {
                EntityName: 'MJ: Graph Concepts',
                ExtraFilter: `[GraphID] = '${EscapeSQLString(targetGraph.ID)}'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        AssertEqual(targetConcepts.Results?.length ?? 0, 0, 'W8_1: bundle import must NOT directly create GraphConcept rows');

        // 3b. Hidden-concept non-reproposal without info leak (checks as system user, reports "exists, not visible to you")
        const hiddenSource = await CreateW5P2SourceChunk(
            ctx,
            lookups,
            `w8-hidden-${suffix}`,
            { Enabled: true, SourceKind: 'GeneralReference', SourceTrustTier: 'Verified Active' },
            tracker,
            [], // Shared with NO non-owner users!
        );
        const secretConceptName = `Confidential Acquisition Target ${suffix}`;
        await CreateWave5Concept(
            ctx,
            lookups,
            {
                GraphID: targetGraph.ID,
                ConceptTypeID: lookups.TermConceptTypeID,
                Name: secretConceptName,
                Description: 'Secret unshared concept that must not be re-proposed or leaked.',
                Status: 'Proposed',
                Origin: 'Inferred',
                SourcedFromChunkID: hiddenSource.ChunkID,
            },
            tracker,
        );
        const openBeforeHiddenTest = await countOpenProposalsInTarget();
        for (const attempt of [
            { label: 'reader dry run', user: reader.User, dryRun: true, expectedWrites: 0 },
            { label: 'importer write', user: importerUser, dryRun: false, expectedWrites: 1 },
        ] as const) {
            const hiddenRes = await RunCanonTaxonomyImport(
                new SkosCanonImporter(),
                {
                    '@graph': [
                        { '@id': 'urn:w8:secret', '@type': 'skos:Concept', 'skos:prefLabel': secretConceptName },
                        {
                            '@id': 'urn:w8:secret-link',
                            '@type': 'skos:Concept',
                            'skos:prefLabel': `Public Child Of Secret ${suffix}`,
                            'skos:broader': { '@id': 'urn:w8:secret' },
                        },
                    ],
                },
                { TargetGraphNameOrID: targetGraph.ID, DryRun: attempt.dryRun, ImportBatchKey: `w8-hidden-${suffix}` },
                attempt.user,
                ctx.Provider,
            );
            Assert(hiddenRes.Success, `W8_1 (Slice 5 ${attempt.label}): hidden concept import check failed: ${hiddenRes.ErrorMessage ?? ''}`);
            AssertEqual(
                hiddenRes.WrittenProposalCount,
                attempt.expectedWrites,
                `W8_1 (${attempt.label}): hidden concept & edge touching it must write 0 rows (only visible child may write on non-dry-run)`,
            );
            const secretOutcome = hiddenRes.ConceptOutcomes[0];
            AssertEqual(secretOutcome?.Status, 'SkippedExisting', `W8_1 (${attempt.label}): hidden concept must skip as SkippedExisting`);
            AssertEqual(secretOutcome?.Name, '[Not Visible]', `W8_1 (${attempt.label}): hidden concept Name must be masked`);
            Assert(
                (secretOutcome?.Reason ?? '').includes('exists, not visible to you'),
                `W8_1 (${attempt.label}): hidden concept must report "exists, not visible to you" (got: ${secretOutcome?.Reason ?? ''})`,
            );
            const secretEdgeOutcome = hiddenRes.EdgeOutcomes[0];
            Assert(
                (secretEdgeOutcome?.Reason ?? '').includes('exists, not visible to you'),
                `W8_1 (${attempt.label}): edge touching hidden concept must report "exists, not visible to you" (got: ${secretEdgeOutcome?.Reason ?? ''})`,
            );
            const serializedLeakSurface = JSON.stringify({
                concept: secretOutcome,
                edge: secretEdgeOutcome,
                warnings: hiddenRes.Warnings,
            });
            AssertEqual(
                serializedLeakSurface.includes(secretConceptName) || serializedLeakSurface.includes('Proposed'),
                false,
                `W8_1 (${attempt.label}): secret concept name & status must NOT leak in outcomes or warnings`,
            );
            for (const c of hiddenRes.ConceptOutcomes) {
                if (c.ProposalID) {
                    writtenProposalIds.push(c.ProposalID);
                }
            }
        }
        AssertEqual(
            await countOpenProposalsInTarget(),
            openBeforeHiddenTest + 1,
            'W8_1 (Slice 5): hidden concept itself must create 0 new proposals (only 1 non-hidden child written)',
        );

        // 4. W3C SKOS import (DryRun=false) -> Proposed ledger rows + duplicate suppression for concepts AND edge!
        const skosPayload = {
            '@graph': [
                { '@id': 'urn:w8:parent', '@type': 'skos:Concept', 'skos:prefLabel': `SKOS Parent ${suffix}` },
                {
                    '@id': 'urn:w8:child',
                    '@type': 'skos:Concept',
                    'skos:prefLabel': `SKOS Child ${suffix}`,
                    'skos:broader': { '@id': 'urn:w8:parent' },
                },
            ],
        };
        const skosRes = await RunCanonTaxonomyImport(
            new SkosCanonImporter(),
            skosPayload,
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false, ImportBatchKey: `w8-skos-${suffix}` },
            importerUser,
            ctx.Provider,
        );
        Assert(skosRes.Success && skosRes.WrittenProposalCount === 3, 'W8_1: SKOS import must write 2 concepts + 1 edge through ledger');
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

        const skosDuplicate = await RunCanonTaxonomyImport(
            new SkosCanonImporter(),
            skosPayload,
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false, ImportBatchKey: `w8-skos-dup-${suffix}` },
            importerUser,
            ctx.Provider,
        );
        Assert(skosDuplicate.Success, `W8_1 (Slice 5): SKOS duplicate import failed: ${skosDuplicate.ErrorMessage ?? ''}`);
        AssertEqual(skosDuplicate.WrittenProposalCount, 0, 'W8_1 (Slice 5): second SKOS import must write 0 proposals (both concepts + edge suppressed)');
        AssertEqual(skosDuplicate.SkippedCount, 3, 'W8_1 (Slice 5): second SKOS import must skip all 3 claims');

        // 5. Apache Ossie 0.1.1 import: dry run writes 0; invalid version refused; DryRun=false writes Proposed rows only
        const ossie = new ApacheOssieCanonImporter();
        const badOssie = await RunCanonTaxonomyImport(
            ossie,
            { version: '0.9.0', name: 'Wrong Version', datasets: [] },
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false },
            importerUser,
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
            importerUser,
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
            importerUser,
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
                Fields: ['ID', 'Status', 'SamplerStrategy', 'PromotionRoute'],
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
            AssertEqual(p.PromotionRoute, 'Provisional', 'W8_1 (Q4): unbacked Taxonomy Import proposals must route to Provisional');
        }

        // 6. ADV-1 + Q4 (Slice 5): Unbacked SKOS concepts & edge CANNOT settle directly as 'Approved';
        //    settling as 'Provisional' by a separate approver materializes real 'Provisional' concepts & edge!
        const settleById = async (
            proposalId: string,
            decision: 'Approved' | 'Provisional' | 'Rejected',
            settlingUser = approver,
            responseData?: { readonly authorityTierId?: string | null },
        ): Promise<{ readonly TargetConceptID: string | null; readonly TargetEdgeID: string | null }> => {
            const prop = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                PROPOSAL_LEDGER_ENTITY,
                ctx.User,
            );
            Assert(await prop.Load(proposalId), `W8_1 (ADV-1): failed loading proposal ${proposalId}`);
            const settled = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () =>
                SettleCanonProposal(
                    prop,
                    decision,
                    settlingUser,
                    ctx.Provider,
                    responseData ? { ResponseData: responseData } : undefined,
                ),
            );
            let targetConceptId: string | null = null;
            let targetEdgeId: string | null = null;
            if (decision === 'Approved' || decision === 'Provisional') {
                Assert(
                    settled.ProposalStatus === 'Applied',
                    `W8_1 (ADV-1): expected Applied after ${decision} settlement, got ${settled.ProposalStatus}`,
                );
                AssertEqual(
                    settled.TargetStatus,
                    decision,
                    `W8_1 (ADV-1): expected target status '${decision}', got '${settled.TargetStatus ?? ''}'`,
                );
                if (settled.TargetRecordID && settled.TargetEntityName === 'MJ: Graph Concepts') {
                    const conceptId = settled.TargetRecordID;
                    targetConceptId = conceptId;
                    tracker.ConceptIDs.push(conceptId);
                    tracker.Cleanups.push(async () => {
                        const c = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
                        if (await c.InnerLoad(CompositeKey.FromID(conceptId))) { // first-pk-ok: MJ: Graph Concepts single PK ID
                            await c.Delete();
                        }
                    });
                }
                if (settled.TargetRecordID && settled.TargetEntityName === 'MJ: Graph Edges') {
                    const edgeId = settled.TargetRecordID;
                    targetEdgeId = edgeId;
                    tracker.EdgeIDs.push(edgeId);
                    tracker.Cleanups.push(async () => {
                        const e = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                        if (await e.InnerLoad(CompositeKey.FromID(edgeId))) { // first-pk-ok: MJ: Graph Edges single PK ID
                            await e.Delete();
                        }
                    });
                }
            } else {
                AssertEqual(settled.ProposalStatus, 'Rejected', 'W8_1 (ADV-4): expected Rejected status');
            }
            return { TargetConceptID: targetConceptId, TargetEdgeID: targetEdgeId };
        };

        const skosParentPropId = skosRes.ConceptOutcomes.find((c) => c.Name === `SKOS Parent ${suffix}`)?.ProposalID;
        const skosChildPropId = skosRes.ConceptOutcomes.find((c) => c.Name === `SKOS Child ${suffix}`)?.ProposalID;
        const skosEdgePropId = skosRes.EdgeOutcomes[0]?.ProposalID;
        Assert(Boolean(skosParentPropId && skosChildPropId && skosEdgePropId), 'W8_1 (ADV-1): SKOS concept & edge proposal IDs must exist');

        // Q4: Direct 'Approved' MUST fail cleanly on unbacked Taxonomy Import!
        let directApproveErr = '';
        try {
            await settleById(skosParentPropId!, 'Approved');
        } catch (err: unknown) {
            directApproveErr = err instanceof Error ? err.message : String(err);
        }
        Assert(
            /Provisional/i.test(directApproveErr),
            `W8_1 (Q4): unbacked Taxonomy Import MUST refuse direct Approved settlement (got: ${directApproveErr})`,
        );

        const settledParent = await settleById(skosParentPropId!, 'Provisional');
        const settledChild = await settleById(skosChildPropId!, 'Provisional');
        const settledSkosEdge = await settleById(skosEdgePropId!, 'Provisional');

        const reloadedParentConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        Assert(await reloadedParentConcept.Load(settledParent.TargetConceptID!), 'W8_1 (Q4): Provisional SKOS parent concept must load');
        AssertEqual(reloadedParentConcept.Status, 'Provisional', 'W8_1 (Q4): SKOS parent status must be Provisional');
        AssertEqual(reloadedParentConcept.ApprovalMode, 'Person', 'W8_1 (Q4): SKOS parent must carry ApprovalMode = Person');

        const settledParentProposal = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            ctx.User,
        );
        Assert(await settledParentProposal.Load(skosParentPropId!), 'W8_1 (Q4): settled SKOS parent proposal must load');
        Assert(settledParentProposal.ReviewByDate != null, 'W8_1 (Q4): Provisional settlement must stamp ReviewByDate');

        const materializedEdges = await rv.RunView<MJGraphEdgeEntity>(
            {
                EntityName: 'MJ: Graph Edges',
                ExtraFilter: `[GraphID] = '${EscapeSQLString(targetGraph.ID)}' AND [Status] = 'Provisional'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        Assert(
            (materializedEdges.Results?.length ?? 0) >= 1,
            'W8_1 (Q4 / ADV-1): Provisional settlement of imported concept-to-concept edge proposal must materialize a Provisional MJ: Graph Edges row',
        );

        // 6b. Q3 & Q4: File-supplied AuthorityTierName cannot elevate; Content Source & approver tiers govern!
        const fileTierBundle = {
            BundleFormat: CANON_BUNDLE_FORMAT,
            SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
            ExportedAt: new Date().toISOString(),
            SourceGraphName: targetGraph.Name,
            Concepts: [
                {
                    Name: `File Tier Attempt ${suffix}`,
                    ConceptType: 'Policy',
                    AuthorityTierName: 'Bylaws',
                    Description: 'Attempt to set Bylaws from file without Content Source.',
                },
                {
                    Name: `Approver Tier Target ${suffix}`,
                    ConceptType: 'Term',
                    AuthorityTierName: 'Reference',
                    Description: 'Tier set explicitly by human approver on settlement.',
                },
            ],
            Edges: [],
        };
        const unbackedTierRes = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify(fileTierBundle),
            { TargetGraphNameOrID: targetGraph.ID, DryRun: false, ImportBatchKey: `w8-q3-unbacked-${suffix}` },
            importerUser,
            ctx.Provider,
        );
        Assert(
            unbackedTierRes.Success && unbackedTierRes.WrittenProposalCount === 2,
            `W8_1 (Q3): bundle with file AuthorityTierName must land cleanly as Proposed (err: ${unbackedTierRes.ErrorMessage ?? ''}; validation: ${JSON.stringify(unbackedTierRes.ValidationErrors)})`,
        );
        Assert(
            unbackedTierRes.Warnings.some((w) => w.includes('Ignored file-supplied AuthorityTierName')),
            'W8_1 (Q3): expected warning explaining file-supplied AuthorityTierName was ignored',
        );
        const fileTierPropId = unbackedTierRes.ConceptOutcomes[0]?.ProposalID;
        const approverTierPropId = unbackedTierRes.ConceptOutcomes[1]?.ProposalID;
        if (!fileTierPropId || !approverTierPropId) {
            throw new Error('W8_1 (Q3): unbacked tier test proposal IDs must exist');
        }
        const settledNullTier = await settleById(fileTierPropId, 'Provisional', approver);
        const reloadedNullTierConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        const settledNullTargetId = settledNullTier.TargetConceptID;
        if (!settledNullTargetId) {
            throw new Error('W8_1 (Q3): settledNullTier TargetConceptID must exist');
        }
        Assert(await reloadedNullTierConcept.Load(settledNullTargetId), 'W8_1 (Q3): unbacked settled concept must load');
        AssertEqual(reloadedNullTierConcept.AuthorityTierID, null, 'W8_1 (Q3): file AuthorityTierName MUST NOT set AuthorityTierID');
        AssertEqual(reloadedNullTierConcept.Status, 'Provisional', 'W8_1 (Q4): unbacked settled concept must stay Provisional');

        const settledApproverTier = await settleById(approverTierPropId, 'Provisional', approver, {
            authorityTierId: lookups.BylawsAuthorityTierID,
        });
        const reloadedApproverConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        Assert(await reloadedApproverConcept.Load(settledApproverTier.TargetConceptID!), 'W8_1 (Q3): approver-tiered concept must load');
        Assert(
            UUIDsEqual(reloadedApproverConcept.AuthorityTierID, lookups.BylawsAuthorityTierID),
            'W8_1 (Q3): approver ResponseData.authorityTierId must set AuthorityTierID cleanly',
        );

        // Verified OrganizingPolicy Content Source backing unlocks designated Approved settlement AND propagates Bylaws tier
        const orgSource = await CreateW5P2SourceChunk(
            ctx,
            lookups,
            `w8-org-q3-${suffix}`,
            {
                Enabled: true,
                SourceKind: 'OrganizingPolicy',
                SourceTrustTier: 'Verified Active',
                AuthorityTier: 'Bylaws',
                AuthorityTierID: lookups.BylawsAuthorityTierID,
                SourceApproverUserID: designatedApprover.ID,
            },
            tracker,
            [importerUser, designatedApprover],
        );
        const backedBundle = {
            BundleFormat: CANON_BUNDLE_FORMAT,
            SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
            ExportedAt: new Date().toISOString(),
            SourceGraphName: targetGraph.Name,
            Concepts: [
                {
                    Name: `Policy Backed Concept ${suffix}`,
                    ConceptType: 'Term',
                    AuthorityTierName: 'Reference', // Must still be ignored in favor of Content Source Bylaws!
                    Description: 'Backed by OrganizingPolicy Content Source.',
                },
            ],
            Edges: [],
        };
        const backedRes = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify(backedBundle),
            {
                TargetGraphNameOrID: targetGraph.ID,
                DryRun: false,
                ImportBatchKey: `w8-q3-backed-${suffix}`,
                Sources: [orgSource.SourceInput],
            },
            importerUser,
            ctx.Provider,
        );
        Assert(
            backedRes.Success && backedRes.WrittenProposalCount === 1,
            `W8_1 (Q3): backed taxonomy import must succeed (err: ${backedRes.ErrorMessage ?? ''}; validation: ${JSON.stringify(backedRes.ValidationErrors)})`,
        );
        Assert(
            backedRes.Warnings.some((w) => w.includes('Ignored file-supplied AuthorityTierName')),
            'W8_1 (Q3): expected warning explaining file AuthorityTierName was ignored even when Content Source was provided',
        );
        const backedPropId = backedRes.ConceptOutcomes[0]?.ProposalID;
        Assert(Boolean(backedPropId), 'W8_1 (Q3): backed proposal ID must exist');
        // Non-designated Approve user is refused by D61 OrganizingPolicy rule before designatedApprover succeeds
        let wrongApproverErr = '';
        try {
            await settleById(backedPropId!, 'Approved', approver);
        } catch (err: unknown) {
            wrongApproverErr = err instanceof Error ? err.message : String(err);
        }
        Assert(
            /designated source approver/i.test(wrongApproverErr),
            `W8_1 (D61): non-designated approver must be refused on OrganizingPolicy-backed import (got: ${wrongApproverErr})`,
        );

        const settledBacked = await settleById(backedPropId!, 'Approved', designatedApprover);
        const reloadedBackedConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        Assert(await reloadedBackedConcept.Load(settledBacked.TargetConceptID!), 'W8_1 (Q3): backed concept must load');
        AssertEqual(reloadedBackedConcept.Status, 'Approved', 'W8_1 (Q3): Content Source-backed import may settle Approved by designated approver');
        Assert(
            UUIDsEqual(reloadedBackedConcept.AuthorityTierID, lookups.BylawsAuthorityTierID),
            'W8_1 (Q3): verified Content Source AuthorityTier must propagate onto materialized concept (ignoring file Reference tier)',
        );

        // 6c. 1332 (D61): Unbacked Provisional Taxonomy Import concept CANNOT be ratified to 'Approved'
        //     without document backing by the SAME initial approver (both direct save and proposal settlement
        //     refuse), while a DIFFERENT independent Approve holder succeeds as D61 second-human backing!
        const sameUserConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', approver);
        Assert(await sameUserConcept.Load(settledParent.TargetConceptID!), 'W8_1 (1332): initial approver concept load must succeed');
        sameUserConcept.Status = 'Approved';
        const directSameApproverSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => sameUserConcept.Save());
        AssertEqual(directSameApproverSaved, false, 'W8_1 (1332): direct same-approver Provisional -> Approved save must be refused');
        Assert(
            /second person distinct from the initial approver/i.test(sameUserConcept.LatestResult?.CompleteMessage ?? ''),
            `W8_1 (1332): expected second-person refusal on direct save (got: ${sameUserConcept.LatestResult?.CompleteMessage ?? ''})`,
        );

        const ratifyFollowUp = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: importerUser.ID,
            },
            () =>
                RecordCanonProposal(
                    {
                        ProposalType: 'Create Canon Concept',
                        SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                        GraphID: targetGraph.ID,
                        AppliedGraphConceptID: settledParent.TargetConceptID!,
                        Title: `Ratify unbacked SKOS Parent ${suffix}`,
                        Claim: `Ratify unbacked Provisional concept SKOS Parent ${suffix}`,
                        Rationale: 'D61 second-human ratification verification (1332)',
                        ProblemKey: `w8-1332-ratify:${suffix}`,
                        SourceTrustCeiling: 'Untrusted External',
                        InitialStatus: 'Awaiting Approval',
                        ProposedPayload: {
                            graphId: targetGraph.ID,
                            conceptId: settledParent.TargetConceptID!,
                            name: `SKOS Parent ${suffix}`,
                        },
                        ReviewRequest: {
                            RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                            RequestText: `Ratify Provisional SKOS Parent ${suffix}`,
                        },
                    },
                    importerUser,
                    ctx.Provider,
                ),
        );
        writtenProposalIds.push(ratifyFollowUp.ProposalID);

        let sameApproverProposalErr = '';
        try {
            await settleById(ratifyFollowUp.ProposalID, 'Approved', approver);
        } catch (err: unknown) {
            sameApproverProposalErr = err instanceof Error ? err.message : String(err);
        }
        Assert(
            /second person distinct from the initial approver/i.test(sameApproverProposalErr),
            `W8_1 (1332): same-approver proposal ratification of unbacked Provisional Taxonomy Import MUST be refused (got: ${sameApproverProposalErr})`,
        );

        await settleById(ratifyFollowUp.ProposalID, 'Approved', designatedApprover);
        Assert(await reloadedParentConcept.Load(settledParent.TargetConceptID!), 'W8_1 (1332): ratified SKOS parent must reload');
        AssertEqual(
            reloadedParentConcept.Status,
            'Approved',
            'W8_1 (1332): second independent approver must succeed in ratifying unbacked Provisional Taxonomy Import to Approved',
        );
        Assert(
            UUIDsEqual(reloadedParentConcept.ApprovedByUserID, designatedApprover.ID),
            'W8_1 (1332): ratified SKOS parent must stamp ApprovedByUserID to the second independent ratifier',
        );

        // 6d. C2 + H1 + H3: Verified Active Content Source on SKOS still clamps SourceTrustCeiling to Untrusted External;
        //     cross-graph/disabled Content Source grants no backing; swapped RelatedTo & pre-existing DB edges suppress duplicates.
        const backedSkosRes = await RunCanonTaxonomyImport(
            new SkosCanonImporter(),
            {
                '@graph': [
                    {
                        '@id': 'urn:w8:rel-a',
                        '@type': 'skos:Concept',
                        'skos:prefLabel': `Related A ${suffix}`,
                        'skos:related': { '@id': 'urn:w8:rel-b' },
                    },
                    {
                        '@id': 'urn:w8:rel-b',
                        '@type': 'skos:Concept',
                        'skos:prefLabel': `Related B ${suffix}`,
                    },
                ],
            },
            {
                TargetGraphNameOrID: targetGraph.ID,
                DryRun: false,
                ImportBatchKey: `w8-c2-skos-${suffix}`,
                Sources: [orgSource.SourceInput],
            },
            importerUser,
            ctx.Provider,
        );
        Assert(
            backedSkosRes.Success && backedSkosRes.WrittenProposalCount === 3,
            `W8_1 (C2): SKOS import with Verified source failed: ${backedSkosRes.ErrorMessage ?? ''}`,
        );
        const backedSkosPropId = backedSkosRes.ConceptOutcomes[0]?.ProposalID;
        const backedSkosChildPropId = backedSkosRes.ConceptOutcomes[1]?.ProposalID;
        const backedSkosEdgePropId = backedSkosRes.EdgeOutcomes[0]?.ProposalID;
        Assert(Boolean(backedSkosPropId && backedSkosChildPropId && backedSkosEdgePropId), 'W8_1 (C2): backed SKOS proposal IDs must exist');
        writtenProposalIds.push(backedSkosPropId!, backedSkosChildPropId!, backedSkosEdgePropId!);
        const backedSkosProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            ctx.User,
        );
        Assert(await backedSkosProp.Load(backedSkosPropId!), 'W8_1 (C2): backed SKOS proposal must load');
        AssertEqual(
            backedSkosProp.SourceTrustCeiling,
            'Untrusted External',
            'W8_1 (C2): SKOS DefaultTrustCeiling must monotonically clamp persisted SourceTrustCeiling even when attached Content Source is Verified Active',
        );

        // H3: Swapped RelatedTo (Rel B -> Rel A) MUST hit SkippedOpenProposal against (Rel A -> Rel B)!
        const swappedRelatedDry = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify({
                BundleFormat: CANON_BUNDLE_FORMAT,
                SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
                ExportedAt: new Date().toISOString(),
                SourceGraphName: targetGraph.Name,
                Concepts: [
                    { Name: `Related A ${suffix}`, ConceptType: 'Term' },
                    { Name: `Related B ${suffix}`, ConceptType: 'Term' },
                ],
                Edges: [
                    { EdgeTypeName: 'RelatedTo', SourceConceptName: `Related B ${suffix}`, TargetConceptName: `Related A ${suffix}` },
                    // Existing Provisional SKOS Parent -> SKOS Child edge materialized in step 6 must hit SkippedExisting!
                    { EdgeTypeName: 'BroaderThan', SourceConceptName: `SKOS Parent ${suffix}`, TargetConceptName: `SKOS Child ${suffix}` },
                ],
            }),
            { TargetGraphNameOrID: targetGraph.ID, DryRun: true, ImportBatchKey: `w8-h3-swap-${suffix}` },
            importerUser,
            ctx.Provider,
        );
        Assert(swappedRelatedDry.Success, `W8_1 (H3): swapped RelatedTo dry run failed: ${swappedRelatedDry.ErrorMessage ?? ''}`);
        AssertEqual(swappedRelatedDry.EdgeOutcomes[0]?.Status, 'SkippedOpenProposal', 'W8_1 (H3): swapped RelatedTo must match existing open ClaimHash');
        AssertEqual(swappedRelatedDry.EdgeOutcomes[1]?.Status, 'SkippedExisting', 'W8_1 (H3): already-materialized DB edge must hit SkippedExisting');

        // Finding #1: Content-Source-backed SKOS import settled as Provisional must materialize a
        // Provisional SourcedFrom edge so ResolveVisibility shows Allowed to chunk readers and Hidden to
        // non-chunk readers.
        const backedProvSource = await CreateW5P2SourceChunk(
            ctx,
            lookups,
            `w8-backed-prov-${suffix}`,
            { Enabled: true, SourceKind: 'GeneralReference', SourceTrustTier: 'Verified Active' },
            tracker,
            [importerUser, approver], // Intentionally NOT shared with reader.User
        );
        const backedProvImport = await RunCanonTaxonomyImport(
            new SkosCanonImporter(),
            {
                '@graph': [
                    {
                        '@id': 'urn:w8:f1-a',
                        '@type': 'skos:Concept',
                        'skos:prefLabel': `Backed Provisional ${suffix}`,
                        'skos:broader': { '@id': 'urn:w8:f1-b' },
                    },
                    {
                        '@id': 'urn:w8:f1-b',
                        '@type': 'skos:Concept',
                        'skos:prefLabel': `Backed Provisional Parent ${suffix}`,
                    },
                ],
            },
            {
                TargetGraphNameOrID: targetGraph.ID,
                DryRun: false,
                ImportBatchKey: `w8-f1-prov-${suffix}`,
                Sources: [backedProvSource.SourceInput],
            },
            importerUser,
            ctx.Provider,
        );
        Assert(backedProvImport.Success && backedProvImport.WrittenProposalCount === 3, 'W8_1 (F1): backed SKOS import must write 3 proposals');
        const f1ConceptPropId = backedProvImport.ConceptOutcomes[0]?.ProposalID;
        const f1ParentPropId = backedProvImport.ConceptOutcomes[1]?.ProposalID;
        const f1EdgePropId = backedProvImport.EdgeOutcomes[0]?.ProposalID;
        Assert(Boolean(f1ConceptPropId && f1ParentPropId && f1EdgePropId), 'W8_1 (F1): backed proposal IDs must exist');
        writtenProposalIds.push(f1ConceptPropId!, f1ParentPropId!, f1EdgePropId!);

        const f1SettledChild = await settleById(f1ConceptPropId!, 'Provisional', approver);
        await settleById(f1ParentPropId!, 'Provisional', approver);
        await settleById(f1EdgePropId!, 'Provisional', approver);
        Assert(Boolean(f1SettledChild.TargetConceptID), 'W8_1 (F1): backed Provisional concept ID must exist');
        const materializedSourcedFromRes = await rv.RunView<MJGraphEdgeEntity>(
            {
                EntityName: 'MJ: Graph Edges',
                ExtraFilter:
                    `[GraphID] = '${EscapeSQLString(targetGraph.ID)}' AND ` +
                    `[SourceRecordID] = '${EscapeSQLString(f1SettledChild.TargetConceptID!)}' AND ` +
                    `[EdgeType] = 'SourcedFrom' AND [Status] = 'Provisional'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(
            materializedSourcedFromRes.Success && (materializedSourcedFromRes.Results?.length ?? 0) === 1,
            'W8_1 (Finding #1): Provisional settlement of Content-Source-backed import MUST materialize 1 Provisional SourcedFrom edge',
        );
        const f1SourcedFromEdgeId = materializedSourcedFromRes.Results![0].ID;
        tracker.EdgeIDs.push(f1SourcedFromEdgeId);
        tracker.Cleanups.push(async () => {
            const se = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
            if (await se.InnerLoad(CompositeKey.FromID(f1SourcedFromEdgeId))) { // first-pk-ok: MJ: Graph Edges single PK ID
                await se.Delete();
            }
        });
        const visRef = [{ EntityName: 'MJ: Graph Concepts', EntityID: lookups.ConceptsEntityID, RecordID: f1SettledChild.TargetConceptID! }];
        const visImporter = await ResolveVisibility(visRef, importerUser, { Provider: ctx.Provider, Caller: 'W8_1.F1.importer' });
        const visReaderNoArtifact = await ResolveVisibility(visRef, reader.User, { Provider: ctx.Provider, Caller: 'W8_1.F1.reader' });
        AssertEqual(
            Array.from(visImporter.values())[0]?.Outcome,
            'Allowed',
            'W8_1 (Finding #1): importer holding chunk read access MUST see backed Provisional concept (never Hidden)',
        );
        AssertEqual(
            Array.from(visReaderNoArtifact.values())[0]?.Outcome,
            'Hidden',
            'W8_1 (Finding #1): reader lacking chunk read access MUST still get Hidden on backed Provisional concept',
        );

        // H1: Cross-graph Content Source (scoped to sourceGraph only) MUST NOT satisfy D61 document backing in targetGraph!
        const crossGraphSource = await CreateW5P2SourceChunk(
            ctx,
            lookups,
            `w8-h1-cross-${suffix}`,
            {
                Enabled: true,
                TargetGraphs: [{ GraphID: sourceGraph.ID }],
                SourceKind: 'OrganizingPolicy',
                SourceTrustTier: 'Approved Canon',
                AuthorityTier: 'Bylaws',
                AuthorityTierID: lookups.BylawsAuthorityTierID,
                SourceApproverUserID: designatedApprover.ID,
            },
            tracker,
            [importerUser, designatedApprover],
        );
        const crossGraphImport = await RunCanonTaxonomyImport(
            bundleImporter,
            JSON.stringify({
                BundleFormat: CANON_BUNDLE_FORMAT,
                SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
                ExportedAt: new Date().toISOString(),
                SourceGraphName: targetGraph.Name,
                Concepts: [{ Name: `Cross Graph Isolation ${suffix}`, ConceptType: 'Term', AuthorityTierName: 'Bylaws' }],
                Edges: [],
            }),
            {
                TargetGraphNameOrID: targetGraph.ID,
                DryRun: false,
                ImportBatchKey: `w8-h1-cross-${suffix}`,
                Sources: [crossGraphSource.SourceInput],
            },
            importerUser,
            ctx.Provider,
        );
        Assert(crossGraphImport.Success && crossGraphImport.WrittenProposalCount === 1, 'W8_1 (H1): cross-graph source import must write 1 proposal');
        const crossGraphPropId = crossGraphImport.ConceptOutcomes[0]?.ProposalID;
        Assert(Boolean(crossGraphPropId), 'W8_1 (H1): cross-graph proposal ID must exist');
        writtenProposalIds.push(crossGraphPropId!);
        let crossGraphApproveErr = '';
        try {
            await settleById(crossGraphPropId!, 'Approved', designatedApprover);
        } catch (err: unknown) {
            crossGraphApproveErr = err instanceof Error ? err.message : String(err);
        }
        Assert(
            /Provisional/i.test(crossGraphApproveErr),
            `W8_1 (H1): cross-graph Content Source MUST NOT unlock Approved settlement or Bylaws tier (got: ${crossGraphApproveErr})`,
        );

        // 6e. 1354, 1355 & Should-fix #2:
        //     - Direct MJ: Graph Edges Provisional -> Approved save by initial approver is refused, AND
        //       two-save Provisional -> Proposed -> Approved bypass (clearing ApprovedByUserID) is blocked
        //       on BOTH MJ: Graph Concepts and MJ: Graph Edges via MJ: Record Changes history while a
        //       second independent approver succeeds.
        //     - Follow-up 'Ratify Provisional Item' (SamplerStrategy = 'Provisional Expiry') citing a
        //       disabled Content Source still fails strict taxonomy backing and refuses self-ratification.
        Assert(Boolean(settledSkosEdge.TargetEdgeID), 'W8_1 (1354 / Should-fix #2): SKOS edge ID must exist');
        const sameApproverDirectEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', approver);
        Assert(await sameApproverDirectEdge.Load(settledSkosEdge.TargetEdgeID!), 'W8_1 (Should-fix #2): Provisional SKOS edge must load');
        sameApproverDirectEdge.Status = 'Approved';
        const directEdgeSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            sameApproverDirectEdge.Save(),
        );
        AssertEqual(
            directEdgeSaved,
            false,
            'W8_1 (Should-fix #2): direct same-approver Provisional -> Approved save on MJ: Graph Edges MUST be refused',
        );
        Assert(
            /second person distinct from the initial approver/i.test(sameApproverDirectEdge.LatestResult?.CompleteMessage ?? ''),
            `W8_1 (Should-fix #2): expected second-person refusal on direct edge save (got: ${sameApproverDirectEdge.LatestResult?.CompleteMessage ?? ''})`,
        );

        // Two-save bypass on MJ: Graph Edges: Provisional -> Proposed clears ApprovedByUserID, then Proposed -> Approved by approver MUST still refuse!
        const edgeDowngrade = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', approver);
        Assert(await edgeDowngrade.Load(settledSkosEdge.TargetEdgeID!), 'W8_1 (1354): SKOS edge reload for downgrade must succeed');
        edgeDowngrade.Status = 'Proposed';
        Assert(
            await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => edgeDowngrade.Save()),
            `W8_1 (1354): downgrading Provisional edge to Proposed must succeed (err: ${edgeDowngrade.LatestResult?.CompleteMessage ?? ''})`,
        );
        AssertEqual(edgeDowngrade.ApprovedByUserID, null, 'W8_1 (1354): Provisional -> Proposed on edge must clear ApprovedByUserID');

        const edgeSelfRatifyAfterDowngrade = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', approver);
        Assert(
            await edgeSelfRatifyAfterDowngrade.Load(settledSkosEdge.TargetEdgeID!),
            'W8_1 (1354): downgraded Proposed edge must load for self-ratify attempt',
        );
        edgeSelfRatifyAfterDowngrade.Status = 'Approved';
        const edgeSelfRatifySaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            edgeSelfRatifyAfterDowngrade.Save(),
        );
        AssertEqual(
            edgeSelfRatifySaved,
            false,
            'W8_1 (1354): two-save Provisional -> Proposed -> Approved self-ratification on MJ: Graph Edges MUST be refused via MJ: Record Changes',
        );
        Assert(
            /second person distinct from the initial approver/i.test(edgeSelfRatifyAfterDowngrade.LatestResult?.CompleteMessage ?? ''),
            `W8_1 (1354): expected Record Changes second-person refusal on edge two-save (got: ${edgeSelfRatifyAfterDowngrade.LatestResult?.CompleteMessage ?? ''})`,
        );

        const edgeSecondApproverRatify = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', designatedApprover);
        Assert(
            await edgeSecondApproverRatify.Load(settledSkosEdge.TargetEdgeID!),
            'W8_1 (1354): second independent approver edge load must succeed',
        );
        edgeSecondApproverRatify.Status = 'Approved';
        Assert(
            await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => edgeSecondApproverRatify.Save()),
            `W8_1 (1354): second independent approver Proposed -> Approved save on MJ: Graph Edges must succeed (err: ${edgeSecondApproverRatify.LatestResult?.CompleteMessage ?? ''})`,
        );
        AssertEqual(edgeSecondApproverRatify.Status, 'Approved', 'W8_1 (1354): ratified edge status must be Approved');
        Assert(
            UUIDsEqual(edgeSecondApproverRatify.ApprovedByUserID, designatedApprover.ID),
            'W8_1 (1354): ratified edge ApprovedByUserID must stamp designatedApprover',
        );

        // Two-save bypass on MJ: Graph Concepts: Provisional -> Proposed clears ApprovedByUserID, then
        // a second save Proposed -> Approved on the same entity by approver MUST still refuse via MJ: Record Changes!
        // (Note: once downgraded to Proposed with 0 sources, GraphConceptReadSecurityHook hides the row from
        // fresh client loads, so an attacker executing the two-save bypass in-session reuses the open handle
        // or goes through SettleCanonProposal; test the two-save handle directly here!)
        Assert(Boolean(settledChild.TargetConceptID), 'W8_1 (1354): SKOS child concept ID must exist');
        const conceptTwoSave = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', approver);
        Assert(await conceptTwoSave.Load(settledChild.TargetConceptID!), 'W8_1 (1354): SKOS child concept must load');
        conceptTwoSave.Status = 'Proposed';
        Assert(
            await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => conceptTwoSave.Save()),
            `W8_1 (1354): downgrading Provisional concept to Proposed must succeed (err: ${conceptTwoSave.LatestResult?.CompleteMessage ?? ''})`,
        );
        AssertEqual(conceptTwoSave.ApprovedByUserID, null, 'W8_1 (1354): Provisional -> Proposed on concept must clear ApprovedByUserID');

        conceptTwoSave.Status = 'Approved';
        const conceptSelfRatifySaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            conceptTwoSave.Save(),
        );
        AssertEqual(
            conceptSelfRatifySaved,
            false,
            'W8_1 (1354): two-save Provisional -> Proposed -> Approved self-ratification on MJ: Graph Concepts MUST be refused via MJ: Record Changes',
        );
        Assert(
            /second person distinct from the initial approver/i.test(conceptTwoSave.LatestResult?.CompleteMessage ?? ''),
            `W8_1 (1354): expected Record Changes second-person refusal on concept two-save (got: ${conceptTwoSave.LatestResult?.CompleteMessage ?? ''})`,
        );

        // 1355: Ratify Provisional Item (Provisional Expiry strategy) citing a disabled Content Source MUST still be refused!
        const disabledRatifySource = await CreateW5P2SourceChunk(
            ctx,
            lookups,
            `w8-1355-disabled-${suffix}`,
            {
                Enabled: false,
                SourceKind: 'GeneralReference',
                SourceTrustTier: 'Verified Active',
            },
            tracker,
            [importerUser, approver],
        );
        const disabledRatifyProposal = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: importerUser.ID,
            },
            () =>
                RecordCanonProposal(
                    {
                        ProposalType: RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
                        SamplerStrategy: PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
                        GraphID: targetGraph.ID,
                        AppliedGraphConceptID: settledNullTargetId,
                        Title: `Ratify unbacked File Tier Attempt ${suffix} with disabled source`,
                        Claim: `Verify disabled Content Source cannot unlock ratification (1355)`,
                        Rationale: 'D61 strict taxonomy backing check across non-taxonomy follow-up SamplerStrategy (1355)',
                        ProblemKey: `w8-1355-disabled:${suffix}`,
                        Sources: [disabledRatifySource.SourceInput],
                        ProposedPayload: {
                            proposalKind: 'ProvisionalExpiryRatification',
                            graphId: targetGraph.ID,
                            conceptId: settledNullTargetId,
                        },
                        ReviewRequest: {
                            RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                            RequestText: `Ratify unbacked concept ${settledNullTargetId}`,
                        },
                    },
                    importerUser,
                    ctx.Provider,
                ),
        );
        writtenProposalIds.push(disabledRatifyProposal.ProposalID);

        let disabledRatifyErr = '';
        try {
            await settleById(disabledRatifyProposal.ProposalID, 'Approved', approver);
        } catch (err: unknown) {
            disabledRatifyErr = err instanceof Error ? err.message : String(err);
        }
        Assert(
            /second person distinct from the initial approver/i.test(disabledRatifyErr),
            `W8_1 (1355): Ratify Provisional Item citing disabled Content Source MUST refuse initial approver (got: ${disabledRatifyErr})`,
        );

        // Pro Finding #1 (CRITICAL): TransactionVariable 'Use' on 'Status' MUST NOT bypass 1354 on saved Concept or Edge!
        // Note: BaseEntity.Save() short-circuits as a no-op when Dirty === false, so we dirty an otherwise-allowed
        // field (Description on Proposed) to ensure Save() enters entity-server validation and transaction submission.
        const donorConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', approver);
        donorConcept.NewRecord();
        donorConcept.GraphID = targetGraph.ID;
        donorConcept.ConceptTypeID = lookups.TermConceptTypeID;
        donorConcept.Name = `W8 TxDonor ${suffix}`;
        donorConcept.Description = 'Approved';
        donorConcept.Status = 'Proposed';
        const conceptTg = await ctx.Provider.CreateTransactionGroup();
        donorConcept.TransactionGroup = conceptTg;
        conceptTwoSave.Status = 'Proposed';
        conceptTwoSave.Description = `W8 Concept Tx Attempt ${suffix}`;
        conceptTwoSave.TransactionGroup = conceptTg;
        conceptTg.AddVariable(new TransactionVariable('targetStatusVar', donorConcept, 'Description', 'Define'));
        conceptTg.AddVariable(new TransactionVariable('targetStatusVar', conceptTwoSave, 'Status', 'Use'));
        const conceptTxSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () =>
            // Save target first: on server transport, entity-level TxVar refusal aborts before donor enrolls in conceptTg
            // (avoiding orphaned Refresh suspensions); on client transport, GraphQLTransactionGroup submits both items together.
            (await conceptTwoSave.Save()) && (await donorConcept.Save()) && (await conceptTg.Submit()),
        );
        conceptTwoSave.TransactionGroup = null;
        AssertEqual(
            conceptTxSaved,
            false,
            'W8_1 (Pro #1): TransactionVariable Status=Approved bypass on saved Taxonomy Import Concept MUST be refused',
        );
        const reloadedConceptAfterTx = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
        Assert(await reloadedConceptAfterTx.Load(conceptTwoSave.ID), 'W8_1 (Pro #1): reload concept after tx refusal');
        AssertEqual(
            reloadedConceptAfterTx.Status,
            'Proposed',
            'W8_1 (Pro #1): concept status must remain Proposed after TransactionVariable refusal',
        );

        const edgeForTxBypass = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', approver);
        Assert(await edgeForTxBypass.Load(settledSkosEdge.TargetEdgeID!), 'W8_1 (Pro #1): load edge for tx bypass test');
        // Downgrade edge to Proposed as designatedApprover and try TransactionVariable 'Use' Status bypass as designatedApprover
        const edgeForDowngrade = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', designatedApprover);
        Assert(await edgeForDowngrade.Load(edgeForTxBypass.ID), 'W8_1 (Pro #1): load edge as designatedApprover');
        edgeForDowngrade.Status = 'Proposed';
        Assert(
            await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => edgeForDowngrade.Save()),
            `W8_1 (Pro #1): resetting edge to Proposed must succeed (err: ${edgeForDowngrade.LatestResult?.CompleteMessage ?? ''})`,
        );
        const edgeDonor = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', designatedApprover);
        edgeDonor.NewRecord();
        edgeDonor.GraphID = targetGraph.ID;
        edgeDonor.ConceptTypeID = lookups.TermConceptTypeID;
        edgeDonor.Name = `W8 EdgeTxDonor ${suffix}`;
        edgeDonor.Description = 'Approved';
        edgeDonor.Status = 'Proposed';
        const edgeTg = await ctx.Provider.CreateTransactionGroup();
        edgeDonor.TransactionGroup = edgeTg;
        edgeForDowngrade.Description = `W8 Edge Tx Attempt ${suffix}`;
        edgeForDowngrade.TransactionGroup = edgeTg;
        edgeTg.AddVariable(new TransactionVariable('edgeStatusVar', edgeDonor, 'Description', 'Define'));
        edgeTg.AddVariable(new TransactionVariable('edgeStatusVar', edgeForDowngrade, 'Status', 'Use'));
        const edgeTxSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () =>
            (await edgeForDowngrade.Save()) && (await edgeDonor.Save()) && (await edgeTg.Submit()),
        );
        edgeForDowngrade.TransactionGroup = null;
        AssertEqual(
            edgeTxSaved,
            false,
            'W8_1 (Pro #1): TransactionVariable Status=Approved bypass on saved Taxonomy Import Edge MUST be refused',
        );
        const reloadedEdgeAfterTx = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        Assert(await reloadedEdgeAfterTx.Load(edgeForDowngrade.ID), 'W8_1 (Pro #1): reload edge after tx refusal');
        AssertEqual(
            reloadedEdgeAfterTx.Status,
            'Proposed',
            'W8_1 (Pro #1): edge status must remain Proposed after TransactionVariable refusal',
        );

        // Pro Finding #2 (HIGH): Auto-promotion (ApplyAutomaticProposalPromotion + raw entity-server auto-approval frame)
        // on downgraded unbacked Taxonomy Import Concept citing disabled Content Source MUST be refused under D61!
        await SaveDecisionClassRow(
            ctx,
            {
                GraphID: targetGraph.ID,
                DecisionClass: 'Create Canon Concept:Term',
                Mode: 'Auto',
                ActingUser: approver,
                InsideClientBoundary: true,
            },
            tracker,
        );
        await SaveDecisionClassRow(
            ctx,
            {
                GraphID: targetGraph.ID,
                DecisionClass: GRAPH_EXTERNAL_AUDIENCE_DECISION_CLASS,
                Mode: 'Auto',
                ActingUser: approver,
                InsideClientBoundary: true,
            },
            tracker,
        );
        const autoDisabledAttempt = await CreateAIReviewedConceptProposal(ctx, lookups, {
            GraphID: targetGraph.ID,
            ConceptID: conceptTwoSave.ID,
            ProposalType: 'Create Canon Concept',
            Title: `W8 Pro #2 auto-promo disabled source ${suffix}`,
            Claim: `Verify auto-promotion cannot bypass D61 via disabled Content Source (${suffix})`,
            ProblemKey: `w8-pro2-auto-disabled:${suffix}`,
            Sources: [disabledRatifySource.SourceInput],
            ProposerUser: importerUser,
            AutoPromoteAfterReview: false,
        });
        writtenProposalIds.push(autoDisabledAttempt.Proposal.ID);
        let autoRouterErr = '';
        try {
            await ApplyAutomaticProposalPromotion({ Proposal: autoDisabledAttempt.Proposal }, approver, ctx.Provider);
        } catch (err: unknown) {
            autoRouterErr = err instanceof Error ? err.message : String(err);
        }
        Assert(
            /Unbacked Taxonomy Import/i.test(autoRouterErr),
            `W8_1 (Pro #2): ApplyAutomaticProposalPromotion on downgraded Taxonomy Import citing disabled source MUST refuse (got: ${autoRouterErr})`,
        );
        const rawAutoAttempt = await AttemptRawConceptAutoApprovalSave(
            ctx,
            conceptTwoSave.ID,
            autoDisabledAttempt.Proposal.ID,
            approver.ID,
            'AI Reviewer',
        );
        AssertEqual(
            rawAutoAttempt.Saved,
            false,
            'W8_1 (Pro #2): raw entity-server auto-approval frame on downgraded Taxonomy Import citing disabled source MUST refuse',
        );
        Assert(
            /Unbacked Taxonomy Import/i.test(rawAutoAttempt.Message),
            `W8_1 (Pro #2): expected Unbacked Taxonomy Import refusal from entity server (got: ${rawAutoAttempt.Message})`,
        );

        // 1367: Steward A (approver) MUST NOT manufacture their own D61 SourcedFrom backing on an unbacked
        // Taxonomy Import Provisional concept (neither adding & approving a Provisional SourcedFrom edge to
        // a readable enabled Content Source chunk, even after settling)!
        const selfBackedEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', approver);
        selfBackedEdge.NewRecord();
        selfBackedEdge.GraphID = targetGraph.ID;
        selfBackedEdge.EdgeTypeID = lookups.SourcedFromEdgeTypeID;
        selfBackedEdge.SourceEntityID = lookups.ConceptsEntityID;
        selfBackedEdge.SourceRecordID = settledNullTargetId;
        selfBackedEdge.TargetEntityID = lookups.ChunksEntityID;
        selfBackedEdge.TargetRecordID = backedProvSource.ChunkID;
        selfBackedEdge.Origin = 'Declared';
        selfBackedEdge.Status = 'Provisional';
        Assert(
            await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => selfBackedEdge.Save()),
            `W8_1 (1367): approver saving Provisional SourcedFrom edge to enabled readable chunk must succeed (err: ${selfBackedEdge.LatestResult?.CompleteMessage ?? ''})`,
        );
        const selfBackedEdgeId = selfBackedEdge.ID;
        tracker.EdgeIDs.push(selfBackedEdgeId);
        tracker.Cleanups.push(async () => {
            const se = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
            if (await se.InnerLoad(CompositeKey.FromID(selfBackedEdgeId))) { // first-pk-ok: MJ: Graph Edges single PK ID
                await se.Delete();
            }
        });
        const conceptAfterSelfEdge = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', approver);
        Assert(await conceptAfterSelfEdge.Load(settledNullTargetId), 'W8_1 (1367): unbacked Provisional concept must load');
        conceptAfterSelfEdge.Status = 'Approved';
        const selfBackedRatifySaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            conceptAfterSelfEdge.Save(),
        );
        AssertEqual(
            selfBackedRatifySaved,
            false,
            'W8_1 (1367): initial approver who added & approved a SourcedFrom edge AFTER origin import MUST still be refused self-ratification',
        );
        Assert(
            /second person distinct from the initial approver/i.test(conceptAfterSelfEdge.LatestResult?.CompleteMessage ?? ''),
            `W8_1 (1367): expected second-person refusal after self-made SourcedFrom edge (got: ${conceptAfterSelfEdge.LatestResult?.CompleteMessage ?? ''})`,
        );

        // Should-fix #1: Unified TransactionGroup workflow creating a new Proposed concept AND its Proposed
        // SourcedFrom edge (via TransactionVariable Define(ID) -> Use(SourceRecordID)) succeeds atomically!
        const createBundleTg = await ctx.Provider.CreateTransactionGroup();
        const tgConcept = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', importerUser);
        tgConcept.NewRecord();
        tgConcept.GraphID = targetGraph.ID;
        tgConcept.ConceptTypeID = lookups.TermConceptTypeID;
        tgConcept.Name = `W8 TxGroup Concept ${suffix}`;
        tgConcept.Description = 'Created atomically with its SourcedFrom edge via TransactionGroup.';
        tgConcept.Status = 'Proposed';
        tgConcept.TransactionGroup = createBundleTg;

        const tgEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', importerUser);
        tgEdge.NewRecord();
        tgEdge.GraphID = targetGraph.ID;
        tgEdge.EdgeTypeID = lookups.SourcedFromEdgeTypeID;
        tgEdge.SourceEntityID = lookups.ConceptsEntityID;
        tgEdge.SourceRecordID = '';
        tgEdge.TargetEntityID = lookups.ChunksEntityID;
        tgEdge.TargetRecordID = backedProvSource.ChunkID;
        tgEdge.Origin = 'Declared';
        tgEdge.Status = 'Proposed';
        tgEdge.TransactionGroup = createBundleTg;

        createBundleTg.AddVariable(new TransactionVariable('newConceptId', tgConcept, 'ID', 'Define'));
        createBundleTg.AddVariable(new TransactionVariable('newConceptId', tgEdge, 'SourceRecordID', 'Use'));

        const txBundleSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () =>
            (await tgConcept.Save()) && (await tgEdge.Save()) && (await createBundleTg.Submit()),
        );
        AssertEqual(
            txBundleSaved,
            true,
            `W8_1 (Should-fix #1): creating a new Proposed concept + Proposed SourcedFrom edge in one TransactionGroup must succeed (concept: ${tgConcept.LatestResult?.CompleteMessage ?? ''}; edge: ${tgEdge.LatestResult?.CompleteMessage ?? ''})`,
        );
        const tgConceptId = tgConcept.ID;
        const tgEdgeId = tgEdge.ID;
        tracker.ConceptIDs.push(tgConceptId);
        tracker.EdgeIDs.push(tgEdgeId);
        tracker.Cleanups.push(async () => {
            const se = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
            if (await se.InnerLoad(CompositeKey.FromID(tgEdgeId))) { // first-pk-ok: MJ: Graph Edges single PK ID
                await se.Delete();
            }
            const sc = await ctx.Provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', ctx.User);
            if (await sc.InnerLoad(CompositeKey.FromID(tgConceptId))) { // first-pk-ok: MJ: Graph Concepts single PK ID
                await sc.Delete();
            }
        });
        const reloadedTgEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
        Assert(await reloadedTgEdge.Load(tgEdgeId), 'W8_1 (Should-fix #1): atomically created Proposed SourcedFrom edge must load');
        Assert(
            UUIDsEqual(reloadedTgEdge.SourceRecordID, tgConceptId),
            `W8_1 (Should-fix #1): edge SourceRecordID must match newly created concept ID '${tgConceptId}' (got '${reloadedTgEdge.SourceRecordID}')`,
        );
        AssertEqual(reloadedTgEdge.Status, 'Proposed', 'W8_1 (Should-fix #1): atomically created SourcedFrom edge status must be Proposed');

        // Pro-audit security check on Should-fix #1: binding TargetEntityID via 'Use' TransactionVariable with a
        // hardcoded non-existent TargetRecordID MUST be refused (cannot skip CheckGraphEdgeEndpointsExist!).
        const sneakyTargetVarTg = await ctx.Provider.CreateTransactionGroup();
        const sneakyEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', importerUser);
        sneakyEdge.NewRecord();
        sneakyEdge.GraphID = targetGraph.ID;
        sneakyEdge.EdgeTypeID = lookups.SourcedFromEdgeTypeID;
        sneakyEdge.SourceEntityID = lookups.ConceptsEntityID;
        sneakyEdge.SourceRecordID = tgConceptId;
        sneakyEdge.TargetEntityID = '';
        sneakyEdge.TargetRecordID = randomUUID();
        sneakyEdge.Origin = 'Declared';
        sneakyEdge.Status = 'Proposed';
        sneakyEdge.TransactionGroup = sneakyTargetVarTg;
        sneakyTargetVarTg.AddVariable(new TransactionVariable('spoofEntId', tgConcept, 'Description', 'Define'));
        sneakyTargetVarTg.AddVariable(new TransactionVariable('spoofEntId', sneakyEdge, 'TargetEntityID', 'Use'));
        const sneakyEdgeSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => sneakyEdge.Save());
        AssertEqual(
            sneakyEdgeSaved,
            false,
            'W8_1 (Should-fix #1 security): binding TargetEntityID via TransactionVariable MUST be refused',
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
            importerUser,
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
        // Grant the built-in UI role so default-on native DB RLS on MJ: User Settings
        // (sp_rls_UserSetting / pol_rls_usersetting_select) permits runAsUser to read its own rows
        // while MJ: Query Permissions remains scoped exclusively to runnerRole.
        const runAsUiRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
        runAsUiRole.NewRecord();
        runAsUiRole.UserID = runAsUser.ID;
        runAsUiRole.RoleID = lookups.UIRoleID;
        Assert(await runAsUiRole.Save(), `W8_2: failed assigning UI role to runAsUser: ${runAsUiRole.LatestResult?.CompleteMessage ?? ''}`);
        tracker.Cleanups.push(async () => {
            const loadedUr = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
            if (await loadedUr.InnerLoad(CompositeKey.FromID(runAsUiRole.ID))) { // first-pk-ok: MJ: User Roles single PK ID
                await loadedUr.Delete();
            }
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', runAsUiRole.ID);
        });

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

        // Insert 8 metric rows owned by runAsUser (so COUNT(*) = 8 > ThresholdValue 5 under default-on native RLS)
        extraCleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'UserSetting')} WHERE ${QuoteIdent(ctx, 'Setting')} LIKE '${EscapeSQLString(metricSettingPrefix)}%'`,
            );
        });
        const metricSettingIds: string[] = [];
        const breachSettingCount = 8;
        for (let i = 0; i < breachSettingCount; i += 1) {
            const setting = await ctx.Provider.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', ctx.User);
            setting.NewRecord();
            setting.UserID = runAsUser.ID;
            setting.Setting = `${metricSettingPrefix}row_${i}`;
            setting.Value = '1';
            Assert(await setting.Save(), `W8_2: failed saving metric setting row ${i}: ${setting.LatestResult?.CompleteMessage ?? ''}`);
            metricSettingIds.push(setting.ID);
        }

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
