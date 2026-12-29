import { describe, it, expect, beforeEach } from 'vitest';
import { PostgreSQLDialect } from '../postgresqlDialect.js';

describe('PostgreSQLDialect', () => {
    let dialect: PostgreSQLDialect;

    beforeEach(() => {
        dialect = new PostgreSQLDialect();
    });

    describe('PlatformKey', () => {
        it('should return postgresql', () => {
            expect(dialect.PlatformKey).toBe('postgresql');
        });
    });

    describe('QuoteIdentifier', () => {
        it('should wrap name in double quotes', () => {
            expect(dialect.QuoteIdentifier('Name')).toBe('"Name"');
        });

        it('should handle single-word identifiers', () => {
            expect(dialect.QuoteIdentifier('ID')).toBe('"ID"');
        });

        it('should handle identifiers with spaces', () => {
            expect(dialect.QuoteIdentifier('First Name')).toBe('"First Name"');
        });

        it('should double an embedded double-quote so an untrusted identifier cannot break out of quoting', () => {
            expect(dialect.QuoteIdentifier('ev"il')).toBe('"ev""il"');
            expect(dialect.QuoteIdentifier('a"b"c')).toBe('"a""b""c"');
        });
    });

    describe('QuoteSchema', () => {
        it('should produce a schema-qualified reference with BOTH parts double-quoted', () => {
            expect(dialect.QuoteSchema('__mj', 'vw_users')).toBe('"__mj"."vw_users"');
        });

        it('should double embedded double-quotes in both the schema and object parts', () => {
            expect(dialect.QuoteSchema('sch"ema', 'obj"ect')).toBe('"sch""ema"."obj""ect"');
        });
    });

    describe('LimitClause', () => {
        it('should return LIMIT suffix when no offset', () => {
            const result = dialect.LimitClause(10);
            expect(result.prefix).toBe('');
            expect(result.suffix).toBe('LIMIT 10');
        });

        it('should return LIMIT/OFFSET suffix when offset provided', () => {
            const result = dialect.LimitClause(10, 20);
            expect(result.prefix).toBe('');
            expect(result.suffix).toBe('LIMIT 10 OFFSET 20');
        });
    });

    describe('BooleanLiteral', () => {
        it('should return true for true', () => {
            expect(dialect.BooleanLiteral(true)).toBe('true');
        });

        it('should return false for false', () => {
            expect(dialect.BooleanLiteral(false)).toBe('false');
        });
    });

    describe('NullLiteral / IsNullLiteral', () => {
        it('NullLiteral returns NULL', () => {
            expect(dialect.NullLiteral).toBe('NULL');
        });

        it('IsNullLiteral matches case-insensitively', () => {
            expect(dialect.IsNullLiteral('NULL')).toBe(true);
            expect(dialect.IsNullLiteral('null')).toBe(true);
            expect(dialect.IsNullLiteral('Null')).toBe(true);
            expect(dialect.IsNullLiteral('  NULL  ')).toBe(true);
        });

        it('IsNullLiteral rejects non-NULL values', () => {
            expect(dialect.IsNullLiteral('false')).toBe(false);
            expect(dialect.IsNullLiteral('0')).toBe(false);
            expect(dialect.IsNullLiteral("'Active'")).toBe(false);
            expect(dialect.IsNullLiteral('')).toBe(false);
        });
    });

    describe('ParameterRef', () => {
        it('converts PascalCase to p_-prefixed flat lowercase (matching baseline-ported SPs)', () => {
            expect(dialect.ParameterRef('Name')).toBe('p_name');
            expect(dialect.ParameterRef('UserViewMaxRows')).toBe('p_userviewmaxrows');
            expect(dialect.ParameterRef('ID')).toBe('p_id');
        });

        it('handles consecutive capitals correctly', () => {
            expect(dialect.ParameterRef('FullTextSearchEnabled')).toBe('p_fulltextsearchenabled');
        });

        it('preserves existing underscores (e.g. _Clear companion suffix)', () => {
            expect(dialect.ParameterRef('CompanyID_Clear')).toBe('p_companyid_clear');
        });
    });

    describe('ParameterDefault', () => {
        it('returns " DEFAULT value" with leading space', () => {
            expect(dialect.ParameterDefault('NULL')).toBe(' DEFAULT NULL');
            expect(dialect.ParameterDefault('0')).toBe(' DEFAULT 0');
            expect(dialect.ParameterDefault("'Active'")).toBe(" DEFAULT 'Active'");
        });
    });

    describe('CurrentTimestampUTC', () => {
        it('should return NOW() AT TIME ZONE UTC', () => {
            expect(dialect.CurrentTimestampUTC()).toBe("(NOW() AT TIME ZONE 'UTC')");
        });
    });

    describe('NewUUID', () => {
        it('should return gen_random_uuid()', () => {
            expect(dialect.NewUUID()).toBe('gen_random_uuid()');
        });
    });

    describe('CastToText', () => {
        it('should cast to TEXT', () => {
            expect(dialect.CastToText('col1')).toBe('CAST(col1 AS TEXT)');
        });
    });

    describe('CastToUUID', () => {
        it('should cast to UUID', () => {
            expect(dialect.CastToUUID('col1')).toBe('CAST(col1 AS UUID)');
        });
    });

    describe('ReturnInsertedClause', () => {
        it('should return RETURNING * when no columns specified', () => {
            expect(dialect.ReturnInsertedClause()).toBe('RETURNING *');
        });

        it('should return RETURNING with specific columns', () => {
            expect(dialect.ReturnInsertedClause(['ID', 'Name'])).toBe('RETURNING "ID", "Name"');
        });
    });

    describe('AutoIncrementPKExpression', () => {
        it('should return GENERATED ALWAYS AS IDENTITY', () => {
            expect(dialect.AutoIncrementPKExpression()).toBe('GENERATED ALWAYS AS IDENTITY');
        });
    });

    describe('UUIDPKDefault', () => {
        it('should return gen_random_uuid()', () => {
            expect(dialect.UUIDPKDefault()).toBe('gen_random_uuid()');
        });
    });

    describe('ScopeIdentityExpression', () => {
        it('should return lastval()', () => {
            expect(dialect.ScopeIdentityExpression()).toBe('lastval()');
        });
    });

    describe('RowCountExpression', () => {
        it('should return ROW_COUNT', () => {
            expect(dialect.RowCountExpression()).toBe('ROW_COUNT');
        });
    });

    describe('BatchSeparator', () => {
        it('should return empty string', () => {
            expect(dialect.BatchSeparator()).toBe('');
        });
    });

    describe('ExistenceCheckSQL', () => {
        it('should check for table existence using pg_tables', () => {
            const sql = dialect.ExistenceCheckSQL('TABLE', '__mj', 'User');
            expect(sql).toContain('pg_catalog.pg_tables');
            expect(sql).toContain('__mj');
            expect(sql).toContain('User');
        });

        it('should check for view existence using pg_views', () => {
            const sql = dialect.ExistenceCheckSQL('VIEW', '__mj', 'vw_users');
            expect(sql).toContain('pg_catalog.pg_views');
        });

        it('should check for function existence using pg_proc', () => {
            const sql = dialect.ExistenceCheckSQL('FUNCTION', '__mj', 'fn_create_user');
            expect(sql).toContain('pg_catalog.pg_proc');
        });

        it('should check for procedure existence with prokind filter', () => {
            const sql = dialect.ExistenceCheckSQL('PROCEDURE', '__mj', 'my_proc');
            expect(sql).toContain("prokind = 'p'");
        });
    });

    describe('CreateOrReplaceSupported', () => {
        it('should return true for FUNCTION', () => {
            expect(dialect.CreateOrReplaceSupported('FUNCTION')).toBe(true);
        });

        it('should return true for VIEW', () => {
            expect(dialect.CreateOrReplaceSupported('VIEW')).toBe(true);
        });

        it('should return true for PROCEDURE', () => {
            expect(dialect.CreateOrReplaceSupported('PROCEDURE')).toBe(true);
        });

        it('should return false for TABLE', () => {
            expect(dialect.CreateOrReplaceSupported('TABLE')).toBe(false);
        });
    });

    describe('FullTextSearchPredicate', () => {
        it('should return @@ plainto_tsquery predicate', () => {
            const result = dialect.FullTextSearchPredicate('__mj_fts_vector', "'search term'");
            expect(result).toBe("__mj_fts_vector @@ plainto_tsquery('english', 'search term')");
        });
    });

    describe('RecursiveCTESyntax', () => {
        it('should return WITH RECURSIVE', () => {
            expect(dialect.RecursiveCTESyntax()).toBe('WITH RECURSIVE');
        });
    });

    describe('ParameterPlaceholder', () => {
        it('should return $-prefixed 1-based placeholders', () => {
            expect(dialect.ParameterPlaceholder(0)).toBe('$1');
            expect(dialect.ParameterPlaceholder(1)).toBe('$2');
            expect(dialect.ParameterPlaceholder(5)).toBe('$6');
        });
    });

    describe('ConcatOperator', () => {
        it('should return ||', () => {
            expect(dialect.ConcatOperator()).toBe('||');
        });
    });

    describe('StringSplitFunction', () => {
        it('should return unnest(string_to_array(...))', () => {
            const result = dialect.StringSplitFunction("'a,b,c'", "','");
            expect(result).toBe("unnest(string_to_array('a,b,c', ','))");
        });
    });

    describe('JsonExtract', () => {
        it('should return ->> operator', () => {
            expect(dialect.JsonExtract('data', 'name')).toBe("data->>'name'");
        });
    });

    describe('ProcedureCallSyntax', () => {
        it('should return SELECT * FROM function call', () => {
            const sql = dialect.ProcedureCallSyntax('__mj', 'fn_create_user', ['$1', '$2']);
            expect(sql).toBe('SELECT * FROM __mj."fn_create_user"($1, $2)');
        });

        it('should quote non-simple or reserved schema names in ProcedureCallSyntax (Astra L8)', () => {
            expect(dialect.ProcedureCallSyntax('tenant-app', 'spTaskGraphClaimTask', ['$1'])).toBe(
                'SELECT * FROM "tenant-app"."spTaskGraphClaimTask"($1)'
            );
            expect(dialect.ProcedureCallSyntax('order', 'spFoo', [])).toBe(
                'SELECT * FROM "order"."spFoo"()'
            );
        });
    });

    describe('EscapeFlywayStringInterpolation', () => {
        it('escapes ${...} in scalar dollar-quoted literals as single PG E-string literals (Astra M1/M15)', () => {
            const out = dialect.EscapeFlywayStringInterpolation('SELECT $q$${abc}$q$');
            expect(out).not.toContain('${abc}');
            expect(out).not.toContain("$q$$'||'{abc}$q$");
            expect(out).toBe("SELECT E'\\x24{abc}'");
        });

        it('recursively escapes single-quoted strings inside DO $$ bodies while preserving outer dollar-quotes', () => {
            const out = dialect.EscapeFlywayStringInterpolation("DO $$ BEGIN PERFORM '${abc}'; END $$");
            expect(out).not.toContain('${abc}');
            expect(out).toBe("DO $$ BEGIN PERFORM E'\\x24{abc}'; END $$");
        });

        it('preserves single-literal unknown typing for ::cast, JSONB inserts, and DO single-quoted bodies (Astra Round 3 M15)', () => {
            expect(dialect.EscapeFlywayStringInterpolation("SELECT '${key}'::jsonb")).toBe("SELECT E'\\x24{key}'::jsonb");
            const doSingle = dialect.EscapeFlywayStringInterpolation("DO 'BEGIN RAISE NOTICE ''${test}''; END';");
            expect(doSingle).not.toContain('${');
            expect(doSingle).toBe("DO E'BEGIN RAISE NOTICE ''\\x24{test}''; END';");
            const jsonInsert = dialect.EscapeFlywayStringInterpolation(`INSERT INTO t (j) VALUES ('{"a":"${'${x}'}"}');`);
            expect(jsonInsert).toBe(`INSERT INTO t (j) VALUES (E'{"a":"\\x24{x}"}');`);
            const alreadyEscaped = dialect.EscapeFlywayStringInterpolation("SELECT E'a\\\\${b}\\${c}\\n${d}'");
            expect(alreadyEscaped).not.toContain('${');
            expect(alreadyEscaped).toBe("SELECT E'a\\\\\\x24{b}\\x24{c}\\n\\x24{d}'");
        });
    });

    describe('TriggerDDL', () => {
        it('should generate PostgreSQL trigger + function pair', () => {
            const ddl = dialect.TriggerDDL({
                schema: '__mj',
                tableName: 'User',
                triggerName: 'trg_update_user',
                timing: 'BEFORE',
                events: ['UPDATE'],
                body: 'NEW.__mj_UpdatedAt := NOW() AT TIME ZONE \'UTC\';\n    RETURN NEW;',
                functionName: 'fn_trg_update_user',
            });
            expect(ddl).toContain('CREATE OR REPLACE FUNCTION __mj."fn_trg_update_user"()');
            expect(ddl).toContain('RETURNS TRIGGER');
            expect(ddl).toContain('LANGUAGE plpgsql');
            expect(ddl).toContain('CREATE TRIGGER "trg_update_user"');
            expect(ddl).toContain('BEFORE UPDATE');
            expect(ddl).toContain('FOR EACH ROW');
            expect(ddl).toContain('EXECUTE FUNCTION __mj."fn_trg_update_user"()');
        });

        it('should use events joined with OR', () => {
            const ddl = dialect.TriggerDDL({
                schema: '__mj',
                tableName: 'User',
                triggerName: 'trg_mod_user',
                timing: 'BEFORE',
                events: ['INSERT', 'UPDATE'],
                body: 'RETURN NEW;',
                functionName: 'fn_trg_mod_user',
            });
            expect(ddl).toContain('BEFORE INSERT OR UPDATE');
        });
    });

    describe('AlterColumnDDL', () => {
        // PG refuses an automatic cast for incompatible type changes (e.g. text →
        // boolean) unless an explicit USING expression is supplied. Without it the
        // migration fails: "column ... cannot be cast automatically to type boolean".
        it('emits a USING <col>::<newtype> cast for the type change', () => {
            const ddl = dialect.AlterColumnDDL('hubspot."Contacts"', {
                columnName: 'IsActive',
                newType: 'boolean',
                newNullable: true,
            });
            expect(ddl).toContain('ALTER COLUMN "IsActive" TYPE boolean USING "IsActive"::boolean');
            expect(ddl).toContain('ALTER COLUMN "IsActive" DROP NOT NULL');
        });

        it('sets NOT NULL when newNullable is false', () => {
            const ddl = dialect.AlterColumnDDL('hubspot."Contacts"', {
                columnName: 'Score',
                newType: 'integer',
                newNullable: false,
            });
            expect(ddl).toContain('TYPE integer USING "Score"::integer');
            expect(ddl).toContain('ALTER COLUMN "Score" SET NOT NULL');
        });
    });

    describe('IndexDDL', () => {
        it('should generate basic index with double-quote identifiers', () => {
            const ddl = dialect.IndexDDL({
                schema: '__mj',
                tableName: 'User',
                indexName: 'idx_User_Name',
                columns: ['Name'],
            });
            expect(ddl).toBe('CREATE INDEX IF NOT EXISTS "idx_User_Name" ON __mj."User"("Name")');
        });

        it('should generate GIN index', () => {
            const ddl = dialect.IndexDDL({
                schema: '__mj',
                tableName: 'User',
                indexName: 'idx_fts_user',
                columns: ['__mj_fts_vector'],
                method: 'GIN',
            });
            expect(ddl).toContain('USING GIN');
        });

        it('should generate unique index', () => {
            const ddl = dialect.IndexDDL({
                schema: '__mj',
                tableName: 'User',
                indexName: 'idx_User_Email',
                columns: ['Email'],
                unique: true,
            });
            expect(ddl).toContain('UNIQUE');
        });

        it('should support partial index with WHERE clause', () => {
            const ddl = dialect.IndexDDL({
                schema: '__mj',
                tableName: 'User',
                indexName: 'idx_active',
                columns: ['Status'],
                where: '"IsActive" = true',
            });
            expect(ddl).toContain('WHERE "IsActive" = true');
        });
    });

    describe('GrantPermission', () => {
        it('should generate GRANT statement with double quotes', () => {
            const sql = dialect.GrantPermission('SELECT', 'VIEW', '__mj', 'vw_users', 'cdp_UI');
            expect(sql).toBe('GRANT SELECT ON __mj."vw_users" TO "cdp_UI"');
        });
    });

    describe('CommentOnObject', () => {
        it('should generate COMMENT ON statement with quoted schema and table', () => {
            const sql = dialect.CommentOnObject('TABLE', '__mj', 'User', 'User accounts');
            expect(sql).toBe('COMMENT ON TABLE "__mj"."User" IS \'User accounts\'');
        });

        it('should preserve mixed-case schema names in COMMENT ON TABLE and COMMENT ON COLUMN', () => {
            expect(dialect.CommentOnObject('TABLE', 'HubSpot', 'Contact', 'Contacts')).toBe(
                'COMMENT ON TABLE "HubSpot"."Contact" IS \'Contacts\''
            );
            expect(dialect.CommentOnColumn('HubSpot', 'Contact', 'Email', 'Primary email')).toBe(
                'COMMENT ON COLUMN "HubSpot"."Contact"."Email" IS \'Primary email\';'
            );
        });

        it('should escape single quotes in comments', () => {
            const sql = dialect.CommentOnObject('TABLE', '__mj', 'User', "User's accounts");
            expect(sql).toContain("User''s accounts");
        });

        it('should leave long comments uncapped and strip NUL bytes', () => {
            expect(dialect.MaxCommentLength).toBeNull();
            const longDesc = 'Z'.repeat(5000);
            expect(dialect.CommentOnColumn('__mj', 'User', 'Bio', longDesc)).toContain(`IS '${longDesc}';`);
            expect(dialect.CommentOnObject('TABLE', '__mj', 'User', 'hello\0world')).toContain("IS 'helloworld'");
            expect(dialect.CommentOnColumn('__mj', 'User', 'Bio', "hello\0world's")).toBe(
                'COMMENT ON COLUMN "__mj"."User"."Bio" IS \'helloworld\'\'s\';'
            );
        });

        it('should double embedded double-quotes in CommentOnColumn and CommentOnObject identifiers', () => {
            expect(dialect.CommentOnColumn('My"S', 'T"', 'C"', 'd')).toBe(
                'COMMENT ON COLUMN "My""S"."T"""."C""" IS \'d\';'
            );
            expect(dialect.CommentOnObject('TABLE', 'My"S', 'T"', 'd')).toBe(
                'COMMENT ON TABLE "My""S"."T""" IS \'d\''
            );
        });
    });

    describe('IIF', () => {
        it('should return CASE WHEN expression', () => {
            expect(dialect.IIF('x > 0', "'positive'", "'negative'")).toBe("CASE WHEN x > 0 THEN 'positive' ELSE 'negative' END");
        });
    });

    describe('TypeMap', () => {
        it('should map UNIQUEIDENTIFIER to UUID', () => {
            const result = dialect.TypeMap.MapTypeToString('UNIQUEIDENTIFIER');
            expect(result).toBe('UUID');
        });

        it('should map NVARCHAR(255) to VARCHAR(255)', () => {
            const result = dialect.TypeMap.MapTypeToString('NVARCHAR', 255);
            expect(result).toBe('VARCHAR(255)');
        });

        it('should map NVARCHAR(MAX) to TEXT', () => {
            const result = dialect.TypeMap.MapTypeToString('NVARCHAR', -1);
            expect(result).toBe('TEXT');
        });

        it('should map NVARCHAR without length to TEXT', () => {
            const result = dialect.TypeMap.MapTypeToString('NVARCHAR');
            expect(result).toBe('TEXT');
        });

        it('should map a NVARCHAR / VARCHAR wider than PostgreSQL allows to TEXT', () => {
            // PostgreSQL caps VARCHAR(n) at 10485760.
            expect(dialect.TypeMap.MapTypeToString('NVARCHAR', 10485761)).toBe('TEXT');
            expect(dialect.TypeMap.MapTypeToString('VARCHAR', 10485761)).toBe('TEXT');
            expect(dialect.TypeMap.MapTypeToString('NVARCHAR', 2147483646)).toBe('TEXT');
        });

        it('should keep NVARCHAR / VARCHAR at the PostgreSQL ceiling bounded', () => {
            expect(dialect.TypeMap.MapTypeToString('NVARCHAR', 10485760)).toBe('VARCHAR(10485760)');
            expect(dialect.TypeMap.MapTypeToString('VARCHAR', 10485760)).toBe('VARCHAR(10485760)');
        });

        it('should map BIT to BOOLEAN', () => {
            const result = dialect.TypeMap.MapTypeToString('BIT');
            expect(result).toBe('BOOLEAN');
        });

        it('should map INT to INTEGER', () => {
            const result = dialect.TypeMap.MapTypeToString('INT');
            expect(result).toBe('INTEGER');
        });

        it('should map BIGINT to BIGINT', () => {
            const result = dialect.TypeMap.MapTypeToString('BIGINT');
            expect(result).toBe('BIGINT');
        });

        it('should map TINYINT to SMALLINT', () => {
            const result = dialect.TypeMap.MapTypeToString('TINYINT');
            expect(result).toBe('SMALLINT');
        });

        it('should map DATETIMEOFFSET to TIMESTAMPTZ', () => {
            const result = dialect.TypeMap.MapTypeToString('DATETIMEOFFSET');
            expect(result).toBe('TIMESTAMPTZ');
        });

        it('should map DATETIME2 to TIMESTAMP', () => {
            const result = dialect.TypeMap.MapTypeToString('DATETIME2');
            expect(result).toBe('TIMESTAMP');
        });

        it('should map FLOAT to DOUBLE PRECISION', () => {
            const result = dialect.TypeMap.MapTypeToString('FLOAT');
            expect(result).toBe('DOUBLE PRECISION');
        });

        it('should map FLOAT(24) to REAL', () => {
            const mapped = dialect.TypeMap.MapType('FLOAT', undefined, 24);
            expect(mapped.typeName).toBe('REAL');
        });

        it('should map DECIMAL with precision and scale', () => {
            const result = dialect.TypeMap.MapTypeToString('DECIMAL', undefined, 10, 2);
            expect(result).toBe('NUMERIC(10,2)');
        });

        it('should map VARBINARY to BYTEA', () => {
            const result = dialect.TypeMap.MapTypeToString('VARBINARY', -1);
            expect(result).toBe('BYTEA');
        });

        it('should map IMAGE to BYTEA', () => {
            const result = dialect.TypeMap.MapTypeToString('IMAGE');
            expect(result).toBe('BYTEA');
        });

        it('should map MONEY to NUMERIC(19,4)', () => {
            const result = dialect.TypeMap.MapTypeToString('MONEY');
            expect(result).toBe('NUMERIC(19,4)');
        });

        it('should map NTEXT to TEXT', () => {
            const result = dialect.TypeMap.MapTypeToString('NTEXT');
            expect(result).toBe('TEXT');
        });

        it('should map SMALLDATETIME to TIMESTAMP(0)', () => {
            const result = dialect.TypeMap.MapTypeToString('SMALLDATETIME');
            expect(result).toBe('TIMESTAMP(0)');
        });

        it('should pass through native PostgreSQL types', () => {
            expect(dialect.TypeMap.MapTypeToString('UUID')).toBe('UUID');
            expect(dialect.TypeMap.MapTypeToString('BOOLEAN')).toBe('BOOLEAN');
            expect(dialect.TypeMap.MapTypeToString('TIMESTAMPTZ')).toBe('TIMESTAMPTZ');
            expect(dialect.TypeMap.MapTypeToString('BYTEA')).toBe('BYTEA');
            expect(dialect.TypeMap.MapTypeToString('JSONB')).toBe('JSONB');
        });
    });

    describe('ResolveAbstractType string widths', () => {
        const str = (maxLength?: number) => dialect.ResolveAbstractType({ type: 'string', maxLength });

        it('resolves a width past the VARCHAR ceiling to TEXT, as SQL Server falls back to NVARCHAR(MAX)', () => {
            // PostgreSQL caps VARCHAR(n) at 10485760, and a width past 2^31-1 is not even an integer to the
            // parser: VARCHAR(2147483946) failed a whole CREATE TABLE ("syntax error at or near 2147483946").
            expect(str(10485761)).toBe('TEXT');
            expect(str(2147483946)).toBe('TEXT');
            expect(str(Number.MAX_SAFE_INTEGER)).toBe('TEXT');
        });

        it('keeps the ceiling itself, ordinary widths and no width bounded', () => {
            expect(str(10485760)).toBe('VARCHAR(10485760)');
            expect(str(555)).toBe('VARCHAR(555)');
            expect(str(undefined)).toBe('VARCHAR(255)');
        });

        it('casts to TEXT when asked for a bounded string wider than the ceiling', () => {
            expect(dialect.CastToBoundedString('x', 10485761)).toBe('CAST(x AS TEXT)');
            expect(dialect.CastToBoundedString('x', 450)).toBe('CAST(x AS VARCHAR(450))');
        });
    });

    describe('SchemaIntrospectionQueries', () => {
        it('should return all query templates using pg_catalog', () => {
            const queries = dialect.SchemaIntrospectionQueries();
            expect(queries.listTables).toContain('pg_catalog.pg_tables');
            expect(queries.listColumns).toContain('information_schema.columns');
            expect(queries.listConstraints).toContain('information_schema.table_constraints');
            expect(queries.listForeignKeys).toContain('FOREIGN KEY');
            expect(queries.listIndexes).toContain('pg_catalog.pg_index');
            expect(queries.objectExists).toContain('pg_catalog.pg_class');
        });

        it('should use $1/$2 parameter placeholders', () => {
            const queries = dialect.SchemaIntrospectionQueries();
            expect(queries.listTables).toContain('$1');
            expect(queries.listColumns).toContain('$1');
            expect(queries.listColumns).toContain('$2');
        });
    });

    describe('Coalesce (inherited)', () => {
        it('should return COALESCE expression', () => {
            expect(dialect.Coalesce('col1', "'default'")).toBe("COALESCE(col1, 'default')");
        });
    });

    describe('IsNull', () => {
        it('emits COALESCE on PostgreSQL (no ISNULL keyword in PG)', () => {
            expect(dialect.IsNull('col1', "'default'")).toBe("COALESCE(col1, 'default')");
        });

        it('handles parameter-ref / column-ref pairs cleanly', () => {
            expect(dialect.IsNull('p_status', '"Status"')).toBe('COALESCE(p_status, "Status")');
        });
    });

    describe('MapDataType convenience method', () => {
        it('should delegate to TypeMap.MapType', () => {
            const result = dialect.MapDataType('NVARCHAR', 100);
            expect(result.typeName).toBe('VARCHAR');
            expect(result.supportsLength).toBe(true);
        });
    });

    describe('MapDataTypeToString convenience method', () => {
        it('should delegate to TypeMap.MapTypeToString', () => {
            expect(dialect.MapDataTypeToString('NVARCHAR', 100)).toBe('VARCHAR(100)');
        });
    });

    describe('FullTextIndexDDL', () => {
        it('should generate tsvector column, GIN index, trigger function, and trigger', () => {
            const ddl = dialect.FullTextIndexDDL('__mj."User"', ['Name', 'Email']);
            expect(ddl).toContain('ADD COLUMN IF NOT EXISTS __mj_fts_vector TSVECTOR');
            expect(ddl).toContain('USING GIN(__mj_fts_vector)');
            expect(ddl).toContain('CREATE OR REPLACE FUNCTION');
            expect(ddl).toContain("to_tsvector('english'");
            expect(ddl).toContain('CREATE TRIGGER');
            expect(ddl).toContain('BEFORE INSERT OR UPDATE');
        });
    });

    describe('QuoteStringLiteral', () => {
        it('wraps a value in single quotes', () => {
            expect(dialect.QuoteStringLiteral('hello')).toBe("'hello'");
        });

        it("doubles internal apostrophes (same convention as SQL Server)", () => {
            expect(dialect.QuoteStringLiteral("O'Brien")).toBe("'O''Brien'");
        });
    });

    describe('QuoteColumnAlias', () => {
        it('double-quotes the alias to preserve case', () => {
            expect(dialect.QuoteColumnAlias('EntityName')).toBe('"EntityName"');
        });

        it('preserves mixed casing exactly (PG would lowercase otherwise)', () => {
            expect(dialect.QuoteColumnAlias('IDValue')).toBe('"IDValue"');
        });

        it('doubles an embedded double-quote so an untrusted alias cannot break out of quoting', () => {
            expect(dialect.QuoteColumnAlias('ev"il')).toBe('"ev""il"');
        });
    });

    describe('CastToBoundedString', () => {
        it('emits CAST AS VARCHAR(450) by default', () => {
            expect(dialect.CastToBoundedString('src."ID"')).toBe('CAST(src."ID" AS VARCHAR(450))');
        });

        it('honours an explicit maxLength', () => {
            expect(dialect.CastToBoundedString('x', 100)).toBe('CAST(x AS VARCHAR(100))');
        });
    });

    describe('EscapeFlywayStringInterpolation (Astra Round 2 M1 / Round 3 M15)', () => {
        it('keeps single E-string literal syntax across newlines before ::cast and after JSON operators', () => {
            const newlineCast = dialect.EscapeFlywayStringInterpolation("SELECT '{\"x\":\"${a}\"}\n'::jsonb");
            expect(newlineCast).not.toContain('${');
            expect(newlineCast).toBe("SELECT E'{\"x\":\"\\x24{a}\"}\n'::jsonb");

            const multilineCast = dialect.EscapeFlywayStringInterpolation("SELECT '{\"x\":\"${a}\"}'\n::jsonb");
            expect(multilineCast).not.toContain('${');
            expect(multilineCast).toBe("SELECT E'{\"x\":\"\\x24{a}\"}\'\n::jsonb");

            const jsonOp = dialect.EscapeFlywayStringInterpolation("SELECT payload->>'${key}' FROM t");
            expect(jsonOp).not.toContain('${');
            expect(jsonOp).toBe("SELECT payload->>E'\\x24{key}' FROM t");
        });

        it('preserves single-literal syntax via E-string hex escape for RAISE and COMMENT ON IS', () => {
            const raiseStmt = dialect.EscapeFlywayStringInterpolation("DO $$ BEGIN RAISE NOTICE '${bar}'; END $$;");
            expect(raiseStmt).not.toContain('${');
            expect(raiseStmt).toContain("RAISE NOTICE E'\\x24{bar}'");

            const commentStmt = dialect.EscapeFlywayStringInterpolation("COMMENT ON TABLE __mj.\"T\" IS 'Uses ${var} syntax';");
            expect(commentStmt).not.toContain('${');
            expect(commentStmt).toContain("IS E'Uses \\x24{var} syntax'");
        });
    });

    describe('EscapeFlywayStringInterpolation (Astra Round 4 M17)', () => {
        it('preserves lexical boundaries when upgrading adjacent single-quoted or scalar dollar-quoted literals to E-strings', () => {
            expect(dialect.EscapeFlywayStringInterpolation("SELECT'${x}'")).toBe("SELECT E'\\x24{x}'");
            expect(dialect.EscapeFlywayStringInterpolation("DO'BEGIN RAISE NOTICE ''${x}''; END'")).toBe(
                "DO E'BEGIN RAISE NOTICE ''\\x24{x}''; END'"
            );
            // Digit immediately before scalar dollar-quote or single-quote also requires a boundary space before E'
            expect(dialect.EscapeFlywayStringInterpolation("SELECT 1$q$${x}$q$")).toBe("SELECT 1 E'\\x24{x}'");
            expect(dialect.EscapeFlywayStringInterpolation("SELECT 1'${x}'")).toBe("SELECT 1 E'\\x24{x}'");
            // Operators and delimiters still need no extra space
            expect(dialect.EscapeFlywayStringInterpolation("SELECT ('${x}')")).toBe("SELECT (E'\\x24{x}')");
            expect(dialect.EscapeFlywayStringInterpolation("SELECT payload->>'${x}'")).toBe("SELECT payload->>E'\\x24{x}'");
        });

        it('combines PostgreSQL newline-continued string fragments into a valid single E-string literal', () => {
            const plainContinued = dialect.EscapeFlywayStringInterpolation("SELECT 'foo'\n'${bar}'");
            expect(plainContinued).not.toContain('${');
            expect(plainContinued).toBe("SELECT E'foo\\x24{bar}'");

            // Backslashes in BOTH earlier and later plain fragments must be doubled when upgrading to E'...'
            const withBackslashes = dialect.EscapeFlywayStringInterpolation("SELECT 'C:\\dir'\n'${bar}'\n'\\end'");
            expect(withBackslashes).toBe("SELECT E'C:\\\\dir\\x24{bar}\\\\end'");

            // Tight lexical boundary + newline continuation
            expect(dialect.EscapeFlywayStringInterpolation("SELECT'a'\r\n  '${b}'")).toBe("SELECT E'a\\x24{b}'");

            // Split `$` and `{` across fragments merged because a later fragment contains `${`
            const splitAcrossMerge = dialect.EscapeFlywayStringInterpolation("SELECT '$'\n'{a}'\n'${b}'");
            expect(splitAcrossMerge).not.toContain('${');
            expect(splitAcrossMerge).toBe("SELECT E'\\x24{a}\\x24{b}'");

            // Already-escape E'...' continuation preserves octal/hex boundaries when combining
            const octalBoundary = dialect.EscapeFlywayStringInterpolation("SELECT E'\\1'\n'0${x}'");
            expect(octalBoundary).not.toContain('${');
            expect(octalBoundary).toBe("SELECT E'\\0010\\x24{x}'");

            const hexBoundary = dialect.EscapeFlywayStringInterpolation("SELECT E'\\x4'\n'1${x}'");
            expect(hexBoundary).not.toContain('${');
            expect(hexBoundary).toBe("SELECT E'\\x041\\x24{x}'");
        });

        it('handles U& Unicode escape literals without corrupting escapes or introducing U&E syntax', () => {
            const defaultEsc = dialect.EscapeFlywayStringInterpolation("SELECT U&'${x} \\00E9'");
            expect(defaultEsc).not.toContain('${');
            expect(defaultEsc).not.toContain("U&E'");
            expect(defaultEsc).toBe("SELECT U&'\\0024{x} \\00E9'");

            const lowerPrefix = dialect.EscapeFlywayStringInterpolation("SELECT u&'d\\0061t\\+000061 \\\\ ${x}'");
            expect(lowerPrefix).toBe("SELECT u&'d\\0061t\\+000061 \\\\ \\0024{x}'");

            const customUescape = dialect.EscapeFlywayStringInterpolation("SELECT U&'${x} !00E9' UESCAPE '!'");
            expect(customUescape).not.toContain('${');
            expect(customUescape).toBe("SELECT U&'!0024{x} !00E9' UESCAPE '!'");

            // Active UESCAPE character is '$' itself: '$$' followed by '{' encodes literal '$' via '$0024'
            const dollarUescape = dialect.EscapeFlywayStringInterpolation("SELECT U&'$${x}' UESCAPE '$'");
            expect(dollarUescape).not.toContain('${');
            expect(dollarUescape).toBe("SELECT U&'$0024{x}' UESCAPE '$'");

            // Active UESCAPE character is '{' itself
            const braceUescape = dialect.EscapeFlywayStringInterpolation("SELECT U&'${{x}' UESCAPE '{'");
            expect(braceUescape).not.toContain('${');
            expect(braceUescape).toBe("SELECT U&'{0024{{x}' UESCAPE '{'");

            // Newline-continued U& literal with UESCAPE
            const continuedUnicode = dialect.EscapeFlywayStringInterpolation("SELECT U&'a !00E9 '\n'${b}' UESCAPE '!'");
            expect(continuedUnicode).not.toContain('${');
            expect(continuedUnicode).toBe("SELECT U&'a !00E9 !0024{b}' UESCAPE '!'");
        });
    });
});
