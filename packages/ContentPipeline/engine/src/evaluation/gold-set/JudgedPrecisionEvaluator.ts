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
import type {
    CandidateDocumentExtraction,
    ExtractedConcept,
    ExtractedEdge,
    RawDocumentExtractionOutput,
} from './GoldSetTypes.js';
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
    type SourcePassageMatchMethod,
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
    /** Optional raw section-level extraction outputs (`RawModelOutputs`) used to ground synthesized names to their extracted section (Finding 173). */
    readonly RawModelOutputs?: readonly RawDocumentExtractionOutput[];
    /** Optional pre-built extraction-section lookup (takes precedence over `RawModelOutputs` when supplied). */
    readonly ExtractedSectionLookup?: ExtractedSectionLookup;
    /** Custom judge runner for deterministic unit testing of aggregation and vendor checks. */
    readonly JudgeRunner?: IExtractionJudgeRunner;
    readonly JudgePromptTemplateSha256?: string; // Active DB template SHA-256 of judge prompt (Finding 218)
    readonly ExtractionPromptTemplateSha256?: string; // Active DB template SHA-256 of extraction prompt (Finding 218)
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

/** Recorded extraction-section hint from `RawModelOutputs` for grounding synthesized names (Finding 173). */
export interface ExtractedSectionHint {
    readonly SectionID: string;
    readonly HeadingPath?: string | null;
    readonly Excerpt?: string | null;
}

/** Per-document lookup mapping normalized concept names and edges to recorded extraction sections (Finding 173). */
export interface ExtractedSectionLookup {
    readonly ConceptsByDoc: ReadonlyMap<string, ReadonlyMap<string, readonly ExtractedSectionHint[]>>;
    readonly EdgesByDoc: ReadonlyMap<string, ReadonlyMap<string, readonly ExtractedSectionHint[]>>;
}

/** Result of locating a bounded, verified source passage for D69 blind human spot-audit (Findings 173, 177, 196). */
export interface VerifiedSourcePassageResult {
    readonly Found: boolean;
    readonly Passage: string;
    readonly MatchMethod: SourcePassageMatchMethod;
    readonly MatchedTerm?: string;
    readonly SourceEndpointMatch?: { readonly MatchMethod: Exclude<SourcePassageMatchMethod, 'not-found'>; readonly MatchedTerm: string };
    readonly TargetEndpointMatch?: { readonly MatchMethod: Exclude<SourcePassageMatchMethod, 'not-found'>; readonly MatchedTerm: string };
    readonly MissingParts: readonly string[];
}

/** Structured item specification for {@link ExtractVerifiedSourcePassage} (zero label parsing). */
export type VerifiedSourcePassageQuery =
    | {
          readonly ItemKind: 'concept';
          readonly Name: string;
          readonly Synonyms?: readonly string[];
          readonly ExtractedSectionHints?: readonly ExtractedSectionHint[];
      }
    | {
          readonly ItemKind: 'edge';
          readonly EdgeSourceName: string;
          readonly EdgeTargetName: string;
          readonly EdgeSourceSynonyms?: readonly string[];
          readonly EdgeTargetSynonyms?: readonly string[];
          readonly EdgeSourceExtractedSectionHints?: readonly ExtractedSectionHint[];
          readonly EdgeTargetExtractedSectionHints?: readonly ExtractedSectionHint[];
          readonly EdgeExtractedSectionHints?: readonly ExtractedSectionHint[];
      };

const VALID_MATCH_METHODS: ReadonlySet<SourcePassageMatchMethod> = new Set([
    'exact', 'entity-name', 'synonym', 'extracted-section', 'not-found',
]);
const MATCH_METHOD_RANK: Readonly<Record<SourcePassageMatchMethod, number>> = {
    exact: 0, 'entity-name': 1, 'extracted-section': 2, synonym: 3, 'not-found': 4,
};
const MIN_ENTITY_VARIANT_CHARS = 3; // Prevents accidental short-token matches on entity-name expansion
const MIN_HEADING_PARTIAL_CHARS = 4; // Minimum length for substring heading fallback matching
const EXCERPT_PREFIX_CHARS = 60; // Leading excerpt length searched when HeadingPath does not match a heading line

function isMarkdownHeadingLine(line: string): boolean {
    let idx = 0;
    while (idx < line.length && line.charCodeAt(idx) === 32) idx++;
    let hashes = 0;
    while (idx < line.length && line.charCodeAt(idx) === 35 && hashes <= MAX_MARKDOWN_HEADING_LEVEL) { hashes++; idx++; }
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
    const tail = currentLines.join('\n').trim();
    if (tail.length > 0) sections.push(tail);
    return sections;
}

function extractHeadingTextFromSection(section: string): string {
    const nl = section.indexOf('\n');
    const firstLine = (nl >= 0 ? section.slice(0, nl) : section).trimStart();
    let idx = 0;
    while (idx < firstLine.length && firstLine.charCodeAt(idx) === 35 && idx < MAX_MARKDOWN_HEADING_LEVEL) idx++;
    return (idx > 0 ? firstLine.slice(idx) : firstLine).trim().toLowerCase();
}

function stripBackticks(value: string): string { return value.split('`').join(''); }

function slugifyConceptName(name: string): string {
    const lower = name.trim().toLowerCase();
    let out = '';
    let prevSpace = false;
    for (let i = 0; i < lower.length; i++) {
        const code = lower.charCodeAt(i);
        if (code === 32 || code === 9 || code === 10 || code === 13) { if (!prevSpace) { out += '-'; prevSpace = true; } }
        else { out += lower[i]; prevSpace = false; }
    }
    return out;
}

function makeEdgeLookupKey(sourceName: string, edgeTypeName: string, targetName: string): string {
    return `${sourceName.trim().toLowerCase()}|${edgeTypeName.trim().toLowerCase()}|${targetName.trim().toLowerCase()}`;
}

