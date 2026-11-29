import type { GoldSetCorpus } from '../../../evaluation/gold-set/GoldSetTypes.js';
import { CROSS_DOMAIN_OPERATIONS_FIXTURES } from './cross-domain-operations.fixtures.js';
import { FINANCE_METRICS_FIXTURES } from './finance-metrics.fixtures.js';
import { GOVERNANCE_POLICY_FIXTURES } from './governance-policy.fixtures.js';
import { PEOPLE_ROLES_FIXTURES } from './people-roles.fixtures.js';
import { PRODUCTS_ARCHITECTURE_FIXTURES } from './products-architecture.fixtures.js';

/**
 * Hand-labeled 15-document multi-domain gold-set corpus for Canon extraction evaluation (MJ 6997 / Slice 0.5).
 *
 * Covers 5 organizational domains (3 documents each):
 * - Governance & Policy
 * - Finance & Metrics
 * - People & Roles
 * - Products & Architecture
 * - Cross-Domain Operations
 */
export const CANON_GOLD_SET_CORPUS: GoldSetCorpus = {
    CorpusName: 'Canon-Wave0-GoldSet-15',
    Version: '1.0.0',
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
