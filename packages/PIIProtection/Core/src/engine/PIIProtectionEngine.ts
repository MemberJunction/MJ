/**
 * `PIIProtectionEngine` — Main orchestrator composing:
 * - Offset-preserving normalizer & pre-scan immunity mask
 * - Stage-1 linear-time recognizers & windowed context booster
 * - Selective Stage-2 decision model escalation with asymmetric no-veto floor,
 *   bounded timeout, AbortSignal forwarding, circuit breaker, and FailClosed/FallbackToStage1
 * - Deterministic span conflict resolver
 * - Extensible `PIIRedactionOperatorRegistry`, `PIIVault`, `PIIStreamingRehydrator`
 * - Cycle-safe batched `ScrubStructuredPayload`
 */

import type {
    IPIIDecisionModel,
    PIICandidateForVerification,
    PIICandidateVerdict,
} from '../decision/IPIIDecisionModel.js';
import { BuildVerificationSnippet } from '../decision/LogprobScoring.js';
import {
    FindSyntheticMarkerIntervals,
    ImmunityMask,
} from '../normalizer/ImmunityMask.js';
import { type NormalizedTextMapping, NormalizeWithOffsetMap } from '../normalizer/OffsetMappedNormalizer.js';
import { GetProfileDefinition, IsSemanticEntityType } from '../profiles.js';
import { CreateBuiltInRecognizers } from '../recognizers/BuiltInRecognizers.js';
import {
    ApplyContextBoost,
    ComputeAsciiLetterMask,
    DEFAULT_CONTEXT_LOOKAHEAD_CHARS,
    DEFAULT_CONTEXT_LOOKBEHIND_CHARS,
    DocumentContextIndex,
    HasRequiredLettersForAnyWord,
} from '../recognizers/ContextBooster.js';
import type { IPIIRecognizer, PIIRecognizerContext } from '../recognizers/IPIIRecognizer.js';
import { HasJsonEscapeBefore } from '../recognizers/TokenBoundaries.js';
import { ScrubStructuredPayload } from '../structured/ScrubStructuredPayload.js';
import {
    type PIIDetectOptions,
    type PIIDetectResult,
    type PIIEntityType,
    type PIIOperatorConfig,
    type PIIPolicyProfile,
    type PIIProtectionConfig,
    type PIIRedactOptions,
    type PIIRedactResult,
    type PIIRehydrateOptions,
    type PIIRehydrateResult,
    type PIISpan,
    type PIIStage2FailureMode,
    type PIIStage2Mode,
    PIIStage2FailedClosedError,
    type PIIStreamingRehydratorOptions,
    type StructuredScrubOptions,
    type StructuredScrubResult,
} from '../types.js';
import {
    type IPIIRedactionOperator,
    PIIRedactionOperatorRegistry,
} from '../vault/PIIRedactionOperatorRegistry.js';
import { PIIStreamingRehydrator } from '../vault/PIIStreamingRehydrator.js';
import { PIIVault } from '../vault/PIIVault.js';
import { GetEffectiveThreshold, ResolveSpanConflicts } from './SpanConflictResolver.js';

/** Default lower bound for sending medium-confidence Stage-1 candidates to Stage-2 verification. */
export const DEFAULT_AMBIGUOUS_MIN_SCORE = 0.35; // Escalates uncertain matches without sending low-noise gibberish

/** Default asymmetric safety floor above which Stage 2 can NEVER veto a Stage-1 hit. */
export const DEFAULT_HIGH_CONFIDENCE_FLOOR = 0.85; // Blocks prompt-injected vetoes of checksummed SSN/CC/IBAN/secrets

/** Default interactive Stage-2 timeout ceiling in milliseconds. */
export const DEFAULT_STAGE2_TIMEOUT_MS = 1_500; // Keeps interactive redaction responsive when external/local model stalls

/** Default consecutive Stage-2 failures before opening the circuit breaker. */
export const DEFAULT_STAGE2_CIRCUIT_BREAKER_THRESHOLD = 3; // Trips quickly on sustained Stage-2 outage while tolerating transient blips

/** Default Stage-2 circuit-breaker cooldown window in milliseconds. */
export const DEFAULT_STAGE2_CIRCUIT_BREAKER_COOLDOWN_MS = 30_000; // 30s cooldown before probing Stage-2 recovery

const DOCUMENT_CONTEXT_INDEX_MIN_CANDIDATES = 16; // Threshold above which a single-pass context index beats repeated per-span window scans
const PRECHECK_DOC_INDEX_MIN_LENGTH = 256; // Minimum text length where a whole-document positive-context index beats scanning candidate regex/digit runs
const EMPTY_WORD_LIST: readonly string[] = [];

interface ResolvedDetectPolicy {
    EntityTypes: readonly PIIEntityType[];
    Stage2ExtractEntityTypes: readonly PIIEntityType[];
    EnabledSet: ReadonlySet<PIIEntityType>;
    ScoreThreshold: number;
    EntityScoreThresholds?: Readonly<Partial<Record<PIIEntityType, number>>>;
    Stage2Mode: PIIStage2Mode;
    Stage2FailureMode: PIIStage2FailureMode;
    Stage2TimeoutMs: number;
    AllowList: readonly string[];
    ContextWords: readonly string[];
    IncludeRawValue: boolean;
    IncludeTrace: boolean;
    IgnoreLoopbackAndPrivateIPs: boolean;
    Language?: string;
    FieldHint?: string;
    Signal?: AbortSignal;
}

interface Stage1DocState {
    OriginalText: string;
    Mapping: NormalizedTextMapping;
    Immunity: ImmunityMask;
    Policy: ResolvedDetectPolicy;
    Candidates: PIISpan[];
}

interface VerificationTicket {
    DocIndex: number;
    SpanIndex: number;
    Request: PIICandidateForVerification;
}

interface ExtractPolicyGroup {
    DocIndices: number[];
    EntityTypes: readonly PIIEntityType[];
    Language?: string;
    AllowList: readonly string[];
    ContextWords: readonly string[];
    ScoreThreshold: number;
}

/**
 * Pure standalone TypeScript PII Detection, Redaction, Pseudonymization, and Re-hydration Engine.
 */
export class PIIProtectionEngine {
    private readonly defaultProfile: PIIPolicyProfile;
    private readonly recognizers: IPIIRecognizer[];
    private readonly customRecognizerEntityTypes = new Set<PIIEntityType>();
    private readonly stage2Model?: IPIIDecisionModel;
    private readonly operatorRegistry: PIIRedactionOperatorRegistry;
    private readonly defaultAllowList: readonly string[];
    private readonly ambiguousMinScore: number;
    private readonly highConfidenceFloor: number;
    private readonly defaultStage2TimeoutMs: number;
    private readonly circuitBreakerThreshold: number;
    private readonly circuitBreakerCooldownMs: number;
    private readonly contextLookbehindChars: number;
    private readonly contextLookaheadChars: number;
    private readonly defaultIgnoreLoopbackAndPrivateIPs?: boolean;

    private consecutiveStage2Failures = 0;
    private circuitOpenUntilMs = 0;