/** Builds an {@link ExtractedSectionLookup} from `RawModelOutputs` and optional corpus grounding targets (Finding 173). */
export function BuildExtractedSectionLookup(
    rawModelOutputs: readonly RawDocumentExtractionOutput[],
    corpus?: RealPipelineGoldCorpus,
): ExtractedSectionLookup {
    const corpusDocByID = new Map<string, RealPipelineGoldDocument>((corpus?.Documents ?? []).map((doc) => [doc.DocumentID, doc]));
    const conceptsByDoc = new Map<string, Map<string, ExtractedSectionHint[]>>();
    const edgesByDoc = new Map<string, Map<string, ExtractedSectionHint[]>>();
    const appendHint = (targetMap: Map<string, ExtractedSectionHint[]>, key: string, hint: ExtractedSectionHint): void => {
        if (!key) return;
        const list = targetMap.get(key) ?? [];
        if (!list.some((h) => h.SectionID === hint.SectionID && (h.HeadingPath ?? '') === (hint.HeadingPath ?? ''))) list.push(hint);
        targetMap.set(key, list);
    };
    for (const rawDoc of rawModelOutputs) {
        const conceptMap = new Map<string, ExtractedSectionHint[]>();
        const edgeMap = new Map<string, ExtractedSectionHint[]>();
        const nameByRecordID = new Map<string, string>();
        const registerID = (id: string, name: string): void => { if (id && name) nameByRecordID.set(id.trim().toLowerCase(), name); };
        const corpusDoc = corpusDocByID.get(rawDoc.DocumentID);
        for (const gt of corpusDoc?.GroundingTargets ?? []) registerID(gt.RecordID, gt.Name);
        for (const ex of corpusDoc?.ExistingConcepts ?? []) registerID(ex.ConceptID, ex.Name);
        const slugToName = new Map<string, string>();
        for (const sec of rawDoc.Sections) {
            for (const c of sec.Concepts) {
                if (c.ExistingConceptID) registerID(c.ExistingConceptID, c.Name);
                slugToName.set(slugifyConceptName(c.Name), c.Name);
            }
        }
        const resolveRawEndpoint = (rawID: string): string => {
            const t = rawID.trim();
            if (t.startsWith('concept:')) return t.slice('concept:'.length).trim();
            const direct = nameByRecordID.get(t.toLowerCase());
            if (direct) return direct;
            if (t.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
                const lastColon = t.lastIndexOf(':');
                if (lastColon >= 0) { const mapped = slugToName.get(t.slice(lastColon + 1).toLowerCase()); if (mapped) return mapped; }
            }
            return t;
        };
        for (const sec of rawDoc.Sections) {
            const sectionHeadingPath = sec.Concepts.find((c) => c.Citations?.[0]?.HeadingPath?.trim())?.Citations?.[0]?.HeadingPath?.trim() ?? null;
            for (const c of sec.Concepts) {
                const cit = c.Citations?.[0];
                appendHint(conceptMap, c.Name.trim().toLowerCase(), {
                    SectionID: sec.SectionID, HeadingPath: cit?.HeadingPath?.trim() || sectionHeadingPath, Excerpt: cit?.Excerpt?.trim() || null,
                });
            }
            for (const e of sec.Edges) {
                const key = makeEdgeLookupKey(resolveRawEndpoint(e.SourceRecordID), e.EdgeTypeName, resolveRawEndpoint(e.TargetRecordID));
                appendHint(edgeMap, key, { SectionID: sec.SectionID, HeadingPath: sectionHeadingPath, Excerpt: e.Description?.trim() || null });
            }
        }
        conceptsByDoc.set(rawDoc.DocumentID, conceptMap);
        edgesByDoc.set(rawDoc.DocumentID, edgeMap);
    }
    return { ConceptsByDoc: conceptsByDoc, EdgesByDoc: edgesByDoc };
}

