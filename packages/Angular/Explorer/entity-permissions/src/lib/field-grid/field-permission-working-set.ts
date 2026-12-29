import {
    EntityFieldInfo,
    EntityFieldUserPermissionInfo,
    EntityInfo,
    FieldPermissionAccess,
    FieldPermissionRuleForRole,
    RoleInfo,
    UserInfo,
} from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';

/**
 * The three trinary verbs of a field-permission rule, as property names — the axis a matrix
 * cell edits.
 */
export type FieldPermissionVerb = 'ReadAccess' | 'UpdateAccess' | 'CreateAccess';

/**
 * The minimum shape of an editable field-permission row. Structurally satisfied by the generated
 * `MJEntityFieldPermissionEntity`, and by plain fakes in unit tests — the working set never needs
 * the rest of `BaseEntity`.
 */
export interface FieldPermissionRow {
    EntityFieldID: string;
    RoleID: string;
    ReadAccess: FieldPermissionAccess;
    UpdateAccess: FieldPermissionAccess;
    CreateAccess: FieldPermissionAccess;
    readonly Dirty: boolean;
    Revert(): void;
}

/**
 * Creates a fresh, unsaved permission row (for the grid: `GetEntityObject` + `NewRecord`).
 * The working set assigns `EntityFieldID` / `RoleID` after materialization.
 */
export type FieldPermissionRowFactory<TRow extends FieldPermissionRow> = () => Promise<TRow>;

/**
 * One user-visible edit in the working set — the unit the Save All impact preview lists.
 * `From` is the value when the user FIRST touched this (field, role, verb); an edit returned to
 * its original value is dropped from the pending list entirely.
 */
export class PendingFieldPermissionChange {
    constructor(
        public readonly EntityFieldID: string,
        public readonly FieldName: string,
        public readonly RoleID: string,
        public readonly RoleName: string,
        public readonly Verb: FieldPermissionVerb,
        public readonly From: FieldPermissionAccess,
        public To: FieldPermissionAccess
    ) {}
}

/**
 * An advisory warning that a pending edit is likely to be refused by the server's system-user
 * guard. Advisory only — the browser cannot resolve the system account authoritatively, and the
 * server re-checks every rule at save time regardless.
 */
export class FieldPermissionGuardWarning {
    constructor(
        public readonly EntityFieldID: string,
        public readonly FieldName: string,
        public readonly RoleID: string,
        public readonly RoleName: string,
        /** The verbs the system user would lose on this field if the pending edits were applied. */
        public readonly VerbsLost: ReadonlyArray<'Read' | 'Update' | 'Create'>
    ) {}
}

/**
 * The read-only slice of a working set that preview consumers (the simulate-access rail) need.
 * Deliberately free of the row type parameter so a `FieldPermissionWorkingSet<AnyRow>` can be
 * handed to a consumer without fighting generic variance.
 */
export interface FieldPermissionRuleSource {
    readonly HasChanges: boolean;
    GetEffectiveRulesForField(entityFieldID: string): FieldPermissionRuleForRole[];
}

/**
 * The pure editing model behind `mj-field-permissions-grid`: the (field × role × verb) working
 * set for ONE entity, held locally until a single batched save.
 *
 * Design constraints it encodes (see guides/FIELD_LEVEL_SECURITY_GUIDE.md):
 * - Cells are trinary (`Allow` / `Deny` / `No Access`); a (field, role) pair with no stored row
 *   is an implicit all-`No Access` cell, and a row is only materialized when first edited — so a
 *   wide matrix does not eagerly allocate hundreds of entity objects.
 * - Read gates Update/Create per row (mirrors the DB CHECK): raising Update/Create to `Allow`
 *   auto-raises Read; lowering Read off `Allow` drops any `Allow` on Update/Create to
 *   `No Access`. Both cascades are recorded as pending changes so the preview stays honest.
 * - Unrestrictable targets (PKs, `__mj_` columns, the security/identity entities) and the write
 *   verbs of read-only fields are not editable at all — the save-time rejection is unreachable
 *   from a UI driving this model.
 * - Saves are deferred: the working set exposes the dirty rows for a TransactionGroup and never
 *   persists anything itself. `Submit()`'s result is the caller's only success signal.
 */
