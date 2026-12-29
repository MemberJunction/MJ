/**
 * @fileoverview Post-extraction semantic concept matching & deterministic verdict execution
 * (D14, D15, D37, D63, finding 108).
 *
 * For each newly proposed concept (`!concept.ExistingConceptID`):
 *   1. Embeds the concept once in Canon's vector space.
 *   2. Finds nearest neighbors across Canon's vector index + `run.InRunConceptVectors` above
 *      `conceptMatchMinScore`, hydrates ONLY those IDs via `LoadConceptsByIDs`, and applies
 *      `FilterReadableConcepts` BEFORE any candidate enters the matcher prompt (W1B_6 zero-leak).
 *   3. Calls managed prompt `"Graph Concept Resolution"` via `AIPromptRunner` (tracked in
 *      `GraphExtractionCostTracker`, enforcing finding 106 unknown cost, finding 111 transient
 *      retry, and finding 88 untrusted data block neutralization).
 *   4. Strictly validates the returned JSON (`same | broader | narrower | distinct | conflicts`,
 *      `matchedConceptId` in offered readable candidates or null; malformed → fail section Retry).
 *   5. Executes verdicts deterministically without mutating any existing concept row.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, LogStatus, UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptParams, AIPromptRunResult, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    ExistingGraphConceptSeed,
    GraphConceptTypeDescriptor,
    GraphExtractionSectionInput,
    GraphModelExtractionError,
    ResolvedGraphOverlayConfig,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    TransientGraphModelExtractionError,
} from '@memberjunction/content-pipeline-base';
import {
    ExtractPromptRunCostUSD,
    IsTransientModelError,
    NeutralizeDataBlockMarkers,
} from '../ManagedPromptConceptSynthesizer.js';
import { ComputeCostCapOvershootUSD, ConcurrentSpendBudget, DEFAULT_CONCEPT_MATCH_CONCURRENCY, RunWithBoundedConcurrency } from '../BoundedConcurrency.js';
import type { GraphExtractionCostTracker } from '../stages/GraphExtractionCostTracker.js';
import type { ExtractionRunState } from '../stages/GraphStageRunState.js';
import { FilterReadableConcepts } from '../stages/GraphStageSectionPersister.js';
import type { IGraphOverlayStore } from '../stages/GraphStage.js';
import {
    RenderCanonConceptRecordText,
    ResolveCanonicalConceptTypeName,
    type ScoredConceptCandidate,
} from './CanonVectorStore.js';
import { ParseModelJSONObject, type ExtractionRawRecord, type ExtractionRawValue } from './ModelExtractionOutputValidator.js';

/** Uniform author-visible reason for every suppressed concept write so authors cannot distinguish rejected vs hidden active concepts (D68, D50, Finding 172). */
export function FormatConceptNotWrittenReason(candidateName: string): string {
    return `concept '${candidateName}': not written`;
}

/** Managed prompt name in `MJ: AI Prompts` that resolves semantic equivalence/hierarchy/conflicts. */
export const CONCEPT_RESOLUTION_PROMPT_NAME = 'Graph Concept Resolution';

/**
 * Named edge `Attributes` key storing a candidate's differing surface name when the matcher returns
 * `same` on an active existing concept (finding 108 edges-only + D15 proposed synonym).
 */
export const PROPOSED_SYNONYM_ATTRIBUTE_KEY = 'proposedSynonym';

/** Default inferred edge weight for taxonomy hierarchy links (`BroaderThan` / `NarrowerThan`). */
const HIERARCHY_EDGE_WEIGHT = 0.85; // Strong inferred hierarchy signal while staying below 1.0 curated edges

/** Default inferred edge weight for contradiction links (`Contradicts`). */
const CONTRADICTS_EDGE_WEIGHT = 0.9; // High-priority review signal so conflicting claims rank ahead of routine inferred links

/** Allowed semantic resolution verdicts returned by the concept matcher model. */
export type ConceptMatchDecision = 'same' | 'broader' | 'narrower' | 'distinct' | 'conflicts';

const VALID_DECISIONS: ReadonlySet<string> = new Set<ConceptMatchDecision>([
    'same',
    'broader',
    'narrower',
    'distinct',
    'conflicts',
]);

/** Candidate concept offered to the concept resolution model (guaranteed readable by item readers). */
export interface ConceptMatchCandidateInput {
    readonly ConceptID: string;
    readonly Name: string;
    readonly ConceptType: string;
    readonly Synonyms: readonly string[];
    readonly Description: string | null;
    readonly Specification: string | null;
    readonly Status: string;
    readonly SimilarityScore: number;
}

/** Input passed to {@link IConceptResolutionModel.ResolveConcept}. */
export interface ConceptResolutionModelRequest {
    readonly Candidate: SynthesizedGraphConcept;
    readonly OfferedNeighbors: readonly ConceptMatchCandidateInput[];
    readonly SectionContext: string;
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal: AbortSignal;
    /**
     * True when this call is a server-side isolated decision strictly against unreadable
     * `Status = 'Rejected'` neighbors (D68, D63, Finding 172). Isolated calls NEVER mix with
     * readable neighbors and NEVER expose hidden neighbor details to authors.
     */
    readonly IsIsolatedRejectedCheck?: boolean;
}

/** Raw response returned by {@link IConceptResolutionModel.ResolveConcept} before strict validation. */
export interface ConceptResolutionModelResponse {
    readonly RawPayload: ExtractionRawValue;
    readonly CostUSD: number | null | undefined;
    readonly PromptRunID: string | null;
}

/** Model contract for semantic concept resolution; defaults to {@link ManagedPromptConceptResolutionModel}. */
export interface IConceptResolutionModel {
    ResolveConcept(request: ConceptResolutionModelRequest): Promise<ConceptResolutionModelResponse>;
}

