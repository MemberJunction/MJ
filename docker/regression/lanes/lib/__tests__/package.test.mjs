import { describe, it, expect } from 'vitest';
import { TestSummary, BrowserErrors, ScreenshotFolder, StepsMarkdown, HealthWindow, FirstError, BuildIssue, StackSection, MissingDriverClasses, ExplorerBundleSection } from '../package.mjs';

const TEST_FILE = {
    fields: {
        Name: 'T025 - Discard Unsaved Edit',
        Priority: 'P1',
        Tags: 'crud, forms',
        InputDefinition: JSON.stringify({
            goal: 'Open a meeting, edit Location Text, discard.',
            startUrl: '/app/data-explorer',
            auth: { bindings: [{ domains: ['localhost'], method: { Type: 'APIKey', Key: 'cu-t025@regression.test', HeaderName: 'X-MJ-Dev-User' } }] },
        }),
        ExpectedOutcomes: JSON.stringify({ maxSteps: 40, judgeValidationCriteria: ['The field was edited then discarded', 'No crash pages'] }),
    },
};

describe('TestSummary', () => {
    it('reads the goal, start path, criteria and user from a test file', () => {
        expect(TestSummary(TEST_FILE)).toEqual({
            name: 'T025 - Discard Unsaved Edit',
            number: 'T025',
            goal: 'Open a meeting, edit Location Text, discard.',
            startUrl: '/app/data-explorer',
            criteria: ['The field was edited then discarded', 'No crash pages'],
            maxSteps: 40,
            user: 'cu-t025@regression.test',
            priority: 'P1',
            tags: ['crud', 'forms'],
        });
    });

    it('reads InputDefinition and ExpectedOutcomes when they are objects', () => {
        const file = { fields: { Name: 'T001 - Login', InputDefinition: { goal: 'g', startUrl: '' }, ExpectedOutcomes: {} } };
        const summary = TestSummary(file);
        expect(summary.goal).toBe('g');
        expect(summary.criteria).toEqual([]);
        expect(summary.user).toBeUndefined();
        expect(summary.tags).toEqual([]);
    });

    it('reads tags that are a list', () => {
        const file = { fields: { Name: 'T001 - Login', Tags: ['a', 'b'], InputDefinition: {}, ExpectedOutcomes: {} } };
        expect(TestSummary(file).tags).toEqual(['a', 'b']);
    });
});

describe('BrowserErrors', () => {
    const log = [
        '[ComputerUseTestDriver] [T025] Step 1 — browser diagnostics: console.error: [Auth] no catalog | console.error: [Auth] no design',
        '[ComputerUseTestDriver] [T036] Step 2 — browser diagnostics: console.error: other test',
        '[ComputerUseTestDriver] [T025] Step 5 — browser diagnostics: console.error: Failed to load resource: 400 (Bad Request) | console.error: [GraphQL] Cannot query field "MeetingDurationMinutes"',
        '[ComputerUseTestDriver] [T025] Step 6 — judge verdict: Done=false',
    ].join('\n');

    it('gives the browser messages of one test, by step', () => {
        expect(BrowserErrors(log, 'T025')).toEqual([
            { step: 1, messages: ['console.error: [Auth] no catalog', 'console.error: [Auth] no design'] },
            { step: 5, messages: ['console.error: Failed to load resource: 400 (Bad Request)', 'console.error: [GraphQL] Cannot query field "MeetingDurationMinutes"'] },
        ]);
    });

    it('returns an empty list when the test has no browser message', () => {
        expect(BrowserErrors(log, 'T001')).toEqual([]);
    });
});

describe('ScreenshotFolder', () => {
    it('is the test name with each space as an underscore', () => {
        expect(ScreenshotFolder('T025 - Discard Unsaved Edit')).toBe('T025_-_Discard_Unsaved_Edit');
    });

    it('replaces commas, colons, and slashes with underscores to match extract-screenshots.cjs', () => {
        expect(ScreenshotFolder('T171 - MJ Meet Diagnostics Drawer, E2EE Banner, and Keyboard Shortcuts'))
            .toBe('T171_-_MJ_Meet_Diagnostics_Drawer__E2EE_Banner__and_Keyboard_Shortcuts');
        expect(ScreenshotFolder('T175 - MJ Meet Instant Meet Now, External Guest /meet/:code, Waiting Room and Moderation'))
            .toBe('T175_-_MJ_Meet_Instant_Meet_Now__External_Guest__meet__code__Waiting_Room_and_Moderation');
    });
});

