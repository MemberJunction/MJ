import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityInfo } from '../generic/entityInfo';
import { UserInfo } from '../generic/securityInfo';
import type { IMetadataProvider } from '../generic/interfaces';
import {
    ClearAllDataHooks,
    RegisterDataHook,
    RegisterEntityScopedPostRunViewHook,
    type PostRunViewHook,
} from '../generic/dataHooks';
import { ParseStoredRecordKey, ReadHooksApplyTo, ReadableRecordKeyTexts, RecordPassesReadHooks, UserReadsEveryRecord } from '../generic/recordReadability';
import { CompositeKey } from '../generic/compositeKey';
import type { RunViewParams } from '../views/runView';
import { Metadata } from '../generic/metadata';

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
    vi.spyOn(entity, 'GetUserRowLevelSecurityWhereClause').mockReturnValue(options?.readFilter ?? '');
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

    it('returns false when a server read hook is registered', () => {
        const ancestor = makeEntity('e-parent', 'Base Items');
        const child = makeEntity('e-child', 'Sub Items', { parentChain: [ancestor] });
        RegisterDataHook('PostRunView', ((_params, results) => results) as PostRunViewHook);

        expect(UserReadsEveryRecord(child, makeUser())).toBe(false);
    });

    it('applies an entity-scoped read hook to its own entities only', () => {
        RegisterEntityScopedPostRunViewHook(((_params, results) => results) as PostRunViewHook, ['Guarded Items']);

        expect(ReadHooksApplyTo('guarded items')).toBe(true);
        expect(ReadHooksApplyTo('Other Items')).toBe(false);
        expect(UserReadsEveryRecord(makeEntity('e-other', 'Other Items'), makeUser())).toBe(true);
        expect(UserReadsEveryRecord(makeEntity('e-guarded', 'Guarded Items'), makeUser())).toBe(false);

        RegisterDataHook('PostRunView', ((_params, results) => results) as PostRunViewHook);
        expect(ReadHooksApplyTo('Other Items')).toBe(true);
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
        vi.restoreAllMocks();
    });

    it('returns true when a PostRunView hook returns the same record or a redacted clone with the same PK', async () => {
        const entity = makeEntity('e-1', 'Guarded Records');
        const provider = {
            EntityByName: (name: string) => (name === entity.Name ? entity : undefined),
        } as unknown as IMetadataProvider;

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

        const substituteHook: PostRunViewHook = (_params, results) => ({
            ...results,
            Results: [{ ID: 'rec-other' }],
        });
        RegisterDataHook('PostRunView', substituteHook);

        expect(await RecordPassesReadHooks(entityName, { ID: 'rec-1' }, makeUser())).toBe(false);
    });

    it('returns false when a PostRunView hook replaces a non-ID row with a different object without a provider', async () => {
        const entityName = 'NoID Guarded Records';

        const substituteHook: PostRunViewHook = (_params, results) => ({
            ...results,
            Results: [{ Code: 'other' }],
        });
        RegisterDataHook('PostRunView', substituteHook);

        expect(await RecordPassesReadHooks(entityName, { Code: 'orig' }, makeUser())).toBe(false);
    });

    it('compares a copied row by the primary key of the global provider\'s entity when no provider is passed', async () => {
        const entity = makeEntity('e-glob', 'Globally Known Records', { primaryKeys: ['TenantID', 'ItemID'] });
        const previous = Metadata.Provider;
        Metadata.Provider = { EntityByName: (name: string) => (name === entity.Name ? entity : undefined) } as unknown as IMetadataProvider;
        try {
            const copyHook: PostRunViewHook = (_params, results) => ({
                ...results,
                Results: results.Results.map((r) => ({ ...(r as Record<string, unknown>) })),
            });
            RegisterDataHook('PostRunView', copyHook);

            expect(await RecordPassesReadHooks(entity.Name, { TenantID: 't-1', ItemID: 'item-1' }, makeUser())).toBe(true);
        } finally {
            Metadata.Provider = previous;
        }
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

describe('ParseStoredRecordKey', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('reads a bare value for a single-column key and the prefixed form for any key', () => {
        const single = makeEntity('e-one', 'Single Key Records');
        expect(ParseStoredRecordKey(single, 'rec-1')?.GetValueByFieldName('ID')).toBe('rec-1');
        expect(ParseStoredRecordKey(single, 'id|rec-1')?.GetValueByFieldName('ID')).toBe('rec-1');

        const composite = makeEntity('e-two', 'Composite Key Records', { primaryKeys: ['TenantID', 'ItemID'] });
        const key = ParseStoredRecordKey(composite, 'ItemID|item-1||TenantID|t-1');
        expect(key?.KeyValuePairs.map((kv) => kv.FieldName)).toEqual(['TenantID', 'ItemID']);
        expect(key?.GetValueByFieldName('ItemID')).toBe('item-1');
    });

    it('returns null for a value that does not fit the entity key', () => {
        const single = makeEntity('e-one', 'Single Key Records');
        const composite = makeEntity('e-two', 'Composite Key Records', { primaryKeys: ['TenantID', 'ItemID'] });

        expect(ParseStoredRecordKey(single, 'OtherID|rec-1')).toBeNull();
        expect(ParseStoredRecordKey(composite, 'item-1')).toBeNull();
        expect(ParseStoredRecordKey(composite, 'TenantID|t-1')).toBeNull();
        expect(ParseStoredRecordKey(composite, 'TenantID|t-1||TenantID|t-2')).toBeNull();
        expect(ParseStoredRecordKey(single, '')).toBeNull();
    });

    it('returns null when a segment of a prefixed key has no value', () => {
        const composite = makeEntity('e-two', 'Composite Key Records', { primaryKeys: ['TenantID', 'ItemID'] });

        expect(ParseStoredRecordKey(composite, 'TenantID|t-1||ItemID')).toBeNull();
    });

    it('keeps the whole value when a key value contains the value delimiter', () => {
        const composite = makeEntity('e-two', 'Composite Key Records', { primaryKeys: ['TenantID', 'ItemID'] });

        const key = ParseStoredRecordKey(composite, 'TenantID|t|1||ItemID|item-1');
        expect(key?.GetValueByFieldName('TenantID')).toBe('t|1');
        expect(key?.GetValueByFieldName('ItemID')).toBe('item-1');
    });
});

describe('ReadableRecordKeyTexts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('doubles embedded single quotes in the read filter', async () => {
        const entity = makeEntity('e-names', 'Named Records', { primaryKeys: ['Name'] });
        const provider = { RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }) } as unknown as IMetadataProvider;
        const seen: RunViewParams[] = [];

        await ReadableRecordKeyTexts(provider, makeUser(), entity, [CompositeKey.FromKeyValuePair('Name', "O'Brien")], (p) => seen.push(p));

        expect(seen).toHaveLength(1);
        expect(seen[0].ExtraFilter).toBe("(Name='O''Brien')");
    });
});