    constructor(config: PIIProtectionConfig = {}) {
        this.defaultProfile = config.DefaultProfile ?? 'StructuredPII';
        const baseRecognizers = config.Recognizers ? [...config.Recognizers] : CreateBuiltInRecognizers();
        this.recognizers = config.AdditionalRecognizers
            ? [...baseRecognizers, ...config.AdditionalRecognizers]
            : baseRecognizers;
        if (config.Recognizers) {
            for (const rec of config.Recognizers) {
                this.customRecognizerEntityTypes.add(rec.EntityType);
            }
        }
        if (config.AdditionalRecognizers) {
            for (const rec of config.AdditionalRecognizers) {
                this.customRecognizerEntityTypes.add(rec.EntityType);
            }
        }
        this.stage2Model = config.Stage2Model;
        this.operatorRegistry = config.OperatorRegistry
            ? config.OperatorRegistry
            : PIIRedactionOperatorRegistry.CreateDefault();
        if (config.AdditionalOperators) {
            for (const op of config.AdditionalOperators) {
                this.operatorRegistry.Register(op);
            }
        }
        this.defaultAllowList = config.AllowList ?? [];
        this.ambiguousMinScore = config.AmbiguousMinScore ?? DEFAULT_AMBIGUOUS_MIN_SCORE;
        this.highConfidenceFloor = config.HighConfidenceFloor ?? DEFAULT_HIGH_CONFIDENCE_FLOOR;
        this.defaultStage2TimeoutMs = config.Stage2TimeoutMs ?? DEFAULT_STAGE2_TIMEOUT_MS;
        this.circuitBreakerThreshold =
            config.Stage2CircuitBreakerThreshold ?? DEFAULT_STAGE2_CIRCUIT_BREAKER_THRESHOLD;
        this.circuitBreakerCooldownMs =
            config.Stage2CircuitBreakerCooldownMs ?? DEFAULT_STAGE2_CIRCUIT_BREAKER_COOLDOWN_MS;
        this.contextLookbehindChars = config.ContextLookbehindChars ?? DEFAULT_CONTEXT_LOOKBEHIND_CHARS;
        this.contextLookaheadChars = config.ContextLookaheadChars ?? DEFAULT_CONTEXT_LOOKAHEAD_CHARS;
        this.defaultIgnoreLoopbackAndPrivateIPs = config.IgnoreLoopbackAndPrivateIPs;
    }

    /** Registers (or overrides) a custom redaction/anonymization operator plugin on this engine. */
    public RegisterOperator(operator: IPIIRedactionOperator): void {
        this.operatorRegistry.Register(operator);
    }

    /** Profile used when a call leaves Profile unspecified. */
    public get DefaultProfile(): PIIPolicyProfile {
        return this.defaultProfile;
    }

    /** True only when the configured model can actually extract semantic spans. */
    public get SupportsStage2SpanExtraction(): boolean {
        return this.stage2Model?.SupportsSpanExtraction === true && typeof this.stage2Model.ExtractSpans === 'function';
    }

    /** Returns the active `PIIRedactionOperatorRegistry` used by this engine. */
    public GetOperatorRegistry(): PIIRedactionOperatorRegistry {
        return this.operatorRegistry;
    }

    /**
     * Registers an additional Stage-1 deterministic recognizer on this engine.
     * Its `EntityType` is automatically included whenever a call does not pass explicit `EntityTypes`,
     * without marking that deterministic type as requiring Stage-2 semantic extraction.
     */
    public RegisterRecognizer(recognizer: IPIIRecognizer): void {
        this.recognizers.push(recognizer);
        this.customRecognizerEntityTypes.add(recognizer.EntityType);
    }

    /** Returns all Stage-1 recognizers currently registered on this engine. */
    public GetRecognizers(): readonly IPIIRecognizer[] {
        return this.recognizers;
    }

    /** Resets the Stage-2 circuit breaker state (useful for deterministic recovery/testing). */
    public ResetStage2CircuitBreaker(): void {
        this.consecutiveStage2Failures = 0;
        this.circuitOpenUntilMs = 0;
    }

    /**
     * Synchronous **Stage-1 only** deterministic detection (`< 2 ms`, zero async overhead).
     * Never invokes a Stage-2 decision model (even for semantic/PHI profiles or `FailClosed` mode).
     * Ideal for `.mjdiag` ring buffers and hot synchronous paths; use async {@link Detect} for Stage-2
     * semantic/PHI detection and fail-closed enforcement.
     */
    public DetectSync(text: string, options?: PIIDetectOptions): PIIDetectResult {
        const policy = this.resolvePolicy(options);
        const doc = this.runStage1OnText(text, policy, false);
        return this.finalizeDetectResult(doc, false, false);
    }

    /**
     * Synchronous **Stage-1 only** deterministic redaction (`< 2 ms`, zero async overhead).
     * Never invokes a Stage-2 decision model; use async {@link Redact} when semantic/PHI detection
     * or `FailClosed` Stage-2 enforcement is required.
     */
    public RedactSync(text: string, options?: PIIRedactOptions): PIIRedactResult {
        const detectResult = this.DetectSync(text, options);
        return this.applyRedaction(text, detectResult, options);
    }

    /**
     * Asynchronous hybrid Stage-1 + selective Stage-2 detection.
     */
    public async Detect(text: string, options?: PIIDetectOptions): Promise<PIIDetectResult> {
        const results = await this.DetectBatch([text], options);
        return results[0];
    }

    /**
     * Batched hybrid Stage-1 + selective Stage-2 detection across multiple texts in a single Stage-2 round-trip.
     * For blocking decisions, `coverageOnly` avoids reclassifying fully protected values in AmbiguousOnly mode.
     * Mandatory semantic extraction and verification of uncovered candidates still run.
     */
    public async DetectBatch(
        texts: readonly string[],
        options?: PIIDetectOptions | readonly PIIDetectOptions[],
        coverageOnly = false
    ): Promise<PIIDetectResult[]> {
        if (texts.length === 0) {
            return [];
        }
        const docs: Stage1DocState[] = texts.map((text, idx) => {
            const perItemOptions = Array.isArray(options) ? options[idx] : (options as PIIDetectOptions | undefined);
            const policy = this.resolvePolicy(perItemOptions);
            return this.runStage1OnText(text, policy, policy.Stage2Mode !== 'Off');
        });

        const verificationTickets = this.collectVerificationTickets(docs, coverageOnly);
        const { RequiredDocIndices, ExtractDocIndices } = this.collectExtractDocPlan(docs);
        const verifyRequired = verificationTickets.length > 0;
        const extractRequired = RequiredDocIndices.length > 0;
        const shouldRunExtract = ExtractDocIndices.length > 0;

        if (!verifyRequired && !shouldRunExtract) {
            return docs.map((doc) => this.finalizeDetectResult(doc, false, false));
        }

        const activeDocIndices = this.collectActiveDocIndices(verificationTickets, ExtractDocIndices);
        const failureMode = this.resolveBatchFailureMode(docs, activeDocIndices);
        const effectiveTimeoutMs = this.resolveBatchTimeoutMs(docs, activeDocIndices);
        const activeSignals = this.collectActiveSignals(docs, activeDocIndices);

        const missingCapabilityReason = this.checkStage2Capabilities(verifyRequired, extractRequired);
        if (missingCapabilityReason !== null) {
            return this.handleStage2Failure(docs, activeDocIndices, failureMode, missingCapabilityReason);
        }

        if (this.isCircuitOpen()) {
            return this.handleStage2Failure(
                docs,
                activeDocIndices,
                failureMode,
                'Stage-2 circuit breaker is open after consecutive failures'
            );
        }

        try {
            await this.executeStage2Batch(
                docs,
                verificationTickets,
                ExtractDocIndices,
                verifyRequired,
                shouldRunExtract,
                effectiveTimeoutMs,
                activeSignals
            );
            this.consecutiveStage2Failures = 0;
            this.circuitOpenUntilMs = 0;
            return docs.map((doc, idx) => this.finalizeDetectResult(doc, activeDocIndices.has(idx), false));
        } catch (err) {
            const callerAborted = activeSignals.some((signal) => signal.aborted);
            if (!callerAborted) {
                this.recordStage2Failure();
            }
            const reason = err instanceof Error ? err.message : String(err);
            return this.handleStage2Failure(docs, activeDocIndices, failureMode, reason, err);
        }
    }

