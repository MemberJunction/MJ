/**
 * @fileoverview {@link ExtractStage} — turning a Content Item's bytes into text.
 *
 * Runs over Content Item; ready when `ExtractionStatus = 'Pending'`. Fetches, resolves a file type,
 * selects an extractor and proposes what it read. An archive member goes through the same
 * detect → cascade → extract path as any fetched document.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { CompositeKey, LogError, LogStatus } from '@memberjunction/core';
import { KnowledgeHubMetadataEngine, MJFileEntity } from '@memberjunction/core-entities';
import { CountPdfPages, DEFAULT_MAX_PDF_SOURCE_BYTES, IsPdfMagicBytes, PdfPageWindowError } from '@memberjunction/document-parsing';
import { RegisterClass } from '@memberjunction/global';
import { HttpError, IsHttpError } from '@memberjunction/network-utils';
import { FileStorageEngine, IsSafeStorageObjectKey } from '@memberjunction/storage';
import {
    AccessArtifact,
    ArchiveBudget,
    BasePageRenderer,
    BasePageRenderPolicy,
    IsHtmlContentType,
    BasePipelineStage,
    ContentBlock,
    DetectByteSignature,
    ExtractResult,
    FatalStageError,
    FileTypeEvidenceConfidenceKey,
    IsPlausibleText,
    ResolveWebFetchSettings,
    LocatorBatchFetchResult,
    ObjectKeyResolutionError,
    Outcome,
    ResolveConfidence,
    ResolvedConfidenceScale,
    ResolveFileType,
    ResolveObjectKey,
    ConfiguredValue,
    NonEmptyString,
    SourceConfigurationLayers,
    SourceLayers,
    TuningFor,
    Signature,
    StageContext,
    StageDeclaration,
    StageOutcome,
    TransientStageError,
    WebFetchSettings,
    WorkingRecord,
    WorkingRecordEntity,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import { ContentSourceConfigurationResolver, ResolvedSourceConfiguration } from '../ContentSourceConfigurationResolver.js';
import { FetchContent, FetchRequest, FetchResponse, ProbeContentType } from '../ContentFetcher.js';
import { DetectionCatalog } from '../DetectionCatalog.js';
import { IsUploadItemURL } from '../UploadLocator.js';
import { SelectExtractor } from '../ExtractorCascade.js';
import { ResolveSourceDriver } from './DiscoverStage.js';

/** The registered name. */
export const EXTRACT_STAGE = 'Extract';

interface ArchiveTreeState {
    Budget?: ArchiveBudget;
}

/**
 * Fetches a record's bytes and reads them into text. Non-text content is not a reason to skip —
 * "this is an image" is Extract doing its job — unless the source has multi-modal handling off.
 */
@RegisterClass(BasePipelineStage, EXTRACT_STAGE)
export class ExtractStage extends BasePipelineStage {
    public readonly Name = EXTRACT_STAGE;
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'ExtractionStatus';
    private _detection?: DetectionCatalog;

