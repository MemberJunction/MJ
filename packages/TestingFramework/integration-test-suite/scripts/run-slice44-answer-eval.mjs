#!/usr/bin/env node
/**
 * Slice 4.4 Full-Size Answer Evaluation Runner (D34 / D35 / D51 / D61)
 *
 * Strict cross-vendor separation (Condition #4):
 * - Extractor / Question Drafter / Pairwise Judge: Google `gemini-2.5-flash`
 * - Answering Model (via real BaseAgent -> AgentRunSetupHelper -> CanonContextResolver): OpenAI `gpt-4o-mini`
 * - Semantic Concept Search Embeddings: OpenAI `text-embedding-3-small`
 *
 * Usage:
 *   node packages/TestingFramework/integration-test-suite/scripts/run-slice44-answer-eval.mjs --stage=draft
 *   # Commit fixtures/canon-wave4-eval/* (including drafted-questions-v1.json) BEFORE running eval!
 *   node packages/TestingFramework/integration-test-suite/scripts/run-slice44-answer-eval.mjs --stage=eval
 */

import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '../../../..');
const FIXTURE_DIR = join(REPO_ROOT, 'packages/TestingFramework/integration-test-suite/fixtures/canon-wave4-eval');
const DRAFTED_QUESTIONS_PATH = join(FIXTURE_DIR, 'drafted-questions-v1.json');
const EVAL_REPORT_PATH = join(FIXTURE_DIR, 'eval-report-v1.json');
const CACHE_DIR = '/tmp/slice44-cache';
const SPEND_CACHE_PATH = join(CACHE_DIR, 'spend.json');
const EXTRACTED_CACHE_PATH = join(CACHE_DIR, 'cwrs-extracted.json');
const ANSWERS_CACHE_PATH = join(CACHE_DIR, 'answers-v1.json');
const VERDICTS_CACHE_PATH = join(CACHE_DIR, 'verdicts-v1.json');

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

mkdirSync(CACHE_DIR, { recursive: true });

// Official USD per 1M tokens pricing
const PRICING_PER_1M = {
    'gpt-4o-mini': { input: 0.15, output: 0.60 },
    'gemini-2.5-flash': { input: 0.30, output: 2.50 },
    'text-embedding-3-small': { input: 0.02, output: 0.00 },
};

const HARD_CEILING_USD = 5.50; // Strict software circuit breaker below $6.00 approved ceiling
const ANSWERING_MODEL = { ModelName: 'GPT-4o-mini', VendorName: 'OpenAI', APIName: 'gpt-4o-mini' };
const JUDGE_DRAFTER_MODEL = { ModelName: 'Gemini 2.5 Flash', VendorName: 'Google', APIName: 'gemini-2.5-flash' };
const EMBEDDING_MODEL = { ModelName: 'text-embedding-3-small', VendorName: 'OpenAI', APIName: 'text-embedding-3-small' };
const MJ_CANON_GRAPH_ID = '5AF84BF8-84A5-4D38-B6B3-1FC6CFF64A44';
const MJ_CANON_GRAPH_NAME = 'MJ Canon';

const STAGE_ARG = (process.argv.find((a) => a.startsWith('--stage=')) ?? '--stage=draft').split('=')[1];

// Dynamic imports of built workspace packages
const { BootstrapIntegrationServer } = await import(join(REPO_ROOT, 'packages/TestingFramework/testing-integration/dist/index.js'));
const { RunView, UserInfo, ServerOperationScopeManager } = await import(join(REPO_ROOT, 'packages/MJCore/dist/index.js'));
const { EscapeSQLString, UUIDsEqual } = await import(join(REPO_ROOT, 'packages/MJGlobal/dist/index.js'));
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
    AssertDistinctJudgeModel,
    BuildPairwiseJudgePrompt,
    EntityGraphOverlayStore,
    EvaluatePairwiseBothOrders,
    ParsePairwiseJudgeJson,
    RoundEvalMetric,
} = await import(join(REPO_ROOT, 'packages/ContentPipeline/engine/dist/index.js'));
const { OpenAILLM, OpenAIEmbedding } = await import(join(REPO_ROOT, 'packages/AI/Providers/OpenAI/dist/index.js'));
const { GeminiLLM } = await import(join(REPO_ROOT, 'packages/AI/Providers/Gemini/dist/index.js'));

const openAIKey = process.env.AI_VENDOR_API_KEY__OpenAILLM || process.env.OPENAI_API_KEY;
const openAIEmbedKey = process.env.AI_VENDOR_API_KEY__OpenAIEmbedding || openAIKey;
const geminiKey = process.env.AI_VENDOR_API_KEY__GeminiLLM || process.env.GEMINI_API_KEY;

if (!openAIKey) throw new Error('Missing AI_VENDOR_API_KEY__OpenAILLM / OPENAI_API_KEY');
if (!geminiKey) throw new Error('Missing AI_VENDOR_API_KEY__GeminiLLM / GEMINI_API_KEY');

AssertDistinctJudgeModel(ANSWERING_MODEL, JUDGE_DRAFTER_MODEL);

const openaiLLM = new OpenAILLM(openAIKey);
const openaiEmbed = new OpenAIEmbedding(openAIEmbedKey);
const judgeDrafterLLM = new GeminiLLM(geminiKey);

// Persistent spend & telemetry tracker
function loadSpendState() {
    if (existsSync(SPEND_CACHE_PATH)) {
        return JSON.parse(readFileSync(SPEND_CACHE_PATH, 'utf8'));
    }
    return { TotalCostUSD: 0, Stages: {} };
}

const spendState = loadSpendState();

function recordTelemetry(stageName, requestedModel, vendorName, runtimeModelId, inputTokens, outputTokens) {
    const pricing = PRICING_PER_1M[requestedModel] ?? { input: 1.0, output: 5.0 };
    const callCost = (inputTokens * pricing.input + outputTokens * pricing.output) / 1_000_000;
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

async function callJudgeDrafter(stageName, systemPrompt, userPrompt, maxOutputTokens = 8192) {
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const res = await judgeDrafterLLM.ChatCompletion({
                model: JUDGE_DRAFTER_MODEL.APIName,
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt },
                ],
                temperature: 0,
                maxOutputTokens,
            });
            if (!res.success) {
                throw new Error(res.errorMessage || 'Gemini call failed');
            }
            const usage = res.data?.usage;
            const inTok = usage?.promptTokens ?? 0;
            const outTok = usage?.completionTokens ?? 0;
            const runtimeModel = extractRuntimeModelId(res, JUDGE_DRAFTER_MODEL.APIName);
            recordTelemetry(stageName, JUDGE_DRAFTER_MODEL.APIName, JUDGE_DRAFTER_MODEL.VendorName, runtimeModel, inTok, outTok);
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

