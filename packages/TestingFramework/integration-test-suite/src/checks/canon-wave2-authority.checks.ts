/**
 * @fileoverview Integration check bundle `'canon-wave2-authority'` — Real-database deterministic
 * checks for Canon Wave 2 Slice 2.2 (Authority per concept, MJ #6757, Decision D17):
 *
 *   - `canon-wave2-authority.W2A1`: Opposite authority on two concepts — Source A is `Bylaws` on
 *     Concept X and default `Reference`; Source B is `Bylaws` on Concept Y and default `Reference`.
 *     `CanonGraphEngine.Instance.RankSourcesForConcepts` ranks Source A > Source B for Concept X
 *     AND Source B > Source A for Concept Y simultaneously with concept-qualified labels (no
 *     query-wide `max(rank)` flattening).
 *   - `canon-wave2-authority.W2A2`: D17 edge-tier-wins over source default in BOTH directions
 *     (edge LOWER than source default demotes a `Bylaws` source down to `Reference`; edge HIGHER
 *     than source default promotes a `Reference` source to `Board Policy`), `ContentItem` edge
 *     overrides `ContentSource` edge, and child concepts inherit along visible `ParentID` hierarchy.
 *   - `canon-wave2-authority.W2A3`: Seeded `AuthoritativeFor` edge type & endpoint enforcement on
 *     the server (`MJGraphEdgeEntityServer` rejects invalid endpoints), `Proposed` vs `Approved`
 *     visibility gating, and hydrated `AuthorityTierID`/`AuthorityTier`/`AuthorityTierRank` on
 *     `GraphEngine.Instance.GetEdges`.
 */

import { randomUUID } from 'node:crypto';
import { RunView } from '@memberjunction/core';
import {
    AUTHORITATIVE_FOR_EDGE_TYPE,
    CanonGraphEngine,
    GraphEngine,
    MJGraphAuthorityTierEntity,
    MJGraphConceptTypeEntity,
    MJGraphEdgeEntity,
    MJGraphEdgeTypeEntity,
    MJGraphEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    type CleanupFn,
    CreateDbFixture,
    CreateFixtureGraph,
    RunCleanups,
    SeedConcept,
} from './canon-wave1b-extraction.fixtures';
import {
    CreateRestrictedRoleAndUser,
    EnableTemporaryFieldDenials,
} from './canon-wave2-security.fixtures';

export const CANON_WAVE2_AUTHORITY_BUNDLE = 'canon-wave2-authority';
const BUNDLE = CANON_WAVE2_AUTHORITY_BUNDLE;
const AUTHORITATIVE_FOR_EDGE_TYPE_ID = '3C4E0BA3-1EEB-4C9E-B1E5-52BC12F0E2D5';

interface AuthoritySeedLookups {
    readonly Bylaws: MJGraphAuthorityTierEntity;
    readonly BoardPolicy: MJGraphAuthorityTierEntity;
    readonly ExecutiveSOP: MJGraphAuthorityTierEntity;
    readonly Reference: MJGraphAuthorityTierEntity;
    readonly PolicyConceptTypeID: string;
    readonly AuthoritativeForEdgeTypeID: string;
    readonly ContentSourcesEntityID: string;
    readonly ContentItemsEntityID: string;
    readonly GraphConceptsEntityID: string;
}

