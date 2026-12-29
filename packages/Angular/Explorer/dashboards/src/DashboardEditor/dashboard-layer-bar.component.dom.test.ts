import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { By } from '@angular/platform-browser';
import { describe, expect, it, vi } from 'vitest';
import {
    RenderComponentFixture,
    Click,
    Query,
    QueryAll,
    Text,
    Attr,
    ExpectNoAxeViolations,
} from '@memberjunction/ng-test-utils';
import { MJDialogComponent } from '@memberjunction/ng-ui-components';
import {
    DashboardLayerBarComponent,
    type ConfirmResetOverridesEvent,
} from './dashboard-layer-bar.component';
import {
    EMPTY_OVERRIDE_BREAKDOWN,
    type DashboardLayerPlacementItem,
    type DashboardOverrideBreakdown,
    type DashboardRoleOption,
} from './dashboard-layer-state';
import type { DashboardLayoutVersion } from './dashboard-user-state-storage';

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

const SAMPLE_VERSIONS: DashboardLayoutVersion[] = [
    {
        id: 'ver-named-1',
        name: 'Board Meeting View',
        createdAt: '2026-11-30T10:30:00.000Z',
        autoSaved: false,
        summary: '1 resized · 1 hidden',
        overlay: { placements: { 'p-kpi': { placementId: 'p-kpi', colSpan: 12 } } },
    },
    {
        id: 'ver-auto-1',
        name: 'Auto-saved before reset (Nov 30, 09:00 AM)',
        createdAt: '2026-11-30T09:00:00.000Z',
        autoSaved: true,
        summary: '1 added',
        overlay: { placements: {} },
    },
];

