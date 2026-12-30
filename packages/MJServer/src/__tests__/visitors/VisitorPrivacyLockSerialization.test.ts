/**
 * Failing-first regression tests for Opus Round 5 Med #5 & Low #15:
 * - Standardizes the canonical transaction-scoped visitor privacy lock key (`mj:visitor-privacy:<id>`)
 *   across BOTH `CoreVisitorService.eraseVisitorCluster` and `SplitTestEngine.acquireVisitorPrivacyLock`.
 * - Verifies strict mutual exclusion under READ COMMITTED MVCC semantics on BOTH PostgreSQL and SQL Server:
 *   1. When erasure holds the lock (paused after anonymizing events, before commit), a concurrent
 *      `SplitTestEngine.RecordExposure` blocks until erasure commits, then sees `IsErased === true`
 *      and inserts ZERO PII-bearing `EngagementEvent`s.
 *   2. When exposure holds the lock (paused after inserting `EngagementEvent`, before commit), a concurrent
 *      `CoreVisitorService.ForgetVisitor` blocks until exposure commits, then anonymizes the newly
 *      committed exposure event too.
 * - Verifies deterministic ascending cluster lock ordering, PostgreSQL `SET LOCAL lock_timeout = '30000ms'`,
 *   and SQL Server `sp_getapplock` `SELECT @rc AS LockResult;` fail-closed handling in `CoreVisitorService`.
 */
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    EntityInfo,
    ProviderType,
    UserInfo,
    type BaseEntity,
    type CompositeKey,
    type EntitySaveOptions,
    type EntityTransactionScope,
    type IMetadataProvider,
    type IRunViewProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { SplitTestEngine } from '@memberjunction/split-tests';
import { CoreVisitorService, HashVisitorKey } from '../../visitors/CoreVisitorService.js';

interface Deferred {
    Promise: Promise<void>;
    Resolve: () => void;
}

function createDeferred(): Deferred {
    let resolveFn: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
        resolveFn = resolve;
    });
    return { Promise: promise, Resolve: resolveFn };
}

type SqlDialect = 'postgresql' | 'sqlserver';

interface SharedRow {
    ID: string;
    [key: string]: unknown;
}

interface RecordedSqlStatement {
    Connection: string;
    SQL: string;
    Params: unknown[];
}

interface LockWaiter {
    TxId: number;
    Resolve: () => void;
}

interface LockEntry {
    OwnerTxId: number;
    Queue: LockWaiter[];
}

/**
 * In-memory transaction-scoped advisory/app-lock table modeling PostgreSQL `pg_advisory_xact_lock`
 * and SQL Server `sp_getapplock @LockOwner = 'Transaction'`. Locks are re-entrant within the same
 * transaction and strictly mutually exclusive across different transactions until `Commit` / `Rollback`.
 */
class TransactionScopedLockTable {
    private readonly locks = new Map<string, LockEntry>();
    private readonly txLocks = new Map<number, Set<string>>();

    public async Acquire(
        txId: number,
        resourceKey: string,
        onWait?: (resourceKey: string) => void,
    ): Promise<void> {
        const existing = this.locks.get(resourceKey);
        if (!existing) {
            this.locks.set(resourceKey, { OwnerTxId: txId, Queue: [] });
            this.recordTxLock(txId, resourceKey);
            return;
        }
        if (existing.OwnerTxId === txId) {
            return;
        }
        onWait?.(resourceKey);
        await new Promise<void>((resolve) => {
            existing.Queue.push({ TxId: txId, Resolve: resolve });
        });
        this.recordTxLock(txId, resourceKey);
    }

    public ReleaseAll(txId: number): void {
        const held = this.txLocks.get(txId);
        if (!held) {
            return;
        }
        this.txLocks.delete(txId);
        for (const resourceKey of held) {
            const entry = this.locks.get(resourceKey);
            if (!entry || entry.OwnerTxId !== txId) {
                continue;
            }
            const next = entry.Queue.shift();
            if (next) {
                entry.OwnerTxId = next.TxId;
                next.Resolve();
            } else {
                this.locks.delete(resourceKey);
            }
        }
    }

    private recordTxLock(txId: number, resourceKey: string): void {
        let set = this.txLocks.get(txId);
        if (!set) {
            set = new Set<string>();
            this.txLocks.set(txId, set);
        }
        set.add(resourceKey);
    }
}

