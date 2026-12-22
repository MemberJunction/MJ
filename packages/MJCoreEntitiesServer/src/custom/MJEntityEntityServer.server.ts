import {
    BaseEntity, EntityInfo, EntitySaveOptions, IEntityDataProvider, IMetadataProvider, LogDebug, LogWarning, RecordNameTemplate, RecordNameTemplateParseError,
    RecordNameTemplateValidationError, RunInEntityTransaction, RunView, ValidationErrorInfo, ValidationErrorType, ValidationResult,
} from '@memberjunction/core';
import { MJEntityEntityExtended } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { ReconcileFieldPermissions } from './fieldPermissionReconciler';
import { ExistingFieldPermissionRow } from './fieldPermissionDelta';
import { CallerIsOwner, RecordOwnerOnlyRefusal } from './ownerOnlyWrites';
import { IsMetadataPushInProgress } from './seededMetadataPush';

/** The refusal for a non-Owner who sets or clears `EnableFieldLevelSecurity`. */
const FIELD_SECURITY_OWNER_ONLY = 'Only an Owner may turn field-level security on or off. It decides whether per-field rules apply to every role.';

/** True when an entity data provider also serves metadata, which every MJ database and GraphQL provider does. */
function IsMetadataProvider(provider: IEntityDataProvider): provider is IEntityDataProvider & IMetadataProvider {
    return 'EntityByID' in provider && typeof provider.EntityByID === 'function' && 'Entities' in provider;
}

/**
 * Server-side `MJ: Entities` entity — the runtime half of field-security lifecycle management.
 *
 * Turning `EnableFieldLevelSecurity` ON has to snapshot the entity's existing entity-level
 * permissions into per-field rows, or the entity comes up with every field denied: on an
 * enabled entity a field with no rows is denied, not open. The flag and its rows therefore have
 * to land together — a committed flag with no rows locks every user out of every field until
 * someone notices.
 *
 * Turning it OFF writes nothing. Rows are retained and simply stop being consulted, so
 * re-enabling does not lose an administrator's configuration. Re-enabling runs the same
 * reconciliation, which adds whatever the schema gained in the meantime and leaves existing
 * rows alone.
 */
@RegisterClass(BaseEntity, 'MJ: Entities')
export class MJEntityEntityServer extends MJEntityEntityExtended {
    /**
     * The flag check reads the field's value and dirty state, and a transaction variable (`Use`) can
     * set the flag at `Submit()`, after `Save()` validated. Opting in makes the group run `Validate()`
     * again once variables are applied, so a non-Owner cannot set the flag that way.
     */
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    /**
     * Only an Owner may turn field-level security on or off. Turning it on writes per-field rules
     * as the caller and turning it off stops every rule applying, so the flag is an access decision
     * like the rules themselves, which are Owner-only (see `ownerOnlyWrites.ts`). Refusing the flag
     * up front also keeps a non-Owner's toggle from failing halfway, after the flag had saved.
     *
     * A record-name template that is being set or changed is checked too
     * ({@link recordNameTemplateErrors}).
     */
    public override Validate(): ValidationResult {
        const result = super.Validate();
        if (this.isChangingFieldSecurity() && !CallerIsOwner(this.ActiveUser)) {
            result.Errors.push(new ValidationErrorInfo(
                'EnableFieldLevelSecurity',
                FIELD_SECURITY_OWNER_ONLY,
                this.EnableFieldLevelSecurity,
                ValidationErrorType.Failure
            ));
        }
        result.Success = result.Success && result.Errors.length === 0;
        const templateErrors = this.recordNameTemplateErrors();
        result.Errors.push(...templateErrors);
        result.Success = result.Success && !templateErrors.some((e) => e.Type === ValidationErrorType.Failure);
        return result;
    }

