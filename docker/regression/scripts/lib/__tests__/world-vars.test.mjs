import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
    loadWorldManifest,
    substituteWorldVars,
    substituteWorldVarsFromEnv,
    substituteWorldVarsInDir,
} from '../world-vars.mjs';

const HELPER_PATH = fileURLToPath(new URL('../world-vars.mjs', import.meta.url));

const SAMPLE_MANIFEST = {
    SchemaVersion: 1,
    Layer: { AppSlug: 'core-mj', Version: '6.3.0-edge.7', GitSha: 'abc1234', HasNewCommitsSincePriorEdge: true, DependsOn: [] },
    Identities: {
        admin: { UserId: '11111111-1111-4111-8111-111111111111', Email: 'admin@world.test', AppSlug: 'core-mj' },
    },
    Records: {
        'world.mj.queries.revenue': { Entity: 'MJ: Queries', Id: '22222222-2222-4222-8222-222222222222', AppSlug: 'core-mj' },
    },
    SecurityExpectations: [],
    UiCoverageMap: [],
    GeneratedAt: '2026-12-22T12:00:00.000Z',
};

describe('docker/regression/scripts/lib/world-vars.mjs', () => {
    const tempDirs = [];

    afterEach(() => {
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop(), { recursive: true, force: true });
        }
    });

    it('passes input through untouched when no manifest is set', () => {
        const raw = 'http://localhost:4200/?id={{world.records.unknown}}';
        expect(substituteWorldVars(raw, null)).toBe(raw);
        expect(substituteWorldVarsFromEnv(raw, {})).toBe(raw);
    });

    it('substitutes {{world.*}} tokens in strings, arrays, and objects', () => {
        const result = substituteWorldVars(
            {
                startUrl: 'http://localhost:4200/?q={{world.records.mj.queries.revenue}}',
                goal: 'Log in as {{world.identities.admin.email}} ({{world.identities.admin}})',
                tags: ['{{world.layer.appSlug}}'],
            },
            SAMPLE_MANIFEST,
        );
        expect(result).toEqual({
            startUrl: 'http://localhost:4200/?q=22222222-2222-4222-8222-222222222222',
            goal: 'Log in as admin@world.test (11111111-1111-4111-8111-111111111111)',
            tags: ['core-mj'],
        });
    });

    it('fails closed on unknown {{world.*}} tokens when manifest is provided', () => {
        expect(() => substituteWorldVars('{{world.records.missing.key}}', SAMPLE_MANIFEST)).toThrow(
            /Unresolved world manifest variable/,
        );
    });

    it('substitutes JSON test metadata directories without mutating the source directory', () => {
        const dir = mkdtempSync(join(tmpdir(), 'mj-world-vars-dir-'));
        tempDirs.push(dir);
        const srcDir = join(dir, 'src');
        const outDir = join(dir, 'out');
        mkdirSync(join(srcDir, 'tests'), { recursive: true });
        const testJson = {
            fields: {
                Name: 'T999 - World Query',
                Configuration: {
                    startUrl: 'http://localhost:4200/?q={{world.records.world.mj.queries.revenue}}',
                    goal: 'Verify admin {{world.identities.admin.email}} sees the query',
                },
            },
        };
        const srcFile = join(srcDir, 'tests', '.T999.json');
        writeFileSync(srcFile, JSON.stringify(testJson, null, 2), 'utf8');

        const summary = substituteWorldVarsInDir(srcDir, outDir, SAMPLE_MANIFEST);
        expect(summary).toEqual({ filesProcessed: 1, filesSubstituted: 1 });

        const outParsed = JSON.parse(readFileSync(join(outDir, 'tests', '.T999.json'), 'utf8'));
        expect(outParsed.fields.Configuration.startUrl).toBe(
            'http://localhost:4200/?q=22222222-2222-4222-8222-222222222222',
        );
        expect(outParsed.fields.Configuration.goal).toBe('Verify admin admin@world.test sees the query');

        // Source file remains completely untouched
        const srcParsed = JSON.parse(readFileSync(srcFile, 'utf8'));
        expect(srcParsed.fields.Configuration.startUrl).toContain('{{world.records.world.mj.queries.revenue}}');

        // Unknown token inside test metadata fails closed
        writeFileSync(
            join(srcDir, 'tests', '.T998.json'),
            JSON.stringify({ fields: { Configuration: { goal: '{{world.records.does.not.exist}}' } } }),
            'utf8',
        );
        expect(() => substituteWorldVarsInDir(srcDir, join(dir, 'out-fail'), SAMPLE_MANIFEST)).toThrow(
            /Unresolved world manifest variable/,
        );
    });

    it('loads manifest via CLI and WORLD_MANIFEST_PATH env var', () => {
        const dir = mkdtempSync(join(tmpdir(), 'mj-world-vars-'));
        tempDirs.push(dir);
        const manifestPath = join(dir, 'world-manifest.json');
        writeFileSync(manifestPath, JSON.stringify(SAMPLE_MANIFEST), 'utf8');

        expect(loadWorldManifest(manifestPath).SchemaVersion).toBe(1);
        const out = execFileSync(
            process.execPath,
            [HELPER_PATH, '--world-manifest', manifestPath, '--input', 'q={{world.records.world.mj.queries.revenue}}'],
            { encoding: 'utf8' },
        );
        expect(out).toBe('q=22222222-2222-4222-8222-222222222222');

        expect(() =>
            execFileSync(
                process.execPath,
                [HELPER_PATH, '--world-manifest', manifestPath, '--input', '{{world.identities.ghost}}'],
                { encoding: 'utf8', stdio: 'pipe' },
            ),
        ).toThrow();
    });

    it('prepare_metadata_dir in both Docker entrypoints fails closed under set -e on unknown {{world.*}} keys', () => {
        const dir = mkdtempSync(join(tmpdir(), 'mj-world-vars-sh-'));
        tempDirs.push(dir);
        const manifestPath = join(dir, 'world-manifest.json');
        const srcDir = join(dir, 'meta');
        const subTmp = join(dir, 'tmp');
        mkdirSync(srcDir, { recursive: true });
        mkdirSync(subTmp, { recursive: true });
        writeFileSync(manifestPath, JSON.stringify(SAMPLE_MANIFEST), 'utf8');
        writeFileSync(
            join(srcDir, '.bad-test.json'),
            JSON.stringify({ fields: { Configuration: { goal: '{{world.records.missing.key}}' } } }),
            'utf8',
        );

        const entrypoints = [
            fileURLToPath(new URL('../../../test-runner-entrypoint.sh', import.meta.url)),
            fileURLToPath(new URL('../../../test-runner-remote-entrypoint.sh', import.meta.url)),
        ];

        for (const entrypoint of entrypoints) {
            const script = readFileSync(entrypoint, 'utf8');
            const fnMatch = script.match(/prepare_metadata_dir\(\) \{[\s\S]*?\n\}/);
            expect(fnMatch, `prepare_metadata_dir not found in ${entrypoint}`).not.toBeNull();
            const harness = [
                'set -e',
                `WORLD_VARS_HELPER=${JSON.stringify(HELPER_PATH)}`,
                `WORLD_MANIFEST_PATH=${JSON.stringify(manifestPath)}`,
                `WORLD_SUB_TMP=${JSON.stringify(subTmp)}`,
                fnMatch[0],
                `OUT="$(prepare_metadata_dir ${JSON.stringify(srcDir)})"`,
                'echo "UNEXPECTED_SUCCESS:$OUT"',
            ].join('\n');

            let failed = false;
            let combinedOutput = '';
            try {
                execFileSync('bash', ['-c', harness], { encoding: 'utf8', stdio: 'pipe' });
            } catch (error) {
                failed = true;
                combinedOutput = `${error.stdout ?? ''}\n${error.stderr ?? ''}`;
            }
            expect(failed, `${entrypoint} must exit non-zero on unknown {{world.*}} key`).toBe(true);
            expect(combinedOutput).not.toContain('UNEXPECTED_SUCCESS:');
            expect(combinedOutput).toContain('Unresolved world manifest variable');
        }
    });
});