    /**
     * Asynchronous hybrid Stage-1 + selective Stage-2 redaction.
     */
    public async Redact(text: string, options?: PIIRedactOptions): Promise<PIIRedactResult> {
        const detectResult = await this.Detect(text, options);
        return this.applyRedaction(text, detectResult, options);
    }

    /**
     * Batched hybrid redaction across multiple texts sharing a single vault (when reversible) and single Stage-2 round-trip.
     */
    public async RedactBatch(
        texts: readonly string[],
        options?: PIIRedactOptions
    ): Promise<PIIRedactResult[]> {
        if (texts.length === 0) {
            return [];
        }
        const detectResults = await this.DetectBatch(texts, options);
        const defaultConfig: PIIOperatorConfig = {
            Type: options?.Mode ?? 'redact',
            ...options?.OperatorConfig,
        };
        const defaultOperator = this.operatorRegistry.Resolve(defaultConfig.Type);
        const anyNeedsVault =
            defaultOperator.IsReversible ||
            detectResults.some((res) =>
                res.Spans.some((span) => {
                    const cfg = options?.EntityOperators?.[span.EntityType] ?? defaultConfig;
                    return this.operatorRegistry.Resolve(cfg.Type).IsReversible;
                })
            );

        let sharedVault = options?.Vault;
        if (anyNeedsVault && !sharedVault) {
            sharedVault = new PIIVault({
                OwnerUserID: options?.VaultOwnerUserID,
                ConversationID: options?.VaultConversationID,
                TTLMs: options?.VaultTTLMs,
            });
        }
        if (sharedVault) {
            for (const text of texts) {
                sharedVault.ReserveTokens(text);
            }
        }

        const results: PIIRedactResult[] = [];
        for (let i = 0; i < texts.length; i++) {
            const redacted = this.applyRedaction(
                texts[i],
                detectResults[i],
                {
                    ...options,
                    Vault: sharedVault,
                },
                true
            );
            if (!sharedVault && redacted.Vault) {
                sharedVault = redacted.Vault;
            }
            results.push(redacted);
        }
        return results;
    }

    /**
     * Restores `[[PII:TYPE_N]]` placeholders using the supplied `PIIVault`.
     */
    public Rehydrate(text: string, vault: PIIVault, options?: PIIRehydrateOptions): PIIRehydrateResult {
        return vault.Rehydrate(text, options);
    }

    /**
     * Creates a bounded-holdback `PIIStreamingRehydrator` for SSE / chunked output streams.
     */
    public CreateStreamingRehydrator(
        vault: PIIVault,
        options?: PIIStreamingRehydratorOptions
    ): PIIStreamingRehydrator {
        return new PIIStreamingRehydrator(vault, options);
    }

    /**
     * Recursively scrubs PII from an arbitrary structured JSON/object payload using a single batched detection pass.
     */
    public async ScrubStructured<T>(
        data: T,
        options?: StructuredScrubOptions
    ): Promise<StructuredScrubResult<T>> {
        return ScrubStructuredPayload(
            data,
            (texts, perItemOptions) => this.DetectBatch(texts, perItemOptions),
            this.operatorRegistry,
            { ...options, Profile: options?.Profile ?? this.defaultProfile }
        );
    }

    private resolvePolicy(options?: PIIDetectOptions): ResolvedDetectPolicy {
        const profileDef = GetProfileDefinition(options?.Profile ?? this.defaultProfile);
        let entityTypes: readonly PIIEntityType[];
        let stage2ExtractEntityTypes: readonly PIIEntityType[];

        if (options?.EntityTypes) {
            entityTypes = options.EntityTypes;
            stage2ExtractEntityTypes = options.EntityTypes;
        } else if (this.customRecognizerEntityTypes.size > 0) {
            const merged = new Set<PIIEntityType>(profileDef.EntityTypes);
            for (const customType of this.customRecognizerEntityTypes) {
                merged.add(customType);
            }
            entityTypes = Array.from(merged);
            stage2ExtractEntityTypes = profileDef.EntityTypes;
        } else {
            entityTypes = profileDef.EntityTypes;
            stage2ExtractEntityTypes = profileDef.EntityTypes;
        }

        const mergedAllowList =
            options?.AllowList && options.AllowList.length > 0
                ? [...this.defaultAllowList, ...options.AllowList]
                : this.defaultAllowList;

        return {
            EntityTypes: entityTypes,
            Stage2ExtractEntityTypes: stage2ExtractEntityTypes,
            EnabledSet: new Set<PIIEntityType>(entityTypes),
            ScoreThreshold: options?.ScoreThreshold ?? profileDef.DefaultScoreThreshold,
            EntityScoreThresholds: options?.EntityScoreThresholds ?? profileDef.EntityScoreThresholds,
            Stage2Mode: options?.EnableStage2 ?? profileDef.DefaultStage2Mode,
            Stage2FailureMode: options?.Stage2FailureMode ?? profileDef.DefaultStage2FailureMode,
            Stage2TimeoutMs: options?.Stage2TimeoutMs ?? this.defaultStage2TimeoutMs,
            AllowList: mergedAllowList,
            ContextWords: options?.ContextWords ?? [],
            IncludeRawValue: options?.IncludeRawValue ?? false,
            IncludeTrace: options?.IncludeTrace ?? true,
            IgnoreLoopbackAndPrivateIPs:
                options?.IgnoreLoopbackAndPrivateIPs ??
                this.defaultIgnoreLoopbackAndPrivateIPs ??
                profileDef.IgnoreLoopbackAndPrivateIPs,
            Language: options?.Language,
            FieldHint: options?.FieldHint,
            Signal: options?.Signal,
        };
    }

    private hasStage1RecognizerFor(entityType: PIIEntityType): boolean {
        return this.recognizers.some((r) => r.EntityType === entityType);
    }

