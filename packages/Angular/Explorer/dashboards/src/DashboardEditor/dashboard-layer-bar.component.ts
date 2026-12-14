import { CommonModule } from '@angular/common';
import { Component, EventEmitter, HostListener, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
    DEFAULT_CARD_GRID_LAYOUT_WIDTH,
    type CardGridLayoutWidth,
} from '@memberjunction/ng-dashboard-viewer';
import {
    MJButtonDirective,
    MJDialogActionsComponent,
    MJDialogComponent,
} from '@memberjunction/ng-ui-components';
import {
    DashboardLayerEditTarget,
    DashboardLayerPlacementItem,
    DashboardOverrideBreakdown,
    DashboardRoleOption,
    DEFAULT_ROLE_LAYOUT_PRIORITY,
    EMPTY_OVERRIDE_BREAKDOWN,
} from './dashboard-layer-state';
import type { DashboardLayoutVersion } from './dashboard-user-state-storage';

/** Payload emitted when a user confirms resetting their personal overrides in the Confirm Reset dialog. */
export interface ConfirmResetOverridesEvent {
    SaveSnapshot: boolean;
    SnapshotName: string;
}

/**
 * Reusable Dashboard Layer Status, Saved Versions, Admin Target Switcher Bar, and Confirm Reset Dialog.
 *
 * Intentionally hidden in normal View Mode so pages stay light and quiet (View Mode surfaces only a
 * subtle badge on the Customize trigger). Revealed in Customize / Edit mode for both
 * `<mj-dashboard-editor>` and `<mj-home-dashboard>`.
 */
@Component({
    standalone: true,
    selector: 'mj-dashboard-layer-bar',
    imports: [CommonModule, FormsModule, MJButtonDirective, MJDialogComponent, MJDialogActionsComponent],
    templateUrl: './dashboard-layer-bar.component.html',
    styleUrls: ['./dashboard-layer-bar.component.css'],
})
export class DashboardLayerBarComponent {
    /** `'view'` keeps the bar hidden (quiet View Mode); `'edit'` reveals the full Layer & Versions bar. */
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

    /** Saved layout snapshots stored in `MJ: Dashboard User States`. */
    @Input() SavedVersions: DashboardLayoutVersion[] = [];

    /** ID of the most recently restored/saved layout snapshot, if active. */
    @Input() ActiveVersionId: string | null = null;

    /** True while a dashboard save is in flight (disables mutating controls). */
    @Input() IsSaving = false;

    /** Effective horizontal container width (`'standard'` centered max-width vs `'full'` edge-to-edge). */
    @Input() LayoutWidth: CardGridLayoutWidth = DEFAULT_CARD_GRID_LAYOUT_WIDTH;

    /** When true, displays the `Standard` / `Full Width` segmented toggle in Customize / Edit mode. */
    @Input() ShowLayoutWidthToggle = true;

    /** When true, disables the width toggle (e.g. when viewing an uncreated Role Layout). */
    @Input() LayoutWidthDisabled = false;

    /** Emitted when the user switches the horizontal container width (`'standard' | 'full'`). */
    @Output() LayoutWidthChange = new EventEmitter<CardGridLayoutWidth>();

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

    /** Emitted when the user confirms resetting their personal overrides via the Confirm Reset dialog. */
    @Output() ResetPersonalOverridesRequested = new EventEmitter<ConfirmResetOverridesEvent>();

    /** Emitted when the user saves a named layout snapshot from the Versions popover. */
    @Output() SaveVersionRequested = new EventEmitter<string>();

    /** Emitted when the user restores a saved layout snapshot from the Versions popover. */
    @Output() RestoreVersionRequested = new EventEmitter<string>();

    /** Emitted when the user deletes a saved layout snapshot from the Versions popover. */
    @Output() DeleteVersionRequested = new EventEmitter<string>();

    /** Emitted when an admin toggles `locked` on a base placement in Org Default or Role Layout mode. */
    @Output() TogglePlacementLockRequested = new EventEmitter<string>();

    /** Emitted when a user clicks a hidden placement chip in Personal mode to restore it. */
    @Output() RestoreHiddenPlacementRequested = new EventEmitter<string>();

    /** Whether the per-placement Lock/Unlock drawer is expanded in Global/Role editing mode. */
    public LocksPanelOpen = false;

    /** Whether the Saved Versions popover is open. */
    public VersionsPopoverOpen = false;

    /** Inline name input for creating a new layout snapshot inside the Versions popover. */
    public NewSnapshotName = '';

