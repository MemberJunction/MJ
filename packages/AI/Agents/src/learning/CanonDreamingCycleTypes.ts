/**
 * @fileoverview Types, pure prompt-run metrics computation, pure samplers, and response parsers
 * for {@link CanonDreamingCycleService}.
 *
 * @module @memberjunction/ai-agents
 */

import crypto from 'node:crypto';
import type { UserInfo } from '@memberjunction/core';
import type {
    CanonProposalSourceInput,
    CanonProposalTrustCeiling,
    MJAIAgentLearningCycleEntity,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentNoteEntity,
    MJAIAgentRunEntity,
    ProposalJsonObject,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { CanonGovernanceError } from '../canon/CanonGovernanceError';
import {
    FormatDreamingScanCursor,
    FormatFailedSampleAttempts,
    FormatNoteContentHashes,
    NormalizeDreamingNoteScopeKey,
    ParseDreamingScanCursor,
    ParseFailedSampleAttempts,
    ParseNoteContentHashes,
} from './CanonDreamingD61Screener';

export { FormatDreamingScanCursor, ParseDreamingScanCursor };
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
    /** Canonical source/content material (status, conversation, full note text) bound into sample signatures (Astra R4-M2). */
    readonly SignatureMaterial?: string;
}

/** Allowed proposal types emitted by dreaming synthesis that have valid settlable persistence targets (R2-H3, Opus HIGH-4). */
export type DreamingProposalType = Extract<
    MJAIAgentLearningCycleProposalEntity['ProposalType'],
    'Create Note' | 'Supersede Notes'
>;

const ALLOWED_DREAMING_PROPOSAL_TYPES: ReadonlySet<string> = new Set<DreamingProposalType>([
    'Create Note',
    'Supersede Notes',
]);

const VALID_AGENT_NOTE_TYPES: ReadonlySet<MJAIAgentNoteEntity['Type']> = new Set<MJAIAgentNoteEntity['Type']>([
    'Constraint',
    'Context',
    'Example',
    'Issue',
    'Preference',
]);

/** Maps model-proposed note type strings to a valid `MJ: AI Agent Notes.Type` value. */
export function NormalizeDreamingNoteType(raw: unknown): MJAIAgentNoteEntity['Type'] {
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        for (const allowed of VALID_AGENT_NOTE_TYPES) {
            if (allowed.toLowerCase() === trimmed.toLowerCase()) {
                return allowed;
            }
        }
    }
    return 'Context';
}

/**
 * Typed error thrown by {@link CanonDreamingCycleService.RunCycle} when a non-governance failure
 * occurs after one or more paid prompts executed, preserving exact spend and A2 unknown-cost state
 * so multi-agent callers and downstream workflow stages never lose budget accounting (Astra H4 / Opus M1).
 */
export class DreamingCycleExecutionError extends Error {
    public readonly SpentCostUSD: number;
    public readonly StoppedForUnknownCost: boolean;
    public readonly PromptRunIDs: readonly string[];

    public constructor(
        message: string,
        meta: {
            readonly SpentCostUSD: number;
            readonly StoppedForUnknownCost: boolean;
            readonly PromptRunIDs: readonly string[];
        },
    ) {
        super(message);
        this.name = 'DreamingCycleExecutionError';
        this.SpentCostUSD = meta.SpentCostUSD;
        this.StoppedForUnknownCost = meta.StoppedForUnknownCost;
        this.PromptRunIDs = meta.PromptRunIDs;
    }
}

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
    /** Optional cooperative cancellation signal checked before each sample and candidate stage. */
    readonly AbortSignal?: AbortSignal;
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

/** Typed skip reason for {@link RunDreamingCycleResult} (eliminates brittle string matching, R2-L6). */
export type CanonDreamingSkippedCode =
    | 'DISABLED'
    | 'ZERO_COST_CAP'
    | 'PROMPTS_INACTIVE'
    | 'INSUFFICIENT_MODELS'
    | 'NO_NEW_ACTIVITY'
    | 'NO_ELIGIBLE_SAMPLES'
    | 'NO_ACTIVE_AGENTS'
    | 'INFRASTRUCTURE_ERROR';

