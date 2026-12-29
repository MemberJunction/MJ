import { describe, it, expect, vi } from 'vitest';
import { BaseEntity, EntityField } from '../generic/baseEntity';
import { EntityFieldInfo, EntityFieldTSType, EntityInfo, RecordChange } from '../generic/entityInfo';
import type { EntityDeleteOptions, EntitySaveOptions, IEntityDataProvider } from '../generic/interfaces';
import type { CompositeKey } from '../generic/compositeKey';
import type { UserInfo } from '../generic/securityInfo';

function createNullableBitFieldInfo(name: string = 'DefaultAutoRenew'): EntityFieldInfo {
    return new EntityFieldInfo({
        ID: '00000000-0000-0000-0000-000000000002',
        Name: name,
        DisplayName: name,
        Type: 'bit',
        Length: 1,
        AllowsNull: true,
        ReadOnly: false,
        SkipValidation: false,
        DefaultValue: null,
        Entity: 'Contract Types',
        IsPrimaryKey: false,
        IsUnique: false,
        IsVirtual: false,
        AutoIncrement: false,
        IncludeInUserSearchAPI: false,
        IncludeRelatedEntityNameFieldInBaseView: false,
        DefaultInView: false,
        AllowUpdateAPI: true,
        AllowUpdateInInterface: true,
    });
}

function createLoadedBooleanField(initialValue: unknown): EntityField {
    const field = new EntityField(createNullableBitFieldInfo());
    field.Value = initialValue;
    field.ResetOldValue();
    return field;
}

class ContractTypeTestEntity extends BaseEntity {
    public get AutoRenewField(): EntityField {
        const field = this.GetFieldByName('DefaultAutoRenew');
        if (!field) {
            throw new Error('DefaultAutoRenew field not found');
        }
        return field;
    }

    public override CheckPermissions(): boolean {
        return true;
    }
}

function createTestEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: '00000000-0000-0000-0000-000000000001',
        Name: 'Contract Types',
        SchemaName: 'dbo',
        BaseTable: 'ContractType',
        BaseView: 'vwContractTypes',
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        AllowAllRowsAPI: true,
        Fields: [
            {
                ID: '00000000-0000-0000-0000-000000000010',
                Name: 'ID',
                DisplayName: 'ID',
                Type: 'uniqueidentifier',
                Length: 16,
                AllowsNull: false,
                ReadOnly: true,
                SkipValidation: true,
                IsPrimaryKey: true,
                IsUnique: true,
                DefaultValue: null,
                AllowUpdateAPI: false,
            },
            {
                ID: '00000000-0000-0000-0000-000000000011',
                Name: 'DefaultAutoRenew',
                DisplayName: 'Default Auto Renew',
                Type: 'bit',
                Length: 1,
                AllowsNull: true,
                ReadOnly: false,
                SkipValidation: false,
                IsPrimaryKey: false,
                IsUnique: false,
                DefaultValue: null,
                AllowUpdateAPI: true,
            },
        ],
    });
}

function createMockEntityProvider() {
    const saveSpy = vi.fn(
        async (entity: BaseEntity, _user: UserInfo, _options: EntitySaveOptions): Promise<Record<string, unknown>> => ({
            ID: entity.GetFieldByName('ID')?.Value,
            DefaultAutoRenew: entity.GetFieldByName('DefaultAutoRenew')?.Value,
        })
    );
    const provider: IEntityDataProvider = {
        Config: vi.fn(async () => true),
        Load: vi.fn(async () => ({})),
        Save: saveSpy,
        Delete: vi.fn(async (_e: BaseEntity, _opts: EntityDeleteOptions, _user: UserInfo) => true),
        GetRecordChanges: vi.fn(async (_name: string, _key: CompositeKey): Promise<RecordChange[]> => []),
    };
    return { provider, saveSpy };
}

