import { describe, it, expect, vi } from 'vitest';
import { CompositeKey } from '@memberjunction/core';
import { IntegrationEngine, CanSoftDelete } from '../IntegrationEngine.js';
import type { MappedRecord, SyncResult } from '../types.js';

/**
 * #6805 E1–E9, E11 — Integration Engine soft-delete lifecycle with NetForum-style
 * `cst_delete_flag = '1'` fixture.
 */

type Row = Record<string, unknown>;

const TOMBSTONE_FIELDS = [
    '__mj_integration_SyncStatus',
    '__mj_integration_IsTombstoned',
    '__mj_integration_DeletedDetectedAt',
    '__mj_integration_LastSyncedAt',
];

function makeEntityMock(opts: {
    fields: string[];
    initial?: Row;
    deleteType?: 'Soft' | 'Hard';
    deleteResult?: boolean;
    restoreResult?: boolean;
    saveResult?: boolean;
    loadResult?: boolean;
}) {
    const data: Row = { ID: 'pk-1', ...(opts.initial ?? {}) };
    const entityInfo = {
        Name: 'NF Customers',
        DeleteType: opts.deleteType ?? 'Soft',
        PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
        Fields: opts.fields.map(Name => ({ Name, IsPrimaryKey: Name === 'ID' })),
    };
    const mock = {
        EntityInfo: entityInfo,
        Fields: entityInfo.Fields,
        PrimaryKey: CompositeKey.FromID(String(data.ID)),
        Dirty: false,
        LatestResult: { CompleteMessage: '' },
        TransactionGroup: null as unknown,
        NewRecord: vi.fn(() => { mock.Dirty = true; }),
        Set: vi.fn((k: string, v: unknown) => {
            if (data[k] !== v) {
                data[k] = v;
                mock.Dirty = true;
            }
        }),
        Get: vi.fn((k: string) => data[k]),
        InnerLoad: vi.fn().mockResolvedValue(opts.loadResult ?? true),
        LoadIncludeDeleted: vi.fn().mockResolvedValue(opts.loadResult ?? true),
        Save: vi.fn().mockResolvedValue(opts.saveResult ?? true),
        Delete: vi.fn(async () => {
            if (opts.deleteResult === false) return false;
            data.__mj_DeletedAt = '2026-12-01T12:00:00Z';
            data.cst_delete_flag = '1';
            return true;
        }),
        Restore: vi.fn(async () => {
            if (opts.restoreResult === false) return false;
            data.__mj_DeletedAt = null;
            data.cst_delete_flag = '0';
            return true;
        }),
        data,
    };
    return mock;
}

function makeEngine(entityMock: ReturnType<typeof makeEntityMock>, txSpies?: { begin: ReturnType<typeof vi.fn>; commit: ReturnType<typeof vi.fn>; rollback: ReturnType<typeof vi.fn> }) {
    const eng = Object.create(IntegrationEngine.prototype) as Record<string, unknown>;
    const provider = {
        EntityByName: vi.fn().mockReturnValue(entityMock.EntityInfo),
        GetEntityObject: vi.fn().mockResolvedValue(entityMock),
        BeginTransaction: txSpies?.begin ?? vi.fn().mockResolvedValue(undefined),
        CommitTransaction: txSpies?.commit ?? vi.fn().mockResolvedValue(undefined),
        RollbackTransaction: txSpies?.rollback ?? vi.fn().mockResolvedValue(undefined),
    };
    Object.defineProperty(eng, 'ProviderToUse', { get: () => provider });
    eng.queueRecordMap = vi.fn().mockResolvedValue(undefined);
    eng.validateEntity = vi.fn();
    return { eng: eng as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>, provider };
}

const netForumMap = {
    ID: 'em-nf',
    EntityID: 'ent-nf',
    Entity: 'NF Customers',
    ExternalObjectName: 'co_customer',
    DeleteBehavior: 'SoftDelete',
    Configuration: JSON.stringify({ sourceDeleteField: 'cst_delete_flag', sourceDeleteValue: '1' }),
};

const companyIntegration = { ID: 'ci-1' };
const user = { ID: 'u-1', Email: 'sync@test.com' };

function makeResult(): SyncResult {
    return {
        Success: true,
        RecordsProcessed: 0,
        RecordsCreated: 0,
        RecordsUpdated: 0,
        RecordsDeleted: 0,
        RecordsSkipped: 0,
        RecordsErrored: 0,
        Errors: [],
        StartedAt: new Date(),
        CompletedAt: new Date(),
    };
}

