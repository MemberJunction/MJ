import { ChangeDetectorRef, Component, Input, OnInit, inject } from '@angular/core';
import { EntityFieldInfo, EntityInfo, RunView, UserInfo } from '@memberjunction/core';
import { NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EntityAccessGate, ExplainFieldAccess, FieldAccessExplanation } from '../field-grid/field-access-explainer';
import { FieldPermissionRuleSource } from '../field-grid/field-permission-working-set';

/** A simulated user available in the picker. */
interface SimulatorUser {
    ID: string;
    Name: string;
    Email: string;
    RoleIDs: string[];
    RoleNames: string[];
}

/** One field's simulated outcome, ready to render. */
export interface SimulatedFieldOutcome {
    Field: EntityFieldInfo;
    Explanation: FieldAccessExplanation;
    /** Short, precise reasons ("Read: Deny (FLS Demo Restricted) beats Allow (UI)"). */
    WhyLines: string[];
}

/**
 * The Simulate-access rail: pick a real user (roles resolved from `MJ: User Roles`) or compose
 * an ad-hoc role set, and see the effective per-field outcome on the selected entity — the
 * guide's exact aggregation (any Allow minus any Deny, then the Read clamp), including the
 * grid's UNSAVED edits when a `RuleSource` is provided.
 *
 * Shows rule outcomes only — never field values, matching the platform's denial posture.
 */
@Component({
    standalone: false,
    selector: 'mj-field-access-simulator',
    templateUrl: './field-access-simulator.component.html',
    styleUrls: ['./field-access-simulator.component.css'],
})
export class FieldAccessSimulatorComponent extends BaseAngularComponent implements OnInit {
    private _entityName = '';
    private _users: SimulatorUser[] = [];
    private _usersLoaded = false;

    public Mode: 'user' | 'roles' = 'user';
    private cdr = inject(ChangeDetectorRef);
    public IsLoadingUsers = false;
    public LoadError: string | null = null;
    public SelectedUserID: string | null = null;
    public SelectedRoleIDs: string[] = [];

    /** Unsaved-edit-aware rule source (the grid's working set). Falls back to stored metadata rules. */
    @Input() RuleSource: FieldPermissionRuleSource | null = null;

    @Input()
    public set EntityName(value: string) {
        if (value !== this._entityName) {
            this._entityName = value;
        }
    }
    public get EntityName(): string {
        return this._entityName;
    }

    public get Entity(): EntityInfo | null {
        return this._entityName ? (this.ProviderToUse.EntityByName(this._entityName) ?? null) : null;
    }

    /**
     * Loads the user list once, up front. Starting the load from the `Users` getter flipped
     * `IsLoadingUsers` during change detection, so the template's loading/list branch changed
     * mid-check.
     */
    ngOnInit(): void {
        if (!this._usersLoaded && !this.IsLoadingUsers) {
            void this.loadUsers();
        }
    }

    public get Users(): SimulatorUser[] {
        return this._users;
    }

    public get SelectedUser(): SimulatorUser | null {
        return this._users.find((u) => this.SelectedUserID != null && UUIDsEqual(u.ID, this.SelectedUserID)) ?? null;
    }

    public get IncludesPendingEdits(): boolean {
        return this.RuleSource?.HasChanges ?? false;
    }

    /** Whether field rules apply to this entity, including rules inherited through an IS-A parent. */
    public get FieldSecurityEnabled(): boolean {
        return this.Entity?.FieldLevelSecurityApplies ?? false;
    }

    /**
     * The simulated audience's entity-level permissions. The runtime checks these before any field
     * rule, so a verb refused here is refused on every field.
     */
    public get EntityGate(): EntityAccessGate | null {
        const entity = this.Entity;
        const audience = this.SimulatedUser;
        if (!entity || !audience) {
            return null;
        }
        const perms = entity.GetUserPermisions(audience);
        const roleNames = this.roleNameMap();
        const heldRoles = new UUIDSet((audience.UserRoles ?? []).map((r) => r.RoleID));
        const denyRows = entity.Permissions.filter((p) => p.IsDeny && heldRoles.Has(p.RoleID));
        const denyNames = (pick: (p: (typeof denyRows)[number]) => boolean): string[] =>
            denyRows.filter(pick).map((p) => roleNames.get(NormalizeUUID(p.RoleID)) ?? 'Unknown role');
        return {
            CanRead: perms.CanRead,
            CanUpdate: perms.CanUpdate,
            CanCreate: perms.CanCreate,
            CanDelete: perms.CanDelete,
            DenyRoleNames: {
                Read: denyNames((p) => p.CanRead),
                Update: denyNames((p) => p.CanUpdate),
                Create: denyNames((p) => p.CanCreate),
                Delete: denyNames((p) => p.CanDelete),
            },
        };
    }

