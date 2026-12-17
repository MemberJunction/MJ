/**
 * document-structure.checks.ts — the 'document-structure' bundle (DS1–DS6): a long PDF goes through
 * the real content pipeline and comes out as a document an agent can navigate — pages, headings, an
 * outline, readable sections, a structure graph, section summaries — against real rows.
 *
 * TRANSPORT: **SERVER** — the pipeline, the actions and the graph engine run in-process against
 * `ctx.Provider`, as the calling user.
 *
 * TIER: deterministic + **RequiresMutation** (the checks write a source, an item and its chunks;
 * Teardown removes them).
 *
 * THE DOCUMENT is the CWRS world's Volunteer and Facility Handbook
 * (`metadata-optional/canon-eval-demo/documents/org-handbook-cwrs-volunteer-facility.pdf-spec.json`):
 * 11 pages, a two-level bookmark outline, one section whose heading is not printed on its page, and a
 * cover page before the first heading. It is built with the same deterministic PDF writer the
 * committed PDF was made with, and served by an in-memory source driver.
 *
 * WHAT STANDS IN: the SOURCE (an in-memory Discover driver, so the walk needs no network) and the
 * section-summary MODEL CALL (`ManagedPromptSectionSummarizer.Summarize`, stubbed so the tier needs no
 * API key). Everything else is the shipped code: the extractor, the segmenter, the stages and their
 * record process filter, the committer, both actions through `ActionEngineServer`, the graph engine
 * and a per-content-source Document Structure graph's scoped foreign-key providers.
 *
 * WHAT IS PINNED: DS1 the PDF's pages and bookmarks survive extraction and segmentation (16 chunks,
 * the right page, title and parent on each); DS2 Get Document Outline numbers the sections, nests them
 * and widens a parent's pages over its subsections; DS3 Read Document Section reads by section, by page
 * range, and in parts with ContinueAfterChunkID; DS4 a per-source Document Structure graph walks item →
 * sections → subsections (one Contains edge into each of the 16 chunks), isolates other Content Sources,
 * and drops a deleted chunk; DS5 the shipped Section Summary process selects
 * the source's titled chunks, writes each summary once, and the outline shows it; DS6 every world-model
 * question's expected section and pages match what was extracted, and the retrieval benchmark runs over
 * the real chunks.
 */
