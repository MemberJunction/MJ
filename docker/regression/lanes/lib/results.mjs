/**
 * Reads the result file that `mj test suite --format json` writes. No file access happens here.
 */

function replayNote(replay) {
    if (!replay || replay.allStepsSucceeded !== false) return '';
    return ` (replay stopped: ${replay.steps} steps, ${replay.diverged} did not match)`;
}

function reasonOf(test) {
    const failed = (test.oracleResults ?? []).find((o) => !o.passed && !o.advisory);
    const base = failed ? `${failed.oracleType}: ${failed.message}` : `status ${test.status}`;
    return base + replayNote(test.replay);
}

/**
 * Returns one `{ Name, Passed, Reason }` per test of a suite result. `Reason` is set only for a
 * test that did not pass.
 */
export function ReadResults(suiteResult) {
    return (suiteResult.testResults ?? []).map((test) => {
        const passed = test.status === 'Passed';
        return passed ? { Name: test.testName, Passed: true } : { Name: test.testName, Passed: false, Reason: reasonOf(test) };
    });
}