    /** One line per entity-level verb the audience is refused, with the Deny roles when a Deny row did it. */
    public get EntityWhyLines(): string[] {
        const gate = this.EntityGate;
        if (!gate) {
            return [];
        }
        const verbs: Array<[string, boolean, string[]]> = [
            ['Read', gate.CanRead, gate.DenyRoleNames.Read],
            ['Update', gate.CanUpdate, gate.DenyRoleNames.Update],
            ['Create', gate.CanCreate, gate.DenyRoleNames.Create],
            ['Delete', gate.CanDelete, gate.DenyRoleNames.Delete],
        ];
        return verbs
            .filter(([, allowed]) => !allowed)
            .map(([label, , denies]) => (denies.length > 0 ? `${label}: Deny (${denies.join(', ')})` : `${label}: no role grants it`));
    }

    /** The audience whose access is being simulated, or null when nothing is picked yet. */
    public get SimulatedUser(): UserInfo | null {
        if (this.Mode === 'user') {
            const u = this.SelectedUser;
            return u ? this.buildUserInfo(u.ID, u.Name, u.Email, u.RoleIDs) : null;
        }
        if (this.SelectedRoleIDs.length === 0) {
            return null;
        }
        return this.buildUserInfo('00000000-0000-0000-0000-000000000000', 'Ad-hoc role set', 'simulated@local', this.SelectedRoleIDs);
    }

    /** Fields with a restriction or clamp for the simulated audience, with why-lines. */
    public get LimitedOutcomes(): SimulatedFieldOutcome[] {
        return this.computeOutcomes().filter((o) => !o.Explanation.FullyOpen);
    }

    /** How many of the entity's restrictable fields came back fully open. */
    public get FullyOpenCount(): number {
        return this.computeOutcomes().filter((o) => o.Explanation.FullyOpen).length;
    }

    public ToggleRole(roleID: string): void {
        const id = NormalizeUUID(roleID);
        this.SelectedRoleIDs = this.SelectedRoleIDs.includes(id)
            ? this.SelectedRoleIDs.filter((r) => r !== id)
            : [...this.SelectedRoleIDs, id];
    }

    public IsRoleSelected(roleID: string): boolean {
        return this.SelectedRoleIDs.includes(NormalizeUUID(roleID));
    }

    public OnUserPicked(userID: string): void {
        this.SelectedUserID = userID || null;
    }

    public OnUserSelectChange(event: Event): void {
        const select = event.target;
        if (select instanceof HTMLSelectElement) {
            this.OnUserPicked(select.value);
        }
    }

    // ------------------------------------------------------------------ internals

    private computeOutcomes(): SimulatedFieldOutcome[] {
        const entity = this.Entity;
        const audience = this.SimulatedUser;
        const gate = this.EntityGate;
        if (!entity || !audience || !gate || !this.FieldSecurityEnabled) {
            return [];
        }
        const roleNames = this.roleNameMap();
        return entity.Fields.filter((f) => !f.IsOnUnrestrictableEntity).map((field) => {
            const rules = this.RuleSource?.GetEffectiveRulesForField(field.ID) ?? field.FieldPermissions;
            const explanation = ExplainFieldAccess(rules, audience, roleNames, {
                EntityGate: gate,
                ReadOnly: field.ReadOnly,
                Unrestrictable: field.IsUnrestrictableField,
            });
            return { Field: field, Explanation: explanation, WhyLines: this.buildWhyLines(explanation, field) };
        });
    }