describe('DashboardLayerBarComponent (DOM)', () => {
    it('stays completely quiet (hidden) in view mode even when customized or role-scoped', () => {
        const fixtureDefault = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'view',
                BaseScope: 'global',
                OverrideBreakdown: EMPTY_OVERRIDE_BREAKDOWN,
            },
        });
        expect(Query(fixtureDefault, '.dashboard-layer-bar')).toBeNull();

        const fixtureCustomized = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'view',
                BaseScope: 'role',
                BaseRoleName: 'Sales',
                OverrideBreakdown: CUSTOMIZED_BREAKDOWN,
            },
        });
        expect(Query(fixtureCustomized, '.dashboard-layer-bar')).toBeNull();
    });

    it('renders unmistakable layer stack + breakdown + Confirm Reset dialog (checked-by-default snapshot) in edit mode', () => {
        const onReset = vi.fn<(ev: ConfirmResetOverridesEvent) => void>();
        const fixture = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'edit',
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
        expect(Text(fixture, '.layer-reset-btn')).toContain('Reset');

        // Clicking Reset opens the Confirm Reset alertdialog instead of resetting immediately
        Click(fixture, '.layer-reset-btn');
        fixture.detectChanges();
        expect(onReset).not.toHaveBeenCalled();

        const dialog = Query(fixture, '.mj-dialog-container[role="alertdialog"]');
        expect(dialog).not.toBeNull();
        expect(dialog?.getAttribute('role')).toBe('alertdialog');
        expect(dialog?.getAttribute('aria-modal')).toBe('true');
        expect(dialog?.getAttribute('aria-describedby')).toBe('layer-reset-dialog-desc');
        expect(Text(fixture, '#layer-reset-dialog-desc')).toContain('customizations');
        expect(Text(fixture, '.mj-dialog-title')).toContain('Role Default (Sales)');

        // Save-snapshot checkbox is checked by default
        const checkbox = Query(fixture, '.reset-snapshot-checkbox') as HTMLInputElement;
        expect(checkbox.checked).toBe(true);

        // Confirm button (primary) is on the LEFT, Cancel button (secondary) is on the RIGHT at default size
        const actionBtns = QueryAll(fixture, 'mj-dialog-actions button');
        expect(actionBtns).toHaveLength(2);
        expect(actionBtns[0].classList.contains('layer-reset-confirm-btn')).toBe(true);
        expect(actionBtns[0].classList.contains('mj-btn--primary')).toBe(true);
        expect(actionBtns[0].classList.contains('mj-btn--sm')).toBe(false);
        expect(actionBtns[1].classList.contains('layer-reset-cancel-btn')).toBe(true);
        expect(actionBtns[1].classList.contains('mj-btn--secondary')).toBe(true);
        expect(actionBtns[1].classList.contains('mj-btn--sm')).toBe(false);

        // Type an optional snapshot name and confirm
        const nameInput = Query(fixture, '.reset-snapshot-name-input') as HTMLInputElement;
        nameInput.value = 'Before Clean Slate';
        nameInput.dispatchEvent(new Event('input'));
        fixture.detectChanges();

        Click(fixture, '.layer-reset-confirm-btn');
        fixture.detectChanges();

        expect(onReset).toHaveBeenCalledTimes(1);
        expect(onReset).toHaveBeenCalledWith({
            SaveSnapshot: true,
            SnapshotName: 'Before Clean Slate',
        });
        expect(Query(fixture, '.mj-dialog-container[role="alertdialog"]')).toBeNull();
    });

    it('supports unchecking snapshot in Confirm Reset dialog and cancelling via Cancel or Escape', () => {
        const onReset = vi.fn<(ev: ConfirmResetOverridesEvent) => void>();
        const fixture = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'edit',
                BaseScope: 'global',
                OverrideBreakdown: CUSTOMIZED_BREAKDOWN,
            },
            setup: instance => {
                instance.ResetPersonalOverridesRequested.subscribe(onReset);
            },
        });

        // Open and cancel with Escape
        Click(fixture, '.layer-reset-btn');
        fixture.detectChanges();
        expect(Query(fixture, '.mj-dialog-container[role="alertdialog"]')).not.toBeNull();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        fixture.detectChanges();
        expect(Query(fixture, '.mj-dialog-container[role="alertdialog"]')).toBeNull();
        expect(onReset).not.toHaveBeenCalled();

        // Open, uncheck save snapshot, confirm
        Click(fixture, '.layer-reset-btn');
        fixture.detectChanges();
        const checkbox = Query(fixture, '.reset-snapshot-checkbox') as HTMLInputElement;
        checkbox.checked = false;
        checkbox.dispatchEvent(new Event('change'));
        fixture.detectChanges();
        expect(Query(fixture, '.reset-snapshot-name-input')).toBeNull();

        Click(fixture, '.layer-reset-confirm-btn');
        fixture.detectChanges();
        expect(onReset).toHaveBeenCalledWith({
            SaveSnapshot: false,
            SnapshotName: '',
        });
    });

    it('uses sheet phone mode, traps focus, fires Escape once, restores focus to Reset trigger, and passes axe', async () => {
        const fixture = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'edit',
                BaseScope: 'global',
                OverrideBreakdown: CUSTOMIZED_BREAKDOWN,
            },
        });
        if (!fixture.nativeElement.isConnected) {
            document.body.appendChild(fixture.nativeElement);
        }
        try {
            const resetBtn = Query(fixture, '.layer-reset-btn') as HTMLButtonElement;
            resetBtn.focus();
            expect(document.activeElement).toBe(resetBtn);

            resetBtn.click();
            fixture.detectChanges();
            await Promise.resolve();
            await Promise.resolve();

            const mjDialog = fixture.debugElement.query(By.directive(MJDialogComponent)).componentInstance as MJDialogComponent;
            expect(mjDialog.PhoneMode).toBe('sheet');
            expect(Query(fixture, '.mj-dialog-container--sheet')).not.toBeNull();

            // AutoFocus moves focus inside the alertdialog onto the first form input (snapshot checkbox).
            const checkbox = Query(fixture, '.reset-snapshot-checkbox') as HTMLInputElement;
            expect(document.activeElement).toBe(checkbox);

            // Tab wraps from Cancel back to close button and Shift+Tab wraps back to Cancel.
            const closeBtn = Query(fixture, '.mj-dialog-close') as HTMLButtonElement;
            const cancelBtn = Query(fixture, '.layer-reset-cancel-btn') as HTMLButtonElement;
            cancelBtn.focus();
            const forwardTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
            Query(fixture, '.mj-dialog-container')?.dispatchEvent(forwardTab);
            expect(document.activeElement).toBe(closeBtn);
            expect(forwardTab.defaultPrevented).toBe(true);

            const reverseTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
            Query(fixture, '.mj-dialog-container')?.dispatchEvent(reverseTab);
            expect(document.activeElement).toBe(cancelBtn);
            expect(reverseTab.defaultPrevented).toBe(true);

            // Axe accessibility scan passes with Reset Confirm open.
            await ExpectNoAxeViolations(fixture);

            // Escape closes via mj-dialog exactly once (no double-Escape from DashboardLayerBarComponent) and restores focus.
            const closeSpy = vi.spyOn(fixture.componentInstance, 'CloseResetDialog');
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            fixture.detectChanges();
            await Promise.resolve();
            await Promise.resolve();

            expect(closeSpy).toHaveBeenCalledTimes(1);
            expect(Query(fixture, '.mj-dialog-container[role="alertdialog"]')).toBeNull();
            expect(document.activeElement).toBe(resetBtn);

            // Backdrop click also closes cleanly.
            resetBtn.click();
            fixture.detectChanges();
            expect(Query(fixture, '.mj-dialog-container[role="alertdialog"]')).not.toBeNull();
            (Query(fixture, '.mj-dialog-backdrop') as HTMLElement).click();
            fixture.detectChanges();
            expect(Query(fixture, '.mj-dialog-container[role="alertdialog"]')).toBeNull();
        } finally {
            fixture.nativeElement.remove();
        }
    });

    it('renders Versions popover with save snapshot form, saved version badges, Restore, and Delete', () => {
        const onSave = vi.fn();
        const onRestore = vi.fn();
        const onDelete = vi.fn();
        const fixture = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'edit',
                BaseScope: 'global',
                OverrideBreakdown: CUSTOMIZED_BREAKDOWN,
                SavedVersions: SAMPLE_VERSIONS,
                ActiveVersionId: 'ver-named-1',
            },
            setup: instance => {
                instance.SaveVersionRequested.subscribe(onSave);
                instance.RestoreVersionRequested.subscribe(onRestore);
                instance.DeleteVersionRequested.subscribe(onDelete);
            },
        });

        expect(Text(fixture, '.layer-versions-btn')).toContain('Versions');
        expect(Text(fixture, '.layer-versions-count')).toBe('2');

        Click(fixture, '.layer-versions-btn');
        fixture.detectChanges();

        expect(Query(fixture, '.layer-versions-popover')).not.toBeNull();
        const rows = QueryAll(fixture, '.version-row');
        expect(rows).toHaveLength(2);
        expect(rows[0].classList.contains('is-active')).toBe(true);
        expect(Text(fixture, '.version-auto-badge')).toBe('Auto-saved');

        // Save a new named snapshot
        const input = Query(fixture, '.versions-name-input') as HTMLInputElement;
        input.value = 'Q4 Review';
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        Click(fixture, '.versions-save-btn');
        fixture.detectChanges();
        expect(onSave).toHaveBeenCalledWith('Q4 Review');

        // Restore a saved version
        Click(fixture, '.version-row[data-version-id="ver-auto-1"] .version-restore-btn');
        expect(onRestore).toHaveBeenCalledWith('ver-auto-1');

        // Reopen and delete a saved version
        Click(fixture, '.layer-versions-btn');
        fixture.detectChanges();
        Click(fixture, '.version-row[data-version-id="ver-auto-1"] .version-delete-btn');
        expect(onDelete).toHaveBeenCalledWith('ver-auto-1');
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

    it('renders Standard | Full Width segmented toggle in edit mode, emits LayoutWidthChange, and respects disabled state', () => {
        const onWidthChange = vi.fn();
        const fixture = RenderComponentFixture(DashboardLayerBarComponent, {
            inputs: {
                Mode: 'edit',
                LayoutWidth: 'standard',
            },
            setup: instance => {
                instance.LayoutWidthChange.subscribe(onWidthChange);
            },
        });

        const standardBtn = Query(fixture, '.layer-width-btn[data-layout-width="standard"]') as HTMLButtonElement;
        const fullBtn = Query(fixture, '.layer-width-btn[data-layout-width="full"]') as HTMLButtonElement;
        expect(standardBtn.classList.contains('is-active')).toBe(true);
        expect(standardBtn.getAttribute('aria-checked')).toBe('true');
        expect(fullBtn.getAttribute('aria-checked')).toBe('false');

        // Clicking already-active Standard is a no-op; clicking Full Width emits 'full'
        Click(fixture, '.layer-width-btn[data-layout-width="standard"]');
        expect(onWidthChange).not.toHaveBeenCalled();

        Click(fixture, '.layer-width-btn[data-layout-width="full"]');
        expect(onWidthChange).toHaveBeenCalledWith('full');

        // Disabled state prevents emissions
        fixture.componentRef.setInput('LayoutWidth', 'full');
        fixture.componentRef.setInput('LayoutWidthDisabled', true);
        fixture.detectChanges();
        expect(standardBtn.disabled).toBe(true);
        expect(fullBtn.disabled).toBe(true);
    });

    it('uses semantic --mj-* CSS tokens exclusively (zero raw hex/rgb/hsl colors)', () => {
        const css = readFileSync(join(__dirname, 'dashboard-layer-bar.component.css'), 'utf8');
        expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(css).not.toMatch(/\brgba?\s*\(/i);
        expect(css).not.toMatch(/\bhsla?\s*\(/i);
        expect(css).not.toMatch(/\.mj-btn\b/);
    });
});
