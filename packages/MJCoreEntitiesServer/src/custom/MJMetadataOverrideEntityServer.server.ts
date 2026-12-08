import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    type EntityDeleteOptions,
    type EntityFieldInfo,
    type EntityInfo,
    type EntitySaveOptions,
    type IEntityDataProvider,
    type IMetadataProvider,
    RunView,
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
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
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
 * 1. Authorization (`Manage Metadata Overrides`, or `Owner`-type user) across all 3 write
 *    entrypoints (`Validate`/`ValidateAsync`, `Save` including `ReplayOnly`, and `Delete`).
 * 2. Two-layer fail-closed entity security (hardcoded `METADATA_OVERRIDE_DENYLISTED_ENTITIES`
 *    backstop + `Entity.AllowMetadataOverrides = 1`) and Layer 3 field exclusions.
 * 3. Canonical `Status`, `RecordID` (`CompositeKey.FromRecordID`), and typed `OverrideValue` codec
 *    validation.
 * 4. Layered `ParentID` / `ApplicationID` hierarchy integrity (same target, cycle prevention, and
 *    strict downward layer ordering).
 * 5. Full cloned-target `ValidateAsync()` verification on save.
 * 6. Atomic child re-parenting (`child.ParentID = deleted.ParentID`) on `Delete()`.
 */
@RegisterClass(BaseEntity, 'MJ: Metadata Overrides')
export class MJMetadataOverrideEntityServer extends MJMetadataOverrideEntity {
    /** Enable async validation so parent-chain and full target-entity checks run on every Save. */
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        this.applySynchronousGuards(result);
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!this.EntityID) {
            this.validateOrphanedEntitylessRow(result);
            return result;
        }
        const resolved = this.resolveValidatedTarget();
        if (!resolved) {
            return result;
        }
        await this.validateParentChain(resolved, result);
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

        this.normalizeCanonicalFields();
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const authRefusal = this.authorizationRefusal();
        if (authRefusal) {
            this.recordRefusal('delete', authRefusal);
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

        if (!IsCanonicalMetadataOverrideStatus(this.Status)) {
            this.addError(
                result,
                'Status',
                `Status must be one of Active, CoreChanged, Orphaned, Disabled, Invalid, or Conflict; '${this.Status ?? ''}' is not valid.`,
                this.Status,
            );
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
            const targetKey = CompositeKey.FromRecordID(entityInfo, this.RecordID);
            return { EntityInfo: entityInfo, Field: fieldCheck.Field, TargetKey: targetKey };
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

        const systemUser = this.resolveReadUser();
        const targetEntity = await md.GetEntityObject<BaseEntity>(target.EntityInfo.Name, systemUser ?? undefined);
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
        for (const [fieldName, overrideValue] of effectiveByField.entries()) {
            const fieldCheck = ValidateFieldForMetadataOverride(target.EntityInfo, fieldName);
            if (!fieldCheck.Field) {
                continue;
            }
            const decoded = DeserializeOverrideFieldValue(overrideValue, fieldCheck.Field);
            if (!decoded.Success) {
                this.addError(result, 'OverrideValue', decoded.ErrorMessage ?? `Invalid value for '${fieldName}'.`, overrideValue);
                return;
            }
            targetEntity.Set(fieldCheck.Field.Name, decoded.Value);
        }

        const targetValidation = await targetEntity.ValidateAsync();
        if (!targetValidation.Success) {
            for (const err of targetValidation.Errors) {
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

        const byField = new Map<string, ParentChainRow[]>();
        for (const row of merged) {
            const key = row.FieldName.trim().toLowerCase();
            const list = byField.get(key) ?? [];
            list.push(row);
            byField.set(key, list);
        }

        const effective = new Map<string, string | null>();
        for (const rows of byField.values()) {
            const winner = selectWinningLeafOverride(rows);
            if (winner) {
                effective.set(winner.FieldName, winner.OverrideValue);
            }
        }
        // Always also ensure the candidate's own value is validated even if it is an ancestor node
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
            this.resolveReadUser() ?? undefined,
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
                ExtraFilter: `EntityID = '${EscapeSQLString(entityId)}' AND Status NOT IN ('Disabled', 'Orphaned')`,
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
            this.resolveReadUser() ?? undefined,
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
        const scope = provider.SupportsEntityTransactions ? await provider.BeginEntityTransaction() : null;
        try {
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
            if (scope) await scope.Rollback();
            const message = err instanceof Error ? err.message : String(err);
            this.recordRefusal('delete', `Failed to delete Metadata Override cleanly: ${message}`);
            return false;
        }
    }

    private async reparentDirectChildren(newParentId: string | null): Promise<string | null> {
        if (!this.ID) {
            return null;
        }
        const rv = new RunView(this.RunViewProviderToUse);
        const childrenResult = await rv.RunView<MJMetadataOverrideEntity>(
            {
                EntityName: 'MJ: Metadata Overrides',
                ExtraFilter: `ParentID = '${EscapeSQLString(this.ID)}'`,
                ResultType: 'entity_object',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            this.resolveReadUser() ?? undefined,
        );
        if (!childrenResult.Success) {
            return `Could not load child Metadata Overrides before delete: ${childrenResult.ErrorMessage}`;
        }

        for (const child of childrenResult.Results) {
            child.ParentID = newParentId;
            const saved = await child.Save();
            if (!saved) {
                return `Failed to re-parent child Metadata Override '${child.ID}': ${child.LatestResult?.CompleteMessage ?? 'unknown error'}`;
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
            return null;
        }
        if (UserCanManageMetadataOverrides(caller, this.metadataProvider)) {
            return null;
        }
        return `User '${caller.Email || caller.Name || caller.ID}' lacks the '${MANAGE_METADATA_OVERRIDES_AUTHORIZATION}' authorization required to modify MJ: Metadata Overrides.`;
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

    private resolveReadUser(): UserInfo | null {
        return UserCache.Instance.GetSystemUser() ?? this.ContextCurrentUser ?? null;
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

function areRecordIdsEquivalent(entityInfo: EntityInfo, a: string, b: string): boolean {
    try {
        const keyA = CompositeKey.FromRecordID(entityInfo, a);
        const keyB = CompositeKey.FromRecordID(entityInfo, b);
        if (keyA.KeyValuePairs.length !== keyB.KeyValuePairs.length) {
            return false;
        }
        return keyA.KeyValuePairs.every((pairA, idx) => {
            const pairB = keyB.KeyValuePairs[idx];
            if (pairA.FieldName.toLowerCase() !== pairB.FieldName.toLowerCase()) {
                return false;
            }
            const field = entityInfo.Fields.find((f) => f.Name.toLowerCase() === pairA.FieldName.toLowerCase());
            const sqlType = (field?.Type ?? '').toLowerCase();
            if (sqlType === 'uniqueidentifier' || sqlType === 'uuid') {
                return UUIDsEqual(String(pairA.Value), String(pairB.Value));
            }
            return String(pairA.Value) === String(pairB.Value);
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
