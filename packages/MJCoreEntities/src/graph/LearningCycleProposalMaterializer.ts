/**
 * @fileoverview Deterministic Materializer & Settlement Handler for `MJ: AI Agent Learning Cycle Proposals`
 * (Slice 4.2, D43, D68, §5.3 non-resuming settlement).
 *
 * Settles proposals either directly (`SettleCanonProposal`) or synchronously from an answered
 * `MJ: AI Agent Requests` row (`SettleProposalFromAgentRequest`) without ever waking or re-running
 * any AI agent.
 *
 * Key guarantees:
 * - Rejecting a `Create Canon Concept` proposal sets the linked `MJ: Graph Concepts` row to
 *   `Status = 'Rejected'` (D68).
 * - Rejecting a `Create Graph Edge` or `Resolve Graph Contradiction` proposal sets the linked
 *   `MJ: Graph Edges` row to `Status = 'Rejected'`.
 * - Rejecting a `Deprecate Concept` (`Source Retraction`) proposal keeps the concept `Approved`.
 * - Approving transitions the linked graph row to `Approved` (or `Provisional`), or deprecates
 *   only when explicitly chosen on a `Deprecate Concept` proposal — always saving as `contextUser`
 *   so `MJGraphConceptEntityServer` / `MJGraphEdgeEntityServer` enforce per-graph `Approve`
 *   permissions and server-owned D42 approval stamps.
 *
 * @module @memberjunction/core-entities
 */

import {
    CompositeKey,
    type IMetadataProvider,
    LogError,
    RunInEntityTransaction,
    type UserInfo,
} from '@memberjunction/core';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentNoteEntity,
    MJAIAgentRequestEntity,
    MJAISkillEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
} from '../generated/entity_subclasses';
import {
    CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY,
    type CanonProposalSettlementMetadata,
    FindProposalForApprovalRequest,
    PROPOSAL_LEDGER_ENTITY,
    type ProposalJsonObject,
    type ProposalJsonValue,
} from './CanonProposalLedger';

const CONCEPT_ENTITY = 'MJ: Graph Concepts';
const EDGE_ENTITY = 'MJ: Graph Edges';
const NOTE_ENTITY = 'MJ: AI Agent Notes';
const SKILL_ENTITY = 'MJ: AI Skills';

/** Settlement decision applied to a ledger proposal. */
export type ProposalSettlementDecision = 'Approved' | 'Provisional' | 'Rejected';

/** Structured human edits or disposition answers parsed from `MJAIAgentRequest.ResponseData`. */
export interface ProposalSettlementResponseData {
    readonly decision?: string;
    readonly action?: string;
    readonly name?: string;
    readonly description?: string;
    readonly specification?: string;
    readonly synonyms?: string[];
    readonly humanOverruleReason?: string;
    readonly replacementSourceNote?: string;
}

/** Optional settlement inputs passed to {@link SettleCanonProposal}. */
export interface SettleCanonProposalOptions {
    readonly ResponseData?: ProposalSettlementResponseData | null;
    readonly HumanOverruleReason?: string | null;
}

/** Outcome returned by {@link SettleCanonProposal} and {@link SettleProposalFromAgentRequest}. */
export interface ProposalSettlementResult {
    readonly Found: boolean;
    readonly Settled: boolean;
    readonly AlreadySettled: boolean;
    readonly ProposalID: string | null;
    readonly Decision: ProposalSettlementDecision | null;
    readonly ProposalStatus: MJAIAgentLearningCycleProposalEntity['Status'] | null;
    readonly TargetEntityName: string | null;
    readonly TargetRecordID: string | null;
    readonly TargetStatus: string | null;
    readonly ErrorMessage?: string;
}

