/**
 * @fileoverview Comprehensive deterministic integration check helpers (`DS9` and `DS10`) for the
 * `document-structure` bundle (`IT241`), exercising all PR #7595 review fixes and edge cases
 * against real database rows:
 *
 * - **DS9**:
 *   1. PDF bookmark prefix-match preservation (`pdf-structure.ts`): bookmark matching a word-bounded
 *      prefix of a body line inserts `# Heading` above the body line without erasing body text.
 *   2. Non-Markdown heading gating (`SegmentStage.ts`): `# comment` lines in `text/x-python`,
 *      `application/x-yaml`, and `text/plain` do NOT split into fake `SegmentTitle` headings or
 *      queue `SummaryStatus = 'Pending'`, whereas `text/markdown` on the same source DOES.
 *   3. Oversized first-chunk `MaxCharacters` cap (`DocumentOutlineReader.ts`): `Read Document Section`
 *      clips a single oversized chunk to `<= MaxCharacters` with `…` and `Truncated: true`.
 *   4. `ScopedSearchAction` Q3 outline hints (`scoped-search.action.ts` + `document-outline-hint.helper.ts`):
 *      runs through `ActionEngineServer` using `count_only` `Aggregates` (0 chunk rows loaded),
 *      returns exact 16-section / 11-page hints when no `Audience` is set, and suppresses both
 *      hints and advisory text under `IsStructuralAudience = true`.
 *
 * - **DS10**:
 *   1. Multi-chunk section coalescing + `Skipped` settlement + pluggable `BaseSectionSummarizer`:
 *      registers a custom driver (`IT-CustomSectionSummarizer`), configures it in
 *      `MJ: Content Sources.Configuration`, runs `SectionSummaryStage` across a 2-chunk section
 *      plus a short section below `MinSectionCharacters`, and verifies chunk #1 receives the
 *      coalesced summary (`Complete`), continuation chunk #2 settles to `Skipped`, short chunk #3
 *      settles to `Skipped`, and the shipped Record Process `ScopeFilter` drops all 3 chunks.
 *   2. Source config-load failure throws `TransientStageError` and logs an error (never swallows).
 *   3. Identical-name multi-tenant `EnsureContentSourceDocumentStructureGraph`: two distinct
 *      `MJ: Content Sources` sharing the exact same `Name` receive disambiguated `[<hash>]` graphs
 *      with strict cross-source isolation in both directions.
 */
import { BaseEntity, CompositeKey, RunView } from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams, type ActionResult } from '@memberjunction/actions-base';
import { AIEngine } from '@memberjunction/aiengine';
import {
    BaseSectionSummarizer,
    TransientStageError,
    WorkingRecord,
    WorkingRecordIdentity,
    type SectionSummaryRequest,
    type SectionSummaryResult,
} from '@memberjunction/content-pipeline-base';
import {
    ContentSourceConfigurationResolver,
    EnsureContentSourceDocumentStructureGraph,
    SectionSummaryStage,
} from '@memberjunction/content-pipeline';
import {
    LoadScopedSearchAction,
    type DocumentOutlineHint,
    type OutlineSectionOutput,
} from '@memberjunction/core-actions';
import {
    GraphEngine,
    KnowledgeHubMetadataEngine,
    SearchEngineBase,
    type MJAIAgentEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJContentSourceEntity,
    type MJRecordProcessEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { SearchEngine, type SearchParams, type SearchResult } from '@memberjunction/search-engine';
import { Assert, AssertEqual, type IntegrationCheckContext } from '@memberjunction/testing-integration';
import { BuildFixturePdf } from '@memberjunction/unit-testing';

const MARKER = '(mj-integration-test — safe to delete)';
const CUSTOM_SUMMARIZER_KEY = 'IT-CustomSectionSummarizer';
const OVERSIZED_CHUNK_LENGTH = 4500; // Deliberately far above OVERSIZED_READ_MAX_CHARS
const OVERSIZED_READ_MAX_CHARS = 400; // Cap passed to Read Document Section in DS9
const SECTION_SUMMARY_PROCESS = 'Content Pipeline — Section Summary';

export const PREFIX_PDF_URL = 'it-docstruct://cwrs/prefix-match-policy.pdf';

/** Deterministic PDF where bookmark "Volunteer Roles" is a word-bounded prefix of a body sentence. */
export function BuildPrefixBookmarkPdf(): Uint8Array {
    return BuildFixturePdf({
        Title: 'Prefix Match Verification Policy',
        Pages: [
            [
                'Volunteer Roles vary by site and require supervisor sign-off before shift assignment.',
                'All new volunteers complete safety intake within fourteen days of onboarding.',
            ],
            [
                'Equipment Return',
                'Radios and keys must be returned to the front desk locker before departure.',
            ],
        ],
        Outline: [
            { Title: 'Volunteer Roles', PageNumber: 1, Depth: 1 },
            { Title: 'Equipment Return', PageNumber: 2, Depth: 1 },
        ],
    });
}

const recordedCustomSummaryRequests: SectionSummaryRequest[] = [];

/** Pluggable custom section summarizer registered to verify `SectionSummaries.SummarizerKey` resolution on real DB rows. */
@RegisterClass(BaseSectionSummarizer, CUSTOM_SUMMARIZER_KEY)
export class IntegrationCustomSectionSummarizer extends BaseSectionSummarizer {
    public readonly Key = CUSTOM_SUMMARIZER_KEY;
    public async Summarize(request: SectionSummaryRequest): Promise<SectionSummaryResult> {
        recordedCustomSummaryRequests.push(request);
        return {
            Summary: `Custom summary [${request.HeadingPath}] (${request.SectionText.length} chars).`,
            PromptRunID: null,
            Extensions: { driver: CUSTOM_SUMMARIZER_KEY },
        };
    }
}
void IntegrationCustomSectionSummarizer;

export interface DocumentStructureCoverageInput {
    readonly Prefix: string;
    readonly ContentTypeID: string;
    readonly SourceTypeID: string;
    readonly FileTypeID: string;
    readonly SourceID: string;
    readonly HandbookItemID: string;
    readonly OptOutItemID: string;
    readonly RunStages: (
        ctx: IntegrationCheckContext,
        stages: string[],
        recordIDs: string[],
        options?: Record<string, unknown>,
    ) => Promise<void>;
    readonly RunAction: (
        ctx: IntegrationCheckContext,
        name: string,
        params: Record<string, unknown>,
    ) => Promise<{ Result: ActionResult; Output: (name: string) => unknown }>;
    readonly LoadLiveChunks: (ctx: IntegrationCheckContext) => Promise<MJContentItemChunkEntity[]>;
}

interface CreatedEntityRef {
    readonly Entity: string;
    readonly ID: string;
}

async function queryRows<T>(
    ctx: IntegrationCheckContext,
    entity: string,
    filter: string,
    orderBy?: string,
): Promise<T[]> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<T>(
        { EntityName: entity, ExtraFilter: filter, OrderBy: orderBy, ResultType: 'entity_object', BypassCache: true },
        ctx.User,
    );
    Assert(res.Success, `RunView ${entity}: ${res.ErrorMessage}`);
    return res.Results;
}

