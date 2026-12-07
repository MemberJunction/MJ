import { Component, ChangeDetectorRef, ViewChild, inject } from '@angular/core';
import { EntityInfo } from '@memberjunction/core';
import { MJEntityEntity, ResourceData } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseDashboard } from '@memberjunction/ng-shared';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { FieldAccessSimulatorComponent, FieldPermissionsGridComponent, FieldPermissionSaveResult } from '@memberjunction/ng-entity-permissions';

/** One schema group in the entity browser. */
interface EntityBrowserGroup {
    SchemaName: string;
    Entities: EntityInfo[];
}

/**
 * The Security Center — the unified entity/field/role access workbench for Identity & Access.
 *
 * Three zones: an entity browser (schema-grouped, FLS status badges, the security/identity
 * entities locked out), the selected entity's detail (the field-security flag ceremony, the
 * field × role × verb matrix, and the entity-level permission grid as a second tab), and the
 * effective-access simulation rail.
 *
 * Save semantics: the matrix's edits are a local working set; Save All ships them as ONE
 * TransactionGroup whose Submit() result is the only success signal. After any successful write
 * (rules or the flag), the client metadata graph is force-refreshed — its automatic refresh
 * window is 15–45s, far behind the server's ~1–2s propagation.
 */
@Component({
    standalone: false,
    selector: 'mj-security-center',
    templateUrl: './security-center.component.html',
    styleUrls: ['../shared/styles/_admin-patterns.css', './security-center.component.css'],
})
@RegisterClass(BaseDashboard, 'SecurityCenter')
export class SecurityCenterComponent extends BaseDashboard {
    private confirm = inject(MJConfirmService);
    private cdr = inject(ChangeDetectorRef);

    @ViewChild(FieldPermissionsGridComponent) FieldGrid?: FieldPermissionsGridComponent;

    public SelectedEntityName: string | null = null;

    /**
     * Whether the signed-in user may change what this screen shows. The server accepts writes to
     * entity and field permissions, and to an entity's field-level security flag, from Owners only;
     * everyone else can browse the rules and simulate access.
     */
    public get CanAdminister(): boolean {
        return this.ProviderToUse.CurrentUser?.IsOwner ?? false;
    }
    public EntitySearch = '';
    public ActiveTab: 'fields' | 'entity' = 'fields';
    public PendingCount = 0;
    public IsSaving = false;
    public IsTogglingFLS = false;
    public StatusMessage: { Kind: 'success' | 'error'; Text: string } | null = null;
    /**
     * The field grid's current working set, for the simulator. Read off the grid when it reports a
     * (re)load rather than bound to the @ViewChild in the template: a view child resolves after the
     * parent's bindings are checked, so binding it directly changes the value mid-check.
     */
    public SimulatorRuleSource: FieldAccessSimulatorComponent['RuleSource'] = null;

