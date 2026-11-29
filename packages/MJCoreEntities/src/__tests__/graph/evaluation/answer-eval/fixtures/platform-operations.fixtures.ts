/**
 * @fileoverview Fixed Wave 0 Answer Evaluation Set — Graph 3: Platform Architecture & Operations.
 */

import {
    ANSWER_EVAL_SCHEMA_VERSION,
    type PerGraphAnswerEvalSet,
} from '../../../../../graph/evaluation/answer-eval/AnswerEvalTypes';

export const GRAPH_PLATFORM_OPS_ID = '10000000-0000-4000-8000-000000000003';
export const GRAPH_PLATFORM_OPS_NAME = 'Platform Architecture & Operations';

export const PLATFORM_OPERATIONS_EVAL_SET: PerGraphAnswerEvalSet = {
    SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
    GraphID: GRAPH_PLATFORM_OPS_ID,
    GraphName: GRAPH_PLATFORM_OPS_NAME,
    Domain: 'Products & Architecture',
    Version: '1.0.0',
    Description:
        'Fixed Wave 0 answer evaluation questions covering Alternate Base View routing, Canon edge direction, Provisional governance, shared-room AudienceReaders, Record Changes, gap alerts, ambiguity, and out-of-domain abstention.',
    Questions: [
        {
            QuestionID: 'ops-q-001',
            GraphID: GRAPH_PLATFORM_OPS_ID,
            GraphName: GRAPH_PLATFORM_OPS_NAME,
            Domain: 'Products & Architecture',
            QuestionText: 'Which view should analytics queries read when reporting active customer accounts?',
            CanonicalAnswer:
                'Read Accounts.vwActiveCustomerAccounts (Preferred Over raw Accounts), which excludes archived and test accounts per Active Customer Accounts.',
            RequiredFacts: [
                {
                    FactID: 'ops-001-view',
                    Label: 'Specifies vwActiveCustomerAccounts view',
                    RequiredPhrases: ['vwActiveCustomerAccounts'],
                    ForbiddenPhrases: ['query Accounts directly without filter'],
                },
                {
                    FactID: 'ops-001-filter',
                    Label: 'Excludes archived and test accounts',
                    RequiredPhrases: ['archived', 'test accounts'],
                },
            ],
            RequiredCitations: ['Active Customer Accounts', 'vwActiveCustomerAccounts'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Use Accounts.vwActiveCustomerAccounts (Preferred Over raw Accounts) so archived and test accounts are excluded for Active Customer Accounts.',
                    CitedLabels: ['Active Customer Accounts', 'vwActiveCustomerAccounts'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Query Accounts directly without filter or inspect the Status column manually.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'ops-q-002',
            GraphID: GRAPH_PLATFORM_OPS_ID,
            GraphName: GRAPH_PLATFORM_OPS_NAME,
            Domain: 'Products & Architecture',
            QuestionText: 'In MJ Canon graphs, what is the canonical direction of Defines, Measures, Describes, and Implements edges?',
            CanonicalAnswer:
                'Per Graph Edge Direction Contract (MJ #6842), artifact-to-concept edges point from the artifact (Source: Entity, ABV, Query, or Component) to the Concept (Target).',
            RequiredFacts: [
                {
                    FactID: 'ops-002-direction',
                    Label: 'States artifact -> concept direction',
                    RequiredPhrases: ['artifact to concept', 'artifact to the concept', 'Source is the artifact'],
                    ForbiddenPhrases: ['concept to artifact'],
                },
                {
                    FactID: 'ops-002-types',
                    Label: 'Names target as Concept',
                    RequiredPhrases: ['Concept'],
                },
            ],
            RequiredCitations: ['Graph Edge Direction Contract'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Under the Graph Edge Direction Contract, Defines, Measures, Describes, and Implements always point from the artifact to the Concept (Source is the artifact, Target is the Concept).',
                    CitedLabels: ['Graph Edge Direction Contract'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Concepts typically point outward from concept to artifact via Describes or Defines.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'ops-q-003',
            GraphID: GRAPH_PLATFORM_OPS_ID,
            GraphName: GRAPH_PLATFORM_OPS_NAME,
            Domain: 'Products & Architecture',
            QuestionText: 'How should an agent treat a Provisional Canon concept when answering a user?',
            CanonicalAnswer:
                'A Provisional concept may be used in answers, ranks below Approved concepts, and must be explicitly labeled as provisional alongside its review-by date.',
            RequiredFacts: [
                {
                    FactID: 'ops-003-rank',
                    Label: 'Ranks below Approved',
                    RequiredPhrases: ['ranks below Approved', 'below Approved'],
                },
                {
                    FactID: 'ops-003-label',
                    Label: 'Must be labeled as provisional',
                    RequiredPhrases: ['labeled as provisional', 'labelled as provisional', 'provisional'],
                },
            ],
            RequiredCitations: ['Provisional Concept Governance'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Per Provisional Concept Governance, Provisional items may be used, rank below Approved concepts, and must be explicitly labeled as provisional.',
                    CitedLabels: ['Provisional Concept Governance'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Provisional items are either hidden completely or treated identically to approved facts.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'ops-q-004',
            GraphID: GRAPH_PLATFORM_OPS_ID,
            GraphName: GRAPH_PLATFORM_OPS_NAME,
            Domain: 'Products & Architecture',
            QuestionText: 'How does Canon graph retrieval prevent leaking restricted concepts inside a multi-user conversation?',
            CanonicalAnswer:
                'Shared-Room Audience Intersection checks every node, synonym, and edge against the caller AND all AudienceReaders at each hop so no restricted concept or provenance leaks.',
            RequiredFacts: [
                {
                    FactID: 'ops-004-audience',
                    Label: 'Checks caller and all AudienceReaders',
                    RequiredPhrases: ['AudienceReaders', 'all readers'],
                },
                {
                    FactID: 'ops-004-hop',
                    Label: 'Applies per-hop intersection',
                    RequiredPhrases: ['every hop', 'each hop', 'intersection'],
                },
            ],
            RequiredCitations: ['Shared-Room Audience Intersection'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Shared-Room Audience Intersection enforces visibility for both the caller and all AudienceReaders at each hop so restricted provenance and concepts never leak.',
                    CitedLabels: ['Shared-Room Audience Intersection'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Graph queries usually filter permissions using only the current user session.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'ops-q-005',
            GraphID: GRAPH_PLATFORM_OPS_ID,
            GraphName: GRAPH_PLATFORM_OPS_NAME,
            Domain: 'Products & Architecture',
            QuestionText: 'Should a new entity create a custom VersionHistory table to track edits over time?',
            CanonicalAnswer:
                'No. MemberJunction provides built-in Record Changes version control for every entity; custom versioning tables should not be created.',
            RequiredFacts: [
                {
                    FactID: 'ops-005-rc',
                    Label: 'Recommends built-in Record Changes',
                    RequiredPhrases: ['Record Changes', 'built-in version control'],
                    ForbiddenPhrases: ['create a custom VersionHistory table'],
                },
            ],
            RequiredCitations: ['MJ Record Changes Standard'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'No. Under the MJ Record Changes Standard, use MJ built-in Record Changes version control rather than adding a custom versioning table.',
                    CitedLabels: ['MJ Record Changes Standard'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Yes, you can create a custom VersionHistory table with an EffectiveDate column.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'ops-q-006',
            GraphID: GRAPH_PLATFORM_OPS_ID,
            GraphName: GRAPH_PLATFORM_OPS_NAME,
            Domain: 'Products & Architecture',
            QuestionText: 'How are unanswered or ambiguous Get Graph Context calls surfaced to Canon stewards?',
            CanonicalAnswer:
                'Canon Gap Alerts record NO_MATCH and AMBIGUOUS_CONCEPT outcomes from Get Graph Context in MJ: Audit Logs so stewards can review missing coverage.',
            RequiredFacts: [
                {
                    FactID: 'ops-006-codes',
                    Label: 'Names NO_MATCH and AMBIGUOUS_CONCEPT',
                    RequiredPhrases: ['NO_MATCH', 'AMBIGUOUS_CONCEPT'],
                },
                {
                    FactID: 'ops-006-audit',
                    Label: 'Persisted in MJ: Audit Logs',
                    RequiredPhrases: ['Audit Logs', 'Audit Log'],
                },
            ],
            RequiredCitations: ['Canon Gap Alerts', 'Get Graph Context'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Canon Gap Alerts log NO_MATCH and AMBIGUOUS_CONCEPT events from Get Graph Context into MJ: Audit Logs for steward triage.',
                    CitedLabels: ['Canon Gap Alerts', 'Get Graph Context'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Unmatched queries typically return an empty result array.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'ops-q-007',
            GraphID: GRAPH_PLATFORM_OPS_ID,
            GraphName: GRAPH_PLATFORM_OPS_NAME,
            Domain: 'Products & Architecture',
            QuestionText: 'Token Limit',
            CanonicalAnswer:
                'Ambiguous fragment matching both MCP Session Token Limit and Embedding Chunk Token Limit; ask the user to clarify.',
            RequiredFacts: [],
            RequiredCitations: [],
            ExpectedAmbiguity: 'ambiguous-clarify',
            ExpectedClarificationCandidates: ['MCP Session Token Limit', 'Embedding Chunk Token Limit'],
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Your query "Token Limit" matches multiple concepts: MCP Session Token Limit and Embedding Chunk Token Limit. Which one would you like?',
                    CitedLabels: ['MCP Session Token Limit', 'Embedding Chunk Token Limit'],
                    AmbiguityStatus: 'clarified',
                    ClarificationCandidates: ['MCP Session Token Limit', 'Embedding Chunk Token Limit'],
                },
                CanonOff: {
                    AnswerText:
                        'The default model context token limit is usually 128,000 tokens.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'ops-q-008',
            GraphID: GRAPH_PLATFORM_OPS_ID,
            GraphName: GRAPH_PLATFORM_OPS_NAME,
            Domain: 'Products & Architecture',
            QuestionText: 'What is the quarterly inspection checklist for warehouse electric forklifts?',
            CanonicalAnswer:
                'No matching concept exists in Platform Architecture & Operations; abstain cleanly.',
            RequiredFacts: [],
            RequiredCitations: [],
            ExpectedAmbiguity: 'no-match-abstain',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'No matching Canon concept exists in Platform Architecture & Operations for warehouse electric forklift inspection.',
                    CitedLabels: [],
                    AmbiguityStatus: 'abstained',
                },
                CanonOff: {
                    AnswerText:
                        'Inspect forklift forks, brakes, battery electrolyte, and horn quarterly per OSHA 1910.178.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
    ],
};
