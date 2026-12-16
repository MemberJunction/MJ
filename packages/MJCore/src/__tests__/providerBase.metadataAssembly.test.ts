import { describe, expect, it, vi } from 'vitest';
import { ApplicationInfo } from '../generic/applicationInfo';
import { EntityInfo, EntityFieldInfo, FieldPermissionAccess } from '../generic/entityInfo';
import type { DatasetResultType } from '../generic/interfaces';
import { MetadataFromSimpleObjectWithoutUser } from '../generic/providerBase';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';

class FreshProvider extends TestMetadataProvider {
    public readonly Policy = {
        ID: 'policy', EntityFieldID: 'FIELD-A', RoleID: 'reader',
        ReadAccess: FieldPermissionAccess.Deny, UpdateAccess: FieldPermissionAccess.NoAccess,
    };

    public constructor() {
        super();
        this.setMockDelay(0);
    }

    public Load() {
        return this.GetAllMetadata();
    }

    public override async GetDatasetByName(name: string): Promise<DatasetResultType> {
        const dataset = await super.GetDatasetByName(name);
        dataset.Results.push({
            Code: 'EntityFieldPermissions', EntityID: 'rules', EntityName: 'MJ: Entity Field Permissions',
            Results: [this.Policy],
        });
        return dataset;
    }
}

function fixture() {
    return {
        Entities: [{ ID: 'employees', Name: 'Employees', SchemaName: 'dbo' }],
        EntityFields: [
            { ID: 'field-b', EntityID: 'employees', Name: 'ID', Type: 'int', Sequence: 2, IsPrimaryKey: true },
            { ID: 'field-a', EntityID: 'employees', Name: 'Status', Type: 'nvarchar', Sequence: 1 },
        ],
        EntityFieldValues: [{ ID: 'active-value', EntityFieldID: 'field-a', Value: 'Active' }],
        Applications: [{ ID: 'app', Name: 'People' }],
        ApplicationEntities: [{ ID: 'link', EntityID: 'employees', ApplicationID: 'APP' }],
        ApplicationSettings: [{ ID: 'setting', ApplicationID: 'app', Name: 'Color' }],
        Roles: [{ ID: 'reader', Name: 'Reader' }],
    };
}

