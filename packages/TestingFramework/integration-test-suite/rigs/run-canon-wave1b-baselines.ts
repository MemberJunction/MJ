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
 *   --max-concepts-per-doc=N  Max concepts per doc sampled by D49 judge (default: 5)
 *   --max-edges-per-doc=N     Max semantic edges per doc sampled by D49 judge (default: 5)
 *   --sample-seed=<seed>      Explicit deterministic PRNG seed for D49 judge sampling
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    AssertNoEphemeralConceptIDsInDocuments,
    BuildDraftTierVarianceReport,
    BuildModelTierBaselineSnapshot,
    EvaluateExtractionPrecisionWithJudge,
    REAL_DOCS_GOLD_CORPUS,
    ResolveExtractionJudgeConfig,
    ResolveExtractionTierConfig,
    RunRealPipelineExtraction,
    VerifyDraftTierVarianceReport,
    VerifyJudgedPrecisionSnapshot,
    VerifyModelTierBaselineSnapshot,
    type CandidateDocumentExtraction,
    type CandidateExtractionSet,
    type ExtractionModelTier,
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
    readonly MaxConceptsPerDoc: number;
    readonly MaxEdgesPerDoc: number;
    readonly SampleSeed: string | undefined;
}

/** Composite cache-key metadata preventing stale cache reuse across config, model, effort, or prompt changes (Finding 145). */
interface TierCacheKey {
    readonly ConfigurationName: string;
    readonly PrimaryModelID: string;
    readonly EffortLevel: number | null;
    readonly PromptTemplateSha256: string;
}

interface CachedDocExtraction {
    readonly CacheKey?: TierCacheKey;
    readonly Document: CandidateDocumentExtraction;
    readonly RawOutput: RawDocumentExtractionOutput;
}

const DRAFT_RUN_COUNT = 5; // D59 mandates at least five draft-tier runs to measure variance and spread
const DOC_CONCURRENCY = 10; // Parallelism across the 10 independent gold-set guides
const MAX_DOC_ATTEMPTS = 3; // Retry budget for transient LLM/provider errors per document
const RETRY_BASE_BACKOFF_MS = 5_000; // Linear backoff multiplier (5s, 10s) between transient retries
const DEFAULT_MAX_CONCEPTS_PER_DOC = 5; // 5 concepts * 10 docs = 50 sampled concepts for D49 judge
const DEFAULT_MAX_EDGES_PER_DOC = 5; // 5 semantic edges * 10 docs = 50 sampled edges for D49 judge
const MAX_REPO_SEARCH_DEPTH = 10; // Directory-walk cap when locating repository root
const CACHE_KEY_HASH_PREFIX_LENGTH = 12; // 48-bit hex prefix keeps cache directory names readable while avoiding collisions
const EXTRACTION_PROMPT_TEMPLATE_REL_PATH = join(
    'metadata',
    'prompts',
    'templates',
    'knowledge-hub',
    'graph-concept-extraction.template.md',
);