    /**
     * Checks `RecordNameTemplate` when this save sets or changes it (plan D-22); an untouched
     * template is not re-checked, so an unrelated edit never fails on it.
     *
     * A template that does not parse is always refused. One that parses but does not resolve
     * against this entity's metadata (an unknown field, a hop that is not a foreign key, a cycle,
     * a limit exceeded) is refused too, except during a metadata push: there the field the
     * template names may get its EntityField row only when CodeGen runs after the push, so the
     * problem is logged as a warning and CodeGen's own template check is the gate.
     */
    private recordNameTemplateErrors(): ValidationErrorInfo[] {
        const text = this.RecordNameTemplate;
        if (!this.isChangingRecordNameTemplate() || !text || text.trim().length === 0) {
            return [];
        }
        let parsed: RecordNameTemplate;
        try {
            parsed = RecordNameTemplate.Parse(text);
        } catch (err) {
            if (!(err instanceof RecordNameTemplateParseError)) throw err;
            return [this.recordNameTemplateError(
                `RecordNameTemplate does not parse at character ${err.Index}: ${err.message} Fix the template text: each {path} names a field, or a foreign key followed by fields of the entity it points to, and literal braces are written {{ and }}.`,
                ValidationErrorType.Failure,
            )];
        }
        const problem = this.recordNameTemplateResolveProblem(parsed);
        if (!problem) {
            return [];
        }
        if (IsMetadataPushInProgress()) {
            LogWarning(`RecordNameTemplate on entity "${this.Name}" was saved during a metadata push but does not resolve yet: ${problem} Run CodeGen; it refuses the template if the problem remains.`);
            return [this.recordNameTemplateError(problem, ValidationErrorType.Warning)];
        }
        return [this.recordNameTemplateError(problem, ValidationErrorType.Failure)];
    }

    /**
     * This record's own provider, as the metadata provider it also is. It must be the same object as
     * `ProviderToUse`, so field-permission writes join the save's transaction.
     * @throws when the record's provider does not serve metadata
     */
    private metadataProvider(): IMetadataProvider {
        const provider = this.ProviderToUse;
        if (!IsMetadataProvider(provider)) {
            throw new Error(`The provider of entity "${this.Name}" does not serve metadata (no EntityByID/Entities), so its RecordNameTemplate and field security cannot be checked. Save it through a database or GraphQL provider.`);
        }
        return provider;
    }

    /** True when this save sets the template on a new entity or changes it on an existing one. */
    private isChangingRecordNameTemplate(): boolean {
        if (!this.IsSaved) {
            return true;
        }
        return this.GetFieldByName('RecordNameTemplate')?.Dirty ?? false;
    }

    /** Why the parsed template does not resolve against this entity's metadata, or null when it does. */
    private recordNameTemplateResolveProblem(parsed: RecordNameTemplate): string | null {
        const provider = this.metadataProvider();
        const entityInfo = this.IsSaved ? provider.EntityByID(this.ID) : undefined;
        if (!entityInfo) {
            return `RecordNameTemplate cannot be checked because entity "${this.Name}" is not in the loaded metadata yet. Save the entity first, then set its template once its fields exist.`;
        }
        try {
            parsed.ResolveTemplate(entityInfo, provider);
            return null;
        } catch (err) {
            if (!(err instanceof RecordNameTemplateValidationError)) throw err;
            return `RecordNameTemplate does not resolve (${err.Reason}): ${err.message} Fix the path "${err.Path}" so every segment names a field that exists, every segment but the last is a foreign key, and the template stays within its limits.`;
        }
    }

    private recordNameTemplateError(message: string, type: ValidationErrorType): ValidationErrorInfo {
        return new ValidationErrorInfo('RecordNameTemplate', message, this.RecordNameTemplate, type);
    }

