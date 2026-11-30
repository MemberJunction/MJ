/**
 * @fileoverview More `canon-wave1b-extraction` (IT201) checks, on a real database (SQL Server and
 * PostgreSQL), covering Finding 108, Finding 110, Finding 116 (isolated GraphStage item state),
 * and Finding 119 (immediate rerun success verification):
 *
 *   - `canon-wave1b-extraction.W1B_9` (finding 108): two runs over the same content leave the same
 *     concept rows when the model rewords an existing concept on the second run.
 *   - `canon-wave1b-extraction.W1B_10` (findings 110, 116, 119): through the `Content Pipeline — Graph`
 *     Record Process, a cost-cap stop writes `GraphOverlay:State = 'Retry'` and
 *     `GraphOverlay:RetryDelaySeconds` (NEVER `ContentItem.RetryAfter`), an immediate rerun succeeds
 *     (`result.Success === true`) with 0 calls, and once `GraphOverlay:RetryDelaySeconds` elapses (`'0'`),
 *     run 3 extracts section 3 only and marks `GraphOverlay:State = 'Complete'`.
 *   - `canon-wave1b-extraction.W1B_11` (finding 116): with `GraphStage` in `Retry`, `ContentItem.RetryAfter`
 *     remains `null` and the real `Content Pipeline — Settle Item Embedding` Record Process still settles
 *     `ContentItem.EmbeddingStatus` to `'Complete'`.
 *   - `canon-wave1b-extraction.W1B_12` (finding 116): a `GraphStage` `Complete` or `Skipped` result through
 *     `RecordProcessExecutor` / `PipelineProcessor` never clears another stage's `ContentItem.RetryCount`
 *     or `ContentItem.RetryAfter` backoff.
 *   - `canon-wave1b-extraction.W1B_13` (finding 116): graph building OFF (`GraphID = null` and `GraphID` set
 *     with `Enabled: false`) selects ZERO items in `Content Pipeline — Graph`, and a non-transient fatal
 *     section error writes `GraphFatal:<section>` so the next run makes 0 model calls for that section.
 *   - `canon-wave1b-extraction.W1B_14` (findings 126, 127): through the real `Content Pipeline — Graph`
 *     `ScopeFilter` on SQL Server and PostgreSQL: (a) absence of explicit opt-in flag (`GraphID` only,
 *     unrelated `{"OtherFeature":{"Enabled":true}}`, `Enabled:false` + `EnableGraphOverlay:true`, or
 *     malformed JSON) selects 0 items while `{"GraphOverlay":{"Enabled":true}}` selects the item;
 *     (b) timestamp-aware state invalidation re-selects `Complete`/`Fatal` items after `ContentItem`,
 *     `ContentSource`, `TemplateContent` (`Graph Concept Extraction`), or `canon.%` `ApplicationSetting`
 *     edits; and (c) corrupt `GraphOverlay:RetryDelaySeconds = 'not-an-int'` never crashes selection.
 */

import { randomUUID } from 'node:crypto';
import { RunView } from '@memberjunction/core';
import {
    MJAIPromptEntity,
    MJApplicationSettingEntity,
    MJContentItemAttributeEntity,
    MJContentItemEntity,
    MJGraphEdgeEntity,
    MJRecordProcessEntity,
    MJTemplateContentEntity,
} from '@memberjunction/core-entities';
import {
    BaseConceptSynthesizer,
    BasePipelineStage,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphModelExtractionError,
    IGraphModelExtractor,
    ModelResolutionCheckResult,
} from '@memberjunction/content-pipeline-base';
import {
    BuildFatalSectionAttributeName,
    CONTENT_PIPELINE_GRAPH_PROCESS_ID,
    DefaultStorageFactories,
    EntityGraphOverlayStore,
    GRAPH_RETRY_DELAY_ATTRIBUTE,
    GRAPH_STAGE,
    GRAPH_STATE_ATTRIBUTE,
    GraphStage,
    GraphStageExecutionSummary,
    PipelineProcessor,
    RegisterPipelineWorkType,
    SaveGraphItemComplete,
    SaveGraphItemFatal,
} from '@memberjunction/content-pipeline';
import { RecordProcessExecutor } from '@memberjunction/record-set-processor';
import type { ProcessRunResult } from '@memberjunction/record-set-processor-base';
import { EscapeSQLString, MJGlobal, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    BuildLiveStageContext,
    BuildWorkingRecord,
    CANON_WAVE1B_BUNDLE,
    type CleanupFn,
    CreateDbFixture,
    CreateDbFixtureWithoutGraph,
    CreateFixtureGraph,
    DeleteEntitiesByFilter,
    ModelConcept,
    ModelSourcedFromSection,
    ReadGraphConcepts,
    RunCleanups,
    SnapshotConcept,
} from './canon-wave1b-extraction.fixtures';
import {
    BuildDeterministicDbVectorAdapter,
    WithRecordProcessVectorAdapter,
} from './canon-wave1b-extraction-vector-adapter';

const BUNDLE = CANON_WAVE1B_BUNDLE;
const SETTLE_ITEM_EMBEDDING_PROCESS_ID = '01E943AE-970A-4E00-AF08-BBF5AA6B560D';
const TIMESTAMP_TICK_MS = 25; // Ensures DB __mj_UpdatedAt strictly advances between sequential saves on SS & PG

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** What the W1B_10 stub extractor saw: the section IDs it was called for, in order. */
interface CappedStubCalls {
    readonly SectionIDs: string[];
}

/**
 * Registers, under `key`, a stub extractor class the pipeline selects by `SynthesizerKey` exactly as it
 * selects the production one. Each call costs $0.04 and returns one hand-written concept per section.
 */
