import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { DecisionAnswer } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import { AIDecisionParams, AIDecisionRunner, type AIDecisionRunResult } from '@memberjunction/ai-prompts';
import { KnowledgeHubMetadataEngine, type MJContentSourceEntity, type MJContentTypeEntity, type MJTagEntity } from '@memberjunction/core-entities';
import { TagEngine } from '@memberjunction/tag-engine';
import { FatalStageError, type ClassifyRequest, type GraphExtractionMediaBlock } from '@memberjunction/content-pipeline-base';
import {
    ConvertMediaBlocksToDecisionMedia,
    DECISION_TAXONOMY_CLASSIFIER,
    DecisionTaxonomyClassifier,
    ParseDecisionTaxonomyConfig,
} from '../DecisionTaxonomyClassifier.js';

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
});
