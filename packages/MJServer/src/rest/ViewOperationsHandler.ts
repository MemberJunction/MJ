import {
    IsClientSafeRefusal, MarkClientSafeRefusal, BaseEntity, EntityInfo, LogError, Metadata, RunView, RunViewParams,
    RunViewResult, UserInfo, type IRunViewProvider 
} from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { ClientClauseScreen, RunWithReadLimitsBudget } from '@memberjunction/generic-database-provider';
import { ProjectRowsForCaller } from '../generic/fieldSecurityTransport.js';
import { AssertReadBatchSize, ViewErrorMessage, ClientSafeViewFailure, ClientSafeViewResult } from '../generic/viewQueryFailure.js';

/**
 * View Operations Implementation for REST endpoints
 * These functions handle running views through the REST API
 */
export class ViewOperationsHandler {
    private static resolveEntityCaseInsensitive(md: Metadata, entityName: string | undefined): EntityInfo | undefined {
        if (!entityName || typeof entityName !== 'string') {
            return undefined;
        }
        const viaMethod = typeof md.EntityByName === 'function' ? md.EntityByName(entityName) : undefined;
        if (viaMethod) {
            return viaMethod;
        }
        const normalized = entityName.trim().toLowerCase();
        return md.Entities?.find((e) => e.Name.trim().toLowerCase() === normalized);
    }

