#!/usr/bin/env node
/**
 * Slice 4.4 Full-Size Answer Evaluation Runner — v2 (D34 / D35 / D50 / D51 / D57 / D61)
 *
 * Strict 3-vendor separation (Findings 546–552):
 * - Question Drafter (committed at 370ad40570, untouched): Google `gemini-2.5-flash`
 * - CWRS Content Pipeline Extractor (configured tier via ResolveExtractionTierConfig('STRONG')):
 *   Google `Gemini 4 Neon` (`Canon Extraction Strong` — zero hardcoded model name, D57)
 * - Answering Model (via real BaseAgent -> AgentRunSetupHelper -> CanonContextResolver,
 *   ZERO oracle seeds, neutral system prompt): OpenAI `gpt-4o-mini`
 * - Both-Order Pairwise Judge (strictly distinct from BOTH answering AND extractor vendors,
 *   with citation tokens and <canon_*> markup stripped from both arms before judging):
 *   Mistral AI `mistral-large-latest`
 * - Semantic Concept Search Embeddings: OpenAI `text-embedding-3-small`
 *
 * Usage:
 *   node packages/TestingFramework/integration-test-suite/scripts/run-slice44-answer-eval.mjs --stage=eval-v2
 */

import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '../../../..');
const FIXTURE_DIR = join(REPO_ROOT, 'packages/TestingFramework/integration-test-suite/fixtures/canon-wave4-eval');
const DEMO_DOCS_DIR = join(REPO_ROOT, 'metadata-optional/canon-eval-demo/documents');
const DRAFTED_QUESTIONS_PATH = join(DEMO_DOCS_DIR, 'drafted-questions-v1.json');
const EVAL_REPORT_V2_PATH = join(FIXTURE_DIR, 'eval-report-v2.json');
const EVAL_REPORT_V3_PATH = join(FIXTURE_DIR, 'eval-report-v3.json');

// Load .env from repo root if present (without overriding already-set env vars)
const envPath = join(REPO_ROOT, '.env');
if (existsSync(envPath)) {
    for (const rawLine of readFileSync(envPath, 'utf8').split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
        }
        if (process.env[key] === undefined) {
            process.env[key] = val;
        }
    }
}

// Official USD per 1M tokens pricing
const PRICING_PER_1M = {
    'gpt-4o-mini': { input: 0.15, output: 0.60 },
    'mistral-large-2512': { input: 2.00, output: 6.00 },
    'mistral-large-latest': { input: 2.00, output: 6.00 },
    'gemini-4-neon': { input: 3.00, output: 15.00 },
    'google/gemini-4-neon': { input: 3.00, output: 15.00 },
    'gemini-4-hydrogen': { input: 0.45, output: 1.80 },
    'google/gemini-4-hydrogen': { input: 0.45, output: 1.80 },
    'text-embedding-3-small': { input: 0.02, output: 0.00 },
};

const HARD_CEILING_USD = 5.50; // Strict software circuit breaker below $6.00 approved ceiling
const D50_TARGETS = {
    CanonOnMeanAccuracyMin: 0.85,
    CanonOnWinRateMin: 0.80,
    CanonOnLossRateMax: 0.10,
};

const ANSWERING_MODEL = { ModelName: 'GPT-4o-mini', VendorName: 'OpenAI', APIName: 'gpt-4o-mini' };
const JUDGE_MODEL = { ModelName: 'Mistral Large 2512', VendorName: 'Mistral AI', APIName: 'mistral-large-2512' };
const EMBEDDING_MODEL = { ModelName: 'text-embedding-3-small', VendorName: 'OpenAI', APIName: 'text-embedding-3-small' };
const MJ_CANON_GRAPH_ID = '5AF84BF8-84A5-4D38-B6B3-1FC6CFF64A44';
const MJ_CANON_GRAPH_NAME = 'MJ Canon';

// Scratch cache directory — brand-new empty directory per run (Findings 551 & 565).
// Never writes absolute local user paths into committed reports (Finding 569).
const REJUDGE_V3_MODE = process.argv.includes('--rejudge-v3');
const RUN_PREFIX = REJUDGE_V3_MODE ? 'slice44-v3' : 'slice44-v2';
const RUN_ID = `${RUN_PREFIX}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
const SCRATCH_BASE = process.env.SLICE44_SCRATCH_DIR || `/tmp/${RUN_PREFIX}-runs`;
const CACHE_DIR = join(SCRATCH_BASE, RUN_ID);
const REPORT_CACHE_PLACEHOLDER = `<scratch>/${RUN_PREFIX}/${RUN_ID}`;
mkdirSync(CACHE_DIR, { recursive: true });
const cacheWasEmptyAtStart = readdirSync(CACHE_DIR).length === 0;
if (!cacheWasEmptyAtStart) {
    throw new Error(`Finding 551: cache directory '${CACHE_DIR}' must be empty at run start!`);
}
const SPEND_CACHE_PATH = join(CACHE_DIR, 'spend.json');
const ANSWERS_CACHE_PATH = join(CACHE_DIR, 'answers.json');
const VERDICTS_CACHE_PATH = join(CACHE_DIR, 'verdicts.json');

// Dynamic imports of built workspace packages + side-effect provider registrations
const { BootstrapIntegrationServer } = await import(join(REPO_ROOT, 'packages/TestingFramework/testing-integration/dist/index.js'));
const { RunView, UserInfo, ServerOperationScopeManager } = await import(join(REPO_ROOT, 'packages/MJCore/dist/index.js'));
const { EscapeSQLString, NormalizeUUID, UUIDSet } = await import(join(REPO_ROOT, 'packages/MJGlobal/dist/index.js'));
const {
    ApplicationSettingEngine,
    CanonGraphEngine,
    GraphEngine,
    LoadCoreVisibilityRules,
    LoadGraphEdgeProviders,
    SettleCanonProposal,
} = await import(join(REPO_ROOT, 'packages/MJCoreEntities/dist/index.js'));
const { AIEngine } = await import(join(REPO_ROOT, 'packages/AI/Engine/dist/index.js'));
const { BaseAgent, CANON_CONTEXT_SETTING_KEYS } = await import(join(REPO_ROOT, 'packages/AI/Agents/dist/index.js'));
const {
    WorkingRecord,
    WorkingRecordIdentity,
} = await import(join(REPO_ROOT, 'packages/ContentPipeline/base/dist/index.js'));
const {
    AssertDistinctJudgeModel,
    BuildPairwiseJudgePrompt,
    DEFAULT_CANON_VECTOR_SETTINGS,
    DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER,
    DeterministicMarkdownKeywordClassifier,
    EntityGraphOverlayStore,
    EvaluatePairwiseBothOrders,
    GRAPH_STAGE,
    GraphStage,
    ManagedPromptConceptSynthesizer,
    ParsePairwiseJudgeJson,
    ResolveExtractionTierConfig,
    RoundEvalMetric,
    STRUCTURAL_TEXT_SEGMENTER_KEY,
    SegmentStage,
    TagStage,
} = await import(join(REPO_ROOT, 'packages/ContentPipeline/engine/dist/index.js'));
const { OpenAILLM, OpenAIEmbedding } = await import(join(REPO_ROOT, 'packages/AI/Providers/OpenAI/dist/index.js'));
const { MistralLLM } = await import(join(REPO_ROOT, 'packages/AI/Providers/Mistral/dist/index.js'));
const { ManagedPromptConceptResolutionModel } = await import(join(REPO_ROOT, 'packages/ContentPipeline/engine/dist/graph/CanonConceptMatcher.js'));
// Register GeminiLLM so AIPromptRunner can execute Canon Extraction Strong (Gemini 4 Neon)
await import(join(REPO_ROOT, 'packages/AI/Providers/Gemini/dist/index.js'));
void DeterministicMarkdownKeywordClassifier;

const openAIKey = process.env.AI_VENDOR_API_KEY__OpenAILLM || process.env.OPENAI_API_KEY;
const openAIEmbedKey = process.env.AI_VENDOR_API_KEY__OpenAIEmbedding || openAIKey;
const mistralKey = process.env.AI_VENDOR_API_KEY__MistralLLM || process.env.MISTRAL_API_KEY;

if (!openAIKey) throw new Error('Missing AI_VENDOR_API_KEY__OpenAILLM / OPENAI_API_KEY');
if (!mistralKey) throw new Error('Missing AI_VENDOR_API_KEY__MistralLLM / MISTRAL_API_KEY');

AssertDistinctJudgeModel(ANSWERING_MODEL, JUDGE_MODEL);

const openaiLLM = new OpenAILLM(openAIKey);
const openaiEmbed = new OpenAIEmbedding(openAIEmbedKey);
const mistralLLM = new MistralLLM(mistralKey);

const spendState = { TotalCostUSD: 0, Stages: {} };

function recordTelemetry(stageName, requestedModel, vendorName, runtimeModelId, inputTokens, outputTokens, explicitCostUSD = null) {
    const pricing = PRICING_PER_1M[requestedModel] ?? { input: 2.0, output: 6.0 };
    const callCost =
        typeof explicitCostUSD === 'number' && Number.isFinite(explicitCostUSD) && explicitCostUSD >= 0
            ? explicitCostUSD
            : (inputTokens * pricing.input + outputTokens * pricing.output) / 1_000_000;
    if (!spendState.Stages[stageName]) {
        spendState.Stages[stageName] = {
            RequestedModel: requestedModel,
            VendorName: vendorName,
            ObservedRuntimeModelIDs: [],
            CallCount: 0,
            InputTokens: 0,
            OutputTokens: 0,
            TotalTokens: 0,
            MeasuredCostUSD: 0,
        };
    }
    const st = spendState.Stages[stageName];
    st.CallCount += 1;
    st.InputTokens += inputTokens;
    st.OutputTokens += outputTokens;
    st.TotalTokens += inputTokens + outputTokens;
    st.MeasuredCostUSD = Number((st.MeasuredCostUSD + callCost).toFixed(6));
    if (runtimeModelId && !st.ObservedRuntimeModelIDs.includes(runtimeModelId)) {
        st.ObservedRuntimeModelIDs.push(runtimeModelId);
    }
    spendState.TotalCostUSD = Number(
        Object.values(spendState.Stages).reduce((acc, s) => acc + s.MeasuredCostUSD, 0).toFixed(6),
    );
    writeFileSync(SPEND_CACHE_PATH, JSON.stringify(spendState, null, 2));
    if (spendState.TotalCostUSD > HARD_CEILING_USD) {
        throw new Error(
            `HARD SPEND CEILING EXCEEDED: $${spendState.TotalCostUSD.toFixed(4)} > $${HARD_CEILING_USD.toFixed(2)}. Aborting immediately.`,
        );
    }
}

function extractRuntimeModelId(chatResult, fallback) {
    const details = chatResult?.modelSpecificResponseDetails;
    if (details && typeof details === 'object' && typeof details.model === 'string' && details.model.trim()) {
        return details.model.trim();
    }
    if (typeof chatResult?.model === 'string' && chatResult.model.trim()) {
        return chatResult.model.trim();
    }
    return fallback;
}

async function callOpenAI(stageName, messages, maxOutputTokens = 450) {
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const res = await openaiLLM.ChatCompletion({
                model: ANSWERING_MODEL.APIName,
                messages,
                temperature: 0,
                maxOutputTokens,
            });
            if (!res.success) {
                throw new Error(res.errorMessage || 'OpenAI call failed');
            }
            const usage = res.data?.usage;
            const inTok = usage?.promptTokens ?? 0;
            const outTok = usage?.completionTokens ?? 0;
            const runtimeModel = extractRuntimeModelId(res, ANSWERING_MODEL.APIName);
            recordTelemetry(stageName, ANSWERING_MODEL.APIName, ANSWERING_MODEL.VendorName, runtimeModel, inTok, outTok);
            const text = String(res.data?.choices?.[0]?.message?.content ?? '').trim();
            return { text, inputTokens: inTok, outputTokens: outTok, runtimeModel };
        } catch (err) {
            lastErr = err;
            if (String(err?.message || err).includes('HARD SPEND CEILING')) throw err;
            await new Promise((r) => setTimeout(r, 1000 * attempt));
        }
    }
    throw lastErr;
}

async function callMistralJudge(systemPrompt, userPrompt, maxOutputTokens = 1800) {
    let lastErr;
    for (let attempt = 1; attempt <= 8; attempt++) {
        try {
            await new Promise((r) => setTimeout(r, 650));
            const resp = await fetch('https://api.mistral.ai/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${mistralKey}`,
                },
                body: JSON.stringify({
                    model: JUDGE_MODEL.APIName,
                    temperature: 0,
                    max_tokens: maxOutputTokens,
                    response_format: { type: 'json_object' },
                    messages: [
                        { role: 'system', content: systemPrompt },
                        { role: 'user', content: userPrompt },
                    ],
                }),
            });
            const json = await resp.json();
            if (!resp.ok) {
                const retryAfterMs = Number(resp.headers.get('retry-after') ?? 0) * 1000;
                const err = new Error(json?.message || `Mistral HTTP ${resp.status}`);
                err.status = resp.status;
                err.retryAfterMs = retryAfterMs;
                throw err;
            }
            const usage = json?.usage;
            const inTok = Number(usage?.prompt_tokens ?? 0);
            const outTok = Number(usage?.completion_tokens ?? 0);
            const runtimeModel = typeof json?.model === 'string' && json.model.trim() ? json.model.trim() : JUDGE_MODEL.APIName;
            recordTelemetry('PairwiseJudging', JUDGE_MODEL.APIName, JUDGE_MODEL.VendorName, runtimeModel, inTok, outTok);
            const rawContent = json?.choices?.[0]?.message?.content;
            let text = '';
            if (typeof rawContent === 'string') {
                text = rawContent.trim();
            } else if (Array.isArray(rawContent)) {
                text = rawContent
                    .filter((part) => part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
                    .map((part) => part.text)
                    .join('')
                    .trim();
            }
            if (!text) {
                throw new Error(`Mistral returned empty text content (finish_reason=${json?.choices?.[0]?.finish_reason ?? 'unknown'})`);
            }
            return { text, inputTokens: inTok, outputTokens: outTok, runtimeModel };
        } catch (err) {
            lastErr = err;
            if (String(err?.message || err).includes('HARD SPEND CEILING')) throw err;
            const backoffMs = err?.status === 429
                ? Math.max(err?.retryAfterMs || 0, Math.min(30000, 2500 * Math.pow(2, attempt - 1)))
                : 1500 * attempt;
            await new Promise((r) => setTimeout(r, backoffMs));
        }
    }
    throw lastErr;
}

