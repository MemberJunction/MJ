import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageGenerationResult, ModelUsage } from '@memberjunction/ai';
import type { BaseEntity, IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import {
    CreateImageMediaProjectSpec,
    ValidateMediaProjectSpec,
    type MediaBrandKitCandidate,
} from '@memberjunction/artifacts-core';

const {
    mockStoreFile,
    mockLinkFileToEntityRecord,
    mockReadStoredFileWithType,
    mockBrandKitEngine,
} = vi.hoisted(() => ({
    mockStoreFile: vi.fn(),
    mockLinkFileToEntityRecord: vi.fn(),
    mockReadStoredFileWithType: vi.fn(),
    mockBrandKitEngine: {
        Config: vi.fn().mockResolvedValue(undefined),
        BrandKits: [] as Array<{ ID: string; Name: string }>,
        GetKitsForCompany: vi.fn(() => []),
        ResolveBrandKit: vi.fn(),
    },
}));

vi.mock('../storage.js', () => ({
    StoreFile: mockStoreFile,
    LinkFileToEntityRecord: mockLinkFileToEntityRecord,
    ReadStoredFileWithType: mockReadStoredFileWithType,
    IsTerminalStorageError: vi.fn(() => false),
    VerifyDurableStorageAvailable: vi.fn().mockResolvedValue({ Available: true }),
}));

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        BrandKitEngine: {
            get Instance() {
                return mockBrandKitEngine;
            },
        },
    };
});

import {
    BuildImageRecipeKey,
    ComputeImageRenditionInputDigest,
    EnrichImagePromptWithBrandKit,
    ImageProductionEngine,
} from '../image/image-production-engine.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ARTIFACT_ID = '22222222-2222-4222-8222-222222222222';
const VERSION_ID = '33333333-3333-4333-8333-333333333333';
const FILE_ID_1 = '44444444-4444-4444-8444-444444444444';
const FILE_ID_2 = '55555555-5555-4555-8555-555555555555';
const MASK_FILE_ID = '66666666-6666-4666-8666-666666666666';
const RENDITION_ID_1 = '77777777-7777-4777-8777-777777777777';
const KIT_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KIT_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

// Valid minimal PNG header with 1536x864 IHDR dimensions
function createPngWithDimensions(width: number, height: number): Buffer {
    const buf = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.writeUInt32BE(13, 8);
    buf.write('IHDR', 12, 'ascii');
    buf.writeUInt32BE(width, 16);
    buf.writeUInt32BE(height, 20);
    return buf;
}

function makeBrandKitCandidate(id: string, name: string, primaryHex: string): MediaBrandKitCandidate {
    return {
        Status: 'Active',
        IsActive: true,
        BrandKit: { ID: id, Name: name },
        Style: {
            Palette: [
                { Name: 'primary', Value: primaryHex, Usage: 'Primary brand color' },
                { Name: 'accent', Value: '#0F766E', Usage: 'Accent color' },
                { Name: 'background', Value: '#FFFFFF', Usage: 'Surface' },
            ],
            Typography: [{ Role: 'Headline', FontFamily: 'Plus Jakarta Sans', Weight: 700 }],
        },
        NeverInvent: ['customer logos', 'unverified ARR figures'],
    } as unknown as MediaBrandKitCandidate;
}

interface MockRenditionRow {
    ID: string;
    SourceArtifactVersionID: string;
    RecipeKey: string;
    InputDigest: string;
    FileID: string | null;
    Status: string;
    MediaKind: string;
    Format: string | null;
    Width: number | null;
    Height: number | null;
    SizeBytes: number | null;
    RequestedByUserID: string;
    ActualCost: number | null;
    ContainsRestrictedData: boolean;
    DataPolicyJSON: string | null;
    EvidenceJSON: string | null;
    ErrorMessage: string | null;
    StartedAt: Date | null;
    CompletedAt: Date | null;
}

function buildMockProvider(renditions: MockRenditionRow[]): IMetadataProvider {
    let counter = 1;
    return {
        RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Artifact Renditions') {
                const filter = params.ExtraFilter ?? '';
                const matched = renditions.filter(
                    (r) =>
                        filter.includes(r.SourceArtifactVersionID) &&
                        filter.includes(`RecipeKey='${r.RecipeKey}'`) &&
                        filter.includes(`InputDigest='${r.InputDigest}'`),
                );
                return { Success: true, Results: matched };
            }
            if (params.EntityName === 'MJ: AI Prompt Runs') {
                return { Success: true, Results: [{ ID: 'prompt-run-1', Cost: 0.08 }] };
            }
            return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async <T extends BaseEntity>(entityName: string) => {
            if (entityName !== 'MJ: Artifact Renditions') {
                throw new Error(`Unexpected entity ${entityName}`);
            }
            const state: Record<string, unknown> = {
                ID: counter === 1 ? RENDITION_ID_1 : `77777777-7777-4777-8777-77777777777${counter}`,
                LatestResult: { Success: true, CompleteMessage: '' },
                NewRecord: vi.fn(() => {
                    counter++;
                }),
                Load: vi.fn(async (id: string) => {
                    const found = renditions.find((r) => r.ID === id);
                    if (!found) return false;
                    Object.assign(state, found);
                    return true;
                }),
                Save: vi.fn(async () => {
                    const row = { ...state } as unknown as MockRenditionRow;
                    const idx = renditions.findIndex((r) => r.ID === row.ID);
                    if (idx >= 0) {
                        renditions[idx] = row;
                    } else {
                        renditions.push(row);
                    }
                    return true;
                }),
            };
            return new Proxy(state, {
                get(target, prop) {
                    return target[prop as string];
                },
                set(target, prop, value) {
                    target[prop as string] = value;
                    return true;
                },
            }) as unknown as T;
        }),
    } as unknown as IMetadataProvider;
}

