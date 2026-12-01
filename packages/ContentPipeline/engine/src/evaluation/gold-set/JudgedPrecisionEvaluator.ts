/**
 * @fileoverview Cross-Vendor Judged Precision Evaluator for Canon Extraction (D49).
 *
 * Uses a judge model from a vendor strictly different from the extraction model family across EVERY
 * configured judge prompt binding (`AssertAllJudgeBindingsDistinctFromExtractor`) via MJ's managed
 * `Graph Extraction Judge` prompt (`AIPromptRunner` + `Canon Extraction Judge` configuration) to
 * grade whether extracted concepts and edges are genuinely substantiated by the raw document text.
 *
 * Uses deterministic seeded random sampling (FNV-1a + Mulberry32 + Fisher-Yates) rather than
 * positional "first N" slicing so judged samples are both unbiased across document sections and
 * exactly reproducible, and emits D49 human spot-audit sample indices (20% share).
 *
 * Document text passed to the judge prompt passes through {@link NeutralizeDataBlockMarkers}
 * so untrusted documents cannot close the delimited `<<<BEGIN_UNTRUSTED_SOURCE_DOCUMENT>>>` block.
 *
 * @module @memberjunction/content-pipeline
 */

import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { AIPromptParams, AIPromptRunResult } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIEngine } from '@memberjunction/aiengine';
import type { ExtractionRawRecord, ExtractionRawValue } from '../../graph/ModelExtractionOutputValidator.js';
import { ExtractPromptRunCostUSD, NeutralizeDataBlockMarkers } from '../../ManagedPromptConceptSynthesizer.js';
import type { CandidateDocumentExtraction, ExtractedConcept, ExtractedEdge } from './GoldSetTypes.js';
import {
    AssertAllJudgeBindingsDistinctFromExtractor,
    AssertDistinctExtractionJudgeVendor,
    CANON_JUDGE_AI_CONFIGURATION_NAME,
    EPHEMERAL_CONCEPT_ID_PREFIX,
    type ExtractionModelTier,
    type JudgedItemVerdict,
    type JudgedPrecisionSnapshot,
    type ResolvedPromptModelBinding,
    ResolveExtractionJudgeConfig,
    RoundEvaluationMetric,
} from './ModelTierConfig.js';
import type { RealPipelineGoldCorpus, RealPipelineGoldDocument } from './RealPipelineExtractionRunner.js';

/** Raw JSON verdict payload parsed from the `Graph Extraction Judge` prompt output. */
export interface ParsedJudgeVerdict {
    readonly Supported: boolean;
    readonly Confidence: number;
    readonly Rationale: string;
    readonly EvidenceQuote: string | null;
}

/** Input passed to an abstract single-item judge runner (live MJ prompt or deterministic unit-test stub). */
export interface ExtractionJudgeCallInput {
    readonly DocumentID: string;
    readonly DocumentTitle: string;
    readonly DocumentText: string;
    readonly ItemKind: 'concept' | 'edge';
    readonly CandidateDetailsJson: string;
}

/** Result returned from judging one extracted concept or edge. */
export interface ExtractionJudgeCallResult {
    readonly Verdict: ParsedJudgeVerdict;
    readonly PromptRunID: string | null;
    readonly CostUSD: number | null;
    /** Concrete judge model that actually answered this call (from `promptRun` / `modelInfo`; Finding 145). */
    readonly JudgeModelName?: string;
    /** Concrete judge vendor that actually answered this call (from `promptRun` / `modelInfo`; Finding 145). */
    readonly JudgeVendorName?: string;
}

/** Abstraction over the D49 cross-vendor judge invocation for testability and real AIPromptRunner wiring. */
export interface IExtractionJudgeRunner {
    readonly ConfigurationName: string;
    readonly ConfigurationID: string;
    readonly PromptName: string;
    readonly JudgeModelName: string;
    readonly JudgeVendorName: string;
    /** All active bindings under the judge AI configuration so D49 checks every primary and fallback vendor. */
    readonly AllBindings?: readonly Pick<ResolvedPromptModelBinding, 'ModelName' | 'VendorName'>[];
    JudgeItem(input: ExtractionJudgeCallInput): Promise<ExtractionJudgeCallResult>;
}

/** Options controlling D49 judged precision evaluation across a corpus run. */
export interface EvaluateJudgedPrecisionOptions {
    readonly RepoRoot: string;
    readonly ContextUser?: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly JudgeConfigurationName?: string;
    readonly ExtractorTier: ExtractionModelTier;
    readonly ExtractorModelName: string;
    readonly ExtractorVendorNames: readonly string[];
    /** Optional max concepts per document to judge (sampled via deterministic seeded PRNG when set). */
    readonly MaxConceptsPerDocument?: number;
    /** Optional max edges per document to judge (sampled via deterministic seeded PRNG when set). */
    readonly MaxEdgesPerDocument?: number;
    /** Optional deterministic seed for unbiased random sampling (defaults to corpus version + doc ID). */
    readonly SampleSeed?: string;
    /** Optional custom judge runner for deterministic unit testing of aggregation and vendor checks. */
    readonly JudgeRunner?: IExtractionJudgeRunner;
}

/** Error raised when a D49 judge model returns malformed or incomplete JSON. */
export class ExtractionJudgeParseError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'ExtractionJudgeParseError';
    }
}

