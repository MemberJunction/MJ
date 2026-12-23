import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadWorldManifest, substituteWorldVars, substituteWorldVarsFromEnv } from '../../../world-vars.mjs';

const HELPER_PATH = fileURLToPath(new URL('../../../world-vars.mjs', import.meta.url));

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

describe('docker/regression/world-vars.mjs', () => {
    const tempDirs = [];

    afterEach(() => {
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop(), { recursive: true, force: true });
        }
    });

    it('passes input through untouched when no manifest is set', () => {
        const raw = 'http://localhost:4200/?id={{world.records.unknown}}';
        assert.equal(substituteWorldVars(raw, null), raw);
        assert.equal(substituteWorldVarsFromEnv(raw, {}), raw);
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
        assert.deepEqual(result, {
            startUrl: 'http://localhost:4200/?q=22222222-2222-4222-8222-222222222222',
            goal: 'Log in as admin@world.test (11111111-1111-4111-8111-111111111111)',
            tags: ['core-mj'],
        });
    });

    it('fails closed on unknown {{world.*}} tokens when manifest is provided', () => {
        assert.throws(
            () => substituteWorldVars('{{world.records.missing.key}}', SAMPLE_MANIFEST),
            /Unresolved world manifest variable/,
        );
    });

    it('loads manifest via CLI and WORLD_MANIFEST_PATH env var', () => {
        const dir = mkdtempSync(join(tmpdir(), 'mj-world-vars-'));
        tempDirs.push(dir);
        const manifestPath = join(dir, 'world-manifest.json');
        writeFileSync(manifestPath, JSON.stringify(SAMPLE_MANIFEST), 'utf8');

        assert.equal(loadWorldManifest(manifestPath).SchemaVersion, 1);
        const out = execFileSync(
            process.execPath,
            [HELPER_PATH, '--world-manifest', manifestPath, '--input', 'q={{world.records.world.mj.queries.revenue}}'],
            { encoding: 'utf8' },
        );
        assert.equal(out, 'q=22222222-2222-4222-8222-222222222222');

        assert.throws(
            () => execFileSync(
                process.execPath,
                [HELPER_PATH, '--world-manifest', manifestPath, '--input', '{{world.identities.ghost}}'],
                { encoding: 'utf8', stdio: 'pipe' },
            ),
        );
    });
});
