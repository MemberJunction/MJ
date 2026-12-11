import { describe, it, expect, vi } from 'vitest';
import { ConnectionsComponent } from './connections.component';

type MultiInstanceComponent = ConnectionsComponent & {
    OnConnectionNameChange(name: string): void;
    OnInstanceCodeChange(code: string): void;
    IsInstanceCodeValid(code: string): boolean;
    GetDerivedSchemaPreview(integrationName: string, instanceCode: string, storageMode: 'Shared' | 'PerInstance'): string;
    IsEditMultiInstanceLocked: boolean;
    ConnectionInstanceCode: string;
    ConnectionStorageMode: 'Shared' | 'PerInstance';
    EditInstanceCode: string;
    EditStorageMode: 'Shared' | 'PerInstance';
    EditOriginalInstanceCode: string | null;
};

function createComponent(): MultiInstanceComponent {
    const c = Object.create(ConnectionsComponent.prototype) as MultiInstanceComponent & Record<string, unknown>;
    c.WizardStep = 2;
    c.SelectedIntegration = { ID: 'int-rasa', Name: 'rasa' } as never;
    c.SelectedCompanyID = 'co-1';
    c.ConnectionName = '';
    c.ConnectionInstanceCode = '';
    c.ConnectionStorageMode = 'Shared';
    c['instanceCodeManuallyEdited'] = false;
    c.EntityMapCounts = new Map<string, number>();
    c.EditEntity = null;
    c.EditingSummary = null;
    c.EditInstanceCode = '';
    c.EditStorageMode = 'Shared';
    c.EditOriginalInstanceCode = null;
    c['cdr'] = { detectChanges: vi.fn() } as never;
    return c;
}

describe('ConnectionsComponent — multi-instance fields', () => {
    it('auto-derives a SQL-safe InstanceCode slug from ConnectionName until manually edited', () => {
        const c = createComponent();
        c.OnConnectionNameChange('Blue Cypress Rasa');
        expect(c.ConnectionInstanceCode).toBe('blue_cypress_rasa');

        c.OnInstanceCodeChange('bluecypress');
        c.OnConnectionNameChange('Blue Cypress Renamed');
        expect(c.ConnectionInstanceCode).toBe('bluecypress');
    });

    it('blocks advancing from Step 2 when InstanceCode is invalid or empty in PerInstance mode', () => {
        const c = createComponent();
        c.ConnectionName = 'Blue Cypress';
        c.ConnectionInstanceCode = 'Invalid-Slug|1';
        expect(c.IsInstanceCodeValid(c.ConnectionInstanceCode)).toBe(false);
        expect(c.IsNextDisabled).toBe(true);

        c.ConnectionStorageMode = 'PerInstance';
        c.ConnectionInstanceCode = '';
        expect(c.IsNextDisabled).toBe(true);

        c.ConnectionInstanceCode = 'bluecypress';
        expect(c.IsInstanceCodeValid(c.ConnectionInstanceCode)).toBe(true);
        expect(c.IsNextDisabled).toBe(false);
    });

    it('computes derived schema preview for Shared vs PerInstance storage modes', () => {
        const c = createComponent();
        expect(c.GetDerivedSchemaPreview('rasa', 'sidecar', 'Shared')).toBe('rasa');
        expect(c.GetDerivedSchemaPreview('rasa', 'bluecypress', 'PerInstance')).toBe('rasa_bluecypress');
    });

    it('locks InstanceCode and StorageMode in Edit panel once mapped and previously set, but allows legacy NULL adoption', () => {
        const c = createComponent();
        c.EditingSummary = { Integration: { ID: 'ci-1' } } as never;
        c.EntityMapCounts.set('ci-1', 25);

        // Legacy connection with InstanceCode = null: unlocked for in-place adoption
        c.EditOriginalInstanceCode = null;
        expect(c.IsEditMultiInstanceLocked).toBe(false);

        // Connection with InstanceCode already set and entity maps present: locked
        c.EditOriginalInstanceCode = 'bluecypress';
        expect(c.IsEditMultiInstanceLocked).toBe(true);

        // Connection with InstanceCode set but zero entity maps: unlocked
        c.EntityMapCounts.set('ci-1', 0);
        expect(c.IsEditMultiInstanceLocked).toBe(false);
    });
});