async function loadAuthoritySeedLookups(ctx: IntegrationCheckContext): Promise<AuthoritySeedLookups> {
    const [tiersRes, ctRes, etRes] = await RunView.FromMetadataProvider(ctx.Provider).RunViews(
        [
            {
                EntityName: 'MJ: Graph Authority Tiers',
                ExtraFilter: `Status = 'Active' AND Name IN ('Bylaws', 'Board Policy', 'Executive SOP', 'Reference')`,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Graph Concept Types',
                ExtraFilter: `Name = 'Policy'`,
                Fields: ['ID'],
                ResultType: 'simple',
                MaxRows: 1,
            },
            {
                EntityName: 'MJ: Graph Edge Types',
                ExtraFilter: `Name = '${AUTHORITATIVE_FOR_EDGE_TYPE}'`,
                Fields: ['ID', 'Name', 'InverseName', 'IsDirected', 'AllowStored'],
                ResultType: 'simple',
                MaxRows: 1,
            },
        ],
        ctx.User,
    );

    Assert(tiersRes.Success, `RunView MJ: Graph Authority Tiers failed: ${tiersRes.ErrorMessage}`);
    Assert(ctRes.Success && ctRes.Results.length === 1, 'Seeded Policy concept type must exist');
    Assert(etRes.Success && etRes.Results.length === 1, 'Seeded AuthoritativeFor edge type must exist');

    const tiers = tiersRes.Results as MJGraphAuthorityTierEntity[];
    const tierByName = (name: string): MJGraphAuthorityTierEntity => {
        const found = tiers.find((t) => t.Name === name);
        Assert(found != null, `Seeded active authority tier '${name}' must exist`);
        return found!;
    };

    const edgeType = etRes.Results[0] as Pick<MJGraphEdgeTypeEntity, 'ID' | 'Name' | 'InverseName' | 'IsDirected' | 'AllowStored'>;
    Assert(
        UUIDsEqual(edgeType.ID, AUTHORITATIVE_FOR_EDGE_TYPE_ID),
        `AuthoritativeFor edge type ID must match ${AUTHORITATIVE_FOR_EDGE_TYPE_ID}, got ${edgeType.ID}`,
    );

    const contentSourcesEntity = ctx.Provider.EntityByName('MJ: Content Sources');
    const contentItemsEntity = ctx.Provider.EntityByName('MJ: Content Items');
    const graphConceptsEntity = ctx.Provider.EntityByName('MJ: Graph Concepts');
    Assert(
        contentSourcesEntity != null && contentItemsEntity != null && graphConceptsEntity != null,
        'Content Sources, Content Items, and Graph Concepts entities must exist in metadata',
    );

    return {
        Bylaws: tierByName('Bylaws'),
        BoardPolicy: tierByName('Board Policy'),
        ExecutiveSOP: tierByName('Executive SOP'),
        Reference: tierByName('Reference'),
        PolicyConceptTypeID: (ctRes.Results[0] as Pick<MJGraphConceptTypeEntity, 'ID'>).ID,
        AuthoritativeForEdgeTypeID: edgeType.ID,
        ContentSourcesEntityID: contentSourcesEntity!.ID,
        ContentItemsEntityID: contentItemsEntity!.ID,
        GraphConceptsEntityID: graphConceptsEntity!.ID,
    };
}

async function seedAuthoritativeForEdge(
    ctx: IntegrationCheckContext,
    graph: MJGraphEntity,
    edgeTypeID: string,
    params: {
        SourceEntityID: string;
        SourceRecordID: string;
        TargetEntityID: string;
        TargetRecordID: string;
        AuthorityTierID: string | null;
        Status: MJGraphEdgeEntity['Status'];
    },
): Promise<MJGraphEdgeEntity> {
    const edge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
    edge.NewRecord();
    edge.GraphID = graph.ID;
    edge.EdgeTypeID = edgeTypeID;
    edge.SourceEntityID = params.SourceEntityID;
    edge.SourceRecordID = params.SourceRecordID;
    edge.TargetEntityID = params.TargetEntityID;
    edge.TargetRecordID = params.TargetRecordID;
    edge.Weight = 1.0;
    edge.Origin = 'Declared';
    edge.Status = params.Status;
    edge.AuthorityTierID = params.AuthorityTierID;
    Assert(await edge.Save(), `Failed saving AuthoritativeFor edge: ${edge.LatestResult?.CompleteMessage}`);
    return edge;
}

