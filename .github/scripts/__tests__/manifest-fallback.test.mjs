/**
 * Tests for packages/MJExplorer/scripts/manifest-fallback.mjs: the build fails when Open App
 * client packages are configured, and keeps today's warning otherwise. Runs as part of the
 * CI guard-script unit tests (.github/scripts/vitest.config.mts) so MJExplorer itself stays
 * free of a package-level `test` script.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const script = join(REPO_ROOT, 'packages/MJExplorer/scripts/manifest-fallback.mjs');

/** Runs the script in a temp dir holding the given mj.config.cjs body (or none). */
function runWith(configBody, { manifest } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'mj-manifest-fallback-'));
    try {
        if (configBody != null) {
            writeFileSync(join(dir, 'mj.config.cjs'), `module.exports = ${configBody};\n`);
        }
        const output = join(dir, 'out', 'manifest.ts');
        if (manifest != null) {
            mkdirSync(join(dir, 'out'), { recursive: true });
            writeFileSync(output, manifest);
        }
        const result = spawnSync(process.execPath, [script, '--output', output], { cwd: dir, encoding: 'utf8' });
        return {
            status: result.status,
            stdout: result.stdout,
            stderr: result.stderr,
            manifest: existsSync(output) ? readFileSync(output, 'utf8') : null,
        };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

describe('MJExplorer manifest-fallback.mjs', () => {
    it('fails the build when an enabled Open App client package is configured', () => {
        const r = runWith(`{ dynamicPackages: { client: [{ PackageName: '@acme/sample-app-ng', AppName: 'Sample App' }] } }`);
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/@acme\/sample-app-ng \(Sample App\)/);
        expect(r.manifest).toBeNull();
    });

    it('keeps the warning and exits 0 when no client packages are configured', () => {
        const r = runWith(`{ dynamicPackages: { server: [{ PackageName: '@acme/sample-app-server' }] } }`);
        expect(r.status).toBe(0);
        expect(r.stderr + r.stdout).toMatch(/using existing manifest/);
    });

    it('exits 0 when every client package is disabled', () => {
        const r = runWith(`{ dynamicPackages: { client: [{ PackageName: '@acme/sample-app-ng', Enabled: false }] } }`);
        expect(r.status).toBe(0);
    });

    it('exits 0 with no mj config at all', () => {
        const r = runWith(null);
        expect(r.status).toBe(0);
    });

    it('writes the empty manifest when none exists, and leaves an existing one alone', () => {
        const fresh = runWith(`{}`);
        expect(fresh.manifest ?? '').toMatch(/CLASS_REGISTRATIONS_COUNT = 0/);

        const existing = runWith(`{}`, { manifest: '// real manifest\n' });
        expect(existing.manifest).toBe('// real manifest\n');
    });
});
