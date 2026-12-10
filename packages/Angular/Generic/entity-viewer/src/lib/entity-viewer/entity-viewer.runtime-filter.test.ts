import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import type { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { EntityViewerComponent } from './entity-viewer.component';

function makeViewer(view: Partial<MJUserViewEntityExtended> | null): { viewer: EntityViewerComponent; entity: EntityInfo } {
    const comp = Object.create(EntityViewerComponent.prototype) as EntityViewerComponent;
    const entity = new EntityInfo({
        ID: 'entity-users',
        Name: 'MJ: Users',
        BaseTable: 'User',
        BaseView: 'vwUsers',
        SchemaName: '__mj',
    });
    Object.defineProperty(entity, '_fields', { value: [], writable: true, configurable: true });
    Object.defineProperty(comp, '_viewEntity', { value: view, writable: true, configurable: true });
    Object.defineProperty(comp, '_alternateBaseView', { value: null, writable: true, configurable: true });
    return { viewer: comp, entity };
}

describe('EntityViewerComponent.BuildViewTargetParams — runtime-compiled views', () => {
    it('routes runtime-compiled saved views via ViewID/ViewEntity instead of copying WhereClause = 1 = 0', () => {
        const runtimeView = {
            ID: 'view-rt-1',
            WhereClause: '1 = 0',
            CustomWhereClause: false,
            SmartFilterEnabled: false,
            FilterState: JSON.stringify({
                logic: 'and',
                filters: [
                    {
                        related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
                        quantifier: 'any',
                        where: { logic: 'and', filters: [{ field: 'Role', operator: 'eq', value: 'Admin' }] },
                    },
                ],
            }),
        } as unknown as MJUserViewEntityExtended;

        const { viewer, entity } = makeViewer(runtimeView);
        expect(viewer.ViewRequiresRuntimeFilterCompilation).toBe(true);
        const params = viewer.BuildViewTargetParams(entity);
        expect(params.ViewID).toBe('view-rt-1');
        expect(params.ViewEntity).toBe(runtimeView);
        expect(params.ExtraFilter).toBeUndefined();
    });

    it('keeps static views passing ExtraFilter when FilterState has no runtime-compiled features', () => {
        const staticView = {
            ID: 'view-static-1',
            WhereClause: "[Name] = 'Alice'",
            CustomWhereClause: false,
            SmartFilterEnabled: false,
            FilterState: JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Name', operator: 'eq', value: 'Alice' }],
            }),
        } as unknown as MJUserViewEntityExtended;

        const { viewer, entity } = makeViewer(staticView);
        expect(viewer.ViewRequiresRuntimeFilterCompilation).toBe(false);
        const params = viewer.BuildViewTargetParams(entity);
        expect(params.ExtraFilter).toBe("[Name] = 'Alice'");
        expect(params.ViewID).toBeUndefined();
    });
});
