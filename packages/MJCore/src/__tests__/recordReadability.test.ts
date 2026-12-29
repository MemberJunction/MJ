import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityInfo } from '../generic/entityInfo';
import { UserInfo } from '../generic/securityInfo';
import type { IMetadataProvider } from '../generic/interfaces';
import {
    ClearAllDataHooks,
    ClearEntitySingleRecordReadCheckers,
    ClearPostRunViewProtectedEntities,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RegisterPostRunViewProtectedEntity,
    type PostRunViewHook,
} from '../generic/dataHooks';
import { RecordPassesReadHooks, UserReadsEveryRecord } from '../generic/recordReadability';

function makeEntity(
    id: string,
    name: string,
    options?: {
        canRead?: boolean;
        readFilter?: string;
        parentChain?: EntityInfo[];
        primaryKeys?: string[];
    }
): EntityInfo {
    const pkNames = options?.primaryKeys ?? ['ID'];
    const entity = new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: 'dbo',
        BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
        BaseView: `vw${name.replace(/[^A-Za-z0-9]/g, '')}`,
        Fields: pkNames.map((pkName, index) => ({
            ID: `${id}-pk-${index}`,
            EntityID: id,
            Name: pkName,
            Entity: name,
            Type: 'uniqueidentifier',
            IsPrimaryKey: true,
            Sequence: index + 1,
        })),
    });

    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
        CanRead: options?.canRead ?? true,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
    });
    vi.spyOn(entity, 'GetEffectiveRowFilterWhereClause').mockReturnValue(options?.readFilter ?? '');
    if (options?.parentChain) {
        vi.spyOn(entity, 'ParentChain', 'get').mockReturnValue(options.parentChain);
    }
    return entity;
}

function makeUser(): UserInfo {
    const user = new UserInfo();
    user.ID = 'u-1';
    user.Name = 'Test User';
    return user;
}

describe('UserReadsEveryRecord', () => {
    afterEach(() => {
        ClearAllDataHooks();
        ClearPostRunViewProtectedEntities();
        ClearEntitySingleRecordReadCheckers();
        vi.restoreAllMocks();
    });

    it('returns true when the entity and its IS-A ancestors are readable, unfiltered, and unhooked', () => {
        const ancestor = makeEntity('e-parent', 'Base Items');
        const child = makeEntity('e-child', 'Sub Items', { parentChain: [ancestor] });

        expect(UserReadsEveryRecord(child, makeUser())).toBe(true);
    });

    it('returns false when an IS-A ancestor has a read RLS filter', () => {
        const ancestor = makeEntity('e-parent', 'Base Items', { readFilter: "OwnerID = 'u-1'" });
        const child = makeEntity('e-child', 'Sub Items', { parentChain: [ancestor] });

        expect(UserReadsEveryRecord(child, makeUser())).toBe(false);
    });

    it('returns false when an IS-A ancestor lacks CanRead', () => {
        const ancestor = makeEntity('e-parent', 'Base Items', { canRead: false });
        const child = makeEntity('e-child', 'Sub Items', { parentChain: [ancestor] });

        expect(UserReadsEveryRecord(child, makeUser())).toBe(false);
    });

    it('returns false when an IS-A ancestor is PostRunView-protected', () => {
        const ancestor = makeEntity('e-parent', 'Protected Base Items');
        const child = makeEntity('e-child', 'Sub Items', { parentChain: [ancestor] });
        RegisterPostRunViewProtectedEntity('Protected Base Items');

        expect(UserReadsEveryRecord(child, makeUser())).toBe(false);
    });

    it('returns false when the entity or an IS-A ancestor has a registered single-record read checker', () => {
        const entity = makeEntity('e-direct', 'Guarded Direct Entity');
        RegisterEntitySingleRecordReadChecker('Guarded Direct Entity', async () => true);
        expect(UserReadsEveryRecord(entity, makeUser())).toBe(false);

        const ancestor = makeEntity('e-parent', 'Guarded Ancestor Entity');
        const child = makeEntity('e-child', 'Child Of Guarded Ancestor', { parentChain: [ancestor] });
        RegisterEntitySingleRecordReadChecker('Guarded Ancestor Entity', async () => true);
        expect(UserReadsEveryRecord(child, makeUser())).toBe(false);
    });

    it('returns false when the entity or an IS-A ancestor is in the hardcoded row-restricted entity list', () => {
        const artifacts = makeEntity('e-art', 'MJ: Artifacts');
        expect(UserReadsEveryRecord(artifacts, makeUser())).toBe(false);

        const tokens = makeEntity('e-tok', 'MJ: User Connected Account Tokens');
        expect(UserReadsEveryRecord(tokens, makeUser())).toBe(false);

        const childOfArtifacts = makeEntity('e-art-child', 'Custom Artifacts', { parentChain: [artifacts] });
        expect(UserReadsEveryRecord(childOfArtifacts, makeUser())).toBe(false);
    });
});

