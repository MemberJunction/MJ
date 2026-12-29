/**
 * Pure helpers for the lane state: which tests a lane runs and what its result file holds.
 * No file access happens here.
 */

const NO_RESULT = 'no result for this test';

function pad(value) {
    return String(value).padStart(2, '0');
}

/** The id of a lane run: UTC date and time, then the first 8 characters of the commit. */
export function RunId(date, commit) {
    const day = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
    const time = `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}`;
    return `${day}-${time}-${commit.slice(0, 8)}`;
}

/** True when `selection` (T numbers or full names) is absent or names the test. */
export function IsSelected(name, selection) {
    return !selection || selection.some((id) => name === id || name.startsWith(`${id} `));
}

/**
 * Sorts tests (`{ Name, HasScript }`) into the names that have a script, the names on the
 * not-scriptable list, and the names with no script. `selection` (T numbers or full names)
 * limits the result to those tests.
 */
export function SplitTests(tests, notScriptable, selection) {
    const split = { Scripted: [], NoScript: [], NotScriptable: [] };
    for (const test of tests) {
        if (!IsSelected(test.Name, selection)) continue;
        if (test.HasScript) split.Scripted.push(test.Name);
        else if (Object.hasOwn(notScriptable, test.Name)) split.NotScriptable.push(test.Name);
        else split.NoScript.push(test.Name);
    }
    return split;
}

/** The names of `expected` that have no passed result in `results`. */
export function FailedNames(expected, results) {
    const passed = new Set(results.filter((r) => r.Passed).map((r) => r.Name));
    return expected.filter((name) => !passed.has(name));
}

/**
 * Builds the content of `script-lane.json` from the results of the first replay run and of the
 * second run of the tests that failed.
 */
export function BuildScriptLaneResult(header, split, firstRun, retryRun, notRun = []) {
    const failedFirst = FailedNames(split.Scripted, firstRun);
    const failedAgain = new Set(FailedNames(failedFirst, retryRun));
    const reasons = new Map([...firstRun, ...retryRun].filter((r) => !r.Passed).map((r) => [r.Name, r.Reason]));
    return {
        runId: header.RunId,
        commit: header.Commit,
        appVersion: header.AppVersion,
        passed: split.Scripted.filter((name) => !failedFirst.includes(name)),
        passedOnRetry: failedFirst.filter((name) => !failedAgain.has(name)),
        failedTwice: failedFirst.filter((name) => failedAgain.has(name)).map((name) => ({ name, reason: reasons.get(name) ?? NO_RESULT })),
        noScript: split.NoScript,
        notScriptable: split.NotScriptable,
        notRun,
    };
}