/** Generates unprefixed and CamelCase entity-name variants for `MJ: ...` entity names (zero regexes). */
function buildEntityNameVariants(rawName: string): string[] {
    const trimmed = rawName.trim();
    if (trimmed.length <= 3 || !trimmed.toLowerCase().startsWith('mj:')) return [];
    const unprefixed = trimmed.slice(3).trim();
    if (unprefixed.length < MIN_ENTITY_VARIANT_CHARS) return [];
    const out: string[] = [];
    const pushUnique = (v: string): void => {
        if (v.length >= MIN_ENTITY_VARIANT_CHARS && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
    };
    const singularize = (v: string): string =>
        v.length > MIN_ENTITY_VARIANT_CHARS && v.toLowerCase().endsWith('s') && !v.toLowerCase().endsWith('ss') ? v.slice(0, -1) : '';
    pushUnique(unprefixed);
    pushUnique(singularize(unprefixed));
    let camel = '';
    for (let i = 0; i < unprefixed.length; i++) {
        const ch = unprefixed[i];
        if (ch !== ' ' && ch !== '\t' && ch !== '-' && ch !== '_') camel += ch;
    }
    pushUnique(camel);
    pushUnique(singularize(camel));
    return out;
}

interface TermCandidate { readonly Display: string; readonly Lower: string; readonly Method: Exclude<SourcePassageMatchMethod, 'extracted-section' | 'not-found'>; }
interface PartSectionHit { readonly SectionIndex: number; readonly LowerNeedle: string | null; readonly MatchMethod: Exclude<SourcePassageMatchMethod, 'not-found'>; readonly MatchedTerm: string; }

function buildNameCandidates(rawName: string): TermCandidate[] {
    const out: TermCandidate[] = [];
    const seen = new Set<string>();
    const add = (display: string, method: 'exact' | 'entity-name'): void => {
        const trimmed = display.trim();
        const lower = trimmed.toLowerCase();
        if (lower.length > 0 && !seen.has(lower)) { seen.add(lower); out.push({ Display: trimmed, Lower: lower, Method: method }); }
    };
    add(rawName, 'exact');
    for (const variant of buildEntityNameVariants(rawName)) add(variant, 'entity-name');
    return out;
}

function buildSynonymCandidates(rawName: string, synonyms?: readonly string[]): TermCandidate[] {
    if (!synonyms || synonyms.length === 0) return [];
    const seen = new Set(buildNameCandidates(rawName).map((c) => c.Lower));
    const out: TermCandidate[] = [];
    for (const syn of synonyms) {
        const trimmed = syn.trim();
        const lower = trimmed.toLowerCase();
        if (lower.length > 0 && !seen.has(lower)) { seen.add(lower); out.push({ Display: trimmed, Lower: lower, Method: 'synonym' }); }
    }
    return out;
}

function clampSectionAroundSpan(section: string, matchStart: number, matchEnd: number, maxChars: number): string {
    if (section.length <= maxChars) return section;
    if (maxChars <= 0) return '';
    if (maxChars === 1) return '…';
    const center = matchStart + Math.floor(Math.max(1, matchEnd - matchStart) / 2);
    const innerBudget = Math.max(1, maxChars - 2);
    let start = Math.max(0, center - Math.floor(innerBudget / 2));
    const end = Math.min(section.length, start + innerBudget);
    if (end - start < innerBudget) start = Math.max(0, end - innerBudget);
    return `${start > 0 ? '…' : ''}${section.slice(start, end)}${end < section.length ? '…' : ''}`;
}

function clampSectionAroundNeedle(section: string, lowerNeedle: string | null, maxChars: number): string {
    if (section.length <= maxChars) return section;
    if (lowerNeedle) {
        const idx = section.toLowerCase().indexOf(lowerNeedle);
        if (idx >= 0) return clampSectionAroundSpan(section, idx, idx + lowerNeedle.length, maxChars);
    }
    return clampSectionAroundSpan(section, 0, Math.min(section.length, maxChars), maxChars);
}

function clampSingleSectionForTwoNeedles(section: string, needleA: string | null, needleB: string | null, maxChars: number): string {
    if (section.length <= maxChars) return section;
    if (!needleA || !needleB) return clampSectionAroundNeedle(section, needleA ?? needleB, maxChars);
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

function isBetterCandidate(candidate: TermCandidate, current: TermCandidate | null): boolean {
    if (!current) return true;
    const cRank = MATCH_METHOD_RANK[candidate.Method];
    const bRank = MATCH_METHOD_RANK[current.Method];
    return cRank < bRank || (cRank === bRank && candidate.Lower.length > current.Lower.length);
}

function findBestCandidateInLowerSection(lowerSection: string, candidates: readonly TermCandidate[]): TermCandidate | null {
    let best: TermCandidate | null = null;
    for (const c of candidates) if (lowerSection.indexOf(c.Lower) >= 0 && isBetterCandidate(c, best)) best = c;
    return best;
}

function findVerbatimHitAcrossSections(lowerSections: readonly string[], candidates: readonly TermCandidate[]): PartSectionHit | null {
    let bestIdx = -1;
    let best: TermCandidate | null = null;
    for (let i = 0; i < lowerSections.length; i++) {
        const hit = findBestCandidateInLowerSection(lowerSections[i], candidates);
        if (hit && isBetterCandidate(hit, best)) { bestIdx = i; best = hit; }
    }
    return bestIdx >= 0 && best ? { SectionIndex: bestIdx, LowerNeedle: best.Lower, MatchMethod: best.Method, MatchedTerm: best.Display } : null;
}

function findSectionByExtractedHints(
    sectionHeadings: readonly string[],
    lowerSections: readonly string[],
    hints?: readonly ExtractedSectionHint[],
): PartSectionHit | null {
    if (!hints || hints.length === 0) return null;
    for (const hint of hints) {
        const rawHP = hint.HeadingPath?.trim() ?? '';
        if (rawHP.length > 0) {
            const parts = rawHP.split('>').map((p) => p.trim().toLowerCase()).filter(Boolean);
            const targets = parts.length > 0 ? [parts[parts.length - 1], rawHP.toLowerCase()] : [rawHP.toLowerCase()];
            for (const target of targets) {
                const cleanTarget = stripBackticks(target);
                const exactIdx = sectionHeadings.findIndex((h) => h === target || stripBackticks(h) === cleanTarget);
                if (exactIdx >= 0) return { SectionIndex: exactIdx, LowerNeedle: null, MatchMethod: 'extracted-section', MatchedTerm: rawHP };
                if (cleanTarget.length >= MIN_HEADING_PARTIAL_CHARS) {
                    const partialIdx = sectionHeadings.findIndex((h) => {
                        const cleanH = stripBackticks(h);
                        return cleanH.length >= MIN_HEADING_PARTIAL_CHARS && (cleanH.includes(cleanTarget) || cleanTarget.includes(cleanH));
                    });
                    if (partialIdx >= 0) return { SectionIndex: partialIdx, LowerNeedle: null, MatchMethod: 'extracted-section', MatchedTerm: rawHP };
                }
            }
        }
        const excerpt = hint.Excerpt?.trim() ?? '';
        if (excerpt.length >= MIN_HEADING_PARTIAL_CHARS) {
            const needle = excerpt.slice(0, EXCERPT_PREFIX_CHARS).toLowerCase();
            const excerptIdx = lowerSections.findIndex((s) => s.includes(needle));
            if (excerptIdx >= 0) return { SectionIndex: excerptIdx, LowerNeedle: needle, MatchMethod: 'extracted-section', MatchedTerm: rawHP || hint.SectionID };
        }
    }
    return null;
}

function combineEdgeMatchMetadata(sourceHit: PartSectionHit, targetHit: PartSectionHit) {
    const weakerMethod = MATCH_METHOD_RANK[sourceHit.MatchMethod] >= MATCH_METHOD_RANK[targetHit.MatchMethod] ? sourceHit.MatchMethod : targetHit.MatchMethod;
    const SourceEndpointMatch = { MatchMethod: sourceHit.MatchMethod, MatchedTerm: sourceHit.MatchedTerm } as const;
    const TargetEndpointMatch = { MatchMethod: targetHit.MatchMethod, MatchedTerm: targetHit.MatchedTerm } as const;
    const MatchedTerm =
        sourceHit.MatchMethod !== targetHit.MatchMethod
            ? `source (${sourceHit.MatchMethod}: "${sourceHit.MatchedTerm}") + target (${targetHit.MatchMethod}: "${targetHit.MatchedTerm}")`
            : sourceHit.MatchedTerm.toLowerCase() === targetHit.MatchedTerm.toLowerCase()
              ? sourceHit.MatchedTerm
              : `${sourceHit.MatchedTerm} | ${targetHit.MatchedTerm}`;
    return { MatchMethod: weakerMethod, MatchedTerm, SourceEndpointMatch, TargetEndpointMatch };
}

/**
 * Extracts a verified, strictly bounded source passage (`<= maxSectionChars`) for D69 blind human
 * spot-audit using linear O(N) scans with zero regexes (Findings 173, 177 & 189):
 *   1. Exact name (`'exact'`), 2. `MJ:` entity-name variants (`'entity-name'`),
 *   3. Recorded `RawModelOutputs` section (`'extracted-section'`), 4. Synonyms (`'synonym'`),
 *   5. `{ Found: false, MatchMethod: 'not-found' }`.
 */
export function ExtractVerifiedSourcePassage(
    documentText: string,
    query: VerifiedSourcePassageQuery,
    maxSectionChars: number = MAX_JUDGE_SECTION_CHARS,
): VerifiedSourcePassageResult {
    const trimmed = documentText.trim();
    const sections = trimmed.length > 0 ? splitMarkdownSections(trimmed) : [];
    const lowerSections = sections.map((s) => s.toLowerCase());
    const sectionHeadings = sections.map(extractHeadingTextFromSection);

    if (query.ItemKind === 'concept') {
        const missingName = query.Name.trim() || query.Name;
        if (sections.length === 0) return { Found: false, Passage: '', MatchMethod: 'not-found', MissingParts: [missingName] };
        const hit =
            findVerbatimHitAcrossSections(lowerSections, buildNameCandidates(query.Name)) ??
            findSectionByExtractedHints(sectionHeadings, lowerSections, query.ExtractedSectionHints) ??
            findVerbatimHitAcrossSections(lowerSections, buildSynonymCandidates(query.Name, query.Synonyms));
        if (!hit) return { Found: false, Passage: '', MatchMethod: 'not-found', MissingParts: [missingName] };
        return {
            Found: true, Passage: clampSectionAroundNeedle(sections[hit.SectionIndex], hit.LowerNeedle, maxSectionChars),
            MatchMethod: hit.MatchMethod, MatchedTerm: hit.MatchedTerm, MissingParts: [],
        };
    }

    const sourceLabel = query.EdgeSourceName.trim() || query.EdgeSourceName;
    const targetLabel = query.EdgeTargetName.trim() || query.EdgeTargetName;
    if (sections.length === 0) return { Found: false, Passage: '', MatchMethod: 'not-found', MissingParts: [sourceLabel, targetLabel] };

    const sourceNameCandidates = buildNameCandidates(query.EdgeSourceName);
    const targetNameCandidates = buildNameCandidates(query.EdgeTargetName);

    let bestSharedIdx = -1;
    let bestSharedRank = Number.POSITIVE_INFINITY;
    let bestSharedScore = 0;
    let bestSharedSource: TermCandidate | null = null;
    let bestSharedTarget: TermCandidate | null = null;
    if (sourceNameCandidates.length > 0 && targetNameCandidates.length > 0) {
        for (let i = 0; i < lowerSections.length; i++) {
            const sHit = findBestCandidateInLowerSection(lowerSections[i], sourceNameCandidates);
            if (!sHit) continue;
            const tHit = findBestCandidateInLowerSection(lowerSections[i], targetNameCandidates);
            if (!tHit) continue;
            const rank = Math.max(MATCH_METHOD_RANK[sHit.Method], MATCH_METHOD_RANK[tHit.Method]) * 10 + MATCH_METHOD_RANK[sHit.Method] + MATCH_METHOD_RANK[tHit.Method];
            const score = sHit.Lower.length + tHit.Lower.length;
            if (bestSharedIdx < 0 || rank < bestSharedRank || (rank === bestSharedRank && score > bestSharedScore)) {
                bestSharedIdx = i; bestSharedRank = rank; bestSharedScore = score; bestSharedSource = sHit; bestSharedTarget = tHit;
            }
        }
    }
    if (bestSharedIdx >= 0 && bestSharedSource && bestSharedTarget) {
        const meta = combineEdgeMatchMetadata(
            { SectionIndex: bestSharedIdx, LowerNeedle: bestSharedSource.Lower, MatchMethod: bestSharedSource.Method, MatchedTerm: bestSharedSource.Display },
            { SectionIndex: bestSharedIdx, LowerNeedle: bestSharedTarget.Lower, MatchMethod: bestSharedTarget.Method, MatchedTerm: bestSharedTarget.Display },
        );
        return {
            Found: true, Passage: clampSingleSectionForTwoNeedles(sections[bestSharedIdx], bestSharedSource.Lower, bestSharedTarget.Lower, maxSectionChars),
            MatchMethod: meta.MatchMethod, MatchedTerm: meta.MatchedTerm,
            SourceEndpointMatch: meta.SourceEndpointMatch, TargetEndpointMatch: meta.TargetEndpointMatch, MissingParts: [],
        };
    }

    const edgeSectionHit = findSectionByExtractedHints(sectionHeadings, lowerSections, query.EdgeExtractedSectionHints);
    const sourceStrong =
        findVerbatimHitAcrossSections(lowerSections, sourceNameCandidates) ??
        findSectionByExtractedHints(sectionHeadings, lowerSections, query.EdgeSourceExtractedSectionHints) ??
        edgeSectionHit;
    const targetStrong =
        findVerbatimHitAcrossSections(lowerSections, targetNameCandidates) ??
        findSectionByExtractedHints(sectionHeadings, lowerSections, query.EdgeTargetExtractedSectionHints) ??
        edgeSectionHit;
    const findEndpointSynonym = (preferredIdx: number | null, synCands: readonly TermCandidate[]): PartSectionHit | null => {
        if (synCands.length === 0) return null;
        if (preferredIdx !== null) {
            const local = findBestCandidateInLowerSection(lowerSections[preferredIdx], synCands);
            if (local) return { SectionIndex: preferredIdx, LowerNeedle: local.Lower, MatchMethod: local.Method, MatchedTerm: local.Display };
        }
        return findVerbatimHitAcrossSections(lowerSections, synCands);
    };
    const sourceHit = sourceStrong ?? findEndpointSynonym(targetStrong?.SectionIndex ?? null, buildSynonymCandidates(query.EdgeSourceName, query.EdgeSourceSynonyms));
    const targetHit = targetStrong ?? findEndpointSynonym(sourceHit?.SectionIndex ?? null, buildSynonymCandidates(query.EdgeTargetName, query.EdgeTargetSynonyms));

    const missingParts: string[] = [];
    if (!sourceHit) missingParts.push(sourceLabel);
    if (!targetHit) missingParts.push(targetLabel);
    if (missingParts.length > 0) return { Found: false, Passage: '', MatchMethod: 'not-found', MissingParts: missingParts };

    const meta = combineEdgeMatchMetadata(sourceHit!, targetHit!);
    if (sourceHit!.SectionIndex === targetHit!.SectionIndex) {
        return {
            Found: true, Passage: clampSingleSectionForTwoNeedles(sections[sourceHit!.SectionIndex], sourceHit!.LowerNeedle, targetHit!.LowerNeedle, maxSectionChars),
            MatchMethod: meta.MatchMethod, MatchedTerm: meta.MatchedTerm,
            SourceEndpointMatch: meta.SourceEndpointMatch, TargetEndpointMatch: meta.TargetEndpointMatch, MissingParts: [],
        };
    }
    const perSectionMax = Math.max(1, Math.floor((maxSectionChars - MULTI_SECTION_PASSAGE_SEPARATOR.length) / 2));
    const [firstHit, secondHit] = sourceHit!.SectionIndex <= targetHit!.SectionIndex ? [sourceHit!, targetHit!] : [targetHit!, sourceHit!];
    const firstPassage = clampSectionAroundNeedle(sections[firstHit.SectionIndex], firstHit.LowerNeedle, perSectionMax);
    const secondPassage = clampSectionAroundNeedle(sections[secondHit.SectionIndex], secondHit.LowerNeedle, perSectionMax);
    return {
        Found: true, Passage: `${firstPassage}${MULTI_SECTION_PASSAGE_SEPARATOR}${secondPassage}`,
        MatchMethod: meta.MatchMethod, MatchedTerm: meta.MatchedTerm,
        SourceEndpointMatch: meta.SourceEndpointMatch, TargetEndpointMatch: meta.TargetEndpointMatch, MissingParts: [],
    };
}

/** Alias for {@link ExtractVerifiedSourcePassage} (Findings 173 & 177). */
export function SelectSectionForJudgedItem(documentText: string, query: VerifiedSourcePassageQuery, maxSectionChars: number = MAX_JUDGE_SECTION_CHARS): VerifiedSourcePassageResult {
    return ExtractVerifiedSourcePassage(documentText, query, maxSectionChars);
}

function hashSeedFnv1a(seed: string): number {
    let hash = FNV1A_OFFSET_BASIS;
    for (let i = 0; i < seed.length; i++) { hash ^= seed.charCodeAt(i); hash = Math.imul(hash, FNV1A_PRIME); }
    return hash >>> 0;
}

function createMulberry32(initialSeed: number): () => number {
    let state = initialSeed >>> 0;
    return (): number => {
        state = (state + MULBERRY32_STEP) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / UINT32_MODULUS;
    };
}

/** Selects up to `limit` elements uniformly at random without replacement using FNV-1a + Mulberry32 Fisher-Yates (Finding 132). */
export function SelectSeededRandomSample<T>(items: readonly T[], limit: number | undefined, seed: string): T[] {
    if (limit === undefined) return [...items];
    const clampedLimit = Math.max(0, Math.floor(limit));
    if (clampedLimit === 0 || items.length === 0) return [];
    if (clampedLimit >= items.length) return [...items];
    const copy = [...items];
    const nextRand = createMulberry32(hashSeedFnv1a(seed));
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(nextRand() * (i + 1));
        const tmp = copy[i]; copy[i] = copy[j]; copy[j] = tmp;
    }
    return copy.slice(0, clampedLimit);
}

/** Parses and strictly validates the JSON object returned by the `Graph Extraction Judge` prompt. */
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
                if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) parsed = sliced;
            }
        }
    } else if (raw !== null && raw !== undefined && typeof raw === 'object' && !Array.isArray(raw)) {
        parsed = raw as RawJudgePayload;
    }
    if (!parsed || typeof parsed.supported !== 'boolean') {
        throw new ExtractionJudgeParseError('Judge response did not contain a valid boolean "supported" field.');
    }
    const rawConfidence = typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence) ? Math.max(0, Math.min(1, parsed.confidence)) : 0;
    const rationale = typeof parsed.rationale === 'string' && parsed.rationale.trim().length > 0 ? parsed.rationale.trim() : 'No rationale provided';
    const evidenceQuote = typeof parsed.evidenceQuote === 'string' && parsed.evidenceQuote.trim().length > 0 ? parsed.evidenceQuote.trim() : null;
    return { Supported: parsed.supported, Confidence: RoundEvaluationMetric(rawConfidence), Rationale: rationale, EvidenceQuote: evidenceQuote };
}

