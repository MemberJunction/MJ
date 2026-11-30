/**
 * @fileoverview More `canon-wave1b-extraction` (IT201) checks, on a real database (SQL Server and
 * PostgreSQL), for the second review of slice 1b.1: what a later run does with what an earlier run left.
 *
 *   - `canon-wave1b-extraction.W1B_9` (finding 108): two runs over the same content leave the same
 *     concept rows. Run one writes concept X with a `SourcedFrom` edge to its section, so X is offered to
 *     the model next time; the section hashes are then removed so run two calls the model again, and it
 *     returns X with a reworded description. X's row (ID and governed columns) is unchanged and no other
 *     concept row appears.
 *   - `canon-wave1b-extraction.W1B_10` (finding 110): through the pipeline's own item selection (the
 *     `Content Pipeline — Graph` Record Process run by `RecordProcessExecutor`), a run that stops at the
 *     source's cost cap leaves the item waiting (`RetryAfter` set), so an immediate rerun does not select
 *     it; once the wait has passed, a new run (fresh spend) extracts only the remaining section.
 */

import { randomUUID } from 'node:crypto';
import { RunView } from '@memberjunction/core';
import { MJContentItemEntity, MJGraphEdgeEntity, MJRecordProcessEntity } from '@memberjunction/core-entities';
import {
    BaseConceptSynthesizer,
    BasePipelineStage,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    IGraphModelExtractor,
    ModelResolutionCheckResult,
} from '@memberjunction/content-pipeline-base';
import { CONTENT_PIPELINE_GRAPH_PROCESS_ID, GRAPH_STAGE, GraphStage, GraphStageExecutionSummary, RegisterPipelineWorkType } from '@memberjunction/content-pipeline';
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
    DeleteEntitiesByFilter,
    ModelConcept,
    ModelSourcedFromSection,
    ReadGraphConcepts,
    RunCleanups,
    SnapshotConcept,
} from './canon-wave1b-extraction.fixtures';

const BUNDLE = CANON_WAVE1B_BUNDLE;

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
        Name: 'W1B_10: Through the Graph Record Process, a run stopped at the cost cap leaves the item waiting, an immediate rerun skips it, and a later run with fresh spend extracts only the remaining section (finding 110)',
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
                    sourceConfiguration: {
                        GraphOverlay: { EnableGraphOverlay: true, SynthesizerKey: key, MaxCostPerRunUSD: 0.05 },
                    },
                });
                // The graph comes from the source's GraphID column, which the fixture sets.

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
                    (rp.ScopeFilter ?? '').includes('RetryAfter'),
                    `The Graph Record Process's ScopeFilter must honour RetryAfter (push metadata/record-processes), got '${rp.ScopeFilter ?? ''}'`,
                );
                const runGraphProcess = async (): Promise<ProcessRunResult> => {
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
                };
                const sectionNumberByChunkID = new UUIDMap<number>();
                fixture.Chunks.forEach((c, i) => sectionNumberByChunkID.Set(c.ID, i + 1));
                const sectionIndexes = (ids: readonly string[]): number[] => ids.map((id) => sectionNumberByChunkID.Get(id) ?? 0);

                // Run one: $0.04 + $0.04 reaches the $0.05 cap after two sections, so section 3 is left.
                const run1 = await runGraphProcess();
                AssertEqual(JSON.stringify(sectionIndexes(calls.SectionIDs)), '[1,2]', `Run one must extract sections 1 and 2, then stop at the cap: ${JSON.stringify(run1)}`);
                const afterRun1 = await loadItem(ctx, fixture.Item.ID);
                Assert(afterRun1.RetryAfter != null, `A cost-capped item with a section left must be scheduled for retry (RetryAfter set): ${JSON.stringify(run1)}`);

                // Run two, immediately: the item is still waiting, so the pipeline does not select it.
                await runGraphProcess();
                AssertEqual(calls.SectionIDs.length, 2, 'An immediate rerun must not select the waiting item (no model call)');

                // Simulate the retry wait passing: move RetryAfter a day into the past rather than sleeping.
                afterRun1.RetryAfter = new Date(Date.now() - 24 * 60 * 60 * 1000);
                Assert(await afterRun1.Save(), `Failed moving RetryAfter into the past: ${afterRun1.LatestResult?.CompleteMessage}`);

                // Run three: a new run has fresh spend; sections 1 and 2 are cached, so only section 3 is extracted.
                const run3 = await runGraphProcess();
                AssertEqual(JSON.stringify(sectionIndexes(calls.SectionIDs.slice(2))), '[3]', `Run three must extract only section 3: ${JSON.stringify(run3)}`);
                const names = new Set((await ReadGraphConcepts(ctx, fixture.Graph.ID)).map((c) => c.Name));
                for (const chunk of fixture.Chunks) {
                    const expected = cappedConceptName(s, chunk.ID);
                    Assert(names.has(expected), `Concept '${expected}' must exist after run three, got ${JSON.stringify([...names])}`);
                }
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
