/**
 * @fileoverview {@link SectionSummaryStage}: writes a short summary of each document section onto the
 * section's first chunk (`MJ: Content Item Chunks.Description`), so document outlines can show what each
 * section says.
 *
 * A section is a run of chunks under one heading (see `BuildDocumentOutline`). The stage runs per chunk:
 * the first chunk of a section gets the summary of the whole section's own text; every other chunk is
 * skipped. Chunks are recreated when an item is re-segmented, so a changed section loses its old
 * summary and is summarized again — the summary can never describe stale text.
 *
 * Opt-in, because every section costs one model call. The `Content Pipeline — Section Summary` record
 * process selects chunks only from Content Sources whose `Configuration.SectionSummaries.Enabled` is true,
 * and only from items whose text has headings: a document with no headings has no outline to annotate.
 *
 * Run settings, in the record process's `Configuration.Options` (either at the top level or under a
 * `SectionSummaries` object):
 * - `MinSectionCharacters` (default {@link DEFAULT_MIN_SECTION_CHARACTERS}): shorter sections are skipped;
 *   the outline's preview already shows all of them.
 * - `MaxInputCharacters` (default {@link DEFAULT_MAX_INPUT_CHARACTERS}): how much of the section the model reads.
 * - `MaxWords` (default {@link DEFAULT_MAX_SUMMARY_WORDS}): the summary's word budget.
 *
 * @module @memberjunction/content-pipeline
 */

import { RunView } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    BasePipelineStage,
    BuildDocumentOutline,
    DocumentOutline,
    FindOutlineSection,
    OutlineChunkRow,
    Outcome,
    StageContext,
    StageDeclaration,
    StageOutcome,
    WorkingRecord,
    WorkingRecordEntity,
} from '@memberjunction/content-pipeline-base';
import { ISectionSummarizer, ManagedPromptSectionSummarizer } from '../ManagedPromptSectionSummarizer.js';

/** The registered name. */
export const SECTION_SUMMARY_STAGE = 'SectionSummary';

/** Sections shorter than this are not summarized. */
export const DEFAULT_MIN_SECTION_CHARACTERS = 400; // A paragraph or two; the outline preview already shows anything shorter whole

/** How much of a section the model reads. */
export const DEFAULT_MAX_INPUT_CHARACTERS = 12000; // About 3k tokens: enough for a long section on a cheap model, and a bounded cost per call

/** The summary's word budget. */
export const DEFAULT_MAX_SUMMARY_WORDS = 60; // One to three sentences; an outline of 100 sections stays readable

/** Settings resolved for one run. */
interface SectionSummarySettings {
    MinSectionCharacters: number;
    MaxInputCharacters: number;
    MaxWords: number;
}

/** One item's chunks and outline, shared by every chunk of that item in a run. */
interface ItemOutline {
    Name: string;
    Rows: UUIDMap<OutlineChunkRow>;
    Outline: DocumentOutline;
}

/** Summarizes document sections onto their first chunk. */
@RegisterClass(BasePipelineStage, SECTION_SUMMARY_STAGE)
export class SectionSummaryStage extends BasePipelineStage {
    public readonly Name = SECTION_SUMMARY_STAGE;
    public readonly Entity: WorkingRecordEntity = 'Content Item Chunk';
    public readonly StatusField = null;

    /** Item outlines for the run in progress, keyed by the run's abort signal so runs never share them. */
    private readonly outlinesByRun = new WeakMap<AbortSignal, UUIDMap<Promise<ItemOutline>>>();

    /** @param summarizer Overrides the default managed-prompt summarizer (tests, custom model paths). */
    public constructor(private readonly summarizer?: ISectionSummarizer) {
        super();
    }

