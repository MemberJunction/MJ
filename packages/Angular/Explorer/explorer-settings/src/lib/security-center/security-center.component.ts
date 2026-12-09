import { Component, ChangeDetectorRef, ViewChild, inject } from '@angular/core';
import { EntityInfo } from '@memberjunction/core';
import { MJEntityEntity, ResourceData } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseDashboard } from '@memberjunction/ng-shared';
import { MJConfirmService, MJSwitchComponent } from '@memberjunction/ng-ui-components';
import { EntityPermissionsGridComponent, FieldAccessSimulatorComponent, FieldPermissionsGridComponent } from '@memberjunction/ng-entity-permissions';

/**
 * The server applies a field-level security flag change, and the per-field snapshot that comes
 * with it, about 1–2 seconds after the save. The metadata refresh is retried this many times,
 * this far apart, until it reports the new flag, so the screen never shows the stale state.
 */
const FLAG_REFRESH_ATTEMPTS = 5;
/** Delay between those metadata refresh attempts, in milliseconds (see FLAG_REFRESH_ATTEMPTS). */
const FLAG_REFRESH_DELAY_MS = 1000;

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
    @ViewChild(EntityPermissionsGridComponent) EntityGrid?: EntityPermissionsGridComponent;
    @ViewChild(MJSwitchComponent) FlsSwitch?: MJSwitchComponent;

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
    /** Schemas the user has expanded in the entity browser; every schema starts collapsed. */
    private expandedSchemas = new Set<string>();
    public ActiveTab: 'fields' | 'entity' = 'fields';
    /** Unsaved field-rule edits (Field Security tab). */
    public FieldPendingCount = 0;
    /** Unsaved entity-permission edits (Entity Permissions tab). */
    public EntityPendingCount = 0;

    /** Every unsaved edit on the selected entity; Save All ships them together. */
    public get PendingCount(): number {
        return this.FieldPendingCount + this.EntityPendingCount;
    }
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

    /** Whether a schema group shows its entities: always while searching, otherwise only once expanded. */
    public IsSchemaExpanded(schemaName: string): boolean {
        return this.EntitySearch.trim().length > 0 || this.expandedSchemas.has(schemaName);
    }

    public ToggleSchema(schemaName: string): void {
        if (this.EntitySearch.trim().length > 0) {
            return;
        }
        if (!this.expandedSchemas.delete(schemaName)) {
            this.expandedSchemas.add(schemaName);
        }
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

    /** Opens another entity; unsaved edits on the current one are discarded only after the user agrees. */
    public async SelectEntity(entity: EntityInfo): Promise<void> {
        if (this.IsSecurityEntity(entity) || entity.Name === this.SelectedEntityName) {
            return;
        }
        if (this.PendingCount > 0 && !(await this.confirmDiscardPending(entity.Name))) {
            return;
        }
        this.dismissStatus();
        this.SelectedEntityName = entity.Name;
        this.SimulatorRuleSource = null;
        this.ActiveTab = 'fields';
        this.FieldPendingCount = 0;
        this.EntityPendingCount = 0;
        this.UpdateQueryParams({ entity: entity.Name });
        this.cdr.markForCheck();
    }

    private async confirmDiscardPending(nextEntityName: string): Promise<boolean> {
        const count = this.PendingCount;
        return this.confirm.Confirm({
            title: `Discard ${count} unsaved change${count === 1 ? '' : 's'}?`,
            message: `Opening ${nextEntityName} discards the unsaved changes to ${this.SelectedEntityName}.`,
            confirmText: 'Discard and open',
            type: 'warning',
        });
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
        this.syncFlsSwitch();
    }

    /**
     * Puts the switch back on the entity's actual flag. The switch flips itself on click, before the
     * confirmation; when that is cancelled or the save fails the bound value has not changed, so
     * Angular never writes it back on its own.
     */
    private syncFlsSwitch(): void {
        const actual = this.SelectedEntity?.EnableFieldLevelSecurity ?? false;
        this.FlsSwitch?.writeValue(actual);
        this.cdr.markForCheck();
    }

    private async persistFieldSecurityFlag(entity: EntityInfo, enabled: boolean): Promise<void> {
        this.IsTogglingFLS = true;
        this.dismissStatus();
        this.cdr.markForCheck();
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
            // window is 15-45s, so pull the fresh graph explicitly — and again until it carries the
            // new flag — before the tab switches between the empty state and the matrix.
            await this.refreshUntilFlagIs(entity.Name, enabled);
            this.cdr.markForCheck();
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

    /** Refreshes client metadata until the entity reports the expected field-security flag. */
    private async refreshUntilFlagIs(entityName: string, enabled: boolean): Promise<void> {
        for (let attempt = 1; attempt <= FLAG_REFRESH_ATTEMPTS; attempt++) {
            await this.ProviderToUse.Refresh();
            if (this.ProviderToUse.EntityByName(entityName)?.EnableFieldLevelSecurity === enabled) {
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, FLAG_REFRESH_DELAY_MS));
        }
        throw new Error(
            `The change to ${entityName} was saved, but the refreshed metadata does not show it yet. Click Refresh in a few seconds.`
        );
    }

    // ------------------------------------------------------------------ save / discard

    public OnPendingCountChanged(count: number): void {
        this.FieldPendingCount = count;
        // The grid emits after every load (with 0) and edit, so this always tracks its newest working set.
        this.SimulatorRuleSource = this.FieldGrid?.WorkingSet ?? null;
        this.cdr.markForCheck();
    }

    public OnEntityPendingCountChanged(count: number): void {
        this.EntityPendingCount = count;
        this.cdr.markForCheck();
    }

    public async SaveAll(): Promise<void> {
        if (this.PendingCount === 0 || this.IsSaving || !this.CanAdminister) {
            return;
        }
        const count = this.PendingCount;
        const confirmed = await this.confirm.Confirm({
            title: `Apply ${count} change${count === 1 ? '' : 's'} to ${this.SelectedEntityName}?`,
            message: this.pendingChangeLines().join('\n'),
            detail: 'Applied atomically in one transaction — if any change is refused, nothing changes. Takes effect in about 2 seconds.',
            confirmText: `Submit ${count} change${count === 1 ? '' : 's'}`,
        });
        if (confirmed) {
            await this.submitChanges();
        }
    }

    /** The confirmation's change list: field rules first, then entity-level permission rows. */
    private pendingChangeLines(): string[] {
        const fieldLines = (this.FieldGrid?.PendingChanges ?? []).map(
            (c) => `${c.FieldName} × ${c.RoleName}: ${this.verbLabel(c.Verb)} ${c.From} → ${c.To}`
        );
        const entityLines = this.EntityPendingCount > 0
            ? (this.EntityGrid?.PendingChangeSummaries ?? []).map((line) => `Entity permission — ${line}`)
            : [];
        return [...fieldLines, ...entityLines];
    }

    /**
     * Ships field rules and entity permissions in ONE TransactionGroup, so a refusal of either
     * leaves both unchanged. Every state change here settles after an await, and Explorer has no
     * zone-driven change detection, so each one asks for a render.
     */
    private async submitChanges(): Promise<void> {
        const fieldGrid = this.FieldPendingCount > 0 ? this.FieldGrid : undefined;
        const entityGrid = this.EntityPendingCount > 0 ? this.EntityGrid : undefined;
        this.IsSaving = true;
        this.dismissStatus();
        this.cdr.markForCheck();
        try {
            const tg = await this.ProviderToUse.CreateTransactionGroup();
            // Entity permissions enrol first: a field rule may only be set for a role with an entity
            // permission, and the server accepts one enrolled earlier in the same group.
            const entityEnrolment = entityGrid ? await entityGrid.EnrolChanges(tg) : { Count: 0, Refusals: [] };
            const fieldEnrolment = fieldGrid ? await fieldGrid.EnrolChanges(tg) : { Count: 0, Refusals: [] };
            const refusals = [...fieldEnrolment.Refusals, ...entityEnrolment.Refusals];
            const submitted = refusals.length === 0 && (await tg.Submit());
            const failures = submitted
                ? []
                : refusals.length > 0
                  ? refusals
                  : [...(fieldGrid?.DescribeFailedRows() ?? []), ...(entityGrid?.DescribeFailedRows() ?? [])];
            fieldGrid?.ReleaseFromGroup();
            entityGrid?.ReleaseFromGroup();
            if (submitted) {
                await this.reloadAfterSave();
                const saved = fieldEnrolment.Count + entityEnrolment.Count;
                this.StatusMessage = { Kind: 'success', Text: `${saved} change${saved === 1 ? '' : 's'} saved.` };
            } else {
                this.StatusMessage = {
                    Kind: 'error',
                    Text: `Nothing was applied — the batch was rolled back. ${failures.join(' ')} Your edits are preserved.`,
                };
            }
        } catch (e) {
            this.StatusMessage = { Kind: 'error', Text: e instanceof Error ? e.message : String(e) };
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    /** Pulls the fresh metadata graph, then reloads both grids from the saved rows. */
    private async reloadAfterSave(): Promise<void> {
        await this.ProviderToUse.Refresh();
        await Promise.all([this.FieldGrid?.Refresh(), this.EntityGrid?.Refresh()]);
    }

    public Discard(): void {
        this.FieldGrid?.DiscardAll();
        this.EntityGrid?.DiscardAll();
        this.dismissStatus();
    }

    public RefreshAll(): void {
        this.dismissStatus();
        void this.FieldGrid?.Refresh();
        void this.EntityGrid?.Refresh();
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
