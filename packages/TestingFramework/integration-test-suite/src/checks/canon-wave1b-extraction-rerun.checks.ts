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
    MJAIModelEntity,
    MJAIPromptEntity,
    MJAIPromptModelEntity,
    MJAIPromptTypeEntity,
    MJApplicationEntity,
    MJApplicationSettingEntity,
    MJContentFileTypeEntity,
    MJContentItemAttributeEntity,
    MJContentItemEntity,
    MJContentSourceEntity,
    MJContentSourceTypeEntity,
    MJContentTypeEntity,
    MJGraphConceptTypeEntity,
    MJGraphEdgeEntity,
    MJRecordProcessEntity,
    MJTemplateContentEntity,
    MJTemplateContentTypeEntity,
    MJTemplateEntity,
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
    GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE,
    GRAPH_STAGE,
    GRAPH_STATE_ATTRIBUTE,
    GraphStage,
    GraphStageExecutionSummary,
    LookupRejectedConceptsByNameOrSynonym,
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
    DeleteRecordChangesForRecord,
    FIXTURE_TAG,
    ModelConcept,
    ModelSourcedFromSection,
    ReadGraphConcepts,
    RunCleanups,
    SeedConcept,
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

async function withCleanups(fn: (cleanups: CleanupFn[]) => Promise<void>): Promise<void> {
    const cleanups: CleanupFn[] = [];
    let failed = false;
    try {
        await fn(cleanups);
    } catch (err) {
        failed = true;
        throw err;
    } finally {
        await RunCleanups(cleanups, failed);
    }
}

function registerProcessRunCleanup(ctx: IntegrationCheckContext, cleanups: CleanupFn[], runIDs: string[]): void {
    cleanups.push(async () => {
        for (const runID of runIDs) {
            await DeleteEntitiesByFilter(ctx, 'MJ: Process Run Details', `ProcessRunID = '${EscapeSQLString(runID)}'`);
            await DeleteEntitiesByFilter(ctx, 'MJ: Process Runs', `ID = '${EscapeSQLString(runID)}'`);
        }
    });
}

async function loadGraphRecordProcess(ctx: IntegrationCheckContext): Promise<MJRecordProcessEntity> {
    const rp = await ctx.Provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', ctx.User);
    Assert(await rp.Load(CONTENT_PIPELINE_GRAPH_PROCESS_ID), `Graph Record Process ${CONTENT_PIPELINE_GRAPH_PROCESS_ID} must exist`);
    return rp;
}

function buildGraphHarness(ctx: IntegrationCheckContext) {
    const store = new EntityGraphOverlayStore();
    const vectorHarness = BuildDeterministicDbVectorAdapter(ctx, store, {
        AutoIndexGraphConcepts: true,
        SettingsOverrides: { PromptConceptMinScore: 0.0, PromptGroundingMinScore: 0.0, ConceptMatchMinScore: 0.95 },
    });
    return { store, vectorHarness };
}

async function runGraphRPWithFilter(
    ctx: IntegrationCheckContext,
    rp: MJRecordProcessEntity,
    filter: string,
    store: EntityGraphOverlayStore,
    adapter: ReturnType<typeof BuildDeterministicDbVectorAdapter>['Adapter'],
    runIDs: string[],
): Promise<ProcessRunResult> {
    return WithRecordProcessVectorAdapter(
        adapter,
        async () => {
            const result = await new RecordProcessExecutor().Run(rp, {
                ContextUser: ctx.User,
                Provider: ctx.Provider,
                TriggeredBy: 'OnDemand',
                Scope: { Kind: 'filter', Filter: filter },
            });
            if (result.ProcessRunID) runIDs.push(result.ProcessRunID);
            return result;
        },
        { GraphOverlayStore: store },
    );
}

