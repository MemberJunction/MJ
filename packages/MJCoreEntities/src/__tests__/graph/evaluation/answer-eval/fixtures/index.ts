/**
 * @fileoverview Combined Wave 0 Multi-Graph Answer Evaluation Corpus (D35 / Slice 0.6).
 */

import {
    ANSWER_EVAL_SCHEMA_VERSION,
    type AnswerEvalCorpus,
} from '../../../../../graph/evaluation/answer-eval/AnswerEvalTypes';
import { FINANCE_CANON_EVAL_SET } from './finance-canon.fixtures';
import { GOVERNANCE_COMPLIANCE_EVAL_SET } from './governance-compliance.fixtures';
import { PLATFORM_OPERATIONS_EVAL_SET } from './platform-operations.fixtures';

export * from './finance-canon.fixtures';
export * from './governance-compliance.fixtures';
export * from './platform-operations.fixtures';
export * from './world-seed-graphs';

/** Authoritative Wave 0 multi-graph answer evaluation corpus (24 questions across 3 graphs). */
export const CANON_WAVE0_ANSWER_EVAL_CORPUS: AnswerEvalCorpus = {
    SchemaVersion: ANSWER_EVAL_SCHEMA_VERSION,
    CorpusName: 'Canon-Wave0-AnswerEval-24',
    Version: '1.0.0',
    Graphs: [
        FINANCE_CANON_EVAL_SET,
        GOVERNANCE_COMPLIANCE_EVAL_SET,
        PLATFORM_OPERATIONS_EVAL_SET,
    ],
};
