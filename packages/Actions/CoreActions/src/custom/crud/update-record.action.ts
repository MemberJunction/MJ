import { ActionResultSimple, RunActionParams } from "@memberjunction/actions-base";
import { IsEncryptedFieldHiddenFromAPI } from "@memberjunction/core";
import { RegisterClass } from "@memberjunction/global";
import { BaseRecordMutationAction } from "./base-record-mutation.action";
import { BaseAction } from '@memberjunction/actions';
import { AgentDataPolicyGuard } from "./agent-data-policy-guard";

/**
 * Generic action for updating existing entity records in the database.
 * This action provides a flexible way to update records for any entity type
 * by accepting the entity name, primary key, and field values as parameters.
 * 
 * @example
 * ```typescript
 * // Update a customer record
 * await runAction({
 *   ActionName: 'Update Record',
 *   Params: [
 *     {
 *       Name: 'EntityName',
 *       Value: 'Customers'
 *     },
 *     {
 *       Name: 'PrimaryKey',
 *       Value: { ID: '123e4567-e89b-12d3-a456-426614174000' }
 *     },
 *     {
 *       Name: 'Fields',
 *       Value: {
 *         Email: 'newemail@example.com',
 *         Status: 'Inactive',
 *         UpdatedAt: new Date()
 *       }
 *     }
 *   ]
 * });
 * ```
 */
@RegisterClass(BaseAction, "UpdateRecordAction")
export class UpdateRecordAction extends BaseRecordMutationAction {
    /**
     * Updates an existing record for the specified entity type.
     * 
     * @param params - The action parameters containing:
     *   - EntityName (required): The name of the entity to update
     *   - PrimaryKey (required): Object keyed by primary key column(s), the CompositeKey `{ KeyValuePairs }` shape,
     *                 a JSON string of either, or (single-column keys only) the bare key value
     *   - Fields (required): Object (or JSON string) containing field names and values to update
     * 
     * @returns ActionResultSimple with:
     *   - Success: true if record was updated successfully
     *   - ResultCode: SUCCESS, FAILED, ENTITY_NOT_FOUND, RECORD_NOT_FOUND, VALIDATION_ERROR, 
     *                 INVALID_FIELD_NAMES, PERMISSION_DENIED, NO_CHANGES, CONCURRENT_UPDATE
     *   - Message: Details about the operation
     *   - Params: Output parameter 'UpdatedFields' contains the fields that were actually changed
     */
    async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            // Extract parameters
            const entityNameResult = this.getEntityNameParam(params);
            if (entityNameResult.error) return entityNameResult.error;
            const entityName = entityNameResult.value!;

            const fieldsResult = this.getFieldsParam(params);
            if (fieldsResult.error) return fieldsResult.error;
            const fields = fieldsResult.value!;

            // Get entity object and metadata (needed to interpret the PrimaryKey shape and validate field names)
            const entityResult = await this.getEntityObject(entityName, params.ContextUser, params.Provider);
            if (entityResult.error) return entityResult.error;
            const { entity, entityInfo } = entityResult;

            const primaryKeyResult = this.getPrimaryKeyParam(params, entityInfo!);
            if (primaryKeyResult.error) return primaryKeyResult.error;
            const primaryKey = primaryKeyResult.value!;

            // Fail fast on a misspelled field before touching the database
            const fieldNamesError = this.validateFieldNames(entity!, entityInfo!, fields);
            if (fieldNamesError) return fieldNamesError;

            const requestedMutatedFields = Object.keys(fields).map(
                (fieldName) => this.resolveEntityFieldName(entity!, fieldName, entityInfo) ?? fieldName
            );
            const preLoadPolicy = await AgentDataPolicyGuard.EvaluateRecordOperation({
                params,
                entityInfo: entityInfo!,
                operation: 'Update',
                mutatedFields: requestedMutatedFields,
            });
            if ('Blocked' in preLoadPolicy) {
                return preLoadPolicy.Blocked;
            }
            if (preLoadPolicy.Allowed.Active && preLoadPolicy.Allowed.EffectiveWhereClause) {
                const rlsError = await AgentDataPolicyGuard.VerifyPrimaryKeyPassesWhereClause({
                    params,
                    entityInfo: entityInfo!,
                    primaryKey,
                    effectiveWhereClause: preLoadPolicy.Allowed.EffectiveWhereClause,
                });
                if (rlsError) {
                    return rlsError;
                }
            }