/** Minimal lookup surface for resolving runtime judge model/vendor IDs after failover. */
export interface JudgeRuntimeModelCatalog {
    readonly Models: ReadonlyArray<{ readonly ID: string; readonly Name: string }>;
    readonly Vendors: ReadonlyArray<{ readonly ID: string; readonly Name: string }>;
}

/** Resolves the concrete judge model/vendor that actually executed a prompt call from `promptRun` / `modelInfo` (Finding 145). */
export function ResolveRuntimeJudgeModelAndVendor(
    runResult: Pick<AIPromptRunResult<ExtractionRawRecord>, 'promptRun' | 'modelInfo'>,
    primaryBinding: Pick<ResolvedPromptModelBinding, 'ModelName' | 'VendorName'>,
    allBindings: readonly Pick<ResolvedPromptModelBinding, 'ModelID' | 'ModelName' | 'VendorName'>[],
    catalog: JudgeRuntimeModelCatalog,
): { readonly JudgeModelName: string; readonly JudgeVendorName: string } {
    const runModelID = runResult.promptRun?.ModelID?.trim() || runResult.modelInfo?.modelId?.trim() || null;
    const runVendorID = runResult.promptRun?.VendorID?.trim() || runResult.modelInfo?.vendorId?.trim() || null;
    const matchedBinding = runModelID ? allBindings.find((b) => UUIDsEqual(b.ModelID, runModelID)) : undefined;
    const modelFromCatalog = runModelID ? catalog.Models.find((m) => UUIDsEqual(m.ID, runModelID))?.Name?.trim() : undefined;
    const vendorFromCatalog = runVendorID ? catalog.Vendors.find((v) => UUIDsEqual(v.ID, runVendorID))?.Name?.trim() : undefined;
    return {
        JudgeModelName: modelFromCatalog || matchedBinding?.ModelName?.trim() || runResult.modelInfo?.modelName?.trim() || primaryBinding.ModelName,
        JudgeVendorName: vendorFromCatalog || runResult.modelInfo?.vendorName?.trim() || matchedBinding?.VendorName?.trim() || primaryBinding.VendorName,
    };
}

