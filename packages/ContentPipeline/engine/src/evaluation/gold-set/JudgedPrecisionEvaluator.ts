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
    JUDGED_PRECISION_SCHEMA_VERSION,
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
/** Maximum character budget for a verified bounded passage stored in `SourcePassage` for D69 human audit. */
export const MAX_JUDGE_SECTION_CHARS = 12_000; // Fits bounded single- or dual-section passage cleanly for D69 review
/** Explicit divider joining distinct source and target sections for cross-section edges (Finding 177). */
export const MULTI_SECTION_PASSAGE_SEPARATOR = '\n\n---\n\n';
const MAX_MARKDOWN_HEADING_LEVEL = 6; // CommonMark ATX headings use 1 to 6 leading '#' characters

/** Result of locating a bounded, verified source passage for D69 blind human spot-audit (Finding 177). */
export interface VerifiedSourcePassageResult {
    readonly Found: boolean;
    readonly Passage: string;
    readonly MissingParts: readonly string[];
}

/** Structured item specification for {@link ExtractVerifiedSourcePassage} (zero label parsing). */
export type VerifiedSourcePassageQuery =
    | {
          readonly ItemKind: 'concept';
          readonly Name: string;
          readonly Synonyms?: readonly string[];
      }
    | {
          readonly ItemKind: 'edge';
          readonly EdgeSourceName: string;
          readonly EdgeTargetName: string;
          readonly EdgeSourceSynonyms?: readonly string[];
          readonly EdgeTargetSynonyms?: readonly string[];
      };

function isMarkdownHeadingLine(line: string): boolean {
    let idx = 0;
    while (idx < line.length && line.charCodeAt(idx) === 32) idx++;
    let hashes = 0;
    while (idx < line.length && line.charCodeAt(idx) === 35 && hashes <= MAX_MARKDOWN_HEADING_LEVEL) {
        hashes++;
        idx++;
    }
    return hashes >= 1 && hashes <= MAX_MARKDOWN_HEADING_LEVEL && (idx === line.length || line.charCodeAt(idx) === 32 || line.charCodeAt(idx) === 9);
}

function splitMarkdownSections(documentText: string): string[] {
    const sections: string[] = [];
    let currentLines: string[] = [];
    let inCodeFence = false;
    let fenceChar = '';

    for (const line of documentText.split('\n')) {
        const trimmedStart = line.trimStart();
        if (trimmedStart.startsWith('```') || trimmedStart.startsWith('~~~')) {
            const ch = trimmedStart[0];
            if (!inCodeFence) { inCodeFence = true; fenceChar = ch; }
            else if (ch === fenceChar) { inCodeFence = false; fenceChar = ''; }
        } else if (!inCodeFence && isMarkdownHeadingLine(line) && currentLines.length > 0) {
            const sectionText = currentLines.join('\n').trim();
            if (sectionText.length > 0) sections.push(sectionText);
            currentLines = [];
        }
        currentLines.push(line);
    }
    if (currentLines.length > 0) {
        const tail = currentLines.join('\n').trim();
        if (tail.length > 0) sections.push(tail);
    }
    return sections;
}

function normalizeDistinctCandidates(rawTerms: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawTerms) {
        const trimmed = raw.trim().toLowerCase();
        if (trimmed.length > 0 && !seen.has(trimmed)) { seen.add(trimmed); out.push(trimmed); }
    }
    return out;
}

/** Clamps `section` strictly to `<= maxChars` centered around `[matchStart, matchEnd]` with ellipsis markers. */
function clampSectionAroundSpan(section: string, matchStart: number, matchEnd: number, maxChars: number): string {
    if (section.length <= maxChars) return section;
    if (maxChars <= 0) return '';
    if (maxChars === 1) return '…';
    const center = matchStart + Math.floor(Math.max(1, matchEnd - matchStart) / 2);
    // Reserve up to 2 chars for leading/trailing '…' so returned string NEVER exceeds maxChars.
    const innerBudget = Math.max(1, maxChars - 2);
    let start = Math.max(0, center - Math.floor(innerBudget / 2));
    const end = Math.min(section.length, start + innerBudget);
    if (end - start < innerBudget) start = Math.max(0, end - innerBudget);
    return `${start > 0 ? '…' : ''}${section.slice(start, end)}${end < section.length ? '…' : ''}`;
}

