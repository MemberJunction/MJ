/**
 * The Magic Link Baseline role's grants on MJ: Workspaces, MJ: Workspace Items and MJ: User
 * Favorites carry a row filter on each granted operation. This test reads the shipped permission
 * metadata and the line's migrations: every filter a grant names must be seeded by a migration
 * (SQL Server and PostgreSQL), and the line metadata-sync migration must set the same links.
 * Caching is off for MJ: Workspace Items and MJ: User Favorites, in metadata and in that migration.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const permissionsPath = join(repoRoot, 'metadata/entity-permissions/.entity-permissions.json');
const cachingPath = join(repoRoot, 'metadata/entities/.agent-notes-and-user-metadata-rls-caching.json');
const CACHING_OFF = ['MJ: Workspace Items', 'MJ: User Favorites'];
const SEED_FILE = 'V202611161600__v6.3.x__Magic_Link_Workspace_Row_Filters';
const LINE_SYNC_FILE = 'V202611161601__v6.3.x__Line_Metadata_Sync_Magic_Link_Workspace_Row_Filters';

const ROLE_LOOKUP = '@lookup:MJ: Roles.Name=Magic Link Baseline';
const FILTER_LOOKUP_PREFIX = '@lookup:MJ: Row Level Security Filters.Name=';
const OPERATIONS = ['Read', 'Create', 'Update', 'Delete'] as const;
/** Tests that scan every migration file get more than vitest's 5s default on loaded CI runners. */
const MIGRATION_SCAN_TIMEOUT_MS = 30_000;

/** Permission record ID → entity it grants and the row filter on each granted operation. */
const GRANTS: Record<string, { entity: string; filter: string }> = {
    '677F4E7E-9EB6-4335-A2D6-01D759AD79DD': { entity: 'MJ: Workspaces', filter: 'Magic Link: Own Rows by UserID' },
    '68F43C79-53AF-43D5-9434-47CBE82C2276': { entity: 'MJ: Workspace Items', filter: 'Magic Link: Own Workspace Items' },
    'BFD5321D-B170-432F-945B-223A92EA35E2': { entity: 'MJ: User Favorites', filter: 'Magic Link: Own Non-Anonymous Rows by UserID' },
};

type PermissionFields = Record<string, string | boolean | undefined>;

interface PermissionRecord {
    fields: PermissionFields;
    primaryKey: { ID: string };
}

function loadGrant(id: string): PermissionFields {
    const records = JSON.parse(readFileSync(permissionsPath, 'utf8')) as PermissionRecord[];
    const record = records.find((r) => r.primaryKey.ID === id);
    expect(record, `permission record ${id}`).toBeDefined();
    return record!.fields;
}

