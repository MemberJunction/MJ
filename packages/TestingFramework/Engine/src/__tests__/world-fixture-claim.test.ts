import { describe, it, expect, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { SuiteFixtureContext, WorldClaimRecord } from '@memberjunction/testing-engine-base';
import {
    BuildClaimSql,
    BuildClaimTableDdl,
    CreateWorldClaimClient,
    DEFAULT_WORLD_CLAIM_TABLE_NAME,
    FileLeaseFixtureClaimStore,
    InMemoryFixtureClaimStore,
    SqlFixtureClaimStore,
    WorldClaimTokenError,
    WorldPoolExhaustedError,
    WorldReadOnlyFixtureError,
    type SqlClaimParameterValue,
    type SqlClaimQueryExecutor,
    type SqlClaimRow,
} from '../world-manifest';

const execFileAsync = promisify(execFile);
const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const FIXTURE_CLAIM_DIST_URL = pathToFileURL(resolve(CURRENT_DIR, '../../dist/world-manifest/fixture-claim.js')).href;

function makeRecord(
    entityName: string,
    primaryKeyId: string,
    fields: WorldClaimRecord['Fields'],
    overrides?: Partial<WorldClaimRecord>
): WorldClaimRecord {
    return {
        EntityName: entityName,
        PrimaryKeyID: primaryKeyId,
        Fields: fields,
        Status: 'available',
        CanonicalReadOnly: false,
        ...overrides,
    };
}

interface RecordedQueryCall {
    Sql: string;
    Parameters: ReadonlyArray<SqlClaimParameterValue>;
}

function createFakeSqlExecutor(
    handler: (sql: string, params: ReadonlyArray<SqlClaimParameterValue>) => ReadonlyArray<SqlClaimRow | { PoolSize: number } | { PrimaryKeyID: string }>,
    withTransactionSupport: boolean = false
): { Executor: SqlClaimQueryExecutor; Calls: RecordedQueryCall[]; Transactions: number } {
    const calls: RecordedQueryCall[] = [];
    let transactions = 0;

    const baseExecutor: SqlClaimQueryExecutor = {
        async Query<TRow = SqlClaimRow>(
            sql: string,
            parameters: ReadonlyArray<SqlClaimParameterValue>
        ): Promise<ReadonlyArray<TRow>> {
            calls.push({ Sql: sql, Parameters: parameters });
            return handler(sql, parameters) as ReadonlyArray<TRow>;
        },
    };

    if (withTransactionSupport) {
        baseExecutor.WithTransaction = async <T>(
            operation: (transactionExecutor: SqlClaimQueryExecutor) => Promise<T>
        ): Promise<T> => {
            transactions++;
            return operation(baseExecutor);
        };
    }

    return {
        Executor: baseExecutor,
        Calls: calls,
        get Transactions(): number {
            return transactions;
        },
    };
}

describe('World fixture claiming', () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop();
            if (dir) {
                await rm(dir, { recursive: true, force: true });
            }
        }
    });

    describe('InMemoryFixtureClaimStore', () => {
        it('hands out 10 unique PKs across 20 concurrent Promise.all callers and throws WorldPoolExhaustedError for the rest', async () => {
            const store = new InMemoryFixtureClaimStore();
            for (let i = 1; i <= 10; i++) {
                await store.RegisterPoolRecord(
                    makeRecord('CRM: Accounts', `acct-${i}`, { Status: 'Active', HasOpenOrders: false })
                );
            }

            const settled = await Promise.allSettled(
                Array.from({ length: 20 }, (_, idx) =>
                    store.Claim('CRM: Accounts', { Status: 'Active', HasOpenOrders: false }, { OwnerId: `worker-${idx}` })
                )
            );

            const fulfilled = settled.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof store.Claim>>> => r.status === 'fulfilled');
            const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

            expect(fulfilled).toHaveLength(10);
            expect(rejected).toHaveLength(10);

            const claimedIds = fulfilled.map((r) => r.value.Record.PrimaryKeyID);
            expect(new Set(claimedIds).size).toBe(10);

            for (const failure of rejected) {
                expect(failure.reason).toBeInstanceOf(WorldPoolExhaustedError);
                const err = failure.reason as WorldPoolExhaustedError;
                expect(err.EntityName).toBe('CRM: Accounts');
                expect(err.PoolSize).toBe(10);
                expect(err.Predicates).toEqual({ Status: 'Active', HasOpenOrders: false });
            }
        });

        it('never hands out CanonicalReadOnly records and rejects misused canonical registrations', async () => {
            const store = new InMemoryFixtureClaimStore();
            await store.RegisterPoolRecord(
                makeRecord('MJ: Queries', '11111111-1111-4111-8111-111111111111', { Status: 'Active' }, { CanonicalReadOnly: true })
            );

            await expect(
                store.Claim('MJ: Queries', { Status: 'Active' })
            ).rejects.toThrow(WorldPoolExhaustedError);

            await expect(
                store.RegisterPoolRecord(
                    makeRecord(
                        'MJ: Queries',
                        '22222222-2222-4222-8222-222222222222',
                        { Status: 'Active' },
                        { CanonicalReadOnly: true, Status: 'claimed', ClaimedBy: 'worker-1', ClaimToken: 'tok-1' }
                    )
                )
            ).rejects.toThrow(WorldReadOnlyFixtureError);

            await expect(
                store.MarkMutated('MJ: Queries', '11111111-1111-4111-8111-111111111111', 'tok-any')
            ).rejects.toThrow(WorldReadOnlyFixtureError);

            await expect(
                store.Release('MJ: Queries', '11111111-1111-4111-8111-111111111111', 'tok-any')
            ).rejects.toThrow(WorldReadOnlyFixtureError);
        });

        it('excludes records from matching predicates after MarkMutated and Release field updates', async () => {
            const store = new InMemoryFixtureClaimStore();
            await store.RegisterPoolRecord(
                makeRecord('CRM: Accounts', 'acct-1', { Status: 'Active', HasOpenOrders: false })
            );
            await store.RegisterPoolRecord(
                makeRecord('CRM: Accounts', 'acct-2', { Status: 'Active', HasOpenOrders: false })
            );

            const first = await store.Claim('CRM: Accounts', { Status: 'Active', HasOpenOrders: false });
            const second = await store.Claim('CRM: Accounts', { Status: 'Active', HasOpenOrders: false });

            await first.MarkMutated({ Status: 'Inactive' });
            await second.Release({ HasOpenOrders: true });

            await expect(
                store.Claim('CRM: Accounts', { Status: 'Active', HasOpenOrders: false })
            ).rejects.toThrow(WorldPoolExhaustedError);

            const updatedSecond = await store.Claim('CRM: Accounts', { Status: 'Active', HasOpenOrders: true });
            expect(updatedSecond.Record.PrimaryKeyID).toBe(second.Record.PrimaryKeyID);

            const mutatedRecord = await store.GetRecord('CRM: Accounts', first.Record.PrimaryKeyID);
            expect(mutatedRecord?.Status).toBe('mutated');
            expect(mutatedRecord?.Fields.Status).toBe('Inactive');
        });

        it('invokes optional Mint callback on exhaustion and rejects canonical read-only minted records', async () => {
            const store = new InMemoryFixtureClaimStore();
            let mintCalls = 0;

            const handle = await store.Claim(
                'CRM: Accounts',
                { Status: 'Active' },
                {
                    OwnerId: 'test-owner',
                    Mint: async () => {
                        mintCalls++;
                        return makeRecord('CRM: Accounts', 'minted-1', { Status: 'Active' });
                    },
                }
            );

            expect(mintCalls).toBe(1);
            expect(handle.Record.PrimaryKeyID).toBe('minted-1');
            expect(handle.Record.Status).toBe('claimed');
            expect(handle.Record.ClaimedBy).toBe('test-owner');

            await expect(
                store.Claim(
                    'CRM: Accounts',
                    { Status: 'NonExistent' },
                    {
                        Mint: async () => makeRecord('CRM: Accounts', 'minted-ro', { Status: 'NonExistent' }, { CanonicalReadOnly: true }),
                    }
                )
            ).rejects.toThrow(WorldReadOnlyFixtureError);
        });

        it('supports atomic ClaimGraph with FK matching (including case-insensitive UUIDs) and rolls back on child exhaustion', async () => {
            const store = new InMemoryFixtureClaimStore();
            const acctId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
            const orderId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

            await store.RegisterPoolRecord(makeRecord('CRM: Accounts', acctId, { Region: 'West' }));
            await store.RegisterPoolRecord(
                makeRecord('CRM: Orders', orderId, { AccountID: acctId.toUpperCase(), Status: 'Open' })
            );

            // Fail first when child predicate has no match — parent must remain unclaimed
            await expect(
                store.ClaimGraph([
                    { Alias: 'account', EntityName: 'CRM: Accounts', Predicates: { Region: 'West' } },
                    {
                        Alias: 'order',
                        EntityName: 'CRM: Orders',
                        Predicates: { Status: 'Shipped' },
                        ParentAlias: 'account',
                        ForeignKeyField: 'AccountID',
                    },
                ])
            ).rejects.toThrow(WorldPoolExhaustedError);

            const parentAfterFailure = await store.GetRecord('CRM: Accounts', acctId);
            expect(parentAfterFailure?.Status).toBe('available');
            expect(parentAfterFailure?.ClaimToken).toBeUndefined();

            // Succeed when parent + child predicates match (even with child listed before parent)
            const graph = await store.ClaimGraph(
                [
                    {
                        Alias: 'order',
                        EntityName: 'CRM: Orders',
                        Predicates: { Status: 'Open' },
                        ParentAlias: 'account',
                        ForeignKeyField: 'AccountID',
                    },
                    { Alias: 'account', EntityName: 'CRM: Accounts', Predicates: { Region: 'West' } },
                ],
                { OwnerId: 'graph-worker' }
            );

            expect(graph.account.Record.PrimaryKeyID).toBe(acctId);
            expect(graph.order.Record.PrimaryKeyID).toBe(orderId);
            expect(graph.account.Record.ClaimedBy).toBe('graph-worker');
            expect(graph.order.Record.ClaimedBy).toBe('graph-worker');
        });

        it('reclaims expired claimed leases but never reclaims mutated records', async () => {
            let currentTime = Date.parse('2026-12-23T12:00:00.000Z');
            const store = new InMemoryFixtureClaimStore({ Now: () => currentTime });

            await store.RegisterPoolRecord(makeRecord('CRM: Accounts', 'acct-exp', { Status: 'Active' }));
            await store.RegisterPoolRecord(makeRecord('CRM: Accounts', 'acct-mut', { Status: 'Active' }));

            const abandoned = await store.Claim('CRM: Accounts', { Status: 'Active' }, { OwnerId: 'w1', LeaseMs: 1_000 });
            const mutated = await store.Claim('CRM: Accounts', { Status: 'Active' }, { OwnerId: 'w2', LeaseMs: 1_000 });
            await mutated.MarkMutated();

            // Still inside lease window
            currentTime += 500;
            await expect(store.Claim('CRM: Accounts', { Status: 'Active' })).rejects.toThrow(WorldPoolExhaustedError);

            // Past lease window — only abandoned record is reclaimed
            currentTime += 600;
            const reclaimed = await store.Claim('CRM: Accounts', { Status: 'Active' }, { OwnerId: 'w3', LeaseMs: 5_000 });
            expect(reclaimed.Record.PrimaryKeyID).toBe(abandoned.Record.PrimaryKeyID);
            expect(reclaimed.Record.ClaimedBy).toBe('w3');

            // Old fencing token must be rejected
            await expect(abandoned.Release()).rejects.toThrow(WorldClaimTokenError);

            // Mutated record stays permanently unavailable
            await expect(store.Claim('CRM: Accounts', { Status: 'Active' })).rejects.toThrow(WorldPoolExhaustedError);
        });

        it('wires cleanly into SuiteFixtureContext.World via CreateWorldClaimClient', async () => {
            const store = new InMemoryFixtureClaimStore();
            await store.RegisterPoolRecord(makeRecord('CRM: Accounts', 'acct-suite', { Status: 'Active' }));

            const fixtures: SuiteFixtureContext = {
                SuiteRunID: 'suite-run-1',
                Data: {},
                CreatedRecords: [],
                World: CreateWorldClaimClient(store, 'suite-owner-1'),
            };

            const claimed = await fixtures.World!.Claim('CRM: Accounts', { Status: 'Active' });
            expect(claimed.Record.PrimaryKeyID).toBe('acct-suite');
            expect(claimed.Record.ClaimedBy).toBe('suite-owner-1');
        });

        it('backtracks in ClaimGraph when the first parent candidate lacks a matching child (F-2)', async () => {
            const store = new InMemoryFixtureClaimStore();
            await store.RegisterPoolRecord(makeRecord('A', 'a1', {}));
            await store.RegisterPoolRecord(makeRecord('A', 'a2', {}));
            await store.RegisterPoolRecord(makeRecord('O', 'o1', { AID: 'a2' }));

            const g = await store.ClaimGraph([
                { Alias: 'a', EntityName: 'A', Predicates: {} },
                { Alias: 'o', EntityName: 'O', Predicates: {}, ParentAlias: 'a', ForeignKeyField: 'AID' },
            ]);

            expect(g.a.Record.PrimaryKeyID).toBe('a2');
            expect(g.o.Record.PrimaryKeyID).toBe('o1');
            expect((await store.GetRecord('A', 'a1'))?.Status).toBe('available');
        });

        it('preserves claimed, mutated, and canonical read-only records on re-registration (F-4)', async () => {
            const store = new InMemoryFixtureClaimStore();
            await store.RegisterPoolRecord(makeRecord('A', 'a1', { Tag: 'orig' }));
            await store.Claim('A', {});
            await store.RegisterPoolRecord(makeRecord('A', 'a1', { Tag: 'reset' }));
            await expect(store.Claim('A', {})).rejects.toThrow(WorldPoolExhaustedError);

            await store.RegisterPoolRecord(makeRecord('A', 'a2', { Tag: 'orig' }));
            const second = await store.Claim('A', {});
            await second.MarkMutated({ Tag: 'mutated' });
            await store.RegisterPoolRecord(makeRecord('A', 'a2', { Tag: 'reset' }));
            const a2 = await store.GetRecord('A', 'a2');
            expect(a2?.Status).toBe('mutated');
            expect(a2?.Fields.Tag).toBe('mutated');

            await store.RegisterPoolRecord(makeRecord('Q', 'q1', {}, { CanonicalReadOnly: true }));
            await expect(
                store.RegisterPoolRecord(makeRecord('Q', 'q1', {}, { CanonicalReadOnly: false }))
            ).rejects.toThrow(WorldReadOnlyFixtureError);
        });

        it('throws WorldReadOnlyFixtureError when registering a canonical record over an existing mutable record (F-6)', async () => {
            const store = new InMemoryFixtureClaimStore();
            await store.RegisterPoolRecord(makeRecord('CRM: Accounts', 'acct-m1', { Status: 'Active' }, { CanonicalReadOnly: false }));

            await expect(
                store.RegisterPoolRecord(makeRecord('CRM: Accounts', 'acct-m1', { Status: 'Active' }, { CanonicalReadOnly: true }))
            ).rejects.toThrow(WorldReadOnlyFixtureError);

            const preserved = await store.GetRecord('CRM: Accounts', 'acct-m1');
            expect(preserved?.CanonicalReadOnly).toBe(false);
        });
    });

    describe('FileLeaseFixtureClaimStore', () => {
        it('prevents duplicate claims across separate child Node worker processes', async () => {
            const dir = await mkdtemp(join(tmpdir(), 'mj-world-claim-'));
            tempDirs.push(dir);
            const stateFile = join(dir, 'world-claim-state.json');

            const store = new FileLeaseFixtureClaimStore(stateFile);
            for (let i = 1; i <= 6; i++) {
                await store.RegisterPoolRecord(
                    makeRecord('CRM: Accounts', `cp-acct-${i}`, { Status: 'Active' })
                );
            }

            const workerScript = `
                import { FileLeaseFixtureClaimStore, WorldPoolExhaustedError } from ${JSON.stringify(FIXTURE_CLAIM_DIST_URL)};
                const store = new FileLeaseFixtureClaimStore(process.argv[1]);
                const owner = process.argv[2];
                try {
                    const handle = await store.Claim('CRM: Accounts', { Status: 'Active' }, { OwnerId: owner });
                    process.stdout.write(JSON.stringify({ ok: true, id: handle.Record.PrimaryKeyID }));
                } catch (err) {
                    if (err instanceof WorldPoolExhaustedError) {
                        process.stdout.write(JSON.stringify({ ok: false, exhausted: true }));
                    } else {
                        process.stderr.write(String(err));
                        process.exit(1);
                    }
                }
            `;

            const workerRuns = await Promise.all(
                Array.from({ length: 12 }, (_, idx) =>
                    execFileAsync(process.execPath, ['--input-type=module', '-e', workerScript, stateFile, `proc-${idx}`])
                )
            );

            const parsed = workerRuns.map((res) => JSON.parse(res.stdout) as { ok: boolean; id?: string; exhausted?: boolean });
            const claimed = parsed.filter((p) => p.ok);
            const exhausted = parsed.filter((p) => !p.ok && p.exhausted);

            expect(claimed).toHaveLength(6);
            expect(exhausted).toHaveLength(6);
            expect(new Set(claimed.map((c) => c.id)).size).toBe(6);
        });

        it('recovers stale orphaned lockfiles and supports atomic ClaimGraph rollback', async () => {
            const dir = await mkdtemp(join(tmpdir(), 'mj-world-claim-stale-'));
            tempDirs.push(dir);
            const stateFile = join(dir, 'state.json');
            const lockFile = `${stateFile}.lock`;

            const store = new FileLeaseFixtureClaimStore(stateFile, {
                StaleLockMs: 50,
                LockTimeoutMs: 2_000,
                RetryBaseDelayMs: 5,
            });
            await store.RegisterPoolRecord(makeRecord('CRM: Accounts', 'acct-s1', { Status: 'Active' }));

            // Plant an orphaned stale lockfile aged well past StaleLockMs
            const stalePayload = JSON.stringify({ Token: 'dead-token', Pid: 999999, AcquiredAtMs: Date.now() - 5_000 });
            await writeFile(lockFile, stalePayload, 'utf8');
            const oldDate = new Date(Date.now() - 5_000);
            await utimes(lockFile, oldDate, oldDate);

            await expect(
                store.ClaimGraph([
                    { Alias: 'account', EntityName: 'CRM: Accounts', Predicates: { Status: 'Active' } },
                    {
                        Alias: 'order',
                        EntityName: 'CRM: Orders',
                        Predicates: { Status: 'Open' },
                        ParentAlias: 'account',
                        ForeignKeyField: 'AccountID',
                    },
                ])
            ).rejects.toThrow(WorldPoolExhaustedError);

            const acct = await store.GetRecord('CRM: Accounts', 'acct-s1');
            expect(acct?.Status).toBe('available');
        });

        it('no duplicates when many claimers meet a stale lock (F-1)', async () => {
            const dir = await mkdtemp(join(tmpdir(), 'mj-world-claim-race-'));
            tempDirs.push(dir);

            for (let t = 0; t < 50; t++) {
                const f = join(dir, `s${t}.json`);
                const seed = new FileLeaseFixtureClaimStore(f);
                for (let i = 0; i < 20; i++) {
                    await seed.RegisterPoolRecord(makeRecord('A', `a${i}`, {}));
                }
                await writeFile(`${f}.lock`, JSON.stringify({ Token: 'dead', Pid: 1, AcquiredAtMs: Date.now() - 60_000 }));
                const old = new Date(Date.now() - 60_000);
                await utimes(`${f}.lock`, old, old);

                const handles = await Promise.all(
                    Array.from({ length: 12 }, () => new FileLeaseFixtureClaimStore(f).Claim('A', {}))
                );
                expect(new Set(handles.map((x) => x.Record.PrimaryKeyID)).size).toBe(12);
            }
        });

        it('fails loudly when the recovery lockfile itself is orphaned (F-1)', async () => {
            const dir = await mkdtemp(join(tmpdir(), 'mj-world-claim-rec-orphan-'));
            tempDirs.push(dir);
            const f = join(dir, 'state.json');

            const store = new FileLeaseFixtureClaimStore(f, {
                StaleLockMs: 50,
                LockTimeoutMs: 500,
                RetryBaseDelayMs: 5,
            });
            await store.RegisterPoolRecord(makeRecord('A', 'a1', {}));

            const old = new Date(Date.now() - 5_000);
            await writeFile(`${f}.lock`, JSON.stringify({ Token: 'dead-main', Pid: 1, AcquiredAtMs: Date.now() - 5_000 }));
            await utimes(`${f}.lock`, old, old);
            await writeFile(`${f}.lock.recovery`, JSON.stringify({ Token: 'dead-rec', Pid: 2, AcquiredAtMs: Date.now() - 5_000 }));
            await utimes(`${f}.lock.recovery`, old, old);

            await expect(store.Claim('A', {})).rejects.toThrow(/Orphaned fixture claim recovery lockfile/);
        });

        it('succeeds with zero duplicates under tight StaleLockMs (F-1)', async () => {
            const dir = await mkdtemp(join(tmpdir(), 'mj-world-claim-hb-'));
            tempDirs.push(dir);
            const f = join(dir, 'state.json');

            const holder = new FileLeaseFixtureClaimStore(f, {
                StaleLockMs: 80,
                LockTimeoutMs: 1_000,
                RetryBaseDelayMs: 10,
            });
            await holder.RegisterPoolRecord(makeRecord('A', 'a1', {}));
            await holder.RegisterPoolRecord(makeRecord('A', 'a2', {}));

            const results = await Promise.all(
                Array.from({ length: 2 }, () =>
                    new FileLeaseFixtureClaimStore(f, { StaleLockMs: 80, LockTimeoutMs: 2_000 }).Claim('A', {})
                )
            );
            expect(new Set(results.map((r) => r.Record.PrimaryKeyID)).size).toBe(2);
        });

        it('does not reset a live lease when another worker re-registers the same record (F-4)', async () => {
            const dir = await mkdtemp(join(tmpdir(), 'mj-world-claim-rereg-'));
            tempDirs.push(dir);
            const f = join(dir, 'state.json');

            const a = new FileLeaseFixtureClaimStore(f);
            const b = new FileLeaseFixtureClaimStore(f);
            await a.RegisterPoolRecord(makeRecord('A', 'a1', {}));
            await a.Claim('A', {});
            await b.RegisterPoolRecord(makeRecord('A', 'a1', {}));

            await expect(b.Claim('A', {})).rejects.toThrow(WorldPoolExhaustedError);
        });

        it('backtracks in ClaimGraph without leaving earlier candidates claimed (F-2)', async () => {
            const dir = await mkdtemp(join(tmpdir(), 'mj-world-claim-bt-'));
            tempDirs.push(dir);
            const f = join(dir, 'state.json');

            const store = new FileLeaseFixtureClaimStore(f);
            await store.RegisterPoolRecord(makeRecord('A', 'a1', {}));
            await store.RegisterPoolRecord(makeRecord('A', 'a2', {}));
            await store.RegisterPoolRecord(makeRecord('O', 'o1', { AID: 'a2' }));

            const g = await store.ClaimGraph([
                { Alias: 'a', EntityName: 'A', Predicates: {} },
                { Alias: 'o', EntityName: 'O', Predicates: {}, ParentAlias: 'a', ForeignKeyField: 'AID' },
            ]);

            expect(g.a.Record.PrimaryKeyID).toBe('a2');
            expect(g.o.Record.PrimaryKeyID).toBe('o1');
            expect((await store.GetRecord('A', 'a1'))?.Status).toBe('available');
        });

        it('throws WorldReadOnlyFixtureError when registering a canonical record over an existing mutable record (F-6)', async () => {
            const dir = await mkdtemp(join(tmpdir(), 'mj-world-claim-canon-'));
            tempDirs.push(dir);
            const f = join(dir, 'state.json');

            const store = new FileLeaseFixtureClaimStore(f);
            await store.RegisterPoolRecord(makeRecord('CRM: Accounts', 'acct-m1', { Status: 'Active' }, { CanonicalReadOnly: false }));

            await expect(
                store.RegisterPoolRecord(makeRecord('CRM: Accounts', 'acct-m1', { Status: 'Active' }, { CanonicalReadOnly: true }))
            ).rejects.toThrow(WorldReadOnlyFixtureError);

            const preserved = await store.GetRecord('CRM: Accounts', 'acct-m1');
            expect(preserved?.CanonicalReadOnly).toBe(false);
        });
    });

    describe('SqlFixtureClaimStore and SQL builders', () => {
        it('generates parameterized SQL Server claim queries with UPDLOCK, ROWLOCK, READPAST and zero value interpolation', () => {
            const maliciousValue = "Active'; DROP TABLE Users; --";
            const built = BuildClaimSql({
                Dialect: 'sqlserver',
                EntityName: 'CRM: Accounts',
                Predicates: { Status: maliciousValue, Tier: 2, IsDeleted: null },
                OwnerId: 'sql-owner',
                ClaimToken: 'tok-sql',
                ClaimedAtIso: '2026-12-23T12:00:00.000Z',
                LeaseExpiresAtIso: '2026-12-23T12:05:00.000Z',
            });

            expect(built.Sql).toContain('WITH (UPDLOCK, ROWLOCK, READPAST)');
            expect(built.Sql).toContain(`FROM [${DEFAULT_WORLD_CLAIM_TABLE_NAME}]`);
            expect(built.Sql).toContain('@p1');
            expect(built.Sql).toContain('JSON_VALUE(FieldsJson, @p3) = @p4');
            expect(built.Sql).toContain('IS NULL');
            expect(built.Sql).not.toContain('DROP TABLE');
            expect(built.Sql).not.toContain('Tier');
            expect(built.Parameters).toContain('CRM: Accounts');
            expect(built.Parameters).toContain('$.Status');
            expect(built.Parameters).toContain(maliciousValue);
            expect(built.Parameters).toContain('$.Tier');
            expect(built.Parameters).toContain('2');
            expect(built.Parameters).toContain('$.IsDeleted');
        });

        it('generates parameterized PostgreSQL claim queries with FOR UPDATE SKIP LOCKED and zero value interpolation', () => {
            const built = BuildClaimSql({
                Dialect: 'postgresql',
                EntityName: 'CRM: Accounts',
                Predicates: { Status: "Open' OR 1=1 --", Active: true },
                OwnerId: 'pg-owner',
                ClaimToken: 'tok-pg',
                ClaimedAtIso: '2026-12-23T12:00:00.000Z',
                LeaseExpiresAtIso: '2026-12-23T12:05:00.000Z',
                ExcludedPrimaryKeys: ['pk-already-claimed'],
            });

            expect(built.Sql).toContain('FOR UPDATE SKIP LOCKED');
            expect(built.Sql).toContain(`FROM "${DEFAULT_WORLD_CLAIM_TABLE_NAME}"`);
            expect(built.Sql).toContain('$1');
            expect(built.Sql).toContain('("FieldsJson"::jsonb ->> $3) = $4');
            expect(built.Sql).toContain('"PrimaryKeyID" NOT IN ($7)');
            expect(built.Sql).not.toContain('OR 1=1');
            expect(built.Parameters).toContain('CRM: Accounts');
            expect(built.Parameters).toContain('Status');
            expect(built.Parameters).toContain("Open' OR 1=1 --");
            expect(built.Parameters).toContain('true');
            expect(built.Parameters).toContain('pk-already-claimed');
        });

        it('generates idempotent DDL for both SQL Server and PostgreSQL', () => {
            const mssqlDdl = BuildClaimTableDdl('sqlserver');
            expect(mssqlDdl).toContain(`IF OBJECT_ID(N'${DEFAULT_WORLD_CLAIM_TABLE_NAME}', N'U') IS NULL`);
            expect(mssqlDdl).toContain(`CREATE TABLE [${DEFAULT_WORLD_CLAIM_TABLE_NAME}]`);
            expect(mssqlDdl).toContain('CanonicalReadOnly BIT NOT NULL');

            const pgDdl = BuildClaimTableDdl('postgresql');
            expect(pgDdl).toContain(`CREATE TABLE IF NOT EXISTS "${DEFAULT_WORLD_CLAIM_TABLE_NAME}"`);
            expect(pgDdl).toContain('"FieldsJson" JSONB NOT NULL');
            expect(pgDdl).toContain('"CanonicalReadOnly" BOOLEAN NOT NULL DEFAULT FALSE');

            expect(() => BuildClaimTableDdl('postgresql', 'bad; DROP TABLE x')).toThrow(/Invalid SQL claim table identifier/);
        });

        it('executes ClaimGraph with rollback on child exhaustion across SqlFixtureClaimStore', async () => {
            const acctRow: SqlClaimRow = {
                EntityName: 'CRM: Accounts',
                PrimaryKeyID: 'acct-sql-1',
                FieldsJson: JSON.stringify({ Status: 'Active' }),
                Status: 'claimed',
                CanonicalReadOnly: false,
                ClaimedBy: 'sql-owner',
                ClaimToken: 'tok-parent',
                ClaimedAt: '2026-12-23T12:00:00.000Z',
                LeaseExpiresAt: '2026-12-23T12:05:00.000Z',
            };

            const fake = createFakeSqlExecutor((sql, params) => {
                if (sql.includes('FOR UPDATE SKIP LOCKED') && params[0] === 'CRM: Accounts') {
                    return sql.includes('NOT IN') ? [] : [acctRow];
                }
                if (sql.includes('FOR UPDATE SKIP LOCKED') && params[0] === 'CRM: Orders') {
                    return [];
                }
                if (sql.includes('COUNT(1)')) {
                    return [{ PoolSize: 3 }];
                }
                if (sql.startsWith('SELECT "EntityName"')) {
                    return [acctRow];
                }
                if (sql.startsWith('UPDATE "__mj_test_world_claim"') && sql.includes('RETURNING "PrimaryKeyID"')) {
                    return [{ PrimaryKeyID: 'acct-sql-1' }];
                }
                return [];
            }, true);

            const store = new SqlFixtureClaimStore({ Dialect: 'postgresql', Executor: fake.Executor });

            await expect(
                store.ClaimGraph(
                    [
                        { Alias: 'account', EntityName: 'CRM: Accounts', Predicates: { Status: 'Active' } },
                        {
                            Alias: 'order',
                            EntityName: 'CRM: Orders',
                            Predicates: { Status: 'Open' },
                            ParentAlias: 'account',
                            ForeignKeyField: 'AccountID',
                        },
                    ],
                    { OwnerId: 'sql-owner' }
                )
            ).rejects.toThrow(WorldPoolExhaustedError);

            expect(fake.Transactions).toBe(1);
            const releaseCall = fake.Calls.find((c) => c.Sql.startsWith('UPDATE "__mj_test_world_claim"') && c.Parameters[0] === 'released');
            expect(releaseCall).toBeDefined();
            expect(releaseCall?.Parameters).toContain('acct-sql-1');
            expect(releaseCall?.Parameters).toContain('tok-parent');
        });

        it('backtracks in SqlFixtureClaimStore.ClaimGraph when first parent lacks a matching child (F-2)', async () => {
            const rows: Record<string, SqlClaimRow> = {
                a1: {
                    EntityName: 'A',
                    PrimaryKeyID: 'a1',
                    FieldsJson: JSON.stringify({}),
                    Status: 'available',
                    CanonicalReadOnly: false,
                    ClaimedBy: null,
                    ClaimToken: null,
                    ClaimedAt: null,
                    LeaseExpiresAt: null,
                },
                a2: {
                    EntityName: 'A',
                    PrimaryKeyID: 'a2',
                    FieldsJson: JSON.stringify({}),
                    Status: 'available',
                    CanonicalReadOnly: false,
                    ClaimedBy: null,
                    ClaimToken: null,
                    ClaimedAt: null,
                    LeaseExpiresAt: null,
                },
                o1: {
                    EntityName: 'O',
                    PrimaryKeyID: 'o1',
                    FieldsJson: JSON.stringify({ AID: 'a2' }),
                    Status: 'available',
                    CanonicalReadOnly: false,
                    ClaimedBy: null,
                    ClaimToken: null,
                    ClaimedAt: null,
                    LeaseExpiresAt: null,
                },
            };

            const fake = createFakeSqlExecutor((sql, params) => {
                if (sql.includes('FOR UPDATE SKIP LOCKED')) {
                    const entity = params[0];
                    if (entity === 'A') {
                        const excluded = sql.includes('NOT IN') ? params.slice(2, -3) : [];
                        const candidate = ['a1', 'a2'].find((id) => !excluded.includes(id));
                        if (!candidate) {
                            return [];
                        }
                        const row = rows[candidate];
                        row.Status = 'claimed';
                        row.ClaimToken = String(params[params.length - 2]);
                        return [{ ...row }];
                    }
                    if (entity === 'O') {
                        const fkValue = params[3];
                        if (fkValue === 'a2' && rows.o1.Status === 'available') {
                            rows.o1.Status = 'claimed';
                            rows.o1.ClaimToken = String(params[params.length - 2]);
                            return [{ ...rows.o1 }];
                        }
                        return [];
                    }
                }
                if (sql.startsWith('SELECT "EntityName"')) {
                    const pk = String(params[1]);
                    return rows[pk] ? [{ ...rows[pk] }] : [];
                }
                if (sql.startsWith('UPDATE "__mj_test_world_claim"') && sql.includes('RETURNING "PrimaryKeyID"')) {
                    const pk = String(params[3]);
                    if (rows[pk] && rows[pk].ClaimToken === params[4]) {
                        rows[pk].Status = String(params[0]) as SqlClaimRow['Status'];
                        rows[pk].ClaimToken = null;
                        return [{ PrimaryKeyID: pk }];
                    }
                    return [];
                }
                return [];
            }, true);

            const store = new SqlFixtureClaimStore({ Dialect: 'postgresql', Executor: fake.Executor });
            const g = await store.ClaimGraph([
                { Alias: 'a', EntityName: 'A', Predicates: {} },
                { Alias: 'o', EntityName: 'O', Predicates: {}, ParentAlias: 'a', ForeignKeyField: 'AID' },
            ]);

            expect(g.a.Record.PrimaryKeyID).toBe('a2');
            expect(g.o.Record.PrimaryKeyID).toBe('o1');
            expect(rows.a1.Status).toBe('released');
            expect(rows.a2.Status).toBe('claimed');
        });

        it('rejects SQL Mint collisions without DO UPDATE or WHEN MATCHED in both dialects (F-3)', async () => {
            for (const dialect of ['postgresql', 'sqlserver'] as const) {
                const fake = createFakeSqlExecutor(() => []);
                const store = new SqlFixtureClaimStore({ Dialect: dialect, Executor: fake.Executor });

                await expect(
                    store.Claim('Q', {}, { Mint: async () => makeRecord('Q', 'q1', {}) })
                ).rejects.toThrow(/collides with an existing record/);

                for (const call of fake.Calls) {
                    expect(call.Sql.toUpperCase()).not.toContain('DO UPDATE');
                    expect(call.Sql.toUpperCase()).not.toContain('WHEN MATCHED');
                }
            }
        });

        it('refuses SQL RegisterPoolRecord downgrade of a canonical read-only row (F-4)', async () => {
            const canonicalRow: SqlClaimRow = {
                EntityName: 'Q',
                PrimaryKeyID: 'q1',
                FieldsJson: JSON.stringify({}),
                Status: 'available',
                CanonicalReadOnly: true,
                ClaimedBy: null,
                ClaimToken: null,
                ClaimedAt: null,
                LeaseExpiresAt: null,
            };
            const fake = createFakeSqlExecutor((sql) => {
                if (sql.startsWith('SELECT')) {
                    return [canonicalRow];
                }
                return [];
            });
            const store = new SqlFixtureClaimStore({ Dialect: 'postgresql', Executor: fake.Executor });

            await expect(
                store.RegisterPoolRecord(makeRecord('Q', 'q1', {}, { CanonicalReadOnly: false }))
            ).rejects.toThrow(WorldReadOnlyFixtureError);
            expect(fake.Calls.some((c) => c.Sql.startsWith('INSERT') || c.Sql.startsWith('UPDATE') || c.Sql.startsWith('MERGE'))).toBe(false);
        });

        it('throws WorldClaimTokenError when SQL MarkMutated or Release updates zero rows (F-5)', async () => {
            for (const dialect of ['postgresql', 'sqlserver'] as const) {
                const claimedRow: SqlClaimRow = {
                    EntityName: 'A',
                    PrimaryKeyID: 'a1',
                    FieldsJson: JSON.stringify({}),
                    Status: 'claimed',
                    CanonicalReadOnly: false,
                    ClaimedBy: 'w1',
                    ClaimToken: 'T',
                    ClaimedAt: '2026-12-23T12:00:00.000Z',
                    LeaseExpiresAt: '2026-12-23T12:05:00.000Z',
                };
                const fake = createFakeSqlExecutor((sql) => (sql.startsWith('SELECT') ? [claimedRow] : []));
                const store = new SqlFixtureClaimStore({ Dialect: dialect, Executor: fake.Executor });

                await expect(store.MarkMutated('A', 'a1', 'T')).rejects.toThrow(WorldClaimTokenError);
                await expect(store.Release('A', 'a1', 'T')).rejects.toThrow(WorldClaimTokenError);

                const expectedReturning = dialect === 'sqlserver' ? 'OUTPUT INSERTED.PrimaryKeyID' : 'RETURNING "PrimaryKeyID"';
                const updateCalls = fake.Calls.filter((c) => c.Sql.startsWith('UPDATE'));
                expect(updateCalls).toHaveLength(2);
                for (const call of updateCalls) {
                    expect(call.Sql).toContain(expectedReturning);
                }
            }
        });

        it('throws WorldReadOnlyFixtureError when registering canonical over mutable directly or after a lost insert race (F-6)', async () => {
            const mutableRow: SqlClaimRow = {
                EntityName: 'CRM: Accounts',
                PrimaryKeyID: 'acct-m1',
                FieldsJson: JSON.stringify({ Status: 'Active' }),
                Status: 'available',
                CanonicalReadOnly: false,
                ClaimedBy: null,
                ClaimToken: null,
                ClaimedAt: null,
                LeaseExpiresAt: null,
            };

            for (const dialect of ['postgresql', 'sqlserver'] as const) {
                // Direct conflict: initial SELECT finds an existing mutable row
                const directFake = createFakeSqlExecutor((sql) => (sql.startsWith('SELECT') ? [mutableRow] : []));
                const directStore = new SqlFixtureClaimStore({ Dialect: dialect, Executor: directFake.Executor });

                await expect(
                    directStore.RegisterPoolRecord(
                        makeRecord('CRM: Accounts', 'acct-m1', { Status: 'Active' }, { CanonicalReadOnly: true })
                    )
                ).rejects.toThrow(WorldReadOnlyFixtureError);
                expect(
                    directFake.Calls.some((c) => c.Sql.startsWith('INSERT') || c.Sql.startsWith('UPDATE') || c.Sql.startsWith('MERGE'))
                ).toBe(false);

                // Lost insert race: initial SELECT returns empty, INSERT affects 0 rows, re-SELECT finds mutable row
                let selectCount = 0;
                const raceFake = createFakeSqlExecutor((sql) => {
                    if (sql.startsWith('SELECT')) {
                        selectCount++;
                        return selectCount === 1 ? [] : [mutableRow];
                    }
                    return [];
                });
                const raceStore = new SqlFixtureClaimStore({ Dialect: dialect, Executor: raceFake.Executor });

                await expect(
                    raceStore.RegisterPoolRecord(
                        makeRecord('CRM: Accounts', 'acct-m1', { Status: 'Active' }, { CanonicalReadOnly: true })
                    )
                ).rejects.toThrow(WorldReadOnlyFixtureError);
                expect(selectCount).toBe(2);
                expect(raceFake.Calls.some((c) => c.Sql.startsWith('INSERT'))).toBe(true);
            }
        });

        it('normalizes UUID primary keys, fields, predicates, and excluded keys for case-sensitive SQL stores (F-1)', async () => {
            const lowerUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
            const upperUuid = lowerUuid.toUpperCase();
            const childLowerUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
            const childUpperUuid = childLowerUuid.toUpperCase();
            const parentUpperUuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
            const parentLowerUuid = parentUpperUuid.toLowerCase();

            // Verify BuildClaimSql normalizes UUID predicates and ExcludedPrimaryKeys while preserving non-UUID case
            for (const dialect of ['postgresql', 'sqlserver'] as const) {
                const built = BuildClaimSql({
                    Dialect: dialect,
                    EntityName: 'CRM: Orders',
                    Predicates: { AccountID: upperUuid, Status: 'Open', Code: 'Mixed-Case-Key' },
                    OwnerId: 'sql-owner',
                    ClaimToken: 'tok-sql',
                    ClaimedAtIso: '2026-12-23T12:00:00.000Z',
                    LeaseExpiresAtIso: '2026-12-23T12:05:00.000Z',
                    ExcludedPrimaryKeys: [childUpperUuid, 'NonUuid-Mixed'],
                });
                expect(built.Parameters).toContain(lowerUuid);
                expect(built.Parameters).not.toContain(upperUuid);
                expect(built.Parameters).toContain('Open');
                expect(built.Parameters).toContain('Mixed-Case-Key');
                expect(built.Parameters).toContain(childLowerUuid);
                expect(built.Parameters).not.toContain(childUpperUuid);
                expect(built.Parameters).toContain('NonUuid-Mixed');
            }

            // Case-sensitive fake PostgreSQL table matching VARCHAR PKs and JSONB ->> values exactly
            const createCaseSensitivePgExecutor = () => {
                const rows = new Map<string, SqlClaimRow>();
                const keyOf = (entity: string, pk: string): string => `${entity}\0${pk}`;
                let beforeFirstInsert: (() => void) | undefined;

                const exec = createFakeSqlExecutor((sql, params) => {
                    if (sql.startsWith('SELECT "EntityName"')) {
                        const row = rows.get(keyOf(String(params[0]), String(params[1])));
                        return row ? [{ ...row }] : [];
                    }
                    if (sql.startsWith('INSERT INTO')) {
                        if (beforeFirstInsert) {
                            const hook = beforeFirstInsert;
                            beforeFirstInsert = undefined;
                            hook();
                        }
                        const entity = String(params[0]);
                        const pk = String(params[1]);
                        const k = keyOf(entity, pk);
                        if (rows.has(k)) {
                            return [];
                        }
                        const row: SqlClaimRow = {
                            EntityName: entity,
                            PrimaryKeyID: pk,
                            FieldsJson: String(params[2]),
                            Status: String(params[3]) as SqlClaimRow['Status'],
                            CanonicalReadOnly: params[4] === true || params[4] === 1,
                            ClaimedBy: params[5] === null ? null : String(params[5]),
                            ClaimToken: params[6] === null ? null : String(params[6]),
                            ClaimedAt: params[7] === null ? null : String(params[7]),
                            LeaseExpiresAt: params[8] === null ? null : String(params[8]),
                        };
                        rows.set(k, row);
                        return [{ PrimaryKeyID: pk }];
                    }
                    if (sql.includes('FOR UPDATE SKIP LOCKED')) {
                        const entity = String(params[0]);
                        const owner = String(params[params.length - 3]);
                        const token = String(params[params.length - 2]);
                        const claimedAt = String(params[params.length - 1]);
                        const fkMatch = sql.includes('->> $3');
                        const fkField = fkMatch ? String(params[2]) : undefined;
                        const fkValue = fkMatch ? String(params[3]) : undefined;
                        for (const row of rows.values()) {
                            if (row.EntityName !== entity || row.CanonicalReadOnly) {
                                continue;
                            }
                            if (row.Status !== 'available' && row.Status !== 'released') {
                                continue;
                            }
                            if (fkField !== undefined) {
                                const parsed = JSON.parse(String(row.FieldsJson)) as Record<string, string | number | boolean | null>;
                                if (parsed[fkField] !== fkValue) {
                                    continue;
                                }
                            }
                            row.Status = 'claimed';
                            row.ClaimedBy = owner;
                            row.ClaimToken = token;
                            row.ClaimedAt = claimedAt;
                            row.LeaseExpiresAt = claimedAt;
                            return [{ ...row }];
                        }
                        return [];
                    }
                    if (sql.startsWith('UPDATE "__mj_test_world_claim"') && sql.includes('RETURNING "PrimaryKeyID"')) {
                        const status = String(params[0]) as SqlClaimRow['Status'];
                        const fieldsJson = String(params[1]);
                        const entity = String(params[2]);
                        const pk = String(params[3]);
                        const token = String(params[4]);
                        const row = rows.get(keyOf(entity, pk));
                        if (!row || row.CanonicalReadOnly || row.Status !== 'claimed' || row.ClaimToken !== token) {
                            return [];
                        }
                        row.Status = status;
                        row.FieldsJson = fieldsJson;
                        row.ClaimedBy = null;
                        row.ClaimToken = null;
                        row.ClaimedAt = null;
                        row.LeaseExpiresAt = null;
                        return [{ PrimaryKeyID: pk }];
                    }
                    return [];
                }, true);

                return {
                    Executor: exec.Executor,
                    Rows: rows,
                    SetBeforeFirstInsert(fn: () => void): void {
                        beforeFirstInsert = fn;
                    },
                };
            };

            // Direct conflict: lowercase mutable followed by uppercase canonical must throw and leave 1 row
            const direct = createCaseSensitivePgExecutor();
            const directStore = new SqlFixtureClaimStore({ Dialect: 'postgresql', Executor: direct.Executor });
            await directStore.RegisterPoolRecord(makeRecord('CRM: Accounts', lowerUuid, { ParentID: parentUpperUuid }));
            await expect(
                directStore.RegisterPoolRecord(
                    makeRecord('CRM: Accounts', upperUuid, { ParentID: parentUpperUuid }, { CanonicalReadOnly: true })
                )
            ).rejects.toThrow(WorldReadOnlyFixtureError);
            expect(direct.Rows.size).toBe(1);
            expect((await directStore.GetRecord('CRM: Accounts', upperUuid))?.CanonicalReadOnly).toBe(false);

            // Two mutable registrations differing only in UUID case collapse to 1 row
            await directStore.RegisterPoolRecord(makeRecord('CRM: Accounts', upperUuid, { ParentID: parentLowerUuid }));
            expect(direct.Rows.size).toBe(1);

            // ClaimGraph matches uppercase child FK against lowercase parent PK
            await directStore.RegisterPoolRecord(
                makeRecord('CRM: Orders', childUpperUuid, { AccountID: upperUuid })
            );
            const graph = await directStore.ClaimGraph([
                { Alias: 'account', EntityName: 'CRM: Accounts', Predicates: { ParentID: parentLowerUuid } },
                {
                    Alias: 'order',
                    EntityName: 'CRM: Orders',
                    Predicates: {},
                    ParentAlias: 'account',
                    ForeignKeyField: 'AccountID',
                },
            ]);
            expect(graph.account.Record.PrimaryKeyID).toBe(lowerUuid);
            expect(graph.order.Record.PrimaryKeyID).toBe(childLowerUuid);

            // Transition using uppercase PK and uppercase UUID updated field normalizes both
            await directStore.MarkMutated('CRM: Accounts', upperUuid, graph.account.ClaimToken, { ParentID: parentUpperUuid });
            const mutated = await directStore.GetRecord('CRM: Accounts', upperUuid);
            expect(mutated?.Status).toBe('mutated');
            expect(mutated?.Fields.ParentID).toBe(parentLowerUuid);

            // Lost insert race: concurrent writer inserts lowercase mutable row before uppercase canonical INSERT runs
            const race = createCaseSensitivePgExecutor();
            const raceStore = new SqlFixtureClaimStore({ Dialect: 'postgresql', Executor: race.Executor });
            race.SetBeforeFirstInsert(() => {
                race.Rows.set(`CRM: Accounts\0${lowerUuid}`, {
                    EntityName: 'CRM: Accounts',
                    PrimaryKeyID: lowerUuid,
                    FieldsJson: JSON.stringify({ Status: 'Active' }),
                    Status: 'available',
                    CanonicalReadOnly: false,
                    ClaimedBy: null,
                    ClaimToken: null,
                    ClaimedAt: null,
                    LeaseExpiresAt: null,
                });
            });
            await expect(
                raceStore.RegisterPoolRecord(
                    makeRecord('CRM: Accounts', upperUuid, { Status: 'Active' }, { CanonicalReadOnly: true })
                )
            ).rejects.toThrow(WorldReadOnlyFixtureError);
            expect(race.Rows.size).toBe(1);
            expect(race.Rows.get(`CRM: Accounts\0${lowerUuid}`)?.CanonicalReadOnly).toBe(false);
        });
    });
});
