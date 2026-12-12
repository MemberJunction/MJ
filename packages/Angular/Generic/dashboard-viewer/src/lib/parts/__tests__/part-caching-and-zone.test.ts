import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChangeDetectorRef, NgZone } from '@angular/core';
import type { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import {
    QueryEngine,
    UserViewEngine,
    type MJQueryEntityExtended,
    type MJUserViewEntityExtended,
} from '@memberjunction/core-entities';
import { BaseDashboardPart } from '../base-dashboard-part';
import { ViewPartComponent } from '../view-part.component';
import { QueryPartComponent } from '../query-part.component';

class TestZonePart extends BaseDashboardPart {
    public async loadContent(): Promise<void> {
        // No-op test subclass
    }

    public TriggerSetLoading(loading: boolean): void {
        this.setLoading(loading);
    }

    public TriggerSetError(message: string | null): void {
        this.setError(message);
    }
}

describe('Dashboard part NgZone handling and engine cache-first loading', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('BaseDashboardPart NgZone change detection', () => {
        it('wraps setLoading and setError inside NgZone.run() and skips detectChanges after ngOnDestroy', () => {
            const cdr = {
                markForCheck: vi.fn(),
                detectChanges: vi.fn(),
            };
            let inZone = false;
            const observedInZone: boolean[] = [];
            const ngZone = {
                run: vi.fn(<T>(fn: () => T): T => {
                    inZone = true;
                    try {
                        return fn();
                    } finally {
                        inZone = false;
                    }
                }),
            } as unknown as NgZone;

            cdr.detectChanges.mockImplementation(() => {
                observedInZone.push(inZone);
            });

            const part = new TestZonePart(cdr as unknown as ChangeDetectorRef, ngZone);
            part.TriggerSetLoading(true);
            expect(part.IsLoading).toBe(true);
            part.TriggerSetError('Boom');
            expect(part.ErrorMessage).toBe('Boom');
            expect(part.IsLoading).toBe(false);
            expect(observedInZone).toEqual([true, true]);

            cdr.detectChanges.mockClear();
            cdr.markForCheck.mockClear();
            part.ngOnDestroy();
            part.TriggerSetLoading(false);
            expect(cdr.detectChanges).not.toHaveBeenCalled();
            expect(cdr.markForCheck).not.toHaveBeenCalled();
        });
    });

    describe('ViewPartComponent UserViewEngine cache-first lookup', () => {
        const entityInfo = { ID: 'entity-1', Name: 'Accounts', Fields: [] } as unknown as EntityInfo;

        it('uses UserViewEngine cache hit without calling GetEntityObject/Load', async () => {
            const cachedView = {
                ID: 'AAAA-1111',
                Name: 'Active Accounts',
                EntityID: 'entity-1',
                ViewEntityInfo: entityInfo,
                PropertiesObject: [],
            } as unknown as MJUserViewEntityExtended;

            const engineConfig = vi.fn(async () => undefined);
            vi.spyOn(UserViewEngine, 'GetProviderInstance').mockReturnValue({
                Config: engineConfig,
                AllViews: [cachedView],
            } as unknown as UserViewEngine);

            const getEntityObject = vi.fn();
            const provider = {
                CurrentUser: { ID: 'user-1' },
                GetEntityObject: getEntityObject,
            } as unknown as IMetadataProvider;

            const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
            const part = new ViewPartComponent(cdr);
            part.Provider = provider;
            part.Panel = {
                id: 'panel-view-1',
                title: 'Accounts',
                partTypeId: 'pt-view',
                config: { type: 'View', viewId: 'aaaa-1111' },
            };

            await part.loadContent();

            expect(engineConfig).toHaveBeenCalledWith(false, provider.CurrentUser, provider);
            expect(getEntityObject).not.toHaveBeenCalled();
            expect(part.HasView).toBe(true);
            expect(part.ViewEntity).toBe(cachedView);
            expect(part.EntityInfo).toBe(entityInfo);
            expect(part.ErrorMessage).toBeNull();
        });

        it('falls back to GetEntityObject + Load on UserViewEngine cache miss', async () => {
            vi.spyOn(UserViewEngine, 'GetProviderInstance').mockReturnValue({
                Config: vi.fn(async () => undefined),
                AllViews: [],
            } as unknown as UserViewEngine);

            const loadMock = vi.fn(async () => true);
            const fallbackView = {
                ID: 'fresh-view-1',
                Name: 'Freshly Created View',
                EntityID: 'entity-1',
                ViewEntityInfo: entityInfo,
                PropertiesObject: [],
                Load: loadMock,
            };
            const getEntityObject = vi.fn(async () => fallbackView);
            const provider = {
                CurrentUser: { ID: 'user-1' },
                GetEntityObject: getEntityObject,
            } as unknown as IMetadataProvider;

            const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
            const part = new ViewPartComponent(cdr);
            part.Provider = provider;
            part.Panel = {
                id: 'panel-view-2',
                title: 'Fresh View',
                partTypeId: 'pt-view',
                config: { type: 'View', viewId: 'fresh-view-1' },
            };

            await part.loadContent();

            expect(getEntityObject).toHaveBeenCalledWith('MJ: User Views', provider.CurrentUser);
            expect(loadMock).toHaveBeenCalledWith('fresh-view-1');
            expect(part.HasView).toBe(true);
            expect(part.ViewEntity).toBe(fallbackView);
            expect(part.ErrorMessage).toBeNull();
        });
    });

    describe('QueryPartComponent QueryEngine cache-first lookup', () => {
        it('uses QueryEngine cache hit without calling GetEntityObject/Load', async () => {
            const cachedQuery = {
                ID: 'BBBB-2222',
                Name: 'Revenue Summary',
            } as unknown as MJQueryEntityExtended;

            const engineConfig = vi.fn(async () => undefined);
            vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
                Config: engineConfig,
                Queries: [cachedQuery],
            } as unknown as QueryEngine);

            const getEntityObject = vi.fn();
            const provider = {
                CurrentUser: { ID: 'user-1' },
                GetEntityObject: getEntityObject,
            } as unknown as IMetadataProvider;

            const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
            const part = new QueryPartComponent(cdr);
            part.Provider = provider;
            part.Panel = {
                id: 'panel-query-1',
                title: 'Revenue',
                partTypeId: 'pt-query',
                config: { type: 'Query', queryId: 'bbbb-2222' },
            };

            await part.loadContent();

            expect(engineConfig).toHaveBeenCalledWith(false, provider.CurrentUser, provider);
            expect(getEntityObject).not.toHaveBeenCalled();
            expect(part.HasQuery).toBe(true);
            expect(part.QueryId).toBe('bbbb-2222');
            expect(part.ErrorMessage).toBeNull();
        });

        it('falls back to GetEntityObject + Load on QueryEngine cache miss', async () => {
            vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
                Config: vi.fn(async () => undefined),
                Queries: [],
            } as unknown as QueryEngine);

            const loadMock = vi.fn(async () => true);
            const getEntityObject = vi.fn(async () => ({
                ID: 'fresh-query-1',
                Name: 'Fresh Query',
                Load: loadMock,
            }));
            const provider = {
                CurrentUser: { ID: 'user-1' },
                GetEntityObject: getEntityObject,
            } as unknown as IMetadataProvider;

            const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
            const part = new QueryPartComponent(cdr);
            part.Provider = provider;
            part.Panel = {
                id: 'panel-query-2',
                title: 'Fresh Query',
                partTypeId: 'pt-query',
                config: { type: 'Query', queryId: 'fresh-query-1' },
            };

            await part.loadContent();

            expect(getEntityObject).toHaveBeenCalledWith('MJ: Queries', provider.CurrentUser);
            expect(loadMock).toHaveBeenCalledWith('fresh-query-1');
            expect(part.HasQuery).toBe(true);
            expect(part.QueryId).toBe('fresh-query-1');
            expect(part.ErrorMessage).toBeNull();
        });
    });
});