describe('IntegrationEngine delete indicator lifecycle (#6805 E1–E9, E11)', () => {
    it('E2: CanSoftDelete returns true for DeleteType=Soft entities even without tombstone columns', () => {
        expect(CanSoftDelete({ DeleteType: 'Soft', Fields: [{ Name: 'ID' }, { Name: 'Name' }] })).toBe(true);
        expect(CanSoftDelete({ DeleteType: 'Hard', Fields: [{ Name: 'ID' }, { Name: 'Name' }] })).toBe(false);
        expect(CanSoftDelete({ DeleteType: 'Hard', Fields: [{ Name: '__mj_integration_IsTombstoned' }] })).toBe(true);
    });

    it('E1 & E2: archiveRecord calls entity.Delete() on DeleteType=Soft entity without tombstone columns (no SOFT_DELETE_UNSUPPORTED)', async () => {
        const entity = makeEntityMock({
            fields: ['ID', 'Name', 'cst_delete_flag', '__mj_DeletedAt'],
            deleteType: 'Soft',
        });
        const { eng } = makeEngine(entity);
        const warnings: string[] = [];
        const logger = { warning: (_o: string, code: string) => warnings.push(code) };

        const outcome = await eng.archiveRecord(entity, netForumMap, logger);
        expect(outcome).toBe('archived');
        expect(entity.Delete).toHaveBeenCalledTimes(1);
        expect(entity.Save).not.toHaveBeenCalled();
        expect(warnings).toEqual([]);
    });

    it('E3: updateRecord loads soft-deleted row via LoadIncludeDeleted so it is found and skipped when source still flags deleted', async () => {
        const entity = makeEntityMock({
            fields: ['ID', 'Name', 'cst_delete_flag', '__mj_DeletedAt', ...TOMBSTONE_FIELDS],
            initial: {
                Name: 'Alice',
                cst_delete_flag: '1',
                __mj_DeletedAt: '2026-12-01T00:00:00Z',
                __mj_integration_IsTombstoned: true,
            },
            deleteType: 'Soft',
        });
        const { eng } = makeEngine(entity);
        const res = makeResult();
        const rec: MappedRecord = {
            ExternalRecord: { ExternalID: 'ext-1', ObjectType: 'co_customer', Fields: { cst_delete_flag: '1' } },
            MJEntityName: 'NF Customers',
            MappedFields: { Name: 'Alice' },
            ChangeType: 'Update',
            MatchedMJRecordID: 'pk-1',
            SourceDeleted: true,
        };

        await eng.updateRecord(rec, companyIntegration, netForumMap, res, user);
        expect(entity.LoadIncludeDeleted).toHaveBeenCalledTimes(1);
        expect(entity.InnerLoad).not.toHaveBeenCalled();
        expect(entity.Save).not.toHaveBeenCalled();
        expect(entity.Restore).not.toHaveBeenCalled();
        expect(res.RecordsSkipped).toBe(1);
    });

    it('E4: clearing source flag on integration-tombstoned soft-deleted row calls Restore() and saves updates', async () => {
        const entity = makeEntityMock({
            fields: ['ID', 'Name', 'cst_delete_flag', '__mj_DeletedAt', ...TOMBSTONE_FIELDS],
            initial: {
                Name: 'Alice Old',
                cst_delete_flag: '1',
                __mj_DeletedAt: '2026-12-01T00:00:00Z',
                __mj_integration_IsTombstoned: true,
                __mj_integration_SyncStatus: 'Archived',
            },
            deleteType: 'Soft',
        });
        const { eng } = makeEngine(entity);
        const res = makeResult();
        const rec: MappedRecord = {
            ExternalRecord: { ExternalID: 'ext-1', ObjectType: 'co_customer', Fields: { cst_delete_flag: '0' } },
            MJEntityName: 'NF Customers',
            MappedFields: { Name: 'Alice New' },
            ChangeType: 'Update',
            MatchedMJRecordID: 'pk-1',
            SourceDeleted: false,
        };

        await eng.updateRecord(rec, companyIntegration, netForumMap, res, user);
        expect(entity.LoadIncludeDeleted).toHaveBeenCalledTimes(1);
        expect(entity.Restore).toHaveBeenCalledTimes(1);
        expect(entity.Save).toHaveBeenCalledTimes(1);
        expect(entity.data.Name).toBe('Alice New');
        expect(entity.data.__mj_integration_IsTombstoned).toBe(false);
        expect(entity.data.__mj_DeletedAt).toBeNull();
    });

    it('E7 & E8: soft-deleted row WITHOUT integration tombstone (merge loser or manual MJ delete) is left deleted with SOFT_DELETED_IN_MJ warning', async () => {
        const entity = makeEntityMock({
            fields: ['ID', 'Name', 'cst_delete_flag', '__mj_DeletedAt', ...TOMBSTONE_FIELDS],
            initial: {
                Name: 'Merged Loser',
                cst_delete_flag: '1',
                __mj_DeletedAt: '2026-12-01T00:00:00Z',
                __mj_integration_IsTombstoned: false,
                __mj_integration_SyncStatus: 'Active',
            },
            deleteType: 'Soft',
        });
        const { eng } = makeEngine(entity);
        const warnings: string[] = [];
        const logger = { warning: (_o: string, code: string) => warnings.push(code) };
        const res = makeResult();
        const rec: MappedRecord = {
            ExternalRecord: { ExternalID: 'ext-1', ObjectType: 'co_customer', Fields: { cst_delete_flag: '0' } },
            MJEntityName: 'NF Customers',
            MappedFields: { Name: 'Active On Source' },
            ChangeType: 'Update',
            MatchedMJRecordID: 'pk-1',
            SourceDeleted: false,
        };

        await eng.updateRecord(rec, companyIntegration, netForumMap, res, user, undefined, undefined, undefined, logger);
        expect(entity.Restore).not.toHaveBeenCalled();
        expect(entity.Save).not.toHaveBeenCalled();
        expect(warnings).toEqual(['SOFT_DELETED_IN_MJ']);
        expect(res.RecordsSkipped).toBe(1);
    });

    it('E5: never-seen record arriving already flagged is created and soft-deleted in one transaction', async () => {
        const entity = makeEntityMock({
            fields: ['ID', 'Name', 'cst_delete_flag', '__mj_DeletedAt', ...TOMBSTONE_FIELDS],
            deleteType: 'Soft',
            loadResult: false,
        });
        const tx = { begin: vi.fn().mockResolvedValue(undefined), commit: vi.fn().mockResolvedValue(undefined), rollback: vi.fn().mockResolvedValue(undefined) };
        const { eng } = makeEngine(entity, tx);
        const rec: MappedRecord = {
            ExternalRecord: { ExternalID: 'ext-new', ObjectType: 'co_customer', Fields: { cst_delete_flag: '1' } },
            MJEntityName: 'NF Customers',
            MappedFields: { Name: 'Already Deleted' },
            ChangeType: 'Create',
            SourceDeleted: true,
        };

        const outcome = await eng.createRecord(rec, companyIntegration, netForumMap, user);
        expect(outcome).toBe('created');
        expect(tx.begin).toHaveBeenCalledTimes(1);
        expect(entity.Save).toHaveBeenCalledTimes(1);
        expect(entity.Delete).toHaveBeenCalledTimes(1);
        expect(tx.commit).toHaveBeenCalledTimes(1);
        expect(tx.rollback).not.toHaveBeenCalled();
    });

    it('E6: if Delete() fails in E5, transaction rolls back so no live row is left behind', async () => {
        const entity = makeEntityMock({
            fields: ['ID', 'Name', 'cst_delete_flag', '__mj_DeletedAt', ...TOMBSTONE_FIELDS],
            deleteType: 'Soft',
            loadResult: false,
            deleteResult: false,
        });
        const tx = { begin: vi.fn().mockResolvedValue(undefined), commit: vi.fn().mockResolvedValue(undefined), rollback: vi.fn().mockResolvedValue(undefined) };
        const { eng } = makeEngine(entity, tx);
        const rec: MappedRecord = {
            ExternalRecord: { ExternalID: 'ext-fail', ObjectType: 'co_customer', Fields: { cst_delete_flag: '1' } },
            MJEntityName: 'NF Customers',
            MappedFields: { Name: 'Fails Delete' },
            ChangeType: 'Create',
            SourceDeleted: true,
        };

        await expect(eng.createRecord(rec, companyIntegration, netForumMap, user)).rejects.toThrow(/Failed to soft-delete newly created/);
        expect(tx.begin).toHaveBeenCalledTimes(1);
        expect(tx.rollback).toHaveBeenCalledTimes(1);
        expect(tx.commit).not.toHaveBeenCalled();
    });
});
