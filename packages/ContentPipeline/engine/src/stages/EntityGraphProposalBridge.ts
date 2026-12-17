/**
 * @fileoverview Bridges {@link EntityGraphOverlayStore} concept and edge writes into the unified
 * Canon Proposal Ledger (`MJ: AI Agent Learning Cycle Proposals` & `Proposal Sources`, Slice 4.2,
 * Frozen Test #8).
 *
 * Keeps proposal payload construction and source attachment cleanly separated from
 * `EntityGraphOverlayStore.ts` so both files stay focused and well under the file-size budget.
 *
 * @module @memberjunction/content-pipeline
 */

import { type IMetadataProvider, LogStatus, ServerOperationScopeManager, type UserInfo } from '@memberjunction/core';
import {
    FormatNeutralProposalReviewRequestText,
    GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
    HasProposalLedgerEntity,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    NormalizeGraphEdgeTypeName,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    type CanonProposalSamplerStrategy,
    type CanonProposalSourceInput,
    type CanonProposalType,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type ProposalJsonObject,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { SynthesizedGraphConcept, SynthesizedGraphEdge } from '@memberjunction/content-pipeline-base';
import { PROPOSED_SYNONYM_ATTRIBUTE_KEY } from '../graph/CanonConceptMatcher.js';

const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const ITEMS_ENTITY = 'MJ: Content Items';

/**
 * Saves a newly proposed `MJ: Graph Edges` row, entering {@link GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION}
 * ONLY when `initialProvenanceToken` is supplied for the very first `SourcedFrom` edge attached to
 * a brand-new `Inferred` `Proposed` concept created with that exact server token (Finding 418).
 */
export async function SaveProposedPipelineEdge(
    edgeEntity: MJGraphEdgeEntity,
    initialProvenanceToken: string | null,
    contextUser: UserInfo,
): Promise<boolean> {
    if (!initialProvenanceToken) {
        return edgeEntity.Save();
    }
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Graph Concepts', 'MJ: Graph Edges'],
            userId: contextUser.ID,
            operationToken: initialProvenanceToken,
        },
        () => edgeEntity.Save(),
    );
}

/**
 * Enforces Frozen Test #8 on the pipeline proposer: no proposer writes an `Approved` (or
 * `Provisional`) concept or edge row.
 */
export function AssertPipelineProposerStatus(status: string, operation: string): asserts status is 'Proposed' {
    if (status !== 'Proposed') {
        throw new Error(
            `Frozen Test #8 violation: ${operation} is a proposer and may only write 'Proposed' rows; received '${status}'.`,
        );
    }
}

/**
 * Records a newly written `Proposed` `MJ: Graph Concepts` row in `MJ: AI Agent Learning Cycle Proposals`
 * linked via `AppliedGraphConceptID` along with its chunk/item citation sources and a neutral,
 * unassigned review request (`RequestForUserID = null`, Findings 414, 416, 417, 426) in the same tx.
 */