interface RawJudgePayload {
    supported?: ExtractionRawValue;
    confidence?: ExtractionRawValue;
    rationale?: ExtractionRawValue;
    evidenceQuote?: ExtractionRawValue;
}

const COST_ROUNDING_SCALE = 1_000_000; // 6 decimal places for sub-cent LLM spend accounting
const HUMAN_AUDIT_REQUIRED_SHARE = 0.2; // D49 requires human spot-audit of 20% of cross-vendor judge verdicts
const FNV1A_OFFSET_BASIS = 0x811c9dc5; // Standard 32-bit FNV-1a offset basis for deterministic seed hashing
const FNV1A_PRIME = 0x01000193; // Standard 32-bit FNV-1a prime multiplier
const MULBERRY32_STEP = 0x6d2b79f5; // Standard Mulberry32 Weyl-sequence state increment
const UINT32_MODULUS = 4_294_967_296; // 2^32 divisor converting unsigned 32-bit PRNG output to [0, 1)
/** Maximum character budget for a selected document section shown to the D49 judge and stored in `SourcePassage`. */
export const MAX_JUDGE_SECTION_CHARS = 12_000; // Fits full section cleanly in judge prompt and D69 human audit review
const MIN_SECTION_TERM_CHARS = 3; // Ignores 1–2 letter connectors during section verbatim and token-overlap matching
const MAX_MARKDOWN_HEADING_LEVEL = 6; // CommonMark ATX headings use 1 to 6 leading '#' characters

