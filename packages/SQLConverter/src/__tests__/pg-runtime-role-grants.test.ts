/**
 * Static verification that post-baseline PostgreSQL migrations restore runtime role
 * (`cdp_Developer`, `cdp_Integration`, `cdp_UI`) schema usage, default privileges, and
 * EntityPermission-aligned object grants without re-granting revoked sensitive entities.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const MIGRATIONS_PG_ROOT = join(__dirname, '..', '..', '..', '..', 'migrations-pg');
const VERSION_DIRS = ['v5', 'v6']
    .map((v) => join(MIGRATIONS_PG_ROOT, v))
    .filter((d) => existsSync(d));

function extractVersion(filename: string): string | null {
    const match = filename.match(/^[BV](\d{12})__/);
    return match ? match[1] : null;
}

function loadPostBaselineMigrations(): Array<{ filename: string; sql: string }> {
    const baselines: Array<{ version: string; filename: string }> = [];
    const versioned: Array<{ version: string; filename: string; fullPath: string }> = [];

    for (const dir of VERSION_DIRS) {
        for (const filename of readdirSync(dir)) {
            if (!filename.endsWith('.sql')) continue;
            const version = extractVersion(filename);
            if (!version) continue;
            const fullPath = join(dir, filename);
            if (filename.startsWith('B')) {
                baselines.push({ version, filename });
            } else if (filename.startsWith('V')) {
                versioned.push({ version, filename, fullPath });
            }
        }
    }

    baselines.sort((a, b) => a.version.localeCompare(b.version));
    const latestBaselineVersion = baselines.length > 0 ? baselines[baselines.length - 1].version : '';

    return versioned
        .filter((f) => f.version > latestBaselineVersion)
        .sort((a, b) => a.version.localeCompare(b.version))
        .map((f) => ({ filename: f.filename, sql: readFileSync(f.fullPath, 'utf8') }));
}

describe('PostgreSQL post-baseline runtime role grants', () => {
    it('includes a post-baseline migration granting schema USAGE and ALTER DEFAULT PRIVILEGES to cdp_* roles', () => {
        const postBaseline = loadPostBaselineMigrations();
        expect(postBaseline.length).toBeGreaterThan(0);

        const grantMigrations = postBaseline.filter(
            ({ sql }) =>
                /GRANT\s+USAGE\s+ON\s+SCHEMA/i.test(sql) &&
                /ALTER\s+DEFAULT\s+PRIVILEGES\s+IN\s+SCHEMA/i.test(sql) &&
                sql.includes('cdp_Developer') &&
                sql.includes('cdp_Integration') &&
                sql.includes('cdp_UI')
        );

        expect(
            grantMigrations.length,
            'Expected a post-baseline PG migration granting schema USAGE and ALTER DEFAULT PRIVILEGES to cdp_Developer, cdp_Integration, and cdp_UI'
        ).toBeGreaterThan(0);

        const target = grantMigrations[grantMigrations.length - 1];
        const strippedTarget = target.sql
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/--.*$/gm, '');
        expect(strippedTarget).toContain('pg_catalog.pg_roles');
        expect(strippedTarget).not.toMatch(/\bpg_authid\b/i);
        expect(strippedTarget).toMatch(/GRANT\s+SELECT\s+ON\s+TABLES/i);
        expect(strippedTarget).toMatch(/GRANT\s+INSERT,\s*UPDATE,\s*DELETE\s+ON\s+TABLES/i);
        expect(strippedTarget).toMatch(/GRANT\s+USAGE,\s*SELECT\s+ON\s+SEQUENCES/i);
        expect(strippedTarget).toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTIONS/i);
    });

    it('never blindly runs GRANT ... ON ALL TABLES IN SCHEMA after V202612150620 (preserves sensitive entity revocations)', () => {
        const postBaseline = loadPostBaselineMigrations();
        const afterReassert = postBaseline.filter(({ filename }) => {
            const v = extractVersion(filename);
            return v !== null && v > '202612150620';
        });

        for (const { filename, sql } of afterReassert) {
            const stripped = sql
                .replace(/\/\*[\s\S]*?\*\//g, '')
                .replace(/--.*$/gm, '');
            expect(
                stripped,
                `${filename} must not blindly GRANT ON ALL TABLES IN SCHEMA after V202612150620`
            ).not.toMatch(/GRANT\s+(?:ALL|SELECT|INSERT|UPDATE|DELETE)[^;]*ON\s+ALL\s+TABLES\s+IN\s+SCHEMA/i);
        }

        const grantMigration = afterReassert.find(
            ({ sql }) =>
                /GRANT\s+USAGE\s+ON\s+SCHEMA/i.test(sql) &&
                /ALTER\s+DEFAULT\s+PRIVILEGES\s+IN\s+SCHEMA/i.test(sql) &&
                sql.includes('cdp_Developer')
        );
        expect(grantMigration, 'Expected runtime role grant migration after V202612150620').toBeDefined();
        expect(grantMigration!.sql).toContain('EntityPermission');
        expect(grantMigration!.sql).toContain('has_table_privilege');
        expect(grantMigration!.sql).toContain('has_function_privilege');
    });

    it('restores SELECT on ungranted (relacl IS NULL) entity BaseView and GeneratedBaseViewName views including virtual entities', () => {
        const postBaseline = loadPostBaselineMigrations();
        const grantMigration = postBaseline.find(
            ({ sql }) =>
                /GRANT\s+USAGE\s+ON\s+SCHEMA/i.test(sql) &&
                /ALTER\s+DEFAULT\s+PRIVILEGES\s+IN\s+SCHEMA/i.test(sql) &&
                sql.includes('cdp_Developer')
        );
        expect(grantMigration).toBeDefined();
        const stripped = grantMigration!.sql
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/--.*$/gm, '');
        expect(stripped).toContain('GeneratedBaseViewName');
        expect(stripped).toMatch(/\brelacl\s+IS\s+NULL\b/i);
    });
});
