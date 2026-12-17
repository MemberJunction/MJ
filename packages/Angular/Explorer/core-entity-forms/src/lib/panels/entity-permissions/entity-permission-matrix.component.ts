import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import type { RoleInfo } from '@memberjunction/core';
import {
    BuildEntityPermissionMatrixRows,
    type EntityPermissionMatrixRow,
    type MatrixPermission,
} from './entity-permission-matrix.model';

/**
 * Role × CRUD matrix for an entity's `MJ: Entity Permissions` rows, on the Entities form's
 * Security section.
 *
 * Allow and Deny rows render differently: on a Deny row a set `Can*` flag refuses the operation
 * (and overrides Allow rows from any of the user's roles), so it shows as a red "denied" mark with
 * a Deny label on the role — never as a green grant. Row-level security filters apply only to Allow
 * rows, so a Deny row's RLS column says so instead of listing filters.
 */
@Component({
    standalone: false,
    selector: 'mj-entity-permission-matrix',
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './entity-permission-matrix.component.html',
    styleUrls: ['./entity-permission-matrix.component.css'],
})
export class EntityPermissionMatrixComponent {
    private _permissions: readonly MatrixPermission[] = [];
    private _roles: readonly Pick<RoleInfo, 'ID' | 'Name'>[] = [];

    /** The rows rendered, rebuilt whenever an input changes. */
    public Rows: EntityPermissionMatrixRow[] = [];

    /** The entity's permission rows (`EntityInfo.Permissions`). */
    @Input()
    set Permissions(value: readonly MatrixPermission[] | null) {
        this._permissions = value ?? [];
        this.rebuild();
    }
    get Permissions(): readonly MatrixPermission[] {
        return this._permissions;
    }

    /** Roles used to name each row's `RoleID`. */
    @Input()
    set Roles(value: readonly Pick<RoleInfo, 'ID' | 'Name'>[] | null) {
        this._roles = value ?? [];
        this.rebuild();
    }
    get Roles(): readonly Pick<RoleInfo, 'ID' | 'Name'>[] {
        return this._roles;
    }

    /** True when at least one row is a Deny row, so the legend explains what Deny means. */
    public get HasDenyRows(): boolean {
        return this.Rows.some((row) => row.IsDeny);
    }

    private rebuild(): void {
        this.Rows = BuildEntityPermissionMatrixRows(this._permissions, this._roles);
    }
}
