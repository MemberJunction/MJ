import { describe, it, expect } from 'vitest';
import type {
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphExtractionMediaBlock,
    IGraphModelExtractor,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import { GraphModelExtractionError } from '@memberjunction/content-pipeline-base';
import {
    ApplyExtractionPassesToFingerprint,
    MAX_GRAPH_EXTRACTION_PASSES,
    MergeExtractionPasses,
    MultiPassGraphExtractor,
    ResolveGraphExtractionPasses,
} from '../../stages/MultiPassGraphExtractor.js';
import { ResolveRejectUngroundedEvidence } from '../../stages/GraphStageSectionPersister.js';

function concept(name: string): SynthesizedGraphConcept {
    return {
        Name: name,
        ConceptType: 'Term',
        Description: name,
        Specification: name,
        Synonyms: [],
        AuthorityTier: null,
        Confidence: 0.7,
        Citations: [],
    };
}

function edge(source: string, target: string, type = 'RelatedTo'): SynthesizedGraphEdge {
    return {
        EdgeTypeName: type,
        SourceEntityName: 'MJ: Graph Concepts',
        SourceRecordID: `concept:${source}`,
        TargetEntityName: 'MJ: Graph Concepts',
        TargetRecordID: `concept:${target}`,
        Weight: 0.75,
        Confidence: 0.7,
        Description: `${source} ${type} ${target}`,
    };
}

function result(concepts: SynthesizedGraphConcept[], edges: SynthesizedGraphEdge[] = [], cost: number | null | undefined = 1): ExtractSectionConceptsResult {
    return { Concepts: concepts, Edges: edges, ModelResolved: true, CostUSD: cost, PromptRunID: 'run' };
}

/** Fake extractor returning a scripted answer per call and recording each request it received. */
class ScriptedExtractor implements IGraphModelExtractor {
    public readonly Requests: ExtractSectionConceptsRequest[] = [];
    constructor(private readonly answers: Array<ExtractSectionConceptsResult | Error>) {}
    public async CanResolveModel() {
        return { Resolved: true };
    }
    public async ExtractSection(request: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> {
        this.Requests.push(request);
        const answer = this.answers[this.Requests.length - 1];
        if (answer instanceof Error) {
            throw answer;
        }
        return answer;
    }
}

/**
 * The wrapper reads only `Section.MediaBlocks` and `Signal` and passes the request through untouched, so the
 * fixture fills just those; the remaining fields are irrelevant to it.
 */
function request(mediaBlocks: GraphExtractionMediaBlock[] = []): ExtractSectionConceptsRequest {
    const section = { SectionID: 'sec-1', Text: mediaBlocks.length > 0 ? '' : 'text', MediaBlocks: mediaBlocks } as Partial<
        ExtractSectionConceptsRequest['Section']
    >;
    return { Section: section, Signal: new AbortController().signal } as ExtractSectionConceptsRequest;
}

const IMAGE_BLOCK: GraphExtractionMediaBlock = {
    Type: 'image_url',
    MimeType: 'image/png',
    Content: 'data:image/png;base64,AAAA',
    ContentSHA256: '0'.repeat(64),
};

describe('MultiPassGraphExtractor', () => {
    it('adds what a later pass found and tells it what earlier passes found', async () => {
        const inner = new ScriptedExtractor([
            result([concept('Alpha')]),
            result([concept('Alpha'), concept('Beta')], [edge('Alpha', 'Beta')]),
            result([]),
        ]);
        const merged = await new MultiPassGraphExtractor(inner, 3).ExtractSection(request());

        expect(merged.Concepts.map((c) => c.Name)).toEqual(['Alpha', 'Beta']);
        expect(merged.Edges).toHaveLength(1);
        expect(merged.CostUSD).toBe(3);
        expect(inner.Requests[0].PriorPass).toBeUndefined();
        expect(inner.Requests[1].PriorPass?.PassNumber).toBe(2);
        expect(inner.Requests[1].PriorPass?.Concepts.map((c) => c.Name)).toEqual(['Alpha']);
        expect(inner.Requests[2].PriorPass?.Edges).toEqual(['Alpha --RelatedTo--> Beta']);
    });

    it('stops early when a pass adds nothing new', async () => {
        const inner = new ScriptedExtractor([result([concept('Alpha')]), result([concept('alpha')]), result([concept('Gamma')])]);
        const merged = await new MultiPassGraphExtractor(inner, 3).ExtractSection(request());
        expect(inner.Requests).toHaveLength(2);
        expect(merged.Concepts.map((c) => c.Name)).toEqual(['Alpha']);
    });

    it('keeps the earlier passes when a later pass throws, counting its cost', async () => {
        const inner = new ScriptedExtractor([
            result([concept('Alpha')], [], 2),
            new GraphModelExtractionError('provider error', { CostUSD: 0.5 }),
        ]);
        const merged = await new MultiPassGraphExtractor(inner, 2).ExtractSection(request());
        expect(merged.Concepts.map((c) => c.Name)).toEqual(['Alpha']);
        expect(merged.CostUSD).toBe(2.5);
        expect(merged.RejectionReasons?.some((r) => r.includes('pass 2 failed'))).toBe(true);
    });

    it('does not run more passes after a failed first pass or on a media section', async () => {
        const failed = new ScriptedExtractor([{ ...result([]), ExtractionFailed: true }]);
        await new MultiPassGraphExtractor(failed, 3).ExtractSection(request());
        expect(failed.Requests).toHaveLength(1);

        const media = new ScriptedExtractor([result([concept('Alpha')])]);
        await new MultiPassGraphExtractor(media, 3).ExtractSection(request([IMAGE_BLOCK]));
        expect(media.Requests).toHaveLength(1);
    });

    it('reports an unknown total cost when any pass cost is unknown', () => {
        const merged = MergeExtractionPasses(result([concept('A')], [], 1), result([concept('B')], [], null));
        expect(merged.CostUSD).toBeNull();
    });
});

describe('ResolveGraphExtractionPasses', () => {
    it('defaults to a single pass and accepts 1..max', () => {
        expect(ResolveGraphExtractionPasses({})).toBe(1);
        expect(ResolveGraphExtractionPasses({ GraphExtractionPasses: MAX_GRAPH_EXTRACTION_PASSES })).toBe(MAX_GRAPH_EXTRACTION_PASSES);
    });

    it('rejects anything else rather than silently changing spend', () => {
        expect(() => ResolveGraphExtractionPasses({ GraphExtractionPasses: 0 })).toThrow();
        expect(() => ResolveGraphExtractionPasses({ GraphExtractionPasses: 2.5 })).toThrow();
        expect(() => ResolveGraphExtractionPasses({ GraphExtractionPasses: MAX_GRAPH_EXTRACTION_PASSES + 1 })).toThrow();
        expect(() => ResolveGraphExtractionPasses({ GraphExtractionPasses: '2' })).toThrow();
    });

    it('reads from ContentSource configuration (top-level and GraphOverlay) and lets run config override', () => {
        expect(ResolveGraphExtractionPasses(undefined, { GraphOverlay: { GraphExtractionPasses: 2 } }, {})).toBe(2);
        expect(ResolveGraphExtractionPasses(undefined, { GraphExtractionPasses: 3 }, {})).toBe(3);
        expect(
            ResolveGraphExtractionPasses(
                { GraphOverlay: { GraphExtractionPasses: 3 } },
                { GraphOverlay: { GraphExtractionPasses: 2 } },
                { GraphExtractionPasses: 1 },
            ),
        ).toBe(1);
        expect(() => ResolveGraphExtractionPasses(undefined, { GraphOverlay: { GraphExtractionPasses: '2' } }, {})).toThrow();
    });
});

describe('ResolveRejectUngroundedEvidence', () => {
    it('defaults to false and reads ContentSource configuration with run override', () => {
        expect(ResolveRejectUngroundedEvidence({})).toBe(false);
        expect(ResolveRejectUngroundedEvidence(undefined, { GraphOverlay: { GraphRejectUngroundedEvidence: true } }, {})).toBe(true);
        expect(ResolveRejectUngroundedEvidence(undefined, { GraphRejectUngroundedEvidence: true }, {})).toBe(true);
        expect(
            ResolveRejectUngroundedEvidence(undefined, { GraphRejectUngroundedEvidence: true }, { GraphRejectUngroundedEvidence: false }),
        ).toBe(false);
        expect(() => ResolveRejectUngroundedEvidence(undefined, { GraphRejectUngroundedEvidence: 'yes' }, {})).toThrow();
    });
});

describe('ApplyExtractionPassesToFingerprint', () => {
    it('leaves single-pass fingerprints unchanged so existing section caches stay valid', () => {
        expect(ApplyExtractionPassesToFingerprint('fp', 1)).toBe('fp');
        expect(ApplyExtractionPassesToFingerprint('fp', 2)).not.toBe('fp');
    });
});