/** Validated semantic verdict emitted by {@link ValidateConceptMatchPayload}. */
export interface ValidatedConceptMatchVerdict {
    readonly Decision: ConceptMatchDecision;
    readonly MatchedConceptID: string | null;
    readonly Confidence: number;
    readonly Reason: string;
}

/** Result of strictly validating untrusted matcher JSON. */
export interface ConceptMatchValidationResult {
    readonly Valid: boolean;
    readonly Verdict?: ValidatedConceptMatchVerdict;
    readonly Error?: string;
}

/**
 * Strictly validates untrusted JSON returned by the `"Graph Concept Resolution"` prompt.
 *
 * Enforces:
 *   - `decision` ∈ `{ same, broader, narrower, distinct, conflicts }`
 *   - `matchedConceptId` is null/omitted for `distinct`, and MUST match an offered readable candidate
 *     ID for every other decision
 *   - `confidence` is a finite number in `[0, 1]`
 *   - `reason` is a non-empty string
 */
export function ValidateConceptMatchPayload(
    rawPayload: ExtractionRawValue,
    offeredCandidates: readonly Pick<ConceptMatchCandidateInput, 'ConceptID'>[],
): ConceptMatchValidationResult {
    const parsed = ParseModelJSONObject(rawPayload);
    if (!parsed) {
        return { Valid: false, Error: 'Concept resolution model returned empty or malformed JSON' };
    }

    const decisionRaw = typeof parsed.decision === 'string' ? parsed.decision.trim().toLowerCase() : '';
    if (!VALID_DECISIONS.has(decisionRaw)) {
        return { Valid: false, Error: `Concept resolution decision '${String(parsed.decision ?? '')}' is invalid` };
    }
    const decision = decisionRaw as ConceptMatchDecision;

    const rawMatched = parsed.matchedConceptId;
    const matchedID = typeof rawMatched === 'string' && rawMatched.trim().length > 0 ? rawMatched.trim() : null;
    if (decision === 'distinct') {
        if (matchedID !== null) {
            return { Valid: false, Error: `Concept resolution decision 'distinct' must have matchedConceptId = null, got '${matchedID}'` };
        }
    } else {
        if (!matchedID) {
            return { Valid: false, Error: `Concept resolution decision '${decision}' requires a non-null matchedConceptId` };
        }
        const matched = offeredCandidates.find((c) => UUIDsEqual(c.ConceptID, matchedID));
        if (!matched) {
            return { Valid: false, Error: `Concept resolution matchedConceptId '${matchedID}' is not in the offered readable candidates` };
        }
    }

    const confidence = typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence) ? parsed.confidence : NaN;
    if (Number.isNaN(confidence) || confidence < 0 || confidence > 1) {
        return { Valid: false, Error: `Concept resolution confidence must be a number in [0, 1], got '${String(parsed.confidence ?? '')}'` };
    }

    const reason = typeof parsed.reason === 'string' ? parsed.reason.trim() : '';
    if (reason.length === 0) {
        return { Valid: false, Error: 'Concept resolution reason must be a non-empty string' };
    }

    const canonicalMatchedID = matchedID
        ? (offeredCandidates.find((c) => UUIDsEqual(c.ConceptID, matchedID))?.ConceptID ?? matchedID)
        : null;

    return {
        Valid: true,
        Verdict: {
            Decision: decision,
            MatchedConceptID: canonicalMatchedID,
            Confidence: confidence,
            Reason: reason,
        },
    };
}

/**
 * Production {@link IConceptResolutionModel} backed by MJ's managed prompt
 * `"Graph Concept Resolution"` via `AIPromptRunner`.
 */
export class ManagedPromptConceptResolutionModel implements IConceptResolutionModel {
    protected CreatePromptRunner(): AIPromptRunner {
        return new AIPromptRunner();
    }

    public async ResolveConcept(request: ConceptResolutionModelRequest): Promise<ConceptResolutionModelResponse> {
        const engine = AIEngine.Instance;
        await engine.Config(false, request.ContextUser, request.Provider);
        const target = CONCEPT_RESOLUTION_PROMPT_NAME.toLowerCase();
        const prompt = engine.Prompts.find((p) => p.Name.trim().toLowerCase() === target && p.Status === 'Active');
        if (!prompt) {
            throw new GraphModelExtractionError(
                `Managed prompt '${CONCEPT_RESOLUTION_PROMPT_NAME}' is not available or inactive`,
            );
        }

        const params = this.BuildPromptParams(prompt, request);
        const runner = this.CreatePromptRunner();
        let runResult: AIPromptRunResult<ExtractionRawRecord>;
        try {
            runResult = await runner.ExecutePrompt<ExtractionRawRecord>(params);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new TransientGraphModelExtractionError(`Graph concept resolution prompt threw: ${message}`, {
                PromptRunID: null,
            });
        }
        if (typeof runner.FlushPendingSaves === 'function') {
            await runner.FlushPendingSaves();
        }
        const promptRunID = runResult.promptRun?.ID ?? null;

        if (!runResult.success) {
            const msg = runResult.errorMessage ?? 'Concept resolution prompt execution failed';
            const spend = runResult.promptRun ? { CostUSD: ExtractPromptRunCostUSD(runResult.promptRun) } : {};
            const failure = `Graph concept resolution failed: ${msg}`;
            if (IsTransientModelError(runResult.chatResult?.errorInfo?.errorType)) {
                throw new TransientGraphModelExtractionError(failure, { ...spend, PromptRunID: promptRunID });
            }
            throw new GraphModelExtractionError(failure, { ...spend, PromptRunID: promptRunID });
        }

        return {
            RawPayload: runResult.result ?? runResult.rawResult ?? null,
            CostUSD: ExtractPromptRunCostUSD(runResult.promptRun),
            PromptRunID: promptRunID,
        };
    }