export async function RecordPipelineConceptProposal(
    graphID: string,
    concept: SynthesizedGraphConcept,
    entity: MJGraphConceptEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string> {
    // Finding 426: fail explicitly when proposal ledger metadata is missing — never write unlinked rows.
    if (!HasProposalLedgerEntity(provider)) {
        throw new Error(
            `RecordPipelineConceptProposal requires '${PROPOSAL_LEDGER_ENTITY}' metadata to be loaded; refusing to write unlinked concept '${entity.ID}'.`,
        );
    }

    const sources = buildConceptSources(concept, provider);
    const recorded = await RecordCanonProposal(
        {
            ProposalType: 'Create Canon Concept',
            SamplerStrategy: 'Document Extraction',
            GraphID: graphID,
            Title: `Propose concept "${entity.Name}"`,
            Claim: `Propose ${concept.ConceptType} concept "${entity.Name}": ${entity.Description}`,
            Rationale: `Extracted from source content into graph '${graphID}' as a Proposed concept awaiting review.`,
            ProblemKey: `canon:extract-concept:${NormalizeUUID(graphID)}:${entity.Name.trim().toLowerCase()}`,
            SourceTrustCeiling: 'Untrusted External',
            ProposingModelID: concept.ProposingModelID?.trim() || null,
            AppliedGraphConceptID: entity.ID,
            ProposedPayload: {
                proposalKind: 'CreateCanonConcept',
                graphId: graphID,
                conceptId: entity.ID,
                name: entity.Name,
                conceptTypeId: entity.ConceptTypeID,
                authorityTierId: entity.AuthorityTierID,
                parentId: entity.ParentID,
                description: entity.Description,
                specification: entity.Specification,
                synonyms: [...concept.Synonyms],
            },
            Sources: sources,
            ScoringSignals: {
                ExtractionConfidence: concept.Confidence,
            },
            ReviewRequest: {
                RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                RequestText: FormatNeutralProposalReviewRequestText({
                    ProposalType: 'Create Canon Concept',
                    GraphID: graphID,
                    ConceptID: entity.ID,
                }),
                RequestForUserID: null,
            },
        },
        contextUser,
        provider,
    );
    return recorded.ProposalID;
}

/**
 * Records a newly written `Proposed` `MJ: Graph Edges` row in `MJ: AI Agent Learning Cycle Proposals`
 * linked via `AppliedGraphEdgeID` with a neutral, unassigned review request in the same transaction
 * (Findings 414, 416, 417, 426). When `proposedSynonym` is present from semantic `same` matching,
 * also records an `Add Synonym` proposal linked to the exact target concept.
 */
export async function RecordPipelineEdgeProposal(
    graphID: string,
    anchorConceptID: string,
    edge: SynthesizedGraphEdge,
    edgeEntity: MJGraphEdgeEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string> {
    // Finding 426: fail explicitly when proposal ledger metadata is missing — never write unlinked rows.
    if (!HasProposalLedgerEntity(provider)) {
        throw new Error(
            `RecordPipelineEdgeProposal requires '${PROPOSAL_LEDGER_ENTITY}' metadata to be loaded; refusing to write unlinked edge '${edgeEntity.ID}'.`,
        );
    }

    const isContradictsEdge = NormalizeGraphEdgeTypeName(edge.EdgeTypeName) === 'contradicts';
    const proposalType: CanonProposalType = isContradictsEdge ? 'Resolve Graph Contradiction' : 'Create Graph Edge';
    const samplerStrategy = resolveEdgeSamplerStrategy(edge);
    const sources = buildEdgeSources(edge, edgeEntity, provider);

    const payloadAttributes = toJsonObject(edge.Attributes);
    const recorded = await RecordCanonProposal(
        {
            ProposalType: proposalType,
            SamplerStrategy: samplerStrategy,
            GraphID: graphID,
            Title: `${edge.EdgeTypeName}: ${edge.SourceEntityName} -> ${edge.TargetEntityName}`,
            Claim: edge.Description?.trim() || `Proposed ${edge.EdgeTypeName} edge in graph '${graphID}'.`,
            Rationale: `Synthesized ${edge.EdgeTypeName} edge awaiting governance review.`,
            ProblemKey: `canon:extract-edge:${NormalizeUUID(graphID)}:${edge.EdgeTypeName.trim().toLowerCase()}:${NormalizeUUID(edgeEntity.SourceRecordID)}:${NormalizeUUID(edgeEntity.TargetRecordID)}`,
            SourceTrustCeiling: 'Untrusted External',
            ProposingModelID: edge.ProposingModelID?.trim() || null,
            AppliedGraphEdgeID: edgeEntity.ID,
            ProposedPayload: {
                proposalKind: proposalType === 'Resolve Graph Contradiction' ? 'ResolveGraphContradiction' : 'CreateGraphEdge',
                graphId: graphID,
                edgeId: edgeEntity.ID,
                edgeTypeId: edgeEntity.EdgeTypeID,
                edgeTypeName: edge.EdgeTypeName,
                sourceEntityId: edgeEntity.SourceEntityID,
                sourceRecordId: edgeEntity.SourceRecordID,
                targetEntityId: edgeEntity.TargetEntityID,
                targetRecordId: edgeEntity.TargetRecordID,
                weight: edgeEntity.Weight,
                confidence: edgeEntity.Confidence,
                description: edgeEntity.Description,
                attributes: payloadAttributes,
            },
            Sources: sources,
            ScoringSignals: {
                ExtractionConfidence: edgeEntity.Confidence ?? undefined,
            },
            ReviewRequest: {
                RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                RequestText: FormatNeutralProposalReviewRequestText({
                    ProposalType: proposalType,
                    GraphID: graphID,
                    EdgeID: edgeEntity.ID,
                }),
                RequestForUserID: null,
            },
        },
        contextUser,
        provider,
    );

    if (isContradictsEdge && !recorded.ApprovalRequestID) {
        throw new Error(
            `RecordPipelineEdgeProposal expected a human review request (ApprovalRequestID) for contradiction proposal '${recorded.ProposalID}'.`,
        );
    }

    const proposedSynonymRaw = edge.Attributes?.[PROPOSED_SYNONYM_ATTRIBUTE_KEY];
    if (typeof proposedSynonymRaw === 'string' && proposedSynonymRaw.trim().length > 0) {
        const synonym = proposedSynonymRaw.trim();
        const conceptEntityID = provider.EntityByName(CONCEPTS_ENTITY)?.ID;
        const srcIsConcept = Boolean(conceptEntityID && UUIDsEqual(edgeEntity.SourceEntityID, conceptEntityID));
        const tgtIsConcept = Boolean(conceptEntityID && UUIDsEqual(edgeEntity.TargetEntityID, conceptEntityID));
        // Finding 426: when both endpoints are concepts, resolve the matched anchor concept rather than
        // blindly picking SourceRecordID; for single-concept provenance edges pick that concept endpoint.
        const targetConceptID =
            srcIsConcept && tgtIsConcept
                ? (UUIDsEqual(anchorConceptID, edgeEntity.SourceRecordID) || UUIDsEqual(anchorConceptID, edgeEntity.TargetRecordID)
                    ? anchorConceptID
                    : edgeEntity.TargetRecordID)
                : srcIsConcept
                  ? edgeEntity.SourceRecordID
                  : tgtIsConcept
                    ? edgeEntity.TargetRecordID
                    : anchorConceptID;
        await RecordCanonProposal(
            {
                ProposalType: 'Add Synonym',
                SamplerStrategy: 'Resolution By Meaning',
                GraphID: graphID,
                Title: `Add synonym "${synonym}"`,
                Claim: `Add surface form "${synonym}" as a synonym on concept '${targetConceptID}'.`,
                Rationale: 'Semantic matcher bound a novel surface name to an existing concept (D15/D56).',
                ProblemKey: `canon:add-synonym:${NormalizeUUID(graphID)}:${NormalizeUUID(targetConceptID)}:${synonym.toLowerCase()}`,
                SourceTrustCeiling: 'Untrusted External',
                ProposingModelID: edge.ProposingModelID?.trim() || null,
                AppliedGraphConceptID: targetConceptID,
                AppliedGraphEdgeID: edgeEntity.ID,
                ProposedPayload: {
                    proposalKind: 'AddSynonym',
                    graphId: graphID,
                    conceptId: targetConceptID,
                    proposedSynonym: synonym,
                },
                Sources: [
                    {
                        Kind: 'GraphEdge',
                        GraphEdgeID: edgeEntity.ID,
                        Role: 'Other',
                        TrustTier: 'Untrusted External',
                    },
                    ...buildExtractingDocumentSource(edge, provider),
                ],
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: FormatNeutralProposalReviewRequestText({
                        ProposalType: 'Add Synonym',
                        GraphID: graphID,
                        ConceptID: targetConceptID,
                        EdgeID: edgeEntity.ID,
                    }),
                    RequestForUserID: null,
                },
            },
            contextUser,
            provider,
        );
    }

    return recorded.ProposalID;
}

function resolveEdgeSamplerStrategy(edge: SynthesizedGraphEdge): CanonProposalSamplerStrategy {
    if (NormalizeGraphEdgeTypeName(edge.EdgeTypeName) === 'contradicts') {
        return 'Graph Overlay Conflict';
    }
    if (
        edge.EdgeTypeName === 'BroaderThan' ||
        edge.EdgeTypeName === 'Broader Than' ||
        edge.EdgeTypeName === 'NarrowerThan' ||
        edge.EdgeTypeName === 'Same As' ||
        typeof edge.Attributes?.[PROPOSED_SYNONYM_ATTRIBUTE_KEY] === 'string'
    ) {
        return 'Resolution By Meaning';
    }
    return 'Document Extraction';
}

function buildConceptSources(concept: SynthesizedGraphConcept, provider: IMetadataProvider): CanonProposalSourceInput[] {
    const chunksEntityID = provider.EntityByName(CHUNKS_ENTITY)?.ID;
    const itemsEntityID = provider.EntityByName(ITEMS_ENTITY)?.ID;
    const sources: CanonProposalSourceInput[] = [];
    const seen = new Set<string>();
    for (const citation of concept.Citations ?? []) {
        if (chunksEntityID && citation.ChunkID && citation.ChunkID.trim().length > 0) {
            const key = `chunk:${citation.ChunkID.trim().toLowerCase()}`;
            if (!seen.has(key)) {
                seen.add(key);
                sources.push({
                    Kind: 'Record',
                    EntityID: chunksEntityID,
                    RecordID: citation.ChunkID.trim(),
                    Role: 'Other',
                    TrustTier: 'Untrusted External',
                });
            }
        } else if (itemsEntityID && citation.ContentItemID && citation.ContentItemID.trim().length > 0) {
            const key = `item:${citation.ContentItemID.trim().toLowerCase()}`;
            if (!seen.has(key)) {
                seen.add(key);
                sources.push({
                    Kind: 'Record',
                    EntityID: itemsEntityID,
                    RecordID: citation.ContentItemID.trim(),
                    Role: 'Other',
                    TrustTier: 'Untrusted External',
                });
            }
        }
    }
    return sources;
}

function buildExtractingDocumentSource(
    edge: SynthesizedGraphEdge,
    provider: IMetadataProvider,
): CanonProposalSourceInput[] {
    const chunksEntityID = provider.EntityByName(CHUNKS_ENTITY)?.ID;
    const itemsEntityID = provider.EntityByName(ITEMS_ENTITY)?.ID;
    const chunkID = edge.SourceChunkID?.trim() || '';
    const itemID = edge.SourceContentItemID?.trim() || '';
    if (chunksEntityID && chunkID) {
        return [
            {
                Kind: 'Record',
                EntityID: chunksEntityID,
                RecordID: chunkID,
                Role: 'Other',
                TrustTier: 'Untrusted External',
            },
        ];
    }
    if (itemsEntityID && itemID) {
        return [
            {
                Kind: 'Record',
                EntityID: itemsEntityID,
                RecordID: itemID,
                Role: 'Other',
                TrustTier: 'Untrusted External',
            },
        ];
    }
    if (NormalizeGraphEdgeTypeName(edge.EdgeTypeName) !== 'sourcedfrom') {
        if (chunkID || itemID) {
            LogStatus(
                `EntityGraphProposalBridge: missing entity metadata ('${CHUNKS_ENTITY}' / '${ITEMS_ENTITY}') for '${edge.EdgeTypeName}' edge ` +
                    `(${edge.SourceRecordID} -> ${edge.TargetRecordID}) despite extracting-document ID being present; proposal may be held in Draft.`,
            );
        } else {
            LogStatus(
                `EntityGraphProposalBridge: no SourceChunkID or SourceContentItemID on '${edge.EdgeTypeName}' edge ` +
                    `(${edge.SourceRecordID} -> ${edge.TargetRecordID}); proposal will omit extracting-document provenance and may be held in Draft.`,
            );
        }
    }
    return [];
}

function buildEdgeSources(
    edge: SynthesizedGraphEdge,
    edgeEntity: MJGraphEdgeEntity,
    provider: IMetadataProvider,
): CanonProposalSourceInput[] {
    const conceptEntityID = provider.EntityByName(CONCEPTS_ENTITY)?.ID;
    const sources: CanonProposalSourceInput[] = [];
    const seenRecords = new Set<string>();
    const appendEndpoint = (entityID: string, recordID: string): void => {
        if (!entityID || !recordID) {
            return;
        }
        const key = `${NormalizeUUID(entityID)}:${NormalizeUUID(recordID)}`;
        if (seenRecords.has(key)) {
            return;
        }
        seenRecords.add(key);
        if (conceptEntityID && UUIDsEqual(entityID, conceptEntityID)) {
            sources.push({
                Kind: 'GraphConcept',
                GraphConceptID: recordID,
                Role: 'Bridge Node',
                TrustTier: 'Untrusted External',
            });
        } else {
            sources.push({
                Kind: 'Record',
                EntityID: entityID,
                RecordID: recordID,
                Role: 'Other',
                TrustTier: 'Untrusted External',
            });
        }
    };
    appendEndpoint(edgeEntity.SourceEntityID, edgeEntity.SourceRecordID);
    appendEndpoint(edgeEntity.TargetEntityID, edgeEntity.TargetRecordID);
    // Finding 707: attach the extracting document/chunk so non-SourcedFrom edges (Measures,
    // RelatedTo, Contradicts between Proposed concepts, etc.) qualify on stored document provenance.
    for (const docSrc of buildExtractingDocumentSource(edge, provider)) {
        if (docSrc.Kind === 'Record' && docSrc.EntityID && docSrc.RecordID) {
            appendEndpoint(docSrc.EntityID, docSrc.RecordID);
        }
    }
    return sources;
}

function toJsonObject(raw: Record<string, unknown> | null | undefined): ProposalJsonObject | null {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const out: Record<string, string | number | boolean | null> = {};
    for (const [key, value] of Object.entries(raw)) {
        if (value === null) {
            out[key] = null;
        } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
            out[key] = value;
        }
    }
    return out;
}
