/**
 * @fileoverview Real-database integration check helper (`W1B_26`) for `canon-wave1b-extraction` (`IT201`),
 * verifying all evidence-security, alignment, review-brief formatting, and heading-path guarantees:
 *
 * 1. **Hierarchical `HeadingPath` propagation (`GraphStageSectionLoader.ts`)**: a subsection chunk
 *    with `ParentChunkID` delivers `"Parent > Child"` to `ExtractSectionConceptsRequest.Section.Hints.HeadingPath`.
 * 2. **`Normalized` and `Fuzzy` evidence alignment (`EvidenceAligner.ts` + `GraphStageSectionPersister.ts`)**:
 *    persisted `MJ: Graph Edges.Attributes.Evidence` stores ONLY `{ Status, StartOffset, EndOffset, Coverage }`
 *    — zero `SourceText`, zero `Quote`, and zero raw chunk text in `Description`.
 * 3. **Evidence permission boundary (source text inherits `MJ: Content Item Chunks` read permissions)**:
 *    - A throwaway non-admin user granted `Read` on `MJ: Graphs` (so they CAN read `MJ: Graph Concepts`
 *      and `MJ: Graph Edges`) but with ZERO roles / NO read permission on `MJ: Content Item Chunks`
 *      sees ZERO verbatim chunk text on `MJ: Graph Edges`, ZERO excerpts/highlights in
 *      `LoadProposalEvidenceLinksForReview`, and ZERO leaked chunk text in `RenderCanonReviewBriefMarkdown`.
 *    - An authorized chunk reader (`ctx.User`) receives the exact offset-sliced `Highlight`, with `*`
 *      escaped as `\*` in `Before`/`After` and the rendered highlight line capped by `maxExcerptChars`.
 */
import { randomUUID } from 'node:crypto';
import { RunView } from '@memberjunction/core';
import {
    BuildCanonReviewBrief,
    LoadProposalEvidenceLinksForReview,
    RenderCanonReviewBriefMarkdown,
} from '@memberjunction/ai-agents';
import {
    BasePipelineStage,
    type ExtractSectionConceptsRequest,
    type ExtractSectionConceptsResult,
    type ExtractionEvidence,
    type IGraphModelExtractor,
} from '@memberjunction/content-pipeline-base';
import {
    EXTRACTION_CONTENT_ITEM_ALIAS,
    EXTRACTION_SECTION_ALIAS,
    GRAPH_STAGE,
    GraphStage,
    ValidateModelExtractionOutput,
} from '@memberjunction/content-pipeline';
import type {
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, type IntegrationCheckContext } from '@memberjunction/testing-integration';
import {
    BuildLiveStageContext,
    BuildWorkingRecord,
    CreateDbFixture,
    CreateFixtureGraph,
    CreateThrowawayUser,
    GrantGraphPermission,
    RunCleanups,
    type CleanupFn,
} from './canon-wave1b-extraction.fixtures';

const REVIEW_BRIEF_MAX_EXCERPT_CHARS = 180; // Tight cap to prove highlight lines enforce maxExcerptChars