interface TxOverlay {
    TxId: number;
    Upserts: Map<string, Map<string, SharedRow>>;
}

interface SharedDbHooks {
    OnAfterAnonymizeEvents?: (connection: string) => Promise<void>;
    OnAfterExposureEventSave?: (connection: string) => Promise<void>;
    OnLockWait?: (connection: string, resourceKey: string) => void;
    OnSql?: (connection: string, sql: string, params: unknown[]) => Promise<void> | void;
    ForceSqlServerLockResult?: number | null | undefined;
    ForcePgLockError?: Error;
    OmitSqlServerLockRow?: boolean;
}

class SharedMvccDatabase {
    public readonly CommittedTables = new Map<string, SharedRow[]>([
        ['MJ: Visitors', []],
        ['MJ: Engagement Events', []],
        ['MJ: Jurisdictions', []],
        ['MJ: Split Tests', []],
        ['MJ: Split Test Variants', []],
        ['MJ: Split Test Assignments', []],
    ]);
    public readonly LockTable = new TransactionScopedLockTable();
    public readonly SqlLog: RecordedSqlStatement[] = [];
    public readonly EventOrder: string[] = [];
    private nextTxId = 1;

    public constructor(
        public readonly Dialect: SqlDialect,
        public readonly Hooks: SharedDbHooks = {},
    ) {}

    public AllocateTxId(): number {
        return this.nextTxId++;
    }

    public InsertCommitted(entityName: string, row: SharedRow): void {
        const list = this.CommittedTables.get(entityName) ?? [];
        list.push({ ...row });
        this.CommittedTables.set(entityName, list);
    }

    public ReadVisibleRows(entityName: string, tx: TxOverlay | null): SharedRow[] {
        const committed = this.CommittedTables.get(entityName) ?? [];
        const overlay = tx?.Upserts.get(entityName);
        if (!overlay || overlay.size === 0) {
            return committed.map((r) => ({ ...r }));
        }
        const merged = new Map<string, SharedRow>();
        for (const r of committed) {
            merged.set(r.ID.toLowerCase(), { ...r });
        }
        for (const [key, r] of overlay) {
            merged.set(key, { ...r });
        }
        return Array.from(merged.values());
    }

    public WriteRow(entityName: string, row: SharedRow, tx: TxOverlay | null): void {
        if (tx) {
            let tableOverlay = tx.Upserts.get(entityName);
            if (!tableOverlay) {
                tableOverlay = new Map<string, SharedRow>();
                tx.Upserts.set(entityName, tableOverlay);
            }
            tableOverlay.set(row.ID.toLowerCase(), { ...row });
            return;
        }
        const list = this.CommittedTables.get(entityName) ?? [];
        const idx = list.findIndex((r) => UUIDsEqual(r.ID, row.ID));
        if (idx >= 0) {
            list[idx] = { ...row };
        } else {
            list.push({ ...row });
        }
        this.CommittedTables.set(entityName, list);
    }

    public CommitTx(tx: TxOverlay): void {
        for (const [entityName, rows] of tx.Upserts) {
            for (const row of rows.values()) {
                this.WriteRow(entityName, row, null);
            }
        }
        this.LockTable.ReleaseAll(tx.TxId);
    }

    public RollbackTx(tx: TxOverlay): void {
        tx.Upserts.clear();
        this.LockTable.ReleaseAll(tx.TxId);
    }
}

function matchesFilter(row: SharedRow, filter: string | undefined): boolean {
    if (!filter || !filter.trim()) {
        return true;
    }
    const parts = filter.trim().split(/\s+AND\s+/i);
    for (const part of parts) {
        const trimmed = part.trim();
        const inMatch = trimmed.match(/^([A-Za-z0-9_]+)\s+IN\s*\(([^)]+)\)$/i);
        if (inMatch) {
            const values = inMatch[2]
                .split(',')
                .map((v) => v.trim().replace(/^'|'$/g, '').toLowerCase());
            const actual = String(row[inMatch[1]] ?? '').toLowerCase();
            if (!values.includes(actual)) {
                return false;
            }
            continue;
        }
        const eqMatch = trimmed.match(/^([A-Za-z0-9_]+)\s*=\s*'([^']*)'$/i);
        if (eqMatch) {
            const actual = String(row[eqMatch[1]] ?? '').toLowerCase();
            if (actual !== eqMatch[2].toLowerCase()) {
                return false;
            }
        }
    }
    return true;
}

