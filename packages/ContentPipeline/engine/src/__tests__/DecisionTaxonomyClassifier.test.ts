import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseDecision, type DecisionAnswer, type DecisionMediaType, type DecisionParams, DecisionResult } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import { AIDecisionParams, AIDecisionRunner, type AIDecisionRunResult } from '@memberjunction/ai-prompts';
import { KnowledgeHubMetadataEngine, type MJContentSourceEntity, type MJContentSourceTypeEntity, type MJContentTypeEntity, type MJTagEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { TagEngine } from '@memberjunction/tag-engine';
import { FatalStageError, type ClassifyRequest, type GraphExtractionMediaBlock } from '@memberjunction/content-pipeline-base';
import {
    ConvertMediaBlocksToDecisionMedia,
    DECISION_TAXONOMY_CLASSIFIER,
    DecisionTaxonomyClassifier,
    ParseDecisionTaxonomyConfig,
} from '../DecisionTaxonomyClassifier.js';
import { IsPermanentDecisionFailure, MergeDecisionConfigLayers, SummarizeDecisionAnswer } from '../DecisionTaxonomyHelpers.js';

@RegisterClass(BaseDecision, 'TestMultimodalDecisionDriver')
class TestMultimodalDecisionDriver extends BaseDecision {
    public override get SupportedMediaTypes(): readonly DecisionMediaType[] {
        return ['image', 'audio', 'video', 'document'];
    }
    protected override async DoDecide(_params: DecisionParams): Promise<DecisionResult> {
        const now = new Date();
        return new DecisionResult(true, now, now);
    }
}
void TestMultimodalDecisionDriver;

const SOURCE_ID = '11111111-1111-4111-8111-111111111111';
const CONTENT_TYPE_ID = '22222222-2222-4222-8222-222222222222';
const PROMPT_ID = '33333333-3333-4333-8333-333333333333';
const MODEL_ID = '44444444-4444-4444-8444-444444444444';
const VENDOR_ID = '55555555-5555-4555-8555-555555555555';
const PROMPT_RUN_ID = '66666666-6666-4666-8666-666666666666';

const TAG_PARENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TAG_VIDEO_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TAG_AUDIO_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TAG_INACTIVE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function makeTag(overrides: Partial<MJTagEntity>): MJTagEntity {
    return {
        ID: TAG_VIDEO_ID,
        Name: 'product-demo',
        DisplayName: 'Product Demo',
        Description: 'Recorded walkthroughs and product demonstrations',
        ParentID: null,
        Status: 'Active',
        ...overrides,
    } as MJTagEntity;
}

class TestableDecisionTaxonomyClassifier extends DecisionTaxonomyClassifier {
    public CapturedParams: AIDecisionParams[] = [];
    public NextResult: AIDecisionRunResult = {
        success: true,
        Answers: {},
        promptRun: { ID: PROMPT_RUN_ID } as never,
        DecisionResult: { ResolvedModel: 'gemini-decision-1' } as never,
    } as unknown as AIDecisionRunResult;

    protected override CreateDecisionRunner(): AIDecisionRunner {
        return {
            ExecuteDecision: async (params: AIDecisionParams) => {
                this.CapturedParams.push(params);
                return this.NextResult;
            },
        } as unknown as AIDecisionRunner;
    }
}

function makeRequest(overrides: Partial<ClassifyRequest> = {}): ClassifyRequest {
    return {
        Text: '',
        Title: 'Q4 Product Walkthrough',
        RecordID: 'ITEM-1',
        ContentSourceID: SOURCE_ID,
        Parameters: {},
        ContextUser: {} as UserInfo,
        Provider: {
            RunView: async () => ({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        ...overrides,
    };
}

function setupMetadataMocks(options: {
    sourceConfig?: Record<string, unknown>;
    contentType?: Partial<MJContentTypeEntity>;
    tags?: MJTagEntity[];
    includePrompt?: boolean;
} = {}): void {
    const source = {
        ID: SOURCE_ID,
        ContentTypeID: CONTENT_TYPE_ID,
        ContentSourceTypeID: '77777777-7777-4777-8777-777777777777',
        ConfigurationObject: options.sourceConfig ?? {},
    } as unknown as MJContentSourceEntity;

    const contentType = {
        ID: CONTENT_TYPE_ID,
        Name: 'Media Library',
        Description: 'Video and audio recordings',
        MinTags: 0,
        MaxTags: 5,
        ...options.contentType,
    } as unknown as MJContentTypeEntity;

    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue(source);
    vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentTypeByID').mockReturnValue(contentType);

    const tags = options.tags ?? [
        makeTag({ ID: TAG_PARENT_ID, Name: 'media', DisplayName: 'Media', Description: 'Media assets' }),
        makeTag({ ID: TAG_VIDEO_ID, Name: 'product-demo', DisplayName: 'Product Demo', ParentID: TAG_PARENT_ID }),
        makeTag({ ID: TAG_AUDIO_ID, Name: 'podcast', DisplayName: 'Podcast', Description: 'Audio interviews', ParentID: TAG_PARENT_ID }),
        makeTag({ ID: TAG_INACTIVE_ID, Name: 'retired', DisplayName: 'Retired', Status: 'Deprecated' as MJTagEntity['Status'] }),
    ];
    vi.spyOn(TagEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(TagEngine.Instance, 'Tags', 'get').mockReturnValue(tags);
    vi.spyOn(TagEngine.Instance, 'GetSubtree').mockImplementation((rootID: string) =>
        tags.filter((t) => t.ID === rootID || t.ParentID === rootID),
    );
    vi.spyOn(TagEngine.Instance, 'GetTagByID').mockImplementation((id: string) => tags.find((t) => t.ID === id));

    vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue(
        options.includePrompt === false
            ? []
            : [{ ID: PROMPT_ID, Name: 'Default Decision' } as never],
    );
    vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
        { ID: MODEL_ID, Name: 'Gemini Decision 1' } as never,
    ]);
    vi.spyOn(AIEngine.Instance, 'Vendors', 'get').mockReturnValue([
        { ID: VENDOR_ID, Name: 'Google' } as never,
    ]);
}

beforeEach(() => {
    vi.restoreAllMocks();
});

describe('ConvertMediaBlocksToDecisionMedia', () => {
    it('unwraps inline data URIs for video, audio, image, and PDF blocks and preserves remote URIs', () => {
        const blocks: GraphExtractionMediaBlock[] = [
            { Type: 'video_url', MimeType: 'video/mp4', Content: 'data:video/mp4;base64,AAAA', ContentSHA256: 'h1' },
            { Type: 'audio_url', MimeType: 'audio/mpeg', Content: 'data:audio/mpeg;base64,BBBB', ContentSHA256: 'h2' },
            { Type: 'image_url', MimeType: 'image/png', Content: 'data:image/png;base64,CCCC', ContentSHA256: 'h3' },
            { Type: 'file_url', MimeType: 'application/pdf', Content: 'https://cdn.example.com/spec.pdf', ContentSHA256: 'h4' },
        ];

        const media = ConvertMediaBlocksToDecisionMedia(blocks);
        expect(media).toEqual([
            { Type: 'video', MimeType: 'video/mp4', Data: 'AAAA' },
            { Type: 'audio', MimeType: 'audio/mpeg', Data: 'BBBB' },
            { Type: 'image', MimeType: 'image/png', Data: 'CCCC' },
            { Type: 'document', MimeType: 'application/pdf', URI: 'https://cdn.example.com/spec.pdf' },
        ]);
    });

    it('returns empty array for undefined or empty media blocks', () => {
        expect(ConvertMediaBlocksToDecisionMedia(undefined)).toEqual([]);
        expect(ConvertMediaBlocksToDecisionMedia([])).toEqual([]);
    });

    it('unwraps parameterized and multiline base64 data URIs and drops non-base64 data URIs', () => {
        const blocks: GraphExtractionMediaBlock[] = [
            { Type: 'audio_url', MimeType: '', Content: 'data:audio/webm;codecs=opus;base64,QUFB\nQkJC', ContentSHA256: 'h5' },
            { Type: 'image_url', MimeType: 'image/svg+xml', Content: 'data:image/svg+xml,<svg/>', ContentSHA256: 'h6' },
            { Type: 'file_url', MimeType: 'application/pdf', Content: 'data:application/pdf;base64,', ContentSHA256: 'h7' },
        ];

        const media = ConvertMediaBlocksToDecisionMedia(blocks);
        expect(media).toEqual([
            { Type: 'audio', MimeType: 'audio/webm', Data: 'QUFBQkJC' },
        ]);
    });
});

describe('ParseDecisionTaxonomyConfig', () => {
    it('merges nested source config with Parameters overrides and tolerates malformed JSON', () => {
        const parsed = ParseDecisionTaxonomyConfig(
            {
                DecisionTaxonomy: {
                    ModelName: 'Gemini Decision 1',
                    MinTagProbability: 0.6,
                    CheckContentValidity: true,
                },
            },
            {
                DecisionVendorName: 'Google',
                MinTagProbability: '0.75',
                DecisionTaxonomy: '{not-valid-json',
            },
        );
        expect(parsed.ModelName).toBe('Gemini Decision 1');
        expect(parsed.VendorName).toBe('Google');
        expect(parsed.MinTagProbability).toBe(0.75);
        expect(parsed.CheckContentValidity).toBe(true);
    });
});

describe('DecisionTaxonomyClassifier', () => {
    it('declares SupportsMedia = true and Key = DecisionTaxonomy', () => {
        const classifier = new DecisionTaxonomyClassifier();
        expect(classifier.Key).toBe(DECISION_TAXONOMY_CLASSIFIER);
        expect(classifier.SupportsMedia).toBe(true);
    });

    it('classifies textless video and audio directly in one forward pass with attributes and triage flags', async () => {
        setupMetadataMocks({
            sourceConfig: {
                DecisionTaxonomy: {
                    ModelName: 'Gemini Decision 1',
                    VendorName: 'Google',
                    MinTagProbability: 0.55,
                    PersistTriageAttributes: true,
                    AttributeQuestions: [
                        {
                            Name: 'Audience',
                            Question: {
                                Kind: 'Choice',
                                Instructions: 'Who is the target audience?',
                                Options: [
                                    { Value: 'developers', Description: 'Software engineers and architects' },
                                    { Value: 'executives', Description: 'C-level business leaders' },
                                ],
                            },
                        },
                        {
                            Name: 'ProductionQuality',
                            Question: {
                                Kind: 'Score',
                                Instructions: 'Rate the audio/video production quality.',
                                Levels: ['low', 'medium', 'high'],
                            },
                        },
                    ],
                    TriageQuestions: [
                        {
                            Key: 'contains_pii',
                            Threshold: 0.5,
                            Question: {
                                Kind: 'Likelihood',
                                Instructions: 'Does this recording disclose customer PII?',
                            },
                        },
                    ],
                },
            },
        });

        const classifier = new TestableDecisionTaxonomyClassifier();
        const answers: Record<string, DecisionAnswer> = {
            __valid_content: { Kind: 'Likelihood', Probability: 0.94 },
            tag__0: { Kind: 'Likelihood', Probability: 0.88 },
            tag__1: { Kind: 'Likelihood', Probability: 0.91 },
            tag__2: { Kind: 'Likelihood', Probability: 0.12 },
            attr__0: { Kind: 'Choice', Value: 'developers', Probabilities: { developers: 0.86, executives: 0.14 }, Confidence: 0.86 },
            attr__1: { Kind: 'Score', Value: 1.9, Probabilities: { low: 0.05, medium: 0.2, high: 0.75 }, Confidence: 0.75 },
            triage__0: { Kind: 'Likelihood', Probability: 0.08 },
        };
        classifier.NextResult = {
            success: true,
            Answers: answers,
            promptRun: { ID: PROMPT_RUN_ID } as never,
            DecisionResult: { ResolvedModel: 'gemini-decision-1' } as never,
        } as unknown as AIDecisionRunResult;

        const videoBlock: GraphExtractionMediaBlock = {
            Type: 'video_url',
            MimeType: 'video/mp4',
            Content: 'data:video/mp4;base64,RkFLRVZJREVPPQ==',
            ContentSHA256: 'vid-sha',
        };
        const result = await classifier.Classify(
            makeRequest({
                Text: '',
                Modality: 'video',
                Media: [videoBlock],
            }),
        );

        expect(classifier.CapturedParams).toHaveLength(1);
        const sent = classifier.CapturedParams[0];
        expect(sent.Media).toEqual([{ Type: 'video', MimeType: 'video/mp4', Data: 'RkFLRVZJREVPPQ==' }]);
        expect(sent.override).toEqual({ modelId: MODEL_ID, vendorId: VENDOR_ID });
        // Inactive tag was excluded; 3 active tags + 1 validity + 2 attributes + 1 triage = 7 questions in ONE call
        expect(Object.keys(sent.Questions)).toHaveLength(7);

        expect(result.IsValidContent).toBe(true);
        expect(result.PromptRunID).toBe(PROMPT_RUN_ID);
        expect(result.Tags).toEqual([
            { Name: 'Product Demo', Score: 0.91, TagID: TAG_VIDEO_ID, Parent: 'Media' },
            { Name: 'Media', Score: 0.88, TagID: TAG_PARENT_ID },
        ]);
        expect(result.Extensions?.attributes).toEqual({
            Audience: 'developers',
            ProductionQuality: 'high',
            'triage.contains_pii': 'false',
        });
        expect(result.Extensions?.triage).toMatchObject({
            contains_pii: { Kind: 'Likelihood', Probability: 0.08, Flagged: false, Value: 'false' },
        });
    });

    it('rejects invalid content when __valid_content falls below MinValidityProbability while retaining triage outputs', async () => {
        setupMetadataMocks({
            sourceConfig: {
                DecisionTaxonomy: {
                    MinValidityProbability: 0.6,
                    TriageQuestions: [
                        {
                            Key: 'is_corrupted',
                            AttributeName: 'CorruptedMedia',
                            Question: { Kind: 'Likelihood', Instructions: 'Is the audio corrupted or silent?' },
                        },
                    ],
                },
            },
        });
        const classifier = new TestableDecisionTaxonomyClassifier();
        classifier.NextResult = {
            success: true,
            Answers: {
                __valid_content: { Kind: 'Likelihood', Probability: 0.15 },
                tag__0: { Kind: 'Likelihood', Probability: 0.8 },
                tag__1: { Kind: 'Likelihood', Probability: 0.7 },
                tag__2: { Kind: 'Likelihood', Probability: 0.2 },
                triage__0: { Kind: 'Likelihood', Probability: 0.93 },
            },
            promptRun: { ID: PROMPT_RUN_ID } as never,
        } as unknown as AIDecisionRunResult;

        const result = await classifier.Classify(makeRequest({ Text: 'static noise' }));
        expect(result.IsValidContent).toBe(false);
        expect(result.Tags).toEqual([]);
        expect(result.Extensions?.attributes).toEqual({ CorruptedMedia: 'true' });
    });

    it('respects ContentType.MinTags backfill and ContentType.MaxTags capping', async () => {
        setupMetadataMocks({
            contentType: { MinTags: 2, MaxTags: 2 },
            sourceConfig: {
                DecisionTaxonomy: {
                    CheckContentValidity: false,
                    MinTagProbability: 0.7,
                    FallbackMinTagProbability: 0.3,
                },
            },
        });
        const classifier = new TestableDecisionTaxonomyClassifier();
        classifier.NextResult = {
            success: true,
            Answers: {
                tag__0: { Kind: 'Likelihood', Probability: 0.85 },
                tag__1: { Kind: 'Likelihood', Probability: 0.45 },
                tag__2: { Kind: 'Likelihood', Probability: 0.25 },
            },
            promptRun: { ID: PROMPT_RUN_ID } as never,
        } as unknown as AIDecisionRunResult;

        const result = await classifier.Classify(makeRequest({ Text: 'A release video overview.' }));
        expect(result.Tags.map((t) => t.Name)).toEqual(['Media', 'Product Demo']);
    });

    it('throws FatalStageError when ContentSourceID or decision prompt is missing', async () => {
        const classifier = new TestableDecisionTaxonomyClassifier();
        await expect(classifier.Classify(makeRequest({ ContentSourceID: null, Text: 'hello' }))).rejects.toBeInstanceOf(
            FatalStageError,
        );

        setupMetadataMocks({ includePrompt: false });
        await expect(classifier.Classify(makeRequest({ Text: 'hello' }))).rejects.toBeInstanceOf(FatalStageError);
    });

    it('throws FatalStageError when configured ModelName or VendorName does not exist in AIEngine metadata', async () => {
        setupMetadataMocks({
            sourceConfig: { DecisionTaxonomy: { ModelName: 'Gemini Decison Typo' } },
        });
        const classifier = new TestableDecisionTaxonomyClassifier();
        await expect(classifier.Classify(makeRequest({ Text: 'hello' }))).rejects.toThrow(FatalStageError);

        setupMetadataMocks({
            sourceConfig: { DecisionTaxonomy: { VendorName: 'NonexistentVendor' } },
        });
        await expect(classifier.Classify(makeRequest({ Text: 'hello' }))).rejects.toThrow(FatalStageError);
    });

    it('throws FatalStageError on malformed AttributeQuestions or TriageQuestions configuration', async () => {
        setupMetadataMocks({
            sourceConfig: {
                DecisionTaxonomy: {
                    AttributeQuestions: [
                        {
                            Name: 'Audience',
                            Question: { Kind: 'Choice', Instructions: 'Pick one', Options: [{ Value: 'only-one', Description: 'Too few' }] },
                        },
                    ],
                },
            },
        });
        const classifier = new TestableDecisionTaxonomyClassifier();
        await expect(classifier.Classify(makeRequest({ Text: 'hello' }))).rejects.toThrow(FatalStageError);

        setupMetadataMocks({
            sourceConfig: {
                DecisionTaxonomy: {
                    TriageQuestions: [{ Key: '', Question: { Kind: 'Likelihood', Instructions: 'Check?' } }],
                },
            },
        });
        await expect(classifier.Classify(makeRequest({ Text: 'hello' }))).rejects.toThrow(FatalStageError);
    });

    it('merges DecisionTaxonomy config in ContentType -> Source -> Run -> Parameters precedence order', async () => {
        setupMetadataMocks({
            contentType: {
                ConfigurationObject: {
                    DecisionTaxonomy: { MinTagProbability: 0.4, CheckContentValidity: false, MaxTaxonomyTags: 10 },
                },
            } as Partial<MJContentTypeEntity>,
            sourceConfig: {
                DecisionTaxonomy: { MinTagProbability: 0.6 },
            },
        });
        const classifier = new TestableDecisionTaxonomyClassifier();
        classifier.NextResult = {
            success: true,
            Answers: {
                tag__0: { Kind: 'Likelihood', Probability: 0.72 },
                tag__1: { Kind: 'Likelihood', Probability: 0.85 },
                tag__2: { Kind: 'Likelihood', Probability: 0.2 },
            },
            promptRun: { ID: PROMPT_RUN_ID } as never,
        } as unknown as AIDecisionRunResult;

        // Run-level config raises MinTagProbability to 0.8 (overriding Source 0.6 and ContentType 0.4);
        // ContentType's CheckContentValidity: false is inherited when unset by Source/Run.
        const result = await classifier.Classify(
            makeRequest({
                Text: 'Architecture guide',
                Configuration: { DecisionTaxonomy: { MinTagProbability: 0.8 } },
            }),
        );
        expect(classifier.CapturedParams[0].Questions['__valid_content']).toBeUndefined();
        expect(result.Tags.map((t) => t.Name)).toEqual(['Product Demo']);
    });

    it('honors __valid_content in StartShadow comparison so invalid decision outputs report empty decision tags', async () => {
        setupMetadataMocks({
            sourceConfig: { DecisionTaxonomy: { MinValidityProbability: 0.6, MinTagProbability: 0.5 } },
        });
        const savedComments: string[] = [];
        const mockPromptRun = {
            ID: PROMPT_RUN_ID,
            RunName: '',
            Comments: '',
            Save: async () => {
                savedComments.push(mockPromptRun.Comments);
                return true;
            },
        };
        const classifier = new TestableDecisionTaxonomyClassifier();
        classifier.NextResult = {
            success: true,
            Answers: {
                __valid_content: { Kind: 'Likelihood', Probability: 0.1 },
                tag__0: { Kind: 'Likelihood', Probability: 0.9 },
                tag__1: { Kind: 'Likelihood', Probability: 0.85 },
                tag__2: { Kind: 'Likelihood', Probability: 0.1 },
            },
            promptRun: mockPromptRun as never,
        } as unknown as AIDecisionRunResult;
        const origCreate = classifier['CreateDecisionRunner'].bind(classifier);
        classifier['CreateDecisionRunner'] = () => ({
            ...origCreate(),
            WaitForPendingPromptRunSaves: async () => undefined,
        } as unknown as AIDecisionRunner);

        const handle = await classifier.StartShadow(makeRequest({ Text: 'noisy content' }));
        expect(handle).not.toBeNull();
        await handle!.Record({ Tags: [{ Name: 'Product Demo', Score: 0.9 }], IsValidContent: true });

        expect(savedComments).toHaveLength(1);
        const parsed = JSON.parse(savedComments[0]) as {
            Shadow: { Comparison: { Agreed: boolean; Details: { DecisionValid: boolean; PrimaryValid: boolean; Decision: unknown[] } } };
        };
        expect(parsed.Shadow.Comparison.Agreed).toBe(false);
        expect(parsed.Shadow.Comparison.Details.DecisionValid).toBe(false);
        expect(parsed.Shadow.Comparison.Details.PrimaryValid).toBe(true);
        expect(parsed.Shadow.Comparison.Details.Decision).toEqual([]);
    });

    it('auto-selects a media-capable Decision model/vendor when ModelName is omitted on a multimodal request', async () => {
        const DECISION_TYPE_ID = '99999999-9999-4999-8999-999999999999';
        const TEXT_MODEL_ID = '44444444-4444-4444-8444-444444444441';
        const MEDIA_MODEL_ID = '44444444-4444-4444-8444-444444444442';
        setupMetadataMocks({ sourceConfig: { DecisionTaxonomy: { CheckContentValidity: false } } });
        vi.spyOn(AIEngine.Instance, 'ModelTypes', 'get').mockReturnValue([
            { ID: DECISION_TYPE_ID, Name: 'Decision' } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
            {
                ID: TEXT_MODEL_ID,
                Name: 'Text Only Decision',
                IsActive: true,
                AIModelTypeID: DECISION_TYPE_ID,
                PowerRank: 90,
                DriverClass: 'TextOnlyDriver',
                ModelVendors: [{ VendorID: 'vendor-text', DriverClass: 'TextOnlyDriver', Status: 'Active', Priority: 100 }],
            } as never,
            {
                ID: MEDIA_MODEL_ID,
                Name: 'Gemini Decision 1',
                IsActive: true,
                AIModelTypeID: DECISION_TYPE_ID,
                PowerRank: 61,
                DriverClass: 'TestMultimodalDecisionDriver',
                ModelVendors: [{ VendorID: VENDOR_ID, DriverClass: 'TestMultimodalDecisionDriver', Status: 'Active', Priority: 100 }],
            } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'IsInferenceProvider').mockReturnValue(true);

        const classifier = new TestableDecisionTaxonomyClassifier();
        classifier.NextResult = {
            success: true,
            Answers: { tag__0: { Kind: 'Likelihood', Probability: 0.9 } },
            promptRun: { ID: PROMPT_RUN_ID } as never,
        } as unknown as AIDecisionRunResult;

        await classifier.Classify(
            makeRequest({
                Media: [{ Type: 'video_url', MimeType: 'video/mp4', Content: 'data:video/mp4;base64,QUFB', ContentSHA256: 'h' }],
            }),
        );

        expect(classifier.CapturedParams[0].override).toEqual({ modelId: MEDIA_MODEL_ID, vendorId: VENDOR_ID });
    });

    it('resolves both modelId and vendorId when VendorName is configured without ModelName', async () => {
        const DECISION_TYPE_ID = '99999999-9999-4999-8999-999999999999';
        setupMetadataMocks({ sourceConfig: { DecisionTaxonomy: { VendorName: 'Google', CheckContentValidity: false } } });
        vi.spyOn(AIEngine.Instance, 'ModelTypes', 'get').mockReturnValue([
            { ID: DECISION_TYPE_ID, Name: 'Decision' } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
            {
                ID: MODEL_ID,
                Name: 'Gemini Decision 1',
                IsActive: true,
                AIModelTypeID: DECISION_TYPE_ID,
                PowerRank: 61,
                DriverClass: 'TestMultimodalDecisionDriver',
                ModelVendors: [{ VendorID: VENDOR_ID, DriverClass: 'TestMultimodalDecisionDriver', Status: 'Active', Priority: 100 }],
            } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'IsInferenceProvider').mockReturnValue(true);

        const classifier = new TestableDecisionTaxonomyClassifier();
        classifier.NextResult = {
            success: true,
            Answers: { tag__0: { Kind: 'Likelihood', Probability: 0.9 } },
            promptRun: { ID: PROMPT_RUN_ID } as never,
        } as unknown as AIDecisionRunResult;

        await classifier.Classify(makeRequest({ Text: 'Cloud guide' }));
        expect(classifier.CapturedParams[0].override).toEqual({ modelId: MODEL_ID, vendorId: VENDOR_ID });
    });

    it('rejects inactive prompts, inactive models, and non-Decision models with FatalStageError', async () => {
        const DECISION_TYPE_ID = '99999999-9999-4999-8999-999999999999';
        const LLM_TYPE_ID = '88888888-8888-4888-8888-888888888888';

        setupMetadataMocks();
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
            { ID: PROMPT_ID, Name: 'Default Decision', Status: 'Disabled' } as never,
        ]);
        const classifier = new TestableDecisionTaxonomyClassifier();
        await expect(classifier.Classify(makeRequest({ Text: 'hello' }))).rejects.toThrow(FatalStageError);

        setupMetadataMocks({ sourceConfig: { DecisionTaxonomy: { ModelName: 'Inactive Decision' } } });
        vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
            { ID: MODEL_ID, Name: 'Inactive Decision', IsActive: false } as never,
        ]);
        await expect(classifier.Classify(makeRequest({ Text: 'hello' }))).rejects.toThrow(FatalStageError);

        setupMetadataMocks({ sourceConfig: { DecisionTaxonomy: { ModelName: 'GPT Chat' } } });
        vi.spyOn(AIEngine.Instance, 'ModelTypes', 'get').mockReturnValue([
            { ID: DECISION_TYPE_ID, Name: 'Decision' } as never,
            { ID: LLM_TYPE_ID, Name: 'LLM' } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'Models', 'get').mockReturnValue([
            { ID: MODEL_ID, Name: 'GPT Chat', IsActive: true, AIModelTypeID: LLM_TYPE_ID } as never,
        ]);
        await expect(classifier.Classify(makeRequest({ Text: 'hello' }))).rejects.toThrow(FatalStageError);
    });

    it('does not let unrelated top-level Source keys or null/empty values clobber lower DecisionTaxonomy layers', async () => {
        setupMetadataMocks({
            contentType: {
                ConfigurationObject: {
                    DecisionTaxonomy: { MinTagProbability: 0.45, TimeoutMS: 12000, CheckContentValidity: false },
                },
            } as Partial<MJContentTypeEntity>,
            // Source has unrelated top-level TimeoutMS (no DecisionTaxonomy wrapper) and SourceSpecificConfiguration override
            sourceConfig: {
                TimeoutMS: 99999,
                ModelName: 'UnrelatedChatModel',
                SourceSpecificConfiguration: {
                    DecisionTaxonomy: { MinTagProbability: 0.7 },
                },
            },
        });
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceTypeByID').mockReturnValue({
            ID: '77777777-7777-4777-8777-777777777777',
            ConfigurationObject: { DecisionTaxonomy: { MaxStateTextChars: 4000 } },
        } as unknown as MJContentSourceTypeEntity);

        const classifier = new TestableDecisionTaxonomyClassifier();
        classifier.NextResult = {
            success: true,
            Answers: {
                tag__0: { Kind: 'Likelihood', Probability: 0.6 },
                tag__1: { Kind: 'Likelihood', Probability: 0.8 },
                tag__2: { Kind: 'Likelihood', Probability: 0.2 },
            },
            promptRun: { ID: PROMPT_RUN_ID } as never,
        } as unknown as AIDecisionRunResult;

        const result = await classifier.Classify(
            makeRequest({
                Text: 'x'.repeat(5000),
                Configuration: { DecisionTaxonomy: { MinTagProbability: null, ModelName: '   ' } },
            }),
        );
        expect(classifier.CapturedParams[0].timeoutMS).toBe(12000);
        expect(classifier.CapturedParams[0].override).toBeUndefined();
        expect(String((classifier.CapturedParams[0].State as Record<string, unknown>).Text)).toHaveLength(4000);
        expect(result.Tags.map((t) => t.Name)).toEqual(['Product Demo']);
    });

    it('persists false Likelihood AttributeQuestions when winning confidence (1 - P) meets MinProbability', async () => {
        setupMetadataMocks({
            sourceConfig: {
                DecisionTaxonomy: {
                    CheckContentValidity: false,
                    AttributeQuestions: [
                        {
                            Name: 'ConfidentlyFalse',
                            MinProbability: 0.7,
                            Question: { Kind: 'Likelihood', Instructions: 'Contains ads?' },
                        },
                        {
                            Name: 'UncertainFalse',
                            MinProbability: 0.7,
                            Question: { Kind: 'Likelihood', Instructions: 'Is satirical?' },
                        },
                    ],
                },
            },
        });
        const classifier = new TestableDecisionTaxonomyClassifier();
        classifier.NextResult = {
            success: true,
            Answers: {
                tag__0: { Kind: 'Likelihood', Probability: 0.9 },
                attr__0: { Kind: 'Likelihood', Probability: 0.1 }, // P(false) = 0.9 >= 0.7 -> persist 'false'
                attr__1: { Kind: 'Likelihood', Probability: 0.45 }, // P(false) = 0.55 < 0.7 -> skip
            },
            promptRun: { ID: PROMPT_RUN_ID } as never,
        } as unknown as AIDecisionRunResult;

        const result = await classifier.Classify(makeRequest({ Text: 'Technical spec' }));
        expect(result.Extensions?.attributes).toEqual({ ConfidentlyFalse: 'false' });
    });

    it('aborts the child signal on StartShadow.Cancel and strips attribute/triage questions from shadow calls', async () => {
        setupMetadataMocks({
            sourceConfig: {
                DecisionTaxonomy: {
                    AttributeQuestions: [
                        { Name: 'Audience', Question: { Kind: 'Likelihood', Instructions: 'For devs?' } },
                    ],
                    TriageQuestions: [
                        { Key: 'pii', Question: { Kind: 'Likelihood', Instructions: 'Has PII?' } },
                    ],
                },
            },
        });
        const classifier = new TestableDecisionTaxonomyClassifier();
        const handle = await classifier.StartShadow(makeRequest({ Text: 'Architecture notes' }));
        expect(handle).not.toBeNull();
        expect(Object.keys(classifier.CapturedParams[0].Questions).some((k) => k.startsWith('attr__') || k.startsWith('triage__'))).toBe(false);
        const shadowSignal = classifier.CapturedParams[0].cancellationToken;
        expect(shadowSignal?.aborted).toBe(false);
        handle!.Cancel();
        expect(shadowSignal?.aborted).toBe(true);
    });

    it('skips decision model call when MaxTaxonomyTags is 0 and no attribute or triage questions exist', async () => {
        setupMetadataMocks({ sourceConfig: { DecisionTaxonomy: { MaxTaxonomyTags: 0 } } });
        const classifier = new TestableDecisionTaxonomyClassifier();
        const result = await classifier.Classify(makeRequest({ Text: 'Some text' }));
        expect(result.Tags).toEqual([]);
        expect(classifier.CapturedParams).toHaveLength(0);
    });

    it('does not force-refresh TagEngine on a known childless root tag', async () => {
        const leafTag = makeTag({ ID: TAG_VIDEO_ID, Name: 'leaf', DisplayName: 'Leaf', ParentID: null });
        setupMetadataMocks({
            tags: [leafTag],
            sourceConfig: { DecisionTaxonomy: { TaxonomyRootTagID: TAG_VIDEO_ID } },
        });
        vi.spyOn(TagEngine.Instance, 'GetSubtree').mockReturnValue([]);
        const configSpy = vi.spyOn(TagEngine.Instance, 'Config').mockResolvedValue(undefined);
        const classifier = new TestableDecisionTaxonomyClassifier();
        await classifier.Classify(makeRequest({ Text: 'Some text' }));
        expect(configSpy).toHaveBeenCalledTimes(1);
        expect(configSpy).toHaveBeenCalledWith(false, expect.anything());
    });

    it('validates media URI schemes, empty MIME types, permanent errors, prototype keys, and duplicate options/levels', async () => {
        // URI scheme & empty MIME filtering
        const filtered = ConvertMediaBlocksToDecisionMedia([
            { Type: 'image_url', MimeType: 'image/png', Content: 'file:///etc/passwd', ContentSHA256: '1' },
            { Type: 'image_url', MimeType: 'image/png', Content: 'http://169.254.169.254/latest', ContentSHA256: '2' },
            { Type: 'image_url', MimeType: 'image/png', Content: 'javascript:alert(1)', ContentSHA256: '3' },
            { Type: 'image_url', MimeType: '   ', Content: 'https://cdn.example.com/a.png', ContentSHA256: '4' },
            { Type: 'image_url', MimeType: 'image/png', Content: 'gs://bucket/ok.png', ContentSHA256: '5' },
        ]);
        expect(filtered).toEqual([{ Type: 'image', MimeType: 'image/png', URI: 'gs://bucket/ok.png' }]);

        // Permanent failure helper does not false-positive on transient HTTP 404
        expect(IsPermanentDecisionFailure('HTTP 404: endpoint resource was not found')).toBe(false);
        expect(IsPermanentDecisionFailure('No Decision model candidates found for prompt')).toBe(true);
        expect(IsPermanentDecisionFailure("LLMDecision's chat prompt 'Missing' was not found")).toBe(true);

        // Prototype-pollution keys stripped in MergeDecisionConfigLayers and safe in SummarizeDecisionAnswer
        const merged = MergeDecisionConfigLayers(JSON.parse('{"__proto__":{"polluted":true},"MinTagProbability":0.6}'));
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(merged.MinTagProbability).toBe(0.6);
        const choiceSummary = SummarizeDecisionAnswer(
            { Kind: 'Choice', Value: 'toString', Probabilities: { a: 0.9 }, Confidence: 0.9 },
            { Kind: 'Choice', Instructions: 'pick', Options: [{ Value: 'a', Description: 'A' }, { Value: 'b', Description: 'B' }] },
            0.5,
        );
        expect(choiceSummary.Probability).toBe(0);

        // Duplicate Choice option values & out-of-range probability rejected
        setupMetadataMocks({
            sourceConfig: {
                DecisionTaxonomy: {
                    AttributeQuestions: [
                        {
                            Name: 'Dup',
                            Question: {
                                Kind: 'Choice',
                                Instructions: 'Pick',
                                Options: [
                                    { Value: 'same', Description: 'First' },
                                    { Value: 'same', Description: 'Second' },
                                ],
                            },
                        },
                    ],
                },
            },
        });
        const classifier = new TestableDecisionTaxonomyClassifier();
        await expect(classifier.Classify(makeRequest({ Text: 'hi' }))).rejects.toThrow(FatalStageError);

        setupMetadataMocks({ sourceConfig: { DecisionTaxonomy: { MinTagProbability: 1.5 } } });
        await expect(classifier.Classify(makeRequest({ Text: 'hi' }))).rejects.toThrow(FatalStageError);
    });

    it('forwards request.Provider to AIDecisionParams.provider and handles typed non-string Parameters cleanly', async () => {
        setupMetadataMocks({ sourceConfig: { DecisionTaxonomy: {} } });
        const customProvider = { RunView: async () => ({ Success: true, Results: [] }) } as unknown as IMetadataProvider;
        const classifier = new TestableDecisionTaxonomyClassifier();
        classifier.NextResult = {
            success: true,
            Answers: { tag__0: { Kind: 'Likelihood', Probability: 0.9 } },
            promptRun: { ID: PROMPT_RUN_ID } as never,
        } as unknown as AIDecisionRunResult;

        await classifier.Classify(
            makeRequest({
                Text: 'Cloud guide',
                Provider: customProvider,
                Parameters: {
                    CheckContentValidity: false,
                    PersistTriageAttributes: true,
                    DecisionTimeoutMS: 5000,
                    DecisionTaxonomy: { MinTagProbability: 0.7 },
                } as unknown as Record<string, string>,
            }),
        );

        expect(classifier.CapturedParams[0].provider).toBe(customProvider);
        expect(classifier.CapturedParams[0].timeoutMS).toBe(5000);
        expect(classifier.CapturedParams[0].Questions['__valid_content']).toBeUndefined();
    });

    it('matches primary slug Tag.Name against governed DisplayName in StartShadow comparison and prefers credentialed preview candidate', async () => {
        const MODEL_NO_CRED = '44444444-4444-4444-8444-444444444448';
        const MODEL_WITH_CRED = '44444444-4444-4444-8444-444444444449';
        setupMetadataMocks({ sourceConfig: { DecisionTaxonomy: { CheckContentValidity: false } } });
        const savedComments: string[] = [];
        const mockPromptRun = {
            ID: PROMPT_RUN_ID,
            RunName: '',
            Comments: '',
            Save: async () => {
                savedComments.push(mockPromptRun.Comments);
                return true;
            },
        };
        const classifier = new TestableDecisionTaxonomyClassifier();
        classifier.NextResult = {
            success: true,
            Answers: {
                tag__0: { Kind: 'Likelihood', Probability: 0.1 },
                tag__1: { Kind: 'Likelihood', Probability: 0.92 }, // slug 'product-demo', DisplayName 'Product Demo'
                tag__2: { Kind: 'Likelihood', Probability: 0.1 },
            },
            promptRun: mockPromptRun as never,
        } as unknown as AIDecisionRunResult;
        const origCreate = classifier['CreateDecisionRunner'].bind(classifier);
        classifier['CreateDecisionRunner'] = () => ({
            ...origCreate(),
            WaitForPendingPromptRunSaves: async () => undefined,
            PreviewModelSelection: () => [
                { ModelID: MODEL_NO_CRED, ModelName: 'Unconfigured Multimodal', VendorName: 'Other', DriverClass: 'TestMultimodalDecisionDriver', HasCredentials: false },
                { ModelID: MODEL_WITH_CRED, ModelName: 'Gemini Decision 1', VendorName: 'Google', DriverClass: 'TestMultimodalDecisionDriver', HasCredentials: true },
            ],
        } as unknown as AIDecisionRunner);

        const handle = await classifier.StartShadow(
            makeRequest({
                Media: [{ Type: 'image_url', MimeType: 'image/png', Content: 'data:image/png;base64,QUFB', ContentSHA256: 'h' }],
            }),
        );
        expect(handle).not.toBeNull();
        expect(classifier.CapturedParams[0].override).toEqual({ modelId: MODEL_WITH_CRED, vendorId: VENDOR_ID });
        // ManagedPromptClassifier emits slug 'product-demo' with no TagID; DecisionTaxonomy emits 'Product Demo' with TagID.
        await handle!.Record({ Tags: [{ Name: 'product-demo', Score: 0.85 }], IsValidContent: true });

        const parsed = JSON.parse(savedComments[0]) as {
            Shadow: { Comparison: { Agreed: boolean; Details: { Overlap: number; Jaccard: number } } };
        };
        expect(parsed.Shadow.Comparison.Agreed).toBe(true);
        expect(parsed.Shadow.Comparison.Details.Overlap).toBe(1);
        expect(parsed.Shadow.Comparison.Details.Jaccard).toBe(1);
    });

    it('rejects overly long persisted triage.<Key> names and trims triage keys', async () => {
        setupMetadataMocks({
            sourceConfig: {
                DecisionTaxonomy: {
                    PersistTriageAttributes: true,
                    TriageQuestions: [
                        { Key: 'k'.repeat(95), Question: { Kind: 'Likelihood', Instructions: 'Check?' } },
                    ],
                },
            },
        });
        const classifier = new TestableDecisionTaxonomyClassifier();
        await expect(classifier.Classify(makeRequest({ Text: 'hi' }))).rejects.toThrow(FatalStageError);
    });
});
