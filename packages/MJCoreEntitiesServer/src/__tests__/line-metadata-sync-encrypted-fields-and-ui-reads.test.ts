/**
 * The line gets metadata only through `mj migrate`, so the field encryption flags and the UI role
 * read limits in the shipped metadata JSON also ship as a line metadata-sync migration. This test
 * reads both JSON files and both migrations (SQL Server and PostgreSQL) and checks they name the
 * same fields, entities, key and row filter.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIELDS_JSON = 'metadata/entities/.mcp-secrets-encryption-fields.json';
const PERMISSIONS_JSON = 'metadata/entity-permissions/.secret-store-permissions.json';
const SYNC_FILE = 'V202611161610__v6.3.x__Line_Metadata_Sync_Secret_Value_Handling';
const MIGRATIONS = [`migrations/v5/${SYNC_FILE}.sql`, `migrations-pg/v5/${SYNC_FILE}.pg.sql`];

const ENTITY_LOOKUP = '@lookup:MJ: Entities.Name=';
const FIELD_LOOKUP = /^@lookup:MJ: Entity Fields\.EntityID=@lookup:MJ: Entities\.Name=(.+)&Name=(.+)$/;
const PERMISSION_LOOKUP = /^@lookup:MJ: Entity Permissions\.EntityID=@lookup:MJ: Entities\.Name=(.+)&RoleID=@lookup:MJ: Roles\.Name=(.+)&Type=(.+)$/;
const FILTER_LOOKUP = '@lookup:MJ: Row Level Security Filters.Name=';

interface FieldRecord {
    fields: { Encrypt: boolean; EncryptionKeyID: string; AllowDecryptInAPI: boolean; SendEncryptedValue: boolean };
    primaryKey: { ID: string };
}
interface EntityRecord {
    primaryKey: { ID: string };
    relatedEntities: { 'MJ: Entity Fields': FieldRecord[] };
}
interface PermissionRecord {
    primaryKey: { ID: string };
    fields: { CanRead?: boolean; ReadRLSFilterID?: string };
}

function read(path: string): string {
    return readFileSync(join(repoRoot, path), 'utf8');
}

/** The SQL text of the statement that sets `column`, up to the next blank line. */
function statementSetting(sql: string, column: RegExp): string {
    const statements = sql.split(/\n\s*\n/).filter((s) => /^UPDATE /m.test(s));
    const match = statements.find((s) => column.test(s));
    expect(match, `statement setting ${column}`).toBeDefined();
    return match!;
}

function encryptedFields(): Array<{ entity: string; field: string; record: FieldRecord }> {
    const out: Array<{ entity: string; field: string; record: FieldRecord }> = [];
    for (const entity of JSON.parse(read(FIELDS_JSON)) as EntityRecord[]) {
        for (const record of entity.relatedEntities['MJ: Entity Fields']) {
            const m = FIELD_LOOKUP.exec(record.primaryKey.ID);
            expect(m, record.primaryKey.ID).not.toBeNull();
            expect(entity.primaryKey.ID).toBe(`${ENTITY_LOOKUP}${m![1]}`);
            out.push({ entity: m![1], field: m![2], record });
        }
    }
    return out;
}

function permissions(): Array<{ entity: string; role: string; type: string; fields: PermissionRecord['fields'] }> {
    return (JSON.parse(read(PERMISSIONS_JSON)) as PermissionRecord[]).map((p) => {
        const m = PERMISSION_LOOKUP.exec(p.primaryKey.ID);
        expect(m, p.primaryKey.ID).not.toBeNull();
        return { entity: m![1], role: m![2], type: m![3], fields: p.fields };
    });
}

describe.each(MIGRATIONS)('line metadata sync %s', (path) => {
    const sql = read(path);

    it('encrypts every field the metadata encrypts, with the same key and API flags', () => {
        const fields = encryptedFields();
        expect(fields).toHaveLength(5);
        const statement = statementSetting(sql, /"?Encrypt"?\]? = (1|TRUE)/);
        for (const { entity, field, record } of fields) {
            expect(record.fields).toEqual({
                Encrypt: true,
                EncryptionKeyID: '@lookup:MJ: Encryption Keys.Name=Base Encryption Key',
                AllowDecryptInAPI: false,
                SendEncryptedValue: false,
            });
            expect(statement).toContain(`'${entity}'`);
            expect(statement).toContain(`'${field}'`);
        }
        expect(statement).toContain(`'Base Encryption Key'`);
        expect(statement).toMatch(/"?AllowDecryptInAPI"?\]? = (0|FALSE)/);
        expect(statement).toMatch(/"?SendEncryptedValue"?\]? = (0|FALSE)/);
    });

    it('turns off the UI role read on every entity the metadata turns it off on', () => {
        const denied = permissions().filter((p) => p.fields.CanRead === false);
        expect(denied.map((p) => p.entity).sort()).toEqual(['MJ: Communication Logs', 'MJ: Credentials', 'MJ: O Auth Client Registrations']);
        const statement = statementSetting(sql, /"?CanRead"?\]? = (0|FALSE)/);
        for (const p of denied) {
            expect([p.role, p.type]).toEqual(['UI', 'Allow']);
            expect(statement).toContain(`'${p.entity}'`);
        }
        expect(statement).toContain(`'UI'`);
        expect(statement).toContain(`'Allow'`);
    });

    it('sets the same read row filter on the same UI grant', () => {
        const filtered = permissions().filter((p) => p.fields.ReadRLSFilterID);
        expect(filtered).toHaveLength(1);
        const [p] = filtered;
        expect([p.entity, p.role, p.type]).toEqual(['MJ: Action Execution Logs', 'UI', 'Allow']);
        const statement = statementSetting(sql, /"?ReadRLSFilterID"?\]? = /);
        expect(statement).toContain(`'${p.entity}'`);
        expect(statement).toContain(`'${p.fields.ReadRLSFilterID!.slice(FILTER_LOOKUP.length)}'`);
    });

    it('changes data only', () => {
        const code = sql.replace(/--.*$/gm, '');
        expect(code).not.toMatch(/\b(CREATE|ALTER|DROP|DELETE|INSERT)\b/i);
    });
});