async function createTempAppSetting(
    ctx: IntegrationCheckContext,
    cleanups: CleanupFn[],
    appID: string,
    name: string,
    value: string,
): Promise<MJApplicationSettingEntity> {
    const setting = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
    setting.NewRecord();
    setting.ApplicationID = appID;
    setting.Name = name;
    setting.Value = value;
    Assert(await setting.Save(), `Failed creating throwaway ApplicationSetting '${name}': ${setting.LatestResult?.CompleteMessage}`);
    cleanups.push(async () => DeleteEntitiesByFilter(ctx, 'MJ: Application Settings', `ID = '${EscapeSQLString(setting.ID)}'`));
    return setting;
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
        Fn: (ctx: IntegrationCheckContext) => withCleanups(async (cleanups) => {
            const s = randomUUID().slice(0, 8);
            const conceptName = `Grace Period Rule ${s}`;
            const fixture = await CreateDbFixture(ctx, cleanups, { suffix: s, chunkTexts: [`${conceptName}: a lapsed member may renew within 14 days without penalty.`] });

            let calls = 0;
            let offeredOnSecondCall: string[] = [];
            const extractor: IGraphModelExtractor = {
                CanResolveModel: async () => ({ Resolved: true }),
                ExtractSection: async (req): Promise<ExtractSectionConceptsResult> => {
                    calls++;
                    if (calls === 2) offeredOnSecondCall = req.ExistingConcepts.map((c) => c.ConceptID);
                    const description = calls === 1 ? 'A lapsed member may renew within 14 days.' : 'REWORDED: members who lapse get a two-week renewal window.';
                    return { Concepts: [ModelConcept(conceptName, { Description: description, Specification: description })], Edges: [ModelSourcedFromSection(conceptName)], ModelResolved: true, CostUSD: 0.001 };
                },
            };
            const stage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
            const overlay = { Enabled: true, GraphID: fixture.Graph.ID };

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
        }),
    },

    {
        Id: `${BUNDLE}.W1B_10`,
        Name: 'W1B_10: Through the Graph Record Process, a cost-cap stop sets GraphOverlay:State=Retry + RetryDelaySeconds (not ContentItem.RetryAfter), immediate rerun succeeds with 0 calls, and run 3 after delay extracts section 3 and marks Complete (findings 110, 116, 119)',
        Fn: (ctx: IntegrationCheckContext) => withCleanups(async (cleanups) => {
            const s = randomUUID().slice(0, 8);
            const key = `W1B Capped Stub ${s}`;
            const calls: CappedStubCalls = { SectionIDs: [] };
            registerCappedStubSynthesizer(key, s, calls);
            RegisterPipelineWorkType();

            const fixture = await CreateDbFixture(ctx, cleanups, {
                suffix: s,
                chunkTexts: ['Section1 dues are billed annually.', 'Section2 late fees apply after 30 days.', 'Section3 refunds are prorated monthly.'],
                embeddingStatus: 'Complete',
                sourceConfiguration: { GraphOverlay: { Enabled: true, SynthesizerKey: key, MaxCostPerRunUSD: 0.05 } },
            });
            const runIDs: string[] = [];
            registerProcessRunCleanup(ctx, cleanups, runIDs);
            const rp = await loadGraphRecordProcess(ctx);
            Assert(
                (rp.ScopeFilter ?? '').includes(GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE) && (rp.ScopeFilter ?? '').includes(GRAPH_STATE_ATTRIBUTE),
                `The Graph Record Process's ScopeFilter must honour isolated GraphOverlay state/RetryNotBefore attributes (push metadata/record-processes), got '${rp.ScopeFilter ?? ''}'`,
            );
            const { store, vectorHarness } = buildGraphHarness(ctx);
            const runGraphProcess = () => runGraphRPWithFilter(ctx, rp, `(${rp.ScopeFilter}) AND ID = '${EscapeSQLString(fixture.Item.ID)}'`, store, vectorHarness.Adapter, runIDs);

            const sectionNumberByChunkID = new UUIDMap<number>();
            fixture.Chunks.forEach((c, i) => sectionNumberByChunkID.Set(c.ID, i + 1));
            const sectionIndexes = (ids: readonly string[]): number[] => ids.map((id) => sectionNumberByChunkID.Get(id) ?? 0);

            const run1 = await runGraphProcess();
            AssertEqual(JSON.stringify(sectionIndexes(calls.SectionIDs)), '[1,2]', `Run 1 must extract sections 1 and 2, then stop at the cap: ${JSON.stringify(run1)}`);
            const afterRun1 = await loadItem(ctx, fixture.Item.ID);
            AssertEqual(afterRun1.RetryAfter, null, 'Finding 116: GraphStage Retry must NOT set ContentItem.RetryAfter');
            const attrsAfterRun1 = await readItemAttributeMap(ctx, fixture.Item.ID);
            AssertEqual(attrsAfterRun1.get(GRAPH_STATE_ATTRIBUTE), 'Retry', `GraphOverlay:State must be 'Retry' after cost-cap stop`);
            const delaySeconds = Number.parseInt(attrsAfterRun1.get(GRAPH_RETRY_DELAY_ATTRIBUTE) ?? '', 10);
            Assert(Number.isFinite(delaySeconds) && delaySeconds > 0, `GraphOverlay:RetryDelaySeconds must be a positive integer, got '${attrsAfterRun1.get(GRAPH_RETRY_DELAY_ATTRIBUTE) ?? ''}'`);
            const retryNotBefore = attrsAfterRun1.get(GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE) ?? '';
            Assert(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(retryNotBefore), `GraphOverlay:RetryNotBefore must be a fixed-width UTC ISO-8601 timestamp, got '${retryNotBefore}'`);

            const run2 = await runGraphProcess();
            AssertEqual(run2.Status, 'Completed', `Immediate rerun must complete cleanly (finding 119): ${JSON.stringify(run2)}`);
            AssertEqual(run2.Error, 0, `Immediate rerun must have 0 errors (finding 119): ${JSON.stringify(run2)}`);
            AssertEqual(run2.Processed, 0, `Immediate rerun must select 0 waiting items: ${JSON.stringify(run2)}`);
            AssertEqual(calls.SectionIDs.length, 2, 'An immediate rerun must not select the waiting item (0 additional model calls)');

            const notBeforeAttr = await loadItemAttributeEntity(ctx, fixture.Item.ID, GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE);
            Assert(notBeforeAttr != null, 'GraphOverlay:RetryNotBefore attribute entity must load');
            notBeforeAttr!.Value = '1970-01-01T00:00:00.000Z';
            Assert(await notBeforeAttr!.Save(), `Failed updating GraphOverlay:RetryNotBefore to past UTC timestamp: ${notBeforeAttr!.LatestResult?.CompleteMessage}`);

            const run3 = await runGraphProcess();
            AssertEqual(run3.Status, 'Completed', `Run 3 must complete: ${JSON.stringify(run3)}`);
            AssertEqual(run3.Success, 1, `Run 3 must succeed on 1 item: ${JSON.stringify(run3)}`);
            AssertEqual(run3.Error, 0, `Run 3 must have 0 errors: ${JSON.stringify(run3)}`);
            AssertEqual(JSON.stringify(sectionIndexes(calls.SectionIDs.slice(2))), '[3]', `Run 3 must extract only section 3: ${JSON.stringify(run3)}`);
            const attrsAfterRun3 = await readItemAttributeMap(ctx, fixture.Item.ID);
            AssertEqual(attrsAfterRun3.get(GRAPH_STATE_ATTRIBUTE), 'Complete', `GraphOverlay:State must be 'Complete' after all sections finish`);
            AssertEqual(attrsAfterRun3.has(GRAPH_RETRY_DELAY_ATTRIBUTE), false, 'GraphOverlay:RetryDelaySeconds must be deleted once Complete');
            AssertEqual(attrsAfterRun3.has(GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE), false, 'GraphOverlay:RetryNotBefore must be deleted once Complete');
            const names = new Set((await ReadGraphConcepts(ctx, fixture.Graph.ID)).map((c) => c.Name));
            for (const chunk of fixture.Chunks) {
                const expected = cappedConceptName(s, chunk.ID);
                Assert(names.has(expected), `Concept '${expected}' must exist after run 3, got ${JSON.stringify([...names])}`);
            }
        }),
    },

    {
        Id: `${BUNDLE}.W1B_11`,
        Name: 'W1B_11: With GraphStage in Retry, ContentItem.RetryAfter remains null and Content Pipeline — Settle Item Embedding still settles EmbeddingStatus to Complete (finding 116)',
        Fn: (ctx: IntegrationCheckContext) => withCleanups(async (cleanups) => {
            const s = randomUUID().slice(0, 8);
            RegisterPipelineWorkType();
            const fixture = await CreateDbFixture(ctx, cleanups, {
                suffix: s,
                chunkTexts: ['Section 1 bylaws retention rule.', 'Section 2 member renewal policy.', 'Section 3 board voting quorum rule.'],
                embeddingStatus: 'Pending',
                sourceConfiguration: { GraphOverlay: { Enabled: true, MaxCostPerRunUSD: 0.05 } },
            });
            const runIDs: string[] = [];
            registerProcessRunCleanup(ctx, cleanups, runIDs);
            const costCapExtractor: IGraphModelExtractor = {
                CanResolveModel: async () => ({ Resolved: true }),
                ExtractSection: async (req) => ({ Concepts: [ModelConcept(`Settle Coexist ${s}-${req.Section.Sequence}`, { ConceptType: 'Term' })], Edges: [], ModelResolved: true, CostUSD: 0.04 }),
            };
            const { store, vectorHarness } = buildGraphHarness(ctx);
            const processor = new PipelineProcessor(
                { Stages: [GRAPH_STAGE], IsTest: false, Configuration: { GraphOverlayStore: store, CanonVectorAdapter: vectorHarness.Adapter, ModelExtractor: costCapExtractor } },
                DefaultStorageFactories,
            );
            const contentItemEntity = ctx.Provider.EntityByName('MJ: Content Items');
            Assert(contentItemEntity != null, 'MJ: Content Items entity metadata must exist');
            const graphResult = await processor.ProcessRecord(
                { EntityID: contentItemEntity!.ID, RecordID: fixture.Item.ID },
                { ContextUser: ctx.User, Provider: ctx.Provider, RecordProcessID: CONTENT_PIPELINE_GRAPH_PROCESS_ID, ProcessRunID: randomUUID() },
            );
            AssertEqual(graphResult.Status, 'Failed', `Cost-cap Retry maps to non-complete RecordResult, got ${JSON.stringify(graphResult)}`);
            const afterGraph = await loadItem(ctx, fixture.Item.ID);
            AssertEqual(afterGraph.RetryAfter, null, 'ContentItem.RetryAfter must remain null while GraphStage is in Retry');
            AssertEqual(afterGraph.EmbeddingStatus, 'Pending', 'EmbeddingStatus is still Pending before SettleItemEmbedding runs');
            AssertEqual((await readItemAttributeMap(ctx, fixture.Item.ID)).get(GRAPH_STATE_ATTRIBUTE), 'Retry', 'GraphOverlay:State must be Retry');

            const settleRP = await ctx.Provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', ctx.User);
            Assert(await settleRP.Load(SETTLE_ITEM_EMBEDDING_PROCESS_ID), `Settle Item Embedding Record Process ${SETTLE_ITEM_EMBEDDING_PROCESS_ID} must exist`);
            const settleResult = await new RecordProcessExecutor().Run(settleRP, {
                ContextUser: ctx.User, Provider: ctx.Provider, TriggeredBy: 'OnDemand',
                Scope: { Kind: 'filter', Filter: `(${settleRP.ScopeFilter}) AND ID = '${EscapeSQLString(fixture.Item.ID)}'` },
            });
            if (settleResult.ProcessRunID) runIDs.push(settleResult.ProcessRunID);
            AssertEqual(settleResult.Status, 'Completed', `SettleItemEmbedding must complete: ${JSON.stringify(settleResult)}`);
            AssertEqual(settleResult.Success, 1, `SettleItemEmbedding must succeed on 1 item: ${JSON.stringify(settleResult)}`);
            AssertEqual((await loadItem(ctx, fixture.Item.ID)).EmbeddingStatus, 'Complete', 'SettleItemEmbedding must settle EmbeddingStatus to Complete even while GraphStage is in Retry');
        }),
    },

    {
        Id: `${BUNDLE}.W1B_12`,
        Name: 'W1B_12: GraphStage Complete and Skipped results through RecordProcessExecutor / PipelineProcessor do not clear another stage RetryCount or RetryAfter backoff (finding 116)',
        Fn: (ctx: IntegrationCheckContext) => withCleanups(async (cleanups) => {
            const s = randomUUID().slice(0, 8);
            const key = `W1B Backoff Preserve Stub ${s}`;
            registerCappedStubSynthesizer(key, s, { SectionIDs: [] });
            RegisterPipelineWorkType();

            const fixtureComplete = await CreateDbFixture(ctx, cleanups, {
                suffix: `${s}-complete`, chunkTexts: ['Complete case: member dues policy.'], embeddingStatus: 'Complete',
                sourceConfiguration: { GraphOverlay: { Enabled: true, SynthesizerKey: key } },
            });
            const fixtureSkipped = await CreateDbFixture(ctx, cleanups, {
                suffix: `${s}-skipped`, chunkTexts: ['Skipped case: graph overlay disabled.'], embeddingStatus: 'Complete',
                sourceConfiguration: { GraphOverlay: { Enabled: false } },
            });
            const runIDs: string[] = [];
            registerProcessRunCleanup(ctx, cleanups, runIDs);
            const futureRetryAfter = new Date(Date.now() + 60 * 60 * 1000);
            futureRetryAfter.setMilliseconds(0);
            for (const item of [fixtureComplete.Item, fixtureSkipped.Item]) {
                item.RetryCount = 2; item.RetryAfter = futureRetryAfter;
                Assert(await item.Save(), `Failed seeding RetryCount/RetryAfter on item '${item.ID}': ${item.LatestResult?.CompleteMessage}`);
            }

            const rp = await loadGraphRecordProcess(ctx);
            const { store, vectorHarness } = buildGraphHarness(ctx);
            const completeRun = await runGraphRPWithFilter(ctx, rp, `(${rp.ScopeFilter}) AND ID = '${EscapeSQLString(fixtureComplete.Item.ID)}'`, store, vectorHarness.Adapter, runIDs);
            AssertEqual(completeRun.Status, 'Completed', `Complete Graph Record Process run must complete: ${JSON.stringify(completeRun)}`);
            AssertEqual(completeRun.Success, 1, `Complete Graph Record Process run must succeed on 1 item: ${JSON.stringify(completeRun)}`);
            AssertEqual((await ReadGraphConcepts(ctx, fixtureComplete.Graph.ID)).length, 1, 'Complete case must have persisted its concept');

            const afterComplete = await loadItem(ctx, fixtureComplete.Item.ID);
            AssertEqual(afterComplete.RetryCount, 2, 'GraphStage Complete must NOT clear another stage RetryCount');
            Assert(
                afterComplete.RetryAfter != null && Math.abs(afterComplete.RetryAfter.getTime() - futureRetryAfter.getTime()) <= 2000,
                `GraphStage Complete must preserve another stage RetryAfter (${futureRetryAfter.toISOString()}), got ${afterComplete.RetryAfter?.toISOString() ?? 'null'}`,
            );

            const contentItemEntity = ctx.Provider.EntityByName('MJ: Content Items');
            Assert(contentItemEntity != null, 'MJ: Content Items entity metadata must exist');
            const skippedProcessor = new PipelineProcessor(
                { Stages: [GRAPH_STAGE], IsTest: false, Configuration: { GraphOverlayStore: store, CanonVectorAdapter: vectorHarness.Adapter } },
                DefaultStorageFactories,
            );
            const skippedResult = await skippedProcessor.ProcessRecord(
                { EntityID: contentItemEntity!.ID, RecordID: fixtureSkipped.Item.ID },
                { ContextUser: ctx.User, Provider: ctx.Provider, RecordProcessID: CONTENT_PIPELINE_GRAPH_PROCESS_ID, ProcessRunID: randomUUID() },
            );
            AssertEqual(skippedResult.Status, 'Skipped', `Disabled source must yield Skipped, got ${JSON.stringify(skippedResult)}`);
            const afterSkipped = await loadItem(ctx, fixtureSkipped.Item.ID);
            AssertEqual(afterSkipped.RetryCount, 2, 'GraphStage Skipped must NOT clear another stage RetryCount');
            Assert(
                afterSkipped.RetryAfter != null && Math.abs(afterSkipped.RetryAfter.getTime() - futureRetryAfter.getTime()) <= 2000,
                `GraphStage Skipped must preserve another stage RetryAfter (${futureRetryAfter.toISOString()}), got ${afterSkipped.RetryAfter?.toISOString() ?? 'null'}`,
            );
        }),
    },

    {
        Id: `${BUNDLE}.W1B_13`,
        Name: 'W1B_13: Graph building OFF selects zero items in Content Pipeline — Graph, and a fatal section error persists GraphFatal:<section> and is not paid for again on rerun (finding 116)',
        Fn: (ctx: IntegrationCheckContext) => withCleanups(async (cleanups) => {
            const s = randomUUID().slice(0, 8);
            const offNoGraph = await CreateDbFixtureWithoutGraph(ctx, cleanups, { suffix: `${s}-off-none`, chunkTexts: ['Source with no GraphID and no GraphOverlay config.'], embeddingStatus: 'Complete' });
            const offExplicitDisabled = await CreateDbFixture(ctx, cleanups, { suffix: `${s}-off-disabled`, chunkTexts: ['Source with GraphID set but Enabled: false.'], embeddingStatus: 'Complete', sourceConfiguration: { GraphOverlay: { Enabled: false } } });

            const rp = await loadGraphRecordProcess(ctx);
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const offRes = await rv.RunView<{ ID: string }>(
                { EntityName: 'MJ: Content Items', Fields: ['ID'], ExtraFilter: `(${rp.ScopeFilter}) AND ID IN ('${EscapeSQLString(offNoGraph.Item.ID)}', '${EscapeSQLString(offExplicitDisabled.Item.ID)}')`, ResultType: 'simple' },
                ctx.User,
            );
            Assert(offRes.Success, `RunView with Content Pipeline — Graph ScopeFilter failed: ${offRes.ErrorMessage}`);
            AssertEqual(offRes.Results.length, 0, `Graph building OFF must select 0 items, got ${JSON.stringify(offRes.Results.map((r) => r.ID))}`);

            const fatalFixture = await CreateDbFixture(ctx, cleanups, {
                suffix: `${s}-fatal`,
                chunkTexts: ['Section 1 triggers a non-transient fatal model error.', 'Section 2 succeeds cleanly on the subsequent run.'],
            });
            const [section1ID, section2ID] = [fatalFixture.Chunks[0].ID, fatalFixture.Chunks[1].ID];
            const callsBySection = new Map<string, number>();
            const fatalOnFirstSectionExtractor: IGraphModelExtractor = {
                CanResolveModel: async () => ({ Resolved: true }),
                ExtractSection: async (req) => {
                    const norm = req.Section.SectionID.toLowerCase();
                    callsBySection.set(norm, (callsBySection.get(norm) ?? 0) + 1);
                    if (UUIDsEqual(req.Section.SectionID, section1ID)) throw new GraphModelExtractionError('Non-transient schema refusal on section 1');
                    return { Concepts: [ModelConcept(`Survived Section 2 ${s}`, { ConceptType: 'Policy' })], Edges: [], ModelResolved: true, CostUSD: 0.002 };
                },
            };
            const stage = BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage;
            const overlay = { Enabled: true, GraphID: fatalFixture.Graph.ID };

            let threwFatal = false;
            try {
                await stage.Run(BuildWorkingRecord(fatalFixture, []), BuildLiveStageContext(ctx, overlay, { ModelExtractor: fatalOnFirstSectionExtractor }));
            } catch (err) {
                threwFatal = err instanceof GraphModelExtractionError;
            }
            Assert(threwFatal, 'Run 1 must throw GraphModelExtractionError from section 1');
            AssertEqual(callsBySection.get(section1ID.toLowerCase()) ?? 0, 1, 'Section 1 called once on run 1');
            const fatalAttrName = BuildFatalSectionAttributeName(section1ID);
            const attrsAfterRun1 = await readItemAttributeMap(ctx, fatalFixture.Item.ID);
            Assert((attrsAfterRun1.get(fatalAttrName) ?? '').length > 0, `Run 1 must persist '${fatalAttrName}' attribute, got keys ${JSON.stringify([...attrsAfterRun1.keys()])}`);

            const run2 = await stage.Run(BuildWorkingRecord(fatalFixture, []), BuildLiveStageContext(ctx, overlay, { ModelExtractor: fatalOnFirstSectionExtractor }));
            AssertEqual(run2.Status, 'Complete', `Run 2 must complete after skipping fatal section 1: ${run2.Message ?? ''}`);
            AssertEqual(callsBySection.get(section1ID.toLowerCase()) ?? 0, 1, 'Fatal section 1 must NOT be paid for again on run 2 (0 new calls)');
            AssertEqual(callsBySection.get(section2ID.toLowerCase()) ?? 0, 1, 'Section 2 must be extracted on run 2');
            AssertEqual((await ReadGraphConcepts(ctx, fatalFixture.Graph.ID)).map((c) => c.Name).join(','), `Survived Section 2 ${s}`, 'Section 2 concept must persist');
        }),
    },

    {
        Id: `${BUNDLE}.W1B_14`,
        Name: 'W1B_14: Through the real Graph Record Process, ScopeFilter enforces canonical Enabled=true (Finding 141), resists Discover & canon.eval.* noise, invalidates on item/source-config/prompt-template/prompt-model/bound-AIModel/canon.media.*/canon.vector.* edits using isolated rows, and tolerates corrupt RetryNotBefore (Findings 127, 137, 183)',
        Fn: (ctx: IntegrationCheckContext) => withCleanups(async (cleanups) => {
            const s = randomUUID().slice(0, 8);
            const key = `W1B14 Real Selector Stub ${s}`;
            const calls: CappedStubCalls = { SectionIDs: [] };
            registerCappedStubSynthesizer(key, s, calls);
            RegisterPipelineWorkType();

            const rp = await loadGraphRecordProcess(ctx);
            const scopeFilter = rp.ScopeFilter ?? '';
            Assert(
                scopeFilter.includes('ISJSON') &&
                    scopeFilter.includes('JSON_VALUE') &&
                    scopeFilter.includes('AIPromptModel') &&
                    scopeFilter.includes('AIModel') &&
                    scopeFilter.includes('AIModelVendor') &&
                    scopeFilter.includes('AIModelModality') &&
                    scopeFilter.includes('canon.media.%') &&
                    scopeFilter.includes(GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE) &&
                    !scopeFilter.includes('TRY_CAST'),
                `Graph ScopeFilter must guard JSON_VALUE with ISJSON and include AIPromptModel/AIModel/AIModelVendor/AIModelModality/canon.media.%/RetryNotBefore without TRY_CAST (push metadata/record-processes), got '${scopeFilter}'`,
            );

            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const runIDs: string[] = [];
            registerProcessRunCleanup(ctx, cleanups, runIDs);
            const { store, vectorHarness } = buildGraphHarness(ctx);
            const runRealGraphSelection = (itemIDs: readonly string[]): Promise<ProcessRunResult> => {
                const inList = itemIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                return runGraphRPWithFilter(ctx, rp, `(${scopeFilter}) AND ID IN (${inList})`, store, vectorHarness.Adapter, runIDs);
            };

                // Create isolated throwaway Template + TemplateContent + AIPrompt + AIPromptModel (NEVER edits shared prod rows).
                const customPromptName = `W1B14 Isolated Prompt ${s}`;
                const [tctRes, ptRes, modelRes, appRes] = await Promise.all([
                    rv.RunView<Pick<MJTemplateContentTypeEntity, 'ID'>>({ EntityName: 'MJ: Template Content Types', Fields: ['ID'], ExtraFilter: `Name = 'Text'`, ResultType: 'simple', MaxRows: 1 }, ctx.User),
                    rv.RunView<Pick<MJAIPromptTypeEntity, 'ID'>>({ EntityName: 'MJ: AI Prompt Types', Fields: ['ID'], ResultType: 'simple', MaxRows: 1 }, ctx.User),
                    rv.RunView<Pick<MJAIModelEntity, 'ID' | 'AIModelTypeID'>>({ EntityName: 'MJ: AI Models', Fields: ['ID', 'AIModelTypeID'], ExtraFilter: `IsActive = 1`, ResultType: 'simple', MaxRows: 1 }, ctx.User),
                    rv.RunView<Pick<MJApplicationEntity, 'ID'>>({ EntityName: 'MJ: Applications', Fields: ['ID'], ExtraFilter: `Name = 'Knowledge Hub'`, ResultType: 'simple', MaxRows: 1 }, ctx.User),
                ]);
                Assert(tctRes.Success && tctRes.Results.length === 1, 'Text Template Content Type must exist');
                Assert(ptRes.Success && ptRes.Results.length === 1, 'At least one AI Prompt Type must exist');
                Assert(modelRes.Success && modelRes.Results.length === 1, 'At least one active AI Model must exist');
                Assert(appRes.Success && appRes.Results.length === 1, 'Knowledge Hub Application must exist');

                const template = await ctx.Provider.GetEntityObject<MJTemplateEntity>('MJ: Templates', ctx.User);
                template.NewRecord();
                template.Name = customPromptName; template.Description = `Isolated W1B14 template ${s}`; template.UserID = ctx.User.ID; template.IsActive = true;
                Assert(await template.Save(), `Failed saving throwaway template: ${template.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => DeleteEntitiesByFilter(ctx, 'MJ: Templates', `ID = '${EscapeSQLString(template.ID)}'`));

                const templateContent = await ctx.Provider.GetEntityObject<MJTemplateContentEntity>('MJ: Template Contents', ctx.User);
                templateContent.NewRecord();
                templateContent.TemplateID = template.ID; templateContent.TypeID = tctRes.Results[0].ID; templateContent.TemplateText = `W1B14 template body v1 ${s}`; templateContent.Priority = 1; templateContent.IsActive = true;
                Assert(await templateContent.Save(), `Failed saving throwaway template content: ${templateContent.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => DeleteEntitiesByFilter(ctx, 'MJ: Template Contents', `ID = '${EscapeSQLString(templateContent.ID)}'`));

                const customPrompt = await ctx.Provider.GetEntityObject<MJAIPromptEntity>('MJ: AI Prompts', ctx.User);
                customPrompt.NewRecord();
                customPrompt.Name = customPromptName; customPrompt.Description = `Isolated W1B14 prompt ${s}`; customPrompt.TypeID = ptRes.Results[0].ID; customPrompt.TemplateID = template.ID; customPrompt.Status = 'Active';
                Assert(await customPrompt.Save(), `Failed saving throwaway prompt: ${customPrompt.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => DeleteEntitiesByFilter(ctx, 'MJ: AI Prompts', `ID = '${EscapeSQLString(customPrompt.ID)}'`));

                const promptModel = await ctx.Provider.GetEntityObject<MJAIPromptModelEntity>('MJ: AI Prompt Models', ctx.User);
                promptModel.NewRecord();
                promptModel.PromptID = customPrompt.ID; promptModel.ModelID = modelRes.Results[0].ID; promptModel.Priority = 1; promptModel.Status = 'Active';
                Assert(await promptModel.Save(), `Failed saving throwaway prompt model: ${promptModel.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => DeleteEntitiesByFilter(ctx, 'MJ: AI Prompt Models', `ID = '${EscapeSQLString(promptModel.ID)}'`));

                const w1bModel = await ctx.Provider.GetEntityObject<MJAIModelEntity>('MJ: AI Models', ctx.User);
                w1bModel.NewRecord(); w1bModel.Name = `W1B14 Model ${s}`; w1bModel.AIModelTypeID = modelRes.Results[0].AIModelTypeID; w1bModel.IsActive = true; w1bModel.Description = `v1 ${s}`;
                Assert(await w1bModel.Save(), `Failed saving throwaway AIModel: ${w1bModel.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => DeleteEntitiesByFilter(ctx, 'MJ: AI Models', `ID = '${EscapeSQLString(w1bModel.ID)}'`));

                // 1. Findings 141 & 155: server entity validation rejects invalid/legacy shapes & Enabled:true without a graph;
                //    ONLY canonical {"GraphOverlay":{"Enabled":true}} is selected through RecordProcessExecutor.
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

                // Finding 155: invalid or legacy shapes must be rejected at Save() time by MJContentSourceEntityServer.
                for (const badConfig of [
                    JSON.stringify({ GraphOverlay: { Enabled: false, EnableGraphOverlay: true } }),
                    JSON.stringify({ GraphOverlay: { EnableGraphOverlay: true } }),
                    JSON.stringify({ GraphOverlay: { Enabled: 'true' } }),
                    '{not-valid-json',
                ]) {
                    const savedBad = await (async () => {
                        noFlagFixture.Source.Configuration = badConfig;
                        return noFlagFixture.Source.Save();
                    })();
                    AssertEqual(savedBad, false, `Finding 155: MJContentSourceEntityServer must reject invalid Configuration '${badConfig}'`);
                }
                noFlagFixture.Source.Configuration = null;
                Assert(await noFlagFixture.Source.Save(), `Failed restoring noFlagFixture.Source.Configuration: ${noFlagFixture.Source.LatestResult?.CompleteMessage}`);

                // Finding 161 & 170: malformed/non-object ContentSource.Configuration rows ('{oops', 'not-json', '', '[1,2,3]', '42', NULL)
                // MUST NOT fail selection on SQL Server or PostgreSQL, and MUST NOT be selected.
                const sqlProvider = ctx.Provider as IntegrationCheckContext['Provider'] & { PlatformKey?: string; ExecuteSQL?<T>(query: string): Promise<T[]> };
                Assert(typeof sqlProvider.ExecuteSQL === 'function', 'Integration provider must support ExecuteSQL');
                const isPg = sqlProvider.PlatformKey === 'postgresql';
                const schema = ctx.Schema || '__mj';
                const [csTable, cfgCol, idCol] = isPg ? [`"${schema}"."ContentSource"`, '"Configuration"', '"ID"'] : [`[${schema}].[ContentSource]`, '[Configuration]', '[ID]'];
                const malformedCases: Array<[string, string]> = [['oops', `'{oops'`], ['notjson', `'not-json'`], ['empty', `''`], ['arr', `'[1, 2, 3]'`], ['scalar', `'42'`]];
                const malformedFixtures = await Promise.all(malformedCases.map(([tag]) => CreateDbFixture(ctx, cleanups, { suffix: `${s}-${tag}`, chunkTexts: [`Malformed ${tag} config.`], sourceConfiguration: null })));
                const malformedSourceIDsSql = malformedFixtures.map((f) => `'${EscapeSQLString(f.Source.ID)}'`).join(', ');
                cleanups.push(async () => { await sqlProvider.ExecuteSQL!(`UPDATE ${csTable} SET ${cfgCol} = NULL WHERE ${idCol} IN (${malformedSourceIDsSql})`); });
                for (let idx = 0; idx < malformedCases.length; idx++) {
                    await sqlProvider.ExecuteSQL!(`UPDATE ${csTable} SET ${cfgCol} = ${malformedCases[idx][1]} WHERE ${idCol} = '${EscapeSQLString(malformedFixtures[idx].Source.ID)}'`);
                }
                const enabledFixture = await CreateDbFixture(ctx, cleanups, { suffix: `${s}-on`, chunkTexts: ['Explicit canonical GraphOverlay.Enabled = true document.'], sourceConfiguration: { GraphOverlay: { Enabled: true, SynthesizerKey: key, ExtractionPromptName: customPromptName } } });
                const candidateItemIDs = [noFlagFixture.Item.ID, unrelatedFlagFixture.Item.ID, ...malformedFixtures.map((f) => f.Item.ID), enabledFixture.Item.ID];
                const candidateInList = candidateItemIDs.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                const directViewRes = await rv.RunView<{ ID: string }>({ EntityName: 'MJ: Content Items', Fields: ['ID'], ExtraFilter: `(${scopeFilter}) AND ID IN (${candidateInList})`, ResultType: 'simple' }, ctx.User);
                Assert(directViewRes.Success, `Finding 161/170: RunView with Graph ScopeFilter must succeed with malformed/non-object ContentSource.Configuration: ${directViewRes.ErrorMessage}`);
                AssertEqual(directViewRes.Results.length, 1, `Finding 161: ScopeFilter must select ONLY enabledFixture despite malformed rows, got ${JSON.stringify(directViewRes.Results.map((r) => r.ID))}`);
                Assert(UUIDsEqual(directViewRes.Results[0].ID, enabledFixture.Item.ID), `Finding 161: selected item must be enabledFixture, got ${directViewRes.Results[0].ID}`);

                const f141Run = await runRealGraphSelection(candidateItemIDs);
                AssertEqual(f141Run.Status, 'Completed', `Finding 141/161 real pipeline run must complete: ${JSON.stringify(f141Run)}`);
                AssertEqual(f141Run.Processed, 1, `Finding 141/161: ONLY the canonical Enabled:true source may be selected, got ${JSON.stringify(f141Run)}`);
                AssertEqual(f141Run.Success, 1, `Finding 141/161: canonical source item must succeed: ${JSON.stringify(f141Run)}`);
                AssertEqual(calls.SectionIDs.length, 1, 'Finding 141/161: exactly 1 section extracted');
                Assert(UUIDsEqual(calls.SectionIDs[0], enabledFixture.Chunks[0].ID), 'Extracted chunk must belong to enabledFixture');

                // Immediate rerun selects 0 items
                const immediateRerun = await runRealGraphSelection([enabledFixture.Item.ID]);
                AssertEqual(immediateRerun.Processed, 0, `Complete item must be excluded on immediate rerun: ${JSON.stringify(immediateRerun)}`);

                // 2. Finding 127a: edited ContentItem invalidates Complete state
                await sleep(TIMESTAMP_TICK_MS);
                const editableItem = await loadItem(ctx, enabledFixture.Item.ID);
                editableItem.Checksum = randomUUID();
                editableItem.Text = `Updated text ${s}`;
                Assert(await editableItem.Save(), `Failed updating ContentItem: ${editableItem.LatestResult?.CompleteMessage}`);
                const afterItemEdit = await runRealGraphSelection([enabledFixture.Item.ID]);
                AssertEqual(afterItemEdit.Processed, 1, `Finding 127a: updated ContentItem must be re-selected: ${JSON.stringify(afterItemEdit)}`);

                // 3. Finding 127b: Discover timestamp update on ContentSource must NOT invalidate Complete,
                //    while editing ContentSource.Configuration (adding a 2nd target graph) MUST invalidate!
                await sleep(TIMESTAMP_TICK_MS);
                enabledFixture.Source.LastDiscoveredAt = new Date();
                Assert(await enabledFixture.Source.Save(), `Failed updating ContentSource.LastDiscoveredAt: ${enabledFixture.Source.LatestResult?.CompleteMessage}`);
                const afterDiscoverTick = await runRealGraphSelection([enabledFixture.Item.ID]);
                AssertEqual(afterDiscoverTick.Processed, 0, `Finding 127b: Discover timestamp bump must NOT invalidate Complete item: ${JSON.stringify(afterDiscoverTick)}`);

                const secondGraph = await CreateFixtureGraph(ctx, cleanups, `${s}-g2`);
                await sleep(TIMESTAMP_TICK_MS);
                enabledFixture.Source.Configuration = JSON.stringify({
                    GraphOverlay: {
                        Enabled: true,
                        SynthesizerKey: key,
                        ExtractionPromptName: customPromptName,
                        TargetGraphs: [{ GraphID: enabledFixture.Graph.ID }, { GraphID: secondGraph.ID }],
                    },
                });
                Assert(await enabledFixture.Source.Save(), `Failed updating ContentSource.Configuration: ${enabledFixture.Source.LatestResult?.CompleteMessage}`);
                const afterConfigEdit = await runRealGraphSelection([enabledFixture.Item.ID]);
                AssertEqual(afterConfigEdit.Processed, 1, `Finding 127b: source config change must re-select Complete item: ${JSON.stringify(afterConfigEdit)}`);

                // 4. Finding 127c: editing source's isolated TemplateContent AND AIPromptModel invalidates Complete state
                //    AND actually triggers re-extraction (ModelCallCount > 0, NOT a 0-call section hash cache hit!).
                await sleep(TIMESTAMP_TICK_MS);
                const callsBeforeTemplateEdit = calls.SectionIDs.length;
                templateContent.TemplateText = `W1B14 template body v2 ${s}`;
                Assert(await templateContent.Save(), `Failed updating throwaway TemplateContent: ${templateContent.LatestResult?.CompleteMessage}`);
                const afterTemplateEdit = await runRealGraphSelection([enabledFixture.Item.ID]);
                AssertEqual(afterTemplateEdit.Processed, 1, `Finding 127c: source prompt TemplateContent edit must re-select Complete item: ${JSON.stringify(afterTemplateEdit)}`);
                Assert(
                    calls.SectionIDs.length > callsBeforeTemplateEdit,
                    `Finding 127c: TemplateContent edit must trigger a real re-extraction (ModelCallCount > 0), calls remained ${calls.SectionIDs.length}`,
                );

                await sleep(TIMESTAMP_TICK_MS);
                const callsBeforeModelEdit = calls.SectionIDs.length;
                promptModel.Priority = 2;
                Assert(await promptModel.Save(), `Failed updating throwaway AIPromptModel: ${promptModel.LatestResult?.CompleteMessage}`);
                const afterModelEdit = await runRealGraphSelection([enabledFixture.Item.ID]);
                AssertEqual(afterModelEdit.Processed, 1, `Finding 127c: source prompt AIPromptModel edit must re-select Complete item: ${JSON.stringify(afterModelEdit)}`);
                Assert(calls.SectionIDs.length > callsBeforeModelEdit, `Finding 127c: AIPromptModel edit must trigger re-extraction, calls remained ${calls.SectionIDs.length}`);

                const expectSelected = async (itemIDs: readonly string[], expected: number, label: string): Promise<ProcessRunResult> => {
                    const res = await runRealGraphSelection(itemIDs);
                    AssertEqual(res.Processed, expected, `${label} (expected Processed=${expected}, got ${JSON.stringify(res)})`);
                    return res;
                };

                // 4b. Finding 137 & 183: updating an UNRELATED AIModel must NOT re-select Complete items,
                //     while updating an AIModel bound to the source's Canon prompt (or canon.media.* setting) MUST re-select!
                await sleep(TIMESTAMP_TICK_MS);
                w1bModel.Description = `v2-unrelated ${s}`;
                Assert(await w1bModel.Save(), `Failed updating unrelated throwaway AIModel: ${w1bModel.LatestResult?.CompleteMessage}`);
                await expectSelected([enabledFixture.Item.ID], 0, 'Finding 137: unrelated AIModel update must NOT re-select Complete item');

                await sleep(TIMESTAMP_TICK_MS);
                const boundPromptModel = await ctx.Provider.GetEntityObject<MJAIPromptModelEntity>('MJ: AI Prompt Models', ctx.User);
                boundPromptModel.NewRecord();
                boundPromptModel.PromptID = customPrompt.ID;
                boundPromptModel.ModelID = w1bModel.ID;
                boundPromptModel.Priority = 3;
                boundPromptModel.Status = 'Active';
                Assert(await boundPromptModel.Save(), `Failed binding throwaway AIModel to customPrompt: ${boundPromptModel.LatestResult?.CompleteMessage}`);
                cleanups.push(async () => DeleteEntitiesByFilter(ctx, 'MJ: AI Prompt Models', `ID = '${EscapeSQLString(boundPromptModel.ID)}'`));
                await expectSelected([enabledFixture.Item.ID], 1, 'Finding 137: binding new AIModel via AIPromptModel must re-select Complete item');
                await expectSelected([enabledFixture.Item.ID], 0, 'Finding 137: settled item after binding must be excluded on immediate rerun');

                await sleep(TIMESTAMP_TICK_MS);
                w1bModel.Description = `v3-bound ${s}`;
                Assert(await w1bModel.Save(), `Failed updating bound throwaway AIModel: ${w1bModel.LatestResult?.CompleteMessage}`);
                await expectSelected([enabledFixture.Item.ID], 1, 'Finding 137: bound AIModel update must re-select Complete item');

                await sleep(TIMESTAMP_TICK_MS);
                await createTempAppSetting(ctx, cleanups, appRes.Results[0].ID, `canon.media.w1b14Test_${s}`, '5242880');
                await expectSelected([enabledFixture.Item.ID], 1, 'Finding 137: canon.media.* setting edit must re-select Complete item');

                // 5. Finding 127d: non-extraction settings (canon.eval.*) must NOT invalidate Fatal; canon.vector.* MUST recover Fatal.
                await sleep(TIMESTAMP_TICK_MS);
                await SaveGraphItemFatal(enabledFixture.Item.ID, ctx.Provider, ctx.User, `Test fatal ${s}`);
                await expectSelected([enabledFixture.Item.ID], 0, 'Finding 127d: Fatal item must be excluded before setting edit');

                await sleep(TIMESTAMP_TICK_MS);
                await createTempAppSetting(ctx, cleanups, appRes.Results[0].ID, `canon.eval.w1b14Noise_${s}`, '0.99');
                await expectSelected([enabledFixture.Item.ID], 0, 'Finding 127d: canon.eval.* change must NOT invalidate Fatal item');

                await sleep(TIMESTAMP_TICK_MS);
                await createTempAppSetting(ctx, cleanups, appRes.Results[0].ID, `canon.vector.w1b14Test_${s}`, '0.85');
                await expectSelected([enabledFixture.Item.ID], 1, 'Finding 127d: canon.vector.* change must recover Fatal item');

                // 6. Finding 127e & 144: corrupt non-ISO GraphOverlay:RetryNotBefore must NOT crash or block selection on SS or PG
                await DeleteEntitiesByFilter(ctx, 'MJ: Content Item Attributes', `ContentItemID = '${EscapeSQLString(enabledFixture.Item.ID)}' AND Name = '${EscapeSQLString(GRAPH_STATE_ATTRIBUTE)}'`);
                const corruptNotBefore = await ctx.Provider.GetEntityObject<MJContentItemAttributeEntity>('MJ: Content Item Attributes', ctx.User);
                corruptNotBefore.NewRecord(); corruptNotBefore.ContentItemID = enabledFixture.Item.ID; corruptNotBefore.Name = GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE; corruptNotBefore.Value = 'not-a-date';
                Assert(await corruptNotBefore.Save(), `Failed saving corrupt RetryNotBefore attribute: ${corruptNotBefore.LatestResult?.CompleteMessage}`);
                await expectSelected([enabledFixture.Item.ID], 1, 'Finding 144: corrupt non-ISO RetryNotBefore must not crash or block selection');
        }),
    },

    {
        Id: `${BUNDLE}.W1B_15`,
        Name: 'W1B_15: RunView ExtraFilter ISJSON & JSON_VALUE parity across SQL Server and PostgreSQL for scalars, objects, arrays, json-null, missing paths, and malformed JSON (Finding 182)',
        Fn: (ctx: IntegrationCheckContext) => withCleanups(async (cleanups) => {
            const s = randomUUID().slice(0, 8);
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const [ctRes, cstRes, cftRes] = await rv.RunViews(
                [
                    { EntityName: 'MJ: Content Types', ResultType: 'simple', MaxRows: 1 },
                    { EntityName: 'MJ: Content Source Types', ResultType: 'simple', MaxRows: 1 },
                    { EntityName: 'MJ: Content File Types', ResultType: 'simple', MaxRows: 1 },
                ],
                ctx.User,
            );
            Assert(ctRes?.Success && ctRes.Results.length > 0, `Seeded ContentType must exist: ${ctRes?.ErrorMessage ?? ''}`);
            Assert(cstRes?.Success && cstRes.Results.length > 0, `Seeded ContentSourceType must exist: ${cstRes?.ErrorMessage ?? ''}`);
            Assert(cftRes?.Success && cftRes.Results.length > 0, `Seeded ContentFileType must exist: ${cftRes?.ErrorMessage ?? ''}`);
            const ctId = (ctRes.Results[0] as MJContentTypeEntity).ID;
            const cstId = (cstRes.Results[0] as MJContentSourceTypeEntity).ID;
            const cftId = (cftRes.Results[0] as MJContentFileTypeEntity).ID;

            const sqlProvider = ctx.Provider as IntegrationCheckContext['Provider'] & { PlatformKey?: string; ExecuteSQL?<T>(query: string): Promise<T[]> };
            Assert(typeof sqlProvider.ExecuteSQL === 'function', 'Integration provider must support ExecuteSQL');
            const isPg = sqlProvider.PlatformKey === 'postgresql';
            const schema = ctx.Schema || '__mj';
            const [csTable, cfgCol, idCol] = isPg ? [`"${schema}"."ContentSource"`, '"Configuration"', '"ID"'] : [`[${schema}].[ContentSource]`, '[Configuration]', '[ID]'];

            const cases: ReadonlyArray<readonly [string, string | null]> = [
                ['scalarStr', '{"GraphOverlay":{"Enabled":"true","Tag":"alpha"}}'],
                ['scalarBool', '{"GraphOverlay":{"Enabled":true}}'],
                ['scalarNum', '{"GraphOverlay":{"Enabled":42}}'],
                ['objVal', '{"GraphOverlay":{"Enabled":{"nested":true}}}'],
                ['arrVal', '{"GraphOverlay":{"Enabled":[true]}}'],
                ['jsonNull', '{"GraphOverlay":{"Enabled":null}}'],
                ['missingPath', '{"Other":{"Key":"val"}}'],
                ['oops', '{oops'],
                ['notJson', 'not-json'],
                ['empty', ''],
                ['topArr', '[1, 2, 3]'],
                ['bareNum', '42'],
                ['sqlNull', null],
            ];
            const idByLabel = new Map<string, string>();
            const labelById = new Map<string, string>();
            const createdSources: MJContentSourceEntity[] = [];
            for (const [label] of cases) {
                const src = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
                src.NewRecord();
                src.Name = `W1B15 ${label} ${s} ${FIXTURE_TAG}`;
                src.ContentTypeID = ctId; src.ContentSourceTypeID = cstId; src.ContentFileTypeID = cftId;
                src.URL = `https://canon.integration.test/w1b15-${s}/${label}`;
                src.Configuration = null;
                Assert(await src.Save(), `Failed saving W1B15 source '${label}': ${src.LatestResult?.CompleteMessage}`);
                createdSources.push(src);
                idByLabel.set(label, src.ID);
                labelById.set(src.ID.toLowerCase(), label);
            }
            const allIdsSql = createdSources.map((src) => `'${EscapeSQLString(src.ID)}'`).join(', ');
            cleanups.push(async () => {
                await sqlProvider.ExecuteSQL!(`UPDATE ${csTable} SET ${cfgCol} = NULL WHERE ${idCol} IN (${allIdsSql})`);
                for (const src of createdSources) {
                    await DeleteRecordChangesForRecord(ctx, 'MJ: Content Sources', src.ID);
                    await src.Delete();
                }
            });
            for (const [label, rawCfg] of cases) {
                if (rawCfg !== null) {
                    await sqlProvider.ExecuteSQL!(`UPDATE ${csTable} SET ${cfgCol} = '${EscapeSQLString(rawCfg)}' WHERE ${idCol} = '${EscapeSQLString(idByLabel.get(label)!)}'`);
                }
            }

            const runSourceFilter = async (predicate: string, expectedLabels: readonly string[], desc: string): Promise<void> => {
                const res = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Content Sources', Fields: ['ID'], ExtraFilter: `(${predicate}) AND ID IN (${allIdsSql})`, ResultType: 'simple' },
                    ctx.User,
                );
                Assert(res.Success, `Finding 182 (${desc}) RunView failed: ${res.ErrorMessage}`);
                const actual = (res.Results ?? []).map((r) => labelById.get(r.ID.toLowerCase()) ?? r.ID).sort();
                const expected = [...expectedLabels].sort();
                AssertEqual(JSON.stringify(actual), JSON.stringify(expected), `Finding 182 (${desc}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
            };

            const guardedEnabled = `CASE WHEN ISJSON([Configuration]) = 1 THEN JSON_VALUE([Configuration], '$.GraphOverlay.Enabled') ELSE NULL END`;
            const guardedTag = `CASE WHEN ISJSON([Configuration]) = 1 THEN JSON_VALUE([Configuration], '$.GraphOverlay.Tag') ELSE NULL END`;
            const nullLabels = ['objVal', 'arrVal', 'jsonNull', 'missingPath', 'oops', 'notJson', 'empty', 'topArr', 'bareNum', 'sqlNull'];
            const allLabels = cases.map(([label]) => label);

            await runSourceFilter(`${guardedEnabled} = 'true'`, ['scalarStr', 'scalarBool'], 'CASE WHEN ISJSON/JSON_VALUE = true');
            await runSourceFilter(`${guardedEnabled} = '42'`, ['scalarNum'], 'CASE WHEN ISJSON/JSON_VALUE = 42');
            await runSourceFilter(`${guardedTag} = 'alpha'`, ['scalarStr'], 'CASE WHEN ISJSON/JSON_VALUE nested string tag');
            await runSourceFilter(`${guardedEnabled} IS NULL`, nullLabels, 'CASE WHEN ISJSON/JSON_VALUE IS NULL for object/array/json-null/missing/malformed/NULL');

            // Finding 187 & 194: valid literal operand + exact Graph ScopeFilter subquery shape on both SQL Server & PostgreSQL,
            // asserting the actual MJ: Content Items rows returned (not just Success).
            await runSourceFilter(`CASE WHEN ISJSON('{"a":"ok"}') = 1 THEN JSON_VALUE('{"a":"ok"}', '$.a') ELSE NULL END = 'ok'`, allLabels, 'Finding 187: literal valid JSON_VALUE guarded by ISJSON');
            await runSourceFilter(`ID IN (SELECT [ID] FROM [${schema}].[ContentSource] WHERE ${guardedEnabled} = 'true')`, ['scalarStr', 'scalarBool'], 'Finding 187: Graph ScopeFilter subquery shape on MJ: Content Sources');
            const makeItemForSource = async (label: string): Promise<string> => {
                const item = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
                item.NewRecord();
                item.Name = `W1B15 Item ${label} ${s} ${FIXTURE_TAG}`;
                item.ContentSourceID = idByLabel.get(label)!;
                item.ContentTypeID = ctId; item.ContentSourceTypeID = cstId; item.ContentFileTypeID = cftId;
                item.URL = `https://canon.integration.test/w1b15-${s}/item-${label}`;
                item.Checksum = `w1b15-${s}-${label}`;
                Assert(await item.Save(), `Failed saving W1B15 ContentItem for '${label}': ${item.LatestResult?.CompleteMessage}`);
                cleanups.unshift(async () => { await DeleteRecordChangesForRecord(ctx, 'MJ: Content Items', item.ID); await item.Delete(); });
                return item.ID;
            };
            const matchedItemId = await makeItemForSource('scalarStr');
            const unmatchedItemId = await makeItemForSource('objVal');
            const itemSubqRes = await rv.RunView<{ ID: string }>(
                { EntityName: 'MJ: Content Items', Fields: ['ID'], ExtraFilter: `ContentSourceID IN (SELECT [ID] FROM [${schema}].[ContentSource] WHERE ${guardedEnabled} = 'true') AND ContentSourceID IN (${allIdsSql})`, ResultType: 'simple' },
                ctx.User,
            );
            Assert(itemSubqRes.Success, `Finding 187: ContentSourceID IN subquery on MJ: Content Items failed: ${itemSubqRes.ErrorMessage}`);
            const returnedItemIds = (itemSubqRes.Results ?? []).map((r) => r.ID.toLowerCase());
            AssertEqual(JSON.stringify(returnedItemIds), JSON.stringify([matchedItemId.toLowerCase()]), `Finding 194: ContentSourceID IN subquery must return ONLY scalarStr item '${matchedItemId}' (excluding objVal item '${unmatchedItemId}'), got ${JSON.stringify(returnedItemIds)}`);

            if (isPg) {
                // Finding 187: PG translateJsonValue guards (expr)::text inside CASE BEFORE ::jsonb so even constant-folded malformed literals never fail at plan time
                // (SQL Server itself constant-folds literal JSON_VALUE('{oops', '$.a') at compile time even inside CASE WHEN ISJSON('{oops') = 1).
                await runSourceFilter(`CASE WHEN ISJSON('{oops') = 1 THEN JSON_VALUE('{oops', '$.a') ELSE NULL END IS NULL`, allLabels, 'Finding 187: PG literal malformed JSON_VALUE guarded by ISJSON');
                await runSourceFilter(`JSON_VALUE('{oops', '$.a') IS NULL`, allLabels, 'Finding 187: PG literal malformed JSON_VALUE IS NULL without plan-time crash');
                await runSourceFilter(`ISJSON([Configuration]) = 1 AND JSON_VALUE([Configuration], '$.GraphOverlay.Enabled') = 'true'`, ['scalarStr', 'scalarBool'], 'PG unguarded AND ISJSON + JSON_VALUE');
                await runSourceFilter(`JSON_VALUE([Configuration], '$.GraphOverlay.Enabled') = '42'`, ['scalarNum'], 'PG standalone JSON_VALUE = 42 with malformed rows');
                await runSourceFilter(`JSON_VALUE([Configuration], '$.GraphOverlay.Enabled') IS NULL`, nullLabels, 'PG standalone JSON_VALUE IS NULL with malformed rows');
            }

            // Finding 188: real-DB padded-name & internal-tab Rejected concept lookup parity across SQL Server & PostgreSQL
            const rejGraph = await CreateFixtureGraph(ctx, cleanups, `w1b15-rej-${s}`);
            const ctTypeRes = await rv.RunView<MJGraphConceptTypeEntity>({ EntityName: 'MJ: Graph Concept Types', ResultType: 'simple', MaxRows: 1 }, ctx.User);
            Assert(ctTypeRes.Success && ctTypeRes.Results.length > 0, `Seeded GraphConceptType must exist: ${ctTypeRes.ErrorMessage}`);
            const conceptTypeId = ctTypeRes.Results[0].ID;
            const paddedConcept = await SeedConcept(ctx, rejGraph, { Name: `Padded Rejected Name ${s}`, Status: 'Rejected', Origin: 'Declared', Description: 'Finding 188 padded name test', ConceptTypeID: conceptTypeId, Synonyms: [` \tPadded Synonym ${s}\t `] });
            const tabConcept = await SeedConcept(ctx, rejGraph, { Name: `Internal Tab Placeholder ${s}`, Status: 'Rejected', Origin: 'Declared', Description: 'Finding 188 internal tab test', ConceptTypeID: conceptTypeId });
            const [gcTable, gcNameCol, gcIdCol] = isPg ? [`"${schema}"."GraphConcept"`, '"Name"', '"ID"'] : [`[${schema}].[GraphConcept]`, '[Name]', '[ID]'];
            const paddedSqlVal = isPg ? `E' \\tPadded Rejected Name ${EscapeSQLString(s)}\\t '` : `N' ' + NCHAR(9) + N'Padded Rejected Name ${EscapeSQLString(s)}' + NCHAR(9) + N' '`;
            const tabSqlVal = isPg ? `E'Internal\\tTab ${EscapeSQLString(s)}'` : `N'Internal' + NCHAR(9) + N'Tab ${EscapeSQLString(s)}'`;
            await sqlProvider.ExecuteSQL!(`UPDATE ${gcTable} SET ${gcNameCol} = ${paddedSqlVal} WHERE ${gcIdCol} = '${EscapeSQLString(paddedConcept.ID)}'`);
            await sqlProvider.ExecuteSQL!(`UPDATE ${gcTable} SET ${gcNameCol} = ${tabSqlVal} WHERE ${gcIdCol} = '${EscapeSQLString(tabConcept.ID)}'`);
            const foundPadded = await LookupRejectedConceptsByNameOrSynonym(rejGraph.ID, [`Padded Rejected Name ${s}`], ctx.Provider, ctx.User);
            AssertEqual(foundPadded.length, 1, `Finding 188: LookupRejectedConceptsByNameOrSynonym must match space+tab padded Rejected Name, got ${JSON.stringify(foundPadded)}`);
            Assert(UUIDsEqual(foundPadded[0].ConceptID, paddedConcept.ID), 'Finding 188: matched concept ID must be paddedConcept');
            const foundBySyn = await LookupRejectedConceptsByNameOrSynonym(rejGraph.ID, [`  PADDED SYNONYM ${s}  `], ctx.Provider, ctx.User);
            AssertEqual(foundBySyn.length, 1, `Finding 188: LookupRejectedConceptsByNameOrSynonym must match padded Rejected Synonym, got ${JSON.stringify(foundBySyn)}`);
            const noInternalCollapse = await LookupRejectedConceptsByNameOrSynonym(rejGraph.ID, [`Internal Tab ${s}`], ctx.Provider, ctx.User);
            AssertEqual(noInternalCollapse.length, 0, `Finding 188: internal tab must NOT match space-separated term, got ${JSON.stringify(noInternalCollapse)}`);
            const exactInternalTab = await LookupRejectedConceptsByNameOrSynonym(rejGraph.ID, [` \tInternal\tTab ${s}\t `], ctx.Provider, ctx.User);
            AssertEqual(exactInternalTab.length, 1, `Finding 188: exact internal tab with outer padding must match, got ${JSON.stringify(exactInternalTab)}`);
            Assert(UUIDsEqual(exactInternalTab[0].ConceptID, tabConcept.ID), 'Finding 188: matched concept ID must be tabConcept');
        }),
    },
];

for (const check of CanonWave1bExtractionRerunChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
