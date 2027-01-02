import { BaseEngine, BaseEnginePropertyConfig, IMetadataProvider, UserInfo } from "@memberjunction/core";
import { UUIDsEqual } from "@memberjunction/global";
import { MJUserViewEntityExtended } from "../custom/MJUserViewEntityExtended";

/**
 * UserViewEngine is a singleton engine that provides centralized access to User Views.
 * It caches all views and provides efficient lookup methods for retrieving views by various criteria.
 *
 * This engine consolidates view loading into a single batched operation, improving performance
 * and enabling local caching for faster subsequent access.
 *
 * Usage:
 * ```typescript
 * // Initialize the engine on-demand before first use
 * await UserViewEngine.Instance.Config(false);
 *
 * // Then access views
 * const myViews = engine.GetViewsForCurrentUser();
 * const entityViews = engine.GetViewsForEntity('entityId');
 * const view = engine.GetViewById('viewId');
 * ```
 *
 * Note: This engine is NOT auto-started at application startup. You must call Config() before use.
 * Views are cached globally. Use the filtering methods to get views for specific users or entities.
 */
export class UserViewEngine extends BaseEngine<UserViewEngine> {
    /**
     * Returns the global instance of the class. This is a singleton class, so there is only one instance of it in the application.
     * Do not directly create new instances of it, always use this method to get the instance.
     */
    public static get Instance(): UserViewEngine {
        return super.getInstance<UserViewEngine>();
    }

    // Private storage for view data
    private _views: MJUserViewEntityExtended[] = [];

    // Track the user context for per-user filtering without mutating cached entities
    private _contextUserId: string | null = null;
    private _configuredUser: UserInfo | null = null;

    /**
     * Configures the engine by loading all User Views from the database.
     * Views are cached locally for performance.
     *
     * @param forceRefresh - If true, forces a refresh from the server even if data is cached
     * @param contextUser - The user context (required for server-side, auto-detected on client)
     * @param provider - Optional custom metadata provider
     */
    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const md = provider ?? this.ProviderToUse;
        const resolvedUser = contextUser ?? md.CurrentUser ?? null;
        const userId = resolvedUser?.ID;

        console.debug(`[UserViewEngine] Config() called: loaded=${this.Loaded}, forceRefresh=${forceRefresh}, viewCount=${this._views?.length ?? 0}`);

        // Store the context user and ID for filtering
        this._configuredUser = resolvedUser;
        this._contextUserId = userId || null;

        const configs: Partial<BaseEnginePropertyConfig>[] = [
            {
                Type: 'entity',
                EntityName: 'MJ: User Views',
                PropertyName: '_views',
                CacheLocal: true
            }
        ];