import { BaseEntity, CompositeKey, RunView } from '@memberjunction/core';
import { FilterByUUIDs, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckContext, IntegrationCheckRegistry, NamedCheck, SkipCheck } from '@memberjunction/testing-integration';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams, type ActionResult } from '@memberjunction/actions-base';
import { AIEngine } from '@memberjunction/aiengine';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    ConfidenceScale,
    type DiscoverRequest,
    type DiscoverWalkEnd,
    type DiscoveredItem,
    type LocatorFetchRequest,
    type LocatorFetchResponse,
    type OutlineChunkRow,
    type SectionSummaryRequest,
    type SectionSummaryResult,
} from '@memberjunction/content-pipeline-base';
import { AutotagBase } from '@memberjunction/content-autotagging';
import {
    BuildDocumentRetrievalCorpus,
    EnsureContentSourceDocumentStructureGraph,
    FormatDocumentRetrievalReport,
    LoadContentPipelineExtractors,
    LoadContentPipelineStages,
    ManagedPromptSectionSummarizer,
    OutlineRetriever,
    PassageSearchRetriever,
    PipelineProcessor,
    RunDocumentRetrievalBenchmark,
    type RetrievalCorpusChunk,
} from '@memberjunction/content-pipeline';
import {
    FormatOutlineAdvisoryMessage,
    LoadDocumentOutlineActions,
    ResolveDocumentOutlineHints,
    type OutlineSectionOutput,
} from '@memberjunction/core-actions';
import { GraphEngine, KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import type {
    MJContentFileTypeEntity,
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJContentSourceEntity,
    MJContentSourceTypeEntity,
    MJContentTypeEntity,
    MJRecordProcessEntity,
} from '@memberjunction/core-entities';
import { BuildCwrsHandbookPdf, LoadCwrsHandbookSpec, LoadDocumentStructureQuestions } from './document-structure-world';
import {
    BuildMinimalDocxBuffer,
    RunLiveDocumentStructureChecks,
    VerifySearchActionOutlineHintsWithAudience,
} from './document-structure-extended.helpers';
import {
    BuildPrefixBookmarkPdf,
    PREFIX_PDF_URL,
    RunDS10CoverageCheck,
    RunDS9CoverageCheck,
} from './document-structure-coverage.helpers';

const BUNDLE = 'document-structure';
const MARKER = '(mj-integration-test — safe to delete)';
const DRIVER_KEY = 'IT-DocumentStructureSource';
const HANDBOOK_URL = 'it-docstruct://cwrs/org-handbook-cwrs-volunteer-facility.pdf';
const DOCX_URL = 'it-docstruct://cwrs/clinic-policies.docx';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SECTION_SUMMARY_PROCESS = 'Content Pipeline — Section Summary';

/** The handbook, Word, and prefix-bookmark PDF bytes the source serves; set in Setup. */
let HandbookBytes: Uint8Array = new Uint8Array();
let DocxBytes: Uint8Array = new Uint8Array();
let PrefixPdfBytes: Uint8Array = new Uint8Array();

/** A test source driver: Discover lists the handbook; Fetch serves the handbook PDF, DS7's Word fixture, and DS9's prefix-bookmark PDF. */
@RegisterClass(AutotagBase, DRIVER_KEY)
export class DocumentStructureSourceDriver extends AutotagBase {
    public async *Discover(request: DiscoverRequest): AsyncGenerator<DiscoveredItem, DiscoverWalkEnd | void, undefined> {
        const confidence = request.Confidence ?? ConfidenceScale;
        yield {
            URL: HANDBOOK_URL,
            Fields: [{ Field: 'Title', Value: 'CWRS Volunteer and Facility Handbook', Confidence: confidence.DiscoveredTitle }],
        };
    }
    public async Fetch(request: LocatorFetchRequest): Promise<LocatorFetchResponse> {
        if (request.URL === HANDBOOK_URL) {
            return { Content: HandbookBytes, ResolvedURL: request.URL };
        }
        if (request.URL === DOCX_URL) {
            return { Content: DocxBytes, ContentType: DOCX_MIME, ResolvedURL: request.URL };
        }
        if (request.URL === PREFIX_PDF_URL) {
            return { Content: PrefixPdfBytes, ResolvedURL: request.URL };
        }
        throw new Error(`'${request.URL}' not found`);
    }
}

/** Bundle state. */
interface BundleState {
    Skip: boolean;
    SkipReason: string;
    ModelID: string;
    Prefix: string;
    ContentTypeID: string;
    SourceTypeID: string;
    FileTypeID: string;
    SourceID: string;
    ItemID: string;
    OptOutSourceID: string;
    OptOutItemID: string;
    Created: { entity: string; id: string }[];
    OriginalSummarize?: typeof ManagedPromptSectionSummarizer.prototype.Summarize;
    SummaryRequests: SectionSummaryRequest[];
}
let S: BundleState;

function guardSkip(): void {
    if (S?.Skip) {
        SkipCheck(S.SkipReason);
    }
}

/** Run `stages` over `recordIDs` as a shipped Record Process would, failing on any Failed record. */
async function run(ctx: IntegrationCheckContext, stages: string[], recordIDs: string[], options: Record<string, unknown> = {}): Promise<void> {
    const processor = new PipelineProcessor({ Stages: stages, IsTest: false, Configuration: options });
    const context = { Provider: ctx.Provider, ContextUser: ctx.User };
    for (const id of recordIDs) {
        const result = await processor.ProcessRecord({ RecordID: id } as never, context);
        Assert(result.Status !== 'Failed', `${stages.join('>')} failed for ${id}: ${result.ErrorMessage}`);
    }
}

async function rows<T>(ctx: IntegrationCheckContext, entity: string, filter: string, orderBy?: string): Promise<T[]> {
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<T>(
        { EntityName: entity, ExtraFilter: filter, OrderBy: orderBy, ResultType: 'entity_object', BypassCache: true },
        ctx.User,
    );
    Assert(result.Success, `RunView ${entity}: ${result.ErrorMessage}`);
    return result.Results;
}

const liveChunks = (ctx: IntegrationCheckContext) =>
    rows<MJContentItemChunkEntity>(ctx, 'MJ: Content Item Chunks', `ContentItemID='${S.ItemID}' AND DeleteStatus IS NULL`, 'Sequence');

async function create<T extends BaseEntity>(ctx: IntegrationCheckContext, entityName: string, init: (e: T) => void): Promise<T> {
    const e = await ctx.Provider.GetEntityObject<T>(entityName, ctx.User);
    e.NewRecord();
    init(e);
    Assert(await e.Save(), `${entityName} save: ${e.LatestResult?.CompleteMessage}`);
    S.Created.push({ entity: entityName, id: (e as unknown as { ID: string }).ID });
    return e;
}

/** Source type → file type → content type → source (with section summaries on). */
async function buildFixture(ctx: IntegrationCheckContext): Promise<void> {
    const sourceType = await create<MJContentSourceTypeEntity>(ctx, 'MJ: Content Source Types', (e) => {
        e.Name = `${S.Prefix}-st ${MARKER}`;
        e.DriverClass = DRIVER_KEY;
    });
    const fileType = await create<MJContentFileTypeEntity>(ctx, 'MJ: Content File Types', (e) => {
        e.Name = `${S.Prefix}-ft ${MARKER}`;
    });
    const contentType = await create<MJContentTypeEntity>(ctx, 'MJ: Content Types', (e) => {
        e.Name = `${S.Prefix}-ct ${MARKER}`;
        e.AIModelID = S.ModelID;
        e.MinTags = 1;
        e.MaxTags = 5;
    });
    const source = await create<MJContentSourceEntity>(ctx, 'MJ: Content Sources', (e) => {
        e.Name = `${S.Prefix}-src ${MARKER}`;
        e.ContentTypeID = contentType.ID;
        e.ContentSourceTypeID = sourceType.ID;
        e.ContentFileTypeID = fileType.ID;
        e.URL = 'it-docstruct://cwrs';
        e.ForceDiscovery = true;
        e.Configuration = JSON.stringify({ SectionSummaries: { Enabled: true } });
    });
    S.ContentTypeID = contentType.ID;
    S.SourceTypeID = sourceType.ID;
    S.FileTypeID = fileType.ID;
    S.SourceID = source.ID;
    await KnowledgeHubMetadataEngine.Instance.Config(true, ctx.User, ctx.Provider);
    await AIEngineBase.Instance.Config(true, ctx.User, ctx.Provider);
}

/** Run a registered, Active action as the caller, with no execution log. */
async function runAction(ctx: IntegrationCheckContext, name: string, params: Record<string, unknown>): Promise<{ Result: ActionResult; Output: (name: string) => unknown }> {
    await ActionEngineServer.Instance.Config(false, ctx.User);
    const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === name && a.Status === 'Active');
    Assert(action != null, `the "${name}" action must be seeded and Active (push metadata/actions)`);
    const p = new RunActionParams();
    p.Action = action!;
    p.ContextUser = ctx.User;
    p.Params = Object.entries(params).map(([Name, Value]) => ({ Name, Value, Type: 'Input' as const }));
    p.Filters = [];
    p.SkipActionLog = true;
    const result = await ActionEngineServer.Instance.RunAction(p);
    const output = (n: string) => result.Params?.find((x) => x.Name === n && (x.Type === 'Output' || x.Type === 'Both'))?.Value;
    return { Result: result, Output: output };
}

/** The outline as the action returns it. */
async function outline(ctx: IntegrationCheckContext): Promise<OutlineSectionOutput[]> {
    const { Result, Output } = await runAction(ctx, 'Get Document Outline', { ContentItemID: S.ItemID });
    AssertEqual(Result.Success, true, `Get Document Outline: ${Result.Message}`);
    return Output('Outline') as OutlineSectionOutput[];
}

function sectionTitled(sections: readonly OutlineSectionOutput[], title: string): OutlineSectionOutput {
    const found = sections.find((s) => s.Title === title);
    Assert(found != null, `the outline has a '${title}' section`);
    return found!;
}

/** Stub the section-summary model call: a deterministic summary naming the section. */
function installSummaryStub(): void {
    S.OriginalSummarize = ManagedPromptSectionSummarizer.prototype.Summarize;
    ManagedPromptSectionSummarizer.prototype.Summarize = async (request: SectionSummaryRequest): Promise<SectionSummaryResult> => {
        S.SummaryRequests.push(request);
        return { Summary: `Summary of ${request.HeadingPath} (pages ${request.PageRange ?? 'unknown'}).`, PromptRunID: null };
    };
}

