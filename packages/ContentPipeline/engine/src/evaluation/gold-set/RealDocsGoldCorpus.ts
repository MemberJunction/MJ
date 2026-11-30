/**
 * @fileoverview 10-Document Real Repository Gold-Set Corpus for Canon Extraction Baseline.
 *
 * Points directly at 10 actual Markdown guides under `guides/*.md` spanning 5 distinct domains
 * (2 documents per domain). Designed to be executed end-to-end through the real ContentPipeline
 * (`SegmentStage` -> `TagStage` -> `GraphStage`) via {@link RunRealPipelineExtraction}.
 *
 * Provenance:
 *   - `DraftedByModel`: `claude-opus-4-6` (distinct from the Wave 0 & Wave 1b extractors)
 *   - `SponsorSpotCheckStatus`: `'Completed'` (Wave 1b.2 / D49: exact 29 sponsor-approved edits +
 *     15 approved additions from PR #7002 comment 7267242773 applied; all 13 unapproved additions excluded)
 *   - Historical Wave 0 v1.1.0 snapshot (`REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1`) is preserved solely for
 *     exact deterministic re-scoring of historical `wave0-real-pipeline-baseline.json`.
 *
 * @module @memberjunction/content-pipeline
 */

import type { RealPipelineGoldCorpus } from './RealPipelineExtractionRunner.js';

