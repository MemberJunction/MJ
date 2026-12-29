/**
 * @fileoverview {@link SectionSummaryStage}: writes a short summary of each document section onto the
 * section's first chunk (`MJ: Content Item Chunks.Description`), so document outlines show what each
 * section says.
 *
 * Runs over `Content Item Chunk`; ready when `SummaryStatus = 'Pending'`. Opt-in: `SegmentStage`
 * leaves `SummaryStatus = NULL` unless the source/type/run sets `SectionSummaries.Enabled = true`,
 * in which case headed chunks start `'Pending'`. A section is a run of chunks under one heading
 * (see `BuildDocumentOutline`). The first chunk of each section receives the summary of the whole
 * section's own text (`Description` + `LastSummarizedAt` + `SummaryStatus = 'Complete'`);
 * continuation chunks, short sections, and empty replies settle to `SummaryStatus = 'Skipped'` so
 * they are never re-polled. Re-segmenting an item mints fresh chunks, so changed sections are
 * summarized again automatically.
 *
 * Summarization itself is delegated to a registered {@link BaseSectionSummarizer} resolved through
 * the pipeline's configuration cascade:
 * `ContentSourceType → ContentType → ContentSource.Settings → ContentSource.Configuration → Run.Configuration`
 * (with optional per-record `Pipeline.summarizerKeyOverride`, defaulting to `'ManagedPrompt'`).
 *
 * @module @memberjunction/content-pipeline
 */

import { RunView } from '@memberjunction/core';
import { KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, IsPlainObject, RegisterClass, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    BasePipelineStage,
    BaseSectionSummarizer,
    BuildDocumentOutline,
    DocumentOutline,
    DocumentOutlineSection,
    FatalStageError,
    OutlineChunkRow,
    Outcome,
    ResolveSectionSummaryConfig,
    ResolvedSectionSummaryConfig,
    SectionSummaryRequest,
    SectionSummaryResult,
    StageContext,
    StageDeclaration,
    StageOutcome,
    TransientStageError,
    WorkingRecord,
    WorkingRecordEntity,
} from '@memberjunction/content-pipeline-base';
import { ContentSourceConfigurationResolver } from '../ContentSourceConfigurationResolver.js';
import { ManagedPromptSectionSummarizer } from '../ManagedPromptSectionSummarizer.js';
import { ResolvePipelineRunScope } from '../PipelineProcessor.js';

void ManagedPromptSectionSummarizer;

/** The registered name. */
export const SECTION_SUMMARY_STAGE = 'SectionSummary';

/** One item's metadata, live chunks, outline, and O(1) chunk→section map, shared across every chunk in a run. */
interface ItemOutline {
    Name: string;
    ContentSourceID: string | null;
    Rows: UUIDMap<OutlineChunkRow>;
    Outline: DocumentOutline;
    SectionByChunkID: UUIDMap<DocumentOutlineSection>;
}

/** Summarizes document sections onto their first chunk (`SummaryStatus`-driven, opt-in). */
@RegisterClass(BasePipelineStage, SECTION_SUMMARY_STAGE)
export class SectionSummaryStage extends BasePipelineStage {
    public readonly Name = SECTION_SUMMARY_STAGE;
    public readonly Entity: WorkingRecordEntity = 'Content Item Chunk';
    public readonly StatusField = 'SummaryStatus';

    /** Item outlines for the run in progress, keyed by the stable per-run scope token. */
    private readonly outlinesByRun = new WeakMap<object, UUIDMap<Promise<ItemOutline>>>();

    /** @param summarizerOverride Optional driver override (for unit tests or programmatic injection). */
    public constructor(private readonly summarizerOverride?: BaseSectionSummarizer) {
        super();
    }