export class FieldPermissionWorkingSet<TRow extends FieldPermissionRow> {
    private readonly rowsByCell = new Map<string, TRow>();
    private readonly baselineByCell = new Map<string, Readonly<Record<FieldPermissionVerb, FieldPermissionAccess>>>();
    private readonly materializedCells = new Set<string>();
    private readonly changes = new Map<string, PendingFieldPermissionChange>();
    private readonly fieldsByID = new Map<string, EntityFieldInfo>();
    private readonly roleNamesByID = new Map<string, string>();

    constructor(
        private readonly entity: EntityInfo,
        private readonly roles: readonly RoleInfo[],
        storedRows: readonly TRow[],
        private readonly rowFactory: FieldPermissionRowFactory<TRow>
    ) {
        for (const f of entity.Fields) {
            this.fieldsByID.set(NormalizeUUID(f.ID), f);
        }
        for (const r of roles) {
            this.roleNamesByID.set(NormalizeUUID(r.ID), r.Name);
        }
        for (const row of storedRows) {
            const key = this.cellKey(row.EntityFieldID, row.RoleID);
            this.rowsByCell.set(key, row);
            this.baselineByCell.set(key, {
                ReadAccess: row.ReadAccess,
                UpdateAccess: row.UpdateAccess,
                CreateAccess: row.CreateAccess,
            });
        }
    }

    public get Entity(): EntityInfo {
        return this.entity;
    }

    public get Roles(): readonly RoleInfo[] {
        return this.roles;
    }

    /** The current value of one cell verb — `No Access` when no row exists for the pair. */
    public GetCellValue(entityFieldID: string, roleID: string, verb: FieldPermissionVerb): FieldPermissionAccess {
        const row = this.rowsByCell.get(this.cellKey(entityFieldID, roleID));
        return row ? row[verb] : FieldPermissionAccess.NoAccess;
    }

    /** True when field security rules on this field may be edited at all. */
    public IsFieldEditable(field: EntityFieldInfo): boolean {
        return !field.IsUnrestrictableField && !field.IsOnUnrestrictableEntity;
    }

    /**
     * True when this specific verb cell is interactive. Update/Create on a read-only field are
     * permanently `No Access` (mirrors reconciliation), and are gated behind the role's Read
     * being `Allow` (the per-row CHECK) — the grid renders those as linked-disabled, not neutral.
     */
    public IsVerbEditable(field: EntityFieldInfo, roleID: string, verb: FieldPermissionVerb): boolean {
        if (!this.IsFieldEditable(field)) {
            return false;
        }
        if (verb === 'ReadAccess') {
            return true;
        }
        if (field.ReadOnly) {
            return false;
        }
        return this.GetCellValue(field.ID, roleID, 'ReadAccess') === FieldPermissionAccess.Allow;
    }

    /**
     * Applies one edit, materializing the row if the pair had none, and cascading the Read
     * clamp in both directions. Throws when the cell is not editable — callers should have
     * rendered it disabled.
     */
    public async SetCellValue(
        entityFieldID: string,
        roleID: string,
        verb: FieldPermissionVerb,
        value: FieldPermissionAccess
    ): Promise<void> {
        const field = this.requireField(entityFieldID);
        this.assertEditable(field, roleID, verb, value);
        const row = await this.materializeRow(entityFieldID, roleID);
        this.applyVerb(row, field, verb, value);

        if (verb !== 'ReadAccess' && value === FieldPermissionAccess.Allow && row.ReadAccess !== FieldPermissionAccess.Allow) {
            this.applyVerb(row, field, 'ReadAccess', FieldPermissionAccess.Allow);
        }
        if (verb === 'ReadAccess' && value !== FieldPermissionAccess.Allow) {
            for (const writeVerb of ['UpdateAccess', 'CreateAccess'] as const) {
                if (row[writeVerb] === FieldPermissionAccess.Allow) {
                    this.applyVerb(row, field, writeVerb, FieldPermissionAccess.NoAccess);
                }
            }
        }
    }

    /** The user-visible edits, cascades included, in first-touched order. */
    public get PendingChanges(): readonly PendingFieldPermissionChange[] {
        return [...this.changes.values()];
    }

    public get HasChanges(): boolean {
        return this.changes.size > 0;
    }