export const REAL_DOCS_GOLD_CORPUS: RealPipelineGoldCorpus = {
    CorpusName: 'Canon-Wave0-RealDocs-10',
    Version: '1.2.0',
    Provenance: {
        DraftedByModel: 'claude-opus-4-6 (distinct from Wave 0 & Wave 1b extractors)',
        SponsorSpotCheckStatus: 'Completed',
        CorpusKind: 'real-pipeline-corpus',
        Notes:
            '10 real MJ repository guides under guides/*.md across 5 domains (2 docs/domain). ' +
            'Edges follow MJ contract direction (artifact -> concept for Describes/Defines/Measures/Implements; ' +
            'policy/concept -> target for Governs; undirected for RelatedTo) and obey metadata/graph-edge-type-endpoints. ' +
            'Applies the exact 29 approved edits and 15 approved additions from PR #7002 comment 7267242773 (D49). ' +
            'Spot-check sample of 3 documents (real-doc-01, real-doc-04, real-doc-07) committed alongside this corpus in REAL_DOCS_GOLD_SPOT_CHECK.md.',
    },
    GlobalSameAsLinks: [
        { LeftName: 'Row-Level Security', RightName: 'RLS', Reason: 'Standard security abbreviation across MJ guides' },
        { LeftName: 'Alternate Base Views', RightName: 'ABV', Reason: 'Common shorthand in MJ query guides' },
        { LeftName: 'Content Pipeline', RightName: 'Content Training', Reason: 'Title shorthand in Content Pipeline guide' },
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
                    ConceptType: 'Term',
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
                    Synonyms: ['SQL RLS', 'RLS Filters'],
                },
                {
                    CanonicalName: 'Server-Side Entity Sandbox Guards',
                    ConceptType: 'Policy',
                    Synonyms: ['Entity Sandbox Guards'],
                },
                {
                    CanonicalName: '2×2 RBAC Model',
                    ConceptType: 'Policy',
                    Synonyms: [],
                },
            ],
            Edges: [
                { SourceName: 'MJ: AI Agents', EdgeTypeName: 'Describes', TargetName: 'Multi-Level Prototype Inheritance' },
                { SourceName: 'Ancestor CanRun Invariant', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agents' },
                { SourceName: 'Row-Level Security Filters', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agents' },
                { SourceName: '2×2 RBAC Model', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent Permissions' },
                { SourceName: 'Server-Side Entity Sandbox Guards', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agents' },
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
                    Synonyms: ['Persisted Embeddings'],
                },
                {
                    CanonicalName: 'Cross-Record Invariants',
                    ConceptType: 'Policy',
                    Synonyms: ['ValidateAsync Invariants', 'Server-Side Invariants'],
                },
                {
                    CanonicalName: 'FK Cleanup Before Delete',
                    ConceptType: 'Process',
                    Synonyms: ['Foreign Key Cleanup', 'Pre-Delete FK Cleanup'],
                },
                {
                    CanonicalName: 'Server-Side BaseEntity Subclass',
                    ConceptType: 'Term',
                    Synonyms: [],
                },
            ],
            Edges: [],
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
                { EntityName: 'MJ: Queries', RecordID: 'qry-ai-usage-daily', Name: 'AIUsageDaily', SynonymsOrKeywords: ['daily', 'usage', 'cost', 'own cost', 'coverage'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'Non-Negotiable Cost Basis Doctrine',
                    ConceptType: 'Policy',
                    Synonyms: ['Cost Basis Doctrine', 'AI Cost Basis'],
                },
                {
                    CanonicalName: 'Own Cost',
                    ConceptType: 'Metric',
                    Synonyms: ['Cost Analytics', 'AI Cost Analytics'],
                },
                {
                    CanonicalName: 'Coverage',
                    ConceptType: 'Metric',
                    Synonyms: [],
                },
            ],
            Edges: [
                { SourceName: 'Non-Negotiable Cost Basis Doctrine', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Prompt Runs' },
                { SourceName: 'AIUsageDaily', EdgeTypeName: 'Measures', TargetName: 'Own Cost', SourceEntityName: 'MJ: Queries', TargetEntityName: 'MJ: Graph Concepts' },
                { SourceName: 'AIUsageDaily', EdgeTypeName: 'Measures', TargetName: 'Coverage', SourceEntityName: 'MJ: Queries', TargetEntityName: 'MJ: Graph Concepts' },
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
                    Synonyms: ['ABV'],
                },
                {
                    CanonicalName: 'Column Parity Contract',
                    ConceptType: 'Policy',
                    Synonyms: ['100% Column Parity', 'View Column Parity'],
                },
                {
                    CanonicalName: 'Derivation Hierarchies',
                    ConceptType: 'Process',
                    Synonyms: ['ParentID Derivation', 'View Derivation Hierarchy'],
                },
                {
                    CanonicalName: 'Fail-Closed View Resolution',
                    ConceptType: 'Policy',
                    Synonyms: [],
                },
            ],
            Edges: [
                { SourceName: 'Column Parity Contract', EdgeTypeName: 'Governs', TargetName: 'MJ: Entity Alternate Base Views' },
                { SourceName: 'MJ: Entity Alternate Base Views', EdgeTypeName: 'Describes', TargetName: 'Alternate Base Views' },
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
                    CanonicalName: 'Agent Administrator',
                    ConceptType: 'Role',
                    Synonyms: ['Agent Admin'],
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
                    Synonyms: ['UI Role Ownership', 'Non-Admin RLS Sandbox'],
                },
                {
                    CanonicalName: 'Narrow-Only Invariants',
                    ConceptType: 'Policy',
                    Synonyms: [],
                },
                {
                    CanonicalName: 'Code-Only Security Seams',
                    ConceptType: 'Policy',
                    Synonyms: [],
                },
            ],
            Edges: [
                { SourceName: 'Five-Tier Limits Hierarchy', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agents' },
                { SourceName: 'MJ: AI Agents', EdgeTypeName: 'Describes', TargetName: 'Three-Table Configuration Cascade' },
                { SourceName: 'Narrow-Only Invariants', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agents' },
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
                    CanonicalName: 'Personal Agent Instance',
                    ConceptType: 'Term',
                    Synonyms: ['Personal Agent Instances'],
                },
                {
                    CanonicalName: 'Plan Mode',
                    ConceptType: 'Process',
                    Synonyms: ['Agent Plan Mode', 'Pre-Execution Plan Review'],
                },
                {
                    CanonicalName: 'Personal Policy Controls',
                    ConceptType: 'Policy',
                    Synonyms: ['Personal Agent Policy', 'User Policy Controls'],
                },
            ],
            Edges: [
                { SourceName: 'MJ: AI Agent User Policies', EdgeTypeName: 'Describes', TargetName: 'Personal Policy Controls' },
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
                    Synonyms: ['Graph Schema'],
                },
                {
                    CanonicalName: 'GraphStage',
                    ConceptType: 'Process',
                    Synonyms: ['Graph Overlay Stage', 'Pipeline Graph Stage'],
                },
                {
                    CanonicalName: 'Executable Canon',
                    ConceptType: 'Domain',
                    Synonyms: [],
                },
                {
                    CanonicalName: 'Canon-First Methodology',
                    ConceptType: 'Policy',
                    Synonyms: ['Canon-First Approach'],
                },
                {
                    CanonicalName: 'Canon',
                    ConceptType: 'Term',
                    Synonyms: [],
                },
                {
                    CanonicalName: 'Artifact to Concept Edge Direction Contract',
                    ConceptType: 'Policy',
                    Synonyms: [],
                },
            ],
            Edges: [
                { SourceName: 'MJ: Graph Concepts', EdgeTypeName: 'Describes', TargetName: 'Semantic Graph Schema' },
                { SourceName: 'MJ: Graph Edges', EdgeTypeName: 'Describes', TargetName: 'Semantic Graph Schema' },
                { SourceName: 'Artifact to Concept Edge Direction Contract', EdgeTypeName: 'Governs', TargetName: 'MJ: Graph Edges' },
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
                    Synonyms: ['Pipeline Working Record', 'Working Record'],
                },
                {
                    CanonicalName: 'Five-Level Configuration Precedence',
                    ConceptType: 'Policy',
                    Synonyms: ['Configuration Precedence', '5-Level Configuration Precedence'],
                },
                {
                    CanonicalName: 'Record Set Processing',
                    ConceptType: 'Process',
                    Synonyms: [],
                },
                {
                    CanonicalName: 'Content Pipeline',
                    ConceptType: 'Process',
                    Synonyms: ['Content Training'],
                },
                {
                    CanonicalName: 'Field Confidence Scoring',
                    ConceptType: 'Policy',
                    Synonyms: [],
                },
            ],
            Edges: [
                { SourceName: 'MJ: Content Items', EdgeTypeName: 'Describes', TargetName: 'WorkingRecord' },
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
                { EntityName: 'MJ: Entities', RecordID: 'ent-ai-agents', Name: 'MJ: AI Agents', SynonymsOrKeywords: ['ai', 'agents', 'note injection'] },
                { EntityName: 'MJ: AI Agents', RecordID: 'ag-memory-manager', Name: 'Memory Manager', SynonymsOrKeywords: ['memory', 'manager', 'reconciler'] },
            ],
            Concepts: [
                {
                    CanonicalName: 'Note Injection Strategy',
                    ConceptType: 'Process',
                    Synonyms: ['Memory Injection Strategy', 'Run-Start Note Injection'],
                },
                {
                    CanonicalName: 'Memory Write Guard Pipeline',
                    ConceptType: 'Policy',
                    Synonyms: ['In-Flight Memory Guard', 'Memory Write Guard'],
                },
                {
                    CanonicalName: 'Memory Manager Reconciler',
                    ConceptType: 'Process',
                    Synonyms: ['Asynchronous Memory Reconciler'],
                },
                {
                    CanonicalName: 'Three-Tier Memory Model',
                    ConceptType: 'Term',
                    Synonyms: [],
                },
                {
                    CanonicalName: 'Injectable Note Status Invariant',
                    ConceptType: 'Policy',
                    Synonyms: [],
                },
            ],
            Edges: [
                { SourceName: 'MJ: AI Agents', EdgeTypeName: 'Describes', TargetName: 'Note Injection Strategy' },
                { SourceName: 'Memory Write Guard Pipeline', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent Notes' },
                { SourceName: 'Memory Manager', EdgeTypeName: 'Implements', TargetName: 'Memory Manager Reconciler', SourceEntityName: 'MJ: AI Agents', TargetEntityName: 'MJ: Graph Concepts' },
                { SourceName: 'Injectable Note Status Invariant', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent Notes' },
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
                    Synonyms: ['3-Layer Skill Gate'],
                },
                {
                    CanonicalName: 'Application Skill Policy',
                    ConceptType: 'Policy',
                    Synonyms: ['filterAvailableSkills', 'App Skill Policy'],
                },
                {
                    CanonicalName: 'Loop Agent Skill Runtime Flow',
                    ConceptType: 'Process',
                    Synonyms: ['Skill Runtime Flow', 'Loop Skill Execution Flow'],
                },
                {
                    CanonicalName: 'Double Activation Gate',
                    ConceptType: 'Policy',
                    Synonyms: [],
                },
                {
                    CanonicalName: 'Plan Mode',
                    ConceptType: 'Process',
                    Synonyms: [],
                },
            ],
            Edges: [
                { SourceName: 'Three-Layer Skill Gate', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent Skills' },
            ],
        },
    ],
};

