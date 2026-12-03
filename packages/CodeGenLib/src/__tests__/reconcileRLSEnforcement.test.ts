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
import { ReconcileRLSEnforcement } from '../Database/reconcileRLSEnforcement';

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

        // First run: populates missing analysis, emits 0 DDL (mode='off' default)
        const first = await ReconcileRLSEnforcement(mockProvider, mockUser);
        expect(first.Success).toBe(true);
        expect(first.FiltersClassified).toBe(1);
        expect(first.FiltersUpdated).toBe(1);
        expect(first.PlansGenerated).toHaveLength(0);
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

        // Sensitive mode generates native SQL Server DDL plan for MJ: Conversations
        const sensitive = await ReconcileRLSEnforcement(mockProvider, mockUser, { mode: 'sensitive' });
        expect(sensitive.Success).toBe(true);
        expect(sensitive.PlansGenerated).toHaveLength(1);
        expect(sensitive.PlansGenerated[0].EffectiveLayer).toBe('Native');
        expect(sensitive.PlansGenerated[0].EnforcementDDL).toContain('CREATE SECURITY POLICY');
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
});
