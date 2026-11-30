import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RenderComponentFixture, Click, Query, QueryAll, Text, Attr } from '@memberjunction/ng-test-utils';
import { DashboardLayerBarComponent } from './dashboard-layer-bar.component';
import {
    EMPTY_OVERRIDE_BREAKDOWN,
    type DashboardLayerPlacementItem,
    type DashboardOverrideBreakdown,
    type DashboardRoleOption,
} from './dashboard-layer-state';

const ROLE_SALES = '11111111-1111-1111-1111-111111111111';
const ROLE_EXEC = '22222222-2222-2222-2222-222222222222';

const SAMPLE_ROLES: DashboardRoleOption[] = [
    { RoleId: ROLE_SALES, RoleName: 'Sales', HasCustomLayout: true, Priority: 120 },
    { RoleId: ROLE_EXEC, RoleName: 'Executives', HasCustomLayout: false, Priority: 100 },
];

const SAMPLE_PLACEMENTS: DashboardLayerPlacementItem[] = [
    { PlacementId: 'p-kpi', Title: 'KPI Summary', Icon: 'fa-solid fa-chart-line', ColSpan: 6, RowSpan: 1, Order: 1, Locked: false, Hidden: false, IsUserAdded: false },
    { PlacementId: 'p-mandatory', Title: 'Compliance Banner', Icon: 'fa-solid fa-shield-halved', ColSpan: 12, RowSpan: 1, Order: 2, Locked: true, Hidden: false, IsUserAdded: false },
];

const CUSTOMIZED_BREAKDOWN: DashboardOverrideBreakdown = {
    TotalCount: 3,
    HiddenCount: 1,
    ReorderedCount: 1,
    ResizedCount: 1,
    AddedCount: 1,
    ConfiguredCount: 0,
    HasCustomizations: true,
};

