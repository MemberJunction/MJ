/**
 * @fileoverview Committed Canon Wave 1b Baseline & D49 Cross-Vendor Judge Runner (Finding 129).
 *
 * Executes live-model extraction over `REAL_DOCS_GOLD_CORPUS` through the real 3-stage
 * ContentPipeline (`SegmentStage` -> `TagStage` -> `GraphStage`) via `RunRealPipelineExtraction`
 * and persists:
 *   - `wave1b-model-baseline-strong.json` (converted `PredictedDocuments` + separate `RawModelOutputs`)
 *   - `wave1b-model-baseline-draft.json` (Run #1 converted `PredictedDocuments` + separate `RawModelOutputs`)
 *   - `wave1b-draft-tier-variance.json` (5 DRAFT runs with metrics, spread, AND per-run predictions + raw outputs)
 *   - `wave1b-judged-precision.json` (D49 cross-vendor judge run directly on the exact converted STRONG predictions)
 *
 * Usage:
 *   npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-baselines.ts [options]
 *
 * Options:
 *   --tier=STRONG|DRAFT|ALL   Which extraction tiers to run (default: ALL)
 *   --judge-only              Skip extraction; re-judge the committed wave1b-model-baseline-strong.json
 *   --skip-judge              Skip D49 judging after extraction
 *   --cache-dir=<path>        Directory for per-document resumable cache (default: <repoRoot>/.canon-eval-cache)
 *   --max-cost-per-doc=<USD>  Optional per-document cost cap override passed to the eval rig (stage default: $5.00 USD)
 *   --max-concepts-per-doc=N  Max concepts per doc sampled by D49 judge (default: 5)
 *   --max-edges-per-doc=N     Max semantic edges per doc sampled by D49 judge (default: 5)
 *   --sample-seed=<seed>      Explicit deterministic PRNG seed for D49 judge sampling
 *   --raise-audit-request     Raise a D69 MJ: AI Agent Requests blind human spot-audit row for the judged sample
 *   --audit-for-user-id=<id>  Optional user UUID to assign the raised D69 audit request to (defaults to current user)
 *   --audit-request-id=<id>   Read a D69 MJ: AI Agent Requests row and report person verdicts + judge agreement
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJAIPromptRunEntity, MJTemplateContentEntity } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { DEFAULT_GRAPH_OVERLAY_MAX_COST_USD } from '@memberjunction/content-pipeline-base';
import {
    AssertNoEphemeralConceptIDsInDocuments,
    BuildDraftTierVarianceReport,
    BuildModelTierBaselineSnapshot,
    EvaluateExtractionPrecisionWithJudge,
    EvaluateJudgedPrecisionAuditResponse,
    REAL_DOCS_GOLD_CORPUS,
    RaiseJudgedPrecisionAuditRequest,
    ReadJudgedPrecisionAuditReport,
    ResolveExtractionJudgeConfig,
    ResolveExtractionTierConfig,
    RunRealPipelineExtraction,
    VerifyDraftTierVarianceReport,
    VerifyJudgedPrecisionSnapshot,
    VerifyModelTierBaselineSnapshot,
    type CandidateDocumentExtraction,
    type CandidateExtractionSet,
    type ExtractionModelTier,
    type JudgedPrecisionSnapshot,
    type ModelTierBaselineSnapshot,
    type RawDocumentExtractionOutput,
    type RealPipelineGoldDocument,
    type ResolvedExtractionTierConfig,
} from '@memberjunction/content-pipeline';
import { BootstrapAI } from './lib/ai-bootstrap';

type TierSelection = 'STRONG' | 'DRAFT' | 'ALL';

interface RunnerCliOptions {
    readonly Tier: TierSelection;
    readonly JudgeOnly: boolean;
    readonly SkipJudge: boolean;
    readonly CacheDir: string;
    readonly MaxCostPerDocUSD: number | undefined;
    readonly MaxConceptsPerDoc: number;
    readonly MaxEdgesPerDoc: number;
    readonly SampleSeed: string | undefined;
    readonly RaiseAuditRequest: boolean;
    readonly AuditForUserID: string | undefined;
    readonly AuditRequestID: string | undefined;
}

/** Composite cache-key metadata preventing stale cache reuse across config, resolved model, active bindings, effort, cost cap, or active DB template changes (Findings 145, 157, 222). */
interface TierCacheKey {
    readonly ConfigurationID: string;
    readonly ConfigurationName: string;
    readonly ResolvedModelID: string;
    readonly ActiveBindingsSha256: string;
    readonly EffortLevel: number | null;
    readonly ActiveDbTemplateSha256: string;
    readonly MaxCostPerDocUSD: number;
    readonly ActualRuntimeModelIDs?: readonly string[];
}

/** Per-attempt execution record so dropped retry attempts and their spend are never hidden (Finding 221). */
interface DocExtractionAttemptRecord {
    readonly Attempt: number;
    readonly Status: string;
    readonly CostUSD: number | null;
    readonly CostUnknown?: boolean;
    readonly Message: string | null;
}

interface CachedDocExtraction {
    readonly CacheKey?: TierCacheKey;
    readonly CompletedAtIso?: string;
    readonly MaxCostPerDocUSD?: number;
    readonly Attempts?: readonly DocExtractionAttemptRecord[];
    readonly TotalAttemptSpendUSD?: number;
    readonly AttemptCostUnknown?: boolean;
    readonly Document: CandidateDocumentExtraction;
    readonly RawOutput: RawDocumentExtractionOutput;
}

