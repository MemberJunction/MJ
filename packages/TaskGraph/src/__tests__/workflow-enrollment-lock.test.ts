/**
 * H2 / H5 / H11 — the enrollment lock: on a transactional SQL provider the work runs inside an entity
 * transaction that first takes a transaction-scoped application lock (`sp_getapplock` on SQL Server,
 * `pg_advisory_xact_lock` on PostgreSQL); a failure rolls every write back. Elsewhere an in-process
 * keyed mutex serializes the work.
 */
import { describe, expect, it } from 'vitest';
import { DatabaseProviderBase, type EntityTransactionScope, type ExecuteSQLOptions } from '@memberjunction/core';
import { AutoQuotePostgreSQLIdentifiers } from '@memberjunction/sql-dialect';
import {
    ENROLLMENT_LOCK_TIMEOUT_MS,
    EnrollmentLockTimeoutError,
    EnrollmentRowLockResource,
    EnrollmentSubjectLockResource,
    ParseAppLockResult,
    RunUnderEnrollmentLock,
} from '../workflow-enrollment-lock';
import { AGENT_ID, CONTACT_ENTITY_ID, EnrollmentWorld, TEST_USER } from './workflow-enrollment-world';

interface SqlDouble {
    Provider: DatabaseProviderBase;
    Statements: Array<{ SQL: string; Params: unknown[] }>;
    Settled: Array<'Commit' | 'Rollback'>;
}

/**
 * A real `DatabaseProviderBase` instance (so `instanceof` holds, no cast) whose SQL and transaction
 * primitives are recorded. Built from the prototype because the base class is abstract.
 */
function sqlDouble(platform: 'sqlserver' | 'postgresql', lockResult: number | string | boolean | null | undefined = 0): SqlDouble {
    const statements: SqlDouble['Statements'] = [];
    const settled: SqlDouble['Settled'] = [];
    const provider: DatabaseProviderBase = Object.create(DatabaseProviderBase.prototype);
    Object.defineProperty(provider, 'PlatformKey', { value: platform });
    const scope: EntityTransactionScope = {
        IsNested: false,
        Commit: async () => { settled.push('Commit'); },
        Rollback: async () => { settled.push('Rollback'); },
    };
    Object.assign(provider, {
        BuildParameterPlaceholder: (i: number) => (platform === 'postgresql' ? `$${i + 1}` : `@p${i}`),
        BeginEntityTransaction: async () => scope,
        ExecuteSQL: async (sql: string, params: unknown[], _options?: ExecuteSQLOptions) => {
            statements.push({ SQL: sql, Params: params });
            return sql.includes('sp_getapplock') ? [{ LockResult: lockResult }] : [];
        },
    });
    return { Provider: provider, Statements: statements, Settled: settled };
}

