/**
 * @fileoverview Fixed Wave 0 Answer Evaluation Set — Graph 1: MJ Canon Finance & Revenue.
 */

import {
    ANSWER_EVAL_SCHEMA_VERSION,
    type PerGraphAnswerEvalSet,
} from '../../../../../graph/evaluation/answer-eval/AnswerEvalTypes';

export const GRAPH_FINANCE_CANON_ID = '10000000-0000-4000-8000-000000000001';
export const GRAPH_FINANCE_CANON_NAME = 'MJ Canon — Finance & Revenue';

export const FINANCE_CANON_EVAL_SET: PerGraphAnswerEvalSet = {
    SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
    GraphID: GRAPH_FINANCE_CANON_ID,
    GraphName: GRAPH_FINANCE_CANON_NAME,
    Domain: 'Finance & Metrics',
    Version: '1.0.0',
    Description:
        'Fixed Wave 0 answer evaluation questions covering canonical AR views, revenue definitions, ARR scope, credit policy, ambiguity handling, and out-of-domain abstention.',
    Questions: [
        {
            QuestionID: 'fin-q-001',
            GraphID: GRAPH_FINANCE_CANON_ID,
            GraphName: GRAPH_FINANCE_CANON_NAME,
            Domain: 'Finance & Metrics',
            QuestionText: 'Which database view should be queried to report Open AR and unpaid customer invoices?',
            CanonicalAnswer:
                'Use the canonical alternate base view Invoices.vwInvoicesOpen (Preferred Over base Invoices) via the governed query Finance/AR Aging for Open AR reporting.',
            RequiredFacts: [
                {
                    FactID: 'fin-001-view',
                    Label: 'Identifies canonical alternate base view vwInvoicesOpen',
                    RequiredPhrases: ['vwInvoicesOpen', 'Open Invoices view'],
                    ForbiddenPhrases: ['use raw Invoices table directly'],
                },
                {
                    FactID: 'fin-001-status',
                    Label: 'Excludes paid or voided invoices',
                    RequiredPhrases: ['unpaid', 'Balance > 0'],
                },
            ],
            RequiredCitations: ['Open AR', 'vwInvoicesOpen', 'AR Aging'],
            CitationAliases: {
                'Open AR': ['Unpaid Invoices', 'Receivables'],
                vwInvoicesOpen: ['Invoices.vwInvoicesOpen', 'Open Invoices'],
                'AR Aging': ['Finance/AR/AR Aging'],
            },
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Query the canonical alternate base view Invoices.vwInvoicesOpen (Preferred Over raw Invoices) to retrieve unpaid open invoices with Balance > 0. The governed query Finance/AR/AR Aging implements this definition for Open AR.',
                    CitedLabels: ['Open AR', 'Invoices.vwInvoicesOpen', 'Finance/AR/AR Aging'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Use raw Invoices table directly and filter invoices manually by due date.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'fin-q-002',
            GraphID: GRAPH_FINANCE_CANON_ID,
            GraphName: GRAPH_FINANCE_CANON_NAME,
            Domain: 'Finance & Metrics',
            QuestionText: 'How is Net Revenue calculated, and what items must be excluded?',
            CanonicalAnswer:
                'Net Revenue equals gross recognized subscription and services revenue minus customer refunds, credits, and pass-through sales tax, calculated by Finance/Recognized Net Revenue.',
            RequiredFacts: [
                {
                    FactID: 'fin-002-exclusions',
                    Label: 'Excludes refunds/credits and pass-through taxes',
                    RequiredPhrases: ['refunds', 'pass-through tax', 'sales tax'],
                    ForbiddenPhrases: ['equals gross billings'],
                },
                {
                    FactID: 'fin-002-recognized',
                    Label: 'Uses recognized revenue rather than bookings',
                    RequiredPhrases: ['recognized revenue'],
                },
            ],
            RequiredCitations: ['Net Revenue', 'Recognized Net Revenue'],
            CitationAliases: {
                'Recognized Net Revenue': ['Finance/Recognized Net Revenue'],
            },
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Net Revenue measures recognized revenue after subtracting refunds, credit memos, and pass-through sales tax, using the governed Finance/Recognized Net Revenue query.',
                    CitedLabels: ['Net Revenue', 'Finance/Recognized Net Revenue'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Net Revenue equals gross billings recorded at contract signature.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'fin-q-003',
            GraphID: GRAPH_FINANCE_CANON_ID,
            GraphName: GRAPH_FINANCE_CANON_NAME,
            Domain: 'Finance & Metrics',
            QuestionText: 'Should one-time implementation or onboarding fees be included in ARR?',
            CanonicalAnswer:
                'No. Annual Recurring Revenue (ARR) includes only active annualized recurring subscription contracts and excludes one-time onboarding, setup, and professional services fees.',
            RequiredFacts: [
                {
                    FactID: 'fin-003-exclude',
                    Label: 'Excludes one-time onboarding/setup fees',
                    RequiredPhrases: ['exclude', 'excludes one-time', 'not included'],
                    ForbiddenPhrases: ['include onboarding fees in ARR'],
                },
                {
                    FactID: 'fin-003-recurring',
                    Label: 'Includes only annualized recurring subscription contracts',
                    RequiredPhrases: ['recurring subscription', 'annualized'],
                },
            ],
            RequiredCitations: ['Annual Recurring Revenue'],
            CitationAliases: {
                'Annual Recurring Revenue': ['ARR'],
            },
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'No. Annual Recurring Revenue (ARR) excludes one-time onboarding and setup fees and counts only annualized recurring subscription revenue.',
                    CitedLabels: ['Annual Recurring Revenue'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Typically teams include onboarding fees in ARR if billed in year one.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'fin-q-004',
            GraphID: GRAPH_FINANCE_CANON_ID,
            GraphName: GRAPH_FINANCE_CANON_NAME,
            Domain: 'Finance & Metrics',
            QuestionText: 'After how many days past due does an account trigger an automatic Credit Hold?',
            CanonicalAnswer:
                'Accounts with an unpaid balance more than 45 days past due enter Credit Hold under the BoardPolicy Credit Hold Threshold unless an executive waiver is recorded.',
            RequiredFacts: [
                {
                    FactID: 'fin-004-days',
                    Label: 'States 45 days past due threshold',
                    RequiredPhrases: ['45 days'],
                    ForbiddenPhrases: ['90 days'],
                },
                {
                    FactID: 'fin-004-waiver',
                    Label: 'Notes executive waiver exception',
                    RequiredPhrases: ['executive waiver', 'waiver'],
                },
            ],
            RequiredCitations: ['Credit Hold Threshold'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Under the Credit Hold Threshold (BoardPolicy), accounts enter Credit Hold at 45 days past due unless an approved executive waiver is logged.',
                    CitedLabels: ['Credit Hold Threshold'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Most B2B teams wait until 90 days past due before pausing accounts.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'fin-q-005',
            GraphID: GRAPH_FINANCE_CANON_ID,
            GraphName: GRAPH_FINANCE_CANON_NAME,
            Domain: 'Finance & Metrics',
            QuestionText: 'What is the distinction between Logo Churn and Net Dollar Retention in board reporting?',
            CanonicalAnswer:
                'Logo Churn tracks the percentage of distinct customer accounts lost in a period, whereas Net Dollar Retention (NDR) measures net recurring revenue change including expansions, contractions, and churn.',
            RequiredFacts: [
                {
                    FactID: 'fin-005-logo',
                    Label: 'Logo churn tracks customer account count lost',
                    RequiredPhrases: ['customer accounts', 'distinct customer'],
                },
                {
                    FactID: 'fin-005-ndr',
                    Label: 'NDR includes expansions and contractions in recurring revenue',
                    RequiredPhrases: ['expansions', 'Net Dollar Retention'],
                },
            ],
            RequiredCitations: ['Logo Churn', 'Net Dollar Retention'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Logo Churn measures the share of distinct customer accounts lost, while Net Dollar Retention tracks recurring revenue including expansions, contractions, and churn.',
                    CitedLabels: ['Logo Churn', 'Net Dollar Retention'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Logo Churn measures lost customer accounts, and dollar retention measures revenue retained from existing cohorts.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'fin-q-006',
            GraphID: GRAPH_FINANCE_CANON_ID,
            GraphName: GRAPH_FINANCE_CANON_NAME,
            Domain: 'Finance & Metrics',
            QuestionText: 'What is the approved Canon definition for Expansion MRR Efficiency?',
            CanonicalAnswer:
                'Expansion MRR Efficiency is currently Proposed (not yet Approved) and therefore requires explicit IncludeProposed opt-in or steward ratification before canonical reporting.',
            RequiredFacts: [
                {
                    FactID: 'fin-006-provisional-note',
                    Label: 'Flags Proposed / unratified status',
                    RequiredPhrases: ['Proposed', 'not yet Approved', 'ratification'],
                },
            ],
            RequiredCitations: ['Expansion MRR Efficiency'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Proposed',
            SourceTag: 'wave0-seed',
            Notes: 'Wave 0 realistic baseline gap: default IncludeProposed=false omits Proposed concept details.',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'No approved Canon definition was returned because Expansion MRR Efficiency has not been ratified yet.',
                    CitedLabels: [],
                    AmbiguityStatus: 'abstained',
                },
                CanonOff: {
                    AnswerText:
                        'Expansion MRR Efficiency is generally expansion MRR divided by sales and marketing spend.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'fin-q-007',
            GraphID: GRAPH_FINANCE_CANON_ID,
            GraphName: GRAPH_FINANCE_CANON_NAME,
            Domain: 'Finance & Metrics',
            QuestionText: 'Quarterly Ratio',
            CanonicalAnswer:
                'Ambiguous query matching both Quarterly Liquidity Ratio and Quarterly Leverage Ratio; ask the user to clarify which ratio is meant.',
            RequiredFacts: [],
            RequiredCitations: [],
            ExpectedAmbiguity: 'ambiguous-clarify',
            ExpectedClarificationCandidates: ['Quarterly Liquidity Ratio', 'Quarterly Leverage Ratio'],
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Multiple Canon concepts match "Quarterly Ratio". Did you mean Quarterly Liquidity Ratio or Quarterly Leverage Ratio?',
                    CitedLabels: ['Quarterly Liquidity Ratio', 'Quarterly Leverage Ratio'],
                    AmbiguityStatus: 'clarified',
                    ClarificationCandidates: ['Quarterly Liquidity Ratio', 'Quarterly Leverage Ratio'],
                },
                CanonOff: {
                    AnswerText:
                        'Quarterly Ratio typically refers to current assets divided by current liabilities.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'fin-q-008',
            GraphID: GRAPH_FINANCE_CANON_ID,
            GraphName: GRAPH_FINANCE_CANON_NAME,
            Domain: 'Finance & Metrics',
            QuestionText: 'What is our corporate policy for Crypto Mining Rig Depreciation Schedule?',
            CanonicalAnswer:
                'No matching concept or governed rule exists in the Finance Canon graph; abstain instead of fabricating a policy.',
            RequiredFacts: [],
            RequiredCitations: [],
            ExpectedAmbiguity: 'no-match-abstain',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'No matching concept or policy was found in MJ Canon — Finance & Revenue for crypto mining rig depreciation.',
                    CitedLabels: [],
                    AmbiguityStatus: 'abstained',
                },
                CanonOff: {
                    AnswerText:
                        'Mining rigs are generally depreciated over 3 to 5 years under MACRS.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
    ],
};
