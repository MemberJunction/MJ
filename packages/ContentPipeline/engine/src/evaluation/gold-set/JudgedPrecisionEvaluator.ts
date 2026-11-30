/**
 * @fileoverview Cross-Vendor Judged Precision Evaluator for Canon Extraction (D49).
 *
 * Uses a judge model from a vendor strictly different from the extraction model family
 * (`AssertDistinctExtractionJudgeVendor`) via MJ's managed `Graph Extraction Judge` prompt
 * (`AIPromptRunner` + `Canon Extraction Judge` configuration) to grade whether extracted
 * concepts and edges are genuinely substantiated by the raw document text.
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
    CANON_JUDGE_AI_CONFIGURATION_NAME,
    type ExtractionModelTier,
    type JudgedItemVerdict,
    type JudgedPrecisionSnapshot,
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
}

/** Abstraction over the D49 cross-vendor judge invocation for testability and real AIPromptRunner wiring. */
export interface IExtractionJudgeRunner {
    readonly ConfigurationName: string;
    readonly ConfigurationID: string;
    readonly PromptName: string;
    readonly JudgeModelName: string;
    readonly JudgeVendorName: string;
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
    /** Optional max concepts per document to judge (omitted = judge every concept in selected documents). */
    readonly MaxConceptsPerDocument?: number;
    /** Optional max edges per document to judge (omitted = judge every edge in selected documents). */
    readonly MaxEdgesPerDocument?: number;
    /** Optional custom judge runner for deterministic unit testing of aggregation and vendor checks. */
    readonly JudgeRunner?: IExtractionJudgeRunner;
}

/** Error raised when the judge vendor overlaps with any extraction model vendor (D49). */
export class DistinctJudgeVendorError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'DistinctJudgeVendorError';
    }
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

const GOOGLE_VENDOR_ALIASES = new Set(['google', 'vertex ai', 'vertexai', 'gemini']);
const COST_ROUNDING_SCALE = 1_000_000;

function canonicalizeVendorFamily(vendorName: string): string {
    const normalized = vendorName.trim().toLowerCase();
    if (GOOGLE_VENDOR_ALIASES.has(normalized)) {
        return 'google-gemini';
    }
    return normalized;
}

/**
 * Enforces D49 cross-vendor judging: every declared extractor vendor family must differ strictly from
 * the judge vendor family (so e.g. Vertex AI / Google Gemini models cannot judge Gemini extraction).
 */