    /** Builds untrusted-data-neutralized {@link AIPromptParams} (finding 88, D50). */
    public BuildPromptParams(
        prompt: MJAIPromptEntityExtended,
        request: ConceptResolutionModelRequest,
    ): AIPromptParams {
        const params = new AIPromptParams();
        params.prompt = prompt;
        params.provider = request.Provider;
        params.contextUser = request.ContextUser;
        if (request.IsIsolatedRejectedCheck) {
            // The isolated prompt run stores its text like any other call under `request.ContextUser`
            // with no agent run linkage; `UI`-role authors cannot read it because `UI: Own AI Prompt Runs`
            // (`E1AF0003-0000-4000-B000-000000000003`) hides standalone prompt runs belonging to no agent run.
            // If Canon extraction is ever executed as a step of an agent run owned by the author, that protection ends.
            params.agentId = undefined;
            params.parentPromptRunId = undefined;
        }
        if (request.OverlayConfig.AIConfigurationID) {
            params.configurationId = request.OverlayConfig.AIConfigurationID;
        }
        params.attemptJSONRepair = true;
        params.skipValidation = false;
        params.templateAutoescape = false;
        params.cancellationToken = request.Signal;

        const clean = (text: string): string => NeutralizeDataBlockMarkers(text);
        params.data = {
            CandidateConceptJson: clean(
                JSON.stringify({
                    name: request.Candidate.Name,
                    conceptType: request.Candidate.ConceptType,
                    synonyms: request.Candidate.Synonyms,
                    description: request.Candidate.Description,
                    specification: request.Candidate.Specification,
                }),
            ),
            ExistingCandidatesJson: clean(
                JSON.stringify(
                    request.OfferedNeighbors.map((n) => ({
                        id: n.ConceptID,
                        name: n.Name,
                        conceptType: n.ConceptType,
                        synonyms: n.Synonyms,
                        description: n.Description ?? '',
                        specification: n.Specification ?? '',
                        status: n.Status,
                        score: Number(n.SimilarityScore.toFixed(4)),
                    })),
                ),
            ),
            SectionContext: clean(request.SectionContext),
        };
        return params;
    }
}

/** Input to {@link MatchSectionConcepts}. */
export interface MatchSectionConceptsParams {
    readonly Section: GraphExtractionSectionInput;
    readonly Concepts: readonly SynthesizedGraphConcept[];
    readonly Edges: readonly SynthesizedGraphEdge[];
    readonly OfferedExistingConcepts: readonly ExistingGraphConceptSeed[];
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly Run: ExtractionRunState;
    readonly Store: IGraphOverlayStore | null;
    readonly Context: StageContext;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
    readonly ConceptMatchTopK: number;
    readonly ConceptMatchMinScore: number;
    readonly ConceptMatchOverfetchFactor: number;
    readonly EmbedConceptText: (text: string) => Promise<number[]>;
    /** Optional template renderer for concept embedding text (production adapter renders `mj-graph-concepts-canon.njk` via `TemplateEngineServer`). */
    readonly RenderConceptText?: (concept: SynthesizedGraphConcept) => Promise<string>;
    /** Loaded canonical `MJ: Graph Concept Types` rows used to match `vwGraphConcepts.ConceptType` casing (Finding 159). */
    readonly ConceptTypes?: readonly Pick<GraphConceptTypeDescriptor, 'ID' | 'Name'>[];
    readonly QueryNearestConcepts: (vector: readonly number[], topK: number, overfetchFactor: number, minScore: number) => Promise<ScoredConceptCandidate[]>;
    readonly ResolutionModel: IConceptResolutionModel;
    /** Optional worker concurrency limit (defaults to {@link DEFAULT_CONCEPT_MATCH_CONCURRENCY}). */
    readonly Concurrency?: number;
    /** Optional per-call USD estimate reserved across concurrent workers; auto-calibrates on 1st call when unset. */
    readonly EstimatedCallCostUSD?: number;
}

/** Output of {@link MatchSectionConcepts}. */
export interface MatchSectionConceptsResult {
    readonly Failed: boolean;
    readonly FailureReasons: string[];
    readonly Concepts: SynthesizedGraphConcept[];
    readonly Edges: SynthesizedGraphEdge[];
    /** Extra matched concepts added to `BoundConceptsByID` so `PersistSectionResults` resolves `ParentID` / bindings. */
    readonly ExtraBoundConcepts: ExistingGraphConceptSeed[];
    /** Computed embedding vectors keyed by lowercased concept name for reuse during `SyncConceptVector`. */
    readonly ConceptVectorsByName: Map<string, number[]>;
    readonly Notices: string[];
    /** Uniform generic author-visible reasons (`concept '<name>': not written`) for concepts suppressed during matching (Finding 172). */
    readonly RejectedReasons: string[];
    /** Count of candidate concepts suppressed uniformly during matching under D68/D50 (`concept '<name>': not written`). */
    readonly DroppedNotWrittenCount: number;
    /** Count of candidate concepts dropped due to a same-name conflict against an existing concept in the section (D37). */
    readonly DroppedSameNameConflictCount: number;
    /** Non-negative USD amount by which spend exceeded `OverlayConfig.MaxCostPerRunUSD` (`0` when within budget). */
    readonly CostCapOvershootUSD?: number;
}

/**
 * Runs post-extraction semantic concept matching over one section's validated concepts and edges
 * and executes all 5 model verdicts deterministically.
 */