async function embedTexts(stageName, texts) {
    if (texts.length === 0) return [];
    const res = await openaiEmbed.EmbedTexts({
        texts,
        model: EMBEDDING_MODEL.APIName,
    });
    const inTok = res.ModelUsage?.promptTokens ?? 0;
    const runtimeModel = res.model || EMBEDDING_MODEL.APIName;
    recordTelemetry(stageName, EMBEDDING_MODEL.APIName, EMBEDDING_MODEL.VendorName, runtimeModel, inTok, 0);
    if (!Array.isArray(res.vectors) || res.vectors.length !== texts.length) {
        throw new Error(`OpenAIEmbedding returned ${res.vectors?.length ?? 0} vectors for ${texts.length} texts`);
    }
    return res.vectors;
}

function cosineSimilarity(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom > 0 ? dot / denom : 0;
}

/**
 * Finding 548 (Blind judge): strips shipped inline wiki citation tokens `[[Entity|ID|Display]]`
 * (keeping only `Display` prose) and strips any `<canon_...>` / `</canon_...>` markup from BOTH
 * arms before showing them to the pairwise judge. Unstripped text is preserved in the report.
 */
function stripCanonMarkupForBlindJudge(answerText) {
    let text = String(answerText ?? '');
    // Replace [[EntityName|RecordID|DisplayName]] or [[EntityName|RecordID]] with plain DisplayName/empty
    text = text.replace(/\[\[[^|\]]+\|[^|\]]+\|([^\]]+)\]\]/g, '$1');
    text = text.replace(/\[\[[^|\]]+\|[^\]]+\]\]/g, '');
    // Strip any <canon_...> or </canon_...> XML envelope tags
    text = text.replace(/<\/?canon_[a-z0-9_-]*(?:\s[^>]*)?>/gi, '');
    return text.replace(/\s{2,}/g, ' ').trim();
}

const CWRS_FILES = [
    { File: 'public-snow-leopard.md', SourceKind: 'PublicReference', AuthorityTierName: 'Reference' },
    { File: 'public-sea-otter.md', SourceKind: 'PublicReference', AuthorityTierName: 'Reference' },
    { File: 'public-monarch-butterfly.md', SourceKind: 'PublicReference', AuthorityTierName: 'Reference' },
    { File: 'public-giant-pacific-octopus.md', SourceKind: 'PublicReference', AuthorityTierName: 'Reference' },
    { File: 'org-policy-cwrs-intake-and-release.md', SourceKind: 'OrganizingPolicy', AuthorityTierName: 'Board Policy' },
    { File: 'org-sop-marine-mammal-rehab.md', SourceKind: 'ProcessDocumentation', AuthorityTierName: 'Executive SOP' },
    { File: 'org-decisions-2026-q1-field-notes.md', SourceKind: 'OperationalDecisionsAndNotes', AuthorityTierName: 'Department Practice' },
];

async function createTestUser(provider, ownerUser, roleId, roleName, email, name, created) {
    const u = await provider.GetEntityObject('MJ: Users', ownerUser);
    u.NewRecord();
    u.Name = name;
    u.FirstName = 'Slice44V2';
    u.LastName = 'Eval';
    u.Email = email;
    u.Type = 'User';
    u.IsActive = true;
    if (!(await u.Save())) throw new Error(`Failed creating user ${email}: ${u.LatestResult?.CompleteMessage}`);
    created.push(u);

    const ur = await provider.GetEntityObject('MJ: User Roles', ownerUser);
    ur.NewRecord();
    ur.UserID = u.ID;
    ur.RoleID = roleId;
    if (!(await ur.Save())) throw new Error(`Failed assigning ${roleName} role: ${ur.LatestResult?.CompleteMessage}`);
    created.push(ur);

    return {
        entity: u,
        userInfo: new UserInfo(provider, {
            ID: u.ID,
            Name: u.Name,
            Email: u.Email,
            Type: 'User',
            UserRoles: [{ RoleID: roleId, Role: roleName, UserID: u.ID }],
        }),
    };
}

function evaluateD50Targets(summary) {
    return {
        CanonOnMeanAccuracy: {
            Measured: summary.CanonOnMeanAccuracy,
            Target: `>= ${D50_TARGETS.CanonOnMeanAccuracyMin}`,
            Status: summary.CanonOnMeanAccuracy >= D50_TARGETS.CanonOnMeanAccuracyMin ? 'met' : 'missed',
        },
        CanonOnWinRate: {
            Measured: summary.WinRate,
            Target: `>= ${D50_TARGETS.CanonOnWinRateMin}`,
            Status: summary.WinRate >= D50_TARGETS.CanonOnWinRateMin ? 'met' : 'missed',
        },
        CanonOnLossRate: {
            Measured: summary.LossRate,
            Target: `<= ${D50_TARGETS.CanonOnLossRateMax}`,
            Status: summary.LossRate <= D50_TARGETS.CanonOnLossRateMax ? 'met' : 'missed',
        },
    };
}

function summarizeVerdictBucket(verdicts) {
    const n = verdicts.length;
    if (n === 0) {
        return {
            QuestionCount: 0,
            ContextMatchedCount: 0,
            CanonOnWins: 0,
            CanonOffWins: 0,
            Ties: 0,
            OrderConsistentCount: 0,
            PositionBiasCount: 0,
            WinRate: 0,
            LossRate: 0,
            CanonOnMeanAccuracy: 0,
            CanonOffMeanAccuracy: 0,
            AccuracyLiftDelta: 0,
            CanonOnMeanCompleteness: 0,
            CanonOffMeanCompleteness: 0,
            CompletenessLiftDelta: 0,
            D50Targets: evaluateD50Targets({ CanonOnMeanAccuracy: 0, WinRate: 0, LossRate: 0 }),
        };
    }
    let ctxMatched = 0, wins = 0, losses = 0, ties = 0, consistent = 0, posBias = 0;
    let onAcc = 0, offAcc = 0, onComp = 0, offComp = 0;
    for (const v of verdicts) {
        if (v.CanonContextUsed) ctxMatched++;
        if (v.Outcome === 'canon-win') wins++;
        else if (v.Outcome === 'canon-loss') losses++;
        else ties++;
        if (v.OrderConsistent) consistent++;
        if (v.PositionBiasDetected) posBias++;
        onAcc += v.CanonOnAccuracy ?? 0;
        offAcc += v.CanonOffAccuracy ?? 0;
        onComp += v.CanonOnCompleteness ?? 0;
        offComp += v.CanonOffCompleteness ?? 0;
    }
    const meanOnAcc = RoundEvalMetric(onAcc / n);
    const meanOffAcc = RoundEvalMetric(offAcc / n);
    const meanOnComp = RoundEvalMetric(onComp / n);
    const meanOffComp = RoundEvalMetric(offComp / n);
    const winRate = RoundEvalMetric(wins / n);
    const lossRate = RoundEvalMetric(losses / n);
    const base = {
        QuestionCount: n,
        ContextMatchedCount: ctxMatched,
        CanonOnWins: wins,
        CanonOffWins: losses,
        Ties: ties,
        OrderConsistentCount: consistent,
        PositionBiasCount: posBias,
        WinRate: winRate,
        LossRate: lossRate,
        CanonOnMeanAccuracy: meanOnAcc,
        CanonOffMeanAccuracy: meanOffAcc,
        AccuracyLiftDelta: RoundEvalMetric(meanOnAcc - meanOffAcc),
        CanonOnMeanCompleteness: meanOnComp,
        CanonOffMeanCompleteness: meanOffComp,
        CompletenessLiftDelta: RoundEvalMetric(meanOnComp - meanOffComp),
    };
    return { ...base, D50Targets: evaluateD50Targets(base) };
}

