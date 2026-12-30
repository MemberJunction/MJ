import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceData } from '@memberjunction/core-entities';
import { BuildSyntheticICFWorkspaceState } from '@memberjunction/record-digests-core';
import { RecordDigestsDashboardResourceComponent } from '../RecordDigests/record-digests-dashboard-resource.component';

describe('RecordDigestsDashboardResourceComponent', () => {
    it('returns display name and icon, routes record open, and supports ?tab query-param round-trip', async () => {
        const comp = Object.create(RecordDigestsDashboardResourceComponent.prototype) as RecordDigestsDashboardResourceComponent;
        const priv = comp as unknown as {
            cdr: { markForCheck: () => void };
            navigationService: { OpenEntityRecord: (entityName: string, key: unknown) => void };
            UpdateQueryParams: (params: Record<string, string>) => void;
            OnQueryParamsChanged: (params: Record<string, string>) => void;
        };
        priv.cdr = { markForCheck: vi.fn() };
        const updateSpy = vi.fn();
        const openSpy = vi.fn();
        priv.UpdateQueryParams = updateSpy;
        priv.navigationService = { OpenEntityRecord: openSpy };
        Object.defineProperty(comp, 'ProviderToUse', { get: () => ({ EntityByName: () => ({ PrimaryKeys: [{ Name: 'PersonKey' }], FirstPrimaryKey: { Name: 'PersonKey' } }) }) });
        comp.ActiveTab = 'dossier';

        expect(await comp.GetResourceDisplayName({} as ResourceData)).toBe('Record Digests');
        expect(await comp.GetResourceIconClass({} as ResourceData)).toBe('fa-solid fa-book-open-reader');

        comp.OnTabChanged('queue');
        expect(comp.ActiveTab).toBe('queue');
        expect(updateSpy).toHaveBeenCalledWith({ tab: 'queue' });

        priv.OnQueryParamsChanged({ tab: 'studio' });
        expect(comp.ActiveTab).toBe('studio');

        comp.OnRecordOpenRequested({ EntityName: 'Common: People', RecordID: 'rec-claire-1' });
        expect(openSpy).toHaveBeenCalledTimes(1);
    });

    it('H15: does not advance digest type Revision when a source Save() fails and retains prior confirmed state', async () => {
        const comp = Object.create(RecordDigestsDashboardResourceComponent.prototype) as RecordDigestsDashboardResourceComponent;
        const priv = comp as unknown as {
            cdr: { markForCheck: () => void };
            activeLiveDigestTypeId: string | null;
        };
        priv.cdr = { markForCheck: vi.fn() };
        priv.activeLiveDigestTypeId = '11111111-1111-4111-8111-111111111111';
        const initialState = BuildSyntheticICFWorkspaceState();
        comp.WorkspaceState = initialState;

        let dtypeSaved = false;
        const dtype = {
            ID: '11111111-1111-4111-8111-111111111111',
            TypeKey: 'sales.prospect',
            Revision: 4,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => {
                dtypeSaved = true;
                return true;
            }),
        };
        const failingSource = {
            ID: '22222222-2222-4222-8222-222222222222',
            OwnerApp: 'bizapps-sales',
            SourceKey: 'shared.profile',
            Sequence: 1,
            Enabled: false,
            Save: vi.fn(async () => false),
        };
        const untouchedSource = {
            ID: '33333333-3333-4333-8333-333333333333',
            OwnerApp: 'bizapps-marketing',
            SourceKey: 'shared.profile',
            Sequence: 2,
            Enabled: false,
            Save: vi.fn(async () => true),
        };

        const mockProvider = {
            GetEntityObject: vi.fn(async () => dtype),
            RunView: vi.fn(async () => ({ Success: true, Results: [failingSource, untouchedSource] })),
        };
        Object.defineProperty(comp, 'ProviderToUse', { get: () => mockProvider });

        const editedStudio = {
            ...initialState.Studio,
            Revision: 4,
            Sources: [
                {
                    SourceID: '22222222-2222-4222-8222-222222222222',
                    Sequence: 1,
                    SourceKey: 'shared.profile',
                    Kind: 'Plugin',
                    OwnerApp: 'bizapps-sales',
                    EngineLabel: 'Plugin',
                    TrustGateLabel: 'High',
                    LimitsLabel: 'max 10',
                    Enabled: true,
                },
                {
                    SourceID: '33333333-3333-4333-8333-333333333333',
                    Sequence: 2,
                    SourceKey: 'shared.profile',
                    Kind: 'Plugin',
                    OwnerApp: 'bizapps-marketing',
                    EngineLabel: 'Plugin',
                    TrustGateLabel: 'High',
                    LimitsLabel: 'max 10',
                    Enabled: false,
                },
            ],
        };

        await expect(comp.OnTypePolicySaved(editedStudio)).rejects.toThrow(/Failed saving source/i);
        expect(untouchedSource.Save).not.toHaveBeenCalled();
        expect(dtypeSaved).toBe(false);
        expect(dtype.Revision).toBe(4);
        expect(comp.WorkspaceState).toBe(initialState);
    });

    it('H15: rejects stale snapshot save when server Revision advanced concurrently without overwriting concurrent source edits', async () => {
        const comp = Object.create(RecordDigestsDashboardResourceComponent.prototype) as RecordDigestsDashboardResourceComponent;
        const priv = comp as unknown as {
            cdr: { markForCheck: () => void };
            activeLiveDigestTypeId: string | null;
        };
        priv.cdr = { markForCheck: vi.fn() };
        priv.activeLiveDigestTypeId = '11111111-1111-4111-8111-111111111111';
        const initialState = BuildSyntheticICFWorkspaceState();
        comp.WorkspaceState = initialState;

        const dtype = {
            ID: '11111111-1111-4111-8111-111111111111',
            TypeKey: 'sales.prospect',
            Revision: 5, // Server already advanced to Revision 5!
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const mockProvider = {
            GetEntityObject: vi.fn(async () => dtype),
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        };
        Object.defineProperty(comp, 'ProviderToUse', { get: () => mockProvider });

        const staleSnapshot = { ...initialState.Studio, Revision: 4 };
        await expect(comp.OnTypePolicySaved(staleSnapshot)).rejects.toThrow(/policy conflict: expected revision 4, but server is at revision 5/i);
        expect(dtype.Save).not.toHaveBeenCalled();
        expect(comp.WorkspaceState).toBe(initialState);
    });
});
