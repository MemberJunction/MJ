import { BaseEntity, EntitySaveOptions, IMetadataProvider, IsProtectedEncryptedField, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJEntityFieldEntityExtended } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { CompareConfigurationKey } from './configurationKeyChange';
import { CallerIsOwner, RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

const DECLARED_COLUMN_CODEGEN_ONLY =
    'Only CodeGen writes Configuration.DeclaredColumn: it decides who may see the column. To set other Configuration keys ' +
    "for this field, put them in the declaration's \"Field\" (AdditionalSchemaInfo.NewColumns[].Field.Configuration on the entity) and push the metadata.";

const CONFIGURATION_UNREADABLE =
    'Configuration is not a JSON object, so DeclaredColumn cannot be checked. Correct the JSON and save again.';

/** The columns that decide whether a field is encrypted and what an API caller gets for it. */
const ENCRYPTION_SETTINGS = ['Encrypt', 'EncryptionKeyID', 'AllowDecryptInAPI', 'SendEncryptedValue'] as const;
type EncryptionSetting = (typeof ENCRYPTION_SETTINGS)[number];

const ENCRYPTION_OWNER_ONLY = 'Only an Owner may change a field\'s encryption settings. They decide whether API callers can read its decrypted value.';

/** Why a save may not proceed, and the column that is the reason. */
interface FieldWriteRefusal {
    Column: 'Configuration' | EncryptionSetting;
    Message: string;
}

/**
 * Server-side `MJ: Entity Fields` entity: guards the settings that decide who may read a field.
 *
 * - **`Configuration.DeclaredColumn`** records what a generated column reads, and read security is
 *   derived from it, so no save through an entity object may add, change or remove it, a metadata
 *   push included. CodeGen writes it with SQL.
 * - **Protected secrets** (see `IsProtectedEncryptedField`) can never be opened up, by anyone. The
 *   server ignores such a row anyway, so refusing the save keeps the database from claiming
 *   something that is not true.
 * - **Every other field's** encryption settings are Owner-only, the same access decision as
 *   `EnableFieldLevelSecurity` (see `ownerOnlyWrites.ts`).
 */
@RegisterClass(BaseEntity, 'MJ: Entity Fields')
export class MJEntityFieldEntityServer extends MJEntityFieldEntityExtended {
    /** A transaction variable can set a guarded column at `Submit()`, after `Save()` validated; this re-runs `Validate()` then. */
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        for (const refusal of this.writeRefusals()) {
            result.Errors.push(new ValidationErrorInfo(refusal.Column, refusal.Message, this.Get(refusal.Column), ValidationErrorType.Failure));
        }
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        // ReplayOnly skips Validate(), so the rules are checked here for that path.
        const refusals = options?.ReplayOnly ? this.writeRefusals() : [];
        if (refusals.length > 0) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', refusals.map((r) => r.Message).join('\n'));
        }
        return super.Save(options);
    }

    /** Every reason this save may not proceed; empty when it is allowed. */
    private writeRefusals(): FieldWriteRefusal[] {
        return [this.declaredColumnRefusal(), this.encryptionRefusal()].filter((r): r is FieldWriteRefusal => r !== null);
    }

    /** Why this save's Configuration is refused, or null when it leaves `DeclaredColumn` as stored. */
    private declaredColumnRefusal(): FieldWriteRefusal | null {
        const field = this.GetFieldByName('Configuration');
        const stored: string | null = this.IsSaved ? field?.OldValue : null;
        const change = CompareConfigurationKey(stored, field?.Value ?? null, 'DeclaredColumn');
        if (change === 'Unchanged') {
            return null;
        }
        return { Column: 'Configuration', Message: change === 'Changed' ? DECLARED_COLUMN_CODEGEN_ONLY : CONFIGURATION_UNREADABLE };
    }

    /** Why this save's encryption changes are refused, or null when they are allowed. */
    private encryptionRefusal(): FieldWriteRefusal | null {
        const changed = ENCRYPTION_SETTINGS.filter((setting) => this.isChanging(setting));
        if (changed.length === 0) {
            return null;
        }
        const exposing = changed.find((setting) => this.exposesSecret(setting));
        if (exposing && IsProtectedEncryptedField(this.owningEntityName(), this.Name)) {
            return {
                Column: exposing,
                Message: `'${this.Name}' on '${this.owningEntityName()}' holds a secret that never leaves the server, so ${exposing} cannot be set to ${this.Get(exposing)}.`,
            };
        }
        return CallerIsOwner(this.ActiveUser) ? null : { Column: changed[0], Message: ENCRYPTION_OWNER_ONLY };
    }

    /** True when this save sets the column on a new field or changes it on an existing one. */
    private isChanging(setting: EncryptionSetting): boolean {
        return this.IsSaved ? (this.GetFieldByName(setting)?.Dirty ?? false) : Boolean(this.Get(setting));
    }

    /** True when the column's new value would weaken a secret: encryption or its key removed, or a value sent to clients. */
    private exposesSecret(setting: EncryptionSetting): boolean {
        const on = Boolean(this.Get(setting));
        return setting === 'Encrypt' || setting === 'EncryptionKeyID' ? !on : on;
    }

    /** The `Entity` view column, or the metadata lookup a new record needs because it has none yet. */
    private owningEntityName(): string | null {
        const provider = this.ProviderToUse as unknown as IMetadataProvider;
        return this.Entity ?? provider?.EntityByID(this.EntityID)?.Name ?? null;
    }
}
