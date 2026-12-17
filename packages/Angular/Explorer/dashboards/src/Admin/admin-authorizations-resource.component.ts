import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { IRunViewProvider, Metadata, RunView } from '@memberjunction/core';
import { MJAuthorizationEntity, MJAuthorizationRoleEntity, ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { IndexByUUID, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

interface AuthRow {
    ID: string;
    Name: string;
    ParentID: string | null;
    IsActive: boolean;
    UseAuditLog: boolean;
    Description: string | null;
}

interface AuthRoleRow {
    ID: string;
    AuthorizationID: string;
    RoleID: string;
    Role?: string | null;
    Type: 'Allow' | 'Deny';
}

interface RoleRow {
    ID: string;
    Name: string;
}

/** Flattened tree node for rendering the `MJ: Authorizations` hierarchy. */
export interface AdminAuthorizationNode {
    ID: string;
    Name: string;
    ParentID: string | null;
    Depth: number;
    IsActive: boolean;
    UseAuditLog: boolean;
    Description: string;
    DirectRoleCount: number;
}

function normalizeGrantType(raw: string | null | undefined): 'Allow' | 'Deny' {
    return (raw ?? '').trim().toLowerCase() === 'deny' ? 'Deny' : 'Allow';
}

interface AuthzPreferences {
    TreePaneWidth: number;
    ShowTreePanel: boolean;
    ShowDetailPanel: boolean;
}

const AUTHZ_PREFS_KEY = 'mj.admin.authorizations.prefs.v1';

/**
 * Admin -> Identity & Access -> Authorizations.
 * Displays the `MJ: Authorizations` parent-child hierarchy, IsActive/UseAuditLog toggles,
 * direct and inherited role grants (`Allow` / `Deny`), and inline role assignment.
 */
@RegisterClass(BaseResourceComponent, 'AdminAuthorizationsResource')
@Component({
    standalone: false,
    selector: 'mj-admin-authorizations-resource',
    templateUrl: './admin-authorizations-resource.component.html',
    styleUrls: ['./admin-authorizations-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminAuthorizationsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    public IsLoading = false;
    public IsSaving = false;
    public ErrorMessage: string | null = null;
    public SearchTerm = '';
    public ShowAddRoleForm = false;
    public TreePaneWidth = 340;
    public ShowTreePanel = true;
    public ShowDetailPanel = true;

    public Authorizations: AuthRow[] = [];
    public AuthRoles: AuthRoleRow[] = [];
    public Roles: RoleRow[] = [];
    public TreeNodes: AdminAuthorizationNode[] = [];
    public SelectedAuthId: string | null = null;

    public NewGrantRoleId = '';
    public NewGrantType: 'Allow' | 'Deny' = 'Allow';

    private readonly cdr = inject(ChangeDetectorRef);
    private isDestroyed = false;

    public get FilteredNodes(): AdminAuthorizationNode[] {
        const q = this.SearchTerm.trim().toLowerCase();
        if (!q) return this.TreeNodes;
        return this.TreeNodes.filter(
            (n) => n.Name.toLowerCase().includes(q) || n.Description.toLowerCase().includes(q),
        );
    }

    public get SelectedAuth(): AuthRow | null {
        if (!this.SelectedAuthId) return null;
        return this.Authorizations.find((a) => UUIDsEqual(a.ID, this.SelectedAuthId!)) ?? null;
    }

    public get SelectedParentName(): string | null {
        const parentId = this.SelectedAuth?.ParentID;
        if (!parentId) return null;
        return this.Authorizations.find((a) => UUIDsEqual(a.ID, parentId))?.Name ?? null;
    }

    public get SelectedDirectRoles(): AuthRoleRow[] {
        if (!this.SelectedAuthId) return [];
        return this.AuthRoles.filter((ar) => UUIDsEqual(ar.AuthorizationID, this.SelectedAuthId!));
    }

    public get SelectedInheritedRoles(): Array<{ AuthName: string; RoleName: string; Type: 'Allow' | 'Deny' }> {
        const current = this.SelectedAuth;
        if (!current?.ParentID) return [];
        const authById = IndexByUUID(this.Authorizations, (a) => a.ID);
        const rolesByAuthId = new UUIDMap<AuthRoleRow[]>();
        for (const r of this.AuthRoles) {
            const list = rolesByAuthId.Get(r.AuthorizationID) ?? [];
            list.push(r);
            rolesByAuthId.Set(r.AuthorizationID, list);
        }
        const results: Array<{ AuthName: string; RoleName: string; Type: 'Allow' | 'Deny' }> = [];
        const visited = new UUIDSet([current.ID]);
        let parentId: string | null = current.ParentID;
        while (parentId && !visited.Has(parentId)) {
            visited.Add(parentId);
            const parent = authById.Get(parentId);
            if (!parent) break;
            for (const ar of rolesByAuthId.Get(parent.ID) ?? []) {
                results.push({
                    AuthName: parent.Name,
                    RoleName: this.ResolveRoleName(ar),
                    Type: normalizeGrantType(ar.Type),
                });
            }
            parentId = parent.ParentID;
        }
        return results;
    }

    /** True when the signed-in user has entity update permission on MJ: Authorizations. */
    public get CanEditAuthorizations(): boolean {
        return this.checkEntityPermission('MJ: Authorizations', 'CanUpdate');
    }

    /** True when the signed-in user can create MJ: Authorization Roles rows. */
    public get CanCreateRoleGrant(): boolean {
        return this.checkEntityPermission('MJ: Authorization Roles', 'CanCreate');
    }

    /** True when the signed-in user can update MJ: Authorization Roles rows. */
    public get CanUpdateRoleGrant(): boolean {
        return this.checkEntityPermission('MJ: Authorization Roles', 'CanUpdate');
    }

    /** True when the signed-in user can delete MJ: Authorization Roles rows. */
    public get CanDeleteRoleGrant(): boolean {
        return this.checkEntityPermission('MJ: Authorization Roles', 'CanDelete');
    }

    private checkEntityPermission(entityName: string, flag: 'CanCreate' | 'CanUpdate' | 'CanDelete'): boolean {
        try {
            const md = this.ProviderToUse ?? Metadata.Provider;
            const user = md?.CurrentUser;
            const entityInfo = md?.Entities?.find((e) => e.Name === entityName);
            if (!user || !entityInfo) return false;
            return Boolean(entityInfo.GetUserPermisions(user)?.[flag]);
        } catch {
            return false;
        }
    }

    public get SelectedChildAuthorizations(): AuthRow[] {
        if (!this.SelectedAuthId) return [];
        return this.Authorizations.filter((a) => a.ParentID && UUIDsEqual(a.ParentID, this.SelectedAuthId!));
    }

    public get AvailableRolesToAdd(): RoleRow[] {
        const assigned = new Set(this.SelectedDirectRoles.map((r) => r.RoleID.toLowerCase()));
        return this.Roles.filter((r) => !assigned.has(r.ID.toLowerCase()));
    }

    public override async GetResourceDisplayName(_data?: ResourceData): Promise<string> {
        return 'Authorizations';
    }

    public override async GetResourceIconClass(_data?: ResourceData): Promise<string> {
        return 'fa-solid fa-sitemap';
    }

    public override ngOnInit(): void {
        super.ngOnInit();
        this.loadPreferences();
        const deepId = this.GetQueryParams()['authId'];
        if (deepId) {
            this.SelectedAuthId = deepId;
        }
        queueMicrotask(() => {
            void this.LoadData();
        });
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        const authId = params['authId'];
        if (authId && authId !== this.SelectedAuthId) {
            this.SelectedAuthId = authId;
            this.ShowAddRoleForm = false;
            this.syncDefaultNewRole();
            this.cdr.markForCheck();
        }
    }

    public override ngOnDestroy(): void {
        this.isDestroyed = true;
        super.ngOnDestroy();
    }

    public async LoadData(): Promise<void> {
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const rv = new RunView((this.ProviderToUse as unknown as IRunViewProvider) ?? null);
            const [authRes, authRoleRes, roleRes] = await rv.RunViews([
                {
                    EntityName: 'MJ: Authorizations',
                    Fields: ['ID', 'Name', 'ParentID', 'IsActive', 'UseAuditLog', 'Description'],
                    OrderBy: 'Name ASC',
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Authorization Roles',
                    Fields: ['ID', 'AuthorizationID', 'RoleID', 'Role', 'Type'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Roles',
                    Fields: ['ID', 'Name'],
                    OrderBy: 'Name ASC',
                    ResultType: 'simple',
                },
            ]);

            if (this.isDestroyed) return;

            if (!authRes.Success || !authRoleRes.Success || !roleRes.Success) {
                this.ErrorMessage =
                    authRes.ErrorMessage || authRoleRes.ErrorMessage || roleRes.ErrorMessage || 'Failed to load authorizations.';
                return;
            }

            this.Authorizations = (authRes.Results ?? []) as AuthRow[];
            this.AuthRoles = ((authRoleRes.Results ?? []) as AuthRoleRow[]).map((r) => ({
                ...r,
                Type: normalizeGrantType(r.Type),
            }));
            this.Roles = (roleRes.Results ?? []) as RoleRow[];
            this.TreeNodes = this.buildTreeNodes(this.Authorizations, this.AuthRoles);

            if (!this.SelectedAuthId || !this.Authorizations.some((a) => UUIDsEqual(a.ID, this.SelectedAuthId!))) {
                this.SelectedAuthId = this.TreeNodes[0]?.ID ?? null;
            }
            this.syncDefaultNewRole();
        } catch (err) {
            if (!this.isDestroyed) {
                this.ErrorMessage = err instanceof Error ? err.message : String(err);
            }
        } finally {
            if (!this.isDestroyed) {
                this.IsLoading = false;
                this.NotifyLoadComplete();
                this.cdr.markForCheck();
            }
        }
    }

    public SelectAuthorization(id: string): void {
        this.SelectedAuthId = id;
        this.ShowAddRoleForm = false;
        this.syncDefaultNewRole();
        this.UpdateQueryParams({ authId: id });
        this.cdr.markForCheck();
    }

    public OnTreePaneResizeEnd(width: number): void {
        if (Number.isFinite(width)) {
            this.TreePaneWidth = Math.min(560, Math.max(240, Math.round(width)));
            this.persistPreferences();
        }
    }

    public ToggleTreePanel(): void {
        this.ShowTreePanel = !this.ShowTreePanel;
        if (!this.ShowTreePanel && !this.ShowDetailPanel) {
            this.ShowDetailPanel = true;
        }
        this.persistPreferences();
        this.cdr.markForCheck();
    }

    public ToggleDetailPanel(): void {
        this.ShowDetailPanel = !this.ShowDetailPanel;
        if (!this.ShowDetailPanel && !this.ShowTreePanel) {
            this.ShowTreePanel = true;
        }
        this.persistPreferences();
        this.cdr.markForCheck();
    }

    private loadPreferences(): void {
        try {
            const raw = UserInfoEngine?.Instance?.GetSetting(AUTHZ_PREFS_KEY);
            if (!raw) return;
            const p = JSON.parse(raw) as Partial<AuthzPreferences> | null;
            if (!p || typeof p !== 'object') return;
            if (typeof p.TreePaneWidth === 'number' && Number.isFinite(p.TreePaneWidth)) {
                this.TreePaneWidth = Math.min(560, Math.max(240, Math.round(p.TreePaneWidth)));
            }
            if (typeof p.ShowTreePanel === 'boolean') this.ShowTreePanel = p.ShowTreePanel;
            if (typeof p.ShowDetailPanel === 'boolean') this.ShowDetailPanel = p.ShowDetailPanel;
            if (!this.ShowTreePanel && !this.ShowDetailPanel) this.ShowTreePanel = true;
        } catch {
            // Fall back cleanly to defaults
        }
    }

    private persistPreferences(): void {
        try {
            const prefs: AuthzPreferences = {
                TreePaneWidth: this.TreePaneWidth,
                ShowTreePanel: this.ShowTreePanel,
                ShowDetailPanel: this.ShowDetailPanel,
            };
            UserInfoEngine?.Instance?.SetSettingDebounced(AUTHZ_PREFS_KEY, JSON.stringify(prefs));
        } catch {
            // Graceful no-op in tests
        }
    }

    public ToggleAddRoleForm(): void {
        this.ShowAddRoleForm = !this.ShowAddRoleForm;
        this.syncDefaultNewRole();
        this.cdr.markForCheck();
    }

    public ResolveRoleName(row: AuthRoleRow): string {
        if (row.Role) return row.Role;
        return this.Roles.find((r) => UUIDsEqual(r.ID, row.RoleID))?.Name ?? row.RoleID;
    }

    public async ToggleAuthFlag(field: 'IsActive' | 'UseAuditLog'): Promise<void> {
        const auth = this.SelectedAuth;
        if (!auth || this.IsSaving || !this.CanEditAuthorizations) return;
        this.IsSaving = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const md = this.ProviderToUse ?? Metadata.Provider;
            const entity = await md.GetEntityObject<MJAuthorizationEntity>('MJ: Authorizations', md.CurrentUser);
            if (!(await entity.Load(auth.ID))) {
                this.ErrorMessage = 'Could not load authorization record.';
                return;
            }
            entity[field] = !auth[field];
            if (!(await entity.Save())) {
                this.ErrorMessage = entity.LatestResult?.Message || `Could not update ${field}.`;
                return;
            }
            await this.LoadData();
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public async AddRoleGrant(): Promise<void> {
        if (!this.SelectedAuthId || !this.NewGrantRoleId || this.IsSaving || !this.CanCreateRoleGrant) return;
        this.IsSaving = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const md = this.ProviderToUse ?? Metadata.Provider;
            const entity = await md.GetEntityObject<MJAuthorizationRoleEntity>('MJ: Authorization Roles', md.CurrentUser);
            entity.NewRecord();
            entity.AuthorizationID = this.SelectedAuthId;
            entity.RoleID = this.NewGrantRoleId;
            entity.Type = this.NewGrantType;
            const ok = await entity.Save();
            if (!ok) {
                this.ErrorMessage = entity.LatestResult?.Message || 'Could not save role grant.';
                return;
            }
            this.ShowAddRoleForm = false;
            await this.LoadData();
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public async ToggleGrantType(row: AuthRoleRow): Promise<void> {
        if (this.IsSaving || !this.CanUpdateRoleGrant) return;
        this.IsSaving = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const md = this.ProviderToUse ?? Metadata.Provider;
            const entity = await md.GetEntityObject<MJAuthorizationRoleEntity>('MJ: Authorization Roles', md.CurrentUser);
            if (!(await entity.Load(row.ID))) {
                this.ErrorMessage = 'Could not load authorization role record.';
                return;
            }
            entity.Type = normalizeGrantType(row.Type) === 'Allow' ? 'Deny' : 'Allow';
            if (!(await entity.Save())) {
                this.ErrorMessage = entity.LatestResult?.Message || 'Could not update role grant.';
                return;
            }
            await this.LoadData();
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public async RemoveRoleGrant(row: AuthRoleRow): Promise<void> {
        if (this.IsSaving || !this.CanDeleteRoleGrant) return;
        this.IsSaving = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        try {
            const md = this.ProviderToUse ?? Metadata.Provider;
            const entity = await md.GetEntityObject<MJAuthorizationRoleEntity>('MJ: Authorization Roles', md.CurrentUser);
            if (!(await entity.Load(row.ID))) {
                this.ErrorMessage = 'Could not load authorization role record.';
                return;
            }
            if (!(await entity.Delete())) {
                this.ErrorMessage = entity.LatestResult?.Message || 'Could not remove role grant.';
                return;
            }
            await this.LoadData();
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    private syncDefaultNewRole(): void {
        const available = this.AvailableRolesToAdd;
        if (available.length > 0 && !available.some((r) => UUIDsEqual(r.ID, this.NewGrantRoleId))) {
            this.NewGrantRoleId = available[0].ID;
        } else if (available.length === 0) {
            this.NewGrantRoleId = '';
        }
    }

    private buildTreeNodes(auths: AuthRow[], roles: AuthRoleRow[]): AdminAuthorizationNode[] {
        const roleCounts = new Map<string, number>();
        for (const r of roles) {
            const key = r.AuthorizationID.toLowerCase();
            roleCounts.set(key, (roleCounts.get(key) ?? 0) + 1);
        }

        const byId = new Map(auths.map((a) => [a.ID.toLowerCase(), a]));
        const childrenByParent = new Map<string, AuthRow[]>();
        const roots: AuthRow[] = [];

        for (const a of auths) {
            const parentKey = a.ParentID?.toLowerCase() ?? '';
            if (parentKey && byId.has(parentKey)) {
                const list = childrenByParent.get(parentKey) ?? [];
                list.push(a);
                childrenByParent.set(parentKey, list);
            } else {
                roots.push(a);
            }
        }

        const result: AdminAuthorizationNode[] = [];
        const visited = new Set<string>();
        const visit = (row: AuthRow, depth: number): void => {
            const key = row.ID.toLowerCase();
            if (visited.has(key)) return;
            visited.add(key);
            result.push({
                ID: row.ID,
                Name: row.Name,
                ParentID: row.ParentID,
                Depth: depth,
                IsActive: row.IsActive,
                UseAuditLog: row.UseAuditLog,
                Description: row.Description ?? '',
                DirectRoleCount: roleCounts.get(key) ?? 0,
            });
            const children = (childrenByParent.get(key) ?? []).sort((a, b) => a.Name.localeCompare(b.Name));
            for (const child of children) {
                visit(child, depth + 1);
            }
        };

        roots.sort((a, b) => a.Name.localeCompare(b.Name));
        for (const root of roots) {
            visit(root, 0);
        }
        return result;
    }
}

/** Retains `AdminAuthorizationsResourceComponent` against bundler tree-shaking. */
export function LoadAdminAuthorizationsResource(): void {
    void AdminAuthorizationsResourceComponent;
}