async function deleteTrackedRecords(ctx: IntegrationCheckContext, records: readonly CreatedEntityRef[]): Promise<void> {
    for (const rec of [...records].reverse()) {
        if (rec.Entity === 'MJ: Content Items') {
            const chunks = await queryRows<MJContentItemChunkEntity>(
                ctx,
                'MJ: Content Item Chunks',
                `ContentItemID='${EscapeSQLString(rec.ID)}'`,
                'Sequence DESC',
            ).catch(() => []);
            for (const chunk of chunks) {
                await chunk.Delete().catch(() => undefined);
            }
        }
        const entity = await ctx.Provider.GetEntityObject<BaseEntity>(rec.Entity, ctx.User).catch(() => undefined);
        if (entity && (await entity.InnerLoad(CompositeKey.FromID(rec.ID)).catch(() => false))) {
            await entity.Delete().catch(() => undefined);
        }
    }
}

async function createItem(
    ctx: IntegrationCheckContext,
    tracked: CreatedEntityRef[],
    input: DocumentStructureCoverageInput,
    init: (item: MJContentItemEntity) => void,
): Promise<MJContentItemEntity> {
    const item = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
    item.NewRecord();
    item.ContentSourceID = input.SourceID;
    item.ContentTypeID = input.ContentTypeID;
    item.ContentFileTypeID = input.FileTypeID;
    item.ContentSourceTypeID = input.SourceTypeID;
    init(item);
    Assert(await item.Save(), `save ContentItem: ${item.LatestResult?.CompleteMessage}`);
    tracked.push({ Entity: 'MJ: Content Items', ID: item.ID });
    return item;
}

interface ScopedSearchFormattedHit {
    EntityName: string;
    RecordID: string;
    DocumentOutline?: DocumentOutlineHint;
}

/**
 * DS9: exercises PDF prefix-match preservation, Markdown vs code/plain-text heading gating,
 * oversized first-chunk `MaxCharacters` clipping, and `ScopedSearchAction` Q3 outline hints
 * with `Audience` suppression against real DB rows.
 */