function locateRepoRoot(): string {
    let dir = process.cwd();
    const sentinel = join('packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set', 'RealDocsGoldCorpus.ts');
    for (let i = 0; i < MAX_REPO_SEARCH_DEPTH; i++) {
        if (existsSync(join(dir, sentinel))) {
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
    let maxConceptsPerDoc = DEFAULT_MAX_CONCEPTS_PER_DOC;
    let maxEdgesPerDoc = DEFAULT_MAX_EDGES_PER_DOC;
    let sampleSeed: string | undefined;

    for (const arg of argv) {
        if (arg === '--judge-only') {
            judgeOnly = true;
        } else if (arg === '--skip-judge') {
            skipJudge = true;
        } else if (arg.startsWith('--tier=')) {
            const val = arg.slice('--tier='.length).toUpperCase();
            if (val !== 'STRONG' && val !== 'DRAFT' && val !== 'ALL') {
                throw new Error(`Unsupported --tier='${val}'. Expected STRONG, DRAFT, or ALL.`);
            }
            tier = val;
        } else if (arg.startsWith('--cache-dir=')) {
            cacheDir = resolve(arg.slice('--cache-dir='.length));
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
        MaxConceptsPerDoc: maxConceptsPerDoc,
        MaxEdgesPerDoc: maxEdgesPerDoc,
        SampleSeed: sampleSeed,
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

function computePromptTemplateSha256(repoRoot: string): string {
    const templatePath = join(repoRoot, EXTRACTION_PROMPT_TEMPLATE_REL_PATH);
    const content = tryReadFileUtf8(templatePath);
    if (content === null) {
        throw new Error(`Extraction prompt template not found at '${templatePath}'`);
    }
    return createHash('sha256').update(content).digest('hex');
}

function buildTierCacheKey(tierConfig: ResolvedExtractionTierConfig, promptTemplateSha256: string): TierCacheKey {
    return {
        ConfigurationName: tierConfig.ConfigurationName,
        PrimaryModelID: tierConfig.PrimaryBinding.ModelID,
        EffortLevel: tierConfig.PrimaryBinding.EffortLevel,
        PromptTemplateSha256: promptTemplateSha256,
    };
}

function formatTierCacheDirName(key: TierCacheKey): string {
    const configSlug = key.ConfigurationName.trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
    const modelSlug = key.PrimaryModelID.trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-');
    const effortSlug = key.EffortLevel === null ? 'default' : String(key.EffortLevel);
    const tplPrefix = key.PromptTemplateSha256.slice(0, CACHE_KEY_HASH_PREFIX_LENGTH);
    const compositeHash = createHash('sha256')
        .update(JSON.stringify([key.ConfigurationName, key.PrimaryModelID, key.EffortLevel, key.PromptTemplateSha256]))
        .digest('hex')
        .slice(0, CACHE_KEY_HASH_PREFIX_LENGTH);
    return `${configSlug}__${modelSlug}__effort-${effortSlug}__tpl-${tplPrefix}__${compositeHash}`;
}

function cacheKeyMatches(actual: TierCacheKey | undefined, expected: TierCacheKey): boolean {
    if (!actual) {
        return false;
    }
    return (
        actual.ConfigurationName === expected.ConfigurationName &&
        actual.PrimaryModelID.toLowerCase() === expected.PrimaryModelID.toLowerCase() &&
        actual.EffortLevel === expected.EffortLevel &&
        actual.PromptTemplateSha256 === expected.PromptTemplateSha256
    );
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
            });
            const d = out.Documents[0];
            const raw = out.RawModelOutputs?.[0] ?? { DocumentID: doc.DocumentID, Sections: [] };
            if (d.GraphStageStatus === 'Complete' && !d.CostUnknown) {
                AssertNoEphemeralConceptIDsInDocuments([d], `${label}/${doc.DocumentID}`);
                const entry: CachedDocExtraction = { CacheKey: cacheKey, Document: d, RawOutput: raw };
                writeFileAtomically(cacheFile, JSON.stringify(entry, null, 2) + '\n');
                console.log(
                    `  [${label}] (${index + 1}/${total}) ${doc.DocumentID}: status=${d.GraphStageStatus} calls=${d.ModelCallCount} promptRuns=${d.PromptRunIDs?.length ?? 0} cost=$${(d.AccumulatedCostUSD ?? 0).toFixed(4)} concepts=${d.Concepts.length} edges=${d.Edges.length} (${((Date.now() - t0) / 1000).toFixed(1)}s)`,
                );
                return entry;
            }
            console.warn(
                `  [${label}] (${index + 1}/${total}) ${doc.DocumentID} attempt ${attempt}: status=${d.GraphStageStatus} unknown=${d.CostUnknown} msg=${d.GraphStageMessage} — retrying...`,
            );
            lastErr = new Error(`Non-complete status=${d.GraphStageStatus}: ${d.GraphStageMessage ?? 'none'}`);
        } catch (err) {
            lastErr = err instanceof Error ? err : new Error(String(err));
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
): Promise<CandidateExtractionSet> {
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
            );
        }
    }

    await Promise.all(Array.from({ length: Math.min(DOC_CONCURRENCY, docs.length) }, () => worker()));
    return {
        ExtractorName: `Wave1b-${tier}`,
        Documents: results.map((r) => r.Document),
        GlobalSameAsLinks: [],
        RawModelOutputs: results.map((r) => r.RawOutput),
    };
}

