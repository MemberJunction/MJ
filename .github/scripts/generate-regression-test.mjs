#!/usr/bin/env node
/**
 * The prompt of the agent that writes regression tests for the UI changes of a branch.
 * `generate-regression-test.sh` calls it:
 *
 *   node .github/scripts/generate-regression-test.mjs --base origin/next --max 2 --report <file>
 */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** The prompt for one run of the agent. */
export function BuildGeneratePrompt({ base, maxTests, reportPath }) {
    return [
        'Add or update MJ Explorer regression tests for the UI changes of the current branch.',
        'No person is available to answer questions, so decide for yourself and record each decision.',
        '',
        `Follow the \`author-regression-test\` skill with these changes:`,
        '',
        `- Use \`--base ${base}\` for the helper and for each diff.`,
        `- In step 4, do not ask. Pick at most ${maxTests} tests: the changes that a user sees most. Prefer an update of a related test when the change alters the flow that the test follows.`,
        '- Skip step 6 (the stack run) and step 7 (the commit). A later run of the regression lanes records the replay script.',
        '- If no UI file changed, or the change has no effect that a user can see, add no test and say why.',
        '',
        'Rules:',
        '',
        '- Do not run `git commit` or `git push`.',
        '- Do not run `mj sync push` or `mj test run`, and do not start Docker containers.',
        '- Make each new test file with `pnpm mj test regression new`; never copy a test file by hand.',
        '- For a change in a core screen, write a test that uses records of MJ core entities and needs no Open App. For a change in an Open App screen, pass `--apps <app name>` (names: metadata-optional/regression-test/open-apps.json).',
        '- Change only files under `metadata-optional/regression-test/`.',
        '- Run `node .github/scripts/check-regression-suite.mjs` at the end. It must pass.',
        '',
        `Then write ${reportPath} in plain technical English: each test you added or updated with its goal and criteria, why you picked it, the data it needs, and each UI change that you left with no test.`,
        '',
    ].join('\n');
}

function main() {
    const { values } = parseArgs({
        options: { base: { type: 'string', default: 'origin/next' }, max: { type: 'string', default: '2' }, report: { type: 'string' } },
    });
    process.stdout.write(BuildGeneratePrompt({ base: values.base, maxTests: Number(values.max) || 2, reportPath: values.report }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