describe('StepsMarkdown', () => {
    it('lists each step with its page, actions and reasoning', () => {
        const text = StepsMarkdown('Run 2', [
            { step: 1, url: 'http://localhost:4200/a', reasoning: 'Type the filter.', actions: [{ type: 'Type', text: 'Rodriguez' }] },
            { step: 2, url: 'http://localhost:4200/a', reasoning: 'Apply it.', actions: [{ type: 'Keypress', key: 'Enter' }, { type: 'Wait' }] },
        ]);
        expect(text).toContain('## Run 2');
        expect(text).toContain('1. On `http://localhost:4200/a`: Type {"text":"Rodriguez"}');
        expect(text).toContain('   Reasoning: Type the filter.');
        expect(text).toContain('2. On `http://localhost:4200/a`: Keypress {"key":"Enter"}; Wait');
    });

    it('says so when a run has no step data', () => {
        expect(StepsMarkdown('Run 1', [])).toContain('No step data for this run.');
    });
});

describe('HealthWindow', () => {
    it('keeps the probes and failures between the start and the end of the test', () => {
        const health = {
            summary: { total: 3 },
            probes: [{ timestamp: '2026-11-30T16:40:00Z', ok: true }, { timestamp: '2026-11-30T16:41:00Z', ok: true }, { timestamp: '2026-11-30T16:50:00Z', ok: true }],
            failures: [{ timestamp: '2026-11-30T16:41:30Z', error: 'x' }, { timestamp: '2026-11-30T17:00:00Z', error: 'y' }],
        };
        expect(HealthWindow(health, '2026-11-30T16:40:30Z', '2026-11-30T16:42:00Z')).toEqual({
            from: '2026-11-30T16:40:30Z',
            to: '2026-11-30T16:42:00Z',
            probes: [{ timestamp: '2026-11-30T16:41:00Z', ok: true }],
            failures: [{ timestamp: '2026-11-30T16:41:30Z', error: 'x' }],
        });
    });
});

describe('FirstError', () => {
    const noise = { step: 1, messages: ['console.error: [Auth] Could not load the provider catalog'] };

    it('prefers a failed request or GraphQL error in the browser', () => {
        const browser = [noise, { step: 5, messages: ['console.error: Failed to load resource: 400', 'console.error: [GraphQL] ExecuteGQL error caught: Cannot query field "X"'] }];
        expect(FirstError(browser, ['ERROR something on the server'], [])).toEqual({ source: 'browser, step 5', text: 'console.error: [GraphQL] ExecuteGQL error caught: Cannot query field "X"' });
    });

    it('uses the first server error line when the browser has only known noise', () => {
        expect(FirstError([noise], ['info ok', '2026 ERROR: Invalid column name Foo'], [])).toEqual({ source: 'server log', text: '2026 ERROR: Invalid column name Foo' });
    });

    it('uses the first critical finding of the bundle when there is no other error', () => {
        const findings = [{ severity: 'warning', title: 'slow' }, { severity: 'critical', title: 'N+1 SQL', summary: '34 times' }];
        expect(FirstError([], [], findings)).toEqual({ source: 'diagnostic bundle finding', text: 'N+1 SQL: 34 times' });
    });

    it('returns undefined when nothing was found', () => {
        expect(FirstError([], ['info ok'], [])).toBeUndefined();
    });
});