    public override get Declaration(): StageDeclaration {
        return {
            Reads: ['FileType'],
            Writes: ['Text', 'FileType', 'Title', 'Modality', 'Date', 'Decorator', 'ContentType'],
            ReadsExtensions: [],
            WritesExtensions: [`${EXTRACT_STAGE}.extractorKey`, `${EXTRACT_STAGE}.isFallback`],
        };
    }

    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        if (context.Signal.aborted) {
            return Outcome.Retry('cancelled before extraction started');
        }
        const url = record.Identity.EphemeralID;
        if (!url) {
            throw new FatalStageError('Extract was handed a record with no URL to fetch');
        }
        const source = await this.resolveSource(record, context);
        // Kept bytes are read back for uploads and archive members whose URL cannot be refetched.
        // Remote top-level multimodal PDFs with an ObjectKeyTemplate refetch from their URL so
        // updated or OCR'd PDFs are picked up without stranding items whose template was unset.
        const keptFileID = record.GetExtension<string>('Pipeline', 'fileID');
        const isRemoteMultimodalPdf =
            Boolean(keptFileID) &&
            Boolean(source.ObjectKeyTemplate) &&
            (await this.isRemoteMultimodalPdfReextract(record, url, context));
        const fetched = keptFileID && !isRemoteMultimodalPdf
            ? await this.readKeptFile(keptFileID, url, context)
            : (this.prefetched(record, url) ?? (await this.fetch(url, source, context)));
        const archiveState: ArchiveTreeState = {};
        const read = await this.detectAndRead(record, fetched.Content, fetched.ResolvedURL ?? url, source, context, archiveState, 0, fetched.ContentType);
        switch (read.Kind) {
            case 'NonText':
                return this.handleNonText(record, read.FileType, source, fetched, context, isRemoteMultimodalPdf);
            case 'NoExtractor':
                return this.fallbackText(record, fetched.Content, source, context, isRemoteMultimodalPdf)
                    ? Outcome.Complete(`read as plain text (no extractor for '${read.FileType || 'unknown'}')`)
                    : Outcome.Fatal(`No extractor handles '${read.FileType || 'unknown'}' and a plain-text read is unreadable`);
            case 'Read':
                return this.applyResult(record, read, url, source, context, archiveState, 0, fetched.Content, isRemoteMultimodalPdf);
        }
    }

    /**
     * Fetch a page of items in one session per source, when the source's driver can (`FetchBatch`). Each record
     * keeps what came back for it (`Extract.prefetched`), bytes or an error, and `Run` uses that instead of
     * fetching alone. Items whose bytes are kept, or whose driver cannot batch, are left to fetch alone.
     */
    public override async Prepare(records: readonly WorkingRecord[], context: StageContext): Promise<void> {
        const bySource = new Map<string, WorkingRecord[]>();
        for (const record of records) {
            const sourceID = record.GetExtension<string>('Pipeline', 'contentSourceID');
            if (sourceID && record.Identity.EphemeralID && !record.GetExtension<string>('Pipeline', 'fileID')) {
                bySource.set(sourceID, [...(bySource.get(sourceID) ?? []), record]);
            }
        }
        for (const [sourceID, group] of bySource) {
            if (context.Signal.aborted) {
                return;
            }
            try {
                await this.prefetchGroup(group, sourceID, context);
            } catch (error) {
                LogError(`ExtractStage: batch fetch for source '${sourceID}' failed; its items fetch one by one: ${messageOf(error)}`);
            }
        }
    }

    private async prefetchGroup(group: WorkingRecord[], sourceID: string, context: StageContext): Promise<void> {
        const source = await this.resolveSource(group[0], context);
        const resolved = source.Resolved;
        const driver = resolved?.DriverClass ? ResolveSourceDriver(resolved.DriverClass) : null;
        if (!resolved || !driver?.FetchBatch) {
            return;
        }
        const results = await driver.FetchBatch({
            URLs: group.map((r) => r.Identity.EphemeralID),
            ContentSourceID: sourceID,
            SourceURL: resolved.URL,
            Parameters: source.Parameters,
            Configuration: resolved.Configuration,
            Access: await context.ResolveAccess(sourceID),
            ContextUser: context.ContextUser,
            Provider: context.Provider,
            Signal: context.Signal,
        });
        const byURL = new Map(results.map((r) => [r.URL, r]));
        for (const record of group) {
            const result = byURL.get(record.Identity.EphemeralID);
            if (result && (result.Response || result.Error)) {
                record.SetExtension(EXTRACT_STAGE, 'prefetched', result);
            }
        }
        context.ReportProgress(`fetched ${byURL.size} of ${group.length} item(s) in one batch`);
    }

    /** What `Prepare` fetched for this record: its bytes, or the error its fetch ended in; undefined when nothing. */
    private prefetched(record: WorkingRecord, url: string): FetchResponse | undefined {
        const result = record.GetExtension<LocatorBatchFetchResult>(EXTRACT_STAGE, 'prefetched');
        if (!result) {
            return undefined;
        }
        if (result.Error) {
            throw this.classifyFetchError(url, result.Error);
        }
        return result.Response;
    }

    /** Detect the file type, then route the bytes: multi-modal, an extractor, or no extractor at all. */
    private async detectAndRead(
        record: WorkingRecord,
        content: Uint8Array,
        nameHint: string,
        source: ResolvedSource,
        context: StageContext,
        archiveState: ArchiveTreeState,
        archiveDepth: number,
        contentType?: string,
    ): Promise<ReadOutcome> {
        const rules = await this.detection(context).Rules();
        const fileType = this.resolveFileType(record, content, nameHint, rules.Signatures, source.Confidence);
        if (rules.NonTextFileTypes.has(fileType)) {
            record.Propose('Modality', this.modalityFor(fileType), source.Confidence.Modality, `${EXTRACT_STAGE}.Signature`);
            return { Kind: 'NonText', FileType: fileType };
        }
        const lowerFileType = fileType.toLowerCase();
        const selected = SelectExtractor({
            FileType: fileType,
            ExtractorKeyOverride: record.GetExtension<string>('Pipeline', 'extractorKeyOverride'),
            RunExtractorKey: source.RunExtractors?.[lowerFileType] ?? source.RunExtractorKey,
            SourceExtractorKey: source.SourceExtractors?.[lowerFileType] ?? source.SourceExtractorKey,
            ContentTypeExtractorKey: source.TypeExtractors?.[lowerFileType] ?? source.ContentTypeExtractorKey,
            FileTypeExtractorKey: rules.ExtractorByFileType.get(fileType),
        });
        if (!selected) {
            return { Kind: 'NoExtractor', FileType: fileType };
        }
        const tuning = TuningFor(source.Layers);
        const isArchive = selected.Key === 'Archive';
        const budget = isArchive ? this.prepareArchiveBudget(archiveState, source.Parameters, tuning, archiveDepth + 1) : archiveState.Budget;
        const result = await selected.Extractor.Extract({
            Content: content,
            FileType: fileType,
            URL: record.Identity.EphemeralID,
            ...(contentType ? { ContentType: contentType } : {}),
            Parameters: source.Parameters,
            Tuning: tuning,
            Confidence: source.Confidence,
            ArchiveBudget: budget,
            Options: this.extractorOptions(selected.Key, source, context),
            Signal: context.Signal,
            ReportProgress: (m) => context.ReportProgress(m),
        });
        // The receipt of what ran, so a misrouted item can be found and corrected.
        record.SetExtension(EXTRACT_STAGE, 'extractorKey', selected.Key);
        this.setColumns(record, { ExtractorKey: selected.Key });
        return { Kind: 'Read', FileType: fileType, Key: selected.Key, Result: result, IsArchive: isArchive };
    }

    /** Prepare or advance the shared tree-wide archive budget when an Archive extractor is about to run. */
    private prepareArchiveBudget(
        archiveState: ArchiveTreeState,
        parameters: Readonly<Record<string, string>>,
        tuning: ReturnType<typeof TuningFor>,
        nextDepth: number,
    ): ArchiveBudget | undefined {
        if (archiveState.Budget) {
            archiveState.Budget.CurrentDepth = nextDepth;
            return archiveState.Budget;
        }
        const fromSource = (value: string | undefined) => {
            const n = Number(value);
            return value !== undefined && Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
        };
        const maxMembers = fromSource(parameters.MaxArchiveMembers) ?? tuning.MaxArchiveMembers;
        const maxBytes = fromSource(parameters.MaxArchiveBytes) ?? tuning.MaxArchiveBytes;
        if (maxMembers === null || maxBytes === null) {
            return undefined;
        }
        const maxDepth = fromSource(parameters.MaxArchiveDepth) ?? tuning.MaxArchiveDepth;
        archiveState.Budget = {
            RemainingMembers: maxMembers,
            RemainingBytes: maxBytes,
            CurrentDepth: nextDepth,
            MaxDepth: maxDepth,
        };
        return archiveState.Budget;
    }

    /** Resolve and propose the file type. Returns '' when nothing resolved one. */
    private resolveFileType(
        record: WorkingRecord,
        content: Uint8Array,
        nameHint: string,
        signatures: readonly Signature[],
        scale: ResolvedConfidenceScale,
    ): string {
        const signature = DetectByteSignature(content, signatures);
        // Only a FileType proposed at FileTypeDeclared or higher counts as an explicit declaration.
        // Lower-confidence proposals (source default, or split/extension hints) yield to byte signatures.
        const stored = record.Get('FileType') as string | null;
        const confidence = record.GetConfidence('FileType');
        const declared = confidence >= scale.FileTypeDeclared;
        const extensionFallback = !declared && confidence >= scale.FileTypeExtension && stored ? `.${stored}` : null;
        const resolved = ResolveFileType({
            Declared: declared ? stored : null,
            Signature: signature?.FileType ?? null,
            SignatureIsUnambiguous: signature?.Unambiguous ?? false,
            FileName: nameHint || extensionFallback,
            SourceDefault: !declared && confidence < scale.FileTypeExtension ? stored : null,
        });
        if (resolved.FileType && resolved.Evidence) {
            const resolvedConfidence = scale[FileTypeEvidenceConfidenceKey[resolved.Evidence]];
            record.Propose('FileType', resolved.FileType, resolvedConfidence, `${EXTRACT_STAGE}.${resolved.Evidence}`);
        }
        return resolved.FileType ?? '';
    }

    /** One text block is this document's text; blocks carrying bytes (including a 1-member archive) or multiple blocks become children. */
    private async applyResult(
        record: WorkingRecord,
        read: ReadResult,
        url: string,
        source: ResolvedSource,
        context: StageContext,
        archiveState: ArchiveTreeState,
        archiveDepth: number,
        fetchedContent: Uint8Array,
        isRemoteMultimodalPdf = false,
    ): Promise<StageOutcome> {
        const blocks = read.Result.Blocks;
        if (blocks.length === 0) {
            if (read.FileType.toLowerCase() === 'pdf' && source.MultiModalEnabled) {
                return this.handleMultimodalPdf(record, fetchedContent, source, context, isRemoteMultimodalPdf);
            }
            return Outcome.Skipped(`${read.Key} found no content in this ${read.FileType || 'file'}`);
        }
        record.SetExtension(EXTRACT_STAGE, 'isFallback', read.Result.IsFallback === true);
        this.applyExtractExtensions(record, read.Result.Columns, read.Result.Request);
        if (blocks.length === 1 && !blocks[0].Content && !read.Result.IsContainer) {
            this.applyBlock(record, blocks[0], read.Result.IsFallback === true, source.Confidence, read.FileType, isRemoteMultimodalPdf);
            return Outcome.Complete(`read with ${read.Key}`);
        }
        record.SetExtension('Pipeline', 'checksum', this.sha256Bytes(fetchedContent));
        if (isRemoteMultimodalPdf && record.Get('Modality') === 'multimodal') {
            record.Propose(
                'Modality',
                'text',
                this.modalityOverrideConfidence(record, source.Confidence.Modality),
                `${EXTRACT_STAGE}.Text`,
            );
            if (!IsUploadItemURL(record.Identity.EphemeralID)) {
                this.clearOnCompletion(record, 'FileID');
                record.SetExtension('Pipeline', 'deleteSupersededFile', true);
            }
        }
        record.MarkComplete();
        const memberDepth = read.IsArchive ? archiveDepth + 1 : archiveDepth;
        // The container keeps its own identity; writing the first block onto it would mislabel a member as the whole.
        for (const [index, block] of blocks.entries()) {
            const child = this.toChild(record, block, block.URL ?? `${url}#${block.Key ?? `block-${index}`}`, source.Confidence);
            if (block.Content) {
                // Read now, while the bytes are in hand: the child's URL is the container's.
                await this.extractMember(child, block.Content, block.Key ?? '', source, context, archiveState, memberDepth);
            }
            record.AddChild(child);
        }
        return Outcome.Complete(`expanded into ${blocks.length} item(s) with ${read.Key}`);
    }

    /**
     * Read one archive member through the same path as any document. It ends read (Complete), kept
     * as an MJ File for its own turn (Pending), or closed out — never Pending with nothing behind it,
     * since a later fetch of its URL would expand the container again.
     */
    private async extractMember(
        child: WorkingRecord,
        bytes: Uint8Array,
        name: string,
        source: ResolvedSource,
        context: StageContext,
        archiveState: ArchiveTreeState,
        archiveDepth: number,
    ): Promise<void> {
        const read = await this.detectAndRead(child, bytes, name, source, context, archiveState, archiveDepth);
        if (read.Kind === 'NonText') {
            const versionTag = this.buildVersionTag(this.sha256Bytes(bytes));
            if (await this.keepOrComplete(child, bytes, source, context, undefined, versionTag)) {
                this.clearOnCompletion(child, 'Text');
                child.SetExtension('Pipeline', 'deleteSupersededFile', true);
            }
            return;
        }
        if (read.Kind === 'NoExtractor') {
            if (this.fallbackText(child, bytes, source, context)) {
                this.scheduleResetMultimodalChild(child);
            } else {
                child.MarkComplete();
            }
            return;
        }
        this.applyExtractExtensions(child, read.Result.Columns, read.Result.Request);
        const blocks = read.Result.Blocks;
        if (blocks.length === 1 && !blocks[0].Content && !read.Result.IsContainer) {
            if (blocks[0].Text.trim().length > 0) {
                this.applyBlock(child, blocks[0], read.Result.IsFallback === true, source.Confidence, read.FileType);
                // Only reset Modality/FileID if the existing child row was previously multimodal (or kept a FileID),
                // so ordinary existing text archive members (Modality = NULL) remain untouched no-ops.
                this.scheduleResetMultimodalChild(child);
            } else {
                child.MarkComplete();
            }
        } else if (blocks.length > 0) {
            child.SetExtension('Pipeline', 'checksum', this.sha256Bytes(bytes));
            const nextDepth = read.IsArchive ? archiveDepth + 1 : archiveDepth;
            const childUrl = child.Identity.EphemeralID;
            for (const [index, block] of blocks.entries()) {
                const grandChild = this.toChild(child, block, block.URL ?? `${childUrl}#${block.Key ?? `block-${index}`}`, source.Confidence);
                if (block.Content) {
                    await this.extractMember(grandChild, block.Content, block.Key ?? '', source, context, archiveState, nextDepth);
                }
                child.AddChild(grandChild);
            }
            this.scheduleResetMultimodalChild(child);
            child.MarkComplete();
        } else if (read.FileType.toLowerCase() === 'pdf' && source.MultiModalEnabled) {
            await this.keepOrCompleteMultimodalPdfMember(child, bytes, source, context);
        } else {
            child.MarkComplete();
        }
    }

    /** Keep a member's bytes for its own turn; when they cannot be kept, close it out. One bad member must not fail the archive. */
    private async keepOrComplete(
        child: WorkingRecord,
        content: Uint8Array,
        source: ResolvedSource,
        context: StageContext,
        contentType?: string,
        versionTag?: string,
    ): Promise<boolean> {
        if (!source.MultiModalEnabled) {
            child.MarkComplete();
            return false;
        }
        try {
            if (await this.persistDurableCopy(child, source, content, contentType, context, false, versionTag)) {
                child.SetExtension('Pipeline', 'checksum', this.sha256Bytes(content));
                return true;
            }
            LogStatus(`ExtractStage: '${child.Identity.EphemeralID}' is recorded but not read: this source keeps no durable copies`);
        } catch (error) {
            LogError(`ExtractStage: could not keep bytes for '${child.Identity.EphemeralID}': ${messageOf(error)}`);
        }
        child.MarkComplete();
        return false;
    }

    /** Route a scanned/zero-text PDF archive member to multimodal handling when valid; close it out if invalid. */
    private async keepOrCompleteMultimodalPdfMember(
        child: WorkingRecord,
        content: Uint8Array,
        source: ResolvedSource,
        context: StageContext,
    ): Promise<void> {
        if (!IsPdfMagicBytes(content) || content.byteLength > DEFAULT_MAX_PDF_SOURCE_BYTES) {
            if (content.byteLength > DEFAULT_MAX_PDF_SOURCE_BYTES) {
                LogError(
                    `ExtractStage: archive member PDF '${child.Identity.EphemeralID}' (${content.byteLength} bytes) ` +
                        `exceeds max multimodal PDF size (${DEFAULT_MAX_PDF_SOURCE_BYTES} bytes)`,
                );
            }
            child.MarkComplete();
            return;
        }
        try {
            const pageCount = await CountPdfPages(content);
            if (pageCount <= 0) {
                child.MarkComplete();
                return;
            }
        } catch (error: unknown) {
            LogError(`ExtractStage: archive member PDF '${child.Identity.EphemeralID}' has no text and cannot be processed visually: ${messageOf(error)}`);
            child.MarkComplete();
            return;
        }
        // Use a unique version tag so archive re-extraction never aliases ProviderKey with an existing
        // MJ: Files row; WorkingRecordCommitter cleans up whichever copy is unused/superseded on commit.
        const versionTag = this.buildVersionTag(this.sha256Bytes(content));
        if (await this.keepOrComplete(child, content, source, context, 'application/pdf', versionTag)) {
            child.Propose('Modality', 'multimodal', source.Confidence.Modality, `${EXTRACT_STAGE}.MultimodalPdf`);
            // Clear stale prose via completionClears (runs only when checksum changed in CommitChild,
            // so unchanged archive re-extractions stay a pure no-op without touching Text or EmbeddingStatus).
            this.clearOnCompletion(child, 'Text');
            child.SetExtension('Pipeline', 'deleteSupersededFile', true);
        }
    }

    /** The last-resort plain-text read, sanity-checked so mojibake never reaches tags, chunks and vectors. */
    private fallbackText(
        record: WorkingRecord,
        content: Uint8Array,
        source: ResolvedSource,
        context: StageContext,
        isRemoteMultimodalPdf = false,
    ): boolean {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(content);
        const tuning = TuningFor(source.Layers);
        if (!IsPlausibleText(text, tuning.MinimumPrintableRatio)) {
            return false;
        }
        record.Propose('Text', text, source.Confidence.FallbackText, `${EXTRACT_STAGE}.PlainTextFallback`);
        record.SetExtension(EXTRACT_STAGE, 'isFallback', true);
        record.SetExtension('Pipeline', 'checksum', this.sha256Text(text));
        if (isRemoteMultimodalPdf && record.Get('Modality') === 'multimodal') {
            record.Propose(
                'Modality',
                'text',
                this.modalityOverrideConfidence(record, source.Confidence.Modality),
                `${EXTRACT_STAGE}.Text`,
            );
            if (!IsUploadItemURL(record.Identity.EphemeralID)) {
                this.clearOnCompletion(record, 'FileID');
                record.SetExtension('Pipeline', 'deleteSupersededFile', true);
            }
        }
        return true;
    }

    /** Zero-text / scanned PDF with multi-modal handling enabled: validate pages, mark multimodal, and keep bytes. */
    private async handleMultimodalPdf(
        record: WorkingRecord,
        content: Uint8Array,
        source: ResolvedSource,
        context: StageContext,
        allowReplaceDurableCopy = false,
    ): Promise<StageOutcome> {
        if (!IsPdfMagicBytes(content)) {
            return Outcome.Skipped('Pdf found no content and bytes are not a valid PDF');
        }
        if (content.byteLength > DEFAULT_MAX_PDF_SOURCE_BYTES) {
            return Outcome.Fatal(
                `Zero-text PDF (${content.byteLength} bytes) exceeds maximum multimodal PDF size of ${DEFAULT_MAX_PDF_SOURCE_BYTES} bytes`,
            );
        }
        if (
            !context.IsTest &&
            !source.ObjectKeyTemplate &&
            (!record.GetExtension<string>('Pipeline', 'fileID') || allowReplaceDurableCopy)
        ) {
            // Without an ObjectKeyTemplate (or an immutable kept FileID for uploads/archive members),
            // no durable PDF copy can be kept/updated for downstream multimodal stages; skip without
            // wiping any prior prose or vectors.
            return Outcome.Skipped(
                'zero-text PDF cannot be routed to multi-modal handling because this source has no ObjectKeyTemplate to keep durable copies',
            );
        }
        let pageCount: number;
        try {
            pageCount = await CountPdfPages(content);
        } catch (error: unknown) {
            if (error instanceof PdfPageWindowError) {
                return Outcome.Fatal(`PDF has no extractable text and cannot be processed visually: ${error.message}`);
            }
            throw error;
        }
        if (pageCount <= 0) {
            return Outcome.Skipped('Pdf found no extractable text and contains 0 pages');
        }
        record.Propose(
            'Modality',
            'multimodal',
            this.modalityOverrideConfidence(record, source.Confidence.Modality),
            `${EXTRACT_STAGE}.MultimodalPdf`,
        );
        const existingText = record.Get('Text');
        if (typeof existingText === 'string' && existingText.trim().length > 0) {
            // Clear stale prose (even if originally proposed by another stage) when replaced by a scanned PDF.
            const clearConfidence = Math.max(source.Confidence.ExtractorText, record.GetConfidence('Text') + 1);
            record.Propose('Text', '', clearConfidence, EXTRACT_STAGE);
        }
        const checksum = this.sha256Bytes(content);
        const storedChecksum = record.GetExtension<string>('Pipeline', 'storedChecksum');
        const needsReplaceUpload = allowReplaceDurableCopy && (!storedChecksum || checksum !== storedChecksum);
        record.SetExtension('Pipeline', 'checksum', checksum);
        const copied = await this.persistDurableCopy(
            record,
            source,
            content,
            'application/pdf',
            context,
            needsReplaceUpload,
            // Always version scanned-PDF copies with a nonce so sources whose ObjectKeyTemplate
            // omits {RecordID} (e.g. untitled items falling back to 'content.pdf') never collide.
            this.buildVersionTag(checksum),
        );
        if (needsReplaceUpload && copied) {
            record.SetExtension('Pipeline', 'deleteSupersededFile', true);
        }
        return Outcome.Complete(
            `zero-text PDF (${pageCount} page(s)) routed to multi-modal handling${copied ? `, bytes kept at ${copied}` : ''}`,
        );
    }

    /** Non-text content: keep it for multi-modal handling, or — with that off for the source — finish it. */
    private async handleNonText(
        record: WorkingRecord,
        fileType: string,
        source: ResolvedSource,
        fetched: FetchResponse,
        context: StageContext,
        allowReplaceDurableCopy = false,
    ): Promise<StageOutcome> {
        if (!source.MultiModalEnabled) {
            record.MarkComplete();
            return Outcome.Skipped(`'${fileType}' is not text and multi-modal handling is disabled for this source`);
        }
        const checksum = this.sha256Bytes(fetched.Content);
        const storedChecksum = record.GetExtension<string>('Pipeline', 'storedChecksum');
        const needsReplaceUpload = allowReplaceDurableCopy && (!storedChecksum || checksum !== storedChecksum);
        if (allowReplaceDurableCopy) {
            // Override prior multimodal PDF modality when the remote URL now serves image/audio/video.
            const nextModality = this.modalityFor(fileType);
            record.Propose(
                'Modality',
                nextModality,
                this.modalityOverrideConfidence(record, source.Confidence.Modality),
                `${EXTRACT_STAGE}.NonText`,
            );
        }
        record.SetExtension('Pipeline', 'checksum', checksum);
        const copied = await this.persistDurableCopy(
            record,
            source,
            fetched.Content,
            fetched.ContentType,
            context,
            needsReplaceUpload,
            needsReplaceUpload ? this.buildVersionTag(checksum) : undefined,
        );
        if (needsReplaceUpload && copied) {
            record.SetExtension('Pipeline', 'deleteSupersededFile', true);
        }
        return Outcome.Complete(`'${fileType}' routed to multi-modal handling${copied ? `, bytes kept at ${copied}` : ''}`);
    }

    /** Read back bytes an earlier run kept, through MJ Files and the caller's storage access. */
    private async readKeptFile(fileID: string, url: string, context: StageContext): Promise<FetchResponse> {
        const file = await context.Provider.GetEntityObject<MJFileEntity>('MJ: Files', context.ContextUser);
        if (!(await file.InnerLoad(CompositeKey.FromID(fileID)))) { // first-pk-ok: MJ core entity, single-column ID
            throw new FatalStageError(`The kept copy '${fileID}' for this record no longer exists`);
        }
        const resolved = await FileStorageEngine.Instance.ResolveFileObject(file, context.ContextUser, 'Read', context.Provider);
        if (!resolved) {
            throw new FatalStageError(`No storage account is configured for provider '${file.ProviderID}', so '${fileID}' cannot be read`);
        }
        const bytes = await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey });
        const resolvedURL = IsUploadItemURL(url) && !url.includes('#')
            ? this.uploadFileNameHint(file.Name, resolved.ObjectKey)
            : resolved.ObjectKey;
        return { Content: new Uint8Array(bytes), ContentType: file.ContentType ?? undefined, ResolvedURL: resolvedURL };
    }

    /**
     * Take the extension directly from `MJ: Files.Name` for an upload item, without passing the
     * raw filename through URL parsing (which cuts at `#` or `?`, e.g. `Invoice #12.docx`).
     */
    private uploadFileNameHint(fileName: string | null | undefined, objectKey: string): string {
        const ext = fileName ? path.posix.extname(fileName.replaceAll('\\', '/')) : '';
        return ext.length > 1 && !/[?#]/.test(ext) ? `upload${ext}` : objectKey;
    }

    /** Fetch through the source's driver when it reads its own locators, else over HTTP. */
    private async fetch(url: string, source: ResolvedSource, context: StageContext): Promise<FetchResponse> {
        try {
            const resolved = source.Resolved;
            const access = resolved ? await context.ResolveAccess(source.ContentSourceID) : null;
            const driver = resolved?.DriverClass ? ResolveSourceDriver(resolved.DriverClass) : null;
            if (source.Web.PageRenderer && !driver?.Fetch && /^https?:/i.test(url)) {
                return await this.renderIfHtml(url, source, access, context);
            }
            if (resolved && driver?.Fetch) {
                return await driver.Fetch({
                    URL: url,
                    ContentSourceID: source.ContentSourceID,
                    SourceURL: resolved.URL,
                    Parameters: source.Parameters,
                    Configuration: resolved.Configuration,
                    Access: access,
                    ContextUser: context.ContextUser,
                    Provider: context.Provider,
                    Signal: context.Signal,
                });
            }
            return await FetchContent(this.fetchRequest(url, source, access, context));
        } catch (error) {
            throw this.classifyFetchError(url, error);
        }
    }

    private fetchRequest(url: string, source: ResolvedSource, access: AccessArtifact | null, context: StageContext): FetchRequest {
        return {
            URL: url,
            SourceURL: source.Resolved?.URL,
            Access: access,
            UserAgent: source.Web.UserAgent,
            MaxBytes: source.Web.MaxResponseBytes,
            Signal: context.Signal,
        };
    }

    /**
     * A web page of a source with a renderer: rendered or fetched plainly as the source's render policy decides
     * (`BasePageRenderPolicy`, selected by `PageRenderMode`; the website crawl asks the same policy). A policy that
     * probes first is told what a HEAD says the address is; one that does not is shown the plain fetch's answer,
     * a refusal included, and may render instead.
     */
    private async renderIfHtml(url: string, source: ResolvedSource, access: AccessArtifact | null, context: StageContext): Promise<FetchResponse> {
        const request = this.fetchRequest(url, source, access, context);
        const policy = BasePageRenderPolicy.Resolve(source.Web.PageRenderMode);
        if (policy.ProbesFirst) {
            return policy.RendersAfterProbe(await ProbeContentType(request)) ? this.render(url, source, access, context) : FetchContent(request);
        }
        const tuning = TuningFor(source.Layers);
        let plain: FetchResponse;
        try {
            plain = await FetchContent(request);
        } catch (error) {
            const refused = IsHttpError(error) && error.Status > 0 && policy.RendersAfterPlainFetch({ Status: error.Status, Html: '' }, tuning);
            if (refused) {
                return this.render(url, source, access, context);
            }
            throw error;
        }
        // Only an HTML answer is decoded for the policy to read: a 20 MB PDF is never turned into a string to be dropped.
        const html = IsHtmlContentType(plain.ContentType) ? new TextDecoder('utf-8', { fatal: false }).decode(plain.Content) : '';
        const answer = { Status: 200, ContentType: plain.ContentType, Html: html };
        return policy.RendersAfterPlainFetch(answer, tuning) ? this.render(url, source, access, context) : plain;
    }

    /**
     * Load a web page through the source's page renderer, as a visitor's browser would build it. Its HTML is
     * then read like any fetched page; a page that answers with an error status fails as an HTTP fetch would.
     */
    private async render(url: string, source: ResolvedSource, access: AccessArtifact | null, context: StageContext): Promise<FetchResponse> {
        const renderer = BasePageRenderer.Resolve(source.Web.PageRenderer!);
        if (!renderer) {
            throw new FatalStageError(`PageRenderer '${source.Web.PageRenderer}' is not registered. Check that the package registering it has been loaded.`);
        }
        const sourceOrigin = source.Resolved?.URL && /^https?:/i.test(source.Resolved.URL) ? [new URL(source.Resolved.URL).origin] : [];
        const accessOrigins = access?.Origins?.length ? access.Origins : sourceOrigin;
        const result = await renderer.Render({
            URL: url,
            Access: access,
            AccessOrigins: accessOrigins,
            TimeoutMs: source.Web.RenderTimeoutMs,
            Options: source.Web.PageRendererOptions,
            Signal: context.Signal,
        });
        if (result.Status >= 400) {
            throw new HttpError(`Request failed with status code ${result.Status}`, { Status: result.Status, Url: url, Method: 'GET' });
        }
        // UTF-8 bytes, labelled so: the rendered HTML still carries the site's own `<meta charset>` (windows-1252, say),
        // which would otherwise decide how the Html extractor decodes them.
        return { Content: new TextEncoder().encode(result.Html), ContentType: 'text/html; charset=utf-8', ResolvedURL: result.FinalURL };
    }

    /** A permanent 4xx (excluding 408/425/429), an unregistered driver or a locator outside its source will never succeed; anything else might. */
    private classifyFetchError(url: string, error: unknown): Error {
        if (error instanceof FatalStageError) {
            return error;
        }
        const message = messageOf(error);
        const transientClientStatuses = new Set([408, 425, 429]);
        const clientError =
            IsHttpError(error) && ((error.Status >= 400 && error.Status < 500 && !transientClientStatuses.has(error.Status)) || error.IsTooLarge);
        if (clientError || /outside|not found|does not exist|ENOENT/i.test(message)) {
            return new FatalStageError(`Cannot fetch '${url}': ${message}`);
        }
        return new TransientStageError(`Fetching '${url}' failed: ${message}`, { cause: error });
    }

    /** Keep the bytes through MJ Files when the source asks for durable copies; returns the stored key. */
    private async persistDurableCopy(
        record: WorkingRecord,
        source: ResolvedSource,
        content: Uint8Array,
        contentType: string | undefined,
        context: StageContext,
        allowReplace = false,
        versionTag?: string,
    ): Promise<string | null> {
        if (!source.ObjectKeyTemplate || context.IsTest || (!allowReplace && record.GetExtension<string>('Pipeline', 'fileID'))) {
            return null;
        }
        let objectKey = this.objectKeyFor(record, source, source.ObjectKeyTemplate);
        if (versionTag) {
            // Content-address replacement copies so new and superseded MJ: Files rows never alias the same ProviderKey.
            const dir = path.posix.dirname(objectKey);
            const ext = path.posix.extname(objectKey);
            const stem = path.posix.basename(objectKey, ext);
            const versionedName = `${stem}-${versionTag}${ext}`;
            objectKey = dir === '.' ? versionedName : `${dir}/${versionedName}`;
        }
        const prefix = path.posix.dirname(objectKey);
        // UploadFile sanitises the path, refuses to overwrite an object the user cannot read, and writes the MJ: Files row.
        const uploaded = await FileStorageEngine.Instance.UploadFile({
            content: Buffer.from(content.buffer, content.byteOffset, content.byteLength),
            fileName: path.posix.basename(objectKey),
            pathPrefix: prefix === '.' ? '' : prefix,
            mimeType: contentType ?? 'application/octet-stream',
            contextUser: context.ContextUser,
            provider: context.Provider,
            storageAccountId: source.FileStorageAccountID ?? undefined,
        }).catch((error: unknown) => {
            throw new TransientStageError(`Keeping '${objectKey}' failed: ${messageOf(error)}`, { cause: error });
        });
        record.SetExtension(EXTRACT_STAGE, 'durableCopy', { FileID: uploaded.FileID, ObjectKey: uploaded.StoragePath });
        this.setColumns(record, { FileID: uploaded.FileID });
        return uploaded.StoragePath;
    }

    /** The key the bytes go under. Fails closed: a key missing part of its tenant namespace is never written. */
    private objectKeyFor(record: WorkingRecord, source: ResolvedSource, template: string): string {
        try {
            const key = ResolveObjectKey(template, {
                ...source.ObjectKeyValues,
                ContentSourceID: source.ContentSourceID,
                RecordID: record.Identity.RecordID ?? record.Identity.EphemeralID,
                Name: (record.Get('Title') as string | null) ?? 'content',
            });
            if (!IsSafeStorageObjectKey(key)) {
                throw new ObjectKeyResolutionError(`Object key '${key}' is not a safe storage key`);
            }
            return key;
        } catch (error) {
            throw new FatalStageError(messageOf(error));
        }
    }

    /** The modality a non-text format belongs to. */
    private modalityFor(fileType: string): string {
        if (['mp3', 'wav', 'ogg', 'flac'].includes(fileType)) {
            return 'audio';
        }
        if (['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(fileType)) {
            return 'video';
        }
        return 'image';
    }

    /** Put a block's findings on the record, each competing on confidence. */
    private applyBlock(
        record: WorkingRecord,
        block: ContentBlock,
        isFallback: boolean,
        confidence: ResolvedConfidenceScale,
        fileType = '',
        isRemoteMultimodalPdf = false,
    ): void {
        const setBy = `${EXTRACT_STAGE}${isFallback ? '.Fallback' : ''}`;
        record.Propose('Text', block.Text, isFallback ? confidence.FallbackText : confidence.ExtractorText, setBy);
        record.SetExtension('Pipeline', 'checksum', this.sha256Text(block.Text));
        // Only reset Modality when a PDF previously marked 'multimodal' by Extract (or a remote
        // multimodal PDF URL that now serves searchable HTML/DOCX/etc.) is re-extracted with prose;
        // never clobber unrelated non-PDF extractors or Discover/custom-driver multimodal items.
        const modalityField = record.GetField('Modality');
        const modalityOwnedByExtract =
            !modalityField?.SetBy ||
            modalityField.SetBy === 'Hydrate' ||
            modalityField.SetBy.split('.')[0] === EXTRACT_STAGE;
        if (
            (fileType.toLowerCase() === 'pdf' || isRemoteMultimodalPdf) &&
            record.Get('Modality') === 'multimodal' &&
            modalityOwnedByExtract &&
            block.Text.trim().length > 0
        ) {
            record.Propose(
                'Modality',
                'text',
                this.modalityOverrideConfidence(record, confidence.Modality),
                `${EXTRACT_STAGE}.Text`,
            );
            if (!IsUploadItemURL(record.Identity.EphemeralID)) {
                this.clearOnCompletion(record, 'FileID');
                record.SetExtension('Pipeline', 'deleteSupersededFile', true);
            }
        }
        if (block.Title) {
            record.Propose('Title', block.Title, block.TitleConfidence ?? confidence.ExtractorTitle, setBy);
        }
        // After the block Title: within one run the first proposal keeps a tie, so a Fields Title replaces it only when more confident.
        this.proposeFields(record, block.Fields, `${EXTRACT_STAGE}.Block`);
        this.applyExtractExtensions(record, block.Columns, block.Request);
    }

    /**
     * The well-known fields an extractor read from a single document (an article's date, a decorator it built),
     * each at its own confidence. They are the Extract stage's own findings about this document, so they carry
     * the `Extract` prefix: a re-extraction replaces what an earlier one wrote, while a value from another stage
     * (Discover's listing date, say) still competes on confidence. A child's Fields, by contrast, are its
     * container's listing data (`Listing.Block`) and must compete with the child's own later Extract.
     */
    private proposeFields(record: WorkingRecord, fields: ContentBlock['Fields'], setBy: string): void {
        for (const field of fields ?? []) {
            if (field.Value != null) {
                record.Propose(field.Field, field.Value, field.Confidence, setBy);
            }
        }
    }

    /**
     * An expanded block as a child Content Item (linked by `ParentID` on commit). A child is a
     * different document this one contained — not a chunk — and inherits its parent's date.
     */
    private toChild(parent: WorkingRecord, block: ContentBlock, url: string, confidence: ResolvedConfidenceScale): WorkingRecord {
        const child = new WorkingRecord(new WorkingRecordIdentity('Content Item', url));
        if (block.Text) {
            child.Propose('Text', block.Text, confidence.ExtractorText, EXTRACT_STAGE);
            child.SetExtension('Pipeline', 'checksum', this.sha256Text(block.Text));
        }
        if (block.Title) {
            child.Propose('Title', block.Title, block.TitleConfidence ?? confidence.ExtractorTitle, EXTRACT_STAGE);
        }
        const parentDate = parent.Get('Date');
        const ownDate = block.Fields?.some((f) => f.Field === 'Date' && f.Value != null);
        if (parentDate && !ownDate) {
            child.Propose('Date', parentDate, parent.GetConfidence('Date'), `${EXTRACT_STAGE}.InheritedFromParent`);
        }
        // Listing metadata competes on confidence against the child's own later Extract pass, so its stage prefix must
        // stay distinct from Extract.
        this.proposeFields(child, block.Fields, 'Listing.Block');
        if (block.FileType) {
            child.Propose('FileType', block.FileType, confidence.FileTypeExtension, `${EXTRACT_STAGE}.Split`);
        }
        if (block.ExtractorKeyOverride) {
            // For this run, and as a column for the child's own turn in a later one.
            child.SetExtension('Pipeline', 'extractorKeyOverride', block.ExtractorKeyOverride);
            this.setColumns(child, { ExtractorKeyOverride: block.ExtractorKeyOverride });
        }
        this.applyExtractExtensions(child, block.Columns, block.Request);
        return child;
    }

    /**
     * The settings an extractor gets: `ExtractorOptions[<key>]` from the source type's Configuration, then
     * the source's type-specific settings, then the source's Configuration, then the run's Options, each layer
     * overriding the last.
     */
    private extractorOptions(key: string, source: ResolvedSource, context: StageContext): Record<string, unknown> {
        const layer = (configuration: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> => {
            const all = configuration?.ExtractorOptions;
            const own = all && typeof all === 'object' ? (all as Record<string, unknown>)[key] : undefined;
            return own && typeof own === 'object' && !Array.isArray(own) ? (own as Record<string, unknown>) : {};
        };
        return {
            ...layer(source.Resolved?.TypeConfiguration),
            ...layer(source.Resolved?.Settings),
            ...layer(source.Resolved?.Configuration),
            ...layer(context.Configuration),
        };
    }

    /** Attach custom columns and downstream pipeline requests returned by an extractor or block. */
    private applyExtractExtensions(
        record: WorkingRecord,
        columns: Record<string, unknown> | undefined,
        request: string | undefined,
    ): void {
        if (columns && Object.keys(columns).length > 0) {
            const existing = record.GetExtension<Record<string, unknown>>('Pipeline', 'customColumns') ?? {};
            record.SetExtension('Pipeline', 'customColumns', { ...existing, ...columns });
        }
        if (request) {
            record.SetExtension('Pipeline', 'request', request);
        }
    }

    /** SHA-256 hex digest of extracted text. */
    private sha256Text(text: string): string {
        return createHash('sha256').update(text, 'utf8').digest('hex');
    }

    /** SHA-256 hex digest of raw content bytes. */
    private sha256Bytes(bytes: Uint8Array): string {
        return createHash('sha256').update(bytes).digest('hex');
    }

    /** Merge columns the committer writes directly — values nothing competes for on confidence. */
    private setColumns(record: WorkingRecord, columns: Record<string, unknown>): void {
        const existing = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {};
        record.SetExtension('Pipeline', 'columns', { ...existing, ...columns });
    }

    /** Schedule a column to be cleared to `null` by the committer when extraction succeeds. */
    private clearOnCompletion(record: WorkingRecord, column: string): void {
        const existing = record.GetExtension<string[]>('Pipeline', 'completionClears') ?? [];
        if (!existing.includes(column)) {
            record.SetExtension('Pipeline', 'completionClears', [...existing, column]);
        }
    }

    /**
     * Marks a text/container archive member so `WorkingRecordCommitter.CommitChild` resets `Modality`
     * to `'text'`, clears `FileID`, and deletes the old durable copy ONLY when the stored row was
     * previously `'multimodal'` or had a `FileID` — leaving ordinary `Modality = NULL` text rows untouched.
     */
    private scheduleResetMultimodalChild(child: WorkingRecord): void {
        child.SetExtension('Pipeline', 'resetMultimodalToText', true);
        this.clearOnCompletion(child, 'FileID');
        child.SetExtension('Pipeline', 'deleteSupersededFile', true);
    }

    /** Generates a unique version suffix (`<sha8>-<nonce8>`) so replacement uploads never alias `ProviderKey`. */
    private buildVersionTag(checksum: string): string {
        return `${checksum.slice(0, 8)}-${randomUUID().slice(0, 8)}`;
    }

    /**
     * Computes confidence for a Modality proposal without monotonically ratcheting on repeated
     * Extract re-runs: `Extract.*` already supersedes hydrated `Extract.*` at `baseConfidence`,
     * while non-`Extract` owners (e.g. `Discover` / `Hydrate`) are explicitly outscored.
     */
    private modalityOverrideConfidence(record: WorkingRecord, baseConfidence: number): number {
        const existing = record.GetField('Modality');
        if (!existing || existing.SetBy.split('.')[0] === EXTRACT_STAGE) {
            return baseConfidence;
        }
        return Math.max(baseConfidence, record.GetConfidence('Modality') + 1);
    }

    /** True when `record` is a remote (non-upload, non-archive-member) multimodal PDF that should refetch from its URL. */
    private async isRemoteMultimodalPdfReextract(
        record: WorkingRecord,
        url: string,
        context: StageContext,
    ): Promise<boolean> {
        if (IsUploadItemURL(url) || url.includes('#') || record.Get('Modality') !== 'multimodal') {
            return false;
        }
        const fileType = record.Get('FileType');
        if (typeof fileType === 'string' && fileType.trim().length > 0) {
            const normalized = fileType.trim().toLowerCase();
            if (normalized === 'pdf') {
                return true;
            }
            if (normalized !== 'other') {
                const knowledge = KnowledgeHubMetadataEngine.Instance;
                if (knowledge.ContentFileTypes.length === 0) {
                    await knowledge.Config(false, context.ContextUser, context.Provider).catch((error: unknown) => {
                        LogError(`ExtractStage: failed to load ContentFileTypes metadata: ${messageOf(error)}`);
                    });
                }
                const matched = knowledge.ContentFileTypes.find(
                    (ft) =>
                        ft.Name?.trim().toLowerCase() === normalized ||
                        ft.FileExtension?.replace(/^\./, '').trim().toLowerCase() === normalized,
                );
                if (matched) {
                    const ext = matched.FileExtension?.replace(/^\./, '').trim().toLowerCase();
                    return ext === 'pdf' || (!ext && matched.Name?.trim().toLowerCase() === 'pdf');
                }
                return false;
            }
        }
        return /\.pdf(?:[?#]|$)/i.test(url);
    }

    /** This run's detection rules, loaded once. */
    private detection(context: StageContext): DetectionCatalog {
        this._detection ??= new DetectionCatalog(context.Provider, context.ContextUser);
        return this._detection;
    }

    /**
     * The source's settings and the extractor-cascade rungs that come from configuration.
     * Precedence across settings: Item override → Run Configuration → Content Source → Content Source Type / Content Type → File Type / Default.
     */
    private async resolveSource(record: WorkingRecord, context: StageContext): Promise<ResolvedSource> {
        const contentSourceID = record.GetExtension<string>('Pipeline', 'contentSourceID') ?? '';
        const resolver = new ContentSourceConfigurationResolver(context.Provider, context.ContextUser);
        const resolved = contentSourceID ? await resolver.Resolve(contentSourceID, context.ContextUser) : null;
        const typeConfig = resolved?.TypeConfiguration ?? {};
        const sourceConfig = resolved?.Configuration ?? {};
        const settings = resolved?.Settings ?? {};
        const layers = SourceLayers(resolved, context.Configuration);
        const configured = (key: string) => NonEmptyString(ConfiguredValue(layers, key)) ?? null;
        const runExtractors = context.Configuration.Extractors as Record<string, string> | undefined;
        const sourceExtractors = {
            ...(settings.Extractors as Record<string, string> | undefined),
            ...(sourceConfig.Extractors as Record<string, string> | undefined),
        };
        const typeExtractors = typeConfig.Extractors as Record<string, string> | undefined;
        return {
            ContentSourceID: contentSourceID,
            Resolved: resolved,
            Parameters: resolved?.Parameters ?? {},
            Confidence: ResolveConfidence(resolved?.Confidence, context.Configuration),
            RunExtractors: runExtractors && Object.keys(runExtractors).length > 0 ? runExtractors : undefined,
            RunExtractorKey: (context.Configuration.ExtractorKey as string | undefined) ?? null,
            SourceExtractors: Object.keys(sourceExtractors).length > 0 ? sourceExtractors : undefined,
            SourceExtractorKey:
                (sourceConfig.ExtractorKey as string | undefined) ?? (settings.ExtractorKey as string | undefined) ?? null,
            TypeExtractors: typeExtractors && Object.keys(typeExtractors).length > 0 ? typeExtractors : undefined,
            ContentTypeExtractorKey:
                (await this.contentTypeExtractorKey(contentSourceID, context)) ?? (typeConfig.ExtractorKey as string | undefined) ?? null,
            MultiModalEnabled: typeof ConfiguredValue(layers, 'MultiModalEnabled') === 'boolean'
                ? (ConfiguredValue(layers, 'MultiModalEnabled') as boolean)
                : context.Configuration.SupportsMultiModal === true || typeConfig.SupportsMultiModal === true,
            FileStorageAccountID: configured('FileStorageAccountID'),
            ObjectKeyTemplate: configured('ObjectKeyTemplate'),
            ObjectKeyValues: (context.Configuration.ObjectKeyValues as Record<string, string> | undefined) ?? {},
            Layers: layers,
            Web: ResolveWebFetchSettings(layers),
        };
    }

    /** `ContentType.ExtractorKey` for the source's content type, from the cached metadata. */
    private async contentTypeExtractorKey(contentSourceID: string, context: StageContext): Promise<string | null> {
        if (!contentSourceID) {
            return null;
        }
        const knowledge = KnowledgeHubMetadataEngine.Instance;
        await knowledge.Config(false, context.ContextUser, context.Provider);
        const source = knowledge.GetContentSourceByID(contentSourceID);
        const contentType = source?.ContentTypeID ? knowledge.GetContentTypeByID(source.ContentTypeID) : undefined;
        return contentType?.ExtractorKey ?? null;
    }
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** An extractor ran. */
interface ReadResult {
    Kind: 'Read';
    FileType: string;
    Key: string;
    Result: ExtractResult;
    IsArchive?: boolean;
}

/** Where detection sent the bytes. */
type ReadOutcome = { Kind: 'NonText'; FileType: string } | { Kind: 'NoExtractor'; FileType: string } | ReadResult;

/** What Extract needs to know about the source behind a record. */
interface ResolvedSource {
    ContentSourceID: string;
    /** The full resolved configuration; null when the record names no source. */
    Resolved: ResolvedSourceConfiguration | null;
    Parameters: Readonly<Record<string, string>>;
    Confidence: ResolvedConfidenceScale;
    RunExtractors: Readonly<Record<string, string>> | undefined;
    RunExtractorKey: string | null;
    SourceExtractors: Readonly<Record<string, string>> | undefined;
    SourceExtractorKey: string | null;
    TypeExtractors: Readonly<Record<string, string>> | undefined;
    ContentTypeExtractorKey: string | null;
    MultiModalEnabled: boolean;
    FileStorageAccountID: string | null;
    /** e.g. `{TenantID}/{ContentSourceID}/{RecordID}-{Name}`. */
    ObjectKeyTemplate: string | null;
    /** Values for placeholders the pipeline does not know itself, such as a tenant id. */
    ObjectKeyValues: Readonly<Record<string, string>>;
    /** The source's configuration layers under this run (`SourceLayers`), for settings and `Tuning`. */
    Layers: SourceConfigurationLayers;
    /**
     * How this source's web pages are fetched and rendered (`PageRenderer`, `PageRenderMode`, `PageRendererOptions`,
     * `Website.*`), resolved as the website crawl resolves them (`ResolveWebFetchSettings`).
     */
    Web: WebFetchSettings;
}
