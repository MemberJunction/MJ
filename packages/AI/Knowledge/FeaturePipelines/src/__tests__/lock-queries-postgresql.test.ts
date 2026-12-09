/**
 * PR 5 code review F-027 (D5-65): every lock Query PR 5 adds runs on PostgreSQL too. Each one's metadata carries a
 * `MJ: Query SQLs` row for the `postgresql` dialect whose file exists, takes its row locks with `FOR UPDATE NOWAIT`, and
 * holds none of SQL Server's table hints — so on PostgreSQL a write never retries a dialect error for 30 s as if it
 * were a lock conflict. The variants' locking was run on PostgreSQL itself (§11); this pins the wiring.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

/** The repository's `metadata/queries` folder, from this package's `src/__tests__`. */
const QUERIES = join(__dirname, '..', '..', '..', '..', '..', '..', 'metadata', 'queries');

/** The parts of a query metadata record this test reads. */
interface QueryRecord {
    fields: { Name: string; SQL: string };
    relatedEntities?: { 'MJ: Query SQLs'?: Array<{ fields: { SQLDialectID: string; SQL: string } }> };
}

/** PR 5's lock Queries, by metadata file. */
const PR5_LOCK_QUERIES: ReadonlyArray<{ File: string; Name: string }> = [
    { File: '.predictive-studio-feature-value-locks.json', Name: 'Predictive Studio: Lock Open Pipeline Feature Values' },
    { File: '.predictive-studio-feature-value-locks.json', Name: 'Predictive Studio: Lock Open Human Feature Values' },
    { File: '.predictive-studio-rederivation-lease-lock.json', Name: 'Predictive Studio: Lock Rederivation Lease' },
    { File: '.predictive-studio-agent-session-lock.json', Name: 'Predictive Studio: Lock Agent Session' },
];

const POSTGRESQL_DIALECT = '@lookup:MJ: SQL Dialects.PlatformKey=postgresql';

function queryOf(file: string, name: string): QueryRecord {
    const records = JSON.parse(readFileSync(join(QUERIES, file), 'utf8')) as QueryRecord[];
    const found = records.find((r) => r.fields.Name === name);
    if (!found) throw new Error(`${name} is not in ${file}`);
    return found;
}

function postgresqlSQLOf(query: QueryRecord): string | null {
    const row = query.relatedEntities?.['MJ: Query SQLs']?.find((s) => s.fields.SQLDialectID === POSTGRESQL_DIALECT);
    if (!row) return null;
    const path = join(QUERIES, row.fields.SQL.replace(/^@file:/, ''));
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

/** The SQL without its `--` comment lines. */
function statementOf(sql: string): string {
    return sql.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n');
}

describe('F-027: PR 5 lock Queries have a PostgreSQL variant', () => {
    it.each(PR5_LOCK_QUERIES)('$Name carries a postgresql MJ: Query SQLs row whose file exists', ({ File, Name }) => {
        expect(postgresqlSQLOf(queryOf(File, Name))).not.toBeNull();
    });

    it.each(PR5_LOCK_QUERIES.filter((q) => q.Name !== 'Predictive Studio: Lock Agent Session'))(
        '$Name locks with FOR UPDATE NOWAIT and holds no SQL Server hint',
        ({ File, Name }) => {
            const statement = statementOf(postgresqlSQLOf(queryOf(File, Name)) ?? '');
            expect(statement).toMatch(/FOR UPDATE (OF \w+ )?NOWAIT/);
            expect(statement).not.toMatch(/WITH \(|UPDLOCK|HOLDLOCK|SYSUTCDATETIME|\[__mj\]/);
        });

    it('Predictive Studio: Lock Agent Session queries vwAIAgentRuns (RLS-safe) with a transaction-scoped advisory lock and holds no SQL Server hint', () => {
        const statement = statementOf(postgresqlSQLOf(queryOf('.predictive-studio-agent-session-lock.json', 'Predictive Studio: Lock Agent Session')) ?? '');
        expect(statement).toContain('vwAIAgentRuns');
        expect(statement).toContain('pg_try_advisory_xact_lock(');
        expect(statement).toMatch(/ELSE CAST\(concat\('lock_not_available: [^']+'\) AS integer\)/);
        expect(statement).not.toMatch(/WITH \(|UPDLOCK|HOLDLOCK|SYSUTCDATETIME|\[__mj\]/);
    });

    it.each(PR5_LOCK_QUERIES)(
        '$Name covers concurrent lock contention with an advisory lock that raises at run time, never at plan time', ({ File, Name }) => {
            const statement = statementOf(postgresqlSQLOf(queryOf(File, Name)) ?? '');
            expect(statement).toContain('pg_try_advisory_xact_lock(');
            // a bare literal cast would raise when the statement is planned, before the lock is tried
            expect(statement).toMatch(/ELSE CAST\(concat\('lock_not_available: [^']+'\) AS integer\)/);
        });
});