function clampSectionAroundNeedle(section: string, lowerNeedle: string, maxChars: number): string {
    if (section.length <= maxChars) return section;
    const idx = section.toLowerCase().indexOf(lowerNeedle);
    return idx >= 0
        ? clampSectionAroundSpan(section, idx, idx + lowerNeedle.length, maxChars)
        : clampSectionAroundSpan(section, 0, Math.min(section.length, maxChars), maxChars);
}

function clampSingleSectionForTwoNeedles(section: string, needleA: string, needleB: string, maxChars: number): string {
    if (section.length <= maxChars) return section;
    const lowerSection = section.toLowerCase();
    const idxA = lowerSection.indexOf(needleA);
    const idxB = lowerSection.indexOf(needleB);
    if (idxA < 0 || idxB < 0) return clampSectionAroundNeedle(section, idxA >= 0 ? needleA : needleB, maxChars);
    const minPos = Math.min(idxA, idxB);
    const maxEnd = Math.max(idxA + needleA.length, idxB + needleB.length);
    if (maxEnd - minPos <= Math.max(1, maxChars - 2)) return clampSectionAroundSpan(section, minPos, maxEnd, maxChars);
    const perPartMax = Math.max(1, Math.floor((maxChars - MULTI_SECTION_PASSAGE_SEPARATOR.length) / 2));
    const [firstNeedle, secondNeedle] = idxA <= idxB ? [needleA, needleB] : [needleB, needleA];
    return `${clampSectionAroundNeedle(section, firstNeedle, perPartMax)}${MULTI_SECTION_PASSAGE_SEPARATOR}${clampSectionAroundNeedle(section, secondNeedle, perPartMax)}`;
}

function findBestNeedleInLowerSection(lowerSection: string, candidates: readonly string[]): string | null {
    let best: string | null = null;
    for (const candidate of candidates) {
        if (lowerSection.indexOf(candidate) >= 0 && (best === null || candidate.length > best.length)) best = candidate;
    }
    return best;
}

function findMatchingSectionForPart(
    lowerSections: readonly string[],
    candidates: readonly string[],
): { readonly SectionIndex: number; readonly MatchedNeedle: string } | null {
    let bestIndex = -1;
    let bestNeedle = '';
    for (let i = 0; i < lowerSections.length; i++) {
        const hit = findBestNeedleInLowerSection(lowerSections[i], candidates);
        if (hit !== null && (bestIndex < 0 || hit.length > bestNeedle.length)) { bestIndex = i; bestNeedle = hit; }
    }
    return bestIndex >= 0 ? { SectionIndex: bestIndex, MatchedNeedle: bestNeedle } : null;
}

/**
 * Extracts a verified, strictly bounded source passage (`<= maxSectionChars`) for D69 blind human
 * spot-audit using linear O(N) scans with zero regexes (Finding 177):
 *   - For a **concept**: locates the markdown section containing `Name` or one of its `Synonyms`,
 *     bounded strictly to `maxSectionChars` (never returning an unbounded whole document).
 *   - For an **edge**: locates BOTH `EdgeSourceName` and `EdgeTargetName` (or their synonyms);
 *     if both appear in the same section, returns that bounded section; if they appear in different
 *     sections, returns BOTH sections joined by `\n\n---\n\n` (each bounded so total `<= maxSectionChars`).
 *   - When ANY required part cannot be found in `documentText`, NEVER silently substitutes another
 *     section or returns the whole document: returns `{ Found: false, Passage: '', MissingParts }`.
 */
