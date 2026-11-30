import type { GoldSetCorpus } from '../../../evaluation/gold-set/GoldSetTypes.js';
import { CROSS_DOMAIN_OPERATIONS_FIXTURES } from './cross-domain-operations.fixtures.js';
import { FINANCE_METRICS_FIXTURES } from './finance-metrics.fixtures.js';
import { GOVERNANCE_POLICY_FIXTURES } from './governance-policy.fixtures.js';
import { PEOPLE_ROLES_FIXTURES } from './people-roles.fixtures.js';
import { PRODUCTS_ARCHITECTURE_FIXTURES } from './products-architecture.fixtures.js';

/**
 * Synthetic 15-document multi-domain unit-test fixture set (`Canon-Wave0-GoldSet-15`) for
 * deterministic {@link ScoreGoldSetExtraction} regression tests (MJ 6997 / Slice 0.5).
 *
 * RETIREMENT NOTE (Wave 1b.2 / D57): `Canon-Wave0-GoldSet-15` is retired as an extraction baseline
 * (the deterministic rule-based synthesizer was removed in Wave 1b.1 per D56). It remains exported
 * strictly for synthetic scorer/equivalence unit tests and historical `wave0-baseline.json` parity.
 * Model-path evaluation runs `REAL_DOCS_GOLD_CORPUS` (`RealDocsGoldCorpus.ts` v1.2.0+) through
 * `SegmentStage` -> `TagStage` -> `GraphStage` using MJ AI Configurations (`STRONG` / `DRAFT`).
 */
export const CANON_GOLD_SET_CORPUS: GoldSetCorpus = {
    CorpusName: 'Canon-Wave0-GoldSet-15',
    Version: '1.0.0',
    Provenance: {
        DraftedByModel: 'claude-opus-4-6 (synthetic fixture authoring)',
        SponsorSpotCheckStatus: 'Pending',
        CorpusKind: 'synthetic-fixture-unit-test',
        Notes:
            'Retired as an extraction baseline in Wave 1b.2 (D57); retained solely for synthetic scorer unit tests and historical wave0-baseline.json parity. Model-path evaluation uses REAL_DOCS_GOLD_CORPUS (v1.2.0).',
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
