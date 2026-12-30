import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceData } from '@memberjunction/core-entities';
import { RecordDigestsDashboardResourceComponent } from '../RecordDigests/record-digests-dashboard-resource.component';

describe('RecordDigestsDashboardResourceComponent', () => {
    it('returns display name and icon, routes record open, and supports ?tab query-param round-trip', async () => {
        const comp = Object.create(RecordDigestsDashboardResourceComponent.prototype) as RecordDigestsDashboardResourceComponent & {
            cdr: { markForCheck: () => void };
            navigationService: { OpenEntityRecord: (entityName: string, key: unknown) => void };
            UpdateQueryParams: (params: Record<string, string>) => void;
            GetQueryParams: () => Record<string, string>;
            NotifyLoadComplete: () => void;
            OnQueryParamsChanged: (params: Record<string, string>) => void;
        };
        comp.cdr = { markForCheck: vi.fn() };
        const updateSpy = vi.fn();
        const openSpy = vi.fn();
        comp.UpdateQueryParams = updateSpy;
        comp.navigationService = { OpenEntityRecord: openSpy };
        Object.defineProperty(comp, 'ProviderToUse', { get: () => ({ EntityByName: () => ({ PrimaryKeys: [{ Name: 'PersonKey' }], FirstPrimaryKey: { Name: 'PersonKey' } }) }) });
        comp.ActiveTab = 'dossier';

        expect(await comp.GetResourceDisplayName({} as ResourceData)).toBe('Record Digests');
        expect(await comp.GetResourceIconClass({} as ResourceData)).toBe('fa-solid fa-book-open-reader');

        comp.OnTabChanged('queue');
        expect(comp.ActiveTab).toBe('queue');
        expect(updateSpy).toHaveBeenCalledWith({ tab: 'queue' });

        comp.OnQueryParamsChanged({ tab: 'studio' });
        expect(comp.ActiveTab).toBe('studio');

        comp.OnRecordOpenRequested({ EntityName: 'Common: People', RecordID: 'rec-claire-1' });
        expect(openSpy).toHaveBeenCalledTimes(1);
    });
});
