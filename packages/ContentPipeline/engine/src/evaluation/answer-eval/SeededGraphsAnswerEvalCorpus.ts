/**
 * @fileoverview Live-Model Answer Evaluation Corpus for Real MJ-Seeded Graphs (D35 / Slice 0.6).
 *
 * Targets the TWO semantic graphs actually seeded by MemberJunction (`metadata/graphs/.graphs.json`):
 *   1. `MJ Canon` (`5AF84BF8-84A5-4D38-B6B3-1FC6CFF64A44`) — curated graph over MJ's own metadata
 *      (Entities, Fields, Foreign Keys, IS-A hierarchies, Alternate Base Views, Queries) projected
 *      live by `EntityMetadataEdgeProvider`, `QueryMetadataEdgeProvider`, and
 *      `AlternateBaseViewEdgeProvider`.
 *   2. `Library Knowledge` (`F38FAED7-250E-4A27-ABD5-70A633FA063A`) — knowledge graph over MJ Docs
 *      documents (`Document Links`, `Shared Concepts`, and Content Pipeline synthesized concepts).
 *      On a freshly seeded Wave 0 database, `Library Knowledge` starts empty (0 concepts/documents),
 *      so evaluating it honestly records the Wave 0 baseline floor before Wave 1+ populates it.
 *
 * Every question carries optional `SeedEntityNames` so the live runner can pass real MJ entity seed
 * refs (`{ EntityName: 'MJ: Entities', RecordID: <entityId> }`) alongside the natural-language
 * `Question` into the real `Get Graph Context` action.
 *
 * @module @memberjunction/content-pipeline
 */

import {
    ANSWER_EVAL_SCHEMA_VERSION,
    type AnswerEvalCorpus,
    type AnswerEvalQuestion,
    type PerGraphAnswerEvalSet,
} from './AnswerEvalTypes.js';

/** Seeded `MJ Canon` graph ID from `metadata/graphs/.graphs.json`. */
export const SEEDED_MJ_CANON_GRAPH_ID = '5AF84BF8-84A5-4D38-B6B3-1FC6CFF64A44';
export const SEEDED_MJ_CANON_GRAPH_NAME = 'MJ Canon';

/** Seeded `Library Knowledge` graph ID from `metadata/graphs/.graphs.json`. */
export const SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID = 'F38FAED7-250E-4A27-ABD5-70A633FA063A';
export const SEEDED_LIBRARY_KNOWLEDGE_GRAPH_NAME = 'Library Knowledge';

/** Extension carrying optional MJ entity names used to seed `Get Graph Context` on structural metadata graphs. */
export interface SeededGraphEvalQuestion extends AnswerEvalQuestion {
    readonly SeedEntityNames?: readonly string[];
}

export interface SeededGraphAnswerEvalSet extends PerGraphAnswerEvalSet {
    readonly Questions: readonly SeededGraphEvalQuestion[];
}

export interface SeededGraphsAnswerEvalCorpus extends AnswerEvalCorpus {
    readonly Graphs: readonly SeededGraphAnswerEvalSet[];
}

