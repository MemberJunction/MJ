import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
    EntityInfo,
    EntityPermissionInfo,
    IMetadataProvider,
    RowLevelSecurityFilterInfo,
    UserInfo,
} from '@memberjunction/core';
import type { CodeGenConnection, CodeGenTransaction } from '../Database/codeGenDatabaseProvider';
import {
    EnforceRecordAccessModelInvariant,
    EntityHasActiveReadRLSFilter,
    ReconcileRLSEnforcement,
} from '../Database/reconcileRLSEnforcement';

function makeEntity(init: {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    BaseView: string;
    Fields: Array<{ Name: string; IsVirtual?: boolean; IsPrimaryKey?: boolean; SQLFullType?: string; Type?: string }>;
    Permissions?: EntityPermissionInfo[];
}): EntityInfo {
    const entity = new EntityInfo({
        ID: init.ID,
        Name: init.Name,
        SchemaName: init.SchemaName,
        BaseTable: init.BaseTable,
        BaseView: init.BaseView,
    });
    Object.defineProperty(entity, 'Fields', {
        value: init.Fields.map(f => ({
            Name: f.Name,
            IsVirtual: Boolean(f.IsVirtual),
            IsPrimaryKey: Boolean(f.IsPrimaryKey),
            SQLFullType: f.SQLFullType ?? 'UNIQUEIDENTIFIER',
            Type: f.Type ?? 'uniqueidentifier',
        })),
        configurable: true,
    });
    Object.defineProperty(entity, 'Permissions', {
        value: init.Permissions ?? [],
        configurable: true,
    });
    return entity;
}

const CONV_ID = '11111111-1111-1111-1111-111111111111';
const ROLE_UI = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const FILTER_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';

const mockUser = new UserInfo({ ID: '99999999-9999-9999-9999-999999999999', Name: 'System' });