describe('BuildIssue', () => {
    const input = {
        test: TestSummary(TEST_FILE),
        version: { commit: '9c8b56cafc', appVersion: '6.2.2', runId: '20261130-1635-9c8b56ca' },
        runs: [{ label: 'Run 1', reason: 'first reason', steps: 9 }, { label: 'Run 2', reason: 'second reason', steps: 11 }],
        firstError: { source: 'browser, step 5', text: 'Cannot query field "MeetingDurationMinutes"' },
        browserErrors: [{ step: 5, messages: ['a', 'b'] }],
        bundle: { present: true, findings: [{ severity: 'critical', title: 'N+1 SQL' }] },
        files: ['issue.md', 'steps.md', 'bundle.mjdiag'],
    };

    it('holds the goal, both results, the first error, the version and the file list', () => {
        const text = BuildIssue(input);
        expect(text).toContain('# Regression test failed two times: T025 - Discard Unsaved Edit');
        expect(text).toContain('Open a meeting, edit Location Text, discard.');
        expect(text).toContain('- The field was edited then discarded');
        expect(text).toContain('- Run 1 (9 steps): first reason');
        expect(text).toContain('- Run 2 (11 steps): second reason');
        expect(text).toContain('Source: browser, step 5');
        expect(text).toContain('Cannot query field "MeetingDurationMinutes"');
        expect(text).toContain('9c8b56cafc');
        expect(text).toContain('MJ 6.2.2');
        expect(text).toContain('- `bundle.mjdiag`');
        expect(text).toContain('critical: N+1 SQL');
        expect(text).toContain('cu-t025@regression.test');
    });

    it('says why when there is no bundle and no error', () => {
        const text = BuildIssue({ ...input, firstError: undefined, bundle: { present: false, reason: 'the session did not start' } });
        expect(text).toContain('No diagnostic bundle: the session did not start');
        expect(text).toContain('No error was found in the browser messages, the server log or the bundle.');
    });
});

describe('StackSection', () => {
    const stack = {
        OpenApps: [
            { Name: 'mj-committees', Version: '1.5.0', Status: 'Active', Packages: [{ Name: '@mj-biz-apps/committees-server', Version: '1.5.0' }] },
            { Name: 'mj-tasks', Version: '1.13.0', Status: 'Active', Packages: [{ Name: '@mj-biz-apps/tasks-ng', Version: '1.14.0' }, { Name: '@mj-biz-apps/tasks-x', Version: null }] },
        ],
    };

    it('lists each Open App with its database version', () => {
        const text = StackSection(stack).join('\n');
        expect(text).toContain('- `mj-committees` 1.5.0 (Active)');
        expect(text).toContain('- `mj-tasks` 1.13.0 (Active)');
    });

    it('names a package whose installed version is not the database version', () => {
        const text = StackSection(stack).join('\n');
        expect(text).toContain('package `@mj-biz-apps/tasks-ng` is 1.14.0');
        expect(text).not.toContain('committees-server');
    });

    it('names a package that is not installed', () => {
        expect(StackSection(stack).join('\n')).toContain('`@mj-biz-apps/tasks-x` is not installed');
    });

    it('says so when there are no stack facts', () => {
        expect(StackSection(undefined)).toEqual(['No stack facts were collected.']);
    });
});

describe('MissingDriverClasses', () => {
    it('gives each driver class that the browser could not find, one time', () => {
        const errors = [
            { step: 1, messages: ['console.error: Unable to find resource registration for driver class: HomeDashboard', '…'] },
            { step: 3, messages: ['console.error: Unable to find resource registration for driver class: DataExplorerResource'] },
            { step: 4, messages: ['console.error: Unable to find resource registration for driver class: HomeDashboard', 'console.error: other'] },
        ];
        expect(MissingDriverClasses(errors)).toEqual(['HomeDashboard', 'DataExplorerResource']);
    });

    it('gives nothing when no class is missing', () => {
        expect(MissingDriverClasses([{ step: 1, messages: ['console.error: other'] }])).toEqual([]);
    });
});

describe('ExplorerBundleSection', () => {
    it('says that the build removed a class that only the lazy map names', () => {
        const text = ExplorerBundleSection([{ DriverClass: 'DataExplorerResource', Files: ['chunk-A.js'] }]).join('\n');
        expect(text).toContain('`DataExplorerResource`: in 1 file (`chunk-A.js`)');
        expect(text).toContain('not in the built Explorer');
    });

    it('lists the files of a class that is in the bundle', () => {
        const text = ExplorerBundleSection([{ DriverClass: 'HomeDashboard', Files: ['chunk-A.js', 'chunk-B.js'] }]).join('\n');
        expect(text).toContain('`HomeDashboard`: in 2 files (`chunk-A.js`, `chunk-B.js`)');
    });

    it('gives the reason when the bundle could not be read', () => {
        expect(ExplorerBundleSection([{ DriverClass: 'X', Error: 'no container' }]).join('\n')).toContain('`X`: not checked (no container)');
    });

    it('gives no lines when no class was checked', () => {
        expect(ExplorerBundleSection([])).toEqual([]);
        expect(ExplorerBundleSection(undefined)).toEqual([]);
    });
});