/** The chunks as a retrieval corpus. */
function toCorpusChunks(chunks: readonly MJContentItemChunkEntity[]): RetrievalCorpusChunk[] {
    return chunks.map(
        (c): RetrievalCorpusChunk & OutlineChunkRow => ({
            ID: c.ID,
            Sequence: c.Sequence,
            SegmentTitle: c.SegmentTitle,
            ParentChunkID: c.ParentChunkID,
            PageNumber: c.PageNumber,
            Description: c.Description,
            Text: c.Text ?? '',
        }),
    );
}

const EXPECTED_TITLES = [
    null,
    'Welcome',
    'Volunteer Onboarding',
    'Orientation Schedule',
    'Background Checks',
    'Animal Handling',
    'Personal Protective Equipment',
    'Bite and Scratch Reporting',
    'Facility Operations',
    'Quarantine Ward Access',
    'Pool Water Quality',
    'Power Outage Procedure',
    'Records and Data',
    'Intake Registry Entries',
    'Shift Handoff Logs',
    'Emergency Contacts',
];
const EXPECTED_PAGES = [1, 1, 2, 2, 3, 4, 4, 5, 6, 6, 7, 8, 9, 9, 10, 11];

export const DocumentStructureChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.DS1`,
        Name: 'DS1: a PDF keeps its pages and bookmarks through Extract and Segment — each chunk records its section, page and parent',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            guardSkip();
            await buildFixture(ctx);
            await run(ctx, ['Discover'], [S.SourceID]);
            const items = await rows<MJContentItemEntity>(ctx, 'MJ: Content Items', `ContentSourceID='${S.SourceID}'`);
            AssertEqual(items.length, 1, 'the walk found the handbook');
            S.ItemID = items[0].ID;
            await run(ctx, ['Extract'], [S.ItemID]);
            await run(ctx, ['Segment'], [S.ItemID]);

            const item = (await rows<MJContentItemEntity>(ctx, 'MJ: Content Items', `ID='${S.ItemID}'`))[0];
            const text = item.Text ?? '';
            AssertEqual(text.split('\f').length, 11, 'one form feed between each of the 11 pages');
            Assert(text.includes('# Welcome') && text.includes('## Orientation Schedule'), 'trusted bookmarks become Markdown headings');
            Assert(text.includes('# Emergency Contacts'), "a bookmark whose heading is not printed on its page is inserted");

            const chunks = await liveChunks(ctx);
            AssertEqual(JSON.stringify(chunks.map((c) => c.SegmentTitle)), JSON.stringify(EXPECTED_TITLES), 'one chunk per section, in reading order');
            AssertEqual(JSON.stringify(chunks.map((c) => c.PageNumber)), JSON.stringify(EXPECTED_PAGES), 'each chunk records its page');
            const byTitle = (t: string) => chunks.find((c) => c.SegmentTitle === t)!;
            Assert(UUIDsEqual(byTitle('Orientation Schedule').ParentChunkID ?? '', byTitle('Volunteer Onboarding').ID), 'a subsection points at its section');
            AssertEqual(byTitle('Animal Handling').ParentChunkID, null, 'a top-level section has no parent');
            AssertEqual(chunks[0].SummaryStatus, null, 'the untitled cover chunk is not queued for Section Summary');
            Assert(chunks.slice(1).every((c) => c.SummaryStatus === 'Pending'), 'Segment queued all 15 headed chunks with SummaryStatus = Pending');

            // OFF path: PreserveStructure = false and SectionSummaries omitted -> flat text without form feeds/headings, no PageNumber, and SummaryStatus stays NULL.
            const optOutSource = await create<MJContentSourceEntity>(ctx, 'MJ: Content Sources', (e) => {
                e.Name = `${S.Prefix}-optout-src ${MARKER}`;
                e.ContentTypeID = S.ContentTypeID;
                e.ContentSourceTypeID = S.SourceTypeID;
                e.ContentFileTypeID = S.FileTypeID;
                e.URL = 'it-docstruct://cwrs-optout';
                e.ForceDiscovery = true;
                e.Configuration = JSON.stringify({ ExtractorOptions: { Pdf: { PreserveStructure: false } } });
            });
            S.OptOutSourceID = optOutSource.ID;
            await KnowledgeHubMetadataEngine.Instance.Config(true, ctx.User, ctx.Provider);
            await run(ctx, ['Discover'], [S.OptOutSourceID]);
            const optOutItems = await rows<MJContentItemEntity>(ctx, 'MJ: Content Items', `ContentSourceID='${S.OptOutSourceID}'`);
            AssertEqual(optOutItems.length, 1, 'the opt-out walk found the handbook');
            S.OptOutItemID = optOutItems[0].ID;
            await run(ctx, ['Extract'], [S.OptOutItemID]);
            await run(ctx, ['Segment'], [S.OptOutItemID]);

            const optOutItem = (await rows<MJContentItemEntity>(ctx, 'MJ: Content Items', `ID='${S.OptOutItemID}'`))[0];
            Assert(!(optOutItem.Text ?? '').includes('\f'), 'PreserveStructure=false emits flat text with no form-feed page breaks');
            Assert(!(optOutItem.Text ?? '').includes('# Emergency Contacts'), 'PreserveStructure=false does not inject bookmark headings');
            const optOutChunks = await rows<MJContentItemChunkEntity>(
                ctx,
                'MJ: Content Item Chunks',
                `ContentItemID='${S.OptOutItemID}' AND DeleteStatus IS NULL`,
                'Sequence',
            );
            Assert(optOutChunks.length > 0, 'opt-out item still produces chunks');
            Assert(optOutChunks.every((c) => c.PageNumber === null), 'PreserveStructure=false leaves PageNumber NULL');
            Assert(optOutChunks.every((c) => c.SummaryStatus === null), 'opt-out source leaves SummaryStatus NULL on every chunk');
            console.log(`      → DS1: ${chunks.length} chunks over 11 pages (ON) + ${optOutChunks.length} flat chunks with NULL PageNumber/SummaryStatus (OFF)`);
        },
    },
    {
        Id: `${BUNDLE}.DS2`,
        Name: "DS2: Get Document Outline numbers and nests the sections, and a section's pages cover its subsections",
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            guardSkip();
            const { Result, Output } = await runAction(ctx, 'Get Document Outline', { ContentItemID: S.ItemID });
            AssertEqual(Result.ResultCode, 'SUCCESS', `Get Document Outline: ${Result.Message}`);
            AssertEqual(Output('SectionCount'), 16, 'sixteen sections, counting the cover text before the first heading');
            AssertEqual(Output('PageCount'), 11, 'eleven pages');
            AssertEqual(Output('HasHeadings'), true, 'the document has headings');
            const sections = Output('Outline') as OutlineSectionOutput[];
            const onboarding = sectionTitled(sections, 'Volunteer Onboarding');
            const checks = sectionTitled(sections, 'Background Checks');
            AssertEqual(checks.HeadingPath, 'Volunteer Onboarding > Background Checks', 'full heading path');
            AssertEqual(checks.ParentNumber, onboarding.Number, 'a subsection names its section by number');
            AssertEqual(`${onboarding.StartPage}-${onboarding.EndPage}`, '2-3', "a section's pages cover its subsections");
            Assert((Result.Message ?? '').includes(`  ${checks.Number}. Background Checks (p. 3)`), 'the message is the outline as indented text');

            const missing = await runAction(ctx, 'Get Document Outline', { ContentItemID: '00000000-0000-0000-0000-000000000000' });
            AssertEqual(missing.Result.ResultCode, 'ITEM_NOT_FOUND', 'an item that does not exist reads as not found');

            // Q3 ON vs OFF: automatic advisory outline hints fire for the 16-section handbook (both Content Item hit and
            // explicit-metadata Chunk hit with no RawMetadata.ContentItemID) and stay silent for a 1-chunk short item.
            const shortItem = await create<MJContentItemEntity>(ctx, 'MJ: Content Items', (e) => {
                e.ContentSourceID = S.SourceID;
                e.ContentTypeID = S.ContentTypeID;
                e.ContentSourceTypeID = S.SourceTypeID;
                e.ContentFileTypeID = S.FileTypeID;
                e.Name = `${S.Prefix}-short-memo ${MARKER}`;
                e.URL = 'it-docstruct://cwrs/short-memo.md';
                e.Text = 'Short one-line announcement.';
                e.Checksum = `${S.Prefix}-short-checksum`;
            });
            const shortChunk = await create<MJContentItemChunkEntity>(ctx, 'MJ: Content Item Chunks', (e) => {
                e.ContentItemID = shortItem.ID;
                e.Sequence = 0;
                e.Text = 'Short one-line announcement.';
            });
            const handbookChunks = await liveChunks(ctx);
            const sampleChunk = handbookChunks[1];
            const searchHits: Parameters<typeof ResolveDocumentOutlineHints>[0] = [
                {
                    ID: S.ItemID,
                    EntityName: 'MJ: Content Items',
                    RecordID: S.ItemID,
                    Title: 'CWRS Volunteer and Facility Handbook',
                    Snippet: 'Orientation schedule',
                    Score: 0.95,
                    ScoreBreakdown: {},
                    Tags: [],
                    ResultType: 'content-item',
                    SourceType: 'entity',
                    ProviderId: 'it',
                    ProviderLabel: 'IT',
                    MatchedAt: new Date(),
                },
                {
                    ID: sampleChunk.ID,
                    EntityName: 'MJ: Content Item Chunks',
                    RecordID: sampleChunk.ID,
                    Title: sampleChunk.SegmentTitle ?? 'Welcome',
                    Snippet: 'Welcome to CWRS',
                    Score: 0.91,
                    ScoreBreakdown: {},
                    Tags: [],
                    ResultType: 'content-item',
                    SourceType: 'vector',
                    ProviderId: 'it',
                    ProviderLabel: 'IT',
                    MatchedAt: new Date(),
                    RawMetadata: JSON.stringify({ ContentSourceID: S.SourceID }), // explicit vector metadata without ContentItemID
                },
                {
                    ID: shortChunk.ID,
                    EntityName: 'MJ: Content Item Chunks',
                    RecordID: shortChunk.ID,
                    Title: shortItem.Name ?? 'Short Memo',
                    Snippet: 'Short one-line announcement.',
                    Score: 0.8,
                    ScoreBreakdown: {},
                    Tags: [],
                    ResultType: 'content-item',
                    SourceType: 'vector',
                    ProviderId: 'it',
                    ProviderLabel: 'IT',
                    MatchedAt: new Date(),
                    RawMetadata: JSON.stringify({ ContentSourceID: S.SourceID }),
                },
            ];
            const outlineHints = await ResolveDocumentOutlineHints(searchHits, ctx.User, ctx.Provider);
            AssertEqual(outlineHints.get(0)?.SectionCount, 16, 'Q3 ON: Content Item hit receives 16-section outline hint');
            AssertEqual(outlineHints.get(0)?.PageCount, 11, 'Q3 ON: outline hint reports 11 pages');
            Assert(UUIDsEqual(outlineHints.get(1)?.ContentItemID ?? '', S.ItemID), 'Q3 ON: explicit-metadata chunk hit resolves parent ContentItemID');
            AssertEqual(outlineHints.get(2), undefined, 'Q3 OFF: 1-chunk short item receives no outline hint');
            const advisory = FormatOutlineAdvisoryMessage(outlineHints);
            Assert(advisory != null && advisory.includes('1 long document'), `Q3 advisory message deduplicates unique long docs: ${advisory}`);
            console.log(`      → DS2: ${sections.length} sections, Volunteer Onboarding spans pages 2-3; Q3 outline hints verified ON and OFF`);
        },
    },
    {
        Id: `${BUNDLE}.DS3`,
        Name: 'DS3: Read Document Section reads by section, by page range, and in parts with ContinueAfterChunkID',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            guardSkip();
            const sections = await outline(ctx);
            const checks = sectionTitled(sections, 'Background Checks');
            const bySection = await runAction(ctx, 'Read Document Section', { ContentItemID: S.ItemID, Section: String(checks.Number) });
            AssertEqual(bySection.Result.ResultCode, 'SUCCESS', `by section: ${bySection.Result.Message}`);
            Assert(String(bySection.Output('Text')).includes('valid for 24 months'), 'the section text holds its content');
            AssertEqual(bySection.Output('FirstPage'), 3, 'and its page');

            const byPages = await runAction(ctx, 'Read Document Section', { ContentItemID: S.ItemID, StartPage: 7, EndPage: 8 });
            const pageTitles = (byPages.Output('Chunks') as Array<{ Title: string | null }>).map((c) => c.Title);
            AssertEqual(JSON.stringify(pageTitles), JSON.stringify(['Pool Water Quality', 'Power Outage Procedure']), 'a page range reads those pages');

            const parts: string[] = [];
            let after: unknown = undefined;
            for (let i = 0; i < 20; i++) {
                const part = await runAction(ctx, 'Read Document Section', { ContentItemID: S.ItemID, StartPage: 1, EndPage: 11, MaxCharacters: 400, ...(after ? { ContinueAfterChunkID: after } : {}) });
                if (part.Result.ResultCode === 'NO_TEXT') {
                    break;
                }
                parts.push(...(part.Output('Chunks') as Array<{ ChunkID: string }>).map((c) => c.ChunkID));
                after = part.Output('ContinueAfterChunkID');
                if (!part.Output('Truncated')) {
                    break;
                }
            }
            AssertEqual(parts.length, 16, 'reading in parts returns every chunk exactly once');
            AssertEqual(new Set(parts.map((p) => p.toLowerCase())).size, 16, 'with no chunk repeated');

            const unknown = await runAction(ctx, 'Read Document Section', { ContentItemID: S.ItemID, Section: '99' });
            AssertEqual(unknown.Result.ResultCode, 'SECTION_NOT_FOUND', 'an unknown section is reported');
            const malformed = await runAction(ctx, 'Read Document Section', { ContentItemID: "x' OR 1=1 --", Section: '1' });
            AssertEqual(malformed.Result.ResultCode, 'INVALID_PARAMETER', 'a malformed ID is refused before any read');
            console.log(`      → DS3: section, page range and ${parts.length}-chunk continued read all correct`);
        },
    },
    {
        Id: `${BUNDLE}.DS4`,
        Name: 'DS4: a per-source Document Structure graph walks item → sections → subsections as Contains edges, isolates other sources, and drops a deleted chunk',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            guardSkip();
            const provisioned = await EnsureContentSourceDocumentStructureGraph(
                { ContentSourceID: S.SourceID, ContentSourceName: `${S.Prefix}-src` },
                ctx.User,
                ctx.Provider,
            );
            // Register parent before children so Teardown's reverse-order deletion removes providers/links before the graph.
            S.Created.push({ entity: 'MJ: Graphs', id: provisioned.Graph.ID });
            for (const p of provisioned.Providers) {
                S.Created.push({ entity: 'MJ: Graph Edge Providers', id: p.ID });
            }
            for (const link of provisioned.Links) {
                S.Created.push({ entity: 'MJ: Graph Links', id: link.ID });
            }
            AssertEqual(provisioned.Created, true, 'a fresh per-source Document Structure graph is created');
            AssertEqual(provisioned.Providers.length, 2, 'the graph registers Document Sections and Subsections providers');
            AssertEqual(provisioned.Links.length, 1, 'the graph links to its owning Content Source');

            const reused = await EnsureContentSourceDocumentStructureGraph(
                { ContentSourceID: S.SourceID, ContentSourceName: `${S.Prefix}-src` },
                ctx.User,
                ctx.Provider,
            );
            AssertEqual(reused.Created, false, 'second provisioning call reuses the existing per-source graph');
            Assert(UUIDsEqual(reused.Graph.ID, provisioned.Graph.ID), 'idempotent lookup returns the exact same graph');

            const graphName = provisioned.Graph.Name;
            const seed = { EntityName: 'MJ: Content Items', RecordID: S.ItemID };
            const walk = () => GraphEngine.Instance.Subgraph(graphName, [seed], { Depth: 2, Direction: 'Out', EdgeTypes: ['Contains'], MaxNodes: 100 }, ctx.User, ctx.Provider);
            const before = await walk();
            Assert(!before.Message, `the graph is readable: ${before.Message}`);
            AssertEqual(before.Edges.length, 16, 'one edge into every chunk: seven top-level sections under the item, nine subsections under their sections');
            Assert(before.Edges.every((e) => e.TypeName === 'Contains' && e.Origin === 'Derived'), 'every edge is a derived Contains edge');
            const fromItem = before.Edges.filter((e) => UUIDsEqual(e.Source.RecordID, S.ItemID));
            AssertEqual(fromItem.length, 7, 'the item contains its seven top-level sections');

            // Cross-source isolation: a second Content Source's item and chunks must yield zero edges on the first source's graph.
            const otherSource = await create<MJContentSourceEntity>(ctx, 'MJ: Content Sources', (e) => {
                e.Name = `${S.Prefix}-other-src ${MARKER}`;
                e.ContentTypeID = S.ContentTypeID;
                e.ContentSourceTypeID = S.SourceTypeID;
                e.ContentFileTypeID = S.FileTypeID;
                e.URL = 'it-docstruct://other-source';
                e.ForceDiscovery = false;
            });
            const otherItem = await create<MJContentItemEntity>(ctx, 'MJ: Content Items', (e) => {
                e.ContentSourceID = otherSource.ID;
                e.ContentTypeID = S.ContentTypeID;
                e.ContentSourceTypeID = S.SourceTypeID;
                e.ContentFileTypeID = S.FileTypeID;
                e.Name = `${S.Prefix}-other-item ${MARKER}`;
                e.URL = 'it-docstruct://other-source/doc.pdf';
                e.Text = '# Other Top\n\n## Other Sub\n\nIsolated content.';
                e.Checksum = `${S.Prefix}-other-checksum`;
            });
            const otherTopChunk = await create<MJContentItemChunkEntity>(ctx, 'MJ: Content Item Chunks', (e) => {
                e.ContentItemID = otherItem.ID;
                e.Sequence = 0;
                e.SegmentTitle = 'Other Top';
                e.Text = 'Isolated top-level section.';
            });
            await create<MJContentItemChunkEntity>(ctx, 'MJ: Content Item Chunks', (e) => {
                e.ContentItemID = otherItem.ID;
                e.ParentChunkID = otherTopChunk.ID;
                e.Sequence = 1;
                e.SegmentTitle = 'Other Sub';
                e.Text = 'Isolated subsection.';
            });

            const otherItemWalk = await GraphEngine.Instance.Subgraph(
                graphName,
                [{ EntityName: 'MJ: Content Items', RecordID: otherItem.ID }],
                { Depth: 2, Direction: 'Out', EdgeTypes: ['Contains'], MaxNodes: 100 },
                ctx.User,
                ctx.Provider,
            );
            AssertEqual(otherItemWalk.Edges.length, 0, 'cross-source item returns zero edges on the first source graph');
            const otherChunkWalk = await GraphEngine.Instance.Subgraph(
                graphName,
                [{ EntityName: 'MJ: Content Item Chunks', RecordID: otherTopChunk.ID }],
                { Depth: 1, Direction: 'Out', EdgeTypes: ['Contains'], MaxNodes: 100 },
                ctx.User,
                ctx.Provider,
            );
            AssertEqual(otherChunkWalk.Edges.length, 0, 'cross-source subsection walk returns zero edges on the first source graph');

            const chunks = await liveChunks(ctx);
            const pool = chunks.find((c) => c.SegmentTitle === 'Pool Water Quality')!;
            pool.DeleteStatus = 'Pending';
            Assert(await pool.Save(), `mark deleted: ${pool.LatestResult?.CompleteMessage}`);
            try {
                const after = await walk();
                AssertEqual(after.Edges.length, 15, 'a chunk marked for deletion drops out of the graph');
                Assert(!after.Edges.some((e) => UUIDsEqual(e.Target.RecordID, pool.ID)), 'no edge points at it');
                Assert(!(await outline(ctx)).some((s) => s.Title === 'Pool Water Quality'), 'and out of the outline');
            } finally {
                pool.DeleteStatus = null;
                Assert(await pool.Save(), `restore: ${pool.LatestResult?.CompleteMessage}`);
            }
            console.log(`      → DS4: ${before.Edges.length} Contains edges on per-source graph; cross-source isolated; deleted chunk leaves graph and outline`);
        },
    },
    {
        Id: `${BUNDLE}.DS5`,
        Name: "DS5: the shipped Section Summary process selects the source's titled chunks, writes each summary once, and the outline shows it",
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            guardSkip();
            const process = (await rows<MJRecordProcessEntity>(ctx, 'MJ: Record Processes', `Name='${SECTION_SUMMARY_PROCESS}'`))[0];
            Assert(process != null && process.Status === 'Active', `the '${SECTION_SUMMARY_PROCESS}' record process is seeded and Active`);
            const selected = () => rows<MJContentItemChunkEntity>(ctx, 'MJ: Content Item Chunks', `(${process.ScopeFilter}) AND ContentItemID='${S.ItemID}'`, 'Sequence');
            const before = await selected();
            AssertEqual(before.length, 15, "the process's own filter selects the item's 15 titled chunks (not the cover text)");
            const optOutSelected = await rows<MJContentItemChunkEntity>(
                ctx,
                'MJ: Content Item Chunks',
                `(${process.ScopeFilter}) AND ContentItemID='${S.OptOutItemID}'`,
                'Sequence',
            );
            AssertEqual(optOutSelected.length, 0, 'SectionSummaries OFF: opt-out source chunks are excluded by the shipped Record Process filter');

            const options = { MinSectionCharacters: 0 };
            await run(ctx, ['SectionSummary'], before.map((c) => c.ID), options);
            AssertEqual(S.SummaryRequests.length, 15, 'one model call per section');
            const checksRequest = S.SummaryRequests.find((r) => r.HeadingPath === 'Volunteer Onboarding > Background Checks');
            Assert(checksRequest != null && checksRequest.PageRange === '3', 'the model is told the full heading path and pages');
            Assert(checksRequest!.SectionText.includes('valid for 24 months'), "and given the section's own text");

            AssertEqual((await selected()).length, 0, 'summarized chunks leave the selection');
            const after = await liveChunks(ctx);
            AssertEqual(after[0].SummaryStatus, null, 'the untitled cover chunk remains SummaryStatus = NULL');
            Assert(
                after.slice(1).every((c) => c.SummaryStatus === 'Complete' && c.LastSummarizedAt != null),
                'all 15 headed chunks settled to SummaryStatus = Complete with LastSummarizedAt stamped',
            );
            await run(ctx, ['SectionSummary'], before.map((c) => c.ID), options);
            AssertEqual(S.SummaryRequests.length, 15, 'a second run calls the model for nothing');

            const sections = await outline(ctx);
            AssertEqual(sectionTitled(sections, 'Background Checks').Summary, 'Summary of Volunteer Onboarding > Background Checks (pages 3).', 'the outline shows the summary');
            console.log('      → DS5: 15 sections summarized once each; the outline carries the summaries');
        },
    },
    {
        Id: `${BUNDLE}.DS6`,
        Name: "DS6: every world-model question's section and pages match what was extracted, and the retrieval benchmark runs over the real chunks",
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            guardSkip();
            const set = LoadDocumentStructureQuestions();
            const corpus = BuildDocumentRetrievalCorpus('CWRS Volunteer and Facility Handbook', toCorpusChunks(await liveChunks(ctx)));
            for (const q of set.Questions) {
                const section = corpus.Outline.Sections.find((s) => s.HeadingPath === q.ExpectedSectionPath);
                Assert(section != null, `${q.ID}: the handbook has a section '${q.ExpectedSectionPath}'`);
                const text = FilterByUUIDs(corpus.Chunks, section!.ChunkIDs).map((c) => c.Text).join(' ');
                Assert(text.includes(q.AnswerContains), `${q.ID}: '${q.ExpectedSectionPath}' holds '${q.AnswerContains}'`);
                Assert(q.ExpectedPages.every((p) => p >= (section!.StartPage ?? 0) && p <= (section!.EndPage ?? 0)), `${q.ID}: pages ${q.ExpectedPages} fall in the section`);
            }
            const report = await RunDocumentRetrievalBenchmark({
                Questions: set.Questions,
                Corpus: corpus,
                Retrievers: [new PassageSearchRetriever(), new OutlineRetriever(), new OutlineRetriever({ UseSummaries: false, UsePreviews: false })],
                K: 3,
            });
            console.log(FormatDocumentRetrievalReport(report).split('\n').map((l) => `      ${l}`).join('\n'));
            const byName = new Map(report.Results.map((r) => [r.Summary.Retriever, r.Summary]));
            AssertEqual(byName.get('Search')?.AnswerFoundAtK, 1, 'search finds every answer within three passages');
            AssertEqual(byName.get('Outline')?.SectionHitAtK, 1, 'the outline, with summaries and previews, finds every section within three');
            Assert((byName.get('Outline (headings only)')?.SectionHitAtK ?? 1) < 1, 'headings alone miss an answer only the section text names');
            console.log(`      → DS6: ${set.Questions.length} questions match the extracted document; benchmark recorded above`);
        },
    },
    {
        Id: `${BUNDLE}.DS7`,
        Name: 'DS7: Word (.docx) extraction preserves headings ON and flattens OFF, and SearchAction honors Q3 outline hints with Audience suppression',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            guardSkip();
            const docxItemsToClean: string[] = [];
            const docxSourcesToClean: string[] = [];
            try {
                // 1. Word (.docx) PreserveStructure ON (default) + SectionSummaries ON: headings become nested chunks.
                const docxOnItem = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
                docxOnItem.NewRecord();
                docxOnItem.ContentSourceID = S.SourceID;
                docxOnItem.ContentTypeID = S.ContentTypeID;
                docxOnItem.ContentFileTypeID = S.FileTypeID;
                docxOnItem.ContentSourceTypeID = S.SourceTypeID;
                docxOnItem.Name = `${S.Prefix}-docx-on ${MARKER}`;
                docxOnItem.URL = DOCX_URL;
                docxOnItem.ExtractionStatus = 'Pending';
                Assert(await docxOnItem.Save(), `save docxOnItem: ${docxOnItem.LatestResult?.CompleteMessage}`);
                docxItemsToClean.push(docxOnItem.ID);

                await run(ctx, ['Extract', 'Segment'], [docxOnItem.ID]);
                const onChunks = await rows<MJContentItemChunkEntity>(ctx, 'MJ: Content Item Chunks', `ContentItemID='${docxOnItem.ID}' AND DeleteStatus IS NULL`, 'Sequence');
                AssertEqual(
                    JSON.stringify(onChunks.map((c) => c.SegmentTitle)),
                    JSON.stringify(['Clinic Policies', 'Badge Renewal', 'Emergency Procedures']),
                    'Word PreserveStructure ON preserves H1/H2 headings as structured chunks',
                );
                Assert(
                    onChunks[1].ParentChunkID != null && UUIDsEqual(onChunks[1].ParentChunkID, onChunks[0].ID),
                    'Word H2 subsection "Badge Renewal" links to H1 parent "Clinic Policies"',
                );
                Assert(
                    onChunks.every((c) => c.SummaryStatus === 'Pending'),
                    'Word headed chunks under SectionSummaries ON enter SummaryStatus = Pending',
                );
                const { Result: docxOutlineRes, Output: docxOutlineOut } = await runAction(ctx, 'Get Document Outline', { ContentItemID: docxOnItem.ID });
                AssertEqual(docxOutlineRes.Success, true, `Word Get Document Outline: ${docxOutlineRes.Message}`);
                const docxSections = docxOutlineOut('Outline') as OutlineSectionOutput[];
                AssertEqual(
                    JSON.stringify(docxSections.map((s) => ({ Number: s.Number, ParentNumber: s.ParentNumber, HeadingPath: s.HeadingPath }))),
                    JSON.stringify([
                        { Number: 1, ParentNumber: null, HeadingPath: 'Clinic Policies' },
                        { Number: 2, ParentNumber: 1, HeadingPath: 'Clinic Policies > Badge Renewal' },
                        { Number: 3, ParentNumber: null, HeadingPath: 'Emergency Procedures' },
                    ]),
                    'Word outline numbering, ParentNumber nesting, and HeadingPath match',
                );

                // 2. Word (.docx) PreserveStructure OFF + SectionSummaries OFF: plain flat text, no heading titles or SummaryStatus.
                const docxOffSource = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
                docxOffSource.NewRecord();
                docxOffSource.Name = `${S.Prefix}-docx-off-src ${MARKER}`;
                docxOffSource.ContentTypeID = S.ContentTypeID;
                docxOffSource.ContentSourceTypeID = S.SourceTypeID;
                docxOffSource.ContentFileTypeID = S.FileTypeID;
                docxOffSource.URL = 'it-docstruct://cwrs-docx-off';
                docxOffSource.Configuration = JSON.stringify({ ExtractorOptions: { Word: { PreserveStructure: false } } });
                Assert(await docxOffSource.Save(), `save docxOffSource: ${docxOffSource.LatestResult?.CompleteMessage}`);
                docxSourcesToClean.push(docxOffSource.ID);
                await KnowledgeHubMetadataEngine.Instance.Config(true, ctx.User, ctx.Provider);

                const docxOffItem = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
                docxOffItem.NewRecord();
                docxOffItem.ContentSourceID = docxOffSource.ID;
                docxOffItem.ContentTypeID = S.ContentTypeID;
                docxOffItem.ContentFileTypeID = S.FileTypeID;
                docxOffItem.ContentSourceTypeID = S.SourceTypeID;
                docxOffItem.Name = `${S.Prefix}-docx-off ${MARKER}`;
                docxOffItem.URL = DOCX_URL;
                docxOffItem.ExtractionStatus = 'Pending';
                Assert(await docxOffItem.Save(), `save docxOffItem: ${docxOffItem.LatestResult?.CompleteMessage}`);
                docxItemsToClean.push(docxOffItem.ID);

                await run(ctx, ['Extract', 'Segment'], [docxOffItem.ID]);
                const offChunks = await rows<MJContentItemChunkEntity>(ctx, 'MJ: Content Item Chunks', `ContentItemID='${docxOffItem.ID}' AND DeleteStatus IS NULL`, 'Sequence');
                Assert(offChunks.length >= 1, 'Word PreserveStructure OFF still extracts and segments text');
                Assert(
                    offChunks.every((c) => c.SegmentTitle == null && c.ParentChunkID == null && c.SummaryStatus == null),
                    'Word PreserveStructure OFF produces flat chunks with NULL SegmentTitle, ParentChunkID, and SummaryStatus',
                );

                // 3. End-to-end SearchAction via ActionEngineServer: Q3 outline hints ON without Audience, suppressed under Audience.
                const handbookChunks = await liveChunks(ctx);
                const bgChunk = handbookChunks.find((c) => c.SegmentTitle === 'Background Checks');
                Assert(bgChunk != null, 'handbook contains Background Checks chunk');
                await VerifySearchActionOutlineHintsWithAudience(ctx, S.ItemID, bgChunk!.ID, S.OptOutItemID);
                console.log('      → DS7: Word (.docx) PreserveStructure ON/OFF verified; SearchAction Q3 hints + Audience suppression verified');
            } finally {
                for (const itemID of docxItemsToClean) {
                    for (const chunk of await rows<MJContentItemChunkEntity>(ctx, 'MJ: Content Item Chunks', `ContentItemID='${itemID}'`, 'Sequence DESC').catch(() => [])) {
                        await chunk.Delete().catch(() => undefined);
                    }
                    const item = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User).catch(() => undefined);
                    if (item && (await item.InnerLoad(CompositeKey.FromID(itemID)).catch(() => false))) {
                        await item.Delete().catch(() => undefined);
                    }
                }
                for (const sourceID of docxSourcesToClean) {
                    const src = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User).catch(() => undefined);
                    if (src && (await src.InnerLoad(CompositeKey.FromID(sourceID)).catch(() => false))) {
                        await src.Delete().catch(() => undefined);
                    }
                }
            }
        },
    },
    {
        Id: `${BUNDLE}.DS8`,
        Name: 'DS8 (Live Model): Content Section Summary prompt summarizes a real section and a live agent follows Q3 outline hints via Get Document Outline / Read Document Section',
        RequiresMutation: true,
        RequiresLiveModel: true,
        Fn: async (ctx): Promise<void> => {
            guardSkip();
            await RunLiveDocumentStructureChecks(ctx, {
                Prefix: S.Prefix,
                ItemID: S.ItemID,
                OriginalSummarize: S.OriginalSummarize,
                ReinstallStub: () => {
                    installSummaryStub();
                },
                RunStages: run,
                LoadLiveChunks: liveChunks,
                LoadOutline: outline,
            });
        },
    },
    {
        Id: `${BUNDLE}.DS9`,
        Name: 'DS9: PDF prefix-match preservation, Markdown vs code/plain-text heading gating, oversized first-chunk MaxCharacters cap, and ScopedSearchAction Q3 hints + Audience suppression',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            guardSkip();
            await RunDS9CoverageCheck(ctx, {
                Prefix: S.Prefix,
                ContentTypeID: S.ContentTypeID,
                SourceTypeID: S.SourceTypeID,
                FileTypeID: S.FileTypeID,
                SourceID: S.SourceID,
                HandbookItemID: S.ItemID,
                OptOutItemID: S.OptOutItemID,
                RunStages: run,
                RunAction: runAction,
                LoadLiveChunks: liveChunks,
            });
        },
    },
    {
        Id: `${BUNDLE}.DS10`,
        Name: 'DS10: SectionSummary multi-chunk coalescing, continuation/short Skipped settlement, custom BaseSectionSummarizer driver, config-error TransientStageError, and identical-name multi-tenant Document Structure graphs',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            guardSkip();
            await RunDS10CoverageCheck(ctx, {
                Prefix: S.Prefix,
                ContentTypeID: S.ContentTypeID,
                SourceTypeID: S.SourceTypeID,
                FileTypeID: S.FileTypeID,
                SourceID: S.SourceID,
                HandbookItemID: S.ItemID,
                OptOutItemID: S.OptOutItemID,
                RunStages: run,
                RunAction: runAction,
                LoadLiveChunks: liveChunks,
            });
        },
    },
];

for (const check of DocumentStructureChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async (ctx: IntegrationCheckContext): Promise<void> => {
        S = { Skip: false, SkipReason: '', ModelID: '', Prefix: `mj-ds-${Date.now()}`, ContentTypeID: '', SourceTypeID: '', FileTypeID: '', SourceID: '', ItemID: '', OptOutSourceID: '', OptOutItemID: '', Created: [], SummaryRequests: [] };
        LoadContentPipelineStages();
        LoadContentPipelineExtractors();
        LoadDocumentOutlineActions();
        HandbookBytes = BuildCwrsHandbookPdf(LoadCwrsHandbookSpec());
        PrefixPdfBytes = BuildPrefixBookmarkPdf();
        DocxBytes = BuildMinimalDocxBuffer([
            { Style: 'Heading1', Text: 'Clinic Policies' },
            { Style: 'Normal', Text: 'All clinic doors stay locked after 19:00 and require badge tap entry.' },
            { Style: 'Heading2', Text: 'Badge Renewal' },
            { Style: 'Normal', Text: 'Volunteer and staff access badges expire every 12 months and must be renewed at reception.' },
            { Style: 'Heading1', Text: 'Emergency Procedures' },
            { Style: 'Normal', Text: 'In the event of a power outage, switch quarantine pumps to backup generator circuit B.' },
        ]);
        await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
        const model = AIEngine.Instance.VectorIndexes[0]?.EmbeddingModelID ?? AIEngine.Instance.Models[0]?.ID;
        if (!model) {
            S.Skip = true;
            S.SkipReason = 'no AI model to give the test content type';
            return;
        }
        S.ModelID = model;
        installSummaryStub();
    },
    Teardown: async (ctx: IntegrationCheckContext): Promise<void> => {
        if (!S) return;
        if (S.OriginalSummarize) {
            ManagedPromptSectionSummarizer.prototype.Summarize = S.OriginalSummarize;
        }
        for (const sourceId of [S.SourceID, S.OptOutSourceID].filter(Boolean)) {
            const items = await rows<MJContentItemEntity>(ctx, 'MJ: Content Items', `ContentSourceID='${sourceId}'`).catch(() => []);
            for (const item of items) {
                // Subsections before their sections: ParentChunkID is a foreign key to the same table.
                for (const chunk of await rows<MJContentItemChunkEntity>(ctx, 'MJ: Content Item Chunks', `ContentItemID='${item.ID}'`, 'Sequence DESC').catch(() => [])) {
                    await chunk.Delete().catch(() => undefined);
                }
                await item.Delete().catch(() => undefined);
            }
        }
        for (const rec of [...S.Created].reverse()) {
            const e = await ctx.Provider.GetEntityObject<BaseEntity>(rec.entity, ctx.User).catch(() => undefined);
            if (e && (await e.InnerLoad(CompositeKey.FromID(rec.id)).catch(() => false))) {
                await e.Delete().catch(() => undefined);
            }
        }
    },
});
