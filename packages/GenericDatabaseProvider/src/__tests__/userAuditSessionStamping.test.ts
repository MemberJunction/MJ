import { describe, it, expect, beforeEach } from 'vitest';
import {
    EntityFieldInfo,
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
import { ShouldIncludeFieldInParams } from '../crudSprocFieldRules.js';
import {
    ExecuteWithTransactionLocalRLSStampForProvider,
    PrepareSameBatchRLSStampForProvider,
    type IRLSStampableProvider,
} from '../rlsStampingTemplate.js';
import { NodeAsyncRLSIdentityTracker } from '../NodeAsyncRLSIdentityTracker.js';

function makeUser(id: string = '11111111-2222-3333-4444-555555555555'): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Email: 'alice@example.com',
        Name: 'Alice',
        UserRoles: [{ RoleID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', Role: 'UI' }],
    });
}

class FakeUserAuditProvider implements IRLSStampableProvider {
    public EnableRLSSessionStamping = false;
    public ShouldStampUserAuditOnWrites = true;
    public RLSStampAttachment: RLSStampAttachment;
    public MaxRLSSessionValueLength: number | null = 4000;
    public FullRLSBuildCalls = 0;
    public UserAuditBuildCalls: Array<{ userId: string | null; scope: RLSStampScope }> = [];
    public UnstampedWarnings: string[] = [];

    constructor(attachment: RLSStampAttachment) {
        this.RLSStampAttachment = attachment;
    }

    public ClassifyStatementForRLSStamp(sql: string): RLSStatementClassification {
        const upper = sql.trim().toUpperCase();
        if (upper.startsWith('SAVE TRANSACTION')) return 'tx-control';
        if (upper.startsWith('CREATE VIEW') || upper.startsWith('VACUUM')) return 'non-wrappable-ddl';
        return 'normal';
    }

    public BuildRLSSessionStampSQL(stamp: RLSSessionStamp): RLSStampSQLParts {
        this.FullRLSBuildCalls++;
        if (this.RLSStampAttachment === 'same-batch') {
            return { PrefixSQL: `/*FULL_RLS:${stamp.UserID ?? 'NULL'}*/\n`, Parameters: [{ Name: '__mj_rls_user_id', Value: stamp.UserID }] };
        }
        return {
            StandaloneSQL: 'SELECT full_rls_stamp($1)',
            StandaloneParams: [stamp.UserID ?? '', true],
            FoldedBeginAndStampSQL: (esc) => `BEGIN; SELECT full_rls_stamp(${esc(stamp.UserID ?? '')});`,
        };
    }

    public BuildUserAuditSessionStampSQL(userId: string | null, scope: RLSStampScope): RLSStampSQLParts {
        this.UserAuditBuildCalls.push({ userId, scope });
        if (this.RLSStampAttachment === 'same-batch') {
            return {
                PrefixSQL: `/*AUDIT_SET:${userId ?? 'NULL'}*/\n`,
                SuffixSQL: `\n/*AUDIT_CLEAR:NULL*/`,
                Parameters: [{ Name: '__mj_rls_user_id', Value: userId }],
            };
        }
        return {
            StandaloneSQL: `SELECT set_config('mj.user_id', $1, $2)`,
            StandaloneParams: [userId ?? '', true],
            FoldedBeginAndStampSQL: (esc) => `BEGIN; SELECT set_config('mj.user_id', ${esc(userId ?? '')}, true);`,
        };
    }

    public ResolveRLSSessionStamp(contextUser: UserInfo | null | undefined, callerLabel?: string): RLSSessionStamp {
        return RLSSessionContext.Instance.ResolveStampForExecution(contextUser, {
            callerLabel,
            onUnstamped: (label) => this.UnstampedWarnings.push(label),
        });
    }

    public ResolveUserAuditUserID(contextUser: UserInfo | null | undefined): string | null {
        return RLSSessionContext.Instance.ResolveStampForExecution(contextUser, {
            allowAmbientFallback: true,
        }).UserID;
    }
}

