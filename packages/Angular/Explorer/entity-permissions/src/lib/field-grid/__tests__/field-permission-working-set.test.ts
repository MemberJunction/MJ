/**
 * FieldPermissionWorkingSet — the pure editing model behind the field-security matrix.
 *
 * What these tests pin down:
 * - Cells are trinary and a missing (field, role) row reads as `No Access`, materializing an
 *   editable row only on first touch.
 * - The Read clamp cascades in BOTH directions (granting Update/Create raises Read; lowering
 *   Read drops write-verb Allows), and every cascade lands in the pending-change log.
 * - Unrestrictable fields and read-only fields' write verbs are not editable — the server's
 *   save-time rejections must be unreachable from a UI driving this model.
 * - Dirty accounting excludes materialized rows whose verbs returned to all-`No Access`, and
 *   `Discard()` restores the pristine state.
 * - Aggregation previews (user simulation, system-user guard warnings) include pending edits,
 *   via the platform's own `EntityFieldInfo.AggregateFieldRulesForUser`.
 */
import { describe, it, expect } from 'vitest';
import { EntityInfo, FieldPermissionAccess } from '@memberjunction/core';
import { UserInfo } from '@memberjunction/core';
import {
    FieldPermissionRow,
    FieldPermissionVerb,
    FieldPermissionWorkingSet,
} from '../field-permission-working-set';

const ENTITY_ID = 'E0000000-0000-0000-0000-000000000001';
const ID_FIELD = 'F0000000-0000-0000-0000-000000000001';
const VALUE_FIELD = 'F0000000-0000-0000-0000-000000000002';
const RATE_FIELD = 'F0000000-0000-0000-0000-000000000003';
const AUDIT_FIELD = 'F0000000-0000-0000-0000-000000000004';

const UI_ROLE = 'A0000000-0000-0000-0000-000000000001';
const RESTRICTED_ROLE = 'A0000000-0000-0000-0000-000000000002';

const ALLOW = FieldPermissionAccess.Allow;
const DENY = FieldPermissionAccess.Deny;
const NONE = FieldPermissionAccess.NoAccess;

class FakeRow implements FieldPermissionRow {
    public EntityFieldID = '';
    public RoleID = '';
    public ReadAccess = NONE;
    public UpdateAccess = NONE;
    public CreateAccess = NONE;
    private baseline = { ReadAccess: NONE, UpdateAccess: NONE, CreateAccess: NONE };

    public get Dirty(): boolean {
        return (
            this.ReadAccess !== this.baseline.ReadAccess ||
            this.UpdateAccess !== this.baseline.UpdateAccess ||
            this.CreateAccess !== this.baseline.CreateAccess
        );
    }

    public Revert(): void {
        this.ReadAccess = this.baseline.ReadAccess;
        this.UpdateAccess = this.baseline.UpdateAccess;
        this.CreateAccess = this.baseline.CreateAccess;
    }

    public MarkClean(): void {
        this.baseline = { ReadAccess: this.ReadAccess, UpdateAccess: this.UpdateAccess, CreateAccess: this.CreateAccess };
    }
}

function storedRow(fieldID: string, roleID: string, read: string, update: string = NONE, create: string = NONE): FakeRow {
    const row = new FakeRow();
    row.EntityFieldID = fieldID;
    row.RoleID = roleID;
    row.ReadAccess = read as typeof row.ReadAccess;
    row.UpdateAccess = update as typeof row.UpdateAccess;
    row.CreateAccess = create as typeof row.CreateAccess;
    row.MarkClean();
    return row;
}

