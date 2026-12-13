import { RunInEntityTransaction, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { MJGraphConceptEntity, MJGraphEdgeEntity, MJGraphEntity } from '../generated/entity_subclasses';
import {
    FormatNeutralProposalReviewRequestText,
    HasProposalLedgerEntity,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    type CanonProposalSourceInput,
} from './CanonProposalLedger';
import type { DomainProposal } from './DomainClustering';
import { RunInDomainProposalWriterScope } from './canonProposalInternalScopes';
import { GraphEngine } from './GraphEngine';

const CONCEPT_ENTITY = 'MJ: Graph Concepts';
const EDGE_ENTITY = 'MJ: Graph Edges';
const ENTITY_ENTITY = 'MJ: Entities';
const DOMAIN_CONCEPT_TYPE = 'Domain';
const DESCRIBES_EDGE_TYPE = 'Describes';
const INFERRED_AUTHORITY_TIER = 'Inferred';

/** What {@link SaveDomainProposals} wrote. */
export interface SavedDomainProposals {
    ConceptIDs: string[];
    EdgeCount: number;
    /** Ledger proposal IDs created for the proposed Domain concepts (`MJ: AI Agent Learning Cycle Proposals`). */
    ConceptProposalIDs?: string[];
    /** Ledger proposal IDs created for the proposed Describes edges (`MJ: AI Agent Learning Cycle Proposals`). */
    EdgeProposalIDs?: string[];
    /** Review request IDs (`MJ: AI Agent Requests`) raised in the same transaction for Domain concepts (Finding 414). */
    ConceptApprovalRequestIDs?: string[];
    /** Review request IDs (`MJ: AI Agent Requests`) raised in the same transaction for Describes edges (Finding 414). */
    EdgeApprovalRequestIDs?: string[];
}

/** Thrown when saving a batch of domain proposals fails; `Saved` holds proposals committed before the error. */
export class DomainProposalSaveError extends Error {
    public readonly Saved: SavedDomainProposals;

    public constructor(message: string, saved: SavedDomainProposals) {
        super(message);
        this.name = 'DomainProposalSaveError';
        this.Saved = {
            ConceptIDs: [...saved.ConceptIDs],
            EdgeCount: saved.EdgeCount,
            ...(saved.ConceptProposalIDs ? { ConceptProposalIDs: [...saved.ConceptProposalIDs] } : {}),
            ...(saved.EdgeProposalIDs ? { EdgeProposalIDs: [...saved.EdgeProposalIDs] } : {}),
            ...(saved.ConceptApprovalRequestIDs ? { ConceptApprovalRequestIDs: [...saved.ConceptApprovalRequestIDs] } : {}),
            ...(saved.EdgeApprovalRequestIDs ? { EdgeApprovalRequestIDs: [...saved.EdgeApprovalRequestIDs] } : {}),
        };
    }
}

/** Typed configuration error thrown when server prerequisites (e.g., system user) are missing (Finding 688). */
export class DomainProposalConfigurationError extends DomainProposalSaveError {
    public constructor(message: string, saved: SavedDomainProposals) {
        super(message, saved);
        this.name = 'DomainProposalConfigurationError';
    }
}

/** The provider shape `RunInEntityTransaction` reads. */
type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

/**
 * Write domain proposals into `graph` for review: each becomes a `Proposed` `Domain` concept,
 * each member entity gets an `Inferred` + `Proposed` `Describes` edge to it carrying the member's
 * confidence, and every concept and edge is recorded in `MJ: AI Agent Learning Cycle Proposals`
 * with a non-waking `MJ: AI Agent Requests` review request (`RequestForUserID = null`, neutral text)
 * in the same transaction (Slice 4.2, Findings 414, 416, 417, 426, Frozen Test #8).
 * Nothing is approved here; approval goes through the normal review path.
 *
 * Every save runs as `user` through `provider`, so entity permissions apply. Each proposal is written
 * in one transaction (where the provider supports one), so a concept never lands without its edges,
 * ledger entries, or review requests. Throws {@link DomainProposalSaveError} with the failing save's
 * message and any proposals committed before the failure.
 */
export async function SaveDomainProposals(
    graph: MJGraphEntity,
    proposals: readonly DomainProposal[],
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<SavedDomainProposals> {
    const lookups = resolveLookups(graph, provider);
    const saved: SavedDomainProposals = {
        ConceptIDs: [],
        EdgeCount: 0,
        ConceptProposalIDs: [],
        EdgeProposalIDs: [],
        ConceptApprovalRequestIDs: [],
        EdgeApprovalRequestIDs: [],
    };
    try {
        // Finding 655/688/719: RecordCanonProposal -> ResolveProposalSourceFactsOrThrow requires
        // the server system user to read and score stored source facts. Checking it up front fails
        // fast with DomainProposalConfigurationError (CONFIGURATION_ERROR) before writing any graph rows.
        if (proposals.length > 0 && !(await WellKnownUserSource.Instance.GetSystemUser(provider))) {
            throw new DomainProposalConfigurationError(
                'System user is unavailable — cannot record Canon domain proposals without a server system user.',
                saved,
            );
        }
        for (const proposal of proposals) {
            // A server provider exposes entity transactions; a client one runs the work as-is.
            const one = await RunInEntityTransaction(provider as TransactableProvider, () =>
                saveOne(graph, proposal, lookups, user, provider),
            );
            saved.ConceptIDs.push(one.ConceptID);
            saved.EdgeCount += proposal.Members.length;
            saved.ConceptProposalIDs!.push(one.ConceptProposalID);
            saved.EdgeProposalIDs!.push(...one.EdgeProposalIDs);
            saved.ConceptApprovalRequestIDs!.push(one.ConceptApprovalRequestID);
            saved.EdgeApprovalRequestIDs!.push(...one.EdgeApprovalRequestIDs);
        }
        return saved;
    } catch (error: unknown) {
        if (error instanceof DomainProposalSaveError) {
            throw error;
        }
        const msg = error instanceof Error ? error.message : String(error);
        throw new DomainProposalSaveError(msg, saved);
    }
}

interface SavedOneDomainProposal {
    readonly ConceptID: string;
    readonly ConceptProposalID: string;
    readonly ConceptApprovalRequestID: string;
    readonly EdgeProposalIDs: string[];
    readonly EdgeApprovalRequestIDs: string[];
}

interface WriterLookups {
    DomainTypeID: string;
    DescribesTypeID: string;
    DescribesWeight: number;
    InferredTierID: string | null;
    EntityEntityID: string;
    ConceptEntityID: string;
}

function resolveLookups(graph: MJGraphEntity, provider: IMetadataProvider): WriterLookups {
    // Finding 426: fail explicitly if the proposal ledger entity is missing — never write unlinked rows.
    if (!HasProposalLedgerEntity(provider)) {
        throw new Error(
            `SaveDomainProposals requires '${PROPOSAL_LEDGER_ENTITY}' metadata to be loaded; refusing to write unlinked graph rows.`,
        );
    }
    const engine = GraphEngine.Instance;
    const domainType = engine.ConceptTypes.find((t) => t.Name.trim().toLowerCase() === DOMAIN_CONCEPT_TYPE.toLowerCase());
    const describes = engine.EdgeTypes.find(
        (t) => t.Name.trim().toLowerCase() === DESCRIBES_EDGE_TYPE.toLowerCase() && (t.GraphID == null || UUIDsEqual(t.GraphID, graph.ID)),
    );
    const inferredTier = engine.AuthorityTiers.find((t) => t.Name.trim().toLowerCase() === INFERRED_AUTHORITY_TIER.toLowerCase());
    const entityEntity = provider.EntityByName(ENTITY_ENTITY);
    const conceptEntity = provider.EntityByName(CONCEPT_ENTITY);
    if (!domainType) {
        throw new Error(`The "${DOMAIN_CONCEPT_TYPE}" graph concept type is not defined.`);
    }
    if (!describes) {
        throw new Error(`The "${DESCRIBES_EDGE_TYPE}" edge type is not defined for graph "${graph.Name}".`);
    }
    if (!entityEntity || !conceptEntity) {
        throw new Error(`Entity metadata for "${ENTITY_ENTITY}" or "${CONCEPT_ENTITY}" is not loaded.`);
    }
    return {
        DomainTypeID: domainType.ID,
        DescribesTypeID: describes.ID,
        DescribesWeight: describes.DefaultWeight,
        InferredTierID: inferredTier?.ID ?? null,
        EntityEntityID: entityEntity.ID,
        ConceptEntityID: conceptEntity.ID,
    };
}

async function saveOne(
    graph: MJGraphEntity,
    proposal: DomainProposal,
    lookups: WriterLookups,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<SavedOneDomainProposal> {
    const concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPT_ENTITY, user);
    concept.NewRecord();
    concept.GraphID = graph.ID;
    concept.Name = proposal.Name;
    concept.ConceptTypeID = lookups.DomainTypeID;
    if (lookups.InferredTierID != null) {
        concept.AuthorityTierID = lookups.InferredTierID;
    }
    concept.Description = proposal.Description;
    concept.Status = 'Proposed';
    if (!(await concept.Save())) {
        throw new Error(`Saving proposed concept "${proposal.Name}" failed: ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }

    const conceptSources: CanonProposalSourceInput[] = proposal.Members.map((member) => ({
        Kind: 'Record',
        EntityID: lookups.EntityEntityID,
        RecordID: member.EntityID,
        Role: 'Bridge Node',
        TrustTier: 'Verified Active',
    }));
    // Findings 698 & 706: keep `user` as the proposer of record (preserving self-settlement separation)
    // while authorizing schema-metadata citations strictly via the server-internal DomainProposalWriter
    // scope at create and the server-stamped frozen ResponseSchema marker on the linked review request.
    const recordedConcept = await RunInDomainProposalWriterScope(concept.ID, user.ID, () =>
        RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'DBAutoDoc',
                GraphID: graph.ID,
                Title: `Propose domain "${proposal.Name}"`,
                Claim: `Propose Domain concept "${proposal.Name}" grouping ${proposal.Members.length} entities (cohesion ${Math.round(proposal.Cohesion * 100)}%).`,
                Rationale: proposal.Description,
                ProblemKey: `canon:domain:${NormalizeUUID(graph.ID)}:${proposal.Name.trim().toLowerCase()}`,
                SourceTrustCeiling: 'Verified Active',
                AppliedGraphConceptID: concept.ID,
                ProposedPayload: {
                    proposalKind: 'CreateCanonConcept',
                    graphId: graph.ID,
                    conceptId: concept.ID,
                    name: proposal.Name,
                    conceptTypeId: lookups.DomainTypeID,
                    authorityTierId: lookups.InferredTierID,
                    description: proposal.Description,
                    cohesion: proposal.Cohesion,
                    memberEntityIds: proposal.Members.map((m) => m.EntityID),
                },
                Sources: conceptSources,
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({
                        ProposalType: 'Create Canon Concept',
                        GraphID: graph.ID,
                        ConceptID: concept.ID,
                    }),
                    RequestForUserID: null,
                },
            },
            user,
            provider,
        ),
    );
    if (!recordedConcept.ApprovalRequestID) {
        throw new Error(`SaveDomainProposals: expected ApprovalRequestID for concept proposal '${recordedConcept.ProposalID}'.`);
    }

    const edgeProposalIDs: string[] = [];
    const edgeApprovalRequestIDs: string[] = [];
    for (const member of proposal.Members) {
        const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, user);
        edge.NewRecord();
        edge.GraphID = graph.ID;
        edge.EdgeTypeID = lookups.DescribesTypeID;
        edge.SourceEntityID = lookups.EntityEntityID;
        edge.SourceRecordID = member.EntityID; // MJ: Entities has a single-column key, so the compact form is the bare ID
        edge.TargetEntityID = lookups.ConceptEntityID;
        edge.TargetRecordID = concept.ID;
        edge.Weight = lookups.DescribesWeight;
        edge.Description = `Proposed member of "${proposal.Name}" (share of its links inside the group: ${Math.round(member.Confidence * 100)}%).`;
        edge.Origin = 'Inferred';
        edge.Status = 'Proposed';
        edge.Confidence = member.Confidence;
        if (!(await edge.Save())) {
            throw new Error(`Saving the Describes edge from "${member.EntityName}" to "${proposal.Name}" failed: ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        const recordedEdge = await RunInDomainProposalWriterScope(edge.ID, user.ID, () =>
            RecordCanonProposal(
                {
                    ProposalType: 'Create Graph Edge',
                    SamplerStrategy: 'DBAutoDoc',
                    GraphID: graph.ID,
                    Title: `Describes: ${member.EntityName} -> ${proposal.Name}`,
                    Claim: `Entity "${member.EntityName}" describes proposed Domain "${proposal.Name}" (confidence ${Math.round(member.Confidence * 100)}%).`,
                    Rationale: edge.Description,
                    ProblemKey: `canon:domain-edge:${NormalizeUUID(graph.ID)}:${NormalizeUUID(member.EntityID)}:${NormalizeUUID(concept.ID)}`,
                    SourceTrustCeiling: 'Verified Active',
                    AppliedGraphEdgeID: edge.ID,
                    ProposedPayload: {
                        proposalKind: 'CreateGraphEdge',
                        graphId: graph.ID,
                        edgeId: edge.ID,
                        edgeTypeId: lookups.DescribesTypeID,
                        sourceEntityId: lookups.EntityEntityID,
                        sourceRecordId: member.EntityID,
                        targetEntityId: lookups.ConceptEntityID,
                        targetRecordId: concept.ID,
                        weight: lookups.DescribesWeight,
                        confidence: member.Confidence,
                        description: edge.Description,
                    },
                    Sources: [
                        {
                            Kind: 'Record',
                            EntityID: lookups.EntityEntityID,
                            RecordID: member.EntityID,
                            Role: 'Bridge Node',
                            TrustTier: 'Verified Active',
                        },
                        {
                            Kind: 'GraphConcept',
                            GraphConceptID: concept.ID,
                            Role: 'Other',
                            TrustTier: 'Verified Active',
                        },
                    ],
                    ReviewRequest: {
                        RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                        RequestText: FormatNeutralProposalReviewRequestText({
                            ProposalType: 'Create Graph Edge',
                            GraphID: graph.ID,
                            ConceptID: concept.ID,
                            EdgeID: edge.ID,
                        }),
                        RequestForUserID: null,
                    },
                },
                user,
                provider,
            ),
        );
        if (!recordedEdge.ApprovalRequestID) {
            throw new Error(`SaveDomainProposals: expected ApprovalRequestID for edge proposal '${recordedEdge.ProposalID}'.`);
        }
        edgeProposalIDs.push(recordedEdge.ProposalID);
        edgeApprovalRequestIDs.push(recordedEdge.ApprovalRequestID);
    }
    return {
        ConceptID: concept.ID,
        ConceptProposalID: recordedConcept.ProposalID,
        ConceptApprovalRequestID: recordedConcept.ApprovalRequestID,
        EdgeProposalIDs: edgeProposalIDs,
        EdgeApprovalRequestIDs: edgeApprovalRequestIDs,
    };
}
