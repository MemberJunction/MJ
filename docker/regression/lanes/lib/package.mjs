/**
 * Pure helpers for the failure package of a test that failed two times with the model.
 * No file access happens here.
 */

import { TEST_ID_PATTERN } from '../../scripts/lib/test-names.cjs';

const BROWSER_LINE = new RegExp(`\\[(${TEST_ID_PATTERN})\\] Step (\\d+) — browser diagnostics: (.*)$`, 'gm');
const BROWSER_NOISE = /\[Auth\] Could not load/;
const SERVER_ERROR = /\bERROR\b|Error:|Exception/;

function parsed(value) {
    return typeof value === 'string' ? JSON.parse(value) : (value ?? {});
}

function tagsOf(value) {
    if (Array.isArray(value)) return value;
    return typeof value === 'string' ? value.split(',').map((tag) => tag.trim()).filter(Boolean) : [];
}

/** The facts of a test that a reader of the failure package needs, from its test file. */
export function TestSummary(testFile) {
    const fields = testFile.fields;
    const input = parsed(fields.InputDefinition);
    const expected = parsed(fields.ExpectedOutcomes);
    return {
        name: fields.Name,
        number: fields.Name.split(' ')[0],
        goal: input.goal,
        startUrl: input.startUrl,
        criteria: expected.judgeValidationCriteria ?? [],
        maxSteps: expected.maxSteps,
        user: input.auth?.bindings?.[0]?.method?.Key,
        priority: fields.Priority,
        tags: tagsOf(fields.Tags),
    };
}

/** The browser console errors and failed requests of one test in a test-runner log, by step. */
export function BrowserErrors(logText, testNumber) {
    return [...logText.matchAll(BROWSER_LINE)]
        .filter(([, number]) => number === testNumber)
        .map(([, , step, messages]) => ({ step: Number(step), messages: messages.split(' | ').map((m) => m.trim()) }));
}

