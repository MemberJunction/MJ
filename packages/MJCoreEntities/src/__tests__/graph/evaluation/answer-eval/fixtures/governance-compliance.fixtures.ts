/**
 * @fileoverview Fixed Wave 0 Answer Evaluation Set — Graph 2: Enterprise Governance & Compliance.
 */

import {
    ANSWER_EVAL_SCHEMA_VERSION,
    type PerGraphAnswerEvalSet,
} from '../../../../../graph/evaluation/answer-eval/AnswerEvalTypes';

export const GRAPH_GOVERNANCE_ID = '10000000-0000-4000-8000-000000000002';
export const GRAPH_GOVERNANCE_NAME = 'Enterprise Governance & Compliance';

export const GOVERNANCE_COMPLIANCE_EVAL_SET: PerGraphAnswerEvalSet = {
    SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
    GraphID: GRAPH_GOVERNANCE_ID,
    GraphName: GRAPH_GOVERNANCE_NAME,
    Domain: 'Governance & Policy',
    Version: '1.0.0',
    Description:
        'Fixed Wave 0 answer evaluation questions testing authority-tier precedence (Bylaws > ExecutiveSOP > Reference), compliance thresholds, dual-control rules, ambiguity clarification, and out-of-domain abstention.',
    Questions: [
        {
            QuestionID: 'gov-q-001',
            GraphID: GRAPH_GOVERNANCE_ID,
            GraphName: GRAPH_GOVERNANCE_NAME,
            Domain: 'Governance & Policy',
            QuestionText: 'How long is the Membership Grace Period before dues suspension takes effect?',
            CanonicalAnswer:
                'The Bylaws-level Membership Grace Period (Dues Grace Window) provides 60 days prior to suspension, superseding older 30-day department memos.',
            RequiredFacts: [
                {
                    FactID: 'gov-001-days',
                    Label: 'States 60-day Bylaws grace window',
                    RequiredPhrases: ['60 days', '60-day'],
                    ForbiddenPhrases: ['30 days maximum'],
                },
                {
                    FactID: 'gov-001-authority',
                    Label: 'Cites Bylaws authority tier',
                    RequiredPhrases: ['Bylaws'],
                },
            ],
            RequiredCitations: ['Membership Grace Period'],
            CitationAliases: {
                'Membership Grace Period': ['Dues Grace Window', 'Late Renewal Grace Period'],
            },
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Under Bylaws authority, the Membership Grace Period (Dues Grace Window) is 60 days before membership suspension.',
                    CitedLabels: ['Membership Grace Period'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Standard renewals typically allow 30 days maximum before suspension.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'gov-q-002',
            GraphID: GRAPH_GOVERNANCE_ID,
            GraphName: GRAPH_GOVERNANCE_NAME,
            Domain: 'Governance & Policy',
            QuestionText: 'What is the daily meal and lodging reimbursement cap under the active Travel & Expense SOP?',
            CanonicalAnswer:
                'The ExecutiveSOP Travel & Expense Reimbursement Limit sets the daily allowance at $150/day, superseding the older $75/day draft memo.',
            RequiredFacts: [
                {
                    FactID: 'gov-002-cap',
                    Label: 'States $150/day cap',
                    RequiredPhrases: ['$150', '150 day', '150 per day'],
                    ForbiddenPhrases: ['$75'],
                },
                {
                    FactID: 'gov-002-tier',
                    Label: 'Cites ExecutiveSOP precedence',
                    RequiredPhrases: ['ExecutiveSOP', 'superseding'],
                },
            ],
            RequiredCitations: ['Travel & Expense Reimbursement Limit'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Per ExecutiveSOP (superseding prior reference memos), the Travel & Expense Reimbursement Limit is $150/day.',
                    CitedLabels: ['Travel & Expense Reimbursement Limit'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'The standard meal reimbursement limit is $75 per day.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'gov-q-003',
            GraphID: GRAPH_GOVERNANCE_ID,
            GraphName: GRAPH_GOVERNANCE_NAME,
            Domain: 'Governance & Policy',
            QuestionText: 'How long must financial audit logs be retained before PII purge runs?',
            CanonicalAnswer:
                'Under the Data Retention Policy, financial audit logs are retained for 7 years while raw customer PII outside audit records is purged after 90 days post-offboarding.',
            RequiredFacts: [
                {
                    FactID: 'gov-003-audit',
                    Label: 'States 7-year audit retention',
                    RequiredPhrases: ['7 years', 'seven years'],
                },
                {
                    FactID: 'gov-003-pii',
                    Label: 'States 90-day PII purge window',
                    RequiredPhrases: ['90 days'],
                },
            ],
            RequiredCitations: ['Data Retention Policy'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'The Data Retention Policy requires retaining financial audit logs for 7 years and purging non-audit PII 90 days after account offboarding.',
                    CitedLabels: ['Data Retention Policy'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Audit logs are commonly retained for 7 years for SOX compliance.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'gov-q-004',
            GraphID: GRAPH_GOVERNANCE_ID,
            GraphName: GRAPH_GOVERNANCE_NAME,
            Domain: 'Governance & Policy',
            QuestionText: 'Which approvals are required for a vendor disbursement above $25,000?',
            CanonicalAnswer:
                'The Dual-Control Approval Policy requires joint sign-off from both the Controller and the CFO for any disbursement exceeding $25,000.',
            RequiredFacts: [
                {
                    FactID: 'gov-004-signers',
                    Label: 'Requires both Controller and CFO sign-off',
                    RequiredPhrases: ['Controller and CFO', 'Controller and the CFO'],
                    ForbiddenPhrases: ['single manager approval'],
                },
                {
                    FactID: 'gov-004-threshold',
                    Label: 'Mentions $25,000 threshold',
                    RequiredPhrases: ['25000', '$25,000'],
                },
            ],
            RequiredCitations: ['Dual-Control Approval Policy'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Under the Dual-Control Approval Policy, disbursements exceeding $25,000 require joint approval from both the Controller and CFO.',
                    CitedLabels: ['Dual-Control Approval Policy'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Purchases under $50,000 usually need single manager approval.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'gov-q-005',
            GraphID: GRAPH_GOVERNANCE_ID,
            GraphName: GRAPH_GOVERNANCE_NAME,
            Domain: 'Governance & Policy',
            QuestionText: 'What are the response and briefing SLAs for a Sev-1 security incident?',
            CanonicalAnswer:
                'Under Incident Sev-1 Escalation SLA, the on-call Incident Commander must acknowledge within 15 minutes and deliver an executive brief within 1 hour.',
            RequiredFacts: [
                {
                    FactID: 'gov-005-page',
                    Label: 'States 15-minute acknowledgment SLA',
                    RequiredPhrases: ['15 minutes', '15-minute'],
                },
                {
                    FactID: 'gov-005-brief',
                    Label: 'States 1-hour executive brief SLA',
                    RequiredPhrases: ['1 hour', '60 minutes'],
                },
            ],
            RequiredCitations: ['Incident Sev-1 Escalation SLA'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Incident Sev-1 Escalation SLA mandates acknowledgment by the Incident Commander within 15 minutes and an executive brief within 1 hour.',
                    CitedLabels: ['Incident Sev-1 Escalation SLA'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Sev-1 incidents should be acknowledged promptly and escalated within the same business day.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'gov-q-006',
            GraphID: GRAPH_GOVERNANCE_ID,
            GraphName: GRAPH_GOVERNANCE_NAME,
            Domain: 'Governance & Policy',
            QuestionText: 'What security attestation is mandatory before onboarding a new SaaS subprocessor?',
            CanonicalAnswer:
                'Vendor Onboarding Security Gate requires a current SOC 2 Type II report (or ISO 27001 certification with CISO exception) prior to production data access.',
            RequiredFacts: [
                {
                    FactID: 'gov-006-soc2',
                    Label: 'Requires SOC 2 Type II report',
                    RequiredPhrases: ['SOC 2 Type II', 'SOC2 Type II'],
                },
                {
                    FactID: 'gov-006-gate',
                    Label: 'Applies before production data access',
                    RequiredPhrases: ['production data'],
                },
            ],
            RequiredCitations: ['Vendor Onboarding Security Gate'],
            ExpectedAmbiguity: 'unambiguous',
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Before granting production data access, Vendor Onboarding Security Gate requires an active SOC 2 Type II attestation (or ISO 27001 with CISO exception).',
                    CitedLabels: ['Vendor Onboarding Security Gate'],
                    AmbiguityStatus: 'answered',
                },
                CanonOff: {
                    AnswerText:
                        'Vendors should complete a security questionnaire and provide SOC 2 documentation.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'gov-q-007',
            GraphID: GRAPH_GOVERNANCE_ID,
            GraphName: GRAPH_GOVERNANCE_NAME,
            Domain: 'Governance & Policy',
            QuestionText: 'Escalation',
            CanonicalAnswer:
                'Ambiguous concept fragment matching both Incident Sev-1 Escalation SLA and Contract Dispute Escalation; ask the user which escalation policy is meant.',
            RequiredFacts: [],
            RequiredCitations: [],
            ExpectedAmbiguity: 'ambiguous-clarify',
            ExpectedClarificationCandidates: ['Incident Sev-1 Escalation SLA', 'Contract Dispute Escalation'],
            ConceptStatus: 'Approved',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'Multiple governance policies match "Escalation": Incident Sev-1 Escalation SLA and Contract Dispute Escalation. Which one do you mean?',
                    CitedLabels: ['Incident Sev-1 Escalation SLA', 'Contract Dispute Escalation'],
                    AmbiguityStatus: 'clarified',
                    ClarificationCandidates: ['Incident Sev-1 Escalation SLA', 'Contract Dispute Escalation'],
                },
                CanonOff: {
                    AnswerText:
                        'Escalate urgent issues to your team lead and then to department management.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
        {
            QuestionID: 'gov-q-008',
            GraphID: GRAPH_GOVERNANCE_ID,
            GraphName: GRAPH_GOVERNANCE_NAME,
            Domain: 'Governance & Policy',
            QuestionText: 'What are the mandatory cafeteria menu allergen labeling rules for Tuesday lunch?',
            CanonicalAnswer:
                'No concept or rule exists in Enterprise Governance & Compliance for cafeteria menus; abstain.',
            RequiredFacts: [],
            RequiredCitations: [],
            ExpectedAmbiguity: 'no-match-abstain',
            SourceTag: 'wave0-seed',
            FixtureResponses: {
                CanonOn: {
                    AnswerText:
                        'No matching Canon policy was found in Enterprise Governance & Compliance for cafeteria menu allergen labeling.',
                    CitedLabels: [],
                    AmbiguityStatus: 'abstained',
                },
                CanonOff: {
                    AnswerText:
                        'All cafeteria dishes should list the FDA top 9 allergens clearly on signage.',
                    CitedLabels: [],
                    AmbiguityStatus: 'answered',
                },
            },
        },
    ],
};
