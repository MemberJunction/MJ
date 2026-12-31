import express from 'express';
import { SafeValidationErrors } from '../apolloServer/formatError.js';
import {
    IsClientSafeRefusal, ResolvePublicOperationError, BaseEntity, CompositeKey, EntityDeleteOptions, EntityInfo,
    EntityPermissionType, EntityRecordNameResult, EntitySaveOptions, IMetadataProvider, LogError, Metadata,
    RunView, RunViewParams, StripServerOnlyRunViewParams, UserInfo
} from '@memberjunction/core';
import { EntityCRUDHandler } from './EntityCRUDHandler.js';
import { ViewOperationsHandler } from './ViewOperationsHandler.js';
import { AssertAPIKeyScopeForRequest } from '../auth/APIKeyRequestScope.js';
import { RecordNameAccess } from '../generic/RecordNameAccess.js';

function operationMessage<T>(error: T): string {
    return ResolvePublicOperationError({ Operation: 'Other', Error: error instanceof Error ? error : undefined }).Message;
}

function writeFailure(result: { error?: string; validationErrors?: readonly unknown[]; details?: { Errors?: readonly unknown[] } }) {
    const validationErrors = SafeValidationErrors(result.validationErrors ?? result.details?.Errors);
    return validationErrors.length ? { error: 'Validation failed', validationErrors } : { error: resultMessage(result, 'Other') };
}

function resultMessage(result: { error?: string }, operation: 'View' | 'Other'): string {
    if (result.error && IsClientSafeRefusal(result)) return result.error;
    return ResolvePublicOperationError({ Operation: operation }).Message;
}

/**
 * Configuration options for RESTEndpointHandler
 */
export interface RESTEndpointHandlerOptions {
    /**
     * Array of entity names to include in the API (case-insensitive)
     * If provided, only these entities will be accessible through the REST API
     * Supports wildcards using '*' (e.g., 'User*' matches 'User', 'UserRole', etc.)
     */
    IncludeEntities?: string[];
    
    /**
     * Array of entity names to exclude from the API (case-insensitive)
     * These entities will not be accessible through the REST API
     * Supports wildcards using '*' (e.g., 'Secret*' matches 'Secret', 'SecretKey', etc.)
     * Note: Exclude patterns always override include patterns
     */
    ExcludeEntities?: string[];
    
    /**
     * Array of schema names to include in the API (case-insensitive)
     * If provided, only entities in these schemas will be accessible through the REST API
     */
    IncludeSchemas?: string[];
    
    /**
     * Array of schema names to exclude from the API (case-insensitive)
     * Entities in these schemas will not be accessible through the REST API
     * Note: Exclude patterns always override include patterns
     */
    ExcludeSchemas?: string[];
}

/**
 * RESTEndpointHandler provides REST API functionality for MemberJunction entities
 * This class handles request routing and processing for a /rest endpoint that exposes
 * entity operations via REST instead of GraphQL
 */
export class RESTEndpointHandler {
    private router: express.Router;
    private options: RESTEndpointHandlerOptions;

    constructor(options: RESTEndpointHandlerOptions = {}) {
        this.router = express.Router();
        // Normalize every list to lowercase once, so the exact-name comparisons in
        // isEntityAllowed match whatever casing the caller configured.
        this.options = {
            IncludeEntities: RESTEndpointHandler.lowercaseList(options.IncludeEntities),
            ExcludeEntities: RESTEndpointHandler.lowercaseList(options.ExcludeEntities),
            IncludeSchemas: RESTEndpointHandler.lowercaseList(options.IncludeSchemas),
            ExcludeSchemas: RESTEndpointHandler.lowercaseList(options.ExcludeSchemas),
        };
        this.setupRoutes();
    }

    private static lowercaseList(list: string[] | undefined): string[] | undefined {
        return list?.map(item => item.toLowerCase());
    }

    /**
     * Helper to safely extract a string from Express route params
     * Express 5.x types params as string | string[] | undefined
     */
    private getStringParam(param: string | string[] | undefined): string {
        if (Array.isArray(param)) {
            return param[0] || '';
        }
        return param || '';
    }
    