export async function MatchSectionConcepts(
    params: MatchSectionConceptsParams,
): Promise<MatchSectionConceptsResult> {
    const {
        Section: section,
        Concepts: inputConcepts,
        Edges: inputEdges,
        OverlayConfig: overlayConfig,
        Run: run,
        Store: store,
        Context: context,
        CostTracker: costTracker,
        SpendKey: spendKey,
        ConceptMatchTopK: matchTopK,
        ConceptMatchMinScore: matchMinScore,
        ConceptMatchOverfetchFactor: matchOverfetchFactor,
        EmbedConceptText: embedConceptText,
        QueryNearestConcepts: queryNearestConcepts,
        ResolutionModel: resolutionModel,
    } = params;

    const graphID = overlayConfig.GraphID!;
    const loadRejected = store
        ? (gid: string, ids: readonly string[]) =>
              store.LoadRejectedConceptIDs(gid, ids, context.ContextUser, context.Provider)
        : () => {
              throw new Error('MatchSectionConcepts requires an IGraphOverlayStore to check rejected concepts');
          };

    const outConcepts: SynthesizedGraphConcept[] = [];
    let workingEdges: SynthesizedGraphEdge[] = [...inputEdges];
    const extraBoundConcepts: ExistingGraphConceptSeed[] = [];
    const conceptVectorsByName = new Map<string, number[]>();
    const notices: string[] = [];
    const rejectedReasons: string[] = [];
    let droppedNotWrittenCount = 0;
    let droppedSameNameConflictCount = 0;

    const getOvershootUSD = (): number => ComputeCostCapOvershootUSD(costTracker.GetSpend(spendKey), overlayConfig.MaxCostPerRunUSD);
    const failMatch = (reason: string): MatchSectionConceptsResult => ({
        Failed: true,
        FailureReasons: [reason],
        Concepts: [],
        Edges: [],
        ExtraBoundConcepts: [],
        ConceptVectorsByName: conceptVectorsByName,
        Notices: notices,
        RejectedReasons: rejectedReasons,
        DroppedNotWrittenCount: droppedNotWrittenCount,
        DroppedSameNameConflictCount: droppedSameNameConflictCount,
        CostCapOvershootUSD: getOvershootUSD(),
    });

    const sectionContext = [
        section.Hints.Title ? `Title: ${section.Hints.Title}` : '',
        section.Hints.HeadingPath ? `Heading: ${section.Hints.HeadingPath}` : '',
        section.Text,
    ]
        .filter((part) => part.length > 0)
        .join('\n');

    // 1. Pre-check any concepts already bound to an offered existing concept against the rejected check.
    const preBoundIDs = inputConcepts
        .map((c) => c.ExistingConceptID)
        .filter((id): id is string => Boolean(id));
    const preBoundRejected = preBoundIDs.length > 0 ? await loadRejected(graphID, preBoundIDs) : new UUIDSet();

    // 2. Embed, query neighbors, filter readability, and invoke resolution models concurrently under a bounded worker pool.
    const unresolvedItems = inputConcepts
        .map((candidate, index) => ({ Candidate: candidate, Index: index }))
        .filter((entry) => !entry.Candidate.ExistingConceptID);
    const resolvedByIndex = new Map<number, UnresolvedCandidateOutcome>();
    let haltReason: string | null = null;
    const isAborted = (): boolean => Boolean(context.Signal.aborted);
    const spendBudget = new ConcurrentSpendBudget({
        MaxCostUSD: overlayConfig.MaxCostPerRunUSD,
        GetActualSpend: () => costTracker.GetSpend(spendKey),
        IsCostUnknown: () => Boolean(run.CostUnknown || costTracker.IsCostUnknown?.(spendKey)),
        EstimatedCallCostUSD: params.EstimatedCallCostUSD ?? run.MatcherEstimatedCallCostUSD,
        ShouldAbortWait: () => Boolean(haltReason || isAborted()),
    });
    const setHaltReason = (reason: string): void => {
        if (!haltReason) {
            haltReason = reason;
        }
        spendBudget.NotifyChange();
    };

    await RunWithBoundedConcurrency(
        unresolvedItems,
        params.Concurrency ?? DEFAULT_CONCEPT_MATCH_CONCURRENCY,
        async ({ Candidate: candidate, Index: index }) => {
            if (haltReason || isAborted()) {
                return;
            }

            const canonicalType = ResolveCanonicalConceptTypeName(candidate, params.ConceptTypes);
            const renderCandidate =
                canonicalType && canonicalType !== candidate.ConceptType
                    ? { ...candidate, ConceptType: canonicalType as SynthesizedGraphConcept['ConceptType'] }
                    : candidate;
            const conceptText = params.RenderConceptText
                ? await params.RenderConceptText(renderCandidate)
                : await RenderCanonConceptRecordText(renderCandidate, context.ContextUser, context.Provider, params.ConceptTypes);
            const candidateVector = await embedConceptText(conceptText);

            const rawNeighbors = await queryNearestConcepts(
                candidateVector,
                matchTopK,
                matchOverfetchFactor,
                matchMinScore,
            );

            // D68(b): Check rejected status on ALL scored vector neighbors BEFORE FilterReadableConcepts
            // so rejection enforcement NEVER depends on readability and NEVER leaks hidden concepts.
            const allRawSeeds = rawNeighbors.map((n) => n.Seed);
            const allRejectedNeighbors = allRawSeeds.length > 0
                ? await loadRejected(
                      graphID,
                      allRawSeeds.map((n) => n.ConceptID),
                  )
                : new UUIDSet();

            // Apply readability gate BEFORE any neighbor text can enter the readable matcher prompt (W1B_6).
            const dbNeighbors = rawNeighbors.filter((n) => !n.FromInRun && !run.CreatedConceptIDs.Has(n.Seed.ConceptID));
            const readableDB = dbNeighbors.length > 0
                ? await FilterReadableConcepts(section, dbNeighbors.map((n) => n.Seed), overlayConfig, run, store, context)
                : [];
            const readableByID = new UUIDMap<ExistingGraphConceptSeed>(readableDB.map((c) => [c.ConceptID, c] as const));

            // D68(b) + D63 (Finding 172): NEVER drop solely on similarity score and NEVER mix unreadable rejected
            // neighbors into the readable matcher prompt. Run a separate isolated matcher decision strictly against
            // unreadable rejected neighbor(s) (bounded by matchTopK); only a non-distinct verdict suppresses writes.
            const unreadableRejectedScored: Array<{ Seed: ExistingGraphConceptSeed; Score: number }> = [];
            for (const neighbor of rawNeighbors) {
                if (unreadableRejectedScored.length >= matchTopK) {
                    break;
                }
                if (
                    neighbor.Score >= matchMinScore &&
                    allRejectedNeighbors.Has(neighbor.Seed.ConceptID) &&
                    !neighbor.FromInRun &&
                    !run.CreatedConceptIDs.Has(neighbor.Seed.ConceptID) &&
                    !readableByID.Has(neighbor.Seed.ConceptID)
                ) {
                    unreadableRejectedScored.push({ Seed: neighbor.Seed, Score: neighbor.Score });
                }
            }
            if (unreadableRejectedScored.length > 0) {
                if (haltReason || isAborted()) {
                    return;
                }
                const offeredUnreadableRejected = toMatcherCandidates(unreadableRejectedScored, allRejectedNeighbors);
                let isolatedRes: InvokeMatcherOutcome;
                try {
                    isolatedRes = await invokeConceptResolutionModel({
                        Candidate: candidate,
                        OfferedNeighbors: offeredUnreadableRejected,
                        SectionContext: sectionContext,
                        OverlayConfig: overlayConfig,
                        Run: run,
                        Context: context,
                        CostTracker: costTracker,
                        SpendKey: spendKey,
                        SpendBudget: spendBudget,
                        ResolutionModel: resolutionModel,
                        SectionID: section.SectionID,
                        IsIsolatedRejectedCheck: true,
                    });
                } catch (err) {
                    if (isAborted()) {
                        setHaltReason(err instanceof Error ? err.message : String(err));
                        throw err;
                    }
                    const budgetReason = checkMatcherBudgetProblem(candidate.Name, run, costTracker, spendKey, overlayConfig.MaxCostPerRunUSD);
                    if (budgetReason) {
                        setHaltReason(budgetReason);
                        resolvedByIndex.set(index, { Kind: 'halt', Reason: budgetReason });
                        return;
                    }
                    // Finding 179 (D50): isolated rejected-concept check failure MUST fail CLOSED uniformly as "not written".
                    resolvedByIndex.set(index, {
                        Kind: 'dropped',
                        Vector: candidateVector,
                        AdminLog: `[CanonAdmin][D68] section '${section.SectionID}': concept '${candidate.Name}' not written (isolated rejected-concept check threw: ${err instanceof Error ? err.message : String(err)}).`,
                    });
                    return;
                }
                if (!isolatedRes.Ok || !isolatedRes.Verdict) {
                    if (isolatedRes.Halted || run.CostUnknown || costTracker.IsCostUnknown?.(spendKey) || run.StoppedAtCostCap) {
                        const reason = isolatedRes.Reason ?? `Concept resolution failed for '${candidate.Name}'`;
                        setHaltReason(reason);
                        resolvedByIndex.set(index, { Kind: 'halt', Reason: reason });
                        return;
                    }
                    // Finding 179 (D50): invalid verdict in the isolated check fails CLOSED uniformly as "not written".
                    resolvedByIndex.set(index, {
                        Kind: 'dropped',
                        Vector: candidateVector,
                        AdminLog: `[CanonAdmin][D68] section '${section.SectionID}': concept '${candidate.Name}' not written (isolated rejected-concept check returned invalid verdict: ${isolatedRes.Reason ?? 'invalid matcher verdict'}).`,
                    });
                    return;
                }
                if (isolatedRes.Verdict.Decision !== 'distinct' && isolatedRes.Verdict.MatchedConceptID) {
                    resolvedByIndex.set(index, {
                        Kind: 'dropped',
                        Vector: candidateVector,
                        MatchedRejectedID: isolatedRes.Verdict.MatchedConceptID,
                        AdminLog: `[CanonAdmin][D68] section '${section.SectionID}': concept '${candidate.Name}' not written (isolated matcher verdict '${isolatedRes.Verdict.Decision}' against unreadable rejected concept '${isolatedRes.Verdict.MatchedConceptID}').`,
                    });
                    return;
                }
            }

            const readableScored: Array<{ Seed: ExistingGraphConceptSeed; Score: number }> = [];
            for (const neighbor of rawNeighbors) {
                if (readableScored.length >= matchTopK) {
                    break;
                }
                if (neighbor.FromInRun || run.CreatedConceptIDs.Has(neighbor.Seed.ConceptID)) {
                    readableScored.push({ Seed: neighbor.Seed, Score: neighbor.Score });
                } else {
                    const readableSeed = readableByID.Get(neighbor.Seed.ConceptID);
                    if (readableSeed) {
                        readableScored.push({ Seed: readableSeed, Score: neighbor.Score });
                    }
                }
            }

            // Zero readable neighbors above threshold -> distinct without spending a matcher LLM call.
            if (readableScored.length === 0) {
                resolvedByIndex.set(index, { Kind: 'keep', Vector: candidateVector });
                return;
            }

            if (haltReason || isAborted()) {
                return;
            }
            const neighborSeeds = readableScored.map((n) => n.Seed);
            const offeredForMatcher = toMatcherCandidates(readableScored, allRejectedNeighbors);
            let readableRes: InvokeMatcherOutcome;
            try {
                readableRes = await invokeConceptResolutionModel({
                    Candidate: candidate,
                    OfferedNeighbors: offeredForMatcher,
                    SectionContext: sectionContext,
                    OverlayConfig: overlayConfig,
                    Run: run,
                    Context: context,
                    CostTracker: costTracker,
                    SpendKey: spendKey,
                    SpendBudget: spendBudget,
                    ResolutionModel: resolutionModel,
                    SectionID: section.SectionID,
                    IsIsolatedRejectedCheck: false,
                });
            } catch (err) {
                setHaltReason(err instanceof Error ? err.message : String(err));
                throw err;
            }
            if (!readableRes.Ok || !readableRes.Verdict) {
                const reason = readableRes.Reason ?? `Concept resolution failed for '${candidate.Name}'`;
                setHaltReason(reason);
                resolvedByIndex.set(index, { Kind: 'halt', Reason: reason });
                return;
            }

            const verdict = readableRes.Verdict;
            const neighborByID = new UUIDMap<ExistingGraphConceptSeed>();
            for (const n of neighborSeeds) {
                neighborByID.Set(n.ConceptID, n);
            }
            const matchedSeed = verdict.MatchedConceptID ? (neighborByID.Get(verdict.MatchedConceptID) ?? null) : null;

            if (verdict.Decision === 'distinct' || !matchedSeed) {
                resolvedByIndex.set(index, { Kind: 'keep', Vector: candidateVector });
                return;
            }

            resolvedByIndex.set(index, {
                Kind: 'verdict',
                Vector: candidateVector,
                Verdict: verdict,
                MatchedSeed: matchedSeed,
                IsMatchedRejected: allRejectedNeighbors.Has(matchedSeed.ConceptID),
            });
        },
        { ShouldStop: () => Boolean(haltReason || isAborted()) },
    );

    if (spendBudget.MaxObservedCallCostUSD > 0) {
        run.MatcherEstimatedCallCostUSD = Math.max(run.MatcherEstimatedCallCostUSD ?? 0, spendBudget.MaxObservedCallCostUSD);
    }
    if (haltReason) {
        return failMatch(haltReason);
    }

    // 3. Apply all verdicts sequentially in exact input candidate order so edges, concepts, and
    //    rejected reasons remain completely deterministic regardless of async completion order.
    const recordRejectedCandidate = (candidateName: string, matchedConceptID: string | undefined, adminLog: string): void => {
        workingEdges = dropEdgesForConcept(workingEdges, candidateName, matchedConceptID);
        rejectedReasons.push(FormatConceptNotWrittenReason(candidateName));
        droppedNotWrittenCount++;
        LogStatus(adminLog);
    };
    for (let index = 0; index < inputConcepts.length; index++) {
        const candidate = inputConcepts[index];
        if (candidate.ExistingConceptID) {
            if (preBoundRejected.Has(candidate.ExistingConceptID)) {
                recordRejectedCandidate(candidate.Name, candidate.ExistingConceptID, `[CanonAdmin][D68] section '${section.SectionID}': pre-bound concept '${candidate.Name}' not written (matched rejected concept '${candidate.ExistingConceptID}').`);
                continue;
            }
            outConcepts.push(candidate);
            continue;
        }

        const resolved = resolvedByIndex.get(index);
        if (!resolved) continue;
        if (resolved.Kind === 'halt') return failMatch(resolved.Reason);
        conceptVectorsByName.set(nameKey(candidate.Name), resolved.Vector);

        if (resolved.Kind === 'dropped') {
            recordRejectedCandidate(candidate.Name, resolved.MatchedRejectedID, resolved.AdminLog);
            continue;
        }
        if (resolved.Kind === 'keep') {
            outConcepts.push(candidate);
            continue;
        }

        const { Verdict: verdict, MatchedSeed: matchedSeed, IsMatchedRejected: isMatchedRejected } = resolved;
        if (isMatchedRejected) {
            // D68 + Finding 172: ANY match verdict (same, broader, narrower, conflicts) against a Rejected concept
            // drops the candidate AND ALL touching edges with the identical generic author-visible outcome.
            recordRejectedCandidate(candidate.Name, matchedSeed.ConceptID, `[CanonAdmin][D68] section '${section.SectionID}': concept '${candidate.Name}' not written (matcher verdict '${verdict.Decision}' against readable rejected concept '${matchedSeed.ConceptID}').`);
            continue;
        }

        if (verdict.Decision === 'same') {
            // Active concept match (finding 108): edges only, no new row, existing untouched.
            extraBoundConcepts.push(matchedSeed);
            const isDifferentSurfaceName = isNovelSurfaceName(candidate.Name, matchedSeed);
            outConcepts.push({
                ...candidate,
                ExistingConceptID: matchedSeed.ConceptID,
                ExistingStatus: matchedSeed.Status,
            });
            workingEdges = rewriteEdgesForSameMatch(
                workingEdges,
                candidate.Name,
                matchedSeed.ConceptID,
                isDifferentSurfaceName ? candidate.Name : null,
            );
            continue;
        }

        if (verdict.Decision === 'broader') {
            extraBoundConcepts.push(matchedSeed);
            outConcepts.push(candidate);
            workingEdges.push({
                EdgeTypeName: 'BroaderThan',
                SourceEntityName: 'MJ: Graph Concepts',
                SourceRecordID: `concept:${candidate.Name}`,
                TargetEntityName: 'MJ: Graph Concepts',
                TargetRecordID: matchedSeed.ConceptID,
                Weight: HIERARCHY_EDGE_WEIGHT,
                Confidence: verdict.Confidence,
                Origin: 'Inferred',
                Description: verdict.Reason,
            });
            continue;
        }

        if (verdict.Decision === 'narrower') {
            extraBoundConcepts.push(matchedSeed);
            outConcepts.push({
                ...candidate,
                ParentConceptName: matchedSeed.Name,
            });
            // NarrowerThan is retired / provider-only (AllowStored = false): store canonical BroaderThan (broader -> narrower).
            workingEdges.push({
                EdgeTypeName: 'BroaderThan',
                SourceEntityName: 'MJ: Graph Concepts',
                SourceRecordID: matchedSeed.ConceptID,
                TargetEntityName: 'MJ: Graph Concepts',
                TargetRecordID: `concept:${candidate.Name}`,
                Weight: HIERARCHY_EDGE_WEIGHT,
                Confidence: verdict.Confidence,
                Origin: 'Inferred',
                Description: verdict.Reason,
            });
            continue;
        }

        // verdict.Decision === 'conflicts' (D37): never mutate matched concept; write proposed Contradicts edge(s).
        extraBoundConcepts.push(matchedSeed);
        workingEdges.push({
            EdgeTypeName: 'Contradicts',
            SourceEntityName: 'MJ: Graph Concepts',
            SourceRecordID: matchedSeed.ConceptID,
            TargetEntityName: 'MJ: Content Item Chunks',
            TargetRecordID: section.SectionID,
            Weight: CONTRADICTS_EDGE_WEIGHT,
            Confidence: verdict.Confidence,
            Origin: 'Inferred',
            Description: verdict.Reason,
        });
        if (nameKey(candidate.Name) !== nameKey(matchedSeed.Name)) {
            outConcepts.push(candidate);
            workingEdges.push({
                EdgeTypeName: 'Contradicts',
                SourceEntityName: 'MJ: Graph Concepts',
                SourceRecordID: `concept:${candidate.Name}`,
                TargetEntityName: 'MJ: Graph Concepts',
                TargetRecordID: matchedSeed.ConceptID,
                Weight: CONTRADICTS_EDGE_WEIGHT,
                Confidence: verdict.Confidence,
                Origin: 'Inferred',
                Description: verdict.Reason,
            });
        } else {
            // Same name but conflicting claim in this section: do not duplicate the concept row.
            droppedSameNameConflictCount++;
            workingEdges = dropEdgesForConcept(workingEdges, candidate.Name);
        }
    }

    return {
        Failed: false,
        FailureReasons: [],
        Concepts: outConcepts,
        Edges: workingEdges,
        ExtraBoundConcepts: extraBoundConcepts,
        ConceptVectorsByName: conceptVectorsByName,
        Notices: notices,
        RejectedReasons: rejectedReasons,
        DroppedNotWrittenCount: droppedNotWrittenCount,
        DroppedSameNameConflictCount: droppedSameNameConflictCount,
        CostCapOvershootUSD: getOvershootUSD(),
    };
}