describe('RunUnderEnrollmentLock — transactional SQL providers', () => {
    it('SQL Server: takes a transaction-owned sp_getapplock, runs the work transactionally, commits', async () => {
        const db = sqlDouble('sqlserver');
        const resource = EnrollmentSubjectLockResource(AGENT_ID, CONTACT_ENTITY_ID, 'contact-1', 'default');
        const seen = await RunUnderEnrollmentLock(db.Provider, TEST_USER, resource, async (lock) => lock.Transactional);
        expect(seen).toBe(true);
        expect(db.Statements).toHaveLength(1);
        expect(db.Statements[0].SQL).toContain("sp_getapplock @Resource = @p0, @LockMode = 'Exclusive', @LockOwner = 'Transaction'");
        expect(db.Statements[0].Params).toEqual([resource]);
        expect(db.Settled).toEqual(['Commit']);
    });

    it('PostgreSQL: bounds the wait for this transaction and takes pg_advisory_xact_lock', async () => {
        const db = sqlDouble('postgresql');
        const resource = EnrollmentRowLockResource('A0000000-0000-4000-8000-0000000000EE');
        await RunUnderEnrollmentLock(db.Provider, TEST_USER, resource, async () => undefined);
        expect(db.Statements).toEqual([
            { SQL: "SELECT set_config('lock_timeout', $1, true)", Params: [`${ENROLLMENT_LOCK_TIMEOUT_MS}ms`] },
            { SQL: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', Params: [resource] },
        ]);
    });

    it('PostgreSQL: the provider sends the lock statements unchanged', async () => {
        const db = sqlDouble('postgresql');
        await RunUnderEnrollmentLock(db.Provider, TEST_USER, 'r', async () => undefined);
        for (const { SQL } of db.Statements) {
            expect(AutoQuotePostgreSQLIdentifiers(SQL)).toBe(SQL);
        }
    });

    it('rolls the whole unit back when the work throws (no consumed key, no orphan graph)', async () => {
        const db = sqlDouble('sqlserver');
        await expect(RunUnderEnrollmentLock(db.Provider, TEST_USER, 'r', async () => { throw new Error('link failed'); })).rejects.toThrow('link failed');
        expect(db.Settled).toEqual(['Rollback']);
    });

    it('a lock that cannot be granted in time is a retryable EnrollmentLockTimeoutError and the work never runs', async () => {
        const db = sqlDouble('sqlserver', -1);
        let ran = false;
        await expect(RunUnderEnrollmentLock(db.Provider, TEST_USER, 'r', async () => { ran = true; })).rejects.toBeInstanceOf(EnrollmentLockTimeoutError);
        expect(ran).toBe(false);
        expect(db.Settled).toEqual(['Rollback']);
    });

    it('N7 — a NULL sp_getapplock result is a lock failure: EnrollmentLockTimeoutError, work never runs', async () => {
        const db = sqlDouble('sqlserver', null);
        let ran = false;
        await expect(RunUnderEnrollmentLock(db.Provider, TEST_USER, 'r', async () => { ran = true; })).rejects.toBeInstanceOf(EnrollmentLockTimeoutError);
        expect(ran).toBe(false);
        expect(db.Settled).toEqual(['Rollback']);
    });

    it('N7 — undefined, boolean, empty and non-integer lock results never count as granted', async () => {
        for (const bad of [false, true, '', '   ', 'abc', 0.5]) {
            const db = sqlDouble('sqlserver', bad);
            let ran = false;
            await expect(RunUnderEnrollmentLock(db.Provider, TEST_USER, 'r', async () => { ran = true; })).rejects.toBeInstanceOf(EnrollmentLockTimeoutError);
            expect(ran).toBe(false);
        }
        expect(ParseAppLockResult(0)).toBe(0);
        expect(ParseAppLockResult(1)).toBe(1);
        expect(ParseAppLockResult('1')).toBe(1);
        expect(ParseAppLockResult(-3)).toBe(-3);
        expect(ParseAppLockResult(null)).toBeNull();
        expect(ParseAppLockResult(undefined)).toBeNull();
    });

    it('resource names are stable, case-insensitive in their UUID parts, bounded, and distinct per subject', () => {
        const a = EnrollmentSubjectLockResource(AGENT_ID, CONTACT_ENTITY_ID, 'contact-1', 'default');
        expect(EnrollmentSubjectLockResource(AGENT_ID.toLowerCase(), CONTACT_ENTITY_ID.toLowerCase(), 'contact-1', 'default')).toBe(a);
        expect(EnrollmentSubjectLockResource(AGENT_ID, CONTACT_ENTITY_ID, 'contact-2', 'default')).not.toBe(a);
        expect(EnrollmentSubjectLockResource(AGENT_ID, CONTACT_ENTITY_ID, 'contact-1', 'q1')).not.toBe(a);
        expect(a.length).toBeLessThanOrEqual(255);
    });
});

describe('RunUnderEnrollmentLock — in-process mutex for non-transactional providers', () => {
    it('serializes holders of the same resource and lets different resources run concurrently', async () => {
        const world = new EnrollmentWorld();
        const order: string[] = [];
        const hold = (label: string, resource: string) =>
            RunUnderEnrollmentLock(world.Provider, TEST_USER, resource, async (lock) => {
                expect(lock.Transactional).toBe(false);
                order.push(`${label}:in`);
                await world.Yield();
                await world.Yield();
                order.push(`${label}:out`);
            });
        await Promise.all([hold('a', 'same'), hold('b', 'same'), hold('c', 'other')]);
        expect(order.indexOf('a:out')).toBeLessThan(order.indexOf('b:in'));
        expect(order.indexOf('c:in')).toBeLessThan(order.indexOf('a:out'));
    });

    it('releases the resource when the work throws', async () => {
        const world = new EnrollmentWorld();
        await expect(RunUnderEnrollmentLock(world.Provider, TEST_USER, 'x', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
        await expect(RunUnderEnrollmentLock(world.Provider, TEST_USER, 'x', async () => 'ok')).resolves.toBe('ok');
    });
});