    /**
     * The rows a save must ship. A materialized row whose verbs all returned to `No Access` is
     * excluded — persisting it would write a rule that grants and blocks nothing.
     */
    public GetDirtyRows(): TRow[] {
        const dirty: TRow[] = [];
        for (const [key, row] of this.rowsByCell) {
            if (!row.Dirty) {
                continue;
            }
            if (this.materializedCells.has(key) && this.isAllNoAccess(row)) {
                continue;
            }
            dirty.push(row);
        }
        return dirty;
    }

    /** Reverts every edit: stored rows via `Revert()`, materialized rows by removal. */
    public Discard(): void {
        for (const key of this.materializedCells) {
            this.rowsByCell.delete(key);
        }
        this.materializedCells.clear();
        for (const row of this.rowsByCell.values()) {
            if (row.Dirty) {
                row.Revert();
            }
        }
        this.changes.clear();
    }

    /**
     * The CURRENT logical rule set for one field (stored + materialized, with pending values) —
     * the input `EntityFieldInfo.AggregateFieldRulesForUser` needs to preview effective access
     * including unsaved edits.
     */
    public GetEffectiveRulesForField(entityFieldID: string): FieldPermissionRuleForRole[] {
        return this.collectRulesForField(entityFieldID, (row) => ({
            RoleID: row.RoleID,
            ReadAccess: row.ReadAccess,
            UpdateAccess: row.UpdateAccess,
            CreateAccess: row.CreateAccess,
        }));
    }

    /**
     * Effective access for a user on one field, honoring the same guards as
     * `EntityFieldInfo.GetUserFieldPermissions` but over the working set's pending state.
     */
    public AggregateForUser(entityFieldID: string, user: UserInfo): EntityFieldUserPermissionInfo {
        const field = this.requireField(entityFieldID);
        if (!this.entity.EnableFieldLevelSecurity || !this.IsFieldEditable(field)) {
            return { CanRead: true, CanUpdate: true, CanCreate: true };
        }
        return EntityFieldInfo.AggregateFieldRulesForUser(this.GetEffectiveRulesForField(entityFieldID), user);
    }

    /**
     * Advisory pre-check of the server's system-user guard: for every field carrying pending
     * edits, compares the system user's aggregate access before and after. Returns one warning
     * per field that loses a verb. Pass `null` when the system user could not be resolved —
     * the check is skipped and the server remains the authority.
     */
    public GetSystemUserWarnings(systemUser: UserInfo | null): FieldPermissionGuardWarning[] {
        if (!systemUser || !this.entity.EnableFieldLevelSecurity) {
            return [];
        }
        const warnings: FieldPermissionGuardWarning[] = [];
        for (const fieldID of this.fieldIDsWithChanges()) {
            const warning = this.systemUserWarningForField(fieldID, systemUser);
            if (warning) {
                warnings.push(warning);
            }
        }
        return warnings;
    }

    // ------------------------------------------------------------------ internals

    private cellKey(entityFieldID: string, roleID: string): string {
        return `${NormalizeUUID(entityFieldID)}|${NormalizeUUID(roleID)}`;
    }

    private requireField(entityFieldID: string): EntityFieldInfo {
        const field = this.fieldsByID.get(NormalizeUUID(entityFieldID));
        if (!field) {
            throw new Error(`Field ${entityFieldID} is not a field of entity '${this.entity.Name}'`);
        }
        return field;
    }

    private roleName(roleID: string): string {
        return this.roleNamesByID.get(NormalizeUUID(roleID)) ?? '';
    }

    private assertEditable(
        field: EntityFieldInfo,
        roleID: string,
        verb: FieldPermissionVerb,
        value: FieldPermissionAccess
    ): void {
        if (!this.IsFieldEditable(field)) {
            throw new Error(`Field '${field.Name}' cannot carry field-level security rules`);
        }
        // Lowering a write verb is always legal (it is how the Read cascade cleans up); only
        // GRANTING one demands the cell be interactive.
        if (verb !== 'ReadAccess' && value === FieldPermissionAccess.Allow && field.ReadOnly) {
            throw new Error(`Field '${field.Name}' is read-only; Update and Create rules must stay 'No Access'`);
        }
        void roleID;
    }

