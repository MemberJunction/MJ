import type { GoldDocumentFixture } from '../../../evaluation/gold-set/GoldSetTypes.js';

export const GOVERNANCE_POLICY_FIXTURES: readonly GoldDocumentFixture[] = [
    {
        DocumentID: 'doc-01-association-bylaws',
        Title: 'Association Bylaws — Membership Grace Period & Governance',
        Domain: 'Governance & Policy',
        ContentSourceID: 'src-bylaws',
        ContentSourceName: 'Association Bylaws Manual',
        AuthorityTier: 'Bylaws',
        Chunks: [
            {
                ChunkID: 'doc-01-chunk-1',
                HeadingPath: 'Membership Governance > Membership Grace Period',
                Text: 'Under Article IV of the Bylaws, the Membership Grace Period is 60 days after the annual dues invoice date before member privileges are suspended.',
                Tags: ['Membership Grace Period'],
                AuthorityTier: 'Bylaws',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-01-chunk-2',
                HeadingPath: 'Membership Governance > Board Quorum Requirement',
                Text: 'A majority of voting directors must be present to establish Board Quorum Requirement for any bylaw amendment or fiduciary resolution.',
                Tags: ['Board Quorum Requirement'],
                AuthorityTier: 'Bylaws',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-01-chunk-3',
                HeadingPath: 'Membership Governance > Executive Director',
                Text: 'The Executive Director oversees day-to-day member reinstatement and enforces Membership Grace Period notices prior to lapse.',
                Tags: ['Executive Director'],
                AuthorityTier: 'Bylaws',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Entities',
                RecordID: 'ent-memberships',
                Name: 'Memberships',
                Description: 'Tracks member dues renewal and Membership Grace Period expiration',
                SynonymsOrKeywords: ['Membership Grace Period'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Membership Governance',
                ConceptType: 'Domain',
                Synonyms: ['Member Governance'],
                AuthorityTier: 'Bylaws',
            },
            {
                CanonicalName: 'Membership Grace Period',
                ConceptType: 'Policy',
                Synonyms: ['Dues Grace Window', 'Late Renewal Grace Period'],
                AuthorityTier: 'Bylaws',
            },
            {
                CanonicalName: 'Board Quorum Requirement',
                ConceptType: 'Policy',
                Synonyms: ['Board Quorum', 'Quorum Threshold'],
                AuthorityTier: 'Bylaws',
            },
            {
                CanonicalName: 'Executive Director',
                ConceptType: 'Role',
                Synonyms: ['CEO', 'Chief Executive'],
                AuthorityTier: 'Bylaws',
            },
        ],
        Edges: [
            {
                SourceName: 'Membership Governance',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Membership Grace Period',
            },
            {
                SourceName: 'Membership Governance',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Board Quorum Requirement',
            },
            {
                SourceName: 'Membership Governance',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Executive Director',
            },
            {
                SourceName: 'Executive Director',
                EdgeTypeName: 'Governs',
                TargetName: 'Membership Grace Period',
            },
            {
                SourceName: 'Memberships',
                EdgeTypeName: 'Describes',
                TargetName: 'Membership Grace Period',
            },
        ],
        SameAsLinks: [
            { LeftName: 'Dues Grace Window', RightName: 'Late Renewal Grace Period' },
        ],
    },
    {
        DocumentID: 'doc-02-expense-reimbursement-sop',
        Title: 'Finance & Travel SOP — Expense Reimbursement & Approval Workflow',
        Domain: 'Governance & Policy',
        ContentSourceID: 'src-finance-sop',
        ContentSourceName: 'Finance Executive SOPs',
        AuthorityTier: 'ExecutiveSOP',
        Chunks: [
            {
                ChunkID: 'doc-02-chunk-1',
                HeadingPath: 'Finance Controls > Expense Reimbursement Threshold',
                Text: 'Employees must submit itemized receipts for any expense exceeding the $75 Expense Reimbursement Threshold within 14 days of travel completion.',
                Tags: ['Expense Reimbursement Threshold'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-02-chunk-2',
                HeadingPath: 'Finance Controls > Expense Approval Workflow',
                Text: 'Step 1: Submit expense report. Step 2: Automated policy check validates receipts before routing to the Corporate Controller.',
                Tags: ['Expense Approval Workflow'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-02-chunk-3',
                HeadingPath: 'Regional Travel Addendum > Expense Reimbursement Threshold',
                Text: 'Regional field addendum permits an Expense Reimbursement Threshold of $150 without receipts during emergency travel.',
                Tags: ['Expense Reimbursement Threshold'],
                AuthorityTier: 'DepartmentPractice',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Actions',
                RecordID: 'act-approve-expense',
                Name: 'Action: Route Expense Approval',
                Description: 'Executes the Expense Approval Workflow for controller sign-off',
                SynonymsOrKeywords: ['Expense Approval Workflow'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Finance Controls',
                ConceptType: 'Domain',
                Synonyms: ['Financial Controls'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Expense Reimbursement Threshold',
                ConceptType: 'Policy',
                Synonyms: ['Receipt Threshold', 'Expense Cap'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Expense Approval Workflow',
                ConceptType: 'Process',
                Synonyms: ['Expense Routing Flow'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Corporate Controller',
                ConceptType: 'Role',
                Synonyms: ['Controller', 'Finance Controller'],
                AuthorityTier: 'ExecutiveSOP',
            },
        ],
        Edges: [
            {
                SourceName: 'Finance Controls',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Expense Reimbursement Threshold',
            },
            {
                SourceName: 'Finance Controls',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Expense Approval Workflow',
            },
            {
                SourceName: 'Action: Route Expense Approval',
                EdgeTypeName: 'Implements',
                TargetName: 'Expense Approval Workflow',
            },
            {
                SourceName: 'Corporate Controller',
                EdgeTypeName: 'Governs',
                TargetName: 'Expense Reimbursement Threshold',
            },
            {
                SourceName: 'Expense Approval Workflow',
                EdgeTypeName: 'DependsOn',
                TargetName: 'Expense Reimbursement Threshold',
            },
        ],
    },
    {
        DocumentID: 'doc-03-data-retention-compliance',
        Title: 'Information Governance — Data Retention & Legal Hold Policy',
        Domain: 'Governance & Policy',
        ContentSourceID: 'src-board-policy',
        ContentSourceName: 'Board Compliance Manual',
        AuthorityTier: 'BoardPolicy',
        Chunks: [
            {
                ChunkID: 'doc-03-chunk-1',
                HeadingPath: 'Information Governance > Record Retention Window',
                Text: 'Financial ledgers and audit artifacts are governed by a mandatory 7-year Record Retention Window unless extended by legal hold.',
                Tags: ['Record Retention Window'],
                AuthorityTier: 'BoardPolicy',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-03-chunk-2',
                HeadingPath: 'Information Governance > Legal Hold Override',
                Text: 'A Legal Hold Override issued by the Compliance Officer suspends automated purge jobs immediately across all content stores.',
                Tags: ['Legal Hold Override'],
                AuthorityTier: 'BoardPolicy',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-03-chunk-3',
                HeadingPath: 'Information Governance > Compliance Officer',
                Text: 'The Compliance Officer certifies quarterly retention adherence and audits Legal Hold Override logs.',
                Tags: ['Compliance Officer'],
                AuthorityTier: 'BoardPolicy',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Entity Alternate Base Views',
                RecordID: 'abv-retained-records',
                Name: 'vwRetainedFinancialRecords',
                Description: 'Alternate view of records within mandatory Record Retention Window',
                SynonymsOrKeywords: ['Record Retention Window'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Information Governance',
                ConceptType: 'Domain',
                Synonyms: ['Data Governance'],
                AuthorityTier: 'BoardPolicy',
            },
            {
                CanonicalName: 'Record Retention Window',
                ConceptType: 'Policy',
                Synonyms: ['Retention Schedule', 'Archive Window'],
                AuthorityTier: 'BoardPolicy',
            },
            {
                CanonicalName: 'Legal Hold Override',
                ConceptType: 'Policy',
                Synonyms: ['Litigation Hold'],
                AuthorityTier: 'BoardPolicy',
            },
            {
                CanonicalName: 'Compliance Officer',
                ConceptType: 'Role',
                Synonyms: ['Chief Compliance Officer', 'CCO'],
                AuthorityTier: 'BoardPolicy',
            },
        ],
        Edges: [
            {
                SourceName: 'Information Governance',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Record Retention Window',
            },
            {
                SourceName: 'Information Governance',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Legal Hold Override',
            },
            {
                SourceName: 'Information Governance',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Compliance Officer',
            },
            {
                SourceName: 'Legal Hold Override',
                EdgeTypeName: 'Supersedes',
                TargetName: 'Record Retention Window',
            },
            {
                SourceName: 'Compliance Officer',
                EdgeTypeName: 'Governs',
                TargetName: 'Legal Hold Override',
            },
            {
                SourceName: 'vwRetainedFinancialRecords',
                EdgeTypeName: 'Defines',
                TargetName: 'Record Retention Window',
            },
        ],
    },
];