export function ExtractVerifiedSourcePassage(
    documentText: string,
    query: VerifiedSourcePassageQuery,
    maxSectionChars: number = MAX_JUDGE_SECTION_CHARS,
): VerifiedSourcePassageResult {
    const trimmed = documentText.trim();
    const sections = trimmed.length > 0 ? splitMarkdownSections(trimmed) : [];
    const lowerSections = sections.map((s) => s.toLowerCase());

    if (query.ItemKind === 'concept') {
        const missingName = query.Name.trim() || query.Name;
        const candidates = normalizeDistinctCandidates([query.Name, ...(query.Synonyms ?? [])]);
        const hit = sections.length > 0 && candidates.length > 0 ? findMatchingSectionForPart(lowerSections, candidates) : null;
        if (!hit) return { Found: false, Passage: '', MissingParts: [missingName] };
        return { Found: true, Passage: clampSectionAroundNeedle(sections[hit.SectionIndex], hit.MatchedNeedle, maxSectionChars), MissingParts: [] };
    }

    const sourceLabel = query.EdgeSourceName.trim() || query.EdgeSourceName;
    const targetLabel = query.EdgeTargetName.trim() || query.EdgeTargetName;
    const sourceCandidates = normalizeDistinctCandidates([query.EdgeSourceName, ...(query.EdgeSourceSynonyms ?? [])]);
    const targetCandidates = normalizeDistinctCandidates([query.EdgeTargetName, ...(query.EdgeTargetSynonyms ?? [])]);
    if (sections.length === 0) return { Found: false, Passage: '', MissingParts: [sourceLabel, targetLabel] };

    // Prefer a single section containing BOTH endpoints when one exists.
    let bestSharedIdx = -1;
    let bestSharedScore = 0;
    let bestSharedSource = '';
    let bestSharedTarget = '';
    if (sourceCandidates.length > 0 && targetCandidates.length > 0) {
        for (let i = 0; i < lowerSections.length; i++) {
            const sHit = findBestNeedleInLowerSection(lowerSections[i], sourceCandidates);
            if (sHit === null) continue;
            const tHit = findBestNeedleInLowerSection(lowerSections[i], targetCandidates);
            if (tHit === null) continue;
            const score = sHit.length + tHit.length;
            if (bestSharedIdx < 0 || score > bestSharedScore) {
                bestSharedIdx = i; bestSharedScore = score; bestSharedSource = sHit; bestSharedTarget = tHit;
            }
        }
    }
    if (bestSharedIdx >= 0) {
        return {
            Found: true,
            Passage: clampSingleSectionForTwoNeedles(sections[bestSharedIdx], bestSharedSource, bestSharedTarget, maxSectionChars),
            MissingParts: [],
        };
    }

    // Otherwise locate each endpoint independently; NEVER silently substitute when either is missing.
    const sourceHit = sourceCandidates.length > 0 ? findMatchingSectionForPart(lowerSections, sourceCandidates) : null;
    const targetHit = targetCandidates.length > 0 ? findMatchingSectionForPart(lowerSections, targetCandidates) : null;
    const missingParts: string[] = [];
    if (!sourceHit) missingParts.push(sourceLabel);
    if (!targetHit) missingParts.push(targetLabel);
    if (missingParts.length > 0) return { Found: false, Passage: '', MissingParts: missingParts };

    const perSectionMax = Math.max(1, Math.floor((maxSectionChars - MULTI_SECTION_PASSAGE_SEPARATOR.length) / 2));
    const [firstHit, secondHit] = sourceHit!.SectionIndex <= targetHit!.SectionIndex ? [sourceHit!, targetHit!] : [targetHit!, sourceHit!];
    const firstPassage = clampSectionAroundNeedle(sections[firstHit.SectionIndex], firstHit.MatchedNeedle, perSectionMax);
    const secondPassage = clampSectionAroundNeedle(sections[secondHit.SectionIndex], secondHit.MatchedNeedle, perSectionMax);
    return { Found: true, Passage: `${firstPassage}${MULTI_SECTION_PASSAGE_SEPARATOR}${secondPassage}`, MissingParts: [] };
}

/**
 * Alias for {@link ExtractVerifiedSourcePassage} (Finding 177): selects bounded markdown section(s)
 * covering all required parts of a concept or edge without ever silently substituting another section
 * or returning an unbounded whole document.
 */
