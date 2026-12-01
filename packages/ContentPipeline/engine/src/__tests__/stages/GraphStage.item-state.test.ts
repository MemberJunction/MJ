/**
 * @fileoverview Unit tests for Finding 116 (isolated GraphStage done/retry/fatal state and
 * `PipelineProcessor` retry-schedule isolation) and Finding 120 (endpoint read failure throws +
 * run-level catalog & graph-permission caching).
 */

import { describe, expect, it, vi } from 'vitest';
import {
    UserInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { ApplicationSettingEngine, type MJContentItemAttributeEntity } from '@memberjunction/core-entities';
import {
    BasePipelineStage,
    FinalizeGraphOverlayConfig,
    GraphModelExtractionError,
    StageContext,
    StageOutcome,
    TransientGraphModelExtractionError,
    WorkingRecord,
    WorkingRecordEntity,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { BuildMediaBlockFromBytes, ResolveMediaLoaderLimitsDetailed } from '../../ContentMediaLoader.js';
import { LoadChunksForGraphRecord } from '../../graph/GraphStageSectionLoader.js';
import { KNOWN_GRAPH_EDGE_TYPES, ManagedPromptConceptSynthesizer } from '../../ManagedPromptConceptSynthesizer.js';
import { UUIDSet } from '@memberjunction/global';
import { PipelineProcessor } from '../../PipelineProcessor.js';
import type { WorkingRecordCommitter } from '../../WorkingRecordCommitter.js';
import type { WorkingRecordHydrator } from '../../WorkingRecordHydrator.js';
import { EntityGraphOverlayStore } from '../../stages/EntityGraphOverlayStore.js';
import { GRAPH_STAGE, GraphStage } from '../../stages/GraphStage.js';
import {
    BuildFatalSectionAttributeName,
    BuildSkippedSectionAttributeName,
    ClearGraphItemState,
    ComputeGraphRetryDelaySeconds,
    ComputeSkippedSectionHash,
    GRAPH_FATAL_REASON_ATTRIBUTE,
    GRAPH_FATAL_SECTION_PREFIX,
    GRAPH_RETRY_COUNT_ATTRIBUTE,
    GRAPH_RETRY_DELAY_ATTRIBUTE,
    GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE,
    GRAPH_SKIP_REASON_ATTRIBUTE,
    GRAPH_SKIPPED_SECTION_PREFIX,
    GRAPH_STATE_ATTRIBUTE,
    type GraphItemState,
    IncrementGraphItemRetry,
    LoadGraphItemState,
    NormalizeFatalSectionKey,
    NormalizeSkippedSectionKey,
    ParseStoredGraphRetryCount,
    PersistGraphItemOutcome,
    SaveFatalSectionHashes,
    SaveGraphItemComplete,
    SaveGraphItemFatal,
    SaveGraphItemRetry,
    SaveGraphItemSkipped,
    SaveSkippedSectionHashes,
} from '../../stages/GraphStageItemState.js';
import { ResolveLiveExtractionPromptFingerprint } from '../../stages/GraphStagePromptFingerprint.js';
import type { GraphStageExecutionSummary } from '../../stages/GraphStage.js';
import { CreateGraphExtractionCostTracker } from '../../stages/GraphExtractionCostTracker.js';
import { concept, extractorReturning, FindingsStore, GRAPH_ID, makeContext, makeRecord, ok, seed } from './graph-stage-test-helpers.js';

class DummyNonIsolatedStage extends BasePipelineStage {
    public readonly Name = 'DummyNonIsolated';
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'ExtractionStatus';
    public async Run(): Promise<StageOutcome> {
        throw new Error('not invoked');
    }
}

class StatefulFindingsStore extends FindingsStore {
    public ItemAttributes = new Map<string, Map<string, string>>();
    public SavedStates: Array<{ ItemID: string; State: 'Complete' | 'Retry' | 'Fatal' | 'Skipped'; RetryCount?: number; DelaySeconds?: number; Reason?: string | null }> = [];
    public SavedFatalHashes: Array<{ ItemID: string; Entries: Array<[string, string]> }> = [];
    public SavedSkippedHashes: Array<{ ItemID: string; Entries: Array<[string, string]> }> = [];
    public DenyWriteForGraphs = new Set<string>();

    public async CanUserWriteGraph(graphID: string): Promise<boolean> {
        return !this.DenyWriteForGraphs.has(graphID);
    }

    public async LoadRejectedConceptIDs(_graphID: string, conceptIDs: readonly string[]): Promise<UUIDSet> {
        const wanted = new UUIDSet(conceptIDs);
        return new UUIDSet(this.ExistingConcepts.filter((c) => c.Status === 'Rejected' && wanted.Has(c.ConceptID)).map((c) => c.ConceptID));
    }

    public async LookupRejectedConceptsByNameOrSynonym(_graphID: string, names: readonly string[]) {
        const wanted = new Set(names.map((n) => n.trim().toLowerCase()));
        return this.ExistingConcepts.filter((c) => c.Status === 'Rejected' && (wanted.has(c.Name.trim().toLowerCase()) || (c.Synonyms ?? []).some((s) => wanted.has(s.trim().toLowerCase()))));
    }

    public async LoadGraphItemState(contentItemID: string): Promise<GraphItemState> {
        const attrs = this.ItemAttributes.get(contentItemID) ?? new Map<string, string>();
        const stateRaw = attrs.get(GRAPH_STATE_ATTRIBUTE);
        const state = stateRaw === 'Complete' || stateRaw === 'Retry' || stateRaw === 'Fatal' || stateRaw === 'Skipped' ? stateRaw : null;
        const retryCount = Number.parseInt(attrs.get(GRAPH_RETRY_COUNT_ATTRIBUTE) ?? '0', 10) || 0;
        const fatalReason = attrs.get(GRAPH_FATAL_REASON_ATTRIBUTE) ?? null;
        const fatalHashes = new Map<string, string>();
        const skippedHashes = new Map<string, string>();
        for (const [k, v] of attrs.entries()) {
            if (k.startsWith(GRAPH_FATAL_SECTION_PREFIX)) {
                fatalHashes.set(k.slice(GRAPH_FATAL_SECTION_PREFIX.length), v);
            } else if (k.startsWith(GRAPH_SKIPPED_SECTION_PREFIX)) {
                skippedHashes.set(k.slice(GRAPH_SKIPPED_SECTION_PREFIX.length), v);
            }
        }
        return { State: state, RetryCount: retryCount, FatalReason: fatalReason, FatalHashes: fatalHashes, SkippedHashes: skippedHashes };
    }

    public async SaveGraphItemComplete(contentItemID: string): Promise<void> {
        const attrs = this.attrsFor(contentItemID);
        attrs.set(GRAPH_STATE_ATTRIBUTE, 'Complete');
        attrs.delete(GRAPH_RETRY_COUNT_ATTRIBUTE);
        attrs.delete(GRAPH_RETRY_DELAY_ATTRIBUTE);
        attrs.delete(GRAPH_FATAL_REASON_ATTRIBUTE);
        attrs.delete(GRAPH_SKIP_REASON_ATTRIBUTE);
        this.SavedStates.push({ ItemID: contentItemID, State: 'Complete' });
    }

    public async SaveGraphItemRetry(contentItemID: string, nextRetryCount: number): Promise<number> {
        const delay = ComputeGraphRetryDelaySeconds(nextRetryCount);
        const attrs = this.attrsFor(contentItemID);
        attrs.set(GRAPH_STATE_ATTRIBUTE, 'Retry');
        attrs.set(GRAPH_RETRY_COUNT_ATTRIBUTE, String(nextRetryCount));
        attrs.set(GRAPH_RETRY_DELAY_ATTRIBUTE, String(delay));
        this.SavedStates.push({ ItemID: contentItemID, State: 'Retry', RetryCount: nextRetryCount, DelaySeconds: delay });
        return delay;
    }

    public async SaveGraphItemFatal(contentItemID: string, _user?: UserInfo, _provider?: IMetadataProvider, reason?: string | null): Promise<void> {
        const attrs = this.attrsFor(contentItemID);
        attrs.set(GRAPH_STATE_ATTRIBUTE, 'Fatal');
        if (reason) attrs.set(GRAPH_FATAL_REASON_ATTRIBUTE, reason);
        attrs.delete(GRAPH_RETRY_COUNT_ATTRIBUTE);
        attrs.delete(GRAPH_RETRY_DELAY_ATTRIBUTE);
        this.SavedStates.push({ ItemID: contentItemID, State: 'Fatal', Reason: reason });
    }

    public async SaveGraphItemSkipped(contentItemID: string, reason?: string | null): Promise<void> {
        const attrs = this.attrsFor(contentItemID);
        attrs.set(GRAPH_STATE_ATTRIBUTE, 'Skipped');
        if (reason) attrs.set(GRAPH_SKIP_REASON_ATTRIBUTE, reason);
        attrs.delete(GRAPH_RETRY_COUNT_ATTRIBUTE);
        attrs.delete(GRAPH_RETRY_DELAY_ATTRIBUTE);
        this.SavedStates.push({ ItemID: contentItemID, State: 'Skipped', Reason: reason });
    }

    public async SaveFatalSectionHashes(contentItemID: string, fatalHashes: ReadonlyMap<string, string>): Promise<void> {
        const attrs = this.attrsFor(contentItemID);
        const entries: Array<[string, string]> = [];
        for (const [k, v] of fatalHashes.entries()) {
            const attrName = BuildFatalSectionAttributeName(k);
            attrs.set(attrName, v);
            entries.push([attrName, v]);
        }
        this.SavedFatalHashes.push({ ItemID: contentItemID, Entries: entries });
    }

    public async SaveSkippedSectionHashes(contentItemID: string, skippedHashes: ReadonlyMap<string, string>): Promise<void> {
        const attrs = this.attrsFor(contentItemID);
        const entries: Array<[string, string]> = [];
        for (const [k, v] of skippedHashes.entries()) {
            const attrName = BuildSkippedSectionAttributeName(k);
            attrs.set(attrName, v);
            entries.push([attrName, v]);
        }
        this.SavedSkippedHashes.push({ ItemID: contentItemID, Entries: entries });
    }

    private attrsFor(contentItemID: string): Map<string, string> {
        let map = this.ItemAttributes.get(contentItemID);
        if (!map) {
            map = new Map<string, string>();
            this.ItemAttributes.set(contentItemID, map);
        }
        return map;
    }
}

describe('Finding 116: GraphStage isolates done/retry/fatal state from ContentItem.RetryCount/RetryAfter', () => {
    it('sets GraphStage.IsolatesRetryState === true while BasePipelineStage defaults to false', () => {
        expect(new GraphStage().IsolatesRetryState).toBe(true);
        expect(new DummyNonIsolatedStage().IsolatesRetryState).toBe(false);
    });

    it('PipelineProcessor never calls committer.Commit (never writes or clears RetryCount/RetryAfter) for GraphStage on Complete, Retry, Skipped, or Fatal', async () => {
        const commit = vi.fn(async () => ({ RecordID: 'item-proc-1', ColumnsWritten: [], Created: false }));
        const makeHydrator = () => ({
            Hydrate: async () => {
                const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://test.mj/item-proc-1', 'item-proc-1'));
                rec.Propose('Title', 'Doc item-proc-1');
                rec.SetExtension('Pipeline', 'contentSourceID', 'source-findings');
                return rec;
            },
        });
        const storage = {
            Hydrator: () => makeHydrator() as unknown as WorkingRecordHydrator,
            Committer: () => ({ Commit: commit }) as unknown as WorkingRecordCommitter,
        };
        const user = new UserInfo(undefined, { ID: 'u-1', Name: 'Test', Email: 't@test.mj' });
        const provider = { Entities: [], Applications: [], CurrentUser: user, RunView: async () => ok([]) } as unknown as IMetadataProvider;
        const rsContext = { ContextUser: user, Provider: provider } as never;
        const ref = { EntityID: 'E-1', RecordID: 'item-proc-1' } as never;
        const withChunkLoader = (s: StatefulFindingsStore): StatefulFindingsStore =>
            Object.assign(s, {
                LoadItemChunks: async () => [{ ChunkID: 'item-proc-1-c0', ContentItemID: 'item-proc-1', ContentSourceID: 'source-findings', ContentItemTitle: 'Doc item-proc-1', Text: 'Grace Period is 60 days.', Sequence: 0, Tags: [] }],
            });

        const store = withChunkLoader(new StatefulFindingsStore());
        const completeExtractor = extractorReturning(() => ({ Concepts: [concept('Grace Period')], Edges: [], ModelResolved: true, CostUSD: 0.001 }));
        const procComplete = new PipelineProcessor({ Stages: [GRAPH_STAGE], IsTest: false, Configuration: { GraphOverlay: { Enabled: true, GraphID: GRAPH_ID }, GraphOverlayStore: store, AllowLegacyInMemoryWithoutVectors: true, ModelExtractor: completeExtractor } }, storage);
        expect((await procComplete.ProcessRecord(ref, rsContext)).Status).toBe('Succeeded');
        expect(commit).not.toHaveBeenCalled();

        const retryExtractor = extractorReturning(() => ({ Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0.001, ExtractionFailed: true, RejectionReasons: ['malformed'] }));
        const procRetry = new PipelineProcessor({ Stages: [GRAPH_STAGE], IsTest: false, Configuration: { GraphOverlay: { Enabled: true, GraphID: GRAPH_ID }, GraphOverlayStore: withChunkLoader(new StatefulFindingsStore()), AllowLegacyInMemoryWithoutVectors: true, ModelExtractor: retryExtractor } }, storage);
        expect((await procRetry.ProcessRecord(ref, rsContext)).Status).toBe('Failed');
        expect(commit).not.toHaveBeenCalled();

        const procSkip = new PipelineProcessor({ Stages: [GRAPH_STAGE], IsTest: false, Configuration: { GraphOverlay: { Enabled: false, GraphID: GRAPH_ID }, GraphOverlayStore: store } }, storage);
        expect((await procSkip.ProcessRecord(ref, rsContext)).Status).toBe('Skipped');
        expect(commit).not.toHaveBeenCalled();
    });

    it('writes GraphOverlay:State=Retry + exponential RetryDelaySeconds on Retry, then Complete (deleting retry attrs) on recovery', async () => {
        expect(ComputeGraphRetryDelaySeconds(1)).toBe(60);
        expect(ComputeGraphRetryDelaySeconds(2)).toBe(120);
        expect(ComputeGraphRetryDelaySeconds(3)).toBe(240);
        expect(ComputeGraphRetryDelaySeconds(10)).toBe(3600);

        const store = new StatefulFindingsStore();
        let attempt = 0;
        const extractor = extractorReturning(() => {
            attempt++;
            if (attempt <= 2) {
                return { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0.001, ExtractionFailed: true, RejectionReasons: ['temporary parse failure'] };
            }
            return { Concepts: [concept('Grace Period')], Edges: [], ModelResolved: true, CostUSD: 0.001 };
        });

        const stage = new GraphStage();
        const run1 = await stage.Run(makeRecord('item-retry', ['Grace Period.']), makeContext(store, { ModelExtractor: extractor }));
        expect(run1.Status).toBe('Retry');
        expect(store.ItemAttributes.get('item-retry')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Retry');
        expect(store.ItemAttributes.get('item-retry')?.get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('1');
        expect(store.ItemAttributes.get('item-retry')?.get(GRAPH_RETRY_DELAY_ATTRIBUTE)).toBe('60');

        const run2 = await stage.Run(makeRecord('item-retry', ['Grace Period.']), makeContext(store, { ModelExtractor: extractor }));
        expect(run2.Status).toBe('Retry');
        expect(store.ItemAttributes.get('item-retry')?.get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('2');
        expect(store.ItemAttributes.get('item-retry')?.get(GRAPH_RETRY_DELAY_ATTRIBUTE)).toBe('120');

        const run3 = await stage.Run(makeRecord('item-retry', ['Grace Period.']), makeContext(store, { ModelExtractor: extractor }));
        expect(run3.Status).toBe('Complete');
        expect(store.ItemAttributes.get('item-retry')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Complete');
        expect(store.ItemAttributes.get('item-retry')?.has(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe(false);
        expect(store.ItemAttributes.get('item-retry')?.has(GRAPH_RETRY_DELAY_ATTRIBUTE)).toBe(false);
    });

    it('writes GraphFatal:<sectionId> on non-transient GraphModelExtractionError and never pays for that section on run 2 (until content changes)', async () => {
        const store = new StatefulFindingsStore();
        const extractor = extractorReturning((req) => {
            if (req.Section.Text.includes('poison')) {
                throw new GraphModelExtractionError('400 content blocked by safety policy', { CostUSD: 0.01 });
            }
            return { Concepts: [concept('Recovered Policy')], Edges: [], ModelResolved: true, CostUSD: 0.001 };
        });

        const stage = new GraphStage();
        await expect(
            stage.Run(makeRecord('item-fatal', ['poison section text']), makeContext(store, { ModelExtractor: extractor })),
        ).rejects.toThrow('400 content blocked by safety policy');

        expect(extractor.Requests).toHaveLength(1);
        const attrKey = BuildFatalSectionAttributeName(NormalizeFatalSectionKey('item-fatal-c0'));
        expect(attrKey).toBe('GraphFatal:item-fatal-c0');
        expect(store.ItemAttributes.get('item-fatal')?.get(attrKey)).toBeDefined();
        expect(store.ItemAttributes.get('item-fatal')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Fatal');

        // Run 2 with identical content: fatal section is skipped with 0 model calls!
        const run2 = await stage.Run(makeRecord('item-fatal', ['poison section text']), makeContext(store, { ModelExtractor: extractor }));
        expect(run2.Status).toBe('Failed');
        expect(extractor.Requests).toHaveLength(1); // STILL 1 — never paid for again!

        // Run 3 with edited text (new hash): re-extracts and succeeds!
        const run3 = await stage.Run(makeRecord('item-fatal', ['clean replacement text']), makeContext(store, { ModelExtractor: extractor }));
        expect(run3.Status).toBe('Complete');
        expect(extractor.Requests).toHaveLength(2);
        expect(store.ItemAttributes.get('item-fatal')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Complete');
    });

    it('does NOT write GraphFatal:* on TransientGraphModelExtractionError and retries the section on run 2', async () => {
        const store = new StatefulFindingsStore();
        let calls = 0;
        const extractor = extractorReturning(() => {
            calls++;
            if (calls === 1) {
                throw new TransientGraphModelExtractionError('429 rate limited', { CostUSD: 0.001 });
            }
            return { Concepts: [concept('Grace Period')], Edges: [], ModelResolved: true, CostUSD: 0.001 };
        });

        const stage = new GraphStage();
        await expect(
            stage.Run(makeRecord('item-transient', ['Grace Period text.']), makeContext(store, { ModelExtractor: extractor })),
        ).rejects.toThrow('429 rate limited');

        const attrs = store.ItemAttributes.get('item-transient');
        expect(attrs?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Retry');
        expect(attrs?.get(GRAPH_RETRY_DELAY_ATTRIBUTE)).toBe('60');
        expect([...(attrs?.keys() ?? [])].some((k) => k.startsWith(GRAPH_FATAL_SECTION_PREFIX))).toBe(false);

        const run2 = await stage.Run(makeRecord('item-transient', ['Grace Period text.']), makeContext(store, { ModelExtractor: extractor }));
        expect(run2.Status).toBe('Complete');
        expect(extractor.Requests).toHaveLength(2);
    });

    it('LoadGraphItemState / SaveGraphItem* / SaveFatalSectionHashes round-trip cleanly through MJ: Content Item Attributes', async () => {
        interface StoredRow {
            ID: string;
            ContentItemID: string;
            Name: string;
            Value: string;
        }
        const rows: StoredRow[] = [];
        let seq = 0;
        let inPlaceRefreshCount = 0;
        let deleteCallCount = 0;
        const user = new UserInfo(undefined, { ID: 'u-attr', Name: 'Attr', Email: 'a@test.mj' });

        const makeEntityObj = (row?: StoredRow) => {
            const obj = {
                ID: row?.ID ?? '',
                ContentItemID: row?.ContentItemID ?? '',
                Name: row?.Name ?? '',
                Value: row?.Value ?? '',
                LatestResult: { CompleteMessage: '' },
                NewRecord: () => true,
                Save: async (options?: { IgnoreDirtyState?: boolean }) => {
                    if (row) {
                        if (row.Value === obj.Value && options?.IgnoreDirtyState) {
                            inPlaceRefreshCount++;
                        }
                        row.Value = obj.Value;
                    } else {
                        rows.push({ ID: `attr-${++seq}`, ContentItemID: obj.ContentItemID, Name: obj.Name, Value: obj.Value });
                    }
                    return true;
                },
                Delete: async () => {
                    deleteCallCount++;
                    const idx = rows.findIndex((r) => r.ID === obj.ID);
                    if (idx >= 0) rows.splice(idx, 1);
                    return true;
                },
            };
            return obj as unknown as MJContentItemAttributeEntity;
        };

        const provider = {
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName !== 'MJ: Content Item Attributes') {
                    return ok([]);
                }
                const filter = params.ExtraFilter ?? '';
                const matched = rows.filter((r) => {
                    if (!filter.includes(r.ContentItemID)) return false;
                    const nameMatch = filter.match(/Name\s*=\s*'([^']+)'/);
                    return nameMatch ? r.Name === nameMatch[1] : true;
                });
                const results = params.ResultType === 'entity_object' ? matched.map((r) => makeEntityObj(r)) : matched.map((r) => ({ ...r }));
                return ok(results);
            },
            GetEntityObject: async () => makeEntityObj(),
        } as unknown as IMetadataProvider;

        await SaveGraphItemRetry('item-db-1', 1, provider, user);
        await SaveFatalSectionHashes('item-db-1', new Map([['sec-bad', 'hash-xyz']]), provider, user);
        await SaveSkippedSectionHashes('item-db-1', new Map([['sec-big', 'tag-999']]), provider, user);
        const loadedRetry = await LoadGraphItemState('item-db-1', provider, user);
        expect(loadedRetry.State).toBe('Retry');
        expect(loadedRetry.RetryCount).toBe(1);
        expect(loadedRetry.FatalHashes.get('sec-bad')).toBe('hash-xyz');
        expect(loadedRetry.SkippedHashes?.get('sec-big')).toBe('tag-999');
        expect(rows.find((r) => r.Name === GRAPH_RETRY_DELAY_ATTRIBUTE)?.Value).toBe('60');

        await SaveGraphItemComplete('item-db-1', provider, user);
        const loadedComplete = await LoadGraphItemState('item-db-1', provider, user);
        expect(loadedComplete.State).toBe('Complete');
        expect(loadedComplete.RetryCount).toBe(0);
        expect(rows.some((r) => r.Name === GRAPH_RETRY_DELAY_ATTRIBUTE)).toBe(false);

        // Findings 127 & 147: second SaveGraphItemComplete refreshes IN PLACE (same ID, IgnoreDirtyState=true, zero deletes)
        const completeIdBefore = rows.find((r) => r.Name === GRAPH_STATE_ATTRIBUTE)?.ID;
        const deletesBeforeCompleteRefresh = deleteCallCount;
        await SaveGraphItemComplete('item-db-1', provider, user);
        const completeIdAfter = rows.find((r) => r.Name === GRAPH_STATE_ATTRIBUTE)?.ID;
        expect(completeIdAfter).toBe(completeIdBefore);
        expect(inPlaceRefreshCount).toBe(1);
        expect(deleteCallCount).toBe(deletesBeforeCompleteRefresh);

        await SaveGraphItemFatal('item-db-1', provider, user, 'Max retries (5) exceeded: provider failed');
        const loadedFatal = await LoadGraphItemState('item-db-1', provider, user);
        expect(loadedFatal.State).toBe('Fatal');
        expect(loadedFatal.FatalReason).toBe('Max retries (5) exceeded: provider failed');

        // Findings 127 & 147: second SaveGraphItemFatal refreshes IN PLACE (same ID, IgnoreDirtyState=true, zero deletes)
        const fatalIdBefore = rows.find((r) => r.Name === GRAPH_STATE_ATTRIBUTE)?.ID;
        const deletesBeforeFatalRefresh = deleteCallCount;
        await SaveGraphItemFatal('item-db-1', provider, user, 'Max retries (5) exceeded: provider failed');
        const fatalIdAfter = rows.find((r) => r.Name === GRAPH_STATE_ATTRIBUTE)?.ID;
        expect(fatalIdAfter).toBe(fatalIdBefore);
        expect(inPlaceRefreshCount).toBe(2);
        expect(deleteCallCount).toBe(deletesBeforeFatalRefresh);

        // SaveGraphItemSkipped persists Skipped + SkipReason
        await SaveGraphItemSkipped('item-db-1', 'All sections exceeded media size limit', provider, user);
        const loadedSkipped = await LoadGraphItemState('item-db-1', provider, user);
        expect(loadedSkipped.State).toBe('Skipped');
        expect(rows.find((r) => r.Name === GRAPH_SKIP_REASON_ATTRIBUTE)?.Value).toBe('All sections exceeded media size limit');

        // ClearGraphItemState deletes State/RetryCount/RetryDelaySeconds/FatalReason/SkipReason while keeping GraphFatal:*/GraphSkipped:* hashes
        await SaveGraphItemRetry('item-db-1', 2, provider, user);
        await ClearGraphItemState('item-db-1', provider, user);
        const afterClear = await LoadGraphItemState('item-db-1', provider, user);
        expect(afterClear.State).toBeNull();
        expect(afterClear.RetryCount).toBe(0);
        expect(rows.some((r) => r.Name === GRAPH_RETRY_DELAY_ATTRIBUTE)).toBe(false);
        expect(afterClear.FatalHashes.get('sec-bad')).toBe('hash-xyz');
        expect(afterClear.SkippedHashes?.get('sec-big')).toBe('tag-999');
    });

    it('Finding 140 & 154: allows full maxRetries retries before transitioning to Fatal (maxRetries=5 allows 5 retries, not 4)', async () => {
        const store = new StatefulFindingsStore();
        const failingExtractor = extractorReturning(() => ({
            Concepts: [],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
            ExtractionFailed: true,
            RejectionReasons: ['malformed output'],
        }));
        const stage = new GraphStage();

        // 5 consecutive retries (RetryCount 1..5) must stay in Retry when maxRetries = 5.
        for (let attempt = 1; attempt <= 5; attempt++) {
            const run = await stage.Run(
                makeRecord('item-bounded', ['Text']),
                makeContext(store, { ModelExtractor: failingExtractor, GraphMaxRetries: 5 }),
            );
            expect(run.Status).toBe('Retry');
            expect(store.ItemAttributes.get('item-bounded')?.get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe(String(attempt));
        }

        // 6th failure exceeds maxRetries = 5 -> transitions to Fatal with FatalReason and clears retry attrs!
        const finalRun = await stage.Run(
            makeRecord('item-bounded', ['Text']),
            makeContext(store, { ModelExtractor: failingExtractor, GraphMaxRetries: 5 }),
        );
        expect(finalRun.Status).toBe('Failed');
        expect(store.ItemAttributes.get('item-bounded')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Fatal');
        expect(store.ItemAttributes.get('item-bounded')?.get(GRAPH_FATAL_REASON_ATTRIBUTE)).toContain('Max retries (5) exceeded');
        expect(store.ItemAttributes.get('item-bounded')?.has(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe(false);
        expect(store.ItemAttributes.get('item-bounded')?.has(GRAPH_RETRY_DELAY_ATTRIBUTE)).toBe(false);
    });

    it('Finding 154: cost-cap stops with 0 progress NEVER increment RetryCount or transition to Fatal', async () => {
        const store = new StatefulFindingsStore();
        const extractor = extractorReturning(() => ({ Concepts: [concept('Never Called')], Edges: [], ModelResolved: true, CostUSD: 0.05 }));
        const stage = new GraphStage();
        for (let runIdx = 0; runIdx < 7; runIdx++) {
            const tracker = CreateGraphExtractionCostTracker();
            tracker.AddSpend('source-findings', 0.10);
            const run = await stage.Run(
                makeRecord('item-capped-zero', ['Section 1 text.']),
                makeContext(store, { ModelExtractor: extractor, GraphMaxRetries: 3, GraphCostTracker: tracker, GraphOverlay: { Enabled: true, GraphID: GRAPH_ID, MaxCostPerRunUSD: 0.05 } }),
            );
            expect(run.Status).toBe('Retry');
            expect(store.ItemAttributes.get('item-capped-zero')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Retry');
            expect(store.ItemAttributes.get('item-capped-zero')?.get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('0');
        }
        expect(extractor.Requests).toHaveLength(0);
    });

    it('Finding 154: a long document making partial progress across >5 capped runs resets RetryCount to 0 and NEVER goes Fatal', async () => {
        const store = new StatefulFindingsStore();
        const extractor = extractorReturning((req) => ({ Concepts: [concept(`Concept ${req.Section.Sequence}`)], Edges: [], ModelResolved: true, CostUSD: 0.05 }));
        const stage = new GraphStage();
        const sections = Array.from({ length: 7 }, (_, i) => `Section ${i + 1} policy text.`);
        const mkCfg = () => makeContext(store, { ModelExtractor: extractor, GraphMaxRetries: 3, GraphOverlay: { Enabled: true, GraphID: GRAPH_ID, MaxCostPerRunUSD: 0.05 } });
        for (let runIdx = 0; runIdx < 6; runIdx++) {
            expect((await stage.Run(makeRecord('item-long-doc', sections), mkCfg())).Status).toBe('Retry');
            expect(store.ItemAttributes.get('item-long-doc')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Retry');
            expect(store.ItemAttributes.get('item-long-doc')?.get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('0');
        }
        expect((await stage.Run(makeRecord('item-long-doc', sections), mkCfg())).Status).toBe('Complete');
        expect(store.ItemAttributes.get('item-long-doc')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Complete');
        expect(extractor.Requests).toHaveLength(7);
    });

    it('Finding 154: real EntityGraphOverlayStore persists GraphOverlay:FatalReason through PersistGraphItemOutcome', async () => {
        const rows: Array<{ ID: string; ContentItemID: string; Name: string; Value: string }> = [];
        let seq = 0;
        const makeAttrObj = (row?: (typeof rows)[number]) => {
            const obj = {
                ID: row?.ID ?? '', ContentItemID: row?.ContentItemID ?? '', Name: row?.Name ?? '', Value: row?.Value ?? '',
                LatestResult: { CompleteMessage: '' }, NewRecord: () => true,
                Save: async () => { if (row) row.Value = obj.Value; else rows.push({ ID: `a-${++seq}`, ContentItemID: obj.ContentItemID, Name: obj.Name, Value: obj.Value }); return true; },
                Delete: async () => { const idx = rows.findIndex((r) => r.ID === obj.ID); if (idx >= 0) rows.splice(idx, 1); return true; },
            };
            return obj as unknown as MJContentItemAttributeEntity;
        };
        const user = new UserInfo(undefined, { ID: 'u-real', Name: 'Real', Email: 'r@test.mj' });
        const provider = {
            Entities: [],
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName !== 'MJ: Content Item Attributes') return ok([]);
                const filter = params.ExtraFilter ?? '';
                const matched = rows.filter((r) => filter.includes(r.ContentItemID) && ((filter.match(/Name\s*=\s*'([^']+)'/)?.[1] ?? r.Name) === r.Name));
                return ok(params.ResultType === 'entity_object' ? matched.map((r) => makeAttrObj(r)) : matched);
            },
            GetEntityObject: async () => makeAttrObj(),
        } as unknown as IMetadataProvider;

        const realStore = new EntityGraphOverlayStore();
        const ctx = { ...makeContext(realStore, { GraphMaxRetries: 2 }), ContextUser: user, Provider: provider } as unknown as StageContext;
        const res = await PersistGraphItemOutcome({
            Record: makeRecord('item-real-fatal', ['Text']), Store: realStore, Context: ctx,
            ItemState: { State: 'Retry', RetryCount: 2, FatalHashes: new Map() }, NewFatalSectionHashes: new Map(),
            Outcome: { Status: 'Retry', Message: 'provider 503' } as StageOutcome, FirstError: null, HasRemainingWork: true,
        });
        expect(res.TransitionedToFatal).toBe(true);
        expect(rows.find((r) => r.Name === GRAPH_STATE_ATTRIBUTE)?.Value).toBe('Fatal');
        expect(rows.find((r) => r.Name === GRAPH_FATAL_REASON_ATTRIBUTE)?.Value).toContain('Max retries (2) exceeded: provider 503');
        expect(rows.some((r) => r.Name === GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE)).toBe(false);
    });

    it('Finding 155, 164 & 137: run-level Enabled:false writes ZERO Skipped attributes, missing GraphID persists Skipped, and MediaUnsupportedPermanent skips cleanly', async () => {
        const store = new StatefulFindingsStore();
        const stage = new GraphStage();

        // 1. Finding 164: Run-level override GraphOverlay.Enabled: false MUST NOT suppress the item in DB
        const runOff = await stage.Run(makeRecord('item-skip-off', ['Some text']), makeContext(store, { GraphOverlay: { Enabled: false, GraphID: GRAPH_ID } }));
        expect(runOff.Status).toBe('Skipped');
        expect(store.ItemAttributes.get('item-skip-off')).toBeUndefined();
        expect(store.SavedStates.some((s) => s.ItemID === 'item-skip-off')).toBe(false);

        // Subsequent normal run still extracts the item cleanly
        const normalExtractor = extractorReturning(() => ({ Concepts: [concept('Recovered After Override')], Edges: [], ModelResolved: true, CostUSD: 0.001 }));
        const afterOverride = await stage.Run(makeRecord('item-skip-off', ['Some text']), makeContext(store, { ModelExtractor: normalExtractor }));
        expect(afterOverride.Status).toBe('Complete');
        expect(normalExtractor.Requests).toHaveLength(1);
        expect(store.ItemAttributes.get('item-skip-off')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Complete');

        // 2. Enabled with no GraphID persists Skipped
        const noGraph = await stage.Run(makeRecord('item-skip-nograph', ['Some text']), makeContext(store, { GraphOverlay: { Enabled: true, GraphID: null } }));
        expect(noGraph.Status).toBe('Skipped');
        expect(store.ItemAttributes.get('item-skip-nograph')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Skipped');
        expect(store.ItemAttributes.get('item-skip-nograph')?.get(GRAPH_SKIP_REASON_ATTRIBUTE)).toContain('no GraphID');

        // 3. Finding 137 & 162: MediaUnsupportedPermanent with real extractor shape (ModelResolved: true, CostUSD: 0)
        const unsupportedExtractor = extractorReturning(() => ({
            Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0, MediaUnsupportedPermanent: true,
            SkipReason: 'video/x-flv is not supported by any configured extraction model',
        }));
        const firstUnsupported = await stage.Run(makeRecord('item-skip-media', ['Media fallback text']), makeContext(store, { ModelExtractor: unsupportedExtractor }));
        expect(firstUnsupported.Status).toBe('Skipped');
        expect(store.ItemAttributes.get('item-skip-media')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Skipped');
        expect(store.ItemAttributes.get('item-skip-media')?.get(GRAPH_SKIP_REASON_ATTRIBUTE)).toContain('video/x-flv');
        expect(unsupportedExtractor.Requests).toHaveLength(1);

        // Second run skips immediately from persisted GraphSkipped:* with 0 model calls
        expect((await stage.Run(makeRecord('item-skip-media', ['Media fallback text']), makeContext(store, { ModelExtractor: unsupportedExtractor }))).Status).toBe('Skipped');
        expect(unsupportedExtractor.Requests).toHaveLength(1);
    });

    it('Finding 162: pre-call MediaUnsupportedPermanent (ModelResolved: true, CostUSD: 0) does NOT mark CostUnknown and subsequent sections run cleanly', async () => {
        const store = new StatefulFindingsStore();
        const extractor = extractorReturning((req) =>
            req.Section.Sequence === 0
                ? { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0, MediaUnsupportedPermanent: true, SkipReason: 'video/x-flv is not supported by any configured extraction model' }
                : { Concepts: [concept('Second Section Concept')], Edges: [], ModelResolved: true, CostUSD: 0.002 },
        );

        const rec = makeRecord('item-mixed-media', ['Unsupported media section', 'Normal text section']);
        const outcome = await new GraphStage().Run(rec, makeContext(store, { ModelExtractor: extractor }));
        expect(outcome.Status).toBe('Complete');
        expect(extractor.Requests).toHaveLength(2);
        const summary = rec.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
        expect(summary?.CostUnknown).toBe(false);
        expect(summary?.PersistedConceptCount).toBe(1);
        expect(store.ItemAttributes.get('item-mixed-media')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Complete');
    });

    it('Finding 163: cancellation before section 1 preserves RetryCount; batch CostUnknown preserves RetryCount; item-own backfill CostUnknown increments RetryCount -> Fatal', async () => {
        const store = new StatefulFindingsStore();
        const stage = new GraphStage();
        const item1Extractor = extractorReturning(() => ({ Concepts: [concept('Item 1 Concept')], Edges: [], ModelResolved: true, CostUSD: null }));
        const item2Extractor = extractorReturning(() => ({ Concepts: [concept('Never Called')], Edges: [], ModelResolved: true, CostUSD: 0.001 }));

        // (a) Cancellation BEFORE section 1 (pre-aborted before Run AND aborted right before section 0) never charges a retry or goes Fatal
        await store.SaveGraphItemRetry('item-cancel', 2);
        const preAbort = new AbortController();
        preAbort.abort();
        const preCtx = { ...makeContext(store, { ModelExtractor: item2Extractor, GraphMaxRetries: 2 }), Signal: preAbort.signal };
        expect((await stage.Run(makeRecord('item-cancel', ['Text.']), preCtx)).Status).toBe('Retry');
        expect(store.ItemAttributes.get('item-cancel')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Retry');
        expect(store.ItemAttributes.get('item-cancel')?.get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('2');

        const midAbort = new AbortController();
        const abortingStore = new StatefulFindingsStore();
        abortingStore.ItemAttributes = store.ItemAttributes;
        abortingStore.LoadExistingConcepts = async () => { midAbort.abort(); return []; };
        const midCtx = { ...makeContext(abortingStore, { ModelExtractor: item2Extractor, GraphMaxRetries: 2 }), Signal: midAbort.signal };
        expect((await stage.Run(makeRecord('item-cancel', ['Text.']), midCtx)).Status).toBe('Retry');
        expect(store.ItemAttributes.get('item-cancel')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Retry');
        expect(store.ItemAttributes.get('item-cancel')?.get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('2');

        // (b) Batch-level CostUnknown from an earlier item before this item starts preserves RetryCount=0 across 4 runs (NEVER Fatal)
        for (let runIdx = 0; runIdx < 4; runIdx++) {
            const tracker = CreateGraphExtractionCostTracker();
            await stage.Run(makeRecord(`item-1-run-${runIdx}`, ['Item 1 text.']), makeContext(store, { ModelExtractor: item1Extractor, GraphCostTracker: tracker, GraphMaxRetries: 2 }));
            expect(tracker.IsCostUnknown?.('source-findings')).toBe(true);
            const item2Run = await stage.Run(makeRecord('item-2-unknown-cost', ['Item 2 text.']), makeContext(store, { ModelExtractor: item2Extractor, GraphCostTracker: tracker, GraphMaxRetries: 2 }));
            expect(item2Run.Status).toBe('Retry');
            expect(store.ItemAttributes.get('item-2-unknown-cost')?.get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('0');
        }

        // (c) Unknown cost triggered by THIS item's OWN embedding backfill increments RetryCount and transitions to Fatal at maxRetries=2
        for (let attempt = 1; attempt <= 2; attempt++) {
            const tracker = CreateGraphExtractionCostTracker();
            const ownBackfillStore = new StatefulFindingsStore();
            ownBackfillStore.ItemAttributes = store.ItemAttributes;
            ownBackfillStore.LoadExistingConcepts = async () => { tracker.MarkCostUnknown?.('source-findings'); return []; };
            const res = await stage.Run(makeRecord('item-own-backfill', ['Own backfill text.']), makeContext(ownBackfillStore, { ModelExtractor: item2Extractor, GraphCostTracker: tracker, GraphMaxRetries: 2 }));
            expect(res.Status).toBe('Retry');
            expect(store.ItemAttributes.get('item-own-backfill')?.get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe(String(attempt));
        }
        const finalTracker = CreateGraphExtractionCostTracker();
        const finalStore = new StatefulFindingsStore();
        finalStore.ItemAttributes = store.ItemAttributes;
        finalStore.LoadExistingConcepts = async () => { finalTracker.MarkCostUnknown?.('source-findings'); return []; };
        const fatalRes = await stage.Run(makeRecord('item-own-backfill', ['Own backfill text.']), makeContext(finalStore, { ModelExtractor: item2Extractor, GraphCostTracker: finalTracker, GraphMaxRetries: 2 }));
        expect(fatalRes.Status).toBe('Failed');
        expect(store.ItemAttributes.get('item-own-backfill')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Fatal');
        expect(item2Extractor.Requests).toHaveLength(0);
    });

    it('Finding 137: GraphSkipped:<section> invalidates on new AIPromptModel, new active model for type-selected prompt, or upgraded driver FileInputCapabilities', async () => {
        const store = new StatefulFindingsStore();
        let hasMultimodalModel = false;
        let driverSupportsVideo = false;
        const capSpy = vi.spyOn(AIPromptRunner, 'InspectDriverFileCapabilities').mockImplementation((dc) => ({
            DriverResolved: true, SupportsFiles: true,
            SupportedMimeTypes: dc === 'UpgradableDriver' && driverSupportsVideo ? ['image/png', 'video/mp4'] : ['image/png'],
            MaxFileSize: 1024, MaxFilesPerRequest: 5, HasFileAPI: false,
        }));
        try {
            const user = new UserInfo(undefined, { ID: 'u-mm', Name: 'MM', Email: 'mm@test.mj' });
            const provider = {
                Entities: [],
                RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                    if (params.EntityName === 'MJ: AI Prompts') return ok([{ ID: 'p-mm', Name: 'Graph Concept Extraction', TemplateID: 't-mm', SelectionStrategy: 'Default', AIModelTypeID: 'type-llm', Status: 'Active', __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                    if (params.EntityName === 'MJ: Template Contents') return ok([{ ID: 'tc-mm', TemplateText: 'Extract concepts.', Priority: 1, IsActive: true, __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                    if (params.EntityName === 'MJ: AI Prompt Models') return ok([]);
                    if (params.EntityName === 'MJ: AI Models') {
                        const rows = [{ ID: 'm-1', AIModelTypeID: 'type-llm', DriverClass: 'UpgradableDriver', IsActive: true, PowerRank: 10, __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }];
                        if (hasMultimodalModel) rows.push({ ID: 'm-2', AIModelTypeID: 'type-llm', DriverClass: 'VisionDriver', IsActive: true, PowerRank: 20, __mj_UpdatedAt: '2026-11-30T10:00:00.000Z' });
                        return ok(rows);
                    }
                    return ok([]);
                },
            } as unknown as IMetadataProvider;
            const ctx = { ContextUser: user, Provider: provider } as unknown as StageContext;
            const fpBase = await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', null, ctx, (b) => b);
            driverSupportsVideo = true;
            const fpUpgradedDriver = await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', null, ctx, (b) => b);
            expect(fpUpgradedDriver).not.toBe(fpBase);
            expect(ComputeSkippedSectionHash('h1', fpUpgradedDriver, 'tag')).not.toBe(ComputeSkippedSectionHash('h1', fpBase, 'tag'));
            driverSupportsVideo = false;
            hasMultimodalModel = true;
            const fpNewModel = await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', null, ctx, (b) => b);
            expect(fpNewModel).not.toBe(fpBase);

            hasMultimodalModel = false;
            const extractor = extractorReturning(() =>
                hasMultimodalModel
                    ? { Concepts: [concept('Multimodal Policy')], Edges: [], ModelResolved: true, CostUSD: 0.003 }
                    : { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0, MediaUnsupportedPermanent: true, SkipReason: 'video/mp4 unsupported' },
            );
            const buildCtx = () => ({ ...makeContext(store, { ModelExtractor: extractor }), ContextUser: user, Provider: provider }) as unknown as StageContext;
            const stage = new GraphStage();
            expect((await stage.Run(makeRecord('item-mm-rerun', ['Video fallback']), buildCtx())).Status).toBe('Skipped');
            expect(extractor.Requests).toHaveLength(1);
            expect((await stage.Run(makeRecord('item-mm-rerun', ['Video fallback']), buildCtx())).Status).toBe('Skipped');
            expect(extractor.Requests).toHaveLength(1);
            hasMultimodalModel = true;
            expect((await stage.Run(makeRecord('item-mm-rerun', ['Video fallback']), buildCtx())).Status).toBe('Complete');
            expect(extractor.Requests).toHaveLength(2);
            expect(store.ItemAttributes.get('item-mm-rerun')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Complete');
        } finally {
            capSpy.mockRestore();
        }
    });

    it('Finding 127: ResolveLiveExtractionPromptFingerprint changes when a tier AIPromptModel row Priority or EffortLevel changes in the provider', async () => {
        let modelPriority = 1;
        let effortLevel: number | null = 50;
        let updatedAt = '2026-11-30T10:00:00.000Z';
        const user = new UserInfo(undefined, { ID: 'u-fp', Name: 'FP', Email: 'fp@test.mj' });
        const provider = {
            Entities: [],
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: AI Prompts') return ok([{ ID: 'p-1', Name: 'Graph Concept Extraction', TemplateID: 't-1', SelectionStrategy: 'Specific', AIModelTypeID: 'type-llm', Status: 'Active', __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                if (params.EntityName === 'MJ: Template Contents') return ok([{ ID: 'tc-1', TemplateText: 'Extract concepts.', Priority: 1, IsActive: true, __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                if (params.EntityName === 'MJ: AI Prompt Models') return ok([{ ID: 'pm-1', PromptID: 'p-1', ModelID: 'm-1', VendorID: 'v-1', ConfigurationID: 'cfg-strong', Priority: modelPriority, Status: 'Active', EffortLevel: effortLevel, __mj_UpdatedAt: updatedAt }]);
                if (params.EntityName === 'MJ: AI Configurations') return ok([{ ID: 'cfg-strong', __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                return ok([]);
            },
        } as unknown as IMetadataProvider;
        const ctx = { ContextUser: user, Provider: provider } as unknown as StageContext;
        const fp1 = await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', 'cfg-strong', ctx, (b) => b);
        expect(await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', 'cfg-strong', ctx, (b) => b)).toBe(fp1);
        modelPriority = 2; updatedAt = '2026-11-30T10:05:00.000Z';
        const fp2 = await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', 'cfg-strong', ctx, (b) => b);
        expect(fp2).not.toBe(fp1);
        effortLevel = 80;
        expect(await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', 'cfg-strong', ctx, (b) => b)).not.toBe(fp2);
    });

    it('Finding 137: ResolveLiveExtractionPromptFingerprint caches active MJ: AI Models / Vendors and fingerprint once per run (same AbortSignal) and refreshes on a new run', async () => {
        let modelPowerRank = 10;
        const counts = new Map<string, number>();
        const user = new UserInfo(undefined, { ID: 'u-run-cache', Name: 'RunCache', Email: 'rc@test.mj' });
        const provider = {
            Entities: [],
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                counts.set(params.EntityName, (counts.get(params.EntityName) ?? 0) + 1);
                if (params.EntityName === 'MJ: AI Prompts') {
                    const isCustom = (params.ExtraFilter ?? '').includes('Custom Prompt');
                    return ok([{ ID: isCustom ? 'p-custom' : 'p-main', Name: isCustom ? 'Custom Prompt' : 'Graph Concept Extraction', TemplateID: 't-1', SelectionStrategy: 'Default', AIModelTypeID: 'type-llm', Status: 'Active', __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                }
                if (params.EntityName === 'MJ: Template Contents') return ok([{ ID: 'tc-1', TemplateText: 'Extract.', Priority: 1, IsActive: true, __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                if (params.EntityName === 'MJ: AI Prompt Models') return ok([]);
                if (params.EntityName === 'MJ: AI Models') return ok([{ ID: 'm-1', AIModelTypeID: 'type-llm', DriverClass: 'StubDriver', IsActive: true, PowerRank: modelPowerRank, __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                if (params.EntityName === 'MJ: AI Model Vendors') return ok([{ ID: 'mv-1', ModelID: 'm-1', VendorID: 'v-1', TypeID: 't-inf', DriverClass: 'StubDriver', Priority: 1, Status: 'Active', __mj_UpdatedAt: '2026-11-30T09:00:00.000Z' }]);
                return ok([]);
            },
        } as unknown as IMetadataProvider;

        const run1Signal = new AbortController().signal;
        const run1Ctx = { ContextUser: user, Provider: provider, Signal: run1Signal, Configuration: {} } as unknown as StageContext;
        const fp1 = await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', null, run1Ctx, (b) => b);
        const fp2 = await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', null, run1Ctx, (b) => b);
        const fp3 = await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', null, run1Ctx, (b) => b);
        const fpCustom = await ResolveLiveExtractionPromptFingerprint('base', 'Custom Prompt', null, run1Ctx, (b) => b);
        expect(fp2).toBe(fp1);
        expect(fp3).toBe(fp1);
        expect(fpCustom).not.toBe(fp1);
        expect(counts.get('MJ: AI Models')).toBe(1);
        expect(counts.get('MJ: AI Model Vendors')).toBe(1);
        expect(counts.get('MJ: AI Prompts')).toBe(2);

        modelPowerRank = 99;
        // Same run still serves cached fingerprint with zero extra queries
        expect(await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', null, run1Ctx, (b) => b)).toBe(fp1);
        expect(counts.get('MJ: AI Models')).toBe(1);

        // New run (new AbortSignal) refreshes cleanly and reflects the updated model row
        const run2Ctx = { ContextUser: user, Provider: provider, Signal: new AbortController().signal, Configuration: {} } as unknown as StageContext;
        const fpRun2 = await ResolveLiveExtractionPromptFingerprint('base', 'Graph Concept Extraction', null, run2Ctx, (b) => b);
        expect(fpRun2).not.toBe(fp1);
        expect(counts.get('MJ: AI Models')).toBe(2);
        expect(counts.get('MJ: AI Model Vendors')).toBe(2);
    });

    it('Finding 139: ResolveMediaLoaderLimitsDetailed lets admin canon.media.* LOWER driver caps while driver caps still clamp higher admin settings', () => {
        const MB = 1024 * 1024;
        const lowered = ResolveMediaLoaderLimitsDetailed(
            { MaxFileSize: 20 * MB, MaxFilesPerRequest: 10 },
            undefined,
            { MaxBytesPerBlock: 5 * MB, MaxBlocksPerSection: 2, MaxTotalBytesPerCall: 8 * MB },
        );
        expect(lowered.Limits).toEqual({ MaxBytesPerBlock: 5 * MB, MaxBlocksPerSection: 2, MaxTotalBytesPerCall: 8 * MB });
        expect(lowered.UsedFallbackDefaults).toBe(false);

        const clamped = ResolveMediaLoaderLimitsDetailed(
            { MaxFileSize: 20 * MB, MaxFilesPerRequest: 10 },
            undefined,
            { MaxBytesPerBlock: 50 * MB, MaxBlocksPerSection: 25, MaxTotalBytesPerCall: 50 * MB },
        );
        expect(clamped.Limits).toEqual({ MaxBytesPerBlock: 20 * MB, MaxBlocksPerSection: 10, MaxTotalBytesPerCall: 20 * MB });
        expect(clamped.UsedFallbackDefaults).toBe(false);

        const fallback = ResolveMediaLoaderLimitsDetailed(null, undefined, null);
        expect(fallback.UsedFallbackDefaults).toBe(true);
        expect(fallback.FallbackFields).toEqual(['MaxBytesPerBlock', 'MaxBlocksPerSection', 'MaxTotalBytesPerCall']);
    });

    it('Finding 139: fallback media-limit notice logs ONCE per run (same AbortSignal) and again on a new run in both GraphStageSectionLoader and ManagedPromptConceptSynthesizer', async () => {
        const imgBlock = BuildMediaBlockFromBytes(Uint8Array.from([1, 2, 3, 4]), 'image/png', { FileName: 'a.png' });
        const makeMediaRec = (id: string) => {
            const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://test.mj/${id}`, id));
            rec.Propose('Title', id); rec.Propose('Modality', 'image');
            const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `https://test.mj/${id}#0`, `${id}-c0`));
            chunk.Propose('Text', ''); chunk.Propose('Modality', 'image');
            chunk.SetExtension('Pipeline', 'columns', { Sequence: 0 }); chunk.SetExtension('Pipeline', 'mediaBlocks', [imgBlock]);
            rec.AddChild(chunk);
            return rec;
        };
        const aiLoadedSpy = vi.spyOn(AIEngine.Instance, 'Loaded', 'get').mockReturnValue(false);
        const appLoadedSpy = vi.spyOn(ApplicationSettingEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const appGetSpy = vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockReturnValue(undefined);
        const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            const warnSpy = vi.fn();
            const run1Signal = new AbortController().signal;
            const makeLoaderCtx = (signal: AbortSignal): StageContext => ({
                ...makeContext(new StatefulFindingsStore()),
                Signal: signal,
                Log: { Info: () => {}, Warning: warnSpy, Error: () => {} },
            });
            await LoadChunksForGraphRecord(makeMediaRec('fb-1a'), 'src-1', [], { Name: null, ID: null }, null, makeLoaderCtx(run1Signal));
            await LoadChunksForGraphRecord(makeMediaRec('fb-1b'), 'src-1', [], { Name: null, ID: null }, null, makeLoaderCtx(run1Signal));
            expect(warnSpy).toHaveBeenCalledTimes(1);

            await LoadChunksForGraphRecord(makeMediaRec('fb-2a'), 'src-1', [], { Name: null, ID: null }, null, makeLoaderCtx(new AbortController().signal));
            expect(warnSpy).toHaveBeenCalledTimes(2);

            // Also verify ManagedPromptConceptSynthesizer logs driver fallback once per run (not once per process or section)
            aiLoadedSpy.mockReturnValue(true);
            const prompt = { ID: 'p-fb-139', Name: 'Graph Concept Extraction', Status: 'Active', TemplateID: null, SelectionStrategy: 'Specific' };
            vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
            vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([prompt as never]);
            vi.spyOn(AIEngine.Instance, 'ModelTypes', 'get').mockReturnValue([]);
            vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([{ ID: 'm-fb', Name: 'FallbackModel', DriverClass: 'FallbackLimitsDriver139', ModelVendors: [] } as never]);
            vi.spyOn(AIEngine.Instance, 'Vendors', 'get').mockReturnValue([]);
            vi.spyOn(AIEngine.Instance, 'Configurations', 'get').mockReturnValue([]);
            vi.spyOn(AIEngine.Instance, 'PromptModelsByPromptID', 'get').mockReturnValue(new Map([['p-fb-139', [{ ID: 'pm-fb', PromptID: 'p-fb-139', ModelID: 'm-fb', Status: 'Active', Priority: 1, ConfigurationID: null, VendorID: null } as never]]]));
            vi.spyOn(AIPromptRunner, 'InspectDriverFileCapabilities').mockReturnValue({ DriverResolved: true, SupportsFiles: true, SupportedMimeTypes: ['image/png'], MaxFileSize: 0, MaxFilesPerRequest: 0, HasFileAPI: false });

            class ExposedSynth extends ManagedPromptConceptSynthesizer {
                public EvalSupport(req: Parameters<ManagedPromptConceptSynthesizer['ExtractSection']>[0]) {
                    return this.EvaluateMultimodalModelSupport(AIEngine.Instance, prompt as never, req);
                }
            }
            const synth = new ExposedSynth();
            const mkReq = (signal: AbortSignal, secId: string) => ({
                GraphID: GRAPH_ID,
                OverlayConfig: FinalizeGraphOverlayConfig({ Enabled: true, GraphID: GRAPH_ID, GroundingMode: 'none' }, { GraphType: null, AuthorityTiers: [] }),
                Section: { SectionID: secId, ContentItemID: 'item-fb', ContentSourceID: 'src-fb', Text: '', Hints: { Title: 'T', HeadingPath: null, Tags: [], URL: null, FileType: 'png', AuthorityTier: null }, ContentHash: 'h', Sequence: 0, Modality: 'image' as const, MediaBlocks: [imgBlock] },
                ExistingConcepts: [], ConceptTypes: [], GroundingTargets: [], EdgeTypeRules: KNOWN_GRAPH_EDGE_TYPES, AuthorityTiers: [],
                ContextUser: new UserInfo(), Provider: {} as IMetadataProvider, Signal: signal, ReportProgress: () => {},
            });
            const countSynthLogs = () => consoleSpy.mock.calls.filter((args) => args.some((a) => typeof a === 'string' && a.includes('FallbackLimitsDriver139'))).length;
            const synthRun1 = new AbortController().signal;
            synth.EvalSupport(mkReq(synthRun1, 'sec-a'));
            synth.EvalSupport(mkReq(synthRun1, 'sec-b'));
            expect(countSynthLogs()).toBe(1);
            synth.EvalSupport(mkReq(new AbortController().signal, 'sec-c'));
            expect(countSynthLogs()).toBe(2);
        } finally {
            aiLoadedSpy.mockRestore(); appLoadedSpy.mockRestore(); appGetSpy.mockRestore(); consoleSpy.mockRestore();
            vi.restoreAllMocks();
        }
    });

    it('Finding 139 & 147: permanently skips MediaSkippedOverLimit sections with GraphSkipped:* and State=Skipped (0 model calls, 0 retries)', async () => {
        const store = new StatefulFindingsStore();
        Object.assign(store, {
            LoadItemChunks: async () => [{ ChunkID: 'chunk-oversize-1', ContentItemID: 'item-oversize', ContentSourceID: 'source-findings', ContentItemTitle: 'Huge Video', Text: '', Sequence: 0, Tags: [], Modality: 'video' as const, MediaSkippedOverLimit: true, SkipReason: 'File size 50 MiB exceeds limit 20 MiB', MediaSizeBytes: 52428800, MediaContentTag: 'tag-huge-v1', MediaLoadError: 'File size 50 MiB exceeds limit 20 MiB' }],
        });
        const extractor = extractorReturning(() => ({ Concepts: [concept('Never Called')], Edges: [], ModelResolved: true, CostUSD: 0.01 }));
        const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://test.mj/item-oversize', 'item-oversize'));
        rec.Propose('Title', 'Huge Video'); rec.SetExtension('Pipeline', 'contentSourceID', 'source-findings');
        expect((await new GraphStage().Run(rec, makeContext(store, { ModelExtractor: extractor }))).Status).toBe('Skipped');
        expect(extractor.Requests).toHaveLength(0);
        expect(store.ItemAttributes.get('item-oversize')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Skipped');
        expect(store.ItemAttributes.get('item-oversize')?.get(BuildSkippedSectionAttributeName(NormalizeSkippedSectionKey('chunk-oversize-1')))).toMatch(/^[0-9a-f]{64}$/);
    });

    it('Finding 147: refuses extraction when user lacks write permission on the single target graph', async () => {
        const store = new StatefulFindingsStore();
        store.DenyWriteForGraphs.add(GRAPH_ID);
        const extractor = extractorReturning(() => ({ Concepts: [concept('Blocked Concept')], Edges: [], ModelResolved: true, CostUSD: 0.001 }));
        expect((await new GraphStage().Run(makeRecord('item-denied', ['Sensitive text.']), makeContext(store, { ModelExtractor: extractor }))).Status).toBe('Failed');
        expect(extractor.Requests).toHaveLength(0);
        expect(store.SavedConcepts).toHaveLength(0);
        expect(store.ItemAttributes.get('item-denied')?.get(GRAPH_STATE_ATTRIBUTE)).toBe('Fatal');
    });
});

describe('Finding 120: endpoint load failure throws & lookup catalogs/graph permissions are cached across items', () => {
    it('throws when MJ: Graph Edge Type Endpoints fails even if MJ: Graph Edge Types succeeds', async () => {
        const user = new UserInfo(undefined, { ID: 'u-120', Name: 'Test', Email: 't@test.mj' });
        const provider = {
            Entities: [],
            RunViews: async (params: RunViewParams[]): Promise<RunViewResult[]> =>
                params.map((p) =>
                    p.EntityName === 'MJ: Graph Edge Types'
                        ? ok([{ ID: 'et-1', Name: 'Measures', GraphID: null, IsDirected: true }])
                        : { ...ok([]), Success: false, ErrorMessage: 'endpoints query failed' },
                ),
        } as unknown as IMetadataProvider;

        const store = new EntityGraphOverlayStore();
        await expect(store.LoadEdgeTypeRules(GRAPH_ID, user, provider)).rejects.toThrow('endpoints query failed');
    });

    it('caches ConceptTypes, AuthorityTiers, GraphType, EdgeTypeRules, and GraphPermissions across multiple items in one store', async () => {
        const user = new UserInfo(undefined, { ID: 'u-cache', Name: 'Cache', Email: 'c@test.mj' });
        const counts = new Map<string, number>();
        const count = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
        const entities = [
            { ID: 'ent-items', Name: 'MJ: Content Items', Permissions: [{ RoleID: 'role-reader', CanRead: true, IsDeny: false }] },
            { ID: 'ent-concepts', Name: 'MJ: Graph Concepts', Permissions: [] },
            { ID: 'ent-chunks', Name: 'MJ: Content Item Chunks', Permissions: [] },
        ];
        const provider = {
            Entities: entities,
            EntityByName: (name: string) => entities.find((e) => e.Name === name),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                count(params.EntityName);
                switch (params.EntityName) {
                    case 'MJ: Graph Concept Types':
                        return ok([{ ID: 'ct-1', Name: 'Policy', Description: null, Rank: 10, IconClass: null }]);
                    case 'MJ: Graph Authority Tiers':
                        return ok([{ ID: 'at-1', Name: 'Bylaws', Description: null, Rank: 100, IconClass: null }]);
                    case 'MJ: Graphs':
                        return ok([{ ID: GRAPH_ID, GraphTypeID: 'gt-1' }]);
                    case 'MJ: Graph Types':
                        return ok([{ ID: 'gt-1', Name: 'Canon', IsCanon: true, Rank: 10, DefaultAuthorityTierID: 'at-1', DefaultConceptTaxonomyMode: 'Propose Only', DefaultGroundingMode: 'None' }]);
                    case 'MJ: Graph Permissions':
                        return ok([{ UserID: null, RoleID: 'role-reader', PermissionLevel: 'Read' }]);
                    case 'MJ: Graph Concepts':
                        return ok([{ ID: 'c-1', GraphID: GRAPH_ID, Status: 'Approved', Origin: 'Declared', Description: 'D', Specification: null }]);
                    case 'MJ: Content Items':
                        return ok([{ ID: 'item-1', ContentSourceID: 'src-1', EntityRecordDocumentID: null }]);
                    default:
                        return ok([]);
                }
            },
            RunViews: async (params: RunViewParams[]): Promise<RunViewResult[]> =>
                params.map((p) => {
                    count(p.EntityName);
                    return p.EntityName === 'MJ: Graph Edge Types'
                        ? ok([{ ID: 'et-1', Name: 'SourcedFrom', GraphID: null, IsDirected: true }])
                        : ok([]);
                }),
        } as unknown as IMetadataProvider;

        const store = new EntityGraphOverlayStore();
        // Simulate 2 items in the same run
        for (const itemID of ['item-1', 'item-2']) {
            await store.LoadConceptTypes(user, provider);
            await store.LoadAuthorityTiers(user, provider);
            await store.LoadGraphType(GRAPH_ID, user, provider);
            await store.LoadEdgeTypeRules(GRAPH_ID, user, provider);
            await store.IsGraphReadableByEveryContentReader(GRAPH_ID, user, provider);
            if (itemID === 'item-1') {
                await store.FilterConceptsReadableByItemReaders(GRAPH_ID, true, 'item-1', [seed('c-1', 'Policy A')], user, provider);
            }
        }

        expect(counts.get('MJ: Graph Concept Types')).toBe(1);
        expect(counts.get('MJ: Graph Authority Tiers')).toBe(1);
        expect(counts.get('MJ: Graphs')).toBe(1);
        expect(counts.get('MJ: Graph Types')).toBe(1);
        expect(counts.get('MJ: Graph Edge Types')).toBe(1);
        expect(counts.get('MJ: Graph Edge Type Endpoints')).toBe(1);
        expect(counts.get('MJ: Graph Permissions')).toBe(1);
    });

    it('Finding 200: LoadGraphItemState and IncrementGraphItemRetry parse malformed RetryCount ("3abc", "3.5", unsafe int) identically as 0 and log once per (itemID, raw) via LogStatus', async () => {
        const user = new UserInfo(null, { ID: 'u-f200', Name: 'Test', Email: 't@example.com' });
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            const unsafeInt = '999999999999999999999999';
            for (const [idx, badVal] of ['3abc', '3.5', unsafeInt].entries()) {
                const itemID = `item-f200-${idx}`;
                const rows: Array<{ ID: string; ContentItemID: string; Name: string; Value: string }> = [
                    { ID: `attr-${idx}`, ContentItemID: itemID, Name: GRAPH_RETRY_COUNT_ATTRIBUTE, Value: badVal },
                ];
                const makeObj = (row?: { ID: string; ContentItemID: string; Name: string; Value: string }) => {
                    const rec = row ?? { ID: `attr-new-${rows.length + 1}`, ContentItemID: itemID, Name: '', Value: '' };
                    return {
                        get ID() { return rec.ID; },
                        get ContentItemID() { return rec.ContentItemID; }, set ContentItemID(v: string) { rec.ContentItemID = v; },
                        get Name() { return rec.Name; }, set Name(v: string) { rec.Name = v; },
                        get Value() { return rec.Value; }, set Value(v: string) { rec.Value = v; },
                        NewRecord: () => true,
                        Save: async () => {
                            if (!rows.includes(rec)) rows.push(rec);
                            return true;
                        },
                        Delete: async () => true,
                    };
                };
                const provider = {
                    RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                        const nameMatch = /Name\s*=\s*'([^']+)'/.exec(params.ExtraFilter ?? '');
                        const matched = rows.filter((r) => (nameMatch ? r.Name === nameMatch[1] : true));
                        return ok(params.ResultType === 'entity_object' ? matched.map((r) => makeObj(r)) : matched.map((r) => ({ ...r })));
                    },
                    GetEntityObject: async () => makeObj(),
                } as unknown as IMetadataProvider;

                expect(ParseStoredGraphRetryCount(badVal, itemID)).toBe(0);
                const state = await LoadGraphItemState(itemID, provider, user);
                expect(state.RetryCount).toBe(0);
                const inc = await IncrementGraphItemRetry(itemID, 5, 'transient', provider, user);
                expect(inc.TransitionedToFatal).toBe(false);
                expect(rows.find((r) => r.Name === GRAPH_RETRY_COUNT_ATTRIBUTE)?.Value).toBe('1');
            }
            const retryLogs = logSpy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('GraphStageItemState found malformed RetryCount'));
            expect(retryLogs).toHaveLength(3);
            expect(retryLogs[0]).toContain('3abc');
            expect(retryLogs[1]).toContain('3.5');
            expect(retryLogs[2]).toContain(unsafeInt);
            expect(retryLogs[2]).toContain('safe integer range');
        } finally {
            logSpy.mockRestore();
        }
    });
});