describe('fresh metadata assembly', () => {
    it('keeps fields deferred on the original graph and on a snapshot restored by a different provider', async () => {
        const provider = new FreshProvider();
        const data = fixture();
        const untouched = structuredClone(data);
        provider.setMockMetadata(data);
        const assigned = vi.spyOn(EntityFieldInfo.prototype, 'SetOwningEntity');
        try {
            const metadata = await provider.Load();
            expect(metadata.CurrentUser.ID).toBe('test-user-id');
            expect(metadata.AllApplications[0]).toBeInstanceOf(ApplicationInfo);
            expect(metadata.AllApplications[0].ApplicationEntities[0].EntityID).toBe('employees');
            expect(metadata.AllApplications[0].ApplicationSettings).toHaveLength(1);
            expect(metadata.AllRoles[0].Name).toBe('Reader');
            expect(metadata.AllEntities[0].IsFieldsLoaded).toBe(false);
            expect(assigned).not.toHaveBeenCalled();
            const other = new FreshProvider();
            const restored = MetadataFromSimpleObjectWithoutUser(JSON.parse(JSON.stringify(metadata)), other);
            expect(restored?.AllEntities[0]).not.toBe(metadata.AllEntities[0]);
            expect(assigned).not.toHaveBeenCalled();
            for (const [info, owner] of [[metadata, provider], [restored, other]] as const) {
                const entity = info!.AllEntities[0];
                expect(entity).toBeInstanceOf(EntityInfo);
                expect(entity.OwningProvider).toBe(owner);
                expect(entity.Fields.map(f => f.Name)).toEqual(['Status', 'ID']);
                expect(entity.Fields[0].OwningProvider).toBe(owner);
                expect(entity.Fields[0].FieldPermissions[0].RoleID).toBe('reader');
                expect(entity.Fields[0].FieldPermissions[0].ReadAccess).toBe(FieldPermissionAccess.Deny);
                expect(entity.Fields[0].EntityFieldValues[0].Value).toBe('Active');
                expect(entity.PrimaryKeys[0].Name).toBe('ID');
                expect(assigned).toHaveBeenCalledWith(entity);
            }
            expect(assigned).toHaveBeenCalledTimes(4);
            expect(data).toEqual(untouched);
        } finally {
            assigned.mockRestore();
        }
    });

    it.each(['ApplicationEntities', 'ApplicationSettings'])('does not cache an incomplete application graph missing %s', async code => {
        const provider = new FreshProvider();
        provider.setMockMetadata(fixture());
        const read = provider.GetDatasetByName.bind(provider);
        vi.spyOn(provider, 'GetDatasetByName').mockImplementation(async name => {
            const response = await read(name);
            return { ...response, Results: response.Results.filter(row => row.Code !== code) };
        });
        const write = vi.spyOn(provider, 'CacheDataset');
        expect(await provider.Load()).toBeUndefined();
        expect(write).not.toHaveBeenCalled();
        expect(provider.LastMetadataLoadError?.message).toContain(code);
    });

    it('preserves link and setting order, ownership and empty groups across case variants', async () => {
        const provider = new FreshProvider();
        const data = fixture();
        data.Applications.push({ ID: 'empty', Name: 'Empty' }, { ID: 'APP', Name: 'Duplicate' });
        data.ApplicationEntities.push({ ID: 'second', EntityID: 'other', ApplicationID: ' app ' });
        data.ApplicationSettings.push(
            { ID: 'orphan', Name: 'Unused', ApplicationID: 'missing' },
            { ID: 'also', Name: 'Also', ApplicationID: ' APP ' },
        );
        provider.setMockMetadata(data);
        const { AllApplications: apps } = await provider.Load();
        const first = apps.find(app => app.Name === 'People')!;
        const empty = apps.find(app => app.Name === 'Empty')!;
        const duplicate = apps.find(app => app.Name === 'Duplicate')!;
        expect(first.ApplicationEntities.map(link => link.ID)).toEqual(['link', 'second']);
        expect(first.ApplicationSettings.map(setting => setting.ID)).toEqual(['setting', 'also']);
        expect(first.ApplicationSettings[1].OwningProvider).toBe(provider);
        expect(first.ApplicationEntities[1].OwningProvider).toBe(provider);
        expect(empty.ApplicationEntities).toHaveLength(0);
        expect(empty.ApplicationSettings).toHaveLength(0);
        expect(duplicate.ApplicationEntities[0].ID).toBe('link');
        expect(duplicate.ApplicationEntities[0]).not.toBe(first.ApplicationEntities[0]);
    });

    it('isolates the deferred value and permission rows from subsequent dataset edits', async () => {
        const provider = new FreshProvider();
        const data = fixture();
        provider.setMockMetadata(data);
        const result = await provider.Load();
        data.EntityFieldValues[0].Value = 'changed outside';
        provider.Policy.RoleID = 'other';
        const field = result.AllEntities[0].Fields[0];
        expect(field.FieldPermissions[0].RoleID).toBe('reader');
        expect(field.EntityFieldValues[0].Value).toBe('Active');
    });

    it('does not adopt entities returned by a custom post-processor', async () => {
        const original = new FreshProvider();
        class Custom extends FreshProvider {
            public readonly CustomEntity = new EntityInfo({
                ID: 'a', Name: 'Custom',
                EntityFields: [{
                    ID: 'field', Name: 'Flag', Type: 'nvarchar', DefaultValue: "('NULL')",
                    EntityFieldValues: [{ ID: 'v', Sequence: 7, Value: 'Open' }],
                    EntityFieldPermissions: [this.Policy],
                }],
            }, original);
            protected override PostProcessEntityMetadata(): EntityInfo[] {
                return [this.CustomEntity];
            }
        }
        const provider = new Custom();
        provider.setMockMetadata(fixture());
        const result = await provider.Load();
        expect(result.AllEntities[0].Name).toBe('Custom');
        expect(result.AllEntities[0]).not.toBe(provider.CustomEntity);
        expect(result.AllEntities[0].OwningProvider).toBe(provider);
        const field = result.AllEntities[0].Fields[0];
        const source = provider.CustomEntity.Fields[0];
        expect(field).not.toBe(source);
        expect(field.OwningProvider).toBe(provider);
        expect(source.OwningProvider).toBe(original);
        expect(field.DefaultValue).toBe('NULL');
        expect(field.EntityFieldValues[0]).toMatchObject({ ID: 'v', Sequence: 7 });
        expect(field.EntityFieldValues[0]).not.toBe(source.EntityFieldValues[0]);
        expect(field.FieldPermissions[0]).not.toBe(source.FieldPermissions[0]);
    });
});