    /** Whether the Confirm Reset modal dialog is open. */
    public ResetDialogOpen = false;

    /** Checked-by-default option in Confirm Reset dialog so users never accidentally lose work. */
    public SaveSnapshotBeforeReset = true;

    /** Optional custom name for the pre-reset snapshot inside the Confirm Reset dialog. */
    public ResetSnapshotName = '';

    /** Closes the Saved Versions popover when Escape is pressed (Reset Confirm Escape is handled by mj-dialog). */
    @HostListener('document:keydown.escape')
    public OnEscapeKey(): void {
        if (!this.ResetDialogOpen && this.VersionsPopoverOpen) {
            this.VersionsPopoverOpen = false;
        }
    }

    /** True only in Customize / Edit mode — View Mode stays quiet with zero header bar. */
    public get ShouldRender(): boolean {
        return this.Mode === 'edit';
    }

    /** Human-readable label for the base layer (`Org Default` or `Role — <Name>`). */
    public get BaseLayerLabel(): string {
        if (this.BaseScope === 'role') {
            return `Role — ${this.BaseRoleName || 'Assigned Role'}`;
        }
        return 'Org Default';
    }

    /** Short target name for dialogs (`Role Default` or `Org Default`). */
    public get BaseDefaultLabel(): string {
        return this.BaseScope === 'role' ? `Role Default (${this.BaseRoleName || 'Assigned Role'})` : 'Org Default';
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
        if (b.WidthOverridden) parts.push('width');
        return parts;
    }

    /** Human-readable reset description summarizing what resetting will restore. */
    public get ResetSummaryText(): string {
        const parts = this.BreakdownBadges;
        if (parts.length === 0) {
            return `Restores your layout to ${this.BaseDefaultLabel}.`;
        }
        return `Clears ${this.OverrideBreakdown.TotalCount} ${this.OverrideBreakdown.TotalCount === 1 ? 'customization' : 'customizations'} (${parts.join(', ')}) and restores ${this.BaseDefaultLabel}. Org and Role defaults are never modified.`;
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
        this.VersionsPopoverOpen = false;
        this.EditTargetChange.emit(target);
    }

    public SelectLayoutWidth(width: CardGridLayoutWidth): void {
        if (this.IsSaving || this.LayoutWidthDisabled || width === this.LayoutWidth) return;
        this.LayoutWidthChange.emit(width);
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

    // ── Versions Popover ──────────────────────────────────────
    public ToggleVersionsPopover(): void {
        if (this.IsSaving) return;
        this.VersionsPopoverOpen = !this.VersionsPopoverOpen;
    }

    public CloseVersionsPopover(): void {
        this.VersionsPopoverOpen = false;
    }

    public OnSaveSnapshotSubmit(): void {
        if (this.IsSaving) return;
        const name = this.NewSnapshotName.trim();
        this.NewSnapshotName = '';
        this.SaveVersionRequested.emit(name);
    }

    public OnRestoreVersionClick(versionId: string): void {
        if (this.IsSaving) return;
        this.VersionsPopoverOpen = false;
        this.RestoreVersionRequested.emit(versionId);
    }

    public OnDeleteVersionClick(versionId: string): void {
        if (this.IsSaving) return;
        this.DeleteVersionRequested.emit(versionId);
    }

    public FormatVersionTimestamp(isoString: string): string {
        if (!isoString) return '';
        const parsed = new Date(isoString);
        if (Number.isNaN(parsed.getTime())) return '';
        return parsed.toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
        });
    }

    // ── Confirm Reset Dialog ──────────────────────────────────
    /** Opens the Confirm Reset modal with "Save a snapshot before resetting" checked by default. */
    public OpenResetDialog(): void {
        if (this.IsSaving) return;
        this.VersionsPopoverOpen = false;
        this.SaveSnapshotBeforeReset = true;
        this.ResetSnapshotName = '';
        this.ResetDialogOpen = true;
    }

    public CloseResetDialog(): void {
        this.ResetDialogOpen = false;
    }

    public OnConfirmReset(): void {
        if (this.IsSaving) return;
        const payload: ConfirmResetOverridesEvent = {
            SaveSnapshot: this.SaveSnapshotBeforeReset,
            SnapshotName: this.ResetSnapshotName.trim(),
        };
        this.ResetDialogOpen = false;
        this.ResetPersonalOverridesRequested.emit(payload);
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

    public ReadCheckboxChecked(event: Event): boolean {
        return (event.target as HTMLInputElement | null)?.checked ?? false;
    }
}
