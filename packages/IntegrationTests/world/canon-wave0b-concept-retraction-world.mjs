/**
 * Deterministic multi-entity domain seed fixtures for Wave 0b Slice 0.3
 * (MJ 6837 Graph Concept Governance Inversion & Evidence Retraction) integration checks.
 *
 * Spans a tenant Company, Roles (Contributor without `Graph: Approve Edges`, Steward with
 * `Developer` / `Graph: Approve Edges`), EntityPermissions, Users, Knowledge & Canon Graphs,
 * GraphPermissions, ContentSource, ContentItems, ContentItemChunks, and mixed Declared/Inferred
 * GraphConcepts & GraphEdges across Approved, Provisional, and Deprecated statuses.
 */
export const CANON_WAVE0B_CONCEPT_RETRACTION_WORLD = {
    seedTag: 'canon-wave0b-concept-retraction-s03',
    company: {
        ID: 'ca030001-0001-4003-8003-000000000001',
        Name: 'Canon Retraction Governance Co (Slice 0.3 Seed)',
        Description: 'Tenant company fixture for Slice 0.3 graph concept governance and retraction checks.',
    },
    roles: {
        contributor: {
            ID: 'ca030002-0001-4003-8003-000000000001',
            Name: 'Slice03_Graph_Contributor_Role',
            Description: 'Custom role with Graph entity CRUD permissions but WITHOUT Graph: Approve Edges.',
        },
    },
    users: {
        contributor: {
            ID: 'ca030003-0001-4003-8003-000000000001',
            Name: 'Clara Contributor (Slice 0.3)',
            FirstName: 'Clara',
            LastName: 'Contributor',
            Email: 'canon.slice03.contributor@example.com',
        },
        steward: {
            ID: 'ca030003-0002-4003-8003-000000000002',
            Name: 'Simon Steward (Slice 0.3)',
            FirstName: 'Simon',
            LastName: 'Steward',
            Email: 'canon.slice03.steward@example.com',
        },
    },
    entityPermissions: {
        contributorConcepts: 'ca030004-0001-4003-8003-000000000001',
        contributorEdges: 'ca030004-0002-4003-8003-000000000002',
        contributorGraphs: 'ca030004-0003-4003-8003-000000000003',
        contributorGraphTypes: 'ca030004-0004-4003-8003-000000000004',
        contributorContentItems: 'ca030004-0005-4003-8003-000000000005',
        contributorContentChunks: 'ca030004-0006-4003-8003-000000000006',
    },
    graphs: {
        knowledge: {
            ID: 'ca030005-0001-4003-8003-000000000001',
            Name: 'Canon_Wave0b_Slice03_Knowledge_Graph',
            Description: 'Non-Canon knowledge graph hosting pipeline-approved Inferred concepts.',
        },
        canon: {
            ID: 'ca030005-0002-4003-8003-000000000002',
            Name: 'Canon_Wave0b_Slice03_Canon_Graph',
            Description: 'Canon graph where Approved concepts remain published even after source retraction.',
        },
    },
    graphPermissions: {
        contributorKnowledgeApprove: 'ca030006-0001-4003-8003-000000000001',
        contributorCanonUse: 'ca030006-0002-4003-8003-000000000002',
        stewardKnowledgeApprove: 'ca030006-0003-4003-8003-000000000003',
        stewardCanonApprove: 'ca030006-0004-4003-8003-000000000004',
    },
    contentSource: {
        ID: 'ca030007-0001-4003-8003-000000000001',
        Name: 'Slice03_Policy_Docs_Source',
        URL: 'https://example.invalid/slice03/docs',
    },
    contentItems: {
        singleSourceDoc: {
            ID: 'ca030008-0001-4003-8003-000000000001',
            Name: 'Slice03 Single-Source Retraction Doc',
            URL: 'https://example.invalid/slice03/docs/single-source.md',
        },
        survivingDoc: {
            ID: 'ca030008-0002-4003-8003-000000000002',
            Name: 'Slice03 Surviving Doc',
            URL: 'https://example.invalid/slice03/docs/surviving.md',
        },
    },
    contentItemChunks: {
        singleSourceChunk: {
            ID: 'ca030009-0001-4003-8003-000000000001',
            Text: 'Single source document chunk backing pipeline-approved concept.',
        },
        survivingChunk: {
            ID: 'ca030009-0002-4003-8003-000000000002',
            Text: 'Surviving document chunk backing shared multi-source concept.',
        },
    },
    concepts: {
        pipelineApprovedSingleSource: {
            ID: 'ca03000a-0001-4003-8003-000000000001',
            Name: 'Slice03_Pipeline_Approved_Single_Source_Concept',
            Description: 'Pipeline-approved Inferred concept backed solely by singleSourceDoc/singleSourceChunk.',
            Origin: 'Inferred',
            Status: 'Approved',
        },
        pipelineProvisionalSingleSource: {
            ID: 'ca03000a-0002-4003-8003-000000000002',
            Name: 'Slice03_Pipeline_Provisional_Single_Source_Concept',
            Description: 'Pipeline-provisional Inferred concept backed solely by singleSourceChunk.',
            Origin: 'Inferred',
            Status: 'Provisional',
        },
        canonApprovedInferred: {
            ID: 'ca03000a-0003-4003-8003-000000000003',
            Name: 'Slice03_Canon_Approved_Inferred_Concept',
            Description: 'Approved concept in Canon graph that must remain even after source chunk retraction.',
            Origin: 'Inferred',
            Status: 'Approved',
        },
        curatedDeclaredApproved: {
            ID: 'ca03000a-0004-4003-8003-000000000004',
            Name: 'Slice03_Curated_Declared_Approved_Concept',
            Description: 'Curated Declared Approved concept governed by D18 and protected from pipeline deletion.',
            Origin: 'Declared',
            Status: 'Approved',
        },
        multiSourceApproved: {
            ID: 'ca03000a-0005-4003-8003-000000000005',
            Name: 'Slice03_Multi_Source_Approved_Concept',
            Description: 'Pipeline-approved concept backed by both singleSourceChunk and survivingChunk.',
            Origin: 'Inferred',
            Status: 'Approved',
        },
        deprecatedTombstone: {
            ID: 'ca03000a-0006-4003-8003-000000000006',
            Name: 'Slice03_Deprecated_Tombstone_Concept',
            Description: 'Deprecated tombstone whose non-retracted edges must be preserved.',
            Origin: 'Inferred',
            Status: 'Deprecated',
        },
    },
    edges: {
        singleApprovedSourced: 'ca03000b-0001-4003-8003-000000000001',
        singleApprovedMentions: 'ca03000b-0002-4003-8003-000000000002',
        singleProvisionalSourced: 'ca03000b-0003-4003-8003-000000000003',
        canonSourced: 'ca03000b-0004-4003-8003-000000000004',
        declaredSourced: 'ca03000b-0005-4003-8003-000000000005',
        declaredSurvivingMentions: 'ca03000b-0006-4003-8003-000000000006',
        multiSourced1: 'ca03000b-0007-4003-8003-000000000007',
        multiSourced2: 'ca03000b-0008-4003-8003-000000000008',
        deprecatedSourced: 'ca03000b-0009-4003-8003-000000000009',
        deprecatedSurvivingMentions: 'ca03000b-000a-4003-8003-00000000000a',
    },
};