export async function RunW1B26EvidencePermissionCheck(ctx: IntegrationCheckContext): Promise<void> {
    const cleanups: CleanupFn[] = [];
    let failed = false;
    try {
        const suffix = randomUUID().slice(0, 8);
        const secretMarker = `RESTRICTED-CLAUSE-${suffix}`;
        const normalizedPassage = `Refunds for ${secretMarker} are issued within fifteen business days`;
        const fuzzyPassage = 'Pro-rated credits apply when annual seats decrease mid-term under enterprise terms';
        const longPrefix = `${'Governance *priority* policy context regarding billing adjustments. '.repeat(6)}`;
        const longSuffix = `${' Additional *confidential* finance review appendix notes follow here. '.repeat(6)}`;
        const childChunkText = `${longPrefix}${normalizedPassage}. ${fuzzyPassage}.${longSuffix}`;

        const graph = await CreateFixtureGraph(ctx, cleanups, suffix);
        const fixture = await CreateDbFixture(ctx, cleanups, {
            suffix,
            graph,
            chunkTexts: ['Top-level governance preamble.', childChunkText],
        });

        // Establish a real 2-level chunk hierarchy in SQL so GraphStageSectionLoader builds "Governance > Refund Policy".
        const parentChunk = fixture.Chunks[0];
        const childChunk = fixture.Chunks[1];
        parentChunk.SegmentTitle = 'Governance';
        Assert(await parentChunk.Save(), `save parentChunk title: ${parentChunk.LatestResult?.CompleteMessage}`);
        childChunk.SegmentTitle = 'Refund Policy';
        childChunk.ParentChunkID = parentChunk.ID;
        Assert(await childChunk.Save(), `save childChunk parent: ${childChunk.LatestResult?.CompleteMessage}`);

        const normalizedConceptName = `Refund Window ${suffix}`;
        const fuzzyConceptName = `Mid-Term Proration ${suffix}`;
        const seenHeadingPaths: string[] = [];

        const extractor: IGraphModelExtractor = {
            CanResolveModel: async () => ({ Resolved: true }),
            ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => {
                if (req.Section.Hints.HeadingPath) {
                    seenHeadingPaths.push(req.Section.Hints.HeadingPath);
                }
                if (!UUIDsEqual(req.Section.SectionID, childChunk.ID)) {
                    return { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0 };
                }
                const raw = {
                    concepts: [
                        {
                            name: normalizedConceptName,
                            conceptType: 'Policy',
                            description: 'Standard refund turnaround window.',
                            // Different casing + collapsed/extra spaces -> Normalized match
                            evidenceQuote: `refunds   for   ${secretMarker.toLowerCase()}   are issued within fifteen business days`,
                        },
                        {
                            name: fuzzyConceptName,
                            conceptType: 'Policy',
                            description: 'Seat-reduction credit handling.',
                            // Minor wording variation -> Fuzzy match
                            evidenceQuote: 'Pro-rated credits apply when annual seats decrease mid-term under enterprise agreements',
                        },
                    ],
                    edges: [],
                };
                const validated = ValidateModelExtractionOutput(raw, {
                    GraphID: req.GraphID,
                    ContentItemID: req.Section.ContentItemID,
                    ContentSourceID: req.Section.ContentSourceID,
                    SectionID: req.Section.SectionID,
                    SectionAlias: EXTRACTION_SECTION_ALIAS,
                    ContentItemAlias: EXTRACTION_CONTENT_ITEM_ALIAS,
                    HeadingPath: req.Section.Hints.HeadingPath,
                    AuthorityTier: req.Section.Hints.AuthorityTier ?? req.OverlayConfig.AuthorityTier,
                    AuthorityTierID: req.OverlayConfig.AuthorityTierID,
                    DocumentTags: req.Section.Hints.Tags,
                    ExistingConcepts: req.ExistingConcepts,
                    ConceptTypes: req.ConceptTypes,
                    GroundingTargets: req.GroundingTargets,
                    EdgeTypeRules: req.EdgeTypeRules,
                    SectionText: req.Section.Text,
                    SectionTextIsChunkText: true,
                });
                return { Concepts: validated.Concepts, Edges: validated.Edges, ModelResolved: true, CostUSD: 0 };
            },
        };

        const outcome = await (BasePipelineStage.Resolve(GRAPH_STAGE) as GraphStage).Run(
            BuildWorkingRecord(fixture, []),
            BuildLiveStageContext(ctx, { Enabled: true, GraphID: graph.ID }, { ModelExtractor: extractor }),
        );
        AssertEqual(outcome.Status, 'Complete', `W1B_26 GraphStage outcome: ${outcome.Message ?? ''}`);

        // 1. Hierarchical HeadingPath reached the extractor.
        Assert(
            seenHeadingPaths.includes('Governance > Refund Policy'),
            `W1B_26 expected hierarchical HeadingPath 'Governance > Refund Policy', got [${seenHeadingPaths.join(', ')}]`,
        );

        // 2. Inspect persisted MJ: Graph Edges: Normalized & Fuzzy offsets stored; zero SourceText/Quote/raw text.
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const [conceptRes, edgeRes] = await rv.RunViews<MJGraphConceptEntity | MJGraphEdgeEntity>(
            [
                { EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${EscapeSQLString(graph.ID)}'`, ResultType: 'simple' },
                { EntityName: 'MJ: Graph Edges', ExtraFilter: `GraphID = '${EscapeSQLString(graph.ID)}' AND EdgeType = 'SourcedFrom'`, ResultType: 'simple' },
            ],
            ctx.User,
        );
        Assert(conceptRes.Success && edgeRes.Success, `W1B_26 reads failed: ${conceptRes.ErrorMessage} ${edgeRes.ErrorMessage}`);
        const concepts = conceptRes.Results as MJGraphConceptEntity[];
        const edges = edgeRes.Results as MJGraphEdgeEntity[];

        const inspectConceptEdge = (
            name: string,
            expectedStatus: ExtractionEvidence['Status'],
            expectedSliceSubstring: string,
        ): { Concept: MJGraphConceptEntity; Edge: MJGraphEdgeEntity } => {
            const concept = concepts.find((c) => c.Name === name);
            Assert(concept != null, `W1B_26 concept '${name}' persisted`);
            const edge = edges.find((e) => UUIDsEqual(e.SourceRecordID, concept!.ID));
            Assert(edge != null, `W1B_26 '${name}' has a SourcedFrom edge`);
            const rawAttrs = edge!.Attributes ?? '{}';
            Assert(!rawAttrs.includes(secretMarker), `W1B_26 MJ: Graph Edges.Attributes must never contain raw chunk text (${name})`);
            Assert(!(edge!.Description ?? '').includes(secretMarker), `W1B_26 MJ: Graph Edges.Description must never leak raw chunk text (${name})`);
            const parsed = JSON.parse(rawAttrs) as { Evidence?: Record<string, unknown> };
            Assert(parsed.Evidence != null, `W1B_26 '${name}' SourcedFrom edge has Attributes.Evidence`);
            AssertEqual(parsed.Evidence!.Status, expectedStatus, `W1B_26 '${name}' alignment status`);
            AssertEqual(parsed.Evidence!.SourceText, undefined, `W1B_26 '${name}' omits SourceText on graph edge`);
            AssertEqual(parsed.Evidence!.Quote, undefined, `W1B_26 '${name}' omits Quote on graph edge`);
            const start = parsed.Evidence!.StartOffset as number | null;
            const end = parsed.Evidence!.EndOffset as number | null;
            Assert(typeof start === 'number' && typeof end === 'number' && end > start, `W1B_26 '${name}' stores valid numeric offsets`);
            const sliced = childChunkText.slice(start!, end!);
            Assert(
                sliced.includes(expectedSliceSubstring),
                `W1B_26 '${name}' offsets must slice chunk back to passage; got "${sliced}"`,
            );
            return { Concept: concept!, Edge: edge! };
        };

        const norm = inspectConceptEdge(normalizedConceptName, 'Normalized', secretMarker);
        inspectConceptEdge(fuzzyConceptName, 'Fuzzy', 'Pro-rated credits apply');

        // Locate the persisted proposal for normalizedConceptName.
        const propRes = await rv.RunView<{ ID: string; ProposerUserID: string | null }>(
            {
                EntityName: 'MJ: AI Agent Learning Cycle Proposals',
                Fields: ['ID', 'ProposerUserID'],
                ExtraFilter: `AppliedGraphConceptID = '${EscapeSQLString(norm.Concept.ID)}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(propRes.Success && propRes.Results.length > 0, `W1B_26 proposal persisted for '${normalizedConceptName}'`);
        const proposal = propRes.Results[0];

        // 3a. Authorized viewer (ctx.User): gets offset-sliced highlight, escaped asterisks, and bounded line length.
        const authorizedHydrated = await LoadProposalEvidenceLinksForReview(proposal.ID, 10, ctx.User, ctx.Provider, {
            TargetGraphID: graph.ID,
            ProposerUserID: ctx.User.ID,
            Focus: { GraphConceptID: norm.Concept.ID },
        });
        AssertEqual(authorizedHydrated.ExcerptsWithheld, false, `W1B_26 authorized viewer excerpts not withheld: ${authorizedHydrated.ExcerptsWithheldReason ?? ''}`);
        const authLink = authorizedHydrated.Links.find(
            (l) => l.SourceEntityName === 'MJ: Content Item Chunks' && UUIDsEqual(l.SourceRecordID, childChunk.ID),
        );
        Assert(authLink?.Highlight != null, 'W1B_26 authorized viewer gets Highlight sliced from readable MJ: Content Item Chunks');
        AssertEqual(authLink!.Highlight!.Status, 'Normalized', 'W1B_26 authorized highlight status is Normalized');
        Assert(authLink!.Highlight!.Match.includes(secretMarker), 'W1B_26 authorized highlight slices the exact chunk text');

        const authBrief = BuildCanonReviewBrief({
            ProposalID: proposal.ID,
            ProposalType: 'Create Canon Concept',
            Title: normalizedConceptName,
            Claim: 'Standard refund turnaround window.',
            TargetSummary: `Graph ${graph.Name}`,
            EvidenceLinks: authorizedHydrated.Links,
            ExcerptsWithheld: authorizedHydrated.ExcerptsWithheld,
            ExcerptsWithheldReason: authorizedHydrated.ExcerptsWithheldReason,
        });
        const authMarkdown = RenderCanonReviewBriefMarkdown(authBrief, { MaxExcerptChars: REVIEW_BRIEF_MAX_EXCERPT_CHARS });
        const highlightLine = authMarkdown.split('\n').find((line) => line.includes(secretMarker));
        Assert(highlightLine != null, 'W1B_26 authorized review brief renders the highlighted passage');
        Assert(highlightLine!.includes(`**${normalizedPassage}**`), 'W1B_26 authorized highlight bolds the exact matched passage');
        // Verify Review #4: asterisks in surrounding context are escaped and line length respects MaxExcerptChars.
        const surroundingWithoutBoldMatch = highlightLine!.replace(`**${normalizedPassage}**`, '');
        Assert(
            !/(?<!\\)\*/.test(surroundingWithoutBoldMatch),
            `W1B_26 unescaped asterisk in surrounding context: "${highlightLine}"`,
        );
        const excerptBody = highlightLine!
            .replace(/^\s*>\s*/, '')
            .replace(/\s*_\(evidence [^)]+\)_$/, '');
        // Unescape markdown backslashes & bold markers when measuring text characters against MaxExcerptChars.
        const plainExcerpt = excerptBody.replace(/\*\*/g, '').replace(/\\\*/g, '*').replace(/\\\\/g, '\\');
        Assert(
            plainExcerpt.length <= REVIEW_BRIEF_MAX_EXCERPT_CHARS + 4,
            `W1B_26 highlight excerpt respects MaxExcerptChars (${REVIEW_BRIEF_MAX_EXCERPT_CHARS}), got ${plainExcerpt.length}: "${plainExcerpt}"`,
        );

        // 3b. Restricted viewer: granted Read on the Graph, but ZERO roles / NO read permission on MJ: Content Item Chunks.
        const restrictedUser = await CreateThrowawayUser(ctx, `nochunk-${suffix}`, cleanups);
        await GrantGraphPermission(ctx, cleanups, graph, { UserID: restrictedUser.ID }, 'Read');

        const restrictedHydrated = await LoadProposalEvidenceLinksForReview(proposal.ID, 10, ctx.User, ctx.Provider, {
            TargetGraphID: graph.ID,
            ProposerUserID: restrictedUser.ID,
            Focus: { GraphConceptID: norm.Concept.ID },
        });
        const restrictedChunkLink = restrictedHydrated.Links.find(
            (l) => l.SourceEntityName === 'MJ: Content Item Chunks' && UUIDsEqual(l.SourceRecordID, childChunk.ID),
        );
        Assert(
            restrictedChunkLink == null || (!restrictedChunkLink.Excerpt?.includes(secretMarker) && !restrictedChunkLink.Highlight),
            'W1B_26 restricted graph viewer without chunk read permission receives NO verbatim chunk excerpt or highlight',
        );
        const restrictedBrief = BuildCanonReviewBrief({
            ProposalID: proposal.ID,
            ProposalType: 'Create Canon Concept',
            Title: normalizedConceptName,
            Claim: 'Standard refund turnaround window.',
            TargetSummary: `Graph ${graph.Name}`,
            EvidenceLinks: restrictedHydrated.Links,
            ExcerptsWithheld: restrictedHydrated.ExcerptsWithheld,
            ExcerptsWithheldReason: restrictedHydrated.ExcerptsWithheldReason,
        });
        const restrictedMarkdown = RenderCanonReviewBriefMarkdown(restrictedBrief);
        Assert(
            !restrictedMarkdown.includes(secretMarker),
            'W1B_26 rendered review brief for restricted viewer contains ZERO verbatim chunk text',
        );
        console.log(
            '      → W1B_26: HeadingPath hierarchy, Normalized/Fuzzy offset-only storage, asterisk escaping + maxExcerptChars, and restricted-viewer chunk permission boundary all verified on real DB',
        );
    } catch (err) {
        failed = true;
        throw err;
    } finally {
        await RunCleanups(cleanups, failed);
    }
}
