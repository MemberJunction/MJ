import type { GoldSetCorpus } from '../../../evaluation/gold-set/GoldSetTypes.js';
import { CROSS_DOMAIN_OPERATIONS_FIXTURES } from './cross-domain-operations.fixtures.js';
import { FINANCE_METRICS_FIXTURES } from './finance-metrics.fixtures.js';
import { GOVERNANCE_POLICY_FIXTURES } from './governance-policy.fixtures.js';
import { PEOPLE_ROLES_FIXTURES } from './people-roles.fixtures.js';
import { PRODUCTS_ARCHITECTURE_FIXTURES } from './products-architecture.fixtures.js';

/**
 * Synthetic 15-document multi-domain unit-test fixture set for deterministic scorer and
 * rule-based synthesizer regression tests (MJ 6997 / Slice 0.5).
 *
 * NOTE: These 3-chunk synthetic fixtures test the scorer and rule-based synthesizer directly
 * (skipping Segment and Tag); they are NOT an end-to-end extraction baseline. End-to-end
 * Wave 0 extraction baselines live in `RealDocsGoldCorpus.ts` and run real repo documents
 * through `SegmentStage`, `TagStage`, and `GraphStage`.
 */
export const CANON_GOLD_SET_CORPUS: GoldSetCorpus = {
    CorpusName: 'Canon-Wave0-GoldSet-15',
    Version: '1.0.0',
    Provenance: {
        DraftedByModel: 'claude-opus-4-6 (synthetic fixture authoring)',
        SponsorSpotCheckStatus: 'Pending',
        CorpusKind: 'synthetic-fixture-unit-test',
        Notes: 'Synthetic 3-chunk fixtures measuring the rule-based synthesizer on synthetic fixtures (unit test only, not an end-to-end extraction baseline).',
    },
    Documents: [
        ...GOVERNANCE_POLICY_FIXTURES,
        ...FINANCE_METRICS_FIXTURES,
        ...PEOPLE_ROLES_FIXTURES,
        ...PRODUCTS_ARCHITECTURE_FIXTURES,
        ...CROSS_DOMAIN_OPERATIONS_FIXTURES,
    ],
    GlobalSameAsLinks: [
        {
            LeftName: 'Dues Grace Window',
            RightName: 'Grace Period Window',
            Reason: 'Cross-document synonym chain linking bylaws terminology to renewal operations',
        },
        {
            LeftName: 'Grace Period Window',
            RightName: 'Late Renewal Grace Period',
            Reason: '2-hop transitive Same As chain back to Membership Grace Period',
        },
        {
            LeftName: 'Annualized Recurring Revenue',
            RightName: 'ARR Baseline Metric',
            Reason: 'Transitive Same As chain for ARR metric aliases',
        },
        {
            LeftName: 'Open AR',
            RightName: 'Unpaid Receivables Balance',
            Reason: 'Transitive Same As chain for Open Accounts Receivable',
        },
        {
            LeftName: 'Canonized Workflow',
            RightName: 'Promoted Flow Agent',
            Reason: 'Transitive Same As chain for Flow Agent',
        },
    ],
};