export const MJ_CANON_LIVE_EVAL_SET: SeededGraphAnswerEvalSet = {
    SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
    GraphID: SEEDED_MJ_CANON_GRAPH_ID,
    GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
    Domain: 'MemberJunction Core Metadata & Canon Schema',
    Version: '1.0.0',
    Description:
        'Live evaluation questions grounded in MemberJunction metadata projected into the seeded MJ Canon graph ' +
        '(Entities, Foreign Keys, Fields, and Canon governance schema).',
    Questions: [
        {
            QuestionID: 'mj-canon-q-001',
            GraphID: SEEDED_MJ_CANON_GRAPH_ID,
            GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
            Domain: 'MemberJunction Core Metadata & Canon Schema',
            SeedEntityNames: ['MJ: Graph Decision Classes'],
            QuestionText:
                'In MemberJunction, which entities does the "MJ: Graph Decision Classes" entity reference via foreign keys, and what core columns store its per-graph autonomy configuration?',
            CanonicalAnswer:
                'MJ: Graph Decision Classes references MJ: Graphs (via GraphID) and MJ: Users (via LastChangedByUserID), and stores DecisionClass, Mode (Review, Auto With Audit, Auto), LastChangedByUserID, and LastChangedAt.',
            RequiredFacts: [
                { FactID: 'f-graph-fk', Label: 'References MJ: Graphs via GraphID', RequiredPhrases: ['MJ: Graphs', 'GraphID'] },
                { FactID: 'f-user-fk', Label: 'References MJ: Users via LastChangedByUserID', RequiredPhrases: ['MJ: Users', 'LastChangedByUserID'] },
                { FactID: 'f-cols', Label: 'Names DecisionClass and Mode columns', RequiredPhrases: ['DecisionClass', 'Mode'] },
            ],
            RequiredCitations: ['MJ: Graph Decision Classes', 'MJ: Graphs', 'MJ: Users'],
            ExpectedAmbiguity: 'unambiguous',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'mj-canon-q-002',
            GraphID: SEEDED_MJ_CANON_GRAPH_ID,
            GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
            Domain: 'MemberJunction Core Metadata & Canon Schema',
            SeedEntityNames: ['MJ: Graph Permissions'],
            QuestionText:
                'In MemberJunction, which three entities does "MJ: Graph Permissions" reference via foreign keys, and what field stores the access level?',
            CanonicalAnswer:
                'MJ: Graph Permissions references MJ: Graphs (GraphID), MJ: Users (UserID), and MJ: Roles (RoleID), with PermissionLevel storing the grant (None, Read, Use, or Approve).',
            RequiredFacts: [
                { FactID: 'f-graphs', Label: 'References MJ: Graphs', RequiredPhrases: ['MJ: Graphs', 'GraphID'] },
                { FactID: 'f-users-roles', Label: 'References MJ: Users and MJ: Roles', RequiredPhrases: ['MJ: Users', 'MJ: Roles'] },
                { FactID: 'f-level', Label: 'Names PermissionLevel field', RequiredPhrases: ['PermissionLevel'] },
            ],
            RequiredCitations: ['MJ: Graph Permissions', 'MJ: Graphs', 'MJ: Users', 'MJ: Roles'],
            ExpectedAmbiguity: 'unambiguous',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'mj-canon-q-003',
            GraphID: SEEDED_MJ_CANON_GRAPH_ID,
            GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
            Domain: 'MemberJunction Core Metadata & Canon Schema',
            SeedEntityNames: ['MJ: Search Scope Graphs'],
            QuestionText:
                'In MemberJunction, what two parent entities does "MJ: Search Scope Graphs" connect, and what fields control ordering and result limits?',
            CanonicalAnswer:
                'MJ: Search Scope Graphs connects MJ: Search Scopes (SearchScopeID) to MJ: Graphs (GraphID), using Priority for retrieval ordering and MaxResults for optional per-graph caps.',
            RequiredFacts: [
                { FactID: 'f-scope', Label: 'References MJ: Search Scopes', RequiredPhrases: ['MJ: Search Scopes', 'SearchScopeID'] },
                { FactID: 'f-graph', Label: 'References MJ: Graphs', RequiredPhrases: ['MJ: Graphs', 'GraphID'] },
                { FactID: 'f-controls', Label: 'Names Priority and MaxResults', RequiredPhrases: ['Priority', 'MaxResults'] },
            ],
            RequiredCitations: ['MJ: Search Scope Graphs', 'MJ: Search Scopes', 'MJ: Graphs'],
            ExpectedAmbiguity: 'unambiguous',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'mj-canon-q-004',
            GraphID: SEEDED_MJ_CANON_GRAPH_ID,
            GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
            Domain: 'MemberJunction Core Metadata & Canon Schema',
            SeedEntityNames: ['MJ: AI Agent Learning Cycle Proposals'],
            QuestionText:
                'In MemberJunction, what entities can an "MJ: AI Agent Learning Cycle Proposals" row reference for its applied target and AI review models?',
            CanonicalAnswer:
                'MJ: AI Agent Learning Cycle Proposals references MJ: AI Models (ProposingModelID and AIReviewerModelID), MJ: AI Agent Requests (ApprovalRequestID), MJ: AI Agent Notes (AppliedNoteID), MJ: AI Skills (AppliedSkillID), MJ: Graph Concepts (AppliedGraphConceptID), MJ: Graph Edges (AppliedGraphEdgeID), and MJ: Entities (PrimaryScopeEntityID / AppliedEntityID).',
            RequiredFacts: [
                { FactID: 'f-models', Label: 'References MJ: AI Models for proposer and AI reviewer', RequiredPhrases: ['MJ: AI Models', 'AIReviewerModelID', 'ProposingModelID'] },
                { FactID: 'f-graph-targets', Label: 'References MJ: Graph Concepts and MJ: Graph Edges', RequiredPhrases: ['MJ: Graph Concepts', 'MJ: Graph Edges'] },
                { FactID: 'f-note-skill', Label: 'References MJ: AI Agent Notes and MJ: AI Skills', RequiredPhrases: ['MJ: AI Agent Notes', 'MJ: AI Skills'] },
            ],
            RequiredCitations: ['MJ: AI Agent Learning Cycle Proposals', 'MJ: AI Models', 'MJ: Graph Concepts'],
            ExpectedAmbiguity: 'unambiguous',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'mj-canon-q-005',
            GraphID: SEEDED_MJ_CANON_GRAPH_ID,
            GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
            Domain: 'MemberJunction Core Metadata & Canon Schema',
            SeedEntityNames: ['MJ: AI Agent Context Items'],
            QuestionText:
                'In MemberJunction, what anchor entities and target item entities can "MJ: AI Agent Context Items" reference via foreign keys?',
            CanonicalAnswer:
                'MJ: AI Agent Context Items anchors to MJ: AI Agent Runs (AgentRunID), MJ: AI Agent Run Steps (AgentRunStepID), MJ: AI Agent Sessions (AgentSessionID), and MJ: Conversation Details (ConversationDetailID), and targets MJ: AI Agent Notes, MJ: AI Agent Examples, MJ: AI Skills, MJ: Graph Concepts, MJ: Scoped Prompt Parts, or MJ: Entities.',
            RequiredFacts: [
                { FactID: 'f-anchors', Label: 'Anchors to MJ: AI Agent Runs and MJ: AI Agent Sessions', RequiredPhrases: ['MJ: AI Agent Runs', 'MJ: AI Agent Sessions'] },
                { FactID: 'f-targets', Label: 'Targets MJ: AI Agent Notes, MJ: AI Skills, and MJ: Graph Concepts', RequiredPhrases: ['MJ: AI Agent Notes', 'MJ: AI Skills', 'MJ: Graph Concepts'] },
                { FactID: 'f-prompt-part', Label: 'References MJ: Scoped Prompt Parts', RequiredPhrases: ['MJ: Scoped Prompt Parts'] },
            ],
            RequiredCitations: ['MJ: AI Agent Context Items', 'MJ: AI Agent Runs', 'MJ: Graph Concepts'],
            ExpectedAmbiguity: 'unambiguous',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'mj-canon-q-006',
            GraphID: SEEDED_MJ_CANON_GRAPH_ID,
            GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
            Domain: 'MemberJunction Core Metadata & Canon Schema',
            SeedEntityNames: ['MJ: Graph Concepts'],
            QuestionText:
                'In MemberJunction, what entities does "MJ: Graph Concepts" reference via foreign keys, including its approval stamp and authority tier relationships?',
            CanonicalAnswer:
                'MJ: Graph Concepts references MJ: Graphs (GraphID), MJ: Graph Concepts self-parent (ParentID), MJ: Graph Concept Types (ConceptTypeID), MJ: Graph Authority Tiers (AuthorityTierID), and MJ: Users (ApprovedByUserID), and stores ApprovalMode and ApprovedAt.',
            RequiredFacts: [
                { FactID: 'f-types-tiers', Label: 'References MJ: Graph Concept Types and MJ: Graph Authority Tiers', RequiredPhrases: ['MJ: Graph Concept Types', 'MJ: Graph Authority Tiers'] },
                { FactID: 'f-approved-by', Label: 'References MJ: Users via ApprovedByUserID', RequiredPhrases: ['MJ: Users', 'ApprovedByUserID'] },
                { FactID: 'f-approval-cols', Label: 'Mentions ApprovalMode and ApprovedAt', RequiredPhrases: ['ApprovalMode', 'ApprovedAt'] },
            ],
            RequiredCitations: ['MJ: Graph Concepts', 'MJ: Graph Concept Types', 'MJ: Graph Authority Tiers', 'MJ: Users'],
            ExpectedAmbiguity: 'unambiguous',
            SourceTag: 'wave0-seed',
        },
        // Long-standing core MJ entities that models may already know from training data (so Canon can lose or tie as well as win)
        {
            QuestionID: 'mj-canon-q-007',
            GraphID: SEEDED_MJ_CANON_GRAPH_ID,
            GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
            Domain: 'MemberJunction Core Metadata & Canon Schema',
            SeedEntityNames: ['MJ: Entities'],
            QuestionText:
                'In MemberJunction core metadata, how does the "MJ: Entities" table model table-per-type IS-A inheritance and what key metadata columns identify an entity\'s SQL table and view?',
            CanonicalAnswer:
                'MJ: Entities models IS-A inheritance via a self-referencing ParentID foreign key to MJ: Entities, and identifies each entity\'s physical schema/table/view via SchemaName, BaseTable, and BaseView.',
            RequiredFacts: [
                { FactID: 'f-parent-fk', Label: 'Self-referencing ParentID to MJ: Entities', RequiredPhrases: ['ParentID', 'MJ: Entities'] },
                { FactID: 'f-sql-meta', Label: 'Identifies SchemaName, BaseTable, and BaseView', RequiredPhrases: ['SchemaName', 'BaseTable', 'BaseView'] },
            ],
            RequiredCitations: ['MJ: Entities'],
            ExpectedAmbiguity: 'unambiguous',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'mj-canon-q-008',
            GraphID: SEEDED_MJ_CANON_GRAPH_ID,
            GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
            Domain: 'MemberJunction Core Metadata & Canon Schema',
            SeedEntityNames: ['MJ: Users'],
            QuestionText:
                'In MemberJunction, what core entities link directly to "MJ: Users" for role assignment and audit logging, and what column on "MJ: Users" stores whether a user is active?',
            CanonicalAnswer:
                'MJ: Users links to MJ: User Roles (for role assignment) and MJ: Audit Logs (for auditing), and uses IsActive (along with Type, Name, and Email) to represent active status.',
            RequiredFacts: [
                { FactID: 'f-user-roles', Label: 'Mentions MJ: User Roles', RequiredPhrases: ['MJ: User Roles'] },
                { FactID: 'f-audit-logs', Label: 'Mentions MJ: Audit Logs', RequiredPhrases: ['MJ: Audit Logs'] },
                { FactID: 'f-is-active', Label: 'Mentions IsActive column', RequiredPhrases: ['IsActive'] },
            ],
            RequiredCitations: ['MJ: Users', 'MJ: User Roles', 'MJ: Audit Logs'],
            ExpectedAmbiguity: 'unambiguous',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'mj-canon-q-009',
            GraphID: SEEDED_MJ_CANON_GRAPH_ID,
            GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
            Domain: 'MemberJunction Core Metadata & Canon Schema',
            SeedEntityNames: ['MJ: Actions'],
            QuestionText:
                'In MemberJunction, which entities connect to "MJ: Actions" for categorization, parameters, execution logging, and approval tracking?',
            CanonicalAnswer:
                'MJ: Actions references MJ: Action Categories (CategoryID) and MJ: Users (CodeApprovedByUserID), and is referenced by MJ: Action Params, MJ: Action Result Codes, and MJ: Action Execution Logs.',
            RequiredFacts: [
                { FactID: 'f-action-cat', Label: 'Mentions MJ: Action Categories', RequiredPhrases: ['MJ: Action Categories'] },
                { FactID: 'f-action-params', Label: 'Mentions MJ: Action Params', RequiredPhrases: ['MJ: Action Params'] },
                { FactID: 'f-action-logs', Label: 'Mentions MJ: Action Execution Logs', RequiredPhrases: ['MJ: Action Execution Logs'] },
            ],
            RequiredCitations: ['MJ: Actions', 'MJ: Action Categories', 'MJ: Action Params', 'MJ: Action Execution Logs'],
            ExpectedAmbiguity: 'unambiguous',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'mj-canon-q-010',
            GraphID: SEEDED_MJ_CANON_GRAPH_ID,
            GraphName: SEEDED_MJ_CANON_GRAPH_NAME,
            Domain: 'MemberJunction Core Metadata & Canon Schema',
            SeedEntityNames: ['MJ: Entity Permissions'],
            QuestionText:
                'In MemberJunction RBAC, which two parent entities does "MJ: Entity Permissions" connect, and what four boolean flags control CRUD access?',
            CanonicalAnswer:
                'MJ: Entity Permissions connects MJ: Entities (EntityID) and MJ: Roles (RoleID), with boolean flags CanCreate, CanRead, CanUpdate, and CanDelete (plus optional RLS filter IDs).',
            RequiredFacts: [
                { FactID: 'f-ep-parents', Label: 'Connects MJ: Entities and MJ: Roles', RequiredPhrases: ['MJ: Entities', 'MJ: Roles'] },
                { FactID: 'f-ep-crud', Label: 'Names CanCreate, CanRead, CanUpdate, CanDelete', RequiredPhrases: ['CanCreate', 'CanRead', 'CanUpdate', 'CanDelete'] },
            ],
            RequiredCitations: ['MJ: Entity Permissions', 'MJ: Entities', 'MJ: Roles'],
            ExpectedAmbiguity: 'unambiguous',
            SourceTag: 'wave0-seed',
        },
    ],
};

