/**
 * The line gets metadata only through `mj migrate`, so the API flags of MJ: Credentials.Values in the
 * shipped metadata JSON also ship as a line metadata-sync migration. This checks that both migrations
 * (SQL Server and PostgreSQL) set what the JSON says.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const SYNC_FILE = 'V202611161611__v6.3.x__Line_Metadata_Sync_Encrypted_Field_Handling';
const FIELD_LOOKUP = '@lookup:MJ: Entity Fields.EntityID=@lookup:MJ: Entities.Name=MJ: Credentials&Name=Values';

interface FieldRecord {
    fields: { Encrypt: boolean; AllowDecryptInAPI: boolean; SendEncryptedValue: boolean };
    primaryKey: { ID: string };
}
interface EntityRecord {
    relatedEntities: { 'MJ: Entity Fields': FieldRecord[] };
}

function read(path: string): string {
    return readFileSync(join(repoRoot, path), 'utf8');
}

describe('line metadata sync of MJ: Credentials.Values', () => {
    it('the metadata JSON keeps the value encrypted and away from API callers', () => {
        const [entity] = JSON.parse(read('metadata/entities/.credentials-encryption-fields.json')) as EntityRecord[];
        const record = entity.relatedEntities['MJ: Entity Fields'].find((r) => r.primaryKey.ID === FIELD_LOOKUP);
        expect(record?.fields).toMatchObject({ Encrypt: true, AllowDecryptInAPI: false, SendEncryptedValue: false });
    });

    it.each([
        [`migrations/v6/${SYNC_FILE}.sql`, '0'],
        [`migrations-pg/v6/${SYNC_FILE}.pg.sql`, 'FALSE'],
    ])('%s sets the same flags on the same field', (path, off) => {
        const sql = read(path).replace(/^--.*$/gm, '');
        expect(sql).toMatch(new RegExp(`AllowDecryptInAPI["\\]] = ${off}`));
        expect(sql).toMatch(new RegExp(`SendEncryptedValue["\\]] = ${off}`));
        expect(sql).toContain("'MJ: Credentials'");
        expect(sql).toContain("'Values'");
        expect(sql.match(/^UPDATE /gm)).toHaveLength(1);
    });
});