interface ParsedConceptPayload {
    readonly graphId?: string;
    readonly conceptId?: string;
    readonly name?: string;
    readonly conceptTypeId?: string;
    readonly authorityTierId?: string | null;
    readonly parentId?: string | null;
    readonly description?: string;
    readonly specification?: string | null;
    readonly synonyms?: string[];
    readonly proposedSynonym?: string;
}

interface ParsedEdgePayload {
    readonly graphId?: string;
    readonly edgeTypeId?: string;
    readonly sourceEntityId?: string;
    readonly sourceRecordId?: string;
    readonly targetEntityId?: string;
    readonly targetRecordId?: string;
    readonly weight?: number;
    readonly confidence?: number | null;
    readonly description?: string | null;
    readonly attributes?: ProposalJsonObject | null;
}

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

function toTransactableProvider(provider: IMetadataProvider): TransactableProvider {
    return 'SupportsEntityTransactions' in provider && 'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}

/**
 * Extracts {@link CanonProposalSettlementMetadata} embedded in an `MJ: AI Agent Requests.ResponseSchema`
 * JSON string, if present and structurally valid.
 */
export function ParseProposalSettlementMetadata(
    responseSchema: string | null | undefined,
): CanonProposalSettlementMetadata | null {
    if (!responseSchema || responseSchema.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<ProposalJsonObject>(responseSchema);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    const meta = parsed[CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY];
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
        return null;
    }
    const record = meta as ProposalJsonObject;
    if (typeof record.proposalId !== 'string' || record.proposalId.trim().length === 0) {
        return null;
    }
    return {
        proposalId: record.proposalId.trim(),
        proposalType: (typeof record.proposalType === 'string' ? record.proposalType : 'Create Canon Concept') as CanonProposalSettlementMetadata['proposalType'],
        graphId: typeof record.graphId === 'string' ? record.graphId : null,
        conceptId: typeof record.conceptId === 'string' ? record.conceptId : null,
        edgeId: typeof record.edgeId === 'string' ? record.edgeId : null,
    };
}

/**
 * Deterministically settles `proposal` with `decision` (`'Approved'`, `'Provisional'`, or `'Rejected'`),
 * updating both the linked target record (concept, edge, note, or skill) and the proposal ledger row
 * atomically when the provider supports entity transactions.
 */
export async function SettleCanonProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: ProposalSettlementDecision,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: SettleCanonProposalOptions,
): Promise<ProposalSettlementResult> {
    if (proposal.Status === 'Rejected' && decision === 'Rejected') {
        return {
            Found: true,
            Settled: true,
            AlreadySettled: true,
            ProposalID: proposal.ID,
            Decision: decision,
            ProposalStatus: proposal.Status,
            TargetEntityName: resolveTargetEntityName(proposal),
            TargetRecordID: resolveTargetRecordID(proposal),
            TargetStatus: null,
        };
    }
    if (proposal.Status === 'Applied' && (decision === 'Approved' || decision === 'Provisional')) {
        return {
            Found: true,
            Settled: true,
            AlreadySettled: true,
            ProposalID: proposal.ID,
            Decision: decision,
            ProposalStatus: proposal.Status,
            TargetEntityName: resolveTargetEntityName(proposal),
            TargetRecordID: resolveTargetRecordID(proposal),
            TargetStatus: null,
        };
    }
    if (proposal.Status === 'Applied' || proposal.Status === 'Rejected' || proposal.Status === 'Rolled Back') {
        throw new Error(
            `Proposal '${proposal.ID}' is already in terminal status '${proposal.Status}' and cannot be settled as '${decision}'.`,
        );
    }

    return RunInEntityTransaction(toTransactableProvider(provider), async () => {
        if (decision === 'Rejected') {
            return settleRejected(proposal, contextUser, provider, options);
        }
        return settleApprovedOrProvisional(proposal, decision, contextUser, provider, options);
    });
}