function buildEntity(enableFLS = true, entityName = 'Contracts'): EntityInfo {
    const fields = [
        { ID: ID_FIELD, Name: 'ID', IsPrimaryKey: true, AllowUpdateAPI: true },
        { ID: VALUE_FIELD, Name: 'ContractValue', IsPrimaryKey: false, AllowUpdateAPI: true },
        { ID: RATE_FIELD, Name: 'CommissionRate', IsPrimaryKey: false, AllowUpdateAPI: true },
        // AllowUpdateAPI=false makes EntityFieldInfo.ReadOnly true — the joined-display-name case
        { ID: AUDIT_FIELD, Name: 'ClientName', IsPrimaryKey: false, AllowUpdateAPI: false },
    ];
    return new EntityInfo({
        ID: ENTITY_ID,
        Name: entityName,
        SchemaName: 'flsdemo',
        BaseTable: 'Contract',
        BaseView: 'vwContracts',
        EnableFieldLevelSecurity: enableFLS,
        Permissions: [],
        Fields: fields.map((f, i) => ({
            ...f,
            EntityID: ENTITY_ID,
            Sequence: i + 1,
            Entity: entityName,
            Type: 'nvarchar',
            EntityFieldPermissions: [],
        })),
    });
}

const ROLES = [
    { ID: UI_ROLE, Name: 'UI' },
    { ID: RESTRICTED_ROLE, Name: 'FLS Demo Restricted' },
    // structurally RoleInfo-enough for the working set (it reads ID and Name only)
] as unknown as import('@memberjunction/core').RoleInfo[];

function buildUser(roleIDs: string[]): UserInfo {
    return new UserInfo(undefined, {
        ID: 'C0000000-0000-0000-0000-000000000001',
        Name: 'Taylor Reed',
        Email: 'taylor@example.com',
        IsActive: true,
        UserRoles: roleIDs.map((r) => ({ UserID: 'C0000000-0000-0000-0000-000000000001', RoleID: r, Role: r })),
    });
}

function buildSet(stored: FakeRow[], entity: EntityInfo = buildEntity()) {
    const created: FakeRow[] = [];
    const ws = new FieldPermissionWorkingSet<FakeRow>(entity, ROLES, stored, async () => {
        const row = new FakeRow();
        created.push(row);
        return row;
    });
    return { ws, created };
}

