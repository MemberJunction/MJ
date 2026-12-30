import { describe, it, expect } from 'vitest';
import { LoadDagManifest, ResolveExecutionPlan } from '../release-certification/dag.mjs';
import {
    AssertIsolatedDatabaseName,
    EvaluateReleaseScorecard,
    RenderScorecardMarkdown,
} from '../release-certification/scorecard.mjs';
import {
    BuildSanitizedSubprocessEnv,
    DetectDiagnosticReasons,
    EvaluateHarnessTierReceipt,
    EvaluatePlaywrightJsonReport,
    ParseCliArgs,
    ParseDownstreamTestOutput,
    ParseIntegrationSuiteSummary,
} from '../release-certification/certify.mjs';

function makeHealthyLayers() {
    return {
        bootstrapDualDb: { status: 'passed', executed: 2, passed: 2, failed: 0, skipped: 0, durationMs: 30_000 },
        layer1Unit: { status: 'passed', executed: 100, passed: 100, failed: 0, skipped: 0, durationMs: 15_000 },
        layer2SqlServer: { status: 'passed', executed: 204, passed: 204, failed: 0, skipped: 0, durationMs: 35_000 },
        layer2PostgreSql: { status: 'passed', executed: 204, passed: 204, failed: 0, skipped: 0, durationMs: 35_000 },
        layer2SecurityChecks: {
            status: 'passed',
            executed: 33,
            passed: 33,
            failed: 0,
            skipped: 0,
            durationMs: 5_000,
            coverage: { tiersRun: ['world', 'db', 'live-api'], executedFiles: 31, totalRegisteredFiles: 31, missingFiles: [] },
        },
        layer3Browser: { status: 'passed', executed: 12, passed: 12, failed: 0, skipped: 0, durationMs: 5_000, missingRequiredSpecs: [] },
    };
}

