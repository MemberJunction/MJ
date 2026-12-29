/**
 * @fileoverview Concept Profile Builder (Wave 6 / Slice 6.2, D23; Slice 2 managed-prompt
 * synthesis, keyset-paged graph reads, and prompt-run cost/model attribution).
 *
 * Selects the most-connected `Approved` concepts in a Canon graph using keyset-paged reads,
 * gathers their visible `SourcedFrom` `MJ: Content Item Chunks` (enforcing per-graph `Use` on
 * writes / `Read` on dry runs + `ResolveVisibility`), synthesizes candidate facts through the
 * managed `'Canon Concept Profile Synthesis'` prompt via `AIPromptRunner`, drops any ungrounded
 * or hidden-chunk fact fail-closed, and writes deduplicated `'Update Concept Profile'` proposals
 * through {@link RecordCanonProposal} with their `MJ: AI Prompt Runs` IDs and proposing model ID
 * (never mutating `concept.Specification` directly — Frozen Test #8).
 *
 * @module @memberjunction/content-pipeline
 */

import {
    CompositeKey,
    FormatVisibilityNodeKey,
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
    type MJAIPromptRunEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { AIPromptParams, type AIPromptRunResult } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    CleanAndParseJSON,
    ComputeContentHashAsync,
    EscapeSQLString,
    NormalizeUUID,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    ExtractPromptRunCostUSD,
    NeutralizeDataBlockMarkers,
} from '../ManagedPromptConceptSynthesizer.js';

/** Managed prompt name executed through `AIPromptRunner` to synthesize grounded concept profile facts. */
export const CANON_CONCEPT_PROFILE_SYNTHESIS_PROMPT_NAME = 'Canon Concept Profile Synthesis';

const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';

const DEFAULT_MAX_CONCEPTS = 10; // Default top-N most-connected concepts profiled per run
const DEFAULT_MAX_FACTS_PER_CONCEPT = 12; // Bounds profile specification size for reviewer readability
const CONCEPT_PAGE_SIZE = 500; // Keyset-paged RunView batch size for Approved concepts
const EDGE_PAGE_SIZE = 1000; // Keyset-paged RunView batch size for graph edges
const IN_CLAUSE_BATCH_SIZE = 200; // Bounded SQL IN (...) batch size for chunk/content-item lookups

/** Minimal subset of `MJAIPromptRunEntity` inspected for concept profile cost/model attribution. */
export type ConceptProfilePromptRunSnapshot = Pick<
    MJAIPromptRunEntity,
    'ID' | 'ModelID' | 'TotalCost' | 'Cost' | 'DescendantCost'
>;

/** Aggregated cost, model, and prompt-run ID summary computed from `MJ: AI Prompt Runs`. */
export interface ConceptProfilePromptRunSummary {
    readonly TotalCostUSD: number;
    readonly HasUnknownCost: boolean;
    readonly ProposingModelID: string | null;
    readonly PromptRunIDs: readonly string[];
}

/** A verified visible `SourcedFrom` chunk backing a concept profile. */
export interface VisibleConceptSourceChunk {
    readonly ChunkID: string;
    readonly ContentItemID: string;
    readonly ContentItemName: string;
    readonly Sequence: number;
    readonly Text: string;
    readonly CitationToken: string;
}

/** Candidate fact returned by the managed synthesis prompt before fail-closed grounding validation. */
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
    /** Optional AI Configuration ID forwarded to the managed prompt runner. */
    readonly AIConfigurationID?: string | null;
    /** Optional explicit model ID override forwarded to the managed prompt runner. */
    readonly ModelID?: string | null;
    /** Optional `AIPromptRunner` factory for unit testing; defaults to `new AIPromptRunner()`. */
    readonly PromptRunnerFactory?: () => AIPromptRunner;
    /** Optional target reviewer user ID for raised review requests (null = steward inbox). */
    readonly RequestForUserID?: string | null;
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
    readonly ProposingModelID: string | null;
    readonly PromptRunIDs: readonly string[];
    readonly CostUSD: number | null;
    readonly Status: 'Proposed' | 'DryRun' | 'SkippedDuplicate' | 'SkippedNoGroundedFacts';
}