    private runStage1OnText(text: string, policy: ResolvedDetectPolicy, allowStage2: boolean): Stage1DocState {
        const mapping = NormalizeWithOffsetMap(text);
        const immunity = new ImmunityMask(mapping.NormalizedText, policy.AllowList);
        const candidates: PIISpan[] = [];

        if (mapping.NormalizedText.length > 0) {
            const markerIntervals = FindSyntheticMarkerIntervals(mapping.NormalizedText);
            const contextOptions = {
                LookbehindChars: this.contextLookbehindChars,
                LookaheadChars: this.contextLookaheadChars,
                CallerContextWords: policy.ContextWords,
                ExcludedIntervals: markerIntervals,
            };
            const thresholdOptions = {
                ScoreThreshold: policy.ScoreThreshold,
                EntityScoreThresholds: policy.EntityScoreThresholds,
            };
            let cachedDocLetterMask: number | null = null;
            const getDocLetterMask = (): number => {
                if (cachedDocLetterMask === null) {
                    let mask = recognizerCtx.DigitRunIndex
                        ? recognizerCtx.DigitRunIndex.AsciiLetterMask
                        : ComputeAsciiLetterMask(mapping.NormalizedText);
                    for (let cIdx = 0; cIdx < policy.ContextWords.length; cIdx++) {
                        mask |= ComputeAsciiLetterMask(policy.ContextWords[cIdx]);
                    }
                    cachedDocLetterMask = mask;
                }
                return cachedDocLetterMask;
            };
            const positivePresenceCache = new Map<readonly string[], boolean>();
            const recognizerCtx: PIIRecognizerContext = {
                IgnoreLoopbackAndPrivateIPs: policy.IgnoreLoopbackAndPrivateIPs,
                EnabledEntityTypes: policy.EnabledSet,
                NormalizedMapping: mapping,
                HasBackslash: mapping.NormalizedText.includes('\\'),
                CanMatchPositiveContext: (positiveWords: readonly string[]): boolean => {
                    const cached = positivePresenceCache.get(positiveWords);
                    if (cached !== undefined) {
                        return cached;
                    }
                    let possible = HasRequiredLettersForAnyWord(getDocLetterMask(), positiveWords);
                    if (
                        possible &&
                        mapping.IsIdentity &&
                        markerIntervals.length === 0 &&
                        mapping.NormalizedText.length >= PRECHECK_DOC_INDEX_MIN_LENGTH
                    ) {
                        const posIndex = new DocumentContextIndex(
                            mapping.NormalizedText,
                            positiveWords,
                            EMPTY_WORD_LIST,
                            contextOptions
                        );
                        possible = posIndex.HasAnySignal;
                    }
                    positivePresenceCache.set(positiveWords, possible);
                    return possible;
                },
            };

            for (const recognizer of this.recognizers) {
                if (!policy.EnabledSet.has(recognizer.EntityType)) {
                    continue;
                }
                const acceptThreshold = GetEffectiveThreshold(recognizer.EntityType, thresholdOptions);
                const minSurvivingScore = allowStage2
                    ? Math.min(acceptThreshold, this.ambiguousMinScore)
                    : acceptThreshold;
                recognizerCtx.MinSurvivingScore = minSurvivingScore;
                const rawCandidates = recognizer.Detect(mapping.NormalizedText, recognizerCtx);
                if (rawCandidates.length === 0) {
                    continue;
                }
                const allowDocIndex =
                    rawCandidates.length >= DOCUMENT_CONTEXT_INDEX_MIN_CANDIDATES &&
                    markerIntervals.length === 0;
                const letterMaskForBatch =
                    rawCandidates.length >= DOCUMENT_CONTEXT_INDEX_MIN_CANDIDATES ? getDocLetterMask() : null;
                let docIndexCache: Map<readonly string[], Map<readonly string[], DocumentContextIndex>> | null = null;
                let lastPosWords: readonly string[] | null = null;
                let lastNegWords: readonly string[] | null = null;
                let lastDocIndex: DocumentContextIndex | null = null;

                for (const raw of rawCandidates) {
                    if (!raw.SupersedesImmunity && immunity.IsImmune(raw.Start, raw.End)) {
                        continue;
                    }
                    const posWords = raw.PositiveContextWords ?? recognizer.PositiveContextWords;
                    const negWords = raw.NegativeContextWords ?? recognizer.NegativeContextWords;
                    const boostDelta = raw.ContextBoostDelta ?? recognizer.ContextBoostDelta;
                    const negPenalty = raw.NegativeContextPenalty ?? recognizer.NegativeContextPenalty;
                    const noContextLettersPossible =
                        letterMaskForBatch !== null &&
                        (boostDelta <= 0 || !HasRequiredLettersForAnyWord(letterMaskForBatch, posWords)) &&
                        (negPenalty <= 0 || !HasRequiredLettersForAnyWord(letterMaskForBatch, negWords));
                    let docContextIndex: DocumentContextIndex | null = null;
                    if (
                        !noContextLettersPossible &&
                        allowDocIndex &&
                        !this.splitsAsciiAlnumToken(mapping.NormalizedText, raw.Start, raw.End)
                    ) {
                        if (posWords === lastPosWords && negWords === lastNegWords) {
                            docContextIndex = lastDocIndex;
                        } else {
                            docIndexCache ??= new Map();
                            docContextIndex = this.getOrCreateDocumentContextIndex(
                                docIndexCache,
                                mapping.NormalizedText,
                                posWords,
                                negWords,
                                contextOptions
                            );
                            lastPosWords = posWords;
                            lastNegWords = negWords;
                            lastDocIndex = docContextIndex;
                        }
                    }
                    let finalScore: number;
                    let contextBoostDelta: number;
                    let matchedPositiveWords: string[];
                    if (noContextLettersPossible || (docContextIndex !== null && !docContextIndex.HasAnySignal)) {
                        finalScore = Math.max(0, Math.min(1, Math.round(raw.BaseScore * 10_000) / 10_000));
                        contextBoostDelta = 0;
                        matchedPositiveWords = [];
                    } else {
                        const boost = docContextIndex !== null
                            ? docContextIndex.Evaluate(raw.Start, raw.End, raw.BaseScore, boostDelta, negPenalty)
                            : ApplyContextBoost(
                                  mapping.NormalizedText,
                                  raw.Start,
                                  raw.End,
                                  raw.BaseScore,
                                  posWords,
                                  negWords,
                                  boostDelta,
                                  negPenalty,
                                  contextOptions
                              );
                        finalScore = boost.FinalScore;
                        contextBoostDelta = boost.ContextBoost;
                        matchedPositiveWords = boost.MatchedPositiveWords;
                    }
                    if (finalScore < minSurvivingScore) {
                        continue;
                    }
                    let origStart: number;
                    let origEnd: number;
                    if (mapping.IsIdentity) {
                        origStart = raw.Start;
                        origEnd = raw.End;
                    } else {
                        const origRange = mapping.MapRangeToOriginal(raw.Start, raw.End);
                        origStart = origRange.Start;
                        origEnd = origRange.End;
                    }
                    candidates.push({
                        Start: origStart,
                        End: origEnd,
                        EntityType: raw.EntityType,
                        Score: finalScore,
                        Priority: raw.Priority,
                        Trace: {
                            RecognizerName: raw.RecognizerName,
                            Stage: 1,
                            BaseScore: raw.BaseScore,
                            ContextBoost: contextBoostDelta,
                            MatchedContextWords: matchedPositiveWords,
                            ChecksumValidated: raw.ChecksumValidated,
                            Stage2Verdict: 'Skipped',
                        },
                    });
                }
            }
        }

        return {
            OriginalText: text,
            Mapping: mapping,
            Immunity: immunity,
            Policy: policy,
            Candidates: candidates,
        };
    }