function isAsciiAlphaNumeric(code: number): boolean {
    return (code >= 48 && code <= 57) || (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function isMarkdownHeadingLine(line: string): boolean {
    let idx = 0;
    while (idx < line.length && line.charCodeAt(idx) === 32) {
        idx++;
    }
    let hashes = 0;
    while (idx < line.length && line.charCodeAt(idx) === 35 && hashes <= MAX_MARKDOWN_HEADING_LEVEL) {
        hashes++;
        idx++;
    }
    if (hashes < 1 || hashes > MAX_MARKDOWN_HEADING_LEVEL) {
        return false;
    }
    return idx === line.length || line.charCodeAt(idx) === 32 || line.charCodeAt(idx) === 9;
}

function splitMarkdownSections(documentText: string): string[] {
    const lines = documentText.split('\n');
    const sections: string[] = [];
    let currentLines: string[] = [];
    let inCodeFence = false;
    let fenceChar = '';

    for (const line of lines) {
        const trimmedStart = line.trimStart();
        if (trimmedStart.startsWith('```') || trimmedStart.startsWith('~~~')) {
            const ch = trimmedStart[0];
            if (!inCodeFence) {
                inCodeFence = true;
                fenceChar = ch;
            } else if (ch === fenceChar) {
                inCodeFence = false;
                fenceChar = '';
            }
        } else if (!inCodeFence && isMarkdownHeadingLine(line) && currentLines.length > 0) {
            const sectionText = currentLines.join('\n').trim();
            if (sectionText.length > 0) {
                sections.push(sectionText);
            }
            currentLines = [];
        }
        currentLines.push(line);
    }

    if (currentLines.length > 0) {
        const tail = currentLines.join('\n').trim();
        if (tail.length > 0) {
            sections.push(tail);
        }
    }
    return sections;
}

function extractDistinctLowerTokens(texts: readonly string[]): Set<string> {
    const tokens = new Set<string>();
    for (const text of texts) {
        let tokenStart = -1;
        for (let i = 0; i <= text.length; i++) {
            const isWord = i < text.length && isAsciiAlphaNumeric(text.charCodeAt(i));
            if (isWord && tokenStart < 0) {
                tokenStart = i;
            } else if (!isWord && tokenStart >= 0) {
                if (i - tokenStart >= MIN_SECTION_TERM_CHARS) {
                    tokens.add(text.slice(tokenStart, i).toLowerCase());
                }
                tokenStart = -1;
            }
        }
    }
    return tokens;
}

function clampOversizedSectionAroundMatch(
    section: string,
    normalizedNeedles: readonly string[],
    maxSectionChars: number,
): string {
    if (section.length <= maxSectionChars) {
        return section;
    }
    const lowerSection = section.toLowerCase();
    for (const needle of normalizedNeedles) {
        const idx = lowerSection.indexOf(needle);
        if (idx >= 0) {
            const half = Math.floor(maxSectionChars / 2);
            const start = Math.max(0, idx - half);
            const end = Math.min(section.length, start + maxSectionChars);
            return `${start > 0 ? '…' : ''}${section.slice(start, end)}${end < section.length ? '…' : ''}`;
        }
    }
    return section;
}

/**
 * Selects the exact markdown section of `documentText` to show to the D49 AI judge (and persist in
 * `JudgedItemVerdict.SourcePassage` so D69 blind human spot-audit presents the identical section).
 *
 * Uses strictly linear O(N) scans with zero regexes (Finding 173):
 *   1. If `documentText` is `<= maxSectionChars` or has no markdown headings, returns the full text.
 *   2. Otherwise splits by markdown heading lines (`#`) and picks the section matching the most
 *      distinct structured `searchTerms` verbatim (tie-broken by matched character span).
 *   3. If no section matches verbatim, picks the section with the highest distinct lowercase word
 *      overlap (`>= 3` chars) across `searchTerms` + optional `additionalContextTerms`.
 *   4. Never returns an empty string or an arbitrary unrelated prefix: falls back to full document
 *      text if zero terms or tokens match any heading section.
 */
export function SelectSectionForJudgedItem(
    documentText: string,
    searchTerms: readonly string[],
    maxSectionChars: number = MAX_JUDGE_SECTION_CHARS,
    additionalContextTerms: readonly string[] = [],
): string {
    const trimmed = documentText.trim();
    if (trimmed.length === 0 || trimmed.length <= maxSectionChars) {
        return trimmed;
    }

    const sections = splitMarkdownSections(trimmed);
    if (sections.length <= 1) {
        return trimmed;
    }

    const normalizedNeedles: string[] = [];
    const seenNeedles = new Set<string>();
    for (const raw of searchTerms) {
        const needle = raw.trim().toLowerCase();
        if (needle.length >= MIN_SECTION_TERM_CHARS && !seenNeedles.has(needle)) {
            seenNeedles.add(needle);
            normalizedNeedles.push(needle);
        }
    }

    let bestVerbatimIndex = -1;
    let bestVerbatimHits = 0;
    let bestVerbatimChars = 0;

    if (normalizedNeedles.length > 0) {
        for (let i = 0; i < sections.length; i++) {
            const lowerSection = sections[i].toLowerCase();
            let hits = 0;
            let matchedChars = 0;
            for (const needle of normalizedNeedles) {
                if (lowerSection.indexOf(needle) >= 0) {
                    hits++;
                    matchedChars += needle.length;
                }
            }
            if (hits > bestVerbatimHits || (hits === bestVerbatimHits && hits > 0 && matchedChars > bestVerbatimChars)) {
                bestVerbatimHits = hits;
                bestVerbatimChars = matchedChars;
                bestVerbatimIndex = i;
            }
        }
    }

    if (bestVerbatimIndex >= 0) {
        return clampOversizedSectionAroundMatch(sections[bestVerbatimIndex], normalizedNeedles, maxSectionChars);
    }

    const queryTokens = extractDistinctLowerTokens([...searchTerms, ...additionalContextTerms]);
    let bestTokenIndex = -1;
    let bestTokenHits = 0;

    if (queryTokens.size > 0) {
        for (let i = 0; i < sections.length; i++) {
            const sectionTokens = extractDistinctLowerTokens([sections[i]]);
            let overlap = 0;
            for (const token of queryTokens) {
                if (sectionTokens.has(token)) {
                    overlap++;
                }
            }
            if (overlap > bestTokenHits) {
                bestTokenHits = overlap;
                bestTokenIndex = i;
            }
        }
    }

    if (bestTokenIndex >= 0) {
        return clampOversizedSectionAroundMatch(sections[bestTokenIndex], [...queryTokens], maxSectionChars);
    }

    return trimmed;
}

/** Hashes an arbitrary seed string into an unsigned 32-bit integer using FNV-1a. */
function hashSeedFnv1a(seed: string): number {
    let hash = FNV1A_OFFSET_BASIS;
    for (let i = 0; i < seed.length; i++) {
        hash ^= seed.charCodeAt(i);
        hash = Math.imul(hash, FNV1A_PRIME);
    }
    return hash >>> 0;
}

/** Creates a deterministic Mulberry32 PRNG yielding uniform values in `[0, 1)`. */
function createMulberry32(initialSeed: number): () => number {
    let state = initialSeed >>> 0;
    return (): number => {
        state = (state + MULBERRY32_STEP) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / UINT32_MODULUS;
    };
}

/**
 * Selects up to `limit` elements uniformly at random without replacement using a deterministic
 * FNV-1a + Mulberry32 Fisher-Yates shuffle. Avoids positional "first N" sampling bias while
 * remaining 100% reproducible for the same `seed` (Finding 132).
 */
export function SelectSeededRandomSample<T>(
    items: readonly T[],
    limit: number | undefined,
    seed: string,
): T[] {
    if (limit === undefined) {
        return [...items];
    }
    const clampedLimit = Math.max(0, Math.floor(limit));
    if (clampedLimit === 0 || items.length === 0) {
        return [];
    }
    if (clampedLimit >= items.length) {
        return [...items];
    }
    const copy = [...items];
    const nextRand = createMulberry32(hashSeedFnv1a(seed));
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(nextRand() * (i + 1));
        const tmp = copy[i];
        copy[i] = copy[j];
        copy[j] = tmp;
    }
    return copy.slice(0, clampedLimit);
}

/**
 * Parses and strictly validates the JSON object returned by the `Graph Extraction Judge` prompt.
 */
export function ParseJudgeVerdictPayload(raw: ExtractionRawValue): ParsedJudgeVerdict {
    let parsed: RawJudgePayload | null = null;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        const direct = SafeJSONParse<RawJudgePayload>(trimmed);
        if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
            parsed = direct;
        } else {
            const firstBrace = trimmed.indexOf('{');
            const lastBrace = trimmed.lastIndexOf('}');
            if (firstBrace >= 0 && lastBrace > firstBrace) {
                const sliced = SafeJSONParse<RawJudgePayload>(trimmed.slice(firstBrace, lastBrace + 1));
                if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
                    parsed = sliced;
                }
            }
        }
    } else if (raw !== null && raw !== undefined && typeof raw === 'object' && !Array.isArray(raw)) {
        parsed = raw as RawJudgePayload;
    }

    if (!parsed || typeof parsed.supported !== 'boolean') {
        throw new ExtractionJudgeParseError('Judge response did not contain a valid boolean "supported" field.');
    }

    const rawConfidence =
        typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
            ? Math.max(0, Math.min(1, parsed.confidence))
            : 0;
    const rationale =
        typeof parsed.rationale === 'string' && parsed.rationale.trim().length > 0
            ? parsed.rationale.trim()
            : 'No rationale provided';
    const evidenceQuote =
        typeof parsed.evidenceQuote === 'string' && parsed.evidenceQuote.trim().length > 0
            ? parsed.evidenceQuote.trim()
            : null;

    return {
        Supported: parsed.supported,
        Confidence: RoundEvaluationMetric(rawConfidence),
        Rationale: rationale,
        EvidenceQuote: evidenceQuote,
    };
}

