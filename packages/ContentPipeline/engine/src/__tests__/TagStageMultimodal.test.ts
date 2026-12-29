import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import { ContentItemTagBridge } from '@memberjunction/tag-engine';
import {
    BaseContentClassifier,
    type ClassifyRequest,
    type ClassifyResult,
    FatalStageError,
    type GraphExtractionMediaBlock,
    type StageContext,
    TransientStageError,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { KnowledgeHubMetadataEngine, type MJContentSourceEntity } from '@memberjunction/core-entities';
import { ContentMediaLoadError, ContentMediaLoader } from '../ContentMediaLoader.js';
import { DECISION_TAXONOMY_CLASSIFIER, DecisionTaxonomyClassifier } from '../DecisionTaxonomyClassifier.js';
import { ManagedPromptClassifier } from '../ManagedPromptClassifier.js';
import { TagStage } from '../stages/TagStage.js';

let capturedRequests: ClassifyRequest[] = [];
let nextMultimodalResult: ClassifyResult = { Tags: [], PromptRunID: null, IsValidContent: true };
let savedTags: { ItemID: string; Tag: string; TagID?: string; Weight?: number; AIPromptRunID?: string }[] = [];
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
            for (const field of ['ItemID', 'Tag', 'TagID', 'Weight', 'AIPromptRunID', 'Reasoning', 'ContentItemID', 'Name', 'Value']) {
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
            Tags: [{ Name: 'Product Demo', TagID: 'TAG-GOV-1', Score: 0.92 }],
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
        expect(capturedRequests[0].Configuration).toEqual({ ClassifierKey: 'TestMultimodalClassifier' });
        expect(record.GetExtension('Tag', 'mediaCount')).toBe(1);
        expect(savedTags).toEqual([{ ItemID: 'ITEM-VID-1', Tag: 'Product Demo', TagID: 'TAG-GOV-1', Weight: 0.92, AIPromptRunID: 'RUN-1' }]);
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

    it('starts DecisionTaxonomyClassifier shadow concurrently BEFORE primary finishes without changing primary tags', async () => {
        const events: string[] = [];
        vi.spyOn(ManagedPromptClassifier.prototype, 'Classify').mockImplementation(async () => {
            events.push('primary:run');
            return {
                Tags: [{ Name: 'Primary Tag', Score: 0.9 }],
                PromptRunID: 'RUN-PRIMARY',
                IsValidContent: true,
            };
        });
        const recordSpy = vi.fn(async () => {
            events.push('shadow:record');
        });
        const cancelSpy = vi.fn();
        const startShadowSpy = vi.spyOn(DecisionTaxonomyClassifier.prototype, 'StartShadow').mockImplementation(async () => {
            events.push('shadow:start');
            return { Record: recordSpy, Cancel: cancelSpy };
        });

        const stage = new TagStage();
        const outcome = await stage.Run(
            makeVideoRecord('Some article text'),
            makeContext({ ShadowDecisionClassifier: true }),
        );

        expect(outcome.Status).toBe('Complete');
        expect(startShadowSpy).toHaveBeenCalledTimes(1);
        expect(recordSpy).toHaveBeenCalledTimes(1);
        expect(events).toEqual(['shadow:start', 'primary:run', 'shadow:record']);
        expect(savedTags.map((t) => t.Tag)).toEqual(['Primary Tag']);
        expect(BaseContentClassifier.Resolve(DECISION_TAXONOMY_CLASSIFIER)).toBeInstanceOf(DecisionTaxonomyClassifier);
    });

    it('returns Outcome.Retry when signal aborts during classification', async () => {
        const controller = new AbortController();
        vi.spyOn(ManagedPromptClassifier.prototype, 'Classify').mockImplementation(async () => {
            controller.abort();
            throw new Error('aborted');
        });

        const stage = new TagStage();
        const ctx = { ...makeContext(), Signal: controller.signal };
        const outcome = await stage.Run(makeVideoRecord('Some article text'), ctx);
        expect(outcome.Status).toBe('Retry');
        expect(outcome.Message).toContain('cancelled');
    });

    it('cancels the in-flight shadow decision when primary classification fails', async () => {
        const cancelSpy = vi.fn();
        vi.spyOn(DecisionTaxonomyClassifier.prototype, 'StartShadow').mockResolvedValue({
            Record: vi.fn(),
            Cancel: cancelSpy,
        });
        vi.spyOn(ManagedPromptClassifier.prototype, 'Classify').mockRejectedValue(new FatalStageError('boom'));

        const stage = new TagStage();
        await expect(
            stage.Run(makeVideoRecord('Some text'), makeContext({ ShadowDecisionClassifier: true })),
        ).rejects.toThrow(FatalStageError);
        expect(cancelSpy).toHaveBeenCalledTimes(1);
    });

    it('honors explicit ShadowDecisionClassifier: false at Run level over Source true', async () => {
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue({
            ID: 'SRC-1',
            ConfigurationObject: { ShadowDecisionClassifier: true },
        } as unknown as MJContentSourceEntity);
        const startShadowSpy = vi.spyOn(DecisionTaxonomyClassifier.prototype, 'StartShadow');
        vi.spyOn(ManagedPromptClassifier.prototype, 'Classify').mockResolvedValue({
            Tags: [{ Name: 'Tag A', Score: 0.9 }],
            PromptRunID: null,
            IsValidContent: true,
        });

        const record = makeVideoRecord('Some text');
        record.SetExtension('Pipeline', 'contentSourceID', 'SRC-1');
        const outcome = await new TagStage().Run(record, makeContext({ ShadowDecisionClassifier: false }));
        expect(outcome.Status).toBe('Complete');
        expect(startShadowSpy).not.toHaveBeenCalled();
    });

    it('preserves distinct governed TagIDs sharing a DisplayName, clamps 200-char names, updates Weight via Bridge, and unlinks removed tags', async () => {
        const bridgeSpy = vi.spyOn(ContentItemTagBridge.prototype, 'Bridge').mockResolvedValue(undefined);
        const unlinkSpy = vi.spyOn(ContentItemTagBridge.prototype, 'Unlink').mockResolvedValue(undefined);
        const deletedRows: string[] = [];
        const existingRow1 = {
            ID: 'ROW-1',
            ItemID: 'ITEM-VID-1',
            Tag: 'Best Practices',
            TagID: '11111111-1111-4111-8111-111111111111',
            Weight: 0.5,
            Save: vi.fn().mockResolvedValue(true),
            Delete: vi.fn().mockImplementation(async () => {
                deletedRows.push('ROW-1');
                return true;
            }),
            LatestResult: null,
        };
        const existingRowRemoved: {
            ID: string;
            ItemID: string;
            Tag: string;
            TagID: string | null;
            Weight: number;
            Save: ReturnType<typeof vi.fn>;
            Delete: ReturnType<typeof vi.fn>;
            LatestResult: null;
        } = {
            ID: 'ROW-2',
            ItemID: 'ITEM-VID-1',
            Tag: 'Obsolete',
            TagID: '33333333-3333-4333-8333-333333333333',
            Weight: 0.8,
            Save: vi.fn().mockResolvedValue(true),
            Delete: vi.fn().mockImplementation(async () => {
                deletedRows.push('ROW-2');
                // Mirror real BaseEntity.Delete(), which clears field values upon successful delete.
                existingRowRemoved.TagID = null;
                return true;
            }),
            LatestResult: null,
        };

        const provider = {
            ...(makeProvider() as Record<string, unknown>),
            RunView: async (params: { EntityName: string }) =>
                params.EntityName === 'MJ: Content Item Tags'
                    ? { Success: true, Results: [existingRow1, existingRowRemoved] }
                    : { Success: true, Results: [] },
        } as never;

        nextMultimodalResult = {
            Tags: [
                { Name: 'Best Practices', TagID: '11111111-1111-4111-8111-111111111111', Score: 0.91 },
                { Name: 'Best Practices', TagID: '22222222-2222-4222-8222-222222222222', Score: 0.87 },
                { Name: 'A'.repeat(250), TagID: '44444444-4444-4444-8444-444444444444', Score: 0.8 },
            ],
            PromptRunID: 'RUN-2',
            IsValidContent: true,
        };

        const ctx = { ...makeContext({ ClassifierKey: 'TestMultimodalClassifier' }), Provider: provider };
        const outcome = await new TagStage().Run(makeVideoRecord(null), ctx);

        expect(outcome.Status).toBe('Complete');
        expect(existingRow1.Weight).toBe(0.91);
        expect(existingRow1.Save).toHaveBeenCalledTimes(1);
        // Existing tag with updated Weight + 2 newly inserted tags all trigger bridge.Bridge
        expect(bridgeSpy).toHaveBeenCalledTimes(3);
        expect(savedTags).toHaveLength(2);
        expect(savedTags[0].TagID).toBe('22222222-2222-4222-8222-222222222222');
        expect(savedTags[1].Tag).toHaveLength(200);
        expect(deletedRows).toEqual(['ROW-2']);
        expect(unlinkSpy).toHaveBeenCalledWith('ITEM-VID-1', ['33333333-3333-4333-8333-333333333333'], expect.anything());
    });

    it('treats STORAGE_UNAVAILABLE as TransientStageError even with text and FILE_NOT_FOUND as FatalStageError without text', async () => {
        vi.spyOn(ContentMediaLoader.prototype, 'LoadForWorkingRecord').mockRejectedValue(
            new ContentMediaLoadError('storage down', 'STORAGE_UNAVAILABLE'),
        );
        const stage = new TagStage();
        await expect(
            stage.Run(makeVideoRecord('Has transcript text'), makeContext({ ClassifierKey: 'TestMultimodalClassifier' })),
        ).rejects.toThrow(TransientStageError);

        vi.spyOn(ContentMediaLoader.prototype, 'LoadForWorkingRecord').mockRejectedValue(
            new ContentMediaLoadError('missing file', 'FILE_NOT_FOUND'),
        );
        await expect(
            stage.Run(makeVideoRecord(null), makeContext({ ClassifierKey: 'TestMultimodalClassifier' })),
        ).rejects.toThrow(FatalStageError);
    });

    it('does not wipe existing tags when classifier returns only whitespace names and refreshes metadata when a tag label renames', async () => {
        const deleteSpy = vi.fn().mockResolvedValue(true);
        const saveSpy = vi.fn().mockResolvedValue(true);
        const existingRow = {
            ID: 'ROW-KEEP',
            ItemID: 'ITEM-VID-1',
            Tag: 'old-label',
            TagID: '11111111-1111-4111-8111-111111111111',
            Weight: 0.8,
            Save: saveSpy,
            Delete: deleteSpy,
            LatestResult: null,
        };
        const provider = {
            ...(makeProvider() as Record<string, unknown>),
            RunView: async (params: { EntityName: string }) =>
                params.EntityName === 'MJ: Content Item Tags'
                    ? { Success: true, Results: [existingRow] }
                    : { Success: true, Results: [] },
        } as never;

        // 1. Whitespace-only tag names must NOT delete existing rows
        nextMultimodalResult = { Tags: [{ Name: '   ', Score: 0.9 }], PromptRunID: null, IsValidContent: true };
        await new TagStage().Run(makeVideoRecord(null), {
            ...makeContext({ ClassifierKey: 'TestMultimodalClassifier' }),
            Provider: provider,
        });
        expect(deleteSpy).not.toHaveBeenCalled();

        // 2. Renaming kept.Tag on an embedded record flags EmbeddingStatus = 'MetadataOnly'
        nextMultimodalResult = {
            Tags: [{ Name: 'New Display Label', TagID: '11111111-1111-4111-8111-111111111111', Score: 0.8 }],
            PromptRunID: null,
            IsValidContent: true,
        };
        const record = makeVideoRecord(null);
        record.SetExtension('Pipeline', 'embeddingStatus', 'Complete');
        await new TagStage().Run(record, {
            ...makeContext({ ClassifierKey: 'TestMultimodalClassifier' }),
            Provider: provider,
        });
        expect(existingRow.Tag).toBe('New Display Label');
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(record.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.EmbeddingStatus).toBe('MetadataOnly');
    });
});
