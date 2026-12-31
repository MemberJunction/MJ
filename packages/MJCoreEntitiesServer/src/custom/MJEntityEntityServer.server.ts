import { BaseEntity, EntityInfo, EntitySaveOptions, IMetadataProvider, LogDebug, RunInEntityTransaction, RunView, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJEntityEntityExtended } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { ReconcileFieldPermissions } from './fieldPermissionReconciler';
import { ExistingFieldPermissionRow } from './fieldPermissionDelta';
import { CallerIsOwner, RecordOwnerOnlyRefusal } from './ownerOnlyWrites';
import { CompareConfigurationKey } from './configurationKeyChange';
import { IsMetadataPushInProgress } from './seededMetadataPush';

/** The refusal for a non-Owner who sets or clears `EnableFieldLevelSecurity`. */
const FIELD_SECURITY_OWNER_ONLY = 'Only an Owner may turn field-level security on or off. It decides whether per-field rules apply to every role.';

/** The refusal for a save, other than a metadata push, that changes `AdditionalSchemaInfo`. */
const ADDITIONAL_SCHEMA_INFO_PUSH_ONLY =
    'Only a metadata push (mj sync push) may add, change or remove Configuration.AdditionalSchemaInfo, because it carries SQL that runs on reads. ' +
    "Edit the entity's file under /metadata and push it. Other Configuration settings can be saved here.";

const CONFIGURATION_UNREADABLE =
    'Configuration is not a JSON object, so AdditionalSchemaInfo cannot be checked. Correct the JSON and save again.';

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
     * `Configuration.AdditionalSchemaInfo` may only be written by a metadata push.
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
        const schemaInfoRefusal = this.additionalSchemaInfoRefusal();
        if (schemaInfoRefusal) {
            result.Errors.push(new ValidationErrorInfo('Configuration', schemaInfoRefusal, this.Configuration, ValidationErrorType.Failure));
        }
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    /** True when this save sets field security on a new entity or flips it on an existing one. */
    private isChangingFieldSecurity(): boolean {
        if (!this.IsSaved) {
            return !!this.EnableFieldLevelSecurity;
        }
        return this.GetFieldByName('EnableFieldLevelSecurity')?.Dirty ?? false;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        // ReplayOnly skips Validate(), so both rules are checked here for that path.
        const schemaInfoRefusal = options?.ReplayOnly ? this.additionalSchemaInfoRefusal() : null;
        if (schemaInfoRefusal) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', schemaInfoRefusal);
        }
        if (options?.ReplayOnly && this.isChangingFieldSecurity() && !CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', FIELD_SECURITY_OWNER_ONLY);
        }
        if (!this.isTurningFieldSecurityOn()) {
            return super.Save(options);
        }

        const provider = this.ProviderToUse as unknown as IMetadataProvider;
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

    /** Why this save may not proceed, or null when it is a push or leaves `AdditionalSchemaInfo` as stored. */
    private additionalSchemaInfoRefusal(): string | null {
        if (IsMetadataPushInProgress()) {
            return null;
        }
        const field = this.GetFieldByName('Configuration');
        const stored: string | null = this.IsSaved ? field?.OldValue : null;
        const change = CompareConfigurationKey(stored, field?.Value ?? null, 'AdditionalSchemaInfo');
        if (change === 'Unchanged') {
            return null;
        }
        return change === 'Changed' ? ADDITIONAL_SCHEMA_INFO_PUSH_ONLY : CONFIGURATION_UNREADABLE;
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