function registerCappedStubSynthesizer(key: string, suffix: string, calls: CappedStubCalls): void {
    class CappedStubSynthesizer extends BaseConceptSynthesizer implements IGraphModelExtractor {
        public readonly Key = key;

        public async CanResolveModel(): Promise<ModelResolutionCheckResult> {
            return { Resolved: true };
        }

        public async ExtractSection(req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> {
            calls.SectionIDs.push(req.Section.SectionID);
            return {
                Concepts: [ModelConcept(cappedConceptName(suffix, req.Section.SectionID), { ConceptType: 'Term' })],
                Edges: [],
                ModelResolved: true,
                CostUSD: 0.04,
            };
        }
    }
    MJGlobal.Instance.ClassFactory.Register(BaseConceptSynthesizer, CappedStubSynthesizer, key);
}

/** The W1B_10 concept for a section, named from the section's ID so each section's concept is distinct. */
function cappedConceptName(suffix: string, sectionID: string): string {
    return `Capped ${sectionID.toLowerCase()} ${suffix}`;
}

async function loadItem(ctx: IntegrationCheckContext, itemID: string): Promise<MJContentItemEntity> {
    const item = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
    Assert(await item.Load(itemID), `Content Item ${itemID} must load`);
    return item;
}

async function readItemAttributeMap(ctx: IntegrationCheckContext, itemID: string): Promise<Map<string, string>> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<Pick<MJContentItemAttributeEntity, 'Name' | 'Value'>>(
        {
            EntityName: 'MJ: Content Item Attributes',
            Fields: ['Name', 'Value'],
            ExtraFilter: `ContentItemID = '${EscapeSQLString(itemID)}'`,
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(res.Success, `RunView MJ: Content Item Attributes failed: ${res.ErrorMessage}`);
    const map = new Map<string, string>();
    for (const row of res.Results ?? []) {
        map.set(row.Name, row.Value);
    }
    return map;
}

async function loadItemAttributeEntity(
    ctx: IntegrationCheckContext,
    itemID: string,
    attrName: string,
): Promise<MJContentItemAttributeEntity | null> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJContentItemAttributeEntity>(
        {
            EntityName: 'MJ: Content Item Attributes',
            ExtraFilter: `ContentItemID = '${EscapeSQLString(itemID)}' AND Name = '${EscapeSQLString(attrName)}'`,
            ResultType: 'entity_object',
            MaxRows: 1,
        },
        ctx.User,
    );
    Assert(res.Success, `RunView MJ: Content Item Attributes ('${attrName}') failed: ${res.ErrorMessage}`);
    return res.Results?.[0] ?? null;
}

export const CanonWave1bExtractionRerunChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.W1B_9`,
        Name: 'W1B_9: Two runs over the same content leave the same concept rows when the model rewords an existing concept on the second run (finding 108)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const conceptName = `Grace Period Rule ${s}`;
                const fixture = await CreateDbFixture(ctx, cleanups, { suffix: s, chunkTexts: [`${conceptName}: a lapsed member may renew within 14 days without penalty.`] });

                let calls = 0;
                let offeredOnSecondCall: string[] = [];
                const extractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req): Promise<ExtractSectionConceptsResult> => {
                        calls++;
                        if (calls === 2) {
                            offeredOnSecondCall = req.ExistingConcepts.map((c) => c.ConceptID);
                        }
                        const description = calls === 1 ? 'A lapsed member may renew within 14 days.' : 'REWORDED: members who lapse get a two-week renewal window.';
                        return {
                            Concepts: [ModelConcept(conceptName, { Description: description, Specification: description })],
                            Edges: [ModelSourcedFromSection(conceptName)],
                            ModelResolved: true,
                            CostUSD: 0.001,
                        };
                    },
                };
                const stage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const overlay = { EnableGraphOverlay: true, GraphID: fixture.Graph.ID };

                const rec1 = BuildWorkingRecord(fixture, []);
                const run1 = await stage.Run(rec1, BuildLiveStageContext(ctx, overlay, { ModelExtractor: extractor }));
                AssertEqual(run1.Status, 'Complete', `Run one should complete: ${run1.Message ?? ''}`);
                const afterRun1 = await ReadGraphConcepts(ctx, fixture.Graph.ID);
                AssertEqual(afterRun1.map((c) => c.Name).join(','), conceptName, 'Run one writes exactly the one concept');
                const conceptX = afterRun1[0];
                const edgeRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJGraphEdgeEntity>(
                    { EntityName: 'MJ: Graph Edges', ExtraFilter: `GraphID = '${EscapeSQLString(fixture.Graph.ID)}'`, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(
                    (edgeRes.Results ?? []).some((e) => e.EdgeType === 'SourcedFrom' && UUIDsEqual(e.SourceRecordID, conceptX.ID) && UUIDsEqual(e.TargetRecordID, fixture.Chunks[0].ID)),
                    `Run one must write X's SourcedFrom edge to its section, so X is offered next time; edges: ${JSON.stringify((edgeRes.Results ?? []).map((e) => [e.EdgeType, e.SourceRecordID, e.TargetRecordID]))}; run summary: ${JSON.stringify(rec1.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary'))}`,
                );
                const snapshotAfterRun1 = JSON.stringify(afterRun1.map(SnapshotConcept));

                // Forget the section hashes so run two extracts the unchanged section again.
                await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Attributes', `ContentItemID = '${EscapeSQLString(fixture.Item.ID)}' AND Name LIKE 'GraphHash:%'`);

                const run2 = await stage.Run(BuildWorkingRecord(fixture, []), BuildLiveStageContext(ctx, overlay, { ModelExtractor: extractor }));
                AssertEqual(run2.Status, 'Complete', `Run two should complete: ${run2.Message ?? ''}`);
                AssertEqual(calls, 2, 'Run two must call the model again (its section hash was removed)');
                Assert(offeredOnSecondCall.some((id) => UUIDsEqual(id, conceptX.ID)), `X must be offered to the model on run two, got ${JSON.stringify(offeredOnSecondCall)}`);
                const afterRun2 = await ReadGraphConcepts(ctx, fixture.Graph.ID);
                AssertEqual(
                    JSON.stringify(afterRun2.map(SnapshotConcept)),
                    snapshotAfterRun1,
                    `Run two must leave the same concept rows (same IDs, unchanged columns); names now: ${JSON.stringify(afterRun2.map((c) => c.Name))}`,
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    {
        Id: `${BUNDLE}.W1B_10`,
        Name: 'W1B_10: Through the Graph Record Process, a cost-cap stop sets GraphOverlay:State=Retry + RetryDelaySeconds (not ContentItem.RetryAfter), immediate rerun succeeds with 0 calls, and run 3 after delay extracts section 3 and marks Complete (findings 110, 116, 119)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const key = `W1B Capped Stub ${s}`;
                const calls: CappedStubCalls = { SectionIDs: [] };
                registerCappedStubSynthesizer(key, s, calls);
                RegisterPipelineWorkType();

                const fixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: s,
                    chunkTexts: ['Section1 dues are billed annually.', 'Section2 late fees apply after 30 days.', 'Section3 refunds are prorated monthly.'],
                    embeddingStatus: 'Complete',
                    sourceConfiguration: {
                        GraphOverlay: { EnableGraphOverlay: true, SynthesizerKey: key, MaxCostPerRunUSD: 0.05 },
                    },
                });

                const runIDs: string[] = [];
                cleanups.push(async () => {
                    for (const runID of runIDs) {
                        await DeleteEntitiesByFilter(ctx, 'MJ: Process Run Details', `ProcessRunID = '${EscapeSQLString(runID)}'`);
                        await DeleteEntitiesByFilter(ctx, 'MJ: Process Runs', `ID = '${EscapeSQLString(runID)}'`);
                    }
                });

                const rp = await ctx.Provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', ctx.User);
                Assert(await rp.Load(CONTENT_PIPELINE_GRAPH_PROCESS_ID), `The Graph Record Process ${CONTENT_PIPELINE_GRAPH_PROCESS_ID} must exist`);
                Assert(
                    (rp.ScopeFilter ?? '').includes(GRAPH_RETRY_DELAY_ATTRIBUTE) && (rp.ScopeFilter ?? '').includes(GRAPH_STATE_ATTRIBUTE),
                    `The Graph Record Process's ScopeFilter must honour isolated GraphOverlay state/delay attributes (push metadata/record-processes), got '${rp.ScopeFilter ?? ''}'`,
                );

                const store = new EntityGraphOverlayStore();
                const vectorHarness = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: true,
                    SettingsOverrides: { PromptConceptMinScore: 0.0, PromptGroundingMinScore: 0.0, ConceptMatchMinScore: 0.95 },
                });

                const runGraphProcess = async (): Promise<ProcessRunResult> =>
                    WithRecordProcessVectorAdapter(
                        vectorHarness.Adapter,
                        async () => {
                            const result = await new RecordProcessExecutor().Run(rp, {
                                ContextUser: ctx.User,
                                Provider: ctx.Provider,
                                TriggeredBy: 'OnDemand',
                                Scope: { Kind: 'filter', Filter: `(${rp.ScopeFilter}) AND ID = '${EscapeSQLString(fixture.Item.ID)}'` },
                            });
                            if (result.ProcessRunID) {
                                runIDs.push(result.ProcessRunID);
                            }
                            return result;
                        },
                        { GraphOverlayStore: store },
                    );

                const sectionNumberByChunkID = new UUIDMap<number>();
                fixture.Chunks.forEach((c, i) => sectionNumberByChunkID.Set(c.ID, i + 1));
                const sectionIndexes = (ids: readonly string[]): number[] => ids.map((id) => sectionNumberByChunkID.Get(id) ?? 0);

                // Run 1: $0.04 + $0.04 hits $0.05 cap after sections [1, 2], leaving section 3.
                const run1 = await runGraphProcess();
                AssertEqual(JSON.stringify(sectionIndexes(calls.SectionIDs)), '[1,2]', `Run 1 must extract sections 1 and 2, then stop at the cap: ${JSON.stringify(run1)}`);
                const afterRun1 = await loadItem(ctx, fixture.Item.ID);
                AssertEqual(afterRun1.RetryAfter, null, 'Finding 116: GraphStage Retry must NOT set ContentItem.RetryAfter');
                const attrsAfterRun1 = await readItemAttributeMap(ctx, fixture.Item.ID);
                AssertEqual(attrsAfterRun1.get(GRAPH_STATE_ATTRIBUTE), 'Retry', `GraphOverlay:State must be 'Retry' after cost-cap stop`);
                const delaySeconds = Number.parseInt(attrsAfterRun1.get(GRAPH_RETRY_DELAY_ATTRIBUTE) ?? '', 10);
                Assert(Number.isFinite(delaySeconds) && delaySeconds > 0, `GraphOverlay:RetryDelaySeconds must be a positive integer, got '${attrsAfterRun1.get(GRAPH_RETRY_DELAY_ATTRIBUTE) ?? ''}'`);

                // Run 2 (immediate): succeeds cleanly (Finding 119) and selects 0 items (0 model calls).
                const run2 = await runGraphProcess();
                AssertEqual(run2.Status, 'Completed', `Immediate rerun must complete cleanly (finding 119): ${JSON.stringify(run2)}`);
                AssertEqual(run2.Error, 0, `Immediate rerun must have 0 errors (finding 119): ${JSON.stringify(run2)}`);
                AssertEqual(run2.Processed, 0, `Immediate rerun must select 0 waiting items: ${JSON.stringify(run2)}`);
                AssertEqual(calls.SectionIDs.length, 2, 'An immediate rerun must not select the waiting item (0 additional model calls)');

                // Simulate backoff elapsed by setting GraphOverlay:RetryDelaySeconds to '0'.
                const delayAttr = await loadItemAttributeEntity(ctx, fixture.Item.ID, GRAPH_RETRY_DELAY_ATTRIBUTE);
                Assert(delayAttr != null, 'GraphOverlay:RetryDelaySeconds attribute entity must load');
                delayAttr!.Value = '0';
                Assert(await delayAttr!.Save(), `Failed updating GraphOverlay:RetryDelaySeconds to '0': ${delayAttr!.LatestResult?.CompleteMessage}`);

                // Run 3: fresh spend; sections 1 and 2 are cached, so ONLY section 3 is extracted and State becomes Complete.
                const run3 = await runGraphProcess();
                AssertEqual(run3.Status, 'Completed', `Run 3 must complete: ${JSON.stringify(run3)}`);
                AssertEqual(run3.Success, 1, `Run 3 must succeed on 1 item: ${JSON.stringify(run3)}`);
                AssertEqual(run3.Error, 0, `Run 3 must have 0 errors: ${JSON.stringify(run3)}`);
                AssertEqual(JSON.stringify(sectionIndexes(calls.SectionIDs.slice(2))), '[3]', `Run 3 must extract only section 3: ${JSON.stringify(run3)}`);
                const attrsAfterRun3 = await readItemAttributeMap(ctx, fixture.Item.ID);
                AssertEqual(attrsAfterRun3.get(GRAPH_STATE_ATTRIBUTE), 'Complete', `GraphOverlay:State must be 'Complete' after all sections finish`);
                AssertEqual(attrsAfterRun3.has(GRAPH_RETRY_DELAY_ATTRIBUTE), false, 'GraphOverlay:RetryDelaySeconds must be deleted once Complete');
                const names = new Set((await ReadGraphConcepts(ctx, fixture.Graph.ID)).map((c) => c.Name));
                for (const chunk of fixture.Chunks) {
                    const expected = cappedConceptName(s, chunk.ID);
                    Assert(names.has(expected), `Concept '${expected}' must exist after run 3, got ${JSON.stringify([...names])}`);
                }
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    {
        Id: `${BUNDLE}.W1B_11`,
        Name: 'W1B_11: With GraphStage in Retry, ContentItem.RetryAfter remains null and Content Pipeline — Settle Item Embedding still settles EmbeddingStatus to Complete (finding 116)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                RegisterPipelineWorkType();

                const fixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: s,
                    chunkTexts: [
                        'Section 1 bylaws retention rule.',
                        'Section 2 member renewal policy.',
                        'Section 3 board voting quorum rule.',
                    ],
                    embeddingStatus: 'Pending',
                    sourceConfiguration: {
                        GraphOverlay: { EnableGraphOverlay: true, MaxCostPerRunUSD: 0.05 },
                    },
                });

                const runIDs: string[] = [];
                cleanups.push(async () => {
                    for (const runID of runIDs) {
                        await DeleteEntitiesByFilter(ctx, 'MJ: Process Run Details', `ProcessRunID = '${EscapeSQLString(runID)}'`);
                        await DeleteEntitiesByFilter(ctx, 'MJ: Process Runs', `ID = '${EscapeSQLString(runID)}'`);
                    }
                });

                const costCapExtractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req) => ({
                        Concepts: [ModelConcept(`Settle Coexist ${s}-${req.Section.Sequence}`, { ConceptType: 'Term' })],
                        Edges: [],
                        ModelResolved: true,
                        CostUSD: 0.04,
                    }),
                };

                const store = new EntityGraphOverlayStore();
                const vectorHarness = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: true,
                    SettingsOverrides: { PromptConceptMinScore: 0.0, PromptGroundingMinScore: 0.0, ConceptMatchMinScore: 0.95 },
                });

                // Run GraphStage through real PipelineProcessor to trigger cost-cap Retry.
                const processor = new PipelineProcessor(
                    {
                        Stages: [GRAPH_STAGE],
                        IsTest: false,
                        Configuration: {
                            GraphOverlayStore: store,
                            CanonVectorAdapter: vectorHarness.Adapter,
                            ModelExtractor: costCapExtractor,
                        },
                    },
                    DefaultStorageFactories,
                );
                const contentItemEntity = ctx.Provider.EntityByName('MJ: Content Items');
                Assert(contentItemEntity != null, 'MJ: Content Items entity metadata must exist');
                const graphResult = await processor.ProcessRecord(
                    { EntityID: contentItemEntity!.ID, RecordID: fixture.Item.ID },
                    {
                        ContextUser: ctx.User,
                        Provider: ctx.Provider,
                        RecordProcessID: CONTENT_PIPELINE_GRAPH_PROCESS_ID,
                        ProcessRunID: randomUUID(),
                    },
                );
                AssertEqual(graphResult.Status, 'Failed', `Cost-cap Retry maps to non-complete RecordResult, got ${JSON.stringify(graphResult)}`);

                const afterGraph = await loadItem(ctx, fixture.Item.ID);
                AssertEqual(afterGraph.RetryAfter, null, 'ContentItem.RetryAfter must remain null while GraphStage is in Retry');
                AssertEqual(afterGraph.EmbeddingStatus, 'Pending', 'EmbeddingStatus is still Pending before SettleItemEmbedding runs');
                const attrs = await readItemAttributeMap(ctx, fixture.Item.ID);
                AssertEqual(attrs.get(GRAPH_STATE_ATTRIBUTE), 'Retry', 'GraphOverlay:State must be Retry');

                // Now run the REAL Content Pipeline — Settle Item Embedding Record Process scoped to this item.
                const settleRP = await ctx.Provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', ctx.User);
                Assert(await settleRP.Load(SETTLE_ITEM_EMBEDDING_PROCESS_ID), `Settle Item Embedding Record Process ${SETTLE_ITEM_EMBEDDING_PROCESS_ID} must exist`);
                const settleResult = await new RecordProcessExecutor().Run(settleRP, {
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                    TriggeredBy: 'OnDemand',
                    Scope: { Kind: 'filter', Filter: `(${settleRP.ScopeFilter}) AND ID = '${EscapeSQLString(fixture.Item.ID)}'` },
                });
                if (settleResult.ProcessRunID) {
                    runIDs.push(settleResult.ProcessRunID);
                }
                AssertEqual(settleResult.Status, 'Completed', `SettleItemEmbedding must complete: ${JSON.stringify(settleResult)}`);
                AssertEqual(settleResult.Success, 1, `SettleItemEmbedding must succeed on 1 item: ${JSON.stringify(settleResult)}`);

                const settledItem = await loadItem(ctx, fixture.Item.ID);
                AssertEqual(settledItem.EmbeddingStatus, 'Complete', 'SettleItemEmbedding must settle EmbeddingStatus to Complete even while GraphStage is in Retry');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    {
        Id: `${BUNDLE}.W1B_12`,
        Name: 'W1B_12: GraphStage Complete and Skipped results through RecordProcessExecutor / PipelineProcessor do not clear another stage RetryCount or RetryAfter backoff (finding 116)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const key = `W1B Backoff Preserve Stub ${s}`;
                registerCappedStubSynthesizer(key, s, { SectionIDs: [] });
                RegisterPipelineWorkType();

                // Case A: Complete via RecordProcessExecutor
                const fixtureComplete = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-complete`,
                    chunkTexts: ['Complete case: member dues policy.'],
                    embeddingStatus: 'Complete',
                    sourceConfiguration: {
                        GraphOverlay: { EnableGraphOverlay: true, SynthesizerKey: key },
                    },
                });
                // Case B: Skipped via PipelineProcessor (source disabled)
                const fixtureSkipped = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-skipped`,
                    chunkTexts: ['Skipped case: graph overlay disabled.'],
                    embeddingStatus: 'Complete',
                    sourceConfiguration: {
                        GraphOverlay: { Enabled: false },
                    },
                });

                const runIDs: string[] = [];
                cleanups.push(async () => {
                    for (const runID of runIDs) {
                        await DeleteEntitiesByFilter(ctx, 'MJ: Process Run Details', `ProcessRunID = '${EscapeSQLString(runID)}'`);
                        await DeleteEntitiesByFilter(ctx, 'MJ: Process Runs', `ID = '${EscapeSQLString(runID)}'`);
                    }
                });

                const futureRetryAfter = new Date(Date.now() + 60 * 60 * 1000);
                futureRetryAfter.setMilliseconds(0);

                for (const item of [fixtureComplete.Item, fixtureSkipped.Item]) {
                    item.RetryCount = 2;
                    item.RetryAfter = futureRetryAfter;
                    Assert(await item.Save(), `Failed seeding RetryCount/RetryAfter on item '${item.ID}': ${item.LatestResult?.CompleteMessage}`);
                }

                // Case A: Run real Content Pipeline — Graph Record Process to Complete
                const rp = await ctx.Provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', ctx.User);
                Assert(await rp.Load(CONTENT_PIPELINE_GRAPH_PROCESS_ID), 'Graph Record Process must load');
                const store = new EntityGraphOverlayStore();
                const vectorHarness = BuildDeterministicDbVectorAdapter(ctx, store, {
                    AutoIndexGraphConcepts: true,
                    SettingsOverrides: { PromptConceptMinScore: 0.0, PromptGroundingMinScore: 0.0, ConceptMatchMinScore: 0.95 },
                });

                const completeRun = await WithRecordProcessVectorAdapter(
                    vectorHarness.Adapter,
                    async () => {
                        const res = await new RecordProcessExecutor().Run(rp, {
                            ContextUser: ctx.User,
                            Provider: ctx.Provider,
                            TriggeredBy: 'OnDemand',
                            Scope: { Kind: 'filter', Filter: `(${rp.ScopeFilter}) AND ID = '${EscapeSQLString(fixtureComplete.Item.ID)}'` },
                        });
                        if (res.ProcessRunID) {
                            runIDs.push(res.ProcessRunID);
                        }
                        return res;
                    },
                    { GraphOverlayStore: store },
                );
                AssertEqual(completeRun.Status, 'Completed', `Complete Graph Record Process run must complete: ${JSON.stringify(completeRun)}`);
                AssertEqual(completeRun.Success, 1, `Complete Graph Record Process run must succeed on 1 item: ${JSON.stringify(completeRun)}`);
                AssertEqual((await ReadGraphConcepts(ctx, fixtureComplete.Graph.ID)).length, 1, 'Complete case must have persisted its concept');

                const afterComplete = await loadItem(ctx, fixtureComplete.Item.ID);
                AssertEqual(afterComplete.RetryCount, 2, 'GraphStage Complete must NOT clear another stage RetryCount');
                Assert(
                    afterComplete.RetryAfter != null && Math.abs(afterComplete.RetryAfter.getTime() - futureRetryAfter.getTime()) <= 2000,
                    `GraphStage Complete must preserve another stage RetryAfter (${futureRetryAfter.toISOString()}), got ${afterComplete.RetryAfter?.toISOString() ?? 'null'}`,
                );

                // Case B: Run GraphStage through PipelineProcessor returning Skipped
                const contentItemEntity = ctx.Provider.EntityByName('MJ: Content Items');
                Assert(contentItemEntity != null, 'MJ: Content Items entity metadata must exist');
                const skippedProcessor = new PipelineProcessor(
                    {
                        Stages: [GRAPH_STAGE],
                        IsTest: false,
                        Configuration: { GraphOverlayStore: store, CanonVectorAdapter: vectorHarness.Adapter },
                    },
                    DefaultStorageFactories,
                );
                const skippedResult = await skippedProcessor.ProcessRecord(
                    { EntityID: contentItemEntity!.ID, RecordID: fixtureSkipped.Item.ID },
                    {
                        ContextUser: ctx.User,
                        Provider: ctx.Provider,
                        RecordProcessID: CONTENT_PIPELINE_GRAPH_PROCESS_ID,
                        ProcessRunID: randomUUID(),
                    },
                );
                AssertEqual(skippedResult.Status, 'Skipped', `Disabled source must yield Skipped, got ${JSON.stringify(skippedResult)}`);

                const afterSkipped = await loadItem(ctx, fixtureSkipped.Item.ID);
                AssertEqual(afterSkipped.RetryCount, 2, 'GraphStage Skipped must NOT clear another stage RetryCount');
                Assert(
                    afterSkipped.RetryAfter != null && Math.abs(afterSkipped.RetryAfter.getTime() - futureRetryAfter.getTime()) <= 2000,
                    `GraphStage Skipped must preserve another stage RetryAfter (${futureRetryAfter.toISOString()}), got ${afterSkipped.RetryAfter?.toISOString() ?? 'null'}`,
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    {
        Id: `${BUNDLE}.W1B_13`,
        Name: 'W1B_13: Graph building OFF selects zero items in Content Pipeline — Graph, and a fatal section error persists GraphFatal:<section> and is not paid for again on rerun (finding 116)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);

                // Part A: Graph building OFF selects 0 items in Content Pipeline — Graph ScopeFilter
                const offNoGraph = await CreateDbFixtureWithoutGraph(ctx, cleanups, {
                    suffix: `${s}-off-none`,
                    chunkTexts: ['Source with no GraphID and no GraphOverlay config.'],
                    embeddingStatus: 'Complete',
                });
                const offExplicitDisabled = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-off-disabled`,
                    chunkTexts: ['Source with GraphID set but Enabled: false.'],
                    embeddingStatus: 'Complete',
                    sourceConfiguration: {
                        GraphOverlay: { Enabled: false },
                    },
                });

                const rp = await ctx.Provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', ctx.User);
                Assert(await rp.Load(CONTENT_PIPELINE_GRAPH_PROCESS_ID), 'Graph Record Process must load');
                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const offFilter = `(${rp.ScopeFilter}) AND ID IN ('${EscapeSQLString(offNoGraph.Item.ID)}', '${EscapeSQLString(offExplicitDisabled.Item.ID)}')`;
                const offRes = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Content Items', Fields: ['ID'], ExtraFilter: offFilter, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(offRes.Success, `RunView with Content Pipeline — Graph ScopeFilter failed: ${offRes.ErrorMessage}`);
                AssertEqual(
                    offRes.Results.length,
                    0,
                    `Graph building OFF must select 0 items, got ${JSON.stringify(offRes.Results.map((r) => r.ID))}`,
                );

                // Part B: Non-transient GraphModelExtractionError writes GraphFatal:<section1> and is NOT retried
                const fatalFixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-fatal`,
                    chunkTexts: [
                        'Section 1 triggers a non-transient fatal model error.',
                        'Section 2 succeeds cleanly on the subsequent run.',
                    ],
                });

                const section1ID = fatalFixture.Chunks[0].ID;
                const section2ID = fatalFixture.Chunks[1].ID;
                const callsBySection = new Map<string, number>();

                const fatalOnFirstSectionExtractor: IGraphModelExtractor = {
                    CanResolveModel: async () => ({ Resolved: true }),
                    ExtractSection: async (req) => {
                        const norm = req.Section.SectionID.toLowerCase();
                        callsBySection.set(norm, (callsBySection.get(norm) ?? 0) + 1);
                        if (UUIDsEqual(req.Section.SectionID, section1ID)) {
                            throw new GraphModelExtractionError('Non-transient schema refusal on section 1');
                        }
                        return {
                            Concepts: [ModelConcept(`Survived Section 2 ${s}`, { ConceptType: 'Policy' })],
                            Edges: [],
                            ModelResolved: true,
                            CostUSD: 0.002,
                        };
                    },
                };

                const stage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
                const overlay = { EnableGraphOverlay: true, GraphID: fatalFixture.Graph.ID };

                // Run 1: section 1 throws non-transient GraphModelExtractionError and records GraphFatal:<section1>.
                let threwFatal = false;
                try {
                    await stage.Run(
                        BuildWorkingRecord(fatalFixture, []),
                        BuildLiveStageContext(ctx, overlay, { ModelExtractor: fatalOnFirstSectionExtractor }),
                    );
                } catch (err) {
                    threwFatal = err instanceof GraphModelExtractionError;
                }
                Assert(threwFatal, 'Run 1 must throw GraphModelExtractionError from section 1');
                AssertEqual(callsBySection.get(section1ID.toLowerCase()) ?? 0, 1, 'Section 1 called once on run 1');

                const fatalAttrName = BuildFatalSectionAttributeName(section1ID);
                const attrsAfterRun1 = await readItemAttributeMap(ctx, fatalFixture.Item.ID);
                Assert(
                    (attrsAfterRun1.get(fatalAttrName) ?? '').length > 0,
                    `Run 1 must persist '${fatalAttrName}' attribute, got keys ${JSON.stringify([...attrsAfterRun1.keys()])}`,
                );

                // Run 2: section 1 is skipped (0 calls), section 2 is extracted and persisted.
                const run2 = await stage.Run(
                    BuildWorkingRecord(fatalFixture, []),
                    BuildLiveStageContext(ctx, overlay, { ModelExtractor: fatalOnFirstSectionExtractor }),
                );
                AssertEqual(run2.Status, 'Complete', `Run 2 must complete after skipping fatal section 1: ${run2.Message ?? ''}`);
                AssertEqual(callsBySection.get(section1ID.toLowerCase()) ?? 0, 1, 'Fatal section 1 must NOT be paid for again on run 2 (0 new calls)');
                AssertEqual(callsBySection.get(section2ID.toLowerCase()) ?? 0, 1, 'Section 2 must be extracted on run 2');
                const concepts = await ReadGraphConcepts(ctx, fatalFixture.Graph.ID);
                AssertEqual(concepts.map((c) => c.Name).join(','), `Survived Section 2 ${s}`, 'Section 2 concept must persist');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    {
        Id: `${BUNDLE}.W1B_14`,
        Name: 'W1B_14: Content Pipeline — Graph ScopeFilter enforces explicit opt-in (Finding 126), invalidates Complete/Fatal on item/source/prompt/setting edits, and tolerates corrupt RetryDelaySeconds (Finding 127)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                const s = randomUUID().slice(0, 8);
                const rp = await ctx.Provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', ctx.User);
                Assert(await rp.Load(CONTENT_PIPELINE_GRAPH_PROCESS_ID), `Graph Record Process ${CONTENT_PIPELINE_GRAPH_PROCESS_ID} must exist`);
                const scopeFilter = rp.ScopeFilter ?? '';
                Assert(
                    scopeFilter.includes('JSON_VALUE') && scopeFilter.includes('TRY_CAST'),
                    `Graph ScopeFilter must include JSON_VALUE and TRY_CAST (push metadata/record-processes), got '${scopeFilter}'`,
                );

                const rv = RunView.FromMetadataProvider(ctx.Provider);
                const selectScoped = async (itemIDs: readonly string[]): Promise<string[]> => {
                    const inList = itemIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                    const res = await rv.RunView<{ ID: string }>(
                        { EntityName: 'MJ: Content Items', Fields: ['ID'], ExtraFilter: `(${scopeFilter}) AND ID IN (${inList})`, ResultType: 'simple', BypassCache: true },
                        ctx.User,
                    );
                    Assert(res.Success, `Graph ScopeFilter RunView failed: ${res.ErrorMessage}`);
                    return res.Results.map((r) => r.ID);
                };

                // 1. Finding 126: exact unified "graph building on" rule (absence of flag is OFF)
                const noFlagFixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-noflag`,
                    chunkTexts: ['GraphID set with no opt-in flag.'],
                    sourceConfiguration: null,
                });
                const unrelatedFlagFixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-other`,
                    chunkTexts: ['Unrelated feature Enabled: true.'],
                    sourceConfiguration: { OtherFeature: { Enabled: true } },
                });
                const disabledPrecedenceFixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-disprec`,
                    chunkTexts: ['Enabled: false must win over EnableGraphOverlay: true.'],
                    sourceConfiguration: { GraphOverlay: { Enabled: false, EnableGraphOverlay: true } },
                });
                const malformedJsonFixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-badjson`,
                    chunkTexts: ['Source with malformed Configuration JSON.'],
                    sourceConfiguration: null,
                });
                malformedJsonFixture.Source.Configuration = '{not-valid-json';
                Assert(await malformedJsonFixture.Source.Save(), `Failed saving malformed JSON fixture: ${malformedJsonFixture.Source.LatestResult?.CompleteMessage}`);

                const enabledFixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `${s}-on`,
                    chunkTexts: ['Explicit GraphOverlay.Enabled = true document.'],
                    sourceConfiguration: { GraphOverlay: { Enabled: true } },
                });

                const selectedF126 = await selectScoped([
                    noFlagFixture.Item.ID,
                    unrelatedFlagFixture.Item.ID,
                    disabledPrecedenceFixture.Item.ID,
                    malformedJsonFixture.Item.ID,
                    enabledFixture.Item.ID,
                ]);
                AssertEqual(selectedF126.length, 1, `Finding 126: only the explicitly enabled source may be selected, got ${JSON.stringify(selectedF126)}`);
                Assert(UUIDsEqual(selectedF126[0], enabledFixture.Item.ID), `Expected enabled item ${enabledFixture.Item.ID}, got ${selectedF126[0]}`);

                // 2. Finding 127a: edited ContentItem invalidates Complete state
                await sleep(TIMESTAMP_TICK_MS);
                await SaveGraphItemComplete(enabledFixture.Item.ID, ctx.Provider, ctx.User);
                AssertEqual((await selectScoped([enabledFixture.Item.ID])).length, 0, 'Finding 127a: Complete item must be excluded before edit');

                await sleep(TIMESTAMP_TICK_MS);
                const editableItem = await loadItem(ctx, enabledFixture.Item.ID);
                editableItem.Checksum = randomUUID();
                editableItem.Text = `Updated text ${s}`;
                Assert(await editableItem.Save(), `Failed updating ContentItem: ${editableItem.LatestResult?.CompleteMessage}`);
                AssertEqual((await selectScoped([enabledFixture.Item.ID])).length, 1, 'Finding 127a: updated ContentItem must be re-selected');

                // 3. Finding 127b: changed ContentSource.Configuration (2nd target graph) invalidates refreshed Complete state
                await sleep(TIMESTAMP_TICK_MS);
                await SaveGraphItemComplete(enabledFixture.Item.ID, ctx.Provider, ctx.User);
                const afterSecondComplete = await selectScoped([enabledFixture.Item.ID]);
                if (afterSecondComplete.length !== 0) {
                    const [attrRows, itemRow, srcRow] = await Promise.all([
                        rv.RunView<{ ID: string; Name: string; Value: string; __mj_UpdatedAt: unknown }>({ EntityName: 'MJ: Content Item Attributes', Fields: ['ID', 'Name', 'Value', '__mj_UpdatedAt'], ExtraFilter: `ContentItemID = '${EscapeSQLString(enabledFixture.Item.ID)}'`, ResultType: 'simple' }, ctx.User),
                        rv.RunView<{ __mj_UpdatedAt: unknown }>({ EntityName: 'MJ: Content Items', Fields: ['__mj_UpdatedAt'], ExtraFilter: `ID = '${EscapeSQLString(enabledFixture.Item.ID)}'`, ResultType: 'simple' }, ctx.User),
                        rv.RunView<{ __mj_UpdatedAt: unknown }>({ EntityName: 'MJ: Content Sources', Fields: ['__mj_UpdatedAt'], ExtraFilter: `ID = '${EscapeSQLString(enabledFixture.Source.ID)}'`, ResultType: 'simple' }, ctx.User),
                    ]);
                    AssertEqual(
                        afterSecondComplete.length,
                        0,
                        `Finding 127b: second SaveGraphItemComplete must refresh timestamp and exclude item (attrs=${JSON.stringify(attrRows.Results)}, item=${JSON.stringify(itemRow.Results)}, src=${JSON.stringify(srcRow.Results)})`,
                    );
                }

                const secondGraph = await CreateFixtureGraph(ctx, cleanups, `${s}-g2`);
                await sleep(TIMESTAMP_TICK_MS);
                enabledFixture.Source.Configuration = JSON.stringify({
                    GraphOverlay: { Enabled: true, TargetGraphs: [{ GraphID: enabledFixture.Graph.ID }, { GraphID: secondGraph.ID }] },
                });
                Assert(await enabledFixture.Source.Save(), `Failed updating ContentSource.Configuration: ${enabledFixture.Source.LatestResult?.CompleteMessage}`);
                AssertEqual((await selectScoped([enabledFixture.Item.ID])).length, 1, 'Finding 127b: source config change must re-select Complete item');

                // 4. Finding 127c: edited TemplateContent for 'Graph Concept Extraction' invalidates Complete state
                await sleep(TIMESTAMP_TICK_MS);
                await SaveGraphItemComplete(enabledFixture.Item.ID, ctx.Provider, ctx.User);
                AssertEqual((await selectScoped([enabledFixture.Item.ID])).length, 0, 'Finding 127c: refreshed Complete item must be excluded before prompt edit');

                const promptRes = await rv.RunView<Pick<MJAIPromptEntity, 'ID' | 'TemplateID'>>(
                    { EntityName: 'MJ: AI Prompts', Fields: ['ID', 'TemplateID'], ExtraFilter: `Name = 'Graph Concept Extraction'`, ResultType: 'simple', MaxRows: 1 },
                    ctx.User,
                );
                Assert(promptRes.Success && promptRes.Results.length === 1 && promptRes.Results[0].TemplateID != null, 'Seeded Graph Concept Extraction prompt with TemplateID must exist');
                const tcRes = await rv.RunView<MJTemplateContentEntity>(
                    { EntityName: 'MJ: Template Contents', ExtraFilter: `TemplateID = '${EscapeSQLString(promptRes.Results[0].TemplateID!)}'`, ResultType: 'entity_object', MaxRows: 1 },
                    ctx.User,
                );
                Assert(tcRes.Success && tcRes.Results.length === 1, 'TemplateContent for Graph Concept Extraction must exist');
                const templateContent = tcRes.Results[0];
                const originalTemplateText = templateContent.TemplateText;
                try {
                    await sleep(TIMESTAMP_TICK_MS);
                    templateContent.TemplateText = `${originalTemplateText ?? ''} `;
                    Assert(await templateContent.Save(), `Failed touching TemplateContent: ${templateContent.LatestResult?.CompleteMessage}`);
                    AssertEqual((await selectScoped([enabledFixture.Item.ID])).length, 1, 'Finding 127c: prompt TemplateContent edit must re-select Complete item');
                } finally {
                    templateContent.TemplateText = originalTemplateText;
                    Assert(await templateContent.Save(), `Failed restoring TemplateContent: ${templateContent.LatestResult?.CompleteMessage}`);
                }

                // 5. Finding 127d: Fatal item recovered by touching a canon.% ApplicationSetting
                await sleep(TIMESTAMP_TICK_MS);
                await SaveGraphItemFatal(enabledFixture.Item.ID, ctx.Provider, ctx.User);
                AssertEqual((await selectScoped([enabledFixture.Item.ID])).length, 0, 'Finding 127d: Fatal item must be excluded before canon.% setting change');

                const settingRes = await rv.RunView<MJApplicationSettingEntity>(
                    { EntityName: 'MJ: Application Settings', ExtraFilter: `Name LIKE 'canon.%'`, ResultType: 'entity_object', MaxRows: 1 },
                    ctx.User,
                );
                Assert(settingRes.Success && settingRes.Results.length === 1, 'At least one canon.% ApplicationSetting must exist');
                const canonSetting = settingRes.Results[0];
                const originalComments = canonSetting.Comments;
                try {
                    await sleep(TIMESTAMP_TICK_MS);
                    canonSetting.Comments = `${originalComments ?? ''} [w1b14-touch-${s}]`.trim();
                    Assert(await canonSetting.Save(), `Failed touching canon.% ApplicationSetting: ${canonSetting.LatestResult?.CompleteMessage}`);
                    AssertEqual((await selectScoped([enabledFixture.Item.ID])).length, 1, 'Finding 127d: canon.% ApplicationSetting change must re-select Fatal item');
                } finally {
                    canonSetting.Comments = originalComments;
                    Assert(await canonSetting.Save(), `Failed restoring canon.% ApplicationSetting: ${canonSetting.LatestResult?.CompleteMessage}`);
                }

                // 6. Finding 127e: corrupt non-integer GraphOverlay:RetryDelaySeconds must NOT crash selection
                await DeleteEntitiesByFilter(
                    ctx,
                    'MJ: Content Item Attributes',
                    `ContentItemID = '${EscapeSQLString(enabledFixture.Item.ID)}' AND Name = '${EscapeSQLString(GRAPH_STATE_ATTRIBUTE)}'`,
                );
                const corruptDelay = await ctx.Provider.GetEntityObject<MJContentItemAttributeEntity>('MJ: Content Item Attributes', ctx.User);
                corruptDelay.NewRecord();
                corruptDelay.ContentItemID = enabledFixture.Item.ID;
                corruptDelay.Name = GRAPH_RETRY_DELAY_ATTRIBUTE;
                corruptDelay.Value = 'not-an-int';
                Assert(await corruptDelay.Save(), `Failed saving corrupt RetryDelaySeconds attribute: ${corruptDelay.LatestResult?.CompleteMessage}`);

                const selectedWithCorruptDelay = await selectScoped([enabledFixture.Item.ID]);
                AssertEqual(selectedWithCorruptDelay.length, 1, 'Finding 127e: corrupt non-integer RetryDelaySeconds must not crash or block selection');
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },
];

for (const check of CanonWave1bExtractionRerunChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
