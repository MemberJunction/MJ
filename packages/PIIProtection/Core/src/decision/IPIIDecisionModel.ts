/**
 * Stage-2 pluggable decision model contracts (`IPIIDecisionModel`).
 *
 * Supports both Skyfall-style single-token logprob candidate verification
 * and batched semantic/clinical NER span extraction.
 */

import type { PIIEntityType, PIISpan, PIIVendorTrustTier } from '../types.js';

/** Ambiguous Stage-1 candidate submitted to a Stage-2 decision model for verification. */
export interface PIICandidateForVerification {
    CandidateIndex: number;
    EntityType: PIIEntityType;
    Stage1Score: number;
    /** Sanitized ±80 char window with target marked via unambiguous sentinel `[[TARGET]]...[[/TARGET]]`. */
    SanitizedSnippet: string;
    FieldHint?: string;
}

/** Verdict returned by a Stage-2 decision model for one verification candidate. */
export interface PIICandidateVerdict {
    CandidateIndex: number;
    IsPII: boolean;
    /** Calibrated probability `P(yes)` in `[0, 1]`. */
    Confidence: number;
    /** Optional raw log-odds `log P(yes) - log P(no)` when logprob scoring was used. */
    LogOdds?: number;
    Reason?: string;
}

/** Batched request for unstructured/semantic span extraction. */
export interface PIIBatchExtractRequest {
    Texts: readonly string[];
    EntityTypes: readonly PIIEntityType[];
    Language?: string;
    AllowList?: readonly string[];
    ContextWords?: readonly string[];
    ScoreThreshold: number;
    /**
     * Optional per-call timeout budget in milliseconds forwarded by `PIIProtectionEngine` so
     * multi-call chunked models still enforce a bounded timeout on each individual LLM request.
     */
    PerCallTimeoutMs?: number;
}

/** Pluggable Stage-2 decision model interface (local LLM, cloud Flash-Lite/Haiku, GLiNER, Presidio, etc.). */
export interface IPIIDecisionModel {
    readonly Name: string;
    readonly SupportsCandidateVerification: boolean;
    readonly SupportsSpanExtraction: boolean;
    /** Data-residency trust tier enforced by policy resolvers. */
    readonly TrustTier: PIIVendorTrustTier;

    VerifyCandidates?(
        candidates: readonly PIICandidateForVerification[],
        signal?: AbortSignal
    ): Promise<PIICandidateVerdict[]>;

    ExtractSpans?(
        request: PIIBatchExtractRequest,
        signal?: AbortSignal
    ): Promise<PIISpan[][]>;

    /**
     * Optional hook allowing multi-call models (such as chunked document extractors or batched
     * verifiers) to scale the outer batch timeout ceiling from `perCallTimeoutMs` based on the
     * workload while enforcing `perCallTimeoutMs` on each individual model call.
     */
    EstimateBatchTimeoutMs?(
        perCallTimeoutMs: number,
        verifyCandidateCount: number,
        extractTexts: readonly string[]
    ): number;

    HealthCheck?(signal?: AbortSignal): Promise<boolean>;
}
