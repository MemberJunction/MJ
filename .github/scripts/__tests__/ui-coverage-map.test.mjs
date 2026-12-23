import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REG_DIR = join(REPO_ROOT, 'metadata-optional', 'regression-test');
const TESTS_DIR = join(REG_DIR, 'tests', 'regression');
const SUITE_FILE = join(REG_DIR, 'test-suites', '.regression-suite.json');
const COVERAGE_MAP_FILE = join(REG_DIR, 'ui-coverage-map.json');

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

const REQUIRED_ZERO_COVERAGE_APPS = [
    'Rubrics',
    'Notetaker',
    'Web Studio',
    'Appearance Studio',
    'Tour Studio',
    'Work Queue',
    'Scheduling',
    'Realtime Recordings',
    'Login Studio',
    'My Connected Accounts',
    'Agent Feedback',
    'Field Notes (Sample)',
];

const REQUIRED_DASHBOARD_RESOURCES = [
    'APIKeysResource',
    'AdminEgressGovernanceResource',
    'AdminLimitsResource',
    'AdminMetadataOverridesResource',
    'DashboardEditor',
    'HealthObservatoryResource',
    'TelephonyOperationsDashboard',
    'VideoStudioProductionsResource',
    'VideoStudioArchetypesResource',
    'VideoStudioBrandKitsResource',
    'RubricScalesDashboard',
    'RubricDriftResource',
    'ThemeManagerDashboard',
    'BrandKitsResource',
    'SplitTestsResource',
    'VisitorsResource',
    'PagesResource',
    'AdminAuthorizationsResource',
    'AdminDeveloperTools',
    'UserRoutines',
];

function loadTestsByIdPrefix() {
    const map = new Map();
    for (const file of readdirSync(TESTS_DIR)) {
        if (!file.startsWith('.') || !file.endsWith('.json')) continue;
        const record = JSON.parse(readFileSync(join(TESTS_DIR, file), 'utf8'));
        const name = record.fields.Name;
        const id = name.split(' - ')[0];
        map.set(id, { file, name, record });
    }
    return map;
}

describe('ui-coverage-map.json audit', () => {
    const coverageMap = JSON.parse(readFileSync(COVERAGE_MAP_FILE, 'utf8'));
    const suite = JSON.parse(readFileSync(SUITE_FILE, 'utf8'));
    const suiteMemberNames = new Set(
        suite.relatedEntities['MJ: Test Suite Tests'].map((m) =>
            m.fields.TestID.replace(/^@lookup:MJ: Tests\.Name=/, ''),
        ),
    );
    const testsById = loadTestsByIdPrefix();

    it('conforms to the WorldManifestUiCoverageEntry[] schema', () => {
        expect(Array.isArray(coverageMap)).toBe(true);
        expect(coverageMap.length).toBeGreaterThanOrEqual(32);
        for (const entry of coverageMap) {
            expect(typeof entry.AppName).toBe('string');
            expect(entry.AppName.trim().length).toBeGreaterThan(0);
            if (entry.DashboardOrResource !== undefined) {
                expect(typeof entry.DashboardOrResource).toBe('string');
                expect(entry.DashboardOrResource.trim().length).toBeGreaterThan(0);
            }
            expect(Array.isArray(entry.RequiredTestIds)).toBe(true);
            expect(entry.RequiredTestIds.length).toBeGreaterThan(0);
            for (const tid of entry.RequiredTestIds) {
                expect(typeof tid).toBe('string');
                expect(tid.trim().length).toBeGreaterThan(0);
            }
        }
    });

    it('maps all 12 previously zero-coverage applications', () => {
        const coveredApps = new Set(coverageMap.map((e) => e.AppName));
        for (const appName of REQUIRED_ZERO_COVERAGE_APPS) {
            expect(coveredApps.has(appName), `Missing app in ui-coverage-map.json: ${appName}`).toBe(true);
        }
    });

    it('maps all 20 uncovered dashboards and resources', () => {
        const coveredResources = new Set(coverageMap.map((e) => e.DashboardOrResource));
        for (const res of REQUIRED_DASHBOARD_RESOURCES) {
            expect(coveredResources.has(res), `Missing dashboard/resource in ui-coverage-map.json: ${res}`).toBe(true);
        }
    });

    it('resolves every RequiredTestIds entry to an active suite member with UUID-free judge criteria', () => {
        for (const entry of coverageMap) {
            for (const tid of entry.RequiredTestIds) {
                const test = testsById.get(tid);
                expect(test, `RequiredTestIds entry ${tid} has no test file`).toBeDefined();
                expect(suiteMemberNames.has(test.name), `${test.name} is not in .regression-suite.json`).toBe(true);

                const expected = JSON.parse(test.record.fields.ExpectedOutcomes);
                for (const criterion of expected.judgeValidationCriteria ?? []) {
                    expect(UUID_RE.test(criterion), `${tid} judgeValidationCriteria contains bare UUID: ${criterion}`).toBe(false);
                }
            }
        }
    });

    it('ensures T171-T180 and T190 all reference existing replay script files', () => {
        const targetIds = ['T171', 'T172', 'T173', 'T174', 'T175', 'T176', 'T177', 'T178', 'T179', 'T180', 'T190'];
        const newlyAuthored = new Set(['T171', 'T175', 'T177', 'T178', 'T179', 'T180', 'T190']);
        for (const tid of targetIds) {
            const test = testsById.get(tid);
            expect(test, `${tid} test file missing`).toBeDefined();
            const cfg = test.record.fields.Configuration;
            expect(typeof cfg.ReplayScript, `${tid} missing Configuration.ReplayScript`).toBe('string');
            const rel = cfg.ReplayScript.replace(/^@file:/, '');
            const fullPath = join(REG_DIR, 'tests', rel);
            expect(existsSync(fullPath), `${tid} replay script missing on disk: ${fullPath}`).toBe(true);
            if (newlyAuthored.has(tid)) {
                expect(cfg.needsLiveReplayVerify, `${tid} should flag needsLiveReplayVerify`).toBe(true);
            }
        }
    });
});