// ─── Private Helpers ──────────────────────────────────────────────────────────

type UnresolvedCandidateOutcome =
    | { readonly Kind: 'halt'; readonly Reason: string }
    | { readonly Kind: 'dropped'; readonly Vector: number[]; readonly MatchedRejectedID?: string; readonly AdminLog: string }
    | { readonly Kind: 'keep'; readonly Vector: number[] }
    | {
          readonly Kind: 'verdict';
          readonly Vector: number[];
          readonly Verdict: ValidatedConceptMatchVerdict;
          readonly MatchedSeed: ExistingGraphConceptSeed;
          readonly IsMatchedRejected: boolean;
      };

function formatSpendHaltMessage(kind: 'unknown_cost' | 'cost_cap' | 'aborted', candidateName: string, maxCostPerRunUSD: number): string {
    if (kind === 'unknown_cost') return `Concept resolution for '${candidateName}' halted because a model call had unknown cost`;
    if (kind === 'cost_cap') return `Concept resolution for '${candidateName}' halted at cost cap ($${maxCostPerRunUSD.toFixed(4)} USD)`;
    return `Concept resolution for '${candidateName}' halted due to cancellation`;
}

function checkMatcherBudgetProblem(candidateName: string, run: ExtractionRunState, costTracker: GraphExtractionCostTracker, spendKey: string, maxCostPerRunUSD: number): string | null {
    if (run.CostUnknown || costTracker.IsCostUnknown?.(spendKey)) {
        run.CostUnknown = true;
        return formatSpendHaltMessage('unknown_cost', candidateName, maxCostPerRunUSD);
    }
    if (run.StoppedAtCostCap || costTracker.GetSpend(spendKey) >= maxCostPerRunUSD) {
        run.StoppedAtCostCap = true;
        return formatSpendHaltMessage('cost_cap', candidateName, maxCostPerRunUSD);
    }
    return null;
}

