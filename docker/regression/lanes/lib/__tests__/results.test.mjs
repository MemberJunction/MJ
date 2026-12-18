import { describe, it, expect } from 'vitest';
import { ReadResults } from '../results.mjs';

function suite(...testResults) {
    return { suiteName: 'MJ Explorer Regression Suite', testResults };
}

describe('ReadResults', () => {
    it('gives the name and the pass state of each test', () => {
        const results = ReadResults(suite(
            { testName: 'T001 - Login', status: 'Passed', oracleResults: [] },
            { testName: 'T002 - Home', status: 'Failed', oracleResults: [] },
        ));
        expect(results.map((r) => [r.Name, r.Passed])).toEqual([['T001 - Login', true], ['T002 - Home', false]]);
    });

    it('gives no reason for a passed test', () => {
        const [result] = ReadResults(suite({ testName: 'T001 - Login', status: 'Passed', oracleResults: [{ passed: true, message: 'ok' }] }));
        expect(result.Reason).toBeUndefined();
    });

    it('uses the message of the first failed check as the reason', () => {
        const [result] = ReadResults(suite({
            testName: 'T104 - Duplicates',
            status: 'Failed',
            oracleResults: [
                { oracleType: 'url-match', passed: true, message: 'Final URL matches' },
                { oracleType: 'goal-completion', passed: false, message: '1/2 checkpoints reached' },
                { oracleType: 'llm-judge', passed: false, message: 'BelowThreshold' },
            ],
        }));
        expect(result.Reason).toBe('goal-completion: 1/2 checkpoints reached');
    });

    it('ignores a failed advisory check', () => {
        const [result] = ReadResults(suite({
            testName: 'T104 - Duplicates',
            status: 'Failed',
            oracleResults: [
                { oracleType: 'visual', passed: false, advisory: true, message: 'differs' },
                { oracleType: 'goal-completion', passed: false, message: 'Engine reported failure' },
            ],
        }));
        expect(result.Reason).toBe('goal-completion: Engine reported failure');
    });

    it('adds the replay step counts when a replay step did not match', () => {
        const [result] = ReadResults(suite({
            testName: 'T050 - Dashboard Delete',
            status: 'Failed',
            oracleResults: [{ oracleType: 'goal-completion', passed: false, message: 'Engine reported failure with status: Failed' }],
            replay: { steps: 7, healed: 0, diverged: 1, allStepsSucceeded: false },
        }));
        expect(result.Reason).toBe('goal-completion: Engine reported failure with status: Failed (replay stopped: 7 steps, 1 did not match)');
    });

    it('gives a reason when a failed test has no failed check', () => {
        const [result] = ReadResults(suite({ testName: 'T002 - Home', status: 'Error', oracleResults: [] }));
        expect(result.Reason).toBe('status Error');
    });

    it('returns an empty list when the file has no test results', () => {
        expect(ReadResults({})).toEqual([]);
    });
});
