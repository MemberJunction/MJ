/**
 * Pure helpers for the fix agent of one failed test: its branch name, its prompt and the
 * verdict it writes. No file access happens here.
 */

/** The verdicts a fix agent can give. */
export const VERDICTS = ['product-defect', 'test-definition', 'not-in-repo', 'cannot-fix'];

const MAX_NAME_WORDS = 5;

/** The branch of the fix for a test: `CB-regression-fix-<T number>-<short name>`. */
export function FixBranchName(testName) {
    const [number, ...rest] = testName.split(' ');
    const words = rest.join(' ').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, MAX_NAME_WORDS);
    return ['CB-regression-fix', number, ...words].join('-');
}

function dirtyNote(input) {
    if (!input.sourceIsDirty) return [];
    return [
        `The failed run was made on a checkout with uncommitted changes: ${input.sourceCheckout}.`,
        'Your worktree does not have them. You can read that checkout to compare, but change files only in your worktree.',
        '',
    ];
}

/** The prompt of the fix agent. */
export function BuildFixPrompt(input) {
    return [
        `The regression test "${input.testName}" failed two times when a model ran it in a browser against MJ Explorer.`,
        'Find the cause and correct it. No person is available to answer questions, so decide for yourself and record each decision.',
        '',
        '## Input',
        '',
        `The failure package is in ${input.packageDir}. Read ${input.packageDir}/issue.md first.`,
        'It names the other files: the steps of both runs, the screenshots, the browser messages, the server log and a diagnostic bundle.',
        'Use the `analyze-diagnostic-bundle` skill on `bundle.mjdiag` when the other files do not show the cause.',
        `Your worktree is ${input.worktree}. Follow the rules in its CLAUDE.md files.`,
        '',
        ...dirtyNote(input),
        '## What to do',
        '',
        '1. Find the cause. Give evidence from the package and from the code for it.',
        '2. Give one verdict:',
        '   - `product-defect`: the product is wrong and the cause is in this repository. If unit tests can reach the code, write a unit test that fails because of the defect, see it fail, then write the fix. Run the tests of each package you change.',
        '   - `test-definition`: the product is correct and the test asks for the wrong thing. Change only the goal or the criteria of the test file, and keep the test scriptable (see metadata-optional/regression-test/README.md).',
        '   - `not-in-repo`: the cause is outside this repository (for example in an Open App or in the test stack). Change nothing. Say where the cause is and who must correct it.',
        '   - `cannot-fix`: you could not find the cause or a safe fix. Change nothing. Say what you examined and what is still not known.',
        '3. Keep the change as small as the cause permits. Do not correct other problems that you see; list them.',
        '',
        '## Rules',
        '',
        '- Do not run `git commit` or `git push`. Leave the change in the worktree for a person to review.',
        '- Do not start, stop or change Docker containers.',
        '- Do not run a command in the background, and do not start a loop that waits for another command. Run each command to its end. The run cannot stop while a background command is active.',
        '- Do not weaken a test or a check to make it pass.',
        '',
        '## Output',
        '',
        `Write two files, and create the folder if it does not exist:`,
        '',
        `- ${input.outputDir}/verdict.json: \`{ "verdict": "<one of the four>", "summary": "<one sentence>", "filesChanged": ["<path in the worktree>"] }\``,
        `- ${input.outputDir}/pr-body.md: the text of the pull request, in plain technical English, with the sections "Cause", "Fix" (or "Where the cause is" when you changed nothing), "Evidence", "How it was checked" and "Other problems seen". It must hold no link to a Claude conversation.`,
        '',
    ].join('\n');
}

/** Reads the text of `verdict.json`. Text that is missing, not JSON or not a known verdict gives `no-verdict`. */
export function ReadVerdict(text) {
    try {
        const value = JSON.parse(text);
        if (VERDICTS.includes(value?.verdict)) {
            return { verdict: value.verdict, summary: value.summary ?? '', filesChanged: value.filesChanged ?? [] };
        }
    } catch {
        // falls through to no-verdict
    }
    return { verdict: 'no-verdict', summary: 'The agent wrote no usable verdict.', filesChanged: [] };
}