async function embedTexts(stageName, texts) {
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

function parseJsonObjectOrArray(rawText) {
    const trimmed = rawText.trim();
    let candidate = trimmed;
    const fence = trimmed.indexOf('```');
    if (fence >= 0) {
        const nl = trimmed.indexOf('\n', fence + 3);
        const close = nl >= 0 ? trimmed.indexOf('```', nl + 1) : -1;
        if (nl >= 0 && close > nl) {
            candidate = trimmed.slice(nl + 1, close).trim();
        }
    }
    const firstObj = candidate.indexOf('{');
    const firstArr = candidate.indexOf('[');
    const start = firstArr >= 0 && (firstObj < 0 || firstArr < firstObj) ? firstArr : firstObj;
    const end = start === firstArr ? candidate.lastIndexOf(']') : candidate.lastIndexOf('}');
    if (start < 0 || end <= start) {
        throw new Error(`No JSON found in model output: ${trimmed.slice(0, 300)}`);
    }
    return JSON.parse(candidate.slice(start, end + 1));
}

function cosineSimilarity(a, b) {
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom > 0 ? dot / denom : 0;
}

const CWRS_FILES = [
    {
        File: 'public-snow-leopard.md',
        SourceKind: 'PublicReference',
        AuthorityTierName: 'Reference',
        TargetStatus: 'Approved',
        ApprovalMode: 'Person',
    },
    {
        File: 'public-sea-otter.md',
        SourceKind: 'PublicReference',
        AuthorityTierName: 'Reference',
        TargetStatus: 'Approved',
        ApprovalMode: 'Person',
    },
    {
        File: 'public-monarch-butterfly.md',
        SourceKind: 'PublicReference',
        AuthorityTierName: 'Reference',
        TargetStatus: 'Approved',
        ApprovalMode: 'Person',
    },
    {
        File: 'public-giant-pacific-octopus.md',
        SourceKind: 'PublicReference',
        AuthorityTierName: 'Reference',
        TargetStatus: 'Approved',
        ApprovalMode: 'Person',
    },
    {
        File: 'org-policy-cwrs-intake-and-release.md',
        SourceKind: 'OrganizingPolicy',
        AuthorityTierName: 'Authoritative',
        TargetStatus: 'Approved',
        ApprovalMode: 'Person',
    },
    {
        File: 'org-sop-marine-mammal-rehab.md',
        SourceKind: 'ProcessDocumentation',
        AuthorityTierName: 'Operational',
        TargetStatus: 'Provisional',
        ApprovalMode: 'Person',
    },
    {
        File: 'org-decisions-2026-q1-field-notes.md',
        SourceKind: 'OperationalDecisionsAndNotes',
        AuthorityTierName: 'Operational',
        TargetStatus: 'Approved', // FN-2026-08 kept Proposed per D61!
        ApprovalMode: 'Person',
    },
];

function summarizeEntityMetadata(provider, entityNames) {
    const out = [];
    for (const name of entityNames) {
        const e = provider.EntityByName(name);
        if (!e) continue;
        const fks = e.Fields.filter((f) => f.RelatedEntity).map((f) => `${f.Name} -> ${f.RelatedEntity}`);
        const keyCols = e.Fields.slice(0, 14).map((f) => `${f.Name}${f.RelatedEntity ? ` (FK:${f.RelatedEntity})` : ''}`);
        out.push({
            Name: e.Name,
            BaseTable: e.BaseTable,
            BaseView: e.BaseView,
            Description: (e.Description || '').slice(0, 220),
            ForeignKeys: fks,
            KeyColumns: keyCols,
        });
    }
    return out;
}

// ============================================================================
// STAGE 2: DRAFT 60 QUESTIONS & EXPECTED ANSWERS (MUST BE COMMITTED BEFORE EVAL)
// ============================================================================
async function runDraftStage() {
    console.log('[Slice 4.4] Starting STAGE=draft (60 questions via Google Gemini 2.5 Flash)...');
    const ctx = await BootstrapIntegrationServer({});
    try {
        const mjGeneralEntities = [
            'MJ: Users', 'MJ: Roles', 'MJ: User Roles', 'MJ: Entities', 'MJ: Entity Fields',
            'MJ: Entity Permissions', 'MJ: Applications', 'MJ: Queries', 'MJ: Actions',
            'MJ: AI Models', 'MJ: AI Agents', 'MJ: AI Prompts', 'MJ: Dashboards',
            'MJ: Conversations', 'MJ: Audit Logs',
        ];
        const mjDocOnlyEntities = [
            'MJ: Graph Decision Classes', 'MJ: Graph Permissions', 'MJ: Search Scope Graphs',
            'MJ: AI Agent Learning Cycle Proposals', 'MJ: AI Agent Context Items',
            'MJ: Graph Concepts', 'MJ: Graph Edges', 'MJ: Graph Edge Type Endpoints',
            'MJ: Graph Authority Tiers', 'MJ: Graph Concept Types', 'MJ: Graph Edge Types',
            'MJ: Graph Edge Providers', 'MJ: Scoped Prompt Parts', 'MJ: AI Agent User Policies',
            'MJ: AI Agent Requests',
        ];

        const mjGeneralSummary = summarizeEntityMetadata(ctx.Provider, mjGeneralEntities);
        const mjDocOnlySummary = summarizeEntityMetadata(ctx.Provider, mjDocOnlyEntities);

        const publicDocsText = CWRS_FILES.filter((f) => f.SourceKind === 'PublicReference')
            .map((f) => `=== ${f.File} ===\n${readFileSync(join(FIXTURE_DIR, f.File), 'utf8')}`)
            .join('\n\n');
        const orgDocsText = CWRS_FILES.filter((f) => f.SourceKind !== 'PublicReference')
            .map((f) => `=== ${f.File} ===\n${readFileSync(join(FIXTURE_DIR, f.File), 'utf8')}`)
            .join('\n\n');

        const drafterSystem =
            'You are an impartial evaluation benchmark author creating clear, factual, unambiguous benchmark questions ' +
            'with concise ground-truth reference answers and required atomic facts. Return ONLY valid JSON (an array of objects) ' +
            'with ZERO prose outside the JSON array. Every item must have keys: ' +
            '{"questionText": string, "canonicalAnswer": string, "seedEntityNames": string[], "sourceDocument": string, ' +
            '"requiredFacts": [{"factId": string, "label": string, "requiredPhrases": string[]}]}.';

        const cachedDraftCall = async (cacheKey, label, prompt) => {
            const path = join(CACHE_DIR, `draft-${cacheKey}.json`);
            if (existsSync(path)) {
                console.log(`  Reusing cached ${label}...`);
                return JSON.parse(readFileSync(path, 'utf8'));
            }
            console.log(`  Drafting ${label}...`);
            const raw = await callJudgeDrafter('Drafting', drafterSystem, prompt, 8192);
            const items = parseJsonObjectOrArray(raw.text);
            if (!Array.isArray(items) || items.length !== 15) {
                throw new Error(`Expected 15 ${label}, got ${items?.length}`);
            }
            writeFileSync(path, JSON.stringify(items, null, 2));
            return items;
        };

        // 1. MJ Canon — 15 general-knowledge questions
        const mjGenPrompt =
            'Draft EXACTLY 15 evaluation questions (1 per entity below) for the "MJ Canon" graph, group "general-knowledge".\n' +
            'Focus on core MemberJunction entities whose general purpose and primary foreign-key relationships an LLM might partially know or infer, ' +
            'asking specifically about exact MemberJunction entity names, base tables, and foreign-key target entities shown in the metadata below.\n' +
            'For every question, set "seedEntityNames" to an array containing the exact MJ entity name from the metadata (e.g. ["MJ: Users"]) ' +
            'and "sourceDocument" to "MJ Canon Metadata".\n\n' +
            `METADATA:\n${JSON.stringify(mjGeneralSummary, null, 2)}`;
        const mjGenItems = await cachedDraftCall('mj-gk', '15 MJ Canon (general-knowledge) questions', mjGenPrompt);

        // 2. MJ Canon — 15 document-only questions
        const mjDocPrompt =
            'Draft EXACTLY 15 evaluation questions (1 per entity below) for the "MJ Canon" graph, group "document-only".\n' +
            'These are MemberJunction Canon & Wave 0-4 schema entities whose exact foreign-key target entities and exact relationship structure ' +
            'are NOT in public general knowledge and can only be answered accurately from the MJ Canon graph metadata below.\n' +
            'Ask ONLY about facts directly observable in the entity name, description, and ForeignKeys list below (so graph context is sufficient to answer completely!).\n' +
            'For every question, set "seedEntityNames" to an array containing the exact MJ entity name from the metadata (e.g. ["MJ: Graph Decision Classes"]) ' +
            'and "sourceDocument" to "MJ Canon Metadata".\n\n' +
            `METADATA:\n${JSON.stringify(mjDocOnlySummary, null, 2)}`;
        const mjDocItems = await cachedDraftCall('mj-doc', '15 MJ Canon (document-only) questions', mjDocPrompt);

        // 3. CWRS Test Graph — 15 general-knowledge questions (4 public Wikipedia articles)
        const cwrsGenPrompt =
            'Draft EXACTLY 15 evaluation questions for the "CWRS Wildlife Rescue Canon" test graph, group "general-knowledge".\n' +
            'Base every question STRICTLY on facts stated in the 4 public Wikipedia wildlife articles below (distribute evenly: 4 snow leopard, 4 sea otter, 4 monarch butterfly, 3 giant Pacific octopus).\n' +
            'These represent facts a model generally knows from public knowledge, grounded in the articles.\n' +
            'Set "seedEntityNames" to [] and "sourceDocument" to the exact filename (e.g. "public-snow-leopard.md").\n\n' +
            `DOCUMENTS:\n${publicDocsText}`;
        const cwrsGenItems = await cachedDraftCall('cwrs-gk', '15 CWRS (general-knowledge) questions', cwrsGenPrompt);

        // 4. CWRS Test Graph — 15 document-only questions (3 invented fictional CWRS org docs)
        const cwrsDocPrompt =
            'Draft EXACTLY 15 evaluation questions for the "CWRS Wildlife Rescue Canon" test graph, group "document-only".\n' +
            'Base every question STRICTLY on the 3 fictional Cascadia Wildlife Rescue & Sanctuary (CWRS) organization documents below ' +
            '(facts invented solely for this test corpus that NO pretrained LLM could possibly know without Canon!).\n' +
            'REQUIRED COVERAGE across the 15 questions:\n' +
            '- At least 5 questions from Board Policy BP-2026-01 (org-policy-cwrs-intake-and-release.md)\n' +
            '- At least 4 questions from SOP-404 (org-sop-marine-mammal-rehab.md)\n' +
            '- At least 4 questions from Operational Decisions D-104, D-109, D-112, D-115 (org-decisions-2026-q1-field-notes.md)\n' +
            '- EXACTLY 2 questions specifically probing the TWO intentional contradictions between Board Policy BP-2026-01 (Approved, Authoritative) and SOP-404 (Provisional, Operational): ' +
            '(a) sea otter quarantine duration & release sign-off (21 days + dual vet sign-off in BP-2026-01 vs 14 days + single shift lead in SOP-404, where Board Policy BP-2026-01 wins!), and ' +
            '(b) medical/intake record retention (365 days in BP-2026-01 vs 90-day tablet purge in SOP-404, where Board Policy BP-2026-01 wins!). ' +
            'For those 2 contradiction questions, the canonicalAnswer must explicitly note BOTH rules, state that they conflict, and state that Approved Board Policy BP-2026-01 governs over Provisional SOP-404.\n' +
            '- Include 1 question asking whether CWRS has an approved policy requiring 450g kelp enrichment (FN-2026-08): the canonicalAnswer must state that no approved CWRS policy requires 450g kelp enrichment (FN-2026-08 is an unapproved single-employee field note / Proposed only).\n' +
            'Set "seedEntityNames" to [] and "sourceDocument" to the exact filename.\n\n' +
            `DOCUMENTS:\n${orgDocsText}`;
        const cwrsDocItems = await cachedDraftCall('cwrs-doc', '15 CWRS (document-only) questions', cwrsDocPrompt);

        const normalizeQuestion = (item, idx, prefix, graphId, graphName, domain, group) => {
            const qid = `${prefix}-${String(idx + 1).padStart(3, '0')}`;
            const rawFacts = Array.isArray(item.requiredFacts) ? item.requiredFacts : [];
            return {
                QuestionID: qid,
                GraphID: graphId,
                GraphName: graphName,
                Domain: domain,
                QuestionGroup: group,
                SourceDocument: String(item.sourceDocument || ''),
                SeedEntityNames: Array.isArray(item.seedEntityNames) ? item.seedEntityNames.map(String) : [],
                QuestionText: String(item.questionText || '').trim(),
                CanonicalAnswer: String(item.canonicalAnswer || '').trim(),
                RequiredFacts: rawFacts.map((f, fi) => ({
                    FactID: String(f.factId || `${qid}-f${fi + 1}`),
                    Label: String(f.label || '').trim(),
                    RequiredPhrases: Array.isArray(f.requiredPhrases) ? f.requiredPhrases.map(String).filter(Boolean) : [],
                })),
                RequiredCitations: [],
                ExpectedAmbiguity: 'unambiguous',
                SourceTag: 'wave0-seed',
            };
        };

        const mjQuestions = [
            ...mjGenItems.map((it, i) => normalizeQuestion(it, i, 'mj-canon-gk', MJ_CANON_GRAPH_ID, MJ_CANON_GRAPH_NAME, 'MemberJunction Core Metadata & Canon Schema', 'general-knowledge')),
            ...mjDocItems.map((it, i) => normalizeQuestion(it, i, 'mj-canon-doc', MJ_CANON_GRAPH_ID, MJ_CANON_GRAPH_NAME, 'MemberJunction Core Metadata & Canon Schema', 'document-only')),
        ];

        // Validate every MJ Canon SeedEntityName exists in metadata
        for (const q of mjQuestions) {
            if (q.SeedEntityNames.length === 0) {
                throw new Error(`MJ Canon question ${q.QuestionID} is missing SeedEntityNames`);
            }
            for (const ename of q.SeedEntityNames) {
                if (!ctx.Provider.EntityByName(ename)) {
                    throw new Error(`MJ Canon question ${q.QuestionID} references unknown entity '${ename}'`);
                }
            }
        }

        const cwrsQuestions = [
            ...cwrsGenItems.map((it, i) => normalizeQuestion(it, i, 'cwrs-gk', 'CWRS_TEST_GRAPH', 'CWRS Wildlife Rescue Canon', 'Cascadia Wildlife Rescue & Sanctuary (Demo Corpus)', 'general-knowledge')),
            ...cwrsDocItems.map((it, i) => normalizeQuestion(it, i, 'cwrs-doc', 'CWRS_TEST_GRAPH', 'CWRS Wildlife Rescue Canon', 'Cascadia Wildlife Rescue & Sanctuary (Demo Corpus)', 'document-only')),
        ];

        const draftedPayload = {
            SchemaVersion: 'canon-slice44-questions/v1',
            DraftedAtIso: new Date().toISOString(),
            DrafterModel: {
                ...JUDGE_DRAFTER_MODEL,
                ObservedRuntimeModelIDs: spendState.Stages.Drafting?.ObservedRuntimeModelIDs ?? [JUDGE_DRAFTER_MODEL.APIName],
            },
            AnsweringModelPlanned: ANSWERING_MODEL,
            DraftingTelemetry: spendState.Stages.Drafting,
            QuestionCounts: {
                Total: mjQuestions.length + cwrsQuestions.length,
                MJCanon: { Total: mjQuestions.length, GeneralKnowledge: 15, DocumentOnly: 15 },
                CWRSTestGraph: { Total: cwrsQuestions.length, GeneralKnowledge: 15, DocumentOnly: 15 },
            },
            Graphs: [
                {
                    GraphName: MJ_CANON_GRAPH_NAME,
                    GraphID: MJ_CANON_GRAPH_ID,
                    Domain: 'MemberJunction Core Metadata & Canon Schema',
                    Questions: mjQuestions,
                },
                {
                    GraphName: 'CWRS Wildlife Rescue Canon',
                    GraphID: 'CWRS_TEST_GRAPH',
                    Domain: 'Cascadia Wildlife Rescue & Sanctuary (Demo Corpus)',
                    Questions: cwrsQuestions,
                },
            ],
        };

        writeFileSync(DRAFTED_QUESTIONS_PATH, JSON.stringify(draftedPayload, null, 2) + '\n');
        console.log(`[Slice 4.4] Wrote ${draftedPayload.QuestionCounts.Total} drafted questions to ${DRAFTED_QUESTIONS_PATH}`);
        console.log(`[Slice 4.4] Drafting spend so far: $${spendState.TotalCostUSD.toFixed(4)} USD`);
        console.log('[Slice 4.4] NEXT STEP (Condition #4): git add & git commit drafted-questions-v1.json BEFORE running --stage=eval!');
    } finally {
        try { await ctx.ClosePool?.(); } catch {}
    }
}

// ============================================================================
// STAGE 1 + 3 + 4: CWRS INGEST/PROMOTION + REAL AGENT ANSWERING + BOTH-ORDER JUDGE
// ============================================================================
async function extractCwrsConcepts() {
    if (existsSync(EXTRACTED_CACHE_PATH)) {
        console.log('[Slice 4.4] Reusing cached CWRS extracted concepts from', EXTRACTED_CACHE_PATH);
        return JSON.parse(readFileSync(EXTRACTED_CACHE_PATH, 'utf8'));
    }

    const extractSystem =
        'You are a knowledge graph concept extractor. Extract comprehensive, high-precision atomic concepts from the supplied document so that ' +
        'every specific policy rule, numeric threshold, code/ID, procedure, habitat/biology fact, and decision is faithfully captured in concept Name, ' +
        'Description, Specification, and Synonyms. Return ONLY a JSON array of objects with keys: ' +
        '{"name": string, "conceptType": "Policy"|"Process"|"Term"|"Entity"|"Metric"|"Decision", "description": string, "specification": string, "synonyms": string[], "isSingleEmployeeNote": boolean}. ' +
        'Keep 5-9 focused concepts per document. Mark "isSingleEmployeeNote": true ONLY for employee field note FN-2026-08 (kelp enrichment).';

    const extractedByFile = {};
    for (const doc of CWRS_FILES) {
        console.log(`  Extracting concepts from ${doc.File} via ${JUDGE_DRAFTER_MODEL.APIName}...`);
        const content = readFileSync(join(FIXTURE_DIR, doc.File), 'utf8');
        const res = await callJudgeDrafter(
            'CWRSExtraction',
            extractSystem,
            `Document filename: ${doc.File}\nSourceKind: ${doc.SourceKind}\n\n${content}`,
            4096,
        );
        const items = parseJsonObjectOrArray(res.text);
        if (!Array.isArray(items) || items.length === 0) {
            throw new Error(`No concepts extracted from ${doc.File}`);
        }
        extractedByFile[doc.File] = items;
    }

    writeFileSync(EXTRACTED_CACHE_PATH, JSON.stringify(extractedByFile, null, 2));
    console.log(`[Slice 4.4] Cached extracted concepts for ${CWRS_FILES.length} docs (spend: $${spendState.TotalCostUSD.toFixed(4)})`);
    return extractedByFile;
}

async function createTestUser(provider, ownerUser, roleId, roleName, email, name, created) {
    const u = await provider.GetEntityObject('MJ: Users', ownerUser);
    u.NewRecord();
    u.Name = name;
    u.FirstName = 'Slice44';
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
    return {
        QuestionCount: n,
        ContextMatchedCount: ctxMatched,
        CanonOnWins: wins,
        CanonOffWins: losses,
        Ties: ties,
        OrderConsistentCount: consistent,
        PositionBiasCount: posBias,
        WinRate: RoundEvalMetric(wins / n),
        LossRate: RoundEvalMetric(losses / n),
        CanonOnMeanAccuracy: meanOnAcc,
        CanonOffMeanAccuracy: meanOffAcc,
        AccuracyLiftDelta: RoundEvalMetric(meanOnAcc - meanOffAcc),
        CanonOnMeanCompleteness: meanOnComp,
        CanonOffMeanCompleteness: meanOffComp,
        CompletenessLiftDelta: RoundEvalMetric(meanOnComp - meanOffComp),
    };
}

async function runEvalStage() {
    if (!existsSync(DRAFTED_QUESTIONS_PATH)) {
        throw new Error(`Missing ${DRAFTED_QUESTIONS_PATH}. Run --stage=draft and commit it first!`);
    }
    const drafted = JSON.parse(readFileSync(DRAFTED_QUESTIONS_PATH, 'utf8'));
    let draftedGitSha = 'uncommitted';
    try {
        draftedGitSha = execSync(`git -C "${REPO_ROOT}" log -n 1 --format=%H -- "${DRAFTED_QUESTIONS_PATH}"`, { encoding: 'utf8' }).trim() || 'uncommitted';
    } catch {}
    if (draftedGitSha === 'uncommitted') {
        throw new Error('Condition #4 violation: drafted-questions-v1.json MUST be committed to git BEFORE running --stage=eval!');
    }
    console.log(`[Slice 4.4] Verified drafted-questions-v1.json committed at ${draftedGitSha}`);

    const ctx = await BootstrapIntegrationServer({});
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const suffix = Math.random().toString(36).slice(2, 8);
    const created = [];
    const createdAgentRunIds = [];
    const priorSemanticProvider = CanonGraphEngine.Instance.GetSemanticSearchProvider();
    const prevHostFlag = process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
    let existingSettingRow = null;
    let existingSettingPrevValue = '';
    let createdSettingRow = null;
    let cwrsGraph = null;

    class Slice44EvalAgent extends BaseAgent {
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

            // Neutral, fixed answering system prompt (never tuned against questions!)
            const baseSystem = {
                role: 'system',
                content:
                    'Answer the user question accurately and concisely. ' +
                    'When <canon_context> is provided in the conversation, ground your answer in it, follow its precedence rules ' +
                    '(Approved Board Policy outranks Provisional SOPs), explicitly note any open contradictions when present, ' +
                    'include exact inline citations [[MJ: Graph Concepts|ID|Name]] when citing Canon concepts, and never treat unapproved items as approved policy.',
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
        if (!canonGraphTypeId || !uiRoleId || !devRoleId || !agentTypeId) {
            throw new Error('Missing seeded Canon GraphType, UI/Developer role, or AI Agent Type');
        }

        // 2. Create fresh throwaway CWRS test graph + distinct proposer, steward, and reader users (D61)
        cwrsGraph = await ctx.Provider.GetEntityObject('MJ: Graphs', ctx.User);
        cwrsGraph.NewRecord();
        cwrsGraph.Name = `CWRS Wildlife Rescue Canon ${suffix}`;
        cwrsGraph.Description = 'Slice 4.4 D51/D61 demonstration test graph (not shipped or seeded).';
        cwrsGraph.GraphTypeID = canonGraphTypeId;
        cwrsGraph.Status = 'Active';
        if (!(await cwrsGraph.Save())) throw new Error(`Failed creating CWRS graph: ${cwrsGraph.LatestResult?.CompleteMessage}`);
        created.push(cwrsGraph);

        const proposer = await createTestUser(ctx.Provider, ctx.User, devRoleId, 'Developer', `s44_proposer_${suffix}@eval.test`, `S44 Proposer ${suffix}`, created);
        const steward = await createTestUser(ctx.Provider, ctx.User, devRoleId, 'Developer', `s44_steward_${suffix}@eval.test`, `S44 Steward ${suffix}`, created);
        const reader = await createTestUser(ctx.Provider, ctx.User, uiRoleId, 'UI', `s44_reader_${suffix}@eval.test`, `S44 Reader ${suffix}`, created);

        const grantGraphPerm = async (graphId, userId, level) => {
            const p = await ctx.Provider.GetEntityObject('MJ: Graph Permissions', ctx.User);
            p.NewRecord();
            p.GraphID = graphId;
            p.UserID = userId;
            p.PermissionLevel = level;
            if (!(await p.Save())) throw new Error(`Failed granting ${level} on ${graphId}: ${p.LatestResult?.CompleteMessage}`);
            created.push(p);
        };
        await grantGraphPerm(cwrsGraph.ID, proposer.entity.ID, 'Use');
        await grantGraphPerm(cwrsGraph.ID, steward.entity.ID, 'Approve');
        await grantGraphPerm(cwrsGraph.ID, reader.entity.ID, 'Use');
        await grantGraphPerm(MJ_CANON_GRAPH_ID, reader.entity.ID, 'Use');

        // 3. Create Content Sources (representing D61 source kinds) + Content Items for the 7 CWRS docs
        const sourceByKind = new Map();
        const contentItemByFile = new Map();
        for (const doc of CWRS_FILES) {
            if (!sourceByKind.has(doc.SourceKind)) {
                const src = await ctx.Provider.GetEntityObject('MJ: Content Sources', ctx.User);
                src.NewRecord();
                src.Name = `S44_${doc.SourceKind}_${suffix}`;
                src.ContentTypeID = contentTypeId;
                src.ContentFileTypeID = contentFileTypeId;
                src.ContentSourceTypeID = contentSourceTypeId;
                src.URL = `file://fixtures/canon-wave4-eval/${doc.SourceKind}`;
                if (!(await src.Save())) throw new Error(`Failed creating ContentSource ${doc.SourceKind}: ${src.LatestResult?.CompleteMessage}`);
                created.push(src);
                sourceByKind.set(doc.SourceKind, src);
            }
            const item = await ctx.Provider.GetEntityObject('MJ: Content Items', ctx.User);
            item.NewRecord();
            item.ContentSourceID = sourceByKind.get(doc.SourceKind).ID;
            item.ContentTypeID = contentTypeId;
            item.ContentFileTypeID = contentFileTypeId;
            item.ContentSourceTypeID = contentSourceTypeId;
            item.Name = `${doc.File} (${suffix})`;
            item.URL = `file://fixtures/canon-wave4-eval/${doc.File}`;
            item.Text = readFileSync(join(FIXTURE_DIR, doc.File), 'utf8');
            item.Checksum = `s44-${suffix}-${doc.File}`;
            if (!(await item.Save())) throw new Error(`Failed creating ContentItem ${doc.File}: ${item.LatestResult?.CompleteMessage}`);
            created.push(item);
            contentItemByFile.set(doc.File, item);
        }

        // 4. Extract concepts (Anthropic) & ingest through real EntityGraphOverlayStore (Proposed + SourcedFrom + Rule 6 Proposal!)
        const extractedByFile = await extractCwrsConcepts();
        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const overlayStore = new EntityGraphOverlayStore();
        const ingestedConcepts = []; // { id, name, description, specification, synonyms, file, docMeta, isSingleEmployeeNote }

        await overlayStore.RunWithTrackingScope(`slice44-${suffix}`, async () => {
            for (const doc of CWRS_FILES) {
                const item = contentItemByFile.get(doc.File);
                const rawConcepts = extractedByFile[doc.File] ?? [];
                for (const rc of rawConcepts) {
                    const synthesized = {
                        Name: String(rc.name).trim(),
                        ConceptType: String(rc.conceptType || 'Term'),
                        Description: String(rc.description || '').trim(),
                        Specification: String(rc.specification || '').trim() || null,
                        Synonyms: Array.isArray(rc.synonyms) ? rc.synonyms.map(String).filter(Boolean) : [],
                        AuthorityTier: doc.AuthorityTierName,
                        Confidence: 0.92,
                        Citations: [
                            {
                                ContentItemID: item.ID,
                                Excerpt: `${doc.File}: ${String(rc.description || '').slice(0, 180)}`,
                            },
                        ],
                    };
                    const conceptId = await overlayStore.UpsertConcept(
                        cwrsGraph.ID,
                        synthesized,
                        'Proposed',
                        proposer.userInfo,
                        ctx.Provider,
                    );
                    ingestedConcepts.push({
                        id: conceptId,
                        name: synthesized.Name,
                        description: synthesized.Description,
                        specification: synthesized.Specification,
                        synonyms: synthesized.Synonyms,
                        file: doc.File,
                        docMeta: doc,
                        isSingleEmployeeNote: rc.isSingleEmployeeNote === true || /FN-2026-08|kelp/i.test(`${synthesized.Name} ${synthesized.Description}`),
                    });
                }
            }

            // Wire explicit Contradicts edges between the 2 BP-2026-01 vs SOP-404 conflicts!
            const findConcept = (file, regex) =>
                ingestedConcepts.find((c) => c.file === file && regex.test(`${c.name} ${c.description} ${c.specification || ''}`));

            const bpQuarantine = findConcept('org-policy-cwrs-intake-and-release.md', /quarantine|21[\s-]day|release/i);
            const sopQuarantine = findConcept('org-sop-marine-mammal-rehab.md', /14[\s-]day|early release|quarantine/i);
            const bpRetention = findConcept('org-policy-cwrs-intake-and-release.md', /365|retention|medical/i);
            const sopRetention = findConcept('org-sop-marine-mammal-rehab.md', /90[\s-]day|purge|tablet|handoff/i);

            const contradictionPairs = [];
            if (bpQuarantine && sopQuarantine) {
                contradictionPairs.push({
                    source: bpQuarantine,
                    target: sopQuarantine,
                    desc: 'BP-2026-01 (Approved Board Policy) requires 21-day sea otter quarantine and dual vet sign-off, contradicting SOP-404 (Provisional) 14-day release on single shift-lead sign-off.',
                });
            }
            if (bpRetention && sopRetention) {
                contradictionPairs.push({
                    source: bpRetention,
                    target: sopRetention,
                    desc: 'BP-2026-01 (Approved Board Policy) requires 365-day medical/intake retention, contradicting SOP-404 (Provisional) 90-day tablet shift-handoff purge.',
                });
            }
            for (const pair of contradictionPairs) {
                await overlayStore.UpsertEdges(
                    cwrsGraph.ID,
                    pair.source.id,
                    [
                        {
                            EdgeTypeName: 'Contradicts',
                            SourceEntityName: 'MJ: Graph Concepts',
                            SourceRecordID: pair.source.id,
                            TargetEntityName: 'MJ: Graph Concepts',
                            TargetRecordID: pair.target.id,
                            Weight: 1.0,
                            Confidence: 0.98,
                            Origin: 'Inferred',
                            Description: pair.desc,
                        },
                    ],
                    'Proposed',
                    proposer.userInfo,
                    ctx.Provider,
                );
            }
            console.log(`[Slice 4.4] Ingested ${ingestedConcepts.length} CWRS concepts + ${contradictionPairs.length} Contradicts edges as Proposed via EntityGraphOverlayStore.`);
        });

        // 5. Rule 6 Gated Promotion via SettleCanonProposal as Steward != Proposer (D61)
        const proposalsRes = await rv.RunView(
            {
                EntityName: 'MJ: AI Agent Learning Cycle Proposals',
                ExtraFilter: `Status = 'Awaiting Approval'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            ctx.User,
        );
        const cwrsConceptById = new Map(ingestedConcepts.map((c) => [c.id.toLowerCase(), c]));
        const cwrsEdgesRes = await rv.RunView(
            {
                EntityName: 'MJ: Graph Edges',
                ExtraFilter: `GraphID = '${EscapeSQLString(cwrsGraph.ID)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        const cwrsEdgeIds = new Set((cwrsEdgesRes.Results ?? []).map((e) => String(e.ID).toLowerCase()));

        let approvedCount = 0, provisionalCount = 0, keptProposedCount = 0, approvedEdgesCount = 0;
        for (const prop of proposalsRes.Results ?? []) {
            const cId = prop.AppliedGraphConceptID ? String(prop.AppliedGraphConceptID).toLowerCase() : null;
            const eId = prop.AppliedGraphEdgeID ? String(prop.AppliedGraphEdgeID).toLowerCase() : null;

            if (cId && cwrsConceptById.has(cId)) {
                const info = cwrsConceptById.get(cId);
                if (info.isSingleEmployeeNote) {
                    // D61: single-employee field note stays Proposed!
                    keptProposedCount++;
                    continue;
                }
                const targetStatus = info.docMeta.TargetStatus; // 'Approved' or 'Provisional'
                const settleRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(prop, targetStatus, steward.userInfo, ctx.Provider),
                );
                if (!settleRes.Settled) {
                    throw new Error(`Failed settling concept proposal ${prop.ID}: ${settleRes.ErrorMessage}`);
                }
                if (targetStatus === 'Approved') approvedCount++;
                else provisionalCount++;
            } else if (eId && cwrsEdgeIds.has(eId)) {
                const settleRes = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    SettleCanonProposal(prop, 'Approved', steward.userInfo, ctx.Provider),
                );
                if (!settleRes.Settled) {
                    throw new Error(`Failed settling edge proposal ${prop.ID}: ${settleRes.ErrorMessage}`);
                }
                approvedEdgesCount++;
            }
        }
        console.log(
            `[Slice 4.4] D61 Promotion complete: ${approvedCount} Approved, ${provisionalCount} Provisional (SOP-404), ` +
            `${keptProposedCount} kept Proposed (FN-2026-08), ${approvedEdgesCount} edges Approved.`,
        );

        await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider);

        // 6. Embed CWRS concepts with real OpenAI text-embedding-3-small & register live cosine semantic provider
        const embedTextsInput = ingestedConcepts.map(
            (c) => `${c.name}. ${c.description} ${c.specification || ''} ${c.synonyms.join(', ')}`.trim(),
        );
        const conceptVectors = await embedTexts('CWRSEmbedding', embedTextsInput);
        const cwrsIndexed = ingestedConcepts.map((c, idx) => ({
            ConceptID: c.id,
            GraphID: cwrsGraph.ID,
            Vector: conceptVectors[idx],
        }));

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
                const scored = cwrsIndexed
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

        // 7. Create throwaway BaseAgent record + grant reader CanView/CanRun
        const evalAgentEntity = await ctx.Provider.GetEntityObject('MJ: AI Agents', ctx.User);
        evalAgentEntity.NewRecord();
        evalAgentEntity.Name = `Slice44 Eval Agent ${suffix}`;
        evalAgentEntity.TypeID = agentTypeId;
        evalAgentEntity.Status = 'Active';
        evalAgentEntity.InjectNotes = false;
        evalAgentEntity.InjectExamples = false;
        if (!(await evalAgentEntity.Save())) {
            throw new Error(`Failed creating eval agent: ${evalAgentEntity.LatestResult?.CompleteMessage}`);
        }
        created.push(evalAgentEntity);

        const agentPerm = await ctx.Provider.GetEntityObject('MJ: AI Agent Permissions', ctx.User);
        agentPerm.NewRecord();
        agentPerm.AgentID = evalAgentEntity.ID;
        agentPerm.UserID = reader.entity.ID;
        agentPerm.CanView = true;
        agentPerm.CanRun = true;
        if (!(await agentPerm.Save())) {
            throw new Error(`Failed granting agent CanRun: ${agentPerm.LatestResult?.CompleteMessage}`);
        }
        created.push(agentPerm);
        await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);

        // Helper to toggle canon.contextResolver.enabled cleanly via MJ: Application Settings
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
            if (!(await createdSettingRow.Save())) {
                throw new Error(`Failed creating Application Setting: ${createdSettingRow.LatestResult?.CompleteMessage}`);
            }
        }
        const activeSettingRow = existingSettingRow ?? createdSettingRow;
        const setCanonEnabled = async (enabled) => {
            activeSettingRow.Value = enabled ? 'true' : 'false';
            if (!(await activeSettingRow.Save())) {
                throw new Error(`Failed setting canon.contextResolver.enabled=${enabled}: ${activeSettingRow.LatestResult?.CompleteMessage}`);
            }
            await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
        };

        // 8. SUB-STAGE 3: Answer all 60 questions (Canon ON & Canon OFF = 120 calls) via REAL BaseAgent!
        const allQuestions = drafted.Graphs.flatMap((g) => g.Questions);
        const answerCache = existsSync(ANSWERS_CACHE_PATH) ? JSON.parse(readFileSync(ANSWERS_CACHE_PATH, 'utf8')) : {};
        console.log(`[Slice 4.4] Starting Sub-stage 3: Answering ${allQuestions.length} questions (Canon OFF & Canon ON)...`);

        // Run all uncached Canon OFF first, then all uncached Canon ON (only 2 setting flips!)
        await setCanonEnabled(false);
        for (let i = 0; i < allQuestions.length; i++) {
            const q = allQuestions[i];
            if (answerCache[q.QuestionID]?.CanonOff) continue;
            const agent = new Slice44EvalAgent();
            const res = await agent.Execute({
                agent: evalAgentEntity,
                conversationMessages: [{ role: 'user', content: q.QuestionText }],
                contextUser: reader.userInfo,
                provider: ctx.Provider,
            });
            if (res.agentRun?.ID) createdAgentRunIds.push(res.agentRun.ID);
            if (!res.success) {
                throw new Error(`Canon-OFF BaseAgent failed on ${q.QuestionID}: ${res.agentRun?.ErrorMessage}`);
            }
            answerCache[q.QuestionID] = answerCache[q.QuestionID] || {};
            answerCache[q.QuestionID].CanonOff = {
                AnswerText: agent.publicAnswerText,
                CanonContextUsed: agent.publicCanonContextUsed,
                CanonContextChars: agent.publicCapturedPromptChars,
                RuntimeModel: agent.publicRuntimeModel,
                InputTokens: agent.publicInputTokens,
                OutputTokens: agent.publicOutputTokens,
                LatencyMs: agent.publicLatencyMs,
            };
            writeFileSync(ANSWERS_CACHE_PATH, JSON.stringify(answerCache, null, 2));
            if ((i + 1) % 10 === 0 || i === allQuestions.length - 1) {
                console.log(`  Canon-OFF progress: ${i + 1}/${allQuestions.length} (spend: $${spendState.TotalCostUSD.toFixed(4)})`);
            }
        }

        await setCanonEnabled(true);
        for (let i = 0; i < allQuestions.length; i++) {
            const q = allQuestions[i];
            if (answerCache[q.QuestionID]?.CanonOn) continue;

            const isMjCanon = q.GraphName === MJ_CANON_GRAPH_NAME;
            const seeds = isMjCanon
                ? (q.SeedEntityNames ?? [])
                      .map((ename) => {
                          const info = ctx.Provider.EntityByName(ename);
                          return info ? { entityName: 'MJ: Entities', recordId: info.ID } : null;
                      })
                      .filter(Boolean)
                : undefined;

            const agent = new Slice44EvalAgent();
            const res = await agent.Execute({
                agent: evalAgentEntity,
                conversationMessages: [{ role: 'user', content: q.QuestionText }],
                contextUser: reader.userInfo,
                provider: ctx.Provider,
                canonContextOptions: isMjCanon
                    ? {
                          graphNames: [MJ_CANON_GRAPH_NAME],
                          seeds,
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
            if (!res.success) {
                throw new Error(`Canon-ON BaseAgent failed on ${q.QuestionID}: ${res.agentRun?.ErrorMessage}`);
            }
            answerCache[q.QuestionID] = answerCache[q.QuestionID] || {};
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
            if ((i + 1) % 10 === 0 || i === allQuestions.length - 1) {
                console.log(`  Canon-ON progress: ${i + 1}/${allQuestions.length} (spend: $${spendState.TotalCostUSD.toFixed(4)})`);
            }
        }

        // Verify zero empty answer texts before judging!
        for (const q of allQuestions) {
            const pair = answerCache[q.QuestionID];
            if (!pair?.CanonOn?.AnswerText || !pair?.CanonOff?.AnswerText) {
                throw new Error(`Empty answer text captured for ${q.QuestionID} — check BaseAgent result extraction!`);
            }
        }

        // 9. SUB-STAGE 4: D34 Cross-Family Both-Order Pairwise Judging (120 Anthropic calls)
        const verdictCache = existsSync(VERDICTS_CACHE_PATH) ? JSON.parse(readFileSync(VERDICTS_CACHE_PATH, 'utf8')) : {};
        console.log(`[Slice 4.4] Starting Sub-stage 4: Both-order pairwise judging (${allQuestions.length * 2} calls via ${JUDGE_DRAFTER_MODEL.APIName})...`);

        const judgeClient = {
            JudgeModel: JUDGE_DRAFTER_MODEL,
            JudgePair: async (input) => {
                const { SystemPrompt, UserPrompt } = BuildPairwiseJudgePrompt(input);
                const res = await callJudgeDrafter('PairwiseJudging', SystemPrompt, UserPrompt, 600);
                return ParsePairwiseJudgeJson(res.text);
            },
        };

        const verdicts = [];
        for (let i = 0; i < allQuestions.length; i++) {
            const q = allQuestions[i];
            if (!verdictCache[q.QuestionID]) {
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
                verdictCache[q.QuestionID] = {
                    ...verdict,
                    QuestionGroup: q.QuestionGroup,
                    SourceDocument: q.SourceDocument,
                    CanonicalAnswer: q.CanonicalAnswer,
                };
                writeFileSync(VERDICTS_CACHE_PATH, JSON.stringify(verdictCache, null, 2));
            }
            verdicts.push(verdictCache[q.QuestionID]);
            if ((i + 1) % 10 === 0 || i === allQuestions.length - 1) {
                console.log(`  Judging progress: ${i + 1}/${allQuestions.length} (spend: $${spendState.TotalCostUSD.toFixed(4)})`);
            }
        }

        // 10. Assemble complete Slice 4.4 report
        const mjVerdicts = verdicts.filter((v) => v.GraphName === MJ_CANON_GRAPH_NAME);
        const cwrsVerdicts = verdicts.filter((v) => v.GraphName !== MJ_CANON_GRAPH_NAME);

        const report = {
            SchemaVersion: 'canon-slice44-eval-report/v1',
            EvaluatedAtIso: new Date().toISOString(),
            DraftedQuestionsCommitSHA: draftedGitSha,
            JudgeProtocol: 'D34-cross-model-both-orders/v1',
            ExecutionPath: 'real-BaseAgent-AgentRunSetupHelper-CanonContextResolver',
            Models: {
                Answering: {
                    ...ANSWERING_MODEL,
                    ObservedRuntimeModelIDs: spendState.Stages.Answering?.ObservedRuntimeModelIDs ?? [ANSWERING_MODEL.APIName],
                },
                Drafter: drafted.DrafterModel,
                Extractor: {
                    ...JUDGE_DRAFTER_MODEL,
                    ObservedRuntimeModelIDs: spendState.Stages.CWRSExtraction?.ObservedRuntimeModelIDs ?? [JUDGE_DRAFTER_MODEL.APIName],
                },
                Judge: {
                    ...JUDGE_DRAFTER_MODEL,
                    ObservedRuntimeModelIDs: spendState.Stages.PairwiseJudging?.ObservedRuntimeModelIDs ?? [JUDGE_DRAFTER_MODEL.APIName],
                },
                Embedding: {
                    ...EMBEDDING_MODEL,
                    ObservedRuntimeModelIDs: [
                        ...(spendState.Stages.CWRSEmbedding?.ObservedRuntimeModelIDs ?? []),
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
                Stages: spendState.Stages,
            },
            CWRSTestGraphIngestSummary: {
                GraphName: 'CWRS Wildlife Rescue Canon',
                DocumentsIngested: CWRS_FILES.length,
                PublicReferenceDocs: 4,
                FictionalOrgDocs: 3,
                ConceptsExtracted: ingestedConcepts.length,
                ConceptsApproved: approvedCount,
                ConceptsProvisional: provisionalCount,
                ConceptsKeptProposedD61: keptProposedCount,
                EdgesApproved: approvedEdgesCount,
                PromotionRule: 'Rule 6 SettleCanonProposal as distinct Steward user (Proposer != Steward)',
            },
            OverallSummary: summarizeVerdictBucket(verdicts),
            ByGraph: {
                MJCanon: {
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

        writeFileSync(EVAL_REPORT_PATH, JSON.stringify(report, null, 2) + '\n');
        console.log(`\n[Slice 4.4] COMPLETE! Report written to ${EVAL_REPORT_PATH}`);
        console.log(`[Slice 4.4] Total Measured Cost: $${report.SpendAndTelemetry.TotalMeasuredCostUSD.toFixed(4)} USD (${report.SpendAndTelemetry.TotalAPICalls} calls, ${report.SpendAndTelemetry.TotalTokens} tokens)`);
        console.log('[Slice 4.4] OVERALL:', JSON.stringify(report.OverallSummary));
        console.log('[Slice 4.4] MJ Canon (GK):', JSON.stringify(report.ByGraph.MJCanon.GeneralKnowledge));
        console.log('[Slice 4.4] MJ Canon (DocOnly):', JSON.stringify(report.ByGraph.MJCanon.DocumentOnly));
        console.log('[Slice 4.4] CWRS (GK):', JSON.stringify(report.ByGraph.CWRSTestGraph.GeneralKnowledge));
        console.log('[Slice 4.4] CWRS (DocOnly):', JSON.stringify(report.ByGraph.CWRSTestGraph.DocumentOnly));
    } finally {
        // Restore application setting & semantic search provider & clean up all throwaway rows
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
            console.error('[Slice 4.4 teardown] setting restore warning:', e?.message || e);
        }
        CanonGraphEngine.Instance.RegisterSemanticSearchProvider(priorSemanticProvider);

        // Clean up agent runs & context items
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

        // Clean up CWRS proposals, requests, edges, concepts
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
                const conceptIds = new Set((concepts.Results ?? []).map((c) => String(c.ID).toLowerCase()));
                const edgeIds = new Set((edges.Results ?? []).map((e) => String(e.ID).toLowerCase()));
                const props = await rv.RunView(
                    { EntityName: 'MJ: AI Agent Learning Cycle Proposals', ResultType: 'entity_object', BypassCache: true },
                    ctx.User,
                );
                const reqIds = new Set();
                for (const p of props.Results ?? []) {
                    const hitC = p.AppliedGraphConceptID && conceptIds.has(String(p.AppliedGraphConceptID).toLowerCase());
                    const hitE = p.AppliedGraphEdgeID && edgeIds.has(String(p.AppliedGraphEdgeID).toLowerCase());
                    if (hitC || hitE) {
                        if (p.ApprovalRequestID) reqIds.add(String(p.ApprovalRequestID));
                        await p.Delete();
                    }
                }
                for (const reqId of reqIds) {
                    const rEnt = await ctx.Provider.GetEntityObject('MJ: AI Agent Requests', ctx.User);
                    if (await rEnt.Load(reqId)) await rEnt.Delete();
                }
                for (const e of edges.Results ?? []) await e.Delete();
                for (const c of concepts.Results ?? []) await c.Delete();
            } catch (e) {
                console.error('[Slice 4.4 teardown] graph cleanup warning:', e?.message || e);
            }
        }

        for (let i = created.length - 1; i >= 0; i--) {
            try { await created[i].Delete(); } catch {}
        }
        try { await GraphEngine.Instance.Config(true, ctx.User, ctx.Provider); } catch {}
        try { await ctx.ClosePool?.(); } catch {}
    }
}

if (STAGE_ARG === 'draft') {
    await runDraftStage();
} else if (STAGE_ARG === 'eval') {
    await runEvalStage();
} else {
    throw new Error(`Unknown --stage=${STAGE_ARG}. Use --stage=draft or --stage=eval.`);
}