    public override get Declaration(): StageDeclaration {
        return {
            Reads: ['Text'],
            Writes: [],
            ReadsExtensions: ['Pipeline.contentItemID', 'Pipeline.description', 'Pipeline.segmentTitle'],
            WritesExtensions: [`${SECTION_SUMMARY_STAGE}.promptRunID`],
        };
    }

    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> {
        if (context.Signal.aborted) {
            return Outcome.Retry('cancelled before summarizing');
        }
        const existing = record.GetExtension<string>('Pipeline', 'description');
        if (typeof existing === 'string' && existing.trim().length > 0) {
            return Outcome.Skipped('already summarized');
        }
        const itemID = record.GetExtension<string>('Pipeline', 'contentItemID');
        const chunkID = record.Identity.RecordID;
        if (!itemID || !chunkID) {
            return Outcome.Skipped('not a saved chunk of a saved item');
        }
        const item = await this.loadItemOutline(itemID, context);
        if (!item.Outline.HasHeadings) {
            return Outcome.Skipped('the document has no headings, so it has no sections to summarize');
        }
        const section = FindOutlineSection(item.Outline, chunkID);
        if (!section || !UUIDsEqual(section.SectionID, chunkID)) {
            return Outcome.Skipped('continues a section; the section is summarized on its first chunk');
        }
        const settings = resolveSettings(context.Configuration);
        const text = section.ChunkIDs.map((id) => item.Rows.Get(id)?.Text ?? '').join('\n\n').trim();
        if (text.length < settings.MinSectionCharacters) {
            return Outcome.Skipped(`section is shorter than ${settings.MinSectionCharacters} characters; its preview shows it whole`);
        }
        if (context.IsTest) {
            return Outcome.Complete('dry run: would summarize this section');
        }
        const result = await this.Summarizer.Summarize({
            DocumentName: item.Name,
            HeadingPath: section.HeadingPath ?? '(text before the first heading)',
            PageRange: pageRange(section.StartPage, section.EndPage),
            SectionText: text.slice(0, settings.MaxInputCharacters),
            MaxWords: settings.MaxWords,
            ContextUser: context.ContextUser,
            Provider: context.Provider,
            Signal: context.Signal,
        });
        if (result.PromptRunID) {
            record.SetExtension(SECTION_SUMMARY_STAGE, 'promptRunID', result.PromptRunID);
        }
        if (!result.Summary) {
            return Outcome.Skipped('the model found nothing to summarize in this section');
        }
        record.SetExtension('Pipeline', 'columns', {
            ...(record.GetExtension<Record<string, unknown>>('Pipeline', 'columns') ?? {}),
            Description: result.Summary,
        });
        return Outcome.Complete(`summarized '${section.Title ?? 'untitled section'}'`);
    }

    /** The summarizer this stage uses: the injected one, else the managed prompt. */
    protected get Summarizer(): ISectionSummarizer {
        return this.summarizer ?? (this.defaultSummarizer ??= new ManagedPromptSectionSummarizer());
    }
    private defaultSummarizer?: ISectionSummarizer;

    /** One read per item per run: every chunk of an item in the page shares it. */
    private loadItemOutline(itemID: string, context: StageContext): Promise<ItemOutline> {
        let cache = this.outlinesByRun.get(context.Signal);
        if (!cache) {
            cache = new UUIDMap<Promise<ItemOutline>>();
            this.outlinesByRun.set(context.Signal, cache);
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

/** Read an item's name and live chunks, as the run's user, and build its outline. */
async function readItemOutline(itemID: string, context: StageContext): Promise<ItemOutline> {
    const id = EscapeSQLString(itemID);
    const rv = RunView.FromMetadataProvider(context.Provider);
    const [itemResult, chunkResult] = await rv.RunViews<{ Name: string | null } | OutlineChunkRow>(
        [
            { EntityName: 'MJ: Content Items', ExtraFilter: `[ID] = '${id}'`, Fields: ['ID', 'Name'], ResultType: 'simple', MaxRows: 1 },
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
    const name = (itemResult.Results as { Name: string | null }[])[0]?.Name ?? 'Untitled document';
    return { Name: name, Rows: byID, Outline: BuildDocumentOutline(rows, { PreviewChars: 0 }) };
}

/** Settings from the run configuration, falling back to the defaults. */
function resolveSettings(configuration: Record<string, unknown>): SectionSummarySettings {
    const nested = configuration.SectionSummaries;
    const source = nested && typeof nested === 'object' && !Array.isArray(nested) ? (nested as Record<string, unknown>) : configuration;
    return {
        MinSectionCharacters: positiveNumber(source.MinSectionCharacters, DEFAULT_MIN_SECTION_CHARACTERS),
        MaxInputCharacters: positiveNumber(source.MaxInputCharacters, DEFAULT_MAX_INPUT_CHARACTERS),
        MaxWords: positiveNumber(source.MaxWords, DEFAULT_MAX_SUMMARY_WORDS),
    };
}

/** A non-negative finite number, else the fallback. */
function positiveNumber(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** "4" or "4-6", or null when the pages are unknown. */
function pageRange(start: number | null, end: number | null): string | null {
    if (start === null) {
        return null;
    }
    return end === null || end === start ? String(start) : `${start}-${end}`;
}
