#!/usr/bin/env node
/**
 * Advice for a pull request that changes the MJ Explorer UI and no regression test.
 *
 *   node .github/scripts/check-regression-coverage.mjs [--base origin/next] [--head HEAD] [--out comment.md]
 *
 * When the diff between the two refs changes UI files and no file under the regression tests
 * folder, it writes the text of a PR comment (to --out, or to the standard output): the changed
 * UI folders, the related tests, and how to add a test. In all other cases it writes nothing.
 * The exit code is 0 in both cases. It reads git and the test files only.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
    UiPaths, KeywordsForPaths, ScoreTests, TestSummary, IsRegressionTestFile,
} from '../../.claude/skills/author-regression-test/scripts/lib/related.mjs';

const TEST_ROOT = 'metadata-optional/regression-test/tests/';
const TEST_DIR = `${TEST_ROOT}regression`;
const EXPLORER_SOURCE = 'packages/MJExplorer/src/';
const SKIPPED_FILE = /(\.test|\.spec)\.[cm]?[jt]s$|\.(md|txt)$|(^|\/)package\.json$/i;
const MAX_AREAS = 8;
const MAX_RELATED = 5;

/** Changed paths that can change what a user sees in MJ Explorer. */
export function ExplorerUiPaths(paths) {
    const explorer = paths.filter(p => p.startsWith(EXPLORER_SOURCE) && !p.includes('/generated/') && !p.includes('/__tests__/'));
    const ui = new Set([...UiPaths(paths), ...explorer].filter(p => !SKIPPED_FILE.test(p)));
    return paths.filter(p => ui.has(p));
}

/** Changed paths under the regression tests folder (test files and replay scripts). */
export function RegressionTestPaths(paths) {
    return paths.filter(p => p.startsWith(TEST_ROOT));
}

/** The folders of the changed UI files with the number of files in each, largest first. */
export function UiAreas(uiPaths) {
    const counts = new Map();
    for (const path of uiPaths) counts.set(posix.dirname(path), (counts.get(posix.dirname(path)) ?? 0) + 1);
    return [...counts]
        .map(([Folder, Files]) => ({ Folder, Files }))
        .sort((a, b) => b.Files - a.Files || a.Folder.localeCompare(b.Folder));
}

function areaLines(areas) {
    const lines = areas.slice(0, MAX_AREAS).map(a => `- \`${a.Folder}/\` (${a.Files} file${a.Files === 1 ? '' : 's'})`);
    if (areas.length > MAX_AREAS) lines.push(`- and ${areas.length - MAX_AREAS} more folders`);
    return lines;
}

function relatedLines(ranked) {
    if (ranked.length === 0) return ['No related test was found. This change probably needs a new test.'];
    return [
        'These tests are the nearest to the change. Update one if the change alters the flow it follows:',
        '',
        ...ranked.slice(0, MAX_RELATED).map(r => `- \`${r.test.name}\` (matched: ${r.matched.join(', ')})`),
    ];
}

/**
 * The text of the PR comment, or null when no advice applies: no UI file changed, or a
 * regression test changed with the UI.
 */
export function CoverageAdvice({ changed, tests, base }) {
    const ui = ExplorerUiPaths(changed);
    if (ui.length === 0 || RegressionTestPaths(changed).length > 0) return null;
    const ranked = ScoreTests(tests, KeywordsForPaths(ui));
    return [
        '## Regression test coverage',
        '',
        `This pull request changes ${ui.length} MJ Explorer UI file${ui.length === 1 ? '' : 's'} and no regression test.`,
        '',
        ...areaLines(UiAreas(ui)),
        '',
        ...relatedLines(ranked),
        '',
        'To add or update a test, use one of these on the branch:',
        '',
        '- In Claude Code, ask for a regression test for the branch. The `author-regression-test` skill proposes the tests and asks you to accept them.',
        `- Run \`bash .github/scripts/generate-regression-test.sh --base ${base}\`. An agent writes at most 2 tests with no questions and makes no commit.`,
        '',
        'This is advice. It does not block the merge. If the change has no effect that a user can see, no test is necessary.',
        '',
    ].join('\n');
}

function git(root, args) {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

function readTests(root) {
    const dir = join(root, TEST_DIR);
    return readdirSync(dir)
        .filter(IsRegressionTestFile)
        .map(name => TestSummary(posix.join(TEST_DIR, name), JSON.parse(readFileSync(join(dir, name), 'utf8'))));
}

function main() {
    const { values } = parseArgs({
        options: {
            base: { type: 'string', default: 'origin/next' },
            head: { type: 'string', default: 'HEAD' },
            out: { type: 'string' },
        },
    });
    const root = git(process.cwd(), ['rev-parse', '--show-toplevel']);
    const mergeBase = git(root, ['merge-base', values.base, values.head]);
    const changed = git(root, ['diff', '--name-only', mergeBase, values.head]).split('\n').filter(Boolean);
    const advice = CoverageAdvice({ changed, tests: readTests(root), base: values.base });
    if (advice === null) {
        console.error('check-regression-coverage: no advice (no UI change, or a regression test changed).');
        return;
    }
    if (values.out) {
        writeFileSync(values.out, advice);
        console.error(`check-regression-coverage: advice written to ${values.out}`);
    } else {
        process.stdout.write(advice);
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