describe('ReconcileRLSEnforcement (CodeGen pass)', () => {
    it('classifies filters, persists EnforcementAnalysis/Layer/AnalyzedAt, is idempotent on second run, and emits 0 DDL when mode=off', async () => {
        const stored = {
            ID: FILTER_ID,
            Name: 'Own Conversations',
            FilterText: "UserID = '{{UserID}}'",
            EnforcementAnalysis: null as string | null,
            EnforcementLayer: null as 'Native' | 'View' | 'Application' | null,
            EnforcementAnalyzedAt: null as Date | null,
        };

        const filterInfo = new RowLevelSecurityFilterInfo(stored);
        const convEntity = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'UserID' },
            ],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: CONV_ID,
                    RoleID: ROLE_UI,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });

        const saveSpy = vi.fn(async () => true);
        const mockProvider = {
            Entities: [convEntity],
            RowLevelSecurityFilters: [filterInfo],
            GetEntityObject: vi.fn(async () => ({
                Load: vi.fn(async () => true),
                get EnforcementAnalysis() { return stored.EnforcementAnalysis; },
                set EnforcementAnalysis(v: string | null) { stored.EnforcementAnalysis = v; },
                get EnforcementLayer() { return stored.EnforcementLayer; },
                set EnforcementLayer(v: 'Native' | 'View' | 'Application' | null) { stored.EnforcementLayer = v; },
                get EnforcementAnalyzedAt() { return stored.EnforcementAnalyzedAt; },
                set EnforcementAnalyzedAt(v: Date | null) { stored.EnforcementAnalyzedAt = v; },
                Save: saveSpy,
            })),
        } as unknown as IMetadataProvider;

        // First run: populates missing analysis, defaults to mode='sensitive' (generates native DDL for MJ: Conversations)
        const first = await ReconcileRLSEnforcement(mockProvider, mockUser);
        expect(first.Success).toBe(true);
        expect(first.FiltersClassified).toBe(1);
        expect(first.FiltersUpdated).toBe(1);
        expect(first.PlansGenerated).toHaveLength(1);
        expect(first.PlansGenerated[0].EffectiveLayer).toBe('Native');
        expect(first.PlansGenerated[0].EnforcementDDL).toContain('CREATE SECURITY POLICY');
        expect(stored.EnforcementLayer).toBe('Native');
        expect(stored.EnforcementAnalysis).toContain('"ClassifierVersion"');
        expect(stored.EnforcementAnalyzedAt).toBeInstanceOf(Date);

        // Reflect persisted fields back into metadata and run again -> 0 updates (idempotent!)
        filterInfo.EnforcementAnalysis = stored.EnforcementAnalysis;
        filterInfo.EnforcementLayer = stored.EnforcementLayer;
        filterInfo.EnforcementAnalyzedAt = stored.EnforcementAnalyzedAt;

        const second = await ReconcileRLSEnforcement(mockProvider, mockUser);
        expect(second.Success).toBe(true);
        expect(second.FiltersClassified).toBe(1);
        expect(second.FiltersUpdated).toBe(0);
        expect(saveSpy).toHaveBeenCalledTimes(1);

        // Explicit opt-out mode='off' emits 0 DDL plans
        const off = await ReconcileRLSEnforcement(mockProvider, mockUser, { mode: 'off' });
        expect(off.Success).toBe(true);
        expect(off.PlansGenerated).toHaveLength(0);
    });

    it('extracts base-view SELECT body cleanly from PostgreSQL $vsql$-delimited .view.generated.sql for View-layer entities', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-rls-view-extract-'));
        try {
            const schemaDir = path.join(tmpDir, '__mj');
            fs.mkdirSync(schemaDir, { recursive: true });
            fs.writeFileSync(
                path.join(schemaDir, 'vwConversations.view.generated.sql'),
                `DO $$ DECLARE vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwConversations" AS\nSELECT c."ID", u."Email" AS "User"\nFROM "__mj"."Conversation" c\nLEFT JOIN "__mj"."User" u ON u."ID" = c."UserID"$vsql$; BEGIN EXECUTE vsql; END $$;`,
                'utf8'
            );

            const viewFilter = new RowLevelSecurityFilterInfo({
                ID: FILTER_ID,
                Name: 'View-Only User Filter',
                FilterText: "User = '{{UserEmail}}'",
            });
            const viewConvEntity = makeEntity({
                ID: CONV_ID,
                Name: 'MJ: Conversations',
                SchemaName: '__mj',
                BaseTable: 'Conversation',
                BaseView: 'vwConversations',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'UserID' },
                    { Name: 'User', IsVirtual: true, Type: 'nvarchar' },
                ],
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: CONV_ID,
                        RoleID: ROLE_UI,
                        CanRead: true,
                        ReadRLSFilterID: FILTER_ID,
                    }),
                ],
            });
            const mockProvider = {
                Entities: [viewConvEntity],
                RowLevelSecurityFilters: [viewFilter],
            } as unknown as IMetadataProvider;

            const result = await ReconcileRLSEnforcement(
                mockProvider,
                mockUser,
                { mode: 'sensitive', classifyFilters: false },
                tmpDir
            );
            expect(result.Success).toBe(true);
            expect(result.PlansGenerated).toHaveLength(1);
            expect(result.PlansGenerated[0].EffectiveLayer).toBe('View');
            expect(result.PlansGenerated[0].EnforcementDDL).toContain('LEFT JOIN "__mj"."User"');
            expect(result.PlansGenerated[0].EnforcementDDL).not.toContain('$vsql$');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('rolls back SQL Server DDL, preserves previous on-disk enforcement, warns, and downgrades filter from Native when the DB rejects apply', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-rls-apply-fail-mssql-'));
        try {
            const schemaDir = path.join(tmpDir, '__mj');
            fs.mkdirSync(schemaDir, { recursive: true });
            const sqlFilePath = path.join(schemaDir, '_rls_enforcement.Conversation.sql');
            const previousDDL = '-- previous verified SQL Server policy';
            fs.writeFileSync(sqlFilePath, previousDDL, 'utf8');

            const stored = {
                ID: FILTER_ID,
                Name: 'Own Conversations',
                FilterText: "UserID = '{{UserID}}'",
                EnforcementAnalysis: null as string | null,
                EnforcementLayer: null as 'Native' | 'View' | 'Application' | null,
                EnforcementAnalyzedAt: null as Date | null,
            };
            const filterInfo = new RowLevelSecurityFilterInfo(stored);
            const convEntity = makeEntity({
                ID: CONV_ID,
                Name: 'MJ: Conversations',
                SchemaName: '__mj',
                BaseTable: 'Conversation',
                BaseView: 'vwConversations',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'UserID' },
                ],
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: CONV_ID,
                        RoleID: ROLE_UI,
                        CanRead: true,
                        ReadRLSFilterID: FILTER_ID,
                    }),
                ],
            });

            const saveSpy = vi.fn(async () => true);
            const mockProvider = {
                Entities: [convEntity],
                RowLevelSecurityFilters: [filterInfo],
                GetEntityObject: vi.fn(async () => ({
                    Load: vi.fn(async () => true),
                    get EnforcementAnalysis() { return stored.EnforcementAnalysis; },
                    set EnforcementAnalysis(v: string | null) { stored.EnforcementAnalysis = v; },
                    get EnforcementLayer() { return stored.EnforcementLayer; },
                    set EnforcementLayer(v: 'Native' | 'View' | 'Application' | null) { stored.EnforcementLayer = v; },
                    get EnforcementAnalyzedAt() { return stored.EnforcementAnalyzedAt; },
                    set EnforcementAnalyzedAt(v: Date | null) { stored.EnforcementAnalyzedAt = v; },
                    Save: saveSpy,
                })),
            } as unknown as IMetadataProvider;

            const txCommit = vi.fn(async () => undefined);
            const txRollback = vi.fn(async () => undefined);
            const txQuery = vi.fn(async (sql: string) => {
                if (sql.includes('CREATE SECURITY POLICY')) {
                    throw new Error('Msg 33503: Predicate function could not be schema-bound');
                }
                return { recordset: [] };
            });
            const mockTx: CodeGenTransaction = {
                query: txQuery,
                commit: txCommit,
                rollback: txRollback,
            };
            const mockConn = {
                beginTransaction: vi.fn(async () => mockTx),
                query: vi.fn(async (sql: string) => {
                    if (sql.includes('USER_NAME()')) {
                        return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
                    }
                    return { recordset: [] };
                }),
            } as unknown as CodeGenConnection;

            const result = await ReconcileRLSEnforcement(
                mockProvider,
                mockUser,
                { mode: 'sensitive' },
                tmpDir,
                mockConn
            );

            // Warning, NOT a broken deploy:
            expect(result.Success).toBe(true);
            expect(result.FailedApplyEntities).toEqual(['MJ: Conversations']);
            expect(result.PlansGenerated).toHaveLength(0);
            expect(result.FilesWritten).toHaveLength(0);
            expect(result.Warnings.some(w => w.includes('Msg 33503') && w.includes('rolled back'))).toBe(true);

            // Transaction rolled back (never committed), preserving previous DB enforcement + disk file:
            expect(txCommit).not.toHaveBeenCalled();
            expect(txRollback).toHaveBeenCalledTimes(1);
            expect(fs.readFileSync(sqlFilePath, 'utf8')).toBe(previousDDL);

            // Bound filter downgraded away from Native with the DB compile failure recorded in EnforcementAnalysis:
            expect(stored.EnforcementLayer).toBe('Application');
            expect(filterInfo.EnforcementLayer).toBe('Application');
            expect(stored.EnforcementAnalysis).toContain('Msg 33503');
            const parsed = JSON.parse(stored.EnforcementAnalysis!) as {
                Platforms: { sqlserver: { Layer: string; Reasons: string[] } };
            };
            expect(parsed.Platforms.sqlserver.Layer).toBe('Application');
            expect(parsed.Platforms.sqlserver.Reasons.some(r => r.includes('Msg 33503'))).toBe(true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('rolls back PostgreSQL DDL and downgrades filter on DB rejection, and commits + writes file on success', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-rls-apply-pg-'));
        try {
            const stored = {
                ID: FILTER_ID,
                Name: 'Own Conversations PG',
                FilterText: "UserID = '{{UserID}}'",
                EnforcementAnalysis: null as string | null,
                EnforcementLayer: null as 'Native' | 'View' | 'Application' | null,
                EnforcementAnalyzedAt: null as Date | null,
            };
            const filterInfo = new RowLevelSecurityFilterInfo(stored);
            const convEntity = makeEntity({
                ID: CONV_ID,
                Name: 'MJ: Conversations',
                SchemaName: '__mj',
                BaseTable: 'Conversation',
                BaseView: 'vwConversations',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'UserID' },
                ],
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: CONV_ID,
                        RoleID: ROLE_UI,
                        CanRead: true,
                        ReadRLSFilterID: FILTER_ID,
                    }),
                ],
            });

            const mockProvider = {
                PlatformKey: 'postgresql',
                Entities: [convEntity],
                RowLevelSecurityFilters: [filterInfo],
                GetEntityObject: vi.fn(async () => ({
                    Load: vi.fn(async () => true),
                    get EnforcementAnalysis() { return stored.EnforcementAnalysis; },
                    set EnforcementAnalysis(v: string | null) { stored.EnforcementAnalysis = v; },
                    get EnforcementLayer() { return stored.EnforcementLayer; },
                    set EnforcementLayer(v: 'Native' | 'View' | 'Application' | null) { stored.EnforcementLayer = v; },
                    get EnforcementAnalyzedAt() { return stored.EnforcementAnalyzedAt; },
                    set EnforcementAnalyzedAt(v: Date | null) { stored.EnforcementAnalyzedAt = v; },
                    Save: vi.fn(async () => true),
                })),
            } as unknown as IMetadataProvider;

            // 1. Rejection on PG -> rolled back, downgraded to Application
            const rejectCommit = vi.fn(async () => undefined);
            const rejectRollback = vi.fn(async () => undefined);
            const rejectConn = {
                beginTransaction: vi.fn(async () => ({
                    query: vi.fn(async () => {
                        throw new Error('ERROR: operator does not exist: uuid = text');
                    }),
                    commit: rejectCommit,
                    rollback: rejectRollback,
                })),
                query: vi.fn(async (sql: string) => {
                    if (sql.includes('current_user::text')) {
                        return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: true, active_policy_count: 0 }] };
                    }
                    return { recordset: [] };
                }),
            } as unknown as CodeGenConnection;

            const rejected = await ReconcileRLSEnforcement(
                mockProvider,
                mockUser,
                { mode: 'sensitive' },
                tmpDir,
                rejectConn
            );
            expect(rejected.Success).toBe(true);
            expect(rejected.FailedApplyEntities).toEqual(['MJ: Conversations']);
            expect(rejectCommit).not.toHaveBeenCalled();
            expect(rejectRollback).toHaveBeenCalledTimes(1);
            expect(stored.EnforcementLayer).toBe('Application');
            expect(fs.existsSync(path.join(tmpDir, '__mj', '_rls_enforcement.Conversation.sql'))).toBe(false);

            // 2. Clean PG apply -> commits transaction, writes SQL file, keeps Native
            const okCommit = vi.fn(async () => undefined);
            const okRollback = vi.fn(async () => undefined);
            const okConn = {
                beginTransaction: vi.fn(async () => ({
                    query: vi.fn(async () => ({ recordset: [] })),
                    commit: okCommit,
                    rollback: okRollback,
                })),
                query: vi.fn(async (sql: string) => {
                    if (sql.includes('current_user::text')) {
                        return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: true, active_policy_count: 0 }] };
                    }
                    return { recordset: [] };
                }),
            } as unknown as CodeGenConnection;

            const applied = await ReconcileRLSEnforcement(
                mockProvider,
                mockUser,
                { mode: 'sensitive' },
                tmpDir,
                okConn
            );
            expect(applied.Success).toBe(true);
            expect(applied.FailedApplyEntities).toEqual([]);
            expect(applied.PlansGenerated).toHaveLength(1);
            expect(okCommit).toHaveBeenCalledTimes(1);
            expect(okRollback).not.toHaveBeenCalled();
            expect(stored.EnforcementLayer).toBe('Native');
            expect(fs.existsSync(path.join(tmpDir, '__mj', '_rls_enforcement.Conversation.sql'))).toBe(true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('rolls back View-layer DDL and downgrades filter from View to Application when the DB rejects view apply', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-rls-apply-view-fail-'));
        try {
            const schemaDir = path.join(tmpDir, '__mj');
            fs.mkdirSync(schemaDir, { recursive: true });
            fs.writeFileSync(
                path.join(schemaDir, 'vwConversations.view.generated.sql'),
                `CREATE VIEW [__mj].[vwConversations] AS\nSELECT c.[ID], u.[Email] AS [User]\nFROM [__mj].[Conversation] c\nLEFT JOIN [__mj].[User] u ON u.[ID] = c.[UserID]`,
                'utf8'
            );

            const stored = {
                ID: FILTER_ID,
                Name: 'View-Only User Filter',
                FilterText: "[User] = '{{UserEmail}}'",
                EnforcementAnalysis: null as string | null,
                EnforcementLayer: null as 'Native' | 'View' | 'Application' | null,
                EnforcementAnalyzedAt: null as Date | null,
            };
            const filterInfo = new RowLevelSecurityFilterInfo(stored);
            const viewConvEntity = makeEntity({
                ID: CONV_ID,
                Name: 'MJ: Conversations',
                SchemaName: '__mj',
                BaseTable: 'Conversation',
                BaseView: 'vwConversations',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'UserID' },
                    { Name: 'User', IsVirtual: true, Type: 'nvarchar' },
                ],
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: CONV_ID,
                        RoleID: ROLE_UI,
                        CanRead: true,
                        ReadRLSFilterID: FILTER_ID,
                    }),
                ],
            });

            const mockProvider = {
                Entities: [viewConvEntity],
                RowLevelSecurityFilters: [filterInfo],
                GetEntityObject: vi.fn(async () => ({
                    Load: vi.fn(async () => true),
                    get EnforcementAnalysis() { return stored.EnforcementAnalysis; },
                    set EnforcementAnalysis(v: string | null) { stored.EnforcementAnalysis = v; },
                    get EnforcementLayer() { return stored.EnforcementLayer; },
                    set EnforcementLayer(v: 'Native' | 'View' | 'Application' | null) { stored.EnforcementLayer = v; },
                    get EnforcementAnalyzedAt() { return stored.EnforcementAnalyzedAt; },
                    set EnforcementAnalyzedAt(v: Date | null) { stored.EnforcementAnalyzedAt = v; },
                    Save: vi.fn(async () => true),
                })),
            } as unknown as IMetadataProvider;

            const txCommit = vi.fn(async () => undefined);
            const txRollback = vi.fn(async () => undefined);
            const mockConn = {
                beginTransaction: vi.fn(async () => ({
                    query: vi.fn(async () => {
                        throw new Error('Msg 207: Invalid column name in View wrapper');
                    }),
                    commit: txCommit,
                    rollback: txRollback,
                })),
                query: vi.fn(async (sql: string) => {
                    if (sql.includes('USER_NAME()')) {
                        return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
                    }
                    return { recordset: [] };
                }),
            } as unknown as CodeGenConnection;

            const result = await ReconcileRLSEnforcement(
                mockProvider,
                mockUser,
                { mode: 'sensitive' },
                tmpDir,
                mockConn
            );

            expect(result.Success).toBe(true);
            expect(result.FailedApplyEntities).toEqual(['MJ: Conversations']);
            expect(result.PlansGenerated).toHaveLength(0);
            expect(txCommit).not.toHaveBeenCalled();
            expect(txRollback).toHaveBeenCalledTimes(1);
            expect(stored.EnforcementLayer).toBe('Application');
            expect(filterInfo.EnforcementLayer).toBe('Application');
            expect(stored.EnforcementAnalysis).toContain('Msg 207');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('refuses first-enable with a non-exempt login even when 0 policies exist (Review 2 item 2)', async () => {
        const filterInfo = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'Own Conversations',
            FilterText: "UserID = '{{UserID}}'",
        });
        const convEntity = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: CONV_ID,
                    RoleID: ROLE_UI,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });
        const mockProvider = {
            Entities: [convEntity],
            RowLevelSecurityFilters: [filterInfo],
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

        const beginTx = vi.fn();
        const nonExemptConn = {
            beginTransaction: beginTx,
            query: vi.fn(async (sql: string) => {
                if (sql.includes('USER_NAME()')) {
                    return { recordset: [{ current_user_name: 'dbo', is_exempt: 0, can_view_def: 1, active_policy_count: 0 }] };
                }
                return { recordset: [] };
            }),
        } as unknown as CodeGenConnection;

        const result = await ReconcileRLSEnforcement(
            mockProvider,
            mockUser,
            { mode: 'sensitive', classifyFilters: false },
            null,
            nonExemptConn
        );
        expect(result.Success).toBe(false);
        expect(beginTx).not.toHaveBeenCalled();
        expect(result.Warnings.some(w => w.includes('before enabling Row-Level Security policies') && w.includes('dbo'))).toBe(true);
    });

    it('fails loudly when live catalog inspection throws instead of assuming empty state (Review 2 item 2)', async () => {
        const mockProvider = {
            Entities: [],
            RowLevelSecurityFilters: [],
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

        const brokenConn = {
            beginTransaction: vi.fn(),
            query: vi.fn(async () => {
                throw new Error('permission denied for table pg_policy');
            }),
        } as unknown as CodeGenConnection;

        await expect(
            ReconcileRLSEnforcement(
                mockProvider,
                mockUser,
                { mode: 'off', classifyFilters: false },
                null,
                brokenConn,
                { AllowDropPolicies: true }
            )
        ).rejects.toThrow(/permission denied for table pg_policy/);
    });

    it('refuses to drop live policies as a side effect when AllowDropPolicies is false (mj codegen), and drops only when AllowDropPolicies is true (Review 2 item 1)', async () => {
        const convEntity = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
            Permissions: [],
        });
        const mockProvider = {
            Entities: [convEntity],
            RowLevelSecurityFilters: [],
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

        const makeLivePolicyConn = () => {
            const txQuery = vi.fn(async () => ({ recordset: [] }));
            const txCommit = vi.fn(async () => undefined);
            return {
                txQuery,
                txCommit,
                conn: {
                    beginTransaction: vi.fn(async () => ({
                        query: txQuery,
                        commit: txCommit,
                        rollback: vi.fn(async () => undefined),
                    })),
                    query: vi.fn(async (sql: string) => {
                        if (sql.includes('USER_NAME()')) {
                            return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 1 }] };
                        }
                        if (sql.includes('sys.security_policies sp')) {
                            return { recordset: [{ schema_name: '__mj', table_name: 'Conversation', fn_definition: null }] };
                        }
                        return { recordset: [] };
                    }),
                } as unknown as CodeGenConnection,
            };
        };

        // 1. Default / CodeGen path (AllowDropPolicies: false): MUST refuse without dropping
        const codegenAttempt = makeLivePolicyConn();
        const refused = await ReconcileRLSEnforcement(
            mockProvider,
            mockUser,
            { mode: 'off', classifyFilters: false },
            null,
            codegenAttempt.conn,
            { AllowDropPolicies: false }
        );
        expect(refused.Success).toBe(false);
        expect(refused.PoliciesDropped).toEqual([]);
        expect(codegenAttempt.txQuery).not.toHaveBeenCalled();
        expect(refused.Warnings.some(w => w.includes('mj rls reconcile --mode off'))).toBe(true);

        // 2. Explicit `mj rls reconcile --mode off` (AllowDropPolicies: true): drops live policy cleanly
        const explicitDrop = makeLivePolicyConn();
        const dropped = await ReconcileRLSEnforcement(
            mockProvider,
            mockUser,
            { mode: 'off', classifyFilters: false },
            null,
            explicitDrop.conn,
            { AllowDropPolicies: true }
        );
        expect(dropped.Success).toBe(true);
        expect(dropped.PoliciesDropped).toEqual(['MJ: Conversations']);
        expect(explicitDrop.txCommit).toHaveBeenCalledTimes(1);
    });

    it('never skips PostgreSQL reconcile when policy hash matches but dependent view lost security_invoker or table RLS was disabled', async () => {
        const filterInfo = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'Own Conversations',
            FilterText: "\"UserID\" = '{{UserID}}'",
        });
        const convEntity = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: CONV_ID,
                    RoleID: ROLE_UI,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });

        const pgProvider = {
            PlatformKey: 'postgresql',
            Entities: [convEntity],
            RowLevelSecurityFilters: [filterInfo],
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

        // First dry-run plan to learn the exact RuleHash
        const dry = await ReconcileRLSEnforcement(pgProvider, mockUser, { mode: 'sensitive', classifyFilters: false });
        const expectedHash = dry.PlansGenerated[0].RuleHash;
        const fakeDigest = '0123456789abcdef0123456789abcdef';

        const txQuery = vi.fn(async () => ({ recordset: [] }));
        const txCommit = vi.fn(async () => undefined);
        const pgConn = {
            beginTransaction: vi.fn(async () => ({
                query: txQuery,
                commit: txCommit,
                rollback: vi.fn(async () => undefined),
            })),
            query: vi.fn(async (sql: string) => {
                if (sql.includes('current_user::text')) {
                    return { recordset: [{ current_user_name: 'mj_migrator', is_exempt: true, active_policy_count: 4 }] };
                }
                if (sql.includes('pg_catalog.pg_get_expr')) {
                    return {
                        recordset: ['r', 'a', 'w', 'd'].map(cmd => ({
                            schema_name: '__mj',
                            table_name: 'Conversation',
                            rls_enabled: true,
                            rls_forced: true,
                            policy_name: `pol_rls_conversation_${cmd}`,
                            policy_cmd: cmd,
                            qual_expr: '("UserID")::text = current_setting(\'mj.user_id\', true)',
                            with_check_expr: '',
                            live_expr_md5: fakeDigest,
                            comment: `@mj-rls-rule-hash: ${expectedHash} | @mj-rls-expr-md5: ${fakeDigest} | Filtered: UI`,
                        })),
                    };
                }
                if (sql.includes('WITH RECURSIVE rls_tables')) {
                    // Simulate CREATE OR REPLACE VIEW having stripped security_invoker/security_barrier
                    return {
                        recordset: [{
                            src_schema: '__mj',
                            src_table: 'Conversation',
                            view_schema: '__mj',
                            view_name: 'vwConversations',
                            reloptions: [],
                        }],
                    };
                }
                if (sql.includes('pg_catalog.pg_index')) {
                    return { recordset: [{ schema_name: '__mj', table_name: 'Conversation', cols: 'userid' }] };
                }
                return { recordset: [] };
            }),
        } as unknown as CodeGenConnection;

        const reconciled = await ReconcileRLSEnforcement(
            pgProvider,
            mockUser,
            { mode: 'sensitive', classifyFilters: false },
            null,
            pgConn
        );
        expect(reconciled.Success).toBe(true);
        expect(reconciled.PoliciesSkippedUnchanged).toEqual([]);
        expect(reconciled.PoliciesApplied).toEqual(['MJ: Conversations']);
        expect(txCommit).toHaveBeenCalledTimes(1);
    });

    it('separates SQL Server View-wrapper EnforcementDDL and IndexDDL with GO batches at apply time', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-rls-ss-view-go-'));
        try {
            const schemaDir = path.join(tmpDir, '__mj');
            fs.mkdirSync(schemaDir, { recursive: true });
            fs.writeFileSync(
                path.join(schemaDir, 'vwConversations.view.generated.sql'),
                `CREATE VIEW [__mj].[vwConversations] AS\nSELECT c.[ID], c.[UserID], u.[Email] AS [User]\nFROM [__mj].[Conversation] c\nLEFT JOIN [__mj].[User] u ON u.[ID] = c.[UserID]`,
                'utf8'
            );

            const viewFilter = new RowLevelSecurityFilterInfo({
                ID: FILTER_ID,
                Name: 'View Filter With Base Col',
                FilterText: "[UserID] = '{{UserID}}' OR [User] = '{{UserEmail}}'",
            });
            const viewConvEntity = makeEntity({
                ID: CONV_ID,
                Name: 'MJ: Conversations',
                SchemaName: '__mj',
                BaseTable: 'Conversation',
                BaseView: 'vwConversations',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true },
                    { Name: 'UserID' },
                    { Name: 'User', IsVirtual: true, Type: 'nvarchar' },
                ],
                Permissions: [
                    new EntityPermissionInfo({
                        EntityID: CONV_ID,
                        RoleID: ROLE_UI,
                        CanRead: true,
                        ReadRLSFilterID: FILTER_ID,
                    }),
                ],
            });
            const mockProvider = {
                Entities: [viewConvEntity],
                RowLevelSecurityFilters: [viewFilter],
                GetEntityObject: vi.fn(),
            } as unknown as IMetadataProvider;

            const executedBatches: string[] = [];
            const mockConn = {
                beginTransaction: vi.fn(async () => ({
                    query: vi.fn(async (sql: string) => {
                        executedBatches.push(sql);
                        return { recordset: [] };
                    }),
                    commit: vi.fn(async () => undefined),
                    rollback: vi.fn(async () => undefined),
                })),
                query: vi.fn(async (sql: string) => {
                    if (sql.includes('USER_NAME()')) {
                        return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
                    }
                    return { recordset: [] };
                }),
            } as unknown as CodeGenConnection;

            const result = await ReconcileRLSEnforcement(
                mockProvider,
                mockUser,
                { mode: 'sensitive', classifyFilters: false },
                tmpDir,
                mockConn
            );
            expect(result.Success).toBe(true);
            expect(result.PoliciesApplied).toEqual(['MJ: Conversations']);
            // Ensure NO batch combines CREATE OR ALTER VIEW with IF NOT EXISTS index creation
            for (const batch of executedBatches) {
                if (/CREATE\s+OR\s+ALTER\s+VIEW/i.test(batch)) {
                    expect(batch).not.toMatch(/IF\s+NOT\s+EXISTS/i);
                }
            }
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('falls back to live catalog view definitions when sqlOutputDir is null (apply and drop)', async () => {
        const viewFilter = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'View-Only User Filter',
            FilterText: "[User] = '{{UserEmail}}'",
        });
        const viewConvEntity = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true },
                { Name: 'UserID' },
                { Name: 'User', IsVirtual: true, Type: 'nvarchar' },
            ],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: CONV_ID,
                    RoleID: ROLE_UI,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });
        const mockProvider = {
            Entities: [viewConvEntity],
            RowLevelSecurityFilters: [viewFilter],
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

        const appliedBatches: string[] = [];
        const applyConn = {
            beginTransaction: vi.fn(async () => ({
                query: vi.fn(async (sql: string) => {
                    appliedBatches.push(sql);
                    return { recordset: [] };
                }),
                commit: vi.fn(async () => undefined),
                rollback: vi.fn(async () => undefined),
            })),
            query: vi.fn(async (sql: string) => {
                if (sql.includes('USER_NAME()')) {
                    return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
                }
                if (sql.includes('sys.sql_modules') && sql.includes('vwConversations_Unfiltered')) {
                    return { recordset: [] };
                }
                if (sql.includes('sys.sql_modules') && sql.includes('vwConversations')) {
                    return {
                        recordset: [{
                            def: `/* View header comment mentioning AS keyword */\nCREATE VIEW [__mj].[vwConversations] WITH SCHEMABINDING AS\nSELECT c.[ID], c.[UserID], u.[Email] AS [User]\nFROM [__mj].[Conversation] c\nLEFT JOIN [__mj].[User] u ON u.[ID] = c.[UserID]`,
                        }],
                    };
                }
                return { recordset: [] };
            }),
        } as unknown as CodeGenConnection;

        // 1. Apply with sqlOutputDir = null: extracts view SELECT body from sys.sql_modules and wraps view
        const applyRes = await ReconcileRLSEnforcement(
            mockProvider,
            mockUser,
            { mode: 'sensitive', classifyFilters: false },
            null,
            applyConn
        );
        expect(applyRes.Success).toBe(true);
        expect(applyRes.PoliciesApplied).toEqual(['MJ: Conversations']);
        expect(appliedBatches.some(b => b.includes('vwConversations_Unfiltered') && b.includes('LEFT JOIN [__mj].[User]'))).toBe(true);

        // 2. Drop (mode='off', allowDropPolicies=true) with sqlOutputDir = null: extracts original SELECT body from _Unfiltered
        const dropBatches: string[] = [];
        const dropConn = {
            beginTransaction: vi.fn(async () => ({
                query: vi.fn(async (sql: string) => {
                    dropBatches.push(sql);
                    return { recordset: [] };
                }),
                commit: vi.fn(async () => undefined),
                rollback: vi.fn(async () => undefined),
            })),
            query: vi.fn(async (sql: string) => {
                if (sql.includes('USER_NAME()')) {
                    return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
                }
                if (sql.includes("u.name = v.name + N'_Unfiltered'")) {
                    return {
                        recordset: [{
                            schema_name: '__mj',
                            view_name: 'vwConversations',
                            view_definition: '-- @mj-rls-rule-hash: oldhash',
                        }],
                    };
                }
                if (sql.includes('sys.sql_modules') && sql.includes('vwConversations_Unfiltered')) {
                    return {
                        recordset: [{
                            def: `CREATE VIEW [__mj].[vwConversations_Unfiltered] AS\nSELECT c.[ID], c.[UserID], u.[Email] AS [User]\nFROM [__mj].[Conversation] c\nLEFT JOIN [__mj].[User] u ON u.[ID] = c.[UserID]`,
                        }],
                    };
                }
                return { recordset: [] };
            }),
        } as unknown as CodeGenConnection;

        const dropRes = await ReconcileRLSEnforcement(
            mockProvider,
            mockUser,
            { mode: 'off', classifyFilters: false },
            null,
            dropConn,
            { AllowDropPolicies: true }
        );
        expect(dropRes.Success).toBe(true);
        expect(dropRes.PoliciesDropped).toEqual(['MJ: Conversations']);
        expect(dropBatches.some(b => /CREATE\s+OR\s+ALTER\s+VIEW\s+\[__mj\]\.\[vwConversations\]/i.test(b) && b.includes('LEFT JOIN [__mj].[User]'))).toBe(true);
    });

    it('EnforceRecordAccessModelInvariant transitions ReadRLSFilter entities from Catalog to LegacyRowFilter only and never auto-flips RecordGrant', async () => {
        const catalogFilteredEntity = makeEntity({
            ID: CONV_ID,
            Name: 'Filtered Catalog Entity',
            SchemaName: '__mj',
            BaseTable: 'FilteredCatalog',
            BaseView: 'vwFilteredCatalogs',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: CONV_ID,
                    RoleID: ROLE_UI,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });
        const recordGrantEntity = makeEntity({
            ID: '22222222-2222-2222-2222-222222222222',
            Name: 'Already Migrated RecordGrant Entity',
            SchemaName: '__mj',
            BaseTable: 'MigratedRecordGrant',
            BaseView: 'vwMigratedRecordGrants',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: '22222222-2222-2222-2222-222222222222',
                    RoleID: ROLE_UI,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });
        recordGrantEntity.RecordAccessModel = 'RecordGrant';

        const cleanCatalogEntity = makeEntity({
            ID: '33333333-3333-3333-3333-333333333333',
            Name: 'Pure Catalog Entity',
            SchemaName: '__mj',
            BaseTable: 'PureCatalog',
            BaseView: 'vwPureCatalogs',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: '33333333-3333-3333-3333-333333333333',
                    RoleID: ROLE_UI,
                    CanRead: true,
                }),
            ],
        });

        const denyOnlyFilterEntity = makeEntity({
            ID: '44444444-4444-4444-4444-444444444444',
            Name: 'Deny Filter Entity',
            SchemaName: '__mj',
            BaseTable: 'DenyFilter',
            BaseView: 'vwDenyFilters',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: '44444444-4444-4444-4444-444444444444',
                    RoleID: ROLE_UI,
                    Type: 'Deny',
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });

        const lowercaseDenyFilterEntity = makeEntity({
            ID: '55555555-5555-4555-8555-555555555555',
            Name: 'Lowercase Deny Filter Entity',
            SchemaName: '__mj',
            BaseTable: 'LowercaseDenyFilter',
            BaseView: 'vwLowercaseDenyFilters',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: '55555555-5555-4555-8555-555555555555',
                    RoleID: ROLE_UI,
                    Type: ' deny ',
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });

        expect(EntityHasActiveReadRLSFilter(catalogFilteredEntity)).toBe(true);
        expect(EntityHasActiveReadRLSFilter(cleanCatalogEntity)).toBe(false);
        expect(EntityHasActiveReadRLSFilter(denyOnlyFilterEntity)).toBe(false);
        expect(EntityHasActiveReadRLSFilter(lowercaseDenyFilterEntity)).toBe(false);

        const executedSQL: string[] = [];
        const invariantConn = {
            query: vi.fn(async (sql: string) => {
                executedSQL.push(sql);
                return { recordset: [] };
            }),
        } as unknown as CodeGenConnection;

        const res = await EnforceRecordAccessModelInvariant(
            [catalogFilteredEntity, recordGrantEntity, cleanCatalogEntity, denyOnlyFilterEntity],
            { conn: invariantConn, platform: 'sqlserver', mjSchema: '__mj' }
        );

        expect(res.Warnings).toEqual([]);
        expect(res.EntitiesTransitioned).toEqual(['Filtered Catalog Entity']);
        expect(catalogFilteredEntity.RecordAccessModel).toBe('LegacyRowFilter');
        expect(recordGrantEntity.RecordAccessModel).toBe('RecordGrant');
        expect(cleanCatalogEntity.RecordAccessModel).toBe('Catalog');
        expect(denyOnlyFilterEntity.RecordAccessModel).toBe('Catalog');
        expect(executedSQL).toHaveLength(1);
        expect(executedSQL[0]).toContain("SET [RecordAccessModel] = 'LegacyRowFilter'");
        expect(executedSQL[0]).toContain("AND [RecordAccessModel] = 'Catalog'");
        expect(executedSQL[0]).not.toContain('RecordGrant');
    });

    it('OnlyEntities scopes reconciliation to matching entities while keeping cross-entity metadata intact', async () => {
        const artifactEnt = makeEntity({
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'MJ: Artifacts',
            SchemaName: '__mj',
            BaseTable: 'Artifact',
            BaseView: 'vwArtifacts',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: '11111111-1111-4111-8111-111111111111',
                    RoleID: ROLE_UI,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });
        const convEnt = makeEntity({
            ID: CONV_ID,
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [{ Name: 'ID', IsPrimaryKey: true }, { Name: 'UserID' }],
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: CONV_ID,
                    RoleID: ROLE_UI,
                    CanRead: true,
                    ReadRLSFilterID: FILTER_ID,
                }),
            ],
        });
        const filter = new RowLevelSecurityFilterInfo({
            ID: FILTER_ID,
            Name: 'Own Rows',
            FilterText: `[UserID] = '{{UserID}}'`,
        });

        const mockProvider = {
            PlatformKey: 'sqlserver',
            Entities: [artifactEnt, convEnt],
            RowLevelSecurityFilters: [filter],
        } as unknown as DatabaseProviderBase;

        const appliedBatches: string[] = [];
        const conn = {
            beginTransaction: vi.fn(async () => ({
                query: vi.fn(async (sql: string) => {
                    appliedBatches.push(sql);
                    return { recordset: [] };
                }),
                commit: vi.fn(async () => undefined),
                rollback: vi.fn(async () => undefined),
            })),
            query: vi.fn(async (sql: string) => {
                if (sql.includes('USER_NAME()')) {
                    return { recordset: [{ current_user_name: 'mj_codegen', is_exempt: 1, can_view_def: 1, active_policy_count: 0 }] };
                }
                return { recordset: [] };
            }),
        } as unknown as CodeGenConnection;

        const res = await ReconcileRLSEnforcement(
            mockProvider,
            mockUser,
            { mode: 'sensitive', classifyFilters: false },
            null,
            conn,
            {
                AllowDropPolicies: false,
                SkipExemptionCheck: true,
                ReconcileDeclarativeTriggers: false,
                OnlyEntities: ['mj: artifacts'],
            }
        );

        expect(res.Success).toBe(true);
        expect(res.PoliciesApplied).toEqual(['MJ: Artifacts']);
        expect(res.PlansGenerated.map(p => p.EntityName)).toEqual(['MJ: Artifacts']);
        expect(appliedBatches.some(b => b.includes('[Artifact]'))).toBe(true);
        expect(appliedBatches.some(b => b.includes('[Conversation]'))).toBe(false);
    });
});
