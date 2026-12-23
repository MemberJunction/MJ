import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkTestIds } from '../check-test-ids.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');
const tempDirs: string[] = [];

function makeTempRepo(): string {
    const dir = mkdtempSync(join(tmpdir(), 'mj-test-ids-'));
    tempDirs.push(dir);
    return dir;
}

function writeTestFile(root: string, relPath: string, record: Record<string, unknown>): void {
    const full = join(root, relPath);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, JSON.stringify(record, null, 2));
}

function initGit(root: string): void {
    execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'base'], { cwd: root, stdio: 'ignore' });
}

afterEach(() => {
    while (tempDirs.length > 0) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
});

describe('check-test-ids', () => {
    it('passes against the real Core MJ repository', () => {
        const result = checkTestIds({ rootDir: REPO_ROOT });
        expect(result.errors).toEqual([]);
        expect(result.ok).toBe(true);
        expect(result.recognizedIds).toBeGreaterThan(400);
    });

    it('fails on duplicate canonical test IDs', () => {
        const root = makeTempRepo();
        writeTestFile(root, 'metadata-optional/integration-test/tests/integration/.a.json', {
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            fields: { Name: 'IT-MJ-0001 - First test', Status: 'Active' },
        });
        writeTestFile(root, 'metadata-optional/integration-test/tests/integration/.b.json', {
            primaryKey: { ID: '22222222-2222-2222-2222-222222222222' },
            fields: { Name: 'IT-MJ-0001 - Duplicate test', Status: 'Active' },
        });

        const result = checkTestIds({ rootDir: root });
        expect(result.ok).toBe(false);
        expect(result.errors.some((e) => e.includes('Duplicate test ID "IT-MJ-0001"'))).toBe(true);
    });

    it('fails when an existing test ID is deleted relative to --base', () => {
        const root = makeTempRepo();
        const file = 'metadata-optional/integration-test/tests/integration/.a.json';
        writeTestFile(root, file, {
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            fields: { Name: 'IT-MJ-0001 - Existing', Status: 'Active' },
        });
        initGit(root);

        rmSync(join(root, file));
        const result = checkTestIds({ rootDir: root, baseRef: 'HEAD' });
        expect(result.ok).toBe(false);
        expect(result.errors.some((e) => e.includes('Deleted test ID "IT-MJ-0001"'))).toBe(true);
    });

    it('fails when an existing test ID is renamed relative to --base', () => {
        const root = makeTempRepo();
        const file = 'metadata-optional/integration-test/tests/integration/.a.json';
        writeTestFile(root, file, {
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            fields: { Name: 'IT-MJ-0001 - Existing', Status: 'Active' },
        });
        initGit(root);

        writeTestFile(root, file, {
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            fields: { Name: 'IT-MJ-0002 - Renamed', Status: 'Active' },
        });
        const result = checkTestIds({ rootDir: root, baseRef: 'HEAD' });
        expect(result.ok).toBe(false);
        expect(result.errors.some((e) => e.includes('Renamed test ID "IT-MJ-0001" -> "IT-MJ-0002"'))).toBe(true);
    });

    it('allows Status: "Disabled" with Configuration.deprecatedReason, rejects without it, and rejects Status: "Deprecated"', () => {
        const root = makeTempRepo();
        const file = 'metadata-optional/integration-test/tests/integration/.a.json';
        writeTestFile(root, file, {
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            fields: { Name: 'IT-MJ-0001 - Existing', Status: 'Active' },
        });
        initGit(root);

        writeTestFile(root, file, {
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            fields: {
                Name: 'IT-MJ-0001 - Existing',
                Status: 'Disabled',
                Configuration: { deprecatedReason: 'Replaced by IT-MJ-0002', supersededBy: 'IT-MJ-0002' },
            },
        });
        expect(checkTestIds({ rootDir: root, baseRef: 'HEAD' }).ok).toBe(true);

        writeTestFile(root, file, {
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            fields: {
                Name: 'IT-MJ-0001 - Existing',
                Status: 'Disabled',
                Configuration: {},
            },
        });
        const missingReason = checkTestIds({ rootDir: root, baseRef: 'HEAD' });
        expect(missingReason.ok).toBe(false);
        expect(missingReason.errors.some((e) => e.includes('deprecatedReason'))).toBe(true);

        writeTestFile(root, file, {
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            fields: {
                Name: 'IT-MJ-0001 - Existing',
                Status: 'Deprecated',
                Configuration: { deprecatedReason: 'Replaced by IT-MJ-0002' },
            },
        });
        const invalidDeprecated = checkTestIds({ rootDir: root, baseRef: 'HEAD' });
        expect(invalidDeprecated.ok).toBe(false);
        expect(invalidDeprecated.errors.some((e) => e.includes('CK_Test_Status') && e.includes('"Disabled"'))).toBe(true);

        writeTestFile(root, file, {
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            fields: {
                Name: 'IT-MJ-0001 - Existing',
                Status: 'Archived',
            },
        });
        const invalidOther = checkTestIds({ rootDir: root, baseRef: 'HEAD' });
        expect(invalidOther.ok).toBe(false);
        expect(invalidOther.errors.some((e) => e.includes('Invalid Status "Archived"'))).toBe(true);
    });

    it('fails on invalid new test ID format and enforces --strict-universal', () => {
        const root = makeTempRepo();
        writeTestFile(root, 'metadata-optional/integration-test/tests/integration/.base.json', {
            primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
            fields: { Name: 'IT01 - Legacy baseline', Status: 'Active' },
        });
        initGit(root);

        writeTestFile(root, 'metadata-optional/integration-test/tests/integration/.bad.json', {
            primaryKey: { ID: '22222222-2222-2222-2222-222222222222' },
            fields: { Name: 'IT-bad-1 - Invalid new format', Status: 'Active' },
        });

        const invalidNew = checkTestIds({ rootDir: root, baseRef: 'HEAD' });
        expect(invalidNew.ok).toBe(false);
        expect(invalidNew.errors.some((e) => e.includes('must start with a valid test ID'))).toBe(true);

        const strict = checkTestIds({ rootDir: root, strictUniversal: true });
        expect(strict.ok).toBe(false);
        expect(strict.errors.some((e) => e.includes('universal append-only ID format'))).toBe(true);
    });
});