describe('CRUD sproc field rules — user-audit exclusion', () => {
    it('excludes __mj_CreatedByUserID and __mj_UpdatedByUserID from CRUD sproc parameters', () => {
        const createdBy = new EntityFieldInfo({
            Name: '__mj_CreatedByUserID',
            IsVirtual: false,
            IsPrimaryKey: false,
            AllowUpdateAPI: true,
        });
        const updatedBy = new EntityFieldInfo({
            Name: '__mj_UpdatedByUserID',
            IsVirtual: false,
            IsPrimaryKey: false,
            AllowUpdateAPI: false,
        });

        expect(ShouldIncludeFieldInParams(createdBy, 'create')).toBe(false);
        expect(ShouldIncludeFieldInParams(createdBy, 'update')).toBe(false);
        expect(ShouldIncludeFieldInParams(createdBy, 'delete')).toBe(false);
        expect(ShouldIncludeFieldInParams(updatedBy, 'create')).toBe(false);
        expect(ShouldIncludeFieldInParams(updatedBy, 'update')).toBe(false);
        expect(ShouldIncludeFieldInParams(updatedBy, 'delete')).toBe(false);
    });
});

describe('Lightweight write-path user-audit stamping when rlsEnforcement.mode === off', () => {
    beforeEach(() => {
        RLSSessionContext.Instance.SetTracker(new NodeAsyncRLSIdentityTracker());
    });

    describe('same-batch (SQL Server model)', () => {
        it('incurs zero overhead on read queries when EnableRLSSessionStamping is false', () => {
            const p = new FakeUserAuditProvider('same-batch');
            const res = PrepareSameBatchRLSStampForProvider(p, 'SELECT * FROM __mj.vwUsers', makeUser(), { isMutation: false });
            expect(res).toEqual({ SQL: 'SELECT * FROM __mj.vwUsers', Parameters: [], Stamped: false });
            expect(p.UserAuditBuildCalls).toHaveLength(0);
            expect(p.FullRLSBuildCalls).toBe(0);
        });

        it('incurs zero overhead on writes when ShouldStampUserAuditOnWrites is false', () => {
            const p = new FakeUserAuditProvider('same-batch');
            p.ShouldStampUserAuditOnWrites = false;
            const res = PrepareSameBatchRLSStampForProvider(p, 'EXEC spCreateFoo', makeUser(), { isMutation: true });
            expect(res.Stamped).toBe(false);
            expect(p.UserAuditBuildCalls).toHaveLength(0);
        });

        it('stamps mj.user_id with statement scope and appends pool-safety NULL reset on standalone writes with user', () => {
            const p = new FakeUserAuditProvider('same-batch');
            const alice = makeUser('11111111-1111-4111-8111-111111111111');
            const res = PrepareSameBatchRLSStampForProvider(p, 'EXEC spCreateFoo', alice, { isMutation: true }, false);
            expect(res.Stamped).toBe(true);
            expect(res.SQL).toBe(`/*AUDIT_SET:${alice.ID}*/\nEXEC spCreateFoo\n/*AUDIT_CLEAR:NULL*/`);
            expect(res.Parameters).toEqual([{ Name: '__mj_rls_user_id', Value: alice.ID }]);
            expect(p.UserAuditBuildCalls).toEqual([{ userId: alice.ID, scope: 'statement' }]);
            expect(p.UnstampedWarnings).toEqual([]);
        });

        it('explicitly stamps NULL when contextUser is absent so pooled connections cannot leak prior user ID', () => {
            const p = new FakeUserAuditProvider('same-batch');
            const res = PrepareSameBatchRLSStampForProvider(p, 'EXEC spUpdateFoo', undefined, { isMutation: true }, false);
            expect(res.Stamped).toBe(true);
            expect(res.SQL).toBe('/*AUDIT_SET:NULL*/\nEXEC spUpdateFoo');
            expect(res.Parameters).toEqual([{ Name: '__mj_rls_user_id', Value: null }]);
            expect(p.UnstampedWarnings).toEqual([]);
        });

        it('stamps inside write transactions with transaction-local scope (no post-clear suffix) and skips tx-control / batch-first DDL', () => {
            const p = new FakeUserAuditProvider('same-batch');
            const alice = makeUser('11111111-1111-4111-8111-111111111111');

            const txWrite = PrepareSameBatchRLSStampForProvider(p, 'UPDATE Foo SET A = 1', alice, {}, true);
            expect(txWrite.Stamped).toBe(true);
            expect(txWrite.SQL).toBe(`/*AUDIT_SET:${alice.ID}*/\nUPDATE Foo SET A = 1`);
            expect(p.UserAuditBuildCalls).toEqual([{ userId: alice.ID, scope: 'transaction-local' }]);

            const savepoint = PrepareSameBatchRLSStampForProvider(p, 'SAVE TRANSACTION sp1', alice, {}, true);
            expect(savepoint.Stamped).toBe(false);

            const ddl = PrepareSameBatchRLSStampForProvider(p, 'CREATE VIEW vwFoo AS SELECT 1', alice, { isMutation: true }, false);
            expect(ddl.Stamped).toBe(false);
        });

        it('uses ambient AsyncLocalStorage user when explicit contextUser is omitted', () => {
            const p = new FakeUserAuditProvider('same-batch');
            const alice = makeUser('22222222-2222-4222-8222-222222222222');
            RLSSessionContext.Instance.RunWithUser(alice, () => {
                const res = PrepareSameBatchRLSStampForProvider(p, 'EXEC spCreateFoo', undefined, { isMutation: true }, false);
                expect(res.Stamped).toBe(true);
                expect(res.Parameters).toEqual([{ Name: '__mj_rls_user_id', Value: alice.ID }]);
            });
        });

        it('defers to full RLS stamping when EnableRLSSessionStamping is true', () => {
            const p = new FakeUserAuditProvider('same-batch');
            p.EnableRLSSessionStamping = true;
            const alice = makeUser('11111111-1111-4111-8111-111111111111');
            const res = PrepareSameBatchRLSStampForProvider(p, 'EXEC spCreateFoo', alice, { isMutation: true }, false);
            expect(res.Stamped).toBe(true);
            expect(res.SQL).toContain('/*FULL_RLS:');
            expect(p.FullRLSBuildCalls).toBe(1);
            expect(p.UserAuditBuildCalls).toHaveLength(0);
        });

        it('skips stamping when options.stampUserAudit is explicitly false (non-audited entity Save/Delete)', () => {
            const p = new FakeUserAuditProvider('same-batch');
            const alice = makeUser('11111111-1111-4111-8111-111111111111');
            const res = PrepareSameBatchRLSStampForProvider(
                p,
                'EXEC spUpdateNonAuditedEntity',
                alice,
                { isMutation: true, stampUserAudit: false },
                false
            );
            expect(res).toEqual({ SQL: 'EXEC spUpdateNonAuditedEntity', Parameters: [], Stamped: false });
            expect(p.UserAuditBuildCalls).toHaveLength(0);
        });

        it('stamps raw SQL writes (UPDATE/INSERT/DELETE) even when caller omits isMutation: true', () => {
            const p = new FakeUserAuditProvider('same-batch');
            const alice = makeUser('44444444-4444-4444-8444-444444444444');
            const res = PrepareSameBatchRLSStampForProvider(
                p,
                'UPDATE [dbo].[AuditedItem] SET [Title] = @p0 WHERE [ID] = @p1',
                alice,
                { description: 'maintenance action without isMutation' },
                false
            );
            expect(res.Stamped).toBe(true);
            expect(res.Parameters).toEqual([{ Name: '__mj_rls_user_id', Value: alice.ID }]);
            expect(res.SQL).toContain(`/*AUDIT_SET:${alice.ID}*/`);
        });
    });

    describe('transaction-local (PostgreSQL model)', () => {
        function makeClient() {
            const log: Array<{ sql: string; params?: Array<string | boolean> }> = [];
            const client: RLSTransactionLocalClient = {
                escapeLiteral: (s: string) => `'${s.replace(/'/g, "''")}'`,
                query: async (sql: string, params?: Array<string | boolean>) => {
                    log.push({ sql, params });
                    return { rows: [] };
                },
            };
            return { client, log };
        }

        it('incurs zero transaction or set_config overhead on read queries', async () => {
            const p = new FakeUserAuditProvider('transaction-local');
            const { client, log } = makeClient();
            const result = await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['SELECT * FROM __mj."User"'],
                ContextUser: makeUser(),
                Options: { isMutation: false },
                InAmbientTransaction: false,
                AcquireClient: async () => client,
                RunWork: async (c) => {
                    await c.query('SELECT 1');
                    return 'ok';
                },
            });
            expect(result).toBe('ok');
            expect(log).toEqual([{ sql: 'SELECT 1', params: undefined }]);
            expect(p.UserAuditBuildCalls).toHaveLength(0);
        });

        it('wraps standalone mutation in folded BEGIN + set_config(mj.user_id, ..., true) + COMMIT', async () => {
            const p = new FakeUserAuditProvider('transaction-local');
            const { client, log } = makeClient();
            const alice = makeUser('33333333-3333-4333-8333-333333333333');
            await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['SELECT * FROM __mj.fn_create_foo($1)'],
                ContextUser: alice,
                Options: { isMutation: true },
                InAmbientTransaction: false,
                AcquireClient: async () => client,
                RunWork: async (c) => {
                    await c.query('SELECT * FROM __mj.fn_create_foo($1)');
                },
            });
            expect(log.map(e => e.sql)).toEqual([
                `BEGIN; SELECT set_config('mj.user_id', '${alice.ID}', true);`,
                'SELECT * FROM __mj.fn_create_foo($1)',
                'COMMIT',
            ]);
            expect(p.FullRLSBuildCalls).toBe(0);
        });

        it('incurs zero BEGIN/COMMIT or set_config overhead when options.stampUserAudit is explicitly false', async () => {
            const p = new FakeUserAuditProvider('transaction-local');
            const { client, log } = makeClient();
            const alice = makeUser('33333333-3333-4333-8333-333333333333');
            await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['SELECT * FROM __mj.fn_update_non_audited($1)'],
                ContextUser: alice,
                Options: { isMutation: true, stampUserAudit: false },
                InAmbientTransaction: false,
                AcquireClient: async () => client,
                RunWork: async (c) => {
                    await c.query('SELECT * FROM __mj.fn_update_non_audited($1)');
                },
            });
            expect(log.map(e => e.sql)).toEqual(['SELECT * FROM __mj.fn_update_non_audited($1)']);
            expect(p.UserAuditBuildCalls).toHaveLength(0);
        });

        it('stamps raw SQL UPDATE/INSERT even when caller omits isMutation: true', async () => {
            const p = new FakeUserAuditProvider('transaction-local');
            const { client, log } = makeClient();
            const alice = makeUser('55555555-5555-4555-8555-555555555555');
            await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['UPDATE app."AuditedItem" SET "Title" = $1'],
                ContextUser: alice,
                Options: { description: 'raw action update' },
                InAmbientTransaction: false,
                AcquireClient: async () => client,
                RunWork: async (c) => {
                    await c.query('UPDATE app."AuditedItem" SET "Title" = $1');
                },
            });
            expect(log.map(e => e.sql)).toEqual([
                `BEGIN; SELECT set_config('mj.user_id', '${alice.ID}', true);`,
                'UPDATE app."AuditedItem" SET "Title" = $1',
                'COMMIT',
            ]);
        });

        it('stamps empty string when contextUser is absent inside ambient transaction so prior user cannot leak', async () => {
            const p = new FakeUserAuditProvider('transaction-local');
            const { client, log } = makeClient();
            await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['UPDATE __mj."Foo" SET "Name" = $1'],
                ContextUser: undefined,
                Options: { isMutation: true },
                InAmbientTransaction: true,
                AcquireClient: async () => client,
                RunWork: async (c) => {
                    await c.query('UPDATE __mj."Foo" SET "Name" = $1');
                },
            });
            expect(log).toEqual([
                { sql: `SELECT set_config('mj.user_id', $1, $2)`, params: ['', true] },
                { sql: 'UPDATE __mj."Foo" SET "Name" = $1', params: undefined },
            ]);
        });

        it('skips non-wrappable DDL cleanly without throwing when RLS is off', async () => {
            const p = new FakeUserAuditProvider('transaction-local');
            const { client, log } = makeClient();
            await ExecuteWithTransactionLocalRLSStampForProvider(p, {
                Statements: ['VACUUM ANALYZE __mj."Foo"'],
                ContextUser: makeUser(),
                Options: MarkInternalRLSSessionStampSkip({ isMutation: true }, 'ddl-or-non-tx'),
                InAmbientTransaction: false,
                AcquireClient: async () => client,
                RunWork: async (c) => {
                    await c.query('VACUUM ANALYZE __mj."Foo"');
                },
            });
            expect(log).toEqual([{ sql: 'VACUUM ANALYZE __mj."Foo"', params: undefined }]);
        });
    });
});
