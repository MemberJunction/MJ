/**
 * Shared in-memory store, stub extractor and record builders for the GraphStage review-finding tests.
 */
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import {
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphConceptTypeDescriptor,
    IGraphModelExtractor,
    SchemaGroundingTarget,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { GRAPH_STAGE, GraphStageExecutionSummary, IGraphOverlayStore } from '../../stages/GraphStage.js';

export const GRAPH_ID = 'graph-findings';

export class FindingsStore implements IGraphOverlayStore {
    public ExistingConcepts: ExistingGraphConceptSeed[] = [];
    /** IDs FilterConceptsReadableByItemReaders lets through; `null` = all. */
    public ReadableIDs: Set<string> | null = null;
    public FilterCalls: string[][] = [];
    public ConceptTypes: GraphConceptTypeDescriptor[] = [
        { ID: 'ct-policy', Name: 'Policy', Rank: 10 },
        { ID: 'ct-term', Name: 'Term', Rank: 60 },
    ];
    public Hashes = new Map<string, Record<string, string>>();
    public SavedConcepts: Array<{ ID: string; Concept: SynthesizedGraphConcept; ParentID: string | null }> = [];
    public GroundingTargets: SchemaGroundingTarget[] = [];
    /** Set to make the matching read fail. */
    public Fail: { Concepts?: string; Readability?: string; Hashes?: string; SaveHashes?: string } = {};
    public SavedEdges: Array<{ ConceptID: string; Edge: SynthesizedGraphEdge }> = [];
    private seq = 0;

    public async LoadExistingConcepts(): Promise<ExistingGraphConceptSeed[]> {
        if (this.Fail.Concepts) {
            throw new Error(this.Fail.Concepts);
        }
        return this.ExistingConcepts;
    }
    public async LoadGroundingTargets(): Promise<SchemaGroundingTarget[]> {
        return this.GroundingTargets;
    }
    public async FilterConceptsReadableByItemReaders(
        _graphID: string,
        _isCanon: boolean,
        _itemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
    ): Promise<ExistingGraphConceptSeed[]> {
        if (this.Fail.Readability) {
            throw new Error(this.Fail.Readability);
        }
        this.FilterCalls.push(concepts.map((c) => c.ConceptID));
        return concepts.filter((c) => this.ReadableIDs === null || this.ReadableIDs.has(c.ConceptID));
    }
    public async LoadConceptTypes(): Promise<GraphConceptTypeDescriptor[]> {
        return this.ConceptTypes;
    }
    public async LoadExtractionSectionHashes(itemID: string, graphID: string): Promise<Record<string, string>> {
        if (this.Fail.Hashes) {
            throw new Error(this.Fail.Hashes);
        }
        return { ...(this.Hashes.get(`${itemID}::${graphID}`) ?? {}) };
    }
    public async SaveExtractionSectionHashes(itemID: string, graphID: string, hashes: Readonly<Record<string, string>>): Promise<void> {
        if (this.Fail.SaveHashes) {
            throw new Error(this.Fail.SaveHashes);
        }
        this.Hashes.set(`${itemID}::${graphID}`, { ...hashes });
    }
    public async LoadRejectedConceptIDs(_graphID: string, conceptIDs: readonly string[]): Promise<UUIDSet> {
        const wanted = new UUIDSet(conceptIDs);
        return new UUIDSet(this.ExistingConcepts.filter((c) => c.Status === 'Rejected' && wanted.Has(c.ConceptID)).map((c) => c.ConceptID));
    }
    public async LookupRejectedConceptsByNameOrSynonym(_graphID: string, names: readonly string[]): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean));
        return this.ExistingConcepts.filter(
            (c) => c.Status === 'Rejected' && (wanted.has(c.Name.trim().toLowerCase()) || (c.Synonyms ?? []).some((s) => wanted.has(s.trim().toLowerCase()))),
        );
    }
    public async UpsertConcept(
        _graphID: string,
        concept: SynthesizedGraphConcept,
        _status?: string,
        _user?: UserInfo,
        _provider?: IMetadataProvider,
        parentConceptID?: string | null,
    ): Promise<string> {
        const id = concept.ExistingConceptID ?? `new-${++this.seq}`;
        this.SavedConcepts.push({ ID: id, Concept: concept, ParentID: parentConceptID ?? null });
        return id;
    }
    public async UpsertEdges(_graphID: string, conceptID: string, edges: readonly SynthesizedGraphEdge[]): Promise<number> {
        edges.forEach((edge) => this.SavedEdges.push({ ConceptID: conceptID, Edge: edge }));
        return edges.length;
    }
}

