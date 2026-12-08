import { ChangeDetectorRef, Component, EventEmitter, HostListener, Output, inject } from '@angular/core';
import { Input } from '@angular/core';
import {
    EntityFieldInfo,
    EntityInfo,
    FieldPermissionAccess,
    RoleInfo,
    RunView,
    TRANSACTION_ROLLED_BACK_MESSAGE,
    TransactionGroupBase,
    UserInfo,
} from '@memberjunction/core';
import { MJEntityFieldPermissionEntity } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
    FieldPermissionGuardWarning,
    FieldPermissionVerb,
    FieldPermissionWorkingSet,
    PendingFieldPermissionChange,
} from './field-permission-working-set';

/** The outcome of a batched save — the dashboard's ONLY success signal (saves are deferred). */
export class FieldPermissionSaveResult {
    constructor(
        public readonly Success: boolean,
        /** On refusal: the server's message from the failing row (`LatestResult.CompleteMessage`). */
        public readonly ErrorMessage: string | null = null,
        /** On refusal: the pending change that sank the batch, when it could be attributed. */
        public readonly FailedChange: PendingFieldPermissionChange | null = null,
        public readonly RowsSaved: number = 0
    ) {}
}

/** What a grid put into a caller's transaction group: how many rows, and why any were refused. */
export interface PermissionEnrolment {
    Count: number;
    /** One line per row the client refused to enrol; any refusal means the caller must not submit. */
    Refusals: string[];
}

/** Identifies the cell whose tri-state popover is open. */
export type OpenFieldPermissionCell = {
    EntityFieldID: string;
    RoleID: string;
    Verb: FieldPermissionVerb;
};

/**
 * The field-security matrix: fields (rows) × managed role columns × the three verbs, each cell an
 * explicit tri-state (`Allow` ✓ / `Deny` ✕ / `No Access` ·) edited through a popover.
 *
 * Editing semantics live in {@link FieldPermissionWorkingSet}; this component owns presentation,
 * the managed role-column set (default: roles that already have rules on the entity), the
 * per-field all-roles drill-down, and the TransactionGroup save whose `Submit()` result is
 * checked and mapped back to the sinking edit.
 */
@Component({
    standalone: false,
    selector: 'mj-field-permissions-grid',
    templateUrl: './field-permissions-grid.component.html',
    styleUrls: ['./field-permissions-grid.component.css'],
})
export class FieldPermissionsGridComponent extends BaseAngularComponent {
    private _entityName = '';
    private _workingSet: FieldPermissionWorkingSet<MJEntityFieldPermissionEntity> | null = null;
    private _entity: EntityInfo | null = null;
    private _visibleRoleIDs: string[] = [];
    private _dirtyCellKeys = new Set<string>();
    /** Explorer has no zone-driven change detection: a state change after an await renders only when asked. */
    private readonly cdr = inject(ChangeDetectorRef);
    /** Rows put into the caller's transaction group by the last {@link EnrolChanges}. */
    private enrolledRows: MJEntityFieldPermissionEntity[] = [];

    /** Template iteration order for the three verb sub-columns of every role group. */
    public readonly Verbs: readonly FieldPermissionVerb[] = ['ReadAccess', 'UpdateAccess', 'CreateAccess'];

    public IsLoading = false;
    public LoadError: string | null = null;
    public OpenCell: OpenFieldPermissionCell | null = null;
    public ExpandedFieldID: string | null = null;
    public AddRoleMenuOpen = false;

    /**
     * Shows the rules without letting them be changed — for a viewer who is not an Owner, since the
     * server accepts field-permission writes from Owners only.
     */
    @Input() ReadOnly = false;

    /** Emits the pending-change count after every edit, discard, or reload. */
    @Output() PendingCountChanged = new EventEmitter<number>();

    @Input()
    public set EntityName(value: string) {
        if (value !== this._entityName) {
            this._entityName = value;
            if (value) {
                void this.Refresh();
            }
        }
    }
    public get EntityName(): string {
        return this._entityName;
    }

    public get Entity(): EntityInfo | null {
        return this._entity;
    }

    public get WorkingSet(): FieldPermissionWorkingSet<MJEntityFieldPermissionEntity> | null {
        return this._workingSet;
    }

    public get PendingChanges(): readonly PendingFieldPermissionChange[] {
        return this._workingSet?.PendingChanges ?? [];
    }

    public get HasChanges(): boolean {
        return this._workingSet?.HasChanges ?? false;
    }