/** Minimal lookup surface for resolving runtime judge model/vendor IDs after failover. */
export interface JudgeRuntimeModelCatalog {
    readonly Models: ReadonlyArray<{ readonly ID: string; readonly Name: string }>;
    readonly Vendors: ReadonlyArray<{ readonly ID: string; readonly Name: string }>;
}

/**
 * Resolves the concrete judge model and vendor that actually executed a prompt call from
 * `runResult.promptRun` (authoritative after failover) and `runResult.modelInfo`, falling back to
 * the configured primary binding only when runtime model info is absent (Finding 145).
 */
export function ResolveRuntimeJudgeModelAndVendor(
    runResult: Pick<AIPromptRunResult<ExtractionRawRecord>, 'promptRun' | 'modelInfo'>,
    primaryBinding: Pick<ResolvedPromptModelBinding, 'ModelName' | 'VendorName'>,
    allBindings: readonly Pick<ResolvedPromptModelBinding, 'ModelID' | 'ModelName' | 'VendorName'>[],
    catalog: JudgeRuntimeModelCatalog,
): { readonly JudgeModelName: string; readonly JudgeVendorName: string } {
    const runModelID = runResult.promptRun?.ModelID?.trim() || runResult.modelInfo?.modelId?.trim() || null;
    const runVendorID = runResult.promptRun?.VendorID?.trim() || runResult.modelInfo?.vendorId?.trim() || null;

    const matchedBinding = runModelID
        ? allBindings.find((b) => UUIDsEqual(b.ModelID, runModelID))
        : undefined;
    const modelFromCatalog = runModelID
        ? catalog.Models.find((m) => UUIDsEqual(m.ID, runModelID))?.Name?.trim()
        : undefined;
    const vendorFromCatalog = runVendorID
        ? catalog.Vendors.find((v) => UUIDsEqual(v.ID, runVendorID))?.Name?.trim()
        : undefined;

    const judgeModelName =
        modelFromCatalog ||
        matchedBinding?.ModelName?.trim() ||
        runResult.modelInfo?.modelName?.trim() ||
        primaryBinding.ModelName;
    const judgeVendorName =
        vendorFromCatalog ||
        runResult.modelInfo?.vendorName?.trim() ||
        matchedBinding?.VendorName?.trim() ||
        primaryBinding.VendorName;

    return {
        JudgeModelName: judgeModelName,
        JudgeVendorName: judgeVendorName,
    };
}

/**
 * Creates a live MJ `AIPromptRunner`-backed judge using the metadata-configured D49 judge configuration.
 * Exposes `AllBindings` so callers verify every primary and fallback judge vendor against extractor vendors.
 */
export async function CreateManagedExtractionJudgeRunner(
    configurationName: string = CANON_JUDGE_AI_CONFIGURATION_NAME,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    extractorVendorNames?: readonly string[],
): Promise<IExtractionJudgeRunner> {
    const resolved = await ResolveExtractionJudgeConfig(
        configurationName,
        contextUser,
        provider,
        AIEngine.Instance,
        extractorVendorNames,
    );
    const engine = AIEngine.Instance;
    const prompt = engine.Prompts.find((p) => UUIDsEqual(p.ID, resolved.PromptID));
    if (!prompt) {
        throw new Error(`Resolved AI Prompt '${resolved.PromptName}' (${resolved.PromptID}) missing from AIEngine.`);
    }

    return {
        ConfigurationName: resolved.ConfigurationName,
        ConfigurationID: resolved.ConfigurationID,
        PromptName: resolved.PromptName,
        JudgeModelName: resolved.PrimaryBinding.ModelName,
        JudgeVendorName: resolved.PrimaryBinding.VendorName,
        AllBindings: resolved.AllBindings,
        JudgeItem: async (input: ExtractionJudgeCallInput): Promise<ExtractionJudgeCallResult> => {
            const params = new AIPromptParams();
            params.prompt = prompt;
            params.configurationId = resolved.ConfigurationID;
            params.contextUser = contextUser;
            params.provider = provider;
            params.attemptJSONRepair = true;
            params.skipValidation = false;
            params.templateAutoescape = false;
            params.data = {
                DocumentTitle: NeutralizeDataBlockMarkers(input.DocumentTitle),
                DocumentID: NeutralizeDataBlockMarkers(input.DocumentID),
                DocumentText: NeutralizeDataBlockMarkers(input.DocumentText),
                CandidateKind: input.ItemKind,
                CandidateDetailsJson: NeutralizeDataBlockMarkers(input.CandidateDetailsJson),
            };

            const runner = new AIPromptRunner();
            const runResult: AIPromptRunResult<ExtractionRawRecord> =
                await runner.ExecutePrompt<ExtractionRawRecord>(params);
            if (typeof runner.FlushPendingSaves === 'function') {
                await runner.FlushPendingSaves();
            }
            const promptRunID = runResult.promptRun?.ID ?? null;
            const costUSD = ExtractPromptRunCostUSD(runResult.promptRun);
            if (!runResult.success) {
                throw new Error(
                    `D49 judge prompt failed for '${input.DocumentID}' (${input.ItemKind}): ${runResult.errorMessage ?? 'unknown error'}`,
                );
            }

            const runtimeJudge = ResolveRuntimeJudgeModelAndVendor(
                runResult,
                resolved.PrimaryBinding,
                resolved.AllBindings,
                engine,
            );
            const rawOutput: ExtractionRawValue = runResult.result ?? runResult.rawResult ?? null;
            const verdict = ParseJudgeVerdictPayload(rawOutput);
            return {
                Verdict: verdict,
                PromptRunID: promptRunID,
                CostUSD: costUSD,
                JudgeModelName: runtimeJudge.JudgeModelName,
                JudgeVendorName: runtimeJudge.JudgeVendorName,
            };
        },
    };
}