/** Aggregate result returned by {@link CanonDreamingCycleService.RunCycle}. */
export interface RunDreamingCycleResult {
    readonly Executed: boolean;
    readonly SkippedCode?: CanonDreamingSkippedCode;
    readonly SkippedReason?: string;
    /** True when the dreaming cycle could not run due to a lease/storage/transaction infrastructure error (Astra R15-M17 / Opus R15-M10). */
    readonly InfrastructureError?: boolean;
    readonly LearningCycleID: string | null;
    readonly LearningCycleIDs?: readonly string[];
    readonly SamplesProcessed: number;
    readonly ProposalsGenerated: number;
    /** Subset of `ProposalsGenerated` saved in `'Awaiting Approval'` status (actionable by stewards; excludes D61 `'Draft'` rows). */
    readonly ProposalsAwaitingApproval?: number;
    readonly ProposalsFilteredOut: number;
    readonly PartialFailureCount?: number;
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

/**
 * Computes a deterministic 16-hex content fingerprint over sampled agent notes and failed runs.
 * Immune to Memory Manager's daily Ebbinghaus score-maintenance saves that bump `__mj_UpdatedAt`
 * without changing note content, type, or status (R2-H1).
 */
export function ComputeDreamingSampleFingerprint(
    notes: ReadonlyArray<NoteSampleRow>,
    failedRuns: ReadonlyArray<Pick<FailedRunRow, 'ID' | 'ErrorMessage'>>,
): string {
    const hash = crypto.createHash('sha256');
    const sortedNotes = [...notes].sort((a, b) => a.ID.localeCompare(b.ID));
    for (const n of sortedNotes) {
        const scopeKey = NormalizeDreamingNoteScopeKey(n, true);
        hash.update(
            `N|${n.ID}|${n.Type ?? ''}|${n.Status ?? ''}|${n.SourceConversationID ?? ''}|${(n.Note ?? '').trim()}${scopeKey ? `|S:${scopeKey}` : ''}\n`,
        );
    }
    const sortedRuns = [...failedRuns].sort((a, b) => a.ID.localeCompare(b.ID));
    for (const r of sortedRuns) {
        hash.update(`R|${r.ID}|${(r.ErrorMessage ?? '').trim()}\n`);
    }
    return hash.digest('hex').slice(0, 16);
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
> & {
    readonly AgentID?: string | null;
    readonly CompanyID?: string | null;
    readonly UserID?: string | null;
    readonly PrimaryScopeEntityID?: string | null;
    readonly PrimaryScopeRecordID?: string | null;
    readonly SecondaryScopes?: string | null;
};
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
 * When `anchorNotes` from the preceding page are supplied, also pairs each window note against
 * anchors (never pairing anchor-with-anchor) so singleton last pages and cross-page notes are
 * never permanently orphaned (Astra R4-M1 / Opus R4-M6).
 */
export function BuildDistantNotePairs(
    notes: readonly NoteSampleRow[],
    maxPairs: number = DEFAULT_DREAMING_MAX_SAMPLES,
    anchorNotes: readonly NoteSampleRow[] = [],
): DreamingSamplePair[] {
    const pairs: DreamingSamplePair[] = [];
    const seenKeys = new Set<string>();
    const makePair = (a: NoteSampleRow, b: NoteSampleRow): DreamingSamplePair | null => {
        const sameConv =
            Boolean(a.SourceConversationID) &&
            Boolean(b.SourceConversationID) &&
            UUIDsEqual(a.SourceConversationID!, b.SourceConversationID!);
        if (sameConv && a.Type === b.Type) {
            return null;
        }
        const [first, second] = a.ID.localeCompare(b.ID) <= 0 ? [a, b] : [b, a];
        const key = `note-pair:${first.ID}:${second.ID}`;
        if (seenKeys.has(key)) {
            return null;
        }
        seenKeys.add(key);
        const trustFirst = first.Status === 'Active' ? 'Verified Active' : 'Provisional User';
        const trustSecond = second.Status === 'Active' ? 'Verified Active' : 'Provisional User';
        const firstScope = NormalizeDreamingNoteScopeKey(first, true);
        const secondScope = NormalizeDreamingNoteScopeKey(second, true);
        const signatureMaterial =
            `N|${first.ID}|${first.Type ?? ''}|${first.Status ?? ''}|${trustFirst}|${first.SourceConversationID ?? ''}|${(first.Note ?? '').trim()}${firstScope ? `|S:${firstScope}` : ''}` +
            `\0N|${second.ID}|${second.Type ?? ''}|${second.Status ?? ''}|${trustSecond}|${second.SourceConversationID ?? ''}|${(second.Note ?? '').trim()}${secondScope ? `|S:${secondScope}` : ''}`;
        return {
            SamplerStrategy: 'Distant Note Pair',
            Key: key,
            Summary: `[${first.Type}] ${(first.Note ?? '').slice(0, 200)} <-> [${second.Type}] ${(second.Note ?? '').slice(0, 200)}`,
            SignatureMaterial: signatureMaterial,
            Sources: [
                { Kind: 'Note', NoteID: first.ID, Role: 'Supporting Note', TrustTier: trustFirst },
                { Kind: 'Note', NoteID: second.ID, Role: 'Supporting Note', TrustTier: trustSecond },
            ],
        };
    };

    // Prioritize new-window notes paired with preceding overlap anchors first so newly arrived notes
    // (including singleton tail pages) are sampled immediately!
    const noteIdSet = new Set(notes.map((n) => n.ID.toLowerCase()));
    const distinctAnchors = anchorNotes.filter((a) => !noteIdSet.has(a.ID.toLowerCase()));
    for (let i = 0; i < notes.length && pairs.length < maxPairs; i++) {
        for (let k = 0; k < distinctAnchors.length && pairs.length < maxPairs; k++) {
            const pair = makePair(notes[i], distinctAnchors[k]);
            if (pair) {
                pairs.push(pair);
            }
        }
    }
    for (let i = 0; i < notes.length && pairs.length < maxPairs; i++) {
        for (let j = i + 1; j < notes.length && pairs.length < maxPairs; j++) {
            const pair = makePair(notes[i], notes[j]);
            if (pair) {
                pairs.push(pair);
            }
        }
    }
    return pairs;
}

/** Computes a compact 8-hex deterministic token identifying one dreaming sample key in legacy checkpoint tags. */
export function HashDreamingSampleKey(sampleKey: string): string {
    return crypto.createHash('sha256').update(sampleKey).digest('hex').slice(0, 8);
}

function serializeSampleSourceForSignature(source: CanonProposalSourceInput): string {
    const tier = source.TrustTier ?? '';
    switch (source.Kind) {
        case 'Note':
            return `Note:${source.NoteID}:${tier}`;
        case 'AgentRun':
            return `AgentRun:${source.AgentRunID}:${tier}`;
        case 'GraphConcept':
            return `GraphConcept:${source.GraphConceptID}:${tier}`;
        case 'GraphEdge':
            return `GraphEdge:${source.GraphEdgeID}:${tier}`;
        case 'ConversationDetail':
            return `ConvDetail:${source.ConversationDetailID}:${tier}`;
        case 'Record':
            return `Record:${source.EntityID}:${source.RecordID}:${tier}`;
    }
}

/**
 * Computes a compact 12-hex content-bound signature for one dreaming sample incorporating key,
 * canonical source identities, trust-relevant status, conversation identity, and content (Astra R4-M2).
 */
export function HashDreamingSampleSignature(
    sample: Pick<DreamingSamplePair, 'Key' | 'Summary' | 'SignatureMaterial'> & {
        readonly Sources?: readonly CanonProposalSourceInput[];
    },
): string {
    const sourcesPart = sample.Sources
        ? sample.Sources.map(serializeSampleSourceForSignature).sort().join('|')
        : '';
    const material = sample.SignatureMaterial ?? '';
    return crypto
        .createHash('sha256')
        .update(`${sample.Key}\0${sample.Summary}\0${material}\0${sourcesPart}`)
        .digest('hex')
        .slice(0, 12);
}

/** Computes a compact deterministic scope tag isolating org-shared vs per-user dreaming progress. */
export function ComputeDreamingUserScopeTag(scopedUserId: string | null | undefined): string {
    const trimmed = scopedUserId?.trim() ?? '';
    if (!trimmed) {
        return 'shared';
    }
    return crypto.createHash('sha256').update(trimmed.toLowerCase()).digest('hex').slice(0, 8);
}

/**
 * Pure sampler clustering failed agent runs by normalized error prefix with opaque sample keys
 * (never placing untrusted error text outside prompt data fences, Astra H2).
 */
export function BuildFailedRunClusters(
    runs: readonly FailedRunRow[],
    maxClusters: number = DEFAULT_DREAMING_MAX_SAMPLES,
): DreamingSamplePair[] {
    const bySig = new Map<string, FailedRunRow[]>();
    for (const run of runs) {
        const rawErr = typeof run.ErrorMessage === 'string' ? run.ErrorMessage : 'unknown-failure';
        const sig = rawErr
            .replace(/[\r\n\t]+/g, ' ')
            .replace(/[\u0000-\u001F\u007F]/g, '')
            .replace(/<<<|>>>/g, '')
            .trim()
            .toLowerCase()
            .slice(0, 100);
        const list = bySig.get(sig) ?? [];
        list.push(run);
        bySig.set(sig, list);
    }
    const clusters: DreamingSamplePair[] = [];
    for (const [sig, group] of bySig.entries()) {
        if (group.length < 2) continue;
        const opaqueHash = crypto.createHash('sha256').update(sig).digest('hex').slice(0, 16);
        clusters.push({
            SamplerStrategy: 'Failed Run Cluster',
            Key: `failed-cluster:${opaqueHash}`,
            Summary: `${group.length} failed runs sharing signature: ${sig}`,
            SignatureMaterial: group
                .map((r) => `R|${r.ID}|${(r.ErrorMessage ?? '').trim()}`)
                .sort()
                .join('\0'),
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

/**
 * Selects up to `maxSamples` balanced samples across note pairs and failed-run clusters, filling
 * any unused half-budget from the other pool so e.g. 4 notes (6 pairs) + 0 failed runs never
 * caps at 5 and stalls convergence (Astra H7 / Opus HIGH-2).
 */
export function SelectBalancedDreamingSamples(
    notePairs: readonly DreamingSamplePair[],
    failedClusters: readonly DreamingSamplePair[],
    maxSamples: number,
): DreamingSamplePair[] {
    const cap = Math.max(0, Math.floor(maxSamples));
    if (cap === 0) return [];
    const half = Math.max(1, Math.ceil(cap / 2));
    const initialNotes = notePairs.slice(0, half);
    const initialRuns = failedClusters.slice(0, cap - initialNotes.length);
    const remainingCapacity = cap - initialNotes.length - initialRuns.length;
    if (remainingCapacity <= 0) {
        return [...initialNotes, ...initialRuns];
    }
    const extraNotes = notePairs.slice(initialNotes.length, initialNotes.length + remainingCapacity);
    const stillRemaining = remainingCapacity - extraNotes.length;
    const extraRuns =
        stillRemaining > 0
            ? failedClusters.slice(initialRuns.length, initialRuns.length + stillRemaining)
            : [];
    return [...initialNotes, ...extraNotes, ...initialRuns, ...extraRuns];
}

function safeTrimString(val: unknown): string {
    return typeof val === 'string' ? val.trim() : '';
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
        const item = rawList[i] as Record<string, unknown> | null | undefined;
        if (!item || typeof item !== 'object') continue;
        // Astra M10: Validate string types defensively so malformed LLM JSON never throws out of per-sample isolation.
        const rawType = safeTrimString(item.proposalType ?? item.ProposalType);
        if (rawType.length > 0 && !ALLOWED_DREAMING_PROPOSAL_TYPES.has(rawType)) {
            continue;
        }
        const proposalType: DreamingProposalType =
            rawType.length > 0 ? (rawType as DreamingProposalType) : 'Create Note';
        const title = safeTrimString(item.title ?? item.Title);
        const claim = safeTrimString(item.claim ?? item.Claim);
        const rationale = safeTrimString(item.rationale ?? item.Rationale);
        const problemKey = safeTrimString(item.problemKey ?? item.ProblemKey) || `${sampleKey}:cand-${i + 1}`;
        if (!title || !claim || !rationale) continue;
        const payloadCandidate = item.proposedPayload ?? item.ProposedPayload;
        const rawPayloadObj =
            payloadCandidate && typeof payloadCandidate === 'object' && !Array.isArray(payloadCandidate)
                ? (payloadCandidate as Record<string, unknown>)
                : {};
        // Astra R3-M10: Construct ProposedPayload strictly from allowlisted note-specific fields so
        // untrusted model keys (such as graphId or forged supersededNoteIds) never enter the ledger.
        const rawNoteText = safeTrimString(rawPayloadObj['note'] ?? rawPayloadObj['Note']);
        const rawNoteType = safeTrimString(rawPayloadObj['type'] ?? rawPayloadObj['Type']);
        const proposedPayload: ProposalJsonObject = {
            note: rawNoteText || claim,
            type: NormalizeDreamingNoteType(rawNoteType || undefined),
        };
        const testablePrediction = safeTrimString(item.testablePrediction ?? item.TestablePrediction) || null;
        out.push({
            ProposalType: proposalType,
            Title: title,
            Claim: claim,
            Rationale: rationale,
            ProblemKey: problemKey,
            TestablePrediction: testablePrediction,
            ProposedPayload: proposedPayload,
            GraphID: null,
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
    const typed = raw as Record<string, unknown>;
    const rawVerdict = safeTrimString(typed.verdict ?? typed.Verdict);
    const verdict: NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']> =
        ALLOWED_FALSIFIER_VERDICTS.has(rawVerdict)
            ? (rawVerdict as NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']>)
            : 'Rejected';
    const critique = safeTrimString(typed.critique ?? typed.Critique);
    const rawProb = typed.gateProbability ?? typed.GateProbability;
    const gateProbability =
        typeof rawProb === 'number' && Number.isFinite(rawProb) && rawProb >= 0 && rawProb <= 1
            ? rawProb
            : null;
    return { Verdict: verdict, Critique: critique, GateProbability: gateProbability };
}

/** Builds a standardized `$0` skipped result for {@link CanonDreamingCycleService}. */
export function BuildSkippedDreamingCycleResult(
    skippedCode: CanonDreamingSkippedCode,
    skippedReason: string,
    effectiveCap: number,
    effectiveScanLimit: number,
    sampleScanLimitHit = false,
): RunDreamingCycleResult {
    const capsHit: string[] = [];
    if (sampleScanLimitHit) {
        capsHit.push('maxDreamSampleScanRows');
    }
    if (skippedCode === 'ZERO_COST_CAP') {
        capsHit.push('maxDreamCycleCostUSD');
    }
    return {
        Executed: false,
        SkippedCode: skippedCode,
        SkippedReason: skippedReason,
        ...(skippedCode === 'INFRASTRUCTURE_ERROR' ? { InfrastructureError: true } : {}),
        LearningCycleID: null,
        LearningCycleIDs: [],
        SamplesProcessed: 0,
        ProposalsGenerated: 0,
        ProposalsAwaitingApproval: 0,
        ProposalsFilteredOut: 0,
        PartialFailureCount: skippedCode === 'INFRASTRUCTURE_ERROR' ? 1 : 0,
        TotalCostUSD: 0,
        MaxCostUSD: effectiveCap,
        StoppedAtCostCap: skippedCode === 'ZERO_COST_CAP',
        StoppedForUnknownCost: false,
        SampleScanLimitHit: sampleScanLimitHit,
        MaxSampleScanRows: effectiveScanLimit,
        CapsHit: capsHit,
        PromptRunIDs: [],
        Outcomes: [],
    };
}

/** Keyset cursor pointing to the last scanned row in `[__mj_CreatedAt|__mj_UpdatedAt] ASC, [ID] ASC` order. */
export interface DreamingScanKeysetCursor {
    readonly CreatedAtIso: string;
    readonly ID: string;
    /** Row IDs sharing the exact same millisecond floor as `CreatedAtIso` (Opus R5-H2). */
    readonly SameMsIDs?: readonly string[];
}

/** Progress state extracted from prior completed or partial automatic dreaming cycles for a scope. */
export interface PriorDreamingProgress {
    readonly AllCompleted: boolean;
    /** Active-window per-sample content signatures (`12-hex`) or legacy key hashes (`8-hex`). */
    readonly CompletedSampleHashes: ReadonlySet<string>;
    /** Aggregated 12-hex content signatures across recent matching-scope V4 cycles for mutation dedup. */
    readonly HistoricalCompletedSignatures: ReadonlySet<string>;
    /** Per-note semantic content hashes (`nh:`) for filtering metadata-only saves (Opus R6-H1 / Astra R6-M2). */
    readonly NoteContentHashes: ReadonlyMap<string, string>;
    /** Per-sample failure attempt counts (`fa:`) preventing infinite re-billing of bad pairs (Opus R7-M4). */
    readonly FailedSampleAttempts: ReadonlyMap<string, number>;
    readonly NoteScanCursor: DreamingScanKeysetCursor | null;
    readonly RunScanCursor: DreamingScanKeysetCursor | null;
    readonly MutationScanCursor: DreamingScanKeysetCursor | null;
    readonly CompletedNoteWatermark: DreamingScanKeysetCursor | null;
    readonly CompletedRunWatermark: DreamingScanKeysetCursor | null;
    readonly CompletedMutationWatermark: DreamingScanKeysetCursor | null;
    /** Original lower bound of an in-progress multi-page mutation pass (`ms:`, Astra R11-M7). */
    readonly MutationPassStartIso?: string | null;
    readonly PriorContentFingerprint: string | null;
    readonly LastCycleEndedAtIso: string | null;
}

const MAX_CARRIED_SIGNATURE_COUNT = 25_000; // Losslessly retains full 200-note window (C(200,2)=19,900) & Astra R5-M1 5,050-signature invariant

/**
 * Builds the canonical V4 checkpoint tag persisting durable completed-window watermarks
 * (`wm`/`rwm`/`mwm`), active-window cursors (`nc`/`rc`/`mc`), and active-window sample completion
 * signatures isolated by `(AgentID, CompanyID, ScopedUserID)`.
 */
export function FormatDreamingCheckpointTag(params: {
    readonly ScopedUserTag: string;
    readonly ContentFingerprint: string;
    readonly CompletedSignatures: readonly string[];
    readonly NoteScanCursor: DreamingScanKeysetCursor | null;
    readonly RunScanCursor: DreamingScanKeysetCursor | null;
    readonly MutationScanCursor?: DreamingScanKeysetCursor | null;
    readonly CompletedNoteWatermark?: DreamingScanKeysetCursor | null;
    readonly CompletedRunWatermark?: DreamingScanKeysetCursor | null;
    readonly CompletedMutationWatermark?: DreamingScanKeysetCursor | null;
    readonly MutationPassStartIso?: string | null;
    readonly NoteContentHashes?: ReadonlyMap<string, string>;
    readonly FailedSampleAttempts?: ReadonlyMap<string, number>;
    readonly AllWindowCompleted: boolean;
    readonly Capped: boolean;
    readonly Partial: boolean;
}): string {
    const bounded =
        params.CompletedSignatures.length > MAX_CARRIED_SIGNATURE_COUNT
            ? params.CompletedSignatures.slice(params.CompletedSignatures.length - MAX_CARRIED_SIGNATURE_COUNT)
            : params.CompletedSignatures;
    const nc = FormatDreamingScanCursor(params.NoteScanCursor);
    const rc = FormatDreamingScanCursor(params.RunScanCursor);
    const wm = FormatDreamingScanCursor(params.CompletedNoteWatermark ?? null);
    const rwm = FormatDreamingScanCursor(params.CompletedRunWatermark ?? null);
    const mc = FormatDreamingScanCursor(params.MutationScanCursor ?? null);
    const mwm = FormatDreamingScanCursor(params.CompletedMutationWatermark ?? null);
    const ms = params.MutationPassStartIso?.trim() ?? '';
    const nh = FormatNoteContentHashes(params.NoteContentHashes);
    const fa = FormatFailedSampleAttempts(params.FailedSampleAttempts);
    const mutSegment = mc || mwm ? `|mc:${mc}|mwm:${mwm}${ms ? `|ms:${ms}` : ''}` : '';
    const nhSegment = nh ? `|nh:${nh}` : '';
    const faSegment = fa ? `|fa:${fa}` : '';
    return (
        ` [v4|u:${params.ScopedUserTag}|fp:${params.ContentFingerprint}|all:${params.AllWindowCompleted ? 1 : 0}` +
        `|nc:${nc}|rc:${rc}|wm:${wm}|rwm:${rwm}${mutSegment}${nhSegment}${faSegment}|capped:${params.Capped ? 1 : 0}|partial:${params.Partial ? 1 : 0}` +
        `|done:${bounded.join(',')}|custom:0]`
    );
}

function extractCycleEndedAtIso(
    row: Pick<MJAIAgentLearningCycleEntity, 'EndedAt' | 'StartedAt'>,
): string | null {
    const raw = row.EndedAt ?? row.StartedAt;
    if (!raw) {
        return null;
    }
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/**
 * Pure per-scope progress extractor (Astra R4-H5/M1/M2 / Opus R4-M6/L4):
 * - Isolates org-shared (`u:shared`) vs per-user (`u:<8hex>`) cycles so user runs never reset shared progress.
 * - Reads V4 durable watermarks (`wm`/`rwm`) + active-window signatures (with backward compatibility for V3/V2/V1).
 */
export function ExtractPriorDreamingProgress(
    priorRows: ReadonlyArray<Pick<MJAIAgentLearningCycleEntity, 'ID' | 'EndedAt' | 'StartedAt' | 'AgentSummary'> & { Status?: MJAIAgentLearningCycleEntity['Status'] }>,
    currentContentFingerprint: string,
    notes: ReadonlyArray<{ __mj_UpdatedAt?: Date | string | null }>,
    runs: ReadonlyArray<{ __mj_UpdatedAt?: Date | string | null }>,
    expectedScopeTag = 'shared',
): PriorDreamingProgress {
    const completedHashes = new Set<string>();
    const historicalSignatures = new Set<string>();
    const noteContentHashes = new Map<string, string>();
    const failedSampleAttempts = new Map<string, number>();
    const emptyResult = (allCompleted = false): PriorDreamingProgress => ({
        AllCompleted: allCompleted,
        CompletedSampleHashes: completedHashes,
        HistoricalCompletedSignatures: historicalSignatures,
        NoteContentHashes: noteContentHashes,
        FailedSampleAttempts: failedSampleAttempts,
        NoteScanCursor: null,
        RunScanCursor: null,
        MutationScanCursor: null,
        CompletedNoteWatermark: null,
        CompletedRunWatermark: null,
        CompletedMutationWatermark: null,
        PriorContentFingerprint: null,
        LastCycleEndedAtIso: null,
    });
    if (priorRows.length === 0) {
        return emptyResult(false);
    }
    const autoRows = priorRows.filter((r) => !(r.AgentSummary ?? '').includes('[custom:1]'));
    if (autoRows.length === 0) {
        return emptyResult(false);
    }

    const v4Re =
        /\[v4\|u:([a-z0-9]+)\|fp:([0-9a-f]{16})\|all:([01])\|nc:([^|\]]*)\|rc:([^|\]]*)\|wm:([^|\]]*)\|rwm:([^|\]]*)(?:\|mc:([^|\]]*)\|mwm:([^|\]]*)(?:\|ms:([^|\]]*))?)?(?:\|nh:([^|\]]*))?(?:\|fa:([^|\]]*))?\|capped:([01])\|partial:([01])\|done:([a-z0-9,]*)\|custom:0\]/;
    // Pre-collect historical signatures & note content hashes across matching V4 rows (oldest -> newest).
    for (let i = autoRows.length - 1; i >= 0; i--) {
        const m = (autoRows[i].AgentSummary ?? '').match(v4Re);
        if (!m || m[1] !== expectedScopeTag) continue;
        if (m[11]) {
            for (const [k, h] of ParseNoteContentHashes(m[11])) noteContentHashes.set(k, h);
        }
        if (m[12]) {
            for (const [k, cnt] of ParseFailedSampleAttempts(m[12])) failedSampleAttempts.set(k, cnt);
        }
        if (m[15]) {
            for (const sig of m[15].split(',')) {
                if (/^[0-9a-f]{12}$/.test(sig)) historicalSignatures.add(sig);
            }
        }
    }

    for (const row of autoRows) {
        const summary = row.AgentSummary ?? '';
        const v4Match = summary.match(v4Re);
        if (v4Match) {
            const [, scopeTag, priorFp, allFlag, ncRaw, rcRaw, wmRaw, rwmRaw, mcRaw, mwmRaw, msRaw, , , cappedFlag, partialFlag, doneToken] = v4Match;
            if (scopeTag !== expectedScopeTag) {
                continue;
            }
            if (doneToken) {
                for (const sig of doneToken.split(',')) {
                    if (/^[0-9a-f]{8,12}$/.test(sig)) {
                        completedHashes.add(sig);
                    }
                }
            }
            const noteCursor = ParseDreamingScanCursor(ncRaw);
            const runCursor = ParseDreamingScanCursor(rcRaw);
            const noteWatermark = ParseDreamingScanCursor(wmRaw);
            const runWatermark = ParseDreamingScanCursor(rwmRaw);
            const mutationCursor = ParseDreamingScanCursor(mcRaw);
            const mutationWatermark = ParseDreamingScanCursor(mwmRaw);
            const allCompleted =
                priorFp === currentContentFingerprint &&
                allFlag === '1' &&
                cappedFlag === '0' &&
                partialFlag === '0' &&
                noteCursor === null &&
                runCursor === null &&
                mutationCursor === null;
            return {
                AllCompleted: allCompleted,
                CompletedSampleHashes: completedHashes,
                HistoricalCompletedSignatures: historicalSignatures,
                NoteContentHashes: noteContentHashes,
                FailedSampleAttempts: failedSampleAttempts,
                NoteScanCursor: noteCursor,
                RunScanCursor: runCursor,
                MutationScanCursor: mutationCursor,
                CompletedNoteWatermark: noteWatermark,
                CompletedRunWatermark: runWatermark,
                CompletedMutationWatermark: mutationWatermark,
                MutationPassStartIso: msRaw?.trim() || null,
                PriorContentFingerprint: priorFp,
                LastCycleEndedAtIso: extractCycleEndedAtIso(row),
            };
        }

        const v3Match = summary.match(
            /\[v3\|u:([a-z0-9]+)\|fp:([0-9a-f]{16})\|all:([01])\|nc:([^|\]]*)\|rc:([^|\]]*)\|capped:([01])\|partial:([01])\|done:([a-z0-9,]*)\|custom:0\]/,
        );
        if (!v3Match) {
            continue;
        }
        const [, scopeTag, priorFp, allFlag, ncRaw, rcRaw, cappedFlag, partialFlag, doneToken] = v3Match;
        if (scopeTag !== expectedScopeTag) {
            continue;
        }
        if (doneToken) {
            for (const sig of doneToken.split(',')) {
                if (/^[0-9a-f]{8,12}$/.test(sig)) {
                    completedHashes.add(sig);
                }
            }
        }
        const noteCursor = ParseDreamingScanCursor(ncRaw);
        const runCursor = ParseDreamingScanCursor(rcRaw);
        const allCompleted =
            priorFp === currentContentFingerprint &&
            allFlag === '1' &&
            cappedFlag === '0' &&
            partialFlag === '0' &&
            noteCursor === null &&
            runCursor === null;
        return {
            AllCompleted: allCompleted,
            CompletedSampleHashes: completedHashes,
            HistoricalCompletedSignatures: historicalSignatures,
            NoteContentHashes: noteContentHashes,
            FailedSampleAttempts: failedSampleAttempts,
            NoteScanCursor: noteCursor,
            RunScanCursor: runCursor,
            MutationScanCursor: null,
            CompletedNoteWatermark: null,
            CompletedRunWatermark: null,
            CompletedMutationWatermark: null,
            PriorContentFingerprint: priorFp,
            LastCycleEndedAtIso: extractCycleEndedAtIso(row),
        };
    }

    if (expectedScopeTag !== 'shared') {
        return emptyResult(false);
    }

    let sawMatchingFpTag = false;
    for (const row of autoRows) {
        const summary = row.AgentSummary ?? '';
        // Opus R7-M3: NEVER fall through on rows explicitly tagged for another user/scope, and NEVER
        // treat untagged base-format rows as completed watermarks for the first shared dreaming cycle!
        if (/\[v[34]\|u:[a-z0-9]+\|/.test(summary)) {
            continue;
        }
        const v2Match = summary.match(
            /\[fp:([0-9a-f]{16})\|done:([a-z0-9,]*)\|capped:([01])\|partial:([01])\|custom:0\]/,
        );
        if (v2Match) {
            const [, priorFp, doneToken, cappedFlag, partialFlag] = v2Match;
            if (priorFp !== currentContentFingerprint) {
                if (!sawMatchingFpTag) {
                    return emptyResult(false);
                }
                break;
            }
            sawMatchingFpTag = true;
            if (doneToken === 'all' && cappedFlag === '0' && partialFlag === '0') {
                return emptyResult(true);
            }
            if (doneToken && doneToken !== 'all') {
                for (const h of doneToken.split(',')) {
                    if (/^[0-9a-f]{8,12}$/.test(h)) {
                        completedHashes.add(h);
                    }
                }
            }
            continue;
        }

        const v1Match = summary.match(/\[fp:([0-9a-f]{16})\|capped:([01])\|partial:([01])\|custom:0\]/);
        if (v1Match) {
            const [, priorFp, cappedFlag, partialFlag] = v1Match;
            if (priorFp !== currentContentFingerprint) {
                if (!sawMatchingFpTag) {
                    return emptyResult(false);
                }
                break;
            }
            sawMatchingFpTag = true;
            if (cappedFlag === '0' && partialFlag === '0') {
                return emptyResult(true);
            }
            continue;
        }

        if (sawMatchingFpTag) {
            break;
        }
    }
    return emptyResult(false);
}