function buildEntities(): EntityInfo[] {
    const devRoleId = 'role-developer';
    const allowAllPerms = [
        {
            ID: 'perm-dev',
            EntityID: '41075ba5-738e-4d08-b910-cbdf6f97ce2a',
            RoleID: devRoleId,
            RoleName: 'Developer',
            Type: 'Allow',
            CanRead: true,
            CanCreate: true,
            CanUpdate: true,
            CanDelete: true,
        },
    ];
    return [
        new EntityInfo({
            ID: '30000000-0000-0000-0000-000000000001',
            Name: 'MJ: Visitors',
            SchemaName: '__mj',
            BaseTable: 'Visitor',
            BaseView: 'vwVisitors',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            EntityFields: [{ ID: 'f-v1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        }),
        new EntityInfo({
            ID: '41075ba5-738e-4d08-b910-cbdf6f97ce2a',
            Name: 'MJ: Engagement Events',
            SchemaName: '__mj',
            BaseTable: 'EngagementEvent',
            BaseView: 'vwEngagementEvents',
            IncludeInAPI: true,
            AllowCreateAPI: false,
            AllowUpdateAPI: false,
            AllowDeleteAPI: false,
            EntityFields: [
                { ID: 'f-e1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
                { ID: 'f-e2', Name: 'EventType', Type: 'nvarchar', IsPrimaryKey: false, AllowsNull: false },
                { ID: 'f-e3', Name: 'Channel', Type: 'nvarchar', IsPrimaryKey: false, AllowsNull: false },
                { ID: 'f-e4', Name: 'OccurredAt', Type: 'datetimeoffset', IsPrimaryKey: false, AllowsNull: false },
            ],
            EntityPermissions: allowAllPerms,
        }),
        new EntityInfo({
            ID: '30000000-0000-0000-0000-000000000003',
            Name: 'MJ: Jurisdictions',
            SchemaName: '__mj',
            BaseTable: 'Jurisdiction',
            EntityFields: [{ ID: 'f-j1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        }),
        new EntityInfo({
            ID: '30000000-0000-0000-0000-000000000004',
            Name: 'MJ: Split Tests',
            SchemaName: '__mj',
            BaseTable: 'SplitTest',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            EntityFields: [{ ID: 'f-st1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        }),
        new EntityInfo({
            ID: '30000000-0000-0000-0000-000000000005',
            Name: 'MJ: Split Test Variants',
            SchemaName: '__mj',
            BaseTable: 'SplitTestVariant',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            EntityFields: [{ ID: 'f-sv1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        }),
        new EntityInfo({
            ID: '30000000-0000-0000-0000-000000000006',
            Name: 'MJ: Split Test Assignments',
            SchemaName: '__mj',
            BaseTable: 'SplitTestAssignment',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            EntityFields: [{ ID: 'f-sa1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
        }),
    ];
}

function createDeveloperUser(): UserInfo {
    const id = '90000000-0000-4000-8000-000000000001';
    return new UserInfo(undefined, {
        ID: id,
        Name: 'Developer',
        Email: 'dev@example.com',
        IsActive: true,
        Type: 'Owner',
        UserRoles: [{ ID: 'ur-1', UserID: id, RoleID: 'role-developer', Role: 'Developer' }],
    });
}

interface ConnectionProvider extends IMetadataProvider, Omit<IRunViewProvider, 'Config'> {
    PlatformKey: SqlDialect;
    ProviderType: ProviderType;
    SupportsEntityTransactions: boolean;
    readonly IsCallerInTransaction: boolean;
    readonly TransactionDepth: number;
    QuoteSchemaAndView(schema: string, table: string): string;
    QuoteIdentifier(name: string): string;
    BuildParameterPlaceholder(index: number): string;
    BeginEntityTransaction(): Promise<EntityTransactionScope>;
    ExecuteSQL<T = Record<string, unknown>>(
        sql: string,
        params?: unknown[],
        opts?: { isMutation?: boolean },
        contextUser?: UserInfo,
    ): Promise<T[]>;
    WasRolledBack(): boolean;
    WasCommitted(): boolean;
}

function createConnectionProvider(db: SharedMvccDatabase, connectionName: string, user: UserInfo): ConnectionProvider {
    const entities = buildEntities();
    let activeTx: TxOverlay | null = null;
    let txDepth = 0;
    let committed = false;
    let rolledBack = false;

    const createEntityProxy = (entityName: string, initial: SharedRow): Record<string, unknown> => {
        const state: SharedRow = { ...initial };
        const entityInfo = entities.find((e) => e.Name.toLowerCase() === entityName.toLowerCase());
        const host: Record<string, unknown> = {
            EntityInfo: entityInfo,
            LatestResult: { CompleteMessage: '' },
            NewRecord: () => {
                if (!state.ID) {
                    state.ID = crypto.randomUUID();
                }
            },
            Load: async (id: string | CompositeKey): Promise<boolean> => {
                const targetId = typeof id === 'string' ? id : String(id.KeyValuePairs[0]?.Value ?? '');
                const found = db.ReadVisibleRows(entityName, activeTx).find((r) => UUIDsEqual(r.ID, targetId));
                if (!found) {
                    return false;
                }
                Object.assign(state, found);
                return true;
            },
            LoadFromData: async (data: Record<string, unknown>): Promise<boolean> => {
                Object.assign(state, data);
                return true;
            },
            Save: async (_saveOpts?: EntitySaveOptions): Promise<boolean> => {
                if (!state.ID) {
                    state.ID = crypto.randomUUID();
                }
                db.EventOrder.push(`${connectionName}:save:${entityName}:${state.ID.toLowerCase()}`);
                db.WriteRow(entityName, state, activeTx);
                if (entityName === 'MJ: Engagement Events' && db.Hooks.OnAfterExposureEventSave) {
                    await db.Hooks.OnAfterExposureEventSave(connectionName);
                }
                return true;
            },
        };
        return new Proxy(host, {
            get: (target, prop: string) => (prop in target ? target[prop] : (state[prop] ?? null)),
            set: (target, prop: string, value: unknown) => {
                if (prop in target) {
                    target[prop] = value;
                } else {
                    state[prop] = value;
                }
                return true;
            },
        });
    };

    const provider: Partial<ConnectionProvider> = {
        Entities: entities,
        CurrentUser: user,
        PlatformKey: db.Dialect,
        ProviderType: ProviderType.Database,
        SupportsEntityTransactions: true,
        get IsCallerInTransaction(): boolean {
            return txDepth > 0;
        },
        get TransactionDepth(): number {
            return txDepth;
        },
        WasCommitted: () => committed,
        WasRolledBack: () => rolledBack,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        QuoteSchemaAndView: (schema: string, table: string) =>
            db.Dialect === 'postgresql' ? `"${schema}"."${table}"` : `[${schema}].[${table}]`,
        QuoteIdentifier: (col: string) => (db.Dialect === 'postgresql' ? `"${col}"` : `[${col}]`),
        BuildParameterPlaceholder: (idx: number) => (db.Dialect === 'postgresql' ? `$${idx + 1}` : `@p${idx}`),
        BeginEntityTransaction: async (): Promise<EntityTransactionScope> => {
            const isNested = txDepth > 0;
            txDepth++;
            if (!isNested) {
                activeTx = { TxId: db.AllocateTxId(), Upserts: new Map() };
            }
            const scopedTx = activeTx!;
            return {
                IsNested: isNested,
                Commit: async () => {
                    txDepth = Math.max(0, txDepth - 1);
                    if (!isNested) {
                        db.EventOrder.push(`${connectionName}:commit`);
                        db.CommitTx(scopedTx);
                        activeTx = null;
                        committed = true;
                    }
                },
                Rollback: async () => {
                    txDepth = Math.max(0, txDepth - 1);
                    if (!isNested) {
                        db.EventOrder.push(`${connectionName}:rollback`);
                        db.RollbackTx(scopedTx);
                        activeTx = null;
                        rolledBack = true;
                    }
                },
            };
        },
        GetEntityObject: async <T extends BaseEntity>(entityName: string): Promise<T> =>
            createEntityProxy(entityName, { ID: '' }) as unknown as T,
        RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
            const extraFilter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : undefined;
            const rows = db
                .ReadVisibleRows(params.EntityName ?? '', activeTx)
                .filter((r) => matchesFilter(r, extraFilter));
            const sliced = params.MaxRows ? rows.slice(0, params.MaxRows) : rows;
            const results =
                params.ResultType === 'entity_object'
                    ? sliced.map((r) => createEntityProxy(params.EntityName ?? '', r) as unknown as T)
                    : sliced.map((r) => ({ ...r }) as unknown as T);
            return {
                Success: true,
                Results: results,
                UserViewRunID: '',
                RowCount: results.length,
                TotalRowCount: results.length,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        },
        RunViews: async <T>(list: RunViewParams[]): Promise<RunViewResult<T>[]> =>
            Promise.all(list.map((p) => provider.RunView!<T>(p))),
        ExecuteSQL: async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => {
            db.SqlLog.push({ Connection: connectionName, SQL: sql, Params: [...params] });
            if (db.Hooks.OnSql) {
                await db.Hooks.OnSql(connectionName, sql, params);
            }
            if (sql.includes('pg_advisory_xact_lock')) {
                if (db.Hooks.ForcePgLockError) {
                    throw db.Hooks.ForcePgLockError;
                }
                const resourceKey = String(params[0] ?? '');
                if (activeTx) {
                    await db.LockTable.Acquire(activeTx.TxId, resourceKey, (key) => {
                        db.EventOrder.push(`${connectionName}:lock-wait:${key}`);
                        db.Hooks.OnLockWait?.(connectionName, key);
                    });
                }
                db.EventOrder.push(`${connectionName}:lock-acquired:${resourceKey}`);
                return [] as T[];
            }
            if (sql.includes('sp_getapplock')) {
                if (db.Hooks.OmitSqlServerLockRow) {
                    return [] as T[];
                }
                if (db.Hooks.ForceSqlServerLockResult !== undefined) {
                    return [{ LockResult: db.Hooks.ForceSqlServerLockResult } as unknown as T];
                }
                const resourceKey = String(params[0] ?? '');
                if (activeTx) {
                    await db.LockTable.Acquire(activeTx.TxId, resourceKey, (key) => {
                        db.EventOrder.push(`${connectionName}:lock-wait:${key}`);
                        db.Hooks.OnLockWait?.(connectionName, key);
                    });
                }
                db.EventOrder.push(`${connectionName}:lock-acquired:${resourceKey}`);
                return [{ LockResult: 0 } as unknown as T];
            }
            if (sql.includes('SET local lock_timeout')) {
                return [] as T[];
            }
            if (sql.includes('EngagementEvent')) {
                db.EventOrder.push(`${connectionName}:anonymize-events`);
                const targetIds = params.map((p) => String(p).toLowerCase());
                const visible = db.ReadVisibleRows('MJ: Engagement Events', activeTx);
                let updated = 0;
                for (const ev of visible) {
                    if (ev.VisitorID && targetIds.includes(String(ev.VisitorID).toLowerCase())) {
                        const scrubbed: SharedRow = {
                            ...ev,
                            PrincipalEntityID: null,
                            PrincipalRecordID: null,
                            Properties: null,
                            SessionID: null,
                            ClickID: null,
                        };
                        db.WriteRow('MJ: Engagement Events', scrubbed, activeTx);
                        updated++;
                    }
                }
                if (db.Hooks.OnAfterAnonymizeEvents) {
                    await db.Hooks.OnAfterAnonymizeEvents(connectionName);
                }
                return [{ UpdatedCount: updated } as unknown as T];
            }
            return [] as T[];
        },
    };

    return provider as ConnectionProvider;
}

function seedSplitTestAndVisitor(db: SharedMvccDatabase, visitorId: string): { AssignmentID: string } {
    const splitTestId = '30000000-0000-4000-8000-000000000001';
    const variantId = '30000000-0000-4000-8000-000000000002';
    const assignmentId = '30000000-0000-4000-8000-000000000003';
    db.InsertCommitted('MJ: Visitors', {
        ID: visitorId,
        VisitorKeyHash: HashVisitorKey(`key-${visitorId}`),
        IdentityConfidence: 'Anonymous',
        TrackingConsentState: 'Granted',
        MergedIntoVisitorID: null,
        JurisdictionID: null,
        Configuration: null,
        IsErased: false,
    });
    db.InsertCommitted('MJ: Split Tests', {
        ID: splitTestId,
        Name: 'Privacy Lock Race Test',
        Slug: 'privacy-lock-race-test',
        Status: 'Running',
        TargetKind: 'Web',
        AllocationMode: 'Percentage',
        PartitionStrategy: 'Random',
        HoldoutPct: 0,
        HashSalt: 'test-salt',
    });
    db.InsertCommitted('MJ: Split Test Variants', {
        ID: variantId,
        SplitTestID: splitTestId,
        VariantKey: 'treatment',
        Name: 'Treatment',
        IsControl: false,
        IsHoldout: false,
        TrafficWeight: 100,
        Sequence: 1,
    });
    db.InsertCommitted('MJ: Split Test Assignments', {
        ID: assignmentId,
        SplitTestID: splitTestId,
        SplitTestVariantID: variantId,
        SubjectKind: 'Visitor',
        SubjectKey: `v:${visitorId}`,
        EntityID: null,
        RecordID: null,
        VisitorID: visitorId,
        AssignedAt: new Date('2026-12-28T00:00:00.000Z'),
        FirstExposedAt: null,
        LastExposedAt: null,
        ExposureCount: 0,
    });
    return { AssignmentID: assignmentId };
}

describe('Opus Round 5 Med #5 & Low #15 — shared mj:visitor-privacy lock between CoreVisitorService & SplitTestEngine', () => {
    for (const dialect of ['postgresql', 'sqlserver'] as const) {
        it(`${dialect}: serializes ForgetVisitor (paused after anonymization, before commit) against concurrent SplitTestEngine.RecordExposure so zero un-erased PII survives`, async () => {
            const visitorId = '42000000-0000-4000-8000-0000000000d1';
            const erasureReachedPostAnonymize = createDeferred();
            const allowErasureCommit = createDeferred();
            const exposureBlockedOnLock = createDeferred();

            const db = new SharedMvccDatabase(dialect, {
                OnAfterAnonymizeEvents: async (conn) => {
                    if (conn === 'erasure') {
                        erasureReachedPostAnonymize.Resolve();
                        await allowErasureCommit.Promise;
                    }
                },
                OnLockWait: (conn, key) => {
                    if (conn === 'exposure' && key === `mj:visitor-privacy:${visitorId}`) {
                        exposureBlockedOnLock.Resolve();
                    }
                },
            });
            const { AssignmentID } = seedSplitTestAndVisitor(db, visitorId);
            const user = createDeveloperUser();
            const erasureProvider = createConnectionProvider(db, 'erasure', user);
            const exposureProvider = createConnectionProvider(db, 'exposure', user);

            // Start erasure and pause right AFTER anonymizing EngagementEvents, BEFORE COMMIT.
            const erasurePromise = CoreVisitorService.Instance.ForgetVisitor(
                { VisitorID: visitorId },
                user,
                erasureProvider,
            );
            await erasureReachedPostAnonymize.Promise;

            // Launch concurrent exposure while erasure transaction is still uncommitted!
            const exposurePromise = SplitTestEngine.Instance.RecordExposure(
                { AssignmentID, Channel: 'Web', Properties: { email: 'must-not-leak@example.com' } },
                { Provider: exposureProvider, ContextUser: user },
            );

            // Wait for exposure to block on the canonical privacy lock (or time out quickly if it failed to block)
            const blockedOrTimedOut = await Promise.race([
                exposureBlockedOnLock.Promise.then(() => 'blocked' as const),
                exposurePromise.then(() => 'unblocked-early' as const),
            ]);

            // Now let erasure commit so both promises settle cleanly.
            allowErasureCommit.Resolve();
            const [erasureRes, exposureRes] = await Promise.all([erasurePromise, exposurePromise]);

            expect(blockedOrTimedOut).toBe('blocked');
            expect(erasureRes.Success).toBe(true);
            expect(exposureRes.Recorded).toBe(true);

            // CRITICAL INVARIANT: ZERO EngagementEvent rows with un-erased VisitorID or PII may exist!
            const committedEvents = db.CommittedTables.get('MJ: Engagement Events') ?? [];
            expect(committedEvents).toHaveLength(0);
            expect(db.CommittedTables.get('MJ: Visitors')?.[0]?.IsErased).toBe(true);
        });

        it(`${dialect}: serializes concurrent ForgetVisitor behind an in-flight SplitTestEngine.RecordExposure so the newly committed exposure event is also anonymized`, async () => {
            const visitorId = '42000000-0000-4000-8000-0000000000d2';
            const exposureInsertedEvent = createDeferred();
            const allowExposureCommit = createDeferred();
            const erasureBlockedOnLock = createDeferred();

            const db = new SharedMvccDatabase(dialect, {
                OnAfterExposureEventSave: async (conn) => {
                    if (conn === 'exposure') {
                        exposureInsertedEvent.Resolve();
                        await allowExposureCommit.Promise;
                    }
                },
                OnLockWait: (conn, key) => {
                    if (conn === 'erasure' && key === `mj:visitor-privacy:${visitorId}`) {
                        erasureBlockedOnLock.Resolve();
                    }
                },
            });
            const { AssignmentID } = seedSplitTestAndVisitor(db, visitorId);
            const user = createDeveloperUser();
            const exposureProvider = createConnectionProvider(db, 'exposure', user);
            const erasureProvider = createConnectionProvider(db, 'erasure', user);

            // Start exposure and pause right AFTER inserting EngagementEvent, BEFORE COMMIT.
            const exposurePromise = SplitTestEngine.Instance.RecordExposure(
                { AssignmentID, Channel: 'Web', Properties: { pii: 'must-be-anonymized' } },
                { Provider: exposureProvider, ContextUser: user },
            );
            await exposureInsertedEvent.Promise;

            // Launch concurrent erasure while exposure holds the visitor privacy lock!
            const erasurePromise = CoreVisitorService.Instance.ForgetVisitor(
                { VisitorID: visitorId },
                user,
                erasureProvider,
            );

            const blockedOrTimedOut = await Promise.race([
                erasureBlockedOnLock.Promise.then(() => 'blocked' as const),
                erasurePromise.then(() => 'unblocked-early' as const),
            ]);

            allowExposureCommit.Resolve();
            const [exposureRes, erasureRes] = await Promise.all([exposurePromise, erasurePromise]);

            expect(blockedOrTimedOut).toBe('blocked');
            expect(exposureRes.Recorded).toBe(true);
            expect(erasureRes.Success).toBe(true);
            expect(erasureRes.EventsAnonymized).toBe(1);

            const committedEvents = db.CommittedTables.get('MJ: Engagement Events') ?? [];
            expect(committedEvents).toHaveLength(1);
            expect(committedEvents[0].Properties).toBeNull();
            expect(committedEvents[0].PrincipalEntityID).toBeNull();
            expect(committedEvents[0].PrincipalRecordID).toBeNull();
        });

        it(`${dialect}: ForgetVisitor acquires mj:visitor-privacy:<id> locks for an entire merged cluster in deterministic ascending order before mutating rows or anonymizing events`, async () => {
            const canonicalId = 'ffffffff-0000-4000-8000-000000000003';
            const childHighId = 'AAAA0000-0000-4000-8000-000000000002';
            const childLowId = '55550000-0000-4000-8000-000000000001';

            const db = new SharedMvccDatabase(dialect);
            db.InsertCommitted('MJ: Visitors', {
                ID: canonicalId,
                VisitorKeyHash: HashVisitorKey('canon'),
                IdentityConfidence: 'Anonymous',
                TrackingConsentState: 'Granted',
                MergedIntoVisitorID: null,
                IsErased: false,
            });
            db.InsertCommitted('MJ: Visitors', {
                ID: childHighId,
                VisitorKeyHash: HashVisitorKey('child-high'),
                IdentityConfidence: 'Anonymous',
                TrackingConsentState: 'Granted',
                MergedIntoVisitorID: canonicalId,
                IsErased: false,
            });
            db.InsertCommitted('MJ: Visitors', {
                ID: childLowId,
                VisitorKeyHash: HashVisitorKey('child-low'),
                IdentityConfidence: 'Anonymous',
                TrackingConsentState: 'Granted',
                MergedIntoVisitorID: canonicalId,
                IsErased: false,
            });
            const user = createDeveloperUser();
            const provider = createConnectionProvider(db, 'erasure', user);

            const result = await CoreVisitorService.Instance.ForgetVisitor(
                { VisitorID: canonicalId },
                user,
                provider,
            );

            expect(result.Success).toBe(true);
            expect(result.VisitorsErased).toBe(3);

            const expectedKeys = [
                `mj:visitor-privacy:${childLowId.toLowerCase()}`,
                `mj:visitor-privacy:${childHighId.toLowerCase()}`,
                `mj:visitor-privacy:${canonicalId.toLowerCase()}`,
            ];

            if (dialect === 'postgresql') {
                expect(db.SqlLog[0].SQL).toBe("SET local lock_timeout = '30000ms'");
                expect(db.SqlLog[0].Params).toEqual([]);
                expect(db.SqlLog.slice(1, 4).map((s) => s.SQL)).toEqual([
                    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
                    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
                    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
                ]);
                expect(db.SqlLog.slice(1, 4).map((s) => s.Params)).toEqual(expectedKeys.map((k) => [k]));
            } else {
                const expectedSql =
                    "DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource = @p0, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000; SELECT @rc AS LockResult;";
                expect(db.SqlLog.slice(0, 3).map((s) => s.SQL)).toEqual([expectedSql, expectedSql, expectedSql]);
                expect(db.SqlLog.slice(0, 3).map((s) => s.Params)).toEqual(expectedKeys.map((k) => [k]));
            }

            // Every privacy lock acquisition MUST occur strictly BEFORE the first visitor Save or event anonymization
            const lockEvents = db.EventOrder.filter((e) => e.startsWith('erasure:lock-acquired:'));
            expect(lockEvents).toEqual(expectedKeys.map((k) => `erasure:lock-acquired:${k}`));
            const lastLockIdx = db.EventOrder.indexOf(lockEvents[lockEvents.length - 1]);
            const firstSaveIdx = db.EventOrder.findIndex((e) => e.startsWith('erasure:save:'));
            const anonymizeIdx = db.EventOrder.indexOf('erasure:anonymize-events');
            expect(lastLockIdx).toBeGreaterThanOrEqual(0);
            expect(firstSaveIdx).toBeGreaterThan(lastLockIdx);
            expect(anonymizeIdx).toBeGreaterThan(firstSaveIdx);
        });
    }

    it('fails closed and rolls back ForgetVisitor when PostgreSQL lock_timeout fires or SQL Server sp_getapplock returns negative/missing LockResult', async () => {
        const visitorId = '42000000-0000-4000-8000-0000000000e1';
        const user = createDeveloperUser();

        // 1. PostgreSQL lock_timeout error
        const pgDb = new SharedMvccDatabase('postgresql', {
            ForcePgLockError: new Error('canceling statement due to lock timeout'),
        });
        seedSplitTestAndVisitor(pgDb, visitorId);
        const pgProvider = createConnectionProvider(pgDb, 'erasure', user);
        const pgRes = await CoreVisitorService.Instance.ForgetVisitor({ VisitorID: visitorId }, user, pgProvider);
        expect(pgRes.Success).toBe(false);
        expect(pgRes.Errors[0]).toMatch(/lock timeout/i);
        expect(pgProvider.WasRolledBack()).toBe(true);
        expect(pgDb.CommittedTables.get('MJ: Visitors')?.[0]?.IsErased).toBe(false);

        // 2. SQL Server negative & invalid LockResult values (-1 timeout, -3 deadlock, null, missing row)
        for (const scenario of [
            { ForceSqlServerLockResult: -1 },
            { ForceSqlServerLockResult: -3 },
            { ForceSqlServerLockResult: null },
            { OmitSqlServerLockRow: true },
        ]) {
            const ssDb = new SharedMvccDatabase('sqlserver', scenario);
            seedSplitTestAndVisitor(ssDb, visitorId);
            const ssProvider = createConnectionProvider(ssDb, 'erasure', user);
            const ssRes = await CoreVisitorService.Instance.ForgetVisitor({ VisitorID: visitorId }, user, ssProvider);
            expect(ssRes.Success).toBe(false);
            expect(ssRes.Errors[0]).toMatch(/sp_getapplock/i);
            expect(ssProvider.WasRolledBack()).toBe(true);
            expect(ssDb.CommittedTables.get('MJ: Visitors')?.[0]?.IsErased).toBe(false);
        }
    });
});