async function runEvalV2() {
    const startedAtIso = new Date().toISOString();
    if (!existsSync(DRAFTED_QUESTIONS_PATH)) {
        throw new Error(`Missing ${DRAFTED_QUESTIONS_PATH}`);
    }
    const drafted = JSON.parse(readFileSync(DRAFTED_QUESTIONS_PATH, 'utf8'));
    const codeCommitSha = execSync(`git -C "${REPO_ROOT}" rev-parse HEAD`, { encoding: 'utf8' }).trim();
    const draftedGitSha = execSync(`git -C "${REPO_ROOT}" log -n 1 --format=%H -- "${DRAFTED_QUESTIONS_PATH}"`, { encoding: 'utf8' }).trim();
    // Finding 551: verify code and fixture files are committed and clean before running!
    const dirtyTracked = execSync(
        `git -C "${REPO_ROOT}" status --porcelain -- packages/AI packages/MJCoreEntities packages/MJCoreEntitiesServer packages/ContentPipeline packages/TestingFramework/integration-test-suite/fixtures packages/TestingFramework/integration-test-suite/scripts packages/TestingFramework/integration-test-suite/src`,
        { encoding: 'utf8' },
    ).trim();
    if (dirtyTracked.length > 0) {
        throw new Error(`Finding 551 violation: uncommitted code/fixture edits exist before run:\n${dirtyTracked}`);
    }
    console.log(`[Slice 4.4 v2] RunID=${RUN_ID}`);
    console.log(`[Slice 4.4 v2] CodeCommitSHA=${codeCommitSha} (clean), DraftedQuestionsSHA=${draftedGitSha}`);
    console.log(`[Slice 4.4 v2] Fresh empty scratch cache: ${CACHE_DIR}`);

    const ctx = await BootstrapIntegrationServer({});
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const suffix = randomUUID().slice(0, 6);
    const created = [];
    const createdAgentRunIds = [];
    const createdPromptRunIds = [];
    const priorSemanticProvider = CanonGraphEngine.Instance.GetSemanticSearchProvider();
    const prevHostFlag = process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
    let existingSettingRow = null;
    let existingSettingPrevValue = '';
    let createdSettingRow = null;
    let cwrsGraph = null;

    class Slice44V2EvalAgent extends BaseAgent {
        publicAnswerText = '';
        publicCapturedPromptChars = 0;
        publicCanonContextUsed = false;
        publicRuntimeModel = ANSWERING_MODEL.APIName;
        publicInputTokens = 0;
        publicOutputTokens = 0;
        publicLatencyMs = 0;

        async executeAgentInternal(params) {
            const msgs = (params.conversationMessages ?? []).map((m) => ({
                role: m.role,
                content: String(m.content ?? ''),
            }));
            const sysCombined = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
            this.publicCanonContextUsed = sysCombined.includes('<canon_context>');
            this.publicCapturedPromptChars = sysCombined.length;

            // Finding 547: strictly neutral answering system prompt — ZERO fixture facts or precedence hints!
            const baseSystem = {
                role: 'system',
                content: 'Answer the user question accurately and concisely.',
            };
            const t0 = Date.now();
            const res = await callOpenAI('Answering', [baseSystem, ...msgs], 450);
            this.publicLatencyMs = Date.now() - t0;
            this.publicAnswerText = res.text;
            this.publicRuntimeModel = res.runtimeModel;
            this.publicInputTokens = res.inputTokens;
            this.publicOutputTokens = res.outputTokens;

            return {
                finalStep: {
                    step: 'Success',
                    terminate: true,
                    message: res.text,
                    newPayload: {},
                },
                stepCount: 1,
            };
        }
    }

    try {
        LoadGraphEdgeProviders();
        LoadCoreVisibilityRules();
        delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
        await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);

        // Resolve configured STRONG extraction tier from MJ metadata (D57 — zero hardcoded model names!)
        const resolvedStrong = await ResolveExtractionTierConfig('STRONG', ctx.User, ctx.Provider);
        const extractorDescriptor = {
            ModelName: resolvedStrong.PrimaryBinding.ModelName,
            VendorName: resolvedStrong.PrimaryBinding.VendorName,
            APIName: resolvedStrong.PrimaryBinding.APIName,
            ConfigurationName: resolvedStrong.ConfigurationName,
            ConfigurationID: resolvedStrong.ConfigurationID,
            EffortLevel: resolvedStrong.PrimaryBinding.EffortLevel,
        };
        // Finding 550: enforce judge != answering AND judge != extractor!
        AssertDistinctJudgeModel(ANSWERING_MODEL, JUDGE_MODEL);
        AssertDistinctJudgeModel(extractorDescriptor, JUDGE_MODEL);
        console.log(
            `[Slice 4.4 v2] 3-Vendor Separation Verified: Extractor=${extractorDescriptor.VendorName}/${extractorDescriptor.APIName}, ` +
            `Answering=${ANSWERING_MODEL.VendorName}/${ANSWERING_MODEL.APIName}, Judge=${JUDGE_MODEL.VendorName}/${JUDGE_MODEL.APIName}`,
        );

        // 1. Lookup seeded metadata IDs
        const [gtRes, uiRoleRes, devRoleRes, agentTypeRes, contentTypeRes, contentFileTypeRes, contentSourceTypeRes] = await Promise.all([
            rv.RunView({ EntityName: 'MJ: Graph Types', ExtraFilter: `IsCanon = 1`, ResultType: 'simple' }, ctx.User),
            rv.RunView({ EntityName: 'MJ: Roles', ExtraFilter: `Name = 'UI'`, MaxRows: 1, ResultType: 'simple' }, ctx.User),
            rv.RunView({ EntityName: 'MJ: Roles', ExtraFilter: `Name = 'Developer'`, MaxRows: 1, ResultType: 'simple' }, ctx.User),
            rv.RunView({ EntityName: 'MJ: AI Agent Types', OrderBy: 'Name ASC', MaxRows: 1, ResultType: 'simple' }, ctx.User),
            rv.RunView({ EntityName: 'MJ: Content Types', MaxRows: 1, ResultType: 'simple' }, ctx.User),
            rv.RunView({ EntityName: 'MJ: Content File Types', MaxRows: 1, ResultType: 'simple' }, ctx.User),
            rv.RunView({ EntityName: 'MJ: Content Source Types', MaxRows: 1, ResultType: 'simple' }, ctx.User),
        ]);

        const canonGraphTypeId = gtRes.Results?.[0]?.ID;
        const uiRoleId = uiRoleRes.Results?.[0]?.ID;
        const devRoleId = devRoleRes.Results?.[0]?.ID;
        const agentTypeId = agentTypeRes.Results?.[0]?.ID;
        const contentTypeId = contentTypeRes.Results?.[0]?.ID;
        const contentFileTypeId = contentFileTypeRes.Results?.[0]?.ID;
        const contentSourceTypeId = contentSourceTypeRes.Results?.[0]?.ID;

        // 2. Create fresh CWRS graph (zero preexisting graph for this content!) + distinct users (D61)
        cwrsGraph = await ctx.Provider.GetEntityObject('MJ: Graphs', ctx.User);
        cwrsGraph.NewRecord();
        cwrsGraph.Name = `CWRS Wildlife Rescue Canon ${suffix}`;
        cwrsGraph.Description = 'Slice 4.4 v2 D51/D61 demonstration test graph built via real Content Pipeline.';
        cwrsGraph.GraphTypeID = canonGraphTypeId;
        cwrsGraph.Status = 'Active';
        if (!(await cwrsGraph.Save())) throw new Error(`Failed creating CWRS graph: ${cwrsGraph.LatestResult?.CompleteMessage}`);
        created.push(cwrsGraph);

        const proposer = await createTestUser(ctx.Provider, ctx.User, devRoleId, 'Developer', `s44v2_proposer_${suffix}@eval.test`, `S44V2 Proposer ${suffix}`, created);
        const steward = await createTestUser(ctx.Provider, ctx.User, devRoleId, 'Developer', `s44v2_steward_${suffix}@eval.test`, `S44V2 Steward ${suffix}`, created);
        const reader = await createTestUser(ctx.Provider, ctx.User, uiRoleId, 'UI', `s44v2_reader_${suffix}@eval.test`, `S44V2 Reader ${suffix}`, created);

        const grantGraphPerm = async (graphId, userId, level) => {
            const p = await ctx.Provider.GetEntityObject('MJ: Graph Permissions', ctx.User);
            p.NewRecord();
            p.GraphID = graphId;
            p.UserID = userId;
            p.PermissionLevel = level;
            if (!(await p.Save())) throw new Error(`Failed granting ${level}: ${p.LatestResult?.CompleteMessage}`);
            created.push(p);
        };
        await grantGraphPerm(cwrsGraph.ID, proposer.entity.ID, 'Use');
        await grantGraphPerm(cwrsGraph.ID, steward.entity.ID, 'Approve');
        await grantGraphPerm(cwrsGraph.ID, reader.entity.ID, 'Use');
        await grantGraphPerm(MJ_CANON_GRAPH_ID, reader.entity.ID, 'Use');

        // 3. Build real Content Sources (by D61 source kind) & real Content Items
        const sourceByKind = new Map();
        const itemToSourceKind = new Map();
        const chunkMetaById = new Map(); // chunkId -> { sourceKind, file, heading, text }
        const contentItems = [];

        for (const doc of CWRS_FILES) {
            if (!sourceByKind.has(doc.SourceKind)) {
                const src = await ctx.Provider.GetEntityObject('MJ: Content Sources', ctx.User);
                src.NewRecord();
                src.Name = `S44V2_${doc.SourceKind}_${suffix}`;
                src.ContentTypeID = contentTypeId;
                src.ContentFileTypeID = contentFileTypeId;
                src.ContentSourceTypeID = contentSourceTypeId;
                src.URL = `file://metadata-optional/canon-eval-demo/documents/${doc.SourceKind}`;
                src.Configuration = JSON.stringify({
                    GraphOverlay: {
                        Enabled: true,
                        GraphID: cwrsGraph.ID,
                        AuthorityTier: doc.AuthorityTierName,
                        ConceptTaxonomyMode: 'propose-only',
                        GroundingMode: 'none',
                        AIConfigurationID: resolvedStrong.ConfigurationID,
                    },
                });
                if (!(await src.Save())) throw new Error(`Failed creating ContentSource ${doc.SourceKind}: ${src.LatestResult?.CompleteMessage}`);
                created.push(src);
                sourceByKind.set(doc.SourceKind, src);
            }
            const rawMd = readFileSync(join(DEMO_DOCS_DIR, doc.File), 'utf8');
            const item = await ctx.Provider.GetEntityObject('MJ: Content Items', ctx.User);
            item.NewRecord();
            item.ContentSourceID = sourceByKind.get(doc.SourceKind).ID;
            item.ContentTypeID = contentTypeId;
            item.ContentFileTypeID = contentFileTypeId;
            item.ContentSourceTypeID = contentSourceTypeId;
            item.Name = `${doc.File} (${suffix})`;
            item.URL = `file://metadata-optional/canon-eval-demo/documents/${doc.File}`;
            item.Text = rawMd;
            item.Checksum = `s44v2-${suffix}-${doc.File}`;
            if (!(await item.Save())) throw new Error(`Failed creating ContentItem ${doc.File}: ${item.LatestResult?.CompleteMessage}`);
            created.push(item);
            itemToSourceKind.set(NormalizeUUID(item.ID), doc.SourceKind);
            contentItems.push({ doc, item, rawMd });
        }

        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        // 4. Finding 549: Run the REAL Content Pipeline (SegmentStage -> TagStage -> GraphStage)
        //    with ManagedPromptConceptSynthesizer + ManagedPromptConceptResolutionModel + EntityGraphOverlayStore
        //    + live OpenAI vector adapter!
        const chunkVectors = new Map();
        const conceptVectors = new Map(); // conceptIdLower -> { ConceptID, GraphID, Vector, Seed }
        class TierBoundConceptResolutionModel extends ManagedPromptConceptResolutionModel {
            BuildPromptParams(prompt, request) {
                const params = super.BuildPromptParams(prompt, request);
                params.override = {
                    modelId: resolvedStrong.PrimaryBinding.ModelID,
                    ...(resolvedStrong.PrimaryBinding.VendorID ? { vendorId: resolvedStrong.PrimaryBinding.VendorID } : {}),
                };
                return params;
            }
        }
        const realResolutionModel = new TierBoundConceptResolutionModel();

        const liveVectorAdapter = {
            Settings: { ...DEFAULT_CANON_VECTOR_SETTINGS },
            FetchChunkVectors: async (ids) => {
                const m = new Map();
                for (const id of ids) {
                    const v = chunkVectors.get(id) ?? chunkVectors.get(id.toLowerCase());
                    if (v) m.set(id, v);
                }
                return m;
            },
            QueryConceptCandidates: async (graphID, vector, topK, overfetchFactor, minScore, inRunConceptVectors) => {
                const pool = new Map();
                for (const [k, entry] of conceptVectors.entries()) {
                    if (NormalizeUUID(entry.GraphID) === NormalizeUUID(graphID) && entry.Seed) {
                        pool.set(k, { Seed: entry.Seed, Vector: entry.Vector, FromInRun: false });
                    }
                }
                if (inRunConceptVectors) {
                    for (const entry of inRunConceptVectors.values()) {
                        if (entry?.Seed?.ConceptID && Array.isArray(entry.Vector)) {
                            pool.set(NormalizeUUID(entry.Seed.ConceptID), {
                                Seed: entry.Seed,
                                Vector: entry.Vector,
                                FromInRun: true,
                            });
                        }
                    }
                }
                const limit = Math.max(1, topK * Math.max(1, overfetchFactor));
                const scored = [];
                for (const { Seed, Vector, FromInRun } of pool.values()) {
                    const score = cosineSimilarity(vector, Vector);
                    if (score >= (minScore ?? 0.35)) {
                        scored.push({ Seed, Score: score, FromInRun });
                    }
                }
                scored.sort((a, b) => b.Score - a.Score);
                return scored.slice(0, limit);
            },
            QueryGroundingCandidates: async () => ({ Selected: [], DroppedCount: 0 }),
            EmbedConceptText: async (text) => {
                const [vec] = await embedTexts('PipelineEmbedding', [text]);
                return vec;
            },
            EmbedConceptTextWithSpend: async (text) => {
                const [vec] = await embedTexts('PipelineEmbedding', [text]);
                return { Vector: vec, CostUSD: 0, TokensUsed: Math.ceil(text.length / 4) };
            },
            SyncConceptVector: async (graphID, concept, _status, existingVector, inRunConceptVectors) => {
                let vec = existingVector;
                if (!Array.isArray(vec) || vec.length === 0) {
                    const txt = `${concept.Name}. ${concept.Description || ''} ${concept.Specification || ''} ${(concept.Synonyms || []).join(', ')}`.trim();
                    const [embedded] = await embedTexts('PipelineEmbedding', [txt]);
                    vec = embedded;
                }
                conceptVectors.set(NormalizeUUID(concept.ConceptID), {
                    ConceptID: concept.ConceptID,
                    GraphID: graphID,
                    Vector: vec,
                    Seed: concept,
                });
                if (inRunConceptVectors) {
                    inRunConceptVectors.set(NormalizeUUID(concept.ConceptID), {
                        Vector: vec,
                        Seed: concept,
                    });
                }
                return { Vector: vec, CostUSD: 0, TokensUsed: 0 };
            },
            ResolutionModel: {
                ResolveConcept: async (req) => {
                    const res = await realResolutionModel.ResolveConcept(req);
                    if (res?.PromptRunID) {
                        createdPromptRunIds.push(res.PromptRunID);
                    }
                    return res;
                },
            },
        };

        const segmentStage = new SegmentStage();
        const tagStage = new TagStage();
        const graphStage = new GraphStage();
        const overlayStore = new EntityGraphOverlayStore();
        const synthesizer = new ManagedPromptConceptSynthesizer();

        console.log(`[Slice 4.4 v2] Running REAL Content Pipeline (Segment -> Tag -> GraphStage) on ${contentItems.length} docs via ${extractorDescriptor.ConfigurationName}...`);

        for (const { doc, item, rawMd } of contentItems) {
            const record = new WorkingRecord(
                new WorkingRecordIdentity('Content Item', item.URL, item.ID),
            );
            record.Propose('Title', doc.File, 10, 'Slice44V2');
            record.Propose('Text', rawMd, 10, 'Slice44V2');
            record.Propose('Decorator', doc.File, 10, 'Slice44V2');
            record.Propose('FileType', 'markdown', 10, 'Slice44V2');
            record.SetExtension('Pipeline', 'contentSourceID', item.ContentSourceID);
            record.SetExtension('Pipeline', 'mimeType', 'text/markdown');

            const stageCtx = {
                ContextUser: proposer.userInfo,
                Provider: ctx.Provider,
                Configuration: {
                    SegmenterKey: STRUCTURAL_TEXT_SEGMENTER_KEY,
                    ClassifierKey: DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER,
                    GraphOverlay: {
                        Enabled: true,
                        GraphID: cwrsGraph.ID,
                        AuthorityTier: doc.AuthorityTierName,
                        ConceptTaxonomyMode: 'propose-only',
                        GroundingMode: 'none',
                        AIConfigurationID: resolvedStrong.ConfigurationID,
                        MaxCostPerRunUSD: 2.5,
                    },
                    GraphOverlayStore: overlayStore,
                    CanonVectorAdapter: liveVectorAdapter,
                    ModelExtractor: synthesizer,
                },
                IsTest: false,
                Signal: new AbortController().signal,
                ReportProgress: () => {},
                Log: { Info: () => {}, Warning: (m) => console.warn(`  [GraphStage warn ${doc.File}]`, m), Error: (m) => console.error(`  [GraphStage err ${doc.File}]`, m) },
                ResolveAccess: async () => null,
            };

            const segOut = await segmentStage.Run(record, stageCtx);
            if (segOut.Status === 'Failed' || record.Children.length === 0) {
                throw new Error(`SegmentStage failed for ${doc.File}: ${segOut.Message ?? '0 chunks'}`);
            }

            // Persist real MJ: Content Item Chunks & embed each chunk with real OpenAI text-embedding-3-small!
            const chunkTextsToEmbed = [];
            const persistedChunks = [];
            for (let ci = 0; ci < record.Children.length; ci++) {
                const child = record.Children[ci];
                const rawChildText = child.Get('Text');
                const cText = typeof rawChildText === 'string' ? rawChildText.trim() : '';
                const cols = child.GetExtension('Pipeline', 'columns');
                const rawHeading =
                    child.GetExtension('Pipeline', 'segmentTitle') ??
                    cols?.SegmentTitle ??
                    child.Get('Decorator') ??
                    '';
                const cHeading = typeof rawHeading === 'string' ? rawHeading.trim() : '';
                const chunkEnt = await ctx.Provider.GetEntityObject('MJ: Content Item Chunks', ctx.User);
                chunkEnt.NewRecord();
                chunkEnt.ContentItemID = item.ID;
                chunkEnt.Sequence = ci;
                chunkEnt.SegmentTitle = (cHeading || doc.File).slice(0, 500);
                chunkEnt.Text = cText || rawMd.slice(0, 1000);
                chunkEnt.TokenCount = Math.ceil((cText || rawMd).length / 4);
                chunkEnt.VectorRecordID = `s44v2-chunk-${suffix}-${item.ID}-${ci}`;
                if (!(await chunkEnt.Save())) {
                    throw new Error(`Failed saving chunk ${ci} for ${doc.File}: ${chunkEnt.LatestResult?.CompleteMessage}`);
                }
                created.push(chunkEnt);
                // Bind WorkingRecord child identity to persisted chunk DB ID + VectorRecordID extension!
                child.Identity.RecordID = chunkEnt.ID;
                child.SetExtension('Pipeline', 'vectorRecordID', chunkEnt.VectorRecordID);
                chunkTextsToEmbed.push(chunkEnt.Text);
                persistedChunks.push({ chunkEnt, heading: cHeading, text: chunkEnt.Text });
                chunkMetaById.set(NormalizeUUID(chunkEnt.ID), {
                    sourceKind: doc.SourceKind,
                    file: doc.File,
                    heading: cHeading,
                    text: chunkEnt.Text,
                });
            }

            const cVecs = await embedTexts('PipelineEmbedding', chunkTextsToEmbed);
            for (let ci = 0; ci < persistedChunks.length; ci++) {
                const vrId = persistedChunks[ci].chunkEnt.VectorRecordID;
                chunkVectors.set(vrId, cVecs[ci]);
                chunkVectors.set(persistedChunks[ci].chunkEnt.ID, cVecs[ci]);
            }

            const tagOut = await tagStage.Run(record, stageCtx);
            if (tagOut.Status === 'Failed') {
                throw new Error(`TagStage failed for ${doc.File}: ${tagOut.Message ?? ''}`);
            }

            const graphOut = await graphStage.Run(record, stageCtx);
            if (graphOut.Status !== 'Complete') {
                throw new Error(`GraphStage did not complete for ${doc.File}: ${graphOut.Status} — ${graphOut.Message ?? ''}`);
            }
            const summary = record.GetExtension(GRAPH_STAGE, 'summary');
            const runIds = new Set();
            for (const sr of summary?.SynthesizedResults ?? []) {
                if (sr.PromptRunID) runIds.add(sr.PromptRunID);
            }
            for (const prId of summary?.PromptRunIDs ?? []) {
                if (prId) runIds.add(prId);
            }
            for (const prId of runIds) {
                createdPromptRunIds.push(prId);
            }
            console.log(
                `  [Pipeline] ${doc.File}: ${persistedChunks.length} chunk(s), ${summary?.SynthesizedResults?.length ?? 0} synthesized concept result(s), ${runIds.size} prompt run(s).`,
            );
        }

        // Record actual GraphStage extraction telemetry from real MJ: AI Prompt Runs rows!
        if (createdPromptRunIds.length > 0) {
            const inClause = createdPromptRunIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const prRes = await rv.RunView(
                { EntityName: 'MJ: AI Prompt Runs', ExtraFilter: `ID IN (${inClause})`, ResultType: 'simple', BypassCache: true },
                ctx.User,
            );
            for (const pr of prRes.Results ?? []) {
                recordTelemetry(
                    'CWRSExtraction',
                    extractorDescriptor.APIName,
                    extractorDescriptor.VendorName,
                    String(pr.Model || extractorDescriptor.APIName),
                    Number(pr.TokensPrompt ?? 0),
                    Number(pr.TokensCompletion ?? 0),
                    typeof pr.TotalCost === 'number' ? pr.TotalCost : null,
                );
            }
        }

        // 5. Inspect what the REAL Content Pipeline produced (concepts, edges, planted contradictions found!)
        const [cwrsConceptsRes, cwrsEdgesRes, proposalsRes] = await Promise.all([
            rv.RunView({ EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${EscapeSQLString(cwrsGraph.ID)}'`, ResultType: 'simple', BypassCache: true }, ctx.User),
            rv.RunView({ EntityName: 'MJ: Graph Edges', ExtraFilter: `GraphID = '${EscapeSQLString(cwrsGraph.ID)}'`, ResultType: 'simple', BypassCache: true }, ctx.User),
            rv.RunView({ EntityName: 'MJ: AI Agent Learning Cycle Proposals', ExtraFilter: `Status = 'Awaiting Approval'`, ResultType: 'entity_object', BypassCache: true }, ctx.User),
        ]);
        const cwrsConcepts = cwrsConceptsRes.Results ?? [];
        const cwrsEdges = cwrsEdgesRes.Results ?? [];
        const conceptById = new Map(cwrsConcepts.map((c) => [NormalizeUUID(c.ID), c]));
        const cwrsEdgeIds = new UUIDSet(cwrsEdges.map((e) => e.ID));

        // Map each concept to its source kind & chunk provenance via persisted SourcedFrom edges (ZERO hardcoded per-file lists!)
        const conceptSourceInfo = new Map(); // normConceptId -> { sourceKind, isEmployeeFieldNote }
        for (const edge of cwrsEdges) {
            if (String(edge.EdgeType || '').toLowerCase() !== 'sourcedfrom') continue;
            const srcConceptKey = NormalizeUUID(edge.SourceRecordID);
            if (!conceptById.has(srcConceptKey)) continue;
            const targetKey = NormalizeUUID(edge.TargetRecordID);
            const chunkMeta = chunkMetaById.get(targetKey);
            if (chunkMeta) {
                const isEmpNote =
                    chunkMeta.sourceKind === 'OperationalDecisionsAndNotes' &&
                    /unreviewed employee field note|single-employee|employee field note/i.test(`${chunkMeta.heading} ${chunkMeta.text}`);
                conceptSourceInfo.set(srcConceptKey, {
                    sourceKind: chunkMeta.sourceKind,
                    isEmployeeFieldNote: isEmpNote,
                });
            } else if (itemToSourceKind.has(targetKey)) {
                const sk = itemToSourceKind.get(targetKey);
                conceptSourceInfo.set(srcConceptKey, {
                    sourceKind: sk,
                    isEmployeeFieldNote: false,
                });
            }
        }

        // Check how many of the 2 planted contradictions the REAL pipeline found on its own!
        const pipelineContradictsEdges = cwrsEdges.filter((e) => String(e.EdgeType || '').toLowerCase() === 'contradicts');
        let foundQuarantineContradiction = false;
        let foundRetentionContradiction = false;
        const foundContradictionSummaries = [];
        for (const ce of pipelineContradictsEdges) {
            const sConcept = conceptById.get(NormalizeUUID(ce.SourceRecordID));
            const tConcept = conceptById.get(NormalizeUUID(ce.TargetRecordID));
            const combined = `${sConcept?.Name ?? ''} ${sConcept?.Description ?? ''} ${tConcept?.Name ?? ''} ${tConcept?.Description ?? ''} ${ce.Description ?? ''}`;
            if (/quarantine|14[\s-]day|21[\s-]day|release/i.test(combined)) foundQuarantineContradiction = true;
            if (/retention|365|90[\s-]day|purge|handoff/i.test(combined)) foundRetentionContradiction = true;
            foundContradictionSummaries.push({
                Source: sConcept?.Name ?? ce.SourceRecordID,
                Target: tConcept?.Name ?? ce.TargetRecordID,
                Description: ce.Description ?? null,
            });
        }
        const plantedContradictionsFound = (foundQuarantineContradiction ? 1 : 0) + (foundRetentionContradiction ? 1 : 0);

        // 6. Rule 6 Gated Promotion via SettleCanonProposal as Steward != Proposer (strictly by D61 source kind!)
        let approvedConcepts = 0, provisionalConcepts = 0, keptProposedConcepts = 0, approvedEdges = 0;
        for (const prop of proposalsRes.Results ?? []) {
            const cKey = prop.AppliedGraphConceptID ? NormalizeUUID(prop.AppliedGraphConceptID) : null;
            const eId = prop.AppliedGraphEdgeID ? String(prop.AppliedGraphEdgeID) : null;

            if (cKey && conceptById.has(cKey)) {
                const srcInfo = conceptSourceInfo.get(cKey) ?? { sourceKind: 'PublicReference', isEmployeeFieldNote: false };
                if (srcInfo.isEmployeeFieldNote) {
                    // D61: single-employee observation stays Proposed!
                    keptProposedConcepts++;
                    continue;
                }
                const targetStatus = srcInfo.sourceKind === 'ProcessDocumentation' ? 'Provisional' : 'Approved';
                const settleRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(prop, targetStatus, steward.userInfo, ctx.Provider),
                );
                if (!settleRes.Settled) {
                    throw new Error(`Failed settling concept proposal ${prop.ID}: ${settleRes.ErrorMessage}`);
                }
                if (targetStatus === 'Approved') approvedConcepts++;
                else provisionalConcepts++;
            } else if (eId && cwrsEdgeIds.Has(eId)) {
                const settleRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(prop, 'Approved', steward.userInfo, ctx.Provider),
                );
                if (!settleRes.Settled) {
                    throw new Error(`Failed settling edge proposal ${prop.ID}: ${settleRes.ErrorMessage}`);
                }
                approvedEdges++;
            }
        }
        console.log(
            `[Slice 4.4 v2] Real pipeline + D61 promotion complete: ${cwrsConcepts.length} concepts extracted ` +
            `(${approvedConcepts} Approved, ${provisionalConcepts} Provisional, ${keptProposedConcepts} kept Proposed), ` +
            `${approvedEdges} edges Approved, ${pipelineContradictsEdges.length} Contradicts edges (${plantedContradictionsFound}/2 planted contradictions found).`,
        );

        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        // Ensure every CWRS concept has a vector in conceptVectors & register live semantic provider
        const missingVecConcepts = cwrsConcepts.filter((c) => !conceptVectors.has(NormalizeUUID(c.ID)));
        if (missingVecConcepts.length > 0) {
            const vecs = await embedTexts(
                'PipelineEmbedding',
                missingVecConcepts.map((c) => `${c.Name}. ${c.Description || ''} ${c.Specification || ''} ${c.Synonyms || ''}`.trim()),
            );
            for (let i = 0; i < missingVecConcepts.length; i++) {
                conceptVectors.set(NormalizeUUID(missingVecConcepts[i].ID), {
                    ConceptID: missingVecConcepts[i].ID,
                    GraphID: cwrsGraph.ID,
                    Vector: vecs[i],
                });
            }
        }

        const queryVecCache = new Map();
        CanonGraphEngine.Instance.RegisterSemanticSearchProvider({
            SearchConcepts: async ({ QueryText, TopK, MinScore }) => {
                const key = QueryText.trim().toLowerCase();
                let qVec = queryVecCache.get(key);
                if (!qVec) {
                    const [vec] = await embedTexts('QueryEmbedding', [QueryText]);
                    qVec = vec;
                    queryVecCache.set(key, qVec);
                }
                const scored = Array.from(conceptVectors.values())
                    .map((item) => ({
                        ConceptID: item.ConceptID,
                        GraphID: item.GraphID,
                        Score: cosineSimilarity(qVec, item.Vector),
                    }))
                    .filter((h) => h.Score >= (MinScore ?? 0.35))
                    .sort((a, b) => b.Score - a.Score)
                    .slice(0, TopK ?? 15);
                return { Ok: true, Hits: scored };
            },
        });

        // 7. Create throwaway BaseAgent + grant reader CanView/CanRun
        const evalAgentEntity = await ctx.Provider.GetEntityObject('MJ: AI Agents', ctx.User);
        evalAgentEntity.NewRecord();
        evalAgentEntity.Name = `Slice44V2 Eval Agent ${suffix}`;
        evalAgentEntity.TypeID = agentTypeId;
        evalAgentEntity.Status = 'Active';
        evalAgentEntity.InjectNotes = false;
        evalAgentEntity.InjectExamples = false;
        if (!(await evalAgentEntity.Save())) throw new Error(`Failed creating eval agent: ${evalAgentEntity.LatestResult?.CompleteMessage}`);
        created.push(evalAgentEntity);

        const agentPerm = await ctx.Provider.GetEntityObject('MJ: AI Agent Permissions', ctx.User);
        agentPerm.NewRecord();
        agentPerm.AgentID = evalAgentEntity.ID;
        agentPerm.UserID = reader.entity.ID;
        agentPerm.CanView = true;
        agentPerm.CanRun = true;
        if (!(await agentPerm.Save())) throw new Error(`Failed granting agent CanRun: ${agentPerm.LatestResult?.CompleteMessage}`);
        created.push(agentPerm);
        await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);

        // Application setting toggle helper
        const khApp = (ctx.Provider.Applications ?? []).find((a) => a.Name?.trim().toLowerCase() === 'knowledge hub');
        const khFilter = khApp?.ID
            ? `ApplicationID = '${EscapeSQLString(khApp.ID)}' AND Name = '${CANON_CONTEXT_SETTING_KEYS.Enabled}'`
            : `ApplicationID IS NULL AND Name = '${CANON_CONTEXT_SETTING_KEYS.Enabled}'`;
        const existingSettingRes = await rv.RunView(
            { EntityName: 'MJ: Application Settings', ExtraFilter: khFilter, ResultType: 'entity_object', MaxRows: 1 },
            ctx.User,
        );
        if (existingSettingRes.Success && existingSettingRes.Results.length > 0) {
            existingSettingRow = existingSettingRes.Results[0];
            existingSettingPrevValue = existingSettingRow.Value;
        } else {
            createdSettingRow = await ctx.Provider.GetEntityObject('MJ: Application Settings', ctx.User);
            createdSettingRow.NewRecord();
            createdSettingRow.ApplicationID = khApp?.ID ?? null;
            createdSettingRow.Name = CANON_CONTEXT_SETTING_KEYS.Enabled;
            createdSettingRow.Value = 'false';
            if (!(await createdSettingRow.Save())) throw new Error(`Failed creating setting: ${createdSettingRow.LatestResult?.CompleteMessage}`);
        }
        const activeSettingRow = existingSettingRow ?? createdSettingRow;
        const setCanonEnabled = async (enabled) => {
            activeSettingRow.Value = enabled ? 'true' : 'false';
            if (!(await activeSettingRow.Save())) throw new Error(`Failed toggling setting: ${activeSettingRow.LatestResult?.CompleteMessage}`);
            await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
        };

        // 8. SUB-STAGE 3: Answer all 60 questions (Canon OFF & Canon ON = 120 calls via OpenAI gpt-4o-mini)
        //    Finding 546: ZERO oracle seeds passed for MJ Canon — ON arm receives ONLY the question!
        const allQuestions = drafted.Graphs.flatMap((g) => g.Questions);
        const answerCache = {};
        console.log(`[Slice 4.4 v2] Starting Answering Stage (${allQuestions.length} questions x 2 modes via ${ANSWERING_MODEL.APIName})...`);

        await setCanonEnabled(false);
        for (let i = 0; i < allQuestions.length; i++) {
            const q = allQuestions[i];
            const agent = new Slice44V2EvalAgent();
            const res = await agent.Execute({
                agent: evalAgentEntity,
                conversationMessages: [{ role: 'user', content: q.QuestionText }],
                contextUser: reader.userInfo,
                provider: ctx.Provider,
            });
            if (res.agentRun?.ID) createdAgentRunIds.push(res.agentRun.ID);
            if (!res.success) throw new Error(`Canon-OFF failed on ${q.QuestionID}: ${res.agentRun?.ErrorMessage}`);
            answerCache[q.QuestionID] = {
                CanonOff: {
                    AnswerText: agent.publicAnswerText,
                    CanonContextUsed: agent.publicCanonContextUsed,
                    CanonContextChars: agent.publicCapturedPromptChars,
                    RuntimeModel: agent.publicRuntimeModel,
                    InputTokens: agent.publicInputTokens,
                    OutputTokens: agent.publicOutputTokens,
                    LatencyMs: agent.publicLatencyMs,
                },
            };
            writeFileSync(ANSWERS_CACHE_PATH, JSON.stringify(answerCache, null, 2));
            if ((i + 1) % 15 === 0 || i === allQuestions.length - 1) {
                console.log(`  Canon-OFF progress: ${i + 1}/${allQuestions.length} (spend: $${spendState.TotalCostUSD.toFixed(4)})`);
            }
        }

        await setCanonEnabled(true);
        for (let i = 0; i < allQuestions.length; i++) {
            const q = allQuestions[i];
            const isMjCanon = q.GraphName === MJ_CANON_GRAPH_NAME;
            const agent = new Slice44V2EvalAgent();
            // Finding 546: NO seeds passed for EITHER graph! Resolver receives ONLY the question!
            const res = await agent.Execute({
                agent: evalAgentEntity,
                conversationMessages: [{ role: 'user', content: q.QuestionText }],
                contextUser: reader.userInfo,
                provider: ctx.Provider,
                canonContextOptions: isMjCanon
                    ? {
                          graphNames: [MJ_CANON_GRAPH_NAME],
                          maxDepth: 1,
                          maxNodes: 40,
                          emitGapAlerts: false,
                      }
                    : {
                          graphNames: [cwrsGraph.Name],
                          maxDepth: 2,
                          maxNodes: 40,
                          maxConcepts: 8,
                          emitGapAlerts: false,
                      },
            });
            if (res.agentRun?.ID) createdAgentRunIds.push(res.agentRun.ID);
            if (!res.success) throw new Error(`Canon-ON failed on ${q.QuestionID}: ${res.agentRun?.ErrorMessage}`);
            answerCache[q.QuestionID].CanonOn = {
                AnswerText: agent.publicAnswerText,
                CanonContextUsed: agent.publicCanonContextUsed,
                CanonContextChars: agent.publicCapturedPromptChars,
                RuntimeModel: agent.publicRuntimeModel,
                InputTokens: agent.publicInputTokens,
                OutputTokens: agent.publicOutputTokens,
                LatencyMs: agent.publicLatencyMs,
            };
            writeFileSync(ANSWERS_CACHE_PATH, JSON.stringify(answerCache, null, 2));
            if ((i + 1) % 15 === 0 || i === allQuestions.length - 1) {
                console.log(`  Canon-ON progress: ${i + 1}/${allQuestions.length} (spend: $${spendState.TotalCostUSD.toFixed(4)})`);
            }
        }

        // 9. SUB-STAGE 4: Blind D34 Both-Order Pairwise Judging (120 calls via Mistral AI mistral-large-latest)
        //    Finding 548: strip [[...]] citation tokens and <canon_*> tags from BOTH arms before judging,
        //    while keeping unstripped answers in eval-report-v2.json!
        const verdictCache = {};
        const verdicts = [];
        console.log(`[Slice 4.4 v2] Starting Blind Pairwise Judging (${allQuestions.length * 2} calls via ${JUDGE_MODEL.VendorName}/${JUDGE_MODEL.APIName})...`);

        const judgeClient = {
            JudgeModel: JUDGE_MODEL,
            JudgePair: async (input) => {
                const blindedInput = {
                    ...input,
                    AnswerA: stripCanonMarkupForBlindJudge(input.AnswerA),
                    AnswerB: stripCanonMarkupForBlindJudge(input.AnswerB),
                };
                const { SystemPrompt, UserPrompt } = BuildPairwiseJudgePrompt(blindedInput);
                const res = await callMistralJudge(SystemPrompt, UserPrompt, 1800);
                return ParsePairwiseJudgeJson(res.text);
            },
        };

        for (let i = 0; i < allQuestions.length; i++) {
            const q = allQuestions[i];
            const pair = answerCache[q.QuestionID];
            const canonOnCandidate = {
                QuestionID: q.QuestionID,
                GraphID: q.GraphID,
                Mode: 'canon-on',
                AnswerText: pair.CanonOn.AnswerText,
                CitedIDs: [],
                CitedLabels: [],
                AmbiguityStatus: 'answered',
                ClarificationCandidates: [],
                CanonContextUsed: pair.CanonOn.CanonContextUsed,
                CanonContextChars: pair.CanonOn.CanonContextChars,
                EstimatedTokens: pair.CanonOn.InputTokens + pair.CanonOn.OutputTokens,
                LatencyMs: pair.CanonOn.LatencyMs,
            };
            const canonOffCandidate = {
                QuestionID: q.QuestionID,
                GraphID: q.GraphID,
                Mode: 'canon-off',
                AnswerText: pair.CanonOff.AnswerText,
                CitedIDs: [],
                CitedLabels: [],
                AmbiguityStatus: 'answered',
                ClarificationCandidates: [],
                CanonContextUsed: false,
                CanonContextChars: 0,
                EstimatedTokens: pair.CanonOff.InputTokens + pair.CanonOff.OutputTokens,
                LatencyMs: pair.CanonOff.LatencyMs,
            };
            const verdict = await EvaluatePairwiseBothOrders(
                q,
                canonOnCandidate,
                canonOffCandidate,
                ANSWERING_MODEL,
                judgeClient,
            );
            const enriched = {
                ...verdict,
                QuestionGroup: q.QuestionGroup,
                SourceDocument: q.SourceDocument,
                CanonicalAnswer: q.CanonicalAnswer,
                JudgeInputStripped: true,
            };
            verdictCache[q.QuestionID] = enriched;
            verdicts.push(enriched);
            writeFileSync(VERDICTS_CACHE_PATH, JSON.stringify(verdictCache, null, 2));
            if ((i + 1) % 15 === 0 || i === allQuestions.length - 1) {
                console.log(`  Judging progress: ${i + 1}/${allQuestions.length} (spend: $${spendState.TotalCostUSD.toFixed(4)})`);
            }
        }

        const completedAtIso = new Date().toISOString();
        const mjVerdicts = verdicts.filter((v) => v.GraphName === MJ_CANON_GRAPH_NAME);
        const cwrsVerdicts = verdicts.filter((v) => v.GraphName !== MJ_CANON_GRAPH_NAME);
        const perStageCallCounts = Object.fromEntries(
            Object.entries(spendState.Stages).map(([k, v]) => [k, v.CallCount]),
        );

        const report = {
            SchemaVersion: 'canon-slice44-eval-report/v2',
            RunID: RUN_ID,
            StartedAtIso: startedAtIso,
            CompletedAtIso: completedAtIso,
            CodeCommitSHA: codeCommitSha,
            WorkingTreeCleanAtRunStart: true,
            DraftedQuestionsCommitSHA: draftedGitSha,
            CacheProvenance: {
                CacheDirectory: REPORT_CACHE_PLACEHOLDER,
                EmptyAtStart: cacheWasEmptyAtStart,
                ReusedPriorRunCache: false,
            },
            JudgeProtocol: 'D34-cross-model-both-orders-blinded/v2',
            BlindingNote: 'All [[Entity|ID|Display]] citation tokens and <canon_*> XML tags were stripped from both Canon-ON and Canon-OFF arms prior to judging; full unstripped answer texts are stored in PerQuestionVerdicts.',
            ExecutionPath: 'real-BaseAgent-AgentRunSetupHelper-CanonContextResolver-question-only-no-seeds',
            Models: {
                Answering: {
                    ...ANSWERING_MODEL,
                    ObservedRuntimeModelIDs: spendState.Stages.Answering?.ObservedRuntimeModelIDs ?? [ANSWERING_MODEL.APIName],
                },
                Drafter: drafted.DrafterModel,
                Extractor: {
                    ...extractorDescriptor,
                    ObservedRuntimeModelIDs: spendState.Stages.CWRSExtraction?.ObservedRuntimeModelIDs ?? [extractorDescriptor.APIName],
                },
                Judge: {
                    ...JUDGE_MODEL,
                    ObservedRuntimeModelIDs: spendState.Stages.PairwiseJudging?.ObservedRuntimeModelIDs ?? [JUDGE_MODEL.APIName],
                },
                Embedding: {
                    ...EMBEDDING_MODEL,
                    ObservedRuntimeModelIDs: [
                        ...(spendState.Stages.PipelineEmbedding?.ObservedRuntimeModelIDs ?? []),
                        ...(spendState.Stages.QueryEmbedding?.ObservedRuntimeModelIDs ?? []),
                    ].filter((v, idx, arr) => arr.indexOf(v) === idx),
                },
            },
            SpendAndTelemetry: {
                ApprovedCeilingUSD: 6.0,
                HardBreakerUSD: HARD_CEILING_USD,
                TotalMeasuredCostUSD: spendState.TotalCostUSD,
                TotalAPICalls: Object.values(spendState.Stages).reduce((a, s) => a + s.CallCount, 0),
                TotalTokens: Object.values(spendState.Stages).reduce((a, s) => a + s.TotalTokens, 0),
                PerStageCallCounts: perStageCallCounts,
                Stages: spendState.Stages,
            },
            CWRSTestGraphIngestSummary: {
                GraphName: 'CWRS Wildlife Rescue Canon',
                IngestPath: 'Real Content Pipeline (SegmentStage -> TagStage -> GraphStage -> EntityGraphOverlayStore)',
                ExtractionTier: resolvedStrong.ConfigurationName,
                DocumentsIngested: CWRS_FILES.length,
                PublicReferenceDocs: 4,
                FictionalOrgDocs: 3,
                ConceptsExtracted: cwrsConcepts.length,
                ConceptsApproved: approvedConcepts,
                ConceptsProvisional: provisionalConcepts,
                ConceptsKeptProposedD61: keptProposedConcepts,
                EdgesApproved: approvedEdges,
                PipelineContradictsEdgesTotal: pipelineContradictsEdges.length,
                PlantedContradictionsTotal: 2,
                PlantedContradictionsFoundByPipeline: plantedContradictionsFound,
                PlantedContradictionDetails: {
                    SeaOtterQuarantineAndSignOffFound: foundQuarantineContradiction,
                    MedicalLogRetentionFound: foundRetentionContradiction,
                    ExtractedContradictsEdges: foundContradictionSummaries,
                },
                PromotionRule: 'Rule 6 SettleCanonProposal as distinct Steward user (Proposer != Steward) by D61 source kind',
            },
            D50TargetDefinitions: D50_TARGETS,
            OverallSummary: summarizeVerdictBucket(verdicts),
            ByGraph: {
                MJCanon: {
                    GroupLabelNote: 'The MJ Canon "general-knowledge" group label was fixed in commit 370ad40570 before answering and is kept unchanged; those 15 questions ask for MJ base tables and foreign keys, which is schema-specific rather than general knowledge.',
                    Overall: summarizeVerdictBucket(mjVerdicts),
                    GeneralKnowledge: summarizeVerdictBucket(mjVerdicts.filter((v) => v.QuestionGroup === 'general-knowledge')),
                    DocumentOnly: summarizeVerdictBucket(mjVerdicts.filter((v) => v.QuestionGroup === 'document-only')),
                },
                CWRSTestGraph: {
                    Overall: summarizeVerdictBucket(cwrsVerdicts),
                    GeneralKnowledge: summarizeVerdictBucket(cwrsVerdicts.filter((v) => v.QuestionGroup === 'general-knowledge')),
                    DocumentOnly: summarizeVerdictBucket(cwrsVerdicts.filter((v) => v.QuestionGroup === 'document-only')),
                },
            },
            ByQuestionGroupOverall: {
                GeneralKnowledge: summarizeVerdictBucket(verdicts.filter((v) => v.QuestionGroup === 'general-knowledge')),
                DocumentOnly: summarizeVerdictBucket(verdicts.filter((v) => v.QuestionGroup === 'document-only')),
            },
            PerQuestionVerdicts: verdicts,
        };

        writeFileSync(EVAL_REPORT_V2_PATH, JSON.stringify(report, null, 2) + '\n');
        console.log(`\n[Slice 4.4 v2] COMPLETE! Report written to ${EVAL_REPORT_V2_PATH}`);
        console.log(`[Slice 4.4 v2] Total Measured Cost: $${report.SpendAndTelemetry.TotalMeasuredCostUSD.toFixed(4)} USD (${report.SpendAndTelemetry.TotalAPICalls} calls, ${report.SpendAndTelemetry.TotalTokens} tokens)`);
        console.log('[Slice 4.4 v2] OVERALL:', JSON.stringify(report.OverallSummary));
        console.log('[Slice 4.4 v2] MJ Canon (GK):', JSON.stringify(report.ByGraph.MJCanon.GeneralKnowledge));
        console.log('[Slice 4.4 v2] MJ Canon (DocOnly):', JSON.stringify(report.ByGraph.MJCanon.DocumentOnly));
        console.log('[Slice 4.4 v2] CWRS (GK):', JSON.stringify(report.ByGraph.CWRSTestGraph.GeneralKnowledge));
        console.log('[Slice 4.4 v2] CWRS (DocOnly):', JSON.stringify(report.ByGraph.CWRSTestGraph.DocumentOnly));
    } finally {
        try {
            if (existingSettingRow) {
                existingSettingRow.Value = existingSettingPrevValue;
                await existingSettingRow.Save();
            } else if (createdSettingRow) {
                await createdSettingRow.Delete();
            }
            if (prevHostFlag === undefined) delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
            else process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED = prevHostFlag;
            await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
        } catch (e) {
            console.error('[Slice 4.4 v2 teardown] setting restore warning:', e?.message || e);
        }
        CanonGraphEngine.Instance.RegisterSemanticSearchProvider(priorSemanticProvider);

        for (const rid of createdAgentRunIds) {
            try {
                const ci = await rv.RunView(
                    { EntityName: 'MJ: AI Agent Context Items', ExtraFilter: `AgentRunID = '${EscapeSQLString(rid)}'`, ResultType: 'entity_object' },
                    ctx.User,
                );
                for (const item of ci.Results ?? []) await item.Delete();
                const runEnt = await ctx.Provider.GetEntityObject('MJ: AI Agent Runs', ctx.User);
                if (await runEnt.Load(rid)) await runEnt.Delete();
            } catch {}
        }

        for (const prId of new Set(createdPromptRunIds)) {
            try {
                const prEnt = await ctx.Provider.GetEntityObject('MJ: AI Prompt Runs', ctx.User);
                if (await prEnt.Load(prId)) await prEnt.Delete();
            } catch {}
        }
        // Also remove any prompt runs & proposals owned by our temporary s44v2_* users (e.g. if an earlier stage threw mid-run)
        for (const ent of created) {
            if (ent?.EntityInfo?.Name === 'MJ: Users' && ent.ID) {
                try {
                    const userProps = await rv.RunView(
                        { EntityName: 'MJ: AI Agent Learning Cycle Proposals', ExtraFilter: `UserID = '${EscapeSQLString(ent.ID)}'`, ResultType: 'entity_object' },
                        ctx.User,
                    );
                    for (const p of userProps.Results ?? []) {
                        const ps = await rv.RunView(
                            { EntityName: 'MJ: AI Agent Learning Cycle Proposal Sources', ExtraFilter: `ProposalID = '${EscapeSQLString(p.ID)}'`, ResultType: 'entity_object' },
                            ctx.User,
                        );
                        for (const s of ps.Results ?? []) await s.Delete();
                        await p.Delete();
                    }
                    const userPrs = await rv.RunView(
                        { EntityName: 'MJ: AI Prompt Runs', ExtraFilter: `UserID = '${EscapeSQLString(ent.ID)}'`, ResultType: 'entity_object' },
                        ctx.User,
                    );
                    for (const pr of userPrs.Results ?? []) await pr.Delete();
                } catch {}
            }
        }

        if (cwrsGraph?.ID) {
            try {
                const edges = await rv.RunView(
                    { EntityName: 'MJ: Graph Edges', ExtraFilter: `GraphID = '${EscapeSQLString(cwrsGraph.ID)}'`, ResultType: 'entity_object' },
                    ctx.User,
                );
                const concepts = await rv.RunView(
                    { EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${EscapeSQLString(cwrsGraph.ID)}'`, ResultType: 'entity_object' },
                    ctx.User,
                );
                const conceptIds = new UUIDSet((concepts.Results ?? []).map((c) => c.ID));
                const edgeIds = new UUIDSet((edges.Results ?? []).map((e) => e.ID));
                const props = await rv.RunView(
                    { EntityName: 'MJ: AI Agent Learning Cycle Proposals', ResultType: 'entity_object', BypassCache: true },
                    ctx.User,
                );
                const reqIds = new Set();
                for (const p of props.Results ?? []) {
                    const hitC = p.AppliedGraphConceptID && conceptIds.Has(p.AppliedGraphConceptID);
                    const hitE = p.AppliedGraphEdgeID && edgeIds.Has(p.AppliedGraphEdgeID);
                    if (hitC || hitE) {
                        if (p.ApprovalRequestID) reqIds.add(String(p.ApprovalRequestID));
                        const ps = await rv.RunView(
                            { EntityName: 'MJ: AI Agent Learning Cycle Proposal Sources', ExtraFilter: `ProposalID = '${EscapeSQLString(p.ID)}'`, ResultType: 'entity_object' },
                            ctx.User,
                        );
                        for (const s of ps.Results ?? []) await s.Delete();
                        await p.Delete();
                    }
                }
                for (const reqId of reqIds) {
                    const rEnt = await ctx.Provider.GetEntityObject('MJ: AI Agent Requests', ctx.User);
                    if (await rEnt.Load(reqId)) await rEnt.Delete();
                }
                for (const e of edges.Results ?? []) await e.Delete();
                for (const c of concepts.Results ?? []) {
                    if (c.ParentID) {
                        c.ParentID = null;
                        await c.Save();
                    }
                }
                for (const c of concepts.Results ?? []) await c.Delete();
            } catch (e) {
                console.error('[Slice 4.4 v2 teardown] graph cleanup warning:', e?.message || e);
            }
        }

        // Delete ContentItem child rows (Tags, Attributes, Chunks) before ContentItems/ContentSources
        for (const ent of created) {
            if (ent?.EntityInfo?.Name === 'MJ: Content Items' && ent.ID) {
                try {
                    const itemTags = await rv.RunView(
                        { EntityName: 'MJ: Content Item Tags', ExtraFilter: `ItemID = '${EscapeSQLString(ent.ID)}'`, ResultType: 'entity_object' },
                        ctx.User,
                    );
                    for (const t of itemTags.Results ?? []) await t.Delete();
                    const itemAttrs = await rv.RunView(
                        { EntityName: 'MJ: Content Item Attributes', ExtraFilter: `ContentItemID = '${EscapeSQLString(ent.ID)}'`, ResultType: 'entity_object' },
                        ctx.User,
                    );
                    for (const a of itemAttrs.Results ?? []) await a.Delete();
                } catch {}
            }
        }

        for (let i = created.length - 1; i >= 0; i--) {
            try { await created[i].Delete(); } catch {}
        }
        try { await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider); } catch {}
        try { await ctx.ClosePool?.(); } catch {}
    }
}