        await super.Load(configs, provider, forceRefresh, contextUser);
        console.debug(`[UserViewEngine] Config() complete: viewCount=${this._views?.length ?? 0}`);
    }

    // ========================================================================
    // PUBLIC ACCESSORS - ALL VIEWS
    // ========================================================================

    /**
     * Get all views in the cache (unfiltered)
     */
    public get AllViews(): MJUserViewEntityExtended[] {
        return this.GetConfigData<MJUserViewEntityExtended>('_views');
    }

    /**
     * Get a view by its ID
     * @param viewId - The view ID to find
     * @returns The view entity or undefined if not found
     */
    public GetViewById(viewId: string): MJUserViewEntityExtended | undefined {
        return this.AllViews.find(v => UUIDsEqual(v.ID, viewId));
    }

    /**
     * Get a view by its ID only if the specified user is authorized to view it
     * (owner, shared view, Resource Permission grantee, or System/Owner principal — M10).
     */
    public GetViewByIdForUser(viewId: string, user?: UserInfo): MJUserViewEntityExtended | undefined {
        const view = this.GetViewById(viewId);
        if (!view) {
            return undefined;
        }
        return this.CanUserAccessView(view, user) ? view : undefined;
    }

    /**
     * Get a view by its name
     * @param viewName - The view name to find
     * @returns The view entity or undefined if not found
     */
    public GetViewByName(viewName: string): MJUserViewEntityExtended | undefined {
        return this.AllViews.find(v => v.Name.toLowerCase() === viewName.toLowerCase());
    }

    /**
     * Get a view by its name for the specified user (M10): prefers the caller's own view first,
     * then shared/granted views the caller is authorized to read — never returning another user's
     * private view. Fails closed (`undefined`) when `user` is omitted.
     */
    public GetViewByNameForUser(viewName: string, user?: UserInfo): MJUserViewEntityExtended | undefined {
        if (!user) {
            return undefined;
        }
        const targetLower = viewName.toLowerCase();
        const matches = this.AllViews.filter(v => v.Name.toLowerCase() === targetLower);
        if (matches.length === 0) {
            return undefined;
        }
        const ownMatch = matches.find(v => UUIDsEqual(v.UserID, user.ID));
        if (ownMatch) {
            return ownMatch;
        }
        return matches.find(v => this.CanUserAccessView(v, user));
    }

    /**
     * Evaluates whether `user` may view the given cached `MJUserViewEntityExtended` without
     * mutating the shared engine entity's cached permission flags (M10).
     * Fails closed (`false`) when `user` is omitted.
     */
    public CanUserAccessView(view: MJUserViewEntityExtended, user?: UserInfo): boolean {
        if (!user) {
            return false;
        }
        if (user.Type?.trim().toLowerCase() === 'owner' || user.UserRoles?.some(r => r.Role?.trim().toLowerCase() === 'system')) {
            return true;
        }
        if (UUIDsEqual(view.UserID, user.ID)) {
            return true;
        }
        if (view.IsShared) {
            return true;
        }
        return view.CanUserView(user);
    }

    // ========================================================================
    // FILTERED ACCESSORS - BY ENTITY
    // ========================================================================

    /**
     * Get all views for a specific entity
     * @param entityId - The entity ID to filter by
     * @returns Array of views for the entity
     */
    public GetViewsForEntity(entityId: string): MJUserViewEntityExtended[] {
        return this.AllViews
            .filter(v => UUIDsEqual(v.EntityID, entityId))
            .sort((a, b) => a.Name.localeCompare(b.Name));
    }

    /**
     * Get all views for a specific entity by entity name
     * @param entityName - The entity name to filter by
     * @returns Array of views for the entity
     */
    public GetViewsForEntityByName(entityName: string): MJUserViewEntityExtended[] {
        const md = this.ProviderToUse;
        const entity = md.EntityByName(entityName);
        if (!entity) return [];
        return this.GetViewsForEntity(entity.ID);
    }

    // ========================================================================
    // FILTERED ACCESSORS - BY USER
    // ========================================================================

    /**
     * Get all views owned by the current user (based on context user)
     * @returns Array of views owned by the current user
     */
    public GetViewsForCurrentUser(): MJUserViewEntityExtended[] {
        if (!this._contextUserId) return [];
        return this.GetViewsForUser(this._contextUserId);
    }

    /**
     * Get all views owned by a specific user
     * @param userId - The user ID to filter by
     * @returns Array of views owned by the user
     */
    public GetViewsForUser(userId: string): MJUserViewEntityExtended[] {
        return this.AllViews
            .filter(v => UUIDsEqual(v.UserID, userId))
            .sort((a, b) => a.Name.localeCompare(b.Name));
    }

    /**
     * Get all shared views (views marked as shared that the user doesn't own)
     * @returns Array of shared views
     */
    public GetSharedViews(): MJUserViewEntityExtended[] {
        return this.AllViews
            .filter(v => v.IsShared && !UUIDsEqual(v.UserID, this._contextUserId))
            .sort((a, b) => a.Name.localeCompare(b.Name));
    }

    /**
     * Get all views accessible to the specified (or current) user for a specific entity
     * (includes owned views, shared views, and resource-permission granted views).
     * Evaluates stateless {@link MJUserViewEntityExtended.CanUserView} per user so shared
     * engine instances never leak stateful cached flags across users. Fails closed (`[]`)
     * when no user context is available.
     *
     * @param entityId - The entity ID to filter by
     * @param contextUser - Optional explicit user context (required on multi-user servers)
     * @returns Array of accessible views for the entity
     */
    public GetAccessibleViewsForEntity(entityId: string, contextUser?: UserInfo): MJUserViewEntityExtended[] {
        const user = this.resolveEffectiveUser(contextUser);
        if (!user) {
            return [];
        }

        return this.AllViews
            .filter(v => UUIDsEqual(v.EntityID, entityId) && v.CanUserView(user))
            .sort((a, b) => {
                // Sort: owned first, then by name
                const aOwned = UUIDsEqual(a.UserID, user.ID);
                const bOwned = UUIDsEqual(b.UserID, user.ID);
                if (aOwned && !bOwned) return -1;
                if (!aOwned && bOwned) return 1;
                return a.Name.localeCompare(b.Name);
            });
    }

    // ========================================================================
    // FILTERED ACCESSORS - COMBINED
    // ========================================================================

    /**
     * Get views for a specific entity owned by the current user
     * @param entityId - The entity ID to filter by
     * @returns Array of views for the entity owned by the current user
     */
    public GetMyViewsForEntity(entityId: string): MJUserViewEntityExtended[] {
        if (!this._contextUserId) return [];
        return this.AllViews
            .filter(v => UUIDsEqual(v.EntityID, entityId) && UUIDsEqual(v.UserID, this._contextUserId))
            .sort((a, b) => a.Name.localeCompare(b.Name));
    }

    /**
     * Get shared views for a specific entity (not owned by the specified/current user).
     * Uses stateless {@link MJUserViewEntityExtended.CanUserView} and fails closed without a user.
     *
     * @param entityId - The entity ID to filter by
     * @param contextUser - Optional explicit user context
     * @returns Array of shared views for the entity
     */
    public GetSharedViewsForEntity(entityId: string, contextUser?: UserInfo): MJUserViewEntityExtended[] {
        const user = this.resolveEffectiveUser(contextUser);
        if (!user) {
            return [];
        }
        return this.AllViews
            .filter(v =>
                UUIDsEqual(v.EntityID, entityId) &&
                v.IsShared &&
                !UUIDsEqual(v.UserID, user.ID) &&
                v.CanUserView(user)
            )
            .sort((a, b) => a.Name.localeCompare(b.Name));
    }

    private resolveEffectiveUser(contextUser?: UserInfo): UserInfo | null {
        if (contextUser) {
            return contextUser;
        }
        if (this._configuredUser) {
            return this._configuredUser;
        }
        try {
            return this.ProviderToUse?.CurrentUser ?? null;
        } catch {
            return null;
        }
    }

    /**
     * Get the default view for an entity for the current user
     * @param entityId - The entity ID to find default view for
     * @returns The default view or undefined if none exists
     */
    public GetDefaultViewForEntity(entityId: string): MJUserViewEntityExtended | undefined {
        const myViews = this.GetMyViewsForEntity(entityId);
        return myViews.find(v => v.IsDefault);
    }

    // ========================================================================
    // UTILITY METHODS
    // ========================================================================

    /**
     * Check if a view exists by ID
     * @param viewId - The view ID to check
     * @returns True if the view exists
     */
    public ViewExists(viewId: string): boolean {
        return this.GetViewById(viewId) !== undefined;
    }

    /**
     * Check if a view with the given name exists for an entity
     * @param entityId - The entity ID
     * @param viewName - The view name to check
     * @returns True if a view with that name exists for the entity
     */
    public ViewNameExistsForEntity(entityId: string, viewName: string): boolean {
        return this.AllViews.some(v =>
            UUIDsEqual(v.EntityID, entityId) &&
            v.Name.toLowerCase() === viewName.toLowerCase()
        );
    }

    /**
     * Force refresh the view cache
     * Useful after creating, updating, or deleting a view
     */
    public async RefreshCache(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await this.Config(true, contextUser, provider);
    }

    /**
     * Get the current context user ID
     */
    public get ContextUserId(): string | null {
        return this._contextUserId;
    }
}