/**
 * `Library Knowledge` starts empty (0 indexed documents/concepts) on a freshly seeded Wave 0
 * database, so no Wave 0 answer-eval baseline can be scored for it yet. Recorded explicitly as
 * `no-content-no-baseline` in the live snapshot until Wave 1+ populates it.
 */
export const LIBRARY_KNOWLEDGE_LIVE_EVAL_SET: SeededGraphAnswerEvalSet = {
    SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
    GraphID: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID,
    GraphName: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_NAME,
    Domain: 'MJ Docs Library Knowledge',
    Version: '1.1.0',
    Description:
        'Unpopulated at Wave 0 (0 indexed MJ Docs documents/concepts); recorded as "no content, no baseline" until Wave 1+ populates Library Knowledge.',
    Questions: [],
};

export const SEEDED_GRAPHS_LIVE_EVAL_CORPUS: SeededGraphsAnswerEvalCorpus = {
    SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
    CorpusName: 'Canon-Wave0-SeededGraphs-LiveEval',
    Version: '1.1.0',
    Provenance: {
        DraftedByModel: 'claude-opus-4-6 (evaluated live by distinct answering and cross-family judge models)',
        SponsorSpotCheckStatus: 'Pending',
        CorpusKind: 'live-model-evaluation',
        Notes:
            '10 questions over seeded MJ Canon (6 Canon-schema + 4 long-standing MJ core metadata entities so Canon can lose or tie as well as win) ' +
            'executed via direct LLM calls with Get Graph Context prepended (agent loop arrives in Slice 4.3) and judged by a cross-vendor model in both orders (D34). ' +
            'Library Knowledge has 0 indexed documents at Wave 0 and is reported explicitly as no-content-no-baseline.',
    },
    Graphs: [MJ_CANON_LIVE_EVAL_SET],
};