            // Load the existing record
            const loadResult = await this.loadRecord(entity!, entityInfo!, primaryKey, entityName);
            if (!loadResult.success) return loadResult.error!;

            if (preLoadPolicy.Allowed.Active && preLoadPolicy.Allowed.HasRecordConditionRules) {
                // fls-guard: loaded as params.ContextUser and passed only to internal agent policy evaluation (not returned to caller)
                const preUpdateRecord = entity!.GetAll();
                const preConditionError = AgentDataPolicyGuard.CheckRecordCondition({
                    params,
                    policy: preLoadPolicy.Allowed.Policy,
                    entityInfo: entityInfo!,
                    operation: 'Update',
                    mutatedFields: requestedMutatedFields,
                    record: preUpdateRecord,
                });
                if (preConditionError) {
                    return preConditionError;
                }
            }

            // Track which fields are actually being changed
            const updatedFields: Record<string, { oldValue?: unknown, newValue: unknown }> = {};
            let hasChanges = false;
            const deniedPatterns = preLoadPolicy.Allowed.Active
                ? preLoadPolicy.Allowed.EvalResult.deniedFieldPatterns
                : [];

            // Set each field value (every name resolved above, so resolution cannot miss here)
            for (const [fieldName, fieldValue] of Object.entries(fields)) {
                const resolvedName = this.resolveEntityFieldName(entity!, fieldName, entityInfo) ?? fieldName;
                const readDenied = IsEncryptedFieldHiddenFromAPI(entityInfo, resolvedName) || AgentDataPolicyGuard.IsFieldReadDeniedForCaller({
                    fieldName: resolvedName,
                    entityInfo: entityInfo,
                    contextUser: params.ContextUser,
                    deniedFieldPatterns: deniedPatterns,
                });
                if (readDenied) {
                    // Never compare or echo prior value for read-denied fields (prevents both leakage and NO_CHANGES equality oracle)
                    entity!.Set(resolvedName, fieldValue);
                    updatedFields[resolvedName] = {
                        newValue: fieldValue
                    };
                    hasChanges = true;
                    continue;
                }
                const currentValue = entity!.Get(resolvedName);
                if (currentValue !== fieldValue) {
                    entity!.Set(resolvedName, fieldValue);
                    updatedFields[resolvedName] = {
                        oldValue: currentValue,
                        newValue: fieldValue
                    };
                    hasChanges = true;
                }
            }

            // Check if there are any changes to save
            if (!hasChanges) {
                return {
                    Success: true,
                    ResultCode: 'NO_CHANGES',
                    Message: 'No fields were modified'
                };
            }

            if (preLoadPolicy.Allowed.Active && preLoadPolicy.Allowed.EffectiveWhereClause) {
                const postWhereError = await AgentDataPolicyGuard.VerifyEntityStatePassesWhereClause({
                    params,
                    entity: entity!,
                    entityInfo: entityInfo!,
                    effectiveWhereClause: preLoadPolicy.Allowed.EffectiveWhereClause,
                    dirtyOnlyOptimization: true,
                });
                if (postWhereError) {
                    return postWhereError;
                }
            }

            if (preLoadPolicy.Allowed.Active && preLoadPolicy.Allowed.HasRecordConditionRules) {
                // fls-guard: loaded as params.ContextUser and passed only to internal agent policy evaluation (not returned to caller)
                const postUpdateRecord = entity!.GetAll();
                const postConditionError = AgentDataPolicyGuard.CheckRecordCondition({
                    params,
                    policy: preLoadPolicy.Allowed.Policy,
                    entityInfo: entityInfo!,
                    operation: 'Update',
                    mutatedFields: Object.keys(updatedFields),
                    record: postUpdateRecord,
                });
                if (postConditionError) {
                    return postConditionError;
                }
            }

            // Save the record
            const saveResult = await entity!.Save();
            
            if (saveResult) {
                // Add output parameter with the updated fields
                params.Params.push({
                    Name: 'UpdatedFields',
                    Value: updatedFields,
                    Type: 'Output'
                });

                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: `Successfully updated ${entityName} record`,
                    Params: params.Params
                };
            } else {
                return this.analyzeEntityError(entity!, 'update', entityName);
            }

        } catch (e) {
            return this.handleError(e, 'updating');
        }
    }
}