import { describe, it, expect, beforeEach } from 'vitest';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { CRUDType, BaseViewGenerationContext } from '../Database/codeGenDatabaseProvider';
import { SQLCodeGenBase } from '../Database/sql_codegen';
import { EntityInfo, EntityFieldInfo, EntityPermissionInfo } from '@memberjunction/core';

/**
 * Creates a mock EntityInfo using the constructor init data pattern.
 * EntityInfo.Fields can only be set through the constructor via _Fields/EntityFields.
 */
function createMockEntity(
    overrides: Record<string, unknown> = {},
    fieldOverrides?: Record<string, unknown>[],
    permissionOverrides?: Record<string, unknown>[]
): EntityInfo {
    // Note: For nvarchar, Length is in bytes (2x character count) per SQL Server metadata
    const defaultFields = fieldOverrides || [
        {
            ID: 'pk-field-1',
            Name: 'ID',
            Type: 'uniqueidentifier',
            Length: 16,
            IsPrimaryKey: true,
            AllowsNull: false,
            AllowUpdateAPI: true,
            IsVirtual: false,
            AutoIncrement: false,
            DefaultValue: 'newsequentialid()',
        },
        {
            ID: 'name-field-1',
            Name: 'Name',
            Type: 'nvarchar',
            Length: 510, // 255 chars * 2 bytes
            IsPrimaryKey: false,
            AllowsNull: false,
            AllowUpdateAPI: true,
            IsVirtual: false,
            AutoIncrement: false,
            DefaultValue: '',
        },
        {
            ID: 'email-field-1',
            Name: 'Email',
            Type: 'nvarchar',
            Length: 1000, // 500 chars * 2 bytes
            IsPrimaryKey: false,
            AllowsNull: true,
            AllowUpdateAPI: true,
            IsVirtual: false,
            AutoIncrement: false,
            DefaultValue: '',
        },
    ];

    const initData = {
        ID: 'entity-1',
        Name: 'Test Entity',
        SchemaName: '__mj',
        BaseTable: 'TestEntity',
        BaseTableCodeName: 'TestEntity',
        BaseView: 'vwTestEntities',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        CascadeDeletes: false,
        DeleteType: 'Hard',
        spCreate: '',
        spUpdate: '',
        spDelete: '',
        EntityFields: defaultFields,
        EntityPermissions: permissionOverrides || [],
        ...overrides,
    };

    return new EntityInfo(initData);
}

