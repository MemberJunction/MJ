import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import { ContentItemTagBridge } from '@memberjunction/tag-engine';
import {
    BaseContentClassifier,
    type ClassifyRequest,
    type ClassifyResult,
    type GraphExtractionMediaBlock,
    type StageContext,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { ContentMediaLoadError, ContentMediaLoader } from '../ContentMediaLoader.js';
import { DECISION_TAXONOMY_CLASSIFIER, DecisionTaxonomyClassifier } from '../DecisionTaxonomyClassifier.js';
import { ManagedPromptClassifier } from '../ManagedPromptClassifier.js';
import { TagStage } from '../stages/TagStage.js';

let capturedRequests: ClassifyRequest[] = [];
let nextMultimodalResult: ClassifyResult = { Tags: [], PromptRunID: null, IsValidContent: true };
let savedTags: { ItemID: string; Tag: string; Weight?: number }[] = [];
let savedAttributes: { ContentItemID: string; Name: string; Value: string }[] = [];

@RegisterClass(BaseContentClassifier, 'TestMultimodalClassifier')
class TestMultimodalClassifier extends BaseContentClassifier {
    public readonly Key = 'TestMultimodalClassifier';
    public override get SupportsMedia(): boolean {
        return true;
    }
    public async Classify(request: ClassifyRequest): Promise<ClassifyResult> {
        capturedRequests.push(request);
        return nextMultimodalResult;
    }
}

void TestMultimodalClassifier;

function makeProvider() {
    return {
        RunView: async () => ({ Success: true, Results: [] }),
        GetEntityObject: async (entityName: string) => {
            const row: Record<string, unknown> = {};
            const entity = {
                NewRecord: () => true,
                Save: async () => {
                    if (entityName === 'MJ: Content Item Attributes') {
                        savedAttributes.push({ ...row } as (typeof savedAttributes)[number]);
                    } else {
                        savedTags.push({ ...row } as (typeof savedTags)[number]);
                    }
                    return true;
                },
                Delete: async () => true,
                LatestResult: null,
            };
            for (const field of ['ItemID', 'Tag', 'Weight', 'AIPromptRunID', 'Reasoning', 'ContentItemID', 'Name', 'Value']) {
                Object.defineProperty(entity, field, {
                    get: () => row[field],
                    set: (v: unknown) => {
                        row[field] = v;
                    },
                    enumerable: true,
                });
            }
            return entity;
        },
    } as never;
}

function makeContext(configuration: Record<string, unknown> = {}): StageContext {
    return {
        ContextUser: {} as never,
        Provider: makeProvider(),
        Configuration: configuration,
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
}

function makeVideoRecord(text: string | null = null): WorkingRecord {
    const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://media.test/demo.mp4', 'ITEM-VID-1'));
    record.Propose('Title', 'Product Launch Video', 6, 'Extract');
    record.Propose('Modality', 'video', 6, 'Extract');
    if (text !== null) {
        record.Propose('Text', text, 6, 'Extract');
    }
    const block: GraphExtractionMediaBlock = {
        Type: 'video_url',
        MimeType: 'video/mp4',
        Content: 'data:video/mp4;base64,RkFLRVZJREVPPQ==',
        ContentSHA256: 'vid-hash',
        ByteLength: 10,
    };
    record.SetExtension('Pipeline', 'mediaBlocks', [block]);
    return record;
}

beforeEach(() => {
    vi.restoreAllMocks();
    capturedRequests = [];
    savedTags = [];
    savedAttributes = [];
    nextMultimodalResult = { Tags: [], PromptRunID: null, IsValidContent: true };
    vi.spyOn(ContentItemTagBridge.prototype, 'Bridge').mockResolvedValue(null as never);
});

describe('TagStage multimodal & decision support', () => {
    it('skips textless video items when using a text-only classifier (ManagedPrompt)', async () => {
        const spy = vi.spyOn(ManagedPromptClassifier.prototype, 'Classify');
        const stage = new TagStage();
        const outcome = await stage.Run(makeVideoRecord(null), makeContext());
        expect(outcome.Status).toBe('Skipped');
        expect(outcome.Message).toContain('no text to classify');
        expect(spy).not.toHaveBeenCalled();
    });

    it('loads media via ContentMediaLoader and classifies textless video when classifier declares SupportsMedia', async () => {
        nextMultimodalResult = {
            Tags: [{ Name: 'Product Demo', Score: 0.92 }],
            PromptRunID: 'RUN-1',
            IsValidContent: true,
            Extensions: { attributes: { Audience: 'developers' } },
        };

        const stage = new TagStage();
        const record = makeVideoRecord(null);
        const outcome = await stage.Run(record, makeContext({ ClassifierKey: 'TestMultimodalClassifier' }));

        expect(outcome.Status).toBe('Complete');
        expect(capturedRequests).toHaveLength(1);
        expect(capturedRequests[0].Text).toBe('');
        expect(capturedRequests[0].Modality).toBe('video');
        expect(capturedRequests[0].Media).toHaveLength(1);
        expect(capturedRequests[0].Media?.[0].MimeType).toBe('video/mp4');
        expect(record.GetExtension('Tag', 'mediaCount')).toBe(1);
        expect(savedTags).toEqual([{ ItemID: 'ITEM-VID-1', Tag: 'Product Demo', Weight: 0.92, AIPromptRunID: 'RUN-1' }]);
        expect(savedAttributes).toEqual([{ ContentItemID: 'ITEM-VID-1', Name: 'Audience', Value: 'developers' }]);
    });

    it('skips cleanly on oversized textless media and falls back to text-only when text is also present', async () => {
        vi.spyOn(ContentMediaLoader.prototype, 'LoadForWorkingRecord').mockRejectedValue(
            new ContentMediaLoadError('file exceeds 20 MiB', 'OVERSIZED_MEDIA'),
        );

        const stage = new TagStage();
        const skipped = await stage.Run(makeVideoRecord(null), makeContext({ ClassifierKey: 'TestMultimodalClassifier' }));
        expect(skipped.Status).toBe('Skipped');
        expect(skipped.Message).toContain('OVERSIZED_MEDIA');

        nextMultimodalResult = { Tags: [{ Name: 'Transcript Tag', Score: 0.85 }], PromptRunID: null, IsValidContent: true };
        const fallback = await stage.Run(
            makeVideoRecord('Full transcript text of the video'),
            makeContext({ ClassifierKey: 'TestMultimodalClassifier' }),
        );
        expect(fallback.Status).toBe('Complete');
        expect(capturedRequests).toHaveLength(1);
        expect(capturedRequests[0].Media).toBeUndefined();
        expect(capturedRequests[0].Text).toBe('Full transcript text of the video');
    });

    it('runs DecisionTaxonomyClassifier in shadow mode alongside ManagedPrompt without changing primary tags', async () => {
        vi.spyOn(ManagedPromptClassifier.prototype, 'Classify').mockResolvedValue({
            Tags: [{ Name: 'Primary Tag', Score: 0.9 }],
            PromptRunID: 'RUN-PRIMARY',
            IsValidContent: true,
        });
        const shadowSpy = vi.spyOn(DecisionTaxonomyClassifier.prototype, 'RunShadowBeside').mockResolvedValue(undefined);

        const stage = new TagStage();
        const outcome = await stage.Run(
            makeVideoRecord('Some article text'),
            makeContext({ ShadowDecisionClassifier: true }),
        );

        expect(outcome.Status).toBe('Complete');
        expect(shadowSpy).toHaveBeenCalledTimes(1);
        expect(savedTags.map((t) => t.Tag)).toEqual(['Primary Tag']);
        expect(BaseContentClassifier.Resolve(DECISION_TAXONOMY_CLASSIFIER)).toBeInstanceOf(DecisionTaxonomyClassifier);
    });
});