/** Fatal evaluation-rig stop raised when a document hits its per-document cost cap (never retried; Finding 221). */
class CostCapStopError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'CostCapStopError';
    }
}

const DRAFT_RUN_COUNT = 5; // D59 mandates at least five draft-tier runs to measure variance and spread
const DOC_CONCURRENCY = 10; // Parallelism across the 10 independent gold-set guides
const MAX_DOC_ATTEMPTS = 3; // Retry budget for transient LLM/provider errors per document
const RETRY_BASE_BACKOFF_MS = 5_000; // Linear backoff multiplier (5s, 10s) between transient retries
const DEFAULT_MAX_CONCEPTS_PER_DOC = 5; // 5 concepts * 10 docs = 50 sampled concepts for D49 judge
const DEFAULT_MAX_EDGES_PER_DOC = 5; // 5 semantic edges * 10 docs = 50 sampled edges for D49 judge
const MAX_REPO_SEARCH_DEPTH = 10; // Directory-walk cap when locating repository root
const CACHE_KEY_HASH_PREFIX_LENGTH = 12; // 48-bit hex prefix keeps cache directory names readable while avoiding collisions
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function locateRepoRoot(): string {
    let dir = process.cwd();
    const sentinel = join('packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set', 'RealDocsGoldCorpus.ts');
    for (let i = 0; i < MAX_REPO_SEARCH_DEPTH; i++) {
        if (tryReadFileUtf8(join(dir, sentinel)) !== null) {
            return dir;
        }
        dir = resolve(dir, '..');
    }
    throw new Error(`Could not locate MJ repository root from ${process.cwd()}`);
}

function parsePositiveIntArg(raw: string, flagName: string): number {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`Invalid integer value '${raw}' for ${flagName}`);
    }
    return parsed;
}

function parseCliArgs(argv: readonly string[], repoRoot: string): RunnerCliOptions {
    let tier: TierSelection = 'ALL';
    let judgeOnly = false;
    let skipJudge = false;
    let cacheDir = join(repoRoot, '.canon-eval-cache');
    let maxCostPerDocUSD: number | undefined;
    let maxConceptsPerDoc = DEFAULT_MAX_CONCEPTS_PER_DOC;
    let maxEdgesPerDoc = DEFAULT_MAX_EDGES_PER_DOC;
    let sampleSeed: string | undefined;
    let raiseAuditRequest = false;
    let auditForUserID: string | undefined;
    let auditRequestID: string | undefined;

    for (const arg of argv) {
        if (arg === '--judge-only') {
            judgeOnly = true;
        } else if (arg === '--skip-judge') {
            skipJudge = true;
        } else if (arg === '--raise-audit-request') {
            raiseAuditRequest = true;
        } else if (arg.startsWith('--audit-for-user-id=')) {
            const val = arg.slice('--audit-for-user-id='.length).trim();
            if (!UUID_PATTERN.test(val)) {
                throw new Error(`Invalid UUID '${val}' for --audit-for-user-id`);
            }
            auditForUserID = val;
        } else if (arg.startsWith('--audit-request-id=')) {
            auditRequestID = arg.slice('--audit-request-id='.length).trim();
        } else if (arg.startsWith('--tier=')) {
            const val = arg.slice('--tier='.length).toUpperCase();
            if (val !== 'STRONG' && val !== 'DRAFT' && val !== 'ALL') {
                throw new Error(`Unsupported --tier='${val}'. Expected STRONG, DRAFT, or ALL.`);
            }
            tier = val;
        } else if (arg.startsWith('--cache-dir=')) {
            cacheDir = resolve(arg.slice('--cache-dir='.length));
        } else if (arg.startsWith('--max-cost-per-doc=')) {
            const parsed = Number.parseFloat(arg.slice('--max-cost-per-doc='.length));
            if (!Number.isFinite(parsed) || parsed <= 0) {
                throw new Error(`Invalid positive USD amount for --max-cost-per-doc: '${arg}'`);
            }
            maxCostPerDocUSD = parsed;
        } else if (arg.startsWith('--max-concepts-per-doc=')) {
            maxConceptsPerDoc = parsePositiveIntArg(arg.slice('--max-concepts-per-doc='.length), '--max-concepts-per-doc');
        } else if (arg.startsWith('--max-edges-per-doc=')) {
            maxEdgesPerDoc = parsePositiveIntArg(arg.slice('--max-edges-per-doc='.length), '--max-edges-per-doc');
        } else if (arg.startsWith('--sample-seed=')) {
            sampleSeed = arg.slice('--sample-seed='.length);
        } else {
            throw new Error(`Unrecognized argument '${arg}'`);
        }
    }

    return {
        Tier: tier,
        JudgeOnly: judgeOnly,
        SkipJudge: skipJudge,
        CacheDir: cacheDir,
        MaxCostPerDocUSD: maxCostPerDocUSD,
        MaxConceptsPerDoc: maxConceptsPerDoc,
        MaxEdgesPerDoc: maxEdgesPerDoc,
        SampleSeed: sampleSeed,
        RaiseAuditRequest: raiseAuditRequest,
        AuditForUserID: auditForUserID,
        AuditRequestID: auditRequestID,
    };
}

function tryReadFileUtf8(filePath: string): string | null {
    try {
        return readFileSync(filePath, 'utf8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
            return null;
        }
        throw err;
    }
}

/**
 * Hashes the active database `MJ: Template Contents` text for the resolved extraction prompt
 * (Finding 157: NEVER hashes the file on disk, so DB template edits always invalidate the cache).
 */
