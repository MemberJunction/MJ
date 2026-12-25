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
    BuildImmunityMask,
    FindSyntheticMarkerIntervals,
    type ImmuneInterval,
    OverlapsImmuneInterval,
} from '../normalizer/ImmunityMask.js';
import { type NormalizedTextMapping, NormalizeWithOffsetMap } from '../normalizer/OffsetMappedNormalizer.js';
import { GetProfileDefinition, IsSemanticEntityType } from '../profiles.js';
import { CreateBuiltInRecognizers } from '../recognizers/BuiltInRecognizers.js';
import {
    ApplyContextBoost,
    DEFAULT_CONTEXT_LOOKAHEAD_CHARS,
    DEFAULT_CONTEXT_LOOKBEHIND_CHARS,
} from '../recognizers/ContextBooster.js';
import type { IPIIRecognizer, PIIRecognizerContext } from '../recognizers/IPIIRecognizer.js';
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

interface ResolvedDetectPolicy {
    EntityTypes: readonly PIIEntityType[];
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
    Immunity: readonly ImmuneInterval[];
    Policy: ResolvedDetectPolicy;
    Candidates: PIISpan[];
}

interface VerificationTicket {
    DocIndex: number;
    SpanIndex: number;
    Request: PIICandidateForVerification;
}

/**
 * Pure standalone TypeScript PII Detection, Redaction, Pseudonymization, and Re-hydration Engine.
 */
export class PIIProtectionEngine {
    private readonly defaultProfile: PIIPolicyProfile;
    private readonly recognizers: IPIIRecognizer[];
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

    /** Returns the active `PIIRedactionOperatorRegistry` used by this engine. */
    public GetOperatorRegistry(): PIIRedactionOperatorRegistry {
        return this.operatorRegistry;
    }