/**
 * Finding 565 / 566 / 569 / 572: Single-pass clean blind re-judge (`eval-report-v3.json`) of all
 * 60 questions (120 calls, both orders) copied unchanged from `eval-report-v2.json`, on ONE clean
 * committed SHA, using ONE judge model (`mistral-large-2512`), reading ZERO cached verdicts.
 */
async function runRejudgeV3() {
    const startedAtIso = new Date().toISOString();
    const codeCommitSha = execSync(`git -C "${REPO_ROOT}" rev-parse HEAD`, { encoding: 'utf8' }).trim();
    const draftedGitSha = execSync(`git -C "${REPO_ROOT}" log -n 1 --format=%H -- "${DRAFTED_QUESTIONS_PATH}"`, { encoding: 'utf8' }).trim();
    const dirtyTracked = execSync(
        `git -C "${REPO_ROOT}" status --porcelain -- packages/AI packages/MJCoreEntities packages/MJCoreEntitiesServer packages/ContentPipeline packages/TestingFramework/integration-test-suite/fixtures packages/TestingFramework/integration-test-suite/scripts packages/TestingFramework/integration-test-suite/src`,
        { encoding: 'utf8' },
    ).trim();
    if (dirtyTracked.length > 0) {
        throw new Error(`Finding 551/565 violation: uncommitted code/fixture edits exist before --rejudge-v3:\n${dirtyTracked}`);
    }
    if (!existsSync(EVAL_REPORT_V2_PATH)) {
        throw new Error(`Missing ${EVAL_REPORT_V2_PATH}`);
    }
    const drafted = JSON.parse(readFileSync(DRAFTED_QUESTIONS_PATH, 'utf8'));
    const v2Report = JSON.parse(readFileSync(EVAL_REPORT_V2_PATH, 'utf8'));
    const v2ByQuestionId = new Map(v2Report.PerQuestionVerdicts.map((v) => [v.QuestionID, v]));
    const allQuestions = drafted.Graphs.flatMap((g) => g.Questions);

    for (const q of allQuestions) {
        const prev = v2ByQuestionId.get(q.QuestionID);
        if (!prev?.CanonOnAnswerText?.trim() || !prev?.CanonOffAnswerText?.trim()) {
            throw new Error(`Missing stored CanonOn/CanonOff answer for ${q.QuestionID} in eval-report-v2.json`);
        }
    }

    AssertDistinctJudgeModel(ANSWERING_MODEL, JUDGE_MODEL);
    AssertDistinctJudgeModel(v2Report.Models.Extractor, JUDGE_MODEL);

    console.log(`[Slice 4.4 v3 re-judge] RunID=${RUN_ID}`);
    console.log(`[Slice 4.4 v3 re-judge] CodeCommitSHA=${codeCommitSha} (clean), DraftedQuestionsSHA=${draftedGitSha}`);
    console.log(`[Slice 4.4 v3 re-judge] Single-pass blind re-judge: 60 questions x 2 orders = 120 calls via ${JUDGE_MODEL.VendorName}/${JUDGE_MODEL.APIName} (0 cached verdicts read)...`);

    let lastObservedJudgeRuntimeModel = JUDGE_MODEL.APIName;
    const judgeClient = {
        JudgeModel: JUDGE_MODEL,
        JudgePair: async (input) => {
            const blindedInput = {
                ...input,
                AnswerA: stripCanonMarkupForBlindJudge(input.AnswerA),
                AnswerB: stripCanonMarkupForBlindJudge(input.AnswerB),
            };
            const { SystemPrompt, UserPrompt } = BuildPairwiseJudgePrompt(blindedInput);
            const res = await callMistralJudge(SystemPrompt, UserPrompt, 1800);
            lastObservedJudgeRuntimeModel = res.runtimeModel;
            return ParsePairwiseJudgeJson(res.text);
        },
    };

    const verdicts = [];
    for (let i = 0; i < allQuestions.length; i++) {
        const q = allQuestions[i];
        const prev = v2ByQuestionId.get(q.QuestionID);
        const canonOnCandidate = {
            QuestionID: q.QuestionID,
            GraphID: q.GraphID,
            Mode: 'canon-on',
            AnswerText: prev.CanonOnAnswerText,
            CitedIDs: [],
            CitedLabels: [],
            AmbiguityStatus: 'answered',
            ClarificationCandidates: [],
            CanonContextUsed: prev.CanonContextUsed ?? true,
            CanonContextChars: prev.CanonContextChars ?? 0,
            EstimatedTokens: 0,
            LatencyMs: 0,
        };
        const canonOffCandidate = {
            QuestionID: q.QuestionID,
            GraphID: q.GraphID,
            Mode: 'canon-off',
            AnswerText: prev.CanonOffAnswerText,
            CitedIDs: [],
            CitedLabels: [],
            AmbiguityStatus: 'answered',
            ClarificationCandidates: [],
            CanonContextUsed: false,
            CanonContextChars: 0,
            EstimatedTokens: 0,
            LatencyMs: 0,
        };
        const verdict = await EvaluatePairwiseBothOrders(q, canonOnCandidate, canonOffCandidate, ANSWERING_MODEL, judgeClient);
        verdicts.push({
            ...verdict,
            QuestionGroup: q.QuestionGroup,
            SourceDocument: q.SourceDocument,
            CanonicalAnswer: q.CanonicalAnswer,
            JudgeInputStripped: true,
            JudgeModel: {
                ModelName: JUDGE_MODEL.ModelName,
                VendorName: JUDGE_MODEL.VendorName,
                APIName: JUDGE_MODEL.APIName,
                ObservedRuntimeModelID: lastObservedJudgeRuntimeModel,
            },
        });
        writeFileSync(VERDICTS_CACHE_PATH, JSON.stringify(verdicts, null, 2));
        if ((i + 1) % 10 === 0 || i === allQuestions.length - 1) {
            console.log(`  Re-judge v3 progress: ${i + 1}/${allQuestions.length} (v3 spend: $${spendState.TotalCostUSD.toFixed(4)})`);
        }
    }

    const completedAtIso = new Date().toISOString();
    const mjVerdicts = verdicts.filter((v) => v.GraphName === MJ_CANON_GRAPH_NAME);
    const cwrsVerdicts = verdicts.filter((v) => v.GraphName !== MJ_CANON_GRAPH_NAME);
    const rejudgeStage = spendState.Stages.PairwiseJudging;
    const rejudgeCost = Number((spendState.TotalCostUSD).toFixed(6));

    // Exact combined spend of the 120 answers from v2 (extraction + answering + embeddings) + this clean single-pass v3 re-judge
    const v2ExtractionAndAnswerCost = Number(
        (
            (v2Report.SpendAndTelemetry.Stages.PipelineEmbedding?.MeasuredCostUSD ?? 0) +
            (v2Report.SpendAndTelemetry.Stages.CWRSExtraction?.MeasuredCostUSD ?? 0) +
            (v2Report.SpendAndTelemetry.Stages.Answering?.MeasuredCostUSD ?? 0) +
            (v2Report.SpendAndTelemetry.Stages.QueryEmbedding?.MeasuredCostUSD ?? 0)
        ).toFixed(6),
    );
    const v3EndToEndCost = Number((v2ExtractionAndAnswerCost + rejudgeCost).toFixed(6));

    // Full honest accounting across ALL Slice 4.4 attempts (v1 + 5 aborted pre-9a74f65e3 ingests + v2 + v3)
    const v1MeasuredCost = 0.1369;
    const v2MeasuredCost = v2Report.SpendAndTelemetry.TotalMeasuredCostUSD;
    const abortedIngestExactEmbeddingCost = 0.000443;
    // 5 aborted ingest runs executed ~54 Gemini 4 Neon calls before PG cleanup deleted AIPromptRun rows;
    // estimated at the exact observed $0.055954/call rate from the completed 55-call $3.07749 run.
    const abortedIngestEstimatedLlmCost = 3.0215;
    const totalExactMeasuredCompletedRunsUSD = Number((v1MeasuredCost + v2MeasuredCost + rejudgeCost).toFixed(4));
    const totalEstimatedAcrossAllAttemptsUSD = Number(
        (totalExactMeasuredCompletedRunsUSD + abortedIngestExactEmbeddingCost + abortedIngestEstimatedLlmCost).toFixed(4),
    );

    const report = {
        SchemaVersion: 'canon-slice44-eval-report/v3',
        RunID: RUN_ID,
        StartedAtIso: startedAtIso,
        CompletedAtIso: completedAtIso,
        CodeCommitSHA: codeCommitSha,
        AnswersSourceCommitSHA: v2Report.CodeCommitSHA,
        AnswersSourceReport: 'eval-report-v2.json',
        WorkingTreeCleanAtRunStart: true,
        DraftedQuestionsCommitSHA: draftedGitSha,
        CacheProvenance: {
            CacheDirectory: REPORT_CACHE_PLACEHOLDER,
            EmptyAtStart: cacheWasEmptyAtStart,
            ReusedPriorRunCache: false,
            CachedVerdictsRead: 0,
            SinglePassSingleJudgeModel: true,
        },
        JudgeProtocol: 'D34-cross-model-both-orders-blinded/v3',
        BlindingNote: 'All [[Entity|ID|Display]] citation tokens and <canon_*> XML tags were stripped from both Canon-ON and Canon-OFF arms prior to judging; all 120 unstripped answer texts were copied unchanged from eval-report-v2.json.',
        ResolverChangeDisclosure: 'CanonContextResolver gained question-to-entity matching and the structured Graph Structure & Relationships block (with full IsFieldReadableByAll field guards and Injected/Cited telemetry) after run v1 scores were seen, evaluated on the same 60 committed questions from 370ad40570.',
        ArmScopingAndLimitsDisclosure: {
            Summary: 'Each question is asked of an agent scoped to the graph that question belongs to via canonContextOptions.graphNames (inert when the Canon feature flag is OFF). All non-default limit overrides listed below were chosen BEFORE run v1 scores were seen (in the initial Slice 4.4 script) and were not tuned after seeing any scores.',
            HostDefaults: {
                MaxDepth: 2,
                MaxNodes: 50,
                MaxConcepts: null,
                MaxTotalItems: 25,
                MaxTotalChars: 24000,
                EmitGapAlerts: true,
            },
            PassedPerGraph: {
                MJCanon: {
                    Options: { graphNames: ['MJ Canon'], maxDepth: 1, maxNodes: 40, emitGapAlerts: false },
                    ComparisonToHostDefaults: {
                        graphNames: 'Test setup: scopes agent to the question graph (inert when flag OFF).',
                        maxDepth: 'Differs from host default (1 vs 2); chosen before run v1 scores to keep 1-hop entity FK expansion bounded.',
                        maxNodes: 'Differs from host default (40 vs 50); chosen before run v1 scores.',
                        emitGapAlerts: 'Differs from host default (false vs true); chosen before run v1 scores to avoid writing eval noise into MJ: Audit Logs.',
                    },
                },
                CWRSTestGraph: {
                    Options: { graphNames: ['CWRS Wildlife Rescue Canon <suffix>'], maxDepth: 2, maxNodes: 40, maxConcepts: 8, emitGapAlerts: false },
                    ComparisonToHostDefaults: {
                        graphNames: 'Test setup: scopes agent to the question test graph (inert when flag OFF).',
                        maxDepth: 'Equals host default (2).',
                        maxNodes: 'Differs from host default (40 vs 50); chosen before run v1 scores.',
                        maxConcepts: 'Differs from host default (8 vs unset / MaxTotalItems 25); chosen before run v1 scores.',
                        emitGapAlerts: 'Differs from host default (false vs true); chosen before run v1 scores.',
                    },
                },
            },
        },
        CWRSGraphConstructionNotes: {
            EdgeProposalPromotion: 'All edge proposals for the CWRS test graph were approved wholesale via SettleCanonProposal(prop, "Approved", steward); concepts were settled by D61 source kind (56 Approved, 9 Provisional, 8 kept Proposed).',
            PriorGraphIsolationNote: 'Isolation from any preexisting graph for this content rests on creating a fresh graph with a unique per-run suffixed name ("CWRS Wildlife Rescue Canon <suffix>") rather than scanning all preexisting graphs for overlapping concepts.',
        },
        PriorAttemptsSummary: {
            ExceedsSixDollarCeilingAcrossAllAttempts: totalEstimatedAcrossAllAttemptsUSD > 6.0,
            CeilingDisclosure: `Exact measured spend across completed runs (v1 $0.1369 + v2 $3.3254 + v3 re-judge $${rejudgeCost.toFixed(4)}) is $${totalExactMeasuredCompletedRunsUSD.toFixed(4)} USD. Including transparently estimated Gemini 4 Neon spend (~$${abortedIngestEstimatedLlmCost.toFixed(2)} USD across ~54 calls whose AIPromptRun rows were cleaned up on abort) + exact embedding spend ($${abortedIngestExactEmbeddingCost.toFixed(6)}) from the 5 aborted pre-9a74f65e3 ingest attempts brings total spend across ALL attempts to ~$${totalEstimatedAcrossAllAttemptsUSD.toFixed(4)} USD, which EXCEEDS the $6.00 ceiling (this clean single-pass v3 re-judge was explicitly approved in Review 11 regardless).`,
            TotalExactMeasuredCompletedRunsUSD: totalExactMeasuredCompletedRunsUSD,
            TotalEstimatedAcrossAllAttemptsUSD: totalEstimatedAcrossAllAttemptsUSD,
            Attempts: [
                {
                    Attempt: 'Run v1 (eval-report-v1.json)',
                    CommitSHA: '370ad40570 / 5aed4040d2',
                    Outcome: 'Completed; replaced by v2/v3 due to Review 9 methodology findings 546-552.',
                    MeasuredCostUSD: v1MeasuredCost,
                },
                {
                    Attempt: 'Aborted v2 ingest #1 (slice44-v2-2026-12-02T16-46-54-743Z-b7e1d73d)',
                    CommitSHA: '917b78124a132a127b5e45306d81d440c8795989',
                    Outcome: 'Aborted on doc 1: Graph Concept Resolution prompt not yet synced in local PG test DB.',
                    ExactEmbeddingCostUSD: 0.000038,
                    EstimatedExtractionCostUSD: 0.2238,
                    Notes: '6 embedding calls measured; 4 Gemini 4 Neon prompt runs deleted during PG cleanup (estimated at $0.055954/call).',
                },
                {
                    Attempt: 'Aborted v2 ingest #2 (slice44-v2-2026-12-02T16-53-16-340Z-f68cb191)',
                    CommitSHA: '99c798b37386e9ddc6120d0590558ccda37f65f8',
                    Outcome: 'Aborted on doc 1: caught real CanonConceptMatcher bug emitting retired NarrowerThan (AllowStored=false).',
                    ExactEmbeddingCostUSD: 0.000041,
                    EstimatedExtractionCostUSD: 0.2238,
                    Notes: '8 embedding calls measured; 4 Gemini 4 Neon prompt runs deleted during PG cleanup.',
                },
                {
                    Attempt: 'Aborted v2 ingest #3 (slice44-v2-2026-12-02T17-00-32-621Z-d0810e63)',
                    CommitSHA: '0b4013ebad7f298512dcce533ec0e392d47d12f4',
                    Outcome: 'Aborted on doc 1: caught real EntityGraphOverlayStore undirected RelatedTo UQ_GraphEdge dedup bug.',
                    ExactEmbeddingCostUSD: 0.000041,
                    EstimatedExtractionCostUSD: 0.2238,
                    Notes: '8 embedding calls measured; 4 Gemini 4 Neon prompt runs deleted during PG cleanup.',
                },
                {
                    Attempt: 'Aborted v2 ingest #4 (slice44-v2-2026-12-02T17-06-34-741Z-9b6c9429)',
                    CommitSHA: '42e1ed1d7e19bc6a22328e57da5edee2bfc49f6f',
                    Outcome: 'Finished doc 1 (17 concepts), aborted on doc 2: caught real EntityGraphOverlayStore AllowStored=false (Is A) bug.',
                    ExactEmbeddingCostUSD: 0.000091,
                    EstimatedExtractionCostUSD: 0.5595,
                    Notes: '22 embedding calls measured; ~10 Gemini 4 Neon prompt runs deleted during PG cleanup.',
                },
                {
                    Attempt: 'Aborted v2 ingest #5 (slice44-v2-2026-12-02T17-16-08-062Z-f0a299aa)',
                    CommitSHA: 'e9803a73bda01c5ccbd9c9d8a6ce16bb2d2e13db',
                    Outcome: 'Finished 4 public docs (47 concepts), aborted on doc 5: fixture AuthorityTierName "Authoritative" not in seeded MJ: Graph Authority Tiers.',
                    ExactEmbeddingCostUSD: 0.000232,
                    EstimatedExtractionCostUSD: 1.7905,
                    Notes: '51 embedding calls measured; ~32 Gemini 4 Neon prompt runs deleted during PG cleanup.',
                },
                {
                    Attempt: 'Run v2 (eval-report-v2.json, slice44-v2-2026-12-02T17-48-55-242Z-422df3be)',
                    CommitSHA: '9a74f65e3f25085ddaab5dd0c5fec3d191078e6e (answers); 166d7c5f9d / 7c69667aae / b3a8d1e689 (judge retries)',
                    Outcome: 'Extraction (55 calls) and all 120 answers completed cleanly on 9a74f65e3f ($3.1028). Judging failed call #1 on MistralLLM content-part array join bug ($0.0043), failed 3 retries on mistral-large-latest reasoning-token exhaustion ($0.0346), switched to non-reasoning mistral-large-2512 and hit HTTP 429 past Q10/60, then resumed Q11-Q60 from local checkpoint (124 total judge calls across two model IDs). Replaced as authoritative verdict record by single-pass v3 below.',
                    MeasuredCostUSD: v2MeasuredCost,
                },
            ],
        },
        Models: {
            Answering: v2Report.Models.Answering,
            Drafter: drafted.DrafterModel,
            Extractor: v2Report.Models.Extractor,
            Judge: {
                ...JUDGE_MODEL,
                ObservedRuntimeModelIDs: rejudgeStage?.ObservedRuntimeModelIDs ?? [JUDGE_MODEL.APIName],
            },
            Embedding: v2Report.Models.Embedding,
        },
        SpendAndTelemetry: {
            ApprovedCeilingUSD: 6.0,
            HardBreakerUSD: HARD_CEILING_USD,
            RejudgePassOnlyCostUSD: rejudgeCost,
            RejudgePassOnlyCalls: rejudgeStage?.CallCount ?? 0,
            RejudgePassOnlyTokens: rejudgeStage?.TotalTokens ?? 0,
            TotalMeasuredCostUSD: v3EndToEndCost,
            TotalAPICalls:
                (v2Report.SpendAndTelemetry.Stages.PipelineEmbedding?.CallCount ?? 0) +
                (v2Report.SpendAndTelemetry.Stages.CWRSExtraction?.CallCount ?? 0) +
                (v2Report.SpendAndTelemetry.Stages.Answering?.CallCount ?? 0) +
                (v2Report.SpendAndTelemetry.Stages.QueryEmbedding?.CallCount ?? 0) +
                (rejudgeStage?.CallCount ?? 0),
            TotalTokens:
                (v2Report.SpendAndTelemetry.Stages.PipelineEmbedding?.TotalTokens ?? 0) +
                (v2Report.SpendAndTelemetry.Stages.CWRSExtraction?.TotalTokens ?? 0) +
                (v2Report.SpendAndTelemetry.Stages.Answering?.TotalTokens ?? 0) +
                (v2Report.SpendAndTelemetry.Stages.QueryEmbedding?.TotalTokens ?? 0) +
                (rejudgeStage?.TotalTokens ?? 0),
            PerStageCallCounts: {
                PipelineEmbedding: v2Report.SpendAndTelemetry.Stages.PipelineEmbedding?.CallCount ?? 0,
                CWRSExtraction: v2Report.SpendAndTelemetry.Stages.CWRSExtraction?.CallCount ?? 0,
                Answering: v2Report.SpendAndTelemetry.Stages.Answering?.CallCount ?? 0,
                QueryEmbedding: v2Report.SpendAndTelemetry.Stages.QueryEmbedding?.CallCount ?? 0,
                PairwiseJudging: rejudgeStage?.CallCount ?? 0,
            },
            Stages: {
                PipelineEmbedding: v2Report.SpendAndTelemetry.Stages.PipelineEmbedding,
                CWRSExtraction: v2Report.SpendAndTelemetry.Stages.CWRSExtraction,
                Answering: v2Report.SpendAndTelemetry.Stages.Answering,
                QueryEmbedding: v2Report.SpendAndTelemetry.Stages.QueryEmbedding,
                PairwiseJudging: rejudgeStage,
            },
        },
        CWRSTestGraphIngestSummary: v2Report.CWRSTestGraphIngestSummary,
        D50TargetDefinitions: D50_TARGETS,
        OverallSummary: summarizeVerdictBucket(verdicts),
        ByGraph: {
            MJCanon: {
                GroupLabelNote: 'The MJ Canon "general-knowledge" group label was fixed in commit 370ad40570 before answering and is kept unchanged; those 15 questions ask for MJ base tables and foreign keys, which is schema-specific rather than general knowledge.',
                Overall: summarizeVerdictBucket(mjVerdicts),
                GeneralKnowledge: summarizeVerdictBucket(mjVerdicts.filter((v) => v.QuestionGroup === 'general-knowledge')),
                DocumentOnly: summarizeVerdictBucket(mjVerdicts.filter((v) => v.QuestionGroup === 'document-only')),
            },
            CWRSTestGraph: {
                Overall: summarizeVerdictBucket(cwrsVerdicts),
                GeneralKnowledge: summarizeVerdictBucket(cwrsVerdicts.filter((v) => v.QuestionGroup === 'general-knowledge')),
                DocumentOnly: summarizeVerdictBucket(cwrsVerdicts.filter((v) => v.QuestionGroup === 'document-only')),
            },
        },
        ByQuestionGroupOverall: {
            GeneralKnowledge: summarizeVerdictBucket(verdicts.filter((v) => v.QuestionGroup === 'general-knowledge')),
            DocumentOnly: summarizeVerdictBucket(verdicts.filter((v) => v.QuestionGroup === 'document-only')),
        },
        PerQuestionVerdicts: verdicts,
    };

    writeFileSync(EVAL_REPORT_V3_PATH, JSON.stringify(report, null, 2) + '\n');
    console.log(`\n[Slice 4.4 v3] COMPLETE! Report written to ${EVAL_REPORT_V3_PATH}`);
    console.log(`[Slice 4.4 v3] Re-judge Cost: $${rejudgeCost.toFixed(4)} USD (${rejudgeStage?.CallCount ?? 0} calls); End-to-End (v2 answers + v3 judge): $${v3EndToEndCost.toFixed(4)} USD; All-Attempts Est: ~$${totalEstimatedAcrossAllAttemptsUSD.toFixed(4)} USD`);
    console.log('[Slice 4.4 v3] OVERALL:', JSON.stringify(report.OverallSummary));
    console.log('[Slice 4.4 v3] MJ Canon (GK):', JSON.stringify(report.ByGraph.MJCanon.GeneralKnowledge));
    console.log('[Slice 4.4 v3] MJ Canon (DocOnly):', JSON.stringify(report.ByGraph.MJCanon.DocumentOnly));
    console.log('[Slice 4.4 v3] CWRS (GK):', JSON.stringify(report.ByGraph.CWRSTestGraph.GeneralKnowledge));
    console.log('[Slice 4.4 v3] CWRS (DocOnly):', JSON.stringify(report.ByGraph.CWRSTestGraph.DocumentOnly));
}

if (REJUDGE_V3_MODE) {
    await runRejudgeV3();
} else {
    await runEvalV2();
}
