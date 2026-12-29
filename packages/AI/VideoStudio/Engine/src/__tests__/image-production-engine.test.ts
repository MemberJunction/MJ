import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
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
    DetectImageDimensions,
    DetectImageFormatFromBytes,
    EnrichImagePromptWithBrandKit,
    ImageProductionEngine,
    ParseImageDimensionsFromBytes,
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
const KIT_VER_1_ID = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const KIT_VER_2_ID = '22222222-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

// Valid minimal PNG header with explicit IHDR dimensions
function createPngWithDimensions(width: number, height: number): Buffer {
    const buf = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.writeUInt32BE(13, 8);
    buf.write('IHDR', 12, 'ascii');
    buf.writeUInt32BE(width, 16);
    buf.writeUInt32BE(height, 20);
    return buf;
}

// Valid minimal JPEG header with SOF0 dimensions
function createJpegWithDimensions(width: number, height: number): Buffer {
    const buf = Buffer.alloc(20);
    buf[0] = 0xff;
    buf[1] = 0xd8; // SOI
    buf[2] = 0xff;
    buf[3] = 0xc0; // SOF0
    buf.writeUInt16BE(11, 4); // segment length
    buf[6] = 8; // precision
    buf.writeUInt16BE(height, 7);
    buf.writeUInt16BE(width, 9);
    buf[11] = 3; // components
    buf[18] = 0xff;
    buf[19] = 0xd9; // EOI
    return buf;
}

// Valid minimal WebP VP8X header with 24-bit width/height
function createWebpVp8xWithDimensions(width: number, height: number): Buffer {
    const buf = Buffer.alloc(30);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(22, 4);
    buf.write('WEBP', 8, 'ascii');
    buf.write('VP8X', 12, 'ascii');
    buf.writeUInt32LE(10, 16);
    const wMinus1 = width - 1;
    const hMinus1 = height - 1;
    buf[24] = wMinus1 & 0xff;
    buf[25] = (wMinus1 >> 8) & 0xff;
    buf[26] = (wMinus1 >> 16) & 0xff;
    buf[27] = hMinus1 & 0xff;
    buf[28] = (hMinus1 >> 8) & 0xff;
    buf[29] = (hMinus1 >> 16) & 0xff;
    return buf;
}

// Valid minimal WebP VP8L header
function createWebpVp8lWithDimensions(width: number, height: number): Buffer {
    const buf = Buffer.alloc(25);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(17, 4);
    buf.write('WEBP', 8, 'ascii');
    buf.write('VP8L', 12, 'ascii');
    buf.writeUInt32LE(5, 16);
    buf[20] = 0x2f;
    const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
    buf.writeUInt32LE(bits >>> 0, 21);
    return buf;
}

