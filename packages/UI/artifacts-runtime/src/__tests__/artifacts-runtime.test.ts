import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo, IMetadataProvider, IRunViewProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import {
    ClampEmbedMaxRows,
    ClassifyArtifactModality,
    ComputeEmbedCacheKey,
    HydrateArtifactEmbedSlot,
    LoadLiveArtifact,
    MJArtifactSessionController,
    ValidateEmbedExtraFilter,
} from '../index.js';

function createStubEntityInfo(options: {
    Name: string;
    CanRead: boolean;
    DeniedReadFields?: string[];
}): EntityInfo {
    const fields = [
        {
            Name: 'ID',
            DisplayName: 'ID',
            DisplayNameOrName: 'ID',
            Type: 'uniqueidentifier',
            SQLFullType: 'uniqueidentifier',
            IsPrimaryKey: true,
            IsBinaryFieldType: false,
            EntityFieldValues: [],
        },
        {
            Name: 'Name',
            DisplayName: 'Employee Name',
            DisplayNameOrName: 'Employee Name',
            Type: 'nvarchar',
            SQLFullType: 'nvarchar(200)',
            IsPrimaryKey: false,
            IsBinaryFieldType: false,
            EntityFieldValues: [],
        },
        {
            Name: 'Salary',
            DisplayName: 'Salary',
            DisplayNameOrName: 'Salary',
            Type: 'money',
            SQLFullType: 'money',
            IsPrimaryKey: false,
            IsBinaryFieldType: false,
            EntityFieldValues: [],
        },
    ];
    return {
        ID: '22222222-2222-4222-8222-222222222222',
        Name: options.Name,
        DisplayNameOrName: options.Name,
        Fields: fields,
        PrimaryKeys: [fields[0]],
        NameField: fields[1],
        FieldLevelSecurityApplies: (options.DeniedReadFields?.length ?? 0) > 0,
        GetUserPermisions: () => ({
            CanRead: options.CanRead,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        }),
        GetDeniedReadFields: () => options.DeniedReadFields ?? [],
        GetDeniedUpdateFields: () => [],
    } as unknown as EntityInfo;
}