export async function RunDS9CoverageCheck(
    ctx: IntegrationCheckContext,
    input: DocumentStructureCoverageInput,
): Promise<void> {
    const tracked: CreatedEntityRef[] = [];
    try {
        // 1. PDF bookmark prefix-match preservation: heading inserted above body sentence, body text preserved.
        const prefixPdfItem = await createItem(ctx, tracked, input, (item) => {
            item.Name = `${input.Prefix}-prefix-pdf ${MARKER}`;
            item.URL = PREFIX_PDF_URL;
            item.ExtractionStatus = 'Pending';
        });
        await input.RunStages(ctx, ['Extract', 'Segment'], [prefixPdfItem.ID]);
        const prefixChunks = await queryRows<MJContentItemChunkEntity>(
            ctx,
            'MJ: Content Item Chunks',
            `ContentItemID='${EscapeSQLString(prefixPdfItem.ID)}' AND DeleteStatus IS NULL`,
            'Sequence',
        );
        AssertEqual(
            JSON.stringify(prefixChunks.map((c) => c.SegmentTitle)),
            JSON.stringify(['Volunteer Roles', 'Equipment Return']),
            'DS9 PDF prefix bookmark creates both expected sections',
        );
        const readPrefix = await input.RunAction(ctx, 'Read Document Section', {
            ContentItemID: prefixPdfItem.ID,
            Section: '1',
        });
        AssertEqual(readPrefix.Result.ResultCode, 'SUCCESS', `Read prefix PDF section: ${readPrefix.Result.Message}`);
        const prefixSectionText = String(readPrefix.Output('Text') ?? '');
        Assert(
            prefixSectionText.includes('vary by site and require supervisor sign-off before shift assignment.'),
            `DS9 PDF prefix bookmark must preserve body text on matched line, got: "${prefixSectionText}"`,
        );

        // 2. Non-Markdown (# comment) vs Markdown heading gating on a SectionSummaries-enabled source (hydrated from real DB rows).
        for (const [ext, text] of [
            ['py', '#!/usr/bin/env python3\n# Configure worker pool\ndef run():\n    return 1\n\n# Shutdown handler\ndef stop():\n    return 0\n'],
            ['yaml', '# Cluster settings\nworkers: 4\n\n# Retry policy\nretries: 3\n'],
            ['txt', '# Plain text note\nRemember to lock the gate.\n\n# Second note\nCheck the logbook.\n'],
        ] as const) {
            const nonMdItem = await createItem(ctx, tracked, input, (item) => {
                item.Name = `${input.Prefix}-sample.${ext} ${MARKER}`;
                item.URL = `it-docstruct://cwrs/${input.Prefix}-sample.${ext}`;
                item.Text = text;
                item.Checksum = `${input.Prefix}-${ext}`;
                item.ExtractionStatus = 'Complete';
                item.SegmentationStatus = 'Pending';
            });
            await input.RunStages(ctx, ['Segment'], [nonMdItem.ID]);
            const nonMdChunks = await queryRows<MJContentItemChunkEntity>(
                ctx,
                'MJ: Content Item Chunks',
                `ContentItemID='${EscapeSQLString(nonMdItem.ID)}' AND DeleteStatus IS NULL`,
                'Sequence',
            );
            Assert(nonMdChunks.length >= 1, `DS9 .${ext} produces at least one chunk`);
            Assert(
                nonMdChunks.every((c) => c.SegmentTitle == null && c.SummaryStatus == null),
                `DS9 .${ext} # comments must NOT become SegmentTitle headings or SummaryStatus = Pending`,
            );
        }

        const markdownItem = await createItem(ctx, tracked, input, (item) => {
            item.Name = `${input.Prefix}-governance.md ${MARKER}`;
            item.URL = `it-docstruct://cwrs/${input.Prefix}-governance.md`;
            item.Text = '# Governance\nBoard policies govern all committees.\n\n## Quorum\nA majority of voting directors constitutes a quorum.\n';
            item.Checksum = `${input.Prefix}-md`;
            item.ExtractionStatus = 'Complete';
            item.SegmentationStatus = 'Pending';
        });
        await input.RunStages(ctx, ['Segment'], [markdownItem.ID]);
        const mdChunks = await queryRows<MJContentItemChunkEntity>(
            ctx,
            'MJ: Content Item Chunks',
            `ContentItemID='${EscapeSQLString(markdownItem.ID)}' AND DeleteStatus IS NULL`,
            'Sequence',
        );
        AssertEqual(
            JSON.stringify(mdChunks.map((c) => c.SegmentTitle)),
            JSON.stringify(['Governance', 'Quorum']),
            'DS9 text/markdown splits on real Markdown headings',
        );
        Assert(
            mdChunks[1].ParentChunkID != null && UUIDsEqual(mdChunks[1].ParentChunkID, mdChunks[0].ID),
            'DS9 text/markdown H2 Quorum links to H1 Governance',
        );
        Assert(
            mdChunks.every((c) => c.SummaryStatus === 'Pending'),
            'DS9 text/markdown headed chunks queue SummaryStatus = Pending when SectionSummaries is enabled',
        );

        // JATS/BITS XML extracted by XmlExtractor emits Markdown headings and must keep its section structure.
        const xmlArticleItem = await createItem(ctx, tracked, input, (item) => {
            item.Name = `${input.Prefix}-article.xml ${MARKER}`;
            item.URL = `it-docstruct://cwrs/${input.Prefix}-article.xml`;
            item.Text = '# Clinical Study\n\n## Abstract\nPrimary cohort findings.\n\n## Methods\nRandomized control group.\n';
            item.Checksum = `${input.Prefix}-xml`;
            item.ExtractionStatus = 'Complete';
            item.SegmentationStatus = 'Pending';
        });
        await input.RunStages(ctx, ['Segment'], [xmlArticleItem.ID]);
        const xmlChunks = await queryRows<MJContentItemChunkEntity>(
            ctx,
            'MJ: Content Item Chunks',
            `ContentItemID='${EscapeSQLString(xmlArticleItem.ID)}' AND DeleteStatus IS NULL`,
            'Sequence',
        );
        AssertEqual(
            JSON.stringify(xmlChunks.map((c) => c.SegmentTitle)),
            JSON.stringify(['Clinical Study', 'Abstract', 'Methods']),
            'DS9 extracted .xml article preserves JATS/BITS Markdown headings as sections',
        );
        Assert(
            xmlChunks.every((c) => c.SummaryStatus === 'Pending'),
            'DS9 extracted .xml headed chunks queue SummaryStatus = Pending when SectionSummaries is enabled',
        );

        // 3. Oversized first-chunk MaxCharacters enforcement in Read Document Section.
        const giantItem = await createItem(ctx, tracked, input, (item) => {
            item.Name = `${input.Prefix}-giant-chunk ${MARKER}`;
            item.URL = `it-docstruct://cwrs/${input.Prefix}-giant-chunk.md`;
            item.Text = 'Giant section text.';
            item.Checksum = `${input.Prefix}-giant`;
            item.ExtractionStatus = 'Complete';
            item.SegmentationStatus = 'Complete';
        });
        const giantChunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
        giantChunk.NewRecord();
        giantChunk.ContentItemID = giantItem.ID;
        giantChunk.Sequence = 1;
        giantChunk.SegmentTitle = 'Monolithic Appendix';
        giantChunk.PageNumber = 1;
        giantChunk.Text = 'Appendix clause detail. '.repeat(Math.ceil(OVERSIZED_CHUNK_LENGTH / 24)).slice(0, OVERSIZED_CHUNK_LENGTH);
        Assert(await giantChunk.Save(), `save giantChunk: ${giantChunk.LatestResult?.CompleteMessage}`);

        const readGiant = await input.RunAction(ctx, 'Read Document Section', {
            ContentItemID: giantItem.ID,
            Section: '1',
            MaxCharacters: OVERSIZED_READ_MAX_CHARS,
        });
        AssertEqual(readGiant.Result.ResultCode, 'SUCCESS', `Read oversized section: ${readGiant.Result.Message}`);
        const clippedText = String(readGiant.Output('Text') ?? '');
        Assert(
            clippedText.length <= OVERSIZED_READ_MAX_CHARS,
            `DS9 oversized first chunk must stay <= ${OVERSIZED_READ_MAX_CHARS} chars, got ${clippedText.length}`,
        );
        Assert(clippedText.endsWith('…'), 'DS9 oversized first chunk ends with ellipsis');
        AssertEqual(readGiant.Output('Truncated'), true, 'DS9 oversized first chunk sets Truncated = true');

        // 4. ScopedSearchAction Q3 outline hints (count_only Aggregates) + Audience suppression.
        await verifyScopedSearchActionHints(ctx, tracked, input);
        console.log(
            '      → DS9: PDF prefix preservation, Python vs Markdown gating, oversized first-chunk cap, and ScopedSearchAction Q3 hints + Audience suppression all verified',
        );
    } finally {
        await deleteTrackedRecords(ctx, tracked);
    }
}