describe('RecordPassesReadHooks', () => {
    afterEach(() => {
        ClearAllDataHooks();
        ClearPostRunViewProtectedEntities();
        ClearEntitySingleRecordReadCheckers();
        vi.restoreAllMocks();
    });

    it('returns true when a PostRunView hook returns the same record or a redacted clone with the same PK', async () => {
        const entity = makeEntity('e-1', 'Guarded Records');
        const provider = {
            EntityByName: (name: string) => (name === entity.Name ? entity : undefined),
        } as unknown as IMetadataProvider;
        RegisterPostRunViewProtectedEntity(entity.Name);

        const cloneHook: PostRunViewHook = (_params, results) => ({
            ...results,
            Results: results.Results.map((r) => ({ ...(r as Record<string, unknown>), Secret: null })),
        });
        RegisterDataHook('PostRunView', cloneHook);

        const row = { ID: 'rec-1', Secret: 'hidden' };
        expect(await RecordPassesReadHooks(entity.Name, row, makeUser(), provider)).toBe(true);
        expect(await RecordPassesReadHooks(entity.Name, row, makeUser())).toBe(true);
    });

    it('returns false when a PostRunView hook replaces the row with a different record (provider PK check)', async () => {
        const entity = makeEntity('e-comp', 'Composite Guarded Records', {
            primaryKeys: ['TenantID', 'ItemID'],
        });
        const provider = {
            EntityByName: (name: string) => (name === entity.Name ? entity : undefined),
        } as unknown as IMetadataProvider;
        RegisterPostRunViewProtectedEntity(entity.Name);

        const substituteHook: PostRunViewHook = (_params, results) => ({
            ...results,
            Results: [{ TenantID: 't-1', ItemID: 'item-other' }],
        });
        RegisterDataHook('PostRunView', substituteHook);

        const requestedRow = { TenantID: 't-1', ItemID: 'item-1' };
        expect(await RecordPassesReadHooks(entity.Name, requestedRow, makeUser(), provider)).toBe(false);
    });

    it('returns false when a PostRunView hook replaces the row with a different ID without a provider', async () => {
        const entityName = 'ID Guarded Records';
        RegisterPostRunViewProtectedEntity(entityName);

        const substituteHook: PostRunViewHook = (_params, results) => ({
            ...results,
            Results: [{ ID: 'rec-other' }],
        });
        RegisterDataHook('PostRunView', substituteHook);

        expect(await RecordPassesReadHooks(entityName, { ID: 'rec-1' }, makeUser())).toBe(false);
    });

    it('returns false when a PostRunView hook replaces a non-ID row with a different object without a provider', async () => {
        const entityName = 'NoID Guarded Records';
        RegisterPostRunViewProtectedEntity(entityName);

        const substituteHook: PostRunViewHook = (_params, results) => ({
            ...results,
            Results: [{ Code: 'other' }],
        });
        RegisterDataHook('PostRunView', substituteHook);

        expect(await RecordPassesReadHooks(entityName, { Code: 'orig' }, makeUser())).toBe(false);
    });

    it('falls back to identity check when provider.EntityByName returns a stub without PrimaryKeys', async () => {
        const entityName = 'Partial Entity Stub';
        const provider = {
            EntityByName: () => ({ Name: entityName }),
        } as unknown as IMetadataProvider;
        const row = { ID: 'rec-1', Name: 'alpha' };

        expect(await RecordPassesReadHooks(entityName, row, makeUser(), provider)).toBe(true);
    });
});