describe('FieldPermissionWorkingSet', () => {
    describe('GetCellValue', () => {
        it('returns No Access for a (field, role) pair with no row', () => {
            const { ws } = buildSet([]);
            expect(ws.GetCellValue(VALUE_FIELD, UI_ROLE, 'ReadAccess')).toBe(NONE);
        });

        it('returns the stored value, keyed case-insensitively on UUIDs', () => {
            const { ws } = buildSet([storedRow(VALUE_FIELD, UI_ROLE, ALLOW, ALLOW)]);
            expect(ws.GetCellValue(VALUE_FIELD.toLowerCase(), UI_ROLE.toLowerCase(), 'UpdateAccess')).toBe(ALLOW);
        });
    });

    describe('SetCellValue and the pending-change log', () => {
        it('records From/To, marks the row dirty, and includes it in GetDirtyRows', async () => {
            const stored = storedRow(VALUE_FIELD, RESTRICTED_ROLE, ALLOW);
            const { ws } = buildSet([stored]);
            await ws.SetCellValue(VALUE_FIELD, RESTRICTED_ROLE, 'ReadAccess', DENY);

            expect(ws.PendingChanges).toHaveLength(1);
            expect(ws.PendingChanges[0]).toMatchObject({ FieldName: 'ContractValue', RoleName: 'FLS Demo Restricted', Verb: 'ReadAccess', From: ALLOW, To: DENY });
            expect(ws.GetDirtyRows()).toEqual([stored]);
            expect(ws.HasChanges).toBe(true);
        });

        it('drops a change that returns to its original value', async () => {
            const stored = storedRow(VALUE_FIELD, RESTRICTED_ROLE, ALLOW);
            const { ws } = buildSet([stored]);
            await ws.SetCellValue(VALUE_FIELD, RESTRICTED_ROLE, 'ReadAccess', DENY);
            await ws.SetCellValue(VALUE_FIELD, RESTRICTED_ROLE, 'ReadAccess', ALLOW);

            expect(ws.PendingChanges).toHaveLength(0);
            expect(ws.HasChanges).toBe(false);
            expect(ws.GetDirtyRows()).toHaveLength(0);
        });

        it('materializes a row on first edit and reuses it afterward', async () => {
            const { ws, created } = buildSet([]);
            await ws.SetCellValue(VALUE_FIELD, UI_ROLE, 'ReadAccess', ALLOW);
            await ws.SetCellValue(VALUE_FIELD, UI_ROLE, 'UpdateAccess', ALLOW);

            expect(created).toHaveLength(1);
            expect(created[0].EntityFieldID).toBe(VALUE_FIELD);
            expect(created[0].RoleID).toBe(UI_ROLE);
        });

        it('excludes a materialized row whose verbs all returned to No Access', async () => {
            const { ws } = buildSet([]);
            await ws.SetCellValue(VALUE_FIELD, UI_ROLE, 'ReadAccess', ALLOW);
            await ws.SetCellValue(VALUE_FIELD, UI_ROLE, 'ReadAccess', NONE);

            expect(ws.GetDirtyRows()).toHaveLength(0);
            expect(ws.PendingChanges).toHaveLength(0);
        });
    });

    describe('the Read clamp', () => {
        it('granting Update auto-raises Read and logs both changes', async () => {
            const { ws } = buildSet([]);
            await ws.SetCellValue(VALUE_FIELD, UI_ROLE, 'UpdateAccess', ALLOW);

            expect(ws.GetCellValue(VALUE_FIELD, UI_ROLE, 'ReadAccess')).toBe(ALLOW);
            const verbs = ws.PendingChanges.map((c) => c.Verb).sort();
            expect(verbs).toEqual(['ReadAccess', 'UpdateAccess']);
        });

        it('lowering Read off Allow drops write-verb Allows to No Access', async () => {
            const stored = storedRow(VALUE_FIELD, UI_ROLE, ALLOW, ALLOW, ALLOW);
            const { ws } = buildSet([stored]);
            await ws.SetCellValue(VALUE_FIELD, UI_ROLE, 'ReadAccess', DENY);

            expect(stored.UpdateAccess).toBe(NONE);
            expect(stored.CreateAccess).toBe(NONE);
            expect(ws.PendingChanges).toHaveLength(3);
        });
    });

    describe('editability guards', () => {
        it('primary keys are not editable and SetCellValue throws', async () => {
            const { ws } = buildSet([]);
            const pk = buildEntity().Fields.find((f) => f.Name === 'ID')!;
            expect(ws.IsFieldEditable(pk)).toBe(false);
            await expect(ws.SetCellValue(ID_FIELD, UI_ROLE, 'ReadAccess', DENY)).rejects.toThrow(/cannot carry/);
        });

        it('fields on an unrestrictable entity are not editable', () => {
            const entity = buildEntity(true, 'MJ: Roles');
            const { ws } = buildSet([], entity);
            const field = entity.Fields.find((f) => f.Name === 'ContractValue')!;
            expect(ws.IsFieldEditable(field)).toBe(false);
        });

        it('write verbs on a read-only field are never editable and refuse an Allow', async () => {
            const entity = buildEntity();
            const { ws } = buildSet([], entity);
            const readOnly = entity.Fields.find((f) => f.Name === 'ClientName')!;
            expect(readOnly.ReadOnly).toBe(true);
            expect(ws.IsVerbEditable(readOnly, UI_ROLE, 'UpdateAccess')).toBe(false);
            expect(ws.IsVerbEditable(readOnly, UI_ROLE, 'ReadAccess')).toBe(true);
            await expect(ws.SetCellValue(AUDIT_FIELD, UI_ROLE, 'UpdateAccess', ALLOW)).rejects.toThrow(/read-only/);
        });

        it('write verbs are gated behind Read = Allow', () => {
            const entity = buildEntity();
            const { ws } = buildSet([storedRow(VALUE_FIELD, UI_ROLE, ALLOW)], entity);
            const field = entity.Fields.find((f) => f.Name === 'ContractValue')!;
            expect(ws.IsVerbEditable(field, UI_ROLE, 'UpdateAccess')).toBe(true);
            expect(ws.IsVerbEditable(field, RESTRICTED_ROLE, 'UpdateAccess')).toBe(false);
        });
    });

    describe('Discard', () => {
        it('reverts stored rows, removes materialized rows, and clears the log', async () => {
            const stored = storedRow(VALUE_FIELD, RESTRICTED_ROLE, ALLOW);
            const { ws } = buildSet([stored]);
            await ws.SetCellValue(VALUE_FIELD, RESTRICTED_ROLE, 'ReadAccess', DENY);
            await ws.SetCellValue(RATE_FIELD, UI_ROLE, 'ReadAccess', ALLOW);

            ws.Discard();

            expect(stored.ReadAccess).toBe(ALLOW);
            expect(ws.GetCellValue(RATE_FIELD, UI_ROLE, 'ReadAccess')).toBe(NONE);
            expect(ws.HasChanges).toBe(false);
            expect(ws.GetDirtyRows()).toHaveLength(0);
        });
    });

    describe('aggregation previews', () => {
        it('AggregateForUser previews a pending Deny (Deny beats the other role Allow)', async () => {
            const { ws } = buildSet([
                storedRow(VALUE_FIELD, UI_ROLE, ALLOW, ALLOW),
                storedRow(VALUE_FIELD, RESTRICTED_ROLE, NONE),
            ]);
            const user = buildUser([UI_ROLE, RESTRICTED_ROLE]);
            expect(ws.AggregateForUser(VALUE_FIELD, user).CanRead).toBe(true);

            await ws.SetCellValue(VALUE_FIELD, RESTRICTED_ROLE, 'ReadAccess', DENY);
            const after = ws.AggregateForUser(VALUE_FIELD, user);
            expect(after.CanRead).toBe(false);
            expect(after.CanUpdate).toBe(false); // the cross-role clamp
        });

        it('is fully open when FLS is off or the field is unrestrictable', () => {
            const off = buildEntity(false);
            const { ws } = buildSet([storedRow(VALUE_FIELD, UI_ROLE, DENY)], off);
            const user = buildUser([UI_ROLE]);
            expect(ws.AggregateForUser(VALUE_FIELD, user)).toEqual({ CanRead: true, CanUpdate: true, CanCreate: true });

            const { ws: on } = buildSet([]);
            expect(on.AggregateForUser(ID_FIELD, user)).toEqual({ CanRead: true, CanUpdate: true, CanCreate: true });
        });
    });

    describe('system-user guard warnings (advisory)', () => {
        it('warns when pending edits remove a verb the system user had', async () => {
            const stored = storedRow(VALUE_FIELD, UI_ROLE, ALLOW, ALLOW, ALLOW);
            const { ws } = buildSet([stored]);
            const systemUser = buildUser([UI_ROLE]);
            await ws.SetCellValue(VALUE_FIELD, UI_ROLE, 'ReadAccess', NONE);

            const warnings = ws.GetSystemUserWarnings(systemUser);
            expect(warnings).toHaveLength(1);
            expect(warnings[0].FieldName).toBe('ContractValue');
            expect(warnings[0].VerbsLost).toEqual(['Read', 'Update', 'Create']);
        });

        it('does not warn for edits that leave the system user whole, and skips when unresolved', async () => {
            const { ws } = buildSet([
                storedRow(VALUE_FIELD, UI_ROLE, ALLOW),
                storedRow(VALUE_FIELD, RESTRICTED_ROLE, NONE),
            ]);
            const systemUser = buildUser([UI_ROLE]);
            await ws.SetCellValue(VALUE_FIELD, RESTRICTED_ROLE, 'ReadAccess', DENY);

            // the system user does not hold the restricted role — Deny there costs it nothing
            expect(ws.GetSystemUserWarnings(systemUser)).toHaveLength(0);
            expect(ws.GetSystemUserWarnings(null)).toHaveLength(0);
        });
    });

    describe('verb typing', () => {
        it('the verb union matches the entity property names', () => {
            const verbs: FieldPermissionVerb[] = ['ReadAccess', 'UpdateAccess', 'CreateAccess'];
            expect(verbs).toHaveLength(3);
        });
    });
});
