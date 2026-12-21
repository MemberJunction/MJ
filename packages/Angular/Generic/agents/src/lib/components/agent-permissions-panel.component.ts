import { Component, Input, Output, EventEmitter, OnInit, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { trigger, transition, style, animate } from '@angular/animations';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { RoleInfo } from '@memberjunction/core';
import { MJUserEntity } from '@memberjunction/core-entities';
import { AgentPermissionsService, PermissionRow } from '../services/agent-permissions.service';
import { UUIDsEqual } from '@memberjunction/global';
import {
    AgentAccessNode,
    AgentDefaultAccessKind,
    AncestorRunGate,
    ClassifyAgentDefaultAccess,
    DescribeAncestorRunGate,
} from './agent-access-summary.model';

/** Simple name/ID pair for the grantee search-select */
interface GranteeOption {
    ID: string;
    Name: string;
}

@Component({
  standalone: false,
    selector: 'mj-agent-permissions-panel',
    templateUrl: './agent-permissions-panel.component.html',
    styleUrls: ['./agent-permissions-panel.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    animations: [
        trigger('slideDown', [
            transition(':enter', [
                style({ opacity: 0, transform: 'translateY(-8px)' }),
                animate('200ms ease-out', style({ opacity: 1, transform: 'translateY(0)' }))
            ]),
            transition(':leave', [
                animate('150ms ease-in', style({ opacity: 0, transform: 'translateY(-8px)' }))
            ])
        ])
    ],
    providers: [AgentPermissionsService]
})
export class AgentPermissionsPanelComponent implements OnInit {
    /** The agent whose permissions are being managed */
    private _agent: MJAIAgentEntityExtended | null = null;

    @Input()
    set Agent(value: MJAIAgentEntityExtended | null) {
        const prev = this._agent;
        this._agent = value;
        this.AccessSubject = { BaseAgentID: value?.BaseAgentID ?? null };
        if (value && value !== prev) {
            this.loadData();
        }
    }
    get Agent(): MJAIAgentEntityExtended | null {
        return this._agent;
    }

    /** Emitted after a permission is saved or deleted */
    @Output() PermissionsChanged = new EventEmitter<void>();

    // --- View state ---
    public IsLoading = true;
    public IsSaving = false;
    public Rows: PermissionRow[] = [];
    public OwnerName: string | null = null;
    /** Set when the agent's permission rows could not be read; the access banner then says so. */
    public LoadError: string | null = null;
    /** The agent fields that decide what "no permission rows" means (root vs derived). */
    public AccessSubject: Pick<AgentAccessNode, 'BaseAgentID'> = { BaseAgentID: null };
    /** How the agent's `BaseAgentID` ancestors limit who can run it. */
    public AncestorGate: AncestorRunGate = { Kind: 'none' };

    /** What the agent's own permission rows (or their absence) mean for users other than its owner. */
    public get DefaultAccess(): AgentDefaultAccessKind {
        return ClassifyAgentDefaultAccess(this.AccessSubject, this.Rows.length);
    }

    /** Plain-language note on how ancestors limit running, or `null` when they don't. */
    public get AncestorNotice(): string | null {
        return DescribeAncestorRunGate(this.AncestorGate);
    }

    // --- Form state ---
    public IsFormOpen = false;
    public EditingRowId: string | null = null;
    public FormGrantType: 'user' | 'role' = 'user';
    public FormGranteeId: string | null = null;
    public FormCanView = false;
    public FormCanRun = false;
    public FormCanInstantiate = false;
    public FormCanEdit = false;
    public FormCanDelete = false;
    public FormComments = '';
    public SearchQuery = '';
    public FilteredGrantees: GranteeOption[] = [];
    /** Inline error message shown when saving a permission (or UI baseline) fails. */
    public ErrorMessage: string | null = null;
    /**
     * Public-root lockdown safeguard: when adding the first ACL row to a currently public root
     * agent (`BaseAgentID == null && Rows.length === 0`), automatically also create a `UI` role
     * baseline (`CanView = true, CanRun = true, CanInstantiate = false`) so existing derived
     * templates and personal instances continue working while blocking direct root instantiation.
     */
    public IncludeUIBaselineOnLockdown = true;

    constructor(
        private permsSvc: AgentPermissionsService,
        private cdr: ChangeDetectorRef
    ) {}

    ngOnInit(): void {
        if (this._agent) {
            this.loadData();
        }
    }

    // =========================================================================
    // Data loading
    // =========================================================================

    private async loadData(): Promise<void> {
        const agent = this._agent;
        if (!agent) return;
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();

        try {
            const [rows, gate] = await Promise.all([
                this.permsSvc.LoadAll(agent.ID),
                this.permsSvc.LoadAncestorRunGate(agent),
            ]);
            this.Rows = rows;
            this.AncestorGate = gate;
        } catch (error: unknown) {
            this.Rows = [];
            this.LoadError = errorMessageOf(error);
        }
        try {
            this.OwnerName = await this.permsSvc.ResolveOwnerName(agent.OwnerUserID || null);
        } catch {
            this.OwnerName = null;
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    /** Reloads the rows after a save or delete; a failed read surfaces as {@link LoadError}. */
    private async refreshRows(agentId: string): Promise<void> {
        try {
            this.Rows = await this.permsSvc.RefreshPermissions(agentId);
            this.LoadError = null;
        } catch (error: unknown) {
            this.Rows = [];
            this.LoadError = errorMessageOf(error);
        }
    }

    // =========================================================================
    // List interactions
    // =========================================================================

    public TrackById(_index: number, row: PermissionRow): string {
        return row.ID;
    }

    /** @deprecated Use {@link TrackById}. */
    public trackById(_index: number, row: PermissionRow): string {
      return this.TrackById(_index, row);
    }

    public OnAddNew(): void {
        this.resetForm();
        this.IsFormOpen = true;
        this.updateFilteredGrantees();
        this.cdr.markForCheck();
    }

    public OnEditRow(row: PermissionRow): void {
        this.ErrorMessage = null;
        this.EditingRowId = row.ID;
        this.FormGrantType = row.GrantType;
        this.FormGranteeId = row.GrantType === 'user' ? row.UserID : row.RoleID;
        this.FormCanView = row.CanView;
        this.FormCanRun = row.CanRun;
        this.FormCanInstantiate = row.CanInstantiate;
        this.FormCanEdit = row.CanEdit;
        this.FormCanDelete = row.CanDelete;
        this.FormComments = row.Comments || '';
        this.IsFormOpen = true;

        // Set search query to the grantee name
        this.SearchQuery = row.GrantedToName;
        this.updateFilteredGrantees();
        this.cdr.markForCheck();
    }

    public async OnDeleteRow(row: PermissionRow): Promise<void> {
        if (!this._agent) return;
        const deleted = await this.permsSvc.DeletePermission(row.Entity);
        if (deleted) {
            await this.refreshRows(this._agent.ID);
            this.PermissionsChanged.emit();
            this.cdr.markForCheck();
        }
    }

    // =========================================================================
    // Form interactions
    // =========================================================================

    public OnCancelForm(): void {
        this.resetForm();
        this.cdr.markForCheck();
    }

    public OnSearchChanged(): void {
        this.updateFilteredGrantees();
        this.cdr.markForCheck();
    }

    public OnPermToggle(level: 'run' | 'instantiate' | 'edit' | 'delete'): void {
        if (level === 'delete' && this.FormCanDelete) {
            this.FormCanEdit = true;
            this.FormCanRun = true;
            this.FormCanInstantiate = true;
            this.FormCanView = true;
        } else if (level === 'edit' && this.FormCanEdit) {
            this.FormCanRun = true;
            this.FormCanInstantiate = true;
            this.FormCanView = true;
        } else if (level === 'instantiate' && this.FormCanInstantiate) {
            this.FormCanRun = true;
            this.FormCanView = true;
        } else if (level === 'run') {
            if (this.FormCanRun) {
                this.FormCanView = true;
            } else {
                this.FormCanInstantiate = false;
            }
        }
    }

    /**
     * True when saving this new permission row will convert a currently public root catalog agent
     * (`BaseAgentID == null`, 0 existing ACL rows) to RBAC-scoped access without already granting
     * the baseline `'UI'` role.
     */
    public get IsLockingDownPublicRoot(): boolean {
        if (this.EditingRowId || this.Rows.length > 0 || !this._agent || this._agent.BaseAgentID) {
            return false;
        }
        return !(this.FormGrantType === 'role' && this.isSelectedGranteeUIRole());
    }

    /** True when the `'UI'` role exists in metadata so a baseline row can be auto-created. */
    public get HasUIRole(): boolean {
        return this.permsSvc.FindUIRole() !== null;
    }

    public get CanSave(): boolean {
        if (!this.FormGranteeId) return false;
        return (
            this.FormCanView ||
            this.FormCanRun ||
            this.FormCanInstantiate ||
            this.FormCanEdit ||
            this.FormCanDelete
        );
    }

    public async OnSave(): Promise<void> {
        if (!this._agent || !this.FormGranteeId || this.IsSaving) return;

        this.IsSaving = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const shouldAddUIBaseline = this.IsLockingDownPublicRoot && this.IncludeUIBaselineOnLockdown;
            const existingEntity = this.EditingRowId
                ? this.Rows.find(r => UUIDsEqual(r.ID, this.EditingRowId))?.Entity
                : undefined;

            // Public-root lockdown safeguard: save the UI baseline row FIRST so a baseline save
            // failure NEVER leaves a locked-out root agent with zero UI-role access.
            let baselineCreated = false;
            if (shouldAddUIBaseline) {
                const uiRole = this.permsSvc.FindUIRole();
                const isAlreadyUIRole =
                    uiRole != null &&
                    this.FormGrantType === 'role' &&
                    UUIDsEqual(this.FormGranteeId, uiRole.ID);
                if (uiRole && !isAlreadyUIRole) {
                    const baselineSaved = await this.permsSvc.SavePermission(
                        this._agent,
                        'role',
                        uiRole.ID,
                        true,
                        true,
                        false,
                        false,
                        'Baseline View + Run grant for derived templates and personal instances',
                        undefined,
                        false
                    );
                    if (!baselineSaved) {
                        this.ErrorMessage =
                            'Failed to save the UI role baseline permission. Aborted saving to prevent locking out existing users and derived agents.';
                        return;
                    }
                    baselineCreated = true;
                }
            }

            const saved = await this.permsSvc.SavePermission(
                this._agent,
                this.FormGrantType,
                this.FormGranteeId,
                this.FormCanView,
                this.FormCanRun,
                this.FormCanEdit,
                this.FormCanDelete,
                this.FormComments || null,
                existingEntity,
                this.FormCanInstantiate
            );

            if (!saved) {
                if (baselineCreated) {
                    await this.refreshRows(this._agent.ID);
                }
                this.ErrorMessage = 'Failed to save permission. Please check your access and try again.';
                return;
            }

            await this.refreshRows(this._agent.ID);
            this.resetForm();
            this.PermissionsChanged.emit();
        } catch (err) {
            this.ErrorMessage =
                err instanceof Error ? err.message : 'An unexpected error occurred while saving permissions.';
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    // =========================================================================
    // Helpers
    // =========================================================================

    private isSelectedGranteeUIRole(): boolean {
        if (!this.FormGranteeId) {
            return false;
        }
        const uiRole = this.permsSvc.FindUIRole();
        return uiRole != null && UUIDsEqual(this.FormGranteeId, uiRole.ID);
    }

    private resetForm(): void {
        this.IsFormOpen = false;
        this.EditingRowId = null;
        this.FormGrantType = 'user';
        this.FormGranteeId = null;
        this.FormCanView = false;
        this.FormCanRun = false;
        this.FormCanInstantiate = false;
        this.FormCanEdit = false;
        this.FormCanDelete = false;
        this.FormComments = '';
        this.SearchQuery = '';
        this.FilteredGrantees = [];
        this.ErrorMessage = null;
        this.IncludeUIBaselineOnLockdown = true;
    }

    private updateFilteredGrantees(): void {
        const query = this.SearchQuery.toLowerCase().trim();
        const source: GranteeOption[] = this.FormGrantType === 'user'
            ? this.permsSvc.Users.map((u: MJUserEntity) => ({ ID: u.ID, Name: u.Name }))
            : this.permsSvc.Roles.map((r: RoleInfo) => ({ ID: r.ID, Name: r.Name }));

        this.FilteredGrantees = query
            ? source.filter(g => g.Name.toLowerCase().includes(query))
            : source;

        // Limit displayed results to prevent overwhelming the UI
        if (this.FilteredGrantees.length > 20) {
            this.FilteredGrantees = this.FilteredGrantees.slice(0, 20);
        }
    }
}

function errorMessageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
