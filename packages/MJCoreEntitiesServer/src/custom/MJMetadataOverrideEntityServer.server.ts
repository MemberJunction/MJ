import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    type EntityDeleteOptions,
    type EntityFieldInfo,
    type EntityInfo,
    EntityPermissionType,
    type EntitySaveOptions,
    type EntityTransactionScope,
    type IEntityDataProvider,
    type IMetadataProvider,
    KeyValuePair,
    RunView,
    type TransactionGroupBase,
    type UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import {
    DeserializeOverrideFieldValue,
    IsCanonicalMetadataOverrideStatus,
    MANAGE_METADATA_OVERRIDES_AUTHORIZATION,
    MJMetadataOverrideEntity,
    UserCanManageMetadataOverrides,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    NormalizeUUID,
    RegisterClass,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    ValidateEntityForMetadataOverride,
    ValidateFieldForMetadataOverride,
} from './MetadataOverrideSecurityPolicy';
import { IsMetadataOverrideApplyInProgress } from './MetadataOverrideApplyScope';

interface ParentChainRow {
    readonly ID: string;
    readonly ParentID: string | null;
    readonly ApplicationID: string | null;
    readonly EntityID: string | null;
    readonly RecordID: string;
    readonly FieldName: string;
    readonly OverrideValue: string | null;
    readonly Status: MJMetadataOverrideEntity['Status'];
    readonly __mj_UpdatedAt?: Date | string | null;
    readonly __mj_CreatedAt?: Date | string | null;
}

interface ResolvedTargetContext {
    readonly EntityInfo: EntityInfo;
    readonly Field: EntityFieldInfo;
    readonly TargetKey: CompositeKey;
}

const VALIDATED_TARGET_STATUSES: ReadonlySet<string> = new Set<string>([
    'Active',
    'CoreChanged',
    'Conflict',
]);

const APPLIER_HOUSEKEEPING_FIELDS: ReadonlySet<string> = new Set<string>([
    'status',
    'storedcorevalue',
    'validationerrormessage',
    'lastappliedat',
    'lastcorechangedetectedat',
    'lastcorechangenotifiedat',
]);

/**
 * Server-side `MJ: Metadata Overrides` entity enforcing:
 * 1. Fail-closed authorization (`Manage Metadata Overrides`, or `Owner`-type user) across all 3
 *    write entrypoints (`Validate`/`ValidateAsync`, `Save` including `ReplayOnly`, and `Delete`).
 * 2. Two-layer fail-closed entity security (hardcoded `METADATA_OVERRIDE_DENYLISTED_ENTITIES`
 *    backstop + `Entity.AllowMetadataOverrides = 1`) and Layer 3 field exclusions.
 * 3. Canonical `Status`, `RecordID` (primary-key-ordered, normalized-UUID `CompositeKey.ToRecordID()`),
 *    and typed `OverrideValue` codec validation.
 * 4. Layered `ParentID` / `ApplicationID` hierarchy integrity on both parents and descendants
 *    (same target, cycle prevention, strict downward layer ordering, no retargeting or layer
 *    inversion while children exist).
 * 5. Full target-entity `Validate()` + `ValidateAsync()` verification on save.
 * 6. Atomic child re-parenting (`child.ParentID = deleted.ParentID`) on `Delete()` attributed to
 *    the acting user.
 * 7. Fail-closed rejection of `TransactionVariable` (`'Use'`) substitution across both `Validate()`
 *    and post-enlistment `SetEntityValuesFromVariables()` (`EnforceSyncValidateOnTransactionVariable`),
 *    while still permitting `'Define'` variables and standard `TransactionGroup` saves.
 */
@RegisterClass(BaseEntity, 'MJ: Metadata Overrides')
export class MJMetadataOverrideEntityServer extends MJMetadataOverrideEntity {
    /** Tracks child override instances currently being re-parented inside an atomic parent `Delete()`. */
    private static readonly _reparentingChildren = new WeakSet<MJMetadataOverrideEntity>();

    /**
     * Weakly tracks non-completed `TransactionGroupBase` instances this override was enlisted into
     * via `Save()`, so detaching or swapping `this.TransactionGroup` between `Save()` and `Submit()`
     * (including retries of `'Failed'` groups via `Submit(true)`) cannot hide a `'Use'` variable
     * during `SetEntityValuesFromVariables()`, without retaining abandoned groups in memory.
     */
    private readonly enlistedTransactionGroups = new Set<WeakRef<TransactionGroupBase>>();

