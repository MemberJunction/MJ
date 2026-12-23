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
    'My Connected Accounts',
    'Field Notes (Sample)',
    // Standalone Realtime Recordings, Login Studio, and Agent Feedback apps are Deprecated;
    // their live surfaces are tested under Notetaker, Appearance Studio, and AI respectively.
    'AI',
];

const RELOCATED_DEPRECATED_SURFACES = [
    { TestId: 'REG-MJ-0201', AppName: 'Notetaker', DashboardOrResource: 'RealtimeRecordingsDashboard' },
    { TestId: 'REG-MJ-0202', AppName: 'Appearance Studio', DashboardOrResource: 'LoginStudioResource' },
    { TestId: 'REG-MJ-0204', AppName: 'AI', DashboardOrResource: 'ConversationFeedbackResource' },
];

const REQUIRED_DASHBOARD_RESOURCES = [
    'APIKeysResource',
    'AdminEgressGovernanceResource',
    'AdminLimitsResource',
    'AdminMetadataOverridesResource',
    'DashboardEditor',
    'HealthObservatoryResource',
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
    'AdminSystemDev',
    'UserRoutines',
];

/** Dashboards with no nav entry in shipped metadata/applications/*.json or Admin container sections (explicitly left uncovered). */
const UNREACHABLE_UNCOVERED_DASHBOARDS = [
    'TelephonyOperationsDashboard',
    'AdminDeveloperTools',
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
        expect(coverageMap.length).toBeGreaterThanOrEqual(31);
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

    it('maps all active previously zero-coverage applications and relocated deprecated surfaces', () => {
        const coveredApps = new Set(coverageMap.map((e) => e.AppName));
        for (const appName of REQUIRED_ZERO_COVERAGE_APPS) {
            expect(coveredApps.has(appName), `Missing app in ui-coverage-map.json: ${appName}`).toBe(true);
        }
        for (const surface of RELOCATED_DEPRECATED_SURFACES) {
            const match = coverageMap.find(
                (e) =>
                    e.AppName === surface.AppName &&
                    e.DashboardOrResource === surface.DashboardOrResource &&
                    e.RequiredTestIds.includes(surface.TestId),
            );
            expect(match, `Expected ${surface.TestId} mapped to ${surface.AppName} / ${surface.DashboardOrResource}`).toBeDefined();
        }
    });

    it('maps all reachable uncovered dashboards and keeps unreachable ones explicitly unmapped', () => {
        const coveredResources = new Set(coverageMap.map((e) => e.DashboardOrResource));
        for (const res of REQUIRED_DASHBOARD_RESOURCES) {
            expect(coveredResources.has(res), `Missing dashboard/resource in ui-coverage-map.json: ${res}`).toBe(true);
        }
        for (const res of UNREACHABLE_UNCOVERED_DASHBOARDS) {
            expect(coveredResources.has(res), `Unreachable dashboard should not be falsely mapped: ${res}`).toBe(false);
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

    it('keeps disabled Field Notes (Sample) check strict without an invented DashboardOrResource', () => {
        const fieldNotesEntry = coverageMap.find((e) => e.AppName === 'Field Notes (Sample)');
        expect(fieldNotesEntry).toBeDefined();
        expect(fieldNotesEntry.DashboardOrResource).toBeUndefined();
        const test = testsById.get('REG-MJ-0205');
        expect(test).toBeDefined();
        const expected = JSON.parse(test.record.fields.ExpectedOutcomes);
        expect(expected.judgeValidationCriteria.join(' ')).not.toMatch(/explicitly enabled/i);
        expect(expected.judgeValidationCriteria.join(' ')).toMatch(/absent/i);
    });

    it('keeps recorded replay scripts intact and leaves unrecorded tests on the LLM tier', () => {
        const recordedIds = ['T172', 'T173', 'T174', 'T176'];
        const unrecordedIds = ['T171', 'T175', 'T177', 'T178', 'T179', 'T180', 'T190'];
        for (const tid of recordedIds) {
            const test = testsById.get(tid);
            expect(test, `${tid} test file missing`).toBeDefined();
            const cfg = test.record.fields.Configuration;
            expect(typeof cfg.ReplayScript, `${tid} missing Configuration.ReplayScript`).toBe('string');
            const rel = cfg.ReplayScript.replace(/^@file:/, '');
            const fullPath = join(REG_DIR, 'tests', rel);
            expect(existsSync(fullPath), `${tid} replay script missing on disk: ${fullPath}`).toBe(true);
        }
        for (const tid of unrecordedIds) {
            const test = testsById.get(tid);
            expect(test, `${tid} test file missing`).toBeDefined();
            const cfg = test.record.fields.Configuration;
            expect(cfg.ReplayScript, `${tid} should stay on the LLM tier until recorded live`).toBeUndefined();
            expect(cfg.needsLiveReplayVerify, `${tid} should not carry unused needsLiveReplayVerify flag`).toBeUndefined();
        }
    });
});
