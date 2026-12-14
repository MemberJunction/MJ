import { describe, expect, it } from 'vitest';
import { EntityInfo, type IMetadataProvider, type RunViewParams, UserInfo } from '@memberjunction/core';
import {
    BrandKitEngine,
    MJBrandEntity,
    MJBrandKitEntity,
    MJBrandKitVersionEntity,
} from '../index';

const BRAND_ID = '11111111-1111-4111-8111-111111111101';
const KIT_ID = '22222222-2222-4222-8222-222222222201';
const VERSION_1_ID = '33333333-3333-4333-8333-333333333301';

const ROLE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function buildEntityInfo(entityId: string, name: string, fields: Array<{ Name: string; Type: string; IsPrimaryKey?: boolean }>): EntityInfo {
    return new EntityInfo({
        ID: entityId,
        Name: name,
        BaseTable: name.replace(/^MJ:\s*/, '').replace(/\s+/g, ''),
        BaseView: `vw${name.replace(/^MJ:\s*/, '').replace(/\s+/g, '')}`,
        Permissions: [{ EntityID: entityId, RoleID: ROLE_ID, CanRead: true }],
        Fields: fields.map((f, idx) => ({
            ID: `${entityId}-f-${idx}`,
            EntityID: entityId,
            Sequence: idx + 1,
            Name: f.Name,
            Entity: name,
            Type: f.Type,
            IsPrimaryKey: Boolean(f.IsPrimaryKey),
            AllowsNull: !f.IsPrimaryKey,
            AllowUpdateAPI: !f.IsPrimaryKey,
        })),
    });
}

describe('BrandKitEngine real BaseEntity snapshot isolation', () => {
    it('detaches real MJBrandKitVersionEntity, MJBrandKitEntity, and MJBrandEntity so valueOf() and Hydrate() cannot expose or mutate cached entities', async () => {
        const brandInfo = buildEntityInfo('ent-brand', 'MJ: Brands', [
            { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { Name: 'Name', Type: 'nvarchar' },
            { Name: 'Slug', Type: 'nvarchar' },
            { Name: 'ParentBrandID', Type: 'uniqueidentifier' },
            { Name: 'Status', Type: 'nvarchar' },
        ]);
        const kitInfo = buildEntityInfo('ent-kit', 'MJ: Brand Kits', [
            { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { Name: 'Name', Type: 'nvarchar' },
            { Name: 'BrandID', Type: 'uniqueidentifier' },
            { Name: 'CurrentPublishedVersionID', Type: 'uniqueidentifier' },
            { Name: 'Status', Type: 'nvarchar' },
            { Name: 'IsDefault', Type: 'bit' },
        ]);
        const versionInfo = buildEntityInfo('ent-ver', 'MJ: Brand Kit Versions', [
            { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { Name: 'BrandKitID', Type: 'uniqueidentifier' },
            { Name: 'VersionNumber', Type: 'int' },
            { Name: 'Status', Type: 'nvarchar' },
            { Name: 'Configuration', Type: 'nvarchar' },
            { Name: 'AssetSnapshot', Type: 'nvarchar' },
            { Name: 'PublishedAt', Type: 'datetimeoffset' },
        ]);
        const assetInfo = buildEntityInfo('ent-asset', 'MJ: Brand Kit Assets', [
            { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { Name: 'BrandKitID', Type: 'uniqueidentifier' },
            { Name: 'Name', Type: 'nvarchar' },
        ]);

        const brand = new MJBrandEntity(brandInfo);
        brand.Hydrate({ ID: BRAND_ID, Name: 'Meridian', Slug: 'meridian', ParentBrandID: null, Status: 'Active' });

        const kit = new MJBrandKitEntity(kitInfo);
        kit.Hydrate({
            ID: KIT_ID,
            Name: 'Meridian Kit',
            BrandID: BRAND_ID,
            CurrentPublishedVersionID: VERSION_1_ID,
            Status: 'Active',
            IsDefault: true,
        });

        const originalPublishedAt = new Date('2026-06-01T12:00:00.000Z');
        const version = new MJBrandKitVersionEntity(versionInfo);
        version.Hydrate({
            ID: VERSION_1_ID,
            BrandKitID: KIT_ID,
            VersionNumber: 1,
            Status: 'Published',
            PublishedAt: originalPublishedAt,
            Configuration: JSON.stringify({
                Style: { Palette: [{ Name: 'Primary', Value: '#0076B6' }], Typography: [] },
                WebTokens: { BorderRadiusPx: 8 },
            }),
            AssetSnapshot: JSON.stringify([]),
        });

        const entities = [brandInfo, kitInfo, versionInfo, assetInfo];
        const tables: Record<string, unknown[]> = {
            'MJ: Brands': [brand],
            'MJ: Brand Kits': [kit],
            'MJ: Brand Kit Versions': [version],
            'MJ: Brand Kit Assets': [],
        };
        const user = new UserInfo(null, {
            ID: 'u-1',
            Name: 'Tester',
            Email: 't@example.com',
            Type: 'Owner',
            IsActive: true,
            UserRoles: [{ UserID: 'u-1', RoleID: ROLE_ID, Role: 'Owner' }],
        });
        const runView = async (params: RunViewParams) => ({
            Success: true,
            Results: tables[params.EntityName] ?? [],
            TotalRowCount: (tables[params.EntityName] ?? []).length,
            RowCount: (tables[params.EntityName] ?? []).length,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        });
        const fakeProvider = {
            InstanceConnectionString: 'real-entity-snapshot-test',
            ProviderType: 'Database',
            CurrentUser: user,
            Entities: entities,
            EntityByName: (n: string) => entities.find((e) => e.Name === n),
            RunView: runView,
            RunViews: async (batch: RunViewParams[]) => Promise.all(batch.map((p) => runView(p))),
        } as unknown as IMetadataProvider;

        const engine = BrandKitEngine.Instance;
        await engine.Config(true, user, fakeProvider);

        const resolve = () => engine.ResolveBrandKit({ brandKitVersionId: VERSION_1_ID });
        const first = await resolve();
        expect(first).not.toBeNull();
        expect(first!.BrandKitVersion!.PublishedAt!.getTime()).toBe(originalPublishedAt.getTime());

        // 1. valueOf() must never return the cached MJBrandKitVersionEntity
        const viaValueOf = first!.BrandKitVersion!.valueOf();
        expect(viaValueOf).not.toBe(version);
        if ('PublishedAt' in viaValueOf && viaValueOf.PublishedAt instanceof Date) {
            viaValueOf.PublishedAt.setTime(0);
        }

        // 2. Hydrate() must not be callable against the cached entity
        const maybeHydrate: unknown = Reflect.get(first!.BrandKitVersion!, 'Hydrate');
        expect(typeof maybeHydrate).not.toBe('function');

        // 3. Cached entity identity and PublishedAt remain completely intact
        expect(version.ID).toBe(VERSION_1_ID);
        expect(version.PublishedAt!.getTime()).toBe(originalPublishedAt.getTime());
        const second = await resolve();
        expect(second).not.toBeNull();
        expect(second!.BrandKitVersion!.ID).toBe(VERSION_1_ID);
        expect(second!.BrandKitVersion!.PublishedAt!.getTime()).toBe(originalPublishedAt.getTime());
    });
});