async function computeActiveDbPromptTemplateSha256(
    promptID: string,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<string> {
    await AIEngine.Instance.Config(false, user, provider);
    const prompt = AIEngine.Instance.Prompts.find((p) => UUIDsEqual(p.ID, promptID));
    if (!prompt) {
        throw new Error(`Extraction AI Prompt '${promptID}' not found in AIEngine metadata.`);
    }
    const templateID = prompt.TemplateID?.trim();
    if (!templateID || !UUID_PATTERN.test(templateID)) {
        throw new Error(`Extraction AI Prompt '${prompt.Name}' (${prompt.ID}) is missing a valid TemplateID.`);
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJTemplateContentEntity, 'ID' | 'TemplateText' | 'Priority' | 'IsActive'>>(
        {
            EntityName: 'MJ: Template Contents',
            Fields: ['ID', 'TemplateText', 'Priority', 'IsActive'],
            ExtraFilter: `TemplateID='${templateID}'`,
            ResultType: 'simple',
        },
        user,
    );
    if (!res.Success) {
        throw new Error(`Failed reading active MJ: Template Contents for prompt '${prompt.Name}': ${res.ErrorMessage}`);
    }
    const activeRows = (res.Results ?? [])
        .filter((row) => row.IsActive)
        .sort((a, b) => (a.Priority ?? 0) - (b.Priority ?? 0) || NormalizeUUID(a.ID).localeCompare(NormalizeUUID(b.ID)));
    if (activeRows.length === 0) {
        throw new Error(`Extraction AI Prompt '${prompt.Name}' has zero active MJ: Template Contents rows in DB.`);
    }
    const serialized = JSON.stringify(
        activeRows.map((row) => ({
            id: NormalizeUUID(row.ID),
            priority: row.Priority ?? 0,
            text: row.TemplateText ?? '',
        })),
    );
    return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

/**
 * Resolves the actual runtime `ModelID`s recorded on `MJ: AI Prompt Runs` for the executed section
 * calls so cache entries record the concrete runtime model(s) that answered (including failover).
 */
async function resolveActualRuntimeModelIDs(
    promptRunIDs: readonly string[],
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<string[]> {
    const validIDs = [...new Set(promptRunIDs.map((id) => id.trim()).filter((id) => UUID_PATTERN.test(id)))];
    if (validIDs.length === 0) {
        return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    const inList = validIDs.map((id) => `'${id}'`).join(', ');
    const res = await rv.RunView<Pick<MJAIPromptRunEntity, 'ID' | 'ModelID'>>(
        {
            EntityName: 'MJ: AI Prompt Runs',
            Fields: ['ID', 'ModelID'],
            ExtraFilter: `ID IN (${inList})`,
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        user,
    );
    if (!res.Success) {
        throw new Error(`Failed reading runtime ModelIDs from MJ: AI Prompt Runs: ${res.ErrorMessage}`);
    }
    const modelIDs = new Set<string>();
    for (const row of res.Results ?? []) {
        if (row.ModelID && row.ModelID.trim().length > 0) {
            modelIDs.add(NormalizeUUID(row.ModelID));
        }
    }
    return [...modelIDs].sort();
}

function buildTierCacheKey(
    tierConfig: ResolvedExtractionTierConfig,
    activeDbTemplateSha256: string,
    maxCostPerDocUSD: number,
): TierCacheKey {
    const bindingSignature = JSON.stringify(
        tierConfig.AllBindings.map((b) => ({
            modelID: NormalizeUUID(b.ModelID),
            priority: b.Priority,
            effort: b.EffortLevel,
        })),
    );
    const activeBindingsSha256 = createHash('sha256').update(bindingSignature, 'utf8').digest('hex');
    return {
        ConfigurationID: NormalizeUUID(tierConfig.ConfigurationID),
        ConfigurationName: tierConfig.ConfigurationName,
        ResolvedModelID: NormalizeUUID(tierConfig.PrimaryBinding.ModelID),
        ActiveBindingsSha256: activeBindingsSha256,
        EffortLevel: tierConfig.PrimaryBinding.EffortLevel,
        ActiveDbTemplateSha256: activeDbTemplateSha256,
        MaxCostPerDocUSD: maxCostPerDocUSD,
    };
}

function formatTierCacheDirName(key: TierCacheKey): string {
    const modelSlug = NormalizeUUID(key.ResolvedModelID).replace(/[^a-z0-9-]+/g, '-');
    const effortSlug = key.EffortLevel === null ? 'default' : String(key.EffortLevel);
    const tplPrefix = key.ActiveDbTemplateSha256.slice(0, CACHE_KEY_HASH_PREFIX_LENGTH);
    const capSlug = String(key.MaxCostPerDocUSD).replace(/[^0-9.]+/g, '');
    const compositeHash = createHash('sha256')
        .update(
            JSON.stringify([
                NormalizeUUID(key.ConfigurationID),
                NormalizeUUID(key.ResolvedModelID),
                key.ActiveBindingsSha256,
                key.EffortLevel,
                key.ActiveDbTemplateSha256,
                key.MaxCostPerDocUSD,
            ]),
        )
        .digest('hex')
        .slice(0, CACHE_KEY_HASH_PREFIX_LENGTH);
    return `model-${modelSlug}__effort-${effortSlug}__cap-${capSlug}__dbtpl-${tplPrefix}__${compositeHash}`;
}

function cacheKeyMatches(actual: TierCacheKey | undefined, expected: TierCacheKey): boolean {
    if (!actual || !actual.ConfigurationID || !actual.ResolvedModelID || !actual.ActiveDbTemplateSha256) {
        return false;
    }
    if (
        !UUIDsEqual(actual.ConfigurationID, expected.ConfigurationID) ||
        !UUIDsEqual(actual.ResolvedModelID, expected.ResolvedModelID) ||
        actual.ActiveBindingsSha256 !== expected.ActiveBindingsSha256 ||
        actual.EffortLevel !== expected.EffortLevel ||
        actual.ActiveDbTemplateSha256 !== expected.ActiveDbTemplateSha256 ||
        actual.MaxCostPerDocUSD !== expected.MaxCostPerDocUSD
    ) {
        return false;
    }
    if (actual.ActualRuntimeModelIDs && actual.ActualRuntimeModelIDs.length > 0) {
        return actual.ActualRuntimeModelIDs.every((id) => UUIDsEqual(id, expected.ResolvedModelID));
    }
    return true;
}

function writeFileAtomically(filePath: string, content: string): void {
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmpPath, content, 'utf8');
    renameSync(tmpPath, filePath);
}

function tryReadCacheFileUtf8(filePath: string): string | null {
    try {
        return readFileSync(filePath, 'utf8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
            return null;
        }
        console.warn(`  [cache] Failed reading '${filePath}': ${err instanceof Error ? err.message : String(err)} — treating as cache miss.`);
        return null;
    }
}

function isUsableCachedDoc(cached: CachedDocExtraction, expectedCacheKey: TierCacheKey): boolean {
    if (!cacheKeyMatches(cached.CacheKey, expectedCacheKey)) {
        return false;
    }
    const doc = cached.Document;
    const raw = cached.RawOutput;
    if (!doc || !raw || !Array.isArray(raw.Sections)) {
        return false;
    }
    const callCount = doc.ModelCallCount ?? 0;
    if (doc.GraphStageStatus !== 'Complete' || doc.CostUnknown || callCount <= 0) {
        return false;
    }
    if (raw.Sections.length !== callCount || (doc.PromptRunIDs?.length ?? 0) < callCount) {
        return false;
    }
    try {
        AssertNoEphemeralConceptIDsInDocuments([doc], `cache(${doc.DocumentID})`);
        return true;
    } catch (err) {
        console.warn(
            `  [cache] Rejecting cached entry for '${doc.DocumentID}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return false;
    }
}

async function runSingleDocWithRetry(
    doc: RealPipelineGoldDocument,
    tier: ExtractionModelTier,
    configID: string,
    repoRoot: string,
    cacheRoot: string,
    cacheKey: TierCacheKey,
    user: UserInfo,
    provider: IMetadataProvider,
    label: string,
    index: number,
    total: number,
    maxCostPerDocUSD?: number,
): Promise<CachedDocExtraction> {
    const cacheDir = join(cacheRoot, formatTierCacheDirName(cacheKey), label);
    mkdirSync(cacheDir, { recursive: true });
    const cacheFile = join(cacheDir, `${doc.DocumentID}.json`);
    const cachedRaw = tryReadCacheFileUtf8(cacheFile);
    if (cachedRaw !== null) {
        try {
            const cached = JSON.parse(cachedRaw) as CachedDocExtraction;
            if (isUsableCachedDoc(cached, cacheKey)) {
                const d = cached.Document;
                console.log(
                    `  [${label}] (${index + 1}/${total}) ${doc.DocumentID}: CACHED calls=${d.ModelCallCount} promptRuns=${d.PromptRunIDs?.length ?? 0} cost=$${(d.AccumulatedCostUSD ?? 0).toFixed(4)} concepts=${d.Concepts.length} edges=${d.Edges.length}`,
                );
                return cached;
            }
        } catch (err) {
            console.warn(
                `  [cache] Failed parsing '${cacheFile}': ${err instanceof Error ? err.message : String(err)} — treating as cache miss.`,
            );
        }
    }

    let lastErr: Error | null = null;
    const attempts: DocExtractionAttemptRecord[] = [];
    for (let attempt = 1; attempt <= MAX_DOC_ATTEMPTS; attempt++) {
        const t0 = Date.now();
        try {
            const single = { ...REAL_DOCS_GOLD_CORPUS, Documents: [doc] };
            const out = await RunRealPipelineExtraction(single, {
                RepoRoot: repoRoot,
                Provider: provider,
                ContextUser: user,
                ModelTier: tier,
                AIConfigurationID: configID,
                ...(typeof maxCostPerDocUSD === 'number' ? { MaxCostPerRunUSD: maxCostPerDocUSD } : {}),
            });
            const d = out.Documents[0];
            const raw = out.RawModelOutputs?.[0] ?? { DocumentID: doc.DocumentID, Sections: [] };
            const hasFiniteCost = typeof d.AccumulatedCostUSD === 'number' && Number.isFinite(d.AccumulatedCostUSD);
            const attemptCostUnknown = Boolean(d.CostUnknown) || !hasFiniteCost;
            const attemptCost = hasFiniteCost ? d.AccumulatedCostUSD! : null;
            attempts.push({
                Attempt: attempt,
                Status: d.GraphStageStatus ?? 'Unknown',
                CostUSD: attemptCost,
                ...(attemptCostUnknown ? { CostUnknown: true } : {}),
                Message: d.GraphStageMessage ?? null,
            });
            if (d.GraphStageStatus === 'Complete' && !d.CostUnknown) {
                AssertNoEphemeralConceptIDsInDocuments([d], `${label}/${doc.DocumentID}`);
                const runtimeModelIDs = await resolveActualRuntimeModelIDs(d.PromptRunIDs ?? [], user, provider);
                const resolvedRuntimeModelID =
                    runtimeModelIDs.length === 1 ? runtimeModelIDs[0] : cacheKey.ResolvedModelID;
                const persistedCacheKey: TierCacheKey = {
                    ...cacheKey,
                    ResolvedModelID: resolvedRuntimeModelID,
                    ...(runtimeModelIDs.length > 0 ? { ActualRuntimeModelIDs: runtimeModelIDs } : {}),
                };
                const totalAttemptSpendUSD = attempts.reduce(
                    (acc, a) => acc + (typeof a.CostUSD === 'number' && Number.isFinite(a.CostUSD) ? a.CostUSD : 0),
                    0,
                );
                const anyAttemptCostUnknown = attempts.some((a) => a.CostUnknown === true || a.CostUSD === null);
                const entry: CachedDocExtraction = {
                    CacheKey: persistedCacheKey,
                    CompletedAtIso: new Date().toISOString(),
                    MaxCostPerDocUSD: cacheKey.MaxCostPerDocUSD,
                    Attempts: attempts,
                    TotalAttemptSpendUSD: totalAttemptSpendUSD,
                    AttemptCostUnknown: anyAttemptCostUnknown,
                    Document: d,
                    RawOutput: raw,
                };
                writeFileAtomically(cacheFile, JSON.stringify(entry, null, 2) + '\n');
                console.log(
                    `  [${label}] (${index + 1}/${total}) ${doc.DocumentID}: status=${d.GraphStageStatus} calls=${d.ModelCallCount} promptRuns=${d.PromptRunIDs?.length ?? 0} cost=$${(d.AccumulatedCostUSD ?? 0).toFixed(4)} attemptSpend=$${totalAttemptSpendUSD.toFixed(4)} attemptCostUnknown=${anyAttemptCostUnknown} attempts=${attempts.length} concepts=${d.Concepts.length} edges=${d.Edges.length} (${((Date.now() - t0) / 1000).toFixed(1)}s)`,
                );
                return entry;
            }
            if (d.GraphStageMessage?.toLowerCase().includes('cost cap')) {
                // Finding 221: never swallow or retry a cost-cap stop; rethrow immediately so capped docs are not re-rolled.
                throw new CostCapStopError(
                    `Stopped at cost cap ($${cacheKey.MaxCostPerDocUSD}) for '${doc.DocumentID}' after attempt ${attempt} (spend=${attemptCost !== null ? `$${attemptCost.toFixed(4)}` : 'unknown'}): ${d.GraphStageMessage}`,
                );
            }
            console.warn(
                `  [${label}] (${index + 1}/${total}) ${doc.DocumentID} attempt ${attempt}: status=${d.GraphStageStatus} unknown=${d.CostUnknown} msg=${d.GraphStageMessage} — retrying...`,
            );
            lastErr = new Error(`Non-complete status=${d.GraphStageStatus}: ${d.GraphStageMessage ?? 'none'}`);
        } catch (err) {
            if (err instanceof CostCapStopError) {
                throw err;
            }
            lastErr = err instanceof Error ? err : new Error(String(err));
            // Finding 221: throwing attempts may have incurred billable spend before failing; never record them as $0 known cost.
            attempts.push({ Attempt: attempt, Status: 'Error', CostUSD: null, CostUnknown: true, Message: lastErr.message });
            console.warn(`  [${label}] (${index + 1}/${total}) ${doc.DocumentID} attempt ${attempt} threw: ${lastErr.message}`);
        }
        if (attempt < MAX_DOC_ATTEMPTS) {
            await new Promise((r) => setTimeout(r, RETRY_BASE_BACKOFF_MS * attempt));
        }
    }
    throw lastErr ?? new Error(`Failed to extract document '${doc.DocumentID}' after ${MAX_DOC_ATTEMPTS} attempts`);
}

async function runCorpusConcurrent(
    tier: ExtractionModelTier,
    configID: string,
    repoRoot: string,
    cacheRoot: string,
    cacheKey: TierCacheKey,
    user: UserInfo,
    provider: IMetadataProvider,
    label: string,
    maxCostPerDocUSD?: number,
): Promise<{
    readonly Candidate: CandidateExtractionSet;
    readonly CompletedAtIso: string;
    readonly AttemptSpend: { readonly TotalAttemptSpendUSD: number; readonly AttemptCostUnknown: boolean };
}> {
    const docs = REAL_DOCS_GOLD_CORPUS.Documents;
    const results: CachedDocExtraction[] = new Array(docs.length);
    let cursor = 0;

    async function worker(): Promise<void> {
        while (true) {
            const idx = cursor++;
            if (idx >= docs.length) return;
            results[idx] = await runSingleDocWithRetry(
                docs[idx],
                tier,
                configID,
                repoRoot,
                cacheRoot,
                cacheKey,
                user,
                provider,
                label,
                idx,
                docs.length,
                maxCostPerDocUSD,
            );
        }
    }

    await Promise.all(Array.from({ length: Math.min(DOC_CONCURRENCY, docs.length) }, () => worker()));
    const completedTimestamps = results
        .map((r) => r.CompletedAtIso)
        .filter((ts): ts is string => typeof ts === 'string' && ts.length > 0)
        .sort();
    const completedAtIso =
        completedTimestamps.length > 0 ? completedTimestamps[completedTimestamps.length - 1] : new Date().toISOString();
    let totalAttemptSpendUSD = 0;
    let attemptCostUnknown = false;
    for (const r of results) {
        const hasAttemptRecord =
            Array.isArray(r.Attempts) &&
            r.Attempts.length > 0 &&
            typeof r.TotalAttemptSpendUSD === 'number' &&
            Number.isFinite(r.TotalAttemptSpendUSD);
        if (hasAttemptRecord) {
            totalAttemptSpendUSD += r.TotalAttemptSpendUSD!;
        } else {
            // Finding 221: legacy cache entries without an attempt record cannot certify total retry spend.
            attemptCostUnknown = true;
            if (typeof r.Document.AccumulatedCostUSD === 'number' && Number.isFinite(r.Document.AccumulatedCostUSD)) {
                totalAttemptSpendUSD += r.Document.AccumulatedCostUSD;
            }
        }
        if (r.AttemptCostUnknown || r.Document.CostUnknown) {
            attemptCostUnknown = true;
        }
    }
    return {
        Candidate: {
            ExtractorName: `Wave1b-${tier}`,
            Documents: results.map((r) => r.Document),
            GlobalSameAsLinks: [],
            RawModelOutputs: results.map((r) => r.RawOutput),
        },
        CompletedAtIso: completedAtIso,
        AttemptSpend: {
            TotalAttemptSpendUSD: totalAttemptSpendUSD,
            AttemptCostUnknown: attemptCostUnknown,
        },
    };
}

async function main(): Promise<void> {
    const repoRoot = locateRepoRoot();
    const goldDir = join(repoRoot, 'packages/ContentPipeline/engine/src/evaluation/gold-set');
    const cli = parseCliArgs(process.argv.slice(2), repoRoot);

    const effectiveMaxCostPerDocUSD = cli.MaxCostPerDocUSD ?? DEFAULT_GRAPH_OVERLAY_MAX_COST_USD;
    console.log(
        `Canon Wave 1b Baseline Runner: tier=${cli.Tier} judgeOnly=${cli.JudgeOnly} skipJudge=${cli.SkipJudge} maxCostPerDoc=$${effectiveMaxCostPerDocUSD} cacheDir=${cli.CacheDir}`,
    );
    console.log('Bootstrapping AI & DB...');
    const ctx = await BootstrapAI();
    const provider = ctx.provider;
    const user = ctx.user;

    let strongSnapshot: ModelTierBaselineSnapshot | null = null;
    let strongVendorNames: string[] = [];
    let totalSpendUSD = 0;

    const strongPath = join(goldDir, 'wave1b-model-baseline-strong.json');
    const draftPath = join(goldDir, 'wave1b-model-baseline-draft.json');
    const variancePath = join(goldDir, 'wave1b-draft-tier-variance.json');
    const judgePath = join(goldDir, 'wave1b-judged-precision.json');

    const strongConfig = await ResolveExtractionTierConfig('STRONG', user, provider);
    strongVendorNames = strongConfig.AllBindings.map((b) => b.VendorName);
    const activeDbTemplateSha256 = !cli.JudgeOnly
        ? await computeActiveDbPromptTemplateSha256(strongConfig.PromptID, user, provider)
        : '';

    // 1. STRONG tier baseline
    if (!cli.JudgeOnly && (cli.Tier === 'STRONG' || cli.Tier === 'ALL')) {
        const strongCacheKey = buildTierCacheKey(strongConfig, activeDbTemplateSha256, effectiveMaxCostPerDocUSD);
        console.log('\n=== [1/3] Running STRONG tier baseline (concurrency=10, cached) ===');
        console.log(
            `STRONG resolved: ${strongConfig.ConfigurationName} -> ${strongConfig.PrimaryBinding.ModelName} (modelID=${strongCacheKey.ResolvedModelID}, effort=${String(strongConfig.PrimaryBinding.EffortLevel)}, vendor=${strongConfig.PrimaryBinding.VendorName}, cacheKey=${formatTierCacheDirName(strongCacheKey)})`,
        );
        const strongRun = await runCorpusConcurrent(
            'STRONG',
            strongConfig.ConfigurationID,
            repoRoot,
            cli.CacheDir,
            strongCacheKey,
            user,
            provider,
            'STRONG',
            cli.MaxCostPerDocUSD,
        );
        strongSnapshot = BuildModelTierBaselineSnapshot(
            strongConfig,
            REAL_DOCS_GOLD_CORPUS,
            strongRun.Candidate,
            undefined,
            strongRun.CompletedAtIso,
            activeDbTemplateSha256,
            effectiveMaxCostPerDocUSD,
            strongRun.AttemptSpend,
        );
        VerifyModelTierBaselineSnapshot(strongSnapshot, REAL_DOCS_GOLD_CORPUS, 'STRONG');
        writeFileAtomically(strongPath, JSON.stringify(strongSnapshot, null, 2) + '\n');
        totalSpendUSD += strongSnapshot.SpendTelemetry.TotalCostUSD;
        console.log(
            `STRONG DONE: Concept P=${strongSnapshot.ScoreReport.MicroConceptMetrics.Precision} R=${strongSnapshot.ScoreReport.MicroConceptMetrics.Recall} F1=${strongSnapshot.ScoreReport.MicroConceptMetrics.F1} | Edge P=${strongSnapshot.ScoreReport.MicroEdgeMetrics.Precision} R=${strongSnapshot.ScoreReport.MicroEdgeMetrics.Recall} F1=${strongSnapshot.ScoreReport.MicroEdgeMetrics.F1} | Calls=${strongSnapshot.SpendTelemetry.ModelCallCount} PromptRuns=${strongSnapshot.SpendTelemetry.PromptRunIDs.length} Cost=$${strongSnapshot.SpendTelemetry.TotalCostUSD}`,
        );
    }

    // 2. DRAFT tier × 5 runs
    if (!cli.JudgeOnly && (cli.Tier === 'DRAFT' || cli.Tier === 'ALL')) {
        console.log(`\n=== [2/3] Running DRAFT tier (${DRAFT_RUN_COUNT} runs, concurrency=10, cached) ===`);
        const draftConfig = await ResolveExtractionTierConfig('DRAFT', user, provider);
        const draftTemplateSha256 = UUIDsEqual(draftConfig.PromptID, strongConfig.PromptID)
            ? activeDbTemplateSha256
            : await computeActiveDbPromptTemplateSha256(draftConfig.PromptID, user, provider);
        const draftCacheKey = buildTierCacheKey(draftConfig, draftTemplateSha256, effectiveMaxCostPerDocUSD);
        console.log(
            `DRAFT resolved: ${draftConfig.ConfigurationName} -> ${draftConfig.PrimaryBinding.ModelName} (modelID=${draftCacheKey.ResolvedModelID}, effort=${String(draftConfig.PrimaryBinding.EffortLevel)}, vendor=${draftConfig.PrimaryBinding.VendorName}, cacheKey=${formatTierCacheDirName(draftCacheKey)})`,
        );
        const draftSnapshots: ModelTierBaselineSnapshot[] = [];
        for (let i = 0; i < DRAFT_RUN_COUNT; i++) {
            console.log(`\n  --- DRAFT run ${i + 1}/${DRAFT_RUN_COUNT} ---`);
            const runOut = await runCorpusConcurrent(
                'DRAFT',
                draftConfig.ConfigurationID,
                repoRoot,
                cli.CacheDir,
                draftCacheKey,
                user,
                provider,
                `DRAFT_${i + 1}`,
                cli.MaxCostPerDocUSD,
            );
            const snap = BuildModelTierBaselineSnapshot(
                draftConfig,
                REAL_DOCS_GOLD_CORPUS,
                runOut.Candidate,
                undefined,
                runOut.CompletedAtIso,
                draftTemplateSha256,
                effectiveMaxCostPerDocUSD,
                runOut.AttemptSpend,
            );
            VerifyModelTierBaselineSnapshot(snap, REAL_DOCS_GOLD_CORPUS, 'DRAFT');
            draftSnapshots.push(snap);
            if (i === 0) {
                writeFileAtomically(draftPath, JSON.stringify(snap, null, 2) + '\n');
            }
            console.log(
                `  DRAFT #${i + 1} DONE: Concept P=${snap.ScoreReport.MicroConceptMetrics.Precision} R=${snap.ScoreReport.MicroConceptMetrics.Recall} F1=${snap.ScoreReport.MicroConceptMetrics.F1} | Edge P=${snap.ScoreReport.MicroEdgeMetrics.Precision} R=${snap.ScoreReport.MicroEdgeMetrics.Recall} F1=${snap.ScoreReport.MicroEdgeMetrics.F1} | Calls=${snap.SpendTelemetry.ModelCallCount} PromptRuns=${snap.SpendTelemetry.PromptRunIDs.length} Cost=$${snap.SpendTelemetry.TotalCostUSD}`,
            );
        }
        const varianceGeneratedAtIso = draftSnapshots[draftSnapshots.length - 1]?.RecordedAtIso ?? new Date().toISOString();
        const variance = BuildDraftTierVarianceReport(draftSnapshots, varianceGeneratedAtIso);
        VerifyDraftTierVarianceReport(variance, REAL_DOCS_GOLD_CORPUS.Version);
        writeFileAtomically(variancePath, JSON.stringify(variance, null, 2) + '\n');
        totalSpendUSD += variance.TotalSpendUSD;
        console.log(
            `DRAFT VARIANCE DONE: Concept F1 mean=${variance.ConceptF1Stats.Mean} (min=${variance.ConceptF1Stats.Min}, max=${variance.ConceptF1Stats.Max}, stddev=${variance.ConceptF1Stats.StdDev}) | TotalCost=$${variance.TotalSpendUSD}`,
        );
    }

    // 3. D49 Cross-Vendor Judged Precision on the EXACT converted STRONG predictions
    if (cli.JudgeOnly || (!cli.SkipJudge && (cli.Tier === 'STRONG' || cli.Tier === 'ALL'))) {
        console.log('\n=== [3/3] Running D49 Cross-Vendor Judge on committed STRONG predictions ===');
        if (!strongSnapshot) {
            const rawStrong = tryReadFileUtf8(strongPath);
            if (rawStrong === null) {
                throw new Error(`Cannot run --judge-only: '${strongPath}' does not exist.`);
            }
            strongSnapshot = JSON.parse(rawStrong) as ModelTierBaselineSnapshot;
            VerifyModelTierBaselineSnapshot(strongSnapshot, REAL_DOCS_GOLD_CORPUS, 'STRONG');
        }
        const extractorVendors =
            strongVendorNames.length > 0 ? strongVendorNames : [strongSnapshot.PrimaryVendorName];
        const judgeConfig = await ResolveExtractionJudgeConfig(undefined, user, provider, undefined, extractorVendors);
        const judgeTemplateSha256 = await computeActiveDbPromptTemplateSha256(judgeConfig.PromptID, user, provider);
        console.log(
            `JUDGE resolved: ${judgeConfig.ConfigurationName} -> ${judgeConfig.PrimaryBinding.ModelName} (${judgeConfig.PrimaryBinding.VendorName}), ${judgeConfig.AllBindings.length} binding(s) verified distinct from [${extractorVendors.join(', ')}], templateSha256=${judgeTemplateSha256.slice(0, 12)}`,
        );

        const judged = await EvaluateExtractionPrecisionWithJudge(
            REAL_DOCS_GOLD_CORPUS,
            strongSnapshot.PredictedDocuments,
            {
                RepoRoot: repoRoot,
                ContextUser: user,
                Provider: provider,
                ExtractorTier: 'STRONG',
                ExtractorModelName: strongSnapshot.PrimaryModelName,
                ExtractorVendorNames: extractorVendors,
                MaxConceptsPerDocument: cli.MaxConceptsPerDoc,
                MaxEdgesPerDocument: cli.MaxEdgesPerDoc,
                JudgePromptTemplateSha256: judgeTemplateSha256,
                ...(strongSnapshot.PromptTemplateSha256
                    ? { ExtractionPromptTemplateSha256: strongSnapshot.PromptTemplateSha256 }
                    : {}),
                ...(strongSnapshot.RawModelOutputs ? { RawModelOutputs: strongSnapshot.RawModelOutputs } : {}),
                ...(cli.SampleSeed ? { SampleSeed: cli.SampleSeed } : {}),
            },
        );
        VerifyJudgedPrecisionSnapshot(judged);
        writeFileAtomically(judgePath, JSON.stringify(judged, null, 2) + '\n');
        totalSpendUSD += judged.TotalJudgeCostUSD;
        console.log(
            `D49 JUDGE DONE: Judge=${judged.JudgeModelName} (${judged.JudgeVendorName}) | Seed=${judged.SampleSeed} | HumanAuditStatus=${judged.HumanAuditStatus ?? 'pending'} | Evaluated=${judged.TotalEvaluatedCount} Supported=${judged.SupportedCount} Precision=${judged.JudgedPrecision} | Concepts=${judged.ConceptSupportedCount}/${judged.ConceptJudgedCount ?? judged.ConceptEvaluatedCount} (${String(judged.ConceptJudgedPrecision ?? 'n/a')}) | Edges=${judged.EdgeSupportedCount}/${judged.EdgeJudgedCount ?? judged.EdgeEvaluatedCount} (${String(judged.EdgeJudgedPrecision ?? 'n/a')}) | Cost=$${judged.TotalJudgeCostUSD}`,
        );
        const pendingAudit = EvaluateJudgedPrecisionAuditResponse(judged, null);
        console.log(`D69 AUDIT STATUS: ${pendingAudit.StatusMessage}`);
    }

    // 4. D69 Blind Human Spot-Audit via MJ: AI Agent Requests (raise or read)
    if (cli.RaiseAuditRequest || cli.AuditRequestID) {
        const rawJudged = tryReadFileUtf8(judgePath);
        if (rawJudged === null) {
            throw new Error(`Cannot process D69 audit request: '${judgePath}' does not exist.`);
        }
        const judgedSnapshot = JSON.parse(rawJudged) as JudgedPrecisionSnapshot;
        VerifyJudgedPrecisionSnapshot(judgedSnapshot);
        if (cli.RaiseAuditRequest) {
            const docTexts = new Map<string, string>();
            const docTitles = new Map<string, string>();
            for (const doc of REAL_DOCS_GOLD_CORPUS.Documents) {
                const docPath = join(repoRoot, doc.RepoRelativePath);
                const text = tryReadFileUtf8(docPath);
                if (text === null || text.trim().length === 0) {
                    throw new Error(
                        `Cannot raise D69 audit request: corpus document '${doc.DocumentID}' is missing or empty at '${docPath}'.`,
                    );
                }
                docTexts.set(doc.DocumentID, text);
                docTitles.set(doc.DocumentID, doc.Title);
            }
            const raised = await RaiseJudgedPrecisionAuditRequest(
                {
                    Snapshot: judgedSnapshot,
                    DocumentTextsByID: docTexts,
                    DocumentTitlesByID: docTitles,
                    RequestForUserID: cli.AuditForUserID ?? user.ID,
                },
                user,
                provider,
            );
            console.log(
                `D69 AUDIT REQUEST RAISED: RequestID=${raised.RequestID} | AgentID=${raised.AgentID} | RequestTypeID=${raised.RequestTypeID} | RequestForUserID=${raised.RequestForUserID ?? 'null'} | SampleCount=${raised.SampleCount}`,
            );
        }
        if (cli.AuditRequestID) {
            const report = await ReadJudgedPrecisionAuditReport(judgedSnapshot, cli.AuditRequestID, user, provider);
            console.log(
                `D69 AUDIT REPORT: Status=${report.AuditStatus} | CheckedByPerson=${report.CheckedByPerson} | MeetsTargetEligible=${report.MeetsTargetEligible} | ${report.StatusMessage}`,
            );
        }
    }

    console.log(`\n=== CANON WAVE 1B BASELINE RUN COMPLETE! Total Spend This Run: $${totalSpendUSD.toFixed(6)} ===`);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('BASELINE FAILED:', err);
        process.exit(1);
    });
