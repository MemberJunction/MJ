/**
 * @fileoverview Persistence and A67 in-place re-open helpers for {@link RunCanonContradictionSweep}
 * (Wave 5 Slice 5.6 / D37 / Decision A67 / Findings 602, 756, 1214, 1218).
 *
 * Extracted from `CanonContradictionSweep.ts` to keep every source module strictly under 1000 lines.
 *
 * @module @memberjunction/content-pipeline
 */

import {
    CompositeKey,
    type IMetadataProvider,
    LogError,
    LogWarning,
    RunInEntityTransaction,
    ServerOperationScopeManager,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    CanonicalizeUndirectedEdgeEndpoints,
    FormatNeutralProposalReviewRequestText,
    GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION,
    HasProposalLedgerEntity,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
} from '@memberjunction/core-entities';
import { NormalizeUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { AssertPipelineProposerStatus } from '../stages/EntityGraphProposalBridge.js';
import {
    ComputeContradictionPairFingerprintHash,
    type ValidatedCanonContradictionVerdict,
} from './CanonContradictionSweepHelpers.js';
import type { CanonContradictionConceptSummary } from './CanonContradictionSweepProviders.js';

const DEFAULT_CONTRADICTION_EDGE_WEIGHT = 0.9; // High-priority review signal weight for proposed Contradicts edges
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const CONTRADICTS_EDGE_TYPE_NAME = 'Contradicts';

/** Candidate concept pair prepared for judging and persistence. */
export interface CandidateContradictionPair {
    readonly Key: string;
    readonly ConceptA: CanonContradictionConceptSummary;
    readonly ConceptB: CanonContradictionConceptSummary;
    readonly Similarity: number;
    readonly ReopenRejectedEdgeID: string | null;
}

/** One confirmed contradiction written by {@link RunCanonContradictionSweep}. */
export interface CanonContradictionMatch {
    readonly ConceptAID: string;
    readonly ConceptBID: string;
    readonly Similarity: number;
    readonly Confidence: number;
    readonly Reason: string;
    readonly HigherAuthorityNote?: string;
    readonly EdgeID: string;
    readonly ProposalID: string;
    readonly ApprovalRequestID: string;
}

/**
 * Re-verifies both concepts are still `Approved` in `graphID` right before writing (Finding 1218),
 * creates or A67-reopens the `Proposed` `Contradicts` edge inside a transaction, and records the
 * `'Resolve Graph Contradiction'` ledger proposal and non-waking human review request.
 *
 * Returns `null` when either concept is no longer `Approved`.
 */
export async function PersistProposedContradiction(params: {
    readonly GraphID: string;
    readonly ConceptEntityID: string;
    readonly ContradictsEdgeTypeID: string;
    readonly Pair: CandidateContradictionPair;
    readonly Verdict: ValidatedCanonContradictionVerdict;
    readonly ProposingModelID?: string | null;
    readonly RequestForUserID: string | null;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<CanonContradictionMatch | null> {
    if (!HasProposalLedgerEntity(params.Provider)) {
        throw new Error(`RunCanonContradictionSweep requires '${PROPOSAL_LEDGER_ENTITY}' metadata to be loaded; refusing to write an unlinked Contradicts edge.`);
    }

    const endpoints = CanonicalizeUndirectedEdgeEndpoints(params.ConceptEntityID, params.Pair.ConceptA.ID, params.ConceptEntityID, params.Pair.ConceptB.ID);
    const sourceConcept = UUIDsEqual(endpoints.SourceRecordID, params.Pair.ConceptA.ID) ? params.Pair.ConceptA : params.Pair.ConceptB;
    const targetConcept = UUIDsEqual(endpoints.TargetRecordID, params.Pair.ConceptA.ID) ? params.Pair.ConceptA : params.Pair.ConceptB;

    if (!(await verifyConceptsStillApproved(params.GraphID, sourceConcept.ID, targetConcept.ID, params.ContextUser, params.Provider))) {
        LogWarning(
            `CanonContradictionSweep: skipping contradiction proposal for pair (${sourceConcept.ID}, ${targetConcept.ID}) because one or both concepts are no longer Approved.`,
        );
        return null;
    }

    const proposingModelId = params.ProposingModelID?.trim() ?? '';
    if (proposingModelId.length === 0) {
        throw new Error(
            `RunCanonContradictionSweep: contradiction judge did not report ModelID for pair ('${sourceConcept.ID}', '${targetConcept.ID}'); refusing to record proposal without ProposingModelID (Finding 756).`,
        );
    }

    const similarityRounded = Number(params.Pair.Similarity.toFixed(4));
    const edgeStatus: MJGraphEdgeEntity['Status'] = 'Proposed';
    AssertPipelineProposerStatus(edgeStatus, 'RunCanonContradictionSweep');
    const pairFpHash = ComputeContradictionPairFingerprintHash(sourceConcept, targetConcept);

    return RunInEntityTransaction(toTransactableProvider(params.Provider), async () => {
        const edge = params.Pair.ReopenRejectedEdgeID
            ? await reopenRejectedContradictionEdge({
                  RejectedEdgeID: params.Pair.ReopenRejectedEdgeID,
                  Confidence: params.Verdict.Confidence,
                  Description: params.Verdict.Reason,
                  Similarity: similarityRounded,
                  HigherAuthorityNote: params.Verdict.HigherAuthorityNote,
                  ContextUser: params.ContextUser,
                  Provider: params.Provider,
              })
            : await createProposedContradictionEdge({
                  GraphID: params.GraphID,
                  ContradictsEdgeTypeID: params.ContradictsEdgeTypeID,
                  Endpoints: endpoints,
                  Confidence: params.Verdict.Confidence,
                  Status: edgeStatus,
                  Description: params.Verdict.Reason,
                  Similarity: similarityRounded,
                  HigherAuthorityNote: params.Verdict.HigherAuthorityNote,
                  ContextUser: params.ContextUser,
                  Provider: params.Provider,
              });

        const rationale = [
            `Vector-neighbor contradiction sweep detected a conflict between Approved concepts (similarity ${similarityRounded}, confidence ${params.Verdict.Confidence.toFixed(2)}).`,
            ...(params.Verdict.HigherAuthorityNote ? [`Authority note: ${params.Verdict.HigherAuthorityNote}`] : []),
        ].join(' ');
        const revisionSuffix = params.Pair.ReopenRejectedEdgeID ? `:rev:${pairFpHash.slice(0, 16)}` : '';

        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Resolve Graph Contradiction',
                SamplerStrategy: 'Contradiction Sweep',
                GraphID: params.GraphID,
                Title: `Contradicts: ${sourceConcept.Name} <-> ${targetConcept.Name}`,
                Claim: params.Verdict.Reason,
                Rationale: rationale,
                ProblemKey: `canon:contradiction-sweep:${NormalizeUUID(params.GraphID)}:${NormalizeUUID(endpoints.SourceRecordID)}:${NormalizeUUID(endpoints.TargetRecordID)}${revisionSuffix}`,
                SourceTrustCeiling: 'Approved Canon',
                ProposingModelID: proposingModelId,
                AppliedGraphEdgeID: edge.ID,
                ProposedPayload: {
                    proposalKind: 'ResolveGraphContradiction',
                    graphId: params.GraphID,
                    edgeId: edge.ID,
                    edgeTypeId: params.ContradictsEdgeTypeID,
                    edgeTypeName: CONTRADICTS_EDGE_TYPE_NAME,
                    sourceEntityId: endpoints.SourceEntityID,
                    sourceRecordId: endpoints.SourceRecordID,
                    targetEntityId: endpoints.TargetEntityID,
                    targetRecordId: endpoints.TargetRecordID,
                    weight: edge.Weight,
                    confidence: params.Verdict.Confidence,
                    similarity: similarityRounded,
                    description: params.Verdict.Reason,
                    ...(params.Verdict.HigherAuthorityNote ? { higherAuthorityNote: params.Verdict.HigherAuthorityNote } : {}),
                },
                Sources: [
                    { Kind: 'GraphConcept', GraphConceptID: sourceConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' },
                    { Kind: 'GraphConcept', GraphConceptID: targetConcept.ID, Role: 'Bridge Node', TrustTier: 'Approved Canon' },
                ],
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({ ProposalType: 'Resolve Graph Contradiction', GraphID: params.GraphID, EdgeID: edge.ID }),
                    RequestForUserID: params.RequestForUserID,
                },
            },
            params.ContextUser,
            params.Provider,
        );

        if (!recorded.ApprovalRequestID) {
            throw new Error(`RunCanonContradictionSweep expected a human review request (ApprovalRequestID) for contradiction proposal '${recorded.ProposalID}'.`);
        }

        return {
            ConceptAID: sourceConcept.ID,
            ConceptBID: targetConcept.ID,
            Similarity: params.Pair.Similarity,
            Confidence: params.Verdict.Confidence,
            Reason: params.Verdict.Reason,
            ...(params.Verdict.HigherAuthorityNote ? { HigherAuthorityNote: params.Verdict.HigherAuthorityNote } : {}),
            EdgeID: edge.ID,
            ProposalID: recorded.ProposalID,
            ApprovalRequestID: recorded.ApprovalRequestID,
        };
    });
}

async function verifyConceptsStillApproved(
    graphID: string,
    conceptAID: string,
    conceptBID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const checkOne = async (conceptID: string): Promise<boolean> => {
        const entity = await provider.GetEntityObject<MJGraphConceptEntity>(GRAPH_CONCEPTS_ENTITY, contextUser);
        if (!(await entity.InnerLoad(CompositeKey.FromID(conceptID)))) return false; // first-pk-ok: MJ: Graph Concepts single PK ID
        return entity.Status === 'Approved' && UUIDsEqual(entity.GraphID, graphID);
    };
    const [aOk, bOk] = await Promise.all([checkOne(conceptAID), checkOne(conceptBID)]);
    return aOk && bOk;
}

async function createProposedContradictionEdge(input: {
    readonly GraphID: string;
    readonly ContradictsEdgeTypeID: string;
    readonly Endpoints: ReturnType<typeof CanonicalizeUndirectedEdgeEndpoints>;
    readonly Confidence: number;
    readonly Status: MJGraphEdgeEntity['Status'];
    readonly Description: string;
    readonly Similarity: number;
    readonly HigherAuthorityNote?: string;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<MJGraphEdgeEntity> {
    const edge = await input.Provider.GetEntityObject<MJGraphEdgeEntity>(GRAPH_EDGES_ENTITY, input.ContextUser);
    edge.NewRecord();
    edge.GraphID = input.GraphID;
    edge.EdgeTypeID = input.ContradictsEdgeTypeID;
    edge.SourceEntityID = input.Endpoints.SourceEntityID;
    edge.SourceRecordID = input.Endpoints.SourceRecordID;
    edge.TargetEntityID = input.Endpoints.TargetEntityID;
    edge.TargetRecordID = input.Endpoints.TargetRecordID;
    edge.Weight = DEFAULT_CONTRADICTION_EDGE_WEIGHT;
    edge.Confidence = input.Confidence;
    edge.Origin = 'Inferred';
    edge.Status = input.Status;
    edge.Description = input.Description;
    // Finding 1238: `conceptContentFingerprints` is strictly server-owned and stamped by
    // `MJGraphEdgeEntityServer` when the edge enters `Rejected` status.
    edge.Attributes = JSON.stringify({
        similarity: input.Similarity,
        ...(input.HigherAuthorityNote ? { higherAuthorityNote: input.HigherAuthorityNote } : {}),
    });
    if (!(await edge.Save())) {
        const msg = `RunCanonContradictionSweep failed saving Proposed Contradicts edge between '${input.Endpoints.SourceRecordID}' and '${input.Endpoints.TargetRecordID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
    return edge;
}

async function reopenRejectedContradictionEdge(input: {
    readonly RejectedEdgeID: string;
    readonly Confidence: number;
    readonly Description: string;
    readonly Similarity: number;
    readonly HigherAuthorityNote?: string;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<MJGraphEdgeEntity> {
    // Finding 1248: load the stored Rejected edge as the system user (exempt from A69 redaction)
    // so `priorRejections[].previousDescription` and `existingAttrs` always preserve the full
    // unredacted stored text, even when the sweep caller lacks visibility on one endpoint concept.
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(input.Provider);
    if (!systemUser) {
        throw new Error(
            `RunCanonContradictionSweep cannot re-open Rejected edge '${input.RejectedEdgeID}': no system user available to read unredacted stored edge fields.`,
        );
    }
    const edge = await input.Provider.GetEntityObject<MJGraphEdgeEntity>(GRAPH_EDGES_ENTITY, systemUser);
    if (!(await edge.InnerLoad(CompositeKey.FromID(input.RejectedEdgeID)))) { // first-pk-ok: MJ: Graph Edges single PK ID
        throw new Error(`RunCanonContradictionSweep could not load Rejected edge '${input.RejectedEdgeID}' to re-open.`);
    }
    if (edge.Status !== 'Rejected') {
        throw new Error(`RunCanonContradictionSweep refused re-opening non-Rejected edge '${input.RejectedEdgeID}' (status='${edge.Status}').`);
    }

    const existingAttrs = edge.Attributes ? (SafeJSONParse<Record<string, unknown>>(edge.Attributes) ?? {}) : {};
    const priorRejections = Array.isArray(existingAttrs['priorRejections'])
        ? [...(existingAttrs['priorRejections'] as unknown[])]
        : [];
    priorRejections.push({
        reviewedByUserId: existingAttrs['ReviewedByUserID'] ?? null,
        reviewedAt: existingAttrs['ReviewedAt'] ?? null,
        previousDescription: edge.Description ?? null,
        previousConfidence: edge.Confidence ?? null,
        previousConceptContentFingerprints: existingAttrs['conceptContentFingerprints'] ?? null,
        reopenedAt: new Date().toISOString(),
    });

    // Finding 1238: keep `existingAttrs['conceptContentFingerprints']` untouched on reopen;
    // `MJGraphEdgeEntityServer` owns it and will overwrite it with fresh fingerprints if rejected again.
    const nextAttrs: Record<string, unknown> = {
        ...existingAttrs,
        similarity: input.Similarity,
        priorRejections,
    };
    if (input.HigherAuthorityNote) {
        nextAttrs['higherAuthorityNote'] = input.HigherAuthorityNote;
    } else {
        delete nextAttrs['higherAuthorityNote'];
    }

    edge.ContextCurrentUser = input.ContextUser;
    edge.Status = 'Proposed';
    edge.Confidence = input.Confidence;
    edge.Description = input.Description;
    edge.Attributes = JSON.stringify(nextAttrs);

    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [GRAPH_EDGES_ENTITY],
            userId: input.ContextUser.ID,
            targetRecordId: edge.ID,
        },
        () => edge.Save(),
    );
    if (!saved) {
        const msg = `RunCanonContradictionSweep failed re-opening Rejected edge '${input.RejectedEdgeID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
    return edge;
}

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

function toTransactableProvider(provider: IMetadataProvider): TransactableProvider {
    return 'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}
