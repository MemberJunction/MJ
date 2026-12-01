/**
 * record-sg5-graph-extraction.ts — records the model responses SG5 (IT162) replays (finding 89).
 *
 * SG5 proves the `GraphStage` code around the model with a labelled replay of real model output
 * (D59). This rig produces that output through the product path and nothing else:
 *
 *   GraphStage.Run  →  ManagedPromptConceptSynthesizer.ExtractSection  →  AIPromptRunner.ExecutePrompt
 *
 * with SG5's exact inputs (the same in-memory store, chunks, tags, existing concept, grounding target,
 * working record and overlay settings as `checkSg5ContentPipelineGraphStage` in
 * `src/checks/semantic-graph.checks.ts`), plus the AI configuration that picks the model tier. The only
 * addition is observation: a `ManagedPromptConceptSynthesizer` subclass returns an `AIPromptRunner`
 * subclass that keeps each run's raw response text. The response is written to the fixture unedited.
 *
 * The rig refuses to write a fixture when:
 * - the prompt template in the database differs from the repo's template file (push the metadata first);
 * - the prompt the runner sent differs from the template rendered with the extractor's params;
 * - the model that ran is not one of the two configured tiers: Gemini 4 Hydrogen at low effort, or
 *   Gemini 4 Neon at high effort;
 * - a section's call failed or returned no raw text.
 *
 * The fixture stores, per section, the raw response, the prompt run ID, the SHA-256 of the rendered
 * prompt, token usage and cost; and once, the model, effort level, AI configuration, recording time and
 * the SHA-256 of the template that was rendered.
 *
 * USAGE (from the repo root, against the SQL Server database in .env, with the vendor key configured):
 *   npx tsx packages/TestingFramework/integration-test-suite/rigs/record-sg5-graph-extraction.ts --configuration "Canon Extraction Draft"
 *   ... --configuration "Canon Extraction Strong" --out <path>   # the high tier, written elsewhere
 *
 * The AI configurations named here ("Canon Extraction Draft", "Canon Extraction Strong") are the model tiers
 * of D57. They ship as metadata in slice 1b.2 (`metadata/ai-configurations/`); until that slice is on the
 * branch they exist only in a database where they were created by hand, and the rig cannot run elsewhere.
 *
 * SG5 checks the fixture before replaying it (finding 112, `src/checks/sg5-replay-fixture.ts`): the template
 * file must hash to `templateSha256` and the prompt rendered today must hash to each section's
 * `renderedPromptSha256`. Any change to the template or to the extractor's prompt data means re-recording.
 *
 * Exit code: 0 = fixture written, 1 = refused (reason printed), 2 = bootstrap error.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { AIPromptParams, AIPromptRunResult } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIPromptRunEntity } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import {
    BasePipelineStage,
    type ClassifiedTag,
    type ContentChunkSeedInput,
    type ExistingGraphConceptSeed,
    type ExtractSectionConceptsRequest,
    type ExtractSectionConceptsResult,
    type SchemaGroundingTarget,
    type StageContext,
    type SynthesizedGraphConcept,
    type SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import {
    GRAPH_STAGE,
    GraphStage,
    type IGraphOverlayStore,
    ManagedPromptConceptSynthesizer,
    TAG_STAGE,
} from '@memberjunction/content-pipeline';
import { BootstrapAI } from './lib/ai-bootstrap';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../..');
const TEMPLATE_PATH = resolve(REPO_ROOT, 'metadata/prompts/templates/knowledge-hub/graph-concept-extraction.template.md');
const DEFAULT_OUT = resolve(HERE, '../src/checks/fixtures/sg5-gemini4-hydrogen-replay.json');
const PROMPT_NAME = 'Graph Concept Extraction';

/** The two model tiers a recording may come from (D57/D59): model name → the only effort label allowed with it. */
const ALLOWED_TIERS: ReadonlyMap<string, string> = new Map([
    ['Gemini 4 Hydrogen', 'low'],
    ['Gemini 4 Neon', 'high'],
]);

/** How long to wait for a prompt run's fire-and-forget save to land before reading it back. */
const PROMPT_RUN_SETTLE_MS = 1500; // the save queue normally lands well inside this
const PROMPT_RUN_READ_ATTEMPTS = 10; // ~15s in total before giving up

class RecorderRefusal extends Error {}

/** MJ effort levels are 1–100; the tiers are named low / medium / high. */
function effortLabel(level: number | null): string {
    if (level == null) return 'provider default';
    if (level <= 33) return 'low';
    if (level <= 66) return 'medium';
    return 'high';
}

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

