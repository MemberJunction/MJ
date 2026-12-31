import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
    InspectRepoMigrationParity,
    LoadDagManifest,
    ReadAppManifestDependencies,
    ResolveExecutionPlan,
    ResolveProfileTargetIds,
} from '../release-certification/dag.mjs';
import {
    AssertIsolatedDatabaseName,
    EvaluateReleaseScorecard,
    RenderScorecardMarkdown,
} from '../release-certification/scorecard.mjs';
import {
    ApplyCandidateOverridesToManifests,
    BuildSanitizedSubprocessEnv,
    DetectDiagnosticReasons,
    EvaluateHarnessTierReceipt,
    EvaluatePlaywrightJsonReport,
    MergePnpmWorkspaceOverridesYaml,
    ParseCliArgs,
    ParseDownstreamTestOutput,
    ParseIntegrationSuiteSummary,
    ReadUnitTestsReceipt,
    VerifyInstalledCandidatePackages,
} from '../release-certification/certify.mjs';

function makeHealthyScorecardInput() {
    return {
        certificationScope: 'full',
        profile: 'critical-chain',
        expectedDagAppIds: ['mj', 'bizapps-common', 'more-cheese'],
        candidate: { sha: 'abc1234def', branch: 'feat/test', dirty: false },
        totalDurationMs: 125_000,
        dbParity: {
            sqlEntityCount: 596,
            pgEntityCount: 596,
            entityCountDelta: 0,
            sqlTableCount: 598,
            pgTableCount: 598,
            pgRlsPolicyCount: 284,
            pgUnexpectedFailures: 0,
        },
        layers: {
            bootstrapDualDb: { status: 'passed', executed: 2, passed: 2, failed: 0, skipped: 0, durationMs: 30_000 },
            layer1Unit: {
                status: 'passed',
                executed: 100,
                passed: 100,
                failed: 0,
                skipped: 0,
                durationMs: 15_000,
                unitSuiteProof: { verified: true, sha: 'abc1234def', source: 'in-run' },
            },
            layer2SqlServer: { status: 'passed', executed: 231, passed: 231, failed: 0, skipped: 0, durationMs: 35_000 },
            layer2PostgreSql: { status: 'passed', executed: 231, passed: 231, failed: 0, skipped: 0, durationMs: 35_000 },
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
        },
        dagApps: [
            {
                id: 'mj',
                layer: 0,
                commitSha: 'abc1234def',
                status: 'passed',
                manifestValid: true,
                candidatePackagesInjected: true,
                migrationParity: { sqlMigrations: 271, pgMigrations: 292, missingPgMigrations: [], pgParityGap: false },
            },
            {
                id: 'bizapps-common',
                layer: 1,
                commitSha: '111aaa222b',
                status: 'passed',
                manifestValid: true,
                candidatePackagesInjected: true,
                unit: { executed: 1778, passed: 1778, failed: 0, skipped: 0 },
                migrationParity: { sqlMigrations: 12, pgMigrations: 12, missingPgMigrations: [], pgParityGap: false },
            },
            {
                id: 'more-cheese',
                layer: 7,
                commitSha: '333ccc444d',
                status: 'passed',
                manifestValid: true,
                candidatePackagesInjected: true,
                unit: { executed: 46, passed: 46, failed: 0, skipped: 0 },
                migrationParity: { sqlMigrations: 15, pgMigrations: 15, missingPgMigrations: [], pgParityGap: false },
            },
        ],
    };
}

