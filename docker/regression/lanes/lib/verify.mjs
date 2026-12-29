/**
 * Pure helpers for the verify run of a fix: a second stack built from the fix branch runs the
 * failed test again. No file access happens here.
 */

const VERIFIED_VERDICTS = ['product-defect', 'test-definition'];

/** True when the fix agent changed files under a verdict that a test run can confirm. */
export function NeedsVerify(verdict, changedFilesText) {
    return VERIFIED_VERDICTS.includes(verdict.verdict) && changedFilesText.trim().length > 0;
}

/** The compose overlay that gives the verify stack its own host ports. */
export function BuildVerifyOverlay(ports) {
    return [
        '# Host ports of the verify stack.',
        'services:',
        '  sqlserver:',
        '    ports: !override',
        `      - "127.0.0.1:${ports.Sql}:1433"`,
        '  mjapi:',
        '    ports: !override',
        `      - "${ports.Api}:4000"`,
        '  mjexplorer:',
        '    ports: !override',
        `      - "${ports.Explorer}:4200"`,
        '',
    ].join('\n');
}

/** The outcome of the verify run for one test, from the results of `ReadResults`. */
export function VerifyOutcome(results, testName) {
    const result = (results ?? []).find((r) => r.Name === testName);
    if (!result) return { Verified: false, Status: 'no-result', Reason: 'The verify run wrote no result for the test.' };
    if (result.Passed) return { Verified: true, Status: 'passed', Reason: '' };
    return { Verified: false, Status: 'failed', Reason: result.Reason ?? '' };
}

/** The section that the verify run adds to the text of the pull request. */
export function BuildVerifySection(outcome, meta) {
    const lines = ['', '## Verify run', ''];
    if (outcome.Verified) {
        lines.push(`\`${meta.testName}\` passed on a new stack built from the branch \`${meta.branch}\`. A model ran the test with no replay script (run \`${meta.runDir}\`).`);
    } else {
        lines.push(`The fix is NOT verified. \`${meta.testName}\` did not pass on a new stack built from the branch \`${meta.branch}\` (run \`${meta.runDir}\`).`);
        lines.push('', `Reason: ${outcome.Reason}`);
    }
    lines.push('');
    return lines.join('\n');
}
