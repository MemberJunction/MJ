/**
 * @fileoverview Combined Wave 0 Multi-Graph Answer Evaluation Corpus (D35 / Slice 0.6).
 */

import {
    ANSWER_EVAL_SCHEMA_VERSION,
    type AnswerEvalCorpus,
} from '../../../../evaluation/answer-eval/AnswerEvalTypes.js';
import { FINANCE_CANON_EVAL_SET } from './finance-canon.fixtures.js';
import { GOVERNANCE_COMPLIANCE_EVAL_SET } from './governance-compliance.fixtures.js';
import { PLATFORM_OPERATIONS_EVAL_SET } from './platform-operations.fixtures.js';

export * from './finance-canon.fixtures.js';
export * from './governance-compliance.fixtures.js';
export * from './platform-operations.fixtures.js';

/** Synthetic offline harness unit-test fixture corpus (24 questions across 3 synthetic graphs). */
export const CANON_WAVE0_ANSWER_EVAL_CORPUS: AnswerEvalCorpus = {
    SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
    CorpusName: 'Canon-AnswerEval-HarnessUnitFixtures-24',
    Version: '1.0.0',
    Provenance: {
        DraftedByModel: 'claude-opus-4-6 (deterministic harness unit-test fixtures; NOT a live baseline)',
        SponsorSpotCheckStatus: 'Pending',
        CorpusKind: 'synthetic-fixture-unit-test',
        Notes:
            'Unit-test fixture set exercising rubric scoring, ambiguity handling, user-correction ingestion, and lift math offline. ' +
            'Real Wave 0 answer baselines are measured live against seeded MJ graphs (MJ Canon, Library Knowledge) by IT197.',
    },
    Graphs: [
        FINANCE_CANON_EVAL_SET,
        GOVERNANCE_COMPLIANCE_EVAL_SET,
        PLATFORM_OPERATIONS_EVAL_SET,
    ],
};
