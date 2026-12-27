/**
 * Pure helpers for the run plan: which tests a stack can run, from the Open Apps each test needs
 * and the status of each app in the stack. No file access happens here.
 */

const APP_TAG_PREFIX = 'app:';
const INSTALLED = 'installed';

/** The Open App names in a test's `Tags` field (one `app:<name>` tag for each app). */
export function AppsOfTags(tags) {
    return String(tags ?? '').split(',').map((tag) => tag.trim())
        .filter((tag) => tag.startsWith(APP_TAG_PREFIX)).map((tag) => tag.slice(APP_TAG_PREFIX.length));
}

function reasonOf(app) {
    if (!app) return 'not in the app list of this stack';
    if (app.Status === 'skipped') return `skipped: needs ${app.NeededApp ?? 'an app that is absent'}`;
    if (app.Status === 'no-client') return 'its client package is off';
    return `${app.Status} in the ${app.Step ?? 'install'} step`;
}

/**
 * Sorts tests (`{ Name, Apps, SuiteStatus, SkipReason }`) into the tests the stack can run and a
 * `NotRun` list of `{ Test, App, Reason }`. Tests whose suite membership status is not `Active`
 * go to `NotRun` regardless of `appsStatus`. Otherwise, a test runs when each app it needs has
 * the status `installed` (or when `appsStatus` is absent).
 */
export function PlanForStack(tests, appsStatus) {
    const byName = appsStatus ? new Map(appsStatus.Apps.map((app) => [app.Name, app])) : null;
    const plan = { Run: [], NotRun: [] };
    for (const test of tests) {
        if (test.SuiteStatus && test.SuiteStatus !== 'Active') {
            plan.NotRun.push({
                Test: test.Name,
                App: `suite:${test.SuiteStatus}`,
                Reason: test.SkipReason || `suite membership status is ${test.SuiteStatus}`,
            });
            continue;
        }
        if (!byName) {
            plan.Run.push(test);
            continue;
        }
        const absent = test.Apps.find((name) => byName.get(name)?.Status !== INSTALLED);
        if (absent === undefined) plan.Run.push(test);
        else plan.NotRun.push({ Test: test.Name, App: absent, Reason: reasonOf(byName.get(absent)) });
    }
    return plan;
}

/** One `{ App, Reason, Count }` row for each app of a `NotRun` list, in the order of the list. */
export function NotRunByApp(notRun) {
    const rows = new Map();
    for (const { App, Reason } of notRun) {
        const row = rows.get(App) ?? { App, Reason, Count: 0 };
        row.Count += 1;
        rows.set(App, row);
    }
    return [...rows.values()];
}

/** A message when the share of tests that can run is below `minShare`, else undefined. */
export function CoverProblem(runCount, notRunCount, minShare) {
    const total = runCount + notRunCount;
    if (total === 0 || runCount / total >= minShare) return undefined;
    const percent = (value) => `${Math.round(value * 100)}%`;
    return `Only ${runCount} of ${total} tests can run on this stack (${percent(runCount / total)}); the minimum is ${percent(minShare)}.`;
}
