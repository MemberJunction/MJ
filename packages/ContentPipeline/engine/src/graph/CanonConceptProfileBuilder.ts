/**
 * @fileoverview Concept Profile Builder (Wave 6 / Slice 6.2, D23).
 *
 * Selects the most-connected `Approved` concepts in a Canon graph, gathers their visible
 * `SourcedFrom` `MJ: Content Item Chunks` (enforcing per-graph Read + `ResolveVisibility`),
 * builds a structured `Specification` profile draft where **every fact** carries a verified,
 * clickable deep-link citation token `[[MJ: Content Item Chunks|<ID>|<Name> #<Sequence>]]`,
 * drops any ungrounded or hidden-chunk fact (fail closed), and writes deduplicated
 * `'Update Concept Profile'` proposals through {@link RecordCanonProposal} (never mutating
 * `concept.Specification` directly — Frozen Test #8).
 *
 * @module @memberjunction/content-pipeline
 */

import {
    FormatVisibilityNodeKey,
    LogError,
    ResolveVisibility,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    ComputeCanonProposalClaimHash,
    GraphEngine,
    HasRejectedProposalWithClaimHash,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    RecordCanonProposal,
    type CanonProposalSourceInput,
    type MJAIAgentLearningCycleProposalEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import {
    ComputeContentHashAsync,
    EscapeSQLString,
    NormalizeUUID,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';

const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';

const DEFAULT_MAX_CONCEPTS = 10; // Default top-N most-connected concepts profiled per run
const DEFAULT_MAX_FACTS_PER_CONCEPT = 12; // Bounds profile specification size for reviewer readability
const MAX_FACT_TEXT_CHARS = 400; // Caps deterministic fallback fact excerpt length per chunk

/** A verified visible `SourcedFrom` chunk backing a concept profile. */
export interface VisibleConceptSourceChunk {
    readonly ChunkID: string;
    readonly ContentItemID: string;
    readonly ContentItemName: string;
    readonly Sequence: number;
    readonly Text: string;
    readonly CitationToken: string;
}

/** Candidate fact returned by a pluggable synthesizer before fail-closed grounding validation. */
export interface CandidateConceptProfileFact {
    readonly Statement: string;
    readonly SourceChunkID: string;
}

/** Verified, grounded fact included in a concept profile `Specification` draft. */
export interface GroundedConceptProfileFact {
    readonly Statement: string;
    readonly SourceChunkID: string;
    readonly ContentItemID: string;
    readonly ContentItemName: string;
    readonly ChunkSequence: number;
    readonly CitationToken: string;
}

/** Pluggable synthesizer turning a concept and its visible source chunks into candidate facts. */
export type ConceptProfileFactSynthesizer = (input: {
    readonly Concept: Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'Description' | 'Specification'>;
    readonly Chunks: readonly VisibleConceptSourceChunk[];
    readonly MaxFacts: number;
}) => Promise<readonly CandidateConceptProfileFact[]>;

/** Input to {@link CanonConceptProfileBuilder.BuildProfiles}. */
export interface BuildConceptProfilesInput {
    readonly GraphID: string;
    /** Optional explicit concept IDs to profile; when omitted, selects the most-connected Approved concepts. */
    readonly ConceptIDs?: readonly string[];
    /** Maximum number of concepts to profile in one run (default 10). */
    readonly MaxConcepts?: number;
    /** Maximum number of grounded facts per concept profile (default 12). */
    readonly MaxFactsPerConcept?: number;
    /** Optional audience readers for shared-room visibility intersection. */
    readonly AudienceReaders?: readonly UserInfo[];
    /** Optional pluggable model synthesizer; defaults to deterministic chunk-sentence extraction. */
    readonly Synthesizer?: ConceptProfileFactSynthesizer;
    /** Optional target reviewer user ID for raised review requests (null = steward inbox). */
    readonly RequestForUserID?: string | null;
    /** Optional proposing model ID recorded on the ledger proposal. */
    readonly ProposingModelID?: string | null;
    /** When true, computes drafts and grounding stats without writing proposals to the ledger. */
    readonly DryRun?: boolean;
}

/** Per-concept outcome returned in {@link BuildConceptProfilesResult}. */
export interface ConceptProfileOutcome {
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly EdgeDegree: number;
    readonly VisibleChunkCount: number;
    readonly GroundedFacts: readonly GroundedConceptProfileFact[];
    readonly DroppedUngroundedFacts: number;
    readonly SpecificationDraft: string | null;
    readonly ProposalID: string | null;
    readonly ApprovalRequestID: string | null;
    readonly Status: 'Proposed' | 'DryRun' | 'SkippedDuplicate' | 'SkippedNoGroundedFacts';
}

/** Aggregate result of {@link CanonConceptProfileBuilder.BuildProfiles}. */
export interface BuildConceptProfilesResult {
    readonly GraphID: string;
    readonly EvaluatedConcepts: number;
    readonly CreatedProposals: number;
    readonly SkippedDuplicates: number;
    readonly SkippedNoGroundedFacts: number;
    readonly Outcomes: readonly ConceptProfileOutcome[];
}

/** Formats the clickable MJ deep-link citation token for a `MJ: Content Item Chunks` row. */
export function FormatChunkCitationToken(chunkId: string, contentItemName: string, sequence: number): string {
    const safeName = (contentItemName || 'Content Chunk').replace(/[|\[\]]/g, '').trim() || 'Content Chunk';
    return `[[MJ: Content Item Chunks|${chunkId}|${safeName} #${sequence}]]`;
}

/**
 * Validates candidate profile facts fail-closed against the concept's verified visible `SourcedFrom`
 * chunks. Any fact with an empty statement or a `SourceChunkID` not present in `visibleChunks`
 * is dropped and counted.
 */
export function ValidateGroundedProfileFacts(
    candidates: readonly CandidateConceptProfileFact[],
    visibleChunks: readonly VisibleConceptSourceChunk[],
    maxFacts: number = DEFAULT_MAX_FACTS_PER_CONCEPT,
): { readonly Grounded: GroundedConceptProfileFact[]; readonly DroppedCount: number } {
    const chunkById = new UUIDMap<VisibleConceptSourceChunk>();
    for (const chunk of visibleChunks) {
        chunkById.Set(chunk.ChunkID, chunk);
    }

    const grounded: GroundedConceptProfileFact[] = [];
    const seenStatements = new Set<string>();
    let droppedCount = 0;

    for (const candidate of candidates) {
        const statement = (candidate.Statement ?? '').replace(/\s+/g, ' ').trim();
        const chunk = candidate.SourceChunkID ? chunkById.Get(candidate.SourceChunkID) : undefined;
        if (!statement || !chunk) {
            droppedCount++;
            continue;
        }
        const dedupKey = `${NormalizeUUID(chunk.ChunkID)}:${statement.toLowerCase()}`;
        if (seenStatements.has(dedupKey)) {
            continue;
        }
        seenStatements.add(dedupKey);
        grounded.push({
            Statement: statement,
            SourceChunkID: chunk.ChunkID,
            ContentItemID: chunk.ContentItemID,
            ContentItemName: chunk.ContentItemName,
            ChunkSequence: chunk.Sequence,
            CitationToken: chunk.CitationToken,
        });
        if (grounded.length >= maxFacts) {
            break;
        }
    }

    return { Grounded: grounded, DroppedCount: droppedCount };
}

/** Renders grounded profile facts into a structured Markdown `Specification` draft with per-fact citations. */
export function RenderConceptProfileSpecification(
    conceptName: string,
    facts: readonly GroundedConceptProfileFact[],
): string {
    const lines: string[] = [`## Concept Profile: ${conceptName}`, ''];
    for (const fact of facts) {
        lines.push(`- ${fact.Statement} ${fact.CitationToken}`);
    }
    return lines.join('\n');
}

/** Deterministic fallback fact extractor when no model synthesizer is supplied. */
function extractDeterministicChunkFacts(
    chunks: readonly VisibleConceptSourceChunk[],
    maxFacts: number,
): CandidateConceptProfileFact[] {
    const out: CandidateConceptProfileFact[] = [];
    for (const chunk of chunks) {
        const cleaned = chunk.Text.replace(/\s+/g, ' ').trim();
        if (!cleaned) continue;
        const firstSentenceMatch = cleaned.match(/^(.+?[.!?])(\s|$)/);
        const rawStatement = firstSentenceMatch ? firstSentenceMatch[1] : cleaned;
        const statement =
            rawStatement.length > MAX_FACT_TEXT_CHARS
                ? `${rawStatement.slice(0, MAX_FACT_TEXT_CHARS - 1).trimEnd()}…`
                : rawStatement;
        out.push({ Statement: statement, SourceChunkID: chunk.ChunkID });
        if (out.length >= maxFacts) {
            break;
        }
    }
    return out;
}

type ConceptRow = Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Name' | 'Description' | 'Specification' | 'Status'>;
type EdgeRow = Pick<
    MJGraphEdgeEntity,
    'ID' | 'GraphID' | 'EdgeType' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID' | 'Status'
>;
type ChunkRow = Pick<MJContentItemChunkEntity, 'ID' | 'ContentItemID' | 'Sequence' | 'Text'>;
type ContentItemRow = Pick<MJContentItemEntity, 'ID' | 'Name'>;

/**
 * Service implementing Slice 6.2 (D23): builds grounded concept profile `Specification` drafts for
 * the most-connected Approved concepts and submits them as deduplicated `'Update Concept Profile'`
 * proposals through `CanonProposalLedger`.
 */
export class CanonConceptProfileBuilder {
    public async BuildProfiles(
        input: BuildConceptProfilesInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<BuildConceptProfilesResult> {
        const canRead = await GraphEngine.Instance.CanUserReadGraph(contextUser, input.GraphID, provider);
        if (!canRead) {
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' lacks Read permission on graph '${input.GraphID}'.`,
            );
        }

        const maxConcepts = Math.max(1, Math.floor(input.MaxConcepts ?? DEFAULT_MAX_CONCEPTS));
        const maxFacts = Math.max(1, Math.floor(input.MaxFactsPerConcept ?? DEFAULT_MAX_FACTS_PER_CONCEPT));
        const principals = buildPrincipalsWithCaller(contextUser, input.AudienceReaders);

        const rankedConcepts = await this.selectMostConnectedApprovedConcepts(
            input.GraphID,
            input.ConceptIDs,
            maxConcepts,
            principals,
            contextUser,
            provider,
        );

        const outcomes: ConceptProfileOutcome[] = [];
        let createdProposals = 0;
        let skippedDuplicates = 0;
        let skippedNoGroundedFacts = 0;

        for (const item of rankedConcepts) {
            const visibleChunks = await this.gatherVisibleSourceChunks(
                input.GraphID,
                item.Concept.ID,
                principals,
                contextUser,
                provider,
            );
            if (visibleChunks.length === 0) {
                skippedNoGroundedFacts++;
                outcomes.push({
                    ConceptID: item.Concept.ID,
                    ConceptName: item.Concept.Name,
                    EdgeDegree: item.Degree,
                    VisibleChunkCount: 0,
                    GroundedFacts: [],
                    DroppedUngroundedFacts: 0,
                    SpecificationDraft: null,
                    ProposalID: null,
                    ApprovalRequestID: null,
                    Status: 'SkippedNoGroundedFacts',
                });
                continue;
            }

            const rawFacts = input.Synthesizer
                ? await input.Synthesizer({
                      Concept: item.Concept,
                      Chunks: visibleChunks,
                      MaxFacts: maxFacts,
                  })
                : extractDeterministicChunkFacts(visibleChunks, maxFacts);

            const { Grounded: groundedFacts, DroppedCount: droppedUngrounded } = ValidateGroundedProfileFacts(
                rawFacts,
                visibleChunks,
                maxFacts,
            );

            if (groundedFacts.length === 0) {
                skippedNoGroundedFacts++;
                outcomes.push({
                    ConceptID: item.Concept.ID,
                    ConceptName: item.Concept.Name,
                    EdgeDegree: item.Degree,
                    VisibleChunkCount: visibleChunks.length,
                    GroundedFacts: [],
                    DroppedUngroundedFacts: droppedUngrounded,
                    SpecificationDraft: null,
                    ProposalID: null,
                    ApprovalRequestID: null,
                    Status: 'SkippedNoGroundedFacts',
                });
                continue;
            }

            const specificationDraft = RenderConceptProfileSpecification(item.Concept.Name, groundedFacts);
            if (input.DryRun) {
                outcomes.push({
                    ConceptID: item.Concept.ID,
                    ConceptName: item.Concept.Name,
                    EdgeDegree: item.Degree,
                    VisibleChunkCount: visibleChunks.length,
                    GroundedFacts: groundedFacts,
                    DroppedUngroundedFacts: droppedUngrounded,
                    SpecificationDraft: specificationDraft,
                    ProposalID: null,
                    ApprovalRequestID: null,
                    Status: 'DryRun',
                });
                continue;
            }

            const problemKey = `concept-profile:${NormalizeUUID(input.GraphID)}:${NormalizeUUID(item.Concept.ID)}`;
            const specDigest = (await ComputeContentHashAsync({ specification: specificationDraft })).slice(0, 16);
            const claimText = `Synthesize grounded concept profile for '${item.Concept.Name}' (spec:${specDigest}) from ${groundedFacts.length} verified SourcedFrom chunk fact(s).`;
            const claimHash = await ComputeCanonProposalClaimHash(
                'Update Concept Profile',
                input.GraphID,
                `${problemKey}|${claimText}`,
            );

            const [alreadyOpen, previouslyRejected] = await Promise.all([
                this.hasOpenProfileProposal(problemKey, claimHash, contextUser, provider),
                HasRejectedProposalWithClaimHash(claimHash, contextUser, provider),
            ]);
            if (alreadyOpen || previouslyRejected) {
                skippedDuplicates++;
                outcomes.push({
                    ConceptID: item.Concept.ID,
                    ConceptName: item.Concept.Name,
                    EdgeDegree: item.Degree,
                    VisibleChunkCount: visibleChunks.length,
                    GroundedFacts: groundedFacts,
                    DroppedUngroundedFacts: droppedUngrounded,
                    SpecificationDraft: specificationDraft,
                    ProposalID: null,
                    ApprovalRequestID: null,
                    Status: 'SkippedDuplicate',
                });
                continue;
            }

            const chunksEntityID = provider.EntityByName?.(CHUNKS_ENTITY)?.ID;
            const sources: CanonProposalSourceInput[] = [
                {
                    Kind: 'GraphConcept',
                    GraphConceptID: item.Concept.ID,
                    Role: 'Supporting Note',
                    TrustTier: 'Approved Canon',
                },
            ];
            if (chunksEntityID) {
                const citedChunkIds = new UUIDSet();
                for (const f of groundedFacts) {
                    if (!citedChunkIds.Has(f.SourceChunkID)) {
                        citedChunkIds.Add(f.SourceChunkID);
                        sources.push({
                            Kind: 'Record',
                            EntityID: chunksEntityID,
                            RecordID: f.SourceChunkID,
                            Role: 'Supporting Note',
                            TrustTier: 'Verified Active',
                        });
                    }
                }
            }

            let recorded: Awaited<ReturnType<typeof RecordCanonProposal>>;
            try {
                recorded = await RecordCanonProposal(
                    {
                        ProposalType: 'Update Concept Profile',
                        SamplerStrategy: 'Document Extraction',
                        Title: `Update concept profile for ${item.Concept.Name}`,
                        Claim: claimText,
                        Rationale: `Concept '${item.Concept.Name}' has ${item.Degree} active graph edge(s) and ${visibleChunks.length} visible SourcedFrom chunk(s). Every fact links directly to its source chunk.`,
                        ProblemKey: problemKey,
                        ClaimHash: claimHash,
                        GraphID: input.GraphID,
                        AppliedGraphConceptID: item.Concept.ID,
                        ProposingModelID: input.ProposingModelID ?? null,
                        ProposedPayload: {
                            graphId: input.GraphID,
                            conceptId: item.Concept.ID,
                            specification: specificationDraft,
                            facts: groundedFacts.map((f) => ({
                                statement: f.Statement,
                                sourceChunkId: f.SourceChunkID,
                                contentItemId: f.ContentItemID,
                                contentItemName: f.ContentItemName,
                                chunkSequence: f.ChunkSequence,
                                citationToken: f.CitationToken,
                            })),
                            sourceChunkIds: Array.from(new Set(groundedFacts.map((f) => f.SourceChunkID))),
                        },
                        Sources: sources,
                        ReviewRequest: {
                            RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                            RequestText: `Review concept profile proposal for concept '${item.Concept.ID}' (${groundedFacts.length} cited fact(s)).`,
                            RequestForUserID: input.RequestForUserID ?? null,
                        },
                    },
                    contextUser,
                    provider,
                );
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                if (msg.includes('D68 duplicate rejection')) {
                    skippedDuplicates++;
                    outcomes.push({
                        ConceptID: item.Concept.ID,
                        ConceptName: item.Concept.Name,
                        EdgeDegree: item.Degree,
                        VisibleChunkCount: visibleChunks.length,
                        GroundedFacts: groundedFacts,
                        DroppedUngroundedFacts: droppedUngrounded,
                        SpecificationDraft: specificationDraft,
                        ProposalID: null,
                        ApprovalRequestID: null,
                        Status: 'SkippedDuplicate',
                    });
                    continue;
                }
                throw err;
            }

            createdProposals++;
            outcomes.push({
                ConceptID: item.Concept.ID,
                ConceptName: item.Concept.Name,
                EdgeDegree: item.Degree,
                VisibleChunkCount: visibleChunks.length,
                GroundedFacts: groundedFacts,
                DroppedUngroundedFacts: droppedUngrounded,
                SpecificationDraft: specificationDraft,
                ProposalID: recorded.ProposalID,
                ApprovalRequestID: recorded.ApprovalRequestID,
                Status: 'Proposed',
            });
        }

        return {
            GraphID: input.GraphID,
            EvaluatedConcepts: rankedConcepts.length,
            CreatedProposals: createdProposals,
            SkippedDuplicates: skippedDuplicates,
            SkippedNoGroundedFacts: skippedNoGroundedFacts,
            Outcomes: outcomes,
        };
    }

    private async selectMostConnectedApprovedConcepts(
        graphId: string,
        explicitConceptIds: readonly string[] | undefined,
        maxConcepts: number,
        principals: readonly UserInfo[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<Array<{ readonly Concept: ConceptRow; readonly Degree: number }>> {
        const rv = RunView.FromMetadataProvider(provider);
        let filter = `[GraphID] = '${EscapeSQLString(graphId)}' AND [Status] = 'Approved'`;
        if (explicitConceptIds && explicitConceptIds.length > 0) {
            const idList = explicitConceptIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            filter += ` AND [ID] IN (${idList})`;
        }

        const conceptRes = await rv.RunView<ConceptRow>(
            {
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID', 'GraphID', 'Name', 'Description', 'Specification', 'Status'],
                ExtraFilter: filter,
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        );
        if (!conceptRes.Success) {
            throw new Error(`Failed loading Approved concepts for graph '${graphId}': ${conceptRes.ErrorMessage}`);
        }
        const rawConcepts = conceptRes.Results ?? [];
        if (rawConcepts.length === 0) {
            return [];
        }

        // Enforce unified visibility across all principals (D6/D7: never include Hidden/Redacted concepts).
        const visDecisions = await ResolveVisibility(
            rawConcepts.map((c) => ({ EntityName: CONCEPTS_ENTITY, RecordID: c.ID })),
            principals,
            { Provider: provider, Caller: 'CanonConceptProfileBuilder.SelectConcepts' },
        );
        const visibleConcepts = rawConcepts.filter(
            (c) => visDecisions.get(FormatVisibilityNodeKey({ EntityName: CONCEPTS_ENTITY, RecordID: c.ID }, provider))?.Outcome === 'Allowed',
        );
        if (visibleConcepts.length === 0) {
            return [];
        }

        // Count active edge degree for each visible concept inside this graph.
        const edgeRes = await rv.RunView<Pick<EdgeRow, 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID'>>(
            {
                EntityName: EDGES_ENTITY,
                Fields: ['SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
                ExtraFilter: `[GraphID] = '${EscapeSQLString(graphId)}' AND [Status] NOT IN ('Rejected', 'Deprecated')`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        );
        if (!edgeRes.Success) {
            LogError(`CanonConceptProfileBuilder: failed reading edges for degree count: ${edgeRes.ErrorMessage}`);
        }

        const conceptEntityID = provider.EntityByName?.(CONCEPTS_ENTITY)?.ID;
        const degreeById = new UUIDMap<number>();
        for (const c of visibleConcepts) {
            degreeById.Set(c.ID, 0);
        }

        for (const edge of edgeRes.Results ?? []) {
            if (
                edge.SourceRecordID &&
                (!conceptEntityID || UUIDsEqual(edge.SourceEntityID, conceptEntityID)) &&
                degreeById.Has(edge.SourceRecordID)
            ) {
                degreeById.Set(edge.SourceRecordID, (degreeById.Get(edge.SourceRecordID) ?? 0) + 1);
            }
            if (
                edge.TargetRecordID &&
                (!conceptEntityID || UUIDsEqual(edge.TargetEntityID, conceptEntityID)) &&
                degreeById.Has(edge.TargetRecordID)
            ) {
                degreeById.Set(edge.TargetRecordID, (degreeById.Get(edge.TargetRecordID) ?? 0) + 1);
            }
        }

        return visibleConcepts
            .map((concept) => ({ Concept: concept, Degree: degreeById.Get(concept.ID) ?? 0 }))
            .sort((a, b) => {
                if (b.Degree !== a.Degree) return b.Degree - a.Degree;
                const nameCmp = a.Concept.Name.localeCompare(b.Concept.Name);
                if (nameCmp !== 0) return nameCmp;
                return a.Concept.ID.localeCompare(b.Concept.ID);
            })
            .slice(0, maxConcepts);
    }

    private async gatherVisibleSourceChunks(
        graphId: string,
        conceptId: string,
        principals: readonly UserInfo[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<VisibleConceptSourceChunk[]> {
        const rv = RunView.FromMetadataProvider(provider);
        const conceptEntityID = provider.EntityByName?.(CONCEPTS_ENTITY)?.ID;
        const chunksEntityID = provider.EntityByName?.(CHUNKS_ENTITY)?.ID;
        if (!conceptEntityID || !chunksEntityID) {
            return [];
        }

        const platform = (provider as { PlatformKey?: string }).PlatformKey;
        const srcMatch =
            platform === 'postgresql'
                ? `LOWER([SourceRecordID]) = '${EscapeSQLString(conceptId.trim().toLowerCase())}'`
                : `[SourceRecordID] = '${EscapeSQLString(conceptId.trim())}'`;

        const edgeRes = await rv.RunView<Pick<EdgeRow, 'TargetRecordID'>>(
            {
                EntityName: EDGES_ENTITY,
                Fields: ['TargetRecordID'],
                ExtraFilter:
                    `[GraphID] = '${EscapeSQLString(graphId)}'` +
                    ` AND [EdgeType] = 'SourcedFrom'` +
                    ` AND [SourceEntityID] = '${EscapeSQLString(conceptEntityID)}'` +
                    ` AND ${srcMatch}` +
                    ` AND [TargetEntityID] = '${EscapeSQLString(chunksEntityID)}'` +
                    ` AND [Status] NOT IN ('Rejected', 'Deprecated')`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        );
        if (!edgeRes.Success) {
            LogError(`CanonConceptProfileBuilder: failed reading SourcedFrom edges: ${edgeRes.ErrorMessage}`);
            return [];
        }

        const chunkIds = new UUIDSet();
        for (const e of edgeRes.Results ?? []) {
            if (e.TargetRecordID?.trim()) {
                chunkIds.Add(e.TargetRecordID.trim());
            }
        }
        if (chunkIds.Size === 0) {
            return [];
        }

        // Enforce ResolveVisibility on every chunk BEFORE reading text.
        const chunkIdArray = Array.from(chunkIds);
        const visDecisions = await ResolveVisibility(
            chunkIdArray.map((id) => ({ EntityName: CHUNKS_ENTITY, RecordID: id })),
            principals,
            { Provider: provider, Caller: 'CanonConceptProfileBuilder.GatherChunks' },
        );
        const allowedChunkIds = chunkIdArray.filter(
            (id) => visDecisions.get(FormatVisibilityNodeKey({ EntityName: CHUNKS_ENTITY, RecordID: id }, provider))?.Outcome === 'Allowed',
        );
        if (allowedChunkIds.length === 0) {
            return [];
        }

        const chunkIn = allowedChunkIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const chunkRes = await rv.RunView<ChunkRow>(
            {
                EntityName: CHUNKS_ENTITY,
                Fields: ['ID', 'ContentItemID', 'Sequence', 'Text'],
                ExtraFilter: `[ID] IN (${chunkIn})`,
                OrderBy: 'Sequence ASC, ID ASC',
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
            contextUser,
        );
        if (!chunkRes.Success || !chunkRes.Results?.length) {
            return [];
        }

        const itemIds = new UUIDSet();
        for (const c of chunkRes.Results) {
            if (c.ContentItemID) itemIds.Add(c.ContentItemID);
        }
        const itemNamesById = new UUIDMap<string>();
        if (itemIds.Size > 0) {
            const itemIn = Array.from(itemIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const itemRes = await rv.RunView<ContentItemRow>(
                {
                    EntityName: CONTENT_ITEMS_ENTITY,
                    Fields: ['ID', 'Name'],
                    ExtraFilter: `[ID] IN (${itemIn})`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                contextUser,
            );
            for (const item of itemRes.Results ?? []) {
                itemNamesById.Set(item.ID, item.Name);
            }
        }

        const visibleChunks: VisibleConceptSourceChunk[] = [];
        for (const chunk of chunkRes.Results) {
            const text = (chunk.Text ?? '').trim();
            if (!text) continue;
            const contentItemName = itemNamesById.Get(chunk.ContentItemID) ?? 'Content Item';
            visibleChunks.push({
                ChunkID: chunk.ID,
                ContentItemID: chunk.ContentItemID,
                ContentItemName: contentItemName,
                Sequence: chunk.Sequence,
                Text: text,
                CitationToken: FormatChunkCitationToken(chunk.ID, contentItemName, chunk.Sequence),
            });
        }
        return visibleChunks;
    }

    private async hasOpenProfileProposal(
        problemKey: string,
        claimHash: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID'>>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: ['ID'],
                ExtraFilter:
                    `[ProposalType] = 'Update Concept Profile'` +
                    ` AND ([ClaimHash] = '${EscapeSQLString(claimHash)}' OR [ProblemKey] = '${EscapeSQLString(problemKey)}')` +
                    ` AND [Status] IN ('Draft', 'Verifying', 'Awaiting Approval')`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(
                `CanonConceptProfileBuilder: failed checking existing profile proposals: ${res.ErrorMessage}`,
            );
        }
        return Boolean(res.Results && res.Results.length > 0);
    }
}

function buildPrincipalsWithCaller(
    contextUser: UserInfo,
    audienceReaders?: readonly UserInfo[],
): readonly UserInfo[] {
    if (!audienceReaders?.length) {
        return [contextUser];
    }
    const seen = new UUIDSet();
    const result: UserInfo[] = [];
    for (const principal of [contextUser, ...audienceReaders]) {
        if (!principal?.ID || !seen.Has(principal.ID)) {
            if (principal?.ID) seen.Add(principal.ID);
            result.push(principal);
        }
    }
    return result;
}
