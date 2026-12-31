import { 
    AssertClientInputWritableForUser, BaseEntity, CompositeKey, EntityDeleteOptions, EntityPermissionType, 
    EntitySaveOptions, FieldSecurityError, IsClientSafeRefusal, LogError, LoadRecordPassingReadHooks, MarkClientSafeRefusal, Metadata, ServerOperationScopeManager, UserInfo 
} from '@memberjunction/core';
import { ProjectValuesForCaller } from '../generic/fieldSecurityTransport.js';

/**
 * Entity CRUD Implementation Functions for REST endpoints
 * These functions contain the detailed implementation for entity operations
 */
export class EntityCRUDHandler {
    /**
     * Create a new entity
     */
    static async CreateEntity(entityName: string, data: any, user: UserInfo): Promise<{ success: boolean, entity?: any, error?: string, details?: any, validationErrors?: any[] }> {
        return ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
        try {
            // Get entity object
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = await md.GetEntityObject(entityName, user);
            
            // Check permissions
            if (!entity.CheckPermissions(EntityPermissionType.Create, false)) {
                return { 
                    success: false, 
                    error: `User ${user.Name} does not have permission to create ${entityName} records` 
                };
            }
            
            // Create new record
            entity.NewRecord();
            
            // Extract save options if provided (wire-unreachable flags like ReplayOnly/SkipRecordChanges are never honored)
            const options = new EntitySaveOptions();
            if (data.options) {
                const { IgnoreDirtyState, SkipEntityAIActions, SkipEntityActions, ReplayOnly, SkipOldValuesCheck } = data.options;
                if (IgnoreDirtyState !== undefined) options.IgnoreDirtyState = !!IgnoreDirtyState;
                if (SkipEntityAIActions !== undefined) options.SkipEntityAIActions = !!SkipEntityAIActions;
                if (SkipEntityActions !== undefined) options.SkipEntityActions = !!SkipEntityActions;
                if (ReplayOnly) {
                    LogError(`Ignoring ReplayOnly on a ${entityName} REST create requested by ${user?.Email ?? 'an unidentified caller'}`);
                }
                if (SkipOldValuesCheck !== undefined) options.SkipOldValuesCheck = !!SkipOldValuesCheck;
                
                // Remove options from data
                delete data.options;
            }
            
            // Field-level security: refuse a key the caller may not read, or that names no field
            AssertClientInputWritableForUser(entity.EntityInfo, data, user);

            // Set values on the entity
            for (const key in data) {
                entity.Set(key, data[key]);
            }
            
            // Validate entity
            const validationResult = entity.Validate();
            if (!validationResult.Success) {
                return {
                    success: false,
                    error: 'Validation failed',
                    validationErrors: validationResult.Errors
                };
            }
            
            // Save entity
            const saveSuccess = await entity.Save(options);
            
            if (!saveSuccess) {
                const latestResult = entity.LatestResult;
                return { 
                    success: false, 
                    error: latestResult?.Message || 'Failed to create entity',
                    details: latestResult
                };
            }
            
            // Get entity data for response
            const entityData = await this.responseData(entity, user, md);
            return { success: true, entity: entityData };
        } catch (error: unknown) {
            LogError(error);
            if (error instanceof Error && (error.name === FieldSecurityError.ErrorName || IsClientSafeRefusal(error))) {
                return MarkClientSafeRefusal({ success: false, error: error.message });
            }
            return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
        }
        });
    }

    /** @deprecated Use {@link CreateEntity}. */
    static async createEntity(entityName: string, data: any, user: UserInfo): Promise<{ success: boolean, entity?: any, error?: string, details?: any, validationErrors?: any[] }> {
        return this.CreateEntity(entityName, data, user);
    }
    
    /**
     * Read an entity by ID
     */
    static async GetEntity(entityName: string, id: string | number, relatedEntities: string[] = null, user: UserInfo): Promise<{ success: boolean, entity?: any, error?: string }> {
        try {
            // Get entity object
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = await md.GetEntityObject(entityName, user);
            
            // Check permissions
            if (!entity.CheckPermissions(EntityPermissionType.Read, false)) {
                return { 
                    success: false, 
                    error: `User ${user.Name} does not have permission to read ${entityName} records` 
                };
            }
            
            // Create composite key
            const compositeKey = this.createCompositeKeyFromId(entity, id);
            
            // Load entity
            const loadSuccess = await LoadRecordPassingReadHooks(entity, compositeKey, user, relatedEntities);
            
            if (!loadSuccess) {
                return { 
                    success: false, 
                    error: `${entityName} with ID ${id} not found` 
                };
            }
            
            // Get entity data for response
            const entityData = await this.responseData(entity, user, md);
            return { success: true, entity: entityData };
        } catch (error: unknown) {
            LogError(error);
            if (error instanceof Error && (error.name === FieldSecurityError.ErrorName || IsClientSafeRefusal(error))) {
                return MarkClientSafeRefusal({ success: false, error: error.message });
            }
            return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
        }
    }

    /** @deprecated Use {@link GetEntity}. */
    static async getEntity(entityName: string, id: string | number, relatedEntities: string[] = null, user: UserInfo): Promise<{ success: boolean, entity?: any, error?: string }> {
        return this.GetEntity(entityName, id, relatedEntities, user);
    }
    
    /**
     * Update an existing entity
     */
    static async UpdateEntity(entityName: string, id: string | number, data: any, user: UserInfo): Promise<{ success: boolean, entity?: any, error?: string, details?: any, validationErrors?: any[] }> {
        return ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
        try {
            // Get entity object
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = await md.GetEntityObject(entityName, user);
            
            // Check permissions
            if (!entity.CheckPermissions(EntityPermissionType.Update, false)) {
                return { 
                    success: false, 
                    error: `User ${user.Name} does not have permission to update ${entityName} records` 
                };
            }
            
            // Create composite key
            const compositeKey = this.createCompositeKeyFromId(entity, id);
            
            // Load entity
            const loadSuccess = await LoadRecordPassingReadHooks(entity, compositeKey, user);
            
            if (!loadSuccess) {
                return { 
                    success: false, 
                    error: `${entityName} with ID ${id} not found` 
                };
            }
            
            // Extract save options if provided (wire-unreachable flags like ReplayOnly/SkipRecordChanges are never honored)
            const options = new EntitySaveOptions();
            if (data.options) {
                const { IgnoreDirtyState, SkipEntityAIActions, SkipEntityActions, ReplayOnly, SkipOldValuesCheck } = data.options;
                if (IgnoreDirtyState !== undefined) options.IgnoreDirtyState = !!IgnoreDirtyState;
                if (SkipEntityAIActions !== undefined) options.SkipEntityAIActions = !!SkipEntityAIActions;
                if (SkipEntityActions !== undefined) options.SkipEntityActions = !!SkipEntityActions;
                if (ReplayOnly) {
                    LogError(`Ignoring ReplayOnly on a ${entityName} REST create requested by ${user?.Email ?? 'an unidentified caller'}`);
                }
                if (SkipOldValuesCheck !== undefined) options.SkipOldValuesCheck = !!SkipOldValuesCheck;
                
                // Remove options from data
                delete data.options;
            }
            
            // Field-level security: refuse a key the caller may not read, or that names no field
            AssertClientInputWritableForUser(entity.EntityInfo, data, user);

            // Update entity with new values
            for (const key in data) {
                entity.Set(key, data[key]);
            }
            
            // Check if entity is dirty
            if (!entity.Dirty && !options.IgnoreDirtyState) {
                // Nothing changed, return success
                const entityData = await this.responseData(entity, user, md);
                return { success: true, entity: entityData };
            }
            
            // Validate entity
            const validationResult = entity.Validate();
            if (!validationResult.Success) {
                return {
                    success: false,
                    error: 'Validation failed',
                    validationErrors: validationResult.Errors
                };
            }
            
            // Save entity
            const saveSuccess = await entity.Save(options);
            
            if (!saveSuccess) {
                const latestResult = entity.LatestResult;
                return { 
                    success: false, 
                    error: latestResult?.Message || 'Failed to update entity',
                    details: latestResult
                };
            }
            
            // Get entity data for response
            const entityData = await this.responseData(entity, user, md);
            return { success: true, entity: entityData };
        } catch (error: unknown) {
            LogError(error);
            if (error instanceof Error && (error.name === FieldSecurityError.ErrorName || IsClientSafeRefusal(error))) {
                return MarkClientSafeRefusal({ success: false, error: error.message });
            }
            return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
        }
        });
    }

    /** @deprecated Use {@link UpdateEntity}. */
    static async updateEntity(entityName: string, id: string | number, data: any, user: UserInfo): Promise<{ success: boolean, entity?: any, error?: string, details?: any, validationErrors?: any[] }> {
        return this.UpdateEntity(entityName, id, data, user);
    }
    
    /**
     * Delete an entity
     */
    static async DeleteEntity(entityName: string, id: string | number, options: EntityDeleteOptions, user: UserInfo): Promise<{ success: boolean, error?: string, details?: any }> {
        return ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
        try {
            // Get entity object
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = await md.GetEntityObject(entityName, user);
            
            // Check permissions
            if (!entity.CheckPermissions(EntityPermissionType.Delete, false)) {
                return { 
                    success: false, 
                    error: `User ${user.Name} does not have permission to delete ${entityName} records` 
                };
            }
            
            // Create composite key
            const compositeKey = this.createCompositeKeyFromId(entity, id);
            
            // Load entity
            const loadSuccess = await LoadRecordPassingReadHooks(entity, compositeKey, user);
            
            if (!loadSuccess) {
                return { 
                    success: false, 
                    error: `${entityName} with ID ${id} not found` 
                };
            }
            
            // Sanitize delete options from wire (never allow ReplayOnly or SkipRecordChanges)
            if (options?.ReplayOnly) {
                LogError(`Ignoring ReplayOnly on a ${entityName} REST delete requested by ${user?.Email ?? 'an unidentified caller'}`);
                options.ReplayOnly = false;
            }
            if (options?.SkipRecordChanges) {
                LogError(`Ignoring SkipRecordChanges on a ${entityName} REST delete requested by ${user?.Email ?? 'an unidentified caller'}`);
                options.SkipRecordChanges = false;
            }

            // Delete the entity
            const deleteSuccess = await entity.Delete(options);
            
            if (!deleteSuccess) {
                const latestResult = entity.LatestResult;
                return { 
                    success: false, 
                    error: latestResult?.Message || 'Failed to delete entity',
                    details: latestResult
                };
            }
            
            return { success: true };
        } catch (error: unknown) {
            LogError(error);
            if (error instanceof Error && (error.name === FieldSecurityError.ErrorName || IsClientSafeRefusal(error))) {
                return MarkClientSafeRefusal({ success: false, error: error.message });
            }
            return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
        }
        });
    }

    /** @deprecated Use {@link DeleteEntity}. */
    static async deleteEntity(entityName: string, id: string | number, options: EntityDeleteOptions, user: UserInfo): Promise<{ success: boolean, error?: string, details?: any }> {
        return this.DeleteEntity(entityName, id, options, user);
    }
    
    /**
     * The record's field values for the response, reduced to what `user` may READ. An entity
     * object built for a restricted user holds no denied value already; this is the backstop for
     * one that does.
     */
    private static async responseData(entity: BaseEntity, user: UserInfo, md: Metadata): Promise<Record<string, unknown>> {
        // fls-guard: projected by ProjectValuesForCaller
        return ProjectValuesForCaller(entity.EntityInfo, await entity.GetDataObject() as Record<string, unknown>, user, md);
    }

    /**
     * Build the record key from the `:id` path segment. A single-column key (any column name) is
     * the bare value; a composite key is the URL-encoded `Field1|Value1||Field2|Value2` segment.
     */
    private static createCompositeKeyFromId(entity: BaseEntity, id: string | number): CompositeKey {
        return CompositeKey.FromURLSegment(entity.EntityInfo, id.toString());
    }
}