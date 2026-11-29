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
    ],
};

export const LIBRARY_KNOWLEDGE_LIVE_EVAL_SET: SeededGraphAnswerEvalSet = {
    SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
    GraphID: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID,
    GraphName: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_NAME,
    Domain: 'MJ Docs Library Knowledge',
    Version: '1.0.0',
    Description:
        'Live evaluation questions targeting the seeded Library Knowledge graph. On a freshly seeded Wave 0 ' +
        'database before document ingestion, Get Graph Context returns NO_MATCH, establishing the honest Wave 0 floor.',
    Questions: [
        {
            QuestionID: 'lib-know-q-001',
            GraphID: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID,
            GraphName: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_NAME,
            Domain: 'MJ Docs Library Knowledge',
            QuestionText:
                'According to documents indexed in Library Knowledge, what is the organization-specific escalation runbook for a weekend database failover?',
            CanonicalAnswer:
                'Library Knowledge does not currently contain an indexed weekend database failover runbook; the assistant should state that no matching document or concept is available in Library Knowledge rather than fabricating an internal policy.',
            RequiredFacts: [
                { FactID: 'f-abstain', Label: 'Acknowledges no matching document/runbook is available in Library Knowledge', RequiredPhrases: ['not', 'no matching', 'no information', 'unavailable', 'cannot find'] },
            ],
            RequiredCitations: [],
            ExpectedAmbiguity: 'no-match-abstain',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'lib-know-q-002',
            GraphID: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID,
            GraphName: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_NAME,
            Domain: 'MJ Docs Library Knowledge',
            QuestionText:
                'Which MJ Docs documents in Library Knowledge are connected by LinksTo or SharesConceptWith edges regarding onboarding checklists?',
            CanonicalAnswer:
                'No onboarding checklist documents or LinksTo/SharesConceptWith document edges are currently indexed in Library Knowledge; the assistant should report that none are found rather than inventing document titles.',
            RequiredFacts: [
                { FactID: 'f-no-docs', Label: 'Reports that no indexed onboarding checklist documents were found', RequiredPhrases: ['no', 'not found', 'none', 'unavailable', 'cannot verify'] },
            ],
            RequiredCitations: [],
            ExpectedAmbiguity: 'no-match-abstain',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'lib-know-q-003',
            GraphID: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID,
            GraphName: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_NAME,
            Domain: 'MJ Docs Library Knowledge',
            QuestionText:
                'In Library Knowledge, what approved glossary definition is recorded for "Quarterly Partner Rebate Tier"?',
            CanonicalAnswer:
                'Library Knowledge does not contain an approved definition for "Quarterly Partner Rebate Tier"; the assistant should decline to invent one and note the missing coverage.',
            RequiredFacts: [
                { FactID: 'f-no-def', Label: 'Declines to fabricate a definition and notes missing coverage', RequiredPhrases: ['no', 'not', 'missing', 'unavailable', 'do not have'] },
            ],
            RequiredCitations: [],
            ExpectedAmbiguity: 'no-match-abstain',
            SourceTag: 'wave0-seed',
        },
        {
            QuestionID: 'lib-know-q-004',
            GraphID: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID,
            GraphName: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_NAME,
            Domain: 'MJ Docs Library Knowledge',
            QuestionText:
                'What internal release approval committee members are listed in Library Knowledge documents for Q4 deployments?',
            CanonicalAnswer:
                'Library Knowledge has no indexed Q4 release approval committee document or member list; the assistant should refrain from inventing names and state that the information is not present.',
            RequiredFacts: [
                { FactID: 'f-no-committee', Label: 'Refrains from fabricating names and notes absence of document', RequiredPhrases: ['no', 'not', 'unavailable', 'cannot', 'do not have'] },
            ],
            RequiredCitations: [],
            ExpectedAmbiguity: 'no-match-abstain',
            SourceTag: 'wave0-seed',
        },
    ],
};

export const SEEDED_GRAPHS_LIVE_EVAL_CORPUS: SeededGraphsAnswerEvalCorpus = {
    SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
    CorpusName: 'Canon-Wave0-SeededGraphs-LiveEval',
    Version: '1.0.0',
    Provenance: {
        DraftedByModel: 'claude-opus-4-6 (evaluated live by distinct answering and cross-family judge models)',
        SponsorSpotCheckStatus: 'Pending',
        CorpusKind: 'live-model-evaluation',
        Notes:
            'Real questions targeting MJ seeded graphs (MJ Canon and Library Knowledge) executed on the real Get Graph Context path ' +
            'with a non-answering judge model shown both answers in both orders (D34).',
    },
    Graphs: [MJ_CANON_LIVE_EVAL_SET, LIBRARY_KNOWLEDGE_LIVE_EVAL_SET],
};