    /** Registers an additional Stage-1 deterministic recognizer on this engine. */
    public RegisterRecognizer(recognizer: IPIIRecognizer): void {
        this.recognizers.push(recognizer);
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
        const doc = this.runStage1OnText(text, policy);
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
     */
    public async DetectBatch(
        texts: readonly string[],
        options?: PIIDetectOptions | readonly PIIDetectOptions[]
    ): Promise<PIIDetectResult[]> {
        if (texts.length === 0) {
            return [];
        }
        const docs: Stage1DocState[] = texts.map((text, idx) => {
            const perItemOptions = Array.isArray(options) ? options[idx] : (options as PIIDetectOptions | undefined);
            return this.runStage1OnText(text, this.resolvePolicy(perItemOptions));
        });

        const verificationTickets = this.collectVerificationTickets(docs);
        const extractDocIndices = this.collectExtractDocIndices(docs);
        const verifyRequired = verificationTickets.length > 0;
        const extractRequired = extractDocIndices.length > 0;

        if (!verifyRequired && !extractRequired) {
            return docs.map((doc) => this.finalizeDetectResult(doc, false, false));
        }

        const primaryPolicy = docs[0].Policy;
        const failureMode = this.resolveBatchFailureMode(docs, verificationTickets, extractDocIndices);

        const missingCapabilityReason = this.checkStage2Capabilities(verifyRequired, extractRequired);
        if (missingCapabilityReason !== null) {
            return this.handleStage2Failure(docs, failureMode, missingCapabilityReason);
        }

        if (this.isCircuitOpen()) {
            return this.handleStage2Failure(
                docs,
                failureMode,
                'Stage-2 circuit breaker is open after consecutive failures'
            );
        }

        try {
            await this.executeStage2Batch(
                docs,
                verificationTickets,
                extractDocIndices,
                verifyRequired,
                extractRequired,
                primaryPolicy
            );
            this.consecutiveStage2Failures = 0;
            this.circuitOpenUntilMs = 0;
            return docs.map((doc) => this.finalizeDetectResult(doc, true, false));
        } catch (err) {
            const callerAborted = Boolean(primaryPolicy.Signal?.aborted);
            if (!callerAborted) {
                this.recordStage2Failure();
            }
            const reason = err instanceof Error ? err.message : String(err);
            return this.handleStage2Failure(docs, failureMode, reason, err);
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
        let sharedVault = options?.Vault;
        const results: PIIRedactResult[] = [];
        for (let i = 0; i < texts.length; i++) {
            const redacted = this.applyRedaction(texts[i], detectResults[i], {
                ...options,
                Vault: sharedVault,
            });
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
            options
        );
    }

    private resolvePolicy(options?: PIIDetectOptions): ResolvedDetectPolicy {
        const profileDef = GetProfileDefinition(options?.Profile ?? this.defaultProfile);
        const entityTypes = options?.EntityTypes ?? profileDef.EntityTypes;
        const mergedAllowList =
            options?.AllowList && options.AllowList.length > 0
                ? [...this.defaultAllowList, ...options.AllowList]
                : this.defaultAllowList;

        return {
            EntityTypes: entityTypes,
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

    private runStage1OnText(text: string, policy: ResolvedDetectPolicy): Stage1DocState {
        const mapping = NormalizeWithOffsetMap(text);
        const immunity = BuildImmunityMask(mapping.NormalizedText, policy.AllowList);
        const candidates: PIISpan[] = [];

        if (mapping.NormalizedText.length > 0) {
            const markerIntervals = FindSyntheticMarkerIntervals(mapping.NormalizedText);
            const recognizerCtx: PIIRecognizerContext = {
                IgnoreLoopbackAndPrivateIPs: policy.IgnoreLoopbackAndPrivateIPs,
                EnabledEntityTypes: policy.EnabledSet,
                NormalizedMapping: mapping,
            };

            for (const recognizer of this.recognizers) {
                if (!policy.EnabledSet.has(recognizer.EntityType)) {
                    continue;
                }
                const rawCandidates = recognizer.Detect(mapping.NormalizedText, recognizerCtx);
                for (const raw of rawCandidates) {
                    if (!raw.SupersedesImmunity && OverlapsImmuneInterval(immunity, raw.Start, raw.End)) {
                        continue;
                    }
                    const boost = ApplyContextBoost(
                        mapping.NormalizedText,
                        raw.Start,
                        raw.End,
                        raw.BaseScore,
                        raw.PositiveContextWords ?? recognizer.PositiveContextWords,
                        raw.NegativeContextWords ?? recognizer.NegativeContextWords,
                        raw.ContextBoostDelta ?? recognizer.ContextBoostDelta,
                        raw.NegativeContextPenalty ?? recognizer.NegativeContextPenalty,
                        {
                            LookbehindChars: this.contextLookbehindChars,
                            LookaheadChars: this.contextLookaheadChars,
                            CallerContextWords: policy.ContextWords,
                            ExcludedIntervals: markerIntervals,
                        }
                    );
                    const origRange = mapping.MapRangeToOriginal(raw.Start, raw.End);
                    candidates.push({
                        Start: origRange.Start,
                        End: origRange.End,
                        EntityType: raw.EntityType,
                        Score: boost.FinalScore,
                        Priority: raw.Priority,
                        Trace: {
                            RecognizerName: raw.RecognizerName,
                            Stage: 1,
                            BaseScore: raw.BaseScore,
                            ContextBoost: boost.ContextBoost,
                            MatchedContextWords: boost.MatchedPositiveWords,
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

    private collectVerificationTickets(docs: readonly Stage1DocState[]): VerificationTicket[] {
        const tickets: VerificationTicket[] = [];
        let candidateIndex = 0;

        for (let docIdx = 0; docIdx < docs.length; docIdx++) {
            const doc = docs[docIdx];
            if (doc.Policy.Stage2Mode === 'Off') {
                continue;
            }
            for (let spanIdx = 0; spanIdx < doc.Candidates.length; spanIdx++) {
                const span = doc.Candidates[spanIdx];
                // Asymmetric safety invariant: NEVER submit high-confidence Stage-1 hits for veto.
                if (span.Score >= this.highConfidenceFloor) {
                    continue;
                }
                const threshold = GetEffectiveThreshold(span.EntityType, {
                    ScoreThreshold: doc.Policy.ScoreThreshold,
                    EntityScoreThresholds: doc.Policy.EntityScoreThresholds,
                });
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

    private collectExtractDocIndices(docs: readonly Stage1DocState[]): number[] {
        const indices: number[] = [];
        for (let i = 0; i < docs.length; i++) {
            const doc = docs[i];
            if (doc.OriginalText.length === 0 || doc.Policy.Stage2Mode === 'Off') {
                continue;
            }
            const hasSemanticType = doc.Policy.EntityTypes.some((t) => IsSemanticEntityType(t));
            if (doc.Policy.Stage2Mode === 'Always' || hasSemanticType) {
                indices.push(i);
            }
        }
        return indices;
    }

    private resolveBatchFailureMode(
        docs: readonly Stage1DocState[],
        verificationTickets: readonly VerificationTicket[],
        extractDocIndices: readonly number[]
    ): PIIStage2FailureMode {
        const activeDocIndices = new Set<number>(extractDocIndices);
        for (const ticket of verificationTickets) {
            activeDocIndices.add(ticket.DocIndex);
        }
        for (const idx of activeDocIndices) {
            if (docs[idx].Policy.Stage2FailureMode === 'FailClosed') {
                return 'FailClosed';
            }
        }
        return 'FallbackToStage1';
    }

    private checkStage2Capabilities(verifyRequired: boolean, extractRequired: boolean): string | null {
        const model = this.stage2Model;
        if (!model) {
            return 'No Stage-2 decision model is configured';
        }
        const canVerify = Boolean(model.SupportsCandidateVerification && typeof model.VerifyCandidates === 'function');
        const canExtract = Boolean(model.SupportsSpanExtraction && typeof model.ExtractSpans === 'function');
        if (verifyRequired && !canVerify) {
            return `Stage-2 model '${model.Name}' does not support required candidate verification`;
        }
        if (extractRequired && !canExtract) {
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
        failureMode: PIIStage2FailureMode,
        reason: string,
        causeError?: unknown
    ): PIIDetectResult[] {
        if (failureMode === 'FailClosed') {
            throw new PIIStage2FailedClosedError(reason, causeError);
        }
        return docs.map((doc) => this.finalizeDetectResult(doc, false, true));
    }

    private async executeStage2Batch(
        docs: Stage1DocState[],
        verificationTickets: readonly VerificationTicket[],
        extractDocIndices: readonly number[],
        verifyRequired: boolean,
        extractRequired: boolean,
        primaryPolicy: ResolvedDetectPolicy
    ): Promise<void> {
        const model = this.stage2Model;
        if (!model) {
            throw new Error('No Stage-2 decision model is configured');
        }
        const { Verdicts, BatchSpans } = await this.withTimeoutAndSignal(
            primaryPolicy.Stage2TimeoutMs,
            primaryPolicy.Signal,
            async (signal) => {
                let verdicts: PIICandidateVerdict[] | undefined;
                let batchSpans: PIISpan[][] | undefined;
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

                if (extractRequired) {
                    const requestedTexts = extractDocIndices.map((idx) => docs[idx].OriginalText);
                    const unionEntityTypes = Array.from(
                        new Set(extractDocIndices.flatMap((idx) => docs[idx].Policy.EntityTypes))
                    );
                    const unionAllowList = Array.from(
                        new Set(extractDocIndices.flatMap((idx) => docs[idx].Policy.AllowList))
                    );
                    const unionContextWords = Array.from(
                        new Set(extractDocIndices.flatMap((idx) => docs[idx].Policy.ContextWords))
                    );

                    tasks.push(
                        model.ExtractSpans!(
                            {
                                Texts: requestedTexts,
                                EntityTypes: unionEntityTypes,
                                Language: primaryPolicy.Language,
                                AllowList: unionAllowList,
                                ContextWords: unionContextWords,
                                ScoreThreshold: primaryPolicy.ScoreThreshold,
                            },
                            signal
                        ).then((result) => {
                            batchSpans = result;
                        })
                    );
                }

                await Promise.all(tasks);
                return { Verdicts: verdicts, BatchSpans: batchSpans };
            }
        );

        // Validate ALL Stage-2 responses atomically before mutating any Stage-1 document candidates.
        const validatedVerdictMap = verifyRequired
            ? this.validateVerificationVerdicts(verificationTickets, Verdicts)
            : null;
        if (extractRequired) {
            this.validateExtractedBatchSpans(extractDocIndices, BatchSpans);
        }

        if (validatedVerdictMap) {
            this.applyVerificationVerdicts(docs, verificationTickets, validatedVerdictMap);
        }
        if (extractRequired && BatchSpans) {
            this.mergeExtractedSpans(docs, extractDocIndices, BatchSpans, model.Name);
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
            if (!Array.isArray(batchSpans[i])) {
                throw new Error(`Stage-2 ExtractSpans returned non-array span list at batch index ${i}`);
            }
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
            // Defense-in-depth asymmetric safety invariant: never allow Stage 2 to veto high-confidence hits.
            if (span.Score >= this.highConfidenceFloor) {
                continue;
            }
            const clampedConfidence = Math.max(0, Math.min(1, verdict.Confidence));
            if (verdict.IsPII) {
                span.Score = Math.max(span.Score, clampedConfidence);
                if (span.Trace) {
                    span.Trace.Stage2Verdict = 'Confirmed';
                    span.Trace.Stage2LogOdds = verdict.LogOdds;
                }
            } else {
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
            const origImmunity = BuildImmunityMask(doc.OriginalText, doc.Policy.AllowList);

            for (const span of extracted) {
                if (!doc.Policy.EnabledSet.has(span.EntityType)) {
                    continue;
                }
                if (span.Start < 0 || span.End > doc.OriginalText.length || span.Start >= span.End) {
                    continue;
                }
                if (OverlapsImmuneInterval(origImmunity, span.Start, span.End)) {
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

    private async withTimeoutAndSignal<T>(
        timeoutMs: number,
        callerSignal: AbortSignal | undefined,
        fn: (signal: AbortSignal) => Promise<T>
    ): Promise<T> {
        if (callerSignal?.aborted) {
            throw new Error('Stage-2 operation aborted by caller signal');
        }
        const controller = new AbortController();
        const onCallerAbort = (): void => {
            controller.abort(callerSignal?.reason ?? new Error('Aborted by caller signal'));
        };
        if (callerSignal) {
            callerSignal.addEventListener('abort', onCallerAbort, { once: true });
        }

        let timer: ReturnType<typeof setTimeout> | undefined;
        let onCallerAbortReject: (() => void) | undefined;
        try {
            const timeoutPromise = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    const timeoutErr = new Error(`Stage-2 decision model timed out after ${timeoutMs} ms`);
                    controller.abort(timeoutErr);
                    reject(timeoutErr);
                }, timeoutMs);
            });
            const racers: Array<Promise<T>> = [fn(controller.signal), timeoutPromise];
            if (callerSignal) {
                racers.push(
                    new Promise<never>((_resolve, reject) => {
                        onCallerAbortReject = () =>
                            reject(new Error('Stage-2 operation aborted by caller signal'));
                        callerSignal.addEventListener('abort', onCallerAbortReject, { once: true });
                    })
                );
            }
            return await Promise.race(racers);
        } finally {
            if (timer !== undefined) {
                clearTimeout(timer);
            }
            if (callerSignal) {
                callerSignal.removeEventListener('abort', onCallerAbort);
                if (onCallerAbortReject) {
                    callerSignal.removeEventListener('abort', onCallerAbortReject);
                }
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

        const finalizedSpans: PIISpan[] = resolved.map((span) => {
            entityCounts[span.EntityType] = (entityCounts[span.EntityType] ?? 0) + 1;
            if (span.Score > highestRiskScore) {
                highestRiskScore = span.Score;
            }
            const outputSpan: PIISpan = {
                Start: span.Start,
                End: span.End,
                EntityType: span.EntityType,
                Score: span.Score,
                Priority: span.Priority,
            };
            if (doc.Policy.IncludeRawValue) {
                outputSpan.RawValue = doc.OriginalText.slice(span.Start, span.End);
            }
            if (doc.Policy.IncludeTrace && span.Trace) {
                outputSpan.Trace = span.Trace;
            }
            return outputSpan;
        });

        return {
            Spans: finalizedSpans,
            HasPII: finalizedSpans.length > 0,
            EntityCounts: entityCounts,
            HighestRiskScore: highestRiskScore,
            Stage2Used: stage2Used,
            Stage2Degraded: stage2Degraded,
        };
    }

    private applyRedaction(
        text: string,
        detectResult: PIIDetectResult,
        options?: PIIRedactOptions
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