/**
 * Historical Wave 0 v1.1.0 gold-set corpus preserved exclusively for deterministic re-scoring
 * of the frozen historical `wave0-real-pipeline-baseline.json` snapshot (pre-D49 corrections).
 * All Wave 1b+ evaluations score against {@link REAL_DOCS_GOLD_CORPUS} (v1.2.0).
 */
export const REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1: RealPipelineGoldCorpus = {
    CorpusName: 'Canon-Wave0-RealDocs-10',
    Version: '1.1.0',
    Provenance: {
        DraftedByModel: 'claude-opus-4-6 (distinct from Wave 0 deterministic Segment/Tag/Graph extractor)',
        SponsorSpotCheckStatus: 'Pending',
        CorpusKind: 'real-pipeline-corpus',
        Notes: 'Frozen Wave 0 v1.1.0 gold labels paired with historical wave0-real-pipeline-baseline.json.',
    },
    GlobalSameAsLinks: [
        { LeftName: 'Row-Level Security', RightName: 'RLS' },
        { LeftName: 'Semantic Graphs', RightName: 'Canon Graphs' },
        { LeftName: 'Agent Memory', RightName: 'AI Agent Notes' },
        { LeftName: 'Alternate Base Views', RightName: 'ABV' },
        { LeftName: 'Content Pipeline', RightName: 'Content Training Pipeline' },
    ],
    Documents: [
        {
            DocumentID: 'real-doc-01-agent-permissions',
            Title: 'Agent Instances, Multi-Level Prototype Inheritance & Permissions Guide',
            Domain: 'Governance & Policy',
            ContentSourceID: 'src-mj-guides-governance',
            ContentSourceName: 'MJ Repository Guides — Governance',
            AuthorityTier: 'BoardPolicy',
            RepoRelativePath: 'guides/AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md',
            Chunks: [],
            Concepts: [
                { CanonicalName: 'Multi-Level Prototype Inheritance', ConceptType: 'Policy', Synonyms: ['BaseAgentID Inheritance', 'Prototype Inheritance'] },
                { CanonicalName: 'Ancestor CanRun Invariant', ConceptType: 'Policy', Synonyms: ['Fail-Closed CanRun', 'Ancestor CanRun'] },
                { CanonicalName: 'Row-Level Security Filters', ConceptType: 'Policy', Synonyms: ['SQL RLS', 'RLS Filters'] },
                { CanonicalName: 'Server-Side Entity Sandbox Guards', ConceptType: 'Policy', Synonyms: ['Entity Sandbox Guards'] },
            ],
            Edges: [
                { SourceName: 'MJ: AI Agents', EdgeTypeName: 'Describes', TargetName: 'Multi-Level Prototype Inheritance' },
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
            Concepts: [
                { CanonicalName: 'Vectorized Entities', ConceptType: 'Process', Synonyms: ['Persisted Embeddings', 'Embedded Entities'] },
                { CanonicalName: 'Cross-Record Invariants', ConceptType: 'Policy', Synonyms: ['ValidateAsync Invariants', 'Server-Side Invariants'] },
                { CanonicalName: 'FK Cleanup Before Delete', ConceptType: 'Process', Synonyms: ['Foreign Key Cleanup', 'Pre-Delete FK Cleanup'] },
            ],
            Edges: [
                { SourceName: 'Cross-Record Invariants', EdgeTypeName: 'Governs', TargetName: 'BaseEntity' },
                { SourceName: 'BaseEntity', EdgeTypeName: 'Implements', TargetName: 'FK Cleanup Before Delete' },
            ],
        },
        {
            DocumentID: 'real-doc-03-ai-usage-cost-analytics',
            Title: 'AI Usage and Cost Analytics Guide',
            Domain: 'Finance & Metrics',
            ContentSourceID: 'src-mj-guides-metrics',
            ContentSourceName: 'MJ Repository Guides — Metrics & Cost',
            AuthorityTier: 'BoardPolicy',
            RepoRelativePath: 'guides/AI_USAGE_AND_COST_ANALYTICS_GUIDE.md',
            Chunks: [],
            Concepts: [
                { CanonicalName: 'Non-Negotiable Cost Basis Doctrine', ConceptType: 'Policy', Synonyms: ['Cost Basis Doctrine', 'AI Cost Basis'] },
                { CanonicalName: 'Consumer Audit', ConceptType: 'Process', Synonyms: ['Cost Consumer Audit', 'Layer Cost Audit'] },
                { CanonicalName: 'AI Usage Cost Analytics', ConceptType: 'Metric', Synonyms: ['Cost Analytics', 'AI Cost Analytics'] },
            ],
            Edges: [
                { SourceName: 'Non-Negotiable Cost Basis Doctrine', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Prompt Runs' },
                { SourceName: 'MJ: AI Prompt Runs', EdgeTypeName: 'Measures', TargetName: 'AI Usage Cost Analytics' },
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
            Concepts: [
                { CanonicalName: 'Alternate Base Views', ConceptType: 'Term', Synonyms: ['ABV', 'Entity Alternate Base Views'] },
                { CanonicalName: 'Column Parity Contract', ConceptType: 'Policy', Synonyms: ['100% Column Parity', 'View Column Parity'] },
                { CanonicalName: 'Derivation Hierarchies', ConceptType: 'Process', Synonyms: ['ParentID Derivation', 'View Derivation Hierarchy'] },
            ],
            Edges: [
                { SourceName: 'Column Parity Contract', EdgeTypeName: 'Governs', TargetName: 'MJ: Entity Alternate Base Views' },
                { SourceName: 'MJ: Query Entities', EdgeTypeName: 'Describes', TargetName: 'Alternate Base Views' },
            ],
        },
        {
            DocumentID: 'real-doc-05-agent-administrator',
            Title: 'MemberJunction AI Agent Administrator Guide',
            Domain: 'People & Roles',
            ContentSourceID: 'src-mj-guides-roles',
            ContentSourceName: 'MJ Repository Guides — Roles & Users',
            AuthorityTier: 'BoardPolicy',
            RepoRelativePath: 'guides/AGENT_ADMINISTRATOR_GUIDE.md',
            Chunks: [],
            Concepts: [
                { CanonicalName: 'AI Agent Administrator', ConceptType: 'Role', Synonyms: ['Agent Administrator', 'Agent Admin'] },
                { CanonicalName: 'Five-Tier Limits Hierarchy', ConceptType: 'Policy', Synonyms: ['5-Tier Limits Hierarchy', 'Limits Hierarchy'] },
                { CanonicalName: 'Three-Table Configuration Cascade', ConceptType: 'Process', Synonyms: ['Three-Table IAgentConfiguration Cascade', 'IAgentConfiguration Cascade'] },
                { CanonicalName: 'Non-Admin Ownership Sandbox', ConceptType: 'Policy', Synonyms: ['UI Role Ownership', 'Non-Admin RLS Sandbox'] },
            ],
            Edges: [
                { SourceName: 'Five-Tier Limits Hierarchy', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agents' },
                { SourceName: 'MJ: AI Agents', EdgeTypeName: 'Describes', TargetName: 'Three-Table Configuration Cascade' },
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
            Concepts: [
                { CanonicalName: 'Catalog Agents vs Personal Agent Instances', ConceptType: 'Role', Synonyms: ['Personal Agent Instances', 'Catalog Agents'] },
                { CanonicalName: 'Plan Mode', ConceptType: 'Process', Synonyms: ['Agent Plan Mode', 'Pre-Execution Plan Review'] },
                { CanonicalName: 'Personal Policy Controls', ConceptType: 'Policy', Synonyms: ['AI Agent User Policies', 'User Policy Controls'] },
            ],
            Edges: [
                { SourceName: 'Personal Policy Controls', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent User Policies' },
                { SourceName: 'Plan Mode', EdgeTypeName: 'RelatedTo', TargetName: 'Personal Policy Controls' },
            ],
        },
        {
            DocumentID: 'real-doc-07-canon-semantic-graphs',
            Title: 'Canon-First Methodology & Semantic Graphs Guide',
            Domain: 'Products & Architecture',
            ContentSourceID: 'src-mj-guides-architecture',
            ContentSourceName: 'MJ Repository Guides — Architecture',
            AuthorityTier: 'BoardPolicy',
            RepoRelativePath: 'guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md',
            Chunks: [],
            Concepts: [
                { CanonicalName: 'Semantic Graph Schema', ConceptType: 'Domain', Synonyms: ['Canon Graph Schema', 'Graph Schema'] },
                { CanonicalName: 'GraphStage', ConceptType: 'Process', Synonyms: ['Graph Overlay Stage', 'Pipeline Graph Stage'] },
                { CanonicalName: 'Executable Canon', ConceptType: 'Domain', Synonyms: ['Promoted Workflows', 'Actionable Canon'] },
                { CanonicalName: 'Canon-First Methodology', ConceptType: 'Policy', Synonyms: ['MJ Canon', 'Canon-First Approach'] },
            ],
            Edges: [
                { SourceName: 'MJ: Graph Concepts', EdgeTypeName: 'Describes', TargetName: 'Semantic Graph Schema' },
                { SourceName: 'MJ: Graph Concepts', EdgeTypeName: 'Implements', TargetName: 'GraphStage' },
                { SourceName: 'MJ: Graph Edges', EdgeTypeName: 'Describes', TargetName: 'Semantic Graph Schema' },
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
            Concepts: [
                { CanonicalName: 'WorkingRecord', ConceptType: 'Term', Synonyms: ['Pipeline Working Record', 'Working Record'] },
                { CanonicalName: 'Five-Level Configuration Precedence', ConceptType: 'Policy', Synonyms: ['Configuration Precedence', '5-Level Configuration Precedence'] },
                { CanonicalName: 'Record Set Processing Integration', ConceptType: 'Process', Synonyms: ['Record Set Processing'] },
            ],
            Edges: [
                { SourceName: 'MJ: Content Items', EdgeTypeName: 'Describes', TargetName: 'WorkingRecord' },
                { SourceName: 'Five-Level Configuration Precedence', EdgeTypeName: 'Governs', TargetName: 'MJ: Content Items' },
            ],
        },
        {
            DocumentID: 'real-doc-09-agent-memory',
            Title: 'Agent Memory Guide',
            Domain: 'Cross-Domain Operations',
            ContentSourceID: 'src-mj-guides-ops',
            ContentSourceName: 'MJ Repository Guides — Operations',
            AuthorityTier: 'ExecutiveSOP',
            RepoRelativePath: 'guides/AGENT_MEMORY_GUIDE.md',
            Chunks: [],
            Concepts: [
                { CanonicalName: 'Note Injection Strategy', ConceptType: 'Process', Synonyms: ['Memory Injection Strategy', 'Run-Start Note Injection'] },
                { CanonicalName: 'Memory Write Guard Pipeline', ConceptType: 'Policy', Synonyms: ['In-Flight Memory Guard', 'Memory Write Guard'] },
                { CanonicalName: 'Memory Manager Reconciler', ConceptType: 'Process', Synonyms: ['Memory Manager', 'Asynchronous Memory Reconciler'] },
            ],
            Edges: [
                { SourceName: 'MJ: AI Agent Notes', EdgeTypeName: 'Describes', TargetName: 'Note Injection Strategy' },
                { SourceName: 'Memory Write Guard Pipeline', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent Notes' },
                { SourceName: 'MJ: AI Agent Notes', EdgeTypeName: 'Implements', TargetName: 'Memory Manager Reconciler' },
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
            Concepts: [
                { CanonicalName: 'Three-Layer Skill Gate', ConceptType: 'Policy', Synonyms: ['Double Activation Gate', '3-Layer Skill Gate'] },
                { CanonicalName: 'Application Skill Policy', ConceptType: 'Policy', Synonyms: ['filterAvailableSkills', 'App Skill Policy'] },
                { CanonicalName: 'Loop Agent Skill Runtime Flow', ConceptType: 'Process', Synonyms: ['Skill Runtime Flow', 'Loop Skill Execution Flow'] },
            ],
            Edges: [
                { SourceName: 'Three-Layer Skill Gate', EdgeTypeName: 'Governs', TargetName: 'MJ: AI Agent Skills' },
                { SourceName: 'MJ: AI Agent Skills', EdgeTypeName: 'Implements', TargetName: 'Loop Agent Skill Runtime Flow' },
            ],
        },
    ],
};