function toMatcherCandidates(
    scored: readonly { Seed: ExistingGraphConceptSeed; Score: number }[],
    rejectedIDs: UUIDSet,
): ConceptMatchCandidateInput[] {
    return scored.map(({ Seed, Score }) => ({
        ConceptID: Seed.ConceptID,
        Name: Seed.Name,
        ConceptType: Seed.ConceptType,
        Synonyms: Seed.Synonyms ?? [],
        Description: Seed.Description ?? null,
        Specification: Seed.Specification ?? null,
        Status: rejectedIDs.Has(Seed.ConceptID) ? 'Rejected' : (Seed.Status ?? 'Proposed'),
        SimilarityScore: Score,
    }));
}

interface InvokeMatcherParams {
    readonly Candidate: SynthesizedGraphConcept;
    readonly OfferedNeighbors: readonly ConceptMatchCandidateInput[];
    readonly SectionContext: string;
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly Run: ExtractionRunState;
    readonly Context: StageContext;
    readonly CostTracker: GraphExtractionCostTracker;
    readonly SpendKey: string;
    readonly SpendBudget: ConcurrentSpendBudget;
    readonly ResolutionModel: IConceptResolutionModel;
    readonly SectionID: string;
    readonly IsIsolatedRejectedCheck: boolean;
}