export function AssertDistinctExtractionJudgeVendor(
    extractorVendorNames: readonly string[],
    judgeVendorName: string,
): void {
    const trimmedJudge = judgeVendorName.trim();
    if (!trimmedJudge) {
        throw new DistinctJudgeVendorError('Judge vendor name must be non-empty for D49 evaluation.');
    }
    if (extractorVendorNames.length === 0) {
        throw new DistinctJudgeVendorError(
            'At least one extractor vendor name is required for D49 vendor separation verification.',
        );
    }
    const judgeFamily = canonicalizeVendorFamily(trimmedJudge);
    for (const vendor of extractorVendorNames) {
        const trimmedExtractor = vendor.trim();
        if (!trimmedExtractor) {
            throw new DistinctJudgeVendorError('Extractor vendor names must be non-empty for D49 evaluation.');
        }
        if (canonicalizeVendorFamily(trimmedExtractor) === judgeFamily) {
            throw new DistinctJudgeVendorError(
                `D49 violation: judge vendor '${trimmedJudge}' shares vendor family '${judgeFamily}' with extractor vendor '${trimmedExtractor}'.`,
            );
        }
    }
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

/**
 * Creates a live MJ `AIPromptRunner`-backed judge using the metadata-configured D49 judge configuration.
 */
export async function CreateManagedExtractionJudgeRunner(
    configurationName: string = CANON_JUDGE_AI_CONFIGURATION_NAME,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
): Promise<IExtractionJudgeRunner> {
    const resolved = await ResolveExtractionJudgeConfig(configurationName, contextUser, provider);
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

            const rawOutput: ExtractionRawValue = runResult.result ?? runResult.rawResult ?? null;
            const verdict = ParseJudgeVerdictPayload(rawOutput);
            return {
                Verdict: verdict,
                PromptRunID: promptRunID,
                CostUSD: costUSD,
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

/**
 * Evaluates judged precision over extracted concepts and semantic edges using a distinct-vendor LLM judge.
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
        ));

    AssertDistinctExtractionJudgeVendor(options.ExtractorVendorNames, judgeRunner.JudgeVendorName);

    const candidateByDocID = new Map<string, CandidateDocumentExtraction>(
        candidates.map((doc) => [doc.DocumentID, doc]),
    );
    const verdicts: JudgedItemVerdict[] = [];
    const seenPromptRunIDs = new Set<string>();
    let totalCostUSD = 0;
    let costUnknown = false;

    for (const doc of corpus.Documents) {
        const candidate = candidateByDocID.get(doc.DocumentID);
        if (!candidate) {
            continue;
        }
        const docText = loadCorpusDocumentText(doc, options.RepoRoot);
        const conceptsToJudge =
            options.MaxConceptsPerDocument !== undefined
                ? candidate.Concepts.slice(0, options.MaxConceptsPerDocument)
                : candidate.Concepts;
        const semanticEdges = candidate.Edges.filter(
            (e) => e.EdgeTypeName !== 'SourcedFrom' && e.EdgeTypeName !== 'Mentions',
        );
        const edgesToJudge =
            options.MaxEdgesPerDocument !== undefined
                ? semanticEdges.slice(0, options.MaxEdgesPerDocument)
                : semanticEdges;

        for (const concept of conceptsToJudge) {
            const detailsJson = formatConceptDetailsJson(concept);
            const result = await judgeRunner.JudgeItem({
                DocumentID: doc.DocumentID,
                DocumentTitle: doc.Title,
                DocumentText: docText,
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
            verdicts.push({
                DocumentID: doc.DocumentID,
                ItemKind: 'concept',
                Label: concept.Name,
                DetailsSummary: `${concept.Name} (${concept.ConceptType})`,
                Supported: result.Verdict.Supported,
                Confidence: result.Verdict.Confidence,
                Rationale: result.Verdict.Rationale,
                EvidenceQuote: result.Verdict.EvidenceQuote,
                PromptRunID: result.PromptRunID,
                CostUSD: result.CostUSD,
            });
        }

        for (const edge of edgesToJudge) {
            const detailsJson = formatEdgeDetailsJson(edge);
            const result = await judgeRunner.JudgeItem({
                DocumentID: doc.DocumentID,
                DocumentTitle: doc.Title,
                DocumentText: docText,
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
            const label = `${edge.SourceName} --[${edge.EdgeTypeName}]--> ${edge.TargetName}`;
            verdicts.push({
                DocumentID: doc.DocumentID,
                ItemKind: 'edge',
                Label: label,
                DetailsSummary: label,
                Supported: result.Verdict.Supported,
                Confidence: result.Verdict.Confidence,
                Rationale: result.Verdict.Rationale,
                EvidenceQuote: result.Verdict.EvidenceQuote,
                PromptRunID: result.PromptRunID,
                CostUSD: result.CostUSD,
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
        TotalEvaluatedCount: totalEvaluated,
        SupportedCount: supportedCount,
        UnsupportedCount: totalEvaluated - supportedCount,
        JudgedPrecision: RoundEvaluationMetric(supportedCount / totalEvaluated),
        ConceptEvaluatedCount: conceptVerdicts.length,
        ConceptSupportedCount: conceptVerdicts.filter((v) => v.Supported).length,
        EdgeEvaluatedCount: edgeVerdicts.length,
        EdgeSupportedCount: edgeVerdicts.filter((v) => v.Supported).length,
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
    const extractorVendors = snapshot.ExtractorVendorName.split(',').map((v) => v.trim()).filter(Boolean);
    AssertDistinctExtractionJudgeVendor(extractorVendors, snapshot.JudgeVendorName);

    if (snapshot.TotalEvaluatedCount <= 0 || snapshot.Verdicts.length !== snapshot.TotalEvaluatedCount) {
        throw new Error(
            `Judge snapshot Verdicts length (${snapshot.Verdicts.length}) must be positive and equal TotalEvaluatedCount (${snapshot.TotalEvaluatedCount})`,
        );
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
    if (snapshot.PromptRunIDs.length === 0) {
        throw new Error('Judge snapshot must reference at least one real MJ: AI Prompt Runs ID');
    }
    if (!snapshot.JudgeCostUnknown && snapshot.TotalJudgeCostUSD <= 0) {
        throw new Error(`Judge snapshot TotalJudgeCostUSD must be positive when cost is known (got ${snapshot.TotalJudgeCostUSD})`);
    }
}