    /**
     * Determines if an entity is allowed based on include/exclude lists
     * with support for wildcards and schema-level filtering
     * @param entityName The name of the entity to check
     * @returns True if the entity is allowed, false otherwise
     */
    private isEntityAllowed(entityName: string): boolean {
        const name = entityName.toLowerCase();
        const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
        const entity = md.Entities.find(e => e.Name.toLowerCase() === name);
        
        // If entity not found in metadata, don't allow it
        if (!entity) {
            return false;
        }
        
        const schemaName = entity.SchemaName.toLowerCase();
        
        // 1. Check schema exclusions first (these take highest precedence)
        if (this.options.ExcludeSchemas && this.options.ExcludeSchemas.length > 0) {
            if (this.options.ExcludeSchemas.some(schema => schema.toLowerCase() === schemaName)) {
                return false;
            }
        }
        
        // 2. Check entity exclusions next (these override entity inclusions)
        if (this.options.ExcludeEntities && this.options.ExcludeEntities.length > 0) {
            // Check for direct match
            if (this.options.ExcludeEntities.includes(name)) {
                return false;
            }
            
            // Check for wildcard matches
            for (const pattern of this.options.ExcludeEntities) {
                if (pattern.includes('*')) {
                    const regex = new RegExp('^' + pattern.toLowerCase().replace(/\*/g, '.*') + '$');
                    if (regex.test(name)) {
                        return false;
                    }
                }
            }
        }
        
        // 3. Check schema inclusions (if specified, only entities from these schemas are allowed)
        if (this.options.IncludeSchemas && this.options.IncludeSchemas.length > 0) {
            if (!this.options.IncludeSchemas.some(schema => schema.toLowerCase() === schemaName)) {
                return false;
            }
        }
        
        // 4. Check entity inclusions
        if (this.options.IncludeEntities && this.options.IncludeEntities.length > 0) {
            // Check for direct match
            if (this.options.IncludeEntities.includes(name)) {
                return true;
            }
            
            // Check for wildcard matches
            for (const pattern of this.options.IncludeEntities) {
                if (pattern.includes('*')) {
                    const regex = new RegExp('^' + pattern.toLowerCase().replace(/\*/g, '.*') + '$');
                    if (regex.test(name)) {
                        return true;
                    }
                }
            }
            
            // If include list is specified but no matches found, entity is not allowed
            return false;
        }
        
        // By default, allow all entities
        return true;
    }

