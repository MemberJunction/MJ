/**
 * @fileoverview Extended deterministic (DS7) and live-model (DS8) helpers for the
 * `document-structure` integration check bundle (`IT241`).
 *
 * Kept in a sibling helper module so `document-structure.checks.ts` stays well under
 * MJ's 1,000-line file limit while preserving the same lifecycle and cleanup guarantees.
 */
import { crc32 } from 'node:zlib';
import { BaseEntity, CompositeKey, RunView } from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams, type ActionResult } from '@memberjunction/actions-base';
import { BaseLLM } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import type { MJAIAgentEntityExtended, MJAIModelEntityExtended, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import {
    MJAIAgentActionEntity,
    MJAIAgentEntity,
    MJAIAgentPromptEntity,
    MJAIModelVendorEntity,
    MJAIPromptModelEntity,
    MJActionEntity,
    MJContentItemChunkEntity,
} from '@memberjunction/core-entities';
import {
    FormatOutlineAdvisoryMessage,
    ResolveDocumentOutlineHints,
    type DocumentOutlineHint,
    type OutlineSectionOutput,
} from '@memberjunction/core-actions';
import { SearchEngine, type SearchParams, type SearchResult } from '@memberjunction/search-engine';
import { ManagedPromptSectionSummarizer } from '@memberjunction/content-pipeline';
import { EscapeSQLString, IndexByUUID, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, SkipCheck, type IntegrationCheckContext } from '@memberjunction/testing-integration';
import {
    AGENT_LIVE_FIXTURE_TAG,
    DeleteById,
    MakeAIClient,
    PurgeAgentRun,
    ResolveRunId,
    RunAgentOverWire,
    UserTurn,
} from './agent-live-shared';

const ZIP_LOCAL_HEADER_SIG = 0x04034b50; // PK\x03\x04 local file header magic
const ZIP_CENTRAL_HEADER_SIG = 0x02014b50; // PK\x01\x02 central directory header magic
const ZIP_EOCD_SIG = 0x06054b50; // PK\x05\x06 end-of-central-directory magic
const ZIP_VERSION_STORE = 20; // PKZIP 2.0 store (no compression)
const ZIP_LOCAL_HEADER_BYTES = 30;
const ZIP_CENTRAL_HEADER_BYTES = 46;
const ZIP_EOCD_BYTES = 22;

const MAX_LIVE_SUMMARY_WORDS = 120; // Content Section Summary targets 1-3 concise sentences (~60 words; 120 gives generous live-model headroom)
const LIVE_AGENT_MAX_ITERATIONS = 6; // Enough for Get Document Outline -> Read Document Section -> Final Answer

/** Preferred fast tool-calling models for DS8 live agent smoke verification, in priority order. */
const PREFERRED_LIVE_TOOL_TARGETS: ReadonlyArray<string> = [
    'Gemini 3.8 Flash@GeminiLLM',
    'Gemini 3.5 Flash-Lite@GeminiLLM',
    'Claude Haiku 5.5@AnthropicLLM',
    'GPT-6 Luna@OpenAILLM',
    'Qwen 3.6 27B@GroqLLM',
];

export interface MinimalDocxBlock {
    readonly Style: 'Heading1' | 'Heading2' | 'Normal';
    readonly Text: string;
}

function escapeXml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function buildStoreZip(entries: ReadonlyArray<readonly [string, string]>): Uint8Array {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;

    for (const [name, content] of entries) {
        const nameBuf = Buffer.from(name, 'utf8');
        const dataBuf = Buffer.from(content, 'utf8');
        const checksum = crc32(dataBuf) >>> 0;

        const local = Buffer.alloc(ZIP_LOCAL_HEADER_BYTES + nameBuf.length);
        local.writeUInt32LE(ZIP_LOCAL_HEADER_SIG, 0);
        local.writeUInt16LE(ZIP_VERSION_STORE, 4);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(dataBuf.length, 18);
        local.writeUInt32LE(dataBuf.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(local, ZIP_LOCAL_HEADER_BYTES);
        locals.push(local, dataBuf);

        const central = Buffer.alloc(ZIP_CENTRAL_HEADER_BYTES + nameBuf.length);
        central.writeUInt32LE(ZIP_CENTRAL_HEADER_SIG, 0);
        central.writeUInt16LE(ZIP_VERSION_STORE, 4);
        central.writeUInt16LE(ZIP_VERSION_STORE, 6);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(dataBuf.length, 20);
        central.writeUInt32LE(dataBuf.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(offset, 42);
        nameBuf.copy(central, ZIP_CENTRAL_HEADER_BYTES);
        centrals.push(central);

        offset += local.length + dataBuf.length;
    }

    const centralDirSize = centrals.reduce((sum, buf) => sum + buf.length, 0);
    const eocd = Buffer.alloc(ZIP_EOCD_BYTES);
    eocd.writeUInt32LE(ZIP_EOCD_SIG, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDirSize, 12);
    eocd.writeUInt32LE(offset, 16);

    return new Uint8Array(Buffer.concat([...locals, ...centrals, eocd]));
}

/**
 * Builds a minimal, deterministic, valid OOXML `.docx` buffer with `Heading1`, `Heading2`,
 * and body paragraphs for real `WordExtractor` + `ParseWordToStructuredText` integration checks.
 */
export function BuildMinimalDocxBuffer(blocks: readonly MinimalDocxBlock[]): Uint8Array {
    const paragraphs = blocks
        .map((block) => {
            const styleXml = block.Style === 'Normal' ? '' : `<w:pPr><w:pStyle w:val="${block.Style}"/></w:pPr>`;
            return `<w:p>${styleXml}<w:r><w:t>${escapeXml(block.Text)}</w:t></w:r></w:p>`;
        })
        .join('');

    const contentTypes =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '</Types>';

    const rootRels =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>';

    const docRels =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>';

    const stylesXml =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>' +
        '</w:styles>';

    const documentXml =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        `<w:body>${paragraphs}</w:body>` +
        '</w:document>';

    return buildStoreZip([
        ['[Content_Types].xml', contentTypes],
        ['_rels/.rels', rootRels],
        ['word/_rels/document.xml.rels', docRels],
        ['word/styles.xml', stylesXml],
        ['word/document.xml', documentXml],
    ]);
}

interface SearchActionFormattedHit {
    EntityName: string;
    RecordID: string;
    DocumentOutline?: DocumentOutlineHint;
}

/**
 * Runs the real `Search` action through `ActionEngineServer` (stubbing only `SearchEngine.Instance.Search`
 * to return the real persisted handbook Content Item + explicit-metadata Chunk IDs) and verifies:
 * - Without `Audience`: both hits receive `DocumentOutline` hints and the action message carries the advisory.
 * - With `IsStructuralAudience = true`: both `DocumentOutline` hints and the advisory message are suppressed.
 */
export async function VerifySearchActionOutlineHintsWithAudience(
    ctx: IntegrationCheckContext,
    handbookItemID: string,
    handbookChunkID: string,
    optOutItemID: string,
): Promise<void> {
    await ActionEngineServer.Instance.Config(false, ctx.User);
    const searchAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Search' && a.Status === 'Active');
    Assert(searchAction != null, 'the "Search" action must be seeded and Active');

    const engine = SearchEngine.Instance;
    const origConfig = engine.Config;
    const origSearch = engine.Search;
    const mockResult: SearchResult = {
        Success: true,
        TotalCount: 3,
        ElapsedMs: 1,
        SourceCounts: { Vector: 3, FullText: 0, Entity: 0, Storage: 0 },
        Providers: [],
        Results: [
            {
                ID: handbookItemID,
                EntityName: 'MJ: Content Items',
                RecordID: handbookItemID,
                SourceType: 'vector',
                ResultType: 'content-item',
                Title: 'CWRS Volunteer and Facility Handbook',
                Snippet: 'Volunteer background checks are valid for 24 months.',
                Score: 0.94,
                ScoreBreakdown: { Vector: 0.94 },
                Tags: [],
                RecordName: 'CWRS Volunteer and Facility Handbook',
                MatchedAt: new Date(),
                RawMetadata: JSON.stringify({ Entity: 'MJ: Content Items' }),
            },
            {
                ID: handbookChunkID,
                EntityName: 'MJ: Content Item Chunks',
                RecordID: handbookChunkID,
                SourceType: 'vector',
                ResultType: 'content-item',
                Title: 'Background Checks',
                Snippet: 'Background checks are valid for 24 months.',
                Score: 0.91,
                ScoreBreakdown: { Vector: 0.91 },
                Tags: [],
                RecordName: 'Background Checks',
                MatchedAt: new Date(),
                // Explicit-metadata strategy: omits ContentItemID so SearchAction must resolve parent via DB RunView.
                RawMetadata: JSON.stringify({ Entity: 'MJ: Content Item Chunks' }),
            },
            {
                ID: optOutItemID,
                EntityName: 'MJ: Content Items',
                RecordID: optOutItemID,
                SourceType: 'vector',
                ResultType: 'content-item',
                Title: 'Short Flat Note',
                Snippet: 'Flat unheaded short item.',
                Score: 0.72,
                ScoreBreakdown: { Vector: 0.72 },
                Tags: [],
                RecordName: 'Short Flat Note',
                MatchedAt: new Date(),
                RawMetadata: JSON.stringify({ Entity: 'MJ: Content Items' }),
            },
        ],
    };

    try {
        engine.Config = async () => undefined;
        engine.Search = async (_params: SearchParams) => mockResult;

        const runSearch = async (isStructuralAudience: boolean): Promise<{ Result: ActionResult; Hits: SearchActionFormattedHit[] }> => {
            const p = new RunActionParams();
            p.Action = searchAction!;
            p.ContextUser = ctx.User;
            p.Provider = ctx.Provider;
            p.Params = [{ Name: 'Query', Value: 'volunteer background check', Type: 'Input' }];
            p.Filters = [];
            p.SkipActionLog = true;
            if (isStructuralAudience) {
                p.IsStructuralAudience = true;
            }
            const res = await ActionEngineServer.Instance.RunAction(p);
            const rawResults = res.Params?.find((x) => x.Name === 'Results' && (x.Type === 'Output' || x.Type === 'Both'))?.Value;
            return { Result: res, Hits: (Array.isArray(rawResults) ? rawResults : []) as SearchActionFormattedHit[] };
        };

        // 1. Standard caller (no Audience): SearchAction attaches DocumentOutline on both long-doc hits, omits on short flat item.
        const openRun = await runSearch(false);
        AssertEqual(openRun.Result.Success, true, `SearchAction (no audience): ${openRun.Result.Message}`);
        AssertEqual(openRun.Hits.length, 3, 'SearchAction returned all 3 fixture hits');
        Assert(openRun.Hits[0].DocumentOutline != null, 'SearchAction attached DocumentOutline on Content Item hit');
        Assert(UUIDsEqual(openRun.Hits[0].DocumentOutline!.ContentItemID, handbookItemID), 'item hit hint points to handbook ContentItemID');
        AssertEqual(openRun.Hits[0].DocumentOutline!.SectionCount, 16, 'item hit hint reports 16 sections');
        AssertEqual(openRun.Hits[0].DocumentOutline!.PageCount, 11, 'item hit hint reports 11 pages');
        Assert(openRun.Hits[1].DocumentOutline != null, 'SearchAction attached DocumentOutline on explicit-metadata Chunk hit');
        Assert(UUIDsEqual(openRun.Hits[1].DocumentOutline!.ContentItemID, handbookItemID), 'chunk hit hint resolved parent ContentItemID from DB');
        AssertEqual(openRun.Hits[2].DocumentOutline, undefined, 'short flat item receives no DocumentOutline hint');
        Assert(
            (openRun.Result.Message ?? '').includes('Get Document Outline'),
            'SearchAction message carries advisory outline guidance when no Audience is set',
        );

        // 2. Audience-scoped caller (`IsStructuralAudience = true`): SearchAction withholds DocumentOutline hints and advisory.
        const audienceRun = await runSearch(true);
        AssertEqual(audienceRun.Result.Success, true, `SearchAction (structural audience): ${audienceRun.Result.Message}`);
        Assert(audienceRun.Hits.every((h) => h.DocumentOutline === undefined), 'Audience ON: SearchAction withholds DocumentOutline from every hit');
        Assert(
            !(audienceRun.Result.Message ?? '').includes('Get Document Outline'),
            'Audience ON: SearchAction withholds advisory outline guidance from Message',
        );
    } finally {
        engine.Config = origConfig;
        engine.Search = origSearch;
    }
}

export interface LiveDocumentStructureCheckInput {
    readonly Prefix: string;
    readonly ItemID: string;
    readonly OriginalSummarize: typeof ManagedPromptSectionSummarizer.prototype.Summarize | undefined;
    readonly ReinstallStub: () => void;
    readonly RunStages: (ctx: IntegrationCheckContext, stages: string[], recordIDs: string[], options?: Record<string, unknown>) => Promise<void>;
    readonly LoadLiveChunks: (ctx: IntegrationCheckContext) => Promise<MJContentItemChunkEntity[]>;
    readonly LoadOutline: (ctx: IntegrationCheckContext) => Promise<OutlineSectionOutput[]>;
}

interface CallableLiveModel {
    readonly Model: MJAIModelEntityExtended;
    readonly Vendor: MJAIModelVendorEntity;
    readonly Driver: string;
}

/** AIPromptRunner with its credential check exposed, so DS8 calls only models it can reach. */
class CredentialProbeRunner extends AIPromptRunner {
    public HasCredentialFor(prompt: MJAIPromptEntityExtended, target: CallableLiveModel): boolean {
        return this.HasCredentialsAvailable(target.Driver, prompt.ID, target.Model.ID, target.Vendor.VendorID);
    }
}

function findCallableLiveToolModel(prompt: MJAIPromptEntityExtended): CallableLiveModel | null {
    const engine = AIEngine.Instance;
    const runner = new CredentialProbeRunner();
    const modelsByID = IndexByUUID(engine.Models);

    const resolveSpec = (spec: string): CallableLiveModel | null => {
        const at = spec.lastIndexOf('@');
        const modelName = spec.slice(0, at).trim().toLowerCase();
        const driver = spec.slice(at + 1).trim();
        const model = engine.Models.find((m) => m.IsActive && m.Name.trim().toLowerCase() === modelName);
        if (!model) return null;
        const vendor = engine.ModelVendors.find(
            (mv) =>
                UUIDsEqual(mv.ModelID, model.ID) &&
                mv.Status === 'Active' &&
                engine.IsInferenceProvider(mv) &&
                mv.DriverClass === driver &&
                !!MJGlobal.Instance.ClassFactory.GetRegistration(BaseLLM, driver),
        );
        if (!vendor) return null;
        const candidate: CallableLiveModel = { Model: model, Vendor: vendor, Driver: driver };
        return runner.HasCredentialFor(prompt, candidate) ? candidate : null;
    };

    for (const spec of PREFERRED_LIVE_TOOL_TARGETS) {
        const found = resolveSpec(spec);
        if (found) return found;
    }

    // Fallback: any active hosted LLM whose driver is registered and has a credential.
    for (const mv of engine.ModelVendors) {
        if (mv.Status !== 'Active' || !engine.IsInferenceProvider(mv) || !mv.DriverClass) continue;
        if (mv.DriverClass === 'LMStudioLLM' || mv.DriverClass === 'OllamaLLM') continue;
        if (!MJGlobal.Instance.ClassFactory.GetRegistration(BaseLLM, mv.DriverClass)) continue;
        const model = modelsByID.Get(mv.ModelID);
        if (!model || !model.IsActive || model.AIModelType?.trim().toLowerCase() !== 'llm') continue;
        const candidate: CallableLiveModel = { Model: model, Vendor: mv, Driver: mv.DriverClass };
        if (runner.HasCredentialFor(prompt, candidate)) {
            return candidate;
        }
    }
    return null;
}

async function lookupSingleID(ctx: IntegrationCheckContext, entity: string, filter: string): Promise<string> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<{ ID: string }>({ EntityName: entity, ExtraFilter: filter, Fields: ['ID'], ResultType: 'simple' }, ctx.User);
    Assert(res.Success && res.Results.length > 0, `${entity} where ${filter} not found`);
    return res.Results[0].ID;
}

/**
 * Executes `DS8 (Live Model)`:
 * 1. Runs the real `Content Section Summary` prompt via `ManagedPromptSectionSummarizer` (no stub)
 *    against one headed CWRS handbook chunk (`Background Checks`, page 3) and asserts `SummaryStatus`,
 *    `LastSummarizedAt`, clean concise prose `Description`, and prompt-run telemetry.
 * 2. Runs a throwaway live Loop agent equipped with `Get Document Outline` and `Read Document Section`,
 *    given a real Q3 `DocumentOutline` advisory hint for the handbook, and verifies via `ActionExecutionLog`
 *    + final answer that the agent invokes the outline/section tools and retrieves the exact fact (`24`).
 */
export async function RunLiveDocumentStructureChecks(
    ctx: IntegrationCheckContext,
    input: LiveDocumentStructureCheckInput,
): Promise<void> {
    await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
    const summaryPrompt = AIEngine.Instance.Prompts.find((p) => p.Name === 'Content Section Summary' && p.Status === 'Active');
    Assert(summaryPrompt != null, '"Content Section Summary" prompt must be seeded and Active');

    const promptRunner = new CredentialProbeRunner();
    const modelsByID = IndexByUUID(AIEngine.Instance.Models);
    const activeVendorsByKey = new Map<string, MJAIModelVendorEntity>();
    for (const mv of AIEngine.Instance.ModelVendors) {
        if (mv.Status === 'Active' && mv.DriverClass) {
            activeVendorsByKey.set(`${mv.ModelID.toLowerCase()}|${mv.VendorID.toLowerCase()}`, mv);
        }
    }
    const summaryPromptModels = AIEngine.Instance.PromptModels.filter((pm) => UUIDsEqual(pm.PromptID, summaryPrompt!.ID));
    const hasSummaryCredential = summaryPromptModels.some((pm) => {
        if (!pm.VendorID) return false;
        const model = modelsByID.Get(pm.ModelID);
        const mv = activeVendorsByKey.get(`${pm.ModelID.toLowerCase()}|${pm.VendorID.toLowerCase()}`);
        return !!(model?.IsActive && mv?.DriverClass && promptRunner.HasCredentialFor(summaryPrompt!, { Model: model, Vendor: mv, Driver: mv.DriverClass }));
    });
    if (!hasSummaryCredential) {
        SkipCheck('No API key/credential available for Content Section Summary prompt models (e.g. AI_VENDOR_API_KEY__GeminiLLM)');
    }

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const chunks = await input.LoadLiveChunks(ctx);
    const targetChunk = chunks.find((c) => c.SegmentTitle === 'Background Checks');
    Assert(targetChunk != null, 'handbook must contain a "Background Checks" chunk');

    const savedDescription = targetChunk!.Description;
    const savedSummaryStatus = targetChunk!.SummaryStatus;
    const savedLastSummarizedAt = targetChunk!.LastSummarizedAt;
    const createdPromptRunIDs: string[] = [];
    const createdFixtureRecords: Array<{ Entity: string; ID: string }> = [];
    let agentRunID: string | undefined;

    try {
        // ─── Part 1: Live `Content Section Summary` prompt execution ─────────────────
        Assert(input.OriginalSummarize != null, 'original ManagedPromptSectionSummarizer.Summarize must be captured');
        ManagedPromptSectionSummarizer.prototype.Summarize = input.OriginalSummarize!;

        const preRunStart = new Date();
        targetChunk!.Description = null;
        targetChunk!.SummaryStatus = 'Pending';
        targetChunk!.LastSummarizedAt = null;
        Assert(await targetChunk!.Save(), `reset chunk for live summary: ${targetChunk!.LatestResult?.CompleteMessage}`);

        await input.RunStages(ctx, ['SectionSummary'], [targetChunk!.ID], { MinSectionCharacters: 0 });

        const reloaded = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
        Assert(await reloaded.InnerLoad(CompositeKey.FromID(targetChunk!.ID)), 'reload live-summarized chunk');
        AssertEqual(reloaded.SummaryStatus, 'Complete', 'live SectionSummary settled chunk to SummaryStatus = Complete');
        Assert(reloaded.LastSummarizedAt != null, 'live SectionSummary stamped LastSummarizedAt');
        const liveSummary = (reloaded.Description ?? '').trim();
        Assert(liveSummary.length >= 20, `live summary must be non-empty prose, got: "${liveSummary}"`);
        Assert(!/^#+\s|^[-*]\s/m.test(liveSummary), `live summary should be plain prose without headings/bullets, got: "${liveSummary}"`);
        const wordCount = liveSummary.split(/\s+/).length;
        Assert(wordCount <= MAX_LIVE_SUMMARY_WORDS, `live summary should stay concise (<= ${MAX_LIVE_SUMMARY_WORDS} words), got ${wordCount}`);

        const promptRunsRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: AI Prompt Runs',
                Fields: ['ID'],
                ExtraFilter: `PromptID = '${EscapeSQLString(summaryPrompt!.ID)}' AND RunAt >= '${preRunStart.toISOString()}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        if (promptRunsRes.Success && promptRunsRes.Results.length > 0) {
            for (const row of promptRunsRes.Results) {
                createdPromptRunIDs.push(row.ID);
            }
        }
        Assert(createdPromptRunIDs.length >= 1, 'live Content Section Summary recorded an MJ: AI Prompt Runs row');

        const outlineAfter = await input.LoadOutline(ctx);
        const bgSection = outlineAfter.find((s) => s.Title === 'Background Checks');
        AssertEqual(bgSection?.Summary, liveSummary, 'Get Document Outline reflects the live-generated summary');

        // ─── Part 2: Live Loop agent using Q3 advisory hint + outline/section tools ──
        const hints = await ResolveDocumentOutlineHints(
            [
                {
                    ID: input.ItemID,
                    EntityName: 'MJ: Content Items',
                    RecordID: input.ItemID,
                    SourceType: 'vector',
                    ResultType: 'content-item',
                    Title: 'CWRS Volunteer and Facility Handbook',
                    Snippet: 'CWRS handbook covering onboarding, safety, and operations.',
                    Score: 0.9,
                    ScoreBreakdown: {},
                    Tags: [],
                    RecordName: 'CWRS Volunteer and Facility Handbook',
                    MatchedAt: new Date(),
                    RawMetadata: JSON.stringify({ Entity: 'MJ: Content Items' }),
                },
            ],
            ctx.User,
            ctx.Provider,
        );
        const hint = hints.get(0);
        Assert(hint != null, 'Q3 outline hint must resolve for the live handbook');
        const advisory = FormatOutlineAdvisoryMessage(hints);

        const promptEntity = await ctx.Provider.GetEntityObject<MJAIPromptEntityExtended>('MJ: AI Prompts', ctx.User);
        promptEntity.NewRecord();
        promptEntity.Name = `${input.Prefix}-live-outline-prompt`;
        promptEntity.Description = AGENT_LIVE_FIXTURE_TAG;
        promptEntity.TypeID = await lookupSingleID(ctx, 'MJ: AI Prompt Types', `Name='Chat'`);
        promptEntity.TemplateText =
            'You are a precise document research assistant. When a search hit includes a DocumentOutline advisory hint with a ContentItemID, ' +
            'call "Get Document Outline" to locate the right section, then call "Read Document Section" to read it, and answer the user concisely with the exact fact from the text.';
        promptEntity.Status = 'Active';
        promptEntity.PromptRole = 'System';
        promptEntity.PromptPosition = 'First';
        promptEntity.OutputType = 'string';
        promptEntity.ValidationBehavior = 'Warn';
        Assert(await promptEntity.Save(), `save live test prompt: ${promptEntity.LatestResult?.CompleteMessage}`);
        if (promptEntity.TemplateID) {
            createdFixtureRecords.push({ Entity: 'MJ: Templates', ID: promptEntity.TemplateID });
            const tcRes = await rv.RunView<{ ID: string }>(
                { EntityName: 'MJ: Template Contents', ExtraFilter: `TemplateID='${EscapeSQLString(promptEntity.TemplateID)}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
                ctx.User,
            );
            for (const row of tcRes.Results ?? []) {
                createdFixtureRecords.push({ Entity: 'MJ: Template Contents', ID: row.ID });
            }
        }
        createdFixtureRecords.push({ Entity: 'MJ: AI Prompts', ID: promptEntity.ID });

        const callableModel = findCallableLiveToolModel(promptEntity);
        if (!callableModel) {
            SkipCheck('No callable LLM with credentials available for live outline tool-use check');
        }

        const promptModel = await ctx.Provider.GetEntityObject<MJAIPromptModelEntity>('MJ: AI Prompt Models', ctx.User);
        promptModel.NewRecord();
        promptModel.PromptID = promptEntity.ID;
        promptModel.ModelID = callableModel!.Model.ID;
        promptModel.VendorID = callableModel!.Vendor.VendorID;
        promptModel.Priority = 1;
        promptModel.Status = 'Active';
        Assert(await promptModel.Save(), `save live prompt model link: ${promptModel.LatestResult?.CompleteMessage}`);
        createdFixtureRecords.push({ Entity: 'MJ: AI Prompt Models', ID: promptModel.ID });

        const outlineAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Get Document Outline' && a.Status === 'Active');
        const readAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Read Document Section' && a.Status === 'Active');
        Assert(outlineAction != null && readAction != null, 'Get Document Outline and Read Document Section must be Active');

        const agentEntity = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
        agentEntity.NewRecord();
        agentEntity.Name = `${input.Prefix}-live-outline-agent`;
        agentEntity.Description = `Tests Q3 outline hint + Get Document Outline / Read Document Section. ${AGENT_LIVE_FIXTURE_TAG}`;
        agentEntity.TypeID = await lookupSingleID(ctx, 'MJ: AI Agent Types', `Name='Loop'`);
        agentEntity.Status = 'Active';
        agentEntity.ExposeAsAction = false;
        agentEntity.ModelSelectionMode = 'Agent';
        agentEntity.ArtifactCreationMode = 'Never';
        agentEntity.InjectNotes = false;
        agentEntity.InjectExamples = false;
        agentEntity.MaxIterationsPerRun = LIVE_AGENT_MAX_ITERATIONS;
        Assert(await agentEntity.Save(), `save live test agent: ${agentEntity.LatestResult?.CompleteMessage}`);
        createdFixtureRecords.push({ Entity: 'MJ: AI Agents', ID: agentEntity.ID });

        const agentPrompt = await ctx.Provider.GetEntityObject<MJAIAgentPromptEntity>('MJ: AI Agent Prompts', ctx.User);
        agentPrompt.NewRecord();
        agentPrompt.AgentID = agentEntity.ID;
        agentPrompt.PromptID = promptEntity.ID;
        agentPrompt.ExecutionOrder = 0;
        agentPrompt.Status = 'Active';
        Assert(await agentPrompt.Save(), `save live agent prompt link: ${agentPrompt.LatestResult?.CompleteMessage}`);
        createdFixtureRecords.push({ Entity: 'MJ: AI Agent Prompts', ID: agentPrompt.ID });

        for (const act of [outlineAction!, readAction!] as MJActionEntity[]) {
            const link = await ctx.Provider.GetEntityObject<MJAIAgentActionEntity>('MJ: AI Agent Actions', ctx.User);
            link.NewRecord();
            link.AgentID = agentEntity.ID;
            link.ActionID = act.ID;
            link.Status = 'Active';
            Assert(await link.Save(), `save live agent action link (${act.Name}): ${link.LatestResult?.CompleteMessage}`);
            createdFixtureRecords.push({ Entity: 'MJ: AI Agent Actions', ID: link.ID });
        }

        await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
        const loadedAgent = AIEngine.Instance.Agents.find((a) => UUIDsEqual(a.ID, agentEntity.ID)) as MJAIAgentEntityExtended | undefined;
        Assert(loadedAgent != null, 'loaded throwaway live agent from AIEngine');

        const userMessage =
            `A search returned a hit in "CWRS Volunteer and Facility Handbook" (ContentItemID: ${input.ItemID}).\n` +
            `DocumentOutline hint: ${hint!.Hint}${advisory}\n\n` +
            `Question: How many months is a CWRS volunteer background check valid for? Use your document tools to check the exact section before answering.`;

        const client = MakeAIClient(ctx.Provider, ctx.User);
        const agentResult = await RunAgentOverWire(client, loadedAgent!, UserTurn(userMessage));
        agentRunID = await ResolveRunId(agentResult, ctx.User, `AgentID='${EscapeSQLString(agentEntity.ID)}'`, ctx.Provider);
        Assert(agentResult.success, `live outline agent failed: ${agentResult.agentRun?.ErrorMessage ?? 'unknown error'}`);
        Assert(agentRunID != null, 'live outline agent recorded an AIAgentRun');

        const stepsRes = await rv.RunView<{ StepType: string; StepName: string; TargetLogID: string | null }>(
            {
                EntityName: 'MJ: AI Agent Run Steps',
                Fields: ['StepType', 'StepName', 'TargetLogID'],
                ExtraFilter: `AgentRunID = '${EscapeSQLString(agentRunID!)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(stepsRes.Success, `load agent run steps: ${stepsRes.ErrorMessage}`);
        const actionSteps = (stepsRes.Results ?? []).filter((s) => s.StepType === 'Actions');
        const calledNames = actionSteps.map((s) => s.StepName);
        Assert(
            calledNames.some((n) => n.includes('Get Document Outline') || n.includes('Read Document Section')),
            `expected live agent to call Get Document Outline or Read Document Section, got actions: [${calledNames.join(', ')}]`,
        );

        const finalText = String(agentResult.agentRun?.FinalPayload ?? agentResult.agentRun?.Message ?? '');
        Assert(
            finalText.includes('24'),
            `expected live agent answer to include "24" from Background Checks section, got: "${finalText.slice(0, 300)}"`,
        );
        console.log(
            `      → DS8 (Live Model): live summary (${wordCount}w) written & surfaced in outline; live agent (${callableModel!.Model.Name}) invoked [${calledNames.join(' → ')}] and answered with 24 months`,
        );
    } finally {
        input.ReinstallStub();
        // Restore deterministic chunk fields so teardown / subsequent reads remain clean.
        try {
            const restoreChunk = await ctx.Provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', ctx.User);
            if (await restoreChunk.InnerLoad(CompositeKey.FromID(targetChunk!.ID))) {
                restoreChunk.Description = savedDescription;
                restoreChunk.SummaryStatus = savedSummaryStatus;
                restoreChunk.LastSummarizedAt = savedLastSummarizedAt;
                await restoreChunk.Save().catch(() => undefined);
            }
        } catch {
            // Teardown removes the entire item and chunks anyway.
        }
        if (agentRunID) {
            const stepLogRes = await rv
                .RunView<{ TargetLogID: string | null }>(
                    {
                        EntityName: 'MJ: AI Agent Run Steps',
                        Fields: ['TargetLogID'],
                        ExtraFilter: `AgentRunID = '${EscapeSQLString(agentRunID)}' AND StepType = 'Actions' AND TargetLogID IS NOT NULL`,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    ctx.User,
                )
                .catch(() => ({ Success: false, Results: [] as Array<{ TargetLogID: string | null }> }));
            for (const row of stepLogRes.Results ?? []) {
                if (row.TargetLogID) {
                    await DeleteById('MJ: Action Execution Logs', row.TargetLogID, ctx.Provider, ctx.User).catch(() => undefined);
                }
            }
            await PurgeAgentRun(agentRunID, ctx.Provider, ctx.User).catch(() => undefined);
        }
        for (const promptRunID of createdPromptRunIDs) {
            await DeleteById('MJ: AI Prompt Runs', promptRunID, ctx.Provider, ctx.User).catch(() => undefined);
        }
        for (const rec of [...createdFixtureRecords].reverse()) {
            const entity = await ctx.Provider.GetEntityObject<BaseEntity>(rec.Entity, ctx.User).catch(() => undefined);
            if (entity && (await entity.InnerLoad(CompositeKey.FromID(rec.ID)).catch(() => false))) {
                await entity.Delete().catch(() => undefined);
            }
        }
    }
}