function readArg(name: string): string | undefined {
    const at = process.argv.indexOf(`--${name}`);
    return at >= 0 ? process.argv[at + 1] : undefined;
}

// ─── SG5's in-memory store (same behaviour as IntegrationTestGraphOverlayStore in semantic-graph.checks.ts) ──

class Sg5OverlayStore implements IGraphOverlayStore {
    public ExistingConcepts: ExistingGraphConceptSeed[] = [];
    public GroundingTargets: SchemaGroundingTarget[] = [];
    public Chunks: ContentChunkSeedInput[] = [];
    public PersistedConcepts: Array<{ ID: string; Status: string; Concept: SynthesizedGraphConcept }> = [];
    public PersistedEdges: Array<{ ConceptID: string; Status: string; Edge: SynthesizedGraphEdge }> = [];

    public async LoadExistingConcepts(): Promise<ExistingGraphConceptSeed[]> {
        return this.ExistingConcepts;
    }

    /** The in-memory fixture has no readers, so every concept is readable (as in SG5's store). */
    public async FilterConceptsReadableByItemReaders(
        _graphID: string,
        _isCanonGraph: boolean,
        _contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
    ): Promise<ExistingGraphConceptSeed[]> {
        return [...concepts];
    }

    public async LoadGroundingTargets(): Promise<SchemaGroundingTarget[]> {
        return this.GroundingTargets;
    }

    public async LoadItemChunks(): Promise<ContentChunkSeedInput[]> {
        return this.Chunks;
    }

    public async LoadRejectedConceptIDs(_graphID: string, conceptIDs: readonly string[]): Promise<UUIDSet> {
        const wanted = new UUIDSet(conceptIDs);
        return new UUIDSet(this.ExistingConcepts.filter((c) => c.Status === 'Rejected' && wanted.Has(c.ConceptID)).map((c) => c.ConceptID));
    }

    public async LookupRejectedConceptsByNameOrSynonym(_graphID: string, names: readonly string[]): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean));
        return this.ExistingConcepts.filter(
            (c) => c.Status === 'Rejected' && (wanted.has(c.Name.trim().toLowerCase()) || (c.Synonyms ?? []).some((s) => wanted.has(s.trim().toLowerCase()))),
        );
    }

    public async UpsertConcept(
        _graphID: string,
        concept: SynthesizedGraphConcept,
        status: 'Proposed' | 'Approved',
    ): Promise<string> {
        const id = concept.ExistingConceptID ?? `concept-${this.PersistedConcepts.length + 1}`;
        this.PersistedConcepts.push({ ID: id, Status: status, Concept: concept });
        return id;
    }

    public async UpsertEdges(
        _graphID: string,
        conceptID: string,
        edges: readonly SynthesizedGraphEdge[],
        status: 'Proposed' | 'Approved',
    ): Promise<number> {
        for (const e of edges) {
            this.PersistedEdges.push({ ConceptID: conceptID, Status: status, Edge: e });
        }
        return edges.length;
    }
}

/** SG5's inputs, verbatim from `checkSg5ContentPipelineGraphStage`. */
function buildSg5Inputs(provider: IMetadataProvider): { Store: Sg5OverlayStore; Record: WorkingRecord } {
    const contentSourcesMeta = provider.Entities.find((e) => e.Name === 'MJ: Content Sources');
    if (!contentSourcesMeta) {
        throw new RecorderRefusal('MJ: Content Sources must exist in Provider.Entities');
    }
    const store = new Sg5OverlayStore();
    store.ExistingConcepts = [
        {
            ConceptID: 'CONCEPT-PARENT-MEMBERSHIP-GOV',
            Name: 'Membership Governance',
            ConceptType: 'Domain',
            Status: 'Approved',
            AuthorityTier: 'Bylaws',
        },
    ];
    store.GroundingTargets = [
        {
            EntityName: 'MJ: Entities',
            RecordID: NormalizeUUID(contentSourcesMeta.ID), // as SG5: the same prompt on every platform
            Name: 'Content Source Retention Policy',
            Description: contentSourcesMeta.Description,
            SynonymsOrKeywords: ['Dues Grace Period Policy'],
        },
    ];
    store.Chunks = [
        {
            ChunkID: 'CHK-BYLAWS-101',
            ContentItemID: 'ITEM-MANUAL-101',
            ContentSourceID: 'SRC-BYLAWS',
            ContentItemTitle: 'Association Bylaws',
            HeadingPath: 'Membership Governance > Section 4.2 Dues Grace Period Policy',
            Text: 'Per Association Bylaws, the Dues Grace Period Policy grants 60 days past due date before suspension.',
            Tags: ['Dues Grace Period Policy'],
            AuthorityTier: 'Bylaws',
        },
        {
            ChunkID: 'CHK-SOP-202',
            ContentItemID: 'ITEM-MANUAL-101',
            ContentSourceID: 'SRC-DEPT-SOP',
            ContentItemTitle: 'Staff Billing Handbook',
            HeadingPath: 'Membership Governance > Section 2.1 Dues Grace Period Policy',
            Text: 'In daily practice, the Dues Grace Period Policy grants 90 days past due date before suspension.',
            Tags: ['Dues Grace Period Policy'],
            AuthorityTier: 'DepartmentPractice',
        },
    ];

    const record = new WorkingRecord(
        new WorkingRecordIdentity('Content Item', 'https://canon.test/bylaws.pdf', 'ITEM-MANUAL-101'),
    );
    record.Propose('Title', 'Association Bylaws & Billing Handbook', 0.95, 'Extract');
    const tags: ClassifiedTag[] = [{ Name: 'Dues Grace Period Policy', Score: 0.96 }];
    record.SetExtension(TAG_STAGE, 'tags', tags);
    return { Store: store, Record: record };
}