describe('PostgreSQLCodeGenProvider', () => {
    let provider: PostgreSQLCodeGenProvider;

    beforeEach(() => {
        provider = new PostgreSQLCodeGenProvider();
    });

    describe('PlatformKey and Dialect', () => {
        it('should return postgresql as PlatformKey', () => {
            expect(provider.PlatformKey).toBe('postgresql');
        });

        it('should return a PostgreSQLDialect instance', () => {
            expect(provider.Dialect.PlatformKey).toBe('postgresql');
        });
    });

    describe('generateDropGuard', () => {
        it('should generate DROP VIEW IF EXISTS', () => {
            const sql = provider.generateDropGuard('VIEW', '__mj', 'vwTestEntities');
            expect(sql).toContain('DROP VIEW IF EXISTS');
            expect(sql).toContain('__mj');
            expect(sql).toContain('"vwTestEntities"');
            expect(sql).toContain('CASCADE');
        });

        it('should generate DROP FUNCTION IF EXISTS', () => {
            const sql = provider.generateDropGuard('FUNCTION', '__mj', 'fn_create_test');
            expect(sql).toContain('DROP FUNCTION IF EXISTS');
            expect(sql).toContain('CASCADE');
        });

        it('should generate DROP PROCEDURE IF EXISTS', () => {
            const sql = provider.generateDropGuard('PROCEDURE', '__mj', 'some_proc');
            expect(sql).toContain('DROP PROCEDURE IF EXISTS');
        });
    });

    describe('getCRUDRoutineName', () => {
        // PG codegen now emits sp{Verb}{TableCodeName} (PascalCase) to match the
        // baseline-ported SP names (which are SQL Server names ported verbatim into
        // PG) and the runtime PostgreSQLDataProvider, which calls procs by that
        // exact convention. Earlier we emitted `fn_<verb>_<snake>` and the runtime
        // could never find the function.
        it('should generate spCreate name matching baseline convention', () => {
            const entity = createMockEntity();
            const name = provider.getCRUDRoutineName(entity, CRUDType.Create);
            expect(name).toBe('spCreateTestEntity');
        });

        it('should generate spUpdate name matching baseline convention', () => {
            const entity = createMockEntity();
            const name = provider.getCRUDRoutineName(entity, CRUDType.Update);
            expect(name).toBe('spUpdateTestEntity');
        });

        it('should generate spDelete name matching baseline convention', () => {
            const entity = createMockEntity();
            const name = provider.getCRUDRoutineName(entity, CRUDType.Delete);
            expect(name).toBe('spDeleteTestEntity');
        });

        it('should use custom SP name when set on entity', () => {
            const entity = createMockEntity({ spCreate: 'custom_fn_create' });
            expect(provider.getCRUDRoutineName(entity, CRUDType.Create)).toBe('custom_fn_create');
        });
    });

    describe('generateBaseView', () => {
        it('should generate CREATE OR REPLACE VIEW', () => {
            const entity = createMockEntity();
            const context: BaseViewGenerationContext = {
                entity,
                relatedFieldsSelect: '',
                relatedFieldsJoins: '',
                parentFieldsSelect: '',
                parentJoins: '',
                rootFieldsSelect: '',
                rootJoins: '',
                EmbedsRecordNameSQL: false,
            };

            const sql = provider.generateBaseView(context);
            expect(sql).toContain('CREATE OR REPLACE VIEW');
            expect(sql).toContain('"__mj"."vwTestEntities"');
            expect(sql).toContain('t.*');
            expect(sql).toContain('"__mj"."TestEntity" AS t');
        });

        it('should include soft delete WHERE clause', () => {
            const entity = createMockEntity({ DeleteType: 'Soft' });
            const context: BaseViewGenerationContext = {
                entity,
                relatedFieldsSelect: '',
                relatedFieldsJoins: '',
                parentFieldsSelect: '',
                parentJoins: '',
                rootFieldsSelect: '',
                rootJoins: '',
                EmbedsRecordNameSQL: false,
            };

            const sql = provider.generateBaseView(context);
            expect(sql).toContain('IS NULL');
            expect(sql).toContain('__mj_DeletedAt');
        });

        it('should include related fields and joins when provided', () => {
            const entity = createMockEntity();
            const context: BaseViewGenerationContext = {
                entity,
                relatedFieldsSelect: 'r."CategoryName"',
                relatedFieldsJoins: 'LEFT OUTER JOIN __mj."Categories" AS r ON t."CategoryID" = r."ID"',
                parentFieldsSelect: '',
                parentJoins: '',
                rootFieldsSelect: '',
                rootJoins: '',
                EmbedsRecordNameSQL: false,
            };

            const sql = provider.generateBaseView(context);
            expect(sql).toContain('r."CategoryName"');
            expect(sql).toContain('LEFT OUTER JOIN');
        });

        it('should only emit DROP VIEW inside the 42P16 EXCEPTION recovery block', () => {
            // The base view generator wraps CREATE OR REPLACE in a DO block that
            // catches invalid_table_definition (42P16 — raised when the column
            // list changes in a way OR REPLACE can't accept) and falls back to
            // DROP VIEW IF EXISTS ... CASCADE; CREATE VIEW. The DROP is the
            // recovery path, not the default. Regression guard: the only DROP
            // VIEW in the output must live inside that EXCEPTION block.
            const entity = createMockEntity();
            const context: BaseViewGenerationContext = {
                entity,
                relatedFieldsSelect: '',
                relatedFieldsJoins: '',
                parentFieldsSelect: '',
                parentJoins: '',
                rootFieldsSelect: '',
                rootJoins: '',
                EmbedsRecordNameSQL: false,
            };

            const sql = provider.generateBaseView(context);
            // Recovery path is present
            expect(sql).toMatch(/EXCEPTION\s+WHEN\s+invalid_table_definition/i);
            expect(sql).toMatch(/\bDROP\s+VIEW\s+IF\s+EXISTS\b[^;]*\bCASCADE\b/i);
            // No DROP VIEW outside the EXCEPTION block (i.e. before it)
            const beforeException = sql.split(/EXCEPTION\s+WHEN\s+invalid_table_definition/i)[0];
            expect(beforeException).not.toMatch(/\bDROP\s+VIEW\b/i);
        });
    });

    describe('generateCRUDCreate', () => {
        it('should generate CREATE FUNCTION returning SETOF view', () => {
            const entity = createMockEntity();
            const sql = provider.generateCRUDCreate(entity);

            expect(sql).toContain('CREATE OR REPLACE FUNCTION');
            expect(sql).toContain('spCreateTestEntity');
            expect(sql).toContain('RETURNS SETOF');
            expect(sql).toContain('vwTestEntities');
            expect(sql).toContain('INSERT INTO');
            expect(sql).toContain('RETURN QUERY');
            expect(sql).toContain('LANGUAGE plpgsql');
        });

        it('should use COALESCE with gen_random_uuid() for UUID primary keys', () => {
            const entity = createMockEntity();
            const sql = provider.generateCRUDCreate(entity);

            // UUID PKs use pre-INSERT variable assignment instead of RETURNING
            expect(sql).toContain('COALESCE');
            expect(sql).toContain('gen_random_uuid()');
            expect(sql).toContain('v_new_id');
        });

        it('should generate params with p_ prefix', () => {
            const entity = createMockEntity();
            const sql = provider.generateCRUDCreate(entity);

            expect(sql).toContain('p_name');
            expect(sql).toContain('p_email');
        });

        it('does NOT list composite-PK columns twice in the INSERT (regression: column "x" specified more than once)', () => {
            // A composite-PK junction (e.g. hubspot.assoc_contacts_companies) whose PK columns are
            // caller-supplied data. buildCreateInsertStrategy prepends the PK columns explicitly; the
            // field list must therefore EXCLUDE them, or PostgreSQL rejects the INSERT with
            // `column "company_id" specified more than once`.
            const entity = createMockEntity(
                { BaseTable: 'assoc_contacts_companies', BaseTableCodeName: 'AssocContactsCompanies', SchemaName: 'hubspot', BaseView: 'vwAssoc_contacts_companies' },
                [
                    { ID: 'pk1', Name: 'company_id', CodeName: 'company_id', Type: 'text', Length: 0, IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                    { ID: 'pk2', Name: 'contact_id', CodeName: 'contact_id', Type: 'text', Length: 0, IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                    { ID: 'd1', Name: 'association_type', CodeName: 'association_type', Type: 'text', Length: 0, IsPrimaryKey: false, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                ]
            );
            const sql = provider.generateCRUDCreate(entity);
            const m = sql.match(/INSERT INTO[\s\S]*?\(([\s\S]*?)\)\s*VALUES/i);
            expect(m).toBeTruthy();
            const colList = m![1];
            const count = (name: string) => (colList.match(new RegExp(`"${name}"`, 'g')) || []).length;
            // each PK column appears EXACTLY once (the bug emitted them twice)
            expect(count('company_id')).toBe(1);
            expect(count('contact_id')).toBe(1);
            // and they are still present (not stripped out entirely)
            expect(colList).toContain('"company_id"');
            expect(colList).toContain('"contact_id"');
        });
    });

    describe('generateCRUDUpdate', () => {
        it('should generate UPDATE function', () => {
            const entity = createMockEntity();
            const sql = provider.generateCRUDUpdate(entity);

            expect(sql).toContain('CREATE OR REPLACE FUNCTION');
            expect(sql).toContain('spUpdateTestEntity');
            expect(sql).toContain('RETURNS SETOF');
            expect(sql).toContain('UPDATE');
            expect(sql).toContain('SET');
            expect(sql).toContain('ROW_COUNT');
        });

        it('should include PK in WHERE clause', () => {
            const entity = createMockEntity();
            const sql = provider.generateCRUDUpdate(entity);

            expect(sql).toContain('"ID" = p_id');
        });

        it('should return empty on zero rows affected', () => {
            const entity = createMockEntity();
            const sql = provider.generateCRUDUpdate(entity);

            expect(sql).toContain('v_updated_count = 0');
            expect(sql).toContain('RETURN;');
        });
    });

    describe('generateCRUDCreate / generateCRUDUpdate (JSON-arg shape for wide entities)', () => {
        // Build an entity that will project past POSTGRESQL_PROCEDURE_PARAM_LIMIT (90)
        // under broad rule. ~50 nullable cols × 2 (base + _Clear) + ~10 not-null cols + PK
        // = comfortably over 90.
        function createWideEntity(): EntityInfo {
            const fields: Record<string, unknown>[] = [
                {
                    ID: 'pk',
                    Name: 'ID',
                    Type: 'uniqueidentifier',
                    Length: 16,
                    IsPrimaryKey: true,
                    AllowsNull: false,
                    AllowUpdateAPI: true,
                    IsVirtual: false,
                    AutoIncrement: false,
                    DefaultValue: 'newsequentialid()',
                },
            ];
            for (let i = 0; i < 10; i++) {
                fields.push({
                    ID: `not-null-${i}`,
                    Name: `RequiredCol${i}`,
                    Type: 'nvarchar',
                    Length: 100,
                    IsPrimaryKey: false,
                    AllowsNull: false,
                    AllowUpdateAPI: true,
                    IsVirtual: false,
                    AutoIncrement: false,
                    DefaultValue: '',
                });
            }
            for (let i = 0; i < 50; i++) {
                fields.push({
                    ID: `nullable-${i}`,
                    Name: `OptionalCol${i}`,
                    Type: i % 4 === 0 ? 'int' : i % 4 === 1 ? 'datetimeoffset' : i % 4 === 2 ? 'bit' : 'nvarchar',
                    Length: 100,
                    IsPrimaryKey: false,
                    AllowsNull: true,
                    AllowUpdateAPI: true,
                    IsVirtual: false,
                    AutoIncrement: false,
                    DefaultValue: '',
                });
            }
            return createMockEntity({ BaseTable: 'WideEntity', BaseTableCodeName: 'WideEntity', BaseView: 'vwWideEntities' }, fields);
        }

        it('UPDATE wide entity uses single p_data JSONB param', () => {
            const entity = createWideEntity();
            const sql = provider.generateCRUDUpdate(entity);
            expect(sql).toContain('JSON-arg shape');
            expect(sql).toContain('(p_data JSONB)');
            // No typed-param explosion:
            expect(sql).not.toMatch(/p_optionalcol\d+\s+(integer|timestamp|boolean|nvarchar|text)/i);
        });

        it('JSON-arg sproc header: RETURNS and AS $$ on separate lines', () => {
            // Matches the existing migration-file convention (multi-line declaration).
            // pg_get_functiondef and the rest of MJ's PG migrations all emit RETURNS
            // on its own line followed by AS $$ on the next; keeping the codegen
            // template aligned makes diffs against re-extracted sprocs trivially clean.
            const entity = createWideEntity();
            expect(provider.generateCRUDUpdate(entity)).toMatch(/RETURNS SETOF [^\n]+\nAS \$\$/);
            expect(provider.generateCRUDUpdate(entity)).not.toMatch(/RETURNS SETOF [^\n]+ AS \$\$/);
            expect(provider.generateCRUDCreate(entity)).toMatch(/RETURNS SETOF [^\n]+\nAS \$\$/);
            expect(provider.generateCRUDCreate(entity)).not.toMatch(/RETURNS SETOF [^\n]+ AS \$\$/);
        });

        it('UPDATE wide entity body uses CASE WHEN p_data ? for each writable column', () => {
            const entity = createWideEntity();
            const sql = provider.generateCRUDUpdate(entity);
            expect(sql).toContain(`CASE WHEN p_data ? 'OptionalCol0' THEN`);
            expect(sql).toContain(`CASE WHEN p_data ? 'RequiredCol0' THEN`);
            // ELSE branch preserves the existing column value
            expect(sql).toMatch(/ELSE "OptionalCol0" END/);
        });

        it('UPDATE wide entity body always touches __mj_UpdatedAt', () => {
            const entity = createWideEntity();
            const sql = provider.generateCRUDUpdate(entity);
            expect(sql).toContain('"__mj_UpdatedAt" = NOW()');
        });

        it('UPDATE wide entity raises when p_data is missing the PK', () => {
            const entity = createWideEntity();
            const sql = provider.generateCRUDUpdate(entity);
            expect(sql).toMatch(/RAISE EXCEPTION.*p_data must include.*"ID"/);
        });

        it('UPDATE wide entity casts non-text columns appropriately', () => {
            const entity = createWideEntity();
            const sql = provider.generateCRUDUpdate(entity);
            // Integer cast (i % 4 === 0): OptionalCol0, OptionalCol4, ...
            expect(sql).toContain(`(p_data->>'OptionalCol0')::INT`);
            // Boolean cast (i % 4 === 2): OptionalCol2, OptionalCol6, ...
            expect(sql).toContain(`(p_data->>'OptionalCol2')::BOOLEAN`);
            // TIMESTAMPTZ cast (i % 4 === 1): OptionalCol1, OptionalCol5, ...
            expect(sql).toContain(`(p_data->>'OptionalCol1')::TIMESTAMPTZ`);
            // Plain text — no cast suffix
            expect(sql).toContain(`(p_data->>'OptionalCol3')`);
        });

        it('CREATE wide entity uses single p_data JSONB param and dynamic INSERT', () => {
            const entity = createWideEntity();
            const sql = provider.generateCRUDCreate(entity);
            expect(sql).toContain('JSON-arg shape');
            expect(sql).toContain('(p_data JSONB)');
            expect(sql).toContain(`format(`);
            expect(sql).toContain(`'INSERT INTO`);
            expect(sql).toContain('FOREACH v_field_name IN ARRAY');
        });

        it('CREATE wide entity passes p_data to EXECUTE via USING (not direct reference)', () => {
            // Regression guard: cast expressions inside the dynamic SQL string must
            // reference $1 (a positional parameter), and EXECUTE must bind p_data
            // to that parameter via USING. Referencing p_data directly inside the
            // dynamic SQL fails because it's not in scope of the EXECUTE'd query.
            const entity = createWideEntity();
            const sql = provider.generateCRUDCreate(entity);
            expect(sql).toContain('EXECUTE v_sql USING p_data');
            // Cast expressions in the value list should reference $1, not p_data.
            expect(sql).toContain(`($1->>''OptionalCol0'')::INT`);
            expect(sql).not.toMatch(/'\(p_data->>''[A-Za-z]+''\)/);
        });

        it('CREATE wide entity auto-generates UUID PK when absent from p_data', () => {
            const entity = createWideEntity();
            const sql = provider.generateCRUDCreate(entity);
            expect(sql).toContain(`IF p_data ? 'ID' THEN`);
            expect(sql).toContain('gen_random_uuid()');
        });

        it('narrow entities still emit typed-arg shape', () => {
            const entity = createMockEntity(); // 3 fields, well under the limit
            const createSql = provider.generateCRUDCreate(entity);
            const updateSql = provider.generateCRUDUpdate(entity);
            // No JSON-arg markers
            expect(createSql).not.toContain('p_data JSONB');
            expect(updateSql).not.toContain('p_data JSONB');
            expect(createSql).not.toContain('JSON-arg shape');
            expect(updateSql).not.toContain('JSON-arg shape');
            // Typed-arg markers present
            expect(createSql).toContain('p_name');
            expect(updateSql).toContain('"ID" = p_id');
        });

        it('spDelete stays typed-arg even on wide entities', () => {
            const entity = createWideEntity();
            const sql = provider.generateCRUDDelete(entity, '');
            expect(sql).not.toContain('p_data JSONB');
            expect(sql).toContain('p_id');
        });
    });

    describe('generateCRUDDelete', () => {
        it('should generate hard delete function', () => {
            const entity = createMockEntity({ DeleteType: 'Hard' });
            const sql = provider.generateCRUDDelete(entity, '');

            expect(sql).toContain('CREATE OR REPLACE FUNCTION');
            expect(sql).toContain('spDeleteTestEntity');
            expect(sql).toContain('DELETE FROM');
            expect(sql).toContain('RETURNS TABLE');
            expect(sql).toContain('#variable_conflict use_column');
        });

        it('should generate soft delete with UPDATE', () => {
            const entity = createMockEntity({ DeleteType: 'Soft' });
            const sql = provider.generateCRUDDelete(entity, '');

            expect(sql).not.toContain('DELETE FROM');
            expect(sql).toContain('UPDATE');
            expect(sql).toContain('__mj_DeletedAt');
            expect(sql).toContain('= NOW()');
        });

        it('should include cascade SQL when provided', () => {
            const entity = createMockEntity();
            const cascadeSQL = '    -- Cascade delete children\n    PERFORM __mj.fn_delete_child(v_rec."ID");';
            const sql = provider.generateCRUDDelete(entity, cascadeSQL);

            expect(sql).toContain('Cascade delete children');
        });

        it('should return NULL PKs on zero rows affected', () => {
            const entity = createMockEntity();
            const sql = provider.generateCRUDDelete(entity, '');

            expect(sql).toContain('v_affected_count = 0');
            expect(sql).toContain('NULL::UUID');
        });

        it('revokes default PUBLIC and pg_roles-guarded disallowed cdp_* EXECUTE/DML grants on CRUD routines and grants pg_roles-guarded routine EXECUTE + base-table DML ratchets', () => {
            const entity = createMockEntity({}, undefined, [
                { RoleSQLName: 'cdp_UI', CanCreate: true, CanUpdate: true, CanDelete: false },
                { RoleSQLName: 'cdp_Developer', CanCreate: true, CanUpdate: true, CanDelete: false },
            ]);
            const createSql = provider.generateCRUDCreate(entity);
            const updateSql = provider.generateCRUDUpdate(entity);
            const deleteSql = provider.generateCRUDDelete(entity, '');

            expect(createSql).toContain("SELECT p.oid::regprocedure AS sig");
            expect(createSql).toContain("p.prokind IN ('f', 'p')");
            expect(createSql).toContain("EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);");
            expect(createSql).toContain("IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN");
            expect(createSql).toContain("EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');");
            expect(createSql).toContain('REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(createSql).toContain(`EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM "cdp_Integration"';`);
            expect(createSql).toContain("IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN");
            expect(createSql).toContain(`EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTestEntity" TO "cdp_UI"';`);
            expect(createSql).toContain(`EXECUTE 'GRANT INSERT ON TABLE "__mj"."TestEntity" TO "cdp_UI"';`);
            expect(createSql).toContain(`EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TestEntity" TO "cdp_UI"';`);
            expect(createSql).toContain(`EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTestEntity" TO "cdp_Developer"';`);
            expect(createSql).toContain(`EXECUTE 'GRANT INSERT ON TABLE "__mj"."TestEntity" TO "cdp_Developer"';`);
            expect(createSql).toContain(`EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TestEntity" TO "cdp_Developer"';`);
            expect(createSql).not.toContain('GRANT EXECUTE ON FUNCTION "__mj"."spCreateTestEntity" TO "cdp_Integration"');
            expect(createSql).not.toContain('GRANT INSERT ON TABLE "__mj"."TestEntity" TO "cdp_Integration"');
            expect(createSql).not.toContain('GRANT SELECT ("ID") ON TABLE "__mj"."TestEntity" TO "cdp_Integration"');
            const createStrippedDO = createSql.replace(/DO \$\$[\s\S]*?END \$\$;/g, '');
            expect(createStrippedDO).not.toContain('FROM "cdp_');
            expect(createStrippedDO).not.toContain('TO "cdp_');
            expect(createStrippedDO).not.toContain('GRANT ');

            expect(updateSql).toContain("p.proname = 'spUpdateTestEntity'");
            expect(updateSql).toContain(`EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."TestEntity" FROM "cdp_Integration"';`);
            expect(updateSql).toContain(`EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTestEntity" TO "cdp_UI"';`);
            expect(updateSql).toContain(`EXECUTE 'GRANT UPDATE ON TABLE "__mj"."TestEntity" TO "cdp_UI"';`);
            expect(updateSql).toContain(`EXECUTE 'GRANT SELECT ("ID", "Name", "Email") ON TABLE "__mj"."TestEntity" TO "cdp_UI"';`);

            expect(deleteSql).toContain("p.proname = 'spDeleteTestEntity'");
            expect(deleteSql).toContain("EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);");
            expect(deleteSql).toContain(`EXECUTE 'REVOKE DELETE ON TABLE "__mj"."TestEntity" FROM "cdp_UI"';`);
            expect(deleteSql).toContain(`EXECUTE 'REVOKE DELETE ON TABLE "__mj"."TestEntity" FROM "cdp_Developer"';`);
            expect(deleteSql).toContain(`EXECUTE 'REVOKE DELETE ON TABLE "__mj"."TestEntity" FROM "cdp_Integration"';`);
            expect(deleteSql).toContain('REVOKE DELETE ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(deleteSql).not.toContain('GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTestEntity"');
            expect(deleteSql).not.toContain('GRANT DELETE ON TABLE "__mj"."TestEntity"');
            expect(deleteSql).not.toContain('GRANT SELECT ("ID") ON TABLE "__mj"."TestEntity"');
        });

        it('grants column-level SELECT for CRUD WHERE/RETURNING/COALESCE (and soft-delete UPDATE on __mj_DeletedAt) without exposing table-wide SELECT * (Finding 1425)', () => {
            const softEntity = createMockEntity({ DeleteType: 'Soft' }, [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                { ID: 'f2', Name: 'Name', IsPrimaryKey: false, Type: 'nvarchar', Length: 255, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                { ID: 'f3', Name: 'ReadOnlySecret', IsPrimaryKey: false, Type: 'nvarchar', Length: 255, AllowsNull: true, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                { ID: 'f4', Name: '__mj_DeletedAt', IsPrimaryKey: false, Type: 'datetimeoffset', Length: 0, AllowsNull: true, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
            ], [
                { RoleSQLName: 'custom_writer', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
                { RoleSQLName: 'custom_deleter_only', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: true },
                { RoleSQLName: 'custom_reader_only', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
                { RoleSQLName: 'custom_write_no_read', CanRead: false, CanCreate: false, CanUpdate: true, CanDelete: false },
            ]);

            const viewPermSql = provider.generateViewPermissions(softEntity);
            const updateSql = provider.generateCRUDUpdate(softEntity);
            const deleteSql = provider.generateCRUDDelete(softEntity, '');

            // In view permissions' ELSE branch (owner-rights view): table-level REVOKE SELECT runs BEFORE
            // column-level GRANT SELECT for custom write roles, while read-only custom role gets NO table SELECT.
            const elseIdx = viewPermSql.indexOf('\n    ELSE\n');
            expect(elseIdx).toBeGreaterThan(-1);
            const elseSection = viewPermSql.slice(elseIdx);
            const revokeWriterIdx = elseSection.indexOf(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "custom_writer"';`);
            const grantWriterColsIdx = elseSection.indexOf(`EXECUTE 'GRANT SELECT ("ID", "Name", "__mj_DeletedAt") ON TABLE "__mj"."TestEntity" TO "custom_writer"';`);
            expect(revokeWriterIdx).toBeGreaterThan(-1);
            expect(grantWriterColsIdx).toBeGreaterThan(revokeWriterIdx);
            expect(elseSection).not.toContain('"ReadOnlySecret"');

            // Delete-only custom role gets ONLY ("ID", "__mj_DeletedAt") — NOT "Name" or "ReadOnlySecret".
            const revokeDeleterIdx = elseSection.indexOf(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "custom_deleter_only"';`);
            const grantDeleterColsIdx = elseSection.indexOf(`EXECUTE 'GRANT SELECT ("ID", "__mj_DeletedAt") ON TABLE "__mj"."TestEntity" TO "custom_deleter_only"';`);
            expect(revokeDeleterIdx).toBeGreaterThan(-1);
            expect(grantDeleterColsIdx).toBeGreaterThan(revokeDeleterIdx);

            // Read-only custom role has table SELECT revoked in ELSE and NO column-level SELECT granted.
            expect(elseSection).toContain(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "custom_reader_only"';`);
            expect(elseSection).not.toContain(`TO "custom_reader_only"`);

            // CanRead=false, CanUpdate=true role gets REVOKE SELECT ON TABLE followed by column-level GRANT SELECT ("ID", "Name").
            const revokeWriteNoReadIdx = viewPermSql.indexOf(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "custom_write_no_read"';`);
            const grantWriteNoReadIdx = viewPermSql.indexOf(`EXECUTE 'GRANT SELECT ("ID", "Name") ON TABLE "__mj"."TestEntity" TO "custom_write_no_read"';`);
            expect(revokeWriteNoReadIdx).toBeGreaterThan(-1);
            expect(grantWriteNoReadIdx).toBeGreaterThan(revokeWriteNoReadIdx);

            // Soft-delete spDelete grants UPDATE ("__mj_DeletedAt") + SELECT ("ID", "__mj_DeletedAt") instead of hard DELETE.
            expect(deleteSql).toContain('REVOKE UPDATE ("__mj_DeletedAt") ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(deleteSql).toContain(`EXECUTE 'GRANT UPDATE ("__mj_DeletedAt") ON TABLE "__mj"."TestEntity" TO "custom_writer"';`);
            expect(deleteSql).toContain(`EXECUTE 'GRANT SELECT ("ID", "__mj_DeletedAt") ON TABLE "__mj"."TestEntity" TO "custom_writer"';`);
            expect(deleteSql).toContain(`EXECUTE 'GRANT UPDATE ("__mj_DeletedAt") ON TABLE "__mj"."TestEntity" TO "custom_deleter_only"';`);
            expect(deleteSql).toContain(`EXECUTE 'GRANT SELECT ("ID", "__mj_DeletedAt") ON TABLE "__mj"."TestEntity" TO "custom_deleter_only"';`);
            expect(deleteSql).not.toContain('GRANT DELETE ON TABLE "__mj"."TestEntity"');

            // Standalone spUpdate revokes table-level UPDATE from custom_deleter_only, then re-grants UPDATE ("__mj_DeletedAt").
            const revokeUpdDelIdx = updateSql.indexOf(`EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."TestEntity" FROM "custom_deleter_only"';`);
            const regrantSoftDelIdx = updateSql.indexOf(`EXECUTE 'GRANT UPDATE ("__mj_DeletedAt") ON TABLE "__mj"."TestEntity" TO "custom_deleter_only"';`);
            expect(revokeUpdDelIdx).toBeGreaterThan(-1);
            expect(regrantSoftDelIdx).toBeGreaterThan(revokeUpdDelIdx);

            // datestamps_only adds __mj_CreatedAt / __mj_UpdatedAt to column-level SELECT for Create/Update.
            const datestampEntity = createMockEntity({ Configuration: JSON.stringify({ SaveReturnMode: 'datestamps_only' }) }, [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                { ID: 'f2', Name: 'Name', IsPrimaryKey: false, Type: 'nvarchar', Length: 255, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                { ID: 'f3', Name: '__mj_CreatedAt', IsPrimaryKey: false, Type: 'datetimeoffset', Length: 0, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: 'NOW()' },
                { ID: 'f4', Name: '__mj_UpdatedAt', IsPrimaryKey: false, Type: 'datetimeoffset', Length: 0, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: 'NOW()' },
            ], [
                { RoleSQLName: 'custom_writer', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: false },
            ]);
            const dsCreateSql = provider.generateCRUDCreate(datestampEntity);
            const dsUpdateSql = provider.generateCRUDUpdate(datestampEntity);
            expect(dsCreateSql).toContain(`EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt") ON TABLE "__mj"."TestEntity" TO "custom_writer"';`);
            expect(dsUpdateSql).toContain(`EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt", "Name") ON TABLE "__mj"."TestEntity" TO "custom_writer"';`);
        });
    });

    describe('generateTimestampTrigger', () => {
        it('should generate trigger function + trigger pair', () => {
            const entity = createMockEntity({}, [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                { ID: 'f2', Name: 'Name', IsPrimaryKey: false, Type: 'nvarchar', Length: 255, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                { ID: 'f3', Name: '__mj_UpdatedAt', IsPrimaryKey: false, Type: 'datetimeoffset', Length: 0, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
            ]);

            const sql = provider.generateTimestampTrigger(entity);

            expect(sql).toContain('CREATE OR REPLACE FUNCTION');
            expect(sql).toContain('fn_trg_update_test_entity');
            expect(sql).toContain('RETURNS TRIGGER');
            expect(sql).toContain('IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN');
            expect(sql).toContain('NEW."__mj_UpdatedAt" := NOW()');
            expect(sql).not.toContain('AT TIME ZONE');

            expect(sql).toContain('RETURN NEW');
            expect(sql).toContain('CREATE TRIGGER');
            expect(sql).toContain('BEFORE UPDATE');
            expect(sql).toContain('FOR EACH ROW');
            expect(sql).toContain('EXECUTE FUNCTION');
        });

        it('preserves explicit __mj_UpdatedAt updates when __mj_UpdatedByUserID is also present', () => {
            const entity = createMockEntity(
                { Configuration: JSON.stringify({ TrackUserAuditColumns: true }) },
                [
                    { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                    { ID: 'f2', Name: '__mj_UpdatedAt', IsPrimaryKey: false, Type: 'datetimeoffset', Length: 0, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                    { ID: 'f3', Name: '__mj_UpdatedByUserID', IsPrimaryKey: false, Type: 'uniqueidentifier', Length: 16, AllowsNull: true, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                ],
            );

            const sql = provider.generateTimestampTrigger(entity);

            expect(sql).toContain('IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN');
            expect(sql).toContain('NEW."__mj_UpdatedAt" := NOW();');
            expect(sql).not.toContain('AT TIME ZONE');
            expect(sql).toContain('NEW."__mj_UpdatedByUserID" :=');
        });

        it('should return empty string when no updatedAt field', () => {
            const entity = createMockEntity();
            const sql = provider.generateTimestampTrigger(entity);
            expect(sql).toBe('');
        });
    });

    describe('generateForeignKeyIndexes', () => {
        it('should generate indexes for FK fields', () => {
            const entity = createMockEntity({}, [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '', RelatedEntityID: null },
                { ID: 'f2', Name: 'CategoryID', IsPrimaryKey: false, Type: 'uniqueidentifier', Length: 16, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '', RelatedEntityID: 'category-entity-id' },
            ]);

            const indexes = provider.generateForeignKeyIndexes(entity);
            expect(indexes.length).toBe(1);
            expect(indexes[0]).toContain('CREATE INDEX IF NOT EXISTS');
            expect(indexes[0]).toContain('"CategoryID"');
            expect(indexes[0]).toContain('"__mj"."TestEntity"');
        });

        it('wraps the index in a DO block that skips it when another non-partial index leads with the column (#6466)', () => {
            const entity = createMockEntity({}, [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '', RelatedEntityID: null },
                { ID: 'f2', Name: 'CategoryID', IsPrimaryKey: false, Type: 'uniqueidentifier', Length: 16, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '', RelatedEntityID: 'category-entity-id' },
            ]);

            const sql = provider.generateForeignKeyIndexes(entity)[0];
            expect(sql).toContain('DO $$');
            expect(sql).toContain('FROM pg_index ix');
            expect(sql).toContain("n.nspname = '__mj'");
            expect(sql).toContain("t.relname = 'TestEntity'");
            expect(sql).toContain('ix.indpred IS NULL');
            expect(sql).toContain("ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CategoryID')");
            expect(sql).toContain('CREATE INDEX IF NOT EXISTS');
            expect(sql.trim().endsWith('$$;')).toBe(true);
        });

        it('should not create index for PK fields', () => {
            const entity = createMockEntity({}, [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '', RelatedEntityID: 'some-id' },
            ]);

            const indexes = provider.generateForeignKeyIndexes(entity);
            expect(indexes.length).toBe(0);
        });
    });

    describe('generateFullTextSearch', () => {
        it('should generate tsvector + GIN index + search function', () => {
            const entity = createMockEntity();
            const searchFields = entity.Fields.filter((f: EntityFieldInfo) => !f.IsPrimaryKey);

            const result = provider.generateFullTextSearch(entity, searchFields, 'PK_TestEntity');
            expect(result.functionName).toBe('fn_search_test_entity');
            expect(result.sql).toContain('TSVECTOR');
            expect(result.sql).toContain('GIN');
            expect(result.sql).toContain('to_tsvector');
            expect(result.sql).toContain('plainto_tsquery');
            expect(result.sql).toContain('@@');
            expect(result.sql).toContain('BEFORE INSERT OR UPDATE');
        });
    });

    describe('generateRootIDFunction', () => {
        it('should generate recursive CTE function', () => {
            const entity = createMockEntity();
            const field = new EntityFieldInfo({ Name: 'ParentID', Type: 'uniqueidentifier', Length: 16 });

            const sql = provider.generateRootIDFunction(entity, field);
            expect(sql).toContain('WITH RECURSIVE cte_root_parent');
            expect(sql).toContain('UNION ALL');
            expect(sql).toContain('depth < 100');
            expect(sql).toContain('LANGUAGE sql STABLE');
        });
    });

    describe('generateViewPermissions', () => {
        it('should generate pg_roles-guarded GRANT SELECT on view and security_invoker-gated GRANT SELECT on base table, and guard all role revokes', () => {
            const entity = createMockEntity({}, undefined, [
                { RoleSQLName: 'mj_reader', CanRead: true },
                { RoleSQLName: 'mj_admin', CanRead: true },
                { RoleSQLName: 'cdp_UI', CanRead: true },
            ]);

            const sql = provider.generateViewPermissions(entity);
            expect(sql).toContain('REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwTestEntities" FROM PUBLIC;');
            expect(sql).toContain("IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN");
            expect(sql).toContain(`EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwTestEntities" FROM "cdp_Developer"';`);
            expect(sql).toContain(`EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwTestEntities" FROM "cdp_Integration"';`);
            expect(sql).toContain(`EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTestEntities" FROM "cdp_UI"';`);
            expect(sql).toContain(`EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTestEntities" FROM "mj_reader"';`);
            expect(sql).toContain(`EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTestEntities" FROM "mj_admin"';`);
            expect(sql).toContain("IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_reader') THEN");
            expect(sql).toContain(`EXECUTE 'GRANT SELECT ON "__mj"."vwTestEntities" TO "mj_reader"';`);
            expect(sql).toContain(`EXECUTE 'GRANT SELECT ON "__mj"."vwTestEntities" TO "mj_admin"';`);
            expect(sql).toContain(`EXECUTE 'GRANT SELECT ON "__mj"."vwTestEntities" TO "cdp_UI"';`);
            // 1421: Base-table SELECT revokes always run, while base-table SELECT GRANTs only run
            // when the target view actually carries security_invoker = true in pg_class.reloptions.
            expect(sql).toContain('REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(sql).toContain(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "cdp_Developer"';`);
            expect(sql).toContain(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "cdp_Integration"';`);
            expect(sql).toContain('FROM pg_catalog.pg_class vc');
            expect(sql).toContain("AND vc.relname = 'vwTestEntities'");
            expect(sql).toContain("lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')");
            expect(sql).toContain(`EXECUTE 'GRANT SELECT ON TABLE "__mj"."TestEntity" TO "mj_reader"';`);
            expect(sql).toContain(`EXECUTE 'GRANT SELECT ON TABLE "__mj"."TestEntity" TO "mj_admin"';`);
            expect(sql).toContain(`EXECUTE 'GRANT SELECT ON TABLE "__mj"."TestEntity" TO "cdp_UI"';`);
            // Non-security_invoker ELSE branch revokes stale base-table SELECT from allowed custom roles
            // (in case a view later drops security_invoker) without revoking cdp_UI's default SELECT.
            expect(sql).toContain('\n    ELSE\n');
            expect(sql).toContain(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "mj_reader"';`);
            expect(sql).toContain(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "mj_admin"';`);
            expect(sql).not.toContain(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "cdp_UI"';`);
            // Role-absent safety (Finding 1420): neither FROM "cdp_*" nor TO "cdp_*" nor any GRANT outside DO $$
            const strippedDO = sql.replace(/DO \$\$[\s\S]*?END \$\$;/g, '');
            expect(strippedDO).not.toContain('FROM "cdp_');
            expect(strippedDO).not.toContain('TO "cdp_');
            expect(strippedDO).not.toContain('GRANT ');
        });

        it('keeps case-sensitive PostgreSQL role guards distinct in renderRoleGuardedStatementsBody', () => {
            const renderBody = (provider as unknown as {
                renderRoleGuardedStatementsBody(
                    statements: ReadonlyArray<{ role: string; sql: string }>,
                    indent?: string,
                ): string;
            }).renderRoleGuardedStatementsBody.bind(provider);
            const body = renderBody([
                { role: 'AppReader', sql: 'GRANT SELECT ON "__mj"."vwTestEntities" TO "AppReader"' },
                { role: 'appreader', sql: 'GRANT SELECT ON "__mj"."vwTestEntities" TO "appreader"' },
            ]);
            expect(body).toContain("WHERE rolname = 'AppReader'");
            expect(body).toContain("WHERE rolname = 'appreader'");
        });

        it('should revoke PUBLIC and pg_roles-guarded cdp_* roles on view and base table without GRANT when no roles are configured', () => {
            const entity = createMockEntity({}, undefined, []);
            const sql = provider.generateViewPermissions(entity);
            expect(sql).toContain('REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwTestEntities" FROM PUBLIC;');
            expect(sql).toContain(`EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwTestEntities" FROM "cdp_UI"';`);
            expect(sql).toContain('REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(sql).toContain(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "cdp_UI"';`);
            expect(sql).not.toContain('GRANT SELECT ON');
        });

        it('treats Type="Deny" with CanRead=true as overriding Allow, ignores write-only Deny (CanRead=null), and handles disabled targets safely', () => {
            const entity = createMockEntity({}, undefined, [
                { RoleSQLName: 'cdp_UI', CanRead: true, Type: 'Allow' },
                // Write-only partial Deny row: must NOT revoke read SELECT
                { RoleSQLName: 'cdp_UI', CanCreate: false, CanUpdate: false, CanDelete: true, CanRead: null, Type: 'Deny' },
                { RoleSQLName: 'cdp_Developer', CanRead: true, Type: 'Allow' },
                { RoleSQLName: 'cdp_Developer', CanRead: true, Type: 'Deny' },
            ]);

            const sql = provider.generateViewPermissions(entity);
            expect(sql).toContain(`EXECUTE 'GRANT SELECT ON "__mj"."vwTestEntities" TO "cdp_UI"';`);
            expect(sql).toContain(`EXECUTE 'GRANT SELECT ON TABLE "__mj"."TestEntity" TO "cdp_UI"';`);
            expect(sql).not.toContain('GRANT SELECT ON "__mj"."vwTestEntities" TO "cdp_Developer"');
            expect(sql).not.toContain('GRANT SELECT ON TABLE "__mj"."TestEntity" TO "cdp_Developer"');
            expect(sql).toContain(`EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwTestEntities" FROM "cdp_Developer"';`);
            expect(sql).toContain(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "cdp_Developer"';`);

            // Disabling an alternate view revokes only on that alternate view, leaving base table SELECT intact
            const disabledAltSql = provider.GenerateDisabledViewRevokePermissionsForTarget(entity, '__mj', 'vwDisabledAlt');
            expect(disabledAltSql).toContain('REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwDisabledAlt" FROM PUBLIC;');
            expect(disabledAltSql).toContain(`EXECUTE 'REVOKE SELECT ON "__mj"."vwDisabledAlt" FROM "cdp_UI"';`);
            expect(disabledAltSql).toContain(`EXECUTE 'REVOKE SELECT ON "__mj"."vwDisabledAlt" FROM "cdp_Developer"';`);
            expect(disabledAltSql).toContain(`EXECUTE 'REVOKE SELECT ON "__mj"."vwDisabledAlt" FROM "cdp_Integration"';`);
            expect(disabledAltSql).toContain(`EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwDisabledAlt" FROM "cdp_UI"';`);
            expect(disabledAltSql).not.toContain('ON TABLE');

            // Disabling the primary base view DOES revoke base-table SELECT
            const disabledPrimarySql = provider.GenerateDisabledViewRevokePermissionsForTarget(entity, '__mj', 'vwTestEntities');
            expect(disabledPrimarySql).toContain('REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(disabledPrimarySql).toContain(`EXECUTE 'REVOKE SELECT ON TABLE "__mj"."TestEntity" FROM "cdp_UI"';`);

            // VirtualEntity has no physical base table, so no ON TABLE clauses are emitted
            const virtualEntity = createMockEntity({ VirtualEntity: true }, undefined, [
                { RoleSQLName: 'cdp_UI', CanRead: true, Type: 'Allow' },
            ]);
            const virtualSql = provider.generateViewPermissions(virtualEntity);
            expect(virtualSql).toContain(`EXECUTE 'GRANT SELECT ON "__mj"."vwTestEntities" TO "cdp_UI"';`);
            expect(virtualSql).not.toContain('ON TABLE');
        });

        it('trims whitespace, case-deduplicates RoleSQLName, and never quotes PUBLIC as "PUBLIC"', () => {
            const entity = createMockEntity({}, undefined, [
                { RoleSQLName: 'PUBLIC', CanRead: true, CanCreate: true },
                { RoleSQLName: '  public  ', CanRead: false, Type: 'Deny' },
                { RoleSQLName: '  mj_analyst  ', CanRead: true, CanCreate: true },
                { RoleSQLName: 'MJ_ANALYST', CanRead: false },
            ]);

            const viewSql = provider.generateViewPermissions(entity);
            expect(viewSql).toContain(`EXECUTE 'GRANT SELECT ON "__mj"."vwTestEntities" TO "mj_analyst"';`);
            expect(viewSql).toContain(`EXECUTE 'GRANT SELECT ON TABLE "__mj"."TestEntity" TO "mj_analyst"';`);
            expect(viewSql).not.toContain('"PUBLIC"');
            expect(viewSql).not.toContain('"public"');
            expect(viewSql).not.toContain('"MJ_ANALYST"');

            const disabledSql = provider.GenerateDisabledViewRevokePermissionsForTarget(entity, '__mj', 'vwDisabled');
            expect(disabledSql).toContain(`rolname = 'mj_analyst'`);
            expect(disabledSql).not.toContain(`rolname = 'PUBLIC'`);
            expect(disabledSql).not.toContain('"PUBLIC"');

            const crudSql = provider.generateCRUDPermissions(entity, 'spCreateTestEntity', CRUDType.Create);
            expect(crudSql).toContain(`EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTestEntity" TO "mj_analyst"';`);
            expect(crudSql).toContain(`EXECUTE 'GRANT INSERT ON TABLE "__mj"."TestEntity" TO "mj_analyst"';`);
            expect(crudSql).not.toContain('"PUBLIC"');
            expect(crudSql).not.toContain(`rolname = 'PUBLIC'`);
        });
    });

    describe('generateCRUDPermissions', () => {
        it('guards routine REVOKE EXECUTE via pg_proc oid::regprocedure (overloads/absent/PROCEDURE) and guards GRANT EXECUTE/DML via pg_roles', () => {
            const entity = createMockEntity({}, undefined, [
                { RoleSQLName: 'mj_writer', CanCreate: true },
                { RoleSQLName: 'cdp_UI', CanCreate: true },
            ]);

            const sql = provider.generateCRUDPermissions(entity, 'fn_create_test', CRUDType.Create);
            expect(sql).toContain('SELECT p.oid::regprocedure AS sig');
            expect(sql).toContain("WHERE n.nspname = '__mj'");
            expect(sql).toContain("AND p.proname = 'fn_create_test'");
            expect(sql).toContain("AND p.prokind IN ('f', 'p')");
            expect(sql).toContain("EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);");
            expect(sql).toContain("IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN");
            expect(sql).toContain("EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');");
            expect(sql).toContain('REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(sql).toContain(`EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM "cdp_Developer"';`);
            expect(sql).toContain(`EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM "cdp_Integration"';`);
            expect(sql).toContain("IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_writer') THEN");
            expect(sql).toContain(`EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."fn_create_test" TO "mj_writer"';`);
            expect(sql).toContain(`EXECUTE 'GRANT INSERT ON TABLE "__mj"."TestEntity" TO "mj_writer"';`);
            expect(sql).toContain("IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN");
            expect(sql).toContain(`EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."fn_create_test" TO "cdp_UI"';`);
            expect(sql).toContain(`EXECUTE 'GRANT INSERT ON TABLE "__mj"."TestEntity" TO "cdp_UI"';`);
            const strippedDO = sql.replace(/DO \$\$[\s\S]*?END \$\$;/g, '');
            expect(strippedDO).not.toContain('REVOKE EXECUTE ON FUNCTION');
            expect(strippedDO).not.toContain('FROM "cdp_');
            expect(strippedDO).not.toContain('TO "cdp_');
            expect(strippedDO).not.toContain('GRANT ');
        });

        it('should revoke execute and base-table DML for PUBLIC, pg_roles-guarded cdp_*, and roles without permission (or with Deny)', () => {
            const entity = createMockEntity({}, undefined, [
                { RoleSQLName: 'mj_reader', CanCreate: false, CanUpdate: false, CanDelete: false },
                { RoleSQLName: 'cdp_UI', CanCreate: true, Type: 'Allow' },
                { RoleSQLName: 'cdp_UI', CanCreate: true, Type: 'Deny' },
            ]);

            const sql = provider.generateCRUDPermissions(entity, 'fn_create_test', CRUDType.Create);
            expect(sql).toContain("EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);");
            for (const role of ['cdp_UI', 'cdp_Developer', 'cdp_Integration', 'mj_reader']) {
                expect(sql).toContain(`EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, '${role}');`);
                expect(sql).toContain(`EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM "${role}"';`);
            }
            expect(sql).toContain('REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(sql).not.toContain('GRANT EXECUTE ON FUNCTION');
            expect(sql).not.toContain('GRANT INSERT ON TABLE');
        });

        it('emits base-table DML revokes for disabled Create/Update/Delete APIs via GenerateDisabledCRUDRevokePermissions and SQLCodeGenBase (2b)', async () => {
            const readOnlyEntity = createMockEntity(
                { AllowCreateAPI: false, AllowUpdateAPI: false, AllowDeleteAPI: false },
                undefined,
                [{ RoleSQLName: 'cdp_UI', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }],
            );

            const disabledCreate = provider.GenerateDisabledCRUDRevokePermissions(readOnlyEntity, CRUDType.Create);
            expect(disabledCreate).toContain('REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(disabledCreate).toContain(`EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM "cdp_UI"';`);
            expect(disabledCreate).toContain(`EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM "cdp_Developer"';`);
            expect(disabledCreate).toContain(`EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM "cdp_Integration"';`);

            const pool = {
                Dialect: provider.Dialect,
                query: async () => ({ recordset: [] }),
                queryWithParams: async () => ({ recordset: [] }),
                beginTransaction: async () => ({ commit: async () => {}, rollback: async () => {} }),
            };
            const codegen = Object.create(SQLCodeGenBase.prototype) as SQLCodeGenBase;
            codegen.DBProvider = provider;
            const res = await codegen.GenerateSingleEntitySQLToSeparateFiles({
                pool,
                entity: readOnlyEntity,
                directory: '/tmp',
                onlyPermissions: true,
                writeFiles: false,
                skipExecution: true,
            });
            expect(res.permissionsSQL).toContain('REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(res.permissionsSQL).toContain('REVOKE UPDATE ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(res.permissionsSQL).toContain('REVOKE DELETE ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(res.permissionsSQL).toContain(`EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM "cdp_Developer"';`);
            expect(res.permissionsSQL).toContain(`EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."TestEntity" FROM "cdp_Integration"';`);
            expect(res.permissionsSQL).toContain(`EXECUTE 'REVOKE DELETE ON TABLE "__mj"."TestEntity" FROM "cdp_UI"';`);

            const pieces = await codegen.GenerateBaseViewPieces(pool, readOnlyEntity);
            expect(pieces.viewPermSQL).toContain('REVOKE INSERT ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(pieces.viewPermSQL).toContain('REVOKE UPDATE ON TABLE "__mj"."TestEntity" FROM PUBLIC;');
            expect(pieces.viewPermSQL).toContain('REVOKE DELETE ON TABLE "__mj"."TestEntity" FROM PUBLIC;');

            // Nit dedup: generateEntitySQL must emit disabled-CRUD revokes once (never twice)
            // for both BaseViewGenerated=true and BaseViewGenerated=false entities.
            for (const baseViewGenerated of [true, false]) {
                const ent = createMockEntity(
                    { AllowCreateAPI: false, AllowUpdateAPI: false, AllowDeleteAPI: false, BaseViewGenerated: baseViewGenerated },
                    undefined,
                    [{ RoleSQLName: 'cdp_UI', CanRead: true }],
                );
                const entitySQL = await codegen.generateEntitySQL(pool, ent);
                expect(entitySQL.match(/REVOKE INSERT ON TABLE "__mj"\."TestEntity" FROM PUBLIC;/g) ?? []).toHaveLength(1);
                expect(entitySQL.match(/REVOKE UPDATE ON TABLE "__mj"\."TestEntity" FROM PUBLIC;/g) ?? []).toHaveLength(1);
                expect(entitySQL.match(/REVOKE DELETE ON TABLE "__mj"\."TestEntity" FROM PUBLIC;/g) ?? []).toHaveLength(1);
            }

            const virtualReadOnly = createMockEntity({ VirtualEntity: true, AllowCreateAPI: false, AllowUpdateAPI: false, AllowDeleteAPI: false });
            expect(provider.GenerateDisabledCRUDRevokePermissions(virtualReadOnly, CRUDType.Create)).toBe('');
        });
    });

    describe('generateTimestampColumns', () => {
        it('should generate ALTER TABLE with both timestamp columns defaulting to bare NOW() on TIMESTAMPTZ', () => {
            const sql = provider.generateTimestampColumns('__mj', 'TestEntity');
            expect(sql).toContain('__mj_CreatedAt');
            expect(sql).toContain('__mj_UpdatedAt');
            expect(sql).toContain('TIMESTAMPTZ');
            expect(sql).toContain('DEFAULT NOW()');
            expect(sql).not.toContain('AT TIME ZONE');
        });
    });

    describe('formatDefaultValue', () => {
        it('should return NULL for empty/null values', () => {
            expect(provider.formatDefaultValue('', false)).toBe('NULL');
            expect(provider.formatDefaultValue(null as unknown as string, false)).toBe('NULL');
        });

        it('should map SQL Server functions to PG equivalents using bare NOW() for TIMESTAMPTZ defaults', () => {
            expect(provider.formatDefaultValue('newid()', false)).toBe('gen_random_uuid()');
            expect(provider.formatDefaultValue('GETUTCDATE()', false)).toBe('NOW()');
            expect(provider.formatDefaultValue('GETDATE()', false)).toBe('NOW()');
            expect(provider.formatDefaultValue('SYSDATETIME()', false)).toBe('NOW()');
            expect(provider.formatDefaultValue('SYSDATETIMEOFFSET()', false)).toBe('NOW()');
            expect(provider.formatDefaultValue('SYSUTCDATETIME()', false)).toBe('NOW()');
            expect(provider.formatDefaultValue('(newsequentialid())', false)).toBe('gen_random_uuid()');
        });

        it('should handle quoted string values', () => {
            expect(provider.formatDefaultValue("'Active'", true)).toBe("'Active'");
        });

        it('should add quotes when needed', () => {
            expect(provider.formatDefaultValue('Active', true)).toBe("'Active'");
        });

        it('should pass through numeric values', () => {
            expect(provider.formatDefaultValue('42', false)).toBe('42');
        });
    });

    describe('generateCRUDParamString', () => {
        it('should generate p_ prefixed parameters', () => {
            const entity = createMockEntity();
            const result = provider.generateCRUDParamString(entity.Fields, false);

            // ID field should be included (non-auto-increment UUID)
            expect(result).toContain('p_id');
            expect(result).toContain('p_name');
            expect(result).toContain('p_email');
        });

        it('should skip virtual fields', () => {
            const entity = createMockEntity({}, [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                { ID: 'f2', Name: 'VirtualField', IsPrimaryKey: false, Type: 'nvarchar', Length: 100, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: true, AutoIncrement: false, DefaultValue: '' },
            ]);
            const result = provider.generateCRUDParamString(entity.Fields, false);
            expect(result).not.toContain('virtual');
        });

        // Tolerant-SP `_Clear` companion is emitted for nullable fields that have a
        // non-NULL DB default. On SQL Server it's `bit DEFAULT 0` and `= 1` in CASE;
        // on PostgreSQL it must be `boolean DEFAULT false` and `= true` — otherwise
        // PG raises "operator does not exist: boolean = integer" at runtime.
        it('should emit _Clear companion as `boolean DEFAULT false` (not `bit DEFAULT 0`)', () => {
            const entity = createMockEntity({}, [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: 'newsequentialid()' },
                { ID: 'f2', Name: 'Status', IsPrimaryKey: false, Type: 'nvarchar', Length: 40, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: "'Active'" },
            ]);
            const result = provider.generateCRUDParamString(entity.Fields, true);
            // PG-correct: boolean type + false default
            // (ParameterRef lowercases the name in PG snake_case convention)
            expect(result).toContain('p_status_clear boolean DEFAULT false');
            // PG-incorrect: SS-style bit + 0 default
            expect(result).not.toContain('p_status_clear bit DEFAULT 0');
        });
    });

    describe('generateUpdateFieldString', () => {
        it('should generate SET clause with quoted identifiers and tolerant merge semantics', () => {
            // Use a field that qualifies under PG's narrow `_Clear` rule:
            // nullable AND has a non-NULL DB default. PG's 100-arg ceiling
            // forces `PostgreSQLCodeGenProvider.needsClearCompanion` to use
            // the narrow rule (only fields with non-NULL defaults), so the
            // `Email` mock above (DefaultValue: '') does NOT get a `_Clear`
            // companion. We use `Status` with a `'Active'` default to verify
            // the CASE/COALESCE pattern on a field that DOES qualify.
            const entity = createMockEntity({}, [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: 'newsequentialid()' },
                { ID: 'f2', Name: 'Name', IsPrimaryKey: false, Type: 'nvarchar', Length: 200, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                { ID: 'f3', Name: 'Status', IsPrimaryKey: false, Type: 'nvarchar', Length: 40, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: "'Active'" },
            ]);
            const result = provider.generateUpdateFieldString(entity.Fields);

            // Tolerant SP merge wrap: omitting a parameter preserves the existing value.
            // PostgreSQL has no ISNULL keyword; it emits COALESCE.
            // Non-nullable columns: plain COALESCE merge.
            expect(result).toContain('"Name" = COALESCE(p_name, "Name")');
            // Nullable column with a non-NULL default: CASE WHEN _Clear THEN NULL
            // ELSE COALESCE(...) END so callers can explicitly set the column to
            // NULL via the _Clear companion. PG comparison is `= true` (not `= 1`)
            // to match the `boolean DEFAULT false` parameter type — see
            // `dialect.BooleanLiteral(true)` in the codegen template.
            expect(result).toContain('"Status" = CASE WHEN p_status_clear = true THEN NULL ELSE COALESCE(p_status, "Status") END');
            // Should NOT include PK
            expect(result).not.toContain('"ID" = ');
        });

        // _Clear companion CASE: on PG it must compare against `true`, not `1` —
        // matches the `boolean DEFAULT false` parameter type and avoids
        // "operator does not exist: boolean = integer" at runtime.
        it('should emit `_Clear = true` in the CASE expression (not `_Clear = 1`)', () => {
            const entity = createMockEntity({}, [
                { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: 'newsequentialid()' },
                { ID: 'f2', Name: 'Status', IsPrimaryKey: false, Type: 'nvarchar', Length: 40, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: "'Active'" },
            ]);
            const result = provider.generateUpdateFieldString(entity.Fields);
            expect(result).toContain('CASE WHEN p_status_clear = true THEN');
            expect(result).not.toContain('CASE WHEN p_status_clear = 1 THEN');
        });
    });

    describe('generateSQLFileHeader', () => {
        it('should include entity name and item name', () => {
            const entity = createMockEntity();
            const header = provider.generateSQLFileHeader(entity, 'Base View');
            expect(header).toContain('Test Entity');
            expect(header).toContain('Base View');
        });
    });

    describe('buildPrimaryKeyComponents', () => {
        it('should build correct PK components for single PK', () => {
            const entity = createMockEntity();
            const result = provider.buildPrimaryKeyComponents(entity);

            expect(result.varDeclarations).toContain('UUID');
            expect(result.selectFields).toContain('"ID"');
            expect(result.fetchInto).toContain('v_related_id');
            expect(result.routineParams).toContain('p_id := v_related_id');
        });
    });

    describe('generateSingleCascadeOperation', () => {
        it('should generate update-to-NULL for nullable FK', () => {
            const parentEntity = createMockEntity();
            const relatedEntity = createMockEntity({
                ID: 'entity-2',
                Name: 'Child Entity',
                BaseTable: 'ChildEntity',
                BaseTableCodeName: 'ChildEntity',
                AllowUpdateAPI: true,
            });
            const fkField = new EntityFieldInfo({
                Name: 'ParentID',
                AllowsNull: true,
                RelatedEntityID: 'entity-1',
                Type: 'uniqueidentifier',
                Length: 16,
            });

            const sql = provider.generateSingleCascadeOperation({
                parentEntity,
                relatedEntity,
                fkField,
                operation: 'update',
            });

            expect(sql).toContain('"ParentID" = NULL');
            expect(sql).toContain('FOR v_rec IN');
        });

        it('should generate cascade delete for non-nullable FK', () => {
            const parentEntity = createMockEntity();
            const relatedEntity = createMockEntity({
                ID: 'entity-2',
                Name: 'Child Entity',
                BaseTable: 'ChildEntity',
                BaseTableCodeName: 'ChildEntity',
                AllowDeleteAPI: true,
            });
            const fkField = new EntityFieldInfo({
                Name: 'ParentID',
                AllowsNull: false,
                RelatedEntityID: 'entity-1',
                Type: 'uniqueidentifier',
                Length: 16,
            });

            const sql = provider.generateSingleCascadeOperation({
                parentEntity,
                relatedEntity,
                fkField,
                operation: 'delete',
            });

            expect(sql).toContain('PERFORM');
            expect(sql).toContain('spDeleteChildEntity');
        });

        it('should generate warning when entity disallows delete', () => {
            const parentEntity = createMockEntity();
            const relatedEntity = createMockEntity({
                ID: 'entity-2',
                Name: 'Child Entity',
                BaseTable: 'ChildEntity',
                BaseTableCodeName: 'ChildEntity',
                AllowDeleteAPI: false,
            });
            const fkField = new EntityFieldInfo({
                Name: 'ParentID',
                AllowsNull: false,
                RelatedEntityID: 'entity-1',
                Type: 'uniqueidentifier',
                Length: 16,
            });

            const sql = provider.generateSingleCascadeOperation({
                parentEntity,
                relatedEntity,
                fkField,
                operation: 'delete',
            });

            expect(sql).toContain('WARNING');
        });
    });

    // Regression: a multi-word (camelCase) PRIMARY KEY must yield a FLAT param name
    // (`p_recordkey`) consistently across create/update/delete — never the snake form
    // (`p_record_key`). Before the ParameterRef unification the CRUD *declaration* used
    // the flat builder while several body references hand-built the name with toSnakeCase,
    // so a save/delete against a connector table keyed on a soft-PK like `recordKey`
    // failed on PostgreSQL with `column "p_record_key" does not exist`. ID-keyed entities
    // were immune because toLowerCase('id') === toSnakeCase('ID'), which is why the bug
    // stayed hidden until a connector minted its own multi-word PK.
    describe('multi-word primary key — flat param-name consistency (regression: p_record_key)', () => {
        const recordKeyEntity = () => createMockEntity(
            { BaseTable: 'Customer', BaseTableCodeName: 'Customer', SchemaName: 'mj_connector_acgi', BaseView: 'vwCustomers' },
            [
                { ID: 'pk-rk', Name: 'recordKey', CodeName: 'recordKey', Type: 'nvarchar', Length: 400, IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
                { ID: 'f-cust', Name: 'custId', CodeName: 'custId', Type: 'nvarchar', Length: 100, IsPrimaryKey: false, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '' },
            ]
        );

        it('create references the PK param flat (p_recordkey), never snake (p_record_key)', () => {
            const sql = provider.generateCRUDCreate(recordKeyEntity());
            expect(sql).toContain('p_recordkey');
            expect(sql).not.toContain('p_record_key');
        });

        it('update references the PK param flat, never snake', () => {
            const sql = provider.generateCRUDUpdate(recordKeyEntity());
            expect(sql).toContain('p_recordkey');
            expect(sql).not.toContain('p_record_key');
        });

        it('delete declares AND references the PK param flat, never snake', () => {
            const sql = provider.generateCRUDDelete(recordKeyEntity(), '');
            expect(sql).toContain('p_recordkey');
            expect(sql).not.toContain('p_record_key');
        });
    });
});

/**
 * Layered base views on PostgreSQL: CodeGen writes the INNER view and restars the
 * application-owned outer wrapper so `g.*` re-expands (see restarLayeredOuterView).
 */
describe('PostgreSQLCodeGenProvider layered base views', () => {
    let provider: PostgreSQLCodeGenProvider;

    beforeEach(() => {
        provider = new PostgreSQLCodeGenProvider();
    });

    function contextFor(entity: EntityInfo): BaseViewGenerationContext {
        return {
            entity,
            relatedFieldsSelect: '',
            relatedFieldsJoins: '',
            parentFieldsSelect: '',
            parentJoins: '',
            rootFieldsSelect: '',
            rootJoins: '',
            EmbedsRecordNameSQL: false,
        };
    }

    const layered = () => createMockEntity({ BaseViewGenerated: false, GeneratedBaseViewName: 'vwTestEntitiesGenerated' });

    it('creates the INNER view, never the application-owned outer', () => {
        const sql = provider.generateBaseView(contextFor(layered()));
        expect(sql).toContain('CREATE OR REPLACE VIEW "__mj"."vwTestEntitiesGenerated"');
        expect(sql).not.toMatch(/CREATE OR REPLACE VIEW "__mj"."vwTestEntities"\s*\nAS/);
    });

    it('still selects from the base table, not from the outer view', () => {
        const sql = provider.generateBaseView(contextFor(layered()));
        expect(sql).toContain('"__mj"."TestEntity"');
        expect(sql).not.toContain('FROM "__mj"."vwTestEntities"');
    });

    it('emits an outer rebind call naming both views', () => {
        const sql = provider.generateLayeredOuterRebindSQL(layered());
        expect(sql).toContain('spRebindLayeredOuterView');
        expect(sql).toContain("'vwTestEntities'");
        expect(sql).toContain("'vwTestEntitiesGenerated'");
    });

    it('does not emit a rebind for a non-layered entity', () => {
        expect(provider.generateLayeredOuterRebindSQL(createMockEntity())).toBe('');
        expect(provider.generateLayeredOuterRebindSQL(createMockEntity({ BaseViewGenerated: false }))).toBe('');
    });

    it('logs an outer rebind guarded on the application-owned view existing', () => {
        class RefreshProbe extends SQLCodeGenBase {
            public build(entities: EntityInfo[]): string {
                return this.buildCustomBaseViewRefreshSQL(entities);
            }
        }
        const probe = new RefreshProbe();
        probe.DBProvider = provider;
        const sql = probe.build([layered()]);
        expect(sql).toContain('spRebindLayeredOuterView');
        expect(sql).toContain('to_regclass');
        expect(sql).toContain('vwTestEntitiesGenerated');
    });

    it('still generates normally for every non-layered entity', () => {
        expect(() => provider.generateBaseView(contextFor(createMockEntity()))).not.toThrow();
        expect(() => provider.generateBaseView(contextFor(createMockEntity({ BaseViewGenerated: false })))).not.toThrow();
        expect(() => provider.generateBaseView(contextFor(createMockEntity({ GeneratedBaseViewName: null })))).not.toThrow();
    });

    it('does not treat a name that differs from BaseView only by case as layered', () => {
        const entity = createMockEntity({ GeneratedBaseViewName: 'VWTESTENTITIES' });
        const sql = provider.generateBaseView(contextFor(entity));
        expect(sql).toContain('CREATE OR REPLACE VIEW "__mj"."vwTestEntities"');
        expect(provider.generateLayeredOuterRebindSQL(entity)).toBe('');
    });
});

/**
 * Tokenizer coverage for the codegen-time quoting entry point.
 *
 * Everything ManageMetadataBase executes routes through `qsql()` → this method, so a quoting
 * defect here corrupts every codegen-time statement. The tokenizer itself is shared with
 * PostgreSQLDataProvider and lives in `@memberjunction/sql-dialect`; the exhaustive rule matrix
 * and the baseline-derived collision guard live there. These tests drive the codegen entry point.
 */
describe('PostgreSQLCodeGenProvider.quoteSQLForExecution', () => {
    const provider = new PostgreSQLCodeGenProvider();
    const quote = (sql: string) => provider.quoteSQLForExecution(sql);

    const COLLIDING_COLUMNS = [
        'Action', 'Columns', 'Language', 'Length', 'Log',
        'Month', 'Name', 'Precision', 'Rank', 'Text', 'Values',
    ];

    describe('keyword-colliding column names', () => {
        it.each(COLLIDING_COLUMNS)('quotes %s in a SELECT list', (col) => {
            expect(quote(`SELECT ${col} FROM t`)).toBe(`SELECT "${col}" FROM t`);
        });

        it.each(COLLIDING_COLUMNS)('quotes %s in an UPDATE SET clause', (col) => {
            expect(quote(`UPDATE t SET ${col} = 1`)).toBe(`UPDATE t SET "${col}" = 1`);
        });

        it('quotes the column list while leaving the VALUES keyword bare', () => {
            expect(quote(`INSERT INTO t (Name, Values) VALUES ('a', 'b')`))
                .toBe(`INSERT INTO t ("Name", "Values") VALUES ('a', 'b')`);
        });

        it('distinguishes the Length column from the LENGTH function in one statement', () => {
            expect(quote('SELECT Length, LENGTH(Name) FROM t')).toBe('SELECT "Length", LENGTH("Name") FROM t');
        });
    });

    describe('ALL-CAPS words that are not keywords', () => {
        it('quotes the ID and URL acronym columns rather than folding them', () => {
            expect(quote('SELECT ID, URL FROM t')).toBe('SELECT "ID", "URL" FROM t');
        });
    });

    describe('keywords stay bare', () => {
        it('leaves an ALL-CAPS statement untouched', () => {
            const sql = 'SELECT * FROM t WHERE x IS NOT NULL ORDER BY 1 DESC';
            expect(quote(sql)).toBe(sql);
        });

        it('leaves SET CONSTRAINTS ALL IMMEDIATE bare', () => {
            expect(quote('SET CONSTRAINTS ALL IMMEDIATE')).toBe('SET CONSTRAINTS ALL IMMEDIATE');
        });

        it('leaves RETURNING bare — it was previously missing from the codegen keyword set', () => {
            expect(quote('INSERT INTO t (a) VALUES (1) RETURNING "ID"'))
                .toBe('INSERT INTO t (a) VALUES (1) RETURNING "ID"');
        });

        it('leaves TYPE bare in ALTER COLUMN DDL while quoting a Type column', () => {
            expect(quote('ALTER TABLE __mj."Foo" ALTER COLUMN "Bar" TYPE boolean'))
                .toBe('ALTER TABLE __mj."Foo" ALTER COLUMN "Bar" TYPE boolean');
            expect(quote('SELECT Type FROM t')).toBe('SELECT "Type" FROM t');
        });
    });

    describe('dot-qualified references', () => {
        it('quotes a lowercase-first view name after a dot', () => {
            // New for codegen: the dot rule previously existed only on the runtime copy, so
            // codegen-time SQL referencing __mj.vwFoo folded the view name to lowercase.
            expect(quote('SELECT * FROM __mj.vwEntityFields'))
                .toBe('SELECT * FROM __mj."vwEntityFields"');
        });

        it('quotes a dot-qualified stored procedure written without quotes', () => {
            expect(quote('SELECT * FROM __mj.spGetPrimaryKeyForTable($1, $2)'))
                .toBe('SELECT * FROM __mj."spGetPrimaryKeyForTable"($1, $2)');
        });
    });

    describe('constructs the tokenizer skips', () => {
        it('leaves string literals and dollar-quoted bodies untouched', () => {
            const sql = `SELECT 1 FROM t WHERE x = 'a TestRun'`;
            expect(quote(sql)).toBe(sql);
            const body = '$func$ SELECT Name FROM t $func$';
            expect(quote(body)).toBe(body);
        });

        it('QUOTES the mixed-case framework columns, which used to be exempted', () => {
            // This assertion previously ran the other way — `__mj_CreatedAt > now()` was expected
            // to come back untouched — which pinned the very carve-out that made those five
            // columns fold to lowercase and fail. They are ordinary columns.
            expect(quote('SELECT 1 FROM t WHERE __mj_CreatedAt > now()'))
                .toBe('SELECT 1 FROM t WHERE "__mj_CreatedAt" > now()');
            expect(quote('SELECT t.__mj_UpdatedAt FROM __mj.Entity t'))
                .toBe('SELECT t."__mj_UpdatedAt" FROM __mj."Entity" t');
            // ...while the all-lowercase internals stay bare via the ordinary lowercase rule.
            expect(quote('SELECT 1 FROM t WHERE __mj_deleted_at IS NULL'))
                .toBe('SELECT 1 FROM t WHERE __mj_deleted_at IS NULL');
        });

        it('is idempotent', () => {
            const once = quote('SELECT ID, Name, rc.Type FROM __mj.vwRecordChanges rc');
            expect(quote(once)).toBe(once);
        });
    });
});

describe('PostgreSQLCodeGenProvider — composite primary keys are never truncated to the first column', () => {
    const provider = new PostgreSQLCodeGenProvider();
    const pkField = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
        ID: `pk-${name}`, Name: name, CodeName: name, Type: type, Length: type === 'int' ? 4 : 16,
        IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: '', ...extra,
    });
    const dataField = (name: string, allowsNull: boolean) => ({
        ID: `f-${name}`, Name: name, CodeName: name, Type: 'nvarchar', Length: 100,
        IsPrimaryKey: false, AllowsNull: allowsNull, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '',
    });
    const tenantOrders = { ID: 'parent-composite', Name: 'Tenant Orders', BaseTable: 'TenantOrder', BaseTableCodeName: 'TenantOrder', BaseView: 'vwTenantOrders' };

    describe('generateCRUDCreate (JSON-arg shape)', () => {
        const wideFields = (pks: Record<string, unknown>[]) => {
            const fields = [...pks];
            for (let i = 0; i < 10; i++) fields.push(dataField(`RequiredCol${i}`, false));
            for (let i = 0; i < 50; i++) fields.push(dataField(`OptionalCol${i}`, true));
            return fields;
        };

        it('inserts and returns by EVERY key column of a composite key', () => {
            const entity = createMockEntity(tenantOrders, wideFields([pkField('TenantID', 'uniqueidentifier'), pkField('OrderNo', 'int')]));
            const sql = provider.generateCRUDCreate(entity);
            expect(sql).toContain('JSON-arg shape');
            // one plpgsql variable per key column, each required in the payload
            expect(sql).toMatch(/^\s+v_id_TenantID UUID;$/m);
            expect(sql).toMatch(/^\s+v_id_OrderNo \w+;$/m);
            expect(sql).toContain(`RAISE EXCEPTION 'spCreateTenantOrder: p_data must include "TenantID"'`);
            expect(sql).toContain(`RAISE EXCEPTION 'spCreateTenantOrder: p_data must include "OrderNo"'`);
            // both key columns land in the dynamic INSERT ...
            expect(sql).toContain(`v_col_list := quote_ident('TenantID') || ', ' || quote_ident('OrderNo');`);
            expect(sql).toMatch(/v_val_list := quote_literal\(v_id_TenantID\) \|\| '::UUID' \|\| ', ' \|\| quote_literal\(v_id_OrderNo\) \|\| '::\w+';/);
            // ... and the returning SELECT binds all of them, not just the first
            expect(sql).toContain('WHERE "TenantID" = v_id_TenantID AND "OrderNo" = v_id_OrderNo;');
            expect(sql).not.toMatch(/\bv_id\b/);
        });

        it('keeps the historical single-key v_id shape for a single-column key', () => {
            const entity = createMockEntity(
                { BaseTable: 'WideEntity', BaseTableCodeName: 'WideEntity', BaseView: 'vwWideEntities' },
                wideFields([pkField('ID', 'uniqueidentifier', { AllowUpdateAPI: true, DefaultValue: 'newsequentialid()' })])
            );
            const sql = provider.generateCRUDCreate(entity);
            expect(sql).toContain('JSON-arg shape');
            expect(sql).toMatch(/^\s+v_id UUID;$/m);
            expect(sql).toContain(`v_col_list := quote_ident('ID');`);
            expect(sql).toContain(`v_val_list := quote_literal(v_id) || '::UUID';`);
            expect(sql).toContain('WHERE "ID" = v_id;');
        });
    });

    describe('generateCRUDCreate (typed-arg shape) with an identity column inside a composite key', () => {
        it('inserts the caller-supplied key columns and looks the row up by every key column', () => {
            const entity = createMockEntity(tenantOrders, [
                pkField('TenantID', 'uniqueidentifier'),
                pkField('OrderNo', 'int', { AutoIncrement: true }),
                dataField('Status', true),
            ]);
            const sql = provider.generateCRUDCreate(entity);
            // v_new_id is typed for the generated column, which is NOT the first key column
            expect(sql).toMatch(/v_new_id (INTEGER|INT|BIGINT|SERIAL);/i);
            expect(sql).toContain('RETURNING "OrderNo" INTO v_new_id');
            expect(sql).toContain('WHERE "OrderNo" = v_new_id AND "TenantID" = p_tenantid');
            const colList = sql.match(/INSERT INTO[\s\S]*?\(([\s\S]*?)\)\s*VALUES/i)![1];
            expect((colList.match(/"TenantID"/g) || []).length).toBe(1);
            expect(colList).not.toContain('"OrderNo"');
            const valList = sql.match(/VALUES\s*\(([\s\S]*?)\)\s*RETURNING/i)![1];
            expect(valList).toContain('p_tenantid');
        });
    });

    describe('generateSingleCascadeOperation on a composite-key parent', () => {
        const parent = createMockEntity(tenantOrders, [pkField('TenantID', 'uniqueidentifier'), pkField('OrderNo', 'int'), dataField('Status', true)]);
        const related = createMockEntity({ ID: 'entity-lines', Name: 'Order Lines', BaseTable: 'OrderLine', BaseTableCodeName: 'OrderLine', BaseView: 'vwOrderLines' });

        it('binds the FK to the parent key column it references — not the first key column', () => {
            const fk = new EntityFieldInfo({ Name: 'OrderNo', CodeName: 'OrderNo', AllowsNull: false, RelatedEntityID: 'parent-composite', RelatedEntityFieldName: 'OrderNo', Type: 'int', Length: 4 });
            const sql = provider.generateSingleCascadeOperation({ parentEntity: parent, relatedEntity: related, fkField: fk, operation: 'delete' });
            expect(sql).toContain('FOR v_rec IN');
            expect(sql).toContain('WHERE "OrderNo" = p_orderno');
            expect(sql).not.toContain('p_tenantid');
        });

        it('emits a warning instead of guessing when the FK does not resolve to a parent key column', () => {
            const unresolved = new EntityFieldInfo({ Name: 'OrderRef', CodeName: 'OrderRef', AllowsNull: true, RelatedEntityID: 'parent-composite', Type: 'int', Length: 4 });
            const sql = provider.generateSingleCascadeOperation({ parentEntity: parent, relatedEntity: related, fkField: unresolved, operation: 'update' });
            expect(sql).toContain('-- WARNING: Cannot cascade to Order Lines.OrderRef');
            expect(sql).not.toContain('FOR v_rec IN');
            expect(sql).not.toContain('p_tenantid');
        });

        it('still binds the sole key column on a single-key parent (RelatedEntityFieldName not required)', () => {
            const singleParent = createMockEntity();
            const fk = new EntityFieldInfo({ Name: 'ParentID', CodeName: 'ParentID', AllowsNull: false, RelatedEntityID: 'entity-1', Type: 'uniqueidentifier', Length: 16 });
            const sql = provider.generateSingleCascadeOperation({ parentEntity: singleParent, relatedEntity: related, fkField: fk, operation: 'delete' });
            expect(sql).toContain('WHERE "ParentID" = p_id');
        });
    });

    describe("SaveReturnMode ('datestamps_only' vs 'full')", () => {
        const datestampFields: Record<string, unknown>[] = [
            {
                ID: 'pk-field-1', Name: 'ID', CodeName: 'ID', Type: 'uniqueidentifier', Length: 16,
                IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: 'newsequentialid()',
            },
            {
                ID: 'name-field-1', Name: 'Name', CodeName: 'Name', Type: 'nvarchar', Length: 510,
                IsPrimaryKey: false, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, AutoIncrement: false, DefaultValue: '',
            },
            {
                ID: 'created-field', Name: '__mj_CreatedAt', CodeName: '__mj_CreatedAt', Type: 'datetimeoffset', Length: 10,
                IsPrimaryKey: false, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: 'getutcdate()',
            },
            {
                ID: 'updated-field', Name: '__mj_UpdatedAt', CodeName: '__mj_UpdatedAt', Type: 'datetimeoffset', Length: 10,
                IsPrimaryKey: false, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, AutoIncrement: false, DefaultValue: 'getutcdate()',
            },
        ];

        it('emits RETURNS TABLE and SELECT from BaseTable with #variable_conflict use_column when SaveReturnMode is datestamps_only', () => {
            const entity = createMockEntity(
                { Configuration: JSON.stringify({ SaveReturnMode: 'datestamps_only' }) },
                datestampFields,
            );
            const createSQL = provider.generateCRUDCreate(entity);
            const updateSQL = provider.generateCRUDUpdate(entity);

            expect(createSQL).toContain('RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ)');
            expect(createSQL).toContain('#variable_conflict use_column');
            expect(createSQL).toContain('SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM "__mj"."TestEntity"');
            expect(createSQL).not.toContain('vwTestEntities');

            expect(updateSQL).toContain('RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ)');
            expect(updateSQL).toContain('#variable_conflict use_column');
            expect(updateSQL).toContain('SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM "__mj"."TestEntity"');
            expect(updateSQL).not.toContain('vwTestEntities');
        });

        it('keeps RETURNS SETOF BaseView and SELECT * FROM BaseView when SaveReturnMode is full (default)', () => {
            const entity = createMockEntity({}, datestampFields);
            const createSQL = provider.generateCRUDCreate(entity);
            const updateSQL = provider.generateCRUDUpdate(entity);

            expect(createSQL).toContain('RETURNS SETOF "__mj"."vwTestEntities"');
            expect(createSQL).toContain('SELECT * FROM "__mj"."vwTestEntities"');
            expect(createSQL).not.toContain('#variable_conflict use_column');

            expect(updateSQL).toContain('RETURNS SETOF "__mj"."vwTestEntities"');
            expect(updateSQL).toContain('SELECT * FROM "__mj"."vwTestEntities"');
            expect(updateSQL).not.toContain('#variable_conflict use_column');
        });

        it('emits RETURNS SETOF BaseView on spCreate and RETURNS TABLE datestamps_only on spUpdate when SaveReturnMode is datestamps_only_on_update', () => {
            const entity = createMockEntity(
                { Configuration: JSON.stringify({ SaveReturnMode: 'datestamps_only_on_update' }) },
                datestampFields,
            );
            const createSQL = provider.generateCRUDCreate(entity);
            const updateSQL = provider.generateCRUDUpdate(entity);

            expect(createSQL).toContain('RETURNS SETOF "__mj"."vwTestEntities"');
            expect(createSQL).toContain('SELECT * FROM "__mj"."vwTestEntities"');
            expect(createSQL).not.toContain('#variable_conflict use_column');

            expect(updateSQL).toContain('RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ)');
            expect(updateSQL).toContain('#variable_conflict use_column');
            expect(updateSQL).toContain('SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM "__mj"."TestEntity"');
            expect(updateSQL).not.toContain('vwTestEntities');
        });
    });
});

