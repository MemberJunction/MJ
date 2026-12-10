/**
 * Verifies that `ListOperations.RefreshFromSource` uses real `ComputeUserViewFingerprintAsync`
 * to detect `FilterState` edits on runtime-compiled User Views (whose stored `WhereClause` stays
 * `'1 = 0'`) as `SOURCE_CHANGED`, while keeping the fingerprint stable when only a referenced
 * exclusion list's members change.
 */
import { describe, expect, it, vi } from 'vitest';
import { ComputeUserViewFingerprintAsync, RUNTIME_COMPILED_VIEW_WHERE_CLAUSE } from '@memberjunction/core-entities';

const mockRunView = vi.fn();
const mockGetEntityObject = vi.fn();
const mockAudit = vi.fn();

const USERS_ENTITY = {
    ID: 'entity-users',
    Name: 'MJ: Users',
    PrimaryKeys: [{ Name: 'ID' }],
    FirstPrimaryKey: { Name: 'ID' },
};

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    class RunView {
        static FromMetadataProvider() {
            return new RunView();
        }
        static async GetEntityNameFromRunViewParams(): Promise<string> {
            return 'MJ: Users';
        }
        RunView(params: unknown) {
            return mockRunView(params);
        }
    }
    class Metadata {
        static get Provider() {
            return { ScreenClientClause: () => undefined };
        }
        get Entities() {
            return [USERS_ENTITY];
        }
        EntityByName(name: string) {
            return name === 'MJ: Users' ? USERS_ENTITY : undefined;
        }
        EntityByID(id: string) {
            return id === USERS_ENTITY.ID ? USERS_ENTITY : undefined;
        }
        GetEntityObject(entityName: string) {
            return mockGetEntityObject(entityName);
        }
    }
    return {
        ...actual,
        RunView,
        Metadata,
        LogError: () => {},
        LogStatus: () => {},
    };
});

vi.mock('../listAuditLog', () => ({
    EmitListAuditLog: (entry: unknown) => mockAudit(entry),
}));

import { ListOperations } from '../ListOperations';

describe('ListOperations.RefreshFromSource — runtime-compiled User Views', () => {
    const OWNER = { ID: 'owner-1', Name: 'Owner', Email: 'owner@x', UserRoles: [] } as never;

    it('returns SOURCE_CHANGED when runtime FilterState changes (WhereClause stays 1 = 0) and stays clean when only list members change', async () => {
        const exclusionListId = '22222222-3333-4444-5555-666666666666';
        const filterV1 = JSON.stringify({
            logic: 'and',
            filters: [
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: { logic: 'and', filters: [{ field: 'Role', operator: 'eq', value: 'Admin' }] },
                },
                { list: { listId: exclusionListId }, quantifier: 'none' },
            ],
        });
        const filterV2 = JSON.stringify({
            logic: 'and',
            filters: [
                {
                    related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                    quantifier: 'any',
                    where: { logic: 'and', filters: [{ field: 'Role', operator: 'eq', value: 'Developer' }] },
                },
                { list: { listId: exclusionListId }, quantifier: 'none' },
            ],
        });

        const viewRecord = {
            ID: 'view-runtime-1',
            Name: 'Runtime View',
            EntityID: USERS_ENTITY.ID,
            WhereClause: RUNTIME_COMPILED_VIEW_WHERE_CLAUSE,
            CustomWhereClause: false,
            SmartFilterEnabled: false,
            SmartFilterWhereClause: null,
            Properties: null,
            AlternateBaseView: null,
            FilterState: filterV1,
            Load: vi.fn().mockResolvedValue(true),
        };

        const fpV1 = await ComputeUserViewFingerprintAsync(viewRecord);
        const listRecord = {
            ID: 'list-1',
            Name: 'Synced List',
            EntityID: USERS_ENTITY.ID,
            UserID: 'owner-1',
            SourceViewID: viewRecord.ID,
            SourceQueryID: null,
            SourceQueryParameters: null,
            SourceQueryKeyField: null,
            SourceFingerprint: fpV1,
            RefreshRoutineID: null,
            RefreshMode: 'Sync' as const,
            UseSnapshot: false,
            LastRefreshedAt: null,
            LastRefreshedByUserID: null,
            LatestResult: { CompleteMessage: '' },
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        };

        mockGetEntityObject.mockImplementation(async (entityName: string) => {
            if (entityName === 'MJ: Lists') return listRecord;
            if (entityName === 'MJ: User Views') return viewRecord;
            return { NewRecord: vi.fn(), Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true) };
        });

        // 1. Mutating an exclusion list's members changes RunView results ONLY (not view.FilterState):
        //    fingerprint stays equal -> RefreshFromSource proceeds without SOURCE_CHANGED.
        mockRunView.mockImplementation(async (params: { EntityName?: string; ViewID?: string }) => {
            if (params.EntityName === 'MJ: List Details') {
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
            }
            return { Success: true, Results: [{ ID: 'user-1' }], RowCount: 1, TotalRowCount: 1 };
        });
        const ops = new ListOperations(OWNER);
        const unchangedRes = await ops.RefreshFromSource(listRecord.ID, 'Additive', { ConfirmDrops: false });
        expect(unchangedRes.Success).toBe(true);
        expect(unchangedRes.ResultCode).not.toBe('SOURCE_CHANGED');

        // 2. Editing view.FilterState while WhereClause remains '1 = 0' changes the fingerprint -> SOURCE_CHANGED!
        viewRecord.FilterState = filterV2;
        const changedRes = await ops.RefreshFromSource(listRecord.ID, 'Additive', { ConfirmDrops: false });
        expect(changedRes.Success).toBe(false);
        expect(changedRes.ResultCode).toBe('SOURCE_CHANGED');
    });
});