    private static async validateViewMatchesEntity(
        params: RunViewParams,
        entity: EntityInfo,
        runView: RunView,
        user: UserInfo,
    ): Promise<void> {
        if (!params.ViewID && !params.ViewName) {
            return;
        }
        const filter = params.ViewID
            ? `ID='${EscapeSQLString(params.ViewID)}'`
            : `Name='${EscapeSQLString(params.ViewName!)}'`;
        const viewRes = await runView.RunView<{ Entity?: string }>(
            {
                EntityName: 'MJ: User Views',
                ExtraFilter: filter,
                Fields: ['Entity'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        ).catch((err: unknown) => ClientSafeViewFailure(err, 'MJ: User Views'));
        const viewRow = viewRes.Success ? viewRes.Results?.[0] : undefined;
        if (!viewRow?.Entity) {
            throw new Error(`Referenced User View '${params.ViewID ?? params.ViewName}' was not found`);
        }
        if (viewRow.Entity.trim().toLowerCase() !== entity.Name.trim().toLowerCase()) {
            throw new Error(
                `EntityName '${entity.Name}' does not match resolved User View entity '${viewRow.Entity}'`,
            );
        }
    }

    /**
     * Run a view and return results
     */
    static async RunView(params: RunViewParams, user: UserInfo): Promise<{ success: boolean, result?: RunViewResult, error?: string }> {
        return RunWithReadLimitsBudget(async () => {
        try {
            // Validate entity exists (case-insensitive canonical resolution)
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = this.resolveEntityCaseInsensitive(md, params.EntityName);
            if (!entity) {
                return { 
                    success: false, 
                    error: `Entity '${params.EntityName}' not found` 
                };
            }
            params.EntityName = entity.Name;
            
            // Check read permission
            const permissions = entity.GetUserPermisions(user);
            if (!permissions.CanRead) {
                return MarkClientSafeRefusal({
                    success: false, 
                    error: `User ${user.Name} does not have permission to read ${entity.Name} records` 
                });
            }
            
            // Sanitize and validate parameters against the provider that runs the view
            const runView = new RunView();
            this.sanitizeRunViewParams(params, md, runView.ProviderToUse, user);
            await this.validateViewMatchesEntity(params, entity, runView, user);
            
            // Execute the view
            const result = await runView.RunView(params, user).catch((err: unknown) => ClientSafeViewFailure(err, entity.Name));
            
            return { success: true, result: this.projectResult(result, entity, user, md) };
        } catch (error) {
            LogError(error);
            return MarkClientSafeRefusal({ success: false, error: ViewErrorMessage(error) });
        }
        });
    }

    /** @deprecated Use {@link RunView}. */
    static async runView(params: RunViewParams, user: UserInfo): Promise<{ success: boolean, result?: RunViewResult, error?: string }> {
        return this.RunView(params, user);
    }
    
    /**
     * Run multiple views in batch
     */
    static async RunViews(paramsArray: RunViewParams[], user: UserInfo): Promise<{ success: boolean, results?: RunViewResult[], error?: string }> {
        return RunWithReadLimitsBudget(async () => {
        try {
            AssertReadBatchSize(paramsArray.length);
            // Validate and sanitize each set of parameters against the provider that runs the views
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const runView = new RunView();
            const entities: EntityInfo[] = [];
            for (const params of paramsArray) {
                // Validate entity exists (case-insensitive canonical resolution)
                const entity = this.resolveEntityCaseInsensitive(md, params.EntityName);
                if (!entity) {
                    return { 
                        success: false, 
                        error: `Entity '${params.EntityName}' not found` 
                    };
                }
                params.EntityName = entity.Name;
                
                // Check read permission
                const permissions = entity.GetUserPermisions(user);
                if (!permissions.CanRead) {
                    return MarkClientSafeRefusal({
                        success: false, 
                        error: `User ${user.Name} does not have permission to read ${entity.Name} records` 
                    });
                }
                
                // Sanitize parameters and enforce view/entity consistency
                this.sanitizeRunViewParams(params, md, runView.ProviderToUse, user);
                await this.validateViewMatchesEntity(params, entity, runView, user);
                entities.push(entity);
            }
            
            // Execute the views
            const results = await runView.RunViews(paramsArray, user).catch((err: unknown) => {
                const failed = ClientSafeViewFailure(err);
                return paramsArray.map(() => failed);
            });
            
            const projected = results?.map((r, i) => this.projectResult(r, entities[i], user, md));
            return { success: true, results: projected?.some((r, i) => r !== results[i]) ? projected : results };
        } catch (error) {
            LogError(error);
            return MarkClientSafeRefusal({ success: false, error: ViewErrorMessage(error) });
        }
        });
    }

    /** @deprecated Use {@link RunViews}. */
    static async runViews(paramsArray: RunViewParams[], user: UserInfo): Promise<{ success: boolean, results?: RunViewResult[], error?: string }> {
        return this.RunViews(paramsArray, user);
    }
    
    /**
     * List entities with optional filtering
     */
    static async ListEntities(params: RunViewParams, user: UserInfo): Promise<RunViewResult> {
        return RunWithReadLimitsBudget(async () => {
        try {
            // Check entity exists and user has permission
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = this.resolveEntityCaseInsensitive(md, params.EntityName);
            if (!entity) {
                throw MarkClientSafeRefusal(new Error(`Entity '${params.EntityName}' not found`));
            }
            params.EntityName = entity.Name;
            
            const permissions = entity.GetUserPermisions(user);
            if (!permissions.CanRead) {
                throw MarkClientSafeRefusal(new Error(`User ${user.Name} does not have permission to read ${entity.Name} records`));
            }
            
            // Sanitize and validate parameters against the provider that runs the view
            const runView = new RunView();
            this.sanitizeRunViewParams(params, md, runView.ProviderToUse, user);
            await this.validateViewMatchesEntity(params, entity, runView, user);
            
            // Execute the view
            const result = await runView.RunView(params, user).catch((err: unknown) => ClientSafeViewFailure(err, entity.Name));
            return this.projectResult(result, entity, user, md);
        } catch (error) {
            LogError(error);
            throw MarkClientSafeRefusal(new Error(ViewErrorMessage(error)));
        }
        });
    }

    /** @deprecated Use {@link ListEntities}. */
    static async listEntities(params: RunViewParams, user: UserInfo): Promise<RunViewResult> {
        return this.ListEntities(params, user);
    }
    
    /**
     * Get available views for an entity
     */
    static async GetEntityViews(entityName: string, user: UserInfo): Promise<{ success: boolean, views?: any[], error?: string }> {
        return RunWithReadLimitsBudget(async () => {
        try {
            // Validate entity exists
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = this.resolveEntityCaseInsensitive(md, entityName);
            if (!entity) {
                return { 
                    success: false, 
                    error: `Entity '${entityName}' not found` 
                };
            }
            
            // Check read permission
            const permissions = entity.GetUserPermisions(user);
            if (!permissions.CanRead) {
                return MarkClientSafeRefusal({
                    success: false, 
                    error: `User ${user.Name} does not have permission to read ${entityName} records` 
                });
            }
            
            // Run a view to get the available views
            const params: RunViewParams = {
                EntityName: 'MJ: User Views',
                ExtraFilter: `Entity = '${EscapeSQLString(entity.Name)}'`
            };
            
            const runView = new RunView();
            const result = ClientSafeViewResult(
                await runView.RunView(params, user).catch((err: unknown) => ClientSafeViewFailure(err, 'MJ: User Views')),
                'MJ: User Views',
            );
            
            if (!result.Success) {
                const failure = { success: false, error: result.ErrorMessage || 'Failed to retrieve views' };
                return IsClientSafeRefusal(result) ? MarkClientSafeRefusal(failure) : failure;
            }
            
            // Format the view data
            const views = result.Results.map(view => ({
                ID: view.ID,
                Name: view.Name,
                Description: view.Description,
                IsShared: view.IsShared,
                CreatedAt: view.CreatedAt
            }));
            
            return { success: true, views };
        } catch (error) {
            LogError(error);
            return MarkClientSafeRefusal({ success: false, error: ViewErrorMessage(error) });
        }
        });
    }

    /** @deprecated Use {@link GetEntityViews}. */
    static async getEntityViews(entityName: string, user: UserInfo): Promise<{ success: boolean, views?: any[], error?: string }> {
        return this.GetEntityViews(entityName, user);
    }
    
    /**
     * The result with its rows reduced to what `user` may READ. The provider already narrows the
     * rows it reads for a restricted caller; this is the backstop for any that arrive wider. The
     * same result object comes back when no row needed changing.
     */
    private static projectResult(result: RunViewResult, entity: EntityInfo, user: UserInfo, md: Metadata): RunViewResult {
        result = ClientSafeViewResult(result, entity.Name);
        if (!result?.Results?.length) {
            return result;
        }
        const rows = ProjectRowsForCaller(entity, result.Results as Record<string, unknown>[], user, md);
        return rows === result.Results ? result : { ...result, Results: rows };
    }

    /**
     * Sanitize and validate RunViewParams. Client filter and sort text passes the same clause
     * screen as the GraphQL RunView resolvers, parsed in the dialect of `provider`, the provider
     * that runs the view.
     */
    private static sanitizeRunViewParams(params: RunViewParams, md: Metadata, provider: IRunViewProvider, user: UserInfo): void {
        // Ensure EntityName is provided
        if (!params.EntityName) {
            throw new Error('EntityName is required');
        }

        // A loaded view entity cannot arrive over JSON; the provider would trust a plain object's
        // fields (its ID is spliced into view SQL). REST callers name a saved view by ViewID or ViewName.
        if (params.ViewEntity != null && !(params.ViewEntity instanceof BaseEntity)) {
            throw MarkClientSafeRefusal(new Error('ViewEntity is not accepted over REST. Use ViewID or ViewName.'));
        }
        
        // Convert string arrays if they came in as comma-separated strings
        if (params.Fields && typeof params.Fields === 'string') {
            params.Fields = (params.Fields as string).split(',');
        }
        
        // Sanitize numeric values: base-10, integral, and clamped to a sane range so a
        // negative/garbage value can never reach the SQL layer.
        if (params.MaxRows !== undefined) {
            const parsed = typeof params.MaxRows === 'string'
                ? parseInt(params.MaxRows as string, 10)
                : params.MaxRows;
            params.MaxRows = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed as number)) : undefined;
        }
        
        if (params.StartRow !== undefined) {
            const parsed = typeof params.StartRow === 'string'
                ? parseInt(params.StartRow as string, 10)
                : params.StartRow;
            params.StartRow = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed as number)) : undefined;
        }
        
        // Plain rows only on the wire. An entity object serializes its internal state rather than
        // its projected field values, so a caller may not ask for one; a count carries no row.
        if (params.ResultType !== 'count_only') {
            params.ResultType = 'simple';
        }

        const protectedBaseTables = ClientClauseScreen.ProtectedBaseTablesOf?.(provider);
        try {
            ClientClauseScreen.ScreenViewClauses(
                { ExtraFilter: params.ExtraFilter, OrderBy: params.OrderBy, OverrideExcludeFilter: params.OverrideExcludeFilter },
                md.Entities,
                ClientClauseScreen.DialectFor(provider),
                user,
                protectedBaseTables,
            );
        } catch (error) {
            if (error instanceof Error && error.message.startsWith('Invalid ExtraFilter: multiple statements')) {
                throw MarkClientSafeRefusal(new Error('Invalid ExtraFilter: multiple statements are not permitted.'));
            }
            throw error;
        }
    }
}