async function settleRejected(
    proposal: MJAIAgentLearningCycleProposalEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: SettleCanonProposalOptions,
): Promise<ProposalSettlementResult> {
    let targetEntityName: string | null = null;
    let targetRecordID: string | null = null;
    let targetStatus: string | null = null;

    if (proposal.AppliedGraphConceptID && proposal.ProposalType === 'Create Canon Concept') {
        const concept = await loadConceptOrThrow(proposal.AppliedGraphConceptID, contextUser, provider);
        targetEntityName = CONCEPT_ENTITY;
        targetRecordID = concept.ID;
        if (concept.Status !== 'Rejected') {
            concept.Status = 'Rejected';
            if (!(await concept.Save())) {
                throw new Error(
                    `Failed to mark linked concept '${concept.ID}' as Rejected for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        }
        targetStatus = concept.Status;
    } else if (
        proposal.AppliedGraphEdgeID &&
        (proposal.ProposalType === 'Create Graph Edge' || proposal.ProposalType === 'Resolve Graph Contradiction')
    ) {
        const edge = await loadEdgeOrThrow(proposal.AppliedGraphEdgeID, contextUser, provider);
        targetEntityName = EDGE_ENTITY;
        targetRecordID = edge.ID;
        if (edge.Status !== 'Rejected') {
            edge.Status = 'Rejected';
            if (!(await edge.Save())) {
                throw new Error(
                    `Failed to mark linked edge '${edge.ID}' as Rejected for proposal '${proposal.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        }
        targetStatus = edge.Status;
    } else if (proposal.AppliedGraphConceptID && proposal.ProposalType === 'Deprecate Concept') {
        // Rejecting a Deprecate Concept / D43 Source Retraction proposal keeps the concept Approved.
        targetEntityName = CONCEPT_ENTITY;
        targetRecordID = proposal.AppliedGraphConceptID;
        targetStatus = 'Approved';
    }

    proposal.Status = 'Rejected';
    const overruleReason = options?.HumanOverruleReason ?? options?.ResponseData?.humanOverruleReason ?? null;
    if (overruleReason && overruleReason.trim().length > 0) {
        proposal.HumanOverruleReason = overruleReason.trim();
    }
    if (!(await proposal.Save())) {
        throw new Error(
            `Failed saving Rejected status on proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }

    return {
        Found: true,
        Settled: true,
        AlreadySettled: false,
        ProposalID: proposal.ID,
        Decision: 'Rejected',
        ProposalStatus: proposal.Status,
        TargetEntityName: targetEntityName,
        TargetRecordID: targetRecordID,
        TargetStatus: targetStatus,
    };
}

async function settleApprovedOrProvisional(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: 'Approved' | 'Provisional',
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: SettleCanonProposalOptions,
): Promise<ProposalSettlementResult> {
    const responseData = options?.ResponseData ?? null;
    const rawPayload = SafeJSONParse<ProposalJsonObject>(proposal.ProposedPayload) ?? {};

    let targetEntityName: string | null = null;
    let targetRecordID: string | null = null;
    let targetStatus: string | null = null;

    switch (proposal.ProposalType) {
        case 'Create Canon Concept': {
            const target = await applyCreateConceptProposal(proposal, decision, rawPayload as ParsedConceptPayload, responseData, contextUser, provider);
            targetEntityName = CONCEPT_ENTITY;
            targetRecordID = target.ID;
            targetStatus = target.Status;
            proposal.AppliedGraphConceptID = target.ID;
            break;
        }
        case 'Create Graph Edge':
        case 'Resolve Graph Contradiction': {
            const target = await applyCreateEdgeProposal(proposal, decision, rawPayload as ParsedEdgePayload, contextUser, provider);
            targetEntityName = EDGE_ENTITY;
            targetRecordID = target.ID;
            targetStatus = target.Status;
            proposal.AppliedGraphEdgeID = target.ID;
            break;
        }
        case 'Add Synonym': {
            const target = await applyAddSynonymProposal(proposal, rawPayload as ParsedConceptPayload, responseData, contextUser, provider);
            targetEntityName = CONCEPT_ENTITY;
            targetRecordID = target.ID;
            targetStatus = target.Status;
            proposal.AppliedGraphConceptID = target.ID;
            break;
        }
        case 'Revise Concept':
        case 'Update Concept Profile': {
            const target = await applyReviseConceptProposal(proposal, rawPayload as ParsedConceptPayload, responseData, contextUser, provider);
            targetEntityName = CONCEPT_ENTITY;
            targetRecordID = target.ID;
            targetStatus = target.Status;
            proposal.AppliedGraphConceptID = target.ID;
            break;
        }
        case 'Deprecate Concept': {
            const action = responseData?.action?.trim().toLowerCase();
            const conceptID = proposal.AppliedGraphConceptID ?? (rawPayload as ParsedConceptPayload).conceptId;
            if (!conceptID) {
                throw new Error(`Proposal '${proposal.ID}' (${proposal.ProposalType}) has no target concept ID.`);
            }
            const concept = await loadConceptOrThrow(conceptID, contextUser, provider);
            targetEntityName = CONCEPT_ENTITY;
            targetRecordID = concept.ID;
            if (action === 'attach_source' || action === 'keep') {
                // D43: steward chose to keep the Approved concept and attach a replacement source.
                targetStatus = concept.Status;
            } else {
                concept.Status = 'Deprecated';
                if (!(await concept.Save())) {
                    throw new Error(
                        `Failed deprecating concept '${concept.ID}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
                targetStatus = concept.Status;
            }
            proposal.AppliedGraphConceptID = concept.ID;
            break;
        }
        case 'Create Note':
        case 'Promote To Canon': {
            if (proposal.AppliedNoteID) {
                const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, contextUser);
                if (!(await note.InnerLoad(CompositeKey.FromID(proposal.AppliedNoteID)))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
                    throw new Error(`Linked note '${proposal.AppliedNoteID}' for proposal '${proposal.ID}' not found.`);
                }
                note.OriginProposalID = proposal.ID;
                if (proposal.ProposalType === 'Promote To Canon' && decision === 'Approved') {
                    note.IsCanonical = true;
                    note.Status = 'Active';
                }
                if (!(await note.Save())) {
                    throw new Error(`Failed updating note '${note.ID}': ${note.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                targetEntityName = NOTE_ENTITY;
                targetRecordID = note.ID;
                targetStatus = note.Status;
            }
            break;
        }
        case 'Draft Skill': {
            if (proposal.AppliedSkillID) {
                const skill = await provider.GetEntityObject<MJAISkillEntity>(SKILL_ENTITY, contextUser);
                if (!(await skill.InnerLoad(CompositeKey.FromID(proposal.AppliedSkillID)))) { // first-pk-ok: MJ: AI Skills single PK ID
                    throw new Error(`Linked skill '${proposal.AppliedSkillID}' for proposal '${proposal.ID}' not found.`);
                }
                skill.OriginProposalID = proposal.ID;
                if (decision === 'Approved') {
                    skill.IsCanonical = true;
                    skill.Status = 'Active';
                }
                if (!(await skill.Save())) {
                    throw new Error(`Failed updating skill '${skill.ID}': ${skill.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                targetEntityName = SKILL_ENTITY;
                targetRecordID = skill.ID;
                targetStatus = skill.Status;
            }
            break;
        }
        default: {
            // Other proposal types (Supersede Notes, Prompt Revision, Promote Workflow, Evolve Workflow)
            // are settled in Waves 5–6; mark Approved/Applied cleanly without mutating unlinked targets.
            break;
        }
    }

    const overruleReason = options?.HumanOverruleReason ?? responseData?.humanOverruleReason ?? null;
    if (overruleReason && overruleReason.trim().length > 0) {
        proposal.HumanOverruleReason = overruleReason.trim();
    }
    proposal.Status = 'Applied';
    proposal.AppliedAt = new Date();
    if (!(await proposal.Save())) {
        throw new Error(
            `Failed saving Applied status on proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }

    return {
        Found: true,
        Settled: true,
        AlreadySettled: false,
        ProposalID: proposal.ID,
        Decision: decision,
        ProposalStatus: proposal.Status,
        TargetEntityName: targetEntityName,
        TargetRecordID: targetRecordID,
        TargetStatus: targetStatus,
    };
}

async function applyCreateConceptProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: 'Approved' | 'Provisional',
    payload: ParsedConceptPayload,
    responseData: ProposalSettlementResponseData | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    let concept: MJGraphConceptEntity;
    if (proposal.AppliedGraphConceptID) {
        concept = await loadConceptOrThrow(proposal.AppliedGraphConceptID, contextUser, provider);
    } else {
        if (!payload.graphId || !payload.name || !payload.conceptTypeId) {
            throw new Error(`Proposal '${proposal.ID}' lacks AppliedGraphConceptID and complete concept creation payload.`);
        }
        concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPT_ENTITY, contextUser);
        concept.NewRecord();
        concept.GraphID = payload.graphId;
        concept.Name = payload.name;
        concept.ConceptTypeID = payload.conceptTypeId;
        concept.AuthorityTierID = payload.authorityTierId ?? null;
        concept.ParentID = payload.parentId ?? null;
        concept.Description = payload.description ?? proposal.Claim;
        concept.Specification = payload.specification ?? null;
        concept.Synonyms = payload.synonyms && payload.synonyms.length > 0 ? JSON.stringify(payload.synonyms) : null;
        concept.Origin = 'Inferred';
    }

    if (responseData?.name && responseData.name.trim().length > 0) {
        concept.Name = responseData.name.trim();
    }
    if (responseData?.description && responseData.description.trim().length > 0) {
        concept.Description = responseData.description.trim();
    }
    if (responseData?.specification !== undefined) {
        concept.Specification = responseData.specification;
    }
    if (Array.isArray(responseData?.synonyms)) {
        const cleaned = responseData.synonyms.map((s) => s.trim()).filter((s) => s.length > 0);
        concept.Synonyms = cleaned.length > 0 ? JSON.stringify(cleaned) : null;
    }

    concept.Status = decision;
    if (!(await concept.Save())) {
        throw new Error(
            `Failed saving concept '${concept.Name}' (${concept.ID}) as '${decision}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return concept;
}

async function applyCreateEdgeProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: 'Approved' | 'Provisional',
    payload: ParsedEdgePayload,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphEdgeEntity> {
    let edge: MJGraphEdgeEntity;
    if (proposal.AppliedGraphEdgeID) {
        edge = await loadEdgeOrThrow(proposal.AppliedGraphEdgeID, contextUser, provider);
    } else {
        if (
            !payload.graphId ||
            !payload.edgeTypeId ||
            !payload.sourceEntityId ||
            !payload.sourceRecordId ||
            !payload.targetEntityId ||
            !payload.targetRecordId
        ) {
            throw new Error(`Proposal '${proposal.ID}' lacks AppliedGraphEdgeID and complete edge creation payload.`);
        }
        edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, contextUser);
        edge.NewRecord();
        edge.GraphID = payload.graphId;
        edge.EdgeTypeID = payload.edgeTypeId;
        edge.SourceEntityID = payload.sourceEntityId;
        edge.SourceRecordID = payload.sourceRecordId;
        edge.TargetEntityID = payload.targetEntityId;
        edge.TargetRecordID = payload.targetRecordId;
        edge.Weight = payload.weight ?? 1.0;
        edge.Confidence = payload.confidence ?? null;
        edge.Description = payload.description ?? proposal.Claim;
        edge.Attributes = payload.attributes ? JSON.stringify(payload.attributes) : null;
        edge.Origin = 'Inferred';
    }

    edge.Status = decision;
    if (!(await edge.Save())) {
        throw new Error(
            `Failed saving edge '${edge.ID}' as '${decision}' for proposal '${proposal.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return edge;
}

async function applyAddSynonymProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    payload: ParsedConceptPayload,
    responseData: ProposalSettlementResponseData | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    const conceptID = proposal.AppliedGraphConceptID ?? payload.conceptId;
    if (!conceptID) {
        throw new Error(`Add Synonym proposal '${proposal.ID}' has no target concept ID.`);
    }
    const concept = await loadConceptOrThrow(conceptID, contextUser, provider);
    const existing = parseSynonymsArray(concept.Synonyms);
    const toAdd = [
        ...(payload.proposedSynonym ? [payload.proposedSynonym] : []),
        ...(payload.synonyms ?? []),
        ...(responseData?.synonyms ?? []),
    ]
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    const seen = new Set(existing.map((s) => s.toLowerCase()));
    seen.add(concept.Name.trim().toLowerCase());
    const merged = [...existing];
    for (const candidate of toAdd) {
        const key = candidate.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            merged.push(candidate);
        }
    }
    concept.Synonyms = merged.length > 0 ? JSON.stringify(merged) : null;
    if (!(await concept.Save())) {
        throw new Error(
            `Failed adding synonym to concept '${concept.ID}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return concept;
}

async function applyReviseConceptProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    payload: ParsedConceptPayload,
    responseData: ProposalSettlementResponseData | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    const conceptID = proposal.AppliedGraphConceptID ?? payload.conceptId;
    if (!conceptID) {
        throw new Error(`${proposal.ProposalType} proposal '${proposal.ID}' has no target concept ID.`);
    }
    const concept = await loadConceptOrThrow(conceptID, contextUser, provider);
    if (responseData?.description ?? payload.description) {
        concept.Description = (responseData?.description ?? payload.description)!.trim();
    }
    if (responseData?.specification !== undefined) {
        concept.Specification = responseData.specification;
    } else if (payload.specification !== undefined) {
        concept.Specification = payload.specification;
    }
    if (Array.isArray(responseData?.synonyms)) {
        concept.Synonyms = responseData.synonyms.length > 0 ? JSON.stringify(responseData.synonyms) : null;
    } else if (Array.isArray(payload.synonyms)) {
        concept.Synonyms = payload.synonyms.length > 0 ? JSON.stringify(payload.synonyms) : null;
    }
    if (!(await concept.Save())) {
        throw new Error(
            `Failed revising concept '${concept.ID}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return concept;
}

/**
 * Synchronously settles the ledger proposal linked to an answered `MJ: AI Agent Requests` row
 * (`Status` = `'Approved' | 'Rejected' | 'Responded'`), without ever waking or re-running any agent.
 */
export async function SettleProposalFromAgentRequest(
    request: Pick<MJAIAgentRequestEntity, 'ID' | 'Status' | 'Response' | 'ResponseSchema' | 'ResponseData'>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ProposalSettlementResult> {
    let proposal = await FindProposalForApprovalRequest(request.ID, contextUser, provider);
    if (!proposal) {
        const meta = ParseProposalSettlementMetadata(request.ResponseSchema);
        if (meta?.proposalId) {
            const candidate = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, contextUser);
            if (await candidate.InnerLoad(CompositeKey.FromID(meta.proposalId))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
                // Only settle if ApprovalRequestID matches this request (or was not yet stamped).
                if (!candidate.ApprovalRequestID || UUIDsEqual(candidate.ApprovalRequestID, request.ID)) {
                    proposal = candidate;
                }
            }
        }
    }

    if (!proposal) {
        return {
            Found: false,
            Settled: false,
            AlreadySettled: false,
            ProposalID: null,
            Decision: null,
            ProposalStatus: null,
            TargetEntityName: null,
            TargetRecordID: null,
            TargetStatus: null,
        };
    }

    const parsedData = request.ResponseData ? SafeJSONParse<ProposalSettlementResponseData>(request.ResponseData) : null;
    const decision = resolveDecisionFromRequest(request.Status, parsedData);
    if (!decision) {
        return {
            Found: true,
            Settled: false,
            AlreadySettled: false,
            ProposalID: proposal.ID,
            Decision: null,
            ProposalStatus: proposal.Status,
            TargetEntityName: resolveTargetEntityName(proposal),
            TargetRecordID: resolveTargetRecordID(proposal),
            TargetStatus: null,
            ErrorMessage: `Request '${request.ID}' status '${request.Status}' did not map to a settlement decision.`,
        };
    }

    try {
        return await SettleCanonProposal(proposal, decision, contextUser, provider, {
            ResponseData: parsedData,
            HumanOverruleReason: parsedData?.humanOverruleReason ?? request.Response ?? null,
        });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        LogError(`SettleProposalFromAgentRequest failed for request '${request.ID}' / proposal '${proposal.ID}': ${message}`);
        throw error;
    }
}

function resolveDecisionFromRequest(
    requestStatus: MJAIAgentRequestEntity['Status'],
    responseData: ProposalSettlementResponseData | null,
): ProposalSettlementDecision | null {
    if (requestStatus === 'Rejected') {
        return 'Rejected';
    }
    if (requestStatus === 'Approved') {
        return 'Approved';
    }
    if (requestStatus === 'Responded') {
        const rawDecision = (responseData?.decision ?? responseData?.action ?? '').trim().toLowerCase();
        if (rawDecision === 'reject' || rawDecision === 'rejected') {
            return 'Rejected';
        }
        if (rawDecision === 'provisional') {
            return 'Provisional';
        }
        if (
            rawDecision === 'approve' ||
            rawDecision === 'approved' ||
            rawDecision === 'deprecate' ||
            rawDecision === 'attach_source' ||
            rawDecision === 'keep'
        ) {
            return 'Approved';
        }
    }
    return null;
}

async function loadConceptOrThrow(
    conceptID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    const concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPT_ENTITY, contextUser);
    if (!(await concept.InnerLoad(CompositeKey.FromID(conceptID)))) { // first-pk-ok: MJ: Graph Concepts single PK ID
        throw new Error(`Linked MJ: Graph Concepts record '${conceptID}' could not be loaded.`);
    }
    return concept;
}

async function loadEdgeOrThrow(
    edgeID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphEdgeEntity> {
    const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, contextUser);
    if (!(await edge.InnerLoad(CompositeKey.FromID(edgeID)))) { // first-pk-ok: MJ: Graph Edges single PK ID
        throw new Error(`Linked MJ: Graph Edges record '${edgeID}' could not be loaded.`);
    }
    return edge;
}

function parseSynonymsArray(raw: string | null | undefined): string[] {
    if (!raw || raw.trim().length === 0) {
        return [];
    }
    const parsed = SafeJSONParse<ProposalJsonValue>(raw);
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

function resolveTargetEntityName(proposal: MJAIAgentLearningCycleProposalEntity): string | null {
    if (proposal.AppliedGraphConceptID) return CONCEPT_ENTITY;
    if (proposal.AppliedGraphEdgeID) return EDGE_ENTITY;
    if (proposal.AppliedNoteID) return NOTE_ENTITY;
    if (proposal.AppliedSkillID) return SKILL_ENTITY;
    return proposal.AppliedEntity ?? null;
}

function resolveTargetRecordID(proposal: MJAIAgentLearningCycleProposalEntity): string | null {
    return (
        proposal.AppliedGraphConceptID ??
        proposal.AppliedGraphEdgeID ??
        proposal.AppliedNoteID ??
        proposal.AppliedSkillID ??
        proposal.AppliedRecordID ??
        null
    );
}
