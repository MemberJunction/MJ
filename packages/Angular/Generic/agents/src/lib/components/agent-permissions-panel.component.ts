import { Component, Input, Output, EventEmitter, OnInit, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { trigger, transition, style, animate } from '@angular/animations';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { RoleInfo } from '@memberjunction/core';
import { MJUserEntity } from '@memberjunction/core-entities';
import { AgentPermissionsService, PermissionRow } from '../services/agent-permissions.service';
import { DescribeGrantType, GranteeIdOf, HasEveryoneGrant, PermissionGrantType } from '../services/permission-grantee';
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
    /** The agent fields used to place it in its inheritance chain (root vs derived). */
    public AccessSubject: Pick<AgentAccessNode, 'BaseAgentID'> = { BaseAgentID: null };
    /** How the agent's `BaseAgentID` ancestors limit who can run it. */
    public AncestorGate: AncestorRunGate = { Kind: 'none' };

    /** What the agent's own permission rows (or their absence) mean for users other than its owner. */
    public get DefaultAccess(): AgentDefaultAccessKind {
        return ClassifyAgentDefaultAccess(this.AccessSubject, this.Rows.length, HasEveryoneGrant(this.Rows));
    }

    /** Plain-language note on how ancestors limit running, or `null` when they don't. */
    public get AncestorNotice(): string | null {
        return DescribeAncestorRunGate(this.AncestorGate);
    }

    // --- Form state ---
    public IsFormOpen = false;
    public EditingRowId: string | null = null;
    public FormGrantType: PermissionGrantType = 'user';
    public FormGranteeId: string | null = null;
    public FormCanView = false;
    public FormCanRun = false;
    public FormCanInstantiate = false;
    public FormCanEdit = false;
    public FormCanDelete = false;
    public FormComments = '';
    public SearchQuery = '';
    public FilteredGrantees: GranteeOption[] = [];
    /** Inline error message shown when saving a permission fails. */
    public ErrorMessage: string | null = null;
    /**
     * The `Everyone` row waiting for the user to confirm its removal. Removing it narrows the agent
     * to its owner and the users and roles named in the remaining rows, so it takes a second click.
     */
    public PendingEveryoneRemoval: PermissionRow | null = null;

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

    /** Label for the grantee type shown under each row's name. */
    public GrantTypeLabel(grantType: PermissionGrantType): string {
        return DescribeGrantType(grantType);
    }

    public OnAddNew(): void {
        this.resetForm();
        this.IsFormOpen = true;
        this.updateFilteredGrantees();
        this.cdr.markForCheck();
    }

    public OnEditRow(row: PermissionRow): void {
        this.ErrorMessage = null;
        this.PendingEveryoneRemoval = null;
        this.EditingRowId = row.ID;
        this.FormGrantType = row.GrantType;
        this.FormGranteeId = GranteeIdOf(row);
        this.FormCanView = row.CanView;
        this.FormCanRun = row.CanRun;
        this.FormCanInstantiate = row.CanInstantiate;
        this.FormCanEdit = row.CanEdit;
        this.FormCanDelete = row.CanDelete;
        this.FormComments = row.Comments || '';
        this.IsFormOpen = true;

        // Set search query to the grantee name
        this.SearchQuery = row.GrantType === 'everyone' ? '' : row.GrantedToName;
        this.updateFilteredGrantees();
        this.cdr.markForCheck();
    }

    /**
     * Removes a permission row. Removing the `Everyone` row first asks for confirmation through
     * {@link PendingEveryoneRemoval}; {@link OnConfirmEveryoneRemoval} completes it.
     */
    public async OnDeleteRow(row: PermissionRow): Promise<void> {
        if (!this._agent) return;
        if (row.GrantType === 'everyone' && this.PendingEveryoneRemoval !== row) {
            this.PendingEveryoneRemoval = row;
            this.cdr.markForCheck();
            return;
        }
        this.PendingEveryoneRemoval = null;
        const deleted = await this.permsSvc.DeletePermission(row.Entity);
        if (deleted) {
            await this.refreshRows(this._agent.ID);
            this.PermissionsChanged.emit();
        }
        this.cdr.markForCheck();
    }

    /** Completes the removal of the `Everyone` row the user asked to remove. */
    public async OnConfirmEveryoneRemoval(): Promise<void> {
        const row = this.PendingEveryoneRemoval;
        if (row) {
            await this.OnDeleteRow(row);
        }
    }

    /** Keeps the `Everyone` row the user had asked to remove. */
    public OnCancelEveryoneRemoval(): void {
        this.PendingEveryoneRemoval = null;
        this.cdr.markForCheck();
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

    /**
     * Switches who the form grants access to. An `Everyone` grant names no user or role and may
     * allow View, Run and Instantiate only, so Edit and Delete are cleared.
     */
    public OnSelectGrantType(grantType: PermissionGrantType): void {
        this.FormGrantType = grantType;
        this.FormGranteeId = null;
        this.SearchQuery = '';
        if (grantType === 'everyone') {
            this.FormCanEdit = false;
            this.FormCanDelete = false;
        }
        this.updateFilteredGrantees();
        this.cdr.markForCheck();
    }

    /**
     * True when the form may offer an `Everyone` grant: an agent holds at most one, so it is
     * offered only when no other row already is one.
     */
    public get CanChooseEveryone(): boolean {
        return !this.Rows.some((r) => r.GrantType === 'everyone' && !UUIDsEqual(r.ID, this.EditingRowId));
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

    public get CanSave(): boolean {
        if (this.FormGrantType === 'everyone') {
            return !this.FormCanEdit && !this.FormCanDelete &&
                (this.FormCanView || this.FormCanRun || this.FormCanInstantiate);
        }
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
        if (!this._agent || !this.CanSave || this.IsSaving) return;

        this.IsSaving = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const saved = await this.saveFormRow(this._agent);
            if (!saved) {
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

    /** Saves the row the form describes, updating the row being edited when there is one. */
    private saveFormRow(agent: MJAIAgentEntityExtended): Promise<boolean> {
        const existingEntity = this.EditingRowId
            ? this.Rows.find(r => UUIDsEqual(r.ID, this.EditingRowId))?.Entity
            : undefined;
        const isEveryone = this.FormGrantType === 'everyone';
        return this.permsSvc.SavePermission(
            agent,
            this.FormGrantType,
            isEveryone ? null : this.FormGranteeId,
            this.FormCanView,
            this.FormCanRun,
            isEveryone ? false : this.FormCanEdit,
            isEveryone ? false : this.FormCanDelete,
            this.FormComments || null,
            existingEntity,
            this.FormCanInstantiate
        );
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
        this.PendingEveryoneRemoval = null;
    }

    private updateFilteredGrantees(): void {
        if (this.FormGrantType === 'everyone') {
            this.FilteredGrantees = [];
            return;
        }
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