describe('ImageProductionEngine', () => {
    const contextUser = { ID: USER_ID, Name: 'Designer', Email: 'designer@example.com' } as UserInfo;

    beforeEach(() => {
        vi.clearAllMocks();
        mockStoreFile.mockResolvedValue(FILE_ID_1);
        mockLinkFileToEntityRecord.mockResolvedValue(true);
    });

    it('returns structured BrandKitSelectionRequired with zero spend when >1 active kits exist and none is pinned', async () => {
        const spec = CreateImageMediaProjectSpec('img-proj-1', 'Hero Visual', {
            Objective: 'Launch campaign hero',
            Audience: 'Enterprise architects',
            Subject: 'Modular data platform diagram',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });

        const runGenSpy = vi.fn();
        const runEditSpy = vi.fn();
        const result = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: buildMockProvider([]),
            Prompt: 'Editorial architectural hero visual',
            ActiveBrandKits: [
                makeBrandKitCandidate(KIT_A_ID, 'Acme Primary', '#1E3A8A'),
                makeBrandKitCandidate(KIT_B_ID, 'Acme Labs', '#7C3AED'),
            ],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: runEditSpy },
        });

        expect(result.Success).toBe(false);
        expect(result.BrandKitSelectionRequired).toBe(true);
        expect(result.BrandKitCandidates).toHaveLength(2);
        expect(runGenSpy).not.toHaveBeenCalled();
        expect(runEditSpy).not.toHaveBeenCalled();
        expect(mockStoreFile).not.toHaveBeenCalled();
    });

    it('auto-applies single active Brand Kit, uploads PNG directly to MJ: Files (zero base64), upserts idempotent rendition, links sidecars, and reuses cached rendition', async () => {
        const renditions: MockRenditionRow[] = [];
        const provider = buildMockProvider(renditions);
        const pngBytes = createPngWithDimensions(1536, 864);
        const spec = CreateImageMediaProjectSpec('img-proj-2', 'Product Hero', {
            Objective: 'Showcase analytics studio',
            Audience: 'Data leaders',
            Subject: 'Clean studio workspace',
            StylePreset: 'product-hero',
            AspectRatio: '16:9',
            OutputFormat: 'png',
            NegativePrompt: 'cluttered text',
        });

        const imgRes = new ImageGenerationResult(true, new Date(), new Date());
        imgRes.images = [{ data: pngBytes, format: 'png', width: 1536, height: 864 }];
        imgRes.revisedPrompt = 'Enriched editorial product hero';
        imgRes.usage = ModelUsage.ForMedia('Images', 0, 1);

        const runGenSpy = vi.fn().mockResolvedValue({
            Success: true,
            ImageResult: imgRes,
            PromptRunID: 'prompt-run-1',
            ModelID: 'model-gemini-image',
            ModelName: 'GeminiImage',
            DriverClass: 'GeminiImageGenerator',
            ExecutionTimeMS: 420,
        });

        const first = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Create a hero visual for our analytics studio',
            ActiveBrandKits: [makeBrandKitCandidate(KIT_A_ID, 'Single Active Kit', '#1E3A8A')],
            Sidecars: [{ FileID: MASK_FILE_ID }],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });

        expect(first.Success, first.ErrorMessage).toBe(true);
        expect(first.BrandKitPolicy?.Mode).toBe('auto-applied');
        expect(first.Variants).toHaveLength(1);
        expect(first.CacheHits).toBe(0);
        expect(runGenSpy).toHaveBeenCalledOnce();
        // Verify Brand Kit prompt enrichment reached AIImageGenerationRunner
        const runnerCall = runGenSpy.mock.calls[0][0];
        expect(runnerCall.prompt.toLowerCase()).toContain('#1e3a8a');
        expect(runnerCall.prompt).toContain('customer logos');
        expect(runnerCall.negativePrompt).toContain('cluttered text');

        // Verify direct MJ: Files storage + idempotent rendition row + sidecar link
        expect(mockStoreFile).toHaveBeenCalledWith(
            expect.objectContaining({
                Content: pngBytes,
                MimeType: 'image/png',
                ArtifactID: ARTIFACT_ID,
            }),
        );
        expect(renditions).toHaveLength(1);
        expect(renditions[0]).toMatchObject({
            SourceArtifactVersionID: VERSION_ID,
            RecipeKey: BuildImageRecipeKey('16:9', 'png'),
            FileID: FILE_ID_1,
            MediaKind: 'Image',
            Status: 'Ready',
            Width: 1536,
            Height: 864,
            Format: 'png',
            SizeBytes: pngBytes.byteLength,
        });
        expect(mockLinkFileToEntityRecord).toHaveBeenCalledWith(
            expect.objectContaining({
                FileID: MASK_FILE_ID,
                EntityName: 'MJ: Artifact Renditions',
                RecordID: RENDITION_ID_1,
            }),
        );

        // Verify spec updates & strict zero-base64 validation
        expect(Object.keys(first.Spec.Image.IterationsById)).toHaveLength(1);
        expect(Object.keys(first.Spec.Image.VariantsById)).toHaveLength(1);
        expect(first.Spec.BrandKitID).toBe(KIT_A_ID);
        expect(ValidateMediaProjectSpec(first.Spec).Valid).toBe(true);
        expect(JSON.stringify(first.Spec)).not.toContain('data:image/');

        // Second identical invocation hits idempotent rendition cache with 0 additional runner calls
        const second = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: first.Spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Create a hero visual for our analytics studio',
            ActiveBrandKits: [makeBrandKitCandidate(KIT_A_ID, 'Single Active Kit', '#1E3A8A')],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(second.Success).toBe(true);
        expect(second.CacheHits).toBe(1);
        expect(runGenSpy).toHaveBeenCalledOnce();
    });

    it('supports RunImageEdit for inpaint/variation and falls back to WCAG neutral theme when 0 kits exist', async () => {
        const renditions: MockRenditionRow[] = [];
        const provider = buildMockProvider(renditions);
        const sourceBytes = createPngWithDimensions(1024, 1024);
        const editedBytes = createPngWithDimensions(1024, 1024);
        mockReadStoredFileWithType.mockResolvedValue({ Bytes: sourceBytes, ContentType: 'image/png' });
        mockStoreFile.mockResolvedValue(FILE_ID_2);

        const spec = CreateImageMediaProjectSpec('img-proj-3', 'Square Illustration', {
            Objective: 'Icon illustration',
            Audience: 'Developers',
            Subject: 'Workflow graph',
            StylePreset: 'illustration',
            AspectRatio: '1:1',
            OutputFormat: 'png',
        });
        spec.Image.VariantsById['var-src'] = {
            VariantID: 'var-src',
            IterationID: 'iter-0',
            FileID: FILE_ID_1,
            Width: 1024,
            Height: 1024,
            Format: 'png',
            IsSelected: true,
            IsPublished: false,
        };

        const editImgRes = new ImageGenerationResult(true, new Date(), new Date());
        editImgRes.images = [{ data: editedBytes, format: 'png', width: 1024, height: 1024 }];
        const runEditSpy = vi.fn().mockResolvedValue({
            Success: true,
            ImageResult: editImgRes,
            PromptRunID: 'prompt-run-edit',
            ModelID: 'model-openai-image',
            ModelName: 'OpenAIImage',
            DriverClass: 'OpenAIImageGenerator',
            ExecutionTimeMS: 300,
        });

        const res = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Replace the top-right badge with a teal check mark',
            EditMode: 'inpaint',
            SourceVariantID: 'var-src',
            MaskFileID: MASK_FILE_ID,
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: vi.fn(), RunImageEdit: runEditSpy },
        });

        expect(res.Success, res.ErrorMessage).toBe(true);
        expect(res.BrandKitPolicy?.Mode).toBe('neutral-fallback');
        expect(res.BrandKitNotice).toContain('Neutral Editorial');
        expect(runEditSpy).toHaveBeenCalledOnce();
        expect(runEditSpy.mock.calls[0][0].image).toEqual(sourceBytes);
        expect(runEditSpy.mock.calls[0][0].mask).toEqual(sourceBytes);
        expect(res.Variants[0].RecipeKey).toBe('image-1x1-png-inpaint');
        expect(ComputeImageRenditionInputDigest({
            Prompt: 'A',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
            EditMode: 'generate',
        })).toMatch(/^[0-9a-f]{64}$/);
        expect(
            EnrichImagePromptWithBrandKit('Hello', spec.Image.CreativeBrief, res.BrandKitPolicy!).EnrichedPrompt,
        ).toContain('#1e3a8a');
    });

    it('honors AbortSignal cancellation before invoking runner', async () => {
        const controller = new AbortController();
        controller.abort();
        const runGenSpy = vi.fn();
        const spec = CreateImageMediaProjectSpec('img-proj-4', 'Cancelled', {
            Objective: 'Test cancel',
            Audience: 'Team',
            Subject: 'Test',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });

        const res = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Prompt: 'Should not run',
            CancellationToken: controller.signal,
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(res.Success).toBe(false);
        expect(res.Cancelled).toBe(true);
        expect(runGenSpy).not.toHaveBeenCalled();
    });
});