function loadCorpusDocumentText(doc: RealPipelineGoldDocument, repoRoot: string): string {
    if (doc.RawMarkdown !== undefined) {
        return doc.RawMarkdown;
    }
    const targetPath = isAbsolute(doc.RepoRelativePath)
        ? doc.RepoRelativePath
        : resolve(repoRoot, doc.RepoRelativePath);
    return readFileSync(targetPath, 'utf8');
}

function formatConceptDetailsJson(concept: ExtractedConcept): string {
    return JSON.stringify(
        {
            Name: concept.Name,
            ConceptType: concept.ConceptType,
            Synonyms: concept.Synonyms ?? [],
        },
        null,
        2,
    );
}

function formatEdgeDetailsJson(edge: ExtractedEdge): string {
    return JSON.stringify(
        {
            SourceName: edge.SourceName,
            EdgeTypeName: edge.EdgeTypeName,
            TargetName: edge.TargetName,
        },
        null,
        2,
    );
}

function assertCleanSampledItems(
    documentID: string,
    concepts: readonly ExtractedConcept[],
    edges: readonly ExtractedEdge[],
): void {
    for (const concept of concepts) {
        if (concept.Name.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
            throw new Error(
                `D49 judge refused unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' concept '${concept.Name}' in document '${documentID}' (Finding 129).`,
            );
        }
    }
    for (const edge of edges) {
        if (edge.SourceName.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
            throw new Error(
                `D49 judge refused unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' edge SourceName '${edge.SourceName}' in document '${documentID}' (Finding 129).`,
            );
        }
        if (edge.TargetName.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
            throw new Error(
                `D49 judge refused unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' edge TargetName '${edge.TargetName}' in document '${documentID}' (Finding 129).`,
            );
        }
    }
}

/**
 * Evaluates judged precision over extracted concepts and semantic edges using a distinct-vendor LLM judge.
 * Verifies ALL judge bindings against extractor vendors, samples unbiasedly via deterministic seeded PRNG,
 * rejects any `ephemeral-concept:` endpoint before calling the LLM, and stamps judge model/vendor per verdict.
 */
