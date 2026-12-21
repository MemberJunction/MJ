/**
 * The Magic Link Baseline role's grants on MJ: User Settings, MJ: User Record Logs and MJ: User
 * Notification Preferences carry the 'Magic Link: Own Rows by UserID' row filter on Read, Create,
 * Update and Delete. This test reads the shipped permission metadata and the line's migrations:
 * the filter must be seeded by a migration (SQL Server and PostgreSQL), and the line metadata-sync
 * migration must set the same links and check them afterwards. Caching is off for MJ: User Settings and
 * MJ: User Notification Preferences, in metadata and in that migration.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const permissionsPath = join(repoRoot, 'metadata/entity-permissions/.entity-permissions.json');
const LINE_SYNC_FILE = 'V202611161602__v6.3.x__Line_Metadata_Sync_Magic_Link_User_Records';
const FILTER = 'Magic Link: Own Rows by UserID';
const ROLE_LOOKUP = '@lookup:MJ: Roles.Name=Magic Link Baseline';
const FILTER_LOOKUP = `@lookup:MJ: Row Level Security Filters.Name=${FILTER}`;
const OPERATIONS = ['Read', 'Create', 'Update', 'Delete'] as const;
/** Tests that scan every migration file get more than vitest's 5s default on loaded CI runners. */
const MIGRATION_SCAN_TIMEOUT_MS = 30_000;

/** Permission record ID → entity it grants. */
const GRANTS: Record<string, string> = {
    'E658EA96-64F8-473E-9EBC-0EE92672237A': 'MJ: User Settings',
    'B48D8799-C03E-43CA-ADD6-BB77C160B31A': 'MJ: User Record Logs',
    'F8388976-E46E-4710-95AA-28C63D66B16E': 'MJ: User Notification Preferences',
};

interface PermissionRecord {
    fields: Record<string, string | boolean | undefined>;
    primaryKey: { ID: string };
}

function loadGrant(id: string): PermissionRecord['fields'] {
    const records = JSON.parse(readFileSync(permissionsPath, 'utf8')) as PermissionRecord[];
    const record = records.find((r) => r.primaryKey.ID === id);
    expect(record, `permission record ${id}`).toBeDefined();
    return record!.fields;
}

/** Migration reads per root; reading every version folder is slow, so each root is read once. */
const migrationCache = new Map<string, Map<string, string>>();

/** Every versioned migration under `root` (all version folders), keyed by file name. */
function migrations(root: string): Map<string, string> {
    const cached = migrationCache.get(root);
    if (cached) return cached;
    const out = new Map<string, string>();
    const base = join(repoRoot, root);
    for (const folder of readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory())) {
        const dir = join(base, folder.name);
        for (const file of readdirSync(dir).filter((f) => f.startsWith('V') && f.endsWith('.sql'))) {
            out.set(file, readFileSync(join(dir, file), 'utf8'));
        }
    }
    migrationCache.set(root, out);
    return out;
}

function lineSync(root: string): string {
    const all = migrations(root);
    const file = [...all.keys()].find((f) => f.startsWith(LINE_SYNC_FILE));
    expect(file, `${LINE_SYNC_FILE} in ${root}`).toBeDefined();
    return all.get(file!)!;
}

describe('Magic Link Baseline grants on per-user records', () => {
    it.each(Object.entries(GRANTS))('sets the own-rows filter on every operation of %s (%s)', (id, entity) => {
        const grant = loadGrant(id);
        expect(grant.RoleID).toBe(ROLE_LOOKUP);
        expect(grant.EntityID).toBe(`@lookup:MJ: Entities.Name=${entity}`);
        for (const op of OPERATIONS) {
            expect(grant[`${op}RLSFilterID`], `${op}RLSFilterID`).toBe(FILTER_LOOKUP);
        }
    });

    it.each(['migrations', 'migrations-pg'])('seeds the filter in a migration (%s)', (root) => {
        const seeded = [...migrations(root).entries()].some(
            ([file, text]) => !file.includes('Line_Metadata_Sync') && text.includes(`'${FILTER}'`),
        );
        expect(seeded).toBe(true);
    }, MIGRATION_SCAN_TIMEOUT_MS);

    it.each(['migrations', 'migrations-pg'])('sets the same links in the line metadata-sync migration (%s)', (root) => {
        const text = lineSync(root);
        const [saves, ...checkParts] = text.split(/\n-- Check\b/);
        const checks = checkParts.join('\n');
        const blocks = saves.split('-- Save MJ: Entity Permissions').slice(1);
        expect(blocks).toHaveLength(Object.keys(GRANTS).length);
        const nameLiteral = `LOWER(${root === 'migrations' ? 'N' : ''}'${FILTER}')`;
        for (const id of Object.keys(GRANTS)) {
            const block = blocks.find((b) => b.includes(`'${id}'`));
            expect(block, `update of ${id}`).toBeDefined();
            for (const op of OPERATIONS) {
                expect(block).toMatch(new RegExp(`${op}RLSFilterID`));
            }
            expect(block!.split(nameLiteral).length - 1).toBe(OPERATIONS.length);
            for (const op of OPERATIONS) {
                expect(checks, `post-check of ${id} ${op}`).toMatch(new RegExp(`'${id}'[^\\n]*'${op}RLSFilterID', ${root === 'migrations' ? 'N' : ''}'${FILTER}'`));
            }
        }
    }, MIGRATION_SCAN_TIMEOUT_MS);
});

describe('Caching on the magic-link filtered per-user entities', () => {
    const cachingPath = join(repoRoot, 'metadata/entities/.phase1-sensitive-rls-caching.json');
    const CACHING_OFF = ['MJ: User Settings', 'MJ: User Notification Preferences'];

    it('turns caching off in metadata', () => {
        const records = JSON.parse(readFileSync(cachingPath, 'utf8')) as Array<{ fields: { Name: string; AllowCaching?: boolean } }>;
        const off = records.filter((r) => r.fields.AllowCaching === false).map((r) => r.fields.Name);
        expect(off).toEqual(expect.arrayContaining(CACHING_OFF));
    });

    it.each(['migrations', 'migrations-pg'])('sets AllowCaching off in the line metadata-sync migration and checks it (%s)', (root) => {
        const [saves, ...checkParts] = lineSync(root).split(/\n-- Check\b/);
        const checks = checkParts.join('\n');
        const blocks = saves.split('-- Save MJ: Entities').slice(1);
        for (const name of CACHING_OFF) {
            const block = blocks.find((b) => b.includes(`'${name}')`));
            expect(block, `update of ${name}`).toBeDefined();
            expect(block).toMatch(/AllowCaching_\w+ (=|:=) (0|FALSE)/);
            expect(block).toMatch(/spUpdateEntity/);
            expect(checks, `caching check of ${name}`).toContain(`'${name}'`);
        }
        expect(checks).toMatch(/AllowCaching\]?"? <> (0|FALSE)/);
    }, MIGRATION_SCAN_TIMEOUT_MS);
});
