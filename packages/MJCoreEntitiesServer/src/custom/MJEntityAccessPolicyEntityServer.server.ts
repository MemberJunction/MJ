import { BaseEntity, DatabaseProviderBase, EntityInfo, IEntityDataProvider, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJEntityAccessPolicyEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    ValidateEntityAccessPolicyMetadata,
    type EntityAccessPolicyInput,
} from './recordAccessPolicyValidation';

/**
 * Server-side validation guard for `MJ: Entity Access Policies` (`__mj.EntityAccessPolicy`).
 *
 * Enforces fail-closed declarative authoring rules before any policy row can persist:
 * - rejects unknown/virtual target or source entities and protected infrastructure/bootstrap entities;
 * - verifies `TargetRecordField`, `PrincipalIDField`, `VisibilityField`, `ParentEntityField`,
 *   and every `ConditionRulesJSON[*].Field` against physical non-virtual `EntityField` metadata;
 * - enforces strict scalar-only `ConditionRulesJSON` operators/values and flat `0..3` `VisibilityTierMapJSON`;
 * - requires `MaintainClosure` + `ClosureInheritanceScope = 'Containment'` on same-entity `ParentInherit`.
 */
@RegisterClass(BaseEntity, 'MJ: Entity Access Policies')
export class MJEntityAccessPolicyEntityServer extends MJEntityAccessPolicyEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const allEntities = extractProviderEntities(this.ProviderToUse);
        if (allEntities.length === 0) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'EntityID',
                    'Cannot validate EntityAccessPolicy metadata without an initialized metadata provider (fail closed).',
                    undefined,
                    ValidationErrorType.Failure
                )
            );
            result.Success = false;
            return result;
        }

        const policyInput: EntityAccessPolicyInput = {
            ID: this.ID,
            EntityID: this.EntityID,
            Name: this.Name,
            Description: this.Description,
            PolicyKind: this.PolicyKind,
            SourceEntityID: this.SourceEntityID,
            TargetRecordField: this.TargetRecordField,
            PrincipalSourceType: this.PrincipalSourceType,
            PrincipalIDField: this.PrincipalIDField,
            VisibilityField: this.VisibilityField,
            VisibilityTierMapJSON: this.VisibilityTierMapJSON,
            DefaultMaxVisibilityTier: this.DefaultMaxVisibilityTier,
            InheritUpHierarchy: this.InheritUpHierarchy,
            PropagatesToLinked: this.PropagatesToLinked,
            CanRead: this.CanRead,
            CanUpdate: this.CanUpdate,
            CanDelete: this.CanDelete,
            CanShare: this.CanShare,
            ParentEntityField: this.ParentEntityField,
            ConditionRulesJSON: this.ConditionRulesJSON,
            IsActive: this.IsActive,
            Sequence: this.Sequence,
        };

        const outcome = ValidateEntityAccessPolicyMetadata(policyInput, allEntities);
        if (!outcome.Valid) {
            for (const err of outcome.Errors) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        err.FieldName,
                        err.Message,
                        undefined,
                        ValidationErrorType.Failure
                    )
                );
            }
            result.Success = false;
        }

        return result;
    }
}

interface EntitiesCarrier {
    readonly Entities: EntityInfo[];
}

function hasEntitiesList(provider: IEntityDataProvider): provider is IEntityDataProvider & EntitiesCarrier {
    return 'Entities' in provider && Array.isArray((provider as IEntityDataProvider & Partial<EntitiesCarrier>).Entities);
}

function extractProviderEntities(provider: IEntityDataProvider | null | undefined): EntityInfo[] {
    if (!provider) {
        return [];
    }
    if (provider instanceof DatabaseProviderBase) {
        return provider.Entities;
    }
    return hasEntitiesList(provider) ? provider.Entities : [];
}