    private async materializeRow(entityFieldID: string, roleID: string): Promise<TRow> {
        const key = this.cellKey(entityFieldID, roleID);
        const existing = this.rowsByCell.get(key);
        if (existing) {
            return existing;
        }
        const row = await this.rowFactory();
        row.EntityFieldID = entityFieldID;
        row.RoleID = roleID;
        this.rowsByCell.set(key, row);
        this.materializedCells.add(key);
        this.baselineByCell.set(key, {
            ReadAccess: FieldPermissionAccess.NoAccess,
            UpdateAccess: FieldPermissionAccess.NoAccess,
            CreateAccess: FieldPermissionAccess.NoAccess,
        });
        return row;
    }

    /** Sets one verb and maintains the pending-change log (dropping entries that returned home). */
    private applyVerb(row: TRow, field: EntityFieldInfo, verb: FieldPermissionVerb, value: FieldPermissionAccess): void {
        if (row[verb] === value) {
            return;
        }
        const changeKey = `${this.cellKey(row.EntityFieldID, row.RoleID)}|${verb}`;
        const existing = this.changes.get(changeKey);
        if (existing) {
            if (existing.From === value) {
                this.changes.delete(changeKey);
            } else {
                existing.To = value;
            }
        } else {
            this.changes.set(
                changeKey,
                new PendingFieldPermissionChange(row.EntityFieldID, field.Name, row.RoleID, this.roleName(row.RoleID), verb, row[verb], value)
            );
        }
        row[verb] = value;
    }

    private isAllNoAccess(row: TRow): boolean {
        return (
            row.ReadAccess === FieldPermissionAccess.NoAccess &&
            row.UpdateAccess === FieldPermissionAccess.NoAccess &&
            row.CreateAccess === FieldPermissionAccess.NoAccess
        );
    }

    private collectRulesForField(
        entityFieldID: string,
        project: (row: TRow) => FieldPermissionRuleForRole
    ): FieldPermissionRuleForRole[] {
        const target = NormalizeUUID(entityFieldID);
        const rules: FieldPermissionRuleForRole[] = [];
        for (const row of this.rowsByCell.values()) {
            if (NormalizeUUID(row.EntityFieldID) === target) {
                rules.push(project(row));
            }
        }
        return rules;
    }

    /** The stored (pre-edit) rule set for one field, reconstructed from the baselines. */
    private baselineRulesForField(entityFieldID: string): FieldPermissionRuleForRole[] {
        const target = NormalizeUUID(entityFieldID);
        const rules: FieldPermissionRuleForRole[] = [];
        for (const [key, baseline] of this.baselineByCell) {
            if (this.materializedCells.has(key)) {
                continue; // did not exist before this session
            }
            const row = this.rowsByCell.get(key);
            if (row && NormalizeUUID(row.EntityFieldID) === target) {
                rules.push({ RoleID: row.RoleID, ...baseline });
            }
        }
        return rules;
    }

    private fieldIDsWithChanges(): Set<string> {
        const ids = new Set<string>();
        for (const change of this.changes.values()) {
            ids.add(NormalizeUUID(change.EntityFieldID));
        }
        return ids;
    }

    private systemUserWarningForField(entityFieldID: string, systemUser: UserInfo): FieldPermissionGuardWarning | null {
        const field = this.requireField(entityFieldID);
        if (!this.IsFieldEditable(field)) {
            return null;
        }
        const before = EntityFieldInfo.AggregateFieldRulesForUser(this.baselineRulesForField(entityFieldID), systemUser);
        const after = EntityFieldInfo.AggregateFieldRulesForUser(this.GetEffectiveRulesForField(entityFieldID), systemUser);
        const lost: Array<'Read' | 'Update' | 'Create'> = [];
        if (before.CanRead && !after.CanRead) lost.push('Read');
        if (before.CanUpdate && !after.CanUpdate) lost.push('Update');
        if (before.CanCreate && !after.CanCreate) lost.push('Create');
        if (lost.length === 0) {
            return null;
        }
        const change = [...this.changes.values()].find((c) => NormalizeUUID(c.EntityFieldID) === NormalizeUUID(entityFieldID));
        return new FieldPermissionGuardWarning(
            entityFieldID,
            field.Name,
            change?.RoleID ?? '',
            change ? this.roleName(change.RoleID) : '',
            lost
        );
    }
}