interface InvokeMatcherOutcome {
    readonly Ok: boolean;
    readonly Halted?: boolean;
    readonly Verdict?: ValidatedConceptMatchVerdict;
    readonly Reason?: string;
}

function mapSpendHaltReason(kind: 'aborted' | 'unknown_cost' | 'cost_cap', candidateName: string, run: ExtractionRunState, maxCostPerRunUSD: number): string {
    if (kind === 'unknown_cost') run.CostUnknown = true;
    else if (kind === 'cost_cap') run.StoppedAtCostCap = true;
    return formatSpendHaltMessage(kind, candidateName, maxCostPerRunUSD);
}

async function invokeConceptResolutionModel(params: InvokeMatcherParams): Promise<InvokeMatcherOutcome> {
    const { Candidate: candidate, OfferedNeighbors: offered, SectionContext: sectionContext, OverlayConfig: overlayConfig, Run: run, Context: context, CostTracker: costTracker, SpendKey: spendKey, SpendBudget: spendBudget, ResolutionModel: resolutionModel, SectionID: sectionID, IsIsolatedRejectedCheck: isIsolated } = params;
    const reservation = await spendBudget.AcquireReservation(context.Signal);
    if (reservation.Kind !== 'acquired') {
        return { Ok: false, Halted: true, Reason: mapSpendHaltReason(reservation.Kind, candidate.Name, run, overlayConfig.MaxCostPerRunUSD) };
    }

    let observedCostUSD: number | null | undefined;
    const recordObservedCall = (costUSD: number | null | undefined): void => {
        observedCostUSD = costUSD;
        run.ModelCallCount++;
        recordMatcherSpend(costUSD, run, costTracker, spendKey);
    };
    let modelRes: ConceptResolutionModelResponse;
    try {
        modelRes = await resolutionModel.ResolveConcept({
            Candidate: candidate,
            OfferedNeighbors: offered,
            SectionContext: sectionContext,
            OverlayConfig: overlayConfig,
            ContextUser: context.ContextUser,
            Provider: context.Provider,
            Signal: context.Signal,
            ...(isIsolated ? { IsIsolatedRejectedCheck: true } : {}),
        });
        recordObservedCall(modelRes.CostUSD);
    } catch (err) {
        if ((err instanceof GraphModelExtractionError || err instanceof TransientGraphModelExtractionError) && (err.CostUSD !== undefined || err.PromptRunID !== null)) {
            recordObservedCall(err.CostUSD);
        }
        throw err;
    } finally {
        reservation.Release(observedCostUSD);
    }

    const validated = ValidateConceptMatchPayload(modelRes.RawPayload, offered);
    if (!validated.Valid || !validated.Verdict) {
        if (isIsolated) {
            LogStatus(
                `[CanonAdmin][D68] section '${sectionID}': isolated rejected-concept resolution failed validation for '${candidate.Name}': ${validated.Error ?? 'invalid matcher verdict'}`,
            );
            return { Ok: false, Reason: `Concept resolution for '${candidate.Name}': invalid matcher verdict` };
        }
        return { Ok: false, Reason: `Concept resolution for '${candidate.Name}': ${validated.Error ?? 'invalid matcher verdict'}` };
    }
    return { Ok: true, Verdict: validated.Verdict };
}

