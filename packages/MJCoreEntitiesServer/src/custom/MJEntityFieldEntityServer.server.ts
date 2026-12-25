import { BaseEntity, EntitySaveOptions, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJEntityFieldEntityExtended } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { CompareConfigurationKey } from './configurationKeyChange';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

const DECLARED_COLUMN_CODEGEN_ONLY =
    'Only CodeGen writes Configuration.DeclaredColumn: it decides who may see the column. To set other Configuration keys ' +
    "for this field, put them in the declaration's \"Field\" (AdditionalSchemaInfo.NewColumns[].Field.Configuration on the entity) and push the metadata.";

const CONFIGURATION_UNREADABLE =
    'Configuration is not a JSON object, so DeclaredColumn cannot be checked. Correct the JSON and save again.';

/**
 * Server-side `MJ: Entity Fields` entity. `Configuration.DeclaredColumn` records what a generated
 * column reads, and read security is derived from it, so no save through an entity object may add,
 * change or remove it, a metadata push included. CodeGen writes it with SQL.
 */
@RegisterClass(BaseEntity, 'MJ: Entity Fields')
export class MJEntityFieldEntityServer extends MJEntityFieldEntityExtended {
    /** A transaction variable can set `Configuration` after `Save()` validated, so validate again. */
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const refusal = this.declaredColumnRefusal();
        if (refusal) {
            result.Errors.push(new ValidationErrorInfo('Configuration', refusal, this.Configuration, ValidationErrorType.Failure));
        }
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        // ReplayOnly skips Validate(), so the rule is checked here for that path.
        const refusal = options?.ReplayOnly ? this.declaredColumnRefusal() : null;
        if (refusal) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', refusal);
        }
        return super.Save(options);
    }

    /** Why this save may not proceed, or null when it leaves `DeclaredColumn` as stored. */
    private declaredColumnRefusal(): string | null {
        const field = this.GetFieldByName('Configuration');
        const stored: string | null = this.IsSaved ? field?.OldValue : null;
        const change = CompareConfigurationKey(stored, field?.Value ?? null, 'DeclaredColumn');
        if (change === 'Unchanged') {
            return null;
        }
        return change === 'Changed' ? DECLARED_COLUMN_CODEGEN_ONLY : CONFIGURATION_UNREADABLE;
    }
}