    /** Returns a cached single-pass `DocumentContextIndex` for a `(posWords, negWords)` pair within one scan. */
    private getOrCreateDocumentContextIndex(
        cache: Map<readonly string[], Map<readonly string[], DocumentContextIndex>>,
        normalizedText: string,
        posWords: readonly string[],
        negWords: readonly string[],
        contextOptions: {
            LookbehindChars: number;
            LookaheadChars: number;
            CallerContextWords: readonly string[];
        }
    ): DocumentContextIndex {
        let byNeg = cache.get(posWords);
        if (!byNeg) {
            byNeg = new Map<readonly string[], DocumentContextIndex>();
            cache.set(posWords, byNeg);
        }
        let existing = byNeg.get(negWords);
        if (!existing) {
            existing = new DocumentContextIndex(normalizedText, posWords, negWords, contextOptions);
            byNeg.set(negWords, existing);
        }
        return existing;
    }

    /** Returns true when a span boundary falls inside a contiguous ASCII alphanumeric word. */
    private splitsAsciiAlnumToken(text: string, start: number, end: number): boolean {
        const isAlnum = (code: number): boolean =>
            (code >= 0x30 && code <= 0x39) ||
            (code >= 0x41 && code <= 0x5a) ||
            (code >= 0x61 && code <= 0x7a);
        if (
            start > 0 &&
            start < text.length &&
            !HasJsonEscapeBefore(text, start) &&
            isAlnum(text.charCodeAt(start - 1)) &&
            isAlnum(text.charCodeAt(start))
        ) {
            return true;
        }
        return end > 0 && end < text.length && isAlnum(text.charCodeAt(end - 1)) && isAlnum(text.charCodeAt(end));
    }

    /**
     * Asymmetric safety invariant: Stage 2 can NEVER veto a high-confidence Stage-1 hit,
     * nor a checksum-validated Stage-1 hit whose base score met `highConfidenceFloor`
     * (e.g., Luhn+BIN payment card penalized slightly by an adjacent word like `'order'`).
     */
    private isExemptFromStage2Veto(span: PIISpan): boolean {
        if (span.Score >= this.highConfidenceFloor) {
            return true;
        }
        return Boolean(
            span.Trace?.ChecksumValidated === true &&
            span.Trace.BaseScore >= this.highConfidenceFloor
        );
    }