describe('DashboardLayerBarComponent (DOM)', () => {
    it('stays hidden in view mode when on Org Default with zero personal customizations', () => {
        const fixture = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'view',
                BaseScope: 'global',
                OverrideBreakdown: EMPTY_OVERRIDE_BREAKDOWN,
            },
        });
        expect(Query(fixture, '.dashboard-layer-bar')).toBeNull();
    });

    it('renders unmistakable layer stack pill + breakdown + Reset button in view mode when customized', () => {
        const onReset = vi.fn();
        const fixture = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'view',
                BaseScope: 'role',
                BaseRoleName: 'Sales',
                OverrideBreakdown: CUSTOMIZED_BREAKDOWN,
            },
            setup: instance => {
                instance.ResetPersonalOverridesRequested.subscribe(onReset);
            },
        });

        expect(Text(fixture, '.layer-pill--base')).toBe('Base: Role — Sales');
        expect(Text(fixture, '.layer-pill--personal')).toBe('Your Layer: +3 customizations');
        expect(QueryAll(fixture, '.layer-breakdown-chip').map(el => el.textContent?.trim())).toEqual([
            '1 added',
            '1 hidden',
            '1 resized',
            '1 reordered',
        ]);
        expect(Text(fixture, '.layer-reset-btn')).toContain('Reset to Role Default');

        Click(fixture, '.layer-reset-btn');
        expect(onReset).toHaveBeenCalledTimes(1);
    });

    it('renders Org Default amber banner and interactive Lock/Unlock controls for admins', () => {
        const onTargetChange = vi.fn();
        const onLockToggle = vi.fn();
        const fixture = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'edit',
                CanEditLayers: true,
                BaseScope: 'global',
                EditTarget: 'global',
                LayerPlacements: SAMPLE_PLACEMENTS,
            },
            setup: instance => {
                instance.EditTargetChange.subscribe(onTargetChange);
                instance.TogglePlacementLockRequested.subscribe(onLockToggle);
            },
        });

        expect(Text(fixture, '.layer-banner--global')).toContain(
            'Editing Org Default — changes apply to all users without a role layout.',
        );
        expect(Text(fixture, '.layer-locks-toggle-btn')).toContain('Placement Locks (1/2)');

        // Expand placement locks panel and toggle lock on p-kpi
        Click(fixture, '.layer-locks-toggle-btn');
        fixture.detectChanges();

        const rows = QueryAll(fixture, '.layer-lock-row');
        expect(rows).toHaveLength(2);
        expect(Attr(fixture, '.layer-lock-row[data-placement-id="p-kpi"] .layer-lock-toggle', 'aria-pressed')).toBe('false');
        expect(Attr(fixture, '.layer-lock-row[data-placement-id="p-mandatory"] .layer-lock-toggle', 'aria-pressed')).toBe('true');

        Click(fixture, '.layer-lock-row[data-placement-id="p-kpi"] .layer-lock-toggle');
        expect(onLockToggle).toHaveBeenCalledWith('p-kpi');

        // Switch target to Role Layout
        Click(fixture, '.layer-target-btn[data-target="role"]');
        expect(onTargetChange).toHaveBeenCalledWith('role');
    });

    it('renders Role Layout banner with dropdown, priority, delete action, and create-from-global CTA', () => {
        const onCreate = vi.fn();
        const onDelete = vi.fn();
        const onPriority = vi.fn();
        const onRoleSelected = vi.fn();

        const fixture = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'edit',
                CanEditLayers: true,
                EditTarget: 'role',
                AvailableRoles: SAMPLE_ROLES,
                SelectedRoleId: ROLE_SALES,
                SelectedRoleName: 'Sales',
                SelectedRolePriority: 120,
                SelectedRoleHasLayout: true,
                LayerPlacements: SAMPLE_PLACEMENTS,
            },
            setup: instance => {
                instance.CreateRoleLayoutRequested.subscribe(onCreate);
                instance.DeleteRoleLayoutRequested.subscribe(onDelete);
                instance.RolePriorityChanged.subscribe(onPriority);
                instance.RoleSelected.subscribe(onRoleSelected);
            },
        });

        expect(Text(fixture, '.layer-banner--role')).toContain(
            'Editing Role Layout: Sales — overrides Org Default for members of this role.',
        );
        expect(Query(fixture, '.layer-delete-role-btn')).not.toBeNull();
        expect(Query(fixture, '.layer-create-role-btn')).toBeNull();

        // Update priority
        const priorityInput = Query(fixture, '.layer-priority-input') as HTMLInputElement;
        priorityInput.value = '180';
        priorityInput.dispatchEvent(new Event('change'));
        expect(onPriority).toHaveBeenCalledWith({ RoleId: ROLE_SALES, Priority: 180 });

        // Delete role layout
        Click(fixture, '.layer-delete-role-btn');
        expect(onDelete).toHaveBeenCalledWith(ROLE_SALES);

        // Select an inheriting role (Executives) -> shows Create role layout CTA
        const selectEl = Query(fixture, '.layer-role-select') as HTMLSelectElement;
        selectEl.value = ROLE_EXEC;
        selectEl.dispatchEvent(new Event('change'));
        expect(onRoleSelected).toHaveBeenCalledWith(ROLE_EXEC);

        fixture.componentRef.setInput('SelectedRoleId', ROLE_EXEC);
        fixture.componentRef.setInput('SelectedRoleName', 'Executives');
        fixture.componentRef.setInput('SelectedRoleHasLayout', false);
        fixture.detectChanges();

        expect(Text(fixture, '.layer-create-role-btn')).toContain('Create role layout (copies Org Default)');
        Click(fixture, '.layer-create-role-btn');
        expect(onCreate).toHaveBeenCalledWith({ RoleId: ROLE_EXEC, RoleName: 'Executives' });
    });

    it('renders hidden-placement restore chips in personal edit mode', () => {
        const onRestore = vi.fn();
        const fixture = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'edit',
                CanEditLayers: false,
                EditTarget: 'personal',
                OverrideBreakdown: CUSTOMIZED_BREAKDOWN,
                LayerPlacements: [
                    { ...SAMPLE_PLACEMENTS[0], Hidden: true },
                    SAMPLE_PLACEMENTS[1],
                ],
            },
            setup: instance => {
                instance.RestoreHiddenPlacementRequested.subscribe(onRestore);
            },
        });

        const restoreBtn = Query(fixture, '.layer-restore-chip');
        expect(restoreBtn?.textContent?.trim()).toBe('KPI Summary');
        Click(fixture, '.layer-restore-chip');
        expect(onRestore).toHaveBeenCalledWith('p-kpi');
    });

    it('uses semantic --mj-* CSS tokens exclusively (zero raw hex/rgb/hsl colors)', () => {
        const css = readFileSync(join(__dirname, 'dashboard-layer-bar.component.css'), 'utf8');
        expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(css).not.toMatch(/\brgba?\s*\(/i);
        expect(css).not.toMatch(/\bhsla?\s*\(/i);
        expect(css).not.toMatch(/\.mj-btn\b/);
    });
});
