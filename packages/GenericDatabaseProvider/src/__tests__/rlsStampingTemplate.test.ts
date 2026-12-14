import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    BuildRLSSessionStamp,
    EMPTY_RLS_SESSION_STAMP,
    MarkInternalRLSSessionStampSkip,
    RLSSessionContext,
    UserInfo,
    type RLSSessionStamp,
    type RLSStampAttachment,
    type RLSStampScope,
    type RLSStampSQLParts,
    type RLSStatementClassification,
    type RLSTransactionLocalClient,
} from '@memberjunction/core';
import {
    ExecuteWithTransactionLocalRLSStampForProvider,
    PrepareSameBatchRLSStampForProvider,
    type IRLSStampableProvider,
} from '../rlsStampingTemplate.js';
import { NodeAsyncRLSIdentityTracker } from '../NodeAsyncRLSIdentityTracker.js';

function makeUser(overrides: Partial<{ ID: string; Email: string; UserRoles: Array<{ RoleID: string; Role: string }> }> = {}): UserInfo {
    return new UserInfo(null, {
        ID: overrides.ID ?? '11111111-2222-3333-4444-555555555555',
        Email: overrides.Email ?? 'alice@example.com',
        Name: 'Alice',
        UserRoles: overrides.UserRoles ?? [{ RoleID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', Role: 'UI' }],
    });
}

class FakeDialectProvider implements IRLSStampableProvider {
    public EnableRLSSessionStamping: boolean = true;
    public RLSStampAttachment: RLSStampAttachment;
    public MaxRLSSessionValueLength: number | null;
    public UnstampedLabels: string[] = [];
    public BuildCalls: Array<{ stamp: RLSSessionStamp; scope: RLSStampScope }> = [];

    constructor(attachment: RLSStampAttachment, maxLen: number | null = null) {
        this.RLSStampAttachment = attachment;
        this.MaxRLSSessionValueLength = maxLen;
    }

    public ClassifyStatementForRLSStamp(sql: string): RLSStatementClassification {
        const trimmed = sql.trim().toUpperCase();
        if (trimmed.startsWith('SAVE TRANSACTION') || trimmed.startsWith('ROLLBACK TRANSACTION')) {
            return 'tx-control';
        }
        if (trimmed.startsWith('CREATE VIEW') || trimmed.startsWith('VACUUM')) {
            return 'non-wrappable-ddl';
        }
        return 'normal';
    }

    public BuildRLSSessionStampSQL(stamp: RLSSessionStamp, scope: RLSStampScope): RLSStampSQLParts {
        this.BuildCalls.push({ stamp, scope });
        if (this.RLSStampAttachment === 'same-batch') {
            return {
                PrefixSQL: `/*STAMP:${stamp.UserID ?? 'EMPTY'}*/; `,
                Parameters: [{ Name: '__fake_user', Value: stamp.UserID }],
            };
        }
        return {
            StandaloneSQL: 'SELECT fake_stamp($1)',
            StandaloneParams: [stamp.UserID ?? '', true],
            FoldedBeginAndStampSQL: (escapeLiteral, opts) => {
                const begin = opts?.ReadOnly ? 'BEGIN READ ONLY;' : 'BEGIN;';
                const timeout =
                    opts?.TimeoutMs !== undefined && Number.isFinite(opts.TimeoutMs)
                        ? ` SET LOCAL statement_timeout = ${Math.floor(opts.TimeoutMs)};`
                        : '';
                return `${begin}${timeout} SELECT fake_stamp(${escapeLiteral(stamp.UserID ?? '')});`;
            },
        };
    }

    public ResolveRLSSessionStamp(contextUser: UserInfo | null | undefined, callerLabel?: string): RLSSessionStamp {
        return RLSSessionContext.Instance.ResolveStampForExecution(contextUser, {
            callerLabel,
            onUnstamped: (label) => this.UnstampedLabels.push(label),
        });
    }
}

describe('Generic RLS Stamping Template (FakeDialectProvider)', () => {
    beforeEach(() => {
        RLSSessionContext.Instance.SetTracker(new NodeAsyncRLSIdentityTracker());
    });

    describe('same-batch attachment (SQL Server model)', () => {
        it('incurs zero stamp calls when EnableRLSSessionStamping is false', () => {
            const p = new FakeDialectProvider('same-batch', 4000);
            p.EnableRLSSessionStamping = false;
            const res = PrepareSameBatchRLSStampForProvider(p, 'SELECT 1', makeUser());
            expect(res).toEqual({ SQL: 'SELECT 1', Parameters: [], Stamped: false });
            expect(p.BuildCalls).toHaveLength(0);
        });

        it('prefers explicit contextUser over ambient ALS user and falls back to ambient when omitted', () => {
            const p = new FakeDialectProvider('same-batch', 4000);
            const alice = makeUser({ ID: '11111111-1111-4111-8111-111111111111' });
            const bob = makeUser({ ID: '22222222-2222-4222-8222-222222222222' });

            RLSSessionContext.Instance.RunWithUser(alice, () => {
                const explicitRes = PrepareSameBatchRLSStampForProvider(p, 'SELECT 1', bob);
                expect(explicitRes.Stamped).toBe(true);
                expect(explicitRes.SQL).toBe(`/*STAMP:${bob.ID}*/; SELECT 1`);

                const ambientRes = PrepareSameBatchRLSStampForProvider(p, 'SELECT 2', undefined);
                expect(ambientRes.SQL).toBe(`/*STAMP:${alice.ID}*/; SELECT 2`);
            });
        });

        it('fails closed with EMPTY_RLS_SESSION_STAMP and fires OnUnstampedRLSStatement when unstamped', () => {
            const p = new FakeDialectProvider('same-batch', 4000);
            const res = PrepareSameBatchRLSStampForProvider(p, 'SELECT 1', undefined, { description: 'MISSED_QUERY' });
            expect(res.Stamped).toBe(true);
            expect(res.SQL).toBe('/*STAMP:EMPTY*/; SELECT 1');
            expect(p.UnstampedLabels).toEqual(['MISSED_QUERY']);
        });

        it('enforces narrow-only skip rules: skips only matching tx-control or non-wrappable-ddl, otherwise wipes keys', () => {
            const p = new FakeDialectProvider('same-batch', 4000);
            const alice = makeUser();

            // Matching tx-control skip -> no prefix
            const txRes = PrepareSameBatchRLSStampForProvider(
                p,
                'SAVE TRANSACTION sp1',
                alice,
                MarkInternalRLSSessionStampSkip({}, 'tx-control')
            );
            expect(txRes.Stamped).toBe(false);
            expect(txRes.SQL).toBe('SAVE TRANSACTION sp1');

            // Matching ddl-or-non-tx skip -> no prefix
            const ddlRes = PrepareSameBatchRLSStampForProvider(
                p,
                'CREATE VIEW vwTest AS SELECT 1',
                alice,
                MarkInternalRLSSessionStampSkip({}, 'ddl-or-non-tx')
            );
            expect(ddlRes.Stamped).toBe(false);

            // Narrow-only: SELECT with ddl-or-non-tx STILL wipes all keys!
            const narrowedSelect = PrepareSameBatchRLSStampForProvider(
                p,
                'SELECT * FROM SecretTable',
                alice,
                MarkInternalRLSSessionStampSkip({}, 'ddl-or-non-tx')
            );
            expect(narrowedSelect.Stamped).toBe(true);
            expect(narrowedSelect.SQL).toBe('/*STAMP:EMPTY*/; SELECT * FROM SecretTable');

            // clear-only ALWAYS wipes with EMPTY stamp and does NOT fire unstamped telemetry
            const clearRes = PrepareSameBatchRLSStampForProvider(
                p,
                'SELECT 1',
                alice,
                MarkInternalRLSSessionStampSkip({ description: 'CLEANUP' }, 'clear-only')
            );
            expect(clearRes.Stamped).toBe(true);
            expect(clearRes.SQL).toBe('/*STAMP:EMPTY*/; SELECT 1');
            expect(p.UnstampedLabels).toHaveLength(0);
        });

        it('throws fail-closed on unskipped non-wrappable DDL and on MaxRLSSessionValueLength overflow', () => {
            const p = new FakeDialectProvider('same-batch', 4000);
            expect(() => PrepareSameBatchRLSStampForProvider(p, 'CREATE VIEW vwX AS SELECT 1', makeUser())).toThrow(
                /batch-first DDL/i
            );

            const tooManyRoles = makeUser({
                ID: '99999999-8888-4777-8666-555555555555',
                Email: 'overflow@example.com',
                UserRoles: Array.from({ length: 110 }, (_, i) => ({
                    RoleID: `aaaaaaaa-bbbb-4ccc-8ddd-${String(i).padStart(12, '0')}`,
                    Role: `R${i}`,
                })),
            });
            expect(() => PrepareSameBatchRLSStampForProvider(p, 'SELECT 1', tooManyRoles)).toThrow(
                /userId=99999999-8888-4777-8666-555555555555, email=overflow@example\.com.*4000/
            );
        });
    });

    describe('transaction-local attachment (PostgreSQL model)', () => {
        it('uses folded 1-RTT BEGIN+stamp when escapeLiteral exists and commits on success', async () => {
            const p = new FakeDialectProvider('transaction-local');
            const queries: string[] = [];
            const released: Array<{ destroy: boolean }> = [];
            const client: RLSTransactionLocalClient = {
                escapeLiteral: (s) => `'${s.replace(/'/g, "''")}'`,
                query: vi.fn(async (sql: string) => {
                    queries.push(sql);
                    return { rows: [{ ok: 1 }] };
                }),
            };

            const res = await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['SELECT 1'],
                ContextUser: makeUser({ ID: '11111111-1111-4111-8111-111111111111' }),
                InAmbientTransaction: false,
                TimeoutMs: 5000,
                AcquireClient: async () => client,
                ReleaseClient: (_c, destroy) => {
                    released.push({ destroy });
                },
                RunWork: async (c) => {
                    await c.query('SELECT 1');
                    return 'done';
                },
            });

            expect(res).toBe('done');
            expect(queries).toEqual([
                "BEGIN; SET LOCAL statement_timeout = 5000; SELECT fake_stamp('11111111-1111-4111-8111-111111111111');",
                'SELECT 1',
                'COMMIT',
            ]);
            expect(released).toEqual([{ destroy: false }]);
        });

        it('rolls back (and marks destroyOnError when ROLLBACK fails) if the folded BEGIN+stamp statement fails (Carry-over Item 3)', async () => {
            const p = new FakeDialectProvider('transaction-local');
            const queries: string[] = [];
            const released: Array<{ destroy: boolean }> = [];

            const clientRollbackOk: RLSTransactionLocalClient = {
                escapeLiteral: (s) => `'${s}'`,
                query: vi.fn(async (sql: string) => {
                    queries.push(sql);
                    if (sql.startsWith('BEGIN;')) {
                        throw new Error('set_config failed after BEGIN');
                    }
                    return { rows: [] };
                }),
            };

            await expect(
                ExecuteWithTransactionLocalRLSStampForProvider(p, {
                    Statements: ['SELECT 1'],
                    ContextUser: makeUser(),
                    InAmbientTransaction: false,
                    AcquireClient: async () => clientRollbackOk,
                    ReleaseClient: (_c, destroy) => {
                        released.push({ destroy });
                    },
                    RunWork: async () => 'unreachable',
                })
            ).rejects.toThrow('set_config failed after BEGIN');

            expect(queries).toEqual([
                "BEGIN; SELECT fake_stamp('11111111-2222-3333-4444-555555555555');",
                'ROLLBACK',
            ]);
            expect(released).toEqual([{ destroy: false }]);

            // Now simulate ROLLBACK itself failing -> destroyOnError MUST be true!
            const destroyed: boolean[] = [];
            const clientRollbackFails: RLSTransactionLocalClient = {
                escapeLiteral: (s) => `'${s}'`,
                query: vi.fn(async (sql: string) => {
                    if (sql.startsWith('BEGIN;')) throw new Error('boom mid-message');
                    if (sql === 'ROLLBACK') throw new Error('connection dead');
                    return { rows: [] };
                }),
            };
            await expect(
                ExecuteWithTransactionLocalRLSStampForProvider(p, {
                    Statements: ['SELECT 1'],
                    ContextUser: makeUser(),
                    InAmbientTransaction: false,
                    AcquireClient: async () => clientRollbackFails,
                    ReleaseClient: (_c, destroy) => {
                        destroyed.push(destroy);
                    },
                    RunWork: async () => 'unreachable',
                })
            ).rejects.toThrow('boom mid-message');
            expect(destroyed).toEqual([true]);
        });

        it('falls back to sequential BEGIN + StandaloneSQL without escapeLiteral, supports ReadOnly ROLLBACK, and handles ambient transactions without nested BEGIN', async () => {
            const p = new FakeDialectProvider('transaction-local');
            const queries: string[] = [];
            const client: RLSTransactionLocalClient = {
                query: vi.fn(async (sql: string) => {
                    queries.push(sql);
                    return { rows: [] };
                }),
            };

            // ReadOnly + BeforeWorkInTransaction (DescribeStatement pattern)
            await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['SELECT 1'],
                ContextUser: makeUser(),
                InAmbientTransaction: false,
                ReadOnly: true,
                TimeoutMs: 1500,
                BeforeWorkInTransaction: async (c) => {
                    await c.query('SET LOCAL jit = off');
                },
                AcquireClient: async () => client,
                RunWork: async (c) => {
                    await c.query('SELECT * FROM (SELECT 1) _q LIMIT 0');
                },
            });
            expect(queries).toEqual([
                'BEGIN READ ONLY',
                'SET LOCAL statement_timeout = 1500',
                'SELECT fake_stamp($1)',
                'SET LOCAL jit = off',
                'SELECT * FROM (SELECT 1) _q LIMIT 0',
                'ROLLBACK',
            ]);

            // Ambient transaction: no BEGIN/COMMIT
            queries.length = 0;
            await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['UPDATE T SET X = 1'],
                ContextUser: makeUser(),
                InAmbientTransaction: true,
                AcquireClient: async () => client,
                RunWork: async (c) => {
                    await c.query('UPDATE T SET X = 1');
                },
            });
            expect(queries).toEqual(['SELECT fake_stamp($1)', 'UPDATE T SET X = 1']);

            // Ambient transaction clear-only skip stamps EMPTY_RLS_SESSION_STAMP
            p.BuildCalls.length = 0;
            await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['SELECT 1'],
                ContextUser: makeUser(),
                Options: MarkInternalRLSSessionStampSkip({}, 'clear-only'),
                InAmbientTransaction: true,
                AcquireClient: async () => client,
                RunWork: async () => undefined,
            });
            expect(p.BuildCalls).toHaveLength(1);
            expect(p.BuildCalls[0].stamp).toBe(EMPTY_RLS_SESSION_STAMP);
        });

        it('rejects non-wrappable DDL in both single statement and batch unless marked ddl-or-non-tx', async () => {
            const p = new FakeDialectProvider('transaction-local');
            const client: RLSTransactionLocalClient = { query: vi.fn(async () => ({ rows: [] })) };

            await expect(
                ExecuteWithTransactionLocalRLSStampForProvider(p, {
                    Statements: ['SELECT 1', 'VACUUM ANALYZE t'],
                    ContextUser: makeUser(),
                    InAmbientTransaction: false,
                    AcquireClient: async () => client,
                    RunWork: async () => undefined,
                })
            ).rejects.toThrow(/non-transactional DDL/i);

            // Marked ddl-or-non-tx succeeds without wrapping in BEGIN/COMMIT
            await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['VACUUM ANALYZE t'],
                ContextUser: makeUser(),
                Options: MarkInternalRLSSessionStampSkip({}, 'ddl-or-non-tx'),
                InAmbientTransaction: false,
                AcquireClient: async () => client,
                RunWork: async (c) => {
                    await c.query('VACUUM ANALYZE t');
                },
            });
            expect(client.query).toHaveBeenCalledWith('VACUUM ANALYZE t');
        });
    });
});