/** Creates a live MJ `AIPromptRunner`-backed judge using the metadata-configured D49 judge configuration. */
export async function CreateManagedExtractionJudgeRunner(
    configurationName: string = CANON_JUDGE_AI_CONFIGURATION_NAME,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    extractorVendorNames?: readonly string[],
): Promise<IExtractionJudgeRunner> {
    const resolved = await ResolveExtractionJudgeConfig(configurationName, contextUser, provider, AIEngine.Instance, extractorVendorNames);
    const engine = AIEngine.Instance;
    const prompt = engine.Prompts.find((p) => UUIDsEqual(p.ID, resolved.PromptID));
    if (!prompt) throw new Error(`Resolved AI Prompt '${resolved.PromptName}' (${resolved.PromptID}) missing from AIEngine.`);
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
            const runResult: AIPromptRunResult<ExtractionRawRecord> = await runner.ExecutePrompt<ExtractionRawRecord>(params);
            if (typeof runner.FlushPendingSaves === 'function') await runner.FlushPendingSaves();
            const promptRunID = runResult.promptRun?.ID ?? null;
            const costUSD = ExtractPromptRunCostUSD(runResult.promptRun);
            if (!runResult.success) {
                throw new Error(`D49 judge prompt failed for '${input.DocumentID}' (${input.ItemKind}): ${runResult.errorMessage ?? 'unknown error'}`);
            }
            const runtimeJudge = ResolveRuntimeJudgeModelAndVendor(runResult, resolved.PrimaryBinding, resolved.AllBindings, engine);
            const verdict = ParseJudgeVerdictPayload(runResult.result ?? runResult.rawResult ?? null);
            return { Verdict: verdict, PromptRunID: promptRunID, CostUSD: costUSD, JudgeModelName: runtimeJudge.JudgeModelName, JudgeVendorName: runtimeJudge.JudgeVendorName };
        },
    };
}