    /** Enable async validation so parent-chain and full target-entity checks run on every Save. */
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    /** Validate() holds security rules, so re-run it after transaction variables are applied. */
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        this.applySynchronousGuards(result);
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const authRefusal = this.authorizationRefusal();
        if (authRefusal) {
            this.addError(result, 'ID', authRefusal, this.ID);
            return result;
        }
        if (this.isParentDeleteReparentingOnlyUpdate()) {
            return result;
        }
        if (!this.EntityID) {
            this.validateOrphanedEntitylessRow(result);
            if (this.ID && this.GetFieldByName('EntityID')?.Dirty === true) {
                await this.validateDirectChildrenOnUpdate(null, result);
            }
            return result;
        }
        const resolved = this.resolveValidatedTarget();
        if (!resolved) {
            return result;
        }
        await this.validateParentChain(resolved, result);
        if (this.ID) {
            await this.validateDirectChildrenOnUpdate(resolved, result);
        }
        if (result.Success && VALIDATED_TARGET_STATUSES.has(this.Status) && !this.isApplierHousekeepingOnlyUpdate()) {
            await this.validateAgainstTargetRecord(resolved, result);
        }
        return result;
    }

    private isApplierHousekeepingOnlyUpdate(): boolean {
        if (!this.IsSaved || !IsMetadataOverrideApplyInProgress()) {
            return false;
        }
        const dirtyFields = this.Fields.filter((f) => f.Dirty);
        if (dirtyFields.length === 0) {
            return true;
        }
        return dirtyFields.every((f) => APPLIER_HOUSEKEEPING_FIELDS.has(f.Name.toLowerCase()));
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const authRefusal = this.authorizationRefusal();
        if (authRefusal) {
            this.recordRefusal(this.IsSaved ? 'update' : 'create', authRefusal);
            return false;
        }

        if (options?.ReplayOnly) {
            const syncValidation = new ValidationResult();
            syncValidation.Success = true;
            this.applySynchronousGuards(syncValidation);
            if (!syncValidation.Success) {
                const detail = syncValidation.Errors.map((e) => e.Message).join('; ');
                this.recordRefusal(this.IsSaved ? 'update' : 'create', detail || 'MetadataOverride ReplayOnly validation failed.');
                return false;
            }
            const asyncValidation = await this.ValidateAsync();
            if (!asyncValidation.Success) {
                const detail = asyncValidation.Errors.map((e) => e.Message).join('; ');
                this.recordRefusal(this.IsSaved ? 'update' : 'create', detail || 'MetadataOverride ReplayOnly validation failed.');
                return false;
            }
        }

        const preSaveGroup = this.TransactionGroup;
        this.normalizeCanonicalFields();
        const saved = await super.Save(options);
        if (saved) {
            this.trackEnlistedTransactionGroup(preSaveGroup);
            this.trackEnlistedTransactionGroup(this.TransactionGroup);
        }
        return saved;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const authRefusal = this.authorizationRefusal();
        if (authRefusal) {
            this.recordRefusal('delete', authRefusal);
            return false;
        }

        if (options?.ReplayOnly) {
            this.recordRefusal('delete', 'ReplayOnly delete is not supported on MJ: Metadata Overrides.');
            return false;
        }

        if (!this.hasDeletePermission()) {
            this.recordRefusal('delete', 'User does not have Delete permission on MJ: Metadata Overrides.');
            return false;
        }

        const storedParentId = this.getStoredParentID();
        return this.executeDeleteWithChildReparenting(storedParentId, options);
    }

    private applySynchronousGuards(result: ValidationResult): void {
        const authRefusal = this.authorizationRefusal();
        if (authRefusal) {
            this.addError(result, 'ID', authRefusal, this.ID);
        }

        this.rejectTransactionVariableUses(result);

        if (!IsCanonicalMetadataOverrideStatus(this.Status)) {
            this.addError(
                result,
                'Status',
                `Status must be one of Active, CoreChanged, Orphaned, Disabled, Invalid, or Conflict; '${this.Status ?? ''}' is not valid.`,
                this.Status,
            );
        }

        if (this.isParentDeleteReparentingOnlyUpdate()) {
            return;
        }

        if (!this.EntityID) {
            this.validateOrphanedEntitylessRow(result);
            return;
        }

        // Allow retiring/disabling an already-saved override when its target entity or field was
        // subsequently removed from the allowlist, provided target/value fields are untouched.
        if (this.isSafeDeactivationOrOrphanTransition()) {
            return;
        }

        const entityInfo = this.findEntityById(this.EntityID);
        const entityError = ValidateEntityForMetadataOverride(entityInfo);
        if (entityError || !entityInfo) {
            this.addError(result, 'EntityID', entityError ?? 'Target entity could not be resolved.', this.EntityID);
            return;
        }

        const fieldCheck = ValidateFieldForMetadataOverride(entityInfo, this.FieldName);
        if (fieldCheck.Error || !fieldCheck.Field) {
            this.addError(result, 'FieldName', fieldCheck.Error ?? 'Invalid FieldName.', this.FieldName);
            return;
        }

        this.validateRecordIdSyntax(entityInfo, result);
        this.validateOverrideValueCodec(fieldCheck.Field, result);
    }

    private rejectTransactionVariableUses(result: ValidationResult): void {
        for (const group of this.collectActiveTransactionGroups()) {
            const variables = group.Variables;
            if (!variables || variables.length === 0) {
                continue;
            }
            for (const variable of variables) {
                if (variable.EntityObject === this && variable.Type === 'Use') {
                    const fieldName = variable.FieldName?.trim() || 'ID';
                    this.addError(
                        result,
                        fieldName,
                        `TransactionVariable ('Use') substitution on '${fieldName}' is not permitted on MJ: Metadata Overrides because post-enlistment mutation bypasses async parent-chain, descendant, and target-record validation as well as canonical field normalization. Assign values before Save() instead ('Define' variables remain allowed).`,
                        this.GetFieldByName(fieldName)?.Value ?? null,
                    );
                }
            }
        }
    }

    private trackEnlistedTransactionGroup(group: TransactionGroupBase | null | undefined): void {
        if (!group || group.Status === 'Complete') {
            return;
        }
        for (const ref of this.enlistedTransactionGroups) {
            const existing = ref.deref();
            if (!existing || existing.Status === 'Complete') {
                this.enlistedTransactionGroups.delete(ref);
            } else if (existing === group) {
                return;
            }
        }
        this.enlistedTransactionGroups.add(new WeakRef(group));
    }

    private collectActiveTransactionGroups(): TransactionGroupBase[] {
        const active = new Set<TransactionGroupBase>();
        if (this.TransactionGroup) {
            active.add(this.TransactionGroup);
        }
        for (const ref of this.enlistedTransactionGroups) {
            const group = ref.deref();
            if (!group || group.Status === 'Complete') {
                this.enlistedTransactionGroups.delete(ref);
            } else {
                active.add(group);
            }
        }
        return Array.from(active);
    }

    private validateOrphanedEntitylessRow(result: ValidationResult): void {
        if (this.Status !== 'Orphaned' && this.Status !== 'Disabled') {
            this.addError(
                result,
                'EntityID',
                `EntityID is required when Status is '${this.Status}'. Only Orphaned or Disabled overrides may have a NULL EntityID.`,
                this.EntityID,
            );
        }
        if (this.ParentID) {
            this.addError(result, 'ParentID', 'An orphaned override with NULL EntityID cannot specify a ParentID.', this.ParentID);
        }
    }

    private isSafeDeactivationOrOrphanTransition(): boolean {
        if (!this.IsSaved) {
            return false;
        }
        if (this.Status !== 'Orphaned' && this.Status !== 'Disabled') {
            return false;
        }
        const protectedFields = ['EntityID', 'RecordID', 'FieldName', 'OverrideValue', 'ParentID', 'ApplicationID'];
        return !protectedFields.some((name) => this.GetFieldByName(name)?.Dirty === true);
    }

    private isParentDeleteReparentingOnlyUpdate(): boolean {
        if (!this.IsSaved || !MJMetadataOverrideEntityServer._reparentingChildren.has(this)) {
            return false;
        }
        const dirtyFields = this.Fields.filter((f) => f.Dirty);
        return dirtyFields.every((f) => f.Name.toLowerCase() === 'parentid');
    }

    private hasDeletePermission(): boolean {
        try {
            return this.CheckPermissions(EntityPermissionType.Delete, false);
        } catch {
            return false;
        }
    }

    private validateRecordIdSyntax(entityInfo: EntityInfo, result: ValidationResult): void {
        try {
            CompositeKey.FromRecordID(entityInfo, this.RecordID);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.addError(result, 'RecordID', message, this.RecordID);
        }
    }

    private validateOverrideValueCodec(field: EntityFieldInfo, result: ValidationResult): void {
        if (this.Status === 'Disabled' || this.Status === 'Orphaned' || this.Status === 'Invalid') {
            return;
        }
        const decoded = DeserializeOverrideFieldValue(this.OverrideValue, field);
        if (!decoded.Success) {
            this.addError(result, 'OverrideValue', decoded.ErrorMessage ?? 'Invalid OverrideValue.', this.OverrideValue);
        }
    }

    private resolveValidatedTarget(): ResolvedTargetContext | null {
        if (!this.EntityID) {
            return null;
        }
        const entityInfo = this.findEntityById(this.EntityID);
        if (!entityInfo || ValidateEntityForMetadataOverride(entityInfo) !== null) {
            return null;
        }
        const fieldCheck = ValidateFieldForMetadataOverride(entityInfo, this.FieldName);
        if (!fieldCheck.Field) {
            return null;
        }
        try {
            const rawKey = CompositeKey.FromRecordID(entityInfo, this.RecordID);
            const canonicalKey = canonicalizeCompositeKey(entityInfo, rawKey);
            return { EntityInfo: entityInfo, Field: fieldCheck.Field, TargetKey: canonicalKey };
        } catch {
            return null;
        }
    }

    private async validateParentChain(
        target: ResolvedTargetContext,
        result: ValidationResult,
    ): Promise<void> {
        if (!this.ParentID) {
            return;
        }
        if (this.ID && UUIDsEqual(this.ParentID, this.ID)) {
            this.addError(result, 'ParentID', 'A Metadata Override cannot set itself as its own ParentID.', this.ParentID);
            return;
        }

        const visited = new UUIDSet();
        if (this.ID) {
            visited.Add(this.ID);
        }

        const canonicalTargetRecordId = target.TargetKey.ToRecordID();
        let cursorId: string | null = this.ParentID;

        while (cursorId) {
            if (visited.Has(cursorId)) {
                this.addError(result, 'ParentID', 'Cycle detected in MetadataOverride ParentID hierarchy.', this.ParentID);
                return;
            }
            visited.Add(cursorId);

            const ancestor = await this.loadOverrideRowById(cursorId);
            if (!ancestor) {
                this.addError(result, 'ParentID', `Parent Metadata Override '${cursorId}' was not found.`, this.ParentID);
                return;
            }

            const mismatch = this.describeParentTargetMismatch(ancestor, target, canonicalTargetRecordId);
            if (mismatch) {
                this.addError(result, 'ParentID', mismatch, this.ParentID);
                return;
            }

            if (this.ApplicationID && !ancestor.ApplicationID) {
                this.addError(
                    result,
                    'ParentID',
                    'An application-level Metadata Override (ApplicationID set) cannot inherit from an install-level override (ApplicationID NULL).',
                    this.ParentID,
                );
                return;
            }

            cursorId = ancestor.ParentID;
        }
    }

    /**
     * Prevents mutating an existing parent override in ways that would corrupt descendant rows:
     * - Changing target (`EntityID`, `RecordID`, or `FieldName`) while direct children exist.
     * - Converting an app-layer parent (`ApplicationID != null`) to an install-layer override
     *   (`ApplicationID == null`) while any app-layer child inherits from it.
     */
    private async validateDirectChildrenOnUpdate(
        target: ResolvedTargetContext | null,
        result: ValidationResult,
    ): Promise<void> {
        const rv = new RunView(this.RunViewProviderToUse);
        const childrenResult = await rv.RunView<ParentChainRow>(
            {
                EntityName: 'MJ: Metadata Overrides',
                ExtraFilter: `ParentID = '${EscapeSQLString(this.ID)}'`,
                Fields: ['ID', 'ParentID', 'ApplicationID', 'EntityID', 'RecordID', 'FieldName', 'OverrideValue', 'Status'],
                ResultType: 'simple',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            this.requireActiveUser(),
        );
        if (!childrenResult.Success) {
            this.addError(
                result,
                'ID',
                `Could not verify descendant Metadata Overrides before update: ${childrenResult.ErrorMessage}`,
                this.ID,
            );
            return;
        }
        const children = childrenResult.Results;
        if (children.length === 0) {
            return;
        }

        if (!target) {
            this.addError(
                result,
                'EntityID',
                `Cannot clear EntityID on Metadata Override '${this.ID}' while child override '${children[0].ID}' inherits from it.`,
                this.EntityID,
            );
            return;
        }

        const canonicalRecordId = target.TargetKey.ToRecordID();
        for (const child of children) {
            const targetMismatch = this.describeParentTargetMismatch(child, target, canonicalRecordId);
            if (targetMismatch) {
                this.addError(
                    result,
                    'EntityID',
                    `Cannot change EntityID, RecordID, or FieldName on Metadata Override '${this.ID}' while child override '${child.ID}' inherits from it.`,
                    this.EntityID,
                );
                break;
            }
        }

        if (!this.ApplicationID) {
            const appChild = children.find((c) => Boolean(c.ApplicationID));
            if (appChild) {
                this.addError(
                    result,
                    'ApplicationID',
                    `Cannot clear ApplicationID on Metadata Override '${this.ID}' while application-level child override '${appChild.ID}' inherits from it.`,
                    this.ApplicationID,
                );
            }
        }
    }

    private describeParentTargetMismatch(
        ancestor: ParentChainRow,
        target: ResolvedTargetContext,
        canonicalRecordId: string,
    ): string | null {
        if (!ancestor.EntityID || !UUIDsEqual(ancestor.EntityID, target.EntityInfo.ID)) {
            return `Parent Metadata Override '${ancestor.ID}' targets a different entity than '${target.EntityInfo.Name}'.`;
        }
        if (ancestor.FieldName.trim().toLowerCase() !== target.Field.Name.toLowerCase()) {
            return `Parent Metadata Override '${ancestor.ID}' targets field '${ancestor.FieldName}', not '${target.Field.Name}'.`;
        }
        if (!areRecordIdsEquivalent(target.EntityInfo, ancestor.RecordID, canonicalRecordId)) {
            return `Parent Metadata Override '${ancestor.ID}' targets a different record than '${canonicalRecordId}'.`;
        }
        return null;
    }

    private async validateAgainstTargetRecord(
        target: ResolvedTargetContext,
        result: ValidationResult,
    ): Promise<void> {
        const md = this.metadataProvider;
        if (!md) {
            this.addError(result, 'EntityID', 'Metadata provider is unavailable for target record validation.', this.EntityID);
            return;
        }

        // Scope target loading strictly to the acting caller so FLS on sibling fields is respected.
        const activeUser = this.requireActiveUser();
        const targetEntity = await md.GetEntityObject<BaseEntity>(target.EntityInfo.Name, activeUser);
        const loaded = await targetEntity.InnerLoad(target.TargetKey);
        if (!loaded) {
            this.addError(
                result,
                'RecordID',
                `Target record '${target.TargetKey.ToRecordID()}' was not found in '${target.EntityInfo.Name}'.`,
                this.RecordID,
            );
            return;
        }

        const effectiveByField = await this.computeEffectiveFieldOverridesForTarget(target);
        for (const [canonicalFieldName, overrideValue] of effectiveByField.entries()) {
            const fieldCheck = ValidateFieldForMetadataOverride(target.EntityInfo, canonicalFieldName);
            if (!fieldCheck.Field) {
                continue;
            }
            const decoded = DeserializeOverrideFieldValue(overrideValue, fieldCheck.Field);
            if (!decoded.Success) {
                this.addError(result, 'OverrideValue', decoded.ErrorMessage ?? `Invalid value for '${canonicalFieldName}'.`, overrideValue);
                return;
            }
            targetEntity.Set(fieldCheck.Field.Name, decoded.Value);
        }

        // Run BOTH synchronous Validate() and asynchronous ValidateAsync() because BaseEntity.ValidateAsync()
        // does not invoke Validate().
        const syncValidation = targetEntity.Validate();
        if (!syncValidation.Success) {
            for (const err of syncValidation.Errors) {
                this.addError(
                    result,
                    'OverrideValue',
                    `Target validation failed on '${target.EntityInfo.Name}.${err.Source || target.Field.Name}': ${err.Message}`,
                    this.OverrideValue,
                );
            }
        }

        const asyncValidation = await targetEntity.ValidateAsync();
        if (!asyncValidation.Success) {
            for (const err of asyncValidation.Errors) {
                this.addError(
                    result,
                    'OverrideValue',
                    `Target validation failed on '${target.EntityInfo.Name}.${err.Source || target.Field.Name}': ${err.Message}`,
                    this.OverrideValue,
                );
            }
        }
    }

    private async computeEffectiveFieldOverridesForTarget(
        target: ResolvedTargetContext,
    ): Promise<Map<string, string | null>> {
        const siblings = await this.loadActiveRecordOverrides(target.EntityInfo.ID, target.TargetKey.ToRecordID(), target.EntityInfo);
        const candidate: ParentChainRow = {
            ID: this.ID || '00000000-0000-0000-0000-000000000000',
            ParentID: this.ParentID,
            ApplicationID: this.ApplicationID,
            EntityID: target.EntityInfo.ID,
            RecordID: target.TargetKey.ToRecordID(),
            FieldName: target.Field.Name,
            OverrideValue: this.OverrideValue,
            Status: this.Status,
            __mj_UpdatedAt: new Date(),
            __mj_CreatedAt: this.__mj_CreatedAt ?? new Date(),
        };

        const merged = siblings.filter((row) => !(this.ID && UUIDsEqual(row.ID, this.ID)));
        merged.push(candidate);

        const canonicalFieldNameByLower = new Map<string, string>();
        for (const f of target.EntityInfo.Fields) {
            canonicalFieldNameByLower.set(f.Name.toLowerCase(), f.Name);
        }

        const byField = new Map<string, ParentChainRow[]>();
        for (const row of merged) {
            const lower = row.FieldName.trim().toLowerCase();
            const canonicalName = canonicalFieldNameByLower.get(lower) ?? row.FieldName.trim();
            const list = byField.get(canonicalName) ?? [];
            list.push(row);
            byField.set(canonicalName, list);
        }

        const effective = new Map<string, string | null>();
        for (const [canonicalName, rows] of byField.entries()) {
            const winner = selectWinningLeafOverride(rows);
            if (winner) {
                effective.set(canonicalName, winner.OverrideValue);
            }
        }
        // Always ensure the candidate's own value is validated even if it is an ancestor node
        // whose child currently wins the leaf slot.
        effective.set(target.Field.Name, this.OverrideValue);
        return effective;
    }

    private async loadOverrideRowById(id: string): Promise<ParentChainRow | null> {
        const rv = new RunView(this.RunViewProviderToUse);
        const result = await rv.RunView<ParentChainRow>(
            {
                EntityName: 'MJ: Metadata Overrides',
                ExtraFilter: `ID = '${EscapeSQLString(id)}'`,
                Fields: ['ID', 'ParentID', 'ApplicationID', 'EntityID', 'RecordID', 'FieldName', 'OverrideValue', 'Status'],
                ResultType: 'simple',
                BypassCache: true,
                MaxRows: 1,
            },
            this.requireActiveUser(),
        );
        if (!result.Success) {
            throw new Error(`Failed to load parent Metadata Override '${id}': ${result.ErrorMessage}`);
        }
        return result.Results[0] ?? null;
    }

    private async loadActiveRecordOverrides(
        entityId: string,
        canonicalRecordId: string,
        entityInfo: EntityInfo,
    ): Promise<ParentChainRow[]> {
        const rv = new RunView(this.RunViewProviderToUse);
        const result = await rv.RunView<ParentChainRow>(
            {
                EntityName: 'MJ: Metadata Overrides',
                ExtraFilter: `EntityID = '${EscapeSQLString(entityId)}' AND Status NOT IN ('Disabled', 'Orphaned', 'Invalid')`,
                Fields: [
                    'ID',
                    'ParentID',
                    'ApplicationID',
                    'EntityID',
                    'RecordID',
                    'FieldName',
                    'OverrideValue',
                    'Status',
                    '__mj_UpdatedAt',
                    '__mj_CreatedAt',
                ],
                ResultType: 'simple',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            this.requireActiveUser(),
        );
        if (!result.Success) {
            throw new Error(`Failed to load sibling Metadata Overrides for validation: ${result.ErrorMessage}`);
        }
        return result.Results.filter((row) => areRecordIdsEquivalent(entityInfo, row.RecordID, canonicalRecordId));
    }

    private async executeDeleteWithChildReparenting(
        storedParentId: string | null,
        options: EntityDeleteOptions | undefined,
    ): Promise<boolean> {
        const provider = this.ProviderToUse;
        let scope: EntityTransactionScope | null = null;
        try {
            scope = provider.SupportsEntityTransactions ? await provider.BeginEntityTransaction() : null;
            const reparentError = await this.reparentDirectChildren(storedParentId);
            if (reparentError) {
                if (scope) await scope.Rollback();
                this.recordRefusal('delete', reparentError);
                return false;
            }
            const deleted = await super.Delete(options);
            if (!deleted) {
                if (scope) await scope.Rollback();
                return false;
            }
            if (scope) await scope.Commit();
            return true;
        } catch (err) {
            if (scope) {
                try {
                    await scope.Rollback();
                } catch {
                    // Preserve original error if rollback also fails.
                }
            }
            const message = err instanceof Error ? err.message : String(err);
            this.recordRefusal('delete', `Failed to delete Metadata Override cleanly: ${message}`);
            return false;
        }
    }

    private async reparentDirectChildren(newParentId: string | null): Promise<string | null> {
        if (!this.ID) {
            return null;
        }
        const actingUser = this.requireActiveUser();
        const rv = new RunView(this.RunViewProviderToUse);
        const childrenResult = await rv.RunView<MJMetadataOverrideEntity>(
            {
                EntityName: 'MJ: Metadata Overrides',
                ExtraFilter: `ParentID = '${EscapeSQLString(this.ID)}'`,
                ResultType: 'entity_object',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            actingUser,
        );
        if (!childrenResult.Success) {
            return `Could not load child Metadata Overrides before delete: ${childrenResult.ErrorMessage}`;
        }

        for (const child of childrenResult.Results) {
            // Attribute re-parenting saves to the acting user (never SystemUser).
            child.ContextCurrentUser = actingUser;
            child.ParentID = newParentId;
            MJMetadataOverrideEntityServer._reparentingChildren.add(child);
            try {
                const saved = await child.Save();
                if (!saved) {
                    return `Failed to re-parent child Metadata Override '${child.ID}': ${child.LatestResult?.CompleteMessage ?? 'unknown error'}`;
                }
            } finally {
                MJMetadataOverrideEntityServer._reparentingChildren.delete(child);
            }
        }
        return null;
    }

    private normalizeCanonicalFields(): void {
        const resolved = this.resolveValidatedTarget();
        if (resolved) {
            this.EntityName = resolved.EntityInfo.Name;
            this.RecordID = resolved.TargetKey.ToRecordID();
            this.FieldName = resolved.Field.Name;
        }
        if (this.Status === 'Active' && !this.GetFieldByName('ValidationErrorMessage')?.Dirty) {
            this.ValidationErrorMessage = null;
        }
    }

    private authorizationRefusal(): string | null {
        const caller = this.ActiveUser;
        if (!caller) {
            return 'An authenticated user context is required to modify MJ: Metadata Overrides.';
        }
        if (UserCanManageMetadataOverrides(caller, this.metadataProvider)) {
            return null;
        }
        return `User '${caller.Email || caller.Name || caller.ID}' lacks the '${MANAGE_METADATA_OVERRIDES_AUTHORIZATION}' authorization required to modify MJ: Metadata Overrides.`;
    }

    private requireActiveUser(): UserInfo {
        const caller = this.ActiveUser;
        if (!caller) {
            throw new Error('An authenticated user context is required to access MJ: Metadata Overrides.');
        }
        return caller;
    }

    private findEntityById(entityId: string): EntityInfo | undefined {
        const md = this.metadataProvider;
        if (!md?.Entities) {
            return undefined;
        }
        const byId = new UUIDMap<EntityInfo>();
        for (const e of md.Entities) {
            byId.Set(e.ID, e);
        }
        return byId.Get(entityId);
    }

    private getStoredParentID(): string | null {
        const field = this.GetFieldByName('ParentID');
        const stored = field?.Dirty ? field.OldValue : this.ParentID;
        return typeof stored === 'string' && stored.trim().length > 0 ? stored : null;
    }

    private get metadataProvider(): IMetadataProvider | null {
        return isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
    }

    private addError(result: ValidationResult, fieldName: string, message: string, value: unknown): void {
        result.Errors.push(new ValidationErrorInfo(fieldName, message, value, ValidationErrorType.Failure));
        result.Success = false;
    }

    private recordRefusal(type: 'create' | 'update' | 'delete', message: string): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
    }
}

function isMetadataProvider(provider: IEntityDataProvider | null | undefined): provider is IEntityDataProvider & IMetadataProvider {
    return provider != null && 'Entities' in provider && 'GetEntityObject' in provider;
}

/**
 * Canonicalizes a `CompositeKey` so `ToRecordID()` produces a single deterministic string across
 * SQL Server (case-insensitive) and PostgreSQL (case-sensitive):
 * - Orders `KeyValuePairs` according to `entityInfo.PrimaryKeys`.
 * - Uses canonical `pkField.Name` casing.
 * - Normalizes UUID primary key values via `NormalizeUUID()`.
 */
function canonicalizeCompositeKey(entityInfo: EntityInfo, key: CompositeKey): CompositeKey {
    const byLower = new Map<string, KeyValuePair>();
    for (const pair of key.KeyValuePairs) {
        byLower.set(pair.FieldName.trim().toLowerCase(), pair);
    }

    const orderedPairs: KeyValuePair[] = [];
    for (const pkField of entityInfo.PrimaryKeys) {
        const matched = byLower.get(pkField.Name.toLowerCase());
        if (!matched) {
            continue;
        }
        const sqlType = (pkField.Type ?? '').trim().toLowerCase();
        const isUuid = sqlType === 'uniqueidentifier' || sqlType === 'uuid';
        const normalizedValue =
            isUuid && matched.Value != null
                ? NormalizeUUID(String(matched.Value).trim())
                : matched.Value;
        const kvp = new KeyValuePair();
        kvp.FieldName = pkField.Name;
        kvp.Value = normalizedValue;
        orderedPairs.push(kvp);
    }

    if (orderedPairs.length !== key.KeyValuePairs.length) {
        return key;
    }
    return new CompositeKey(orderedPairs);
}

function areRecordIdsEquivalent(entityInfo: EntityInfo, a: string, b: string): boolean {
    try {
        const keyA = CompositeKey.FromRecordID(entityInfo, a);
        const keyB = CompositeKey.FromRecordID(entityInfo, b);
        if (keyA.KeyValuePairs.length !== keyB.KeyValuePairs.length) {
            return false;
        }
        const mapB = new Map<string, unknown>();
        for (const pairB of keyB.KeyValuePairs) {
            mapB.set(pairB.FieldName.trim().toLowerCase(), pairB.Value);
        }
        return keyA.KeyValuePairs.every((pairA) => {
            const keyLower = pairA.FieldName.trim().toLowerCase();
            if (!mapB.has(keyLower)) {
                return false;
            }
            const valB = mapB.get(keyLower);
            const field = entityInfo.Fields.find((f) => f.Name.toLowerCase() === keyLower);
            const sqlType = (field?.Type ?? '').trim().toLowerCase();
            if (sqlType === 'uniqueidentifier' || sqlType === 'uuid') {
                return UUIDsEqual(String(pairA.Value), String(valB));
            }
            return String(pairA.Value) === String(valB);
        });
    } catch {
        return a === b;
    }
}

function selectWinningLeafOverride(rows: readonly ParentChainRow[]): ParentChainRow | null {
    if (rows.length === 0) {
        return null;
    }
    const referencedParents = new UUIDSet();
    for (const row of rows) {
        if (row.ParentID) {
            referencedParents.Add(row.ParentID);
        }
    }
    const leaves = rows.filter((row) => !referencedParents.Has(row.ID));
    const pool = leaves.length > 0 ? leaves : rows;
    const sorted = [...pool].sort(compareOverridePrecedenceDesc);
    return sorted[0] ?? null;
}

function compareOverridePrecedenceDesc(a: ParentChainRow, b: ParentChainRow): number {
    const updatedDiff = timestampMs(b.__mj_UpdatedAt) - timestampMs(a.__mj_UpdatedAt);
    if (updatedDiff !== 0) {
        return updatedDiff;
    }
    const createdDiff = timestampMs(b.__mj_CreatedAt) - timestampMs(a.__mj_CreatedAt);
    if (createdDiff !== 0) {
        return createdDiff;
    }
    const idA = NormalizeUUID(a.ID);
    const idB = NormalizeUUID(b.ID);
    return idB.localeCompare(idA);
}

function timestampMs(value: Date | string | null | undefined): number {
    if (!value) {
        return 0;
    }
    const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
    return Number.isNaN(ms) ? 0 : ms;
}
