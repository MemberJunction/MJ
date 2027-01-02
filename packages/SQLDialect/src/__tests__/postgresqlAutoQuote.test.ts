import { describe, it, expect } from 'vitest';
import {
    AutoQuotePostgreSQLIdentifiers,
    AutoQuoteLeavesWordBare,
    PostgreSQLQuotingKeywords,
    PostgreSQLStructuralKeywords,
} from '../postgresqlAutoQuote.js';

/**
 * Tests for the shared PostgreSQL identifier auto-quoting tokenizer.
 *
 * The defining property under test: a keyword is recognized ONLY in its ALL-CAPS form,
 * so column names that collide with SQL keywords (`Name`, `Values`, `Length`, …) are
 * quoted and survive PG's lowercase folding, while the keyword spelling stays bare.
 *
 * Both providers delegate here — see the delegation tests in
 * `packages/PostgreSQLDataProvider/src/__tests__/autoQuoteIdentifiers.test.ts` and
 * `packages/CodeGenLib/src/__tests__/PostgreSQLCodeGenProvider.test.ts`.
 */
describe('AutoQuotePostgreSQLIdentifiers', () => {
    /**
     * The eleven column names present in the shipped PG baseline that are also members of
     * the keyword set. Every one of these was emitted unquoted before this change.
     * The exhaustive, self-updating version of this list lives in
     * `postgresqlAutoQuote.baseline.test.ts`, which derives it from the baseline DDL.
     */
    const COLLIDING_COLUMNS = [
        'Action', 'Columns', 'Language', 'Length', 'Log',
        'Month', 'Name', 'Precision', 'Rank', 'Text', 'Values',
    ] as const;

    describe('keyword-colliding column names (the defect being fixed)', () => {
        it.each(COLLIDING_COLUMNS)('quotes %s in a SELECT list', (col) => {
            expect(AutoQuotePostgreSQLIdentifiers(`SELECT ${col} FROM t`)).toBe(`SELECT "${col}" FROM t`);
        });

        it.each(COLLIDING_COLUMNS)('quotes %s in a WHERE clause', (col) => {
            expect(AutoQuotePostgreSQLIdentifiers(`SELECT 1 FROM t WHERE ${col} = 'x'`)).toBe(
                `SELECT 1 FROM t WHERE "${col}" = 'x'`
            );
        });

        it.each(COLLIDING_COLUMNS)('quotes %s in an UPDATE SET clause', (col) => {
            expect(AutoQuotePostgreSQLIdentifiers(`UPDATE t SET ${col} = $1`)).toBe(`UPDATE t SET "${col}" = $1`);
        });

        it('quotes several colliding columns in one statement', () => {
            expect(AutoQuotePostgreSQLIdentifiers(`UPDATE t SET Log = 'x', Rank = 2 WHERE Month = 'Jan'`)).toBe(
                `UPDATE t SET "Log" = 'x', "Rank" = 2 WHERE "Month" = 'Jan'`
            );
        });

        it('quotes Values (the field-level-encrypted Credential column) but not the VALUES keyword', () => {
            expect(AutoQuotePostgreSQLIdentifiers(`INSERT INTO t (Name, Values) VALUES ('a', 'b')`)).toBe(
                `INSERT INTO t ("Name", "Values") VALUES ('a', 'b')`
            );
        });

        it('keeps VALUES bare when written with no space before the paren', () => {
            expect(AutoQuotePostgreSQLIdentifiers(`INSERT INTO t (Name) VALUES('a')`)).toBe(
                `INSERT INTO t ("Name") VALUES('a')`
            );
        });
    });

    describe('ALL-CAPS words that are not keywords are still identifiers', () => {
        it('quotes the ID and URL acronym columns', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT ID, URL FROM t')).toBe('SELECT "ID", "URL" FROM t');
        });

        it('quotes an all-caps identifier in a WHERE clause', () => {
            expect(AutoQuotePostgreSQLIdentifiers("SELECT 1 FROM t WHERE ID = '5'")).toBe(
                `SELECT 1 FROM t WHERE "ID" = '5'`
            );
        });

        it('quotes a mixed acronym identifier', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT UserID FROM t')).toBe('SELECT "UserID" FROM t');
        });
    });

    describe('one word, both meanings, one statement', () => {
        it('quotes Length the column while leaving LENGTH the function bare', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT Length, LENGTH(Name) FROM t')).toBe(
                'SELECT "Length", LENGTH("Name") FROM t'
            );
        });

        it('distinguishes the TEXT type from the Text column', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT CAST(Text AS TEXT) FROM t')).toBe(
                'SELECT CAST("Text" AS TEXT) FROM t'
            );
        });
    });

    describe('keywords stay bare in their ALL-CAPS form', () => {
        it('leaves a fully upper-cased statement untouched', () => {
            const sql = 'SELECT * FROM t WHERE x IS NOT NULL ORDER BY 1 DESC LIMIT 10';
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('leaves RETURNING bare (was runtime-only before the sets were unioned)', () => {
            expect(AutoQuotePostgreSQLIdentifiers('INSERT INTO t (a) VALUES (1) RETURNING "ID"')).toBe(
                'INSERT INTO t (a) VALUES (1) RETURNING "ID"'
            );
        });

        it('leaves EXCEPT and INTERSECT bare (was runtime-only)', () => {
            const sql = 'SELECT a FROM t EXCEPT SELECT b FROM u INTERSECT SELECT c FROM v';
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('leaves SET CONSTRAINTS ALL IMMEDIATE bare (was codegen-only)', () => {
            const sql = 'SET CONSTRAINTS ALL IMMEDIATE';
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('leaves SET local lock_timeout bare without adding LOCAL to keyword denylist', () => {
            const sql = "SET local lock_timeout = '30000ms'";
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('leaves SAVEPOINT / RELEASE / DEFERRED bare (was codegen-only)', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SAVEPOINT sp1')).toBe('SAVEPOINT sp1');
            expect(AutoQuotePostgreSQLIdentifiers('RELEASE SAVEPOINT sp1')).toBe('RELEASE SAVEPOINT sp1');
            expect(AutoQuotePostgreSQLIdentifiers('SET CONSTRAINTS ALL DEFERRED')).toBe('SET CONSTRAINTS ALL DEFERRED');
        });

        // Found in production: a generated query used bare CURRENT_DATE and PostgreSQL rejected the
        // rewritten SQL with `column "CURRENT_DATE" does not exist`. These are niladic functions
        // spelled without parentheses, so the word-before-`(` rule never classifies them.
        it('leaves the niladic datetime/identity functions bare', () => {
            for (const fn of [
                'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP',
                'LOCALTIME', 'LOCALTIMESTAMP',
                'CURRENT_USER', 'SESSION_USER', 'CURRENT_CATALOG', 'CURRENT_ROLE', 'CURRENT_SCHEMA',
            ]) {
                expect(
                    AutoQuotePostgreSQLIdentifiers(`SELECT ${fn}`),
                    `${fn} must not be quoted — PostgreSQL cannot resolve it as an identifier`
                ).toBe(`SELECT ${fn}`);
            }
        });

        it('leaves CURRENT_DATE bare inside a predicate and an interval expression', () => {
            const sql = 'SELECT a FROM t WHERE "expiresOn" >= CURRENT_DATE '
                + "AND \"expiresOn\" <= CURRENT_DATE + (30 || ' days')::INTERVAL";
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('still quotes the mixed-case column spelling of those functions', () => {
            // The case-sensitive rule is what makes adding these safe: only the ALL-CAPS
            // spelling is exempt, so a real column keeps its quoting.
            expect(AutoQuotePostgreSQLIdentifiers('SELECT Current_Date FROM t')).toContain('"Current_Date"');
            expect(AutoQuotePostgreSQLIdentifiers('SELECT LocalTime FROM t')).toContain('"LocalTime"');
        });

        // The same defect class as CURRENT_DATE, found by running realistic PostgreSQL through the
        // tokenizer rather than by waiting for the next production failure. Every construct below
        // hinges on a word that is NOT followed by `(`, which is the only thing rule 3 can rescue.
        it('leaves ordered-set aggregate and window-frame vocabulary bare', () => {
            const cases = [
                'SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY amt) FROM t',
                'SELECT MODE() WITHIN GROUP (ORDER BY descr) FROM t',
                'SELECT SUM(x) OVER (ORDER BY b GROUPS BETWEEN 1 PRECEDING AND 1 FOLLOWING EXCLUDE TIES) FROM t',
                'SELECT a FROM t GROUP BY GROUPING SETS ((a),(b))',
                'SELECT a FROM t GROUP BY ROLLUP (a), CUBE (b)',
                'SELECT * FROM UNNEST(ARRAY[1,2]) WITH ORDINALITY',
            ];
            for (const sql of cases) {
                expect(AutoQuotePostgreSQLIdentifiers(sql), sql).toBe(sql);
            }
        });

        it('leaves reserved predicate and TRIM/OVERLAY vocabulary bare', () => {
            const cases = [
                "SELECT TRIM(LEADING ' ' FROM name) FROM t",
                "SELECT TRIM(TRAILING ' ' FROM name) FROM t",
                "SELECT OVERLAY(name PLACING 'x' FROM 2 FOR 3) FROM t",
                "SELECT * FROM t WHERE a SIMILAR TO 'x%'",
                "SELECT * FROM t WHERE a LIKE 'x!%' ESCAPE '!'",
                'SELECT * FROM t WHERE a BETWEEN SYMMETRIC 1 AND 5',
                'SELECT * FROM t WHERE a IS UNKNOWN',
                'SELECT * FROM t WHERE a ISNULL OR b NOTNULL',
                'SELECT * FROM a NATURAL JOIN b',
                'SELECT * FROM t FOR UPDATE NOWAIT',
                'SELECT * FROM t FOR SHARE',
            ];
            for (const sql of cases) {
                expect(AutoQuotePostgreSQLIdentifiers(sql), sql).toBe(sql);
            }
        });

        it('leaves two-word and short-form type names bare in cast position', () => {
            const cases = [
                'SELECT CAST(a AS CHARACTER VARYING) FROM t',
                'SELECT CAST(a AS DOUBLE PRECISION) FROM t',
                'SELECT a::INT8, b::FLOAT8, c::BOOL FROM t',
                'SELECT a::TIMETZ, b::BPCHAR FROM t',
                'SELECT a::TSVECTOR, b::TSQUERY FROM t',
            ];
            for (const sql of cases) {
                expect(AutoQuotePostgreSQLIdentifiers(sql), sql).toBe(sql);
            }
        });

        it('does not mangle the first word of a utility statement', () => {
            const cases = [
                'REFRESH MATERIALIZED VIEW CONCURRENTLY foo',
                'EXPLAIN ANALYZE VERBOSE SELECT a FROM t',
                'VACUUM ANALYZE t',
                'REINDEX TABLE t',
            ];
            for (const sql of cases) {
                expect(AutoQuotePostgreSQLIdentifiers(sql), sql).toBe(sql);
            }
        });

        it('still quotes the mixed-case column spelling of the newly added words', () => {
            // Same contract as the niladic functions: adding a keyword never costs a column.
            for (const col of ['Within', 'Character', 'Escape', 'Natural', 'Stored', 'Exclude', 'Binary', 'Share']) {
                expect(AutoQuotePostgreSQLIdentifiers(`SELECT ${col} FROM t`)).toContain(`"${col}"`);
            }
        });

        it('leaves INFORMATION_SCHEMA.ROUTINES columns bare while preserving alias and identifier quoting (#6947)', () => {
            // Exact query from ManageMetadataBase.seedLegacyHierarchyConfiguration
            const routinesQuery =
                'SELECT ROUTINE_SCHEMA AS "RoutineSchema", ROUTINE_NAME AS "RoutineName"\n' +
                'FROM INFORMATION_SCHEMA.ROUTINES\n' +
                "WHERE ROUTINE_TYPE = 'FUNCTION' AND LOWER(ROUTINE_NAME) LIKE '%root%id'";
            expect(AutoQuotePostgreSQLIdentifiers(routinesQuery)).toBe(routinesQuery);
            expect(AutoQuotePostgreSQLIdentifiers(AutoQuotePostgreSQLIdentifiers(routinesQuery))).toBe(routinesQuery);

            // Unquoted PascalCase aliases and user identifiers in the same query still get quoted.
            expect(
                AutoQuotePostgreSQLIdentifiers(
                    'SELECT ROUTINE_SCHEMA AS RoutineSchema, ROUTINE_NAME AS RoutineName ' +
                    "FROM INFORMATION_SCHEMA.ROUTINES WHERE ROUTINE_TYPE = 'FUNCTION' AND RoutineName = 'x'"
                )
            ).toBe(
                'SELECT ROUTINE_SCHEMA AS "RoutineSchema", ROUTINE_NAME AS "RoutineName" ' +
                "FROM INFORMATION_SCHEMA.ROUTINES WHERE ROUTINE_TYPE = 'FUNCTION' AND \"RoutineName\" = 'x'"
            );

            // Dot-qualified ALL-CAPS catalog columns stay bare while mixed-case user columns quote.
            expect(
                AutoQuotePostgreSQLIdentifiers('SELECT r.ROUTINE_SCHEMA, r.RoutineSchema FROM INFORMATION_SCHEMA.ROUTINES r')
            ).toBe(
                'SELECT r.ROUTINE_SCHEMA, r."RoutineSchema" FROM INFORMATION_SCHEMA.ROUTINES r'
            );

            // Mixed-case column names matching the INFORMATION_SCHEMA.ROUTINES words still quote.
            for (const col of ['Routine_Schema', 'Routine_Name', 'Routine_Type']) {
                expect(AutoQuotePostgreSQLIdentifiers(`SELECT ${col} FROM t`)).toBe(`SELECT "${col}" FROM t`);
            }
        });

        it('leaves INFORMATION_SCHEMA.PARAMETERS and its columns bare while preserving alias and identifier quoting', () => {
            // Exact query from ManageMetadataBase.pruneSupportsProtectedFieldNames
            const parametersQuery =
                'SELECT PARAMETER_NAME FROM INFORMATION_SCHEMA.PARAMETERS ' +
                "WHERE SPECIFIC_SCHEMA = '__mj' " +
                "AND SPECIFIC_NAME LIKE 'spDeleteUnneededEntityFields%' AND PARAMETER_MODE = 'IN'";
            expect(AutoQuotePostgreSQLIdentifiers(parametersQuery)).toBe(parametersQuery);
            expect(AutoQuotePostgreSQLIdentifiers(AutoQuotePostgreSQLIdentifiers(parametersQuery))).toBe(parametersQuery);

            // Unquoted PascalCase aliases and user identifiers in the same query still get quoted.
            expect(
                AutoQuotePostgreSQLIdentifiers(
                    'SELECT PARAMETER_NAME AS ParameterName FROM INFORMATION_SCHEMA.PARAMETERS ' +
                    "WHERE SPECIFIC_SCHEMA = '__mj' AND SPECIFIC_NAME LIKE 'sp%' AND PARAMETER_MODE = 'IN' AND ParameterName = 'x'"
                )
            ).toBe(
                'SELECT PARAMETER_NAME AS "ParameterName" FROM INFORMATION_SCHEMA.PARAMETERS ' +
                "WHERE SPECIFIC_SCHEMA = '__mj' AND SPECIFIC_NAME LIKE 'sp%' AND PARAMETER_MODE = 'IN' AND \"ParameterName\" = 'x'"
            );

            // Dot-qualified ALL-CAPS catalog columns stay bare while mixed-case user columns quote.
            expect(
                AutoQuotePostgreSQLIdentifiers('SELECT p.PARAMETER_NAME, p.Parameters FROM INFORMATION_SCHEMA.PARAMETERS p')
            ).toBe(
                'SELECT p.PARAMETER_NAME, p."Parameters" FROM INFORMATION_SCHEMA.PARAMETERS p'
            );

            // Mixed-case column names matching the INFORMATION_SCHEMA.PARAMETERS words still quote.
            for (const col of ['Parameters', 'Parameter_Name', 'Parameter_Mode', 'Specific_Schema', 'Specific_Name']) {
                expect(AutoQuotePostgreSQLIdentifiers(`SELECT ${col} FROM t`)).toBe(`SELECT "${col}" FROM t`);
            }
        });

        it('leaves the deliberately-excluded ambiguous words quoted', () => {
            // These are NON-reserved in PostgreSQL, so they are legal bare column names and a
            // customer schema may well have one. They stay quotable on purpose — see the comment
            // block at the end of PostgreSQLQuotingKeywords. `USER` is excluded for the same reason
            // and is the sharpest case: unquoted it silently resolves to the session user rather
            // than failing loudly.
            for (const word of ['USER', 'LEVEL', 'MODE', 'OPTION', 'START', 'CACHE', 'POLICY', 'SKIP']) {
                expect(
                    AutoQuotePostgreSQLIdentifiers(`SELECT ${word} FROM t`),
                    `${word} must stay quoted — it is a legal bare column name in PostgreSQL`
                ).toContain(`"${word}"`);
            }
        });

        it('leaves SKIP LOCKED bare in row-locking clauses while keeping standalone SKIP and Locked columns quoted', () => {
            // Exact PostgreSQL claim query from CommunicationSendService.claimDueDeferredLogs
            const claimDueDeferredLogsSql =
                `WITH "Due" AS (\n` +
                `  SELECT "ID"\n` +
                `  FROM "__mj"."CommunicationLog"\n` +
                `  WHERE "Status" = 'Pending' AND "ScheduledAt" IS NOT NULL AND "ScheduledAt" <= $2::timestamptz AND "Direction" = 'Sending'\n` +
                `  ORDER BY "ScheduledAt" ASC\n` +
                `  LIMIT $1\n` +
                `  FOR UPDATE SKIP LOCKED\n` +
                `)\n` +
                `UPDATE "__mj"."CommunicationLog" AS target\n` +
                `SET "Status" = 'In-Progress', "__mj_UpdatedAt" = $2::timestamptz\n` +
                `FROM "Due"\n` +
                `WHERE target."ID" = "Due"."ID" AND target."Status" = 'Pending'\n` +
                `RETURNING target."ID"`;
            expect(AutoQuotePostgreSQLIdentifiers(claimDueDeferredLogsSql)).toBe(claimDueDeferredLogsSql);
            expect(AutoQuotePostgreSQLIdentifiers(AutoQuotePostgreSQLIdentifiers(claimDueDeferredLogsSql))).toBe(claimDueDeferredLogsSql);

            // Exact PostgreSQL claim query from sql-fixture-claim.ts BuildClaimSql
            const buildClaimSql =
                `WITH next_claim AS (\n` +
                `    SELECT "EntityName", "PrimaryKeyID"\n` +
                `    FROM "__mj"."FixtureClaim"\n` +
                `    WHERE "EntityName" = $1\n` +
                `      AND "CanonicalReadOnly" = FALSE\n` +
                `      AND (\n` +
                `          "Status" IN ('available', 'released')\n` +
                `          OR ("Status" = 'claimed' AND "LeaseExpiresAt" IS NOT NULL AND "LeaseExpiresAt" <= $2)\n` +
                `      )\n` +
                `    ORDER BY "PrimaryKeyID" ASC\n` +
                `    FOR UPDATE SKIP LOCKED\n` +
                `    LIMIT 1\n` +
                `)\n` +
                `UPDATE "__mj"."FixtureClaim" AS t\n` +
                `SET "Status" = 'claimed',\n` +
                `    "ClaimedBy" = $3,\n` +
                `    "ClaimToken" = $4,\n` +
                `    "ClaimedAt" = $2,\n` +
                `    "LeaseExpiresAt" = $5\n` +
                `FROM next_claim\n` +
                `WHERE t."EntityName" = next_claim."EntityName"\n` +
                `  AND t."PrimaryKeyID" = next_claim."PrimaryKeyID"\n` +
                `RETURNING t."EntityName", t."PrimaryKeyID";`;
            expect(AutoQuotePostgreSQLIdentifiers(buildClaimSql)).toBe(buildClaimSql);
            expect(AutoQuotePostgreSQLIdentifiers(AutoQuotePostgreSQLIdentifiers(buildClaimSql))).toBe(buildClaimSql);

            // All PostgreSQL row-lock clause forms and multi-line SKIP\nLOCKED
            for (const clause of [
                'FOR UPDATE SKIP LOCKED',
                'FOR SHARE SKIP LOCKED',
                'FOR NO KEY UPDATE SKIP LOCKED',
                'FOR KEY SHARE SKIP LOCKED',
                'FOR UPDATE SKIP\nLOCKED',
            ]) {
                const sql = `SELECT "ID" FROM "__mj"."T" ${clause}`;
                expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
                expect(AutoQuotePostgreSQLIdentifiers(AutoQuotePostgreSQLIdentifiers(sql))).toBe(sql);
            }

            // Standalone, mixed-case, dot-qualified, and comment-separated SKIP remain quoted
            expect(AutoQuotePostgreSQLIdentifiers('SELECT SKIP FROM t')).toBe('SELECT "SKIP" FROM t');
            expect(AutoQuotePostgreSQLIdentifiers('SELECT e.SKIP FROM t e')).toBe('SELECT e."SKIP" FROM t e');
            expect(AutoQuotePostgreSQLIdentifiers('SELECT Skip FROM t')).toBe('SELECT "Skip" FROM t');
            expect(AutoQuotePostgreSQLIdentifiers('SELECT t.SKIP LOCKED FROM t')).toBe('SELECT t."SKIP" LOCKED FROM t');
            expect(AutoQuotePostgreSQLIdentifiers('SELECT t.Skip Locked FROM t')).toBe('SELECT t."Skip" "Locked" FROM t');
            expect(AutoQuotePostgreSQLIdentifiers('SELECT * FROM t FOR UPDATE SKIP /* c */ LOCKED')).toContain('"SKIP"');

            // Rule 2b follower safety: mixed-case `Locked` column stays quoted unless paired with SKIP
            expect(AutoQuotePostgreSQLIdentifiers('SELECT Locked FROM t')).toBe('SELECT "Locked" FROM t');
            expect(AutoQuotePostgreSQLIdentifiers('SELECT a, Locked FROM t')).toBe('SELECT a, "Locked" FROM t');
            expect(AutoQuotePostgreSQLIdentifiers('SELECT e.Locked FROM t e')).toBe('SELECT e."Locked" FROM t e');
            expect(AutoQuotePostgreSQLIdentifiers('SELECT "SKIP" Locked FROM t')).toBe('SELECT "SKIP" "Locked" FROM t');
            expect(AutoQuotePostgreSQLIdentifiers('-- SKIP\nLocked = 1')).toBe('-- SKIP\n"Locked" = 1');
        });
    });

    describe('TYPE and DATA — DDL keyword vs column name', () => {
        it('leaves TYPE bare in ALTER COLUMN ... TYPE', () => {
            const sql = 'ALTER TABLE __mj."Foo" ALTER COLUMN "Bar" TYPE boolean';
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('leaves SET DATA TYPE bare', () => {
            const sql = 'ALTER TABLE __mj."Foo" ALTER COLUMN "Bar" SET DATA TYPE integer';
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('quotes the Type and Data columns', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT Type, Data FROM t')).toBe('SELECT "Type", "Data" FROM t');
        });

        it('quotes a Type column reached through an alias', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT rc.Type FROM __mj.vwRecordChanges rc')).toBe(
                'SELECT rc."Type" FROM __mj."vwRecordChanges" rc'
            );
        });
    });

    describe('casts', () => {
        it('leaves CAST(x AS TEXT) untouched', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT CAST(x AS TEXT) FROM t')).toBe('SELECT CAST(x AS TEXT) FROM t');
        });

        it('leaves lowercase :: casts untouched', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT x::text, y::jsonb FROM t')).toBe(
                'SELECT x::text, y::jsonb FROM t'
            );
        });

        it('leaves ALL-CAPS :: casts untouched', () => {
            expect(AutoQuotePostgreSQLIdentifiers("SELECT '5'::INTEGER, x::TEXT FROM t")).toBe(
                "SELECT '5'::INTEGER, x::TEXT FROM t"
            );
        });

        it('quotes a mixed-case cast type — the documented tradeoff, since Text is a real column', () => {
            // `Text`/`Date`/`Name` are MJ columns, so the mixed-case spelling must quote. Write casts
            // as `::text` or `::TEXT`. Verified in-repo: no mixed-case casts exist on either PG path.
            expect(AutoQuotePostgreSQLIdentifiers('SELECT x::Text FROM t')).toBe('SELECT x::"Text" FROM t');
        });
    });

    describe('words that are left alone', () => {
        it('leaves an all-lowercase statement untouched', () => {
            const sql = 'select col from tbl where other_col = 1';
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('leaves a camelCase alias untouched when not preceded by a dot', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT count(*) AS myAlias FROM t')).toBe(
                'SELECT count(*) AS myAlias FROM t'
            );
        });

        it('QUOTES the mixed-case framework columns, and leaves the lowercase internals bare', () => {
            // This assertion used to run the other way, pinning the `__mj_` carve-out that made
            // the five mixed-case framework columns fold to lowercase and fail — the exact defect
            // this module exists to fix, left standing under a heading about words left alone.
            expect(AutoQuotePostgreSQLIdentifiers('SELECT 1 FROM t WHERE __mj_CreatedAt > now()'))
                .toBe('SELECT 1 FROM t WHERE "__mj_CreatedAt" > now()');
            // Unqualified, which is the shape the Query entity's CacheValidationSQL documents.
            expect(AutoQuotePostgreSQLIdentifiers('SELECT MAX(__mj_UpdatedAt) AS MaxUpdatedAt FROM t'))
                .toBe('SELECT MAX("__mj_UpdatedAt") AS "MaxUpdatedAt" FROM t');
            // Dot-qualified, which the carve-out also escaped because it ran before the dot rule.
            expect(AutoQuotePostgreSQLIdentifiers('SELECT t.__mj_UpdatedAt FROM __mj.Entity t'))
                .toBe('SELECT t."__mj_UpdatedAt" FROM __mj."Entity" t');
            // All-lowercase internals are untouched by the ordinary lowercase rule, as before.
            const lower = 'SELECT 1 FROM t WHERE __mj_deleted_at IS NULL';
            expect(AutoQuotePostgreSQLIdentifiers(lower)).toBe(lower);
        });

        it('leaves the __mj schema name untouched while quoting the object', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT * FROM __mj.vwAIAgentRuns')).toBe(
                'SELECT * FROM __mj."vwAIAgentRuns"'
            );
        });
    });

    describe('dot-qualified references', () => {
        it('quotes a lowercase-first view name after a dot (MJ vwXxx convention)', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT * FROM __mj.vwAIAgentRuns ar')).toBe(
                'SELECT * FROM __mj."vwAIAgentRuns" ar'
            );
        });

        it('quotes a camelCase column reached through an alias', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT ar.someColumn FROM t ar')).toBe(
                'SELECT ar."someColumn" FROM t ar'
            );
        });
    });

    describe('function calls', () => {
        it('leaves a mixed-case function name bare while quoting its arguments', () => {
            expect(AutoQuotePostgreSQLIdentifiers("SELECT Coalesce(Name, 'x') FROM t")).toBe(
                `SELECT Coalesce("Name", 'x') FROM t`
            );
        });

        it('leaves IsNull bare while quoting the colliding column argument', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT IsNull(Length, 0) FROM t')).toBe(
                'SELECT IsNull("Length", 0) FROM t'
            );
        });

        it('leaves an ALL-CAPS function missing from the keyword set bare', () => {
            expect(AutoQuotePostgreSQLIdentifiers("SELECT JSONB_BUILD_OBJECT('a', Name) FROM t")).toBe(
                `SELECT JSONB_BUILD_OBJECT('a', "Name") FROM t`
            );
        });

        it('quotes a dot-qualified stored procedure — the dot guard beats the paren rule', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT * FROM __mj.spCreateMJWorkspace($1)')).toBe(
                'SELECT * FROM __mj."spCreateMJWorkspace"($1)'
            );
        });

        it('leaves a bare table immediately followed by a paren unquoted — the documented caveat', () => {
            expect(AutoQuotePostgreSQLIdentifiers('INSERT INTO Target(Name) VALUES (1)')).toBe(
                'INSERT INTO Target("Name") VALUES (1)'
            );
        });

        it('quotes the same table when a space separates it from the paren', () => {
            expect(AutoQuotePostgreSQLIdentifiers('INSERT INTO Target (Name) VALUES (1)')).toBe(
                'INSERT INTO "Target" ("Name") VALUES (1)'
            );
        });
    });

    describe('structural keyword compatibility tier', () => {
        // Covers SQL fragments authored outside this repo — stored UserView.OrderBy values and
        // GraphQL ExtraFilter strings — which predate case-sensitive keyword matching.
        it('leaves a mixed-case sort direction bare while quoting the column', () => {
            expect(AutoQuotePostgreSQLIdentifiers('ORDER BY Name Desc')).toBe('ORDER BY "Name" Desc');
        });

        it('leaves mixed-case boolean operators bare', () => {
            expect(AutoQuotePostgreSQLIdentifiers('WHERE Length = 1 And Rank = 2 Or Name Is Null')).toBe(
                'WHERE "Length" = 1 And "Rank" = 2 Or "Name" Is Null'
            );
        });

        it('leaves Nulls Last bare', () => {
            expect(AutoQuotePostgreSQLIdentifiers('ORDER BY Name Desc Nulls Last')).toBe(
                'ORDER BY "Name" Desc Nulls Last'
            );
        });

        it('leaves mixed-case membership and range operators bare', () => {
            expect(AutoQuotePostgreSQLIdentifiers("WHERE Name In ('a') And Rank Between 1 And 2")).toBe(
                `WHERE "Name" In ('a') And "Rank" Between 1 And 2`
            );
        });

        it('contains no word that is also a known colliding column name', () => {
            const identifiers = [...COLLIDING_COLUMNS, 'Type', 'Data', 'ID', 'URL'];
            const overlap = identifiers.filter((c) => PostgreSQLStructuralKeywords.has(c.toUpperCase()));
            expect(overlap).toEqual([]);
        });
    });

    describe('constructs the tokenizer skips', () => {
        it('leaves string literals untouched, including escaped quotes', () => {
            const sql = `SELECT 1 FROM t WHERE x = 'It''s a TestRun with Name inside'`;
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('leaves identifier-looking text inside a literal untouched', () => {
            const sql = `INSERT INTO t (a) VALUES ('vwAIAgentRuns')`;
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(`INSERT INTO t (a) VALUES ('vwAIAgentRuns')`);
        });

        it('leaves dollar-quoted blocks untouched', () => {
            const sql = 'DO $$ BEGIN PERFORM TestRun; END $$';
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('leaves tagged dollar-quoted blocks untouched', () => {
            const sql = '$body$ SELECT Name FROM t $body$';
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });

        it('preserves positional parameters while quoting surrounding identifiers', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT 1 FROM t WHERE id = $1 AND Name = $2')).toBe(
                'SELECT 1 FROM t WHERE id = $1 AND "Name" = $2'
            );
        });

        it('leaves already-quoted identifiers, brackets and @params untouched', () => {
            const sql = 'SELECT "TestRun", [Length] FROM x WHERE id = @userId';
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });
    });

    describe('idempotency', () => {
        const kitchenSink = [
            'SELECT ID, URL, Name, Length, LENGTH(Name), Coalesce(Text, \'x\'), rc.Type',
            'FROM __mj.vwRecordChanges rc',
            'JOIN __mj.spCreateMJWorkspace($1) w ON w."ID" = rc."ID"',
            `WHERE Values = 'v' And Rank Is Not Null`,
            'ORDER BY Name Desc',
        ].join(' ');

        it('produces the same output when applied twice', () => {
            const once = AutoQuotePostgreSQLIdentifiers(kitchenSink);
            expect(AutoQuotePostgreSQLIdentifiers(once)).toBe(once);
        });

        it('is a no-op on already fully-quoted SQL', () => {
            const sql = 'SELECT "Name", "Values" FROM __mj."Credential" WHERE "ID" = $1';
            expect(AutoQuotePostgreSQLIdentifiers(sql)).toBe(sql);
        });
    });

    describe('edge cases', () => {
        it('handles an empty string', () => {
            expect(AutoQuotePostgreSQLIdentifiers('')).toBe('');
        });

        it('handles whitespace-only input', () => {
            expect(AutoQuotePostgreSQLIdentifiers('   \n\t ')).toBe('   \n\t ');
        });

        it('handles SQL with no identifiers at all', () => {
            expect(AutoQuotePostgreSQLIdentifiers('SELECT 1 WHERE 1 = 1')).toBe('SELECT 1 WHERE 1 = 1');
        });

        it('leaves ORDINALITY bare, so the dialect workaround that avoids it is no longer required', () => {
            // ORDINALITY is now in the keyword set. PostgreSQLDialect.ForeignKeyGraphSQL still
            // deliberately avoids WITH ORDINALITY (asserted in crossDialect.test.ts) because this
            // tokenizer used to quote it to `WITH "ORDINALITY"`. That workaround can now be retired.
            expect(AutoQuotePostgreSQLIdentifiers('SELECT * FROM unnest(a) WITH ORDINALITY')).toBe(
                'SELECT * FROM unnest(a) WITH ORDINALITY'
            );
        });
    });

    describe('keyword set contents', () => {
        it('carries the formerly uppercase-only TYPE and DATA entries', () => {
            expect(PostgreSQLQuotingKeywords.has('TYPE')).toBe(true);
            expect(PostgreSQLQuotingKeywords.has('DATA')).toBe(true);
        });

        it('carries entries that were previously in only one of the two copies', () => {
            expect(PostgreSQLQuotingKeywords.has('RETURNING')).toBe(true);
            expect(PostgreSQLQuotingKeywords.has('CONSTRAINTS')).toBe(true);
        });

        it('is the union of both former sets, not a truncation of either', () => {
            expect(PostgreSQLQuotingKeywords.size).toBeGreaterThanOrEqual(300);
        });

        it('stores every keyword in ALL-CAPS, since matching is case-sensitive', () => {
            const nonUpper = [...PostgreSQLQuotingKeywords].filter((k) => k !== k.toUpperCase());
            expect(nonUpper).toEqual([]);
        });
    });
});

describe('AutoQuoteLeavesWordBare', () => {
    const bare = (sql: string, word: string): boolean => {
        const start = sql.indexOf(word);
        return AutoQuoteLeavesWordBare(sql, start, start + word.length);
    };

    it('agrees with AutoQuotePostgreSQLIdentifiers on which words it quotes', () => {
        expect(bare('Salary > 1', 'Salary')).toBe(false);
        expect(bare('SALRY > 1', 'SALRY')).toBe(false);
        expect(bare('e.sAlary > 1', 'sAlary')).toBe(false);
        expect(bare('salary > 1', 'salary')).toBe(true);
        expect(bare('sAlary > 1', 'sAlary')).toBe(true);
        expect(bare('x IS NULL', 'NULL')).toBe(true);
        expect(bare('Coalesce(x, 1)', 'Coalesce')).toBe(true);
    });
});