export function SelectSectionForJudgedItem(
    documentText: string,
    query: VerifiedSourcePassageQuery,
    maxSectionChars: number = MAX_JUDGE_SECTION_CHARS,
): VerifiedSourcePassageResult {
    return ExtractVerifiedSourcePassage(documentText, query, maxSectionChars);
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
        readonly SynonymsByConceptName: ReadonlyMap<string, readonly string[]>;
    }> = [];
    for (const doc of corpus.Documents) {
        const candidate = candidateByDocID.get(doc.DocumentID);
        if (!candidate) continue;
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
        const synonymsByConceptName = new Map<string, readonly string[]>();
        for (const c of candidate.Concepts) {
            if (c.Synonyms && c.Synonyms.length > 0) {
                synonymsByConceptName.set(c.Name.trim().toLowerCase(), c.Synonyms);
            }
        }
        plannedDocs.push({ Doc: doc, Concepts: conceptsToJudge, Edges: edgesToJudge, SynonymsByConceptName: synonymsByConceptName });
    }

    const verdicts: JudgedItemVerdict[] = [];
    const seenPromptRunIDs = new Set<string>();
    let totalCostUSD = 0;
    let costUnknown = false;

    for (const { Doc: doc, Concepts: conceptsToJudge, Edges: edgesToJudge, SynonymsByConceptName } of plannedDocs) {
        if (conceptsToJudge.length === 0 && edgesToJudge.length === 0) continue;
        const docText = loadCorpusDocumentText(doc, options.RepoRoot);
        if (docText.trim().length === 0) {
            throw new Error(`D49 judge refused document '${doc.DocumentID}': source document text is empty.`);
        }

        for (const concept of conceptsToJudge) {
            const detailsJson = formatConceptDetailsJson(concept);
            const conceptDetailsSummary = `${concept.Name} (${concept.ConceptType})`;
            const passageResult = ExtractVerifiedSourcePassage(
                docText,
                { ItemKind: 'concept', Name: concept.Name, Synonyms: concept.Synonyms },
                MAX_JUDGE_SECTION_CHARS,
            );
            const result = await judgeRunner.JudgeItem({
                DocumentID: doc.DocumentID,
                DocumentTitle: doc.Title,
                DocumentText: docText,
                ItemKind: 'concept',
                CandidateDetailsJson: detailsJson,
            });
            if (result.PromptRunID) seenPromptRunIDs.add(result.PromptRunID);
            if (typeof result.CostUSD === 'number' && Number.isFinite(result.CostUSD)) totalCostUSD += result.CostUSD;
            else costUnknown = true;
            const actualJudgeModelName = result.JudgeModelName?.trim() || judgeRunner.JudgeModelName;
            const actualJudgeVendorName = result.JudgeVendorName?.trim() || judgeRunner.JudgeVendorName;
            AssertDistinctExtractionJudgeVendor(options.ExtractorVendorNames, actualJudgeVendorName);
            verdicts.push({
                DocumentID: doc.DocumentID,
                ItemKind: 'concept',
                Label: concept.Name,
                ConceptName: concept.Name,
                SourcePassage: passageResult.Passage,
                SourcePassageFound: passageResult.Found,
                ...(passageResult.MissingParts.length > 0 ? { SourcePassageMissingParts: passageResult.MissingParts } : {}),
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
            const passageResult = ExtractVerifiedSourcePassage(
                docText,
                {
                    ItemKind: 'edge',
                    EdgeSourceName: edge.SourceName,
                    EdgeTargetName: edge.TargetName,
                    EdgeSourceSynonyms: SynonymsByConceptName.get(edge.SourceName.trim().toLowerCase()),
                    EdgeTargetSynonyms: SynonymsByConceptName.get(edge.TargetName.trim().toLowerCase()),
                },
                MAX_JUDGE_SECTION_CHARS,
            );
            const result = await judgeRunner.JudgeItem({
                DocumentID: doc.DocumentID,
                DocumentTitle: doc.Title,
                DocumentText: docText,
                ItemKind: 'edge',
                CandidateDetailsJson: detailsJson,
            });
            if (result.PromptRunID) seenPromptRunIDs.add(result.PromptRunID);
            if (typeof result.CostUSD === 'number' && Number.isFinite(result.CostUSD)) totalCostUSD += result.CostUSD;
            else costUnknown = true;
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
                SourcePassage: passageResult.Passage,
                SourcePassageFound: passageResult.Found,
                ...(passageResult.MissingParts.length > 0 ? { SourcePassageMissingParts: passageResult.MissingParts } : {}),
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
    const missingPassageCount = verdicts.filter((v) => !v.SourcePassageFound).length;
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
        SchemaVersion: JUDGED_PRECISION_SCHEMA_VERSION,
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
        MissingPassageCount: missingPassageCount,
        TotalJudgeCostUSD: Math.round(totalCostUSD * COST_ROUNDING_SCALE) / COST_ROUNDING_SCALE,
        JudgeCostUnknown: costUnknown,
        PromptRunIDs: [...seenPromptRunIDs],
        Verdicts: verdicts,
    };
}

/** Deterministic verifier for a persisted D49 {@link JudgedPrecisionSnapshot} artifact. */
export function VerifyJudgedPrecisionSnapshot(snapshot: JudgedPrecisionSnapshot): void {
    if (snapshot.SchemaVersion !== JUDGED_PRECISION_SCHEMA_VERSION) {
        throw new Error(
            `Unsupported judge snapshot SchemaVersion '${String(snapshot.SchemaVersion)}' (expected '${JUDGED_PRECISION_SCHEMA_VERSION}')`,
        );
    }
    if (snapshot.HumanAuditStatus !== undefined && snapshot.HumanAuditStatus !== 'pending' && snapshot.HumanAuditStatus !== 'completed') {
        throw new Error(`Judge snapshot HumanAuditStatus must be 'pending' or 'completed', got '${String(snapshot.HumanAuditStatus)}'`);
    }
    const extractorVendors = snapshot.ExtractorVendorName.split(',').map((v) => v.trim()).filter(Boolean);
    AssertDistinctExtractionJudgeVendor(extractorVendors, snapshot.JudgeVendorName);

    if (snapshot.TotalEvaluatedCount <= 0 || snapshot.Verdicts.length !== snapshot.TotalEvaluatedCount) {
        throw new Error(`Judge snapshot Verdicts length (${snapshot.Verdicts.length}) must be positive and equal TotalEvaluatedCount (${snapshot.TotalEvaluatedCount})`);
    }
    for (const verdict of snapshot.Verdicts) {
        if (verdict.Label.includes(EPHEMERAL_CONCEPT_ID_PREFIX) || verdict.DetailsSummary.includes(EPHEMERAL_CONCEPT_ID_PREFIX)) {
            throw new Error(`Judge snapshot contains unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' in verdict '${verdict.Label}' for document '${verdict.DocumentID}' (Finding 129).`);
        }
        if (!verdict.JudgeModelName || !verdict.JudgeVendorName) {
            throw new Error(`Judge snapshot verdict '${verdict.Label}' for document '${verdict.DocumentID}' is missing JudgeModelName or JudgeVendorName (Finding 132).`);
        }
        if (typeof verdict.SourcePassageFound !== 'boolean' || typeof verdict.SourcePassage !== 'string') {
            throw new Error(`Judge snapshot verdict '${verdict.Label}' for document '${verdict.DocumentID}' is missing required SourcePassageFound/SourcePassage fields (Finding 177).`);
        }
        if (verdict.SourcePassageFound) {
            if (verdict.SourcePassage.trim().length === 0) {
                throw new Error(`Judge snapshot verdict '${verdict.Label}' for document '${verdict.DocumentID}' has SourcePassageFound=true with empty SourcePassage (Finding 177).`);
            }
            if (verdict.SourcePassage.length > MAX_JUDGE_SECTION_CHARS) {
                throw new Error(`Judge snapshot verdict '${verdict.Label}' for document '${verdict.DocumentID}' exceeds MAX_JUDGE_SECTION_CHARS (${verdict.SourcePassage.length} > ${MAX_JUDGE_SECTION_CHARS}).`);
            }
        } else {
            if (verdict.SourcePassage !== '') {
                throw new Error(`Judge snapshot verdict '${verdict.Label}' for document '${verdict.DocumentID}' has SourcePassageFound=false with non-empty SourcePassage (Finding 177).`);
            }
            if (!Array.isArray(verdict.SourcePassageMissingParts) || verdict.SourcePassageMissingParts.length === 0) {
                throw new Error(`Judge snapshot verdict '${verdict.Label}' for document '${verdict.DocumentID}' has SourcePassageFound=false without SourcePassageMissingParts (Finding 177).`);
            }
        }
        AssertDistinctExtractionJudgeVendor(extractorVendors, verdict.JudgeVendorName);
    }

    const supportedCount = snapshot.Verdicts.filter((v) => v.Supported).length;
    if (supportedCount !== snapshot.SupportedCount) {
        throw new Error(`Judge snapshot SupportedCount (${snapshot.SupportedCount}) does not match verdicts (${supportedCount})`);
    }
    const missingPassageCount = snapshot.Verdicts.filter((v) => !v.SourcePassageFound).length;
    if (snapshot.MissingPassageCount !== missingPassageCount) {
        throw new Error(`Judge snapshot MissingPassageCount (${String(snapshot.MissingPassageCount)}) does not match verdicts (${missingPassageCount})`);
    }
    const expectedPrecision = RoundEvaluationMetric(supportedCount / snapshot.TotalEvaluatedCount);
    if (snapshot.JudgedPrecision !== expectedPrecision) {
        throw new Error(`Judge snapshot JudgedPrecision (${snapshot.JudgedPrecision}) does not match recomputed (${expectedPrecision})`);
    }

    const conceptVerdicts = snapshot.Verdicts.filter((v) => v.ItemKind === 'concept');
    const edgeVerdicts = snapshot.Verdicts.filter((v) => v.ItemKind === 'edge');
    const conceptSupportedCount = conceptVerdicts.filter((v) => v.Supported).length;
    const edgeSupportedCount = edgeVerdicts.filter((v) => v.Supported).length;
    const expectedConceptPrecision = conceptVerdicts.length > 0 ? RoundEvaluationMetric(conceptSupportedCount / conceptVerdicts.length) : null;
    const expectedEdgePrecision = edgeVerdicts.length > 0 ? RoundEvaluationMetric(edgeSupportedCount / edgeVerdicts.length) : null;

    if (snapshot.ConceptEvaluatedCount !== conceptVerdicts.length) {
        throw new Error(`Judge snapshot ConceptEvaluatedCount (${snapshot.ConceptEvaluatedCount}) does not match concept verdicts (${conceptVerdicts.length})`);
    }
    if (snapshot.ConceptJudgedCount !== undefined && snapshot.ConceptJudgedCount !== conceptVerdicts.length) {
        throw new Error(`Judge snapshot ConceptJudgedCount (${snapshot.ConceptJudgedCount}) does not match concept verdicts (${conceptVerdicts.length})`);
    }
    if (snapshot.ConceptSupportedCount !== conceptSupportedCount) {
        throw new Error(`Judge snapshot ConceptSupportedCount (${snapshot.ConceptSupportedCount}) does not match concept verdicts (${conceptSupportedCount})`);
    }
    if (snapshot.ConceptJudgedPrecision !== undefined && snapshot.ConceptJudgedPrecision !== expectedConceptPrecision) {
        throw new Error(`Judge snapshot ConceptJudgedPrecision (${String(snapshot.ConceptJudgedPrecision)}) does not match recomputed (${String(expectedConceptPrecision)})`);
    }
    if (snapshot.EdgeEvaluatedCount !== edgeVerdicts.length) {
        throw new Error(`Judge snapshot EdgeEvaluatedCount (${snapshot.EdgeEvaluatedCount}) does not match edge verdicts (${edgeVerdicts.length})`);
    }
    if (snapshot.EdgeJudgedCount !== undefined && snapshot.EdgeJudgedCount !== edgeVerdicts.length) {
        throw new Error(`Judge snapshot EdgeJudgedCount (${snapshot.EdgeJudgedCount}) does not match edge verdicts (${edgeVerdicts.length})`);
    }
    if (snapshot.EdgeSupportedCount !== edgeSupportedCount) {
        throw new Error(`Judge snapshot EdgeSupportedCount (${snapshot.EdgeSupportedCount}) does not match edge verdicts (${edgeSupportedCount})`);
    }
    if (snapshot.EdgeJudgedPrecision !== undefined && snapshot.EdgeJudgedPrecision !== expectedEdgePrecision) {
        throw new Error(`Judge snapshot EdgeJudgedPrecision (${String(snapshot.EdgeJudgedPrecision)}) does not match recomputed (${String(expectedEdgePrecision)})`);
    }
    if (snapshot.PromptRunIDs.length === 0) {
        throw new Error('Judge snapshot must reference at least one real MJ: AI Prompt Runs ID');
    }
    if (!snapshot.JudgeCostUnknown && snapshot.TotalJudgeCostUSD <= 0) {
        throw new Error(`Judge snapshot TotalJudgeCostUSD must be positive when cost is known (got ${snapshot.TotalJudgeCostUSD})`);
    }
}