export const CanonWave2AuthorityChecks: NamedCheck[] = [
    // W2A1: Opposite authority on two concepts ranks independently without query-wide max flattening
    {
        Id: `${BUNDLE}.W2A1`,
        Name: 'W2A1: Two sources with opposite AuthoritativeFor edges on two concepts rank independently per concept with concept-qualified labels (MJ #6757)',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
                const s = randomUUID().slice(0, 8);
                const lookups = await loadAuthoritySeedLookups(ctx);
                const graph = await CreateFixtureGraph(ctx, cleanups, `w2a1-${s}`);

                const fixtureA = await CreateDbFixture(ctx, cleanups, {
                    suffix: `w2a1-srcA-${s}`,
                    graph,
                    chunkTexts: [`Competition scoring handbook rules ${s}.`],
                    sourceConfiguration: {
                        GraphOverlay: { Enabled: false, DefaultAuthorityTier: 'Reference' },
                    },
                });
                const fixtureB = await CreateDbFixture(ctx, cleanups, {
                    suffix: `w2a1-srcB-${s}`,
                    graph,
                    chunkTexts: [`Membership eligibility charter rules ${s}.`],
                    sourceConfiguration: {
                        GraphOverlay: { Enabled: false, DefaultAuthorityTier: 'Reference' },
                    },
                });

                const conceptScoring = await SeedConcept(ctx, graph, {
                    Name: `Competition Scoring ${s}`,
                    Status: 'Approved',
                    Origin: 'Declared',
                    Description: 'Official competition scoring rules.',
                    ConceptTypeID: lookups.PolicyConceptTypeID,
                });
                const conceptEligibility = await SeedConcept(ctx, graph, {
                    Name: `Membership Eligibility ${s}`,
                    Status: 'Approved',
                    Origin: 'Declared',
                    Description: 'Official membership eligibility criteria.',
                    ConceptTypeID: lookups.PolicyConceptTypeID,
                });

                // Source A authoritative for Scoring (Bylaws); Source B authoritative for Eligibility (Bylaws)
                await seedAuthoritativeForEdge(ctx, graph, lookups.AuthoritativeForEdgeTypeID, {
                    SourceEntityID: lookups.ContentSourcesEntityID,
                    SourceRecordID: fixtureA.Source.ID,
                    TargetEntityID: lookups.GraphConceptsEntityID,
                    TargetRecordID: conceptScoring.ID,
                    AuthorityTierID: lookups.Bylaws.ID,
                    Status: 'Approved',
                });
                await seedAuthoritativeForEdge(ctx, graph, lookups.AuthoritativeForEdgeTypeID, {
                    SourceEntityID: lookups.ContentSourcesEntityID,
                    SourceRecordID: fixtureB.Source.ID,
                    TargetEntityID: lookups.GraphConceptsEntityID,
                    TargetRecordID: conceptEligibility.ID,
                    AuthorityTierID: lookups.Bylaws.ID,
                    Status: 'Approved',
                });

                const rankings = await CanonGraphEngine.Instance.RankSourcesForConcepts(
                    {
                        ConceptIDs: [conceptScoring.ID, conceptEligibility.ID],
                        Sources: [
                            { ContentSourceID: fixtureA.Source.ID, Label: 'Source A' },
                            { ContentSourceID: fixtureB.Source.ID, Label: 'Source B' },
                        ],
                        GraphNameOrID: graph.ID,
                        Provider: ctx.Provider,
                    },
                    ctx.User,
                    ctx.Provider,
                );

                AssertEqual(rankings.length, 2, 'RankSourcesForConcepts must return one independent ranking per concept');

                // Scoring: Source A (Bylaws 100) > Source B (Reference 20)
                Assert(UUIDsEqual(rankings[0].ConceptID, conceptScoring.ID), 'First ranking must be Competition Scoring');
                AssertEqual(rankings[0].RankedSources[0].Label, 'Source A', 'Source A must rank first for Competition Scoring');
                AssertEqual(rankings[0].RankedSources[0].Rank, lookups.Bylaws.Rank, 'Source A must resolve to Bylaws rank for Scoring');
                AssertEqual(
                    rankings[0].RankedSources[0].QualificationLabel,
                    `Bylaws (for Competition Scoring ${s})`,
                    'Source A qualification label must name Competition Scoring',
                );
                AssertEqual(rankings[0].RankedSources[1].Label, 'Source B', 'Source B must rank second for Competition Scoring');
                AssertEqual(rankings[0].RankedSources[1].Rank, lookups.Reference.Rank, 'Source B must stay at Reference rank for Scoring (no flattening)');

                // Eligibility: Source B (Bylaws 100) > Source A (Reference 20)
                Assert(UUIDsEqual(rankings[1].ConceptID, conceptEligibility.ID), 'Second ranking must be Membership Eligibility');
                AssertEqual(rankings[1].RankedSources[0].Label, 'Source B', 'Source B must rank first for Membership Eligibility');
                AssertEqual(rankings[1].RankedSources[0].Rank, lookups.Bylaws.Rank, 'Source B must resolve to Bylaws rank for Eligibility');
                AssertEqual(
                    rankings[1].RankedSources[0].QualificationLabel,
                    `Bylaws (for Membership Eligibility ${s})`,
                    'Source B qualification label must name Membership Eligibility',
                );
                AssertEqual(rankings[1].RankedSources[1].Label, 'Source A', 'Source A must rank second for Membership Eligibility');
                AssertEqual(rankings[1].RankedSources[1].Rank, lookups.Reference.Rank, 'Source A must stay at Reference rank for Eligibility (no flattening)');

                // Finding 241: AudienceReaders intersection when one reader cannot read MJ: Content Sources
                const noSourceReader = await CreateRestrictedRoleAndUser(ctx, cleanups, {
                    Tag: `W2A1_${s}`,
                    ReadEntities: [
                        'MJ: Graphs',
                        'MJ: Graph Concepts',
                        'MJ: Graph Edges',
                        'MJ: Graph Authority Tiers',
                        'MJ: Graph Types',
                        'MJ: Graph Edge Types',
                        'MJ: Content Items',
                    ],
                    GraphGrantIDs: [graph.ID],
                });
                const audienceRankings = await CanonGraphEngine.Instance.RankSourcesForConcepts(
                    {
                        ConceptIDs: [conceptScoring.ID],
                        Sources: [
                            { ContentSourceID: fixtureA.Source.ID, Label: 'Source A' },
                            { ContentSourceID: fixtureB.Source.ID, Label: 'Source B' },
                        ],
                        GraphNameOrID: graph.ID,
                        AudienceReaders: [noSourceReader.User],
                        Provider: ctx.Provider,
                    },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(audienceRankings.length, 1, 'Expected one audience ranking for Competition Scoring');
                Assert(
                    audienceRankings[0].RankedSources.every((r) => r.Rank !== lookups.Bylaws.Rank),
                    'AudienceReaders with a reader who cannot see Content Sources must not grant Bylaws rank',
                );
                Assert(
                    !JSON.stringify(audienceRankings).includes('Bylaws'),
                    'AudienceReaders ranking must not leak Bylaws tier from unreadable Content Source edge',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W2A2: D17 edge-wins higher AND lower than source default + ContentItem > ContentSource + ParentID inheritance
    {
        Id: `${BUNDLE}.W2A2`,
        Name: 'W2A2: D17 edge tier overrides source default both higher and lower, ContentItem beats ContentSource, and ParentID ancestor inheritance works',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
                const s = randomUUID().slice(0, 8);
                const lookups = await loadAuthoritySeedLookups(ctx);
                const graph = await CreateFixtureGraph(ctx, cleanups, `w2a2-${s}`);

                const bylawsDefaultFixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `w2a2-bylaws-${s}`,
                    graph,
                    chunkTexts: [`High-default charter source ${s}.`],
                    sourceConfiguration: {
                        GraphOverlay: { Enabled: false, DefaultAuthorityTier: 'Bylaws' },
                    },
                });
                const referenceDefaultFixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `w2a2-ref-${s}`,
                    graph,
                    chunkTexts: [`Low-default handbook source ${s}.`],
                    sourceConfiguration: {
                        GraphOverlay: { Enabled: false, DefaultAuthorityTier: 'Reference' },
                    },
                });

                const parentConcept = await SeedConcept(ctx, graph, {
                    Name: `Governance Umbrella ${s}`,
                    Status: 'Approved',
                    Origin: 'Declared',
                    Description: 'Umbrella governance concept.',
                    ConceptTypeID: lookups.PolicyConceptTypeID,
                });
                const childConcept = await SeedConcept(ctx, graph, {
                    Name: `Subcommittee Procedure ${s}`,
                    Status: 'Approved',
                    Origin: 'Declared',
                    Description: 'Child procedure concept.',
                    ConceptTypeID: lookups.PolicyConceptTypeID,
                    ParentID: parentConcept.ID,
                });
                const directConcept = await SeedConcept(ctx, graph, {
                    Name: `Direct Override Target ${s}`,
                    Status: 'Approved',
                    Origin: 'Declared',
                    Description: 'Direct override concept.',
                    ConceptTypeID: lookups.PolicyConceptTypeID,
                });

                // 1. Edge LOWER than source default: Bylaws source demoted to Reference on directConcept
                await seedAuthoritativeForEdge(ctx, graph, lookups.AuthoritativeForEdgeTypeID, {
                    SourceEntityID: lookups.ContentSourcesEntityID,
                    SourceRecordID: bylawsDefaultFixture.Source.ID,
                    TargetEntityID: lookups.GraphConceptsEntityID,
                    TargetRecordID: directConcept.ID,
                    AuthorityTierID: lookups.Reference.ID,
                    Status: 'Approved',
                });

                // 2. Edge HIGHER than source default: Reference source promoted to Board Policy on directConcept
                await seedAuthoritativeForEdge(ctx, graph, lookups.AuthoritativeForEdgeTypeID, {
                    SourceEntityID: lookups.ContentSourcesEntityID,
                    SourceRecordID: referenceDefaultFixture.Source.ID,
                    TargetEntityID: lookups.GraphConceptsEntityID,
                    TargetRecordID: directConcept.ID,
                    AuthorityTierID: lookups.BoardPolicy.ID,
                    Status: 'Approved',
                });

                // 3. ContentItem edge overrides ContentSource edge on directConcept (Executive SOP beats Board Policy at source level)
                await seedAuthoritativeForEdge(ctx, graph, lookups.AuthoritativeForEdgeTypeID, {
                    SourceEntityID: lookups.ContentItemsEntityID,
                    SourceRecordID: referenceDefaultFixture.Item.ID,
                    TargetEntityID: lookups.GraphConceptsEntityID,
                    TargetRecordID: directConcept.ID,
                    AuthorityTierID: lookups.ExecutiveSOP.ID,
                    Status: 'Approved',
                });

                // 4. Parent concept edge inherited by childConcept (hop 1)
                await seedAuthoritativeForEdge(ctx, graph, lookups.AuthoritativeForEdgeTypeID, {
                    SourceEntityID: lookups.ContentSourcesEntityID,
                    SourceRecordID: referenceDefaultFixture.Source.ID,
                    TargetEntityID: lookups.GraphConceptsEntityID,
                    TargetRecordID: parentConcept.ID,
                    AuthorityTierID: lookups.BoardPolicy.ID,
                    Status: 'Approved',
                });

                // Verify demotion (edge lower than default wins)
                const demoted = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                    {
                        ConceptID: directConcept.ID,
                        Source: { ContentSourceID: bylawsDefaultFixture.Source.ID },
                        GraphNameOrID: graph.ID,
                        Provider: ctx.Provider,
                    },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(demoted.AuthorityTier, 'Reference', 'Lower AuthoritativeFor edge tier must override Bylaws source default (D17)');
                AssertEqual(demoted.Rank, lookups.Reference.Rank, 'Demoted source must resolve to Reference rank');
                AssertEqual(demoted.ResolutionSource, 'ContentSourceEdge', 'ResolutionSource must be ContentSourceEdge');

                // Verify promotion (edge higher than default wins)
                const promoted = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                    {
                        ConceptID: directConcept.ID,
                        Source: { ContentSourceID: referenceDefaultFixture.Source.ID },
                        GraphNameOrID: graph.ID,
                        Provider: ctx.Provider,
                    },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(promoted.AuthorityTier, 'Board Policy', 'Higher AuthoritativeFor edge tier must override Reference source default (D17)');
                AssertEqual(promoted.Rank, lookups.BoardPolicy.Rank, 'Promoted source must resolve to Board Policy rank');

                // Verify ContentItem edge beats ContentSource edge on same concept
                const itemOverride = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                    {
                        ConceptID: directConcept.ID,
                        Source: {
                            ContentSourceID: referenceDefaultFixture.Source.ID,
                            ContentItemID: referenceDefaultFixture.Item.ID,
                        },
                        GraphNameOrID: graph.ID,
                        Provider: ctx.Provider,
                    },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(itemOverride.ResolutionSource, 'ContentItemEdge', 'ContentItem edge must beat ContentSource edge at same hop');
                AssertEqual(itemOverride.AuthorityTier, 'Executive SOP', 'ContentItem edge tier must win over ContentSource edge tier');

                // Verify ParentID inheritance (hop 1)
                const inherited = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                    {
                        ConceptID: childConcept.ID,
                        Source: { ContentSourceID: referenceDefaultFixture.Source.ID },
                        GraphNameOrID: graph.ID,
                        Provider: ctx.Provider,
                    },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(inherited.ResolutionSource, 'InheritedContentSourceEdge', 'Child concept must inherit authority from visible ParentID');
                AssertEqual(inherited.ConceptHop, 1, 'Parent concept inheritance must report ConceptHop = 1');
                AssertEqual(inherited.AuthorityTier, 'Board Policy', 'Inherited tier must match parent concept edge tier');

                // Finding 241: Restricted reader who cannot see parentConcept via real DB RLS gets no inherited rank and no parent label
                const hiddenAncestorReader = await CreateRestrictedRoleAndUser(ctx, cleanups, {
                    Tag: `W2A2_${s}`,
                    ReadEntities: [
                        'MJ: Graphs',
                        'MJ: Graph Concepts',
                        'MJ: Graph Edges',
                        'MJ: Graph Authority Tiers',
                        'MJ: Graph Types',
                        'MJ: Graph Edge Types',
                        'MJ: Content Sources',
                        'MJ: Content Items',
                    ],
                    RlsFiltersByEntity: {
                        'MJ: Graph Concepts': `Name NOT LIKE 'Governance Umbrella %'`,
                    },
                    GraphGrantIDs: [graph.ID],
                });
                const restrictedInherited = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                    {
                        ConceptID: childConcept.ID,
                        Source: { ContentSourceID: referenceDefaultFixture.Source.ID },
                        GraphNameOrID: graph.ID,
                        Provider: ctx.Provider,
                    },
                    hiddenAncestorReader.User,
                    ctx.Provider,
                );
                AssertEqual(
                    restrictedInherited.ResolutionSource,
                    'SourceDefault',
                    'Reader denied parent concept by RLS must fall back to SourceDefault (no inherited rank)',
                );
                AssertEqual(
                    restrictedInherited.Rank,
                    lookups.Reference.Rank,
                    'Reader denied parent concept by RLS must get Reference default rank, not parent Board Policy',
                );
                const serializedHidden = JSON.stringify(restrictedInherited);
                Assert(
                    !serializedHidden.includes('Governance Umbrella') && !serializedHidden.includes('Board Policy'),
                    'Reader denied parent concept by RLS must receive neither parent name nor parent tier label',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },

    // W2A3: Endpoint validation, Proposed vs Approved gating, and GraphEngine.GetEdges AuthorityTier hydration
    {
        Id: `${BUNDLE}.W2A3`,
        Name: 'W2A3: AuthoritativeFor enforces valid endpoints on save, ignores Proposed edges by default, and hydrates AuthorityTier on GraphEngine.GetEdges',
        Fn: async (ctx: IntegrationCheckContext) => {
            const cleanups: CleanupFn[] = [];
            let failed = false;
            try {
                await GraphEngine.Instance.Config(false, ctx.User, ctx.Provider);
                const s = randomUUID().slice(0, 8);
                const lookups = await loadAuthoritySeedLookups(ctx);
                const graph = await CreateFixtureGraph(ctx, cleanups, `w2a3-${s}`);

                const fixture = await CreateDbFixture(ctx, cleanups, {
                    suffix: `w2a3-src-${s}`,
                    graph,
                    chunkTexts: [`Governance edge check source ${s}.`],
                    sourceConfiguration: {
                        GraphOverlay: { Enabled: false, DefaultAuthorityTier: 'Reference' },
                    },
                });
                const concept = await SeedConcept(ctx, graph, {
                    Name: `Edge Validation Concept ${s}`,
                    Status: 'Approved',
                    Origin: 'Declared',
                    Description: 'Concept for AuthoritativeFor validation checks.',
                    ConceptTypeID: lookups.PolicyConceptTypeID,
                });

                // 1. Reversed endpoint (GraphConcept -> ContentSource) MUST be rejected by MJGraphEdgeEntityServer
                const invalidEdge = await ctx.Provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', ctx.User);
                invalidEdge.NewRecord();
                invalidEdge.GraphID = graph.ID;
                invalidEdge.EdgeTypeID = lookups.AuthoritativeForEdgeTypeID;
                invalidEdge.SourceEntityID = lookups.GraphConceptsEntityID;
                invalidEdge.SourceRecordID = concept.ID;
                invalidEdge.TargetEntityID = lookups.ContentSourcesEntityID;
                invalidEdge.TargetRecordID = fixture.Source.ID;
                invalidEdge.Weight = 1.0;
                invalidEdge.Origin = 'Declared';
                invalidEdge.Status = 'Proposed';
                invalidEdge.AuthorityTierID = lookups.Bylaws.ID;
                const invalidSaved = await invalidEdge.Save();
                AssertEqual(invalidSaved, false, 'AuthoritativeFor edge with reversed Concept -> ContentSource endpoints must be rejected');

                // 2. Valid Proposed edge is ignored by default and honored only when IncludeProposed = true
                const proposedEdge = await seedAuthoritativeForEdge(ctx, graph, lookups.AuthoritativeForEdgeTypeID, {
                    SourceEntityID: lookups.ContentSourcesEntityID,
                    SourceRecordID: fixture.Source.ID,
                    TargetEntityID: lookups.GraphConceptsEntityID,
                    TargetRecordID: concept.ID,
                    AuthorityTierID: lookups.Bylaws.ID,
                    Status: 'Proposed',
                });

                const defaultResolved = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                    {
                        ConceptID: concept.ID,
                        Source: { ContentSourceID: fixture.Source.ID },
                        GraphNameOrID: graph.ID,
                        Provider: ctx.Provider,
                    },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(defaultResolved.AuthorityTier, 'Reference', 'Proposed AuthoritativeFor edge must be ignored by default');

                const proposedResolved = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                    {
                        ConceptID: concept.ID,
                        Source: { ContentSourceID: fixture.Source.ID },
                        GraphNameOrID: graph.ID,
                        IncludeProposed: true,
                        Provider: ctx.Provider,
                    },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(proposedResolved.AuthorityTier, 'Bylaws', 'Proposed AuthoritativeFor edge must apply when IncludeProposed = true');

                // 3. Approve the edge and verify GraphEngine.GetEdges hydrates AuthorityTierID, AuthorityTier, AuthorityTierRank
                proposedEdge.Status = 'Approved';
                Assert(await proposedEdge.Save(), `Approving AuthoritativeFor edge failed: ${proposedEdge.LatestResult?.CompleteMessage}`);

                const hydratedEdges = await GraphEngine.Instance.GetEdges(
                    graph.Name,
                    { EntityName: 'MJ: Graph Concepts', RecordID: concept.ID },
                    { Direction: 'In', EdgeTypes: [AUTHORITATIVE_FOR_EDGE_TYPE] },
                    ctx.User,
                    ctx.Provider,
                );
                AssertEqual(hydratedEdges.length, 1, 'GetEdges must return the approved AuthoritativeFor edge');
                Assert(
                    UUIDsEqual(hydratedEdges[0].AuthorityTierID, lookups.Bylaws.ID),
                    `Hydrated AuthorityTierID must match Bylaws (${lookups.Bylaws.ID})`,
                );
                AssertEqual(hydratedEdges[0].AuthorityTier, 'Bylaws', 'Hydrated AuthorityTier must be Bylaws');
                AssertEqual(hydratedEdges[0].AuthorityTierRank, lookups.Bylaws.Rank, 'Hydrated AuthorityTierRank must match Bylaws rank');

                // 4. Finding 241 & 242: Reader denied MJ: Graph Edges.AuthorityTierID via real DB FLS
                const flsReader = await CreateRestrictedRoleAndUser(ctx, cleanups, {
                    Tag: `W2A3_${s}`,
                    ReadEntities: [
                        'MJ: Graphs',
                        'MJ: Graph Concepts',
                        'MJ: Graph Edges',
                        'MJ: Graph Authority Tiers',
                        'MJ: Graph Types',
                        'MJ: Graph Edge Types',
                        'MJ: Content Sources',
                        'MJ: Content Items',
                    ],
                    GraphGrantIDs: [graph.ID],
                });
                await EnableTemporaryFieldDenials(ctx, cleanups, {
                    EntityName: 'MJ: Graph Edges',
                    RoleID: flsReader.RoleID,
                    DeniedFieldNames: ['AuthorityTierID'],
                });

                const flsEdges = await GraphEngine.Instance.GetEdges(
                    graph.Name,
                    { EntityName: 'MJ: Graph Concepts', RecordID: concept.ID },
                    { Direction: 'In', EdgeTypes: [AUTHORITATIVE_FOR_EDGE_TYPE] },
                    flsReader.User,
                    ctx.Provider,
                );
                AssertEqual(flsEdges.length, 1, 'FLS-denied reader still sees the approved edge itself');
                AssertEqual(flsEdges[0].AuthorityTierID, null, 'FLS-denied reader must receive AuthorityTierID=null');
                AssertEqual(flsEdges[0].AuthorityTier, null, 'FLS-denied reader must receive AuthorityTier=null');
                AssertEqual(flsEdges[0].AuthorityTierRank, null, 'FLS-denied reader must receive AuthorityTierRank=null');

                const flsResolved = await CanonGraphEngine.Instance.ResolveAuthorityForConcept(
                    {
                        ConceptID: concept.ID,
                        Source: { ContentSourceID: fixture.Source.ID },
                        GraphNameOrID: graph.ID,
                        Provider: ctx.Provider,
                    },
                    flsReader.User,
                    ctx.Provider,
                );
                AssertEqual(
                    flsResolved.AuthorityTier,
                    'Reference',
                    'FLS-denied reader must rank at source default Reference (Finding 242)',
                );
                AssertEqual(flsResolved.Rank, lookups.Reference.Rank, 'FLS-denied reader must receive Reference rank');
                AssertEqual(
                    flsResolved.ResolutionSource,
                    'ContentSourceEdge',
                    'FLS-denied edge with source default must keep its edge label (Finding 242)',
                );
                Assert(
                    !JSON.stringify(flsResolved).includes('Bylaws'),
                    'FLS-denied reader must never see hidden Bylaws tier in authority output',
                );
            } catch (err) {
                failed = true;
                throw err;
            } finally {
                await RunCleanups(cleanups, failed);
            }
        },
    },
];

for (const check of CanonWave2AuthorityChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