describe('EntityField.Dirty for nullable boolean/bit fields (#6476)', () => {
    it('uses EntityFieldTSType.Boolean for nullable bit metadata', () => {
        const fieldInfo = createNullableBitFieldInfo();
        expect(fieldInfo.TSType).toBe(EntityFieldTSType.Boolean);
        expect(fieldInfo.AllowsNull).toBe(true);
    });

    it.each([
        ['false -> null', false, null],
        ['null -> false', null, false],
        ['false -> undefined', false, undefined],
        ['undefined -> false', undefined, false],
        ['true -> null', true, null],
        ['null -> true', null, true],
        ['0 -> null', 0, null],
        ['null -> 0', null, 0],
        ['NaN -> false', NaN, false],
        ['false -> NaN', false, NaN],
        ['NaN -> true', NaN, true],
        ['true -> NaN', true, NaN],
        ['false -> true', false, true],
        ['true -> false', true, false],
    ])('reports Dirty === true for %s', (_label, oldValue, newValue) => {
        const field = createLoadedBooleanField(oldValue);
        expect(field.Dirty).toBe(false);

        field.Value = newValue;
        expect(field.Dirty).toBe(true);
    });

    it.each([
        ['null -> undefined', null, undefined],
        ['null -> null', null, null],
        ['undefined -> null', undefined, null],
        ['undefined -> undefined', undefined, undefined],
        ['false -> false', false, false],
        ['false -> 0', false, 0],
        ['true -> 1', true, 1],
        ['true -> "true"', true, 'true'],
        ['true -> "1"', true, '1'],
        ['false -> "0"', false, '0'],
    ])('reports Dirty === false for %s', (_label, oldValue, newValue) => {
        const field = createLoadedBooleanField(oldValue);
        expect(field.Dirty).toBe(false);

        field.Value = newValue;
        expect(field.Dirty).toBe(false);
    });

    it('becomes clean again when reverted between null and false', () => {
        const fromFalse = createLoadedBooleanField(false);
        fromFalse.Value = null;
        expect(fromFalse.Dirty).toBe(true);
        fromFalse.Value = false;
        expect(fromFalse.Dirty).toBe(false);

        const fromNull = createLoadedBooleanField(null);
        fromNull.Value = false;
        expect(fromNull.Dirty).toBe(true);
        fromNull.Value = null;
        expect(fromNull.Dirty).toBe(false);
    });

    it('marks BaseEntity dirty and triggers provider Save for false -> null and null -> false', async () => {
        const entityInfo = createTestEntityInfo();
        const pk = '11111111-1111-1111-1111-111111111111';

        const { provider: p1, saveSpy: save1 } = createMockEntityProvider();
        const recordFromFalse = new ContractTypeTestEntity(entityInfo, p1);
        await recordFromFalse.LoadFromData({ ID: pk, DefaultAutoRenew: false });
        expect(recordFromFalse.Dirty).toBe(false);

        recordFromFalse.AutoRenewField.Value = null;
        expect(recordFromFalse.AutoRenewField.Dirty).toBe(true);
        expect(recordFromFalse.Dirty).toBe(true);
        const saved1 = await recordFromFalse.Save();
        expect(saved1, recordFromFalse.LatestResult?.CompleteMessage).toBe(true);
        expect(save1).toHaveBeenCalledTimes(1);
        expect(save1.mock.calls[0]?.[0].GetFieldByName('DefaultAutoRenew')?.Value).toBeNull();

        const { provider: p2, saveSpy: save2 } = createMockEntityProvider();
        const recordFromNull = new ContractTypeTestEntity(entityInfo, p2);
        await recordFromNull.LoadFromData({ ID: pk, DefaultAutoRenew: null });
        expect(recordFromNull.Dirty).toBe(false);

        recordFromNull.AutoRenewField.Value = false;
        expect(recordFromNull.AutoRenewField.Dirty).toBe(true);
        expect(recordFromNull.Dirty).toBe(true);
        const saved2 = await recordFromNull.Save();
        expect(saved2, recordFromNull.LatestResult?.CompleteMessage).toBe(true);
        expect(save2).toHaveBeenCalledTimes(1);
        expect(save2.mock.calls[0]?.[0].GetFieldByName('DefaultAutoRenew')?.Value).toBe(false);
    });

    it('keeps BaseEntity clean and skips provider Save for null -> undefined and false -> false', async () => {
        const entityInfo = createTestEntityInfo();
        const pk = '22222222-2222-2222-2222-222222222222';

        const { provider: p1, saveSpy: save1 } = createMockEntityProvider();
        const recordFromNull = new ContractTypeTestEntity(entityInfo, p1);
        await recordFromNull.LoadFromData({ ID: pk, DefaultAutoRenew: null });
        recordFromNull.AutoRenewField.Value = undefined;
        expect(recordFromNull.AutoRenewField.Dirty).toBe(false);
        expect(recordFromNull.Dirty).toBe(false);
        await recordFromNull.Save();
        expect(save1).not.toHaveBeenCalled();

        const { provider: p2, saveSpy: save2 } = createMockEntityProvider();
        const recordFromFalse = new ContractTypeTestEntity(entityInfo, p2);
        await recordFromFalse.LoadFromData({ ID: pk, DefaultAutoRenew: false });
        recordFromFalse.AutoRenewField.Value = false;
        expect(recordFromFalse.AutoRenewField.Dirty).toBe(false);
        expect(recordFromFalse.Dirty).toBe(false);
        await recordFromFalse.Save();
        expect(save2).not.toHaveBeenCalled();
    });
});