    /**
     * Returns true when `span` is completely covered by a strictly higher-priority Stage-1 span
     * that is already accepted (`>= threshold`) and exempt from Stage-2 veto, so `span` can never
     * affect `ResolveSpanConflicts` output regardless of any Stage-2 verification verdict.
     */
    private isShadowedByAcceptedExemptSpan(
        span: PIISpan,
        acceptedExemptByStart: readonly PIISpan[],
        maxAcceptedLen: number
    ): boolean {
        if (acceptedExemptByStart.length === 0) {
            return false;
        }
        const minStart = span.Start - maxAcceptedLen;
        let lo = 0;
        let hi = acceptedExemptByStart.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (acceptedExemptByStart[mid].Start < minStart) {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        for (let i = lo; i < acceptedExemptByStart.length; i++) {
            const cov = acceptedExemptByStart[i];
            if (cov.Start > span.Start) {
                break;
            }
            if (cov.End >= span.End && cov.Priority > span.Priority) {
                return true;
            }
        }
        return false;
    }

    private collectVerificationTickets(docs: readonly Stage1DocState[], coverageOnly: boolean): VerificationTicket[] {
        const tickets: VerificationTicket[] = [];
        let candidateIndex = 0;

        for (let docIdx = 0; docIdx < docs.length; docIdx++) {
            const doc = docs[docIdx];
            if (doc.Policy.Stage2Mode === 'Off') {
                continue;
            }
            const thresholdOptions = {
                ScoreThreshold: doc.Policy.ScoreThreshold,
                EntityScoreThresholds: doc.Policy.EntityScoreThresholds,
            };
            const acceptedExempt: PIISpan[] = [];
            let maxAcceptedLen = 0;
            for (const cand of doc.Candidates) {
                const candThreshold = GetEffectiveThreshold(cand.EntityType, thresholdOptions);
                if (this.isExemptFromStage2Veto(cand) && cand.Score >= candThreshold) {
                    acceptedExempt.push(cand);
                    const len = cand.End - cand.Start;
                    if (len > maxAcceptedLen) {
                        maxAcceptedLen = len;
                    }
                }
            }
            if (acceptedExempt.length > 1) {
                acceptedExempt.sort((a, b) => a.Start - b.Start);
            }

            for (let spanIdx = 0; spanIdx < doc.Candidates.length; spanIdx++) {
                const span = doc.Candidates[spanIdx];
                const threshold = GetEffectiveThreshold(span.EntityType, thresholdOptions);
                // Asymmetric safety invariant: exempt Stage-1 hits already at/above threshold can never
                // be vetoed and need no confirmation. Below-threshold exempt spans (e.g., a checksummed
                // payment card penalized below a raised ScoreThreshold) ARE submitted for confirmation,
                // while `applyVerificationVerdicts` ignores any `IsPII: false` downgrade on them.
                if (this.isExemptFromStage2Veto(span) && span.Score >= threshold) {
                    continue;
                }
                if (this.isShadowedByAcceptedExemptSpan(span, acceptedExempt, maxAcceptedLen)) {
                    continue;
                }
                // A confirmed EIN and a possible SSN can cover the exact same digits. For blocking
                // coverage decisions, resolving a second label on an already-covered span cannot
                // change a block or leave uncovered text exposed.
                if (coverageOnly && doc.Policy.Stage2Mode === 'AmbiguousOnly' &&
                    acceptedExempt.some(accepted => accepted.Start <= span.Start && accepted.End >= span.End)) {
                    continue;
                }
                const isAmbiguous = span.Score >= this.ambiguousMinScore && span.Score < threshold;
                const shouldVerify =
                    doc.Policy.Stage2Mode === 'Always' ? span.Score >= this.ambiguousMinScore : isAmbiguous;

                if (shouldVerify) {
                    tickets.push({
                        DocIndex: docIdx,
                        SpanIndex: spanIdx,
                        Request: {
                            CandidateIndex: candidateIndex++,
                            EntityType: span.EntityType,
                            Stage1Score: span.Score,
                            SanitizedSnippet: BuildVerificationSnippet(doc.OriginalText, span.Start, span.End),
                            FieldHint: doc.Policy.FieldHint,
                        },
                    });
                }
            }
        }
        return tickets;
    }

    /**
     * Plans Stage-2 span extraction:
     * - Required ONLY when a document requests an unbacked semantic/PHI type.
     * - Opportunistic under `EnableStage2: 'Always'` with Stage-1-backed types when the configured
     *   model supports span extraction, so verify-only models still run candidate verification cleanly.
     */
    private collectExtractDocPlan(docs: readonly Stage1DocState[]): {
        RequiredDocIndices: number[];
        ExtractDocIndices: number[];
    } {
        const canExtract = this.SupportsStage2SpanExtraction;
        const requiredDocIndices: number[] = [];
        const extractDocIndices: number[] = [];

        for (let i = 0; i < docs.length; i++) {
            const doc = docs[i];
            if (doc.OriginalText.length === 0 || doc.Policy.Stage2Mode === 'Off') {
                continue;
            }
            const hasUnbackedSemanticType = doc.Policy.Stage2ExtractEntityTypes.some(
                (t) => IsSemanticEntityType(t) && !this.hasStage1RecognizerFor(t)
            );
            if (hasUnbackedSemanticType) {
                requiredDocIndices.push(i);
                extractDocIndices.push(i);
            } else if (doc.Policy.Stage2Mode === 'Always' && canExtract) {
                extractDocIndices.push(i);
            }
        }
        return { RequiredDocIndices: requiredDocIndices, ExtractDocIndices: extractDocIndices };
    }

    private collectActiveDocIndices(
        verificationTickets: readonly VerificationTicket[],
        extractDocIndices: readonly number[]
    ): Set<number> {
        const active = new Set<number>(extractDocIndices);
        for (const ticket of verificationTickets) {
            active.add(ticket.DocIndex);
        }
        return active;
    }

    private resolveBatchFailureMode(
        docs: readonly Stage1DocState[],
        activeDocIndices: ReadonlySet<number>
    ): PIIStage2FailureMode {
        for (const idx of activeDocIndices) {
            if (docs[idx].Policy.Stage2FailureMode === 'FailClosed') {
                return 'FailClosed';
            }
        }
        return 'FallbackToStage1';
    }

    private resolveBatchTimeoutMs(
        docs: readonly Stage1DocState[],
        activeDocIndices: ReadonlySet<number>
    ): number {
        let minTimeout = Number.POSITIVE_INFINITY;
        for (const idx of activeDocIndices) {
            const timeout = docs[idx].Policy.Stage2TimeoutMs;
            if (Number.isFinite(timeout) && timeout < minTimeout) {
                minTimeout = timeout;
            }
        }
        return Number.isFinite(minTimeout) ? Math.max(0, minTimeout) : this.defaultStage2TimeoutMs;
    }

    private collectActiveSignals(
        docs: readonly Stage1DocState[],
        activeDocIndices: ReadonlySet<number>
    ): AbortSignal[] {
        const unique = new Set<AbortSignal>();
        for (const idx of activeDocIndices) {
            const signal = docs[idx].Policy.Signal;
            if (signal) {
                unique.add(signal);
            }
        }
        return Array.from(unique);
    }

    private buildExtractPolicyGroups(
        docs: readonly Stage1DocState[],
        extractDocIndices: readonly number[]
    ): ExtractPolicyGroup[] {
        const byKey = new Map<string, ExtractPolicyGroup>();
        for (const docIdx of extractDocIndices) {
            const policy = docs[docIdx].Policy;
            const entityKey = [...new Set(policy.Stage2ExtractEntityTypes)].sort().join(',');
            const allowKey = [...new Set(policy.AllowList.map((s) => s.trim().toLowerCase()))]
                .sort()
                .join('\u0000');
            const groupKey = `${policy.Language ?? ''}\u0001${policy.ScoreThreshold}\u0001${entityKey}\u0001${allowKey}`;

            const existing = byKey.get(groupKey);
            if (existing) {
                existing.DocIndices.push(docIdx);
                if (policy.ContextWords.length > 0) {
                    const mergedCtx = new Set(existing.ContextWords);
                    for (const word of policy.ContextWords) {
                        mergedCtx.add(word);
                    }
                    existing.ContextWords = Array.from(mergedCtx);
                }
            } else {
                byKey.set(groupKey, {
                    DocIndices: [docIdx],
                    EntityTypes: [...policy.Stage2ExtractEntityTypes],
                    Language: policy.Language,
                    AllowList: [...policy.AllowList],
                    ContextWords: Array.from(new Set(policy.ContextWords)),
                    ScoreThreshold: policy.ScoreThreshold,
                });
            }
        }
        return Array.from(byKey.values());
    }

    private checkStage2Capabilities(verifyRequired: boolean, extractRequired: boolean): string | null {
        const model = this.stage2Model;
        if (!model) {
            return 'No Stage-2 decision model is configured';
        }
        const canVerify = Boolean(model.SupportsCandidateVerification && typeof model.VerifyCandidates === 'function');
        if (verifyRequired && !canVerify) {
            return `Stage-2 model '${model.Name}' does not support required candidate verification`;
        }
        if (extractRequired && !this.SupportsStage2SpanExtraction) {
            return `Stage-2 model '${model.Name}' does not support required span extraction`;
        }
        return null;
    }

    private isCircuitOpen(): boolean {
        return this.circuitOpenUntilMs > 0 && Date.now() < this.circuitOpenUntilMs;
    }

    private recordStage2Failure(): void {
        this.consecutiveStage2Failures++;
        if (this.consecutiveStage2Failures >= this.circuitBreakerThreshold) {
            this.circuitOpenUntilMs = Date.now() + this.circuitBreakerCooldownMs;
        }
    }

    private handleStage2Failure(
        docs: readonly Stage1DocState[],
        activeDocIndices: ReadonlySet<number>,
        failureMode: PIIStage2FailureMode,
        reason: string,
        causeError?: unknown
    ): PIIDetectResult[] {
        if (failureMode === 'FailClosed') {
            throw new PIIStage2FailedClosedError(reason, causeError);
        }
        return docs.map((doc, idx) => this.finalizeDetectResult(doc, false, activeDocIndices.has(idx)));
    }

    private async executeStage2Batch(
        docs: Stage1DocState[],
        verificationTickets: readonly VerificationTicket[],
        extractDocIndices: readonly number[],
        verifyRequired: boolean,
        extractRequired: boolean,
        effectiveTimeoutMs: number,
        activeSignals: readonly AbortSignal[]
    ): Promise<void> {
        const model = this.stage2Model;
        if (!model) {
            throw new Error('No Stage-2 decision model is configured');
        }
        const extractGroups = extractRequired ? this.buildExtractPolicyGroups(docs, extractDocIndices) : [];
        const extractTexts = extractRequired ? extractDocIndices.map((idx) => docs[idx].OriginalText) : [];
        const estimatedTimeoutMs =
            typeof model.EstimateBatchTimeoutMs === 'function'
                ? model.EstimateBatchTimeoutMs(
                      effectiveTimeoutMs,
                      verifyRequired ? verificationTickets.length : 0,
                      extractTexts
                  )
                : effectiveTimeoutMs;
        const batchTimeoutMs =
            Number.isFinite(estimatedTimeoutMs) && estimatedTimeoutMs > effectiveTimeoutMs
                ? estimatedTimeoutMs
                : effectiveTimeoutMs;

        const { Verdicts, GroupBatchSpans } = await this.withTimeoutAndSignals(
            batchTimeoutMs,
            activeSignals,
            async (signal) => {
                let verdicts: PIICandidateVerdict[] | undefined;
                const groupResults: Array<PIISpan[][] | undefined> = new Array(extractGroups.length);
                const tasks: Array<Promise<void>> = [];

                if (verifyRequired) {
                    tasks.push(
                        model.VerifyCandidates!(
                            verificationTickets.map((t) => t.Request),
                            signal
                        ).then((result) => {
                            verdicts = result;
                        })
                    );
                }

                for (let g = 0; g < extractGroups.length; g++) {
                    const group = extractGroups[g];
                    const requestedTexts = group.DocIndices.map((idx) => docs[idx].OriginalText);
                    tasks.push(
                        model.ExtractSpans!(
                            {
                                Texts: requestedTexts,
                                EntityTypes: group.EntityTypes,
                                Language: group.Language,
                                AllowList: group.AllowList,
                                ContextWords: group.ContextWords,
                                ScoreThreshold: group.ScoreThreshold,
                                PerCallTimeoutMs: effectiveTimeoutMs,
                            },
                            signal
                        ).then((result) => {
                            groupResults[g] = result;
                        })
                    );
                }

                await Promise.all(tasks);
                return { Verdicts: verdicts, GroupBatchSpans: groupResults };
            }
        );

        // Validate ALL Stage-2 responses atomically before mutating any Stage-1 document candidates.
        const validatedVerdictMap = verifyRequired
            ? this.validateVerificationVerdicts(verificationTickets, Verdicts)
            : null;
        for (let g = 0; g < extractGroups.length; g++) {
            this.validateExtractedBatchSpans(docs, extractGroups[g].DocIndices, GroupBatchSpans[g]);
        }

        if (validatedVerdictMap) {
            this.applyVerificationVerdicts(docs, verificationTickets, validatedVerdictMap);
        }
        for (let g = 0; g < extractGroups.length; g++) {
            const batchSpans = GroupBatchSpans[g];
            if (batchSpans) {
                this.mergeExtractedSpans(docs, extractGroups[g].DocIndices, batchSpans, model.Name);
            }
        }
    }

    private validateVerificationVerdicts(
        tickets: readonly VerificationTicket[],
        verdicts: readonly PIICandidateVerdict[] | undefined
    ): Map<number, PIICandidateVerdict> {
        if (!Array.isArray(verdicts)) {
            throw new Error('Stage-2 VerifyCandidates returned a non-array response');
        }
        const byIndex = new Map<number, PIICandidateVerdict>();
        for (const verdict of verdicts) {
            if (
                verdict &&
                typeof verdict.CandidateIndex === 'number' &&
                typeof verdict.IsPII === 'boolean' &&
                Number.isFinite(verdict.Confidence)
            ) {
                byIndex.set(verdict.CandidateIndex, verdict);
            }
        }

        const missingIndices: number[] = [];
        for (const ticket of tickets) {
            if (!byIndex.has(ticket.Request.CandidateIndex)) {
                missingIndices.push(ticket.Request.CandidateIndex);
            }
        }
        if (missingIndices.length > 0) {
            throw new Error(
                `Stage-2 VerifyCandidates response is missing verdict(s) for candidate index(es): ${missingIndices.join(', ')}`
            );
        }
        return byIndex;
    }

    private validateExtractedBatchSpans(
        docs: readonly Stage1DocState[],
        extractDocIndices: readonly number[],
        batchSpans: readonly (readonly PIISpan[])[] | undefined
    ): void {
        if (!Array.isArray(batchSpans) || batchSpans.length !== extractDocIndices.length) {
            const actualLen = Array.isArray(batchSpans) ? String(batchSpans.length) : 'non-array';
            throw new Error(
                `Stage-2 ExtractSpans returned ${actualLen} result(s) for ${extractDocIndices.length} requested text(s)`
            );
        }
        for (let i = 0; i < batchSpans.length; i++) {
            const spanList = batchSpans[i];
            if (!Array.isArray(spanList)) {
                throw new Error(`Stage-2 ExtractSpans returned non-array span list at batch index ${i}`);
            }
            const textLen = docs[extractDocIndices[i]].OriginalText.length;
            for (let j = 0; j < spanList.length; j++) {
                this.validateSingleExtractedSpan(spanList[j], textLen, i, j);
            }
        }
    }

    private validateSingleExtractedSpan(
        span: PIISpan,
        textLen: number,
        batchIndex: number,
        spanIndex: number
    ): void {
        if (typeof span !== 'object' || span === null) {
            throw new Error(`Stage-2 ExtractSpans returned non-object span at batch[${batchIndex}][${spanIndex}]`);
        }
        if (typeof span.EntityType !== 'string' || span.EntityType.length === 0) {
            throw new Error(`Stage-2 ExtractSpans returned invalid EntityType at batch[${batchIndex}][${spanIndex}]`);
        }
        if (
            !Number.isInteger(span.Start) ||
            !Number.isInteger(span.End) ||
            span.Start < 0 ||
            span.End <= span.Start ||
            span.End > textLen
        ) {
            throw new Error(
                `Stage-2 ExtractSpans returned invalid offsets [${String(span.Start)}, ${String(span.End)}) for text length ${textLen} at batch[${batchIndex}][${spanIndex}]`
            );
        }
        if (typeof span.Score !== 'number' || !Number.isFinite(span.Score)) {
            throw new Error(`Stage-2 ExtractSpans returned non-finite Score at batch[${batchIndex}][${spanIndex}]`);
        }
        if (typeof span.Priority !== 'number' || !Number.isFinite(span.Priority)) {
            throw new Error(`Stage-2 ExtractSpans returned non-finite Priority at batch[${batchIndex}][${spanIndex}]`);
        }
    }

    private applyVerificationVerdicts(
        docs: Stage1DocState[],
        tickets: readonly VerificationTicket[],
        byIndex: ReadonlyMap<number, PIICandidateVerdict>
    ): void {
        for (const ticket of tickets) {
            const verdict = byIndex.get(ticket.Request.CandidateIndex);
            if (!verdict) {
                continue;
            }
            const span = docs[ticket.DocIndex].Candidates[ticket.SpanIndex];
            const clampedConfidence = Math.max(0, Math.min(1, verdict.Confidence));
            if (verdict.IsPII) {
                span.Score = Math.max(span.Score, clampedConfidence);
                if (span.Trace) {
                    span.Trace.Stage2Verdict = 'Confirmed';
                    span.Trace.Stage2LogOdds = verdict.LogOdds;
                }
            } else if (!this.isExemptFromStage2Veto(span)) {
                // Defense-in-depth asymmetric safety invariant: never allow Stage 2 to veto exempt Stage-1 hits.
                span.Score = Math.min(span.Score, clampedConfidence * 0.5);
                if (span.Trace) {
                    span.Trace.Stage2Verdict = 'Vetoed';
                    span.Trace.Stage2LogOdds = verdict.LogOdds;
                }
            }
        }
    }

    private mergeExtractedSpans(
        docs: Stage1DocState[],
        extractDocIndices: readonly number[],
        batchSpans: readonly (readonly PIISpan[])[],
        modelName: string
    ): void {
        for (let i = 0; i < extractDocIndices.length; i++) {
            const doc = docs[extractDocIndices[i]];
            const extracted = batchSpans[i];
            const origImmunity = doc.Mapping.IsIdentity
                ? doc.Immunity
                : new ImmunityMask(doc.OriginalText, doc.Policy.AllowList);

            for (const span of extracted) {
                if (!doc.Policy.EnabledSet.has(span.EntityType)) {
                    continue;
                }
                if (span.Start < 0 || span.End > doc.OriginalText.length || span.Start >= span.End) {
                    continue;
                }
                if (origImmunity.IsImmune(span.Start, span.End)) {
                    continue;
                }
                doc.Candidates.push({
                    ...span,
                    Trace: span.Trace ?? {
                        RecognizerName: modelName,
                        Stage: 2,
                        BaseScore: span.Score,
                        ContextBoost: 0,
                        MatchedContextWords: [],
                        Stage2Verdict: 'Extracted',
                    },
                });
            }
        }
    }

    private async withTimeoutAndSignals<T>(
        timeoutMs: number,
        callerSignals: readonly AbortSignal[],
        fn: (signal: AbortSignal) => Promise<T>
    ): Promise<T> {
        if (callerSignals.some((s) => s.aborted)) {
            throw new Error('Stage-2 operation aborted by caller signal');
        }
        const controller = new AbortController();
        const cleanupFns: Array<() => void> = [];

        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const timeoutPromise = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    const timeoutErr = new Error(`Stage-2 decision model timed out after ${timeoutMs} ms`);
                    controller.abort(timeoutErr);
                    reject(timeoutErr);
                }, timeoutMs);
            });
            const racers: Array<Promise<T>> = [fn(controller.signal), timeoutPromise];
            if (callerSignals.length > 0) {
                racers.push(
                    new Promise<never>((_resolve, reject) => {
                        for (const sig of callerSignals) {
                            const onAbort = (): void => {
                                controller.abort(sig.reason ?? new Error('Aborted by caller signal'));
                                reject(new Error('Stage-2 operation aborted by caller signal'));
                            };
                            sig.addEventListener('abort', onAbort, { once: true });
                            cleanupFns.push(() => sig.removeEventListener('abort', onAbort));
                        }
                    })
                );
            }
            return await Promise.race(racers);
        } finally {
            if (timer !== undefined) {
                clearTimeout(timer);
            }
            for (const cleanup of cleanupFns) {
                cleanup();
            }
        }
    }

    private finalizeDetectResult(
        doc: Stage1DocState,
        stage2Used: boolean,
        stage2Degraded: boolean
    ): PIIDetectResult {
        const resolved = ResolveSpanConflicts(doc.Candidates, {
            ScoreThreshold: doc.Policy.ScoreThreshold,
            EntityScoreThresholds: doc.Policy.EntityScoreThresholds,
        });

        const entityCounts: Partial<Record<PIIEntityType, number>> = {};
        let highestRiskScore = 0;
        const includeRawValue = doc.Policy.IncludeRawValue;
        const includeTrace = doc.Policy.IncludeTrace;

        // `ResolveSpanConflicts` returns freshly cloned span objects, so we can enrich/strip them in-place.
        for (let i = 0; i < resolved.length; i++) {
            const span = resolved[i];
            entityCounts[span.EntityType] = (entityCounts[span.EntityType] ?? 0) + 1;
            if (span.Score > highestRiskScore) {
                highestRiskScore = span.Score;
            }
            if (includeRawValue) {
                span.RawValue = doc.OriginalText.slice(span.Start, span.End);
            } else if (span.RawValue !== undefined) {
                delete span.RawValue;
            }
            if (!includeTrace && span.Trace !== undefined) {
                delete span.Trace;
            }
        }

        return {
            Spans: resolved,
            HasPII: resolved.length > 0,
            EntityCounts: entityCounts,
            HighestRiskScore: highestRiskScore,
            Stage2Used: stage2Used,
            Stage2Degraded: stage2Degraded,
        };
    }

    private applyRedaction(
        text: string,
        detectResult: PIIDetectResult,
        options?: PIIRedactOptions,
        tokensAlreadyReserved: boolean = false
    ): PIIRedactResult {
        const defaultConfig: PIIOperatorConfig = {
            Type: options?.Mode ?? 'redact',
            ...options?.OperatorConfig,
        };
        const defaultOperator = this.operatorRegistry.Resolve(defaultConfig.Type);

        let vault = options?.Vault;
        const needsVault =
            defaultOperator.IsReversible ||
            detectResult.Spans.some((span) => {
                const cfg = options?.EntityOperators?.[span.EntityType] ?? defaultConfig;
                return this.operatorRegistry.Resolve(cfg.Type).IsReversible;
            });

        if (needsVault && !vault) {
            vault = new PIIVault({
                OwnerUserID: options?.VaultOwnerUserID,
                ConversationID: options?.VaultConversationID,
                TTLMs: options?.VaultTTLMs,
            });
        }
        if (vault && !tokensAlreadyReserved) {
            vault.ReserveTokens(text);
        }

        if (detectResult.Spans.length === 0) {
            return {
                RedactedText: text,
                Spans: [],
                RedactionCount: 0,
                EntityCounts: {},
                Vault: vault,
                Stage2Used: detectResult.Stage2Used,
                Stage2Degraded: detectResult.Stage2Degraded,
            };
        }

        let out = '';
        let cursor = 0;
        const appliedSpans: PIISpan[] = [];
        const appliedCounts: Partial<Record<PIIEntityType, number>> = {};
        for (const span of detectResult.Spans) {
            // Defense-in-depth monotonic cursor guard so overlapping/out-of-range spans never leak covered text.
            if (span.Start < cursor || span.End > text.length || span.End <= span.Start) {
                continue;
            }
            const config = options?.EntityOperators?.[span.EntityType] ?? defaultConfig;
            const operator = this.operatorRegistry.Resolve(config.Type);
            const originalValue = text.slice(span.Start, span.End);
            const replacement = operator.Apply({
                OriginalValue: originalValue,
                EntityType: span.EntityType,
                Span: span,
                Config: config,
                Vault: vault,
            });
            out += text.slice(cursor, span.Start) + replacement;
            cursor = Math.max(cursor, span.End);
            appliedSpans.push(span);
            appliedCounts[span.EntityType] = (appliedCounts[span.EntityType] ?? 0) + 1;
        }
        out += text.slice(cursor);

        return {
            RedactedText: out,
            Spans: appliedSpans,
            RedactionCount: appliedSpans.length,
            EntityCounts: appliedCounts,
            Vault: vault,
            Stage2Used: detectResult.Stage2Used,
            Stage2Degraded: detectResult.Stage2Degraded,
        };
    }
}