    /** True when this save sets field security on a new entity or flips it on an existing one. */
    private isChangingFieldSecurity(): boolean {
        if (!this.IsSaved) {
            return !!this.EnableFieldLevelSecurity;
        }
        return this.GetFieldByName('EnableFieldLevelSecurity')?.Dirty ?? false;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        // ReplayOnly skips Validate(), so the flag rule is checked here for that path.
        if (options?.ReplayOnly && this.isChangingFieldSecurity() && !CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', FIELD_SECURITY_OWNER_ONLY);
        }
        if (!this.isTurningFieldSecurityOn()) {
            return super.Save(options);
        }

        const provider = this.metadataProvider();
        return RunInEntityTransaction(this.ProviderToUse, async () => {
            // The flag has to persist BEFORE reconciliation: the rows it writes are only
            // meaningful once the flag says they apply.
            if (!(await super.Save(options))) {
                return false;
            }
            await this.snapshotFieldPermissions(provider);
            return true;
        });
    }

    /**
     * True when this save switches field security from off to on.
     *
     * A new record with the flag already set counts — there is no prior state, so the rows
     * still have to be created. On an existing record the field must be dirty, or every
     * unrelated edit to an entity enabled months ago would re-run reconciliation.
     */
    private isTurningFieldSecurityOn(): boolean {
        if (!this.EnableFieldLevelSecurity) {
            return false;
        }
        return !this.IsSaved || this.GetFieldByName('EnableFieldLevelSecurity').Dirty;
    }

    /**
     * Writes the snapshot rows for this entity, inside the caller's transaction.
     *
     * Resolves the `EntityInfo` from the provider rather than trusting a captured reference:
     * the delta is computed from the entity's fields and entity-level permissions, and those
     * live on metadata rather than on this record.
     *
     * The existing field-permission rows, though, are read from the database. Metadata can still
     * list rows that were deleted outside this process; trusting it would skip inserting them and
     * leave every field denied to everyone.
     */
    private async snapshotFieldPermissions(provider: IMetadataProvider): Promise<void> {
        const entityInfo = provider.Entities?.find(e => UUIDsEqual(e.ID, this.ID));
        if (!entityInfo) {
            // Metadata has not caught up with a brand-new entity yet. CodeGen's manage-metadata
            // pass reconciles it on its next run, which is the same path a schema change takes.
            LogDebug(`[FieldSecurity] '${this.Name}' enabled before its metadata was available; deferring snapshot`);
            return;
        }
        const existingRows = await this.loadExistingFieldPermissionRows(entityInfo);
        const result = await ReconcileFieldPermissions(entityInfo, provider, this.ContextCurrentUser, existingRows);
        LogDebug(`[FieldSecurity] '${this.Name}' enabled; snapshot wrote ${result.Inserted} row(s)`);
    }

    /**
     * The entity's field-permission rows as stored now, bypassing every cache. A failed read
     * throws, which rolls back the flag with it: enabling on a guess could deny every field.
     */
    private async loadExistingFieldPermissionRows(entityInfo: EntityInfo): Promise<ExistingFieldPermissionRow[]> {
        if (entityInfo.Fields.length === 0) {
            return [];
        }
        const fieldIDs = entityInfo.Fields.map(f => `'${f.ID.replace(/'/g, "''")}'`).join(', ');
        const result = await new RunView(this.RunViewProviderToUse).RunView<ExistingFieldPermissionRow>(
            {
                EntityName: 'MJ: Entity Field Permissions',
                ExtraFilter: `EntityFieldID IN (${fieldIDs})`,
                Fields: ['ID', 'EntityFieldID', 'RoleID'],
                ResultType: 'simple',
                BypassCache: true,
                // The entity's UserViewMaxRows would otherwise cap the read, so on an entity with
                // more rules than that the rest would look missing and the delta would re-insert them.
                IgnoreMaxRows: true,
            },
            this.ContextCurrentUser
        );
        if (!result.Success) {
            throw new Error(`Could not read the field permissions of '${entityInfo.Name}' before enabling field-level security: ${result.ErrorMessage}`);
        }
        return result.Results;
    }
}