describe('Release Certification DAG & Non-Compensatory Scorecard (v2.2)', () => {
    it('topologically orders the authoritative 7-layer BizApps DAG + more-cheese with zero cycles', () => {
        const manifest = LoadDagManifest();
        const plan = ResolveExecutionPlan(manifest);
        const indexOf = (id) => plan.findIndex((n) => n.id === id);

        expect(indexOf('mj')).toBe(0);
        expect(indexOf('bizapps-common')).toBeLessThan(indexOf('bizapps-tasks'));
        expect(indexOf('bizapps-tasks')).toBeLessThan(indexOf('bizapps-accounting'));
        expect(indexOf('bizapps-accounting')).toBeLessThan(indexOf('bizapps-orders'));
        expect(indexOf('bizapps-orders')).toBeLessThan(indexOf('bizapps-contracts'));
        expect(indexOf('bizapps-contracts')).toBeLessThan(indexOf('bizapps-sales'));
        expect(indexOf('bizapps-sales')).toBeLessThan(indexOf('bizapps-marketing'));
        expect(indexOf('bizapps-orders')).toBeLessThan(indexOf('more-cheese'));
    });

    it('rejects cyclic DAG manifests and shared database names', () => {
        expect(() => ResolveExecutionPlan({ nodes: [{ id: 'a', layer: 1, dependsOn: ['b'] }, { id: 'b', layer: 2, dependsOn: ['a'] }] })).toThrow(/Cycle detected/);
        expect(() => AssertIsolatedDatabaseName('MJ_DEV')).toThrow(/shared\/system/);
        expect(() => AssertIsolatedDatabaseName('MJ_AN_DEV_100_M4Max')).toThrow(/shared\/system/);
        expect(AssertIsolatedDatabaseName('MJ_RelCert_M4')).toBe('MJ_RelCert_M4');
    });

    it('emits PASS + releaseClearance=true + L4-Release-Certified ONLY when all mandatory layers AND all expected DAG nodes pass', () => {
        const scorecard = EvaluateReleaseScorecard({
            certificationScope: 'full',
            expectedDagAppIds: ['mj', 'more-cheese'],
            candidate: { sha: 'abc1234', branch: 'feat/test' },
            totalDurationMs: 125_000,
            dbParity: { sqlEntityCount: 596, pgEntityCount: 596, entityCountDelta: 0, pgRlsPolicyCount: 70, pgUnexpectedFailures: 0 },
            layers: makeHealthyLayers(),
            dagApps: [
                { id: 'mj', layer: 0, status: 'passed', manifestValid: true, migrationParity: { sqlMigrations: 271, pgMigrations: 292, pgParityGap: false } },
                { id: 'more-cheese', layer: 8, status: 'passed', manifestValid: true, unit: { executed: 46, passed: 46, failed: 0 }, migrationParity: { sqlMigrations: 15, pgMigrations: 15, pgParityGap: false } },
            ],
        });

        expect(scorecard.verdict).toBe('PASS');
        expect(scorecard.releaseClearance).toBe(true);
        expect(scorecard.readinessLevel).toBe('L4-Release-Certified');
        expect(RenderScorecardMarkdown(scorecard)).toContain('**`PASS`**');
    });

    it('rejects negative counts, malformed receipts, and contradictory earlier summaries (Astra R2-08)', () => {
        const layers = makeHealthyLayers();
        layers.layer2SqlServer = { status: 'passed', executed: 3, passed: 5, failed: -2, skipped: 0 };
        const scorecard = EvaluateReleaseScorecard({
            certificationScope: 'full',
            expectedDagAppIds: ['mj'],
            dbParity: { sqlEntityCount: 596, pgEntityCount: 596, entityCountDelta: 0, pgUnexpectedFailures: 0 },
            layers,
            dagApps: [{ id: 'mj', layer: 0, status: 'passed', manifestValid: true, migrationParity: { sqlMigrations: 271, pgMigrations: 292, pgParityGap: false } }],
        });
        expect(scorecard.verdict).toBe('HOLD');

        const parsed = ParseIntegrationSuiteSummary('10 passed, 0 failed\nFinal summary: 8 passed, 2 failed, 0 skipped', true);
        expect(parsed.status).toBe('failed');
        expect(parsed.failed).toBe(2);
    });

    it('rejects empty DAG, omitted profile nodes, and narrowed --apps selections (Astra R2-04)', () => {
        const reasons = DetectDiagnosticReasons({ apps: ['mj', 'more-cheese'] }, ['mj', 'bizapps-common', 'more-cheese']);
        expect(reasons.some((r) => r.includes('--apps'))).toBe(true);

        const emptyScorecard = EvaluateReleaseScorecard({
            certificationScope: 'full',
            expectedDagAppIds: ['mj', 'bizapps-common'],
            dbParity: { sqlEntityCount: 596, pgEntityCount: 596, entityCountDelta: 0, pgUnexpectedFailures: 0 },
            layers: makeHealthyLayers(),
            dagApps: [],
        });
        expect(emptyScorecard.verdict).toBe('HOLD');
        expect(emptyScorecard.releaseClearance).toBe(false);
    });

    it('fails closed on missing security-harness coverage receipt in full certification (Astra R2-03)', () => {
        const layers = makeHealthyLayers();
        layers.layer2SecurityChecks.coverage = null;
        const scorecard = EvaluateReleaseScorecard({
            certificationScope: 'full',
            expectedDagAppIds: ['mj'],
            dbParity: { sqlEntityCount: 596, pgEntityCount: 596, entityCountDelta: 0, pgUnexpectedFailures: 0 },
            layers,
            dagApps: [{ id: 'mj', layer: 0, status: 'passed', manifestValid: true, migrationParity: { sqlMigrations: 271, pgMigrations: 292, pgParityGap: false } }],
        });
        expect(scorecard.verdict).toBe('HOLD');
    });

    it('parses real downstream test receipts and rejects fabricated/zero-test output (Astra R2-06)', () => {
        const ok = ParseDownstreamTestOutput('Tests  42 passed (42)\nTests  18 passed (18)', '', true);
        expect(ok.malformedReceipt).toBe(false);
        expect(ok.passed).toBe(60);
        expect(ok.failed).toBe(0);

        const zero = ParseDownstreamTestOutput('No tests found', '', true);
        expect(zero.malformedReceipt).toBe(true);
        expect(zero.passed).toBe(0);
    });

    it('flags completely skipped required Playwright spec as missingRequiredSpecs (Astra R2-09)', () => {
        const fakeReport = JSON.stringify({
            suites: [
                { file: 'omnibar.spec.ts', specs: [{ tests: [{ results: [{ status: 'passed' }] }] }] },
                { file: 'flagship-inbox-and-skills.spec.ts', specs: [{ tests: [{ results: [{ status: 'skipped' }] }] }] },
            ],
        });
        const evalRes = EvaluatePlaywrightJsonReport(fakeReport, ['omnibar.spec.ts', 'flagship-inbox-and-skills.spec.ts'], true);
        expect(evalRes.status).toBe('failed');
        expect(evalRes.missingRequiredSpecs).toEqual(['flagship-inbox-and-skills.spec.ts']);
    });

    it('captures failure-only Vitest lines and mixed Vitest/Jest stderr failures (Astra H-03)', () => {
        const vitestMix = ParseDownstreamTestOutput('Tests  3 passed (3)\nTests  1 failed (1)', '', true);
        expect(vitestMix.passed).toBe(3);
        expect(vitestMix.failed).toBe(1);
        expect(vitestMix.executed).toBe(4);

        const jestMix = ParseDownstreamTestOutput('Tests  3 passed (3)', 'Tests:       1 failed, 1 total', true);
        expect(jestMix.passed).toBe(3);
        expect(jestMix.failed).toBe(1);
        expect(jestMix.executed).toBe(4);
    });

    it('rejects core mj PG migration gap and empty migrationParity objects (Astra H-04)', () => {
        const coreGap = EvaluateReleaseScorecard({
            certificationScope: 'full',
            expectedDagAppIds: ['mj'],
            dbParity: { sqlEntityCount: 596, pgEntityCount: 596, entityCountDelta: 0, pgRlsPolicyCount: 70, pgUnexpectedFailures: 0 },
            layers: makeHealthyLayers(),
            dagApps: [{ id: 'mj', layer: 0, status: 'passed', manifestValid: true, migrationParity: { sqlMigrations: 5, pgMigrations: 4, pgParityGap: true } }],
        });
        expect(coreGap.verdict).toBe('HOLD');

        const emptyMp = EvaluateReleaseScorecard({
            certificationScope: 'full',
            expectedDagAppIds: ['mj', 'more-cheese'],
            dbParity: { sqlEntityCount: 596, pgEntityCount: 596, entityCountDelta: 0, pgRlsPolicyCount: 70, pgUnexpectedFailures: 0 },
            layers: makeHealthyLayers(),
            dagApps: [
                { id: 'mj', layer: 0, status: 'passed', manifestValid: true, migrationParity: { sqlMigrations: 271, pgMigrations: 292, pgParityGap: false } },
                { id: 'more-cheese', layer: 8, status: 'passed', manifestValid: true, unit: { executed: 10, passed: 10, failed: 0 }, migrationParity: {} },
            ],
        });
        expect(emptyMp.verdict).toBe('HOLD');
    });

    it('rejects malformed final summaries without falling back to earlier passing summaries (Astra H-05)', () => {
        expect(ParseIntegrationSuiteSummary('-2 passed, 0 failed', true).malformedReceipt).toBe(true);
        expect(ParseIntegrationSuiteSummary('1 passed, 1.0 failed', true).malformedReceipt).toBe(true);
        expect(ParseIntegrationSuiteSummary('10 passed, 0 failed\nFinal summary: -2 passed, 0 failed', true).malformedReceipt).toBe(true);
        expect(ParseIntegrationSuiteSummary('10 passed, 0 failed\nFinal summary: 1 passed, 1.0 failed', true).malformedReceipt).toBe(true);
        expect(ParseIntegrationSuiteSummary('10 passed, 0 failed\nFinal summary: (-2) passed, 0 failed', true).malformedReceipt).toBe(true);
        expect(ParseIntegrationSuiteSummary('10 passed, 0 failed\nFinal summary: 1 passed, 1,000 failed', true).malformedReceipt).toBe(true);

        const turboOut = ParseDownstreamTestOutput('@mj-biz-apps/common-engine:test:       Tests  42 passed (42)\n@mj-biz-apps/common-ui:test:       Tests  12 passed (12)', '', true);
        expect(turboOut.passed).toBe(54);
        expect(turboOut.failed).toBe(0);

        // Non-SGR VT/ANSI control sequences (erase-line \x1b[2K, \x1b[0K) must also be stripped
        const eraseLineSummary = ParseIntegrationSuiteSummary('\x1b[2K  \x1b[0K10 passed, 0 failed', true);
        expect(eraseLineSummary.malformedReceipt).toBe(false);
        expect(eraseLineSummary.passed).toBe(10);
        expect(eraseLineSummary.failed).toBe(0);

        const eraseLineVitest = ParseDownstreamTestOutput('\x1b[2K      Tests  \x1b[0K5 passed (5)', '', true);
        expect(eraseLineVitest.passed).toBe(5);
        expect(eraseLineVitest.failed).toBe(0);
    });

    it('detects carriage-return progress redraws concealing failing summaries (Astra H-06)', () => {
        const crSummary = ParseIntegrationSuiteSummary(
            '10 passed, 0 failed\r\x1b[2KFinal summary: 8 passed, 2 failed',
            true
        );
        expect(crSummary.status).toBe('failed');
        expect(crSummary.passed).toBe(8);
        expect(crSummary.failed).toBe(2);

        const crVitest = ParseDownstreamTestOutput(
            'Tests  5 passed (5)\r\x1b[2KTests  1 failed | 4 passed (5)',
            '',
            true
        );
        expect(crVitest.malformedReceipt).toBe(false);
        expect(crVitest.failed).toBe(1);
        expect(crVitest.passed).toBe(9);
    });

    it('rejects non-zero harness exits and contradictory checksFailed receipts (Astra H-07)', () => {
        const missingChecksFailed = EvaluateHarnessTierReceipt(
            'db',
            JSON.stringify({ results: [{ check: 'c1', file: 'f1.check.mjs', passed: true }] }),
            false,
            1
        );
        expect(missingChecksFailed.failed).toBeGreaterThanOrEqual(1);

        const nonZeroWithPositiveChecksFailed = EvaluateHarnessTierReceipt(
            'db',
            JSON.stringify({ checksFailed: 1, results: [{ check: 'c1', file: 'f1.check.mjs', passed: true }] }),
            false,
            1
        );
        expect(nonZeroWithPositiveChecksFailed.failed).toBeGreaterThanOrEqual(1);
        expect(nonZeroWithPositiveChecksFailed.malformedReceipt).toBe(true);

        const exitZeroContradictory = EvaluateHarnessTierReceipt(
            'db',
            JSON.stringify({ checksFailed: 1, results: [{ check: 'c1', file: 'f1.check.mjs', passed: true }] }),
            true,
            0
        );
        expect(exitZeroContradictory.failed).toBeGreaterThanOrEqual(1);
        expect(exitZeroContradictory.malformedReceipt).toBe(true);

        const healthy = EvaluateHarnessTierReceipt(
            'world',
            JSON.stringify({ checksRun: 1, checksPassed: 1, checksFailed: 0, results: [{ check: 'c1', file: 'f1.check.mjs', passed: true }] }),
            true,
            0
        );
        expect(healthy.failed).toBe(0);
        expect(healthy.malformedReceipt).toBe(false);
        expect(healthy.passed).toBe(1);
    });

    it('supports --flag=value and rejects unknown CLI flags (Astra H-08)', () => {
        const parsed = ParseCliArgs([
            'node',
            'certify.mjs',
            '--profile=full',
            '--sql-db=MJ_RelCert_123',
            '--pg-db=mj_rel_cert_123',
            '--mode=fail-fast',
            '--api-port=4095',
        ], {});
        expect(parsed.profile).toBe('full');
        expect(parsed.sqlDb).toBe('MJ_RelCert_123');
        expect(parsed.pgDb).toBe('mj_rel_cert_123');
        expect(parsed.mode).toBe('fail-fast');
        expect(parsed.apiPort).toBe(4095);

        expect(() => ParseCliArgs(['node', 'certify.mjs', '--unknown-flag'], {})).toThrow(/Unknown or unsupported/);
        expect(() => ParseCliArgs(['node', 'certify.mjs', '--profile'], {})).toThrow(/Missing required value/);
        expect(() => ParseCliArgs(['node', 'certify.mjs', '--dry-run=true'], {})).toThrow(/does not accept/);
        expect(() => ParseCliArgs(['node', 'certify.mjs', '--mode=invalid'], {})).toThrow(/Invalid --mode/);
        expect(() => ParseCliArgs(['node', 'certify.mjs', '--dry-run', '--out-dir', '--profile=full'], {})).toThrow(/unexpected flag token/);
        expect(() => ParseCliArgs(['node', 'certify.mjs', '--out-dir', '--dry-run'], {})).toThrow(/unexpected flag token/);
    });

    it('never inherits ambient DB_DATABASE/PG_DATABASE and enforces isolated DB naming policy (Astra H-09)', () => {
        const parsed = ParseCliArgs(['node', 'certify.mjs', '--dry-run'], {
            DB_DATABASE: 'MJ_Staging',
            PG_DATABASE: 'mj_staging',
        });
        expect(parsed.sqlDb).toBe('MJ_RelCert_CI');
        expect(parsed.pgDb).toBe('mj_rel_cert_pg');

        expect(() => AssertIsolatedDatabaseName('MJ_Staging', 'SQL Server')).toThrow(/non-isolated/);
        expect(() => AssertIsolatedDatabaseName('mj_staging', 'PostgreSQL')).toThrow(/non-isolated/);
        expect(() => AssertIsolatedDatabaseName('MJ_Prod_RelCert', 'SQL Server')).toThrow(/shared\/system|non-isolated/);
        expect(() => AssertIsolatedDatabaseName('MJ_RelCert_Staging', 'SQL Server')).toThrow(/non-isolated/);
        expect(AssertIsolatedDatabaseName('MJ_RelCert_M4', 'SQL Server')).toBe('MJ_RelCert_M4');
        expect(AssertIsolatedDatabaseName('mj_rel_cert_pg_ci', 'PostgreSQL')).toBe('mj_rel_cert_pg_ci');

        const cleanEnv = BuildSanitizedSubprocessEnv({
            PATH: '/usr/bin',
            DB_HOST: 'prod.db.internal',
            DB_DATABASE: 'MJ_Staging',
            PG_HOST: 'pg.prod.internal',
            PG_DATABASE: 'mj_staging',
            PGHOST: 'pg.prod.internal',
            DATABASE_URL: 'postgres://prod',
            CODEGEN_DB_PASSWORD: 'secret',
            SAFE_VAR: 'keep',
        }, { DB_DATABASE: 'MJ_RelCert_CI' });
        expect(cleanEnv.PATH).toBe('/usr/bin');
        expect(cleanEnv.SAFE_VAR).toBe('keep');
        expect(cleanEnv.DB_DATABASE).toBe('MJ_RelCert_CI');
        expect(cleanEnv.DB_HOST).toBeUndefined();
        expect(cleanEnv.PG_HOST).toBeUndefined();
        expect(cleanEnv.PG_DATABASE).toBeUndefined();
        expect(cleanEnv.PGHOST).toBeUndefined();
        expect(cleanEnv.DATABASE_URL).toBeUndefined();
        expect(cleanEnv.CODEGEN_DB_PASSWORD).toBeUndefined();
    });
});
