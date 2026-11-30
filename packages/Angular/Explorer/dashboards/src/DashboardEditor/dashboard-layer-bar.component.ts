import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    DashboardLayerEditTarget,
    DashboardLayerPlacementItem,
    DashboardOverrideBreakdown,
    DashboardRoleOption,
    DEFAULT_ROLE_LAYOUT_PRIORITY,
    EMPTY_OVERRIDE_BREAKDOWN,
} from './dashboard-layer-state';

/**
 * Reusable Dashboard Layer Status & Admin Target Switcher Bar.
 *
 * Used by both `<mj-dashboard-editor>` (all app dashboards, with full Personal / Org Default /
 * Role Layout editing and per-placement Lock controls for admins) and `<mj-home-dashboard>`
 * (compact Personal layer status strip in Customize & View modes).
 */
@Component({
    standalone: true,
    selector: 'mj-dashboard-layer-bar',
    imports: [CommonModule, FormsModule, MJButtonDirective],
    templateUrl: './dashboard-layer-bar.component.html',
    styleUrls: ['./dashboard-layer-bar.component.css'],
})
export class DashboardLayerBarComponent {
    /** `'view'` renders a subtle pill strip only when role-scoped or customized; `'edit'` renders full controls. */
    @Input() Mode: 'view' | 'edit' = 'view';

    /** Compact spacing for embedded surfaces such as Home. */
    @Input() Compact = false;

    /** True when the current user can edit Org Default and Role Layouts (`CanEdit`). */
    @Input() CanEditLayers = false;

    /** Winning base layer scope for the current user's resolved view (`'global'` or `'role'`). */
    @Input() BaseScope: 'global' | 'role' = 'global';

    /** Human-readable name of the winning role when `BaseScope === 'role'`. */
    @Input() BaseRoleName: string | null = null;

    /** Breakdown of the user's personal overrides relative to their winning base layer. */
    @Input() OverrideBreakdown: DashboardOverrideBreakdown = EMPTY_OVERRIDE_BREAKDOWN;

    /** Active editing target in edit mode (`'personal'`, `'global'`, or `'role'`). */
    @Input() EditTarget: DashboardLayerEditTarget = 'personal';

    /** Available roles loaded from `MJ: Roles`, paired with whether each has a custom layout. */
    @Input() AvailableRoles: DashboardRoleOption[] = [];

    /** Currently selected Role ID when `EditTarget === 'role'`. */
    @Input() SelectedRoleId: string | null = null;

    /** Human-readable name of the currently selected Role when `EditTarget === 'role'`. */
    @Input() SelectedRoleName: string | null = null;

    /** Priority rank of the currently selected Role Layout. */
    @Input() SelectedRolePriority = DEFAULT_ROLE_LAYOUT_PRIORITY;

    /** True when the currently selected Role already has a custom layout in `cardGrid.roleLayouts`. */
    @Input() SelectedRoleHasLayout = false;

    /** True while `MJ: Roles` options are being loaded. */
    @Input() RolesLoading = false;

    /** Placements in the active target layer (for Lock/Unlock in Global/Role mode or Restore in Personal mode). */
    @Input() LayerPlacements: DashboardLayerPlacementItem[] = [];

    /** True while a dashboard save is in flight (disables mutating controls). */
    @Input() IsSaving = false;

    /** Emitted when an admin switches the editing target (`'personal' | 'global' | 'role'`). */
    @Output() EditTargetChange = new EventEmitter<DashboardLayerEditTarget>();

    /** Emitted when an admin selects a role from the Role Layout dropdown. */
    @Output() RoleSelected = new EventEmitter<string>();

    /** Emitted when an admin clicks "Create role layout (copies Org Default)". */
    @Output() CreateRoleLayoutRequested = new EventEmitter<{ RoleId: string; RoleName: string }>();

    /** Emitted when an admin deletes the selected Role Layout. */
    @Output() DeleteRoleLayoutRequested = new EventEmitter<string>();

    /** Emitted when an admin updates the numeric priority of the selected Role Layout. */
    @Output() RolePriorityChanged = new EventEmitter<{ RoleId: string; Priority: number }>();

    /** Emitted when any user clicks "Reset to Org/Role Default" to clear personal overrides. */
    @Output() ResetPersonalOverridesRequested = new EventEmitter<void>();

    /** Emitted when an admin toggles `locked` on a base placement in Org Default or Role Layout mode. */
    @Output() TogglePlacementLockRequested = new EventEmitter<string>();

    /** Emitted when a user clicks a hidden placement chip in Personal mode to restore it. */
    @Output() RestoreHiddenPlacementRequested = new EventEmitter<string>();

    /** Whether the per-placement Lock/Unlock drawer is expanded in Global/Role editing mode. */
    public LocksPanelOpen = false;

    /** True when the component should render anything in the current mode. */
    public get ShouldRender(): boolean {
        if (this.Mode === 'edit') return true;
        return this.BaseScope === 'role' || this.OverrideBreakdown.HasCustomizations;
    }