    /**
     * Set up all the API routes for the REST endpoints
     */
    private setupRoutes() {
        // Middleware to verify MJ user was set by upstream auth
        this.router.use(this.extractMJUser.bind(this));
        
        // Middleware to check entity allowlist/blocklist
        this.router.use('/entities/:entityName', this.checkEntityAccess.bind(this));
        this.router.use('/views/:entityName', this.checkEntityAccess.bind(this));
        this.router.use('/metadata/entities/:entityName', this.checkEntityAccess.bind(this));
        this.router.use('/users/:userId/favorites/:entityName', this.checkEntityAccess.bind(this));

        // Entity collection operations
        // Listing an entity is a RunView, so it takes the same scope as POST /views/:entityName
        this.router.get('/entities/:entityName', this.requireAPIKeyScope('view:run', this.entityResource.bind(this)), this.getEntityList.bind(this));
        this.router.post('/entities/:entityName', this.requireAPIKeyScope('entity:create', this.entityResource.bind(this)), this.createEntity.bind(this));

        // Individual entity operations
        this.router.get('/entities/:entityName/:id', this.getEntity.bind(this));
        this.router.put('/entities/:entityName/:id', this.requireAPIKeyScope('entity:update', this.entityResource.bind(this)), this.updateEntity.bind(this));
        this.router.delete('/entities/:entityName/:id', this.requireAPIKeyScope('entity:delete', this.entityResource.bind(this)), this.deleteEntity.bind(this));
        
        // Record changes and dependencies
        this.router.get('/entities/:entityName/:id/changes', this.getRecordChanges.bind(this));
        this.router.get('/entities/:entityName/:id/dependencies', this.getRecordDependencies.bind(this));
        this.router.get('/entities/:entityName/:id/name', this.getEntityRecordName.bind(this));

        // View operations
        this.router.post('/views/:entityName', this.requireAPIKeyScope('view:run', this.entityResource.bind(this)), this.runView.bind(this));
        this.router.post('/views/batch', this.requireAPIKeyScope('view:batch'), this.runViews.bind(this));
        this.router.get('/views/entity', this.getViewEntity.bind(this));
        
        // Metadata endpoints
        this.router.get('/metadata/entities', this.getEntityMetadata.bind(this));
        this.router.get('/metadata/entities/:entityName', this.getEntityFieldMetadata.bind(this));
        
        // Views metadata
        this.router.get('/views/:entityName/metadata', this.getViewsMetadata.bind(this));
        
        // User operations
        this.router.get('/users/current', this.getCurrentUser.bind(this));
        this.router.get('/users/:userId/favorites/:entityName/:id', this.getRecordFavoriteStatus.bind(this));
        this.router.put('/users/:userId/favorites/:entityName/:id', this.requireAPIKeyScope('entity:update', () => 'User Favorites'), this.setRecordFavoriteStatus.bind(this));
        this.router.delete('/users/:userId/favorites/:entityName/:id', this.requireAPIKeyScope('entity:delete', () => 'User Favorites'), this.removeRecordFavoriteStatus.bind(this));
        
        // Transaction operations
        this.router.post('/transactions', this.executeTransaction.bind(this));
        
        // Queries
        this.router.post('/queries/run', this.runQuery.bind(this));
        
        // Error handling
        this.router.use(this.errorHandler.bind(this));
    }

    /**
     * Middleware to check entity access based on include/exclude lists
     */
    private checkEntityAccess(req: express.Request, res: express.Response, next: express.NextFunction): void {
        const entityName = this.getStringParam(req.params.entityName);

        if (!entityName) {
            next();
            return;
        }

        if (!this.isEntityAllowed(entityName)) {
            res.status(403).json({
                error: `Access to entity '${entityName}' is not allowed through the REST API`,
                details: 'This entity is either not included in the allowlist or is explicitly excluded in the REST API configuration'
            });
            return;
        }
        
        next();
    }
    