/** The folder of a test's screenshots and step data inside a run folder. */
export function ScreenshotFolder(testName) {
    return testName.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function actionText(action) {
    const { type, ...rest } = action;
    return Object.keys(rest).length > 0 ? `${type} ${JSON.stringify(rest)}` : type;
}

/** The steps of one run as a numbered list. `steps` is the content of the run's `steps.json`. */
export function StepsMarkdown(label, steps) {
    if (steps.length === 0) return `## ${label}\n\nNo step data for this run.\n`;
    const lines = steps.flatMap((step) => [
        `${step.step}. On \`${step.url}\`: ${(step.actions ?? []).map(actionText).join('; ') || 'no action'}`,
        `   Reasoning: ${step.reasoning ?? ''}`,
    ]);
    return `## ${label}\n\n${lines.join('\n')}\n`;
}

/** The health monitor probes and failures between two times (ISO text). */
export function HealthWindow(health, from, to) {
    const inWindow = (entry) => entry.timestamp >= from && entry.timestamp <= to;
    return { from, to, probes: (health.probes ?? []).filter(inWindow), failures: (health.failures ?? []).filter(inWindow) };
}

function firstBrowserError(browserErrors) {
    for (const { step, messages } of browserErrors) {
        const real = messages.filter((m) => !BROWSER_NOISE.test(m));
        if (real.length > 0) {
            return { source: `browser, step ${step}`, text: real.find((m) => m.includes('GraphQL')) ?? real[0] };
        }
    }
    return undefined;
}

/** The most useful first error: from the browser, then the server log, then the bundle findings. */
export function FirstError(browserErrors, serverLogLines, findings) {
    const browser = firstBrowserError(browserErrors);
    if (browser) return browser;
    const serverLine = serverLogLines.find((line) => SERVER_ERROR.test(line));
    if (serverLine) return { source: 'server log', text: serverLine };
    const finding = findings.find((f) => f.severity === 'critical');
    return finding ? { source: 'diagnostic bundle finding', text: `${finding.title}: ${finding.summary}` } : undefined;
}

function bundleSection(bundle) {
    if (!bundle.present) return [`No diagnostic bundle: ${bundle.reason}`];
    const findings = (bundle.findings ?? []).map((f) => `- ${f.severity}: ${f.title}`);
    return ['`bundle.mjdiag` holds the server traces, SQL and logs of run 2 for the user of this test.', ...(findings.length > 0 ? ['', 'Findings:', '', ...findings] : [])];
}

/** The text of `issue.md`, the file a person or an agent reads first. */
/** Lines for the Open Apps of the stack: the database version, and each package that does not match it. */
export function StackSection(stack) {
    if (!stack?.OpenApps?.length) return ['No stack facts were collected.'];
    return stack.OpenApps.flatMap((app) => [
        `- \`${app.Name}\` ${app.Version} (${app.Status})`,
        ...(app.Packages ?? [])
            .filter((p) => p.Version !== app.Version)
            .map((p) => `  - package \`${p.Name}\` is ${p.Version ? p.Version : 'not installed'}`),
    ]);
}

const MISSING_DRIVER = /Unable to find resource registration for driver class: ([\w$]+)/;

/** The driver classes that the browser could not find a registration for, in the order of the messages. */
export function MissingDriverClasses(browserErrors) {
    const names = browserErrors.flatMap((e) => e.messages).map((m) => m.match(MISSING_DRIVER)?.[1]).filter(Boolean);
    return [...new Set(names)];
}

/**
 * Lines for the check of the built Explorer files, one for each missing driver class.
 * A class that is in the build shows in two files or more: the lazy load map and the chunk of the class.
 */
export function ExplorerBundleSection(checks) {
    return (checks ?? []).map((check) => {
        if (check.Error) return `- \`${check.DriverClass}\`: not checked (${check.Error})`;
        const files = check.Files.map((f) => `\`${f}\``).join(', ');
        const count = `in ${check.Files.length} file${check.Files.length === 1 ? '' : 's'}${files ? ` (${files})` : ''}`;
        const removed = check.Files.length < 2
            ? '. The class is not in the built Explorer: only the lazy load map names it, so the production build removed the class or did not bundle its package.'
            : '';
        return `- \`${check.DriverClass}\`: ${count}${removed}`;
    });
}

export function BuildIssue({ test, version, runs, firstError, browserErrors, bundle, stack, explorerBundle, files }) {
    const errorLines = firstError
        ? [`Source: ${firstError.source}`, '', '```', firstError.text, '```']
        : ['No error was found in the browser messages, the server log or the bundle.'];
    return [
        `# Regression test failed two times: ${test.name}`,
        '',
        `Priority ${test.priority ?? 'not set'}. Test user \`${test.user ?? 'not set'}\`. Start path \`${test.startUrl || '/'}\`.`,
        '',
        '## Goal',
        '',
        test.goal,
        '',
        '## Criteria',
        '',
        ...test.criteria.map((c) => `- ${c}`),
        '',
        '## Results',
        '',
        ...runs.map((run) => `- ${run.label} (${run.steps} steps): ${run.reason}`),
        '',
        '## First error',
        '',
        ...errorLines,
        '',
        '## Browser messages by step',
        '',
        ...(browserErrors.length > 0 ? browserErrors.flatMap((e) => e.messages.map((m) => `- Step ${e.step}: ${m}`)) : ['None.']),
        '',
        '## Diagnostic bundle',
        '',
        ...bundleSection(bundle),
        '',
        '## Version',
        '',
        `Commit ${version.commit}, MJ ${version.appVersion}, LLM lane run ${version.runId}.`,
        '',
        '## Open Apps in the stack',
        '',
        'The version in the database, and each app package in the image with another version:',
        '',
        ...StackSection(stack),
        '',
        ...(explorerBundle?.length ? ['## Driver classes in the built Explorer', '', 'The built Explorer files that hold the name of each class the browser could not find:', '', ...ExplorerBundleSection(explorerBundle), ''] : []),
        '## Steps to reproduce',
        '',
        `Log in as the test user, open the start path and follow \`steps.md\`.`,
        '',
        '## Files',
        '',
        ...files.map((f) => `- \`${f}\``),
        '',
    ].join('\n');
}
