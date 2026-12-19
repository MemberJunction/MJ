import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileCapabilities } from '@memberjunction/ai';
import { AIEmbeddingRunner, type EmbeddingContent } from '@memberjunction/ai-prompts';
import * as contentAutotagging from '@memberjunction/content-autotagging';
import { KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import {
    CountPdfPages,
    DEFAULT_MAX_PDF_SOURCE_BYTES,
    DEFAULT_MAX_PDF_WINDOW_BYTES,
} from '@memberjunction/document-parsing';
import { FileStorageEngine } from '@memberjunction/storage';
import { BuildFixturePdf } from '@memberjunction/unit-testing';
import {
    StageContext,
    TransientStageError,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';

const fetchContent = vi.hoisted(() => vi.fn());
vi.mock('../ContentFetcher.js', () => ({ FetchContent: fetchContent }));

import { ContentMediaLoadError, ContentMediaLoader, DownloadedTempMediaFile } from '../ContentMediaLoader.js';
import { ContentSourceConfigurationResolver } from '../ContentSourceConfigurationResolver.js';
import type { DetectionRow } from '../DetectionCatalog.js';
import { LoadChunksForGraphRecord } from '../graph/GraphStageSectionLoader.js';
import {
    EffectivePdfWindowBytes,
    MULTIMODAL_PDF_SEGMENTER_KEY,
    SafePdfPagesPerWindow,
    SupportsPdfInput,
} from '../MediaClipHelper.js';
import { PdfExtractor } from '../extractors/DocumentExtractor.js';
import { EmbedStage } from '../stages/EmbedStage.js';
import { ExtractStage } from '../stages/ExtractStage.js';
import { PdfWindowLimits, SegmentStage } from '../stages/SegmentStage.js';
import type { VectorRoute } from '../VectorRouting.js';

// Ensure PdfExtractor is registered for ExtractStage tests.
void PdfExtractor;

const FILE_TYPES: DetectionRow[] = [
    { Name: 'PDF', FileExtension: '.pdf', ByteSignature: '{"Magic":[37,80,68,70],"Unambiguous":true}', IsText: true, ExtractorKey: 'Pdf' },
];

const GEMINI_2_CAPS: FileCapabilities = {
    SupportedMimeTypes: ['image/png', 'video/mp4', 'audio/mpeg', 'application/pdf'],
    MaxFileSize: 100 * 1024 * 1024,
    MaxFilesPerRequest: 6,
    HasFileAPI: false,
    MaxVideoDurationSeconds: 120,
    MaxAudioDurationSeconds: 80,
    MaxPdfPages: 6,
};

const TEXT_ONLY_CAPS: FileCapabilities = {
    SupportedMimeTypes: [],
    MaxFileSize: 0,
    MaxFilesPerRequest: 0,
    HasFileAPI: false,
};

const IMAGE_ONLY_CAPS: FileCapabilities = {
    SupportedMimeTypes: ['image/png', 'image/jpeg'],
    MaxFileSize: 10 * 1024 * 1024,
    MaxFilesPerRequest: 4,
    HasFileAPI: false,
};

function makeContext(configuration: Record<string, unknown> = {}): StageContext {
    return {
        ContextUser: { ID: 'u-1', Name: 'Tester' } as never,
        Provider: { EntityByName: () => undefined } as never,
        Configuration: configuration,
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
}

function makeRoute(itemFileID: string | null = 'FILE-PDF-1'): VectorRoute {
    return {
        GroupKey: 'M1::idx',
        Item: {
            ID: 'ITEM-PDF-1',
            ContentSourceID: 'SRC-1',
            ContentSourceTypeID: 'T1',
            ContentTypeID: 'CT1',
            Name: 'Scanned Manual',
            Description: null,
            URL: 'https://example.test/manual.pdf',
            FileID: itemFileID,
            GetAll: () => ({ ID: 'ITEM-PDF-1', Name: 'Scanned Manual' }),
        } as never,
        Infrastructure: {
            embeddingModelID: 'MODEL-GEMINI-2',
            dimensions: 2,
            indexName: 'idx',
            vectorDB: { IsReadOnly: false } as never,
            providerConfig: {} as never,
        } as never,
    };
}

async function writeTempPdf(bytes: Uint8Array, name = 'scan.pdf'): Promise<DownloadedTempMediaFile> {
    const dir = await mkdtemp(path.join(tmpdir(), 'mj-test-pdf-'));
    const filePath = path.join(dir, name);
    await writeFile(filePath, bytes);
    return {
        FilePath: filePath,
        MimeType: 'application/pdf',
        FileName: name,
        Cleanup: async () => {
            await rm(dir, { recursive: true, force: true });
        },
    };
}

describe('Multimodal zero-text PDF pipeline', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        fetchContent.mockReset();
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockReturnValue(undefined);
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'ContentFileTypes', 'get').mockReturnValue(FILE_TYPES as never);
        vi.spyOn(ContentSourceConfigurationResolver.prototype, 'Resolve').mockResolvedValue({
            ContentSourceID: 'SRC-1',
            URL: 'https://example.test',
            Settings: {},
            Parameters: {},
            Configuration: {},
            Problems: [],
            IsValid: true,
        } as never);
    });

    describe('MediaClipHelper PDF capability helpers', () => {
        it('should resolve PDF page limits, MIME support, and inline byte caps from FileCapabilities', () => {
            expect(SafePdfPagesPerWindow(GEMINI_2_CAPS)).toBe(6);
            expect(SupportsPdfInput(GEMINI_2_CAPS)).toBe(true);
            expect(EffectivePdfWindowBytes(GEMINI_2_CAPS)).toBe(DEFAULT_MAX_PDF_WINDOW_BYTES);

            expect(SafePdfPagesPerWindow(TEXT_ONLY_CAPS)).toBeNull();
            expect(SupportsPdfInput(TEXT_ONLY_CAPS)).toBe(false);

            expect(SupportsPdfInput(IMAGE_ONLY_CAPS)).toBe(false);
            expect(SupportsPdfInput(null)).toBe(true);
            expect(
                EffectivePdfWindowBytes({
                    ...GEMINI_2_CAPS,
                    HasFileAPI: true,
                    MaxFileSize: 50 * 1024 * 1024,
                }),
            ).toBe(DEFAULT_MAX_PDF_WINDOW_BYTES);
        });
    });

    describe('ExtractStage zero-text PDF routing', () => {
        it('should keep skipping zero-text PDFs when MultiModalEnabled is off', async () => {
            const scan = BuildFixturePdf({ Pages: [[], []] });
            fetchContent.mockResolvedValue({ Content: scan, ContentType: 'application/pdf' });
            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/scan.pdf', 'ITEM-1'));

            const outcome = await new ExtractStage().Run(record, makeContext());
            expect(outcome.Status).toBe('Skipped');
            expect(record.Get('Modality')).toBeNull();
        });

        it('should route valid zero-text PDFs to multimodal and keep a durable PDF copy when MultiModalEnabled is on', async () => {
            const scan = BuildFixturePdf({ Pages: [[], [], []] });
            fetchContent.mockResolvedValue({ Content: scan, ContentType: 'application/pdf' });
            const uploadSpy = vi.spyOn(FileStorageEngine.Instance, 'UploadFile').mockResolvedValue({
                FileID: 'FILE-KEPT-1',
                StoragePath: 'tenant/SRC-1/scan.pdf',
            } as never);

            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/scan.pdf', 'ITEM-1'));
            record.SetExtension('Pipeline', 'contentSourceID', 'SRC-1');
            record.Restore('Text', 'stale extracted text from previous version', 6, 'Extract');

            const outcome = await new ExtractStage().Run(
                record,
                makeContext({
                    MultiModalEnabled: true,
                    ObjectKeyTemplate: 'tenant/{ContentSourceID}/{RecordID}.pdf',
                }),
            );

            expect(outcome.Status).toBe('Complete');
            expect(record.Get('Modality')).toBe('multimodal');
            expect(record.Get('Text')).toBe('');
            expect(record.GetExtension<string>('Pipeline', 'checksum')).toMatch(/^[0-9a-f]{64}$/);
            expect(record.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.FileID).toBe('FILE-KEPT-1');
            expect(uploadSpy).toHaveBeenCalledWith(expect.objectContaining({ mimeType: 'application/pdf' }));
        });

        it('should keep text-bearing PDFs on the normal text path and reset Modality when a scanned PDF becomes searchable prose', async () => {
            const textPdf = BuildFixturePdf({ Pages: [['Hello searchable PDF world']] });
            fetchContent.mockResolvedValue({ Content: textPdf, ContentType: 'application/pdf' });
            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/text.pdf', 'ITEM-2'));

            const outcome = await new ExtractStage().Run(record, makeContext({ MultiModalEnabled: true }));
            expect(outcome.Status).toBe('Complete');
            expect(record.Get('Modality')).toBeNull();
            expect(record.Get('Text')).toContain('Hello searchable PDF world');

            // Re-extracting a previously scanned ('multimodal') PDF that now has searchable text resets Modality to 'text'
            const reextracted = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/rebuilt.pdf', 'ITEM-3'));
            reextracted.Restore('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            const reOutcome = await new ExtractStage().Run(reextracted, makeContext({ MultiModalEnabled: true }));
            expect(reOutcome.Status).toBe('Complete');
            expect(reextracted.Get('Modality')).toBe('text');
        });

        it('should clear stale high-confidence Text and flip high-confidence Modality when replacing prose with a scanned PDF', async () => {
            const scan = BuildFixturePdf({ Pages: [[], []] });
            fetchContent.mockResolvedValue({ Content: scan, ContentType: 'application/pdf' });
            vi.spyOn(FileStorageEngine.Instance, 'UploadFile').mockResolvedValue({
                FileID: 'FILE-KEPT-2',
                StoragePath: 'tenant/SRC-1/replaced.pdf',
            } as never);
            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/replaced.pdf', 'ITEM-4'));
            record.SetExtension('Pipeline', 'contentSourceID', 'SRC-1');
            record.Restore('Text', 'high-confidence listing text', 9, 'Discover');
            record.Restore('Modality', 'text', 9, 'Discover');

            const outcome = await new ExtractStage().Run(
                record,
                makeContext({ MultiModalEnabled: true, ObjectKeyTemplate: 'tenant/{ContentSourceID}/{RecordID}.pdf' }),
            );
            expect(outcome.Status).toBe('Complete');
            expect(record.Get('Modality')).toBe('multimodal');
            expect(record.Get('Text')).toBe('');
        });

        it('should skip without wiping existing prose when MultiModalEnabled is on but no ObjectKeyTemplate or FileID exists', async () => {
            const scan = BuildFixturePdf({ Pages: [[], []] });
            fetchContent.mockResolvedValue({ Content: scan, ContentType: 'application/pdf' });
            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/no-template.pdf', 'ITEM-5'));
            record.Restore('Text', 'existing searchable prose', 6, 'Extract');
            record.Restore('Modality', 'text', 6, 'Extract');

            const outcome = await new ExtractStage().Run(record, makeContext({ MultiModalEnabled: true }));
            expect(outcome.Status).toBe('Skipped');
            expect(record.Get('Text')).toBe('existing searchable prose');
            expect(record.Get('Modality')).toBe('text');
        });
    });

    describe('SegmentStage multimodal PDF windowing', () => {
        it('should window a 10-page zero-text PDF into byte-verified MultimodalPdf chunks', async () => {
            const scan10 = BuildFixturePdf({ Pages: Array.from({ length: 10 }, () => []) });
            const tempHandle = await writeTempPdf(scan10, 'handbook.pdf');
            const cleanupSpy = vi.spyOn(tempHandle, 'Cleanup');

            class TestPdfSegmentStage extends SegmentStage {
                protected override async ResolvePdfWindowLimits(): Promise<PdfWindowLimits> {
                    return {
                        MaxPagesPerWindow: 6,
                        MaxBytesPerWindow: DEFAULT_MAX_PDF_WINDOW_BYTES,
                        MaxTotalPages: 120,
                    };
                }
                protected override async PlanPdfWindows(
                    record: WorkingRecord,
                    fileID: string,
                    limits: PdfWindowLimits,
                    context: StageContext,
                ) {
                    const loaderMod = await import('../ContentMediaLoader.js');
                    vi.spyOn(loaderMod.ContentMediaLoader.prototype, 'DownloadFileToTempFile').mockResolvedValueOnce(tempHandle);
                    return super.PlanPdfWindows(record, fileID, limits, context);
                }
            }

            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/handbook.pdf', 'ITEM-10'));
            record.Propose('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            record.Propose('FileType', 'pdf', 8, 'Extract.Signature');
            record.SetExtension('Pipeline', 'fileID', 'FILE-PDF-10');

            const outcome = await new TestPdfSegmentStage().Run(record, makeContext());
            expect(outcome.Status).toBe('Complete');
            expect(cleanupSpy).toHaveBeenCalledTimes(1);
            expect(record.GetExtension<string>('Segment', 'segmenterKey')).toBe(MULTIMODAL_PDF_SEGMENTER_KEY);
            expect(record.Children).toHaveLength(2);

            const [first, second] = record.Children;
            expect(first.Get('Modality')).toBe('multimodal');
            expect(first.GetExtension<number>('Pipeline', 'pageNumber')).toBe(1);
            expect(first.GetExtension<number>('Pipeline', 'endPage')).toBe(6);
            expect(first.GetExtension<string>('Pipeline', 'segmentTitle')).toBe('Pages 1\u20136');
            expect(first.GetExtension<string>('Pipeline', 'fileID')).toBe('FILE-PDF-10');
            expect(first.GetExtension<Record<string, unknown>>('Pipeline', 'columns')).toMatchObject({
                Sequence: 0,
                SegmenterKey: MULTIMODAL_PDF_SEGMENTER_KEY,
                PageNumber: 1,
                SegmentTitle: 'Pages 1\u20136',
                EmbeddingStatus: 'Pending',
            });

            expect(second.GetExtension<number>('Pipeline', 'pageNumber')).toBe(7);
            expect(second.GetExtension<number>('Pipeline', 'endPage')).toBe(10);
            expect(second.GetExtension<string>('Pipeline', 'segmentTitle')).toBe('Pages 7\u201310');
        });

        it('should log a warning and note truncation when a PDF exceeds MaxTotalPages', async () => {
            const scan10 = BuildFixturePdf({ Pages: Array.from({ length: 10 }, () => []) });
            const tempHandle = await writeTempPdf(scan10, 'long.pdf');
            const warnings: string[] = [];

            class TruncatingPdfSegmentStage extends SegmentStage {
                protected override async ResolvePdfWindowLimits(): Promise<PdfWindowLimits> {
                    return { MaxPagesPerWindow: 6, MaxBytesPerWindow: DEFAULT_MAX_PDF_WINDOW_BYTES, MaxTotalPages: 4 };
                }
                protected override async PlanPdfWindows(
                    record: WorkingRecord,
                    fileID: string,
                    limits: PdfWindowLimits,
                    context: StageContext,
                ) {
                    const loaderMod = await import('../ContentMediaLoader.js');
                    vi.spyOn(loaderMod.ContentMediaLoader.prototype, 'DownloadFileToTempFile').mockResolvedValueOnce(tempHandle);
                    return super.PlanPdfWindows(record, fileID, limits, context);
                }
            }

            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/long.pdf', 'ITEM-LONG'));
            record.Propose('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            record.Propose('FileType', 'pdf', 8, 'Extract.Signature');
            record.SetExtension('Pipeline', 'fileID', 'FILE-PDF-LONG');

            const ctx = makeContext();
            ctx.Log.Warning = (msg: string) => warnings.push(msg);
            const outcome = await new TruncatingPdfSegmentStage().Run(record, ctx);
            expect(outcome.Status).toBe('Complete');
            expect(outcome.Message).toContain('truncated to first 4 of 10');
            expect(warnings).toHaveLength(1);
            expect(record.Children).toHaveLength(1);
            expect(record.Children[0].GetExtension<number>('Pipeline', 'endPage')).toBe(4);
        });

        it('should skip without downloading when the embedding model does not support application/pdf', async () => {
            const planSpy = vi.fn();
            class NonPdfModelSegmentStage extends SegmentStage {
                protected override async ResolvePdfWindowLimits(): Promise<PdfWindowLimits> {
                    return {
                        MaxPagesPerWindow: 6,
                        MaxBytesPerWindow: DEFAULT_MAX_PDF_WINDOW_BYTES,
                        MaxTotalPages: 120,
                        ModelSupportsPdf: false,
                    };
                }
                protected override async PlanPdfWindows(): Promise<never> {
                    planSpy();
                    throw new Error('PlanPdfWindows must not be called when model does not support PDF');
                }
            }

            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/skip.pdf', 'ITEM-SKIP'));
            record.Propose('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            record.Propose('FileType', 'pdf', 8, 'Extract.Signature');
            record.SetExtension('Pipeline', 'fileID', 'FILE-PDF-SKIP');

            const outcome = await new NonPdfModelSegmentStage().Run(record, makeContext());
            expect(outcome.Status).toBe('Skipped');
            expect(planSpy).not.toHaveBeenCalled();
            expect(record.Children).toHaveLength(0);
        });

        it('should return Fatal for corrupt PDF bytes and throw TransientStageError on STORAGE_UNAVAILABLE', async () => {
            class CorruptPdfSegmentStage extends SegmentStage {
                protected override async ResolvePdfWindowLimits(): Promise<PdfWindowLimits> {
                    return { MaxPagesPerWindow: 6, MaxBytesPerWindow: DEFAULT_MAX_PDF_WINDOW_BYTES, MaxTotalPages: 120 };
                }
                protected override async PlanPdfWindows(
                    record: WorkingRecord,
                    fileID: string,
                    limits: PdfWindowLimits,
                    context: StageContext,
                ) {
                    const temp = await writeTempPdf(new TextEncoder().encode('not-a-pdf'), 'bad.pdf');
                    const loaderMod = await import('../ContentMediaLoader.js');
                    vi.spyOn(loaderMod.ContentMediaLoader.prototype, 'DownloadFileToTempFile').mockResolvedValueOnce(temp);
                    return super.PlanPdfWindows(record, fileID, limits, context);
                }
            }

            const badRecord = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/bad.pdf', 'ITEM-BAD'));
            badRecord.Propose('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            badRecord.Propose('FileType', 'pdf', 8, 'Extract.Signature');
            badRecord.SetExtension('Pipeline', 'fileID', 'FILE-BAD');
            expect((await new CorruptPdfSegmentStage().Run(badRecord, makeContext())).Status).toBe('Failed');

            class StorageOutageSegmentStage extends SegmentStage {
                protected override async ResolvePdfWindowLimits(): Promise<PdfWindowLimits> {
                    return { MaxPagesPerWindow: 6, MaxBytesPerWindow: DEFAULT_MAX_PDF_WINDOW_BYTES, MaxTotalPages: 120 };
                }
                protected override async PlanPdfWindows(): Promise<never> {
                    throw new ContentMediaLoadError('storage unavailable', 'STORAGE_UNAVAILABLE');
                }
            }

            await expect(new StorageOutageSegmentStage().Run(badRecord, makeContext())).rejects.toBeInstanceOf(
                TransientStageError,
            );
        });
    });

    describe('EmbedStage multimodal PDF slicing and capability fallback', () => {
        it('should download and parse once per Finalize batch, slice each page window, and embed application/pdf blocks', async () => {
            const scan8 = BuildFixturePdf({ Pages: Array.from({ length: 8 }, () => []) });
            const tempHandle = await writeTempPdf(scan8, 'manual.pdf');
            const downloadSpy = vi.fn().mockResolvedValue(tempHandle);
            const cleanupSpy = vi.spyOn(tempHandle, 'Cleanup');

            class TestPdfEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute('FILE-PDF-8')]));
                }
                protected override async ResolveModelCapabilities(): Promise<FileCapabilities | null> {
                    return GEMINI_2_CAPS;
                }
                protected override DownloadMediaTempFile(
                    fileID: string,
                    _context: StageContext,
                    maxBytes?: number,
                ): Promise<DownloadedTempMediaFile> {
                    return downloadSpy(fileID, maxBytes);
                }
            }

            const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => ({
                Success: true,
                Vectors: (params.Contents ?? []).map((_, idx) => [0.2 + idx * 0.1, 0.8]),
                PromptRunID: null,
                TokensUsed: 10,
                Cost: 0,
                ErrorMessage: null,
                ExecutionTimeMs: 1,
                ModelID: 'MODEL-GEMINI-2',
            }));
            const upsertSpy = vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);
            vi.spyOn(contentAutotagging, 'LoadContentItemTags').mockResolvedValue(new Map());

            // Simulate cold-hydrated chunks (PageNumber + SegmentTitle only; no in-memory endPage)
            const chunk1 = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/manual.pdf#segment-0', 'C1'));
            chunk1.Propose('Modality', 'multimodal', 8, 'Segment');
            chunk1.SetExtension('Pipeline', 'contentItemID', 'ITEM-PDF-1');
            chunk1.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            chunk1.SetExtension('Pipeline', 'pageNumber', 1);
            chunk1.SetExtension('Pipeline', 'segmentTitle', 'Pages 1\u20136');
            chunk1.SetExtension('Pipeline', 'sequence', 0);

            const chunk2 = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/manual.pdf#segment-1', 'C2'));
            chunk2.Propose('Modality', 'multimodal', 8, 'Segment');
            chunk2.SetExtension('Pipeline', 'contentItemID', 'ITEM-PDF-1');
            chunk2.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            chunk2.SetExtension('Pipeline', 'pageNumber', 7);
            chunk2.SetExtension('Pipeline', 'segmentTitle', 'Pages 7\u20138');
            chunk2.SetExtension('Pipeline', 'sequence', 1);

            const stage = new TestPdfEmbedStage();
            const ctx = makeContext();
            expect((await stage.Run(chunk1, ctx)).Status).toBe('Complete');
            expect((await stage.Run(chunk2, ctx)).Status).toBe('Complete');

            const results = await stage.Finalize([chunk1, chunk2], ctx);
            expect(results.map((r) => r.Outcome.Status)).toEqual(['Complete', 'Complete']);
            expect(downloadSpy).toHaveBeenCalledTimes(1);
            expect(downloadSpy).toHaveBeenCalledWith('FILE-PDF-8', DEFAULT_MAX_PDF_SOURCE_BYTES);
            expect(cleanupSpy).toHaveBeenCalledTimes(1);
            expect(upsertSpy).toHaveBeenCalledTimes(1);

            const sentContents = runEmbeddingSpy.mock.calls[0][0].Contents as EmbeddingContent[];
            expect(sentContents).toHaveLength(2);
            const firstBlock = sentContents[0][0];
            const secondBlock = sentContents[1][0];
            expect(firstBlock.type).toBe('file_url');
            expect(firstBlock.mimeType).toBe('application/pdf');
            expect(secondBlock.type).toBe('file_url');
            expect(secondBlock.mimeType).toBe('application/pdf');

            const firstBytes = Buffer.from(firstBlock.content.replace(/^data:application\/pdf;base64,/, ''), 'base64');
            const secondBytes = Buffer.from(secondBlock.content.replace(/^data:application\/pdf;base64,/, ''), 'base64');
            expect(await CountPdfPages(firstBytes)).toBe(6);
            expect(await CountPdfPages(secondBytes)).toBe(2);
        });

        it('should skip cleanly without downloading when the embedding model does not support application/pdf', async () => {
            const downloadSpy = vi.fn();
            class NonPdfModelEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute('FILE-PDF-8')]));
                }
                protected override async ResolveModelCapabilities(): Promise<FileCapabilities | null> {
                    return IMAGE_ONLY_CAPS;
                }
                protected override DownloadMediaTempFile(): Promise<DownloadedTempMediaFile> {
                    return downloadSpy();
                }
            }

            vi.spyOn(contentAutotagging, 'LoadContentItemTags').mockResolvedValue(new Map());
            const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/manual.pdf#segment-0', 'C1'));
            chunk.Propose('Modality', 'multimodal', 8, 'Segment');
            chunk.SetExtension('Pipeline', 'contentItemID', 'ITEM-PDF-1');
            chunk.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            chunk.SetExtension('Pipeline', 'pageNumber', 1);
            chunk.SetExtension('Pipeline', 'segmentTitle', 'Pages 1\u20136');

            const stage = new NonPdfModelEmbedStage();
            const results = await stage.Finalize([chunk], makeContext());
            expect(results).toHaveLength(1);
            expect(results[0].Outcome.Status).toBe('Skipped');
            expect(downloadSpy).not.toHaveBeenCalled();
        });

        it('should not misparse SegmentTitle on MediaPassthrough PDFs and should detect octet-stream PDFs via magic bytes', async () => {
            const scan4 = BuildFixturePdf({ Pages: Array.from({ length: 4 }, () => []) });
            const rawHandle = await writeTempPdf(scan4, 'blob-no-ext');
            const octetHandle: DownloadedTempMediaFile = {
                ...rawHandle,
                MimeType: 'application/octet-stream',
            };

            class OctetPdfEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute('FILE-OCTET-4')]));
                }
                protected override async ResolveModelCapabilities(): Promise<FileCapabilities | null> {
                    return GEMINI_2_CAPS;
                }
                protected override async DownloadMediaTempFile(): Promise<DownloadedTempMediaFile> {
                    return octetHandle;
                }
            }

            const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValue({
                Success: true,
                Vectors: [[0.4, 0.6]],
                PromptRunID: null,
                TokensUsed: 5,
                Cost: 0,
                ErrorMessage: null,
                ExecutionTimeMs: 1,
                ModelID: 'MODEL-GEMINI-2',
            });
            vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);
            vi.spyOn(contentAutotagging, 'LoadContentItemTags').mockResolvedValue(new Map());

            const passthrough = new WorkingRecord(
                new WorkingRecordIdentity('Content Item Chunk', 'upload://file-octet#segment-0', 'C-PASS'),
            );
            passthrough.Propose('Modality', 'multimodal', 8, 'Segment');
            passthrough.SetExtension('Pipeline', 'contentItemID', 'ITEM-PDF-1');
            passthrough.SetExtension('Pipeline', 'segmenterKey', 'MediaPassthrough');
            // Title contains "Page 2" — must NOT truncate the 4-page PDF to page 2
            passthrough.SetExtension('Pipeline', 'segmentTitle', 'Form 1099 — Page 2 Instructions');

            const results = await new OctetPdfEmbedStage().Finalize([passthrough], makeContext());
            expect(results[0].Outcome.Status).toBe('Complete');
            const block = (runEmbeddingSpy.mock.calls[0][0].Contents as EmbeddingContent[])[0][0];
            expect(block.mimeType).toBe('application/pdf');
            const embeddedBytes = Buffer.from(block.content.replace(/^data:application\/pdf;base64,/, ''), 'base64');
            expect(await CountPdfPages(embeddedBytes)).toBe(4);
        });

        it('should read non-PDF multimodal files directly from temp file without a second storage download', async () => {
            const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
            const dir = await mkdtemp(path.join(tmpdir(), 'mj-test-png-'));
            const filePath = path.join(dir, 'diagram.png');
            await writeFile(filePath, pngBytes);
            const pngHandle: DownloadedTempMediaFile = {
                FilePath: filePath,
                MimeType: 'image/png',
                FileName: 'diagram.png',
                Cleanup: async () => {
                    await rm(dir, { recursive: true, force: true });
                },
            };

            const loaderMod = await import('../ContentMediaLoader.js');
            const loadFromFileSpy = vi.spyOn(loaderMod.ContentMediaLoader.prototype, 'LoadFromFileID');

            class MultimodalPngEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute('FILE-PNG-1')]));
                }
                protected override async ResolveModelCapabilities(): Promise<FileCapabilities | null> {
                    return GEMINI_2_CAPS;
                }
                protected override async DownloadMediaTempFile(): Promise<DownloadedTempMediaFile> {
                    return pngHandle;
                }
            }

            const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockResolvedValue({
                Success: true,
                Vectors: [[0.7, 0.3]],
                PromptRunID: null,
                TokensUsed: 5,
                Cost: 0,
                ErrorMessage: null,
                ExecutionTimeMs: 1,
                ModelID: 'MODEL-GEMINI-2',
            });
            vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);
            vi.spyOn(contentAutotagging, 'LoadContentItemTags').mockResolvedValue(new Map());

            const pngChunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'upload://png#segment-0', 'C-PNG'));
            pngChunk.Propose('Modality', 'multimodal', 8, 'Segment');
            pngChunk.SetExtension('Pipeline', 'contentItemID', 'ITEM-PDF-1');

            const results = await new MultimodalPngEmbedStage().Finalize([pngChunk], makeContext());
            expect(results[0].Outcome.Status).toBe('Complete');
            expect(loadFromFileSpy).not.toHaveBeenCalled();
            const block = (runEmbeddingSpy.mock.calls[0][0].Contents as EmbeddingContent[])[0][0];
            expect(block.type).toBe('image_url');
            expect(block.mimeType).toBe('image/png');
        });

        it('should fail Fatal when a MultimodalPdf chunk has a corrupted SegmentTitle instead of silently falling back to a single page', async () => {
            const scan8 = BuildFixturePdf({ Pages: Array.from({ length: 8 }, () => []) });
            const tempHandle = await writeTempPdf(scan8, 'corrupt-range.pdf');

            class CorruptRangeEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute('FILE-CORRUPT-RANGE')]));
                }
                protected override async ResolveModelCapabilities(): Promise<FileCapabilities | null> {
                    return GEMINI_2_CAPS;
                }
                protected override async DownloadMediaTempFile(): Promise<DownloadedTempMediaFile> {
                    return tempHandle;
                }
            }

            vi.spyOn(contentAutotagging, 'LoadContentItemTags').mockResolvedValue(new Map());
            const badChunk = new WorkingRecord(
                new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/manual.pdf#segment-1', 'C-BAD-RANGE'),
            );
            badChunk.Propose('Modality', 'multimodal', 8, 'Segment');
            badChunk.SetExtension('Pipeline', 'contentItemID', 'ITEM-PDF-1');
            badChunk.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            badChunk.SetExtension('Pipeline', 'pageNumber', 5);
            badChunk.SetExtension('Pipeline', 'segmentTitle', 'Pages 9\u20133');

            const results = await new CorruptRangeEmbedStage().Finalize([badChunk], makeContext());
            expect(results[0].Outcome.Status).toBe('Failed');
        });

        it('should mark un-segmented PDFs exceeding MaxPdfPages Fatal and retry STORAGE_UNAVAILABLE', async () => {
            const scan8 = BuildFixturePdf({ Pages: Array.from({ length: 8 }, () => []) });
            const tempHandle = await writeTempPdf(scan8, 'unsegmented.pdf');

            class UnsegmentedPdfEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute('FILE-PDF-8')]));
                }
                protected override async ResolveModelCapabilities(): Promise<FileCapabilities | null> {
                    return GEMINI_2_CAPS;
                }
                protected override async DownloadMediaTempFile(): Promise<DownloadedTempMediaFile> {
                    return tempHandle;
                }
            }

            vi.spyOn(contentAutotagging, 'LoadContentItemTags').mockResolvedValue(new Map());
            const passthroughChunk = new WorkingRecord(
                new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/unsegmented.pdf#segment-0', 'C-RAW'),
            );
            passthroughChunk.Propose('Modality', 'multimodal', 8, 'Segment');
            passthroughChunk.SetExtension('Pipeline', 'contentItemID', 'ITEM-PDF-1');

            const fatalRes = await new UnsegmentedPdfEmbedStage().Finalize([passthroughChunk], makeContext());
            expect(fatalRes[0].Outcome.Status).toBe('Failed');

            class OutageEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute('FILE-PDF-8')]));
                }
                protected override async ResolveModelCapabilities(): Promise<FileCapabilities | null> {
                    return GEMINI_2_CAPS;
                }
                protected override async DownloadMediaTempFile(): Promise<DownloadedTempMediaFile> {
                    throw new ContentMediaLoadError('storage down', 'STORAGE_UNAVAILABLE');
                }
            }

            const retryRes = await new OutageEmbedStage().Finalize([passthroughChunk], makeContext());
            expect(retryRes[0].Outcome.Status).toBe('Retry');
        });

        it('should isolate multi-record VendorValidationError so valid siblings succeed and only the bad record fails Fatal', async () => {
            class IsolatingEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute(null)]));
                }
                protected override async ResolveModelCapabilities(): Promise<FileCapabilities | null> {
                    return GEMINI_2_CAPS;
                }
            }

            vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding').mockImplementation(async (params) => {
                const contents = params.Contents ?? [];
                const hasBad = contents.some(
                    (c) => Array.isArray(c) && c.some((b) => b.content.includes('BAD_BLOCK')),
                );
                if (hasBad) {
                    return {
                        Success: false,
                        Vectors: [],
                        PromptRunID: null,
                        TokensUsed: 0,
                        Cost: 0,
                        ErrorMessage: 'invalid payload',
                        ErrorInfo: { errorType: 'VendorValidationError', severity: 'Fatal', canFailover: false },
                        ExecutionTimeMs: 1,
                    };
                }
                return {
                    Success: true,
                    Vectors: contents.map(() => [0.5, 0.5]),
                    PromptRunID: null,
                    TokensUsed: 5,
                    Cost: 0,
                    ErrorMessage: null,
                    ExecutionTimeMs: 1,
                    ModelID: 'MODEL-GEMINI-2',
                };
            });
            const upsertSpy = vi.spyOn(contentAutotagging, 'UpsertVectorRecords').mockResolvedValue({ success: true } as never);
            vi.spyOn(contentAutotagging, 'LoadContentItemTags').mockResolvedValue(new Map());

            const good = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/a#0', 'C-GOOD'));
            good.Propose('Modality', 'multimodal', 8, 'Segment');
            good.SetExtension('Pipeline', 'embedContent', [{ type: 'image_url', content: 'data:image/png;base64,GOOD', mimeType: 'image/png' }]);

            const bad = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/a#1', 'C-BAD'));
            bad.Propose('Modality', 'multimodal', 8, 'Segment');
            bad.SetExtension('Pipeline', 'embedContent', [{ type: 'image_url', content: 'data:image/png;base64,BAD_BLOCK', mimeType: 'image/png' }]);

            const results = await new IsolatingEmbedStage().Finalize([good, bad], makeContext());
            expect(results.find((r) => r.Key === 'C-GOOD')?.Outcome.Status).toBe('Complete');
            expect(results.find((r) => r.Key === 'C-BAD')?.Outcome.Status).toBe('Failed');
            expect(upsertSpy).toHaveBeenCalledTimes(1);
            expect(upsertSpy.mock.calls[0][0]).toHaveLength(1);
        });

        it('should not misclassify a concrete image/png multimodal record (in-memory MIME or cold-hydrated FileType) as PDF even when its URL ends in .pdf', async () => {
            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/misnamed.pdf', 'ITEM-PNG-URL'));
            record.Propose('Modality', 'multimodal', 8, 'Extract');
            record.SetExtension('Pipeline', 'mimeType', 'image/png');
            record.SetExtension('Pipeline', 'fileID', 'FILE-PNG-MISNAMED');

            const outcome = await new SegmentStage().Run(record, makeContext());
            expect(outcome.Status).toBe('Complete');
            expect(record.GetExtension<string>('Segment', 'segmenterKey')).toBe('MediaPassthrough');
            expect(record.Children).toHaveLength(1);

            // Cold-hydrated record without Pipeline.mimeType but with FileType = 'png'
            const coldPng = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/misnamed-cold.pdf', 'ITEM-PNG-COLD'));
            coldPng.Restore('Modality', 'multimodal', 8, 'Extract');
            coldPng.Restore('FileType', 'png', 8, 'Extract.Signature');
            coldPng.SetExtension('Pipeline', 'fileID', 'FILE-PNG-COLD');

            const coldOutcome = await new SegmentStage().Run(coldPng, makeContext());
            expect(coldOutcome.Status).toBe('Complete');
            expect(coldPng.GetExtension<string>('Segment', 'segmenterKey')).toBe('MediaPassthrough');
            expect(coldPng.Children).toHaveLength(1);
        });
    });

    describe('GraphStageSectionLoader multimodal PDF per-window slicing', () => {
        it('should download once and slice each MultimodalPdf chunk to its exact page window without collapsing into timed segments', async () => {
            const scan10 = BuildFixturePdf({ Pages: Array.from({ length: 10 }, () => []) });
            const tempHandle = await writeTempPdf(scan10, 'graph-manual.pdf');
            const downloadSpy = vi
                .spyOn(ContentMediaLoader.prototype, 'DownloadFileToTempFile')
                .mockResolvedValue(tempHandle);
            const cleanupSpy = vi.spyOn(tempHandle, 'Cleanup');

            const itemRecord = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/graph-manual.pdf', 'ITEM-GRAPH-1'));
            itemRecord.Propose('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            itemRecord.SetExtension('Pipeline', 'fileID', 'FILE-GRAPH-10');

            const chunk1 = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/graph-manual.pdf#segment-0', 'C1'));
            chunk1.Propose('Modality', 'multimodal', 8, 'Segment');
            chunk1.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            chunk1.SetExtension('Pipeline', 'pageNumber', 1);
            chunk1.SetExtension('Pipeline', 'segmentTitle', 'Pages 1\u20136');
            chunk1.SetExtension('Pipeline', 'sequence', 0);

            const chunk2 = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/graph-manual.pdf#segment-1', 'C2'));
            chunk2.Propose('Modality', 'multimodal', 8, 'Segment');
            chunk2.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            chunk2.SetExtension('Pipeline', 'pageNumber', 7);
            chunk2.SetExtension('Pipeline', 'segmentTitle', 'Pages 7\u201310');
            chunk2.SetExtension('Pipeline', 'sequence', 1);

            itemRecord.AddChild(chunk1);
            itemRecord.AddChild(chunk2);

            const sections = await LoadChunksForGraphRecord(
                itemRecord,
                'SRC-1',
                [],
                { Name: null, ID: null },
                null,
                makeContext(),
            );
            expect(downloadSpy).toHaveBeenCalledTimes(1);
            expect(cleanupSpy).toHaveBeenCalledTimes(1);
            expect(sections).toHaveLength(2);
            expect(sections[0].MediaChunkRanges).toBeUndefined();
            expect(sections[1].MediaChunkRanges).toBeUndefined();
            expect(sections[0].MediaBlocks).toHaveLength(1);
            expect(sections[1].MediaBlocks).toHaveLength(1);
            expect(sections[0].MediaBlocks![0].SourceMediaKey).toBe('file:FILE-GRAPH-10:pages-1-6');
            expect(sections[1].MediaBlocks![0].SourceMediaKey).toBe('file:FILE-GRAPH-10:pages-7-10');

            const slice1Bytes = Buffer.from(
                sections[0].MediaBlocks![0].Content.replace(/^data:application\/pdf;base64,/, ''),
                'base64',
            );
            const slice2Bytes = Buffer.from(
                sections[1].MediaBlocks![0].Content.replace(/^data:application\/pdf;base64,/, ''),
                'base64',
            );
            expect(await CountPdfPages(slice1Bytes)).toBe(6);
            expect(await CountPdfPages(slice2Bytes)).toBe(4);
        });

        it('should cache PDF load failure across sibling MultimodalPdf chunks instead of falling back to unsliced LoadForWorkingRecord', async () => {
            const downloadSpy = vi
                .spyOn(ContentMediaLoader.prototype, 'DownloadFileToTempFile')
                .mockRejectedValue(new ContentMediaLoadError('corrupt pdf', 'UNSUPPORTED_MIME'));
            const loadForRecordSpy = vi.spyOn(ContentMediaLoader.prototype, 'LoadForWorkingRecord');

            const itemRecord = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/bad-graph.pdf', 'ITEM-GRAPH-BAD'));
            itemRecord.Propose('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            itemRecord.SetExtension('Pipeline', 'fileID', 'FILE-GRAPH-BAD');

            const chunk1 = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/bad-graph.pdf#segment-0', 'CB1'));
            chunk1.Propose('Modality', 'multimodal', 8, 'Segment');
            chunk1.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            chunk1.SetExtension('Pipeline', 'pageNumber', 1);
            chunk1.SetExtension('Pipeline', 'segmentTitle', 'Pages 1\u20136');

            const chunk2 = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/bad-graph.pdf#segment-1', 'CB2'));
            chunk2.Propose('Modality', 'multimodal', 8, 'Segment');
            chunk2.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            chunk2.SetExtension('Pipeline', 'pageNumber', 7);
            chunk2.SetExtension('Pipeline', 'segmentTitle', 'Pages 7\u201310');

            itemRecord.AddChild(chunk1);
            itemRecord.AddChild(chunk2);

            const sections = await LoadChunksForGraphRecord(
                itemRecord,
                'SRC-1',
                [],
                { Name: null, ID: null },
                null,
                makeContext(),
            );
            expect(downloadSpy).toHaveBeenCalledTimes(1);
            expect(loadForRecordSpy).not.toHaveBeenCalled();
            expect(sections).toHaveLength(2);
            expect(sections[0].MediaLoadError).toContain('corrupt pdf');
            expect(sections[1].MediaLoadError).toContain('corrupt pdf');
        });

        it('should slice MultimodalPdf chunks returned by a custom GraphSectionLoaderStore.LoadItemChunks hook', async () => {
            const scan10 = BuildFixturePdf({ Pages: Array.from({ length: 10 }, () => []) });
            const tempHandle = await writeTempPdf(scan10, 'store-handbook.pdf');
            const downloadSpy = vi
                .spyOn(ContentMediaLoader.prototype, 'DownloadFileToTempFile')
                .mockResolvedValue(tempHandle);
            const loadForRecordSpy = vi.spyOn(ContentMediaLoader.prototype, 'LoadForWorkingRecord');

            const itemRecord = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/store.pdf', 'ITEM-STORE-PDF'));
            itemRecord.Propose('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            itemRecord.SetExtension('Pipeline', 'fileID', 'FILE-STORE-10');

            const sections = await LoadChunksForGraphRecord(
                itemRecord,
                'SRC-1',
                [],
                { Name: null, ID: null },
                {
                    LoadItemChunks: async () => [
                        {
                            ChunkID: 'SC1',
                            ContentItemID: 'ITEM-STORE-PDF',
                            ContentSourceID: 'SRC-1',
                            ContentItemTitle: 'Handbook',
                            Text: '',
                            HeadingPath: 'Pages 1\u20136',
                            Sequence: 0,
                            Modality: 'multimodal',
                            PageNumber: 1,
                        },
                        {
                            ChunkID: 'SC2',
                            ContentItemID: 'ITEM-STORE-PDF',
                            ContentSourceID: 'SRC-1',
                            ContentItemTitle: 'Handbook',
                            Text: '',
                            HeadingPath: 'Pages 7\u201310',
                            Sequence: 1,
                            Modality: 'multimodal',
                            PageNumber: 7,
                        },
                    ],
                },
                makeContext(),
            );
            expect(downloadSpy).toHaveBeenCalledTimes(1);
            expect(loadForRecordSpy).not.toHaveBeenCalled();
            expect(sections).toHaveLength(2);
            expect(sections[0].MediaBlocks![0].SourceMediaKey).toBe('file:FILE-STORE-10:pages-1-6');
            expect(sections[1].MediaBlocks![0].SourceMediaKey).toBe('file:FILE-STORE-10:pages-7-10');
        });
    });

    describe('Pass-5 re-extraction, transient capability, and child commit regressions', () => {
        it('should refetch remote multimodal PDFs with persisted FileID on re-extraction (OCR to text + scanned v2 replacement) while preserving upload:// FileID reads', async () => {
            // 1) Remote scanned PDF updated to OCR'd searchable prose
            const ocrPdf = BuildFixturePdf({ Pages: [['Now searchable after OCR']] });
            fetchContent.mockResolvedValueOnce({ Content: ocrPdf, ContentType: 'application/pdf' });
            const remoteOcr = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/remote.pdf', 'ITEM-REM-1'));
            remoteOcr.Restore('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            remoteOcr.Restore('FileType', 'PDF', 8, 'Extract.Signature');
            remoteOcr.SetExtension('Pipeline', 'fileID', 'FILE-OLD-SCAN');

            const ocrOutcome = await new ExtractStage().Run(
                remoteOcr,
                makeContext({ MultiModalEnabled: true, ObjectKeyTemplate: 'tenant/{ContentSourceID}/{RecordID}.pdf' }),
            );
            expect(ocrOutcome.Status).toBe('Complete');
            expect(fetchContent).toHaveBeenCalledTimes(1);
            expect(remoteOcr.Get('Modality')).toBe('text');
            expect(remoteOcr.GetExtension<string[]>('Pipeline', 'completionClears')).toContain('FileID');
            expect(remoteOcr.GetExtension<boolean>('Pipeline', 'deleteSupersededFile')).toBe(true);

            // 2) Remote scanned PDF replaced by scanned v2 uploads a content-addressed replacement copy
            const scanV2 = BuildFixturePdf({ Pages: [[], [], [], []] });
            fetchContent.mockResolvedValueOnce({ Content: scanV2, ContentType: 'application/pdf' });
            const uploadSpy = vi.spyOn(FileStorageEngine.Instance, 'UploadFile').mockResolvedValue({
                FileID: 'FILE-NEW-SCAN-V2',
                StoragePath: 'tenant/SRC-1/ITEM-REM-2-deadbeefcafe.pdf',
            } as never);
            const remoteV2 = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/remote-v2.pdf', 'ITEM-REM-2'));
            remoteV2.SetExtension('Pipeline', 'contentSourceID', 'SRC-1');
            remoteV2.Restore('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            remoteV2.Restore('FileType', 'PDF', 8, 'Extract.Signature');
            remoteV2.SetExtension('Pipeline', 'fileID', 'FILE-OLD-SCAN-V1');
            remoteV2.SetExtension('Pipeline', 'storedChecksum', '0'.repeat(64));

            const v2Outcome = await new ExtractStage().Run(
                remoteV2,
                makeContext({ MultiModalEnabled: true, ObjectKeyTemplate: 'tenant/{ContentSourceID}/{RecordID}.pdf' }),
            );
            expect(v2Outcome.Status).toBe('Complete');
            expect(uploadSpy).toHaveBeenCalledTimes(1);
            expect(uploadSpy.mock.calls[0][0].fileName).toMatch(/^ITEM-REM-2-[0-9a-f]{8}-[0-9a-f]{8}\.pdf$/);
            expect(remoteV2.GetExtension<Record<string, unknown>>('Pipeline', 'columns')?.FileID).toBe('FILE-NEW-SCAN-V2');
            expect(remoteV2.GetExtension<boolean>('Pipeline', 'deleteSupersededFile')).toBe(true);

            // 3) Unchanged remote scanned PDF (checksum === storedChecksum) skips re-upload cleanly
            const { createHash } = await import('node:crypto');
            const sameHash = createHash('sha256').update(scanV2).digest('hex');
            fetchContent.mockResolvedValueOnce({ Content: scanV2, ContentType: 'application/pdf' });
            uploadSpy.mockClear();
            const remoteSame = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/remote-same.pdf', 'ITEM-REM-3'));
            remoteSame.SetExtension('Pipeline', 'contentSourceID', 'SRC-1');
            remoteSame.Restore('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            remoteSame.Restore('FileType', 'PDF', 8, 'Extract.Signature');
            remoteSame.SetExtension('Pipeline', 'fileID', 'FILE-EXISTING-SAME');
            remoteSame.SetExtension('Pipeline', 'storedChecksum', sameHash);

            const sameOutcome = await new ExtractStage().Run(
                remoteSame,
                makeContext({ MultiModalEnabled: true, ObjectKeyTemplate: 'tenant/{ContentSourceID}/{RecordID}.pdf' }),
            );
            expect(sameOutcome.Status).toBe('Complete');
            expect(uploadSpy).not.toHaveBeenCalled();
            expect(remoteSame.GetExtension<boolean>('Pipeline', 'deleteSupersededFile')).toBeUndefined();
        });

        it('should cache permanent FILE_NOT_FOUND download failures across sibling PDF chunks in EmbedStage', async () => {
            const downloadSpy = vi
                .spyOn(ContentMediaLoader.prototype, 'DownloadFileToTempFile')
                .mockRejectedValue(new ContentMediaLoadError('missing file', 'FILE_NOT_FOUND'));

            class MissingFileEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute('FILE-MISSING-99')]));
                }
                protected override async ResolveModelCapabilities() {
                    return GEMINI_2_CAPS;
                }
            }

            const c1 = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/gone.pdf#segment-0', 'CH-G1'));
            c1.Propose('Modality', 'multimodal', 8, 'Segment');
            c1.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            c1.SetExtension('Pipeline', 'pageNumber', 1);
            c1.SetExtension('Pipeline', 'segmentTitle', 'Pages 1\u20136');
            c1.SetExtension('Pipeline', 'fileID', 'FILE-MISSING-99');

            const c2 = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/gone.pdf#segment-1', 'CH-G2'));
            c2.Propose('Modality', 'multimodal', 8, 'Segment');
            c2.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            c2.SetExtension('Pipeline', 'pageNumber', 7);
            c2.SetExtension('Pipeline', 'segmentTitle', 'Pages 7\u201312');
            c2.SetExtension('Pipeline', 'fileID', 'FILE-MISSING-99');

            const stage = new MissingFileEmbedStage();
            const ctx = makeContext();
            await stage.Run(c1, ctx);
            await stage.Run(c2, ctx);
            const results = await stage.Finalize([c1, c2], ctx);
            expect(downloadSpy).toHaveBeenCalledTimes(1);
            expect(results.map((r) => r.Outcome.Status)).toEqual(['Failed', 'Failed']);
            expect(results.every((r) => !('Retryable' in r.Outcome) || r.Outcome.Retryable === false)).toBe(true);
        });

        it('should return Retry (not Fatal) when embedding capabilities are transiently null on a >6-page PDF chunk', async () => {
            const scan10 = BuildFixturePdf({ Pages: Array.from({ length: 10 }, () => []) });
            const tempHandle = await writeTempPdf(scan10, 'wide.pdf');
            vi.spyOn(ContentMediaLoader.prototype, 'DownloadFileToTempFile').mockResolvedValue(tempHandle);
            const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding');

            class NullCapsEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute('FILE-WIDE-10')]));
                }
                protected override async ResolveModelCapabilities() {
                    return null;
                }
            }

            const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/wide.pdf#segment-0', 'CH-WIDE'));
            chunk.Propose('Modality', 'multimodal', 8, 'Segment');
            chunk.SetExtension('Pipeline', 'segmenterKey', MULTIMODAL_PDF_SEGMENTER_KEY);
            chunk.SetExtension('Pipeline', 'pageNumber', 1);
            chunk.SetExtension('Pipeline', 'endPage', 10);
            chunk.SetExtension('Pipeline', 'segmentTitle', 'Pages 1\u201310');
            chunk.SetExtension('Pipeline', 'fileID', 'FILE-WIDE-10');

            const stage = new NullCapsEmbedStage();
            const ctx = makeContext();
            await stage.Run(chunk, ctx);
            const results = await stage.Finalize([chunk], ctx);
            expect(results).toHaveLength(1);
            expect(results[0].Outcome.Status).toBe('Retry');
            expect(runEmbeddingSpy).not.toHaveBeenCalled();
        });

        it('should reject explicit file_url data:application/pdf blocks lacking mimeType on image-only models', async () => {
            const runEmbeddingSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding');

            class ImageOnlyEmbedStage extends EmbedStage {
                protected override async RouteRecords(records: readonly WorkingRecord[]) {
                    return new Map(records.map((r) => [r.Identity.Key, makeRoute(null)]));
                }
                protected override async ResolveModelCapabilities() {
                    return IMAGE_ONLY_CAPS;
                }
            }

            const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://example.test/imgonly.pdf#0', 'CH-IMGONLY'));
            chunk.Propose('Modality', 'multimodal', 8, 'Segment');
            chunk.SetExtension('Pipeline', 'embedContent', [
                { type: 'file_url', content: 'data:application/pdf;base64,JVBERi0xLjQK' },
            ]);

            const stage = new ImageOnlyEmbedStage();
            const ctx = makeContext();
            await stage.Run(chunk, ctx);
            const results = await stage.Finalize([chunk], ctx);
            expect(results).toHaveLength(1);
            expect(results[0].Outcome.Status).toBe('Skipped');
            expect(runEmbeddingSpy).not.toHaveBeenCalled();
        });

        it('should clear FileID via Pipeline.completionClears when WorkingRecordCommitter.CommitChild updates an existing archive member', async () => {
            const { WorkingRecordCommitter } = await import('../WorkingRecordCommitter.js');
            const entityObj: Record<string, unknown> = {
                ID: 'ITEM-ARCH-CHILD-1',
                URL: 'https://example.test/archive.zip#scan.pdf',
                Checksum: 'old-scanned-hash',
                FileID: 'FILE-STALE-SCAN',
                Modality: 'multimodal',
                Text: '',
                ExtractionStatus: 'Complete',
                TaggingStatus: 'Complete',
                SegmentationStatus: 'Complete',
                EmbeddingStatus: 'Complete',
                FieldConfidence: JSON.stringify({ Modality: { Score: 8, SetBy: 'Extract.MultimodalPdf' } }),
                EntityInfo: { Name: 'MJ: Content Items' },
                Fields: [
                    'ID',
                    'URL',
                    'Checksum',
                    'FileID',
                    'Modality',
                    'Text',
                    'ExtractionStatus',
                    'TaggingStatus',
                    'SegmentationStatus',
                    'EmbeddingStatus',
                    'FieldConfidence',
                ].map((Name) => ({ Name })),
                InnerLoad: async () => true,
                Save: async () => true,
            };
            const cleanupEvents: string[] = [];
            vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockResolvedValue({
                ObjectKey: 'tenant/SRC-1/archive-scan.pdf',
                Driver: {
                    DeleteObject: async (key: string) => {
                        cleanupEvents.push(`DeleteObject:${key}`);
                    },
                },
            } as never);
            const provider = {
                GetEntityObject: async (entityName: string) => {
                    if (entityName === 'MJ: Files') {
                        return {
                            ProviderID: 'P1',
                            InnerLoad: async () => true,
                            Delete: async () => {
                                cleanupEvents.push('File.Delete');
                                return true;
                            },
                        };
                    }
                    return entityObj;
                },
                RunView: async () => ({ Success: true, Results: [{ ID: 'ITEM-ARCH-CHILD-1' }] }),
            } as never;

            const child = new WorkingRecord(
                new WorkingRecordIdentity('Content Item', 'https://example.test/archive.zip#scan.pdf', 'ITEM-ARCH-CHILD-1'),
            );
            child.Propose('Text', 'Now OCR searchable text', 6, 'Extract');
            child.Propose('Modality', 'text', 8, 'Extract.Text');
            child.SetExtension('Pipeline', 'checksum', 'a'.repeat(64));
            child.SetExtension('Pipeline', 'completionClears', ['FileID']);
            child.SetExtension('Pipeline', 'deleteSupersededFile', true);

            const committer = new WorkingRecordCommitter(provider, { ID: 'u-1', Name: 'Tester' } as never);
            await committer.CommitChild(
                child,
                { ContentSourceID: 'SRC-1' },
                'ExtractionStatus',
                'Complete',
            );
            expect(entityObj.FileID).toBeNull();
            expect(entityObj.Modality).toBe('text');
            expect(entityObj.Text).toBe('Now OCR searchable text');
            expect(cleanupEvents).toEqual(['DeleteObject:tenant/SRC-1/archive-scan.pdf', 'File.Delete']);
        });

        it('should clean up an unused speculative upload when CommitChild sees an unchanged archive member checksum', async () => {
            const { WorkingRecordCommitter } = await import('../WorkingRecordCommitter.js');
            const sameHash = 'b'.repeat(64);
            const entityObj: Record<string, unknown> = {
                ID: 'ITEM-ARCH-SAME',
                URL: 'https://example.test/archive.zip#scan.pdf',
                Checksum: sameHash,
                FileID: 'FILE-EXISTING-1',
                Modality: 'multimodal',
                Text: '',
                ExtractionStatus: 'Complete',
                TaggingStatus: 'Complete',
                SegmentationStatus: 'Complete',
                EmbeddingStatus: 'Complete',
                FieldConfidence: JSON.stringify({ Modality: { Score: 8, SetBy: 'Extract.MultimodalPdf' } }),
                EntityInfo: { Name: 'MJ: Content Items' },
                Fields: [
                    'ID',
                    'URL',
                    'Checksum',
                    'FileID',
                    'Modality',
                    'Text',
                    'ExtractionStatus',
                    'TaggingStatus',
                    'SegmentationStatus',
                    'EmbeddingStatus',
                    'FieldConfidence',
                ].map((Name) => ({ Name })),
                InnerLoad: async () => true,
                Save: async () => true,
            };
            const deletedFileIDs: string[] = [];
            const deletedBlobs: string[] = [];
            vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockResolvedValue({
                ObjectKey: 'tenant/SRC-1/archive-scan-unused.pdf',
                Driver: {
                    DeleteObject: async (key: string) => {
                        deletedBlobs.push(key);
                    },
                },
            } as never);
            const fileKeys: Record<string, string> = {
                'FILE-EXISTING-1': 'tenant/SRC-1/archive-scan-v1.pdf',
                'FILE-UNUSED-SPECULATIVE': 'tenant/SRC-1/archive-scan-unused.pdf',
            };
            const provider = {
                GetEntityObject: async (entityName: string) => {
                    if (entityName === 'MJ: Files') {
                        const fileMock = {
                            ProviderID: 'P1',
                            ProviderKey: '',
                            InnerLoad: async (key: { KeyValuePairs: Array<{ Value: string }> }) => {
                                const id = String(key.KeyValuePairs[0].Value);
                                fileMock.ProviderKey = fileKeys[id] ?? '';
                                (fileMock as { _id?: string })._id = id;
                                return true;
                            },
                            Delete: async () => {
                                deletedFileIDs.push((fileMock as { _id?: string })._id ?? '');
                                return true;
                            },
                        };
                        return fileMock;
                    }
                    return entityObj;
                },
                RunView: async () => ({ Success: true, Results: [{ ID: 'ITEM-ARCH-SAME' }] }),
            } as never;

            const child = new WorkingRecord(
                new WorkingRecordIdentity('Content Item', 'https://example.test/archive.zip#scan.pdf', 'ITEM-ARCH-SAME'),
            );
            child.Propose('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            child.SetExtension('Pipeline', 'checksum', sameHash);
            child.SetExtension('Pipeline', 'columns', { FileID: 'FILE-UNUSED-SPECULATIVE' });
            child.SetExtension('Pipeline', 'deleteSupersededFile', true);

            const committer = new WorkingRecordCommitter(provider, { ID: 'u-1', Name: 'Tester' } as never);
            await committer.CommitChild(child, { ContentSourceID: 'SRC-1' }, 'ExtractionStatus', 'Complete');
            expect(entityObj.FileID).toBe('FILE-EXISTING-1');
            expect(deletedBlobs).toEqual(['tenant/SRC-1/archive-scan-unused.pdf']);
            expect(deletedFileIDs).toEqual(['FILE-UNUSED-SPECULATIVE']);

            // Shared ProviderKey guard: if the unused row shares (ProviderID, ProviderKey) with the active FileID,
            // never delete the backing blob (only delete the orphaned MJ: Files row).
            deletedBlobs.length = 0;
            deletedFileIDs.length = 0;
            fileKeys['FILE-SHARED-KEY'] = fileKeys['FILE-EXISTING-1'];
            const childShared = new WorkingRecord(
                new WorkingRecordIdentity('Content Item', 'https://example.test/archive.zip#scan.pdf', 'ITEM-ARCH-SAME'),
            );
            childShared.Propose('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            childShared.SetExtension('Pipeline', 'checksum', sameHash);
            childShared.SetExtension('Pipeline', 'columns', { FileID: 'FILE-SHARED-KEY' });
            childShared.SetExtension('Pipeline', 'deleteSupersededFile', true);
            await committer.CommitChild(childShared, { ContentSourceID: 'SRC-1' }, 'ExtractionStatus', 'Complete');
            expect(deletedBlobs).toEqual([]);
            expect(deletedFileIDs).toEqual(['FILE-SHARED-KEY']);
        });

        it('should reset Modality and clear FileID when a remote multimodal PDF URL starts serving plain text', async () => {
            const plainBytes = Buffer.from('This URL now serves plain text notice content.', 'utf8');
            fetchContent.mockResolvedValueOnce({
                Content: plainBytes,
                ContentType: 'text/plain',
                ResolvedURL: 'https://example.test/notice.txt',
            });
            const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://example.test/now-text.pdf', 'ITEM-NOW-TEXT'));
            record.SetExtension('Pipeline', 'contentSourceID', 'SRC-1');
            record.Restore('Modality', 'multimodal', 8, 'Extract.MultimodalPdf');
            record.Restore('FileType', 'PDF', 5, 'Extract.Extension');
            record.SetExtension('Pipeline', 'fileID', 'FILE-OLD-PDF');

            const outcome = await new ExtractStage().Run(
                record,
                makeContext({ MultiModalEnabled: true, ObjectKeyTemplate: 'tenant/{ContentSourceID}/{RecordID}.pdf' }),
            );
            expect(outcome.Status).toBe('Complete');
            expect(record.Get('Modality')).toBe('text');
            expect(record.GetExtension<string[]>('Pipeline', 'completionClears')).toContain('FileID');
            expect(record.GetExtension<boolean>('Pipeline', 'deleteSupersededFile')).toBe(true);
        });
    });
});