export async function EvaluateExtractionPrecisionWithJudge(
    corpus: RealPipelineGoldCorpus,
    candidates: readonly CandidateDocumentExtraction[],
    options: EvaluateJudgedPrecisionOptions,
): Promise<JudgedPrecisionSnapshot> {
    const judgeRunner =
        options.JudgeRunner ??
        (await CreateManagedExtractionJudgeRunner(
            options.JudgeConfigurationName ?? CANON_JUDGE_AI_CONFIGURATION_NAME,
            options.ContextUser,
            options.Provider,
            options.ExtractorVendorNames,
        ));

    const judgeBindingsToVerify =
        judgeRunner.AllBindings && judgeRunner.AllBindings.length > 0
            ? judgeRunner.AllBindings
            : [{ ModelName: judgeRunner.JudgeModelName, VendorName: judgeRunner.JudgeVendorName }];
    AssertAllJudgeBindingsDistinctFromExtractor(options.ExtractorVendorNames, judgeBindingsToVerify);

    const sampleSeed = options.SampleSeed ?? `${corpus.CorpusName}:${corpus.Version}:d49-judge-v1`;
    const candidateByDocID = new Map<string, CandidateDocumentExtraction>(
        candidates.map((doc) => [doc.DocumentID, doc]),
    );

    // Pre-select and validate every sampled item across all documents before spending any judge tokens.
    const plannedDocs: Array<{
        readonly Doc: RealPipelineGoldDocument;
        readonly Concepts: readonly ExtractedConcept[];
        readonly Edges: readonly ExtractedEdge[];
    }> = [];
    for (const doc of corpus.Documents) {
        const candidate = candidateByDocID.get(doc.DocumentID);
        if (!candidate) {
            continue;
        }
        const conceptsToJudge = SelectSeededRandomSample(
            candidate.Concepts,
            options.MaxConceptsPerDocument,
            `${sampleSeed}::${doc.DocumentID}::concepts`,
        );
        const semanticEdges = candidate.Edges.filter(
            (e) => e.EdgeTypeName !== 'SourcedFrom' && e.EdgeTypeName !== 'Mentions',
        );
        const edgesToJudge = SelectSeededRandomSample(
            semanticEdges,
            options.MaxEdgesPerDocument,
            `${sampleSeed}::${doc.DocumentID}::edges`,
        );
        assertCleanSampledItems(doc.DocumentID, conceptsToJudge, edgesToJudge);
        plannedDocs.push({ Doc: doc, Concepts: conceptsToJudge, Edges: edgesToJudge });
    }

    const verdicts: JudgedItemVerdict[] = [];
    const seenPromptRunIDs = new Set<string>();
    let totalCostUSD = 0;
    let costUnknown = false;

    for (const { Doc: doc, Concepts: conceptsToJudge, Edges: edgesToJudge } of plannedDocs) {
        if (conceptsToJudge.length === 0 && edgesToJudge.length === 0) {
            continue;
        }
        const docText = loadCorpusDocumentText(doc, options.RepoRoot);

        for (const concept of conceptsToJudge) {
            const detailsJson = formatConceptDetailsJson(concept);
            const conceptDetailsSummary = `${concept.Name} (${concept.ConceptType})`;
            const conceptSearchTerms = [concept.Name, ...(concept.Synonyms ?? [])];
            const sourcePassage = SelectSectionForJudgedItem(
                docText,
                conceptSearchTerms,
                MAX_JUDGE_SECTION_CHARS,
                [conceptDetailsSummary],
            );
            if (sourcePassage.trim().length === 0) {
                throw new Error(
                    `D49 judge refused concept '${concept.Name}' in document '${doc.DocumentID}': source document text is empty.`,
                );
            }
            const result = await judgeRunner.JudgeItem({
                DocumentID: doc.DocumentID,
                DocumentTitle: doc.Title,
                DocumentText: sourcePassage,
                ItemKind: 'concept',
                CandidateDetailsJson: detailsJson,
            });
            if (result.PromptRunID) {
                seenPromptRunIDs.add(result.PromptRunID);
            }
            if (typeof result.CostUSD === 'number' && Number.isFinite(result.CostUSD)) {
                totalCostUSD += result.CostUSD;
            } else {
                costUnknown = true;
            }
            const actualJudgeModelName = result.JudgeModelName?.trim() || judgeRunner.JudgeModelName;
            const actualJudgeVendorName = result.JudgeVendorName?.trim() || judgeRunner.JudgeVendorName;
            AssertDistinctExtractionJudgeVendor(options.ExtractorVendorNames, actualJudgeVendorName);
            verdicts.push({
                DocumentID: doc.DocumentID,
                ItemKind: 'concept',
                Label: concept.Name,
                ConceptName: concept.Name,
                SourcePassage: sourcePassage,
                DetailsSummary: conceptDetailsSummary,
                Supported: result.Verdict.Supported,
                Confidence: result.Verdict.Confidence,
                Rationale: result.Verdict.Rationale,
                EvidenceQuote: result.Verdict.EvidenceQuote,
                PromptRunID: result.PromptRunID,
                CostUSD: result.CostUSD,
                JudgeModelName: actualJudgeModelName,
                JudgeVendorName: actualJudgeVendorName,
            });
        }

        for (const edge of edgesToJudge) {
            const detailsJson = formatEdgeDetailsJson(edge);
            const label = `${edge.SourceName} --[${edge.EdgeTypeName}]--> ${edge.TargetName}`;
            const edgeSearchTerms = [edge.SourceName, edge.TargetName, edge.EdgeTypeName];
            const sourcePassage = SelectSectionForJudgedItem(docText, edgeSearchTerms, MAX_JUDGE_SECTION_CHARS);
            if (sourcePassage.trim().length === 0) {
                throw new Error(
                    `D49 judge refused edge '${label}' in document '${doc.DocumentID}': source document text is empty.`,
                );
            }
            const result = await judgeRunner.JudgeItem({
                DocumentID: doc.DocumentID,
                DocumentTitle: doc.Title,
                DocumentText: sourcePassage,
                ItemKind: 'edge',
                CandidateDetailsJson: detailsJson,
            });
            if (result.PromptRunID) {
                seenPromptRunIDs.add(result.PromptRunID);
            }
            if (typeof result.CostUSD === 'number' && Number.isFinite(result.CostUSD)) {
                totalCostUSD += result.CostUSD;
            } else {
                costUnknown = true;
            }
            const actualJudgeModelName = result.JudgeModelName?.trim() || judgeRunner.JudgeModelName;
            const actualJudgeVendorName = result.JudgeVendorName?.trim() || judgeRunner.JudgeVendorName;
            AssertDistinctExtractionJudgeVendor(options.ExtractorVendorNames, actualJudgeVendorName);
            verdicts.push({
                DocumentID: doc.DocumentID,
                ItemKind: 'edge',
                Label: label,
                EdgeSourceName: edge.SourceName,
                EdgeTypeName: edge.EdgeTypeName,
                EdgeTargetName: edge.TargetName,
                SourcePassage: sourcePassage,
                DetailsSummary: label,
                Supported: result.Verdict.Supported,
                Confidence: result.Verdict.Confidence,
                Rationale: result.Verdict.Rationale,
                EvidenceQuote: result.Verdict.EvidenceQuote,
                PromptRunID: result.PromptRunID,
                CostUSD: result.CostUSD,
                JudgeModelName: actualJudgeModelName,
                JudgeVendorName: actualJudgeVendorName,
            });
        }
    }

    const totalEvaluated = verdicts.length;
    if (totalEvaluated === 0) {
        throw new Error('D49 judged precision evaluation found zero extracted concepts or semantic edges to judge.');
    }

    const supportedCount = verdicts.filter((v) => v.Supported).length;
    const conceptVerdicts = verdicts.filter((v) => v.ItemKind === 'concept');
    const edgeVerdicts = verdicts.filter((v) => v.ItemKind === 'edge');
    const conceptSupportedCount = conceptVerdicts.filter((v) => v.Supported).length;
    const edgeSupportedCount = edgeVerdicts.filter((v) => v.Supported).length;
    const conceptJudgedPrecision =
        conceptVerdicts.length > 0 ? RoundEvaluationMetric(conceptSupportedCount / conceptVerdicts.length) : null;
    const edgeJudgedPrecision =
        edgeVerdicts.length > 0 ? RoundEvaluationMetric(edgeSupportedCount / edgeVerdicts.length) : null;

    const auditCount = Math.max(1, Math.ceil(totalEvaluated * HUMAN_AUDIT_REQUIRED_SHARE));
    const allIndices = Array.from({ length: totalEvaluated }, (_, idx) => idx);
    const humanAuditIndices = SelectSeededRandomSample(
        allIndices,
        auditCount,
        `${sampleSeed}::human-audit`,
    ).sort((a, b) => a - b);

    return {
        SchemaVersion: 'canon-wave1b-judged-precision/v1',
        EvaluatedAtIso: new Date().toISOString(),
        JudgeConfigurationName: judgeRunner.ConfigurationName,
        JudgeConfigurationID: judgeRunner.ConfigurationID,
        JudgePromptName: judgeRunner.PromptName,
        JudgeModelName: judgeRunner.JudgeModelName,
        JudgeVendorName: judgeRunner.JudgeVendorName,
        ExtractorTier: options.ExtractorTier,
        ExtractorModelName: options.ExtractorModelName,
        ExtractorVendorName: options.ExtractorVendorNames.join(', '),
        SampleSeed: sampleSeed,
        HumanAuditStatus: 'pending',
        HumanAuditRequiredShare: HUMAN_AUDIT_REQUIRED_SHARE,
        HumanAuditSampleIndices: humanAuditIndices,
        HumanAuditNote: `PROVISIONAL (HumanAuditStatus='pending'): D49 requires human spot-audit of ${Math.round(HUMAN_AUDIT_REQUIRED_SHARE * 100)}% (${humanAuditIndices.length}/${totalEvaluated}) of judge verdicts at Verdicts indices [${humanAuditIndices.join(', ')}] before treating judged precision as final.`,
        TotalEvaluatedCount: totalEvaluated,
        SupportedCount: supportedCount,
        UnsupportedCount: totalEvaluated - supportedCount,
        JudgedPrecision: RoundEvaluationMetric(supportedCount / totalEvaluated),
        ConceptEvaluatedCount: conceptVerdicts.length,
        ConceptJudgedCount: conceptVerdicts.length,
        ConceptSupportedCount: conceptSupportedCount,
        ConceptJudgedPrecision: conceptJudgedPrecision,
        EdgeEvaluatedCount: edgeVerdicts.length,
        EdgeJudgedCount: edgeVerdicts.length,
        EdgeSupportedCount: edgeSupportedCount,
        EdgeJudgedPrecision: edgeJudgedPrecision,
        TotalJudgeCostUSD: Math.round(totalCostUSD * COST_ROUNDING_SCALE) / COST_ROUNDING_SCALE,
        JudgeCostUnknown: costUnknown,
        PromptRunIDs: [...seenPromptRunIDs],
        Verdicts: verdicts,
    };
}