async function verifyScopedSearchActionHints(
    ctx: IntegrationCheckContext,
    tracked: CreatedEntityRef[],
    input: DocumentStructureCoverageInput,
): Promise<void> {
    LoadScopedSearchAction();
    await ActionEngineServer.Instance.Config(false, ctx.User);
    await SearchEngineBase.Instance.Config(false, ctx.User, ctx.Provider);
    const scopedSearchAction = ActionEngineServer.Instance.Actions.find(
        (a) => a.Name === 'Scoped Search' && a.Status === 'Active',
    );
    Assert(scopedSearchAction != null, 'the "Scoped Search" action must be seeded and Active');

    const loopTypeRes = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>(
        { EntityName: 'MJ: AI Agent Types', ExtraFilter: `Name='Loop'`, Fields: ['ID'], ResultType: 'simple', MaxRows: 1 },
        ctx.User,
    );
    Assert(loopTypeRes.Success && loopTypeRes.Results.length > 0, 'Loop agent type must exist');

    const agent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
    agent.NewRecord();
    agent.Name = `${input.Prefix}-scoped-search-agent ${MARKER}`;
    agent.TypeID = loopTypeRes.Results[0].ID;
    agent.Status = 'Active';
    agent.SearchScopeAccess = 'All';
    Assert(await agent.Save(), `save scoped-search agent: ${agent.LatestResult?.CompleteMessage}`);
    tracked.push({ Entity: 'MJ: AI Agents', ID: agent.ID });
    await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);

    const handbookChunks = await input.LoadLiveChunks(ctx);
    const bgChunk = handbookChunks.find((c) => c.SegmentTitle === 'Background Checks');
    Assert(bgChunk != null, 'handbook contains Background Checks chunk');

    const engine = SearchEngine.Instance;
    const origConfig = engine.Config;
    const origSearch = engine.Search;
    const mockResult: SearchResult = {
        Success: true,
        TotalCount: 3,
        ElapsedMs: 2,
        SourceCounts: { Vector: 3, FullText: 0, Entity: 0, Storage: 0 },
        Providers: [],
        Results: [
            {
                ID: input.HandbookItemID,
                EntityName: 'MJ: Content Items',
                RecordID: input.HandbookItemID,
                SourceType: 'vector',
                ResultType: 'content-item',
                Title: 'CWRS Volunteer and Facility Handbook',
                Snippet: 'Background checks are valid for 24 months.',
                Score: 0.95,
                ScoreBreakdown: { Vector: 0.95 },
                Tags: [],
                MatchedAt: new Date(),
                RawMetadata: JSON.stringify({ Entity: 'MJ: Content Items' }),
            },
            {
                ID: bgChunk!.ID,
                EntityName: 'MJ: Content Item Chunks',
                RecordID: bgChunk!.ID,
                SourceType: 'vector',
                ResultType: 'content-item',
                Title: 'Background Checks',
                Snippet: 'Valid for 24 months.',
                Score: 0.91,
                ScoreBreakdown: { Vector: 0.91 },
                Tags: [],
                MatchedAt: new Date(),
                RawMetadata: JSON.stringify({ Entity: 'MJ: Content Item Chunks' }),
            },
            {
                ID: input.OptOutItemID,
                EntityName: 'MJ: Content Items',
                RecordID: input.OptOutItemID,
                SourceType: 'vector',
                ResultType: 'content-item',
                Title: 'Short Flat Note',
                Snippet: 'Flat short text.',
                Score: 0.7,
                ScoreBreakdown: { Vector: 0.7 },
                Tags: [],
                MatchedAt: new Date(),
            },
        ],
    };

    try {
        engine.Config = async () => undefined;
        engine.Search = async (_params: SearchParams) => mockResult;

        const runScoped = async (
            isStructuralAudience: boolean,
        ): Promise<{ Result: ActionResult; Hits: ScopedSearchFormattedHit[] }> => {
            const p = new RunActionParams();
            p.Action = scopedSearchAction!;
            p.ContextUser = ctx.User;
            p.Provider = ctx.Provider;
            p.Params = [
                { Name: 'Query', Value: 'volunteer background checks', Type: 'Input' },
                { Name: 'AgentID', Value: agent.ID, Type: 'Input' },
            ];
            p.Filters = [];
            p.SkipActionLog = true;
            if (isStructuralAudience) {
                p.IsStructuralAudience = true;
            }
            const res = await ActionEngineServer.Instance.RunAction(p);
            const raw = res.Params?.find((x) => x.Name === 'Results' && (x.Type === 'Output' || x.Type === 'Both'))?.Value;
            return { Result: res, Hits: (Array.isArray(raw) ? raw : []) as ScopedSearchFormattedHit[] };
        };

        const open = await runScoped(false);
        AssertEqual(open.Result.Success, true, `ScopedSearchAction (open): ${open.Result.Message}`);
        AssertEqual(open.Hits.length, 3, 'ScopedSearchAction returns all 3 hits');
        Assert(open.Hits[0].DocumentOutline != null, 'ScopedSearchAction attaches DocumentOutline to Content Item hit');
        AssertEqual(open.Hits[0].DocumentOutline!.SectionCount, 16, 'ScopedSearchAction count_only Aggregates matches 16 sections (including untitled cover)');
        AssertEqual(open.Hits[0].DocumentOutline!.PageCount, 11, 'ScopedSearchAction reports 11 pages');
        Assert(open.Hits[1].DocumentOutline != null, 'ScopedSearchAction resolves parent ContentItemID for chunk hit');
        Assert(UUIDsEqual(open.Hits[1].DocumentOutline!.ContentItemID, input.HandbookItemID), 'chunk hit resolves to handbook ContentItemID');
        AssertEqual(open.Hits[2].DocumentOutline, undefined, 'short flat item receives no outline hint');
        Assert((open.Result.Message ?? '').includes('Get Document Outline'), 'ScopedSearchAction message carries advisory tip');

        const audience = await runScoped(true);
        AssertEqual(audience.Result.Success, true, `ScopedSearchAction (audience): ${audience.Result.Message}`);
        Assert(audience.Hits.every((h) => h.DocumentOutline === undefined), 'ScopedSearchAction withholds DocumentOutline under Audience');
        Assert(!(audience.Result.Message ?? '').includes('Get Document Outline'), 'ScopedSearchAction omits advisory tip under Audience');
    } finally {
        engine.Config = origConfig;
        engine.Search = origSearch;
    }
}