/** Aggregate result of {@link CanonConceptProfileBuilder.BuildProfiles}. */
export interface BuildConceptProfilesResult {
    readonly GraphID: string;
    readonly EvaluatedConcepts: number;
    readonly CreatedProposals: number;
    readonly SkippedDuplicates: number;
    readonly SkippedNoGroundedFacts: number;
    readonly TotalCostUSD: number;
    readonly HasUnknownCost: boolean;
    readonly PromptRunIDs: readonly string[];
    readonly Outcomes: readonly ConceptProfileOutcome[];
}

interface RawProfileSynthesisFactJson {
    statement?: string;
    Statement?: string;
    sourceChunkId?: string;
    SourceChunkID?: string;
}

interface RawProfileSynthesisPayload {
    facts?: RawProfileSynthesisFactJson[];
    Facts?: RawProfileSynthesisFactJson[];
}

/**
 * Single authoritative cost, model, and prompt-run ID computation function for
 * {@link CanonConceptProfileBuilder}. Reads spend and model attribution strictly from executed
 * `MJ: AI Prompt Runs` records (fail-closed on unknown cost per A2).
 */
export function ComputeConceptProfilePromptRunSummary(
    promptRuns: ReadonlyArray<ConceptProfilePromptRunSnapshot | undefined>,
): ConceptProfilePromptRunSummary {
    let totalCostUSD = 0;
    let hasUnknownCost = false;
    let proposingModelId: string | null = null;
    const promptRunIds: string[] = [];

    for (const pr of promptRuns) {
        const runId = pr?.ID?.trim();
        if (runId) {
            promptRunIds.push(runId);
        }
        const modelId = pr?.ModelID?.trim() || null;
        if (modelId && !proposingModelId) {
            proposingModelId = modelId;
        }
        const cost = ExtractPromptRunCostUSD(pr);
        if (cost === null) {
            hasUnknownCost = true;
        } else {
            totalCostUSD = Math.round((totalCostUSD + cost) * 1_000_000) / 1_000_000;
        }
    }

    return {
        TotalCostUSD: totalCostUSD,
        HasUnknownCost: hasUnknownCost,
        ProposingModelID: proposingModelId,
        PromptRunIDs: promptRunIds,
    };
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

type ConceptRow = Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Name' | 'Description' | 'Specification' | 'Status'>;
type EdgeRow = Pick<
    MJGraphEdgeEntity,
    'ID' | 'GraphID' | 'EdgeType' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID' | 'Status'
>;
type ChunkRow = Pick<MJContentItemChunkEntity, 'ID' | 'ContentItemID' | 'Sequence' | 'Text'>;
type ContentItemRow = Pick<MJContentItemEntity, 'ID' | 'Name'>;

async function runKeysetPagedSimpleView<T extends { readonly ID: string }>(
    rv: RunView,
    params: {
        readonly EntityName: string;
        readonly Fields: string[];
        readonly ExtraFilter: string;
        readonly PageSize: number;
    },
    contextUser: UserInfo,
    errorPrefix: string,
): Promise<T[]> {
    const rows: T[] = [];
    const seen = new UUIDSet();
    let lastKey: CompositeKey | undefined;

    while (true) {
        const res = await rv.RunView<T>(
            {
                EntityName: params.EntityName,
                Fields: params.Fields,
                ExtraFilter: params.ExtraFilter,
                OrderBy: 'ID ASC',
                AfterKey: lastKey,
                MaxRows: params.PageSize,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(`${errorPrefix}: ${res.ErrorMessage ?? 'unknown error'}`);
        }
        const page = res.Results ?? [];
        let addedInPage = 0;
        for (const row of page) {
            if (!row.ID || seen.Has(row.ID)) continue;
            seen.Add(row.ID);
            rows.push(row);
            addedInPage++;
        }
        if (page.length < params.PageSize || addedInPage === 0) {
            break;
        }
        const tail = page[page.length - 1];
        lastKey = CompositeKey.FromID(tail.ID); // first-pk-ok: only invoked for single-PK MJ core entities (Graph Concepts / Graph Edges)
    }

    return rows;
}

function parseSynthesisCandidates(rawPayload: RawProfileSynthesisPayload): CandidateConceptProfileFact[] {
    const rawFacts = Array.isArray(rawPayload.facts)
        ? rawPayload.facts
        : Array.isArray(rawPayload.Facts)
          ? rawPayload.Facts
          : [];
    const out: CandidateConceptProfileFact[] = [];
    for (const item of rawFacts) {
        if (!item || typeof item !== 'object') continue;
        out.push({
            Statement: String(item.statement ?? item.Statement ?? ''),
            SourceChunkID: String(item.sourceChunkId ?? item.SourceChunkID ?? ''),
        });
    }
    return out;
}

/**
 * Service implementing Slice 6.2 (D23): builds grounded concept profile `Specification` drafts for
 * the most-connected Approved concepts via `'Canon Concept Profile Synthesis'` (`AIPromptRunner`)
 * and submits them as deduplicated `'Update Concept Profile'` proposals through `CanonProposalLedger`.
 */
export class CanonConceptProfileBuilder {
    public async BuildProfiles(
        input: BuildConceptProfilesInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<BuildConceptProfilesResult> {
        const hasPermission = input.DryRun
            ? await GraphEngine.Instance.CanUserReadGraph(contextUser, input.GraphID, provider)
            : await GraphEngine.Instance.CanUserUseGraph(contextUser, input.GraphID, provider);
        if (!hasPermission) {
            const needed = input.DryRun ? 'Read' : 'Use';
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' lacks ${needed} permission on graph '${input.GraphID}'.`,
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

        const allPromptRuns: Array<ConceptProfilePromptRunSnapshot | undefined> = [];
        const outcomes: ConceptProfileOutcome[] = [];
        let createdProposals = 0;
        let skippedDuplicates = 0;
        let skippedNoGroundedFacts = 0;

        for (const item of rankedConcepts) {
            const problemKey = `concept-profile:${NormalizeUUID(input.GraphID)}:${NormalizeUUID(item.Concept.ID)}`;
            if (!input.DryRun) {
                const alreadyOpen = await this.hasOpenProfileProposal(problemKey, null, contextUser, provider);
                if (alreadyOpen) {
                    skippedDuplicates++;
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
                        ProposingModelID: null,
                        PromptRunIDs: [],
                        CostUSD: null,
                        Status: 'SkippedDuplicate',
                    });
                    continue;
                }
            }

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
                    ProposingModelID: null,
                    PromptRunIDs: [],
                    CostUSD: null,
                    Status: 'SkippedNoGroundedFacts',
                });
                continue;
            }

            const synthesized = await this.synthesizeFactsWithManagedPrompt(
                item.Concept,
                visibleChunks,
                maxFacts,
                input,
                contextUser,
                provider,
            );
            allPromptRuns.push(synthesized.PromptRun);
            const runSummary = ComputeConceptProfilePromptRunSummary([synthesized.PromptRun]);
            const conceptCostUSD = runSummary.HasUnknownCost ? null : runSummary.TotalCostUSD;
            const proposingModelId = runSummary.ProposingModelID ?? synthesized.ModelID;

            const { Grounded: groundedFacts, DroppedCount: droppedUngrounded } = ValidateGroundedProfileFacts(
                synthesized.Facts,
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
                    ProposingModelID: proposingModelId,
                    PromptRunIDs: runSummary.PromptRunIDs,
                    CostUSD: conceptCostUSD,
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
                    ProposingModelID: proposingModelId,
                    PromptRunIDs: runSummary.PromptRunIDs,
                    CostUSD: conceptCostUSD,
                    Status: 'DryRun',
                });
                continue;
            }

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
                    ProposingModelID: proposingModelId,
                    PromptRunIDs: runSummary.PromptRunIDs,
                    CostUSD: conceptCostUSD,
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
                        ProposingModelID: proposingModelId,
                        GeneratorMetadata: {
                            service: 'CanonConceptProfileBuilder',
                            promptName: CANON_CONCEPT_PROFILE_SYNTHESIS_PROMPT_NAME,
                            ...(runSummary.PromptRunIDs[0] ? { proposingPromptRunId: runSummary.PromptRunIDs[0] } : {}),
                            promptRunIds: [...runSummary.PromptRunIDs],
                            totalCostUSD: conceptCostUSD,
                        },
                        ProposedPayload: {
                            graphId: input.GraphID,
                            conceptId: item.Concept.ID,
                            specification: specificationDraft,
                            promptRunIds: [...runSummary.PromptRunIDs],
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
                        ProposingModelID: proposingModelId,
                        PromptRunIDs: runSummary.PromptRunIDs,
                        CostUSD: conceptCostUSD,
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
                ProposingModelID: proposingModelId,
                PromptRunIDs: runSummary.PromptRunIDs,
                CostUSD: conceptCostUSD,
                Status: 'Proposed',
            });
        }

        const totalSummary = ComputeConceptProfilePromptRunSummary(allPromptRuns);
        return {
            GraphID: input.GraphID,
            EvaluatedConcepts: rankedConcepts.length,
            CreatedProposals: createdProposals,
            SkippedDuplicates: skippedDuplicates,
            SkippedNoGroundedFacts: skippedNoGroundedFacts,
            TotalCostUSD: totalSummary.TotalCostUSD,
            HasUnknownCost: totalSummary.HasUnknownCost,
            PromptRunIDs: totalSummary.PromptRunIDs,
            Outcomes: outcomes,
        };
    }

    private async synthesizeFactsWithManagedPrompt(
        concept: ConceptRow,
        visibleChunks: readonly VisibleConceptSourceChunk[],
        maxFacts: number,
        input: BuildConceptProfilesInput,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<{
        readonly Facts: readonly CandidateConceptProfileFact[];
        readonly PromptRun: ConceptProfilePromptRunSnapshot | undefined;
        readonly ModelID: string | null;
    }> {
        await AIEngine.Instance.Config(false, contextUser, provider);
        const targetName = CANON_CONCEPT_PROFILE_SYNTHESIS_PROMPT_NAME.toLowerCase();
        const prompt = (AIEngine.Instance.Prompts ?? []).find(
            (p) => (p.Name ?? '').trim().toLowerCase() === targetName && p.Status === 'Active',
        );
        if (!prompt) {
            throw new Error(
                `CanonConceptProfileBuilder: active managed prompt '${CANON_CONCEPT_PROFILE_SYNTHESIS_PROMPT_NAME}' was not found in AIEngine.`,
            );
        }

        const promptParams = new AIPromptParams();
        promptParams.prompt = prompt;
        promptParams.contextUser = contextUser;
        promptParams.provider = provider;
        if (input.AIConfigurationID) {
            promptParams.configurationId = input.AIConfigurationID;
        }
        if (input.ModelID?.trim()) {
            promptParams.override = { modelId: input.ModelID.trim() };
        }
        promptParams.attemptJSONRepair = true;
        promptParams.skipValidation = false;
        promptParams.templateAutoescape = false;
        promptParams.data = {
            ConceptJson: NeutralizeDataBlockMarkers(
                JSON.stringify({
                    id: concept.ID,
                    name: concept.Name,
                    description: concept.Description ?? '',
                    currentSpecification: concept.Specification ?? '',
                }),
            ),
            ChunksJson: NeutralizeDataBlockMarkers(
                JSON.stringify(
                    visibleChunks.map((c) => ({
                        chunkId: c.ChunkID,
                        contentItemName: c.ContentItemName,
                        sequence: c.Sequence,
                        text: c.Text,
                    })),
                ),
            ),
            MaxFacts: maxFacts,
        };

        const runner = input.PromptRunnerFactory ? input.PromptRunnerFactory() : new AIPromptRunner();
        const runResult: AIPromptRunResult<RawProfileSynthesisPayload> =
            await runner.ExecutePrompt<RawProfileSynthesisPayload>(promptParams);
        if (typeof runner.FlushPendingSaves === 'function') {
            await runner.FlushPendingSaves();
        }
        if (!runResult.success) {
            throw new Error(
                `CanonConceptProfileBuilder: prompt '${CANON_CONCEPT_PROFILE_SYNTHESIS_PROMPT_NAME}' failed for concept '${concept.ID}': ${runResult.errorMessage ?? 'unknown error'}`,
            );
        }

        const rawPayload: RawProfileSynthesisPayload | null =
            typeof runResult.result === 'string'
                ? CleanAndParseJSON<RawProfileSynthesisPayload>(runResult.result)
                : runResult.result != null
                  ? runResult.result
                  : typeof runResult.rawResult === 'string'
                    ? CleanAndParseJSON<RawProfileSynthesisPayload>(runResult.rawResult)
                    : null;

        if (!rawPayload || typeof rawPayload !== 'object') {
            throw new Error(
                `CanonConceptProfileBuilder: prompt '${CANON_CONCEPT_PROFILE_SYNTHESIS_PROMPT_NAME}' returned empty or non-JSON output for concept '${concept.ID}'.`,
            );
        }

        const modelId =
            runResult.promptRun?.ModelID?.trim() ||
            runResult.modelInfo?.modelId?.trim() ||
            runResult.modelSelectionInfo?.modelSelected?.ID?.trim() ||
            null;
        return {
            Facts: parseSynthesisCandidates(rawPayload),
            PromptRun: runResult.promptRun,
            ModelID: modelId,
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

        const rawConcepts = await runKeysetPagedSimpleView<ConceptRow>(
            rv,
            {
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID', 'GraphID', 'Name', 'Description', 'Specification', 'Status'],
                ExtraFilter: filter,
                PageSize: CONCEPT_PAGE_SIZE,
            },
            contextUser,
            `CanonConceptProfileBuilder: failed loading Approved concepts for graph '${graphId}'`,
        );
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
            (c) =>
                visDecisions.get(FormatVisibilityNodeKey({ EntityName: CONCEPTS_ENTITY, RecordID: c.ID }, provider))
                    ?.Outcome === 'Allowed',
        );
        if (visibleConcepts.length === 0) {
            return [];
        }

        // Count active edge degree for each visible concept inside this graph using keyset-paged reads.
        const edges = await runKeysetPagedSimpleView<
            Pick<EdgeRow, 'ID' | 'SourceEntityID' | 'SourceRecordID' | 'TargetEntityID' | 'TargetRecordID'>
        >(
            rv,
            {
                EntityName: EDGES_ENTITY,
                Fields: ['ID', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
                ExtraFilter: `[GraphID] = '${EscapeSQLString(graphId)}' AND [Status] NOT IN ('Rejected', 'Deprecated')`,
                PageSize: EDGE_PAGE_SIZE,
            },
            contextUser,
            `CanonConceptProfileBuilder: failed loading edges for degree count in graph '${graphId}'`,
        );

        const conceptEntityID = provider.EntityByName?.(CONCEPTS_ENTITY)?.ID;
        const degreeById = new UUIDMap<number>();
        for (const c of visibleConcepts) {
            degreeById.Set(c.ID, 0);
        }

        for (const edge of edges) {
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
            throw new Error(
                `CanonConceptProfileBuilder requires '${CONCEPTS_ENTITY}' and '${CHUNKS_ENTITY}' metadata.`,
            );
        }

        const platform = (provider as { PlatformKey?: string }).PlatformKey;
        const srcMatch =
            platform === 'postgresql'
                ? `LOWER([SourceRecordID]) = '${EscapeSQLString(conceptId.trim().toLowerCase())}'`
                : `[SourceRecordID] = '${EscapeSQLString(conceptId.trim())}'`;

        const edges = await runKeysetPagedSimpleView<Pick<EdgeRow, 'ID' | 'TargetRecordID'>>(
            rv,
            {
                EntityName: EDGES_ENTITY,
                Fields: ['ID', 'TargetRecordID'],
                ExtraFilter:
                    `[GraphID] = '${EscapeSQLString(graphId)}'` +
                    ` AND [EdgeType] = 'SourcedFrom'` +
                    ` AND [SourceEntityID] = '${EscapeSQLString(conceptEntityID)}'` +
                    ` AND ${srcMatch}` +
                    ` AND [TargetEntityID] = '${EscapeSQLString(chunksEntityID)}'` +
                    ` AND [Status] NOT IN ('Rejected', 'Deprecated')`,
                PageSize: EDGE_PAGE_SIZE,
            },
            contextUser,
            `CanonConceptProfileBuilder: failed reading SourcedFrom edges for concept '${conceptId}'`,
        );

        const chunkIds = new UUIDSet();
        for (const e of edges) {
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
            (id) =>
                visDecisions.get(FormatVisibilityNodeKey({ EntityName: CHUNKS_ENTITY, RecordID: id }, provider))
                    ?.Outcome === 'Allowed',
        );
        if (allowedChunkIds.length === 0) {
            return [];
        }

        const loadedChunks: ChunkRow[] = [];
        for (let i = 0; i < allowedChunkIds.length; i += IN_CLAUSE_BATCH_SIZE) {
            const batch = allowedChunkIds.slice(i, i + IN_CLAUSE_BATCH_SIZE);
            const chunkIn = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const chunkRes = await rv.RunView<ChunkRow>(
                {
                    EntityName: CHUNKS_ENTITY,
                    Fields: ['ID', 'ContentItemID', 'Sequence', 'Text'],
                    ExtraFilter: `[ID] IN (${chunkIn})`,
                    OrderBy: 'Sequence ASC, ID ASC',
                    MaxRows: IN_CLAUSE_BATCH_SIZE,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!chunkRes.Success) {
                throw new Error(
                    `CanonConceptProfileBuilder: failed reading ${CHUNKS_ENTITY}: ${chunkRes.ErrorMessage ?? 'unknown error'}`,
                );
            }
            loadedChunks.push(...(chunkRes.Results ?? []));
        }
        if (loadedChunks.length === 0) {
            return [];
        }
        loadedChunks.sort((a, b) => a.Sequence - b.Sequence || a.ID.localeCompare(b.ID));

        const itemIds = new UUIDSet();
        for (const c of loadedChunks) {
            if (c.ContentItemID) itemIds.Add(c.ContentItemID);
        }
        const itemNamesById = new UUIDMap<string>();
        const itemIdArray = Array.from(itemIds);
        for (let i = 0; i < itemIdArray.length; i += IN_CLAUSE_BATCH_SIZE) {
            const batch = itemIdArray.slice(i, i + IN_CLAUSE_BATCH_SIZE);
            const itemIn = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const itemRes = await rv.RunView<ContentItemRow>(
                {
                    EntityName: CONTENT_ITEMS_ENTITY,
                    Fields: ['ID', 'Name'],
                    ExtraFilter: `[ID] IN (${itemIn})`,
                    MaxRows: IN_CLAUSE_BATCH_SIZE,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!itemRes.Success) {
                throw new Error(
                    `CanonConceptProfileBuilder: failed reading ${CONTENT_ITEMS_ENTITY}: ${itemRes.ErrorMessage ?? 'unknown error'}`,
                );
            }
            for (const item of itemRes.Results ?? []) {
                itemNamesById.Set(item.ID, item.Name);
            }
        }

        const visibleChunks: VisibleConceptSourceChunk[] = [];
        for (const chunk of loadedChunks) {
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
        claimHash: string | null,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<boolean> {
        const rv = RunView.FromMetadataProvider(provider);
        const matchPredicate = claimHash
            ? `([ClaimHash] = '${EscapeSQLString(claimHash)}' OR [ProblemKey] = '${EscapeSQLString(problemKey)}')`
            : `[ProblemKey] = '${EscapeSQLString(problemKey)}'`;
        const res = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID'>>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: ['ID'],
                ExtraFilter:
                    `[ProposalType] = 'Update Concept Profile'` +
                    ` AND ${matchPredicate}` +
                    ` AND [Status] IN ('Draft', 'Verifying', 'Awaiting Approval')`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(
                `CanonConceptProfileBuilder: failed checking existing profile proposals: ${res.ErrorMessage ?? 'unknown error'}`,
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
