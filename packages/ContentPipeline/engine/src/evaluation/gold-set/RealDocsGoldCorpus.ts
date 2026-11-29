/**
 * @fileoverview 10-Document Real Repository Gold-Set Corpus for Canon Wave 0 Extraction Baseline (Slice 0.5).
 *
 * Points directly at 10 actual Markdown guides under `guides/*.md` spanning 5 distinct domains
 * (2 documents per domain). Designed to be executed end-to-end through the real ContentPipeline
 * (`SegmentStage` -> `TagStage` -> `GraphStage`) via {@link RunRealPipelineExtraction}.
 *
 * Provenance (Precondition 5):
 *   - `DraftedByModel`: `claude-opus-4-6` (distinct from the Wave 0 deterministic `Segment`/`Tag`/`Graph` extractor)
 *   - `SponsorSpotCheckStatus`: `'Pending'` until the sponsor reviews the 3-document sample
 *
 * @module @memberjunction/content-pipeline
 */

import type { RealPipelineGoldCorpus } from './RealPipelineExtractionRunner.js';

export const REAL_DOCS_GOLD_CORPUS: RealPipelineGoldCorpus = {
    CorpusName: 'Canon-Wave0-RealDocs-10',
    Version: '1.0.0',
    Provenance: {
        DraftedByModel: 'claude-opus-4-6 (distinct from Wave 0 deterministic Segment/Tag/Graph extractor)',
        SponsorSpotCheckStatus: 'Pending',
        CorpusKind: 'real-pipeline-corpus',
        Notes:
            '10 real MJ repository guides under guides/*.md across 5 domains (2 docs/domain). ' +
            'Spot-check sample of 3 documents (real-doc-01, real-doc-04, real-doc-07) included in PR #7002 READY FOR REVIEW post.',
    },
    GlobalSameAsLinks: [
        { LeftName: 'Row-Level Security', RightName: 'RLS', Reason: 'Standard security abbreviation across MJ guides' },
        { LeftName: 'Semantic Graphs', RightName: 'Canon Graphs', Reason: 'Domain terminology equivalence in MJ Canon guide' },
        { LeftName: 'Agent Memory', RightName: 'AI Agent Notes', Reason: 'Runtime storage term for agent memory' },
        { LeftName: 'Alternate Base Views', RightName: 'ABV', Reason: 'Common shorthand in MJ query guides' },
        { LeftName: 'Content Pipeline', RightName: 'Content Training Pipeline', Reason: 'Full title in Content Pipeline guide' },
    ],
    Documents: [
        // ── Domain 1: Governance & Policy ──────────────────────────────────────────
        {
            DocumentID: 'real-doc-01-agent-permissions',
            Title: 'Agent Instances, Multi-Level Prototype Inheritance & Permissions Guide',
            Domain: 'Governance & Policy',
            ContentSourceID: 'src-mj-guides-governance',
            ContentSourceName: 'MJ Repository Guides — Governance',
            AuthorityTier: 'BoardPolicy',
            RepoRelativePath: 'guides/AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md',
            Chunks: [],
            GroundingTargets: [
                { EntityName: 'MJ: Entities', RecordID: 'ent-ai-agents', Name: 'MJ: AI Agents', SynonymsOrKeywords: ['ai', 'agents', 'baseagentid', 'parentid'] },
                { EntityName: 'MJ: Entities', RecordID: 'ent-ai-agent-permissions', Name: 'MJ: AI Agent Permissions', SynonymsOrKeywords: ['permissions', 'rbac', 'canrun', 'rls'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'Multi-Level Prototype Inheritance',
                    ConceptType: 'Policy',
                    Synonyms: ['BaseAgentID Inheritance', 'Prototype Inheritance'],
                },
                {
                    CanonicalName: 'Ancestor CanRun Invariant',
                    ConceptType: 'Policy',
                    Synonyms: ['Fail-Closed CanRun', 'Ancestor CanRun'],
                },
                {
                    CanonicalName: 'Row-Level Security Filters',
                    ConceptType: 'Policy',
                    Synonyms: ['SQL RLS', 'SQL Server & PostgreSQL Row-Level Security Filters'],
                },
                {
                    CanonicalName: 'Server-Side Entity Sandbox Guards',
                    ConceptType: 'Policy',
                    Synonyms: ['Entity Sandbox Guards'],
                },
            ],
            Edges: [
                { SourceName: 'Multi-Level Prototype Inheritance', EdgeTypeName: 'Describes', TargetName: 'MJ: AI Agents' },
                { SourceName: 'Ancestor CanRun Invariant', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent Permissions' },
                { SourceName: 'Row-Level Security Filters', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent Permissions' },
            ],
        },
        {
            DocumentID: 'real-doc-02-base-entity-server-patterns',
            Title: 'BaseEntity Server-Side Patterns',
            Domain: 'Governance & Policy',
            ContentSourceID: 'src-mj-guides-governance',
            ContentSourceName: 'MJ Repository Guides — Governance',
            AuthorityTier: 'ExecutiveSOP',
            RepoRelativePath: 'guides/BASE_ENTITY_SERVER_PATTERNS.md',
            Chunks: [],
            GroundingTargets: [
                { EntityName: 'MJ: Entities', RecordID: 'ent-base-entity', Name: 'BaseEntity', SynonymsOrKeywords: ['baseentity', 'validateasync', 'delete'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'Vectorized Entities',
                    ConceptType: 'Process',
                    Synonyms: ['Persisted Embeddings', 'Vectorized entities — persisted embeddings + in-memory cache'],
                },
                {
                    CanonicalName: 'Cross-Record Invariants',
                    ConceptType: 'Policy',
                    Synonyms: ['ValidateAsync Invariants', 'Cross-record invariants → ValidateAsync'],
                },
                {
                    CanonicalName: 'FK Cleanup Before Delete',
                    ConceptType: 'Process',
                    Synonyms: ['FK cleanup before Delete()'],
                },
            ],
            Edges: [
                { SourceName: 'Cross-Record Invariants', EdgeTypeName: 'Governs', TargetName: 'BaseEntity' },
                { SourceName: 'FK Cleanup Before Delete', EdgeTypeName: 'Implements', TargetName: 'BaseEntity' },
            ],
        },

        // ── Domain 2: Finance & Metrics ────────────────────────────────────────────
        {
            DocumentID: 'real-doc-03-ai-usage-cost-analytics',
            Title: 'AI Usage and Cost Analytics Guide',
            Domain: 'Finance & Metrics',
            ContentSourceID: 'src-mj-guides-metrics',
            ContentSourceName: 'MJ Repository Guides — Metrics & Cost',
            AuthorityTier: 'BoardPolicy',
            RepoRelativePath: 'guides/AI_USAGE_AND_COST_ANALYTICS_GUIDE.md',
            Chunks: [],
            GroundingTargets: [
                { EntityName: 'MJ: Entities', RecordID: 'ent-ai-prompt-runs', Name: 'MJ: AI Prompt Runs', SynonymsOrKeywords: ['cost', 'tokens', 'prompt', 'runs', 'analytics'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'Non-Negotiable Cost Basis Doctrine',
                    ConceptType: 'Policy',
                    Synonyms: ['Cost Basis Doctrine', 'AI Cost Basis'],
                },
                {
                    CanonicalName: 'Consumer Audit',
                    ConceptType: 'Process',
                    Synonyms: ['Consumer Audit: How Each Layer Reads Cost'],
                },
                {
                    CanonicalName: 'AI Usage Cost Analytics',
                    ConceptType: 'Metric',
                    Synonyms: ['AI Usage and Cost Analytics Guide', 'Cost Analytics'],
                },
            ],
            Edges: [
                { SourceName: 'Non-Negotiable Cost Basis Doctrine', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Prompt Runs' },
                { SourceName: 'AI Usage Cost Analytics', EdgeTypeName: 'Measures', TargetName: 'MJ: AI Prompt Runs' },
            ],
        },
        {
            DocumentID: 'real-doc-04-alternate-base-views',
            Title: 'Alternate Base Views Guide',
            Domain: 'Finance & Metrics',
            ContentSourceID: 'src-mj-guides-metrics',
            ContentSourceName: 'MJ Repository Guides — Metrics & Cost',
            AuthorityTier: 'ExecutiveSOP',
            RepoRelativePath: 'guides/ALTERNATE_BASE_VIEWS_GUIDE.md',
            Chunks: [],
            GroundingTargets: [
                { EntityName: 'MJ: Entities', RecordID: 'ent-entity-abv', Name: 'MJ: Entity Alternate Base Views', SynonymsOrKeywords: ['alternate', 'base', 'view', 'column', 'parity'] },
                { EntityName: 'MJ: Entities', RecordID: 'ent-query-entities', Name: 'MJ: Query Entities', SynonymsOrKeywords: ['query', 'entities', 'alternatebaseviewid'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'Alternate Base Views',
                    ConceptType: 'Term',
                    Synonyms: ['ABV', 'Entity Alternate Base Views'],
                },
                {
                    CanonicalName: 'Column Parity Contract',
                    ConceptType: 'Policy',
                    Synonyms: ['100% Column Parity', 'The Non-Negotiable Contract: 100% Column Parity'],
                },
                {
                    CanonicalName: 'Derivation Hierarchies',
                    ConceptType: 'Process',
                    Synonyms: ['ParentID Derivation', 'Step 3: Derivation Hierarchies'],
                },
            ],
            Edges: [
                { SourceName: 'Column Parity Contract', EdgeTypeName: 'Governs', TargetName: 'MJ: Entity Alternate Base Views' },
                { SourceName: 'Alternate Base Views', EdgeTypeName: 'Describes', TargetName: 'MJ: Query Entities' },
            ],
        },

        // ── Domain 3: People & Roles ───────────────────────────────────────────────
        {
            DocumentID: 'real-doc-05-agent-administrator',
            Title: 'MemberJunction AI Agent Administrator Guide',
            Domain: 'People & Roles',
            ContentSourceID: 'src-mj-guides-roles',
            ContentSourceName: 'MJ Repository Guides — Roles & Users',
            AuthorityTier: 'BoardPolicy',
            RepoRelativePath: 'guides/AGENT_ADMINISTRATOR_GUIDE.md',
            Chunks: [],
            GroundingTargets: [
                { EntityName: 'MJ: Entities', RecordID: 'ent-ai-agents', Name: 'MJ: AI Agents', SynonymsOrKeywords: ['administrator', 'configuration', 'limits', 'sandbox'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'AI Agent Administrator',
                    ConceptType: 'Role',
                    Synonyms: ['Agent Administrator', 'MemberJunction AI Agent Administrator Guide'],
                },
                {
                    CanonicalName: 'Five-Tier Limits Hierarchy',
                    ConceptType: 'Policy',
                    Synonyms: ['5-Tier Limits Hierarchy', 'Limits Hierarchy'],
                },
                {
                    CanonicalName: 'Three-Table Configuration Cascade',
                    ConceptType: 'Process',
                    Synonyms: ['Three-Table IAgentConfiguration Cascade', 'IAgentConfiguration Cascade'],
                },
                {
                    CanonicalName: 'Non-Admin Ownership Sandbox',
                    ConceptType: 'Policy',
                    Synonyms: ['UI Role Ownership', 'Non-Admin (UI Role) Ownership & RLS Sandbox'],
                },
            ],
            Edges: [
                { SourceName: 'Five-Tier Limits Hierarchy', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agents' },
                { SourceName: 'Three-Table Configuration Cascade', EdgeTypeName: 'Describes', TargetName: 'MJ: AI Agents' },
            ],
        },
        {
            DocumentID: 'real-doc-06-agent-end-user',
            Title: 'MemberJunction AI Agent End-User Guide',
            Domain: 'People & Roles',
            ContentSourceID: 'src-mj-guides-roles',
            ContentSourceName: 'MJ Repository Guides — Roles & Users',
            AuthorityTier: 'DepartmentPractice',
            RepoRelativePath: 'guides/AGENT_END_USER_GUIDE.md',
            Chunks: [],
            GroundingTargets: [
                { EntityName: 'MJ: Entities', RecordID: 'ent-agent-user-policies', Name: 'MJ: AI Agent User Policies', SynonymsOrKeywords: ['personal', 'policy', 'controls', 'plan', 'mode'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'Catalog Agents vs Personal Agent Instances',
                    ConceptType: 'Role',
                    Synonyms: ['Personal Agent Instances', 'Catalog Agents'],
                },
                {
                    CanonicalName: 'Plan Mode',
                    ConceptType: 'Process',
                    Synonyms: ['Plan Mode: Review Before the Agent Acts'],
                },
                {
                    CanonicalName: 'Personal Policy Controls',
                    ConceptType: 'Policy',
                    Synonyms: ['Your Personal Policy Controls', 'AI Agent User Policies'],
                },
            ],
            Edges: [
                { SourceName: 'Personal Policy Controls', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent User Policies' },
                { SourceName: 'Plan Mode', EdgeTypeName: 'RelatedTo', TargetName: 'Personal Policy Controls' },
            ],
        },

        // ── Domain 4: Products & Architecture ──────────────────────────────────────
        {
            DocumentID: 'real-doc-07-canon-semantic-graphs',
            Title: 'Canon-First Methodology & Semantic Graphs Guide',
            Domain: 'Products & Architecture',
            ContentSourceID: 'src-mj-guides-architecture',
            ContentSourceName: 'MJ Repository Guides — Architecture',
            AuthorityTier: 'BoardPolicy',
            RepoRelativePath: 'guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md',
            Chunks: [],
            GroundingTargets: [
                { EntityName: 'MJ: Entities', RecordID: 'ent-graph-concepts', Name: 'MJ: Graph Concepts', SynonymsOrKeywords: ['graph', 'concepts', 'canon', 'semantic', 'authority'] },
                { EntityName: 'MJ: Entities', RecordID: 'ent-graph-edges', Name: 'MJ: Graph Edges', SynonymsOrKeywords: ['graph', 'edges', 'provenance', 'contradicts'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'Semantic Graph Schema',
                    ConceptType: 'Domain',
                    Synonyms: ['The Semantic Graph Schema', 'Canon Graph Schema'],
                },
                {
                    CanonicalName: 'GraphStage',
                    ConceptType: 'Process',
                    Synonyms: ['Onboarding Manuals & Corpora via Content Pipeline GraphStage', 'Graph Overlay Stage'],
                },
                {
                    CanonicalName: 'Executable Canon',
                    ConceptType: 'Domain',
                    Synonyms: ['DAG Similarity', 'Promotion Discovery'],
                },
                {
                    CanonicalName: 'Canon-First Methodology',
                    ConceptType: 'Policy',
                    Synonyms: ['What Is MJ Canon', 'MJ Canon'],
                },
            ],
            Edges: [
                { SourceName: 'Semantic Graph Schema', EdgeTypeName: 'Describes', TargetName: 'MJ: Graph Concepts' },
                { SourceName: 'GraphStage', EdgeTypeName: 'Implements', TargetName: 'MJ: Graph Concepts' },
                { SourceName: 'Semantic Graph Schema', EdgeTypeName: 'Describes', TargetName: 'MJ: Graph Edges' },
            ],
        },
        {
            DocumentID: 'real-doc-08-content-pipeline',
            Title: 'Content Pipeline, Training, and Retrieval Guide',
            Domain: 'Products & Architecture',
            ContentSourceID: 'src-mj-guides-architecture',
            ContentSourceName: 'MJ Repository Guides — Architecture',
            AuthorityTier: 'ExecutiveSOP',
            RepoRelativePath: 'guides/CONTENT_PIPELINE_GUIDE.md',
            Chunks: [],
            GroundingTargets: [
                { EntityName: 'MJ: Entities', RecordID: 'ent-content-items', Name: 'MJ: Content Items', SynonymsOrKeywords: ['content', 'pipeline', 'workingrecord', 'segment', 'tag'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'WorkingRecord',
                    ConceptType: 'Term',
                    Synonyms: ['The WorkingRecord & Confidence Scoring', 'Confidence Scoring'],
                },
                {
                    CanonicalName: 'Five-Level Configuration Precedence',
                    ConceptType: 'Policy',
                    Synonyms: ['Configuration Precedence'],
                },
                {
                    CanonicalName: 'Record Set Processing Integration',
                    ConceptType: 'Process',
                    Synonyms: ['Record Set Processing'],
                },
            ],
            Edges: [
                { SourceName: 'WorkingRecord', EdgeTypeName: 'Describes', TargetName: 'MJ: Content Items' },
                { SourceName: 'Five-Level Configuration Precedence', EdgeTypeName: 'Governs', TargetName: 'MJ: Content Items' },
            ],
        },

        // ── Domain 5: Cross-Domain Operations ──────────────────────────────────────
        {
            DocumentID: 'real-doc-09-agent-memory',
            Title: 'Agent Memory Guide',
            Domain: 'Cross-Domain Operations',
            ContentSourceID: 'src-mj-guides-ops',
            ContentSourceName: 'MJ Repository Guides — Operations',
            AuthorityTier: 'ExecutiveSOP',
            RepoRelativePath: 'guides/AGENT_MEMORY_GUIDE.md',
            Chunks: [],
            GroundingTargets: [
                { EntityName: 'MJ: Entities', RecordID: 'ent-ai-agent-notes', Name: 'MJ: AI Agent Notes', SynonymsOrKeywords: ['memory', 'notes', 'injection', 'scoping', 'reconciler'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'Note Injection Strategy',
                    ConceptType: 'Process',
                    Synonyms: ['Reading memory: injection at run start', 'Retrieval strategies'],
                },
                {
                    CanonicalName: 'Memory Write Guard Pipeline',
                    ConceptType: 'Policy',
                    Synonyms: ['Writing memory in-flight', 'The guard pipeline'],
                },
                {
                    CanonicalName: 'Memory Manager Reconciler',
                    ConceptType: 'Process',
                    Synonyms: ['The Memory Manager: the asynchronous reconciler', 'Memory Manager'],
                },
            ],
            Edges: [
                { SourceName: 'Note Injection Strategy', EdgeTypeName: 'Describes', TargetName: 'MJ: AI Agent Notes' },
                { SourceName: 'Memory Write Guard Pipeline', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent Notes' },
                { SourceName: 'Memory Manager Reconciler', EdgeTypeName: 'Implements', TargetName: 'MJ: AI Agent Notes' },
            ],
        },
        {
            DocumentID: 'real-doc-10-agent-skills-plan-mode',
            Title: 'Agent Skills & Plan Mode Guide',
            Domain: 'Cross-Domain Operations',
            ContentSourceID: 'src-mj-guides-ops',
            ContentSourceName: 'MJ Repository Guides — Operations',
            AuthorityTier: 'ExecutiveSOP',
            RepoRelativePath: 'guides/AGENT_SKILLS_AND_PLAN_MODE_GUIDE.md',
            Chunks: [],
            GroundingTargets: [
                { EntityName: 'MJ: Entities', RecordID: 'ent-ai-agent-skills', Name: 'MJ: AI Agent Skills', SynonymsOrKeywords: ['skills', 'activation', 'gate', 'plan', 'mode'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'Three-Layer Skill Gate',
                    ConceptType: 'Policy',
                    Synonyms: ['The three-layer gate', 'Double Activation Gate'],
                },
                {
                    CanonicalName: 'Application Skill Policy',
                    ConceptType: 'Policy',
                    Synonyms: ['filterAvailableSkills', 'Layering an application policy'],
                },
                {
                    CanonicalName: 'Loop Agent Skill Runtime Flow',
                    ConceptType: 'Process',
                    Synonyms: ['The runtime flow (Loop agent)', 'Skill Runtime Flow'],
                },
            ],
            Edges: [
                { SourceName: 'Three-Layer Skill Gate', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent Skills' },
                { SourceName: 'Loop Agent Skill Runtime Flow', EdgeTypeName: 'Implements', TargetName: 'MJ: AI Agent Skills' },
            ],
        },
    ],
};
