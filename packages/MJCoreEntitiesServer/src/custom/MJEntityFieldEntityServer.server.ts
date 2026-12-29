import { BaseEntity, EntitySaveOptions, IMetadataProvider, IsProtectedEncryptedField, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJEntityFieldEntityExtended } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { CallerIsOwner, RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

/** The columns that decide whether a field is encrypted and what an API caller gets for it. */
const ENCRYPTION_SETTINGS = ['Encrypt', 'EncryptionKeyID', 'AllowDecryptInAPI', 'SendEncryptedValue'] as const;
type EncryptionSetting = (typeof ENCRYPTION_SETTINGS)[number];

const ENCRYPTION_OWNER_ONLY = 'Only an Owner may change a field\'s encryption settings. They decide whether API callers can read its decrypted value.';

/**
 * Server-side `MJ: Entity Fields` entity: guards the encryption settings.
 *
 * - **Protected secrets** (see `IsProtectedEncryptedField`) can never be opened up, by anyone. The
 *   server ignores such a row anyway, so refusing the save keeps the database from claiming
 *   something that is not true.
 * - **Every other field's** encryption settings are Owner-only, the same access decision as
 *   `EnableFieldLevelSecurity` (see `ownerOnlyWrites.ts`).
 */
@RegisterClass(BaseEntity, 'MJ: Entity Fields')
export class MJEntityFieldEntityServer extends MJEntityFieldEntityExtended {
    /** A transaction variable can set a flag at `Submit()`, after `Save()` validated; this re-runs `Validate()` then. */
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const refusal = this.encryptionRefusal();
        if (refusal) {
            result.Errors.push(new ValidationErrorInfo(refusal.Setting, refusal.Message, this.Get(refusal.Setting), ValidationErrorType.Failure));
        }
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        // ReplayOnly skips Validate(), so the rules are checked here for that path.
        const refusal = options?.ReplayOnly ? this.encryptionRefusal() : null;
        if (refusal) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', refusal.Message);
        }
        return super.Save(options);
    }

    /** Why this save's encryption changes are refused, or null when they are allowed. */
    private encryptionRefusal(): { Setting: EncryptionSetting; Message: string } | null {
        const changed = ENCRYPTION_SETTINGS.filter((setting) => this.isChanging(setting));
        if (changed.length === 0) {
            return null;
        }
        const exposing = changed.find((setting) => this.exposesSecret(setting));
        if (exposing && IsProtectedEncryptedField(this.owningEntityName(), this.Name)) {
            return {
                Setting: exposing,
                Message: `'${this.Name}' on '${this.owningEntityName()}' holds a secret that never leaves the server, so ${exposing} cannot be set to ${this.Get(exposing)}.`,
            };
        }
        return CallerIsOwner(this.ActiveUser) ? null : { Setting: changed[0], Message: ENCRYPTION_OWNER_ONLY };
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