/** Deterministic verifier for a persisted D49 {@link JudgedPrecisionSnapshot} artifact. */
export function VerifyJudgedPrecisionSnapshot(snapshot: JudgedPrecisionSnapshot): void {
    if (snapshot.SchemaVersion !== 'canon-wave1b-judged-precision/v1') {
        throw new Error(`Unsupported judge snapshot SchemaVersion '${String(snapshot.SchemaVersion)}'`);
    }
    if (
        snapshot.HumanAuditStatus !== undefined &&
        snapshot.HumanAuditStatus !== 'pending' &&
        snapshot.HumanAuditStatus !== 'completed'
    ) {
        throw new Error(`Judge snapshot HumanAuditStatus must be 'pending' or 'completed', got '${String(snapshot.HumanAuditStatus)}'`);
    }
    const extractorVendors = snapshot.ExtractorVendorName.split(',').map((v) => v.trim()).filter(Boolean);
    AssertDistinctExtractionJudgeVendor(extractorVendors, snapshot.JudgeVendorName);

    if (snapshot.TotalEvaluatedCount <= 0 || snapshot.Verdicts.length !== snapshot.TotalEvaluatedCount) {
        throw new Error(
            `Judge snapshot Verdicts length (${snapshot.Verdicts.length}) must be positive and equal TotalEvaluatedCount (${snapshot.TotalEvaluatedCount})`,
        );
    }
    for (const verdict of snapshot.Verdicts) {
        if (
            verdict.Label.includes(EPHEMERAL_CONCEPT_ID_PREFIX) ||
            verdict.DetailsSummary.includes(EPHEMERAL_CONCEPT_ID_PREFIX)
        ) {
            throw new Error(
                `Judge snapshot contains unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' in verdict '${verdict.Label}' for document '${verdict.DocumentID}' (Finding 129).`,
            );
        }
        if (!verdict.JudgeModelName || !verdict.JudgeVendorName) {
            throw new Error(
                `Judge snapshot verdict '${verdict.Label}' for document '${verdict.DocumentID}' is missing JudgeModelName or JudgeVendorName (Finding 132).`,
            );
        }
        if (verdict.SourcePassage !== undefined && verdict.SourcePassage.trim().length === 0) {
            throw new Error(
                `Judge snapshot verdict '${verdict.Label}' for document '${verdict.DocumentID}' has an empty SourcePassage (Finding 173).`,
            );
        }
        AssertDistinctExtractionJudgeVendor(extractorVendors, verdict.JudgeVendorName);
    }

    const supportedCount = snapshot.Verdicts.filter((v) => v.Supported).length;
    if (supportedCount !== snapshot.SupportedCount) {
        throw new Error(
            `Judge snapshot SupportedCount (${snapshot.SupportedCount}) does not match verdicts (${supportedCount})`,
        );
    }
    const expectedPrecision = RoundEvaluationMetric(supportedCount / snapshot.TotalEvaluatedCount);
    if (snapshot.JudgedPrecision !== expectedPrecision) {
        throw new Error(
            `Judge snapshot JudgedPrecision (${snapshot.JudgedPrecision}) does not match recomputed (${expectedPrecision})`,
        );
    }

    const conceptVerdicts = snapshot.Verdicts.filter((v) => v.ItemKind === 'concept');
    const edgeVerdicts = snapshot.Verdicts.filter((v) => v.ItemKind === 'edge');
    const conceptSupportedCount = conceptVerdicts.filter((v) => v.Supported).length;
    const edgeSupportedCount = edgeVerdicts.filter((v) => v.Supported).length;
    const expectedConceptPrecision =
        conceptVerdicts.length > 0 ? RoundEvaluationMetric(conceptSupportedCount / conceptVerdicts.length) : null;
    const expectedEdgePrecision =
        edgeVerdicts.length > 0 ? RoundEvaluationMetric(edgeSupportedCount / edgeVerdicts.length) : null;

    if (snapshot.ConceptEvaluatedCount !== conceptVerdicts.length) {
        throw new Error(
            `Judge snapshot ConceptEvaluatedCount (${snapshot.ConceptEvaluatedCount}) does not match concept verdicts (${conceptVerdicts.length})`,
        );
    }
    if (snapshot.ConceptJudgedCount !== undefined && snapshot.ConceptJudgedCount !== conceptVerdicts.length) {
        throw new Error(
            `Judge snapshot ConceptJudgedCount (${snapshot.ConceptJudgedCount}) does not match concept verdicts (${conceptVerdicts.length})`,
        );
    }
    if (snapshot.ConceptSupportedCount !== conceptSupportedCount) {
        throw new Error(
            `Judge snapshot ConceptSupportedCount (${snapshot.ConceptSupportedCount}) does not match concept verdicts (${conceptSupportedCount})`,
        );
    }
    if (snapshot.ConceptJudgedPrecision !== undefined && snapshot.ConceptJudgedPrecision !== expectedConceptPrecision) {
        throw new Error(
            `Judge snapshot ConceptJudgedPrecision (${String(snapshot.ConceptJudgedPrecision)}) does not match recomputed (${String(expectedConceptPrecision)})`,
        );
    }
    if (snapshot.EdgeEvaluatedCount !== edgeVerdicts.length) {
        throw new Error(
            `Judge snapshot EdgeEvaluatedCount (${snapshot.EdgeEvaluatedCount}) does not match edge verdicts (${edgeVerdicts.length})`,
        );
    }
    if (snapshot.EdgeJudgedCount !== undefined && snapshot.EdgeJudgedCount !== edgeVerdicts.length) {
        throw new Error(
            `Judge snapshot EdgeJudgedCount (${snapshot.EdgeJudgedCount}) does not match edge verdicts (${edgeVerdicts.length})`,
        );
    }
    if (snapshot.EdgeSupportedCount !== edgeSupportedCount) {
        throw new Error(
            `Judge snapshot EdgeSupportedCount (${snapshot.EdgeSupportedCount}) does not match edge verdicts (${edgeSupportedCount})`,
        );
    }
    if (snapshot.EdgeJudgedPrecision !== undefined && snapshot.EdgeJudgedPrecision !== expectedEdgePrecision) {
        throw new Error(
            `Judge snapshot EdgeJudgedPrecision (${String(snapshot.EdgeJudgedPrecision)}) does not match recomputed (${String(expectedEdgePrecision)})`,
        );
    }

    if (snapshot.PromptRunIDs.length === 0) {
        throw new Error('Judge snapshot must reference at least one real MJ: AI Prompt Runs ID');
    }
    if (!snapshot.JudgeCostUnknown && snapshot.TotalJudgeCostUSD <= 0) {
        throw new Error(`Judge snapshot TotalJudgeCostUSD must be positive when cost is known (got ${snapshot.TotalJudgeCostUSD})`);
    }
}