    async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Security Center';
    }

    protected initDashboard(): void {
        const params = this.GetQueryParams();
        if (params['entity']) {
            this.SelectedEntityName = params['entity'];
        }
    }

    protected loadData(): void {
        if (!this.SelectedEntityName) {
            const first = this.BrowserGroups[0]?.Entities[0];
            if (first) {
                this.SelectedEntityName = first.Name;
            }
        }
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        const entityName = params['entity'] || null;
        if (entityName && entityName !== this.SelectedEntityName) {
            this.SelectedEntityName = entityName;
            this.SimulatorRuleSource = null;
            this.cdr.markForCheck();
        }
    }

    // ------------------------------------------------------------------ entity browser

    public get SelectedEntity(): EntityInfo | null {
        return this.SelectedEntityName ? (this.ProviderToUse.EntityByName(this.SelectedEntityName) ?? null) : null;
    }

    /** Schema-grouped, search-filtered entity catalog; security/identity entities sort last per group. */
    public get BrowserGroups(): EntityBrowserGroup[] {
        const term = this.EntitySearch.trim().toLowerCase();
        const groups = new Map<string, EntityInfo[]>();
        for (const e of this.ProviderToUse.Entities) {
            if (term && !e.Name.toLowerCase().includes(term)) {
                continue;
            }
            const list = groups.get(e.SchemaName) ?? [];
            list.push(e);
            groups.set(e.SchemaName, list);
        }
        return [...groups.entries()]
            .map(([SchemaName, Entities]) => ({
                SchemaName,
                Entities: Entities.sort((a, b) => Number(this.IsSecurityEntity(a)) - Number(this.IsSecurityEntity(b)) || a.Name.localeCompare(b.Name)),
            }))
            .sort((a, b) => a.SchemaName.localeCompare(b.SchemaName));
    }

    /** True for the security-configuration/identity entities FLS may never restrict. */
    public IsSecurityEntity(entity: EntityInfo): boolean {
        return entity.Fields.length > 0 && entity.Fields[0].IsOnUnrestrictableEntity;
    }

    /** Fields on this entity carrying at least one Deny rule — the browser's "N restricted" badge. */
    public RestrictedFieldCount(entity: EntityInfo): number {
        return entity.Fields.filter((f) =>
            f.FieldPermissions.some((p) => p.ReadAccess === 'Deny' || p.UpdateAccess === 'Deny' || p.CreateAccess === 'Deny')
        ).length;
    }

    public SelectEntity(entity: EntityInfo): void {
        if (this.IsSecurityEntity(entity) || entity.Name === this.SelectedEntityName) {
            return;
        }
        this.dismissStatus();
        this.SelectedEntityName = entity.Name;
        this.SimulatorRuleSource = null;
        this.ActiveTab = 'fields';
        this.PendingCount = 0;
        this.UpdateQueryParams({ entity: entity.Name });
    }

    // ------------------------------------------------------------------ FLS flag ceremony

    public async ToggleFieldSecurity(): Promise<void> {
        const entity = this.SelectedEntity;
        if (!entity || this.IsTogglingFLS || !this.CanAdminister) {
            return;
        }
        const enabling = !entity.EnableFieldLevelSecurity;
        const confirmed = await this.confirm.Confirm({
            title: enabling ? `Enable field-level security on ${entity.Name}?` : `Disable field-level security on ${entity.Name}?`,
            message: enabling
                ? `MemberJunction will snapshot the current entity-level permissions of ${entity.Name} into per-field rules. Every role keeps exactly the access it already has — nothing changes until you tighten a specific field.`
                : `Field rules on ${entity.Name} are kept but go inactive. Re-enabling later restores them and reconciles any schema changes.`,
            confirmText: enabling ? 'Enable & snapshot' : 'Disable',
            type: enabling ? 'info' : 'warning',
        });
        if (confirmed) {
            await this.persistFieldSecurityFlag(entity, enabling);
        }
    }

    private async persistFieldSecurityFlag(entity: EntityInfo, enabled: boolean): Promise<void> {
        this.IsTogglingFLS = true;
        this.dismissStatus();
        try {
            const p = this.ProviderToUse;
            const record = await p.GetEntityObject<MJEntityEntity>('MJ: Entities', p.CurrentUser);
            if (!(await record.Load(entity.ID))) {
                throw new Error(`Could not load entity record for ${entity.Name}`);
            }
            record.EnableFieldLevelSecurity = enabled;
            if (!(await record.Save())) {
                throw new Error(record.LatestResult?.CompleteMessage ?? 'The server refused the change');
            }
            // The server snapshots/reconciles within ~1-2s; the client's own metadata refresh
            // window is 15-45s, so pull the fresh graph explicitly before reloading the matrix.
            await this.ProviderToUse.Refresh();
            await this.FieldGrid?.Refresh();
            this.StatusMessage = {
                Kind: 'success',
                Text: enabled
                    ? `Field-level security is on for ${entity.Name}. The snapshot preserved every role's current access.`
                    : `Field-level security is off for ${entity.Name}. Rules are kept and inactive.`,
            };
        } catch (e) {
            this.StatusMessage = { Kind: 'error', Text: e instanceof Error ? e.message : String(e) };
        } finally {
            this.IsTogglingFLS = false;
            this.cdr.markForCheck();
        }
    }

    // ------------------------------------------------------------------ save / discard

    public OnPendingCountChanged(count: number): void {
        this.PendingCount = count;
        // The grid emits after every load (with 0) and edit, so this always tracks its newest working set.
        this.SimulatorRuleSource = this.FieldGrid?.WorkingSet ?? null;
        this.cdr.markForCheck();
    }

    public async SaveAll(): Promise<void> {
        const grid = this.FieldGrid;
        if (!grid || this.PendingCount === 0 || this.IsSaving || !this.CanAdminister) {
            return;
        }
        const changeLines = grid.PendingChanges.map((c) => `${c.FieldName} × ${c.RoleName}: ${this.verbLabel(c.Verb)} ${c.From} → ${c.To}`);
        const confirmed = await this.confirm.Confirm({
            title: `Apply ${this.PendingCount} change${this.PendingCount === 1 ? '' : 's'} to ${this.SelectedEntityName}?`,
            message: changeLines.join('\n'),
            detail: 'Applied atomically in one transaction — if any rule is refused, nothing changes. Takes effect in about 2 seconds.',
            confirmText: `Submit ${this.PendingCount} change${this.PendingCount === 1 ? '' : 's'}`,
        });
        if (confirmed) {
            await this.submitChanges(grid);
        }
    }

    private async submitChanges(grid: FieldPermissionsGridComponent): Promise<void> {
        this.IsSaving = true;
        this.dismissStatus();
        try {
            const result: FieldPermissionSaveResult = await grid.Save();
            if (result.Success) {
                await this.ProviderToUse.Refresh();
                await grid.Refresh();
                this.StatusMessage = { Kind: 'success', Text: `${result.RowsSaved} rule${result.RowsSaved === 1 ? '' : 's'} saved.` };
            } else {
                const attribution = result.FailedChange
                    ? ` Refused change: ${result.FailedChange.FieldName} × ${result.FailedChange.RoleName}.`
                    : '';
                this.StatusMessage = {
                    Kind: 'error',
                    Text: `Nothing was applied — the batch was rolled back.${attribution} ${result.ErrorMessage ?? ''} Your edits are preserved.`,
                };
            }
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public Discard(): void {
        this.FieldGrid?.DiscardAll();
        this.dismissStatus();
    }

    public RefreshAll(): void {
        this.dismissStatus();
        void this.FieldGrid?.Refresh();
    }

    public DismissStatus(): void {
        this.dismissStatus();
    }

    // ------------------------------------------------------------------ internals

    public EntityTrack(_index: number, entity: EntityInfo): string {
        return entity.ID;
    }

    public IsSelected(entity: EntityInfo): boolean {
        const selected = this.SelectedEntity;
        return selected != null && UUIDsEqual(selected.ID, entity.ID);
    }

    private verbLabel(verb: string): string {
        return verb.replace('Access', '');
    }

    private dismissStatus(): void {
        this.StatusMessage = null;
    }
}

export function LoadSecurityCenterComponent(): void {
    // Prevents tree-shaking of the @RegisterClass registration
}