    private buildWhyLines(x: FieldAccessExplanation, field: EntityFieldInfo): string[] {
        const lines: string[] = [];
        if (field.IsUnrestrictableField) {
            lines.push('Key or system column — field rules do not apply');
        }
        if (x.Read.EntityBlocked) {
            lines.push('Read: refused at the entity level');
        } else if (!x.Read.Allowed) {
            lines.push(
                x.Read.DenyRoleNames.length > 0
                    ? `Read: Deny (${x.Read.DenyRoleNames.join(', ')})${x.Read.AllowRoleNames.length > 0 ? ` beats Allow (${x.Read.AllowRoleNames.join(', ')})` : ''}`
                    : 'Read: no role grants it'
            );
        }
        if (x.Update.NotApplicable) {
            lines.push('Update, Create: the field is read-only');
            return lines;
        }
        for (const [label, verb] of [['Update', x.Update], ['Create', x.Create]] as const) {
            if (verb.EntityBlocked) {
                lines.push(`${label}: refused at the entity level`);
            } else if (verb.Clamped) {
                lines.push(`${label}: allowed by its own rules, but Read is denied — the runtime clamps it`);
            } else if (!verb.Allowed && x.Read.Allowed) {
                lines.push(
                    verb.DenyRoleNames.length > 0
                        ? `${label}: Deny (${verb.DenyRoleNames.join(', ')})`
                        : `${label}: no role grants it`
                );
            }
        }
        return lines;
    }

    private roleNameMap(): Map<string, string> {
        const map = new Map<string, string>();
        for (const r of this.ProviderToUse.Roles) {
            map.set(NormalizeUUID(r.ID), r.Name);
        }
        return map;
    }

    private buildUserInfo(id: string, name: string, email: string, roleIDs: string[]): UserInfo {
        return new UserInfo(undefined, {
            ID: id,
            Name: name,
            Email: email,
            IsActive: true,
            UserRoles: roleIDs.map((roleID) => ({ UserID: id, RoleID: roleID, Role: '' })),
        });
    }

    private async loadUsers(): Promise<void> {
        this.IsLoadingUsers = true;
        this.LoadError = null;
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const [usersResult, userRolesResult] = await rv.RunViews([
                { EntityName: 'MJ: Users', Fields: ['ID', 'Name', 'Email'], ExtraFilter: 'IsActive = 1', OrderBy: 'Name', ResultType: 'simple' },
                { EntityName: 'MJ: User Roles', Fields: ['UserID', 'RoleID', 'Role'], ResultType: 'simple' },
            ]);
            if (!usersResult.Success || !userRolesResult.Success) {
                throw new Error(usersResult.ErrorMessage || userRolesResult.ErrorMessage || 'Failed to load users');
            }
            this._users = this.assembleUsers(
                (usersResult.Results ?? []) as Array<{ ID: string; Name: string; Email: string }>,
                (userRolesResult.Results ?? []) as Array<{ UserID: string; RoleID: string; Role: string }>
            );
            this._usersLoaded = true;
        } catch (e) {
            this.LoadError = e instanceof Error ? e.message : String(e);
        } finally {
            this.IsLoadingUsers = false;
            // The load settles outside any template event, so request a render explicitly.
            this.cdr.markForCheck();
        }
    }

    private assembleUsers(
        users: Array<{ ID: string; Name: string; Email: string }>,
        userRoles: Array<{ UserID: string; RoleID: string; Role: string }>
    ): SimulatorUser[] {
        const rolesByUser = new Map<string, Array<{ RoleID: string; Role: string }>>();
        for (const ur of userRoles) {
            const key = NormalizeUUID(ur.UserID);
            const list = rolesByUser.get(key) ?? [];
            list.push({ RoleID: ur.RoleID, Role: ur.Role });
            rolesByUser.set(key, list);
        }
        return users.map((u) => {
            const roles = rolesByUser.get(NormalizeUUID(u.ID)) ?? [];
            return {
                ID: u.ID,
                Name: u.Name,
                Email: u.Email,
                RoleIDs: roles.map((r) => r.RoleID),
                RoleNames: roles.map((r) => r.Role).filter((n) => n?.length > 0),
            };
        });
    }
}