    /** Editable fields first (by sequence), unrestrictable fields grouped at the bottom. */
    public get OrderedFields(): EntityFieldInfo[] {
        if (!this._entity || !this._workingSet) {
            return [];
        }
        const ws = this._workingSet;
        const bySequence = [...this._entity.Fields].sort((a, b) => a.Sequence - b.Sequence);
        return [...bySequence.filter((f) => ws.IsFieldEditable(f)), ...bySequence.filter((f) => !ws.IsFieldEditable(f))];
    }

    public get VisibleRoles(): RoleInfo[] {
        const roles = this.ProviderToUse.Roles;
        return this._visibleRoleIDs
            .map((id) => roles.find((r) => NormalizeUUID(r.ID) === id))
            .filter((r): r is RoleInfo => r != null);
    }

    public get HiddenRoles(): RoleInfo[] {
        return this.ProviderToUse.Roles.filter((r) => !this._visibleRoleIDs.includes(NormalizeUUID(r.ID)));
    }

    public async Refresh(): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.closeOverlays();
        try {
            const entity = this.ProviderToUse.EntityByName(this._entityName);
            if (!entity) {
                throw new Error(`Entity '${this._entityName}' was not found in metadata`);
            }
            this._entity = entity;
            const rows = await this.loadStoredRows(entity);
            this._workingSet = new FieldPermissionWorkingSet<MJEntityFieldPermissionEntity>(
                entity,
                this.ProviderToUse.Roles,
                rows,
                () => this.createRow()
            );
            this._dirtyCellKeys.clear();
            this._visibleRoleIDs = this.defaultVisibleRoleIDs(rows);
            this.PendingCountChanged.emit(0);
        } catch (e) {
            this.LoadError = e instanceof Error ? e.message : String(e);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    // ------------------------------------------------------------------ cell rendering

    public CellValue(field: EntityFieldInfo, roleID: string, verb: FieldPermissionVerb): FieldPermissionAccess {
        return this._workingSet?.GetCellValue(field.ID, roleID, verb) ?? FieldPermissionAccess.NoAccess;
    }

    public IsCellDirty(field: EntityFieldInfo, roleID: string, verb: FieldPermissionVerb): boolean {
        return this._dirtyCellKeys.has(this.cellKey(field.ID, roleID, verb));
    }

    public IsVerbEditable(field: EntityFieldInfo, roleID: string, verb: FieldPermissionVerb): boolean {
        return !this.ReadOnly && (this._workingSet?.IsVerbEditable(field, roleID, verb) ?? false);
    }

    public IsFieldEditable(field: EntityFieldInfo): boolean {
        return this._workingSet?.IsFieldEditable(field) ?? false;
    }

    /** Why a write-verb cell is inert — drives the linked-dash vs lock rendering + tooltip. */
    public WriteVerbBlockReason(field: EntityFieldInfo, roleID: string): 'read-only' | 'requires-read' | null {
        if (field.ReadOnly) {
            return 'read-only';
        }
        if (this.CellValue(field, roleID, 'ReadAccess') !== FieldPermissionAccess.Allow) {
            return 'requires-read';
        }
        return null;
    }

    // ------------------------------------------------------------------ editing

    /** Toggles the Add role menu; opening it closes any open cell picker. */
    public ToggleAddRoleMenu(): void {
        this.AddRoleMenuOpen = !this.AddRoleMenuOpen;
        this.OpenCell = null;
    }

    /**
     * Closes the open popup on a click anywhere outside it. A click on a popup's own trigger is
     * left to that trigger's handler, which toggles it.
     */
    @HostListener('document:click', ['$event'])
    public OnDocumentClick(event: MouseEvent): void {
        if (!this.OpenCell && !this.AddRoleMenuOpen) {
            return;
        }
        const target = event.target;
        if (target instanceof Element && target.closest('.fp-menu, .fp-cell--editable, .fp-add-role__trigger')) {
            return;
        }
        this.OpenCell = null;
        this.AddRoleMenuOpen = false;
    }

    /** Escape closes the open popup. */
    @HostListener('document:keydown.escape')
    public OnEscape(): void {
        this.OpenCell = null;
        this.AddRoleMenuOpen = false;
    }

    public ToggleCellMenu(field: EntityFieldInfo, roleID: string, verb: FieldPermissionVerb): void {
        if (!this.IsVerbEditable(field, roleID, verb)) {
            return;
        }
        const already =
            this.OpenCell &&
            NormalizeUUID(this.OpenCell.EntityFieldID) === NormalizeUUID(field.ID) &&
            NormalizeUUID(this.OpenCell.RoleID) === NormalizeUUID(roleID) &&
            this.OpenCell.Verb === verb;
        this.OpenCell = already ? null : { EntityFieldID: field.ID, RoleID: roleID, Verb: verb };
        this.AddRoleMenuOpen = false;
    }

    public IsCellMenuOpen(field: EntityFieldInfo, roleID: string, verb: FieldPermissionVerb): boolean {
        return (
            this.OpenCell != null &&
            NormalizeUUID(this.OpenCell.EntityFieldID) === NormalizeUUID(field.ID) &&
            NormalizeUUID(this.OpenCell.RoleID) === NormalizeUUID(roleID) &&
            this.OpenCell.Verb === verb
        );
    }

    public async SelectAccess(value: FieldPermissionAccess): Promise<void> {
        const cell = this.OpenCell;
        if (!cell || !this._workingSet) {
            return;
        }
        this.OpenCell = null;
        await this._workingSet.SetCellValue(cell.EntityFieldID, cell.RoleID, cell.Verb, value);
        this.reindexDirtyCells();
        this.PendingCountChanged.emit(this.PendingChanges.length);
    }

    public DiscardAll(): void {
        this._workingSet?.Discard();
        this.reindexDirtyCells();
        this.closeOverlays();
        this.PendingCountChanged.emit(0);
    }

    public GuardWarnings(systemUser: UserInfo | null): FieldPermissionGuardWarning[] {
        return this._workingSet?.GetSystemUserWarnings(systemUser) ?? [];
    }

    // ------------------------------------------------------------------ role columns

    public HideRole(roleID: string): void {
        this._visibleRoleIDs = this._visibleRoleIDs.filter((id) => id !== NormalizeUUID(roleID));
    }

    public ShowRole(roleID: string): void {
        const id = NormalizeUUID(roleID);
        if (!this._visibleRoleIDs.includes(id)) {
            this._visibleRoleIDs = [...this._visibleRoleIDs, id];
        }
        this.AddRoleMenuOpen = false;
    }

    // ------------------------------------------------------------------ drill-down

    public ToggleFieldExpansion(field: EntityFieldInfo): void {
        this.ExpandedFieldID = this.ExpandedFieldID != null && UUIDsEqual(this.ExpandedFieldID, field.ID) ? null : field.ID;
    }

    /** All roles carrying a non-neutral rule on this field, for the drill-down panel. */
    public DrillDownRoles(field: EntityFieldInfo): Array<{ Role: RoleInfo; Read: FieldPermissionAccess; Update: FieldPermissionAccess; Create: FieldPermissionAccess }> {
        const ws = this._workingSet;
        if (!ws) {
            return [];
        }
        return this.ProviderToUse.Roles.map((role) => ({
            Role: role,
            Read: ws.GetCellValue(field.ID, role.ID, 'ReadAccess'),
            Update: ws.GetCellValue(field.ID, role.ID, 'UpdateAccess'),
            Create: ws.GetCellValue(field.ID, role.ID, 'CreateAccess'),
        })).filter((r) => r.Read !== FieldPermissionAccess.NoAccess || r.Update !== FieldPermissionAccess.NoAccess || r.Create !== FieldPermissionAccess.NoAccess);
    }

    // ------------------------------------------------------------------ save

    /**
     * Ships every dirty row in ONE TransactionGroup. The group is atomic: on refusal nothing was
     * applied, the working set is preserved, and the failing edit is attributed when possible.
     * On success the caller owns the follow-up (metadata refresh + `Refresh()`), because client
     * metadata does NOT refresh itself promptly (15–45s coalesced window).
     */
    public async Save(): Promise<FieldPermissionSaveResult> {
        if (!this._workingSet) {
            return new FieldPermissionSaveResult(false, 'No entity is loaded');
        }
        const tg = await this.ProviderToUse.CreateTransactionGroup();
        const enrolment = await this.EnrolChanges(tg);
        if (enrolment.Count === 0) {
            return new FieldPermissionSaveResult(true, null, null, 0);
        }
        const submitted = enrolment.Refusals.length === 0 && (await tg.Submit());
        const failed = this.enrolledRows.find((r) => r.LatestResult && !r.LatestResult.Success);
        this.ReleaseFromGroup();
        if (!submitted) {
            return new FieldPermissionSaveResult(
                false,
                enrolment.Refusals[0] ?? failed?.LatestResult?.CompleteMessage ?? 'The batch was refused and rolled back',
                failed ? this.changeForRow(failed) : null
            );
        }
        return new FieldPermissionSaveResult(true, null, null, enrolment.Count);
    }

    /**
     * Enrols every dirty rule row in the caller's transaction group without submitting it, so one
     * Submit() can carry these rules together with other permission changes. Inside a group Save()
     * only queues the row; a false return is a client-side refusal, reported in `Refusals`.
     * Call {@link ReleaseFromGroup} once the group has been submitted or abandoned.
     */
    public async EnrolChanges(tg: TransactionGroupBase): Promise<PermissionEnrolment> {
        const dirty = this._workingSet?.GetDirtyRows() ?? [];
        const refusals: string[] = [];
        this.enrolledRows = dirty;
        for (const row of dirty) {
            row.TransactionGroup = tg;
            if (!(await row.Save())) {
                refusals.push(this.describeRowRefusal(row));
            }
        }
        return { Count: dirty.length, Refusals: refusals };
    }

    /**
     * One line per enrolled row the server refused after a failed Submit(), for the caller's message.
     * Rows that were only rolled back because another change failed are left out.
     */
    public DescribeFailedRows(): string[] {
        return this.enrolledRows
            .filter((r) => r.LatestResult && !r.LatestResult.Success && !r.LatestResult.CompleteMessage?.includes(TRANSACTION_ROLLED_BACK_MESSAGE))
            .map((r) => this.describeRowRefusal(r));
    }

    /** Detaches the enrolled rows from the group, so later saves are not queued into a finished one. */
    public ReleaseFromGroup(): void {
        for (const row of this.enrolledRows) {
            row.TransactionGroup = null;
        }
    }

    // ------------------------------------------------------------------ internals

    private async loadStoredRows(entity: EntityInfo): Promise<MJEntityFieldPermissionEntity[]> {
        const fieldIDs = entity.Fields.map((f) => `'${f.ID}'`).join(',');
        if (fieldIDs.length === 0) {
            return [];
        }
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const result = await rv.RunView<MJEntityFieldPermissionEntity>({
            EntityName: 'MJ: Entity Field Permissions',
            ExtraFilter: `EntityFieldID IN (${fieldIDs})`,
            ResultType: 'entity_object',
        });
        if (!result.Success) {
            throw new Error(result.ErrorMessage || 'Failed to load field permission rules');
        }
        return result.Results ?? [];
    }

    private async createRow(): Promise<MJEntityFieldPermissionEntity> {
        const p = this.ProviderToUse;
        const row = await p.GetEntityObject<MJEntityFieldPermissionEntity>('MJ: Entity Field Permissions', p.CurrentUser);
        row.NewRecord();
        return row;
    }

    /** Default columns: roles that already carry rules on this entity; every role when none do. */
    private defaultVisibleRoleIDs(rows: readonly MJEntityFieldPermissionEntity[]): string[] {
        const withRules = new Set(rows.map((r) => NormalizeUUID(r.RoleID)));
        const roles = this.ProviderToUse.Roles;
        const visible = roles.filter((r) => withRules.has(NormalizeUUID(r.ID)));
        return (visible.length > 0 ? visible : roles).map((r) => NormalizeUUID(r.ID));
    }

    private cellKey(fieldID: string, roleID: string, verb: FieldPermissionVerb): string {
        return `${NormalizeUUID(fieldID)}|${NormalizeUUID(roleID)}|${verb}`;
    }

    private reindexDirtyCells(): void {
        this._dirtyCellKeys = new Set(this.PendingChanges.map((c) => this.cellKey(c.EntityFieldID, c.RoleID, c.Verb)));
    }

    private describeRowRefusal(row: MJEntityFieldPermissionEntity): string {
        const change = this.changeForRow(row);
        const who = change ? `${change.FieldName} × ${change.RoleName}` : 'A field rule';
        return `${who}: ${row.LatestResult?.CompleteMessage || 'refused without a reason'}`;
    }

    private changeForRow(row: MJEntityFieldPermissionEntity): PendingFieldPermissionChange | null {
        return (
            this.PendingChanges.find(
                (c) => NormalizeUUID(c.EntityFieldID) === NormalizeUUID(row.EntityFieldID) && NormalizeUUID(c.RoleID) === NormalizeUUID(row.RoleID)
            ) ?? null
        );
    }

    private closeOverlays(): void {
        this.OpenCell = null;
        this.AddRoleMenuOpen = false;
        this.ExpandedFieldID = null;
    }
}