/**
 * DS10: exercises multi-chunk section coalescing, continuation & short-section `Skipped` settlement,
 * custom `BaseSectionSummarizer` driver via `ContentSource.Configuration`, `TransientStageError` on
 * config load failure, and multi-tenant identical-name Document Structure graphs with cross-source isolation.
 */
export async function RunDS10CoverageCheck(
    ctx: IntegrationCheckContext,
    input: DocumentStructureCoverageInput,
): Promise<void> {
    const tracked: CreatedEntityRef[] = [];
    recordedCustomSummaryRequests.length = 0;

    try {
        // 1. Source configured with custom BaseSectionSummarizer driver + default MinSectionCharacters.
        const customSource = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
        customSource.NewRecord();
        customSource.Name = `${input.Prefix}-custom-sum-src ${MARKER}`;
        customSource.ContentTypeID = input.ContentTypeID;
        customSource.ContentSourceTypeID = input.SourceTypeID;
        customSource.ContentFileTypeID = input.FileTypeID;
        customSource.URL = `it-docstruct://cwrs/${input.Prefix}-custom-sum`;
        customSource.Configuration = JSON.stringify({
            SectionSummaries: { Enabled: true, SummarizerKey: CUSTOM_SUMMARIZER_KEY },
        });
        Assert(await customSource.Save(), `save customSource: ${customSource.LatestResult?.CompleteMessage}`);
        tracked.push({ Entity: 'MJ: Content Sources', ID: customSource.ID });
        await KnowledgeHubMetadataEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const item = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
        item.NewRecord();
        item.ContentSourceID = customSource.ID;
        item.ContentTypeID = input.ContentTypeID;
        item.ContentFileTypeID = input.FileTypeID;
        item.ContentSourceTypeID = input.SourceTypeID;
        item.Name = `${input.Prefix}-multi-chunk-item ${MARKER}`;
        item.URL = `it-docstruct://cwrs/${input.Prefix}-multi-chunk.md`;
        item.Text = 'Multi-chunk section summary item.';
        item.Checksum = `${input.Prefix}-multi-chunk`;
        item.ExtractionStatus = 'Complete';
        item.SegmentationStatus = 'Complete';
        Assert(await item.Save(), `save multi-chunk item: ${item.LatestResult?.CompleteMessage}`);
        tracked.push({ Entity: 'MJ: Content Items', ID: item.ID });

        const makeChunk = async (
            sequence: number,
            title: string,
            page: number,
            text: string,
        ): Promise<MJContentItemChunkEntity> => {
            const c = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
            c.NewRecord();
            c.ContentItemID = item.ID;
            c.Sequence = sequence;
            c.SegmentTitle = title;
            c.PageNumber = page;
            c.Text = text;
            c.SummaryStatus = 'Pending';
            Assert(await c.Save(), `save chunk ${sequence}: ${c.LatestResult?.CompleteMessage}`);
            return c;
        };

        const c1 = await makeChunk(
            1,
            'Retention Policy',
            4,
            'All financial audit trails, member enrollment packets, and quarterly compliance logs must be retained in encrypted cold storage. '.repeat(4),
        );
        const c2 = await makeChunk(
            2,
            'Retention Policy',
            5,
            'Archive encrypted backups offsite for seven years with annual restoration drills.',
        );
        const c3 = await makeChunk(3, 'Short Note', 6, 'Brief.');

        await input.RunStages(ctx, ['SectionSummary'], [c1.ID, c2.ID, c3.ID]);

        AssertEqual(recordedCustomSummaryRequests.length, 1, 'DS10 custom summarizer called exactly once for the multi-chunk section');
        Assert(
            recordedCustomSummaryRequests[0].SectionText.includes('Archive encrypted backups offsite for seven years'),
            'DS10 custom summarizer received coalesced text from continuation chunk #2',
        );
        AssertEqual(recordedCustomSummaryRequests[0].PageRange, '4-5', 'DS10 coalesced section spans pages 4-5');

        const settled = await queryRows<MJContentItemChunkEntity>(
            ctx,
            'MJ: Content Item Chunks',
            `ContentItemID='${EscapeSQLString(item.ID)}' AND DeleteStatus IS NULL`,
            'Sequence',
        );
        AssertEqual(settled[0].SummaryStatus, 'Complete', 'DS10 first chunk settles to Complete');
        Assert(
            (settled[0].Description ?? '').startsWith('Custom summary [Retention Policy]'),
            `DS10 first chunk Description carries custom driver output, got: "${settled[0].Description}"`,
        );
        Assert(settled[0].LastSummarizedAt != null, 'DS10 first chunk stamps LastSummarizedAt');
        AssertEqual(settled[1].SummaryStatus, 'Skipped', 'DS10 continuation chunk settles to Skipped');
        AssertEqual(settled[1].Description, null, 'DS10 continuation chunk leaves Description NULL');
        AssertEqual(settled[2].SummaryStatus, 'Skipped', 'DS10 short section below MinSectionCharacters settles to Skipped');
        AssertEqual(settled[2].Description, null, 'DS10 short section leaves Description NULL');

        // Confirm shipped Section Summary Record Process scope now selects 0 rows for this item.
        const proc = (await queryRows<MJRecordProcessEntity>(ctx, 'MJ: Record Processes', `Name='${SECTION_SUMMARY_PROCESS}'`))[0];
        Assert(proc != null, 'Section Summary Record Process exists');
        const remaining = await queryRows<MJContentItemChunkEntity>(
            ctx,
            'MJ: Content Item Chunks',
            `(${proc.ScopeFilter}) AND ContentItemID='${EscapeSQLString(item.ID)}'`,
        );
        AssertEqual(remaining.length, 0, 'DS10 settled Complete/Skipped chunks leave Section Summary Record Process scope');

        // Confirm Get Document Outline surfaces the coalesced summary on Retention Policy.
        const outRes = await input.RunAction(ctx, 'Get Document Outline', { ContentItemID: item.ID });
        AssertEqual(outRes.Result.ResultCode, 'SUCCESS', `Outline after custom summary: ${outRes.Result.Message}`);
        const sections = outRes.Output('Outline') as OutlineSectionOutput[];
        const retention = sections.find((s) => s.Title === 'Retention Policy');
        Assert(
            retention != null && (retention.Summary ?? '').startsWith('Custom summary [Retention Policy]'),
            'DS10 outline displays custom summary on coalesced section',
        );

        // 2. Source config-load failure raises TransientStageError and logs error (never silently swallowed).
        const origResolve = ContentSourceConfigurationResolver.prototype.Resolve;
        const loggedErrors: string[] = [];
        try {
            ContentSourceConfigurationResolver.prototype.Resolve = async () => {
                throw new Error('simulated config outage');
            };
            const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', `u/${c1.ID}`, c1.ID));
            rec.SetExtension('Pipeline', 'contentItemID', item.ID);
            let threwTransient = false;
            try {
                await new SectionSummaryStage().Run(rec, {
                    ContextUser: ctx.User,
                    Provider: ctx.Provider,
                    Configuration: {},
                    IsTest: false,
                    Signal: new AbortController().signal,
                    ReportProgress: () => {},
                    Log: {
                        Info: () => {},
                        Warning: () => {},
                        Error: (msg: string) => {
                            loggedErrors.push(msg);
                        },
                    },
                    ResolveAccess: async () => null,
                });
            } catch (err) {
                threwTransient = err instanceof TransientStageError;
            }
            AssertEqual(threwTransient, true, 'DS10 config load failure must throw TransientStageError');
            Assert(
                loggedErrors.some((e) => e.includes('simulated config outage')),
                'DS10 config load failure must log the underlying error',
            );
        } finally {
            ContentSourceConfigurationResolver.prototype.Resolve = origResolve;
        }

        // 3. Multi-tenant identical-name Document Structure graphs: two sources with the exact same Name.
        const sharedName = `${input.Prefix}-ManualUploads ${MARKER}`;
        const createSharedSource = async (tag: string): Promise<{ Source: MJContentSourceEntity; Item: MJContentItemEntity }> => {
            const src = await ctx.Provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', ctx.User);
            src.NewRecord();
            src.Name = sharedName;
            src.ContentTypeID = input.ContentTypeID;
            src.ContentSourceTypeID = input.SourceTypeID;
            src.ContentFileTypeID = input.FileTypeID;
            src.URL = `it-docstruct://tenant/${input.Prefix}/${tag}`;
            Assert(await src.Save(), `save shared source ${tag}: ${src.LatestResult?.CompleteMessage}`);
            tracked.push({ Entity: 'MJ: Content Sources', ID: src.ID });

            const doc = await ctx.Provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', ctx.User);
            doc.NewRecord();
            doc.ContentSourceID = src.ID;
            doc.ContentTypeID = input.ContentTypeID;
            doc.ContentFileTypeID = input.FileTypeID;
            doc.ContentSourceTypeID = input.SourceTypeID;
            doc.Name = `${input.Prefix}-${tag}-doc ${MARKER}`;
            doc.URL = `it-docstruct://tenant/${input.Prefix}/${tag}/doc.pdf`;
            doc.Text = `# ${tag} Root\n\n## ${tag} Child`;
            doc.Checksum = `${input.Prefix}-${tag}`;
            Assert(await doc.Save(), `save tenant doc ${tag}: ${doc.LatestResult?.CompleteMessage}`);
            tracked.push({ Entity: 'MJ: Content Items', ID: doc.ID });

            const rootChunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
            rootChunk.NewRecord();
            rootChunk.ContentItemID = doc.ID;
            rootChunk.Sequence = 0;
            rootChunk.SegmentTitle = `${tag} Root`;
            rootChunk.Text = `${tag} root text.`;
            Assert(await rootChunk.Save(), `save ${tag} root chunk: ${rootChunk.LatestResult?.CompleteMessage}`);

            const childChunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
            childChunk.NewRecord();
            childChunk.ContentItemID = doc.ID;
            childChunk.ParentChunkID = rootChunk.ID;
            childChunk.Sequence = 1;
            childChunk.SegmentTitle = `${tag} Child`;
            childChunk.Text = `${tag} child text.`;
            Assert(await childChunk.Save(), `save ${tag} child chunk: ${childChunk.LatestResult?.CompleteMessage}`);

            return { Source: src, Item: doc };
        };

        const tenantA = await createSharedSource('TenantA');
        const tenantB = await createSharedSource('TenantB');

        const graphA = await EnsureContentSourceDocumentStructureGraph(
            { ContentSourceID: tenantA.Source.ID, ContentSourceName: sharedName },
            ctx.User,
            ctx.Provider,
        );
        tracked.push({ Entity: 'MJ: Graphs', ID: graphA.Graph.ID });
        for (const p of graphA.Providers) tracked.push({ Entity: 'MJ: Graph Edge Providers', ID: p.ID });
        for (const l of graphA.Links) tracked.push({ Entity: 'MJ: Graph Links', ID: l.ID });

        const graphB = await EnsureContentSourceDocumentStructureGraph(
            { ContentSourceID: tenantB.Source.ID, ContentSourceName: sharedName },
            ctx.User,
            ctx.Provider,
        );
        tracked.push({ Entity: 'MJ: Graphs', ID: graphB.Graph.ID });
        for (const p of graphB.Providers) tracked.push({ Entity: 'MJ: Graph Edge Providers', ID: p.ID });
        for (const l of graphB.Links) tracked.push({ Entity: 'MJ: Graph Links', ID: l.ID });

        Assert(!UUIDsEqual(graphA.Graph.ID, graphB.Graph.ID), 'DS10 identical-name sources receive distinct Document Structure graphs');
        Assert(graphA.Graph.Name !== graphB.Graph.Name, 'DS10 identical-name source graphs are disambiguated by hash suffix');

        const walkAOnA = await GraphEngine.Instance.Subgraph(
            graphA.Graph.Name,
            [{ EntityName: 'MJ: Content Items', RecordID: tenantA.Item.ID }],
            { Depth: 2, Direction: 'Out', EdgeTypes: ['Contains'], MaxNodes: 50 },
            ctx.User,
            ctx.Provider,
        );
        const walkBOnA = await GraphEngine.Instance.Subgraph(
            graphA.Graph.Name,
            [{ EntityName: 'MJ: Content Items', RecordID: tenantB.Item.ID }],
            { Depth: 2, Direction: 'Out', EdgeTypes: ['Contains'], MaxNodes: 50 },
            ctx.User,
            ctx.Provider,
        );
        const walkBOnB = await GraphEngine.Instance.Subgraph(
            graphB.Graph.Name,
            [{ EntityName: 'MJ: Content Items', RecordID: tenantB.Item.ID }],
            { Depth: 2, Direction: 'Out', EdgeTypes: ['Contains'], MaxNodes: 50 },
            ctx.User,
            ctx.Provider,
        );
        const walkAOnB = await GraphEngine.Instance.Subgraph(
            graphB.Graph.Name,
            [{ EntityName: 'MJ: Content Items', RecordID: tenantA.Item.ID }],
            { Depth: 2, Direction: 'Out', EdgeTypes: ['Contains'], MaxNodes: 50 },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(walkAOnA.Edges.length, 2, 'DS10 Tenant A graph sees both Contains edges of Tenant A');
        AssertEqual(walkBOnA.Edges.length, 0, 'DS10 Tenant A graph sees 0 edges for Tenant B');
        AssertEqual(walkBOnB.Edges.length, 2, 'DS10 Tenant B graph sees both Contains edges of Tenant B');
        AssertEqual(walkAOnB.Edges.length, 0, 'DS10 Tenant B graph sees 0 edges for Tenant A');

        console.log(
            '      → DS10: multi-chunk coalescing, continuation/short Skipped, custom summarizer, TransientStageError on config error, and identical-name multi-tenant graphs verified',
        );
    } finally {
        await deleteTrackedRecords(ctx, tracked);
    }
}
