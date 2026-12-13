/**
 * @fileoverview Types, pure prompt-run metrics computation, pure samplers, and response parsers
 * for {@link CanonDreamingCycleService}.
 *
 * @module @memberjunction/ai-agents
 */

import type {
    CanonProposalSourceInput,
    CanonProposalTrustCeiling,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentNoteEntity,
    MJAIAgentRunEntity,
    ProposalJsonObject,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { MonotonicTrustCeilingVerdict } from './CanonVerificationRouter';
import {
    ExtractLearningPromptRunCostUSD,
    RoundCostUSD,
    type LearningPromptRunSnapshot,
    type LearningPromptRunnerFactory,
} from './CanonLearningPromptUtils';

/** Managed prompt name executed to synthesize dreaming candidates. */
export const CANON_DREAMING_SYNTHESIZER_PROMPT_NAME = 'Canon Dreaming Synthesizer';
/** Managed prompt name executed as the independent cold falsifier (D33). */
export const CANON_DREAMING_FALSIFIER_PROMPT_NAME = 'Canon Dreaming Cold Falsifier';

export const DEFAULT_DREAMING_MAX_SAMPLES = 10; // Bounds per-cycle sample count

/** A single sampled juxtaposition batch fed into the dreaming synthesizer. */
export interface DreamingSamplePair {
    readonly SamplerStrategy: Extract<
        MJAIAgentLearningCycleProposalEntity['SamplerStrategy'],
        'Distant Note Pair' | 'Graph Bridge Walk' | 'Failed Run Cluster'
    >;
    readonly Key: string;
    readonly Summary: string;
    readonly Sources: readonly CanonProposalSourceInput[];
}

/** Allowed proposal types emitted by dreaming synthesis. */
export type DreamingProposalType = Extract<
    MJAIAgentLearningCycleProposalEntity['ProposalType'],
    'Create Note' | 'Supersede Notes' | 'Draft Skill' | 'Create Graph Edge' | 'Revise Concept'
>;

const ALLOWED_DREAMING_PROPOSAL_TYPES: ReadonlySet<string> = new Set<DreamingProposalType>([
    'Create Note',
    'Supersede Notes',
    'Draft Skill',
    'Create Graph Edge',
    'Revise Concept',
]);

const ALLOWED_FALSIFIER_VERDICTS: ReadonlySet<string> = new Set<
    NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']>
>(['Passed', 'Needs Scope Narrowing', 'Rejected']);

/** Raw candidate produced by dreaming synthesis for one sample pair. */
export interface DreamSynthesizedCandidate {
    readonly ProposalType: DreamingProposalType;
    readonly Title: string;
    readonly Claim: string;
    readonly Rationale: string;
    readonly ProblemKey: string;
    readonly TestablePrediction?: string | null;
    readonly SourceTrustCeiling?: CanonProposalTrustCeiling;
    readonly Sources?: readonly CanonProposalSourceInput[];
    readonly ProposedPayload: ProposalJsonObject;
    readonly AppliedNoteID?: string | null;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly GraphID?: string | null;
}

/** Aggregated cost, model, and prompt-run provenance computed from `MJ: AI Prompt Runs`. */
export interface DreamingPromptRunMetrics {
    readonly TotalCostUSD: number;
    readonly HasUnknownCost: boolean;
    readonly ProposingModelID: string | null;
    readonly FalsifierModelID: string | null;
    readonly PromptRunIDs: readonly string[];
}

/** Input to {@link CanonDreamingCycleService.RunCycle}. */
export interface RunDreamingCycleInput {
    readonly AgentID: string;
    readonly CompanyID?: string | null;
    /** Optional single-user scope for DB note sampling. When omitted, only shared notes (`UserID IS NULL`) are sampled to prevent cross-user private note leakage. */
    readonly UserID?: string | null;
    readonly ExecutedByAgentRunID?: string | null;
    /** Optional tighter per-run USD cost cap; cannot exceed host `MaxDreamCycleCostUSD`. */
    readonly MaxCostUSD?: number;
    /** Minimum gate probability required to keep a candidate (default `0.6`, matching `MEMORY_NOTE_MIN_PROBABILITY`). */
    readonly MinGateProbability?: number;
    /** Optional pre-sampled juxtaposition items (used by deterministic fixtures or custom samplers). */
    readonly Samples?: readonly DreamingSamplePair[];
    /** Maximum samples to synthesize per cycle when sampling from DB (default `10`). */
    readonly MaxSamples?: number;
    /** Optional tighter per-entity DB sample scan row cap; cannot exceed host `MaxDreamSampleScanRows`. */
    readonly MaxSampleScanRows?: number;
    /** Optional AI Configuration ID passed to managed prompt execution. */
    readonly AIConfigurationID?: string | null;
    /** Optional explicit proposer/synthesizer model ID override. */
    readonly ProposerModelID?: string | null;
    /** Optional explicit cold-falsifier model ID override (must differ from proposer per D33). */
    readonly FalsifierModelID?: string | null;
    /** When `true`, skips the cold-falsifier gate (defaults to `false` so independent D33 falsification runs). */
    readonly SkipFalsifier?: boolean;
    /** Optional `AIPromptRunner` factory for unit tests; defaults to `new AIPromptRunner()`. */
    readonly PromptRunnerFactory?: LearningPromptRunnerFactory;
    readonly RequestForUserID?: string | null;
    /** When true, skips persisting the learning cycle and proposal rows to the DB (unit tests / dry-runs). */
    readonly DryRun?: boolean;
}

/** Per-candidate record produced during a dreaming cycle. */
export interface DreamingCandidateOutcome {
    readonly Title: string;
    readonly ProblemKey: string;
    readonly Kept: boolean;
    readonly FilterReason?: string;
    readonly TrustCeiling: MonotonicTrustCeilingVerdict;
    readonly ProposalID: string | null;
    readonly PromptRunIDs: readonly string[];
}

/** Aggregate result returned by {@link CanonDreamingCycleService.RunCycle}. */
export interface RunDreamingCycleResult {
    readonly Executed: boolean;
    readonly SkippedReason?: string;
    readonly LearningCycleID: string | null;
    readonly SamplesProcessed: number;
    readonly ProposalsGenerated: number;
    readonly ProposalsFilteredOut: number;
    readonly TotalCostUSD: number;
    readonly MaxCostUSD: number;
    readonly StoppedAtCostCap: boolean;
    readonly StoppedForUnknownCost: boolean;
    readonly SampleScanLimitHit: boolean;
    readonly MaxSampleScanRows: number;
    readonly CapsHit: readonly string[];
    readonly PromptRunIDs: readonly string[];
    readonly Outcomes: readonly DreamingCandidateOutcome[];
}

interface RawSynthesizerCandidateJson {
    proposalType?: string;
    ProposalType?: string;
    title?: string;
    Title?: string;
    claim?: string;
    Claim?: string;
    rationale?: string;
    Rationale?: string;
    problemKey?: string;
    ProblemKey?: string;
    testablePrediction?: string | null;
    TestablePrediction?: string | null;
    proposedPayload?: ProposalJsonObject;
    ProposedPayload?: ProposalJsonObject;
    graphId?: string | null;
    GraphID?: string | null;
}

interface RawSynthesizerPayload {
    candidates?: RawSynthesizerCandidateJson[];
    Candidates?: RawSynthesizerCandidateJson[];
}

interface RawFalsifierPayload {
    verdict?: string;
    Verdict?: string;
    critique?: string;
    Critique?: string;
    gateProbability?: number;
    GateProbability?: number;
}

export type NoteSampleRow = Pick<
    MJAIAgentNoteEntity,
    'ID' | 'Type' | 'Note' | 'Status' | 'SourceConversationID'
>;
export type FailedRunRow = Pick<MJAIAgentRunEntity, 'ID' | 'ErrorMessage' | 'Status'>;

/**
 * Single authoritative cost, model, and prompt-run ID computation function for
 * {@link CanonDreamingCycleService}. Reads spend and model attribution strictly from executed
 * `MJ: AI Prompt Runs` records (fail-closed on unknown cost per A2).
 */
export function ComputeDreamingPromptRunMetrics(
    runs: ReadonlyArray<{
        readonly Role: 'Synthesizer' | 'Falsifier';
        readonly PromptRun: LearningPromptRunSnapshot | undefined;
    }>,
): DreamingPromptRunMetrics {
    let totalCostUSD = 0;
    let hasUnknownCost = false;
    let proposingModelId: string | null = null;
    let falsifierModelId: string | null = null;
    const promptRunIds: string[] = [];

    for (const entry of runs) {
        const pr = entry.PromptRun;
        const runId = pr?.ID?.trim();
        if (runId) {
            promptRunIds.push(runId);
        }
        const modelId = pr?.ModelID?.trim() || null;
        if (entry.Role === 'Synthesizer' && modelId && !proposingModelId) {
            proposingModelId = modelId;
        }
        if (entry.Role === 'Falsifier' && modelId && !falsifierModelId) {
            falsifierModelId = modelId;
        }
        const cost = ExtractLearningPromptRunCostUSD(pr);
        if (cost === null) {
            hasUnknownCost = true;
        } else {
            totalCostUSD = RoundCostUSD(totalCostUSD + cost);
        }
    }

    return {
        TotalCostUSD: totalCostUSD,
        HasUnknownCost: hasUnknownCost,
        ProposingModelID: proposingModelId,
        FalsifierModelID: falsifierModelId,
        PromptRunIDs: promptRunIds,
    };
}

/**
 * Pure sampler pairing active notes from distinct types/conversations for dreaming juxtaposition.
 */
export function BuildDistantNotePairs(
    notes: readonly NoteSampleRow[],
    maxPairs: number = DEFAULT_DREAMING_MAX_SAMPLES,
): DreamingSamplePair[] {
    const pairs: DreamingSamplePair[] = [];
    for (let i = 0; i < notes.length && pairs.length < maxPairs; i++) {
        for (let j = i + 1; j < notes.length && pairs.length < maxPairs; j++) {
            const a = notes[i];
            const b = notes[j];
            const sameConv =
                Boolean(a.SourceConversationID) &&
                Boolean(b.SourceConversationID) &&
                UUIDsEqual(a.SourceConversationID!, b.SourceConversationID!);
            if (sameConv && a.Type === b.Type) {
                continue;
            }
            const trustA = a.Status === 'Active' ? 'Verified Active' : 'Provisional User';
            const trustB = b.Status === 'Active' ? 'Verified Active' : 'Provisional User';
            pairs.push({
                SamplerStrategy: 'Distant Note Pair',
                Key: `note-pair:${a.ID}:${b.ID}`,
                Summary: `[${a.Type}] ${(a.Note ?? '').slice(0, 200)} <-> [${b.Type}] ${(b.Note ?? '').slice(0, 200)}`,
                Sources: [
                    { Kind: 'Note', NoteID: a.ID, Role: 'Supporting Note', TrustTier: trustA },
                    { Kind: 'Note', NoteID: b.ID, Role: 'Supporting Note', TrustTier: trustB },
                ],
            });
        }
    }
    return pairs;
}

/**
 * Pure sampler clustering failed agent runs by normalized error prefix.
 */
export function BuildFailedRunClusters(
    runs: readonly FailedRunRow[],
    maxClusters: number = DEFAULT_DREAMING_MAX_SAMPLES,
): DreamingSamplePair[] {
    const bySig = new Map<string, FailedRunRow[]>();
    for (const run of runs) {
        const sig = (run.ErrorMessage ?? 'unknown-failure').trim().toLowerCase().slice(0, 100);
        const list = bySig.get(sig) ?? [];
        list.push(run);
        bySig.set(sig, list);
    }
    const clusters: DreamingSamplePair[] = [];
    for (const [sig, group] of bySig.entries()) {
        if (group.length < 2) continue;
        clusters.push({
            SamplerStrategy: 'Failed Run Cluster',
            Key: `failed-cluster:${sig.slice(0, 48)}`,
            Summary: `${group.length} failed runs sharing signature: ${sig}`,
            Sources: group.map((r) => ({
                Kind: 'AgentRun' as const,
                AgentRunID: r.ID,
                Role: 'Failed Run' as const,
                TrustTier: 'Verified Active' as const,
            })),
        });
        if (clusters.length >= maxClusters) break;
    }
    return clusters;
}

export function NormalizeDreamingSynthesizerCandidates(
    rawPayload: Record<string, unknown>,
    sampleKey: string,
): DreamSynthesizedCandidate[] {
    const typed = rawPayload as RawSynthesizerPayload;
    const rawList = Array.isArray(typed.candidates)
        ? typed.candidates
        : Array.isArray(typed.Candidates)
          ? typed.Candidates
          : [];
    const out: DreamSynthesizedCandidate[] = [];
    for (let i = 0; i < rawList.length; i++) {
        const item = rawList[i];
        if (!item || typeof item !== 'object') continue;
        const rawType = (item.proposalType ?? item.ProposalType ?? 'Create Note').trim();
        const proposalType: DreamingProposalType = ALLOWED_DREAMING_PROPOSAL_TYPES.has(rawType)
            ? (rawType as DreamingProposalType)
            : 'Create Note';
        const title = (item.title ?? item.Title ?? '').trim();
        const claim = (item.claim ?? item.Claim ?? '').trim();
        const rationale = (item.rationale ?? item.Rationale ?? '').trim();
        const problemKey = (item.problemKey ?? item.ProblemKey ?? `${sampleKey}:cand-${i + 1}`).trim();
        if (!title || !claim || !rationale) continue;
        const payloadCandidate = item.proposedPayload ?? item.ProposedPayload;
        const proposedPayload: ProposalJsonObject =
            payloadCandidate && typeof payloadCandidate === 'object' && !Array.isArray(payloadCandidate)
                ? payloadCandidate
                : { note: claim, type: 'Strategy' };
        out.push({
            ProposalType: proposalType,
            Title: title,
            Claim: claim,
            Rationale: rationale,
            ProblemKey: problemKey,
            TestablePrediction: item.testablePrediction ?? item.TestablePrediction ?? null,
            ProposedPayload: proposedPayload,
            GraphID: item.graphId ?? item.GraphID ?? null,
        });
    }
    return out;
}

export function ParseDreamingFalsifierVerdict(
    raw: Record<string, unknown>,
): {
    readonly Verdict: NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']>;
    readonly Critique: string;
    readonly GateProbability: number | null;
} {
    const typed = raw as RawFalsifierPayload;
    const rawVerdict = (typed.verdict ?? typed.Verdict ?? '').trim();
    const verdict: NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']> =
        ALLOWED_FALSIFIER_VERDICTS.has(rawVerdict)
            ? (rawVerdict as NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']>)
            : 'Rejected';
    const critique = (typed.critique ?? typed.Critique ?? '').trim();
    const rawProb = typed.gateProbability ?? typed.GateProbability;
    const gateProbability =
        typeof rawProb === 'number' && Number.isFinite(rawProb) && rawProb >= 0 && rawProb <= 1
            ? rawProb
            : null;
    return { Verdict: verdict, Critique: critique, GateProbability: gateProbability };
}
