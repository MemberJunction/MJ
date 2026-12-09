import type { GoldDocumentFixture } from '../../../evaluation/gold-set/GoldSetTypes.js';

export const PEOPLE_ROLES_FIXTURES: readonly GoldDocumentFixture[] = [
    {
        DocumentID: 'doc-07-canon-stewardship-charter',
        Title: 'Canon Governance Charter — Stewardship & Review Queue Triage',
        Domain: 'People & Roles',
        ContentSourceID: 'src-canon-charter',
        ContentSourceName: 'Canon Governance Charter',
        AuthorityTier: 'BoardPolicy',
        Chunks: [
            {
                ChunkID: 'doc-07-chunk-1',
                HeadingPath: 'Canon Governance > Canon Steward',
                Text: 'Each organizational domain designates a Canon Steward accountable for approving proposed definitions and resolving threshold conflicts.',
                Tags: ['Canon Steward'],
                AuthorityTier: 'BoardPolicy',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-07-chunk-2',
                HeadingPath: 'Canon Governance > Review Queue Triage Process',
                Text: 'Step 1: Sort pending proposals by impact score. Step 2: Inspect source citations and approve or reject in the steward queue.',
                Tags: ['Review Queue Triage Process'],
                AuthorityTier: 'BoardPolicy',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-07-chunk-3',
                HeadingPath: 'Canon Governance > Human Approval Mandate',
                Text: 'Policy and Process concepts require explicit human Canon Steward approval and must never be auto-approved.',
                Tags: ['Human Approval Mandate'],
                AuthorityTier: 'BoardPolicy',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Actions',
                RecordID: 'act-approve-proposal',
                Name: 'Action: Settle Canon Proposal',
                Description: 'Executes Review Queue Triage Process decisions for proposals',
                SynonymsOrKeywords: ['Review Queue Triage Process'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Canon Governance',
                ConceptType: 'Domain',
                Synonyms: ['Knowledge Governance'],
                AuthorityTier: 'BoardPolicy',
            },
            {
                CanonicalName: 'Canon Steward',
                ConceptType: 'Role',
                Synonyms: ['Domain Steward', 'Knowledge Steward'],
                AuthorityTier: 'BoardPolicy',
            },
            {
                CanonicalName: 'Review Queue Triage Process',
                ConceptType: 'Process',
                Synonyms: ['Steward Triage Workflow'],
                AuthorityTier: 'BoardPolicy',
            },
            {
                CanonicalName: 'Human Approval Mandate',
                ConceptType: 'Policy',
                Synonyms: ['Steward Sign-Off Rule'],
                AuthorityTier: 'BoardPolicy',
            },
        ],
        Edges: [
            {
                SourceName: 'Canon Governance',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Canon Steward',
            },
            {
                SourceName: 'Canon Governance',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Human Approval Mandate',
            },
            {
                SourceName: 'Canon Steward',
                EdgeTypeName: 'Governs',
                TargetName: 'Human Approval Mandate',
            },
            {
                SourceName: 'Action: Settle Canon Proposal',
                EdgeTypeName: 'Implements',
                TargetName: 'Review Queue Triage Process',
            },
            {
                SourceName: 'Review Queue Triage Process',
                EdgeTypeName: 'DependsOn',
                TargetName: 'Human Approval Mandate',
            },
        ],
    },
    {
        DocumentID: 'doc-08-engineering-oncall-roles',
        Title: 'Engineering Incident Response — On-Call Roles & Sev-1 SLA',
        Domain: 'People & Roles',
        ContentSourceID: 'src-sre-runbook',
        ContentSourceName: 'SRE Incident Handbook',
        AuthorityTier: 'ExecutiveSOP',
        Chunks: [
            {
                ChunkID: 'doc-08-chunk-1',
                HeadingPath: 'Incident Operations > Incident Commander',
                Text: 'The Incident Commander coordinates response across engineering squads and owns stakeholder status updates during active outages.',
                Tags: ['Incident Commander'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-08-chunk-2',
                HeadingPath: 'Incident Operations > Sev-1 Response Time',
                Text: 'Sev-1 Response Time measures minutes from alert page to Incident Commander acknowledgement, with a mandatory 15-minute SLA.',
                Tags: ['Sev-1 Response Time'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-08-chunk-3',
                HeadingPath: 'Incident Operations > Blameless Postmortem Process',
                Text: 'Step 1: Capture timeline within 48 hours. Step 2: Publish root cause and corrective actions for every Sev-1 incident.',
                Tags: ['Blameless Postmortem Process'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Queries',
                RecordID: 'qry-sev1-sla',
                Name: 'Query: Sev-1 Response SLA Compliance',
                Description: 'Measures Sev-1 Response Time across production incidents',
                SynonymsOrKeywords: ['Sev-1 Response Time'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Incident Operations',
                ConceptType: 'Domain',
                Synonyms: ['Incident Management'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Incident Commander',
                ConceptType: 'Role',
                Synonyms: ['IC', 'On-Call Lead'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Sev-1 Response Time',
                ConceptType: 'Metric',
                Synonyms: ['P1 Response Time', 'Sev-1 SLA Metric'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Blameless Postmortem Process',
                ConceptType: 'Process',
                Synonyms: ['Postmortem Review'],
                AuthorityTier: 'ExecutiveSOP',
            },
        ],
        Edges: [
            {
                SourceName: 'Incident Operations',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Incident Commander',
            },
            {
                SourceName: 'Incident Operations',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Blameless Postmortem Process',
            },
            {
                SourceName: 'Query: Sev-1 Response SLA Compliance',
                EdgeTypeName: 'Measures',
                TargetName: 'Sev-1 Response Time',
            },
            {
                SourceName: 'Incident Commander',
                EdgeTypeName: 'Governs',
                TargetName: 'Blameless Postmortem Process',
            },
        ],
    },
    {
        DocumentID: 'doc-09-hr-onboarding-access',
        Title: 'People Operations — Employee Onboarding & Least Privilege RBAC',
        Domain: 'People & Roles',
        ContentSourceID: 'src-security-hr',
        ContentSourceName: 'Security & HR Access Manual',
        AuthorityTier: 'ExecutiveSOP',
        Chunks: [
            {
                ChunkID: 'doc-09-chunk-1',
                HeadingPath: 'Identity Governance > Least Privilege Access Policy',
                Text: 'All workforce accounts are provisioned under the Least Privilege Access Policy, granting only role-required entity and graph scopes.',
                Tags: ['Least Privilege Access Policy'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-09-chunk-2',
                HeadingPath: 'Identity Governance > New Hire Provisioning Process',
                Text: 'Step 1: Verify manager role assignment. Step 2: Issue SSO credentials and graph permissions prior to start date.',
                Tags: ['New Hire Provisioning Process'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-09-chunk-3',
                HeadingPath: 'Identity Governance > Security Steward',
                Text: 'The Security Steward performs quarterly RBAC entitlement reviews and revokes stale elevated roles.',
                Tags: ['Security Steward'],
                AuthorityTier: 'ExecutiveSOP',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Entity Alternate Base Views',
                RecordID: 'abv-active-grants',
                Name: 'vwActiveGraphRoleGrants',
                Description: 'Defines active role grants compliant with Least Privilege Access Policy',
                SynonymsOrKeywords: ['Least Privilege Access Policy'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Identity Governance',
                ConceptType: 'Domain',
                Synonyms: ['Access Governance'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Least Privilege Access Policy',
                ConceptType: 'Policy',
                Synonyms: ['Least Privilege Principle', 'RBAC Least Privilege'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'New Hire Provisioning Process',
                ConceptType: 'Process',
                Synonyms: ['Employee Access Onboarding'],
                AuthorityTier: 'ExecutiveSOP',
            },
            {
                CanonicalName: 'Security Steward',
                ConceptType: 'Role',
                Synonyms: ['IAM Administrator'],
                AuthorityTier: 'ExecutiveSOP',
            },
        ],
        Edges: [
            {
                SourceName: 'Identity Governance',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Least Privilege Access Policy',
            },
            {
                SourceName: 'vwActiveGraphRoleGrants',
                EdgeTypeName: 'Defines',
                TargetName: 'Least Privilege Access Policy',
            },
            {
                SourceName: 'Security Steward',
                EdgeTypeName: 'Governs',
                TargetName: 'Least Privilege Access Policy',
            },
            {
                SourceName: 'New Hire Provisioning Process',
                EdgeTypeName: 'DependsOn',
                TargetName: 'Least Privilege Access Policy',
            },
        ],
    },
];