function filterName(lookup: unknown): string | undefined {
    return typeof lookup === 'string' && lookup.startsWith(FILTER_LOOKUP_PREFIX)
        ? lookup.slice(FILTER_LOOKUP_PREFIX.length)
        : undefined;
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

/** The text of each block that starts with `marker`, ending before the closing checks. */
function saveBlocks(text: string, marker: string): string[] {
    return text.split(marker).slice(1).map((b) => b.split(/\n-- Check\b/)[0]);
}

/** `true` when a migration other than a line metadata sync contains the quoted filter name. */
function seeds(all: Map<string, string>, name: string): boolean {
    const quoted = `'${name.replace(/'/g, "''")}'`;
    return [...all.entries()].some(([file, text]) => !file.includes('Line_Metadata_Sync') && text.includes(quoted));
}

describe('Magic Link Baseline grants on workspace entities', () => {
    it.each(Object.entries(GRANTS).map(([id, g]) => [id, g.entity, g.filter]))(
        'sets the expected row filter on every granted operation of %s (%s: %s)',
        (id, entity, filter) => {
            const grant = loadGrant(id);
            expect(grant.RoleID).toBe(ROLE_LOOKUP);
            expect(grant.EntityID).toBe(`@lookup:MJ: Entities.Name=${entity}`);
            const otherwiseFiltered = OPERATIONS.filter((op) => grant[`Can${op}`] === true && filterName(grant[`${op}RLSFilterID`]) !== filter);
            expect(otherwiseFiltered).toEqual([]);
        },
    );

    it('names only filters that a SQL Server and a PostgreSQL migration seed', () => {
        const names = new Set<string>();
        for (const id of Object.keys(GRANTS)) {
            const grant = loadGrant(id);
            for (const op of OPERATIONS) {
                const name = filterName(grant[`${op}RLSFilterID`]);
                if (name) names.add(name);
            }
        }
        const sqlServer = migrations('migrations');
        const postgres = migrations('migrations-pg');
        const missing = [...names].filter((n) => !seeds(sqlServer, n) || !seeds(postgres, n));
        expect(missing).toEqual([]);
    }, MIGRATION_SCAN_TIMEOUT_MS);

    it.each(['migrations', 'migrations-pg'])('sets the same links in the line metadata-sync migration (%s)', (root) => {
        const all = migrations(root);
        const file = [...all.keys()].find((f) => f.startsWith(LINE_SYNC_FILE));
        expect(file, `${LINE_SYNC_FILE} in ${root}`).toBeDefined();
        const blocks = saveBlocks(all.get(file!)!, '-- Save MJ: Entity Permissions');
        for (const [id, { filter: name }] of Object.entries(GRANTS)) {
            const block = blocks.find((b) => b.includes(`'${id}'`));
            expect(block, `update of ${id}`).toBeDefined();
            for (const op of OPERATIONS) {
                expect(block).toMatch(new RegExp(`${op}RLSFilterID`));
            }
            const lookups = block!.split(`LOWER(${root === 'migrations' ? 'N' : ''}'${name}')`).length - 1;
            expect(lookups).toBe(OPERATIONS.length);
        }
    }, MIGRATION_SCAN_TIMEOUT_MS);

    it.each([
        ['migrations', "[UserID] = ''{{UserID}}'' AND [UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008''", "[WorkspaceID] IN (SELECT [w].[ID] FROM [${flyway:defaultSchema}].[Workspace] [w] WHERE [w].[UserID] = ''{{UserID}}'' AND [w].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008''"],
        ['migrations-pg', `CAST("UserID" AS uuid) = ''{{UserID}}'' AND CAST("UserID" AS uuid) <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008''`, `CAST("WorkspaceID" AS uuid) IN (SELECT w."ID" FROM "__mj"."Workspace" w WHERE w."UserID" = ''{{UserID}}'' AND w."UserID" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008''`],
    ])('seeds the expected filter text (%s)', (root, ownRows, ownItems) => {
        const seed = [...migrations(root).entries()].find(([file]) => file.startsWith(SEED_FILE));
        expect(seed, `${SEED_FILE} in ${root}`).toBeDefined();
        expect(seed![1]).toContain(ownRows);
        expect(seed![1]).toContain(ownItems);
    }, MIGRATION_SCAN_TIMEOUT_MS);

    it('turns caching off for MJ: Workspace Items and MJ: User Favorites', () => {
        const records = JSON.parse(readFileSync(cachingPath, 'utf8')) as Array<{ fields: { Name: string; AllowCaching?: boolean } }>;
        const off = records.filter((r) => r.fields.AllowCaching === false).map((r) => r.fields.Name);
        expect(off).toEqual(expect.arrayContaining(CACHING_OFF));
    });

    it.each(['migrations', 'migrations-pg'])('sets AllowCaching off in the line metadata-sync migration (%s)', (root) => {
        const all = migrations(root);
        const file = [...all.keys()].find((f) => f.startsWith(LINE_SYNC_FILE));
        expect(file, `${LINE_SYNC_FILE} in ${root}`).toBeDefined();
        const blocks = saveBlocks(all.get(file!)!, '-- Save MJ: Entities');
        for (const name of CACHING_OFF) {
            const block = blocks.find((b) => b.includes(`'${name}')`));
            expect(block, `update of ${name}`).toBeDefined();
            expect(block).toMatch(/AllowCaching_\w+ (=|:=) (0|FALSE)/);
            expect(block).toMatch(/spUpdateEntity/);
        }
    }, MIGRATION_SCAN_TIMEOUT_MS);
});
