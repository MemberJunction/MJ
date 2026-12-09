import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    ClassifyPackageTestScript,
    IsAllowlistedPackage,
    ScanPackages,
} from './check-package-test-coverage.mjs';

describe('check-package-test-coverage', () => {
    it('classifies real runners, echo stubs, and missing scripts accurately', () => {
        assert.equal(ClassifyPackageTestScript(undefined).kind, 'missing');
        assert.equal(ClassifyPackageTestScript('   ').kind, 'missing');
        assert.equal(ClassifyPackageTestScript('echo "No tests yet"').kind, 'echo-stub');
        assert.equal(ClassifyPackageTestScript('echo "skip" && exit 0').kind, 'echo-stub');
        assert.equal(ClassifyPackageTestScript('true').kind, 'echo-stub');
        assert.equal(ClassifyPackageTestScript('vitest run').kind, 'vitest');
        assert.equal(ClassifyPackageTestScript('jest --ci').kind, 'jest');
        assert.equal(ClassifyPackageTestScript('node --test src/*.test.mjs').kind, 'node-test');
    });

    it('allowlists only @mj-fixture/* by default', () => {
        assert.equal(IsAllowlistedPackage('@mj-fixture/sample-app'), true);
        assert.equal(IsAllowlistedPackage('@memberjunction/core'), false);
    });

    it('detects missing scripts, echo stubs, and zero test files while exempting @mj-fixture/*', () => {
        const root = mkdtempSync(join(tmpdir(), 'mj-pkg-cov-'));
        try {
            const writePkg = (subDir, pkgJson, testFile) => {
                const dir = join(root, subDir);
                mkdirSync(join(dir, 'src'), { recursive: true });
                writeFileSync(join(dir, 'package.json'), JSON.stringify(pkgJson, null, 2));
                if (testFile) {
                    writeFileSync(join(dir, 'src', testFile), '// test');
                }
            };

            writePkg('good', { name: '@memberjunction/good', scripts: { test: 'vitest run' } }, 'good.test.ts');
            writePkg('fixture', { name: '@mj-fixture/test-fixture', scripts: {} });
            writePkg('stub', { name: '@memberjunction/stub', scripts: { test: 'echo "no tests"' } });
            writePkg('missing', { name: '@memberjunction/missing', scripts: { build: 'tsc' } });
            writePkg('empty-vitest', { name: '@memberjunction/empty-vitest', scripts: { test: 'vitest run' } });

            const result = ScanPackages(root, { checkTestFiles: true, repoRoot: root });
            assert.equal(result.totalPackages, 5);
            assert.equal(result.allowlisted.length, 1);
            assert.equal(result.runners.vitest, 2);

            const byCode = Object.fromEntries(result.violations.map((v) => [v.name, v.code]));
            assert.deepEqual(byCode, {
                '@memberjunction/stub': 'ECHO_STUB_TEST_SCRIPT',
                '@memberjunction/missing': 'MISSING_TEST_SCRIPT',
                '@memberjunction/empty-vitest': 'ZERO_TEST_FILES',
            });
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