describe('@memberjunction/artifacts-runtime (L3)', () => {
    it('classifies MJ artifact types, driver classes, and fallback JSON payloads accurately', () => {
        expect(ClassifyArtifactModality('Presentation', 'SlideDeckArtifactViewerPlugin')).toBe('slide-deck');
        expect(ClassifyArtifactModality('Spreadsheet', 'SpreadsheetArtifactViewerPlugin')).toBe('sheet');
        expect(ClassifyArtifactModality('Whiteboard', 'WhiteboardArtifactViewerPlugin')).toBe('whiteboard');
        expect(ClassifyArtifactModality('Document', 'MarkdownArtifactViewerPlugin')).toBe('doc');
        expect(ClassifyArtifactModality('Custom', '', '{"DeckID":"d1","Slides":[]}')).toBe('slide-deck');
        expect(ClassifyArtifactModality('Custom', '', '{"WorkbookID":"w1","Worksheets":[]}')).toBe('sheet');
    });

    it('strictly enforces FLS & CanRead permissions during EntityView embed hydration (H2)', async () => {
        const capturedParams: RunViewParams[] = [];
        const employeeEntity = createStubEntityInfo({
            Name: 'Employees',
            CanRead: true,
            DeniedReadFields: ['Salary'],
        });
        const restrictedProvider: Partial<IMetadataProvider & IRunViewProvider> = {
            CurrentUser: { ID: 'u-restricted', Name: 'Restricted Viewer' } as UserInfo,
            Entities: [employeeEntity],
            EntityByName: (name: string) => (name === 'Employees' ? employeeEntity : undefined),
            RunView: async (params: RunViewParams) => {
                capturedParams.push(params);
                // Simulate a misbehaving / unfiltered backend still returning Salary in the raw row
                return {
                    Success: true,
                    Results: [{ ID: 'e1', Name: 'Ada Lovelace', Salary: 250000 }],
                    UserViewRunID: '',
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            },
        };

        const res = await HydrateArtifactEmbedSlot(restrictedProvider as IMetadataProvider, {
            BlockID: 'blk-emp',
            Kind: 'EntityView',
            Title: 'Team Roster',
            EntityName: 'Employees',
        });

        expect(res.Kind).toBe('tabular');
        if (res.Kind === 'tabular') {
            // 1. RunView was only asked for allowed fields (never Salary)
            expect(capturedParams[0].Fields).toEqual(['ID', 'Name']);
            // 2. Schema, Columns, and Rows completely omit FLS-denied Salary
            expect(res.Schema.Fields.map((f) => f.Name)).toEqual(['ID', 'Name']);
            expect(res.Columns.map((c) => c.Name)).toEqual(['ID', 'Name']);
            expect(res.Rows[0]).toEqual({ ID: 'e1', Name: 'Ada Lovelace' });
            expect('Salary' in res.Rows[0]).toBe(false);
        }

        // Entity with CanRead === false fails closed without calling RunView
        const runViewSpy = vi.fn();
        const unreadableEntity = createStubEntityInfo({ Name: 'Secrets', CanRead: false });
        const deniedProvider: Partial<IMetadataProvider & IRunViewProvider> = {
            CurrentUser: { ID: 'u-restricted', Name: 'Restricted Viewer' } as UserInfo,
            Entities: [unreadableEntity],
            EntityByName: () => unreadableEntity,
            RunView: runViewSpy,
        };
        const deniedRes = await HydrateArtifactEmbedSlot(deniedProvider as IMetadataProvider, {
            BlockID: 'blk-sec',
            Kind: 'EntityView',
            EntityName: 'Secrets',
        });
        expect(deniedRes.Kind).toBe('error');
        expect(runViewSpy).not.toHaveBeenCalled();
    });

    it('clamps MaxRows, screens hostile ExtraFilter clauses (M1), validates UUIDs (M8), and supports ViewID (M5)', async () => {
        expect(ClampEmbedMaxRows(0)).toBe(50);
        expect(ClampEmbedMaxRows(-10)).toBe(50);
        expect(ClampEmbedMaxRows(1e9)).toBe(500);
        expect(ClampEmbedMaxRows(25)).toBe(25);

        expect(ValidateEmbedExtraFilter("Status = 'Active' AND Score >= 90")).toBeNull();
        expect(ValidateEmbedExtraFilter("1=1; DROP TABLE Users")).not.toBeNull();
        expect(ValidateEmbedExtraFilter("Name = 'a' -- comment")).not.toBeNull();
        expect(ValidateEmbedExtraFilter("Name = 'a' UNION SELECT * FROM Users")).not.toBeNull();
        expect(ValidateEmbedExtraFilter("(Status = 'Active'")).not.toBeNull();
        // M1: bracket-identifier quote smuggling and xp_cmdshell blocked via ScanSQLForScreening
        expect(ValidateEmbedExtraFilter("[a'] IS NULL UNION SELECT * FROM Users --'")).not.toBeNull();
        expect(ValidateEmbedExtraFilter("xp_cmdshell('whoami') = 1")).not.toBeNull();

        // H2(a): missing context user fails closed instead of bypassing FLS
        const anonProvider = { CurrentUser: undefined } as unknown as IMetadataProvider;
        const anonRes = await HydrateArtifactEmbedSlot(anonProvider, {
            BlockID: 'blk-anon',
            Kind: 'EntityView',
            EntityName: 'Employees',
        });
        expect(anonRes.Kind).toBe('error');
        if (anonRes.Kind === 'error') {
            expect(anonRes.ErrorMessage).toMatch(/Authentication required/i);
        }

        // H2(c): decoy EntityName + ViewID enforces permissions on the View's ACTUAL entity (not decoy)
        const publicEntity = createStubEntityInfo({ Name: 'PublicItems', CanRead: true });
        const secretEntity = createStubEntityInfo({ Name: 'SecretPayroll', CanRead: false });
        const secretViewId = '44444444-4444-4444-8444-444444444444';
        const decoyProvider: Partial<IMetadataProvider & IRunViewProvider> = {
            CurrentUser: { ID: 'u1', Name: 'Tester' } as UserInfo,
            Entities: [publicEntity, secretEntity],
            EntityByName: (n: string) => (n === 'PublicItems' ? publicEntity : n === 'SecretPayroll' ? secretEntity : undefined),
            RunView: async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: User Views') {
                    return {
                        Success: true,
                        Results: [{ ID: secretViewId, EntityID: secretEntity.ID, Entity: 'SecretPayroll' }],
                        UserViewRunID: '',
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                throw new Error('RunView must never execute against an unreadable view entity');
            },
        };
        const decoyRes = await HydrateArtifactEmbedSlot(decoyProvider as IMetadataProvider, {
            BlockID: 'blk-decoy',
            Kind: 'EntityView',
            EntityName: 'PublicItems',
            ViewID: secretViewId,
        });
        expect(decoyRes.Kind).toBe('error');
        if (decoyRes.Kind === 'error') {
            expect(decoyRes.ErrorMessage).toMatch(/Access denied/i);
        }

        // M8: invalid Artifact ID rejected loudly before SQL interpolation
        const stubProvider = { CurrentUser: { ID: 'u1', Name: 'Tester' } as UserInfo } as unknown as IMetadataProvider;
        await expect(LoadLiveArtifact(stubProvider, "not-a-uuid' OR 1=1--")).rejects.toThrow(/UUID/i);

        // M5: ViewID-only embed resolves entity via MJ: User Views and forwards ViewID to RunView
        const calls: RunViewParams[] = [];
        const acctEntity = createStubEntityInfo({ Name: 'Accounts', CanRead: true });
        const viewId = '33333333-3333-4333-8333-333333333333';
        const viewProvider: Partial<IMetadataProvider & IRunViewProvider> = {
            CurrentUser: { ID: 'u1', Name: 'Tester' } as UserInfo,
            Entities: [acctEntity],
            EntityByName: (n: string) => (n === 'Accounts' ? acctEntity : undefined),
            RunView: async (params: RunViewParams) => {
                calls.push(params);
                if (params.EntityName === 'MJ: User Views') {
                    return {
                        Success: true,
                        Results: [{ ID: viewId, EntityID: acctEntity.ID, Entity: 'Accounts' }],
                        UserViewRunID: '',
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                return {
                    Success: true,
                    Results: [{ ID: 'a1', Name: 'Acme Corp' }],
                    UserViewRunID: '',
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            },
        };
        const viewRes = await HydrateArtifactEmbedSlot(viewProvider as IMetadataProvider, {
            BlockID: 'blk-view',
            Kind: 'EntityView',
            ViewID: viewId,
            MaxRows: 1e9,
        });
        expect(viewRes.Kind).toBe('tabular');
        expect(calls[1].ViewID).toBe(viewId);
        expect(calls[1].MaxRows).toBe(500);
    });

    it('deduplicates concurrent embed hydrations and keys cache by full request signature (M6)', async () => {
        const acctEntity = createStubEntityInfo({ Name: 'Accounts', CanRead: true });
        const runViewSpy = vi.fn().mockImplementation(async () => ({
            Success: true,
            Results: [{ ID: 'a1', Name: 'Blue Cypress' }],
            UserViewRunID: '',
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        }));
        const provider: Partial<IMetadataProvider & IRunViewProvider> = {
            CurrentUser: { ID: 'u1', Name: 'Tester' } as UserInfo,
            Entities: [acctEntity],
            EntityByName: () => acctEntity,
            RunView: runViewSpy,
        };

        const reqA = { BlockID: 'same-id', Kind: 'EntityView' as const, EntityName: 'Accounts', ExtraFilter: "Name = 'A'" };
        const reqB = { BlockID: 'same-id', Kind: 'EntityView' as const, EntityName: 'Accounts', ExtraFilter: "Name = 'B'" };
        expect(ComputeEmbedCacheKey(reqA)).not.toBe(ComputeEmbedCacheKey(reqB));

        const session = new MJArtifactSessionController(provider as IMetadataProvider);
        const [r1, r2] = await Promise.all([session.HydrateEmbed(reqA), session.HydrateEmbed(reqA)]);
        expect(r1.Kind).toBe('tabular');
        expect(r2.Kind).toBe('tabular');
        expect(runViewSpy).toHaveBeenCalledTimes(1);

        session.Destroy();
    });
});