function loadCorpusDocumentText(doc: RealPipelineGoldDocument, repoRoot: string): string {
    if (doc.RawMarkdown !== undefined) return doc.RawMarkdown;
    return readFileSync(isAbsolute(doc.RepoRelativePath) ? doc.RepoRelativePath : resolve(repoRoot, doc.RepoRelativePath), 'utf8');
}

function formatConceptDetailsJson(concept: ExtractedConcept): string {
    return JSON.stringify({ Name: concept.Name, ConceptType: concept.ConceptType, Synonyms: concept.Synonyms ?? [] }, null, 2);
}

function formatEdgeDetailsJson(edge: ExtractedEdge): string {
    return JSON.stringify({ SourceName: edge.SourceName, EdgeTypeName: edge.EdgeTypeName, TargetName: edge.TargetName }, null, 2);
}

function assertCleanSampledItems(documentID: string, concepts: readonly ExtractedConcept[], edges: readonly ExtractedEdge[]): void {
    for (const c of concepts) {
        if (c.Name.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
            throw new Error(`D49 judge refused unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' concept '${c.Name}' in document '${documentID}' (Finding 129).`);
        }
    }
    for (const e of edges) {
        if (e.SourceName.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
            throw new Error(`D49 judge refused unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' edge SourceName '${e.SourceName}' in document '${documentID}' (Finding 129).`);
        }
        if (e.TargetName.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
            throw new Error(`D49 judge refused unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' edge TargetName '${e.TargetName}' in document '${documentID}' (Finding 129).`);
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
            options.ContextUser, options.Provider, options.ExtractorVendorNames,
        ));

    const judgeBindingsToVerify = judgeRunner.AllBindings?.length
        ? judgeRunner.AllBindings
        : [{ ModelName: judgeRunner.JudgeModelName, VendorName: judgeRunner.JudgeVendorName }];
    AssertAllJudgeBindingsDistinctFromExtractor(options.ExtractorVendorNames, judgeBindingsToVerify);

    const sampleSeed = options.SampleSeed ?? `${corpus.CorpusName}:${corpus.Version}:d49-judge-v1`;
    const candidateByDocID = new Map(candidates.map((doc) => [doc.DocumentID, doc]));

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
        const conceptsToJudge = SelectSeededRandomSample(candidate.Concepts, options.MaxConceptsPerDocument, `${sampleSeed}::${doc.DocumentID}::concepts`);
        const semanticEdges = candidate.Edges.filter((e) => e.EdgeTypeName !== 'SourcedFrom' && e.EdgeTypeName !== 'Mentions');
        const edgesToJudge = SelectSeededRandomSample(semanticEdges, options.MaxEdgesPerDocument, `${sampleSeed}::${doc.DocumentID}::edges`);
        assertCleanSampledItems(doc.DocumentID, conceptsToJudge, edgesToJudge);
        const synonymsByConceptName = new Map<string, readonly string[]>();
        for (const c of candidate.Concepts) if (c.Synonyms?.length) synonymsByConceptName.set(c.Name.trim().toLowerCase(), c.Synonyms);
        plannedDocs.push({ Doc: doc, Concepts: conceptsToJudge, Edges: edgesToJudge, SynonymsByConceptName: synonymsByConceptName });
    }

    const sectionLookup = options.ExtractedSectionLookup ?? (options.RawModelOutputs ? BuildExtractedSectionLookup(options.RawModelOutputs, corpus) : null);
    const verdicts: JudgedItemVerdict[] = [];
    const seenPromptRunIDs = new Set<string>();
    let totalCostUSD = 0;
    let costUnknown = false;

    const runAndRecordJudge = async (
        doc: RealPipelineGoldDocument, docText: string, itemKind: 'concept' | 'edge', detailsJson: string,
        passageResult: VerifiedSourcePassageResult,
        meta: Pick<JudgedItemVerdict, 'Label' | 'DetailsSummary' | 'ConceptName' | 'EdgeSourceName' | 'EdgeTypeName' | 'EdgeTargetName'>,
    ): Promise<void> => {
        const result = await judgeRunner.JudgeItem({
            DocumentID: doc.DocumentID, DocumentTitle: doc.Title, DocumentText: docText, ItemKind: itemKind, CandidateDetailsJson: detailsJson,
        });
        if (result.PromptRunID) seenPromptRunIDs.add(result.PromptRunID);
        if (typeof result.CostUSD === 'number' && Number.isFinite(result.CostUSD)) totalCostUSD += result.CostUSD;
        else costUnknown = true;
        const actualJudgeModelName = result.JudgeModelName?.trim() || judgeRunner.JudgeModelName;
        const actualJudgeVendorName = result.JudgeVendorName?.trim() || judgeRunner.JudgeVendorName;
        AssertDistinctExtractionJudgeVendor(options.ExtractorVendorNames, actualJudgeVendorName);
        verdicts.push({
            DocumentID: doc.DocumentID, ItemKind: itemKind, ...meta,
            SourcePassage: passageResult.Passage, SourcePassageFound: passageResult.Found, SourcePassageMatchMethod: passageResult.MatchMethod,
            ...(passageResult.MatchedTerm ? { SourcePassageMatchedTerm: passageResult.MatchedTerm } : {}),
            ...(passageResult.SourceEndpointMatch ? { SourceEndpointMatch: passageResult.SourceEndpointMatch } : {}),
            ...(passageResult.TargetEndpointMatch ? { TargetEndpointMatch: passageResult.TargetEndpointMatch } : {}),
            ...(passageResult.MissingParts.length > 0 ? { SourcePassageMissingParts: passageResult.MissingParts } : {}),
            Supported: result.Verdict.Supported, Confidence: result.Verdict.Confidence, Rationale: result.Verdict.Rationale,
            EvidenceQuote: result.Verdict.EvidenceQuote, PromptRunID: result.PromptRunID, CostUSD: result.CostUSD,
            JudgeModelName: actualJudgeModelName, JudgeVendorName: actualJudgeVendorName,
        });
    };

    for (const { Doc: doc, Concepts: conceptsToJudge, Edges: edgesToJudge, SynonymsByConceptName } of plannedDocs) {
        if (conceptsToJudge.length === 0 && edgesToJudge.length === 0) continue;
        const docText = loadCorpusDocumentText(doc, options.RepoRoot);
        if (docText.trim().length === 0) {
            throw new Error(`D49 judge refused document '${doc.DocumentID}': source document text is empty.`);
        }
        const docConceptHints = sectionLookup?.ConceptsByDoc.get(doc.DocumentID);
        const docEdgeHints = sectionLookup?.EdgesByDoc.get(doc.DocumentID);

        for (const concept of conceptsToJudge) {
            const passageResult = ExtractVerifiedSourcePassage(
                docText,
                {
                    ItemKind: 'concept',
                    Name: concept.Name,
                    Synonyms: concept.Synonyms,
                    ExtractedSectionHints: docConceptHints?.get(concept.Name.trim().toLowerCase()),
                },
                MAX_JUDGE_SECTION_CHARS,
            );
            await runAndRecordJudge(doc, docText, 'concept', formatConceptDetailsJson(concept), passageResult, {
                Label: concept.Name,
                ConceptName: concept.Name,
                DetailsSummary: `${concept.Name} (${concept.ConceptType})`,
            });
        }

        for (const edge of edgesToJudge) {
            const label = `${edge.SourceName} --[${edge.EdgeTypeName}]--> ${edge.TargetName}`;
            const passageResult = ExtractVerifiedSourcePassage(
                docText,
                {
                    ItemKind: 'edge',
                    EdgeSourceName: edge.SourceName,
                    EdgeTargetName: edge.TargetName,
                    EdgeSourceSynonyms: SynonymsByConceptName.get(edge.SourceName.trim().toLowerCase()),
                    EdgeTargetSynonyms: SynonymsByConceptName.get(edge.TargetName.trim().toLowerCase()),
                    EdgeSourceExtractedSectionHints: docConceptHints?.get(edge.SourceName.trim().toLowerCase()),
                    EdgeTargetExtractedSectionHints: docConceptHints?.get(edge.TargetName.trim().toLowerCase()),
                    EdgeExtractedSectionHints: docEdgeHints?.get(makeEdgeLookupKey(edge.SourceName, edge.EdgeTypeName, edge.TargetName)),
                },
                MAX_JUDGE_SECTION_CHARS,
            );
            await runAndRecordJudge(doc, docText, 'edge', formatEdgeDetailsJson(edge), passageResult, {
                Label: label,
                EdgeSourceName: edge.SourceName,
                EdgeTypeName: edge.EdgeTypeName,
                EdgeTargetName: edge.TargetName,
                DetailsSummary: label,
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
    const conceptJudgedPrecision = conceptVerdicts.length > 0 ? RoundEvaluationMetric(conceptSupportedCount / conceptVerdicts.length) : null;
    const edgeJudgedPrecision = edgeVerdicts.length > 0 ? RoundEvaluationMetric(edgeSupportedCount / edgeVerdicts.length) : null;

    const auditCount = Math.max(1, Math.ceil(totalEvaluated * HUMAN_AUDIT_REQUIRED_SHARE));
    const humanAuditIndices = SelectSeededRandomSample(
        Array.from({ length: totalEvaluated }, (_, idx) => idx), auditCount, `${sampleSeed}::human-audit`,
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
        ...(options.JudgePromptTemplateSha256 ? { JudgePromptTemplateSha256: options.JudgePromptTemplateSha256 } : {}),
        ...(options.ExtractionPromptTemplateSha256 ? { ExtractionPromptTemplateSha256: options.ExtractionPromptTemplateSha256 } : {}),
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

function assertSnapshot(condition: boolean, message: string): void {
    if (!condition) throw new Error(message);
}

/** Deterministic verifier for a persisted D49 {@link JudgedPrecisionSnapshot} artifact. */
export function VerifyJudgedPrecisionSnapshot(snapshot: JudgedPrecisionSnapshot): void {
    assertSnapshot(
        snapshot.SchemaVersion === JUDGED_PRECISION_SCHEMA_VERSION,
        `Unsupported judge snapshot SchemaVersion '${String(snapshot.SchemaVersion)}' (expected '${JUDGED_PRECISION_SCHEMA_VERSION}')`,
    );
    assertSnapshot(
        snapshot.HumanAuditStatus === undefined || snapshot.HumanAuditStatus === 'pending' || snapshot.HumanAuditStatus === 'completed',
        `Judge snapshot HumanAuditStatus must be 'pending' or 'completed', got '${String(snapshot.HumanAuditStatus)}'`,
    );
    const extractorVendors = snapshot.ExtractorVendorName.split(',').map((v) => v.trim()).filter(Boolean);
    AssertDistinctExtractionJudgeVendor(extractorVendors, snapshot.JudgeVendorName);
    assertSnapshot(
        snapshot.TotalEvaluatedCount > 0 && snapshot.Verdicts.length === snapshot.TotalEvaluatedCount,
        `Judge snapshot Verdicts length (${snapshot.Verdicts.length}) must be positive and equal TotalEvaluatedCount (${snapshot.TotalEvaluatedCount})`,
    );
    for (const v of snapshot.Verdicts) {
        const ctx = `'${v.Label}' for document '${v.DocumentID}'`;
        assertSnapshot(!v.Label.includes(EPHEMERAL_CONCEPT_ID_PREFIX) && !v.DetailsSummary.includes(EPHEMERAL_CONCEPT_ID_PREFIX), `Judge snapshot contains unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' in verdict ${ctx} (Finding 129).`);
        assertSnapshot(Boolean(v.JudgeModelName && v.JudgeVendorName), `Judge snapshot verdict ${ctx} is missing JudgeModelName or JudgeVendorName (Finding 132).`);
        assertSnapshot(typeof v.SourcePassageFound === 'boolean' && typeof v.SourcePassage === 'string', `Judge snapshot verdict ${ctx} is missing required SourcePassageFound/SourcePassage fields (Finding 177).`);
        if (v.SourcePassageMatchMethod !== undefined) {
            assertSnapshot(VALID_MATCH_METHODS.has(v.SourcePassageMatchMethod), `Judge snapshot verdict ${ctx} has invalid SourcePassageMatchMethod '${String(v.SourcePassageMatchMethod)}'.`);
        }
        if (v.SourcePassageFound) {
            assertSnapshot(v.SourcePassage.trim().length > 0, `Judge snapshot verdict ${ctx} has SourcePassageFound=true with empty SourcePassage (Finding 177).`);
            assertSnapshot(v.SourcePassage.length <= MAX_JUDGE_SECTION_CHARS, `Judge snapshot verdict ${ctx} exceeds MAX_JUDGE_SECTION_CHARS (${v.SourcePassage.length} > ${MAX_JUDGE_SECTION_CHARS}).`);
            assertSnapshot(v.SourcePassageMatchMethod !== 'not-found', `Judge snapshot verdict ${ctx} has SourcePassageFound=true with SourcePassageMatchMethod='not-found'.`);
        } else {
            assertSnapshot(v.SourcePassage === '', `Judge snapshot verdict ${ctx} has SourcePassageFound=false with non-empty SourcePassage (Finding 177).`);
            assertSnapshot(Array.isArray(v.SourcePassageMissingParts) && v.SourcePassageMissingParts.length > 0, `Judge snapshot verdict ${ctx} has SourcePassageFound=false without SourcePassageMissingParts (Finding 177).`);
        }
        AssertDistinctExtractionJudgeVendor(extractorVendors, v.JudgeVendorName);
    }

    const supportedCount = snapshot.Verdicts.filter((v) => v.Supported).length;
    assertSnapshot(supportedCount === snapshot.SupportedCount, `Judge snapshot SupportedCount (${snapshot.SupportedCount}) does not match verdicts (${supportedCount})`);
    const missingPassageCount = snapshot.Verdicts.filter((v) => !v.SourcePassageFound).length;
    assertSnapshot(snapshot.MissingPassageCount === missingPassageCount, `Judge snapshot MissingPassageCount (${String(snapshot.MissingPassageCount)}) does not match verdicts (${missingPassageCount})`);
    const expectedPrecision = RoundEvaluationMetric(supportedCount / snapshot.TotalEvaluatedCount);
    assertSnapshot(snapshot.JudgedPrecision === expectedPrecision, `Judge snapshot JudgedPrecision (${snapshot.JudgedPrecision}) does not match recomputed (${expectedPrecision})`);

    const conceptVerdicts = snapshot.Verdicts.filter((v) => v.ItemKind === 'concept');
    const edgeVerdicts = snapshot.Verdicts.filter((v) => v.ItemKind === 'edge');
    const conceptSupportedCount = conceptVerdicts.filter((v) => v.Supported).length;
    const edgeSupportedCount = edgeVerdicts.filter((v) => v.Supported).length;
    const expectedConceptPrecision = conceptVerdicts.length > 0 ? RoundEvaluationMetric(conceptSupportedCount / conceptVerdicts.length) : null;
    const expectedEdgePrecision = edgeVerdicts.length > 0 ? RoundEvaluationMetric(edgeSupportedCount / edgeVerdicts.length) : null;

    assertSnapshot(snapshot.ConceptEvaluatedCount === conceptVerdicts.length, `Judge snapshot ConceptEvaluatedCount (${snapshot.ConceptEvaluatedCount}) does not match concept verdicts (${conceptVerdicts.length})`);
    assertSnapshot(snapshot.ConceptJudgedCount === undefined || snapshot.ConceptJudgedCount === conceptVerdicts.length, `Judge snapshot ConceptJudgedCount (${String(snapshot.ConceptJudgedCount)}) does not match concept verdicts (${conceptVerdicts.length})`);
    assertSnapshot(snapshot.ConceptSupportedCount === conceptSupportedCount, `Judge snapshot ConceptSupportedCount (${snapshot.ConceptSupportedCount}) does not match concept verdicts (${conceptSupportedCount})`);
    assertSnapshot(snapshot.ConceptJudgedPrecision === undefined || snapshot.ConceptJudgedPrecision === expectedConceptPrecision, `Judge snapshot ConceptJudgedPrecision (${String(snapshot.ConceptJudgedPrecision)}) does not match recomputed (${String(expectedConceptPrecision)})`);
    assertSnapshot(snapshot.EdgeEvaluatedCount === edgeVerdicts.length, `Judge snapshot EdgeEvaluatedCount (${snapshot.EdgeEvaluatedCount}) does not match edge verdicts (${edgeVerdicts.length})`);
    assertSnapshot(snapshot.EdgeJudgedCount === undefined || snapshot.EdgeJudgedCount === edgeVerdicts.length, `Judge snapshot EdgeJudgedCount (${String(snapshot.EdgeJudgedCount)}) does not match edge verdicts (${edgeVerdicts.length})`);
    assertSnapshot(snapshot.EdgeSupportedCount === edgeSupportedCount, `Judge snapshot EdgeSupportedCount (${snapshot.EdgeSupportedCount}) does not match edge verdicts (${edgeSupportedCount})`);
    assertSnapshot(snapshot.EdgeJudgedPrecision === undefined || snapshot.EdgeJudgedPrecision === expectedEdgePrecision, `Judge snapshot EdgeJudgedPrecision (${String(snapshot.EdgeJudgedPrecision)}) does not match recomputed (${String(expectedEdgePrecision)})`);
    assertSnapshot(snapshot.PromptRunIDs.length > 0, 'Judge snapshot must reference at least one real MJ: AI Prompt Runs ID');
    assertSnapshot(snapshot.JudgeCostUnknown || snapshot.TotalJudgeCostUSD > 0, `Judge snapshot TotalJudgeCostUSD must be positive when cost is known (got ${snapshot.TotalJudgeCostUSD})`);
}