describe('Release Certification DAG Manifest, Parity & Non-Compensatory Scorecard', () => {
    it('contains only public repositories, matches mj-app.json dependencies, and orders topologically with zero cycles', () => {
        const manifest = LoadDagManifest();
        const expectedPublicNodeIds = [
            'mj',
            'bizapps-common',
            'bizapps-sonar',
            'bizapps-tasks',
            'bizapps-secure-messaging',
            'bizapps-voting',
            'bizapps-forms',
            'bizapps-issues',
            'bizapps-referrals',
            'bizapps-collaboration',
            'bizapps-accounting',
            'bizapps-committees',
            'bizapps-community',
            'bizapps-orders',
            'bizapps-credentialing',
            'bizapps-contracts',
            'bizapps-sales',
            'more-cheese',
        ].sort();
        expect(manifest.nodes.map((n) => n.id).sort()).toEqual(expectedPublicNodeIds);

        const committees = manifest.nodes.find((n) => n.id === 'bizapps-committees');
        expect(committees.dependsOn).toEqual(expect.arrayContaining(['bizapps-common', 'bizapps-tasks', 'bizapps-collaboration', 'bizapps-voting']));

        const plan = ResolveExecutionPlan(manifest);
        const indexOf = (id) => plan.findIndex((n) => n.id === id);

        expect(indexOf('mj')).toBe(0);
        expect(indexOf('bizapps-common')).toBeLessThan(indexOf('bizapps-tasks'));
        expect(indexOf('bizapps-tasks')).toBeLessThan(indexOf('bizapps-accounting'));
        expect(indexOf('bizapps-accounting')).toBeLessThan(indexOf('bizapps-orders'));
        expect(indexOf('bizapps-orders')).toBeLessThan(indexOf('bizapps-contracts'));
        expect(indexOf('bizapps-contracts')).toBeLessThan(indexOf('bizapps-sales'));
        expect(indexOf('bizapps-sales')).toBeLessThan(indexOf('more-cheese'));
    });

    it('rejects unknown certification profiles and cyclic manifests', () => {
        const manifest = LoadDagManifest();
        expect(ResolveProfileTargetIds(manifest, 'critical-chain')).toContain('more-cheese');
        expect(() => ResolveProfileTargetIds(manifest, 'nonexistent-profile')).toThrow(/Unknown certification profile/);
        expect(() =>
            ResolveExecutionPlan({
                nodes: [
                    { id: 'a', layer: 1, dependsOn: ['b'] },
                    { id: 'b', layer: 2, dependsOn: ['a'] },
                ],
            })
        ).toThrow(/Cycle detected/);
    });

    it('detects missing PostgreSQL migration stems even when split PG files make total file counts equal', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-mig-parity-'));
        try {
            fs.mkdirSync(path.join(tmpDir, 'migrations'), { recursive: true });
            fs.mkdirSync(path.join(tmpDir, 'migrations-pg'), { recursive: true });
            fs.writeFileSync(path.join(tmpDir, 'migrations', 'V202607011000__v6.0.x__First.sql'), '-- sql 1');
            fs.writeFileSync(path.join(tmpDir, 'migrations', 'V202607021000__v6.0.x__Second.sql'), '-- sql 2');
            // Two PG files for First (split), ZERO for Second -> counts are 2 vs 2, but Second is missing!
            fs.writeFileSync(path.join(tmpDir, 'migrations-pg', 'V202607011000__v6.0.x__First_schema.pg.sql'), '-- pg 1a');
            fs.writeFileSync(path.join(tmpDir, 'migrations-pg', 'V202607011000__v6.0.x__First_data.pg.sql'), '-- pg 1b');

            const parity = InspectRepoMigrationParity(tmpDir, {
                requiresPg: true,
                migrationsDir: 'migrations',
                pgMigrationsDir: 'migrations-pg',
            });
            expect(parity.sqlMigrations).toBe(2);
            expect(parity.pgMigrations).toBe(2);
            expect(parity.pgParityGap).toBe(true);
            expect(parity.missingPgMigrations).toEqual(['V202607021000__v6.0.x__Second.sql']);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('reconciles downstream mj-app.json dependencies against DAG node declarations', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-app-deps-'));
        try {
            fs.writeFileSync(
                path.join(tmpDir, 'mj-app.json'),
                JSON.stringify({
                    name: 'mj-committees',
                    manifestVersion: 1,
                    dependencies: { 'mj-bizapps-common': '^1.0.0', 'mj-bizapps-voting': '^1.0.0' },
                })
            );
            const manifest = LoadDagManifest();
            const res = ReadAppManifestDependencies(
                tmpDir,
                { id: 'bizapps-committees', dependsOn: ['bizapps-common'] },
                manifest.nodes
            );
            expect(res.manifestValid).toBe(true);
            expect(res.missingFromDag).toEqual(['bizapps-voting']);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('emits PASS + releaseClearance=true + L4-Release-Certified ONLY when all mandatory gates, unit proof, parity, and candidate-injected DAG apps pass', () => {
        const scorecard = EvaluateReleaseScorecard(makeHealthyScorecardInput());
        expect(scorecard.verdict).toBe('PASS');
        expect(scorecard.releaseClearance).toBe(true);
        expect(scorecard.readinessLevel).toBe('L4-Release-Certified');
        expect(scorecard.blockingReasons).toEqual([]);
        const md = RenderScorecardMarkdown(scorecard);
        expect(md).toContain('**`PASS`**');
        expect(md).toContain('candidate-tarballs');
        expect(md).toContain('`111aaa222b`');
    });

    describe('Non-compensatory scorecard rule matrix (single-field mutations from healthy input)', () => {
        const mutationCases = [
            ['missing bootstrapDualDb receipt', (i) => { delete i.layers.bootstrapDualDb; }, /Dual-DB Bootstrap.*missing execution receipt/],
            ['bootstrapDualDb skipped', (i) => { i.layers.bootstrapDualDb.status = 'skipped'; }, /Dual-DB Bootstrap.*skipped/],
            ['bootstrapDualDb malformedReceipt', (i) => { i.layers.bootstrapDualDb.malformedReceipt = true; }, /Dual-DB Bootstrap.*malformed/],
            ['layer1Unit negative passed count', (i) => { i.layers.layer1Unit.passed = -1; }, /Layer 1.*invalid counts/],
            ['layer1Unit non-integer executed count', (i) => { i.layers.layer1Unit.executed = 10.5; }, /Layer 1.*invalid counts/],
            ['layer1Unit failed > 0', (i) => { i.layers.layer1Unit.failed = 1; i.layers.layer1Unit.passed = 99; }, /Layer 1.*1 failure/],
            ['layer1Unit status failed with 0 failures', (i) => { i.layers.layer1Unit.status = 'failed'; }, /Layer 1.*status 'failed'/],
            ['layer1Unit zero executed', (i) => { i.layers.layer1Unit.executed = 0; i.layers.layer1Unit.passed = 0; }, /zero-test regression guard/],
            ['layer1Unit inconsistent totals', (i) => { i.layers.layer1Unit.passed = 98; }, /inconsistent receipt totals/],
            ['layer1Unit unallowlisted skip', (i) => { i.layers.layer1Unit.skipped = 2; }, /2 unallowlisted skipped/],
            ['layer1Unit missing unitSuiteProof', (i) => { i.layers.layer1Unit.unitSuiteProof = { verified: false }; }, /full MJ unit test suite/],
            ['layer1Unit mismatched unitSuiteProof SHA', (i) => { i.layers.layer1Unit.unitSuiteProof.sha = 'deadbeef99'; }, /does not match candidate SHA/],
            ['dirty candidate working tree', (i) => { i.candidate.dirty = true; }, /uncommitted changes/],
            ['layer2SqlServer skipped in full mode', (i) => { i.layers.layer2SqlServer.status = 'skipped'; }, /SQL Server Integration.*skipped/],
            ['layer2SqlServer 1 passed + 203 skipped', (i) => { i.layers.layer2SqlServer = { status: 'passed', executed: 1, passed: 1, failed: 0, skipped: 203 }; }, /203 unallowlisted skipped/],
            ['layer2PostgreSql skipped in full mode', (i) => { i.layers.layer2PostgreSql.status = 'skipped'; }, /PostgreSQL Integration.*skipped/],
            ['layer2PostgreSql failure', (i) => { i.layers.layer2PostgreSql.failed = 1; i.layers.layer2PostgreSql.passed = 230; }, /PostgreSQL Integration.*1 failure/],
            ['layer2SecurityChecks missing coverage', (i) => { delete i.layers.layer2SecurityChecks.coverage; }, /missing or empty registered-file coverage/],
            ['layer2SecurityChecks incomplete file coverage', (i) => { i.layers.layer2SecurityChecks.coverage.executedFiles = 30; }, /incomplete file coverage/],
            ['layer2SecurityChecks missingFiles non-empty', (i) => { i.layers.layer2SecurityChecks.coverage.missingFiles = ['a.check.mjs']; }, /incomplete file coverage/],
            ['layer3Browser missing required spec', (i) => { i.layers.layer3Browser.missingRequiredSpecs = ['chat-drafts.spec.ts']; }, /missing or unexecuted required spec.*chat-drafts/],
            ['layer3Browser unallowlisted skip', (i) => { i.layers.layer3Browser.skipped = 8; }, /8 unallowlisted skipped/],
            ['dbParity missing', (i) => { i.dbParity = null; }, /missing SQL Server vs PostgreSQL parity metrics/],
            ['dbParity entity count drift', (i) => { i.dbParity.pgEntityCount = 595; i.dbParity.entityCountDelta = 1; }, /entity parity drift/],
            ['dbParity table count mismatch (598 vs 12)', (i) => { i.dbParity.pgTableCount = 12; }, /table parity drift/],
            ['dbParity zero PG RLS policies', (i) => { i.dbParity.pgRlsPolicyCount = 0; }, /RLS parity failure/],
            ['dbParity PG unexpected integration failures', (i) => { i.dbParity.pgUnexpectedFailures = 2; }, /2 unexpected failure/],
            ['dagApps empty in full mode', (i) => { i.dagApps = []; }, /empty DAG execution receipt/],
            ['dagApps omitted expected profile node', (i) => { i.dagApps = i.dagApps.filter((a) => a.id !== 'more-cheese'); }, /omitted required profile node.*more-cheese/],
            ['dagApps core-only (0 downstream apps)', (i) => { i.expectedDagAppIds = ['mj']; i.dagApps = [i.dagApps[0]]; }, /0 downstream OpenApps/],
            ['dagApps downstream failed', (i) => { i.dagApps[1].status = 'failed'; }, /bizapps-common.*failed/],
            ['dagApps downstream missing checkout', (i) => { i.dagApps[1].status = 'missing'; }, /bizapps-common.*missing/],
            ['dagApps core mj missing migrationParity', (i) => { delete i.dagApps[0].migrationParity; }, /DAG Layer 0 \(mj\).*missing or invalid SQL\/PG migration parity/],
            ['dagApps downstream migration pgParityGap', (i) => { i.dagApps[2].migrationParity.pgParityGap = true; }, /more-cheese.*PostgreSQL migration parity gap/],
            ['dagApps downstream unmatched SQL migration stem', (i) => { i.dagApps[2].migrationParity.missingPgMigrations = ['V20260702__Missing.sql']; }, /unmatched SQL migration/],
            ['dagApps downstream invalid manifest', (i) => { i.dagApps[1].manifestValid = false; }, /missing or invalid mj-app\.json/],
            ['dagApps downstream tested published npm packages', (i) => { i.dagApps[1].candidatePackagesInjected = false; }, /published MJ packages rather than candidate build/],
            ['dagApps downstream malformed unit receipt', (i) => { i.dagApps[1].unit.malformedReceipt = true; }, /missing or malformed downstream unit test receipt/],
            ['dagApps downstream unit failure', (i) => { i.dagApps[1].unit.failed = 1; i.dagApps[1].unit.passed = 1777; }, /downstream unit suite failed/],
            ['dagApps downstream unallowlisted skipped test', (i) => { i.dagApps[1].unit.skipped = 3; }, /3 unallowlisted skipped downstream/],
        ];

        it.each(mutationCases)('blocks with HOLD on: %s', (_label, mutate, expectedPattern) => {
            const input = makeHealthyScorecardInput();
            mutate(input);
            const scorecard = EvaluateReleaseScorecard(input);
            expect(scorecard.verdict).toBe('HOLD');
            expect(scorecard.releaseClearance).toBe(false);
            expect(scorecard.blockingReasons.some((r) => expectedPattern.test(r))).toBe(true);
        });

        it('permits skipped tests ONLY when explicitly covered by a named skip allowlist', () => {
            const input = makeHealthyScorecardInput();
            input.allowedSkips = ['IT_KNOWN_SKIP_1'];
            input.layers.layer2SqlServer.skipped = 1;
            input.layers.layer2SqlServer.allowlistedSkips = ['IT_KNOWN_SKIP_1'];
            const passScorecard = EvaluateReleaseScorecard(input);
            expect(passScorecard.verdict).toBe('PASS');
            expect(passScorecard.releaseClearance).toBe(true);

            // Adding a second unallowlisted skip immediately blocks
            input.layers.layer2SqlServer.skipped = 2;
            const holdScorecard = EvaluateReleaseScorecard(input);
            expect(holdScorecard.verdict).toBe('HOLD');
            expect(holdScorecard.blockingReasons.some((r) => /1 unallowlisted skipped/.test(r))).toBe(true);
        });
    });

    it('emits DIAGNOSTIC_PASS with releaseClearance=false for diagnostic runs', () => {
        const input = makeHealthyScorecardInput();
        input.certificationScope = 'diagnostic';
        input.diagnosticReasons = ['mutation tier disabled (--mutation not set)'];
        const scorecard = EvaluateReleaseScorecard(input);
        expect(scorecard.verdict).toBe('DIAGNOSTIC_PASS');
        expect(scorecard.releaseClearance).toBe(false);
    });

    it('marks core-only, non-mutation, published-downstream, dirty tree, and missing-unit-proof runs as diagnostic', () => {
        const baseOpts = ParseCliArgs(['node', 'certify.mjs', '--profile=critical-chain', '--mutation'], {});
        expect(DetectDiagnosticReasons(baseOpts, ['mj', 'bizapps-common'], { candidateDirty: false, unitSuiteVerified: true })).toEqual([]);

        const coreOpts = ParseCliArgs(['node', 'certify.mjs', '--profile=core', '--mutation'], {});
        expect(DetectDiagnosticReasons(coreOpts, ['mj'], { candidateDirty: false, unitSuiteVerified: true }).join(' ')).toMatch(/excludes downstream/);

        const noMutOpts = ParseCliArgs(['node', 'certify.mjs', '--profile=critical-chain'], {});
        expect(DetectDiagnosticReasons(noMutOpts, ['mj', 'bizapps-common'], { candidateDirty: false, unitSuiteVerified: true }).join(' ')).toMatch(/mutation tier disabled/);

        const pubOpts = ParseCliArgs(['node', 'certify.mjs', '--profile=critical-chain', '--mutation', '--published-downstream'], {});
        expect(DetectDiagnosticReasons(pubOpts, ['mj', 'bizapps-common'], { candidateDirty: false, unitSuiteVerified: true }).join(' ')).toMatch(/published-downstream/);

        expect(DetectDiagnosticReasons(baseOpts, ['mj', 'bizapps-common'], { candidateDirty: true, unitSuiteVerified: true }).join(' ')).toMatch(/dirty working tree/);
        expect(DetectDiagnosticReasons(baseOpts, ['mj', 'bizapps-common'], { candidateDirty: false, unitSuiteVerified: false }).join(' ')).toMatch(/full MJ unit test suite/);
    });

    it('parses downstream Vitest, pnpm -r, Node --test, and Mocha counts without double-counting \\r redraws and captures skipped counts', () => {
        // Carriage-return redraw must replace the line, NOT sum 5 + 4 = 9!
        const crRedraw = ParseDownstreamTestOutput('Tests 5 passed (5)\rTests 1 failed | 4 passed (5)\n', '', false);
        expect(crRedraw.malformedReceipt).toBe(false);
        expect(crRedraw.passed).toBe(4);
        expect(crRedraw.failed).toBe(1);
        expect(crRedraw.executed).toBe(5);

        // pnpm -r output across two packages with skipped counts
        const pnpmRecursive = ParseDownstreamTestOutput(
            'packages/core test:  Tests  12 passed | 2 skipped (14)\n@memberjunction/app test:  Tests  8 passed (8)\n',
            '',
            true
        );
        expect(pnpmRecursive.malformedReceipt).toBe(false);
        expect(pnpmRecursive.passed).toBe(20);
        expect(pnpmRecursive.failed).toBe(0);
        expect(pnpmRecursive.skipped).toBe(2);

        // Node --test with skipped
        const nodeTap = ParseDownstreamTestOutput('ℹ pass 10\nℹ fail 0\nℹ skipped 3\n', '', true);
        expect(nodeTap.passed).toBe(10);
        expect(nodeTap.failed).toBe(0);
        expect(nodeTap.skipped).toBe(3);

        // Unparseable output fails closed
        const unparseable = ParseDownstreamTestOutput('Done in 0.2s\n', '', true);
        expect(unparseable.malformedReceipt).toBe(true);
    });

    it('parses integration suite summary strictly from the final summary line', () => {
        const ansiOut = '\x1b[32m  12 passed, 0 failed, 1 skipped\x1b[0m\n';
        const ok = ParseIntegrationSuiteSummary(ansiOut, true);
        expect(ok.malformedReceipt).toBe(false);
        expect(ok.passed).toBe(12);
        expect(ok.failed).toBe(0);
        expect(ok.skipped).toBe(1);

        const corruptedFinal = '12 passed, 0 failed\nNaN passed, 0 failed\n';
        const bad = ParseIntegrationSuiteSummary(corruptedFinal, true);
        expect(bad.malformedReceipt).toBe(true);
    });

    it('treats partially skipped Playwright spec files (1 pass + 8 skips) as failing unless allowlisted', () => {
        const partialSkipReport = JSON.stringify({
            suites: [
                {
                    file: 'e2e/specs/omnibar.spec.ts',
                    specs: [
                        { title: 'boots', tests: [{ results: [{ status: 'passed' }] }] },
                        { title: 'skipped-case', tests: [{ results: [{ status: 'skipped' }] }] },
                    ],
                },
            ],
        });
        const blocked = EvaluatePlaywrightJsonReport(partialSkipReport, ['omnibar.spec.ts'], true);
        expect(blocked.status).toBe('failed');
        expect(blocked.skipped).toBe(1);
        expect(blocked.missingRequiredSpecs).toEqual(['omnibar.spec.ts']);

        const allowed = EvaluatePlaywrightJsonReport(partialSkipReport, ['omnibar.spec.ts'], true, ['omnibar.spec.ts:skipped-case']);
        expect(allowed.status).toBe('passed');
        expect(allowed.missingRequiredSpecs).toEqual([]);
    });

    it('validates harness tier receipts and rejects non-zero exit or contradictory counts', () => {
        const contradictory = EvaluateHarnessTierReceipt(
            'db',
            JSON.stringify({ checksFailed: 1, results: [{ check: 'c1', file: 'f1.check.mjs', passed: true }] }),
            true,
            0
        );
        expect(contradictory.malformedReceipt).toBe(true);
        expect(contradictory.failed).toBeGreaterThanOrEqual(1);

        const healthy = EvaluateHarnessTierReceipt(
            'world',
            JSON.stringify({ checksRun: 1, checksPassed: 1, checksFailed: 0, results: [{ check: 'c1', file: 'f1.check.mjs', passed: true }] }),
            true,
            0
        );
        expect(healthy.malformedReceipt).toBe(false);
        expect(healthy.passed).toBe(1);
        expect(healthy.failed).toBe(0);
    });

    it('enforces isolated DB naming (rejecting sandbox/shared/dev/staging/prod) and strips all secrets/ambient targets from subprocess env', () => {
        expect(() => AssertIsolatedDatabaseName('MJ_DEV')).toThrow(/shared\/system/);
        expect(() => AssertIsolatedDatabaseName('MJ_Staging', 'SQL Server')).toThrow(/shared\/system|non-isolated/);
        expect(() => AssertIsolatedDatabaseName('customer_sandbox', 'SQL Server')).toThrow(/non-isolated/);
        expect(() => AssertIsolatedDatabaseName('MJ_RelCert_Sandbox', 'SQL Server')).toThrow(/non-isolated/);
        expect(() => AssertIsolatedDatabaseName('MJ_Prod_RelCert', 'SQL Server')).toThrow(/shared\/system|non-isolated/);
        expect(AssertIsolatedDatabaseName('MJ_RelCert_CI', 'SQL Server')).toBe('MJ_RelCert_CI');
        expect(AssertIsolatedDatabaseName('mj_rel_cert_pg_ci', 'PostgreSQL')).toBe('mj_rel_cert_pg_ci');

        const cleanEnv = BuildSanitizedSubprocessEnv(
            {
                PATH: '/usr/bin',
                DB_HOST: 'prod.db.internal',
                DB_DATABASE: 'MJ_Staging',
                PG_HOST: 'pg.prod.internal',
                PGDATABASE: 'mj_staging',
                DATABASE_URL: 'postgres://prod',
                CODEGEN_DB_PASSWORD: 'secret',
                GH_TOKEN: 'ghp_secret_token',
                GITHUB_TOKEN: 'ghs_secret_token',
                GH_DAG_CLONE_TOKEN: 'ghp_clone_secret',
                RELCERT_SQL_PASSWORD: 'admin_password',
                TURBO_TOKEN: 'turbo_secret',
                TURBO_REMOTE_CACHE_SIGNATURE_KEY: 'turbo_sig',
                REDIS_URL: 'redis://dev-localhost:6379',
                MJAPI_URL: 'http://localhost:4000/',
                MJ_API_KEY: 'dev-api-key',
                SAFE_VAR: 'keep',
            },
            { DB_DATABASE: 'MJ_RelCert_CI' }
        );
        expect(cleanEnv.PATH).toBe('/usr/bin');
        expect(cleanEnv.SAFE_VAR).toBe('keep');
        expect(cleanEnv.DB_DATABASE).toBe('MJ_RelCert_CI');
        expect(cleanEnv.REDIS_URL).toBe('');
        for (const stripped of [
            'DB_HOST',
            'PG_HOST',
            'PGDATABASE',
            'DATABASE_URL',
            'CODEGEN_DB_PASSWORD',
            'GH_TOKEN',
            'GITHUB_TOKEN',
            'GH_DAG_CLONE_TOKEN',
            'RELCERT_SQL_PASSWORD',
            'TURBO_TOKEN',
            'TURBO_REMOTE_CACHE_SIGNATURE_KEY',
            'MJAPI_URL',
            'MJ_API_KEY',
        ]) {
            expect(cleanEnv[stripped]).toBeUndefined();
        }
    });

    it('parses CLI flags strictly and verifies commit-bound unit-test receipts', () => {
        const parsed = ParseCliArgs(
            [
                'node',
                'certify.mjs',
                '--profile=more-cheese',
                '--sql-db=MJ_RelCert_123',
                '--pg-db=mj_rel_cert_123',
                '--mode=fail-fast',
                '--api-port=4095',
                '--mutation',
                '--full-unit-tests',
                '--skip-allowlist=SKIP_A,SKIP_B',
            ],
            {}
        );
        expect(parsed.profile).toBe('more-cheese');
        expect(parsed.runMutationTests).toBe(true);
        expect(parsed.fullUnitTests).toBe(true);
        expect(parsed.skipAllowlist).toEqual(['SKIP_A', 'SKIP_B']);

        expect(() => ParseCliArgs(['node', 'certify.mjs', '--unknown-flag'], {})).toThrow(/Unknown or unsupported/);
        expect(() => ParseCliArgs(['node', 'certify.mjs', '--profile'], {})).toThrow(/Missing required value/);
        expect(() => ParseCliArgs(['node', 'certify.mjs', '--dry-run=true'], {})).toThrow(/does not accept/);
        expect(() => ParseCliArgs(['node', 'certify.mjs', '--mode=invalid'], {})).toThrow(/Invalid --mode/);

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-unit-receipt-'));
        try {
            const receiptFile = path.join(tmpDir, 'receipt.json');
            fs.writeFileSync(receiptFile, JSON.stringify({ sha: 'abc1234', status: 'passed', workflow: 'release-test.yml', passed: 1200, failed: 0, skipped: 0 }));
            expect(ReadUnitTestsReceipt(receiptFile, 'abc1234').verified).toBe(true);
            expect(ReadUnitTestsReceipt(receiptFile, 'different-sha').verified).toBe(false);
            // Missing structured test counts must fail closed
            fs.writeFileSync(receiptFile, JSON.stringify({ sha: 'abc1234', status: 'passed', workflow: 'release-test.yml' }));
            expect(ReadUnitTestsReceipt(receiptFile, 'abc1234').verified).toBe(false);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('deduplicates allowlisted skip IDs and passes allowlisted Playwright skips through to the scorecard', () => {
        const input = makeHealthyScorecardInput();
        input.allowedSkips = ['SKIP_ONE'];
        input.layers.layer2SqlServer.skipped = 2;
        input.layers.layer2SqlServer.allowlistedSkips = ['SKIP_ONE', 'SKIP_ONE'];
        // Duplicate allowlisted ID must only credit 1 skip, leaving 1 unallowlisted -> HOLD
        const dupHold = EvaluateReleaseScorecard(input);
        expect(dupHold.verdict).toBe('HOLD');
        expect(dupHold.blockingReasons.some((r) => /1 unallowlisted skipped/.test(r))).toBe(true);

        // Playwright allowlisted skip flows end-to-end into EvaluateReleaseScorecard
        const pwJson = JSON.stringify({
            suites: [
                {
                    file: 'e2e/specs/omnibar.spec.ts',
                    specs: [
                        { title: 'boots', tests: [{ results: [{ status: 'passed' }] }] },
                        { title: 'known-skip', tests: [{ results: [{ status: 'skipped' }] }] },
                    ],
                },
            ],
        });
        const pwLayer = EvaluatePlaywrightJsonReport(pwJson, ['omnibar.spec.ts'], true, ['omnibar.spec.ts:known-skip']);
        expect(pwLayer.status).toBe('passed');
        expect(pwLayer.allowlistedSkips).toEqual(['omnibar.spec.ts:known-skip']);

        const pwInput = makeHealthyScorecardInput();
        pwInput.allowedSkips = ['omnibar.spec.ts:known-skip'];
        pwInput.layers.layer3Browser = pwLayer;
        expect(EvaluateReleaseScorecard(pwInput).verdict).toBe('PASS');

        // Empty results: [] with status: expected must be rejected as malformed
        const emptyAttemptJson = JSON.stringify({
            suites: [
                {
                    file: 'e2e/specs/omnibar.spec.ts',
                    specs: [{ title: 'phantom', tests: [{ status: 'expected', results: [] }] }],
                },
            ],
        });
        const emptyAttempt = EvaluatePlaywrightJsonReport(emptyAttemptJson, ['omnibar.spec.ts'], true);
        expect(emptyAttempt.status).toBe('failed');
        expect(emptyAttempt.malformedReceipt).toBe(true);
    });

    it('captures multi-category skipped + todo counts in Vitest and Node --test output', () => {
        const vitestMulti = ParseDownstreamTestOutput('Tests  5 passed | 1 skipped | 2 todo (8)\n', '', true);
        expect(vitestMulti.passed).toBe(5);
        expect(vitestMulti.skipped).toBe(3);

        const nodeTodo = ParseDownstreamTestOutput('ℹ pass 4\nℹ fail 0\nℹ todo 3\n', '', true);
        expect(nodeTodo.passed).toBe(4);
        expect(nodeTodo.skipped).toBe(3);
    });

    it('merges pnpm-workspace.yaml overrides, rewrites npm direct deps with $pkg overrides, and verifies installed candidate versions', () => {
        const mergedYaml = MergePnpmWorkspaceOverridesYaml(
            "packages:\n  - 'packages/*'\noverrides:\n  '@memberjunction/core': '6.3.0-edge.4'\n  'lodash': '^4.17.21'\nonlyBuiltDependencies:\n  - esbuild\n",
            { '@memberjunction/core': 'file:/tmp/core.tgz', '@memberjunction/global': 'file:/tmp/global.tgz' }
        );
        expect(mergedYaml).toContain("'@memberjunction/core': 'file:/tmp/core.tgz'");
        expect(mergedYaml).toContain("'@memberjunction/global': 'file:/tmp/global.tgz'");
        expect(mergedYaml).toContain("'lodash': '^4.17.21'");
        expect(mergedYaml).not.toContain('6.3.0-edge.4');

        // Inline empty/populated overrides mapping must not produce duplicate top-level overrides keys
        const inlineMerged = MergePnpmWorkspaceOverridesYaml(
            "packages:\n  - 'packages/*'\noverrides: {}\n",
            { '@memberjunction/core': 'file:/tmp/core.tgz' }
        );
        expect(inlineMerged.match(/^overrides:/gm)).toHaveLength(1);
        expect(inlineMerged).toContain("'@memberjunction/core': 'file:/tmp/core.tgz'");

        const npmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-npm-override-'));
        try {
            fs.writeFileSync(
                path.join(npmDir, 'package.json'),
                JSON.stringify({
                    name: 'host-app',
                    dependencies: { '@memberjunction/core': '^6.3.0-edge.4' },
                })
            );
            ApplyCandidateOverridesToManifests(
                npmDir,
                {
                    '@memberjunction/core': 'file:/tmp/core.tgz',
                    '@memberjunction/global': 'file:/tmp/global.tgz',
                },
                'npm'
            );
            const updated = JSON.parse(fs.readFileSync(path.join(npmDir, 'package.json'), 'utf8'));
            expect(updated.dependencies['@memberjunction/core']).toBe('file:/tmp/core.tgz');
            expect(updated.overrides['@memberjunction/core']).toBe('$@memberjunction/core');
            expect(updated.overrides['@memberjunction/global']).toBe('file:/tmp/global.tgz');

            // Verify post-install version verification catches stale versions and accepts exact matches
            fs.mkdirSync(path.join(npmDir, 'node_modules/@memberjunction/core'), { recursive: true });
            fs.writeFileSync(path.join(npmDir, 'node_modules/@memberjunction/core/package.json'), JSON.stringify({ name: '@memberjunction/core', version: '6.3.0-edge.4' }));
            expect(VerifyInstalledCandidatePackages(npmDir, new Map([['@memberjunction/core', '6.3.0-edge.7']])).ok).toBe(false);

            fs.writeFileSync(path.join(npmDir, 'node_modules/@memberjunction/core/package.json'), JSON.stringify({ name: '@memberjunction/core', version: '6.3.0-edge.7' }));
            expect(VerifyInstalledCandidatePackages(npmDir, new Map([['@memberjunction/core', '6.3.0-edge.7']])).ok).toBe(true);

            // Stale copy inside a workspace package must STILL fail even when root matches!
            fs.mkdirSync(path.join(npmDir, 'packages/sub/node_modules/@memberjunction/core'), { recursive: true });
            fs.writeFileSync(path.join(npmDir, 'packages/sub/node_modules/@memberjunction/core/package.json'), JSON.stringify({ name: '@memberjunction/core', version: '6.3.0-edge.4' }));
            const staleWorkspaceRes = VerifyInstalledCandidatePackages(npmDir, new Map([['@memberjunction/core', '6.3.0-edge.7']]));
            expect(staleWorkspaceRes.ok).toBe(false);
            expect(staleWorkspaceRes.mismatches.some((m) => m.includes('packages/sub'))).toBe(true);
        } finally {
            fs.rmSync(npmDir, { recursive: true, force: true });
        }
    });

    it('rejects mismatched migration descriptions even with matching version timestamps and classifies external mj-app.json deps', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-mig-strict-'));
        try {
            fs.mkdirSync(path.join(tmpDir, 'migrations'), { recursive: true });
            fs.mkdirSync(path.join(tmpDir, 'migrations-pg'), { recursive: true });
            fs.writeFileSync(path.join(tmpDir, 'migrations', 'V20260101__first.sql'), '-- sql');
            fs.writeFileSync(path.join(tmpDir, 'migrations-pg', 'V20260101__different.pg.sql'), '-- pg');

            const parity = InspectRepoMigrationParity(tmpDir, {
                requiresPg: true,
                migrationsDir: 'migrations',
                pgMigrationsDir: 'migrations-pg',
            });
            expect(parity.pgParityGap).toBe(true);
            expect(parity.missingPgMigrations).toEqual(['V20260101__first.sql']);

            fs.writeFileSync(
                path.join(tmpDir, 'mj-app.json'),
                JSON.stringify({
                    name: 'demo-host',
                    manifestVersion: 1,
                    dependencies: { 'mj-bizapps-common': '^1.0.0', 'external-plugin': '^1.0.0' },
                })
            );
            const manifest = LoadDagManifest();
            const deps = ReadAppManifestDependencies(tmpDir, { id: 'more-cheese', dependsOn: ['bizapps-common'] }, manifest.nodes);
            expect(deps.externalDependencies).toEqual(['external-plugin']);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
