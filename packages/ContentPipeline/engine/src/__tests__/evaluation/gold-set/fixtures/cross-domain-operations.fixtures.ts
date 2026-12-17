import type { GoldDocumentFixture } from '../../../evaluation/gold-set/GoldSetTypes.js';

export const CROSS_DOMAIN_OPERATIONS_FIXTURES: readonly GoldDocumentFixture[] = [
    {
        DocumentID: 'doc-13-member-renewal-lifecycle',
        Title: 'Member Renewal & Retention Operations Playbook',
        Domain: 'Cross-Domain Operations',
        ContentSourceID: 'src-member-ops',
        ContentSourceName: 'Member Services Operations',
        AuthorityTier: 'DepartmentPractice',
        Chunks: [
            {
                ChunkID: 'doc-13-chunk-1',
                HeadingPath: 'Renewal Operations > Active Member Cohort',
                Text: 'The Active Member Cohort includes paid members in good standing plus members currently inside the Dues Grace Window.',
                Tags: ['Active Member Cohort', 'Dues Grace Window'],
                AuthorityTier: 'DepartmentPractice',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-13-chunk-2',
                HeadingPath: 'Renewal Operations > Renewal Conversion Rate',
                Text: 'Renewal Conversion Rate measures the percentage of expiring annual memberships renewed before the end of the Late Renewal Grace Period.',
                Tags: ['Renewal Conversion Rate'],
                AuthorityTier: 'DepartmentPractice',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-13-chunk-3',
                HeadingPath: 'Renewal Operations > Member Renewal Process',
                Text: 'Step 1: Send 30-day renewal reminder. Step 2: Apply grace-period hold and trigger dunning notices if unpaid.',
                Tags: ['Member Renewal Process'],
                AuthorityTier: 'DepartmentPractice',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Entity Alternate Base Views',
                RecordID: 'abv-active-subscribers',
                Name: 'vwActiveSubscribers',
                Description: 'Alternate Base View defining Active Member Cohort',
                SynonymsOrKeywords: ['Active Member Cohort', 'Active Subscribers'],
            },
            {
                EntityName: 'MJ: Queries',
                RecordID: 'qry-renewal-rate',
                Name: 'Query: Annual Renewal Conversion Rate',
                Description: 'Computes Renewal Conversion Rate KPI',
                SynonymsOrKeywords: ['Renewal Conversion Rate'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Renewal Operations',
                ConceptType: 'Domain',
                Synonyms: ['Retention Operations'],
                AuthorityTier: 'DepartmentPractice',
            },
            {
                CanonicalName: 'Active Member Cohort',
                ConceptType: 'Term',
                Synonyms: ['Active Subscribers', 'Active Members'],
                AuthorityTier: 'DepartmentPractice',
            },
            {
                CanonicalName: 'Renewal Conversion Rate',
                ConceptType: 'Metric',
                Synonyms: ['Member Retention Rate'],
                AuthorityTier: 'DepartmentPractice',
            },
            {
                CanonicalName: 'Member Renewal Process',
                ConceptType: 'Process',
                Synonyms: ['Dues Renewal Workflow'],
                AuthorityTier: 'DepartmentPractice',
            },
        ],
        Edges: [
            {
                SourceName: 'Renewal Operations',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Member Renewal Process',
            },
            {
                SourceName: 'vwActiveSubscribers',
                EdgeTypeName: 'Defines',
                TargetName: 'Active Member Cohort',
            },
            {
                SourceName: 'Query: Annual Renewal Conversion Rate',
                EdgeTypeName: 'Measures',
                TargetName: 'Renewal Conversion Rate',
            },
            {
                SourceName: 'Renewal Conversion Rate',
                EdgeTypeName: 'DependsOn',
                TargetName: 'Active Member Cohort',
            },
        ],
    },
    {
        DocumentID: 'doc-14-customer-escalation-sla',
        Title: 'Support & Billing Escalations — Tier-2 SLA & Dispute Policy',
        Domain: 'Cross-Domain Operations',
        ContentSourceID: 'src-support-ops',
        ContentSourceName: 'Customer Support Operations Manual',
        AuthorityTier: 'DepartmentPractice',
        Chunks: [
            {
                ChunkID: 'doc-14-chunk-1',
                HeadingPath: 'Support Operations > Tier-2 Escalation Process',
                Text: 'Step 1: Triage ticket severity. Step 2: Escalate unresolved billing or integration defects to the Support Operations Lead.',
                Tags: ['Tier-2 Escalation Process'],
                AuthorityTier: 'DepartmentPractice',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-14-chunk-2',
                HeadingPath: 'Support Operations > SLA Breach Rate',
                Text: 'SLA Breach Rate computes the share of high-priority customer cases exceeding their contracted response deadline.',
                Tags: ['SLA Breach Rate'],
                AuthorityTier: 'DepartmentPractice',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-14-chunk-3',
                HeadingPath: 'Support Operations > Support Operations Lead',
                Text: 'The Support Operations Lead owns weekly SLA Breach Rate reviews and approves emergency billing credits.',
                Tags: ['Support Operations Lead'],
                AuthorityTier: 'DepartmentPractice',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Queries',
                RecordID: 'qry-sla-breach',
                Name: 'Query: Monthly SLA Breach Rate',
                Description: 'Measures SLA Breach Rate across priority tickets',
                SynonymsOrKeywords: ['SLA Breach Rate'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Support Operations',
                ConceptType: 'Domain',
                Synonyms: ['Customer Support Ops'],
                AuthorityTier: 'DepartmentPractice',
            },
            {
                CanonicalName: 'Tier-2 Escalation Process',
                ConceptType: 'Process',
                Synonyms: ['Escalation Workflow'],
                AuthorityTier: 'DepartmentPractice',
            },
            {
                CanonicalName: 'SLA Breach Rate',
                ConceptType: 'Metric',
                Synonyms: ['Contract SLA Miss Rate'],
                AuthorityTier: 'DepartmentPractice',
            },
            {
                CanonicalName: 'Support Operations Lead',
                ConceptType: 'Role',
                Synonyms: ['Support Lead'],
                AuthorityTier: 'DepartmentPractice',
            },
        ],
        Edges: [
            {
                SourceName: 'Support Operations',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Tier-2 Escalation Process',
            },
            {
                SourceName: 'Query: Monthly SLA Breach Rate',
                EdgeTypeName: 'Measures',
                TargetName: 'SLA Breach Rate',
            },
            {
                SourceName: 'Support Operations Lead',
                EdgeTypeName: 'Governs',
                TargetName: 'Tier-2 Escalation Process',
            },
        ],
    },
    {
        DocumentID: 'doc-15-vendor-security-assessment',
        Title: 'Third-Party Risk & Untrusted Source Trust Ceiling Policy',
        Domain: 'Cross-Domain Operations',
        ContentSourceID: 'src-risk-policy',
        ContentSourceName: 'Enterprise Risk & Vendor Security',
        AuthorityTier: 'BoardPolicy',
        Chunks: [
            {
                ChunkID: 'doc-15-chunk-1',
                HeadingPath: 'Third-Party Risk > SOC 2 Attestation Requirement',
                Text: 'Every external data processor handling customer records must supply a current SOC 2 Type II report under the SOC 2 Attestation Requirement.',
                Tags: ['SOC 2 Attestation Requirement'],
                AuthorityTier: 'BoardPolicy',
                Sequence: 1,
            },
            {
                ChunkID: 'doc-15-chunk-2',
                HeadingPath: 'Third-Party Risk > Untrusted Source Trust Ceiling',
                Text: 'Evidence imported from an unverified external feed is capped by the Untrusted Source Trust Ceiling and can never be auto-approved.',
                Tags: ['Untrusted Source Trust Ceiling'],
                AuthorityTier: 'BoardPolicy',
                Sequence: 2,
            },
            {
                ChunkID: 'doc-15-chunk-3',
                HeadingPath: 'Third-Party Risk > Risk Committee',
                Text: 'The Risk Committee reviews exceptions to the SOC 2 Attestation Requirement and certifies external content sources.',
                Tags: ['Risk Committee'],
                AuthorityTier: 'BoardPolicy',
                Sequence: 3,
            },
        ],
        GroundingTargets: [
            {
                EntityName: 'MJ: Entities',
                RecordID: 'ent-content-sources',
                Name: 'MJ: Content Sources',
                Description: 'Tracks external content sources subject to Untrusted Source Trust Ceiling',
                SynonymsOrKeywords: ['Untrusted Source Trust Ceiling'],
            },
        ],
        Concepts: [
            {
                CanonicalName: 'Third-Party Risk',
                ConceptType: 'Domain',
                Synonyms: ['Vendor Risk Management'],
                AuthorityTier: 'BoardPolicy',
            },
            {
                CanonicalName: 'SOC 2 Attestation Requirement',
                ConceptType: 'Policy',
                Synonyms: ['SOC 2 Compliance Rule'],
                AuthorityTier: 'BoardPolicy',
            },
            {
                CanonicalName: 'Untrusted Source Trust Ceiling',
                ConceptType: 'Policy',
                Synonyms: ['External Source Cap'],
                AuthorityTier: 'BoardPolicy',
            },
            {
                CanonicalName: 'Risk Committee',
                ConceptType: 'Role',
                Synonyms: ['Security Risk Committee'],
                AuthorityTier: 'BoardPolicy',
            },
        ],
        Edges: [
            {
                SourceName: 'Third-Party Risk',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'SOC 2 Attestation Requirement',
            },
            {
                SourceName: 'Third-Party Risk',
                EdgeTypeName: 'BroaderThan',
                TargetName: 'Untrusted Source Trust Ceiling',
            },
            {
                SourceName: 'MJ: Content Sources',
                EdgeTypeName: 'Describes',
                TargetName: 'Untrusted Source Trust Ceiling',
            },
            {
                SourceName: 'Risk Committee',
                EdgeTypeName: 'Governs',
                TargetName: 'SOC 2 Attestation Requirement',
            },
            {
                SourceName: 'Risk Committee',
                EdgeTypeName: 'Governs',
                TargetName: 'Untrusted Source Trust Ceiling',
            },
        ],
    },
];