    public override get Declaration(): StageDeclaration {
        return {
            Reads: ['Text'],
            Writes: [],
            ReadsExtensions: [
                'Pipeline.contentItemID',
                'Pipeline.contentSourceID',
                'Pipeline.description',
                'Pipeline.segmentTitle',
                'Pipeline.summaryStatus',
                'Pipeline.summarizerKeyOverride',
            ],
            WritesExtensions: [`${SECTION_SUMMARY_STAGE}.promptRunID`, `${SECTION_SUMMARY_STAGE}.summarizerKey`],
        };
    }

    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        const gate = this.checkRecordPreconditions(record, context);
        if ('Outcome' in gate) {
            return gate.Outcome;
        }
        const item = await this.loadItemOutline(gate.ItemID, context);
        const sectionCheck = this.resolveFirstChunkSection(item, gate.ChunkID);
        if ('Outcome' in sectionCheck) {
            return sectionCheck.Outcome;
        }
        return this.summarizeResolvedSection(record, item, sectionCheck.Section, context);
    }

    /** Resolve config, validate length, invoke the configured summarizer, and record columns/extensions. */
    private async summarizeResolvedSection(
        record: WorkingRecord,
        item: ItemOutline,
        section: DocumentOutlineSection,
        context: StageContext,
    ): Promise<StageOutcome> {
        const contentSourceID = item.ContentSourceID ?? record.GetExtension<string>('Pipeline', 'contentSourceID') ?? null;
        const settings = await this.resolveConfig(record, contentSourceID, context);
        const sectionText = section.ChunkIDs.map((id) => item.Rows.Get(id)?.Text ?? '').join('\n\n').trim();
        const readyCheck = this.checkSectionReadyForModel(sectionText, settings, context);
        if (readyCheck) {
            return readyCheck;
        }
        const summarizer = this.resolveSummarizer(settings.SummarizerKey);
        const request = this.buildSummaryRequest(item, section, sectionText, settings, contentSourceID, context);
        const invoked = await this.invokeSummarizer(summarizer, request, context);
        return 'Outcome' in invoked
            ? invoked.Outcome
            : this.recordSummaryResult(record, section, summarizer, invoked.Result, context);
    }

    /** Gate aborted runs, already-summarized chunks, and unsaved records before touching the DB. */
    private checkRecordPreconditions(
        record: WorkingRecord,
        context: StageContext,
    ): { ItemID: string; ChunkID: string } | { Outcome: StageOutcome } {
        if (context.Signal.aborted) {
            return { Outcome: Outcome.Retry('cancelled before summarizing') };
        }
        const existing = record.GetExtension<string>('Pipeline', 'description');
        if (typeof existing === 'string' && existing.trim().length > 0) {
            return { Outcome: Outcome.Skipped('already summarized') };
        }
        const itemID = record.GetExtension<string>('Pipeline', 'contentItemID');
        const chunkID = record.Identity.RecordID;
        if (!itemID || !chunkID) {
            return { Outcome: Outcome.Skipped('not a saved chunk of a saved item') };
        }
        return { ItemID: itemID, ChunkID: chunkID };
    }

    /** O(1) lookup of the chunk's section; skips unheaded documents and continuation chunks. */
    private resolveFirstChunkSection(
        item: ItemOutline,
        chunkID: string,
    ): { Section: DocumentOutlineSection } | { Outcome: StageOutcome } {
        if (!item.Outline.HasHeadings) {
            return { Outcome: Outcome.Skipped('the document has no headings, so it has no sections to summarize') };
        }
        const section = item.SectionByChunkID.Get(chunkID);
        if (!section || !UUIDsEqual(section.SectionID, chunkID)) {
            return { Outcome: Outcome.Skipped('continues a section; the section is summarized on its first chunk') };
        }
        return { Section: section };
    }

    /** Gate short sections, dry runs, and post-config cancellations before invoking the model. */
    private checkSectionReadyForModel(
        sectionText: string,
        settings: ResolvedSectionSummaryConfig,
        context: StageContext,
    ): StageOutcome | null {
        if (sectionText.length < settings.MinSectionCharacters) {
            return Outcome.Skipped(`section is shorter than ${settings.MinSectionCharacters} characters; its preview shows it whole`);
        }
        if (context.IsTest) {
            return Outcome.Complete('dry run: would summarize this section');
        }
        if (context.Signal.aborted) {
            return Outcome.Retry('cancelled before summarizing');
        }
        return null;
    }

    /** Build the normalized request handed to the resolved {@link BaseSectionSummarizer}. */
    private buildSummaryRequest(
        item: ItemOutline,
        section: DocumentOutlineSection,
        sectionText: string,
        settings: ResolvedSectionSummaryConfig,
        contentSourceID: string | null,
        context: StageContext,
    ): SectionSummaryRequest {
        return {
            DocumentName: item.Name,
            HeadingPath: section.HeadingPath ?? '(text before the first heading)',
            PageRange: pageRange(section.StartPage, section.EndPage),
            SectionText: sectionText.slice(0, settings.MaxInputCharacters),
            MaxWords: settings.MaxWords,
            PromptName: settings.PromptName,
            AIConfigurationID: settings.AIConfigurationID,
            ContentSourceID: contentSourceID,
            Configuration: context.Configuration,
            ContextUser: context.ContextUser,
            Provider: context.Provider,
            Signal: context.Signal,
        };
    }

    /** Execute the summarizer while honoring cooperative cancellation. */
    private async invokeSummarizer(
        summarizer: BaseSectionSummarizer,
        request: SectionSummaryRequest,
        context: StageContext,
    ): Promise<{ Result: SectionSummaryResult } | { Outcome: StageOutcome }> {
        let result: SectionSummaryResult;
        try {
            result = await this.summarize(summarizer, request);
        } catch (error) {
            if (context.Signal.aborted) {
                return { Outcome: Outcome.Retry('cancelled during section summarization') };
            }
            throw error;
        }
        if (context.Signal.aborted) {
            return { Outcome: Outcome.Retry('cancelled during section summarization') };
        }
        return { Result: result };
    }

    /** Persist telemetry extensions and column updates (`Description`, `LastSummarizedAt`). */
    private recordSummaryResult(
        record: WorkingRecord,
        section: DocumentOutlineSection,
        summarizer: BaseSectionSummarizer,
        result: SectionSummaryResult,
        context: StageContext,
    ): StageOutcome {
        record.SetExtension(SECTION_SUMMARY_STAGE, 'summarizerKey', summarizer.Key);
        if (result.PromptRunID) {
            record.SetExtension(SECTION_SUMMARY_STAGE, 'promptRunID', result.PromptRunID);
        }
        for (const [key, value] of Object.entries(result.Extensions ?? {})) {
            record.SetExtension(`${SECTION_SUMMARY_STAGE}.${summarizer.Key}`, key, value);
        }
        if (!result.Summary) {
            return Outcome.Skipped('the model found nothing to summarize in this section');
        }
        record.SetExtension('Pipeline', 'columns', {
            ...(record.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {}),
            Description: result.Summary,
            LastSummarizedAt: new Date(),
        });
        context.ReportProgress(`summarized '${section.Title ?? 'untitled section'}' via ${summarizer.Key}`);
        return Outcome.Complete(`summarized '${section.Title ?? 'untitled section'}' via ${summarizer.Key}`);
    }

    /** Run the summarizer; unexpected driver errors retry unless the driver marks them fatal. */
    private async summarize(
        summarizer: BaseSectionSummarizer,
        request: SectionSummaryRequest,
    ): Promise<SectionSummaryResult> {
        try {
            return await summarizer.Summarize(request);
        } catch (error) {
            if (error instanceof FatalStageError || error instanceof TransientStageError) {
                throw error;
            }
            throw new TransientStageError(
                `Summarizing with '${summarizer.Key}' failed: ${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
            );
        }
    }

    /** Resolve the configured {@link BaseSectionSummarizer}, or use the injected override. */
    private resolveSummarizer(key: string): BaseSectionSummarizer {
        if (this.summarizerOverride) {
            return this.summarizerOverride;
        }
        const resolved = BaseSectionSummarizer.Resolve(key);
        if (!resolved) {
            throw new FatalStageError(
                `Section summarizer '${key}' is not registered. Check that the package registering it has been loaded.`,
            );
        }
        return resolved;
    }

    /**
     * Resolve settings across the canonical precedence order:
     * `ContentSourceType → ContentType → ContentSource.Settings → ContentSource.Configuration → Run.Configuration → record override`.
     */
    private async resolveConfig(
        record: WorkingRecord,
        contentSourceID: string | null,
        context: StageContext,
    ): Promise<ResolvedSectionSummaryConfig> {
        const recordOverrideKey = this.recordSummarizerKeyOverride(record);
        const overrideLayer = recordOverrideKey ? { SectionSummaries: { SummarizerKey: recordOverrideKey } } : undefined;
        if (!contentSourceID) {
            return ResolveSectionSummaryConfig(context.Configuration, overrideLayer);
        }
        const layers = await this.loadSourceConfigLayers(contentSourceID, context);
        return ResolveSectionSummaryConfig(
            layers.SourceType,
            layers.ContentType,
            layers.SourceSettings,
            layers.Source,
            context.Configuration,
            overrideLayer,
        );
    }

    private recordSummarizerKeyOverride(record: WorkingRecord): string | null {
        const columns = record.GetExtension<Record<string, unknown>>('Pipeline', 'columns');
        const raw =
            columns?.SummarizerKeyOverride ??
            record.GetExtension<string>('Pipeline', 'summarizerKeyOverride') ??
            record.GetExtension<string>(SECTION_SUMMARY_STAGE, 'summarizerKeyOverride');
        return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
    }

    private async loadSourceConfigLayers(
        contentSourceID: string,
        context: StageContext,
    ): Promise<{
        SourceType?: Record<string, unknown>;
        ContentType?: Record<string, unknown>;
        SourceSettings?: Record<string, unknown>;
        Source?: Record<string, unknown>;
    }> {
        try {
            const resolved = await new ContentSourceConfigurationResolver(context.Provider, context.ContextUser).Resolve(
                contentSourceID,
                context.ContextUser,
            );
            const knowledge = KnowledgeHubMetadataEngine.Instance;
            const source = knowledge.GetContentSourceByID(contentSourceID);
            const contentType = source?.ContentTypeID ? knowledge.GetContentTypeByID(source.ContentTypeID) : undefined;
            const contentTypeConfig = readPlainObject(contentType?.ConfigurationObject);
            return {
                SourceType: resolved.TypeConfiguration as Record<string, unknown>,
                ContentType: contentTypeConfig,
                SourceSettings: resolved.Settings as Record<string, unknown>,
                Source: resolved.Configuration as Record<string, unknown>,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            context.Log.Error(
                `SectionSummaryStage: failed loading configuration layers for ContentSource '${contentSourceID}': ${msg}`,
            );
            throw new TransientStageError(
                `SectionSummaryStage could not load configuration for ContentSource '${contentSourceID}': ${msg}`,
                { cause: error },
            );
        }
    }

    /** One read per item per run: every chunk of an item in the run shares it. */
    private loadItemOutline(itemID: string, context: StageContext): Promise<ItemOutline> {
        const scope = ResolvePipelineRunScope(context.Signal, context.Configuration) ?? context.Signal;
        let cache = this.outlinesByRun.get(scope);
        if (!cache) {
            cache = new UUIDMap<Promise<ItemOutline>>();
            this.outlinesByRun.set(scope, cache);
        }
        let pending = cache.Get(itemID);
        if (!pending) {
            pending = readItemOutline(itemID, context);
            cache.Set(itemID, pending);
            // A failed read must not poison the run: drop it so the next chunk retries.
            pending.catch(() => cache?.Delete(itemID));
        }
        return pending;
    }
}

/** Read an item's name, owning source, and live chunks, as the run's user, and build its outline. */
async function readItemOutline(itemID: string, context: StageContext): Promise<ItemOutline> {
    const id = EscapeSQLString(itemID);
    const rv = RunView.FromMetadataProvider(context.Provider);
    const [itemResult, chunkResult] = await rv.RunViews<{ Name: string | null; ContentSourceID?: string | null } | OutlineChunkRow>(
        [
            { EntityName: 'MJ: Content Items', ExtraFilter: `[ID] = '${id}'`, Fields: ['ID', 'Name', 'ContentSourceID'], ResultType: 'simple', MaxRows: 1 },
            {
                EntityName: 'MJ: Content Item Chunks',
                ExtraFilter: `[ContentItemID] = '${id}' AND [DeleteStatus] IS NULL`,
                Fields: ['ID', 'Sequence', 'SegmentTitle', 'ParentChunkID', 'PageNumber', 'Description', 'Text'],
                OrderBy: 'Sequence ASC',
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
        ],
        context.ContextUser,
    );
    if (!itemResult?.Success || !chunkResult?.Success) {
        throw new Error(`Section Summary could not read Content Item '${itemID}': ${itemResult?.ErrorMessage || chunkResult?.ErrorMessage}`);
    }
    const rows = chunkResult.Results as OutlineChunkRow[];
    const byID = new UUIDMap<OutlineChunkRow>();
    rows.forEach((r) => byID.Set(r.ID, r));
    const itemRow = (itemResult.Results as { Name: string | null; ContentSourceID?: string | null }[])[0];
    const name = itemRow?.Name ?? 'Untitled document';
    const contentSourceID = typeof itemRow?.ContentSourceID === 'string' && itemRow.ContentSourceID.trim().length > 0
        ? itemRow.ContentSourceID.trim()
        : null;
    const outline = BuildDocumentOutline(rows, { PreviewChars: 0 });
    const sectionByChunkID = new UUIDMap<DocumentOutlineSection>();
    for (const section of outline.Sections) {
        for (const chunkID of section.ChunkIDs) {
            sectionByChunkID.Set(chunkID, section);
        }
    }
    return { Name: name, ContentSourceID: contentSourceID, Rows: byID, Outline: outline, SectionByChunkID: sectionByChunkID };
}

function readPlainObject(value: unknown): Record<string, unknown> | undefined {
    return IsPlainObject(value) ? (value as Record<string, unknown>) : undefined;
}

/** "4" or "4-6", or null when the pages are unknown. */
function pageRange(start: number | null, end: number | null): string | null {
    if (start === null) {
        return null;
    }
    return end === null || end === start ? String(start) : `${start}-${end}`;
}
