import { BaseEntity, IMetadataProvider, IEntityDataProvider, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { KEY_REFUSAL, ValidateScope } from './ApiKeyWritePolicy.js';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';
import { RegisterClass } from '@memberjunction/global';
import { MJAPIKeyScopeEntity } from '@memberjunction/core-entities';
import { ToValidationErrors, ValidateScopeRuleRowFilter } from './rowFilterValidation';

/**
 * Server-side `MJ: API Key Scopes` entity enforcing the API-key row-filter
 * authoring rules (plan §5.3 checks 1-6 + §5.6.1) whenever a rule carries a
 * `RowFilterID` — or IS a `full_access` grant on a key that has filtered rules:
 *
 * 1. `ResourcePattern` must name a single EXACT entity (no `*`/`?`/`,`).
 * 2. That name must resolve via `EntityByName`.
 * 3. Every `{{Token}}` in the filter's text must be in the registered vocabulary.
 * 4. Every column identifier in the filter's text must resolve to a real
 *    non-virtual field on that entity (STRICT — unknown identifiers reject).
 * 5. The rule must not be `IsDeny` or `PatternType='Exclude'`.
 * 6. Every OTHER referrer of the same filter record must resolve to the same
 *    entity (same-entity invariant — a filter carries no entity binding of its
 *    own).
 * §5.6.1: `full_access` + row filter on the same key is invalid configuration,
 * rejected in BOTH directions (filter added to a key holding full_access;
 * full_access granted to a key holding a filtered rule).
 *
 * Unfiltered rules keep full pattern support — zero behavior change.
 */
@RegisterClass(BaseEntity, 'MJ: API Key Scopes')
export class MJAPIKeyScopeEntityServer extends MJAPIKeyScopeEntity {
    /** Enable async validation so the row-filter checks (which query referrers) run on Save. */
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await ValidateScope(this, this.writeContext, await super.ValidateAsync());
        if (!result.Success) return result;

        const errors = await ValidateScopeRuleRowFilter(
            {
                RowId: this.IsSaved ? this.ID : '',
                RuleEntityName: 'MJ: API Key Scopes',
                OwnerFilterClause: `APIKeyID='${this.APIKeyID}'`,
                OwnerLabel: 'API key',
                ScopeID: this.ScopeID,
                ResourcePattern: this.ResourcePattern,
                PatternType: this.PatternType,
                IsDeny: this.IsDeny,
                RowFilterID: this.RowFilterID
            },
            this.ProviderToUse as IEntityDataProvider & IMetadataProvider,
            this.ContextCurrentUser
        );

        if (errors.length > 0) {
            result.Errors.push(...ToValidationErrors('RowFilterID', errors));
            result.Success = false;
        }
        return result;
    }

    private get writeContext() {
        return { Caller: this.ContextCurrentUser, Provider: this.ProviderToUse as IEntityDataProvider & IMetadataProvider };
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        // Replay bypasses the normal validation phase. Run the same checks
        // explicitly there and keep async validation mandatory otherwise.
        if (!this.ContextCurrentUser?.ID?.trim() || (options?.ReplayOnly && !(await this.ValidateAsync()).Success)) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', KEY_REFUSAL);
        }
        return super.Save({ ...options, SkipAsyncValidation: false });
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const result = await ValidateScope(this, this.writeContext, await super.ValidateAsync(), true);
        if (!result.Success) return RecordOwnerOnlyRefusal(this, 'delete', KEY_REFUSAL);
        return super.Delete(options);
    }
}