/** Legacy alias preserved for backward compatibility. */
export function EvaluatePriorDreamingCycleNoNewActivity(
    priorRows: ReadonlyArray<Pick<MJAIAgentLearningCycleEntity, 'ID' | 'EndedAt' | 'StartedAt' | 'AgentSummary'>>,
    currentContentFingerprint: string,
    notes: ReadonlyArray<{ __mj_UpdatedAt?: Date | string | null }>,
    runs: ReadonlyArray<{ __mj_UpdatedAt?: Date | string | null }>,
): boolean {
    return ExtractPriorDreamingProgress(priorRows, currentContentFingerprint, notes, runs).AllCompleted;
}

function isOwnerOrSystemAdmin(user: UserInfo): boolean {
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    return (user.UserRoles ?? []).some((r) => {
        const roleName = (r.Role ?? '').trim().toLowerCase();
        return roleName === 'administrator' || roleName === 'system administrator';
    });
}

/** Verifies cross-user `UserID`/`RequestForUserID` targeting requires Owner or Administrator privileges. */
export function AssertAuthorizedDreamingUserScope(
    targetUserId: string | null | undefined,
    fieldName: 'UserID' | 'RequestForUserID',
    contextUser: UserInfo,
    contextLabel: string,
): void {
    const trimmed = targetUserId?.trim() ?? '';
    if (trimmed.length === 0) {
        return;
    }
    if (!UUIDsEqual(trimmed, contextUser.ID) && !isOwnerOrSystemAdmin(contextUser)) {
        throw new CanonGovernanceError(
            'ACCESS_DENIED',
            `${contextLabel}: access denied — caller '${contextUser.Name || contextUser.ID}' cannot specify cross-user ${fieldName} '${trimmed}' without Owner or Administrator privileges.`,
        );
    }
}