function nameKey(name: string): string {
    return name.trim().toLowerCase();
}

function recordMatcherSpend(costUSD: number | null | undefined, run: ExtractionRunState, costTracker: GraphExtractionCostTracker, spendKey: string): void {
    // Finding 106: a resolved model call with null or undefined cost is unknown, never 0.
    if (costUSD === null || costUSD === undefined) {
        run.CostUnknown = true;
        costTracker.MarkCostUnknown?.(spendKey);
        return;
    }
    costTracker.AddSpend(spendKey, costUSD);
}

function isNovelSurfaceName(candidateName: string, matched: ExistingGraphConceptSeed): boolean {
    const target = nameKey(candidateName);
    if (nameKey(matched.Name) === target) return false;
    return !(matched.Synonyms ?? []).some((s) => nameKey(s) === target);
}

function matchesPlaceholder(endpointID: string, conceptName: string): boolean {
    return endpointID.startsWith('concept:') && nameKey(endpointID.slice('concept:'.length)) === nameKey(conceptName);
}

function dropEdgesForConcept(edges: readonly SynthesizedGraphEdge[], conceptName: string, conceptID?: string): SynthesizedGraphEdge[] {
    return edges.filter((edge) => {
        const srcMatches = matchesPlaceholder(edge.SourceRecordID, conceptName) || (conceptID ? UUIDsEqual(edge.SourceRecordID, conceptID) : false);
        const tgtMatches = matchesPlaceholder(edge.TargetRecordID, conceptName) || (conceptID ? UUIDsEqual(edge.TargetRecordID, conceptID) : false);
        return !srcMatches && !tgtMatches;
    });
}

function isSelfLoopEdge(edge: SynthesizedGraphEdge): boolean {
    if (edge.SourceEntityName.trim().toLowerCase() !== edge.TargetEntityName.trim().toLowerCase()) return false;
    return UUIDsEqual(edge.SourceRecordID, edge.TargetRecordID) || edge.SourceRecordID.trim().toLowerCase() === edge.TargetRecordID.trim().toLowerCase();
}

function rewriteEdgesForSameMatch(
    edges: readonly SynthesizedGraphEdge[],
    candidateName: string,
    matchedConceptID: string,
    proposedSynonym: string | null,
): SynthesizedGraphEdge[] {
    const rewritten: SynthesizedGraphEdge[] = [];
    for (const edge of edges) {
        const srcIsCandidate = matchesPlaceholder(edge.SourceRecordID, candidateName);
        const tgtIsCandidate = matchesPlaceholder(edge.TargetRecordID, candidateName);
        const nextEdge: SynthesizedGraphEdge =
            !srcIsCandidate && !tgtIsCandidate
                ? edge
                : (() => {
                      const isProvenanceEdge = edge.EdgeTypeName === 'SourcedFrom' || edge.EdgeTypeName === 'Mentions';
                      const attributes =
                          proposedSynonym && isProvenanceEdge
                              ? { ...(edge.Attributes ?? {}), [PROPOSED_SYNONYM_ATTRIBUTE_KEY]: proposedSynonym }
                              : edge.Attributes;
                      return {
                          ...edge,
                          SourceRecordID: srcIsCandidate ? matchedConceptID : edge.SourceRecordID,
                          TargetRecordID: tgtIsCandidate ? matchedConceptID : edge.TargetRecordID,
                          ...(attributes ? { Attributes: attributes } : {}),
                      };
                  })();
        // Finding 156: drop self-loop edges produced when a same-concept merge collapses endpoints onto one concept ID.
        if (isSelfLoopEdge(nextEdge)) {
            continue;
        }
        rewritten.push(nextEdge);
    }
    return rewritten;
}
