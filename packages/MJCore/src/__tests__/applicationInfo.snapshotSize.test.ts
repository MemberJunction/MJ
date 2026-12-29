import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { UUIDsEqual } from '@memberjunction/global';
import { ApplicationEntityInfo, ApplicationInfo } from '../generic/applicationInfo';
import { EntityInfo } from '../generic/entityInfo';
import { IMetadataProvider } from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import { ProviderBase } from '../generic/providerBase';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';

class StubEntityLookupProvider extends TestMetadataProvider {
    private seededEntities: EntityInfo[] = [];

    constructor(initialEntities: EntityInfo[] = []) {
        super();
        this.seededEntities = initialEntities;
    }

    public override get Entities(): EntityInfo[] {
        return this.seededEntities;
    }

    public override EntityByID(entityID: string): EntityInfo | undefined {
        if (!entityID) {
            return undefined;
        }
        return this.seededEntities.find(e => UUIDsEqual(e.ID, entityID));
    }

    public SetEntities(next: EntityInfo[]): void {
        this.seededEntities = next;
    }
}

describe('ApplicationInfo & ApplicationEntityInfo snapshot serialization and live EntityInfo resolution', () => {
    let previousGlobalProvider: IMetadataProvider;

    beforeEach(() => {
        previousGlobalProvider = Metadata.Provider;
    });

    afterEach(() => {
        Metadata.Provider = previousGlobalProvider;
    });

    it('omits EntityInfo from JSON.stringify(ApplicationInfo) and ProviderBase.toCloneableValue', () => {
        const entityId = 'FD238F34-2837-EF11-86D4-6045BDEE16E6';
        const entity = new EntityInfo({
            ID: entityId,
            Name: 'MJ: AI Models',
            BaseTable: 'AIModel',
            BaseView: 'vwAIModels',
            UserViewMaxRows: 3,
            Fields: [{ ID: 'f-1', EntityID: entityId, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }],
        });
        const provider = new StubEntityLookupProvider([entity]);

        const app = new ApplicationInfo({
            ID: 'app-1',
            Name: 'AI',
            ApplicationEntities: [
                {
                    ID: 'ae-1',
                    ApplicationID: 'app-1',
                    EntityID: entityId,
                    Sequence: 1,
                    Entity: 'MJ: AI Models',
                },
            ],
        }, provider);

        // Resolving .EntityInfo still works live at runtime
        expect(app.ApplicationEntities[0].EntityInfo).toBe(entity);
        expect(app.ApplicationEntities[0].EntityInfo?.UserViewMaxRows).toBe(3);

        // Serialized JSON and structured-clone output must NOT embed EntityInfo trees
        const parsed = JSON.parse(JSON.stringify(app)) as {
            ApplicationEntities: Array<Record<string, unknown>>;
        };
        expect(parsed.ApplicationEntities).toHaveLength(1);
        expect(parsed.ApplicationEntities[0]).not.toHaveProperty('EntityInfo');
        expect(parsed.ApplicationEntities[0]).not.toHaveProperty('_EntityInfo');
        expect(parsed.ApplicationEntities[0]).not.toHaveProperty('_explicitEntityInfo');
        expect(parsed.ApplicationEntities[0]['EntityID']).toBe(entityId);

        const cloneable = ProviderBase.toCloneableValue(app) as {
            ApplicationEntities: Array<Record<string, unknown>>;
        };
        expect(cloneable.ApplicationEntities[0]).not.toHaveProperty('EntityInfo');
        expect(cloneable.ApplicationEntities[0]).not.toHaveProperty('_explicitEntityInfo');
    });

    it('resolves EntityInfo lazily even when provider entities are populated after ApplicationInfo construction and after reloads', () => {
        const entityId = 'FD238F34-2837-EF11-86D4-6045BDEE16E6';
        const staleEntity = new EntityInfo({ ID: entityId, Name: 'MJ: AI Models', UserViewMaxRows: null });
        const freshEntity = new EntityInfo({ ID: entityId, Name: 'MJ: AI Models', UserViewMaxRows: 3 });

        // Cold boot order: ApplicationInfo built while provider Entities is empty (pre-UpdateLocalMetadata)
        const provider = new StubEntityLookupProvider([]);
        const app = new ApplicationInfo({
            ID: 'app-1',
            Name: 'AI',
            ApplicationEntities: [{ ID: 'ae-1', ApplicationID: 'app-1', EntityID: entityId, Sequence: 1 }],
        }, provider);

        expect(app.ApplicationEntities[0].EntityInfo).toBeNull();

        // Once UpdateLocalMetadata installs entities, EntityInfo resolves without rebuilding ApplicationInfo
        provider.SetEntities([staleEntity]);
        expect(app.ApplicationEntities[0].EntityInfo).toBe(staleEntity);
        expect(app.ApplicationEntities[0].EntityInfo?.UserViewMaxRows).toBeNull();

        // Simulate GetAllMetadata reload while old entities exist, then swap to new entities
        const reloadedApp = new ApplicationInfo({
            ID: 'app-1',
            Name: 'AI',
            ApplicationEntities: [{ ID: 'ae-1', ApplicationID: 'app-1', EntityID: entityId, Sequence: 1 }],
        }, provider);
        provider.SetEntities([freshEntity]);
        expect(reloadedApp.ApplicationEntities[0].EntityInfo).toBe(freshEntity);
        expect(reloadedApp.ApplicationEntities[0].EntityInfo?.UserViewMaxRows).toBe(3);
    });

    it('resolves through OwningProvider independently of global Metadata.Provider and ignores legacy embedded EntityInfo blobs', () => {
        const entityId = 'E0000000-0000-0000-0000-000000000001';
        const entityA = new EntityInfo({ ID: entityId, Name: 'Entity A', UserViewMaxRows: 10 });
        const entityB = new EntityInfo({ ID: entityId, Name: 'Entity B', UserViewMaxRows: 25 });
        const providerA = new StubEntityLookupProvider([entityA]);
        const providerB = new StubEntityLookupProvider([entityB]);
        Metadata.Provider = providerB;

        // Even if legacy initData carries stale EntityInfo/_EntityInfo payloads, skipInitKeys ignores them
        const ae = new ApplicationEntityInfo({
            ID: 'ae-1',
            EntityID: entityId,
            EntityInfo: { ID: entityId, Name: 'Legacy Embedded Bloat' },
            _EntityInfo: { ID: entityId, Name: 'Legacy Underscore Bloat' },
        }, providerA);

        expect(ae.EntityInfo).toBe(entityA);
        expect(ae.EntityInfo?.Name).toBe('Entity A');
    });

    it('honors explicit SetEntity overrides without serializing them and falls back cleanly on null', () => {
        const entityId = 'E0000000-0000-0000-0000-000000000002';
        const providerEntity = new EntityInfo({ ID: entityId, Name: 'Provider Entity' });
        const overrideEntity = new EntityInfo({ ID: entityId, Name: 'Override Entity' });
        const provider = new StubEntityLookupProvider([providerEntity]);

        const ae = new ApplicationEntityInfo({ ID: 'ae-2', EntityID: entityId }, provider);
        expect(ae.EntityInfo).toBe(providerEntity);

        ae.SetEntity(overrideEntity);
        expect(ae.EntityInfo).toBe(overrideEntity);
        expect(JSON.parse(JSON.stringify(ae))).not.toHaveProperty('EntityInfo');

        ae.SetEntity(null);
        expect(ae.EntityInfo).toBe(providerEntity);
    });
});