// Valid minimal WebP VP8 (lossy) header
function createWebpVp8WithDimensions(width: number, height: number): Buffer {
    const buf = Buffer.alloc(30);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(22, 4);
    buf.write('WEBP', 8, 'ascii');
    buf.write('VP8 ', 12, 'ascii');
    buf.writeUInt32LE(10, 16);
    buf[23] = 0x9d;
    buf[24] = 0x01;
    buf[25] = 0x2a;
    buf.writeUInt16LE(width & 0x3fff, 26);
    buf.writeUInt16LE(height & 0x3fff, 28);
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
                const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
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
            }),
        );
        expect(mockStoreFile.mock.calls[0]?.[0]?.ArtifactID).toBeUndefined();
        expect(mockLinkFileToEntityRecord).toHaveBeenCalledWith(
            expect.objectContaining({
                FileID: FILE_ID_1,
                EntityName: 'MJ: Artifacts',
                RecordID: ARTIFACT_ID,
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

    it('enforces AvoidSubjects, AllowSyntheticPeople=false, and NegativePrompt in BOTH generate and edit modes and in positive prompt text (F-2)', async () => {
        const renditions: MockRenditionRow[] = [];
        const provider = buildMockProvider(renditions);
        const pngBytes = createPngWithDimensions(1024, 1024);

        const kitWithPolicy = {
            ...makeBrandKitCandidate(KIT_A_ID, 'Strict Brand', '#1E3A8A'),
            GenerationPolicy: {
                AllowGeneratedImages: true,
                AllowSyntheticPeople: false,
                AvoidSubjects: ['competitor logos', 'stock watermarks'],
            },
        } as unknown as MediaBrandKitCandidate;

        const spec = CreateImageMediaProjectSpec('img-f2', 'Strict Guardrail', {
            Objective: 'Product launch visual',
            Audience: 'Buyers',
            Subject: 'Studio workspace',
            StylePreset: 'editorial',
            AspectRatio: '1:1',
            OutputFormat: 'png',
            NegativePrompt: 'neon clutter',
        });

        const imgRes = new ImageGenerationResult(true, new Date(), new Date());
        imgRes.images = [{ data: pngBytes, format: 'png' }];
        const runGenSpy = vi.fn().mockResolvedValue({
            Success: true,
            ImageResult: imgRes,
            PromptRunID: 'pr-f2-gen',
            ModelID: 'm-1',
            ModelName: 'OpenAIImage',
            DriverClass: 'OpenAIImageGenerator',
            ExecutionTimeMS: 100,
        });
        const runEditSpy = vi.fn().mockResolvedValue({
            Success: true,
            ImageResult: imgRes,
            PromptRunID: 'pr-f2-edit',
            ModelID: 'm-1',
            ModelName: 'FLUXImage',
            DriverClass: 'FLUXImageGenerator',
            ExecutionTimeMS: 100,
        });

        // Generate mode
        const genRes = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Create a minimalist architectural studio banner',
            Seed: 7,
            ActiveBrandKits: [kitWithPolicy],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: runEditSpy },
        });
        expect(genRes.Success, genRes.ErrorMessage).toBe(true);
        expect(runGenSpy).toHaveBeenCalledOnce();
        const genParams = runGenSpy.mock.calls[0][0];
        expect(genParams.negativePrompt).toContain('competitor logos');
        expect(genParams.negativePrompt).toContain('synthetic people');
        expect(genParams.negativePrompt).toContain('neon clutter');
        // Positive prompt also carries prohibitions so OpenAI/FLUX drivers enforce them on failover
        expect(genParams.prompt).toContain('competitor logos');
        expect(genParams.prompt).toContain('synthetic people');
        expect(genParams.prompt).toContain('neon clutter');
        // F-10: Seed is forwarded to RunImageGeneration
        expect(genParams.seed).toBe(7);

        // Edit mode (restyle)
        const editRes = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Restyle with warmer wood accents',
            EditMode: 'restyle',
            SourceImage: pngBytes,
            ActiveBrandKits: [kitWithPolicy],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: runEditSpy },
        });
        expect(editRes.Success, editRes.ErrorMessage).toBe(true);
        expect(runEditSpy).toHaveBeenCalledOnce();
        const editParams = runEditSpy.mock.calls[0][0];
        expect(editParams.negativePrompt).toContain('competitor logos');
        expect(editParams.negativePrompt).toContain('synthetic people');
        expect(editParams.negativePrompt).toContain('neon clutter');
        expect(editParams.prompt).toContain('competitor logos');
        expect(editParams.prompt).toContain('synthetic people');
        expect(editParams.prompt).toContain('neon clutter');
    });

    it('fails closed with zero runner calls when BrandKitEngine.Config throws or an active kit fails to resolve (F-3)', async () => {
        const provider = buildMockProvider([]);
        const runGenSpy = vi.fn();
        const spec = CreateImageMediaProjectSpec('img-f3', 'Brand Failure', {
            Objective: 'Test',
            Audience: 'Team',
            Subject: 'Banner',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        }, { BrandKitID: KIT_A_ID });

        // Case 1: BrandKitEngine.Config throws
        mockBrandKitEngine.Config.mockRejectedValueOnce(new Error('DB timeout loading Brand Kits'));
        const errRes = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Should abort cleanly',
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(errRes.Success).toBe(false);
        expect(errRes.ErrorMessage).toContain('DB timeout loading Brand Kits');
        expect(runGenSpy).not.toHaveBeenCalled();

        // Case 2: 2 active kits exist, second kit resolves to null => must NOT silently auto-apply kit 1!
        mockBrandKitEngine.Config.mockResolvedValueOnce(undefined);
        mockBrandKitEngine.BrandKits = [
            { ID: KIT_A_ID, Name: 'Kit A' },
            { ID: KIT_B_ID, Name: 'Kit B' },
        ];
        mockBrandKitEngine.ResolveBrandKit
            .mockResolvedValueOnce(makeBrandKitCandidate(KIT_A_ID, 'Kit A', '#1E3A8A'))
            .mockResolvedValueOnce(null);

        const partialSpec = CreateImageMediaProjectSpec('img-f3-b', 'Partial Resolve', {
            Objective: 'Test',
            Audience: 'Team',
            Subject: 'Banner',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        const nullRes = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: partialSpec,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Must fail closed',
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(nullRes.Success).toBe(false);
        expect(nullRes.ErrorMessage).toContain('Kit B');
        expect(runGenSpy).not.toHaveBeenCalled();
    });

    it('hashes SourceImage, MaskImage, ReferenceImages, and PromptID into InputDigest so different inputs never collide in cache (F-4)', async () => {
        const renditions: MockRenditionRow[] = [];
        const provider = buildMockProvider(renditions);
        const outPng = createPngWithDimensions(1024, 1024);
        const imgRes = new ImageGenerationResult(true, new Date(), new Date());
        imgRes.images = [{ data: outPng, format: 'png' }];

        const runGenSpy = vi.fn().mockResolvedValue({
            Success: true,
            ImageResult: imgRes,
            PromptRunID: 'pr-f4-gen',
            ModelID: 'm-1',
            ModelName: 'GeminiImage',
            DriverClass: 'GeminiImageGenerator',
            ExecutionTimeMS: 100,
        });
        const runEditSpy = vi.fn().mockResolvedValue({
            Success: true,
            ImageResult: imgRes,
            PromptRunID: 'pr-f4-edit',
            ModelID: 'm-1',
            ModelName: 'GeminiImage',
            DriverClass: 'GeminiImageGenerator',
            ExecutionTimeMS: 100,
        });

        const spec = CreateImageMediaProjectSpec('img-f4', 'Digest Test', {
            Objective: 'Restyle',
            Audience: 'Team',
            Subject: 'Logo',
            StylePreset: 'editorial',
            AspectRatio: '1:1',
            OutputFormat: 'png',
        });

        // Restyle SourceImage A then SourceImage B with identical prompt => MUST NOT cache-hit!
        const srcA = Buffer.concat([createPngWithDimensions(512, 512), Buffer.from('IMAGE-A')]);
        const srcB = Buffer.concat([createPngWithDimensions(512, 512), Buffer.from('IMAGE-B')]);

        const editA = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Apply watercolor texture',
            EditMode: 'restyle',
            SourceImage: srcA,
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: runEditSpy },
        });
        const editB = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: editA.Spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Apply watercolor texture',
            EditMode: 'restyle',
            SourceImage: srcB,
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: runEditSpy },
        });

        expect(editA.Success).toBe(true);
        expect(editB.Success).toBe(true);
        expect(editB.CacheHits).toBe(0);
        expect(editA.Variants[0].InputDigest).not.toBe(editB.Variants[0].InputDigest);
        expect(runEditSpy).toHaveBeenCalledTimes(2);

        // Changing MaskImage only => fresh edit call
        const mask1 = Buffer.from('MASK-1');
        const mask2 = Buffer.from('MASK-2');
        const inpaint1 = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Fill masked region',
            EditMode: 'inpaint',
            SourceImage: srcA,
            MaskImage: mask1,
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: runEditSpy },
        });
        const inpaint2 = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Fill masked region',
            EditMode: 'inpaint',
            SourceImage: srcA,
            MaskImage: mask2,
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: runEditSpy },
        });
        expect(inpaint1.Variants[0].InputDigest).not.toBe(inpaint2.Variants[0].InputDigest);
        expect(inpaint2.CacheHits).toBe(0);
        expect(runEditSpy).toHaveBeenCalledTimes(4);

        // Changing ReferenceImages or PromptID in generate mode => fresh generate calls
        const genRef1 = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Hero graphic',
            PromptID: 'prompt-A',
            ReferenceImages: [{ Data: Buffer.from('REF-1'), MimeType: 'image/png' }],
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: runEditSpy },
        });
        const genRef2 = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Hero graphic',
            PromptID: 'prompt-A',
            ReferenceImages: [{ Data: Buffer.from('REF-2'), MimeType: 'image/png' }],
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: runEditSpy },
        });
        const genPromptB = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Hero graphic',
            PromptID: 'prompt-B',
            ReferenceImages: [{ Data: Buffer.from('REF-2'), MimeType: 'image/png' }],
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: runEditSpy },
        });

        expect(genRef1.Variants[0].InputDigest).not.toBe(genRef2.Variants[0].InputDigest);
        expect(genRef2.Variants[0].InputDigest).not.toBe(genPromptB.Variants[0].InputDigest);
        expect(runGenSpy).toHaveBeenCalledTimes(3);
    });

    it('detects magic bytes, parses PNG/JPEG/WebP/SVG dimensions, transcodes mismatched raster formats, and rejects raster output for SVG (F-5)', async () => {
        // Pure dimension & magic-byte parsing verification across PNG, JPEG, WebP (VP8X/VP8L/VP8), SVG
        const jpeg640x360 = createJpegWithDimensions(640, 360);
        const vp8x800x450 = createWebpVp8xWithDimensions(800, 450);
        const vp8l512x256 = createWebpVp8lWithDimensions(512, 256);
        const vp8320x240 = createWebpVp8WithDimensions(320, 240);
        const svg720x405 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 405"><rect width="720" height="405"/></svg>', 'utf8');

        expect(DetectImageFormatFromBytes(jpeg640x360)).toBe('jpeg');
        expect(ParseImageDimensionsFromBytes(jpeg640x360)).toEqual({ Width: 640, Height: 360 });
        expect(DetectImageFormatFromBytes(vp8x800x450)).toBe('webp');
        expect(ParseImageDimensionsFromBytes(vp8x800x450)).toEqual({ Width: 800, Height: 450 });
        expect(DetectImageDimensions(vp8l512x256, 'webp', '16:9')).toEqual({ Width: 512, Height: 256 });
        expect(DetectImageDimensions(vp8320x240, 'webp', '16:9')).toEqual({ Width: 320, Height: 240 });
        expect(DetectImageFormatFromBytes(svg720x405)).toBe('svg');
        expect(DetectImageDimensions(svg720x405, 'svg', '16:9')).toEqual({ Width: 720, Height: 405 });

        const renditions: MockRenditionRow[] = [];
        const provider = buildMockProvider(renditions);

        // Case 1: Provider returns JPEG bytes (format='jpeg') when PNG requested -> transcoder converts JPEG -> PNG
        const jpegImgRes = new ImageGenerationResult(true, new Date(), new Date());
        jpegImgRes.images = [{ data: jpeg640x360, format: 'jpeg' }];
        const transcoderSpy = vi.fn(async (_bytes: Buffer, srcFmt: string, targetFmt: 'png' | 'webp') => {
            expect(srcFmt).toBe('jpeg');
            expect(targetFmt).toBe('png');
            return createPngWithDimensions(640, 360);
        });

        const pngSpec = CreateImageMediaProjectSpec('img-f5-jpeg', 'JPEG Transcode', {
            Objective: 'Test',
            Audience: 'Team',
            Subject: 'Photo',
            StylePreset: 'photorealistic',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        const jpegToPng = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: pngSpec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Photo',
            ActiveBrandKits: [],
            ImageTranscoder: transcoderSpy,
            ImageRunner: {
                RunImageGeneration: vi.fn().mockResolvedValue({
                    Success: true,
                    ImageResult: jpegImgRes,
                    PromptRunID: 'pr-jpeg',
                    ModelID: 'm-gemini',
                    ModelName: 'GeminiImage',
                    DriverClass: 'GeminiImageGenerator',
                    ExecutionTimeMS: 90,
                }),
                RunImageEdit: vi.fn(),
            },
        });
        expect(jpegToPng.Success, jpegToPng.ErrorMessage).toBe(true);
        expect(transcoderSpy).toHaveBeenCalledOnce();
        expect(jpegToPng.Variants[0].Variant.Format).toBe('png');
        expect(jpegToPng.Variants[0].Variant.Width).toBe(640);
        expect(jpegToPng.Variants[0].Variant.Height).toBe(360);
        // Stored bytes must be real PNG magic bytes, NEVER raw JPEG stored under .png!
        const storedPngCall = mockStoreFile.mock.calls[0][0];
        expect(DetectImageFormatFromBytes(storedPngCall.Content)).toBe('png');
        expect(storedPngCall.MimeType).toBe('image/png');

        // Case 2: Provider returns PNG when WebP requested -> transcoded to real WebP with parsed VP8X dimensions
        mockStoreFile.mockClear();
        const pngImgRes = new ImageGenerationResult(true, new Date(), new Date());
        pngImgRes.images = [{ data: createPngWithDimensions(800, 450), format: 'png' }];
        const webpSpec = CreateImageMediaProjectSpec('img-f5-webp', 'WebP Output', {
            Objective: 'Test',
            Audience: 'Team',
            Subject: 'Banner',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'webp',
        });
        const pngToWebp = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: webpSpec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'WebP banner',
            ActiveBrandKits: [],
            ImageTranscoder: vi.fn(async () => vp8x800x450),
            ImageRunner: {
                RunImageGeneration: vi.fn().mockResolvedValue({
                    Success: true,
                    ImageResult: pngImgRes,
                    PromptRunID: 'pr-webp',
                    ModelID: 'm-openai',
                    ModelName: 'OpenAIImage',
                    DriverClass: 'OpenAIImageGenerator',
                    ExecutionTimeMS: 90,
                }),
                RunImageEdit: vi.fn(),
            },
        });
        expect(pngToWebp.Success, pngToWebp.ErrorMessage).toBe(true);
        expect(pngToWebp.Variants[0].Variant.Format).toBe('webp');
        expect(pngToWebp.Variants[0].Variant.Width).toBe(800);
        expect(pngToWebp.Variants[0].Variant.Height).toBe(450);
        expect(DetectImageFormatFromBytes(mockStoreFile.mock.calls[0][0].Content)).toBe('webp');
        expect(mockStoreFile.mock.calls[0][0].MimeType).toBe('image/webp');

        // Case 3: SVG OutputFormat is rejected BEFORE invoking paid image runner (0 runner calls, 0 uploads) (F-6)
        mockStoreFile.mockClear();
        const svgRunGenSpy = vi.fn();
        const svgSpec = CreateImageMediaProjectSpec('img-f5-svg', 'Vector SVG', {
            Objective: 'Test',
            Audience: 'Team',
            Subject: 'Icon',
            StylePreset: 'diagram-visual',
            AspectRatio: '16:9',
            OutputFormat: 'svg',
        });
        const svgRejected = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: svgSpec,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Vector icon',
            ActiveBrandKits: [],
            ImageRunner: {
                RunImageGeneration: svgRunGenSpy,
                RunImageEdit: vi.fn(),
            },
        });
        expect(svgRejected.Success).toBe(false);
        expect(svgRejected.ErrorMessage).toContain('OutputFormat "svg"');
        expect(svgRunGenSpy).not.toHaveBeenCalled();
        expect(mockStoreFile).not.toHaveBeenCalled();
    });

    it('switching from Brand Kit A to Brand Kit B leaves zero Kit A constraints in the paid prompt (F-2)', async () => {
        const renditions: MockRenditionRow[] = [];
        const provider = buildMockProvider(renditions);
        const pngBytes = createPngWithDimensions(1024, 1024);
        const imgRes = new ImageGenerationResult(true, new Date(), new Date());
        imgRes.images = [{ data: pngBytes, format: 'png' }];

        const kitA = {
            BrandKit: { ID: KIT_A_ID, Name: 'Brand Kit A', IsDefault: false },
            Style: {
                Colors: { Primary: '#112233', Accent: '#445566', Background: '#FFFFFF', Surface: '#F8FAFC', Text: '#0F172A' },
                Typography: { HeadingFont: 'KitA Sans', BodyFont: 'KitA Body' },
            },
            NeverInvent: ['KitA logo'],
            GenerationPolicy: {
                AllowGeneratedImages: true,
                AllowSyntheticPeople: false,
                AvoidSubjects: ['KitA-only-subject'],
                StylePrompt: 'KitA minimalist aesthetic',
            },
        } as unknown as MediaBrandKitCandidate;

        const kitB = {
            BrandKit: { ID: KIT_B_ID, Name: 'Brand Kit B', IsDefault: false },
            Style: {
                Colors: { Primary: '#AA1122', Accent: '#BB3344', Background: '#FFFDF8', Surface: '#F3EFE6', Text: '#1F1B18' },
                Typography: { HeadingFont: 'KitB Serif', BodyFont: 'KitB Sans' },
            },
            NeverInvent: ['KitB logo'],
            GenerationPolicy: {
                AllowGeneratedImages: true,
                AllowSyntheticPeople: true,
                AvoidSubjects: ['KitB-only-subject'],
                StylePrompt: 'KitB warm editorial aesthetic',
            },
        } as unknown as MediaBrandKitCandidate;

        const runGenSpy = vi.fn().mockResolvedValue({
            Success: true,
            ImageResult: imgRes,
            PromptRunID: 'pr-kit-switch',
            ModelID: 'm-1',
            ModelName: 'GeminiImage',
            DriverClass: 'GeminiImageGenerator',
            ExecutionTimeMS: 100,
        });

        const baseSpec = CreateImageMediaProjectSpec('img-f2-switch', 'Kit Switch Hero', {
            Objective: 'Launch banner',
            Audience: 'Buyers',
            Subject: 'Studio product render',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });

        // Turn 1: generate with KitA
        const resA = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: baseSpec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Hero visual',
            BrandKitID: KIT_A_ID,
            ActiveBrandKits: [kitA, kitB],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(resA.Success, resA.ErrorMessage).toBe(true);
        const promptA = String(runGenSpy.mock.calls[0][0].prompt);
        const negA = String(runGenSpy.mock.calls[0][0].negativePrompt ?? '');
        expect(promptA).toContain('KitA logo');
        expect(promptA).toContain('KitA-only-subject');
        expect(negA).toContain('KitA-only-subject');
        // Kit-derived constraints MUST NOT be persisted back into CreativeBrief.BrandConstraints
        expect(resA.Spec.Image.CreativeBrief.BrandConstraints).toBeUndefined();

        // Turn 2: switch to KitB on the Spec returned from Turn 1
        const resB = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: resA.Spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Hero visual',
            BrandKitID: KIT_B_ID,
            ActiveBrandKits: [kitA, kitB],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(resB.Success, resB.ErrorMessage).toBe(true);
        const promptB = String(runGenSpy.mock.calls[1][0].prompt);
        const negB = String(runGenSpy.mock.calls[1][0].negativePrompt ?? '');
        expect(promptB).toContain('KitB logo');
        expect(promptB).toContain('KitB-only-subject');
        expect(negB).toContain('KitB-only-subject');
        // Strictly ZERO KitA leakage in prompt or negative prompt!
        expect(promptB).not.toContain('KitA');
        expect(promptB).not.toContain('#112233');
        expect(negB).not.toContain('KitA');
    });

    it('resolves pinned BrandKitVersionID on request or spec and fails explicitly when pinned version does not exist (F-9)', async () => {
        const provider = buildMockProvider([]);
        const pngBytes = createPngWithDimensions(1024, 1024);
        const imgRes = new ImageGenerationResult(true, new Date(), new Date());
        imgRes.images = [{ data: pngBytes, format: 'png' }];
        const runGenSpy = vi.fn().mockResolvedValue({
            Success: true,
            ImageResult: imgRes,
            PromptRunID: 'pr-f9',
            ModelID: 'm-1',
            ModelName: 'GeminiImage',
            DriverClass: 'GeminiImageGenerator',
            ExecutionTimeMS: 80,
        });

        const kitV1 = {
            ...makeBrandKitCandidate(KIT_A_ID, 'Acme Kit', '#112233'),
            BrandKitVersion: { ID: KIT_VER_1_ID, VersionNumber: 1 },
        };
        const kitV2 = {
            ...makeBrandKitCandidate(KIT_A_ID, 'Acme Kit', '#998877'),
            BrandKitVersion: { ID: KIT_VER_2_ID, VersionNumber: 2 },
        };

        mockBrandKitEngine.Config.mockResolvedValue(undefined);
        mockBrandKitEngine.BrandKits = [{ ID: KIT_A_ID, Name: 'Acme Kit' }];
        mockBrandKitEngine.ResolveBrandKit.mockImplementation(
            async (opts: { brandKitId?: string; brandKitVersionId?: string }) => {
                if (opts.brandKitVersionId === KIT_VER_1_ID) return kitV1;
                if (opts.brandKitVersionId === 'missing-ver') return null;
                return kitV2;
            },
        );

        // Spec pins BrandKitVersionID = first version -> MUST resolve version 1 (#112233) and NOT overwrite with latest version!
        const specPinnedV1 = CreateImageMediaProjectSpec(
            'img-f9-spec',
            'Pinned V1',
            {
                Objective: 'Test',
                Audience: 'Team',
                Subject: 'Hero',
                StylePreset: 'editorial',
                AspectRatio: '1:1',
                OutputFormat: 'png',
            },
            { BrandKitID: KIT_A_ID, BrandKitVersionID: KIT_VER_1_ID },
        );

        const resV1 = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: specPinnedV1,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Hero visual',
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(resV1.Success, resV1.ErrorMessage).toBe(true);
        expect(mockBrandKitEngine.ResolveBrandKit).toHaveBeenCalledWith({
            brandKitId: KIT_A_ID,
            brandKitVersionId: KIT_VER_1_ID,
        });
        expect(runGenSpy.mock.calls[0][0].prompt.toLowerCase()).toContain('#112233');
        expect(runGenSpy.mock.calls[0][0].prompt.toLowerCase()).not.toContain('#998877');
        expect(resV1.Spec.BrandKitVersionID).toBe(KIT_VER_1_ID);

        // Missing pinned version fails explicitly with 0 additional runner calls
        const badRes = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: specPinnedV1,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Hero visual',
            BrandKitVersionID: 'missing-ver',
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(badRes.Success).toBe(false);
        expect(badRes.ErrorMessage).toContain('missing-ver');
        expect(runGenSpy).toHaveBeenCalledTimes(1);
    });

    it('returns a structured failure preserving PromptRunID, cost, and variant 1 when variant 2 fails during persistence (F-11)', async () => {
        const renditions: MockRenditionRow[] = [];
        const provider = buildMockProvider(renditions);
        const png1 = createPngWithDimensions(1024, 1024);
        const png2 = createPngWithDimensions(1024, 1024);

        const imgRes = new ImageGenerationResult(true, new Date(), new Date());
        imgRes.images = [
            { data: png1, format: 'png' },
            { data: png2, format: 'png' },
        ];
        const usage = ModelUsage.ForMedia('Images', 0, 2);
        usage.cost = 0.16;
        imgRes.usage = usage;

        // Variant 1 uploads cleanly; variant 2 throws a storage error!
        mockStoreFile
            .mockResolvedValueOnce(FILE_ID_1)
            .mockRejectedValueOnce(new Error('S3 PutObject 503 on variant 2'));

        const spec = CreateImageMediaProjectSpec('img-f11', 'Multi Variant', {
            Objective: 'Test partial failure',
            Audience: 'Team',
            Subject: 'Gallery',
            StylePreset: 'editorial',
            AspectRatio: '1:1',
            OutputFormat: 'png',
        });

        const result = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Two hero variants',
            VariantCount: 2,
            ActiveBrandKits: [],
            ImageRunner: {
                RunImageGeneration: vi.fn().mockResolvedValue({
                    Success: true,
                    ImageResult: imgRes,
                    PromptRunID: 'pr-f11-partial',
                    ModelID: 'm-gemini',
                    ModelName: 'GeminiImage',
                    DriverClass: 'GeminiImageGenerator',
                    ExecutionTimeMS: 250,
                }),
                RunImageEdit: vi.fn(),
            },
        });

        // Must NEVER throw; returns structured failure preserving PromptRunID, model, cost, and persisted variant 1!
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('S3 PutObject 503 on variant 2');
        expect(result.PromptRunID).toBe('pr-f11-partial');
        expect(result.ModelID).toBe('m-gemini');
        expect(result.ModelName).toBe('GeminiImage');
        expect(result.DriverClass).toBe('GeminiImageGenerator');
        expect(result.ActualCost).toBeCloseTo(0.16, 4);
        expect(result.Variants).toHaveLength(1);
        expect(result.Variants[0].FileID).toBe(FILE_ID_1);
        expect(result.Variants[0].RenditionID).toBe(RENDITION_ID_1);
        expect(Object.keys(result.Spec.Image.VariantsById)).toHaveLength(1);

        // Pre-runner edit source error also returns structured failure instead of throwing
        mockReadStoredFileWithType.mockRejectedValueOnce(new Error('Storage read denied'));
        const editFailSpec = CreateImageMediaProjectSpec('img-f11-edit', 'Bad Edit Src', {
            Objective: 'Edit',
            Audience: 'Team',
            Subject: 'Edit',
            StylePreset: 'editorial',
            AspectRatio: '1:1',
            OutputFormat: 'png',
        });
        editFailSpec.Image.VariantsById['var-1'] = {
            VariantID: 'var-1',
            IterationID: 'iter-0',
            FileID: FILE_ID_1,
            Width: 1024,
            Height: 1024,
            Format: 'png',
            IsSelected: true,
            IsPublished: false,
        };
        const runEditSpy = vi.fn();
        const editErrResult = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: editFailSpec,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Inpaint',
            EditMode: 'inpaint',
            SourceVariantID: 'var-1',
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: vi.fn(), RunImageEdit: runEditSpy },
        });
        expect(editErrResult.Success).toBe(false);
        expect(editErrResult.ErrorMessage).toContain('Storage read denied');
        expect(runEditSpy).not.toHaveBeenCalled();

        // Mid-persistence cancellation sets Cancelled=true while preserving PromptRunID and variant 1
        const controller = new AbortController();
        mockStoreFile
            .mockResolvedValueOnce(FILE_ID_2)
            .mockImplementationOnce(async () => {
                controller.abort();
                throw new Error('Aborted during upload');
            });
        const cancelResult = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Cancel mid-save',
            VariantCount: 2,
            CancellationToken: controller.signal,
            ActiveBrandKits: [],
            ImageRunner: {
                RunImageGeneration: vi.fn().mockResolvedValue({
                    Success: true,
                    ImageResult: imgRes,
                    PromptRunID: 'pr-f11-cancel',
                    ModelID: 'm-gemini',
                    ModelName: 'GeminiImage',
                    DriverClass: 'GeminiImageGenerator',
                    ExecutionTimeMS: 180,
                }),
                RunImageEdit: vi.fn(),
            },
        });
        expect(cancelResult.Success).toBe(false);
        expect(cancelResult.Cancelled).toBe(true);
        expect(cancelResult.PromptRunID).toBe('pr-f11-cancel');
        expect(cancelResult.Variants).toHaveLength(1);
    });

    it('transcodes real JPEG->PNG and PNG->WebP via default CLI transcoder when ffmpeg/cwebp are available (F-5 real binaries)', async () => {
        const ffmpegBin = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((p) => existsSync(p));
        const cwebpBin = ['/opt/homebrew/bin/cwebp', '/usr/local/bin/cwebp', '/usr/bin/cwebp'].find((p) => existsSync(p));
        if (!ffmpegBin || !cwebpBin) {
            return;
        }

        // Synthesize a real 160x90 JPEG via ffmpeg
        const realJpegBytes = execFileSync(ffmpegBin, [
            '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:d=1',
            '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
        ]);
        expect(DetectImageFormatFromBytes(realJpegBytes)).toBe('jpeg');
        expect(ParseImageDimensionsFromBytes(realJpegBytes)).toEqual({ Width: 160, Height: 90 });

        const provider = buildMockProvider([]);
        const imgRes = new ImageGenerationResult(true, new Date(), new Date());
        imgRes.images = [{ data: realJpegBytes, format: 'jpeg' }];

        // 1. Real JPEG -> PNG default CLI transcode
        const pngSpec = CreateImageMediaProjectSpec('img-f5-real-png', 'Real PNG', {
            Objective: 'Test',
            Audience: 'Team',
            Subject: 'Test',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        const pngRes = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: pngSpec,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Real JPEG to PNG',
            ActiveBrandKits: [],
            ImageRunner: {
                RunImageGeneration: vi.fn().mockResolvedValue({
                    Success: true,
                    ImageResult: imgRes,
                    PromptRunID: 'pr-real-png',
                    ModelID: 'm-1',
                    ModelName: 'GeminiImage',
                    DriverClass: 'GeminiImageGenerator',
                    ExecutionTimeMS: 50,
                }),
                RunImageEdit: vi.fn(),
            },
        });
        expect(pngRes.Success, pngRes.ErrorMessage).toBe(true);
        expect(pngRes.Variants[0].Variant.Format).toBe('png');
        expect(pngRes.Variants[0].Variant.Width).toBe(160);
        expect(pngRes.Variants[0].Variant.Height).toBe(90);
        expect(DetectImageFormatFromBytes(mockStoreFile.mock.calls[0][0].Content)).toBe('png');

        // 2. Real JPEG -> WebP default CLI transcode (cwebp)
        mockStoreFile.mockClear();
        const webpSpec = CreateImageMediaProjectSpec('img-f5-real-webp', 'Real WebP', {
            Objective: 'Test',
            Audience: 'Team',
            Subject: 'Test',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'webp',
        });
        const webpRes = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: webpSpec,
            ContextUser: contextUser,
            Provider: provider,
            Prompt: 'Real JPEG to WebP',
            ActiveBrandKits: [],
            ImageRunner: {
                RunImageGeneration: vi.fn().mockResolvedValue({
                    Success: true,
                    ImageResult: imgRes,
                    PromptRunID: 'pr-real-webp',
                    ModelID: 'm-1',
                    ModelName: 'GeminiImage',
                    DriverClass: 'GeminiImageGenerator',
                    ExecutionTimeMS: 50,
                }),
                RunImageEdit: vi.fn(),
            },
        });
        expect(webpRes.Success, webpRes.ErrorMessage).toBe(true);
        expect(webpRes.Variants[0].Variant.Format).toBe('webp');
        expect(webpRes.Variants[0].Variant.Width).toBe(160);
        expect(webpRes.Variants[0].Variant.Height).toBe(90);
        expect(DetectImageFormatFromBytes(mockStoreFile.mock.calls[0][0].Content)).toBe('webp');
    });

    it('reuses cached slot 0 and generates only missing slot 1 when raising variantCount from 1 to 2 on the same SourceArtifactVersionID (F-3)', async () => {
        const renditions: MockRenditionRow[] = [];
        const provider = buildMockProvider(renditions);
        const pngA = createPngWithDimensions(1280, 720);
        const pngB = createPngWithDimensions(1280, 720);

        mockStoreFile
            .mockResolvedValueOnce(FILE_ID_1)
            .mockResolvedValueOnce(FILE_ID_2);

        const runGenSpy = vi
            .fn()
            .mockImplementationOnce(async (params: { n?: number }) => {
                expect(params.n).toBe(1);
                const imgRes = new ImageGenerationResult(true, new Date(), new Date());
                imgRes.images = [{ data: pngA, format: 'png' }];
                return {
                    Success: true,
                    ImageResult: imgRes,
                    PromptRunID: 'pr-slot0',
                    ModelID: 'm-1',
                    ModelName: 'GeminiImage',
                    DriverClass: 'GeminiImageGenerator',
                    ExecutionTimeMS: 100,
                };
            })
            .mockImplementationOnce(async (params: { n?: number }) => {
                expect(params.n).toBe(1);
                const imgRes = new ImageGenerationResult(true, new Date(), new Date());
                imgRes.images = [{ data: pngB, format: 'png' }];
                return {
                    Success: true,
                    ImageResult: imgRes,
                    PromptRunID: 'pr-slot1',
                    ModelID: 'm-1',
                    ModelName: 'GeminiImage',
                    DriverClass: 'GeminiImageGenerator',
                    ExecutionTimeMS: 100,
                };
            });

        const spec = CreateImageMediaProjectSpec('img-f3-expand', 'Expandable Gallery', {
            Objective: 'Test partial cache reuse',
            Audience: 'Buyers',
            Subject: 'Clean platform diagram',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });

        // Request 1: variantCount = 1 -> generates slot 0
        const res1 = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Clean platform diagram hero',
            VariantCount: 1,
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(res1.Success, res1.ErrorMessage).toBe(true);
        expect(res1.CacheHits).toBe(0);
        expect(res1.Variants).toHaveLength(1);
        expect(res1.Variants[0].FileID).toBe(FILE_ID_1);
        const slot0RenditionId = res1.Variants[0].RenditionID!;
        expect(renditions).toHaveLength(1);
        expect(renditions[0].FileID).toBe(FILE_ID_1);

        // Request 2: same prompt & SourceArtifactVersionID, raised to variantCount = 2!
        // MUST reuse slot 0 (0 spend, 0 StoreFile, 0 overwrite of rend-0) and request n=1 for slot 1 ONLY!
        const res2 = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: res1.Spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Clean platform diagram hero',
            VariantCount: 2,
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(res2.Success, res2.ErrorMessage).toBe(true);
        expect(runGenSpy).toHaveBeenCalledTimes(2);
        expect(runGenSpy.mock.calls[1][0].n).toBe(1);
        expect(mockStoreFile).toHaveBeenCalledTimes(2); // 1 for slot 0 in req 1 + 1 for slot 1 in req 2!
        expect(res2.CacheHits).toBe(1);
        expect(res2.Variants).toHaveLength(2);
        expect(res2.Variants[0].CacheHit).toBe(true);
        expect(res2.Variants[0].RenditionID).toBe(slot0RenditionId);
        expect(res2.Variants[0].FileID).toBe(FILE_ID_1);
        expect(res2.Variants[1].CacheHit).toBe(false);
        expect(res2.Variants[1].FileID).toBe(FILE_ID_2);
        expect(res2.Variants[1].RenditionID).not.toBe(slot0RenditionId);

        // Slot 0 rendition row in DB MUST still point to FILE_ID_1, and RenditionsById MUST match both rows!
        expect(renditions).toHaveLength(2);
        expect(renditions[0].ID).toBe(slot0RenditionId);
        expect(renditions[0].FileID).toBe(FILE_ID_1);
        expect(res2.Spec.RenditionsById?.[slot0RenditionId]?.FileID).toBe(FILE_ID_1);
        expect(res2.Spec.RenditionsById?.[res2.Variants[1].RenditionID!]?.FileID).toBe(FILE_ID_2);
    });

    it('preserves a Published image rendition row FileID and Status on both 1-to-2 expansion and ForceRegenerate (F-3)', async () => {
        const PUBLISHED_FILE_ID = 'eeeeeeee-0000-4000-8000-000000000001';
        const DISCARDED_UPLOAD_ID = 'eeeeeeee-0000-4000-8000-000000000002';
        const SLOT1_FILE_ID = 'eeeeeeee-0000-4000-8000-000000000003';
        const SIDECAR_FILE_ID = 'eeeeeeee-0000-4000-8000-000000000004';
        const renditions: MockRenditionRow[] = [];
        const provider = buildMockProvider(renditions);
        const png = createPngWithDimensions(1024, 1024);

        const spec = CreateImageMediaProjectSpec('img-f3-pub', 'Published Hero', {
            Objective: 'Preserve published rendition',
            Audience: 'Public',
            Subject: 'Published cover',
            StylePreset: 'editorial',
            AspectRatio: '1:1',
            OutputFormat: 'png',
        });

        // 1. Create initial slot 0 rendition and mark it Published in DB
        mockStoreFile.mockResolvedValueOnce(PUBLISHED_FILE_ID);
        const makeRunRes = () => {
            const imgRes = new ImageGenerationResult(true, new Date(), new Date());
            imgRes.images = [{ data: png, format: 'png' }];
            return {
                Success: true,
                ImageResult: imgRes,
                PromptRunID: 'pr-pub',
                ModelID: 'm-1',
                ModelName: 'GeminiImage',
                DriverClass: 'GeminiImageGenerator',
                ExecutionTimeMS: 80,
            };
        };
        const runGenSpy = vi.fn().mockImplementation(async () => makeRunRes());

        const initRes = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Immutable published artwork',
            VariantCount: 1,
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(initRes.Success, initRes.ErrorMessage).toBe(true);
        const publishedRenditionId = initRes.Variants[0].RenditionID!;
        renditions[0].Status = 'Published';

        // 2. Raise variantCount to 2: slot 0 reused as Published with PUBLISHED_FILE_ID, slot 1 generated as Ready
        mockStoreFile.mockResolvedValueOnce(SLOT1_FILE_ID);
        const expandRes = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: initRes.Spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Immutable published artwork',
            VariantCount: 2,
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(expandRes.Success, expandRes.ErrorMessage).toBe(true);
        expect(runGenSpy).toHaveBeenCalledTimes(2);
        expect(runGenSpy.mock.calls[1][0].n).toBe(1);
        expect(expandRes.CacheHits).toBe(1);
        expect(expandRes.Variants[0].FileID).toBe(PUBLISHED_FILE_ID);
        expect(expandRes.Variants[0].Variant.IsPublished).toBe(true);
        expect(expandRes.Spec.RenditionsById?.[publishedRenditionId]?.Status).toBe('Published');
        expect(expandRes.Spec.RenditionsById?.[publishedRenditionId]?.FileID).toBe(PUBLISHED_FILE_ID);
        expect(expandRes.Variants[1].FileID).toBe(SLOT1_FILE_ID);
        expect(expandRes.Variants[1].Variant.IsPublished).toBe(false);

        // 3. ForceRegenerate on slot 0 while DB row is Published: MUST preserve Published row AND build Variant + RenditionsById from Published FileID & Status!
        mockStoreFile.mockResolvedValueOnce(DISCARDED_UPLOAD_ID);
        mockLinkFileToEntityRecord.mockClear();
        const forcedRes = await ImageProductionEngine.Instance.GenerateOrEdit({
            Spec: expandRes.Spec,
            ContextUser: contextUser,
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            SourceArtifactVersionID: VERSION_ID,
            Prompt: 'Immutable published artwork',
            VariantCount: 1,
            ForceRegenerate: true,
            Sidecars: [{ FileID: SIDECAR_FILE_ID }],
            ActiveBrandKits: [],
            ImageRunner: { RunImageGeneration: runGenSpy, RunImageEdit: vi.fn() },
        });
        expect(forcedRes.Success, forcedRes.ErrorMessage).toBe(true);
        expect(renditions[0].Status).toBe('Published');
        expect(renditions[0].FileID).toBe(PUBLISHED_FILE_ID);
        expect(forcedRes.Variants[0].RenditionID).toBe(publishedRenditionId);
        expect(forcedRes.Variants[0].FileID).toBe(PUBLISHED_FILE_ID);
        expect(forcedRes.Variants[0].Variant.FileID).toBe(PUBLISHED_FILE_ID);
        expect(forcedRes.Variants[0].Variant.IsPublished).toBe(true);
        expect(forcedRes.Spec.RenditionsById?.[publishedRenditionId]?.FileID).toBe(PUBLISHED_FILE_ID);
        expect(forcedRes.Spec.RenditionsById?.[publishedRenditionId]?.Status).toBe('Published');
        expect(mockLinkFileToEntityRecord).not.toHaveBeenCalled();
    });
});