async function main(): Promise<void> {
    const repoRoot = locateRepoRoot();
    const goldDir = join(repoRoot, 'packages/ContentPipeline/engine/src/evaluation/gold-set');
    const cli = parseCliArgs(process.argv.slice(2), repoRoot);

    console.log(
        `Canon Wave 1b Baseline Runner: tier=${cli.Tier} judgeOnly=${cli.JudgeOnly} skipJudge=${cli.SkipJudge} cacheDir=${cli.CacheDir}`,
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
    const promptTemplateSha256 = computePromptTemplateSha256(repoRoot);

    // 1. STRONG tier baseline
    if (!cli.JudgeOnly && (cli.Tier === 'STRONG' || cli.Tier === 'ALL')) {
        const strongCacheKey = buildTierCacheKey(strongConfig, promptTemplateSha256);
        console.log('\n=== [1/3] Running STRONG tier baseline (concurrency=10, cached) ===');
        console.log(
            `STRONG resolved: ${strongConfig.ConfigurationName} -> ${strongConfig.PrimaryBinding.ModelName} (effort=${String(strongConfig.PrimaryBinding.EffortLevel)}, vendor=${strongConfig.PrimaryBinding.VendorName}, cacheKey=${formatTierCacheDirName(strongCacheKey)})`,
        );
        const strongCandidate = await runCorpusConcurrent(
            'STRONG',
            strongConfig.ConfigurationID,
            repoRoot,
            cli.CacheDir,
            strongCacheKey,
            user,
            provider,
            'STRONG',
        );
        strongSnapshot = BuildModelTierBaselineSnapshot(strongConfig, REAL_DOCS_GOLD_CORPUS, strongCandidate);
        VerifyModelTierBaselineSnapshot(strongSnapshot, REAL_DOCS_GOLD_CORPUS, 'STRONG');
        writeFileSync(strongPath, JSON.stringify(strongSnapshot, null, 2) + '\n', 'utf8');
        totalSpendUSD += strongSnapshot.SpendTelemetry.TotalCostUSD;
        console.log(
            `STRONG DONE: Concept P=${strongSnapshot.ScoreReport.MicroConceptMetrics.Precision} R=${strongSnapshot.ScoreReport.MicroConceptMetrics.Recall} F1=${strongSnapshot.ScoreReport.MicroConceptMetrics.F1} | Edge P=${strongSnapshot.ScoreReport.MicroEdgeMetrics.Precision} R=${strongSnapshot.ScoreReport.MicroEdgeMetrics.Recall} F1=${strongSnapshot.ScoreReport.MicroEdgeMetrics.F1} | Calls=${strongSnapshot.SpendTelemetry.ModelCallCount} PromptRuns=${strongSnapshot.SpendTelemetry.PromptRunIDs.length} Cost=$${strongSnapshot.SpendTelemetry.TotalCostUSD}`,
        );
    }

    // 2. DRAFT tier × 5 runs
    if (!cli.JudgeOnly && (cli.Tier === 'DRAFT' || cli.Tier === 'ALL')) {
        console.log(`\n=== [2/3] Running DRAFT tier (${DRAFT_RUN_COUNT} runs, concurrency=10, cached) ===`);
        const draftConfig = await ResolveExtractionTierConfig('DRAFT', user, provider);
        const draftCacheKey = buildTierCacheKey(draftConfig, promptTemplateSha256);
        console.log(
            `DRAFT resolved: ${draftConfig.ConfigurationName} -> ${draftConfig.PrimaryBinding.ModelName} (effort=${String(draftConfig.PrimaryBinding.EffortLevel)}, vendor=${draftConfig.PrimaryBinding.VendorName}, cacheKey=${formatTierCacheDirName(draftCacheKey)})`,
        );
        const draftSnapshots: ModelTierBaselineSnapshot[] = [];
        for (let i = 0; i < DRAFT_RUN_COUNT; i++) {
            console.log(`\n  --- DRAFT run ${i + 1}/${DRAFT_RUN_COUNT} ---`);
            const cand = await runCorpusConcurrent(
                'DRAFT',
                draftConfig.ConfigurationID,
                repoRoot,
                cli.CacheDir,
                draftCacheKey,
                user,
                provider,
                `DRAFT_${i + 1}`,
            );
            const snap = BuildModelTierBaselineSnapshot(draftConfig, REAL_DOCS_GOLD_CORPUS, cand);
            VerifyModelTierBaselineSnapshot(snap, REAL_DOCS_GOLD_CORPUS, 'DRAFT');
            draftSnapshots.push(snap);
            if (i === 0) {
                writeFileSync(draftPath, JSON.stringify(snap, null, 2) + '\n', 'utf8');
            }
            console.log(
                `  DRAFT #${i + 1} DONE: Concept P=${snap.ScoreReport.MicroConceptMetrics.Precision} R=${snap.ScoreReport.MicroConceptMetrics.Recall} F1=${snap.ScoreReport.MicroConceptMetrics.F1} | Edge P=${snap.ScoreReport.MicroEdgeMetrics.Precision} R=${snap.ScoreReport.MicroEdgeMetrics.Recall} F1=${snap.ScoreReport.MicroEdgeMetrics.F1} | Calls=${snap.SpendTelemetry.ModelCallCount} PromptRuns=${snap.SpendTelemetry.PromptRunIDs.length} Cost=$${snap.SpendTelemetry.TotalCostUSD}`,
            );
        }
        const variance = BuildDraftTierVarianceReport(draftSnapshots);
        VerifyDraftTierVarianceReport(variance, REAL_DOCS_GOLD_CORPUS.Version);
        writeFileSync(variancePath, JSON.stringify(variance, null, 2) + '\n', 'utf8');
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
        console.log(
            `JUDGE resolved: ${judgeConfig.ConfigurationName} -> ${judgeConfig.PrimaryBinding.ModelName} (${judgeConfig.PrimaryBinding.VendorName}), ${judgeConfig.AllBindings.length} binding(s) verified distinct from [${extractorVendors.join(', ')}]`,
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
                ...(cli.SampleSeed ? { SampleSeed: cli.SampleSeed } : {}),
            },
        );
        VerifyJudgedPrecisionSnapshot(judged);
        writeFileSync(judgePath, JSON.stringify(judged, null, 2) + '\n', 'utf8');
        totalSpendUSD += judged.TotalJudgeCostUSD;
        console.log(
            `D49 JUDGE DONE: Judge=${judged.JudgeModelName} (${judged.JudgeVendorName}) | Seed=${judged.SampleSeed} | HumanAuditStatus=${judged.HumanAuditStatus ?? 'pending'} | Evaluated=${judged.TotalEvaluatedCount} Supported=${judged.SupportedCount} Precision=${judged.JudgedPrecision} | Concepts=${judged.ConceptSupportedCount}/${judged.ConceptJudgedCount ?? judged.ConceptEvaluatedCount} (${String(judged.ConceptJudgedPrecision ?? 'n/a')}) | Edges=${judged.EdgeSupportedCount}/${judged.EdgeJudgedCount ?? judged.EdgeEvaluatedCount} (${String(judged.EdgeJudgedPrecision ?? 'n/a')}) | Cost=$${judged.TotalJudgeCostUSD}`,
        );
    }

    console.log(`\n=== CANON WAVE 1B BASELINE RUN COMPLETE! Total Spend This Run: $${totalSpendUSD.toFixed(6)} ===`);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('BASELINE FAILED:', err);
        process.exit(1);
    });