    /** Human-readable label for the base layer (`Org Default` or `Role — <Name>`). */
    public get BaseLayerLabel(): string {
        if (this.BaseScope === 'role') {
            return `Role — ${this.BaseRoleName || 'Assigned Role'}`;
        }
        return 'Org Default';
    }

    /** Label for the 1-click personal reset button. */
    public get ResetButtonLabel(): string {
        return this.BaseScope === 'role' ? 'Reset to Role Default' : 'Reset to Org Default';
    }

    /** Summary text for the user's personal layer count. */
    public get PersonalLayerSummary(): string {
        const count = this.OverrideBreakdown.TotalCount;
        if (count <= 0) return 'Unmodified';
        return `+${count} ${count === 1 ? 'customization' : 'customizations'}`;
    }

    /** Short breakdown parts (`1 hidden`, `2 resized`, etc.) for clear visual inspection. */
    public get BreakdownBadges(): string[] {
        const b = this.OverrideBreakdown;
        const parts: string[] = [];
        if (b.AddedCount > 0) parts.push(`${b.AddedCount} added`);
        if (b.HiddenCount > 0) parts.push(`${b.HiddenCount} hidden`);
        if (b.ResizedCount > 0) parts.push(`${b.ResizedCount} resized`);
        if (b.ReorderedCount > 0) parts.push(`${b.ReorderedCount} reordered`);
        if (b.ConfiguredCount > 0) parts.push(`${b.ConfiguredCount} configured`);
        return parts;
    }

    /** Roles that already have custom layouts defined on this dashboard. */
    public get RolesWithLayouts(): DashboardRoleOption[] {
        return this.AvailableRoles.filter(r => r.HasCustomLayout);
    }

    /** Roles that currently inherit Org Default and can have a new role layout created. */
    public get RolesWithoutLayouts(): DashboardRoleOption[] {
        return this.AvailableRoles.filter(r => !r.HasCustomLayout);
    }

    /** Hidden unlocked base placements available to restore in Personal mode. */
    public get HiddenPlacements(): DashboardLayerPlacementItem[] {
        return this.LayerPlacements.filter(p => p.Hidden && !p.Locked);
    }

    /** Count of locked mandatory placements in the currently edited Org Default or Role Layout. */
    public get LockedPlacementCount(): number {
        return this.LayerPlacements.filter(p => p.Locked).length;
    }

    /** True when the admin is actively editing a base layer (Org Default or an existing Role Layout). */
    public get IsEditingBaseLayer(): boolean {
        if (!this.CanEditLayers) return false;
        if (this.EditTarget === 'global') return true;
        return this.EditTarget === 'role' && this.SelectedRoleHasLayout;
    }

    public SelectTarget(target: DashboardLayerEditTarget): void {
        if (this.IsSaving || target === this.EditTarget) return;
        this.EditTargetChange.emit(target);
    }

    public OnRoleSelectChange(roleId: string): void {
        if (!roleId) return;
        this.RoleSelected.emit(roleId);
    }

    public OnCreateRoleLayoutClick(): void {
        if (this.IsSaving || !this.SelectedRoleId) return;
        const match = this.AvailableRoles.find(r => r.RoleId === this.SelectedRoleId);
        const roleName = match?.RoleName || this.SelectedRoleName || this.SelectedRoleId;
        this.CreateRoleLayoutRequested.emit({ RoleId: this.SelectedRoleId, RoleName: roleName });
    }

    public OnDeleteRoleLayoutClick(): void {
        if (this.IsSaving || !this.SelectedRoleId || !this.SelectedRoleHasLayout) return;
        this.DeleteRoleLayoutRequested.emit(this.SelectedRoleId);
    }

    public OnPriorityInputChange(rawValue: string): void {
        if (this.IsSaving || !this.SelectedRoleId || !this.SelectedRoleHasLayout) return;
        const parsed = Number(rawValue);
        if (!Number.isFinite(parsed)) return;
        this.RolePriorityChanged.emit({ RoleId: this.SelectedRoleId, Priority: Math.round(parsed) });
    }

    public ToggleLocksPanel(): void {
        this.LocksPanelOpen = !this.LocksPanelOpen;
    }

    public OnTogglePlacementLock(placementId: string): void {
        if (this.IsSaving) return;
        this.TogglePlacementLockRequested.emit(placementId);
    }

    public OnResetPersonalClick(): void {
        if (this.IsSaving) return;
        this.ResetPersonalOverridesRequested.emit();
    }

    public OnRestoreHiddenClick(placementId: string): void {
        if (this.IsSaving) return;
        this.RestoreHiddenPlacementRequested.emit(placementId);
    }

    public ReadSelectValue(event: Event): string {
        return (event.target as HTMLSelectElement | null)?.value ?? '';
    }

    public ReadInputValue(event: Event): string {
        return (event.target as HTMLInputElement | null)?.value ?? '';
    }
}