export type RunViewHandler = (params: RunViewParams) => RunViewResult;

export function ok<T>(rows: T[]): RunViewResult<T> {
    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '' };
}

export function makeContext(
    store: IGraphOverlayStore,
    config: StageContext['Configuration'] = {},
    overrides: Partial<StageContext> = {},
    runView: RunViewHandler = () => ok([]),
): StageContext {
    const user = new UserInfo(undefined, { ID: 'user-1', Name: 'Test', Email: 'test@example.com' });
    const provider: Pick<IMetadataProvider, 'Entities' | 'Applications' | 'CurrentUser'> & Pick<IRunViewProvider, 'RunView'> = {
        Entities: [],
        Applications: [],
        CurrentUser: user,
        RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => runView(params) as RunViewResult<T>,
    };
    return {
        ContextUser: user,
        Provider: provider as IMetadataProvider,
        Configuration: {
            GraphOverlay: { Enabled: true, GraphID: GRAPH_ID, ConceptTaxonomyMode: 'auto-grow', GroundingMode: 'none', ...((config.GraphOverlay as StageContext['Configuration'] | undefined) ?? {}) },
            GraphOverlayStore: store,
            AllowLegacyInMemoryWithoutVectors: true,
            ...Object.fromEntries(Object.entries(config).filter(([k]) => k !== 'GraphOverlay')),
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
        ...overrides,
    };
}

export function makeRecord(itemID: string, sectionTexts: readonly string[]): WorkingRecord {
    const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://test.mj/${itemID}`, itemID));
    rec.Propose('Title', `Doc ${itemID}`);
    rec.SetExtension('Pipeline', 'contentSourceID', 'source-findings');
    sectionTexts.forEach((text, i) => {
        const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `${itemID}-c${i}`, `${itemID}-c${i}`));
        chunk.Propose('Text', text);
        rec.AddChild(chunk);
    });
    return rec;
}

export function concept(name: string, overrides: Partial<SynthesizedGraphConcept> = {}): SynthesizedGraphConcept {
    return { Name: name, ConceptType: 'Policy', Description: `${name} description.`, Specification: `${name} spec.`, Synonyms: [], AuthorityTier: null, Confidence: 0.9, Citations: [], ...overrides };
}

export function extractorReturning(
    respond: (req: ExtractSectionConceptsRequest, callIndex: number) => ExtractSectionConceptsResult | Promise<ExtractSectionConceptsResult>,
): IGraphModelExtractor & { Requests: ExtractSectionConceptsRequest[] } {
    const requests: ExtractSectionConceptsRequest[] = [];
    return {
        Requests: requests,
        CanResolveModel: async () => ({ Resolved: true }),
        ExtractSection: async (req) => {
            requests.push(req);
            return respond(req, requests.length - 1);
        },
    };
}

export const summaryOf = (rec: WorkingRecord): GraphStageExecutionSummary => rec.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary')!;

export function seed(id: string, name: string, extra: Partial<ExistingGraphConceptSeed> = {}): ExistingGraphConceptSeed {
    return { ConceptID: id, Name: name, ConceptType: 'Policy', Status: 'Proposed', Synonyms: [], ...extra };
}

