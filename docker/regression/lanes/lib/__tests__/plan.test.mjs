import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppsOfTags, PlanForStack, NotRunByApp, CoverProblem } from '../plan.mjs';
import { ReadTests } from '../files.mjs';

const TESTS = [
    { Name: 'T001 - Login', Apps: [] },
    { Name: 'T011 - Create Meeting', Apps: ['mj-committees'] },
    { Name: 'T157 - Membership Section', Apps: ['more-cheese-demo', 'mj-bizapps-common'] },
    { Name: 'T159 - Open Issue', Apps: ['mj-bizapps-issues'] },
    { Name: 'T160 - Sonar Score', Apps: ['mj-bizapps-sonar'] },
];
const STATUS = {
    Apps: [
        { Name: 'mj-bizapps-common', Status: 'installed' },
        { Name: 'mj-bizapps-issues', Status: 'installed' },
        { Name: 'mj-committees', Status: 'failed', Step: 'database', Error: 'x' },
        { Name: 'more-cheese-demo', Status: 'skipped', Step: 'database', NeededApp: 'mj-committees' },
        { Name: 'mj-bizapps-sonar', Status: 'no-client', Step: 'import-check' },
    ],
};

describe('AppsOfTags', () => {
    it('returns the app names of the app tags', () => {
        expect(AppsOfTags('P1, regression,app:mj-committees , app:more-cheese-demo')).toEqual(['mj-committees', 'more-cheese-demo']);
        expect(AppsOfTags('P1,regression')).toEqual([]);
        expect(AppsOfTags(undefined)).toEqual([]);
    });
});

describe('PlanForStack', () => {
    it('runs every test when the stack gives no app status', () => {
        expect(PlanForStack(TESTS, undefined)).toEqual({ Run: TESTS, NotRun: [] });
    });

    it('runs a core test and a test whose apps are all installed', () => {
        expect(PlanForStack(TESTS, STATUS).Run.map((t) => t.Name)).toEqual(['T001 - Login', 'T159 - Open Issue']);
    });

    it('gives the first absent app and the reason for a test that is not run', () => {
        expect(PlanForStack(TESTS, STATUS).NotRun).toEqual([
            { Test: 'T011 - Create Meeting', App: 'mj-committees', Reason: 'failed in the database step' },
            { Test: 'T157 - Membership Section', App: 'more-cheese-demo', Reason: 'skipped: needs mj-committees' },
            { Test: 'T160 - Sonar Score', App: 'mj-bizapps-sonar', Reason: 'its client package is off' },
        ]);
    });

    it('does not run a test whose app is not in the stack', () => {
        const plan = PlanForStack([{ Name: 'T200 - Orders', Apps: ['mj-bizapps-orders'] }], STATUS);
        expect(plan.NotRun).toEqual([{ Test: 'T200 - Orders', App: 'mj-bizapps-orders', Reason: 'not in the app list of this stack' }]);
    });

    it('puts tests with non-Active suite status into NotRun even without appsStatus', () => {
        const plan = PlanForStack([
            { Name: 'T001 - Login', Apps: [], SuiteStatus: 'Active' },
            { Name: 'T171 - MJ Meet', Apps: [], SuiteStatus: 'Skip', SkipReason: 'requires LiveKit media server' },
            { Name: 'T175 - Guest Meet', Apps: [], SuiteStatus: 'Disabled' },
        ], undefined);
        expect(plan.Run.map((t) => t.Name)).toEqual(['T001 - Login']);
        expect(plan.NotRun).toEqual([
            { Test: 'T171 - MJ Meet', App: 'suite:Skip', Reason: 'requires LiveKit media server' },
            { Test: 'T175 - Guest Meet', App: 'suite:Disabled', Reason: 'suite membership status is Disabled' },
        ]);
    });
});

describe('NotRunByApp', () => {
    it('counts the tests of each app', () => {
        const notRun = [
            { Test: 'a', App: 'mj-committees', Reason: 'failed in the database step' },
            { Test: 'b', App: 'mj-committees', Reason: 'failed in the database step' },
            { Test: 'c', App: 'more-cheese-demo', Reason: 'skipped: needs mj-committees' },
        ];
        expect(NotRunByApp(notRun)).toEqual([
            { App: 'mj-committees', Reason: 'failed in the database step', Count: 2 },
            { App: 'more-cheese-demo', Reason: 'skipped: needs mj-committees', Count: 1 },
        ]);
    });
});

describe('CoverProblem', () => {
    it('is empty when enough of the tests run', () => {
        expect(CoverProblem(60, 40, 0.5)).toBeUndefined();
        expect(CoverProblem(0, 0, 0.5)).toBeUndefined();
    });

    it('names the share when too few tests run', () => {
        expect(CoverProblem(40, 60, 0.5)).toBe('Only 40 of 100 tests can run on this stack (40%); the minimum is 50%.');
    });
});

describe('ReadTests suite membership status', () => {
    it('reads Status and skipReason from .regression-suite.json and feeds PlanForStack', () => {
        const root = mkdtempSync(join(tmpdir(), 'mj-plan-suite-'));
        try {
            const testsDir = join(root, 'metadata-optional/regression-test/tests/regression');
            const suitesDir = join(root, 'metadata-optional/regression-test/test-suites');
            mkdirSync(testsDir, { recursive: true });
            mkdirSync(suitesDir, { recursive: true });
            writeFileSync(join(testsDir, '.T001-login.json'), JSON.stringify({
                fields: { Name: 'T001 - Login', Tags: 'P0,regression', Configuration: {} },
            }));
            writeFileSync(join(testsDir, '.T171-meet.json'), JSON.stringify({
                fields: { Name: 'T171 - MJ Meet', Tags: 'P1,regression,mj-meet', Configuration: {} },
            }));
            writeFileSync(join(suitesDir, '.regression-suite.json'), JSON.stringify({
                relatedEntities: {
                    'MJ: Test Suite Tests': [
                        { fields: { TestID: '@lookup:MJ: Tests.Name=T001 - Login', Status: 'Active' } },
                        { fields: { TestID: '@lookup:MJ: Tests.Name=T171 - MJ Meet', Status: 'Skip', Configuration: { skipReason: 'Requires LiveKit' } } },
                    ],
                },
            }));

            const tests = ReadTests(root);
            const plan = PlanForStack(tests, undefined);
            expect(plan.Run.map((t) => t.Name)).toEqual(['T001 - Login']);
            expect(plan.NotRun).toEqual([
                { Test: 'T171 - MJ Meet', App: 'suite:Skip', Reason: 'Requires LiveKit' },
            ]);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