    /**
     * Guard middleware: verifies that the unified auth middleware (or a custom
     * per-route authMiddleware) has already set req['mjUser'] to a UserInfo.
     * Does NOT overwrite the value — just returns 401 if it is missing.
     */
    private extractMJUser(req: express.Request, res: express.Response, next: express.NextFunction): void {
        if (!req['mjUser']) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }
        next();
    }

    /**
     * Route middleware enforcing the API-key SCOPE tier on this transport. GraphQL checks
     * `entity:create|update|delete` / `view:run` / `view:batch` on every CRUD and view resolver
     * (ResolverBase.CheckAPIKeyScopeAuthorization); without this, a narrowly-scoped key (e.g.
     * `agent:execute` only) would get full entity writes and RunView through `/api/v1/*`, silently
     * voiding the scope tier on a whole transport. It runs the same `AssertAPIKeyScopeForRequest`
     * the resolvers run, which does nothing for a session not authenticated via API key, so JWT
     * users are unaffected.
     */
    private requireAPIKeyScope(
        scopePath: string,
        resourceFrom?: (req: express.Request) => string
    ): express.RequestHandler {
        // Parameters are typed as `express.Request` explicitly: contextual typing from
        // `express.RequestHandler` gives the core Request, which lacks the `userPayload` augmentation.
        return async (req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> => {
            try {
                const user = req['mjUser'] as UserInfo | undefined;
                if (!user) {
                    res.status(401).json({ error: 'Authentication required' });
                    return;
                }
                await AssertAPIKeyScopeForRequest(
                    req.userPayload?.apiKeyHash,
                    scopePath,
                    resourceFrom ? resourceFrom(req) : '*',
                    user,
                    {
                        endpoint: req.originalUrl,
                        method: req.method,
                        ipAddress: req.ip,
                        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
                    }
                );
                next();
            } catch (error) {
                res.status(403).json({ error: 'Access denied.' });
            }
        };
    }

    /** Resolves the `:entityName` route param for scope-check resource attribution. */
    private entityResource(req: express.Request): string {
        return this.getStringParam(req.params.entityName) || '*';
    }

    /**
     * Error handling middleware
     */
    private errorHandler(err: Error, req: express.Request, res: express.Response, next: express.NextFunction): void {
        LogError(err);

        if (err.name === 'UnauthorizedError') {
            res.status(401).json({ error: 'Invalid token' });
            return;
        }

        res.status(500).json({ error: operationMessage(err) });
    }

    /**
     * Get the current user
     */
    private async getCurrentUser(req: express.Request, res: express.Response): Promise<void> {
        try {
            const user = req['mjUser'] as UserInfo;

            // Return user info without sensitive data
            res.json({
                ID: user.ID,
                Name: user.Name,
                Email: user.Email,
                FirstName: user.FirstName,
                LastName: user.LastName,
                UserRoles: user.UserRoles.map(role => ({
                    RoleID: role.RoleID,
                    Role: role.Role
                }))
            });
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Lists entities with optional filtering
     */
    private async getEntityList(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);
            const { filter, orderBy, fields, maxRows, startRow } = req.query;
            
            const user = req['mjUser'];
            
            // Convert the request to a RunViewParams object
            const params: RunViewParams = {
                EntityName: entityName,
                ExtraFilter: filter as string,
                OrderBy: orderBy as string,
                Fields: fields ? (fields as string).split(',') : undefined,
                MaxRows: maxRows ? parseInt(maxRows as string) : undefined,
                StartRow: startRow ? parseInt(startRow as string) : undefined
            };
            
            const result = await ViewOperationsHandler.listEntities(params, user);
            res.json(result);
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Get a single entity by ID
     */
    private async getEntity(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);
            const id = this.getStringParam(req.params.id);
            const { include } = req.query; // Optional related entities to include

            const user = req['mjUser'];
            const relatedEntities = include ? (include as string).split(',') : null;

            const result = await EntityCRUDHandler.getEntity(entityName, id, relatedEntities, user);
            
            if (result.success) {
                res.json(result.entity);
            } else {
                res.status(result.error?.includes('not found') ? 404 : 400).json({ error: resultMessage(result, 'Other') });
            }
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Create a new entity
     */
    private async createEntity(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);
            const entityData = req.body;
            
            const user = req['mjUser'];
            
            const result = await EntityCRUDHandler.createEntity(entityName, entityData, user);
            
            if (result.success) {
                res.status(201).json(result.entity);
            } else {
                res.status(400).json(writeFailure(result));
            }
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Update an existing entity
     */
    private async updateEntity(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);
            const id = this.getStringParam(req.params.id);
            const updateData = req.body;

            const user = req['mjUser'];

            const result = await EntityCRUDHandler.updateEntity(entityName, id, updateData, user);
            
            if (result.success) {
                res.json(result.entity);
            } else {
                res.status(result.error?.includes('not found') ? 404 : 400).json(writeFailure(result));
            }
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Delete an entity
     */
    private async deleteEntity(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);
            const id = this.getStringParam(req.params.id);
            const options = req.query.options ? JSON.parse(req.query.options as string) : {};
            
            const user = req['mjUser'];
            
            // Convert options to EntityDeleteOptions
            const deleteOptions = new EntityDeleteOptions();
            if (options.SkipEntityAIActions !== undefined) deleteOptions.SkipEntityAIActions = !!options.SkipEntityAIActions;
            if (options.SkipEntityActions !== undefined) deleteOptions.SkipEntityActions = !!options.SkipEntityActions;
            if (options.ReplayOnly !== undefined) deleteOptions.ReplayOnly = !!options.ReplayOnly;
            
            const result = await EntityCRUDHandler.deleteEntity(entityName, id, deleteOptions, user);
            
            if (result.success) {
                res.status(204).send();
            } else {
                res.status(result.error?.includes('not found') ? 404 : 400).json(writeFailure(result));
            }
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Get record changes for an entity
     */
    private async getRecordChanges(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);
            const id = this.getStringParam(req.params.id);
            const user = req['mjUser'];

            // Get the entity object
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = await md.GetEntityObject(entityName, user);

            // Create a composite key
            const compositeKey = this.createCompositeKey(entity.EntityInfo, id);
            
            // Use a direct approach for getting record changes
            // Note: This is a simplification. The actual implementation may need to be adjusted
            // based on how the MemberJunction core handles record changes
            const changes = []; // This would be populated with actual record changes
            
            res.json(changes);
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Get record dependencies for an entity
     */
    private async getRecordDependencies(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);
            const id = this.getStringParam(req.params.id);
            const user = req['mjUser'];

            // Get the entity object
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = await md.GetEntityObject(entityName, user);

            // Create a composite key
            const compositeKey = this.createCompositeKey(entity.EntityInfo, id);
            
            // Use a direct approach for getting record dependencies
            // Note: This is a simplification. The actual implementation may need to be adjusted
            // based on how the MemberJunction core handles record dependencies
            const dependencies = []; // This would be populated with actual record dependencies
            
            res.json(dependencies);
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Get entity record name: the display name of one record, looked up through the provider as
     * the request user (`GetEntityRecordNames`), so the read row filter, field-level security and
     * declared-column security all apply.
     *
     * 404 for an unknown entity; 404 with `Success: false` and one status for a record that is
     * missing, hidden from the user (no read on the entity included) or named by a key that does
     * not fit the entity, so the endpoint cannot be used to probe for records; 500 when the
     * lookup itself failed.
     */
    private async getEntityRecordName(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);
            const id = this.getStringParam(req.params.id);
            const user: UserInfo = req['mjUser'];

            const provider = Metadata.Provider; // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = provider.EntityByName(entityName);
            if (!entity) {
                res.status(404).json({ error: `Entity '${entityName}' not found` });
                return;
            }
            const canRead = entity.GetUserPermisions(user).CanRead;
            const compositeKey = this.tryCreateCompositeKey(entity, id);
            const recordName = canRead && compositeKey ? await this.lookUpRecordName(provider, entity, compositeKey, user) : null;
            if (recordName === undefined) {
                res.status(500).json({ error: 'Record name lookup failed' });
            } else if (recordName === null) {
                const status = RecordNameAccess.NotFoundStatus(compositeKey ?? id);
                res.status(404).json({ Success: false, error: status });
            } else {
                res.json({ recordName });
            }
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * The record's name for `user`, through the same gates as the GraphQL record-name lookup;
     * null when there is no name to show, undefined when the lookup failed.
     */
    private async lookUpRecordName(provider: IMetadataProvider, entity: EntityInfo, compositeKey: CompositeKey, user: UserInfo): Promise<string | null | undefined> {
        if (RecordNameAccess.IsForbiddenWhileImpersonating(entity, undefined, user)) {
            return null;
        }
        const visible = await RecordNameAccess.ConversationKeysVisible(provider, entity, [compositeKey], user);
        if (visible === null) {
            return undefined;
        }
        if (!visible[0]) {
            return null;
        }
        const [answer] = await provider.GetEntityRecordNames([{ EntityName: entity.Name, CompositeKey: compositeKey }], user);
        if (EntityRecordNameResult.IsLookupFailure(answer)) {
            return undefined;
        }
        return answer?.Success && answer.RecordName ? answer.RecordName : null;
    }

    /** {@link createCompositeKey}, or null when the `:id` segment does not fit the entity's key. */
    private tryCreateCompositeKey(entityInfo: EntityInfo, id: string): CompositeKey | null {
        try {
            return this.createCompositeKey(entityInfo, id);
        } catch {
            return null;
        }
    }

    /**
     * Run a view
     */
    private async runView(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);
            const viewParams = req.body;
            
            const user = req['mjUser'];
            
            // Create RunViewParams from the request body, without the fields only server code sets;
            // the time zone comes from the x-mj-timezone header, as on the GraphQL path
            const params: RunViewParams = {
                ...StripServerOnlyRunViewParams({ ...viewParams, EntityName: entityName }),
                TimeZone: req.userPayload?.TimeZone
            };
            
            const result = await ViewOperationsHandler.runView(params, user);
            
            if (result.success) {
                res.json(result.result);
            } else {
                res.status(400).json({ error: resultMessage(result, 'View') });
            }
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Run multiple views in batch
     */
    private async runViews(req: express.Request, res: express.Response): Promise<void> {
        try {
            const { params } = req.body;
            const user = req['mjUser'];
            
            if (!Array.isArray(params)) {
                res.status(400).json({ error: 'params must be an array of RunViewParams' });
                return;
            }
            
            // Filter out any views for entities that aren't allowed
            // using our enhanced entity filtering with wildcards and schema support
            const filteredParams = params
                .filter(p => this.isEntityAllowed(p.EntityName))
                .map(p => ({ ...StripServerOnlyRunViewParams(p), TimeZone: req.userPayload?.TimeZone }));
            
            // If all requested entities were filtered out, return an error
            if (filteredParams.length === 0 && params.length > 0) {
                res.status(403).json({ 
                    error: 'None of the requested entities are allowed through the REST API',
                    details: 'The entities requested are either not included in the allowlist or are explicitly excluded in the REST API configuration'
                });
                return;
            }
            
            const result = await ViewOperationsHandler.runViews(filteredParams, user);
            
            if (result.success) {
                res.json(result.results);
            } else {
                res.status(400).json({ error: resultMessage(result, 'View') });
            }
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Get entity for a view
     */
    private async getViewEntity(req: express.Request, res: express.Response): Promise<void> {
        try {
            const { ViewID, ViewName } = req.query;
            const user = req['mjUser'];
            
            if (!ViewID && !ViewName) {
                res.status(400).json({ error: 'Either ViewID or ViewName must be provided' });
                return;
            }
            
            // Placeholder implementation - this would need to be implemented to lookup view metadata
            const entityName = "SampleEntity"; // This would be determined by looking up the view
            
            res.json({ entityName });
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Get metadata for all entities
     */
    private async getEntityMetadata(req: express.Request, res: express.Response): Promise<void> {
        try {
            const user = req['mjUser'];
            
            // Filter entities based on user permissions and REST API configuration
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entities = md.Entities.filter(e => {
                // First check if entity is allowed based on configuration
                if (!this.isEntityAllowed(e.Name)) {
                    return false;
                }
                
                // Then check user permissions
                const permissions = e.GetUserPermisions(user);
                return permissions.CanRead;
            });
            
            const result = entities.map(e => ({
                Name: e.Name,
                ClassName: e.ClassName,
                SchemaName: e.SchemaName,
                DisplayName: e.DisplayName,
                Description: e.Description,
                IncludeInAPI: e.IncludeInAPI,
                AllowCreateAPI: e.AllowCreateAPI,
                AllowUpdateAPI: e.AllowUpdateAPI,
                AllowDeleteAPI: e.AllowDeleteAPI
            }));
            
            res.json(result);
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Get field metadata for a specific entity
     */
    private async getEntityFieldMetadata(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);

            const user = req['mjUser'];
            
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = md.Entities.find(e => e.Name === entityName);
            if (!entity) {
                res.status(404).json({ error: `Entity '${entityName}' not found` });
                return;
            }
            
            // Check if user can read this entity
            const permissions = entity.GetUserPermisions(user);
            if (!permissions.CanRead) {
                res.status(403).json({ error: 'Permission denied' });
                return;
            }
            
            const result = entity.Fields.map(f => ({
                Name: f.Name,
                DisplayName: f.DisplayName,
                Description: f.Description,
                Type: f.Type,
                IsRequired: f.AllowsNull === false,
                IsPrimaryKey: f.IsPrimaryKey,
                IsUnique: f.IsUnique,
                MaxLength: f.MaxLength,
                DefaultValue: f.DefaultValue,
                CodeName: f.CodeName,
                TSType: f.TSType
            }));
            
            res.json(result);
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Get metadata about available views for an entity
     */
    private async getViewsMetadata(req: express.Request, res: express.Response): Promise<void> {
        try {
            const entityName = this.getStringParam(req.params.entityName);

            const user = req['mjUser'];
            
            // This would need to be implemented to retrieve available views
            // Placeholder implementation
            const views = []; // Would need to query available views for this entity
            
            res.json(views);
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Get favorite status for a record
     */
    private async getRecordFavoriteStatus(req: express.Request, res: express.Response): Promise<void> {
        try {
            const userId = this.getStringParam(req.params.userId);
            const entityName = this.getStringParam(req.params.entityName);
            const id = this.getStringParam(req.params.id);
            const user = req['mjUser'];

            // Get the entity object
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = await md.GetEntityObject(entityName, user);

            // Create a composite key
            const compositeKey = this.createCompositeKey(entity.EntityInfo, id);
            
            // Use a direct approach for getting favorite status
            // Note: This is a simplification. The actual implementation may need to be adjusted
            const isFavorite = false; // This would be populated with the actual favorite status
            
            res.json({ isFavorite });
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Set favorite status for a record
     */
    private async setRecordFavoriteStatus(req: express.Request, res: express.Response): Promise<void> {
        try {
            const userId = this.getStringParam(req.params.userId);
            const entityName = this.getStringParam(req.params.entityName);
            const id = this.getStringParam(req.params.id);
            const user = req['mjUser'];

            // Get the entity object
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = await md.GetEntityObject(entityName, user);

            // Create a composite key
            const compositeKey = this.createCompositeKey(entity.EntityInfo, id);
            
            // Use a direct approach for setting favorite status
            // Note: This is a simplification. The actual implementation may need to be adjusted
            // This would set the favorite status to true
            
            res.status(204).send();
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Remove favorite status for a record
     */
    private async removeRecordFavoriteStatus(req: express.Request, res: express.Response): Promise<void> {
        try {
            const userId = this.getStringParam(req.params.userId);
            const entityName = this.getStringParam(req.params.entityName);
            const id = this.getStringParam(req.params.id);
            const user = req['mjUser'];

            // Get the entity object
            const md = new Metadata(); // global-provider-ok: REST endpoint — no per-request provider injection in REST middleware yet
            const entity = await md.GetEntityObject(entityName, user);

            // Create a composite key
            const compositeKey = this.createCompositeKey(entity.EntityInfo, id);
            
            // Use a direct approach for setting favorite status
            // Note: This is a simplification. The actual implementation may need to be adjusted
            // This would set the favorite status to false
            
            res.status(204).send();
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Execute a transaction
     */
    private async executeTransaction(req: express.Request, res: express.Response): Promise<void> {
        try {
            // Placeholder implementation - this would need to be implemented to handle transactions
            res.status(501).json({ error: 'Not implemented' });
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Run a query
     */
    private async runQuery(req: express.Request, res: express.Response): Promise<void> {
        try {
            // Placeholder implementation - this would need to be implemented to run queries
            res.status(501).json({ error: 'Not implemented' });
        } catch (error) {
            LogError(error);
            res.status(500).json({ error: operationMessage(error) });
        }
    }

    /**
     * Build the record key from the `:id` path segment. A single-column key (any column name) is
     * the bare value; a composite key is the URL-encoded `Field1|Value1||Field2|Value2` segment.
     */
    private createCompositeKey(entityInfo: EntityInfo, id: string): CompositeKey {
        return CompositeKey.FromURLSegment(entityInfo, id);
    }

    /**
     * Get the Express router with all configured routes
     */
    public GetRouter(): express.Router {
        return this.router;
    }

    /** @deprecated Use {@link GetRouter}. */
    public getRouter(): express.Router {
        return this.GetRouter();
    }
}