import type { GoldDocumentFixture } from '../../../evaluation/gold-set/GoldSetTypes.js';

export const PRODUCTS_ARCHITECTURE_FIXTURES: readonly GoldDocumentFixture[] = [
    {
        DocumentID: 'doc-10-semantic-graph-substrate',
        Title: 'MemberJunction Architecture — Semantic Graph Substrate & Provenance',
        Domain: 'Products & Architecture',
        ContentSourceID: 'src-arch-docs',
        ContentSourceName: 'MJ Technical Architecture',
        AuthorityTier: 'ExecutiveSOP',
        Chunks: [
            {
                ChunkID: 'doc-10-chunk-1',
                HeadingPath: 'Semantic Graph Architecture > Semantic Graph Substrate',
                Text: 'The Semantic Graph Substrate stores typed Graph Concepts and polymorphic Graph Edges inside relational MemberJunction tables without a separate graph database.',
                Tags: ['Semantic Graph Substrate'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-10-chunk-2',
                HeadingPath: 'Semantic Graph Architecture > Provenance Visibility Policy',
                Text: 'Under the Provenance Visibility Policy, an Inferred concept is visible only to principals permitted to read all backing Content Item sources.',
                Tags: ['Provenance Visibility Policy'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-10-chunk-3',
                HeadingPath: 'Semantic Graph Architecture > Concept Equivalence',
                Text: 'Concept Equivalence links surface aliases through Synonyms arrays and symmetric Same As edges during resolution.',
                Tags: ['Concept Equivalence'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Entities',
                RecordID: 'ent-graph-concepts',
                Name: 'MJ: Graph Concepts',
                Description: 'Entity storing Semantic Graph Substrate nodes',
                SynonymsOrKeywords: ['Semantic Graph Substrate'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Semantic Graph Architecture',
                ConceptType: 'Domain',
                Synonyms: ['Knowledge Graph Architecture'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Semantic Graph Substrate',
                ConceptType: 'Term',
                Synonyms: ['Knowledge Graph Substrate'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Provenance Visibility Policy',
                ConceptType: 'Policy',
                Synonyms: ['Provenance Access Rule'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Concept Equivalence',
                ConceptType: 'Term',
                Synonyms: ['Same As Resolution', 'Alias Equivalence'],
                AuthorityTier: 'ExecutiveSOP',
            },
        ],
        Edges: [
            {
                SourceName: 'Semantic Graph Architecture',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Semantic Graph Substrate',
            },
            {
                SourceName: 'Semantic Graph Architecture',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Provenance Visibility Policy',
            },
            {
                SourceName: 'MJ: Graph Concepts',
                EdgeTypeName: 'Describes',
                TargetName: 'Semantic Graph Substrate',
            },
            {
                SourceName: 'Provenance Visibility Policy',
                EdgeTypeName: 'Governs',
                TargetName: 'Semantic Graph Substrate',
            },
        ],
    },
    {
        DocumentID: 'doc-11-content-pipeline-stages',
        Title: 'Content Pipeline — Stage Execution & Evidence Retraction',
        Domain: 'Products & Architecture',
        ContentSourceID: 'src-pipeline-docs',
        ContentSourceName: 'Content Pipeline Developer Guide',
        AuthorityTier: 'ExecutiveSOP',
        Chunks: [
            {
                ChunkID: 'doc-11-chunk-1',
                HeadingPath: 'Content Pipeline > Deterministic Concept Clustering',
                Text: 'Deterministic Concept Clustering groups chunks by heading breadcrumbs, governed tags, and synonym similarity before concept synthesis.',
                Tags: ['Deterministic Concept Clustering'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-11-chunk-2',
                HeadingPath: 'Content Pipeline > Evidence Retraction Process',
                Text: 'Step 1: Identify orphaned Inferred concepts when a source chunk is deleted. Step 2: Retract edges and orphan concepts transactionally.',
                Tags: ['Evidence Retraction Process'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-11-chunk-3',
                HeadingPath: 'Content Pipeline > Vector Embedding Routing',
                Text: 'Vector Embedding Routing resolves the target vector index, credential, and namespace from content source metadata.',
                Tags: ['Vector Embedding Routing'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Actions',
                RecordID: 'act-retract-evidence',
                Name: 'Action: Retract Graph Evidence',
                Description: 'Runs Evidence Retraction Process when content items are deleted',
                SynonymsOrKeywords: ['Evidence Retraction Process'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Content Pipeline',
                ConceptType: 'Domain',
                Synonyms: ['Ingestion Pipeline'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Deterministic Concept Clustering',
                ConceptType: 'Process',
                Synonyms: ['Seed Clustering'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Evidence Retraction Process',
                ConceptType: 'Process',
                Synonyms: ['Orphan Concept Cleanup'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Vector Embedding Routing',
                ConceptType: 'Term',
                Synonyms: ['Vector Index Routing'],
                AuthorityTier: 'ExecutiveSOP',
            },
        ],
        Edges: [
            {
                SourceName: 'Content Pipeline',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Deterministic Concept Clustering',
            },
            {
                SourceName: 'Content Pipeline',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Evidence Retraction Process',
            },
            {
                SourceName: 'Action: Retract Graph Evidence',
                EdgeTypeName: 'Implements',
                TargetName: 'Evidence Retraction Process',
            },
            {
                SourceName: 'Deterministic Concept Clustering',
                EdgeTypeName: 'RelatedTo',
                TargetName: 'Vector Embedding Routing',
            },
        ],
    },
    {
        DocumentID: 'doc-12-workflow-promotion-canon',
        Title: 'Executable Canon — DAG Similarity & Workflow Health Telemetry',
        Domain: 'Products & Architecture',
        ContentSourceID: 'src-workflow-canon',
        ContentSourceName: 'Executable Canon Spec',
        AuthorityTier: 'ExecutiveSOP',
        Chunks: [
            {
                ChunkID: 'doc-12-chunk-1',
                HeadingPath: 'Executable Canon > Flow Agent',
                Text: 'A Flow Agent is a canonized deterministic workflow graduated from recurring ad-hoc Loop agent task graphs.',
                Tags: ['Flow Agent'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-12-chunk-2',
                HeadingPath: 'Executable Canon > DAG Similarity Score',
                Text: 'DAG Similarity Score combines operator Jaccard, edge bigram Jaccard, 2-hop transitive reachability, and Weisfeiler-Lehman subtree cosine.',
                Tags: ['DAG Similarity Score'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-12-chunk-3',
                HeadingPath: 'Executable Canon > Shadow Bypass Detection',
                Text: 'Shadow Bypass Detection flags saved Flow Agents whose invocation rate decayed while an ad-hoc loop cluster serves the same intent.',
                Tags: ['Shadow Bypass Detection'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Queries',
                RecordID: 'qry-dag-sim',
                Name: 'Query: Workflow Promotion Candidates',
                Description: 'Measures DAG Similarity Score across executed task graphs',
                SynonymsOrKeywords: ['DAG Similarity Score'],
            },
            {
                EntityName: 'MJ: Entities',
                RecordID: 'ent-ai-agents',
                Name: 'MJ: AI Agents',
                Description: 'Stores Flow Agent definitions',
                SynonymsOrKeywords: ['Flow Agent'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Executable Canon',
                ConceptType: 'Domain',
                Synonyms: ['Workflow Canon'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Flow Agent',
                ConceptType: 'Term',
                Synonyms: ['Canonized Workflow', 'Deterministic Flow'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'DAG Similarity Score',
                ConceptType: 'Metric',
                Synonyms: ['Workflow Similarity Metric'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Shadow Bypass Detection',
                ConceptType: 'Process',
                Synonyms: ['Workflow Drift Telemetry'],
                AuthorityTier: 'ExecutiveSOP',
            },
        ],
        Edges: [
            {
                SourceName: 'Executable Canon',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Flow Agent',
            },
            {
                SourceName: 'MJ: AI Agents',
                EdgeTypeName: 'Describes',
                TargetName: 'Flow Agent',
            },
            {
                SourceName: 'Query: Workflow Promotion Candidates',
                EdgeTypeName: 'Measures',
                TargetName: 'DAG Similarity Score',
            },
            {
                SourceName: 'Shadow Bypass Detection',
                EdgeTypeName: 'DependsOn',
                TargetName: 'DAG Similarity Score',
            },
        ],
    },
];
