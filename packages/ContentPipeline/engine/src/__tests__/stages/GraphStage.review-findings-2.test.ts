/**
 * GraphStage findings 104 to 110, 114 and 115 (second canon wave 1b review of slice 1b.1).
 *
 * Each test drives `GraphStage` (or the reader it relies on) through an in-memory store or a mocked
 * provider and a stub extractor; no database. The database versions are IT201's W1B_4, W1B_6, W1B_7,
 * W1B_9 and W1B_10.
 */
import { describe, expect, it } from 'vitest';
import { UserInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import type { StageContext } from '@memberjunction/content-pipeline-base';
import { GraphStage } from '../../stages/GraphStage.js';
import { CreateGraphExtractionCostTracker } from '../../stages/GraphExtractionCostTracker.js';
import { ConceptReadabilityReadError, LoadConceptsReadableByItemReaders } from '../../stages/EntityConceptReadabilityReader.js';
import {
    FilterGroundingTargetsReadableByEveryContentReader,
    GroundingTargetReadError,
    type GroundingCandidateRef,
} from '../../stages/EntityGroundingTargetReader.js';
import { concept, extractorReturning, FindingsStore, GRAPH_ID, makeContext, makeRecord, ok, seed, summaryOf } from './graph-stage-test-helpers.js';

const SOURCE_KEY = 'source-findings';

describe('finding 104: a parent name binds only to a concept offered for the section or returned in the same answer', () => {
    it('drops a parent the readers cannot see, and binds offered and same-answer parents by ID', async () => {
        const store = new FindingsStore();
        store.ExistingConcepts = [seed('visible', 'Grace Period'), seed('hidden', 'Secret Merger Plan')];
        store.ReadableIDs = new Set(['visible']);
        const extractor = extractorReturning(() => ({
            Concepts: [
                concept('Child Of Hidden', { ParentConceptName: 'Secret Merger Plan' }),
                concept('Child Of Visible', { ParentConceptName: 'Grace Period' }),
                concept('Child Of New', { ParentConceptName: 'New Parent' }),
                concept('New Parent'),
            ],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));
        const rec = makeRecord('item-104', ['Grace Period and Secret Merger Plan, with New Parent.']);
        await new GraphStage().Run(rec, makeContext(store, { ModelExtractor: extractor }));
        const byName = new Map(store.SavedConcepts.map((c) => [c.Concept.Name, c]));
        expect(byName.get('Child Of Hidden')?.ParentID).toBeNull();
        expect(byName.get('Child Of Hidden')?.Concept.ParentConceptName).toBeNull();
        expect(byName.get('Child Of Visible')?.ParentID).toBe('visible');
        expect(byName.get('Child Of New')?.ParentID).toBe(byName.get('New Parent')?.ID);
        // The parent was written first, so its ID was known when the child was written.
        expect(store.SavedConcepts.findIndex((c) => c.Concept.Name === 'New Parent')).toBeLessThan(store.SavedConcepts.findIndex((c) => c.Concept.Name === 'Child Of New'));
    });
    // The store side (no lookup by name of a concept the readers cannot see) is in EntityGraphOverlayStore.test.ts.
});

describe('finding 105: grounding targets are capped', () => {
    it('caps offered grounding targets and logs the ones the cap left out', async () => {
        const store = new FindingsStore();
        store.GroundingTargets = [
            { EntityName: 'MJ: Queries', RecordID: 'q-dues', Name: 'Dues Revenue Query' },
            { EntityName: 'MJ: Queries', RecordID: 'q-renewals', Name: 'Renewal Count Query' },
        ];
        const infos: string[] = [];
        const extractor = extractorReturning(() => ({ Concepts: [concept('Dues')], Edges: [], ModelResolved: true, CostUSD: 0.001 }));
        const ctx = (cap?: number): StageContext =>
            makeContext(
                store,
                { ModelExtractor: extractor, GraphOverlay: { GroundingMode: 'schema-and-queries' }, ...(cap === undefined ? {} : { MaxPromptGroundingTargets: cap }) },
                { Log: { Info: (m: string) => infos.push(m), Warning: () => {}, Error: () => {} } },
            );
        await new GraphStage().Run(makeRecord('item-105', ['The Dues Revenue Query and the Renewal Count Query report this.']), ctx());
        expect(extractor.Requests[0].GroundingTargets.map((t) => t.RecordID).sort()).toEqual(['q-dues', 'q-renewals']);
        await new GraphStage().Run(makeRecord('item-105b', ['The Dues Revenue Query and the Renewal Count Query report this again.']), ctx(1));
        expect(extractor.Requests[1].GroundingTargets).toHaveLength(1);
        expect(infos.some((m) => m.includes('grounding target') && m.includes('cap of 1'))).toBe(true);
    });

    it('logs relevant existing concepts the candidate cap leaves out (finding 83)', async () => {
        const store = new FindingsStore();
        store.ExistingConcepts = [seed('a', 'Alpha Rule'), seed('b', 'Beta Rule'), seed('c', 'Gamma Rule')];
        const infos: string[] = [];
        const extractor = extractorReturning(() => ({ Concepts: [concept('Alpha Rule')], Edges: [], ModelResolved: true, CostUSD: 0.001 }));
        await new GraphStage().Run(
            makeRecord('item-83c', ['Alpha Rule, Beta Rule and Gamma Rule.']),
            makeContext(store, { ModelExtractor: extractor, MaxPromptConceptCandidates: 1 }, { Log: { Info: (m: string) => infos.push(m), Warning: () => {}, Error: () => {} } }),
        );
        expect(extractor.Requests[0].ExistingConcepts).toHaveLength(1);
        expect(infos.some((m) => m.includes('more matching concept') && m.includes('cap of 1'))).toBe(true);
    });
});

describe('finding 105: the grounding catalog holds only what every content reader may see', () => {
    const readerRole = 'role-readers';
    const otherRole = 'role-other';
    function provider(rows: Record<string, unknown[]>, failing: string | null = null): IMetadataProvider {
        const canRead = (roleIDs: string[]) => roleIDs.map((RoleID) => ({ RoleID, CanRead: true, IsDeny: false }));
        const entities = [
            { ID: 'ent-items', Name: 'MJ: Content Items', Description: null, BaseTable: 'ContentItem', BaseView: 'vwContentItems', Permissions: canRead([readerRole]) },
            { ID: 'ent-queries', Name: 'MJ: Queries', Description: null, BaseTable: 'Query', BaseView: 'vwQueries', Permissions: canRead([readerRole]) },
            { ID: 'ent-actions', Name: 'MJ: Actions', Description: null, BaseTable: 'Action', BaseView: 'vwActions', Permissions: canRead([readerRole]) },
            { ID: 'ent-abv', Name: 'MJ: Entity Alternate Base Views', Description: null, BaseTable: 'EntityAlternateBaseView', BaseView: 'vwEABV', Permissions: [] },
        ];
        return {
            Entities: entities,
            EntityByName: (name: string) => entities.find((e) => e.Name === name),
            RunView: async (params: RunViewParams): Promise<RunViewResult> =>
                params.EntityName === failing ? { ...ok([]), Success: false, ErrorMessage: 'db down' } : (ok(rows[params.EntityName] ?? []) as RunViewResult),
        } as Pick<IMetadataProvider, 'Entities' | 'EntityByName'> as IMetadataProvider;
    }
    const user = new UserInfo(undefined, { ID: 'user-1', Name: 'Test', Email: 'test@example.com' });

    it('keeps open queries and those every reader role may run, drops restricted ones, authorized actions and unreadable catalogs', async () => {
        const rows = {
            'MJ: Queries': [
                { ID: 'q-open', Name: 'Open Query', Description: null },
                { ID: 'q-readers', Name: 'Readers Query', Description: null },
                { ID: 'q-other', Name: 'Other Role Query', Description: 'secret description' },
            ],
            'MJ: Query Permissions': [
                { QueryID: 'q-readers', RoleID: readerRole },
                { QueryID: 'q-other', RoleID: otherRole },
            ],
            'MJ: Actions': [
                { ID: 'a-open', Name: 'Open Action', Description: null },
                { ID: 'a-auth', Name: 'Authorized Action', Description: null },
            ],
            'MJ: Action Authorizations': [{ ActionID: 'a-auth' }],
            'MJ: Entity Alternate Base Views': [{ ID: 'abv-1', Name: 'Hidden View', Description: null, ViewName: 'vwHidden' }],
        };
        const candidates: GroundingCandidateRef[] = [
            { EntityName: 'MJ: Entities', RecordID: 'ent-items' },
            { EntityName: 'MJ: Entities', RecordID: 'ent-queries' },
            { EntityName: 'MJ: Entities', RecordID: 'ent-actions' },
            { EntityName: 'MJ: Entities', RecordID: 'ent-abv' },
            { EntityName: 'MJ: Queries', RecordID: 'q-open' },
            { EntityName: 'MJ: Queries', RecordID: 'q-readers' },
            { EntityName: 'MJ: Queries', RecordID: 'q-other' },
            { EntityName: 'MJ: Actions', RecordID: 'a-open' },
            { EntityName: 'MJ: Actions', RecordID: 'a-auth' },
            { EntityName: 'MJ: Entity Alternate Base Views', RecordID: 'abv-1' },
        ];
        const targets = await FilterGroundingTargetsReadableByEveryContentReader(candidates, 'full-canon', user, provider(rows));
        const names = targets.filter((t) => t.EntityName !== 'MJ: Entities').map((t) => t.Name).sort();
        expect(names).toEqual(['Open Action', 'Open Query', 'Readers Query']);
        expect(targets.filter((t) => t.EntityName === 'MJ: Entities')).toHaveLength(4);
    });

    it('throws on a failed read instead of returning fewer targets', async () => {
        const candidates: GroundingCandidateRef[] = [{ EntityName: 'MJ: Queries', RecordID: 'q-open' }];
        await expect(
            FilterGroundingTargetsReadableByEveryContentReader(candidates, 'schema-and-queries', user, provider({}, 'MJ: Query Permissions')),
        ).rejects.toBeInstanceOf(GroundingTargetReadError);
    });

    it('retries the item, with no model call, when the grounding catalog cannot be read', async () => {
        const store = new FindingsStore();
        Object.assign(store, { LoadGroundingTargets: async () => { throw new GroundingTargetReadError('queries unreadable'); } });
        const extractor = extractorReturning(() => ({ Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0.001 }));
        const outcome = await new GraphStage().Run(makeRecord('item-105c', ['x']), makeContext(store, { ModelExtractor: extractor, GraphOverlay: { GroundingMode: 'schema-and-queries' } }));
        expect(outcome.Status).toBe('Retry');
        expect(outcome.Message).toContain('queries unreadable');
        expect(extractor.Requests).toHaveLength(0);
    });
});

describe('finding 106: a resolved call with no cost is an unknown cost', () => {
    it('marks the cost unknown and stops, as for a null cost', async () => {
        const store = new FindingsStore();
        const tracker = CreateGraphExtractionCostTracker();
        const extractor = extractorReturning((req) => ({ Concepts: [concept(`C ${req.Section.SectionID}`)], Edges: [], ModelResolved: true }));
        const rec = makeRecord('item-106', ['one', 'two', 'three']);
        const outcome = await new GraphStage().Run(rec, makeContext(store, { ModelExtractor: extractor, GraphCostTracker: tracker }));
        expect(extractor.Requests).toHaveLength(1);
        expect(summaryOf(rec).CostUnknown).toBe(true);
        expect(tracker.IsCostUnknown?.(SOURCE_KEY)).toBe(true);
        expect(outcome.Message ?? '').toContain('could not be enforced');
    });
});

describe('finding 109: a failed read fails the section or item with the true reason and saves no hash', () => {
    const extractorOK = () => extractorReturning(() => ({ Concepts: [concept('Grace Period')], Edges: [], ModelResolved: true, CostUSD: 0.001 }));

    it('retries the item with no model call when the existing concepts cannot be read', async () => {
        const store = new FindingsStore();
        store.Fail.Concepts = 'concepts read failed';
        const extractor = extractorOK();
        const outcome = await new GraphStage().Run(makeRecord('item-109a', ['Grace Period.']), makeContext(store, { ModelExtractor: extractor }));
        expect(outcome.Status).toBe('Retry');
        expect(outcome.Message).toContain('concepts read failed');
        expect(extractor.Requests).toHaveLength(0);
        expect(store.SavedConcepts).toHaveLength(0);
    });

    it('retries the item with no model call when the saved section hashes cannot be read', async () => {
        const store = new FindingsStore();
        store.Fail.Hashes = 'hash read failed';
        const extractor = extractorOK();
        const outcome = await new GraphStage().Run(makeRecord('item-109b', ['Grace Period.']), makeContext(store, { ModelExtractor: extractor }));
        expect(outcome.Status).toBe('Retry');
        expect(outcome.Message).toContain('hash read failed');
        expect(extractor.Requests).toHaveLength(0);
    });

    it('fails the section, logs the reason and saves no hash when the readability read fails', async () => {
        const store = new FindingsStore();
        store.ExistingConcepts = [seed('grace', 'Grace Period')];
        store.Fail.Readability = 'readability read failed';
        const warnings: string[] = [];
        const extractor = extractorOK();
        const rec = makeRecord('item-109c', ['Grace Period.']);
        const outcome = await new GraphStage().Run(rec, makeContext(store, { ModelExtractor: extractor }, { Log: { Info: () => {}, Warning: (m: string) => warnings.push(m), Error: () => {} } }));
        expect(outcome.Status).toBe('Retry');
        expect(summaryOf(rec).FailedSections[0].Reasons.join(' ')).toContain('readability read failed');
        expect(warnings.join('\n')).toContain('readability read failed');
        expect(store.Hashes.get(`item-109c::${GRAPH_ID}`)).toBeUndefined();
        expect(store.SavedConcepts).toHaveLength(0);
    });

    describe('LoadConceptsReadableByItemReaders reads in pages and throws on a failed read', () => {
        const ids = { Concepts: 'ent-concepts', Chunks: 'ent-chunks', Items: 'ent-items' };
        const entities = [
            { ID: ids.Concepts, Name: 'MJ: Graph Concepts', Permissions: [] },
            { ID: ids.Chunks, Name: 'MJ: Content Item Chunks', Permissions: [] },
            { ID: ids.Items, Name: 'MJ: Content Items', Permissions: [{ RoleID: 'role-readers', CanRead: true, IsDeny: false }] },
        ];
        const user = new UserInfo(undefined, { ID: 'user-1', Name: 'Test', Email: 'test@example.com' });
        const edgeCount = 5001; // past the old fixed limit of 5000 rows
        const sourcedFrom = Array.from({ length: edgeCount }, (_, i) => ({ SourceRecordID: 'c-member', TargetEntityID: ids.Chunks, TargetRecordID: `chunk-${i}` }));
        function provider(failing: string | null, reads: RunViewParams[]): IMetadataProvider {
            const rowsFor = (p: RunViewParams): unknown[] => {
                switch (p.EntityName) {
                    case 'MJ: Graph Concepts':
                        return [{ ID: 'c-member', GraphID: GRAPH_ID, Status: 'Proposed', Origin: 'Inferred', Description: 'Member text', Specification: null }];
                    case 'MJ: Graph Edges':
                        return sourcedFrom;
                    case 'MJ: Content Item Chunks':
                        return sourcedFrom.map((e) => ({ ID: e.TargetRecordID, ContentItemID: 'item-x' }));
                    case 'MJ: Content Items':
                        return [{ ID: 'item-x', ContentSourceID: 'src', EntityRecordDocumentID: null }];
                    default:
                        return [];
                }
            };
            return {
                Entities: entities,
                EntityByName: (name: string) => entities.find((e) => e.Name === name),
                RunView: async (p: RunViewParams): Promise<RunViewResult> => {
                    reads.push(p);
                    if (p.EntityName === failing) {
                        return { ...ok([]), Success: false, ErrorMessage: 'db down' };
                    }
                    const all = rowsFor(p);
                    const start = p.StartRow ?? 0;
                    return ok(all.slice(start, p.MaxRows ? start + p.MaxRows : undefined)) as RunViewResult;
                },
            } as Pick<IMetadataProvider, 'Entities' | 'EntityByName'> as IMetadataProvider;
        }

        it('judges a concept on all of its sources, however many there are', async () => {
            const reads: RunViewParams[] = [];
            const readable = await LoadConceptsReadableByItemReaders(GRAPH_ID, false, 'item-x', [seed('c-member', 'Member')], user, provider(null, reads));
            expect(readable.map((c) => c.ConceptID)).toEqual(['c-member']);
            expect(reads.filter((r) => r.EntityName === 'MJ: Graph Edges').length).toBeGreaterThan(1); // more than one page
        });

        it('throws instead of offering nothing when a read fails', async () => {
            await expect(LoadConceptsReadableByItemReaders(GRAPH_ID, false, 'item-x', [seed('c-member', 'Member')], user, provider('MJ: Content Items', []))).rejects.toBeInstanceOf(ConceptReadabilityReadError);
        });

        it('reads the graph permissions once per item, through the memo (finding 114)', async () => {
            const reads: RunViewParams[] = [];
            const memo = {};
            const authored = [seed('c-member', 'Member')];
            const p = provider(null, reads);
            Object.assign(p, {
                RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                    reads.push(params);
                    if (params.EntityName === 'MJ: Graph Concepts') {
                        return ok([{ ID: 'c-member', GraphID: GRAPH_ID, Status: 'Draft', Origin: 'Declared', Description: 'x', Specification: null }]) as RunViewResult;
                    }
                    return ok(params.EntityName === 'MJ: Content Items' ? [{ ID: 'item-x', ContentSourceID: 'src', EntityRecordDocumentID: null }] : []) as RunViewResult;
                },
            });
            await LoadConceptsReadableByItemReaders(GRAPH_ID, false, 'item-x', authored, user, p, memo);
            await LoadConceptsReadableByItemReaders(GRAPH_ID, false, 'item-x', authored, user, p, memo);
            expect(reads.filter((r) => r.EntityName === 'MJ: Graph Permissions')).toHaveLength(1);
        });
    });
});

describe('finding 110: content left behind by a cost-cap stop is extracted on a later run', () => {
    it('reports the stop as Retry, and the next run with fresh spend extracts only the remaining sections', async () => {
        const store = new FindingsStore();
        const extractor = extractorReturning((req) => ({ Concepts: [concept(`Concept ${req.Section.Sequence}`)], Edges: [], ModelResolved: true, CostUSD: 0.04 }));
        const ctx = (): StageContext => makeContext(store, { ModelExtractor: extractor, GraphCostTracker: CreateGraphExtractionCostTracker(), GraphOverlay: { MaxCostPerRunUSD: 0.05 } });
        const run1 = await new GraphStage().Run(makeRecord('item-110', ['one', 'two', 'three']), ctx());
        expect(run1.Status).toBe('Retry');
        expect(run1.Message?.toLowerCase()).toContain('cost cap');
        expect(extractor.Requests).toHaveLength(2);

        const rec2 = makeRecord('item-110', ['one', 'two', 'three']);
        const run2 = await new GraphStage().Run(rec2, ctx());
        expect(run2.Status).toBe('Complete');
        expect(extractor.Requests.map((r) => r.Section.Sequence)).toEqual([0, 1, 2]);
        expect(summaryOf(rec2).CachedSectionCount).toBe(2);
        expect(store.SavedConcepts.map((c) => c.Concept.Name).sort()).toEqual(['Concept 0', 'Concept 1', 'Concept 2']);
    });
});

describe('finding 114: readability is decided once per concept per item', () => {
    it('asks the store about a concept once, however many sections mention it', async () => {
        const store = new FindingsStore();
        store.ExistingConcepts = [seed('grace', 'Grace Period')];
        const extractor = extractorReturning(() => ({ Concepts: [concept('Grace Period')], Edges: [], ModelResolved: true, CostUSD: 0.001 }));
        await new GraphStage().Run(makeRecord('item-114', ['Grace Period one.', 'Grace Period two.', 'Grace Period three.']), makeContext(store, { ModelExtractor: extractor }));
        expect(extractor.Requests.every((r) => r.ExistingConcepts.map((c) => c.ConceptID).join() === 'grace')).toBe(true);
        expect(store.FilterCalls.flat()).toEqual(['grace']);
    });
});

describe('finding 115: smaller items', () => {
    it('says only that a hidden-name concept was not written', async () => {
        const store = new FindingsStore();
        store.ExistingConcepts = [seed('hidden', 'Secret Merger Plan')];
        store.ReadableIDs = new Set();
        const extractor = extractorReturning(() => ({ Concepts: [concept('Secret Merger Plan'), concept('Other')], Edges: [], ModelResolved: true, CostUSD: 0.001 }));
        const rec = makeRecord('item-115a', ['Secret Merger Plan.']);
        await new GraphStage().Run(rec, makeContext(store, { ModelExtractor: extractor }));
        const reason = summaryOf(rec).RejectionReasons.find((r) => r.includes('Secret Merger Plan'));
        expect(reason).toBe("item-115a-c0: concept 'Secret Merger Plan': not written");
    });

    it('writes the run summary when a section throws, and a hash-save error never hides that error', async () => {
        const store = new FindingsStore();
        store.Fail.SaveHashes = 'hash save failed';
        const errors: string[] = [];
        const extractor = extractorReturning((_req, call) => {
            if (call === 1) {
                throw new Error('section two blew up');
            }
            return { Concepts: [concept(`C${call}`)], Edges: [], ModelResolved: true, CostUSD: 0.001 };
        });
        const rec = makeRecord('item-115b', ['one', 'two']);
        await expect(
            new GraphStage().Run(rec, makeContext(store, { ModelExtractor: extractor }, { Log: { Info: () => {}, Warning: () => {}, Error: (m: string) => errors.push(m) } })),
        ).rejects.toThrow('section two blew up');
        expect(summaryOf(rec).ModelCallCount).toBe(1);
        expect(summaryOf(rec).FailedSections.map((f) => f.SectionID)).toEqual(['item-115b-c1']);
        expect(errors.join('\n')).toContain('hash save failed');
    });
});