// ─── Observation: keep each run's params and raw response, change nothing ────────────────────────────────

interface ObservedRun {
    readonly Params: AIPromptParams;
    readonly Result: AIPromptRunResult;
}

class ObservingPromptRunner extends AIPromptRunner {
    constructor(private readonly observed: ObservedRun[]) {
        super();
    }

    public override async ExecutePrompt<T>(params: AIPromptParams): Promise<AIPromptRunResult<T>> {
        const result = await super.ExecutePrompt<T>(params);
        this.observed.push({ Params: params, Result: result });
        return result;
    }
}

class RecordingConceptSynthesizer extends ManagedPromptConceptSynthesizer {
    public readonly Observed: ObservedRun[] = [];
    public readonly Sections: string[] = [];

    protected override CreatePromptRunner(): AIPromptRunner {
        return new ObservingPromptRunner(this.Observed);
    }

    public override async ExtractSection(request: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> {
        this.Sections.push(request.Section.SectionID);
        return super.ExtractSection(request);
    }
}

// ─── Reading back what ran ─────────────────────────────────────────────────────────────────────────────

async function loadPromptRun(id: string, user: UserInfo, provider: IMetadataProvider): Promise<MJAIPromptRunEntity> {
    for (let attempt = 0; attempt < PROMPT_RUN_READ_ATTEMPTS; attempt++) {
        await new Promise((r) => setTimeout(r, PROMPT_RUN_SETTLE_MS));
        const run = await provider.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', user);
        if ((await run.Load(id)) && run.Status !== 'Running' && run.Status !== 'Pending') {
            return run;
        }
    }
    throw new RecorderRefusal(`Prompt run ${id} did not reach a terminal status`);
}

/** The system prompt the runner sent, from the run's stored messages, when it stored one. */
function sentSystemPrompt(run: MJAIPromptRunEntity): string | null {
    if (!run.Messages) return null;
    const stored = JSON.parse(run.Messages) as { messages?: Array<{ role?: string; content?: string | object }> };
    const system = (stored.messages ?? []).find((m) => m.role === 'system' && typeof m.content === 'string');
    return system && typeof system.content === 'string' ? system.content : null;
}

/**
 * The prompt's template as the database holds it — what `AIPromptRunner` renders — after checking it is the
 * repo's template file. Called before any model call, so a stale database spends nothing.
 */
async function databaseTemplate(templateID: string | null, user: UserInfo): Promise<{ Template: MJTemplateEntityExtended; Content: MJTemplateContentEntity }> {
    if (!templateID) {
        throw new RecorderRefusal(`Prompt '${PROMPT_NAME}' has no template`);
    }
    const engine = TemplateEngineServer.Instance;
    await engine.Config(true, user);
    const template = engine.Templates.find((t) => UUIDsEqual(t.ID, templateID));
    const content = template?.GetHighestPriorityContent();
    if (!template || !content?.TemplateText) {
        throw new RecorderRefusal(`Template ${templateID} of prompt '${PROMPT_NAME}' has no content`);
    }
    const repoTemplate = readFileSync(TEMPLATE_PATH, 'utf8');
    if (content.TemplateText.trim() !== repoTemplate.trim()) {
        throw new RecorderRefusal(
            `The database template for '${PROMPT_NAME}' differs from ${relative(REPO_ROOT, TEMPLATE_PATH)}. Push the prompt metadata first.`,
        );
    }
    return { Template: template, Content: content };
}

async function renderedTemplate(params: AIPromptParams, user: UserInfo): Promise<{ Text: string; TemplateSha256: string }> {
    const { Template: template, Content: content } = await databaseTemplate(params.prompt?.TemplateID ?? null, user);
    const rendered = await TemplateEngineServer.Instance.RenderTemplate(template, content, params.data, true, true, AIPromptRunner.RenderOptions(params));
    if (!rendered.Success || rendered.Output == null) {
        throw new RecorderRefusal(`Rendering the template failed: ${rendered.Message}`);
    }
    return { Text: rendered.Output, TemplateSha256: sha256(content.TemplateText ?? '') };
}

// ─── Main ──────────────────────────────────────────────────────────────────────────────────────────────

async function main(): Promise<number> {
    const configurationName = readArg('configuration');
    const outPath = resolve(readArg('out') ?? DEFAULT_OUT);
    if (!configurationName) {
        console.error('Usage: record-sg5-graph-extraction.ts --configuration "<MJ: AI Configurations name>" [--out <path>]');
        return 1;
    }

    let ctx: Awaited<ReturnType<typeof BootstrapAI>>;
    try {
        ctx = await BootstrapAI();
    } catch (error) {
        console.error(`Bootstrap failed: ${error instanceof Error ? error.message : String(error)}`);
        return 2;
    }
    const { user, provider } = ctx;

    try {
        const ai = AIEngine.Instance;
        const configuration = ai.Configurations.find((c) => c.Name === configurationName && c.Status === 'Active');
        if (!configuration) {
            throw new RecorderRefusal(`No active AI configuration named '${configurationName}'`);
        }

        await ai.Config(true, user);
        const prompt = ai.Prompts.find((p) => p.Name === PROMPT_NAME);
        if (!prompt) {
            throw new RecorderRefusal(`No AI prompt named '${PROMPT_NAME}'`);
        }
        await databaseTemplate(prompt.TemplateID, user);

        const stage = BasePipelineStage.Resolve(GRAPH_STAGE);
        if (!(stage instanceof GraphStage)) {
            throw new RecorderRefusal('BasePipelineStage.Resolve("Graph") did not return GraphStage');
        }
        const { Store: store, Record: record } = buildSg5Inputs(provider);
        const extractor = new RecordingConceptSynthesizer();
        const stageCtx: StageContext = {
            ContextUser: user,
            Provider: provider,
            Configuration: {
                GraphOverlay: {
                    Enabled: true,
                    GraphID: 'GRAPH-CANON-IT162',
                    TargetGraphType: 'Canon',
                    IsCanon: true,
                    AuthorityTier: 'Bylaws',
                    GroundingMode: 'full-canon',
                    // The tier: the only setting added to SG5's. It picks the model; it is not prompt data.
                    AIConfigurationID: configuration.ID,
                },
                GraphOverlayStore: store,
                AllowLegacyInMemoryWithoutVectors: true,
                ModelExtractor: extractor,
            },
            IsTest: false,
            Signal: new AbortController().signal,
            ReportProgress: () => {},
            Log: {
                Info: (m: string) => console.log(`[GraphStage] ${m}`),
                Warning: (m: string) => console.warn(`[GraphStage] ${m}`),
                Error: (m: string) => console.error(`[GraphStage] ${m}`),
            },
            ResolveAccess: async () => null,
        };

        const outcome = await stage.Run(record, stageCtx);
        console.log(`GraphStage outcome: ${outcome.Status}${outcome.Message ? ` (${outcome.Message})` : ''}`);
        if (extractor.Observed.length !== extractor.Sections.length || extractor.Observed.length === 0) {
            throw new RecorderRefusal(`Expected one prompt run per section; got ${extractor.Observed.length} runs for ${extractor.Sections.length} sections`);
        }

        const modelsByID = new Map(ai.Models.map((m) => [NormalizeUUID(m.ID), m]));
        const vendorsByID = new Map(ai.Vendors.map((v) => [NormalizeUUID(v.ID), v]));
        const tierPromptModels = ai.PromptModels.filter(
            (pm) => UUIDsEqual(pm.PromptID, prompt.ID) && pm.ConfigurationID != null && UUIDsEqual(pm.ConfigurationID, configuration.ID),
        );
        const sections: Record<string, object> = {};
        let totalCost: number | null = 0;
        let model: { Name: string; Effort: number | null; Vendor: string } | null = null;
        let templateSha256 = '';
        for (let i = 0; i < extractor.Observed.length; i++) {
            const sectionID = extractor.Sections[i];
            const { Params: params, Result: result } = extractor.Observed[i];
            const runID = result.promptRun?.ID;
            if (!result.success || !runID) {
                throw new RecorderRefusal(`Section ${sectionID}: the prompt failed: ${result.errorMessage ?? 'no prompt run'}`);
            }
            if (typeof result.rawResult !== 'string' || result.rawResult.trim().length === 0) {
                throw new RecorderRefusal(`Section ${sectionID}: the run returned no raw response text`);
            }
            const run = await loadPromptRun(runID, user, provider);

            const rendered = await renderedTemplate(params, user);
            templateSha256 = rendered.TemplateSha256;
            const sent = sentSystemPrompt(run);
            if (sent != null && sent !== rendered.Text) {
                throw new RecorderRefusal(`Section ${sectionID}: the prompt the runner sent differs from the rendered template`);
            }

            const modelRow = modelsByID.get(NormalizeUUID(run.ModelID));
            const vendorRow = vendorsByID.get(NormalizeUUID(run.VendorID));
            const runModelKey = NormalizeUUID(run.ModelID);
            const runVendorKey = NormalizeUUID(run.VendorID);
            const promptModel = tierPromptModels.find(
                (pm) => NormalizeUUID(pm.ModelID) === runModelKey && (pm.VendorID == null || NormalizeUUID(pm.VendorID) === runVendorKey),
            );
            const effort = run.EffortLevel ?? promptModel?.EffortLevel ?? null;
            const thisModel = { Name: modelRow?.Name ?? run.ModelID, Effort: effort, Vendor: vendorRow?.Name ?? run.VendorID };
            if (ALLOWED_TIERS.get(thisModel.Name) !== effortLabel(effort)) {
                throw new RecorderRefusal(
                    `Section ${sectionID} ran on ${thisModel.Name} at ${effortLabel(effort)} effort; only Gemini 4 Hydrogen (low) or Gemini 4 Neon (high) may be recorded`,
                );
            }
            if (model && (model.Name !== thisModel.Name || model.Effort !== thisModel.Effort)) {
                throw new RecorderRefusal('The sections ran on different models or effort levels');
            }
            model = thisModel;

            const cost = typeof run.TotalCost === 'number' ? run.TotalCost : typeof run.Cost === 'number' ? run.Cost : null;
            totalCost = totalCost == null || cost == null ? null : totalCost + cost;
            sections[sectionID] = {
                rawText: result.rawResult,
                promptRunID: runID,
                renderedPromptSha256: sha256(rendered.Text),
                renderedPromptSource: sent != null ? 'prompt run messages (matched the template render)' : 'template render',
                usage: { promptTokens: run.TokensPrompt, completionTokens: run.TokensCompletion },
                costUSD: cost,
            };
        }
        if (!model) {
            throw new RecorderRefusal('No section was recorded');
        }

        const fixture = {
            model: model.Name,
            vendor: model.Vendor,
            effortLevel: effortLabel(model.Effort),
            effortLevelValue: model.Effort,
            aiConfiguration: configuration.Name,
            recordedAt: new Date().toISOString(),
            promptName: PROMPT_NAME,
            templatePath: relative(REPO_ROOT, TEMPLATE_PATH),
            templateSha256,
            recorder: relative(REPO_ROOT, fileURLToPath(import.meta.url)),
            inputs: 'SG5 (IT162) checkSg5ContentPipelineGraphStage inputs, run through GraphStage → ManagedPromptConceptSynthesizer → AIPromptRunner',
            totalCostUSD: totalCost,
            sections,
        };
        writeFileSync(outPath, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');
        console.log(`Wrote ${relative(REPO_ROOT, outPath)}: ${model.Name} (${fixture.effortLevel}), ${Object.keys(sections).length} sections, cost ${totalCost ?? 'unknown'} USD`);
        return 0;
    } catch (error) {
        console.error(error instanceof RecorderRefusal ? `REFUSED: ${error.message}` : error);
        return 1;
    } finally {
        await ctx.pool.close();
    }
}

main().then(
    (code) => process.exit(code),
    (error: Error) => {
        console.error(error);
        process.exit(2);
    },
);
