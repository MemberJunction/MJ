/**
 * @fileoverview Generic Database Provider for MemberJunction
 *
 * This module provides an intermediate abstract base class between DatabaseProviderBase (MJCore)
 * and platform-specific providers (SQLServerDataProvider, PostgreSQLDataProvider).
 *
 * It contains shared logic that requires heavy dependencies (ActionEngine, AIEngine,
 * EncryptionEngine, MJCoreEntities) which cannot live in MJCore's lightweight base class.
 *
 * Inheritance chain:
 *   DatabaseProviderBase (MJCore — no heavy deps)
 *     └── GenericDatabaseProvider (this package — has ActionEngine, AIEngine, EncryptionEngine)
 *         ├── SQLServerDataProvider (adds datetime handling, SQL logging, mssql-specific)
 *         └── PostgreSQLDataProvider (adds pg-specific connection management)
 *
 * @module @memberjunction/generic-database-provider
 */

import {
    BaseEntity,
    DatabaseProviderBase,
    EntityInfo,
    EntityFieldInfo,
    EntityRelationshipInfo,
    EntityFieldTSType,
    ProjectRowsToFields,
    ResolvePublicOperationError,
    MarkClientSafeRefusal,
    IsClientSafeRefusal,
    ProviderBase,
    EntitySaveOptions,
    EntityDeleteOptions,
    EntityPermissionType,
    ExecuteSQLOptions,
    ILocalStorageProvider,
    InMemoryLocalStorageProvider,
    Metadata,
    RunView,
    IsPostRunViewProtectedEntity,
    GetSystemUserLookup,
    RunViewParams,
    RunViewResult,
    RunViewWithCacheCheckParams,
    RunViewsWithCacheCheckResponse,
    RunViewWithCacheCheckResult,
    RunQueryParams,
    RunQueryResult,
    RunQueryWithCacheCheckParams,
    RunQueriesWithCacheCheckResponse,
    RunQueryWithCacheCheckResult,
    QueryCacheAuthorization,
    QueryCategoryInfo,
    AggregateResult,
    AggregateValue,
    CompositeKey,
    DatasetItemFilterType,
    DatasetResultType,
    DatasetItemResultType,
    DatasetStatusResultType,
    DatasetStatusEntityUpdateDateType,
    IMetadataProvider,
    UserInfo,
    LocalCacheManager,
    LogError,
    LogStatus,
    LogStatusEx,
    StripStopWords,
    DatabasePlatform,
    QueryExecutionSpec,
    SaveContext,
    SaveContextField,
    SaveSQLResult,
    AfterKeyNotSupportedError,
    IsKeysetPaginationOrderableType,
    ExternalDataSourceReadRouter,
    resolveQueryResultEnricher,
    QueryInfo,
    IsRecordChangesEntity,
    MaskRecordChangePayload,
    ReadStoredRecordChangePayloads,
} from '@memberjunction/core';

import { EscapeSQLString, IsEncryptedSentinel, IsValidUUID, MJGlobal, NormalizeUUID, SQLExpressionValidator, UUIDsEqual } from '@memberjunction/global';
import { QueryPagingEngine } from './queryPagingEngine.js';
// QueryParameterProcessor is now called internally by RenderPipeline
import { v4 as uuidv4 } from 'uuid';
import { SqlLoggingSessionImpl } from './SqlLogger.js';
import { SqlLoggingOptions, SqlLoggingSession } from './types.js';
import { SQLDialect } from '@memberjunction/sql-dialect';
import { IsReadOnlyQuery, CheckAggregateExpression, IsBalancedSQLFragment, SplitTopLevelAndTerms, type BalancedFragmentOptions } from '@memberjunction/sql-parser';
// QueryCompositionEngine is now owned by RenderPipeline
import { RenderPipeline, type RenderResult } from './renderPipeline.js';
import { CRUDSprocType, useJsonArgShape } from './crudSprocFieldRules.js';
import { SaveCoercedValue, SaveCallBinding, SaveSQLFragment } from './saveTypes.js';
import type { RecordChangePayload } from '@memberjunction/core';

import {
    MJEntityAIActionEntity,
    MJQueryEntityExtended,
    MJQueryParameterEntity,
    MJUserViewEntityExtended,
    QueryEngine,
    ViewInfo,
} from '@memberjunction/core-entities';

import { AIEngine, EntityAIActionParams } from '@memberjunction/aiengine';
import { SimpleVectorServiceProvider } from '@memberjunction/ai-vectors-memory';
import { ScoredCandidate } from '@memberjunction/core';
import { QueueManager } from '@memberjunction/queue';
import { EntityActionEngineServer, LifecycleEntityInvocations } from '@memberjunction/actions';
import { ActionResult } from '@memberjunction/actions-base';
import { EncryptionEngine } from '@memberjunction/encryption';
import { ClientClauseScreen, type ClientClauseScreeningProvider } from './clientClauseScreen.js';
import { GetEnforcedReadLimits, GetOrCreateReadLimits, ReadLimitError, ReadLimits } from './ReadLimits.js';
import { IsSystemUser } from './systemUser.js';
import { TransactionAffinity } from './TransactionAffinity.js';
import { GeoCodeSyncService, GeocodeResult } from '@memberjunction/geo-core';

/**
 * Configuration options for batch SQL execution.
 * Shared between GenericDatabaseProvider and platform-specific providers.
 */
export interface ExecuteSQLBatchOptions {
    /** Optional description for this batch operation */
    description?: string;
    /** If true, this batch will not be logged to any logging session */
    ignoreLogging?: boolean;
    /** Whether this batch contains data mutation operations */
    isMutation?: boolean;
    /** Run on the pool even while an ambient transaction is open — see ExecuteSQLOptions.ignoreAmbientTransaction (#4514). */
    ignoreAmbientTransaction?: boolean;
}

/**
 * Execution options for SQL a caller supplied rather than a saved query (ad-hoc SQL, transient test
 * queries): run it read-only and roll back, so it can neither write nor leave session state behind.
 */
const CALLER_SQL_OPTIONS: ExecuteSQLOptions = { readOnlyTransaction: true, description: 'caller-supplied query' };

/** How one dataset item reads for the caller, or why it is refused. */
interface DatasetItemScope {
    /** The item's stored WhereClause AND'd with the caller's ItemFilter; '' when neither applies. */
    Filter: string;
    /** The context user's effective read row filter for the item's entity; '' when none applies. */
    RowFilter: string;
    /** Why the item is refused, or null when it may run. */
    Refusal: string | null;
}

/**
 * GenericDatabaseProvider is an intermediate abstract class that implements shared
 * entity action, AI action, encryption, and view WHERE clause rendering logic.
 *
 * Platform-specific providers should extend this class instead of DatabaseProviderBase
 * to inherit these shared behaviors.
 */
/** ExtendedType values that indicate a geo-relevant field */
const GEO_EXTENDED_TYPES = new Set([
    'Geo', 'GeoAddress', 'GeoCity', 'GeoStateProvince',
    'GeoCountry', 'GeoPostalCode', 'GeoLatitude', 'GeoLongitude'
]);

export abstract class GenericDatabaseProvider extends DatabaseProviderBase implements ClientClauseScreeningProvider {
    // Composition engine is now owned by RenderPipeline

    /**************************************************************************/
    // Transaction scope affinity (#4786)
    /**************************************************************************/

    /**
     * Which async scope the open transaction belongs to (#4786). On this line each subclass owns its
     * BeginTransaction / CommitTransaction / RollbackTransaction, so they drive it: Claim before the
     * first await of a begin, OpenEpoch + Bind once BEGIN succeeds, Bind after a nested savepoint,
     * Release when a begin fails, CloseEpoch when the transaction ends.
     */
    protected readonly _affinity = new TransactionAffinity();

    /**
     * Whether the calling async scope is part of this provider's ambient transaction (#4786). A shared
     * provider's open transaction belongs to the scope that began it and its descendants; every other
     * caller must run on the pool, as if no transaction were open. Subclasses consult this — not merely
     * "is a handle open" — before routing a statement to the transaction handle.
     */
    protected IsCallerInAmbientTransaction(): boolean {
        return this._affinity.IsCallerMember;
    }

    /** Members of the open transaction share RunViews only with each other (see {@link ProviderBase.RunViewDedupScope}). */
    protected override get RunViewDedupScope(): string {
        return this.IsCallerInAmbientTransaction() ? `tx:${this._affinity.CurrentEpoch}` : '';
    }

    /**
     * The member-change refresh is timer-driven, and the timer inherits the membership of the write
     * that armed it (#4786). Metadata reads are not part of anyone's unit of work, so run the whole
     * refresh outside every transaction on this instance. The refresh already waits for the
     * transaction to end (each provider's MetadataMemberRefreshMustWait, #4486); running it detached
     * keeps every read in it on the pool even if one begins between that check and the reads.
     */
    protected override async RefreshAfterMetadataMemberChange(): Promise<boolean> {
        return this._affinity.RunDetached(() => super.RefreshAfterMetadataMemberChange());
    }

    /**************************************************************************/
    // Local Storage Provider — Server-Side Cache Backend
    /**************************************************************************/

    /**
     * The local storage provider backing server-side caching for metadata,
     * RunView results, RunQuery results, and datasets.
     *
     * Defaults to {@link InMemoryLocalStorageProvider} (data lost on restart, not shared
     * across instances). To enable persistent, shared caching, replace with a
     * {@link https://www.npmjs.com/package/@memberjunction/redis-provider | RedisLocalStorageProvider}
     * or any other {@link ILocalStorageProvider} implementation.
     *
     * Subclasses can override this property to supply a custom provider, or call
     * {@link SetLocalStorageProvider} to swap the provider at runtime (e.g., after
     * reading configuration).
     *
     * @see {@link ILocalStorageProvider} for the interface contract
     * @see {@link InMemoryLocalStorageProvider} for the default in-memory implementation
     */
    private _localStorageProvider: ILocalStorageProvider | undefined;

    /**
     * Returns the active local storage provider, lazily creating an
     * {@link InMemoryLocalStorageProvider} if none has been set.
     *
     * This fulfills the abstract `LocalStorageProvider` requirement from
     * {@link ProviderBase} and is shared by all database providers
     * (SQL Server, PostgreSQL, and any future platforms).
     */
    get LocalStorageProvider(): ILocalStorageProvider {
        if (!this._localStorageProvider) {
            this._localStorageProvider = new InMemoryLocalStorageProvider();
        }
        return this._localStorageProvider;
    }

    /**
     * Replaces the active local storage provider at runtime.
     *
     * Use this to swap from the default in-memory provider to a Redis-backed
     * provider (or any other {@link ILocalStorageProvider}) after reading
     * application configuration.
     *
     * @param provider - The new storage provider to use for all caching operations.
     *
     * @example
     * ```typescript
     * import { RedisLocalStorageProvider } from '@memberjunction/redis-provider';
     *
     * // During server startup, after config is loaded:
     * const redis = new RedisLocalStorageProvider({
     *     url: process.env.REDIS_URL,
     *     defaultTTLSeconds: 300
     * });
     * (Metadata.Provider as GenericDatabaseProvider).SetLocalStorageProvider(redis);
     * ```
     */
    public SetLocalStorageProvider(provider: ILocalStorageProvider): void {
        this._localStorageProvider = provider;
    }

    /**************************************************************************/
    // SQL Logging — Session Management & Statement Logging
    /**************************************************************************/

    private static _sqlLoggingSessionsKey: string = 'MJ_GenericDatabaseProvider_SqlLoggingSessions';
    private get _sqlLoggingSessions(): Map<string, SqlLoggingSessionImpl> {
        const g = MJGlobal.Instance.GetGlobalObjectStore();
        if (g) {
            if (!g[GenericDatabaseProvider._sqlLoggingSessionsKey]) {
                g[GenericDatabaseProvider._sqlLoggingSessionsKey] = new Map<string, SqlLoggingSessionImpl>();
            }
            return g[GenericDatabaseProvider._sqlLoggingSessionsKey];
        } else {
            throw new Error('No global object store available for SQL logging session');
        }
    }

    /**
     * Creates a new SQL logging session that will capture all SQL operations to a file.
     * Returns a disposable session object that must be disposed to stop logging.
     *
     * @param filePath - Full path to the file where SQL statements will be logged
     * @param options - Optional configuration for the logging session
     * @returns Promise<SqlLoggingSession> - Disposable session object
     *
     * @example
     * ```typescript
     * // Basic usage
     * const session = await provider.CreateSqlLogger('./logs/metadata-sync.sql');
     * try {
     *   // Perform operations that will be logged
     *   await provider.ExecuteSQL('INSERT INTO ...');
     * } finally {
     *   await session.dispose(); // Stop logging
     * }
     *
     * // With migration formatting
     * const session = await provider.CreateSqlLogger('./migrations/changes.sql', {
     *   formatAsMigration: true,
     *   description: 'MetadataSync push operation'
     * });
     * ```
     */
    public async CreateSqlLogger(filePath: string, options?: SqlLoggingOptions): Promise<SqlLoggingSession> {
        const sessionId = uuidv4();
        const mjCoreSchema = this.ConfigData.MJCoreSchemaName;
        const dialect = this.getDialect();
        const session = new SqlLoggingSessionImpl(sessionId, filePath,
            {
                defaultSchemaName: mjCoreSchema,
                // Inject the platform's batch separator as the default so callers don't need to
                // hardcode 'GO'. Callers can still override by passing batchSeparator explicitly.
                batchSeparator: this.PlatformBatchSeparator || undefined,
                ...options
            },
            // Pass the platform dialect through so SQL emission (Flyway placeholder escaping etc.)
            // uses the right form for SQL Server vs. PostgreSQL. Falls back to the constructor's
            // default (SQLServerDialect) when a subclass hasn't overridden getDialect().
            dialect ?? undefined);

        // Initialize the session (create file, write header)
        await session.initialize();

        // Store in active sessions map
        this._sqlLoggingSessions.set(sessionId, session);

        // Return a proxy that handles cleanup on dispose
        return {
            id: session.id,
            filePath: session.filePath,
            startTime: session.startTime,
            get statementCount() {
                return session.statementCount;
            },
            options: session.options,
            dispose: async () => {
                await session.dispose();
                this._sqlLoggingSessions.delete(sessionId);
            },
        };
    }

    /**
     * Gets information about all active SQL logging sessions.
     * Useful for monitoring and debugging.
     *
     * @returns Array of session information objects
     */
    public GetActiveSqlLoggingSessions(): Array<{
        id: string;
        filePath: string;
        startTime: Date;
        statementCount: number;
        options: SqlLoggingOptions;
    }> {
        return Array.from(this._sqlLoggingSessions.values()).map((session) => ({
            id: session.id,
            filePath: session.filePath,
            startTime: session.startTime,
            statementCount: session.statementCount,
            options: session.options,
        }));
    }

    /**
     * Gets a specific SQL logging session by its ID.
     * Returns the session if found, or undefined if not found.
     *
     * @param sessionId - The unique identifier of the session to retrieve
     * @returns The SqlLoggingSession if found, undefined otherwise
     */
    public GetSqlLoggingSessionById(sessionId: string): SqlLoggingSession | undefined {
        return this._sqlLoggingSessions.get(sessionId);
    }

    /**
     * Disposes all active SQL logging sessions.
     * Useful for cleanup on provider shutdown.
     */
    public async DisposeAllSqlLoggingSessions(): Promise<void> {
        const disposePromises = Array.from(this._sqlLoggingSessions.values()).map((session) => session.dispose());
        await Promise.all(disposePromises);
        this._sqlLoggingSessions.clear();
    }

    /**
     * Internal method to log SQL statement to all active logging sessions.
     * This is called automatically by ExecuteSQL methods.
     * Protected so platform-specific providers can reference it (e.g., to bind as a callback).
     *
     * @param query - The SQL query being executed
     * @param parameters - Parameters for the query
     * @param description - Optional description for this operation
     * @param ignoreLogging - If true, this statement will not be logged
     * @param isMutation - Whether this is a data mutation operation
     * @param simpleSQLFallback - Optional simple SQL to use for loggers with logRecordChangeMetadata=false
     * @param contextUser - Optional user context for session filtering
     */
    protected async _logSqlStatement(
        query: string,
        parameters?: unknown,
        description?: string,
        ignoreLogging: boolean = false,
        isMutation: boolean = false,
        simpleSQLFallback?: string,
        contextUser?: UserInfo,
    ): Promise<void> {
        if (ignoreLogging || this._sqlLoggingSessions.size === 0) {
            return;
        }

        // Check if any session has verbose output enabled for debug logging
        const allSessions = Array.from(this._sqlLoggingSessions.values());
        const hasVerboseSession = allSessions.some(s => s.options.verboseOutput === true);

        if (hasVerboseSession) {
            console.log('=== SQL LOGGING DEBUG ===');
            console.log(`Query to log: ${query.substring(0, 100)}...`);
            console.log(`Context user email: ${contextUser?.Email || 'NOT_PROVIDED'}`);
            console.log(`Active sessions count: ${this._sqlLoggingSessions.size}`);

            console.log(`All sessions:`, allSessions.map(s => ({
                id: s.id,
                filterByUserId: s.options.filterByUserId,
                sessionName: s.options.sessionName
            })));
        }

        const filteredSessions = allSessions.filter((session) => {
            // If session has user filter, only log if contextUser matches AND contextUser is provided
            if (session.options.filterByUserId) {
                if (!contextUser?.Email) {
                    if (hasVerboseSession) {
                        console.log(`Session ${session.id}: Has user filter but no contextUser provided - SKIPPING`);
                    }
                    return false; // Don't log if filtering requested but no user context provided
                }
                const matches = UUIDsEqual(session.options.filterByUserId, contextUser.ID);
                if (hasVerboseSession) {
                    console.log(`Session ${session.id} filter check:`, {
                        filterByUserId: session.options.filterByUserId,
                        contextUserEmail: contextUser.Email,
                        matches: matches
                    });
                }
                return matches;
            }
            // No filter means log for all users (regardless of contextUser)
            if (hasVerboseSession) {
                console.log(`Session ${session.id} has no filter - including`);
            }
            return true;
        });

        if (hasVerboseSession) {
            console.log(`Sessions after filtering: ${filteredSessions.length}`);
        }

        const logPromises = filteredSessions.map((session) =>
            session.logSqlStatement(query, parameters, description, isMutation, simpleSQLFallback)
        );

        await Promise.all(logPromises);

        if (hasVerboseSession) {
            console.log('=== SQL LOGGING DEBUG END ===');
        }
    }

    /**
     * Static method to log SQL statements from external sources like transaction groups.
     * Gets the current provider instance from Metadata.Provider and delegates to the
     * instance _logSqlStatement method.
     *
     * @param query - The SQL query being executed
     * @param parameters - Parameters for the query
     * @param description - Optional description for this operation
     * @param isMutation - Whether this is a data mutation operation
     * @param simpleSQLFallback - Optional simple SQL to use for loggers with logRecordChangeMetadata=false
     * @param contextUser - Optional user context for session filtering
     */
    public static async LogSQLStatement(
        query: string,
        parameters?: unknown,
        description?: string,
        isMutation: boolean = false,
        simpleSQLFallback?: string,
        contextUser?: UserInfo,
    ): Promise<void> {
        // Get the current provider instance
        const provider = Metadata.Provider as GenericDatabaseProvider; // global-provider-ok: data provider implementation, owns its provider context
        if (provider && provider._sqlLoggingSessions.size > 0) {
            await provider._logSqlStatement(query, parameters, description, false, isMutation, simpleSQLFallback, contextUser);
        }
    }

    /**************************************************************************/
    // Entity Actions & AI Actions (Concrete Implementations)
    /**************************************************************************/

    /**
     * Returns AI actions configured for the given entity and timing.
     * Uses AIEngine metadata to find matching EntityAIAction records.
     */
    protected override GetEntityAIActions(entityInfo: EntityInfo, before: boolean): MJEntityAIActionEntity[] {
        return AIEngine.Instance.EntityAIActions.filter(
            (a) => UUIDsEqual(a.EntityID, entityInfo.ID) && a.TriggerEvent.toLowerCase().trim() === (before ? 'before save' : 'after save'),
        );
    }

    /**
     * Handles entity actions (non-AI) for save, delete, or validate operations.
     * Uses EntityActionEngineServer to discover and run active actions.
     */
    protected override async HandleEntityActions(
        entity: BaseEntity,
        baseType: 'save' | 'delete' | 'validate',
        before: boolean,
        user: UserInfo,
    ): Promise<ActionResult[]> {
        try {
            const engine = EntityActionEngineServer.Instance;
            await engine.Config(false, user);
            const newRecord = entity.IsSaved ? false : true;
            const baseTypeType = baseType === 'save' ? (newRecord ? 'Create' : 'Update') : 'Delete';
            const invocationType = baseType === 'validate' ? 'Validate' : before ? 'Before' + baseTypeType : 'After' + baseTypeType;
            const invocationTypeEntity = engine.InvocationTypes.find((i) => i.Name === invocationType);
            if (!invocationTypeEntity) {
                LogError(`Invocation Type ${invocationType} not found in metadata`);
                return [];
            }

            const activeActions = engine.GetActionsByEntityNameAndInvocationType(entity.EntityInfo.Name, invocationType, 'Active');
            const results: ActionResult[] = [];
            for (const a of activeActions) {
                const invocation = {
                    EntityAction: a,
                    EntityObject: entity,
                    InvocationType: invocationTypeEntity,
                    ContextUser: user,
                };
                LifecycleEntityInvocations.add(invocation);
                const result = await engine.RunEntityAction(invocation);
                results.push(result);
            }
            return results;
        } catch (e) {
            LogError(e);
            return [];
        }
    }

    /**
     * Handles Entity AI Actions for save or delete operations.
     *
     * For "before save" actions: blocks (awaits) until complete.
     * For "after save" actions: fires and forgets via QueueManager.
     *
     * Subclasses that manage transactions can override to defer after-save tasks
     * until after transaction commit (see SQLServerDataProvider).
     */
    protected override async HandleEntityAIActions(
        entity: BaseEntity,
        baseType: 'save' | 'delete',
        before: boolean,
        user: UserInfo,
    ): Promise<void> {
        try {
            if (baseType === 'delete') return; // delete not yet supported for AI actions

            await AIEngine.Instance.Config(false, user);

            const actions = this.GetEntityAIActions(entity.EntityInfo, before);
            if (actions && actions.length > 0) {
                const ai = AIEngine.Instance;
                for (let i = 0; i < actions.length; i++) {
                    const a = actions[i];
                    if ((a.TriggerEvent === 'before save' && before) || (a.TriggerEvent === 'after save' && !before)) {
                        const p: EntityAIActionParams = {
                            entityAIActionId: a.ID,
                            entityRecord: entity,
                            actionId: a.AIActionID,
                            modelId: a.AIModelID,
                        };
                        if (before) {
                            await ai.ExecuteEntityAIAction(p);
                        } else {
                            try {
                                this.EnqueueAfterSaveAIAction(p, user);
                            } catch (e) {
                                LogError(e instanceof Error ? e.message : String(e));
                            }
                        }
                    }
                }
            }
        } catch (e) {
            LogError(e);
        }
    }

    /**
     * Enqueues an after-save AI action for execution. By default, immediately adds
     * to QueueManager. Subclasses with transaction support can override to defer
     * until after transaction commit.
     */
    protected EnqueueAfterSaveAIAction(params: EntityAIActionParams, user: UserInfo): void {
        QueueManager.AddTask('Entity AI Action', params, null, user);
    }

    /**************************************************************************/
    // Save/Delete Lifecycle Hooks (Concrete Implementations)
    /**************************************************************************/

    protected override async OnValidateBeforeSave(entity: BaseEntity, user: UserInfo): Promise<string | null> {
        const validationResult = await this.HandleEntityActions(entity, 'validate', false, user);
        if (validationResult && validationResult.length > 0) {
            const message = validationResult
                .filter((v) => !v.Success)
                .map((v) => v.Message)
                .join('\n\n');
            if (message) return message;
        }
        return null;
    }

    protected override async OnBeforeSaveExecute(entity: BaseEntity, user: UserInfo, options: EntitySaveOptions, context: SaveContext): Promise<void> {
        if (options.SkipEntityActions !== true)
            await this.HandleEntityActions(entity, 'save', true, user);
        if (options.SkipEntityAIActions !== true)
            await this.HandleEntityAIActions(entity, 'save', true, user);

        // Flag geo sync needed in the SaveContext state bag.
        // Check: entity supports geocoding AND (new record OR any geo field was dirty)
        if (entity.EntityInfo.SupportsGeoCoding) {
            const needsGeoSync = context.IsNew || context.Fields.some(
                (f: SaveContextField) => f.WasDirty && f.FieldInfo.ExtendedType != null && GEO_EXTENDED_TYPES.has(f.FieldInfo.ExtendedType)
            );
            if (needsGeoSync) {
                context.State['geoSyncNeeded'] = true;
            }
        }
    }

    protected override OnAfterSaveExecute(entity: BaseEntity, user: UserInfo, options: EntitySaveOptions, _context: SaveContext): void {
        if (options.SkipEntityAIActions !== true)
            this.HandleEntityAIActions(entity, 'save', false, user); // NO AWAIT INTENTIONALLY
        if (options.SkipEntityActions !== true)
            this.HandleEntityActions(entity, 'save', false, user); // NO AWAIT INTENTIONALLY
    }

    protected override async OnSaveCompleted(entity: BaseEntity, saveSQLResult: SaveSQLResult, user: UserInfo, options: EntitySaveOptions, context: SaveContext): Promise<Record<string, unknown> | null> {
        const superPatches = await super.OnSaveCompleted(entity, saveSQLResult, user, options, context);

        // Build parallel post-save tasks — geocoding and ISA sibling propagation
        // are independent (write to RecordGeoCode and RecordChange respectively).
        let geoResult: GeocodeResult | null = null;

        // Geocoding: awaited so the SP result can be patched with fresh lat/lng
        const geoPromise = context.State['geoSyncNeeded']
            ? GeoCodeSyncService.Instance.SyncIfChanged(entity, user).catch(e => {
                const msg = e instanceof Error ? e.message : String(e);
                LogError(`GenericDatabaseProvider: Geo sync failed for ${entity.EntityInfo.Name}: ${msg}`);
                return null;
            })
            : null;

        // ISA sibling record-change propagation — when saving an overlapping-subtype entity,
        // propagate the record change to sibling branches so their change history stays in sync.
        const overlappingChangeData = saveSQLResult.extraData?.overlappingChangeData as
            | { changesJSON: string; changesDescription: string }
            | undefined;
        const siblingPromise = (
            overlappingChangeData &&
            entity.EntityInfo.AllowMultipleSubtypes &&
            entity.EntityInfo.TrackRecordChanges
        )
            ? this.PropagateRecordChangesToSiblings(
                entity.EntityInfo,
                overlappingChangeData,
                entity.PrimaryKey.Values(),
                user?.ID ?? '',
                options.ISAActiveChildEntityName,
                entity.ProviderTransaction ? { connectionSource: entity.ProviderTransaction } : undefined,
            )
            : null;

        // Await both in parallel
        if (geoPromise && siblingPromise) {
            [geoResult] = await Promise.all([geoPromise, siblingPromise]);
        } else if (geoPromise) {
            geoResult = await geoPromise;
        } else if (siblingPromise) {
            await siblingPromise;
        }

        // Build patches: merge super's patches with geocoding lat/lng if available.
        // These patch the SP result row before finalizeSave() loads it into the entity,
        // ensuring the entity object has fresh coordinates without a re-query.
        if (geoResult) {
            const geoPatches: Record<string, unknown> = {
                __mj_Latitude: geoResult.Latitude,
                __mj_Longitude: geoResult.Longitude,
            };
            return superPatches ? { ...superPatches, ...geoPatches } : geoPatches;
        }

        return superPatches;
    }

    /** Delete snapshots captured by {@link Delete}, keyed by the entity being deleted. */
    private readonly _deleteSnapshots = new WeakMap<BaseEntity, Record<string, unknown>>();

    /**
     * Deletes a record. When the entity has encrypted fields, the snapshot its delete Record Change
     * carries is captured here first, with those fields in their encrypted form, so a restore from
     * it gives the value back. `GenerateDeleteSQL` is synchronous, so the snapshot is handed to it
     * through {@link RecordChangeDeleteSnapshot}.
     */
    public override async Delete(entity: BaseEntity, options: EntityDeleteOptions, user: UserInfo): Promise<boolean> {
        const captured = await this.captureDeleteSnapshot(entity, options, user);
        try {
            return await super.Delete(entity, options, user);
        } finally {
            if (captured) this._deleteSnapshots.delete(entity);
        }
    }

    /** Stores the delete snapshot with encrypted fields in their encrypted form; true when it stored one. */
    private async captureDeleteSnapshot(entity: BaseEntity, options: EntityDeleteOptions | undefined, user: UserInfo): Promise<boolean> {
        if (!this.ShouldTrackRecordChanges(entity.EntityInfo) || options?.ReplayOnly === true) {
            return false;
        }
        if (!entity.IsSaved || entity.EntityInfo.EncryptedFields.length === 0) {
            return false;
        }
        this._deleteSnapshots.set(entity, await this.encryptSnapshotFields(entity.GetAll(true), entity, user));
        return true;
    }

    /**
     * A copy of `snapshot` with each encrypted field's clear value encrypted as a save stores it,
     * so a restore from the snapshot gives the value back. When encryption fails the clear values
     * stay in the copy, and the Record Change masks them.
     */
    private async encryptSnapshotFields(snapshot: Record<string, unknown>, entity: BaseEntity, user: UserInfo): Promise<Record<string, unknown>> {
        const fieldValues = new Map<EntityFieldInfo, unknown>();
        for (const f of entity.EntityInfo.EncryptedFields) {
            if (f.Name in snapshot) fieldValues.set(f, snapshot[f.Name]);
        }
        if (fieldValues.size === 0) {
            return snapshot;
        }
        try {
            await this.EncryptFieldValuesForSave(entity, fieldValues, user, false);
        } catch (e) {
            LogError(`Record Change snapshot of ${entity.EntityInfo.Name}: encrypted fields are masked because encryption failed: ${e instanceof Error ? e.message : String(e)}`);
            return snapshot;
        }
        const encrypted = { ...snapshot };
        for (const [f, v] of fieldValues) {
            encrypted[f.Name] = v;
        }
        return encrypted;
    }

    /**
     * The record snapshot a delete's Record Change carries: the snapshot {@link Delete} captured,
     * else `values` (the object's own values).
     */
    protected RecordChangeDeleteSnapshot(entity: BaseEntity, values: Record<string, unknown>): Record<string, unknown> {
        // Optional chaining: a provider built without running its constructor (a test host made
        // with Object.create) has no snapshot map, and then there is nothing captured.
        return this._deleteSnapshots?.get(entity) ?? values;
    }

    protected override async OnBeforeDeleteExecute(entity: BaseEntity, user: UserInfo, options: EntityDeleteOptions): Promise<void> {
        if (false === options?.SkipEntityActions)
            await this.HandleEntityActions(entity, 'delete', true, user);
        if (false === options?.SkipEntityAIActions)
            await this.HandleEntityAIActions(entity, 'delete', true, user);
    }

    protected override OnAfterDeleteExecute(entity: BaseEntity, user: UserInfo, options: EntityDeleteOptions): void {
        if (false === options?.SkipEntityActions)
            this.HandleEntityActions(entity, 'delete', false, user);
        if (false === options?.SkipEntityAIActions)
            this.HandleEntityAIActions(entity, 'delete', false, user);

        // Fire-and-forget: clean up RecordGeoCode rows for the deleted record
        if (entity.EntityInfo.SupportsGeoCoding) {
            this.cleanupGeoCodesForDeletedRecord(entity, user).catch(e => {
                const msg = e instanceof Error ? e.message : String(e);
                LogError(`GenericDatabaseProvider: Geo cleanup failed for deleted ${entity.EntityInfo.Name}: ${msg}`);
            });
        }
    }

    /**
     * Delete RecordGeoCode rows associated with a deleted entity record.
     */
    private async cleanupGeoCodesForDeletedRecord(entity: BaseEntity, contextUser: UserInfo): Promise<void> {
        const pkPairs = entity.PrimaryKey.KeyValuePairs;
        const recordId = pkPairs.length === 1
            ? String(pkPairs[0].Value)
            : pkPairs.map(pk => String(pk.Value)).join('||');

        const rv = new RunView();
        const result = await rv.RunView({
            EntityName: 'MJ: Record Geo Codes',
            ExtraFilter: `EntityID='${entity.EntityInfo.ID}' AND RecordID='${EscapeSQLString(recordId)}'`,
            ResultType: 'entity_object'
        }, contextUser);

        if (result.Success && result.Results.length > 0) {
            for (const row of result.Results) {
                const geoRecord = row as unknown as BaseEntity;
                const deleted = await geoRecord.Delete();
                if (!deleted) {
                    LogError(`GenericDatabaseProvider: Failed to delete orphaned RecordGeoCode: ${geoRecord.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
            }
        }
    }

    /**************************************************************************/
    // PostProcessRows — Datetime Adjustment + Encryption Decryption
    /**************************************************************************/

    /**
     * Post-processes rows: first applies platform-specific datetime adjustments
     * via the virtual `AdjustDatetimeFields` hook, then handles field-level
     * decryption for encrypted fields.
     *
     * Subclasses should NOT override this method. Instead, override
     * `AdjustDatetimeFields` for platform-specific datetime corrections.
     */
    protected override async PostProcessRows(
        rows: Record<string, unknown>[],
        entityInfo: EntityInfo,
        user: UserInfo,
        options?: { ReadStoredRecordChangePayloads?: boolean },
    ): Promise<Record<string, unknown>[]> {
        if (!rows || rows.length === 0) return rows;
        if (IsRecordChangesEntity(entityInfo) && !options?.ReadStoredRecordChangePayloads) {
            rows = rows.map((row) => MaskRecordChangePayload(row, (id) => this.EntityByID(id)));
        }

        // Step 1: Platform-specific datetime adjustment (virtual hook).
        // SKIP for external entities: AdjustDatetimeFields applies THIS provider's platform correction
        // (e.g. SQL Server appends 'Z' to compensate for how tedious marshals datetimes from the LOCAL
        // MJ database). External rows come from a different engine whose own driver already normalized
        // datetimes to proper Date objects — re-applying the local correction would double-shift them.
        const datetimeFields = entityInfo.DatetimeFields; // memoized on EntityInfo (was Fields.filter per query)
        let processedRows: Record<string, unknown>[] = rows;
        if (datetimeFields.length > 0 && !entityInfo.ExternalDataSourceID) {
            processedRows = await this.AdjustDatetimeFields(processedRows, datetimeFields, entityInfo);
        }

        // Step 2: Encryption decryption
        const encryptedFields = entityInfo.Fields.filter((field) => field.Encrypt && field.EncryptionKeyID);
        if (encryptedFields.length === 0) return processedRows;

        const encryptionEngine = EncryptionEngine.Instance;
        await encryptionEngine.Config(false, user);

        return Promise.all(processedRows.map(async (row) => {
            const processedRow = { ...row };

            for (const field of encryptedFields) {
                const fieldValue = processedRow[field.Name];
                if (fieldValue === null || fieldValue === undefined || fieldValue === '') continue;

                const keyMarker = field.EncryptionKeyID ? encryptionEngine.GetKeyByID(field.EncryptionKeyID)?.Marker : undefined;
                if (typeof fieldValue === 'string' && encryptionEngine.IsEncrypted(fieldValue, keyMarker)) {
                    try {
                        const decryptedValue = await encryptionEngine.Decrypt(fieldValue, user);
                        processedRow[field.Name] = decryptedValue;
                    } catch (decryptError) {
                        const message = decryptError instanceof Error ? decryptError.message : String(decryptError);
                        LogError(
                            `Failed to decrypt field "${field.Name}" on entity "${entityInfo.Name}": ${message}. ` +
                            'The encrypted value will be returned unchanged.'
                        );
                    }
                }
            }

            return processedRow;
        }));
    }

    /**************************************************************************/
    // PreProcessFieldsForSave — Field-Level Encryption Before Save
    /**************************************************************************/

    /**
     * Encrypts field values before saving to the database.
     *
     * This method handles field-level encryption for any entity with encrypted fields.
     * It is called by platform-specific providers (SQL Server, PostgreSQL) before
     * building their SQL parameters, ensuring encryption is handled generically.
     *
     * For each field marked with `Encrypt=true`:
     * - If `EncryptionKeyID` is null → throws an error (misconfiguration)
     * - If value is null/undefined → skips (nothing to encrypt)
     * - If value is the masked placeholder (`ENCRYPTED_SENTINEL`) → an update leaves the
     *   stored value in place (the field is removed from the map) and a create stores null
     * - If value is already encrypted → skips (prevents double-encryption)
     * - Otherwise → encrypts the value using the configured key
     *
     * @param entity The entity being saved
     * @param fieldValues Map of field info to current values — values are mutated in-place
     * @param contextUser User context for encryption operations
     * @param isNew True for a create; defaults to whether the entity is not yet saved
     * @throws Error if a field is marked for encryption but has no EncryptionKeyID configured
     * @throws Error if encryption fails (to prevent storing unencrypted sensitive data)
     */
    protected async EncryptFieldValuesForSave(
        entity: BaseEntity,
        fieldValues: Map<EntityFieldInfo, unknown>,
        contextUser?: UserInfo,
        isNew: boolean = !entity.IsSaved
    ): Promise<void> {
        // Lazy-load encryption engine only when needed
        let encryptionEngine: EncryptionEngine | null = null;

        for (const [field, value] of fieldValues) {
            if (!field.Encrypt) continue;

            // SECURITY: If field is marked for encryption but has no key, refuse to save.
            // This prevents silent storage of cleartext data in fields intended to be encrypted.
            if (!field.EncryptionKeyID) {
                throw new Error(
                    `Field "${field.Name}" on entity "${entity.EntityInfo.Name}" is marked for encryption ` +
                    `(Encrypt=true) but has no EncryptionKeyID configured. ` +
                    `Cannot save — refusing to store sensitive data without encryption. ` +
                    `Configure an encryption key for this field in the EntityField metadata.`
                );
            }

            if (value === null || value === undefined) continue;

            if (typeof value === 'string' && IsEncryptedSentinel(value)) {
                this.dropMaskedPlaceholder(fieldValues, field, isNew);
                continue;
            }

            // Lazy-load encryption engine on first encrypted field
            if (!encryptionEngine) {
                encryptionEngine = EncryptionEngine.Instance;
                await encryptionEngine.Config(false, contextUser);
            }

            // Only encrypt if the value is not already encrypted
            // This handles cases where values may already be encrypted (e.g., re-save scenarios)
            const keyMarker = encryptionEngine.GetKeyByID(field.EncryptionKeyID)?.Marker;
            if (!encryptionEngine.IsEncrypted(value, keyMarker)) {
                try {
                    const stringValue = typeof value === 'string' ? value : JSON.stringify(value);
                    const encryptedValue = await encryptionEngine.Encrypt(stringValue, field.EncryptionKeyID, contextUser);
                    fieldValues.set(field, encryptedValue);
                } catch (encryptError) {
                    // SECURITY: Never store unencrypted data in an encrypted field.
                    // Log the detailed error server-side for operators, but throw a
                    // generic message to prevent leaking infrastructure details
                    // (env var names, config paths, vault URLs) to API consumers.
                    const detail = encryptError instanceof Error ? encryptError.message : String(encryptError);
                    LogError(
                        `Encryption failed for field "${field.Name}" on entity "${entity.EntityInfo.Name}": ${detail}`
                    );
                    throw new Error(
                        `Failed to encrypt field "${field.Name}" on entity "${entity.EntityInfo.Name}". ` +
                        'The save operation has been aborted to prevent storing unencrypted sensitive data. ' +
                        'Check server logs for details.'
                    );
                }
            }
        }
    }

    /**
     * Keeps the masked placeholder out of the database: an update omits the field so the stored
     * value stays, and a create stores null.
     */
    private dropMaskedPlaceholder(fieldValues: Map<EntityFieldInfo, unknown>, field: EntityFieldInfo, isNew: boolean): void {
        if (isNew) {
            fieldValues.set(field, null);
        } else {
            fieldValues.delete(field);
        }
    }

    /**
     * Virtual hook for platform-specific datetime field adjustments.
     * Default implementation is a no-op (returns rows unchanged).
     *
     * SQL Server overrides this to correct datetime2/datetimeoffset/datetime
     * timezone interpretation issues in the mssql driver.
     * PostgreSQL does NOT need to override — PG timestamp types are timezone-aware natively.
     *
     * @param rows The data rows to process
     * @param datetimeFields Entity fields with TSType === Date
     * @param entityInfo The entity metadata
     * @returns The rows with datetime fields adjusted (or unchanged for default)
     */
    protected async AdjustDatetimeFields(
        rows: Record<string, unknown>[],
        datetimeFields: EntityFieldInfo[],
        entityInfo: EntityInfo,
    ): Promise<Record<string, unknown>[]> {
        return rows; // No-op by default — PG timestamps don't need adjustment
    }

    /**************************************************************************/
    // ExecuteSQLBatch — Default Batch Execution (Parallel Individual Queries)
    /**************************************************************************/

    /**
     * Executes multiple SQL queries and returns an array of result arrays, one per query.
     *
     * The default implementation runs queries in parallel using `Promise.all(ExecuteSQL(...))`.
     * Platform-specific providers can override for true multi-result-set batching:
     * - SQL Server: concatenates queries and uses a single mssql request with multiple recordsets
     * - PostgreSQL: could use pg pipeline or simple parallel execution
     *
     * @param queries Array of SQL query strings to execute
     * @param parameters Optional array of parameter arrays, one per query
     * @param options Optional batch execution options
     * @param contextUser Optional user context for logging/filtering
     * @returns Array of result arrays, one for each query
     */
    public async ExecuteSQLBatch(
        queries: string[],
        parameters?: unknown[][],
        options?: ExecuteSQLBatchOptions,
        contextUser?: UserInfo,
    ): Promise<Record<string, unknown>[][]> {
        const execOptions: ExecuteSQLOptions | undefined = options ? {
            description: options.description,
            ignoreLogging: options.ignoreLogging,
            isMutation: options.isMutation,
            ignoreAmbientTransaction: options.ignoreAmbientTransaction,
        } : undefined;

        const promises = queries.map((query, index) => {
            const queryParams = parameters?.[index];
            return this.ExecuteSQL<Record<string, unknown>>(query, queryParams, execOptions, contextUser);
        });

        return Promise.all(promises);
    }

    /**************************************************************************/
    // RenderViewWhereClause — View Template Rendering
    /**************************************************************************/

    /**************************************************************************/
    // InternalRunView — Shared View Execution Engine
    /**************************************************************************/

    /**
     * Returns the SQLDialect instance for this provider's platform.
     * Subclasses override to return the appropriate dialect (e.g. SQLServerDialect, PostgreSQLDialect).
     * Used by `PlatformBatchSeparator` to retrieve the correct batch separator token via
     * `@memberjunction/sql-dialect` rather than hardcoding platform strings.
     */
    protected getDialect(): SQLDialect | null {
        return null;
    }

    /**
     * Detects infrastructure-level connection errors (timeout, refused, pool closed)
     * as opposed to query-level errors (bad SQL, constraint violations).
     * Delegates to the dialect's driver-specific error classification, with a
     * fallback for POOL_CLOSED errors thrown by our own code.
     */
    protected isConnectionError(e: unknown): boolean {
        // Dialect-specific check (mssql ConnectionError, pg network codes, etc.)
        if (this.getDialect()?.IsConnectionError(e)) return true;

        // Our own pool-closed errors are not dialect-specific
        if (e instanceof Error) {
            const code = (e as { code?: string }).code ?? '';
            if (code === 'POOL_CLOSED') return true;
        }

        return false;
    }

    /**
     * Returns the batch separator token for the underlying database platform by delegating to
     * the SQLDialect instance returned by `getDialect()`.
     * SQL Server → `'GO'`, PostgreSQL → `''` (no separator needed).
     * Auto-injected as the default `batchSeparator` in `CreateSqlLogger`.
     */
    protected get PlatformBatchSeparator(): string {
        return this.getDialect()?.BatchSeparator() ?? '';
    }

    /**
     * Maximum number of parameters a CRUD stored procedure (`spCreate*`/`spUpdate*`/`spDelete*`)
     * may declare on this database platform before CodeGen must emit a JSON-arg shape instead.
     *
     * - SQL Server: `Infinity` — SS supports up to 2,100 parameters per procedure, far beyond
     *   any realistic CRUD sproc.
     * - PostgreSQL: `90` — PG's hard `FUNC_MAX_ARGS` ceiling is 100 (compiled into the server,
     *   not configurable on managed services like RDS/Aurora). 90 leaves headroom for column
     *   adds without flipping sproc shape unexpectedly.
     *
     * Used by the shared `useJsonArgShape` predicate (CodeGen + provider call-site) to decide
     * whether a given sproc should emit as typed-args + `_Clear` companions (today's shape) or
     * as a single-JSONB-arg sproc with key-presence tri-state semantics. See
     * [plans/json-arg-crud-sprocs.md](../../../plans/json-arg-crud-sprocs.md) and GitHub
     * issue #2552.
     */
    public get ProcedureParamLimit(): number {
        return Infinity;
    }

    /**
     * Returns true when CRUD sproc generation and call-construction for the
     * given entity + sproc verb should use a single JSON-arg shape (instead of
     * typed args + `_Clear` companions).
     *
     * Convenience wrapper around the pure `useJsonArgShape` helper, applying
     * this provider's `ProcedureParamLimit`. CodeGen and runtime call-sites
     * can invoke this via the provider instance to keep sproc emit and sproc
     * invocation in lockstep.
     */
    public UseJsonArgShape(entity: EntityInfo, sprocType: CRUDSprocType): boolean {
        return useJsonArgShape(entity, sprocType, this.ProcedureParamLimit);
    }

    /**************************************************************************/
    // GenerateSaveSQL — Concrete Dialect-Driven Save Builder
    /**************************************************************************/

    /**
     * Per-field value transform applied before encryption + rendering. Each
     * provider owns its type-coercion rules:
     *
     * - SQL Server: `datetimeoffset → ISO string`; non-PK `uniqueidentifier`
     *   with `()` function-literal → `skip` (let DB default fire).
     * - PostgreSQL: `gen_random_uuid()`/`uuid_generate_v4()` → fresh UUID;
     *   `NOW()`/`CURRENT_TIMESTAMP` → `null` (let DB default fire); bool /
     *   binary / Date pass-throughs handled here.
     *
     * Returns `{ kind: 'use', value }` to bind the (possibly transformed)
     * value, or `{ kind: 'skip' }` to omit the field entirely.
     *
     * Runs in `GenerateSaveSQL` *before* `EncryptFieldValuesForSave` and
     * *before* `RenderSaveCallBinding`.
     */
    protected abstract CoerceSaveFieldValue(
        field: EntityFieldInfo,
        value: unknown,
        isUpdate: boolean,
    ): SaveCoercedValue;

    /**
     * Renders the dialect-specific parameter binding for a save call.
     * Returns a discriminated `SaveCallBinding` the orchestrator treats as
     * opaque — the same provider's `WrapSaveCallForResult` /
     * `WrapSaveCallWithRecordChange` pattern-match the variant.
     *
     * `fieldValues` is the post-coercion, post-encryption map from
     * `GenerateSaveSQL`. Iteration order matters for PostgreSQL positional
     * binding — Map iteration follows insertion order, which the
     * orchestrator preserves.
     */
    protected abstract RenderSaveCallBinding(
        entity: BaseEntity,
        fieldValues: Map<EntityFieldInfo, unknown>,
        isUpdate: boolean,
        spName: string,
    ): SaveCallBinding;

    /**
     * Wraps the bare SP-call binding with the dialect's result-capture
     * pattern. SQL Server emits `DECLARE @ResultTable + INSERT INTO @ResultTable EXEC + SELECT * FROM @ResultTable`;
     * PostgreSQL emits the bare `SELECT * FROM schema."fn"(...)`.
     */
    protected abstract WrapSaveCallForResult(
        binding: SaveCallBinding,
        entity: BaseEntity,
        spName: string,
    ): SaveSQLFragment;

    /**
     * Wraps an already-result-captured save SQL with the dialect's
     * record-change emission. SQL Server inlines `EXEC spCreateRecordChange_Internal`
     * after the result table; PostgreSQL emits a CTE chain with
     * `INSERT INTO "RecordChange" ... RETURNING`.
     *
     * Orchestrator only calls this when `ShouldTrackRecordChanges` is true
     * and `BuildRecordChangePayload` returned a non-null payload.
     */
    protected abstract WrapSaveCallWithRecordChange(
        saveSQL: SaveSQLFragment,
        binding: SaveCallBinding,
        payload: RecordChangePayload,
        entity: BaseEntity,
    ): SaveSQLFragment;

    /**
     * Concrete implementation of the abstract save-SQL builder defined on
     * `DatabaseProviderBase`. Iterates fields via the single `IsSPParameter`
     * predicate, applies provider-specific value coercion, encrypts, then
     * delegates parameter binding, result-capture wrapping, and record-change
     * wrapping to abstract hooks the provider subclass implements.
     *
     * See `plans/sp-save-builder-generic-layer-refactor.md` (rev 4) for
     * the design and the rev-3 lesson that motivated this shape.
     */
    protected override async GenerateSaveSQL(
        entity: BaseEntity,
        isNew: boolean,
        user: UserInfo,
    ): Promise<SaveSQLResult> {
        const isUpdate = !isNew;
        const spName = this.GetCreateUpdateSPName(entity, isNew);

        // 1. Iterate fields, apply IsSPParameter + PK rules, coerce values.
        const fieldValueMap = new Map<EntityFieldInfo, unknown>();
        for (const f of entity.EntityInfo.Fields) {
            if (!f.IsSPParameter(isUpdate)) continue;

            // PK-on-UPDATE: SP signature includes the PK, but the provider's
            // binding renderer tail-appends it from `entity.PrimaryKey.KeyValuePairs`
            // to avoid duplicate DECLARE/SET. Skip here.
            if (isUpdate && f.IsPrimaryKey) continue;

            // Resolve the EntityField instance once and read its Value directly. This is a
            // framework-internal read for SQL parameter building, so it deliberately bypasses
            // entity.Get(), which would assert active status (deprecation warning / disabled throw)
            // for what is NOT user use of the field. (EntityField.Value itself never asserts.)
            const theField = entity.GetFieldByName(f.Name);
            const rawValue = theField?.Value;

            // PK-on-CREATE with no explicit value: omit so the SP default fires.
            const isPKOnCreate = !isUpdate && f.IsPrimaryKey && !f.AutoIncrement;
            if (isPKOnCreate && (rawValue === null || rawValue === undefined)) continue;

            const coerced = this.CoerceSaveFieldValue(f, rawValue, isUpdate);
            if (coerced.kind === 'skip') continue;
            fieldValueMap.set(f, coerced.value);
        }

        // 2. Encrypt — between coercion and rendering, mutates the map in place.
        await this.EncryptFieldValuesForSave(entity, fieldValueMap, user, isNew);

        // 3. Render the provider-specific binding.
        const binding = this.RenderSaveCallBinding(entity, fieldValueMap, isUpdate, spName);

        // 4. Wrap with result capture. This is the "no-record-change" save
        //    shape; we also keep it as simpleSQL so consumers (e.g.
        //    DatabaseProviderBase's `simpleSQLFallback` flow) have a
        //    record-change-free form to fall back to.
        const baseSaveSQL = this.WrapSaveCallForResult(binding, entity, spName);
        let saveSQL = baseSaveSQL;
        const simpleSQL = baseSaveSQL.sql;

        // 5. Optionally wrap with record-change emission.
        let overlappingChangeData: { changesJSON: string; changesDescription: string } | undefined;
        if (this.ShouldTrackRecordChanges(entity.EntityInfo)) {
            const newData = entity.GetAll(false);
            const oldData = isUpdate ? entity.GetAll(true) : null;

            // ISA propagation hook: capture the diff for SS subtype propagation.
            // Returned via `extraData` so the SS subclass can consume it without re-diffing.
            if (isUpdate && oldData) {
                const diffChanges = this.DiffObjects(oldData, newData, entity.EntityInfo, "'");
                if (diffChanges && Object.keys(diffChanges).length > 0) {
                    overlappingChangeData = {
                        changesJSON: JSON.stringify(diffChanges),
                        changesDescription: this.CreateUserDescriptionOfChanges(diffChanges),
                    };
                }
            }

            const payload = this.BuildRecordChangePayload(
                newData,
                oldData,
                '',
                entity.EntityInfo,
                isNew ? 'Create' : 'Update',
                user,
                entity.RestoreContext,
                "'",
            );
            if (payload) {
                saveSQL = this.WrapSaveCallWithRecordChange(saveSQL, binding, payload, entity);
            }
        }

        const result: SaveSQLResult = {
            fullSQL: saveSQL.sql,
            simpleSQL,
            parameters: saveSQL.parameters ?? null,
        };
        if (overlappingChangeData) {
            (result as unknown as { extraData: Record<string, unknown> }).extraData = { overlappingChangeData };
        }
        return result;
    }

    /**
     * Builds a platform-specific pagination clause.
     * SQL Server: `OFFSET X ROWS FETCH NEXT Y ROWS ONLY`
     * PostgreSQL: `LIMIT Y OFFSET X`
     */
    protected abstract BuildPaginationSQL(maxRows: number, startRow: number): string;

    /**
     * Builds a platform-specific TOP/LIMIT clause for non-paginated row limits.
     * SQL Server: `TOP N`; PostgreSQL returns empty (uses LIMIT via BuildPaginationSQL).
     * Default: returns empty string. SQL Server overrides.
     */
    protected BuildTopClause(_maxRows: number): string {
        return '';
    }

    /**
     * Builds a platform-specific non-paginated row limit clause appended at end of query.
     * SQL Server: returns '' (already handled by TOP in SELECT clause).
     * PostgreSQL: returns `LIMIT N`.
     * Default: returns empty string. PG overrides.
     */
    protected BuildNonPaginatedLimitSQL(_maxRows: number): string {
        return '';
    }

    /**
     * Builds the `SELECT COUNT(*) AS TotalRowCount FROM ...` SQL used to compute the total
     * row count for paginated views. Returns `null` when the view isn't row-limited (no count
     * query needed).
     *
     * Two PG-parity details this method encapsulates — both caught real regressions:
     *
     * 1. **When to emit the count query.** Returns non-null whenever rows are being limited
     *    — either explicit pagination or MaxRows/UserViewMaxRows. Earlier code keyed off
     *    `topSQL.length > 0`, which was SQL-Server-specific: PG's `BuildTopClause` returns
     *    empty (PG uses `LIMIT` appended at end via `BuildNonPaginatedLimitSQL`, not `TOP`
     *    in the SELECT). So the old condition missed every PG case where MaxRows was set
     *    without explicit StartRow — Explorer's Entity list was one such case and showed
     *    "100 of 100" (no pagination) instead of "100 of 299".
     *
     * 2. **Quote the alias via `QuoteIdentifier`.** PostgreSQL folds unquoted column aliases
     *    to lowercase, so `AS TotalRowCount` returns a row keyed `totalrowcount` on PG. The
     *    caller reads `countResult[0].TotalRowCount` (PascalCase) and gets `undefined` — the
     *    count falls back to `retData.length` (the page size), so pagination breaks silently.
     *    SQL Server is case-insensitive so it worked unquoted there. Quoting via
     *    `QuoteIdentifier` produces `"TotalRowCount"` on PG and `[TotalRowCount]` on SQL
     *    Server — both preserve case.
     */
    protected BuildTotalRowCountSQL(
        entityInfo: EntityInfo,
        usingPagination: boolean,
        maxRowsForQuery: number
    ): string | null {
        const rowsAreLimited = usingPagination || maxRowsForQuery > 0;
        if (!rowsAreLimited) return null;
        return `SELECT COUNT(*) AS ${this.QuoteIdentifier('TotalRowCount')} FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseView)}`;
    }

    /**
     * Validates that the entity and RunViewParams are compatible with keyset (AfterKey) pagination,
     * then returns the SQL predicate (`<pk> > 'value'` or `<pk> < 'value'`) and the resolved
     * order-by direction.
     *
     * See {@link AfterKeyNotSupportedError} for the validation rules and {@link RunViewParams.AfterKey}
     * for the API contract.
     *
     * @throws AfterKeyNotSupportedError on validation failure
     */
    protected BuildKeysetSeekClause(
        entityInfo: EntityInfo,
        params: RunViewParams
    ): { seekPredicate: string; direction: 'ASC' | 'DESC'; pkColumnName: string } {
        const afterKey = params.AfterKey!;

        // 1. Single-column PK requirement
        const pkFields = entityInfo.PrimaryKeys;
        if (!pkFields || pkFields.length === 0) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'CompositePK',
                `AfterKey requires a primary key on entity "${entityInfo.Name}", but none is defined.`
            );
        }
        if (pkFields.length > 1) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'CompositePK',
                `AfterKey requires a single-column primary key. Entity "${entityInfo.Name}" has a composite PK (${pkFields.length} columns: ${pkFields.map(f => f.Name).join(', ')}). Use StartRow-based pagination for composite-PK entities, or restructure the workload.`
            );
        }
        const pkField = pkFields[0];

        // 2. Orderable PK type
        if (!IsKeysetPaginationOrderableType(pkField.Type)) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'UnsupportedPKType',
                `AfterKey is not supported for entity "${entityInfo.Name}" because its PK column "${pkField.Name}" has type "${pkField.Type}", which is not in the keyset-orderable allowlist.`
            );
        }

        // 3. StartRow conflict
        if (params.StartRow !== undefined && params.StartRow > 0) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'StartRowConflict',
                `AfterKey cannot be combined with StartRow > 0. Use one or the other.`
            );
        }

        // 4. AfterKey shape — must contain exactly one key matching the PK column
        const pairs = afterKey.KeyValuePairs ?? [];
        if (pairs.length !== 1) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'AfterKeyShape',
                `AfterKey must contain exactly one key/value pair matching the entity's PK column "${pkField.Name}". Got ${pairs.length} pairs.`
            );
        }
        const pair = pairs[0];
        if (pair.FieldName?.toLowerCase().trim() !== pkField.Name.toLowerCase().trim()) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'AfterKeyShape',
                `AfterKey key name "${pair.FieldName}" does not match the entity's PK column "${pkField.Name}".`
            );
        }
        if (pair.Value === null || pair.Value === undefined || pair.Value === '') {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'AfterKeyShape',
                `AfterKey value for "${pkField.Name}" is null/empty. To request the first page, omit AfterKey entirely.`
            );
        }

        // 5. OrderBy compatibility — must be empty, or reference only the PK column
        let direction: 'ASC' | 'DESC' = 'ASC';
        const rawOrderBy = (params.OrderBy as string | undefined)?.trim() ?? '';
        if (rawOrderBy.length > 0) {
            // Accept: "ID", "ID ASC", "ID DESC", "[ID]", "[ID] DESC", '"ID"', etc.
            // Strip quoting characters and split on whitespace.
            const stripped = rawOrderBy.replace(/[\[\]"`]/g, '').trim();
            const tokens = stripped.split(/\s+/);
            const colName = tokens[0]?.trim();
            const dirToken = tokens[1]?.toUpperCase().trim();
            if (!colName || colName.toLowerCase() !== pkField.Name.toLowerCase()) {
                throw new AfterKeyNotSupportedError(
                    entityInfo.Name, 'IncompatibleOrderBy',
                    `When AfterKey is set, OrderBy must reference only the PK column "${pkField.Name}". Got "${rawOrderBy}".`
                );
            }
            if (tokens.length > 2 || (dirToken && dirToken !== 'ASC' && dirToken !== 'DESC')) {
                throw new AfterKeyNotSupportedError(
                    entityInfo.Name, 'IncompatibleOrderBy',
                    `When AfterKey is set, OrderBy may only specify a direction (ASC/DESC). Got "${rawOrderBy}".`
                );
            }
            if (dirToken === 'DESC') direction = 'DESC';
        }

        // 6. Build the seek predicate. Comparison operator depends on direction.
        const op = direction === 'ASC' ? '>' : '<';
        const pkColumnName = this.QuoteIdentifier(pkField.Name);
        const literalValue = this.formatKeysetSeekValue(pair.Value, pkField.Type);
        const seekPredicate = `${pkColumnName} ${op} ${literalValue}`;

        return { seekPredicate, direction, pkColumnName };
    }

    /**
     * Formats a CompositeKey value as a SQL literal for use in a keyset seek predicate.
     *
     * This bypasses parameter binding because the entire WHERE clause is built as a string
     * elsewhere in this provider (consistent with ExtraFilter / OrderBy handling). The seek
     * value comes from server-side application code, not raw user input — but we still type-
     * check and escape to defend against any caller passing a tainted value.
     *
     * Strategy:
     * - UUID types: validate strict UUID format, wrap in single quotes
     * - Numeric types: validate finite number, output bare
     * - Boolean: output 0/1 (SQL Server) or TRUE/FALSE (caller can override if needed)
     * - Date/time types: validate ISO-ish string, wrap in single quotes
     * - String types: escape single quotes by doubling, wrap in single quotes
     *
     * @throws AfterKeyNotSupportedError if the value fails type-specific validation
     */
    protected formatKeysetSeekValue(value: unknown, sqlType: string): string {
        const t = (sqlType || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
        const asStr = String(value);

        // UUIDs — validate format strictly
        if (t === 'uniqueidentifier' || t === 'uuid') {
            const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
            if (!uuidPattern.test(asStr)) {
                throw new AfterKeyNotSupportedError(
                    '', 'AfterKeyShape',
                    `AfterKey value "${asStr}" is not a valid UUID for ${sqlType} primary key.`
                );
            }
            return `'${asStr}'`;
        }

        // Numeric types
        const numericTypes = new Set([
            'int', 'bigint', 'smallint', 'tinyint', 'integer', 'bigserial', 'serial',
            'decimal', 'numeric', 'money', 'smallmoney', 'float', 'real', 'double precision'
        ]);
        if (numericTypes.has(t)) {
            const n = typeof value === 'number' ? value : Number(asStr);
            if (!Number.isFinite(n)) {
                throw new AfterKeyNotSupportedError(
                    '', 'AfterKeyShape',
                    `AfterKey value "${asStr}" is not a valid numeric value for ${sqlType} primary key.`
                );
            }
            return String(n);
        }

        // Boolean / bit
        if (t === 'bit' || t === 'boolean') {
            const v = value === true || asStr === 'true' || asStr === '1';
            return v ? '1' : '0';
        }

        // Date / time — accept anything ISO-ish; quote and escape single quotes
        const dateTypes = new Set([
            'date', 'datetime', 'datetime2', 'datetimeoffset', 'smalldatetime', 'time',
            'timestamp', 'timestamp with time zone', 'timestamp without time zone'
        ]);
        if (dateTypes.has(t)) {
            const escaped = asStr.replace(/'/g, "''");
            // Reject anything containing semicolons or comment markers as a defense-in-depth check
            if (/;|--|\/\*|\*\//.test(escaped)) {
                throw new AfterKeyNotSupportedError(
                    '', 'AfterKeyShape',
                    `AfterKey value for ${sqlType} primary key contains disallowed characters.`
                );
            }
            return `'${escaped}'`;
        }

        // String types (default)
        const escaped = asStr.replace(/'/g, "''");
        if (/;|--|\/\*|\*\//.test(escaped)) {
            throw new AfterKeyNotSupportedError(
                '', 'AfterKeyShape',
                `AfterKey value contains disallowed characters.`
            );
        }
        return `'${escaped}'`;
    }

    /**
     * Transforms a user-provided SQL clause (ExtraFilter, OrderBy, etc.) for platform compatibility.
     * PostgreSQL overrides to quote mixed-case identifiers and convert bracket notation.
     * Default: returns the clause unchanged.
     */
    protected TransformExternalSQLClause(clause: string, _entityInfo: EntityInfo): string {
        return clause;
    }

    /**
     * Throws unless a caller-supplied WHERE piece (ExtraFilter, OverrideExcludeFilter, a stored view
     * WhereClause) stays inside the parentheses this provider puts around it, read with this
     * provider's SQL dialect (see `IsBalancedSQLFragment`). The pieces are ANDed with row-level
     * security, which also carries guest scope; a piece that closes its parentheses early, such as
     * `1=1) OR (1=1`, would leave those filters on one side of an OR the caller controls.
     */
    protected AssertClauseBalanced(clause: string, label: string, options?: BalancedFragmentOptions): void {
        const check = IsBalancedSQLFragment(clause, this.Dialect, options);
        if (!check.IsBalanced) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: ${check.Reason}`));
        }
    }

    /**
     * Applies {@link TransformExternalSQLClause} to a caller's ExtraFilter and checks the result with
     * {@link AssertClauseBalanced}. When the transform changes the text and the filter is a chain of
     * top-level AND terms, each term is transformed, checked and parenthesized on its own. A
     * PreRunView hook that ANDs a server predicate (such as tenant scope) onto the caller's filter
     * runs before this transform, so a rewrite that changes the caller's term cannot reach the
     * hook's term.
     */
    protected PrepareExtraFilterSQL(extraFilter: string, entityInfo: EntityInfo): string {
        if (!extraFilter) return '';
        const transformed = this.TransformExternalSQLClause(extraFilter, entityInfo);
        const terms = transformed === extraFilter ? null : SplitTopLevelAndTerms(extraFilter, this.Dialect);
        if (!terms || terms.length < 2) {
            this.AssertClauseBalanced(transformed, 'ExtraFilter');
            return transformed;
        }
        return terms
            .map((term) => {
                const termSQL = this.TransformExternalSQLClause(term.trim(), entityInfo);
                this.AssertClauseBalanced(termSQL, 'ExtraFilter');
                return `(${termSQL})`;
            })
            .join(' AND ');
    }

    /**
     * Optionally wraps a view query with user view run logging.
     * SQL Server overrides to use spCreateUserViewRunWithDetail.
     * Default: returns null (no view run logging).
     */
    protected async executeSQLForUserViewRunLogging(
        _viewId: number,
        _entityBaseView: string,
        _whereSQL: string,
        _orderBySQL: string,
        _user: UserInfo,
    ): Promise<{ executeViewSQL: string; runID: string } | null> {
        return null;
    }

    /**
     * Shared InternalRunView implementation.
     * Handles: view resolution, permissions, field selection, WHERE clause building
     * (view + extra filter + user search + exclude + RLS), ORDER BY, pagination,
     * aggregates, parallel query execution, post-processing, and audit logging.
     */
    /** Guard the final payload, including cache hits and post-read hook replacements. */
    public override async RunView<T = RunViewResult['Results'][number]>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        try {
            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(1);
            const result = await super.RunView<T>(params, contextUser);
            return this.checkViewResult(limits, params, contextUser, result);
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return ReadLimits.ViewFailure<T>(error);
        }
    }

    public override async RunViews<T = RunViewResult['Results'][number]>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        try {
            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(params.length);
            const results = await super.RunViews<T>(params, contextUser);
            return results.map((result, i) => this.checkViewResult(limits, params[i], contextUser, result));
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return params.map(() => ReadLimits.ViewFailure<T>(error));
        }
    }

    /** The entity a view request targets when it is known without I/O (an EntityName or a loaded ViewEntity). */
    private ResolveRunViewEntitySync(params: RunViewParams): EntityInfo | undefined {
        if (params.EntityName) return this.EntityByName(params.EntityName);
        const viewEntityID = params.ViewEntity?.Get('EntityID');
        return typeof viewEntityID === 'string' ? this.EntityByID(viewEntityID) : undefined;
    }

    private checkViewResult<T>(limits: ReadLimits, params: RunViewParams, user: UserInfo | undefined, result: RunViewResult<T>): RunViewResult<T> {
        if (!result.Success || IsSystemUser(user)) return result;
        try {
            const max = limits.ViewRows(params, user, this.ResolveRunViewEntitySync(params)?.UserViewMaxRows);
            const { Results, ...metadata } = result;
            limits.Charge(Results, max, metadata);
            return result;
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return ReadLimits.ViewFailure<T>(error);
        }
    }

    public override async RunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult> {
        try {
            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(1);
            const result = await super.RunQuery(params, contextUser);
            return this.checkQueryResult(limits, params, result, contextUser);
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return ReadLimits.QueryFailure(params, error);
        }
    }

    public override async RunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<RunQueryResult[]> {
        try {
            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(params.length);
            const results = await super.RunQueries(params, contextUser);
            return results.map((result, i) => this.checkQueryResult(limits, params[i], result, contextUser));
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return params.map(p => ReadLimits.QueryFailure(p, error));
        }
    }

    private checkQueryResult(limits: ReadLimits, params: RunQueryParams, result: RunQueryResult, user?: UserInfo): RunQueryResult {
        if (!result.Success || IsSystemUser(user)) return result;
        try {
            const { Results, ...metadata } = result;
            limits.Charge(Results, limits.QueryRows(params.MaxRows, user), metadata);
            return result;
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return ReadLimits.QueryFailure(params, error);
        }
    }

    private static cacheViewFailure<T>(viewIndex: number, error: unknown): RunViewWithCacheCheckResult<T> {
        const failed = ReadLimits.ViewFailure<T>(error instanceof Error ? error : new Error(String(error)));
        const result: RunViewWithCacheCheckResult<T> = { viewIndex, status: 'error', errorMessage: failed.ErrorMessage };
        return IsClientSafeRefusal(failed) ? MarkClientSafeRefusal(result) : result;
    }

    protected override async InternalRunView<T = unknown>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        if (params?.Aggregates?.length) {
            LogStatus(`[GenericDatabaseProvider] InternalRunView received aggregates: entityName=${params.EntityName}, viewID=${params.ViewID}, viewName=${params.ViewName}, aggregateCount=${params.Aggregates.length}`);
        }

        const startTime = new Date();
        try {
            if (!params) return null as unknown as RunViewResult<T>;

            const user = contextUser ?? this.CurrentUser;
            if (!user) throw new Error('User not found in metadata and no contextUser provided to RunView()');

            // ── View / Entity resolution ──
            let viewEntity: MJUserViewEntityExtended | null = null;
            let entityInfo: EntityInfo | null = null;

            if (params.ViewEntity) viewEntity = params.ViewEntity as MJUserViewEntityExtended;
            else if (params.ViewID && params.ViewID.length > 0) viewEntity = await ViewInfo.GetViewEntity(params.ViewID, contextUser) ?? null;
            else if (params.ViewName && params.ViewName.length > 0) viewEntity = await ViewInfo.GetViewEntityByName(params.ViewName, contextUser) ?? null;

            if (!viewEntity) {
                if (!params.EntityName || params.EntityName.length === 0) throw MarkClientSafeRefusal(new Error('EntityName is required when ViewID or ViewName is not provided'));
                entityInfo = this.EntityByName(params.EntityName) ?? null;
                if (!entityInfo) throw MarkClientSafeRefusal(new Error(`Entity ${params.EntityName} not found in metadata`));
            } else {
                entityInfo = this.EntityByID(viewEntity!.EntityID) ?? null;
                if (!entityInfo) throw MarkClientSafeRefusal(new Error(`Entity ID: ${viewEntity.EntityID} not found in metadata`));
                if (typeof params.EntityName === 'string' && params.EntityName.trim().length > 0) {
                    const requestedEntity = this.EntityByName(params.EntityName.trim());
                    if (!requestedEntity || !UUIDsEqual(requestedEntity.ID, entityInfo.ID)) {
                        throw MarkClientSafeRefusal(new Error(
                            `EntityName '${params.EntityName}' does not match view '${viewEntity.Name ?? viewEntity.ID}' target entity '${entityInfo.Name}'.`
                        ));
                    }
                }
            }

            this.CheckUserReadPermissions(entityInfo.Name, user);
            this.assertRecordChangesAggregatesAllowed(params, entityInfo, user);

            const aggregateRefusal = await this.protectedAggregateRefusal(params, entityInfo, user);
            if (aggregateRefusal) throw MarkClientSafeRefusal(new Error(aggregateRefusal));

            const limits = GetOrCreateReadLimits();
            const rowCeiling = limits.ViewRows(params, contextUser, entityInfo.UserViewMaxRows);
            // Complete reads (IgnoreMaxRows without explicit MaxRows) probe beyond the deployment ceiling.
            const hasExplicitOrEntityPageCap =
                (params.MaxRows != null && params.MaxRows > 0) ||
                (params.IgnoreMaxRows !== true && (
                    Boolean(params.AfterKey) ||
                    (entityInfo.UserViewMaxRows != null && entityInfo.UserViewMaxRows > 0)
                ));
            const fetchRows = rowCeiling === Infinity
                ? 0
                : (hasExplicitOrEntityPageCap ? rowCeiling : ReadLimits.FetchRows(rowCeiling));

            // ── External data source dispatch ──
            // Entities backed by an external data source are proxied live through a
            // driver and have no view/sproc in the MJ DB, so delegate before any SQL
            // generation. This is a no-op for every MJ-DB entity (ExternalDataSourceID null).
            if (entityInfo.ExternalDataSourceID) {
                // Refuse rather than silently bypass Row-Level Security — a remote system can't
                // enforce MJ's RLS WHERE clauses, so returning unfiltered rows would be a data leak.
                this.assertExternalReadAllowedUnderRLS(entityInfo, user);
                // Refuse params we can't honor remotely rather than silently dropping them — most
                // importantly AfterKey, which would otherwise return the same page on every call.
                this.assertExternalRunViewParamsSupported(params, entityInfo.Name);
                // A saved view's stored WhereClause/OrderBy live on viewEntity, not params, and the
                // normal SQL path that applies them runs below this early return — so fold them in
                // here, else a UserView over an external entity silently returns unfiltered rows.
                const externalParams = await this.mergeExternalViewParams(params, viewEntity, user);
                const externalRouter = this.resolveExternalReadRouterOrThrow(`Entity '${entityInfo.Name}'`);
                const externalRequest = Number.isFinite(rowCeiling) ? { ...externalParams, MaxRows: fetchRows, IgnoreMaxRows: false } : externalParams;
                const externalResult = await externalRouter.RunViewExternal<T>(entityInfo, externalRequest, user, this);
                if (!externalResult.Success) return IsClientSafeRefusal(externalResult) ? externalResult : ReadLimits.ViewFailure<T>(new Error());
                limits.AssertRows(externalResult.Results.length, rowCeiling);
                // Apply the same row post-processing MJ-DB reads get (field decryption + datetime
                // normalization). Without this, an Encrypt-flagged external field surfaces as ciphertext.
                if (externalResult.Success && externalResult.Results && externalResult.Results.length > 0) {
                    // Generic-erasure boundary: PostProcessRows operates on Record<string,unknown>[]
                    // but Results is typed T[]; the double-cast bridges that erasure (not a lazy `any`).
                    const rows = externalResult.Results as unknown as Record<string, unknown>[];
                    externalResult.Results = (await this.PostProcessRows(rows, entityInfo, user)) as unknown as T[];
                }
                return externalResult;
            }

            // ── Parameters (transform user-provided SQL clauses for platform compatibility) ──
            const extraFilter: string = this.PrepareExtraFilterSQL((params.ExtraFilter as string) || '', entityInfo);
            const userSearchString: string = params.UserSearchString ?? '';
            const excludeUserViewRunID: string = params.ExcludeUserViewRunID ?? '';
            const overrideExcludeFilter: string = params.OverrideExcludeFilter ?? '';
            const saveViewResults: boolean = params.SaveViewResults ?? false;
            this.AssertClauseFragmentIsSingleStatement(extraFilter, 'ExtraFilter');
            this.AssertClauseFragmentIsSingleStatement(overrideExcludeFilter, 'OverrideExcludeFilter');

            // ── TOP / pagination mode ──
            // Keyset (AfterKey) takes precedence: validate now so failures are early, predictable,
            // and never silently degrade to OFFSET. Throws AfterKeyNotSupportedError if invalid.
            const usingKeyset = !!params.AfterKey;
            let keysetSeekPredicate = '';
            let keysetDirection: 'ASC' | 'DESC' = 'ASC';
            let keysetPkColumnName = '';
            if (usingKeyset) {
                const seek = this.BuildKeysetSeekClause(entityInfo, params);
                keysetSeekPredicate = seek.seekPredicate;
                keysetDirection = seek.direction;
                keysetPkColumnName = seek.pkColumnName;
            }

            // usingPagination is the OFFSET-based path; keyset uses TOP/LIMIT semantics like a
            // non-paginated query, so we never set usingPagination=true when AfterKey is present.
            const usingPagination = !usingKeyset && !!(params.MaxRows && params.MaxRows > 0 && params.StartRow !== undefined && params.StartRow >= 0);
            const topSQL = !usingPagination && fetchRows > 0 ? this.BuildTopClause(fetchRows) : '';
            const maxRowsForQuery = usingPagination ? params.MaxRows! : fetchRows;

            // ── Field selection ──
            const fields: string = this.getRunTimeViewFieldString(params, viewEntity);

            // ── Build SELECT and COUNT SQL ──
            const topFragment = topSQL ? topSQL + ' ' : '';
            let viewSQL = `SELECT ${topFragment}${fields} FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseView)}`;
            // count_only ALWAYS needs the count query — BuildTotalRowCountSQL only emits
            // it when rows are limited (its pagination purpose), which previously left
            // count_only with no COUNT at all (silently returned TotalRowCount 0).
            let countSQL: string | null = params.ResultType === 'count_only'
                ? `SELECT COUNT(*) AS ${this.QuoteIdentifier('TotalRowCount')} FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseView)}`
                : this.BuildTotalRowCountSQL(entityInfo, usingPagination, maxRowsForQuery);

            // ── WHERE clause assembly ──
            let whereSQL = '';
            let bHasWhere = false;

            // 1. View where clause
            if (viewEntity?.WhereClause && viewEntity.WhereClause.length > 0) {
                const renderedWhere = await this.RenderViewWhereClause(viewEntity, user);
                // SECURITY: a stored view WhereClause originates from a client save, so the rendered
                // clause passes the full client-clause screen (ScreenStoredViewWhereClause). The one
                // exemption is CustomWhereClause views: those are admin-authored (MJUserViewEntityServer's
                // save gate restricts setting/changing them to Owner-type users) and may legitimately
                // contain constructs the screen blocks. Auto-generated clauses (FilterState / SmartFilter /
                // nested {%UserView%} templates) are written against entity base views, which the screen
                // permits when the running user reads each of those entities unscoped.
                this.ScreenStoredViewWhereClause(viewEntity, renderedWhere, user, entityInfo);
                const isCustomWhereClause = !!viewEntity.CustomWhereClause; // truthy — the DB may hand back true or 1
                // CustomWhereClause views too: an unbalanced clause would take row-level security
                // out of force for everyone who runs the view. Only their admin-written text may
                // carry comments.
                this.AssertClauseBalanced(renderedWhere, `view WhereClause for view '${viewEntity.Name ?? viewEntity.ID}'`, {
                    AllowComments: isCustomWhereClause,
                });
                whereSQL = `(${renderedWhere})`;
                bHasWhere = true;
            }

            // 2. ExtraFilter
            if (extraFilter.length > 0) {
                if (!this.ValidateUserProvidedSQLClause(extraFilter))
                    throw MarkClientSafeRefusal(new Error(`Invalid Extra Filter: ${extraFilter}, contains one more for forbidden keywords`));
                whereSQL = bHasWhere ? `${whereSQL} AND (${extraFilter})` : `(${extraFilter})`;
                bHasWhere = true;
            }

            // 3. User search string
            if (userSearchString.length > 0) {
                if (!this.IsUserSearchTermAllowed(userSearchString))
                    throw MarkClientSafeRefusal(new Error(`Invalid User Search SQL clause: ${userSearchString}, contains one more for forbidden keywords`));
                const sUserSearchSQL = this.createViewUserSearchSQL(entityInfo, userSearchString);
                if (sUserSearchSQL.length > 0) {
                    whereSQL = bHasWhere ? `${whereSQL} AND (${sUserSearchSQL})` : `(${sUserSearchSQL})`;
                    bHasWhere = true;
                }
            }

            // 4. Exclude UserViewRunID
            if ((excludeUserViewRunID.length > 0) || params.ExcludeDataFromAllPriorViewRuns === true) {
                let sExcludeSQL = `${this.QuoteIdentifier(entityInfo.FirstPrimaryKey?.Name ?? 'ID')} NOT IN (SELECT RecordID FROM ${this.QuoteSchemaAndView(this.MJCoreSchemaName, 'vwUserViewRunDetails')} WHERE EntityID='${viewEntity?.EntityID}' AND`;
                if (params.ExcludeDataFromAllPriorViewRuns === true) {
                    // SECURITY: the view ID is interpolated; a loaded view's ID is always a GUID.
                    if (!IsValidUUID(String(viewEntity?.ID ?? '')))
                        throw MarkClientSafeRefusal(new Error(`ExcludeDataFromAllPriorViewRuns requires a saved view with a GUID ID`));
                    sExcludeSQL += ` UserViewID=${viewEntity?.ID})`;
                }
                else {
                    // SECURITY: excludeUserViewRunID is user-supplied (GraphQL input) and is
                    // interpolated directly into SQL here. Unlike ExtraFilter/UserSearchString/
                    // OverrideExcludeFilter (all passed through ValidateUserProvidedSQLClause),
                    // this value historically had NO validation — allowing SQL injection into the
                    // view WHERE clause. It is only ever a UserViewRun.ID (a GUID), so reject
                    // anything that is not a well-formed GUID before it reaches the query.
                    if (!/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(excludeUserViewRunID))
                        throw MarkClientSafeRefusal(new Error(`Invalid ExcludeUserViewRunID: must be a GUID`));
                    sExcludeSQL += ` UserViewRunID=${excludeUserViewRunID})`;
                }

                if (overrideExcludeFilter.length > 0) {
                    if (!this.ValidateUserProvidedSQLClause(overrideExcludeFilter))
                        throw MarkClientSafeRefusal(new Error(`Invalid OverrideExcludeFilter: ${overrideExcludeFilter}, contains one more for forbidden keywords`));
                    this.AssertClauseBalanced(overrideExcludeFilter, 'OverrideExcludeFilter');
                    sExcludeSQL += ' OR (' + overrideExcludeFilter + ')';
                }
                whereSQL = bHasWhere ? `${whereSQL} AND (${sExcludeSQL})` : `(${sExcludeSQL})`;
                bHasWhere = true;
            }

            // 5. Row-Level Security (exemption check is centralized in GetUserRowLevelSecurityWhereClause)
            const rlsWhereClause = entityInfo.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Read, '');
            if (rlsWhereClause && rlsWhereClause.length > 0) {
                whereSQL = bHasWhere ? `${whereSQL} AND (${rlsWhereClause})` : `(${rlsWhereClause})`;
                bHasWhere = true;
            }

            // 6. Keyset (AfterKey) seek predicate — only on the data query, NOT the count query.
            //    The count is the total matching the user-visible filters; the seek predicate is
            //    a pagination cursor, conceptually distinct from "how many records match overall".
            const seekPredicateForData = usingKeyset ? keysetSeekPredicate : '';

            if (bHasWhere) {
                viewSQL += ` WHERE ${whereSQL}`;
                if (countSQL) countSQL += ` WHERE ${whereSQL}`;
            }
            if (seekPredicateForData) {
                viewSQL += bHasWhere ? ` AND (${seekPredicateForData})` : ` WHERE (${seekPredicateForData})`;
            }

            // ── ORDER BY (transform user-provided clause for platform compatibility) ──
            // For keyset (AfterKey) mode, we force ORDER BY <pk> <direction> regardless of the
            // caller's OrderBy — BuildKeysetSeekClause already validated that any caller-provided
            // OrderBy referenced the PK and we use the resolved direction.
            let rawOrderBy: string;
            if (usingKeyset) {
                rawOrderBy = `${keysetPkColumnName} ${keysetDirection}`;
            } else {
                rawOrderBy = params.OrderBy ? (params.OrderBy as string) : (viewEntity ? viewEntity.OrderByClause ?? '' : '');
            }
            const orderBy: string = rawOrderBy.length > 0
                ? (usingKeyset ? rawOrderBy : this.TransformExternalSQLClause(rawOrderBy, entityInfo))
                : '';
            if (orderBy.length > 0 && !usingKeyset) {
                this.AssertClauseFragmentIsSingleStatement(orderBy, 'OrderBy');
                // No caller OrderBy means the sort came from the saved view's stored sort state.
                if (!params.OrderBy && viewEntity) this.ScreenStoredViewOrderBy(orderBy, user, entityInfo);
            }

            // View run logging (SQL Server-specific, others return null)
            let userViewRunID = '';
            if (viewEntity?.ID && String(viewEntity.ID).length > 0 && saveViewResults && user) {
                const logResult = await this.executeSQLForUserViewRunLogging(
                    Number(viewEntity.ID), viewEntity.EntityBaseView, whereSQL, orderBy, user,
                );
                if (logResult) {
                    viewSQL = logResult.executeViewSQL;
                    userViewRunID = logResult.runID;
                } else if (orderBy.length > 0) {
                    if (!usingKeyset && !this.ValidateUserProvidedSQLClause(orderBy)) throw MarkClientSafeRefusal(new Error(`Invalid Order By clause: ${orderBy}, contains one more for forbidden keywords`));
                    viewSQL += ` ORDER BY ${orderBy}`;
                }
            } else if (orderBy.length > 0) {
                if (!usingKeyset && !this.ValidateUserProvidedSQLClause(orderBy)) throw MarkClientSafeRefusal(new Error(`Invalid Order By clause: ${orderBy}, contains one more for forbidden keywords`));
                viewSQL += ` ORDER BY ${orderBy}`;
            }

            // ── Pagination / Non-paginated limit ──
            if (usingPagination && entityInfo.FirstPrimaryKey) {
                if (!orderBy) {
                    viewSQL += ` ORDER BY ${this.QuoteIdentifier(entityInfo.FirstPrimaryKey.Name)}`;
                }
                viewSQL += ' ' + this.BuildPaginationSQL(params.MaxRows!, params.StartRow!);
            } else if (!topSQL && maxRowsForQuery > 0) {
                // Platform doesn't use TOP (e.g., PG uses LIMIT at end of query).
                // This also covers the usingKeyset case on PG: topSQL is set to empty by PG's
                // BuildTopClause, so we fall here and emit LIMIT N at the end.
                const limitSQL = this.BuildNonPaginatedLimitSQL(maxRowsForQuery);
                if (limitSQL) viewSQL += ' ' + limitSQL;
            }

            // ── Aggregates ──
            let aggregateSQL: string | null = null;
            let aggregateValidationErrors: AggregateResult[] = [];
            if (params.Aggregates && params.Aggregates.length > 0) {
                const aggregateBuild = this.BuildAggregateSQL(
                    params.Aggregates, entityInfo, entityInfo.SchemaName, entityInfo.BaseView, whereSQL,
                );
                aggregateSQL = aggregateBuild.aggregateSQL;
                aggregateValidationErrors = aggregateBuild.validationErrors;
            }

            // ── Execute queries in parallel ──
            const queries: Promise<unknown>[] = [];
            const queryKeys: string[] = [];

            if (params.ResultType !== 'count_only') {
                queries.push(this.ExecuteSQL(viewSQL, undefined, undefined, contextUser));
                queryKeys.push('data');
            }

            const maxRowsUsed = params.MaxRows || entityInfo.UserViewMaxRows;
            const willNeedCount = countSQL && (usingPagination || params.ResultType === 'count_only');
            if (willNeedCount) {
                queries.push(this.ExecuteSQL(countSQL!, undefined, undefined, contextUser));
                queryKeys.push('count');
            }

            const aggregateStartTime = Date.now();
            if (aggregateSQL) {
                queries.push(this.ExecuteSQL(aggregateSQL, undefined, undefined, contextUser));
                queryKeys.push('aggregate');
            }

            const results = await Promise.all(queries);
            const resultMap: Record<string, unknown> = {};
            queryKeys.forEach((key, index) => { resultMap[key] = results[index]; });

            // ── Process data rows ──
            let retData = (resultMap['data'] as Record<string, unknown>[]) || [];
            if (params.ResultType !== 'count_only') {
                limits.AssertRows(retData.length, rowCeiling);
            }
            if (retData.length > 0 && params.ResultType !== 'count_only') {
                const readStored = (params as RunViewParams & { [ReadStoredRecordChangePayloads]?: boolean })[ReadStoredRecordChangePayloads] === true;
                retData = await this.PostProcessRows(retData, entityInfo, user, { ReadStoredRecordChangePayloads: readStored });
            }

            // ── Process count ──
            let rowCount: number | null = null;
            if (willNeedCount && resultMap['count']) {
                const countResult = resultMap['count'] as { TotalRowCount: number }[];
                if (countResult && countResult.length > 0) rowCount = countResult[0].TotalRowCount;
            } else if (countSQL && maxRowsUsed && retData.length === maxRowsUsed) {
                const countResult = await this.ExecuteSQL<{ TotalRowCount: number }>(countSQL, undefined, undefined, contextUser);
                if (countResult && countResult.length > 0) rowCount = countResult[0].TotalRowCount;
            }

            // ── Process aggregates ──
            let aggregateResults: AggregateResult[] | undefined;
            let aggregateExecutionTime: number | undefined;
            if (params.Aggregates && params.Aggregates.length > 0) {
                aggregateExecutionTime = Date.now() - aggregateStartTime;
                if (resultMap['aggregate']) {
                    const rawAggregateResult = resultMap['aggregate'] as Record<string, unknown>[];
                    if (rawAggregateResult && rawAggregateResult.length > 0) {
                        const row = rawAggregateResult[0];
                        aggregateResults = [];
                        let validExprIndex = 0;
                        for (let i = 0; i < params.Aggregates.length; i++) {
                            const agg = params.Aggregates[i];
                            const alias = agg.alias || agg.expression;
                            const validationError = aggregateValidationErrors.find(e => e.expression === agg.expression);
                            if (validationError) {
                                aggregateResults.push(validationError);
                            } else {
                                const rawValue = row[`Agg_${validExprIndex}`];
                                const value: AggregateValue = rawValue === undefined ? null : rawValue as AggregateValue;
                                aggregateResults.push({ expression: agg.expression, alias, value, error: undefined });
                                validExprIndex++;
                            }
                        }
                    }
                } else if (aggregateValidationErrors.length > 0) {
                    aggregateResults = aggregateValidationErrors;
                }
            }

            // ── Audit log ──
            const stopTime = new Date();
            if (params.ForceAuditLog || (viewEntity?.ID && (!extraFilter || extraFilter.trim().length === 0) && entityInfo.AuditViewRuns)) {
                this.CreateAuditLogRecord(user, 'Run View', 'Run View', 'Success',
                    JSON.stringify({ ViewID: viewEntity?.ID, ViewName: viewEntity?.Name, Description: params.AuditLogDescription, RowCount: retData.length, SQL: viewSQL }),
                    entityInfo.ID, null, params.AuditLogDescription ?? null, null,
                );
            }

            return {
                RowCount: params.ResultType === 'count_only' ? rowCount : retData.length,
                TotalRowCount: rowCount ?? retData.length,
                Results: retData as T[],
                UserViewRunID: userViewRunID,
                ExecutionTime: stopTime.getTime() - startTime.getTime(),
                Success: true,
                ErrorMessage: '',
                AggregateResults: aggregateResults,
                AggregateExecutionTime: aggregateExecutionTime,
            } as RunViewResult<T>;
        } catch (e) {
            // Re-throw infrastructure errors (connection timeout, pool closed, etc.)
            // so callers can distinguish "database is unreachable" from "query returned
            // no results." Only query-level errors are safe to return as { Success: false }.
            if (this.isConnectionError(e)) {
                throw e;
            }

            const exceptionStopTime = new Date();
            LogError(e);
            const failed = ReadLimits.ViewFailure<T>(e instanceof Error ? e : new Error(String(e)));
            failed.ExecutionTime = exceptionStopTime.getTime() - startTime.getTime();
            return failed;
        }
    }

    /** Whether `user` is the MJ system user, from the lookup the server registers. False when none is registered. */
    private async isSystemUser(user: UserInfo | undefined): Promise<boolean> {
        if (!user) return false;
        const system = await GetSystemUserLookup()?.(this);
        return !!system && UUIDsEqual(system.ID, user.ID);
    }

    /**
     * The refusal for an aggregate run on a PostRunView-protected entity by anyone but the system
     * user, or null. The hook filters rows, and an aggregate's value is computed in SQL from rows it
     * never sees.
     */
    protected async protectedAggregateRefusal(params: RunViewParams, entityInfo: EntityInfo, user: UserInfo | undefined): Promise<string | null> {
        if (!params.Aggregates?.length || !IsPostRunViewProtectedEntity(entityInfo.Name) || (await this.isSystemUser(user))) {
            return null;
        }
        return `Access denied: aggregates are not available on entity '${entityInfo.Name}', whose row-level access is enforced by a server RunView hook.`;
    }

    /**
     * A PostRunView-protected entity's results depend on the caller and on other tables, so they are
     * never kept in the server cache.
     */
    protected override IsServerCacheAllowedForEntity(params: RunViewParams): boolean {
        const entity = this.runViewNamedEntity(params);
        if (entity && IsPostRunViewProtectedEntity(entity.Name)) return false;
        return super.IsServerCacheAllowedForEntity(params);
    }

    /** The entity a run names by `EntityName` or a loaded `ViewEntity`. Undefined for a run that names only a stored view. */
    private runViewNamedEntity(params: RunViewParams): EntityInfo | undefined {
        if (params.EntityName) return this.EntityByName(params.EntityName);
        const view = params.ViewEntity as MJUserViewEntityExtended | undefined;
        return view ? this.EntityByID(view.EntityID) : undefined;
    }

    /** Aggregates on `MJ: Record Changes` run for the system user only; other callers read its rows. */
    private assertRecordChangesAggregatesAllowed(params: RunViewParams, entityInfo: EntityInfo, user: UserInfo): void {
        if (!params.Aggregates?.length || !IsRecordChangesEntity(entityInfo)) return;
        if (ClientClauseScreen.IsSystemUser(user)) return;
        throw MarkClientSafeRefusal(new Error(`Aggregates are not available on entity '${entityInfo.Name}'; read its rows with RunView`));
    }

    protected override async InternalRunViews<T = unknown>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        const promises = params.map((p) => this.InternalRunView<T>(p, contextUser));
        return Promise.all(promises);
    }

    /**************************************************************************/
    // InternalRunView Helpers
    /**************************************************************************/

    /**
     * Builds the aggregate query without running the caller's text. Each expression must be a single
     * aggregate function call over this entity's columns: the query runs the SQL that
     * {@link CheckAggregateExpression} rebuilds from the checked parse tree (with this provider's
     * dialect), once the keyword validator has also accepted that SQL. A refused expression becomes a
     * per-aggregate error in request order. The accepted ones are aliased `Agg_0`, `Agg_1`, … in
     * request order, which is how `RunViewCore` reads their values back.
     */
    protected override BuildAggregateSQL(
        aggregates: { expression: string; alias?: string }[],
        entityInfo: EntityInfo,
        schemaName: string,
        baseView: string,
        whereSQL: string,
    ): { aggregateSQL: string | null; validationErrors: AggregateResult[] } {
        const columns = entityInfo.Fields.map((f) => f.Name);
        const items: string[] = [];
        const validationErrors: AggregateResult[] = [];
        for (const agg of aggregates ?? []) {
            const screened = this.screenAggregateExpression(agg.expression, columns);
            if ('SQL' in screened) {
                items.push(`${screened.SQL} AS ${this.QuoteIdentifier(`Agg_${items.length}`)}`);
            } else {
                validationErrors.push({ expression: agg.expression, alias: agg.alias || agg.expression, value: null, error: screened.Error });
            }
        }
        if (items.length === 0) return { aggregateSQL: null, validationErrors };
        const where = whereSQL ? ` WHERE ${whereSQL}` : '';
        return { aggregateSQL: `SELECT ${items.join(', ')} FROM ${this.QuoteSchemaAndView(schemaName, baseView)}${where}`, validationErrors };
    }

    /** The SQL to run for one caller aggregate expression, or why it is refused. */
    private screenAggregateExpression(expression: string, columns: string[]): { SQL: string } | { Error: string } {
        const check = CheckAggregateExpression(expression, this.Dialect, columns);
        if (!check.IsAllowed || check.SQL === null) return { Error: `Invalid aggregate expression: ${check.Reason}` };
        const keywordCheck = SQLExpressionValidator.Instance.validate(check.SQL, { context: 'aggregate', entityFields: columns });
        return keywordCheck.valid ? { SQL: check.SQL } : { Error: keywordCheck.error || 'Validation failed' };
    }

    /**
     * Builds the SQL field list string for a view query, using dialect-neutral quoting.
     * Returns '*' if no specific fields are resolved.
     */
    protected getRunTimeViewFieldString(params: RunViewParams, viewEntity: MJUserViewEntityExtended | null): string {
        const fieldList = this.getRunTimeViewFieldArray(params, viewEntity);
        if (fieldList.length === 0) return '*';
        return fieldList
            .map((f) => {
                const asString = f.CodeName === f.Name ? '' : ` AS ${this.QuoteIdentifier(f.CodeName)}`;
                return `${this.QuoteIdentifier(f.Name)}${asString}`;
            })
            .join(',');
    }

    /**
     * Resolves the list of EntityFieldInfo objects for a view query.
     * Priority: params.Fields > view columns > all entity fields (wildcard).
     */
    protected getRunTimeViewFieldArray(params: RunViewParams, viewEntity: MJUserViewEntityExtended | null): EntityFieldInfo[] {
        const fieldList: EntityFieldInfo[] = [];
        try {
            let entityInfo: EntityInfo | null = null;
            if (viewEntity) {
                entityInfo = viewEntity.ViewEntityInfo;
            } else {
                entityInfo = (params.EntityName ? this.EntityByName(params.EntityName) : undefined) ?? null;
                if (!entityInfo) throw MarkClientSafeRefusal(new Error(`Entity ${params.EntityName} not found in metadata`));
            }

            if (params.Fields) {
                for (const ef of entityInfo.PrimaryKeys) {
                    if (!params.Fields.find((f) => f.trim().toLowerCase() === ef.Name.toLowerCase())) fieldList.push(ef);
                }
                params.Fields.forEach((f) => {
                    const field = entityInfo!.FieldByName(f); // O(1) index (was O(F) Fields.find → O(F²) over the loop)
                    if (field) fieldList.push(field);
                    else LogError(`Field ${f} not found in entity ${entityInfo!.Name}`);
                });
            } else if (viewEntity) {
                viewEntity.Columns.forEach((c: { hidden?: boolean; EntityField?: EntityFieldInfo; Name?: string }) => {
                    if (!c.hidden) {
                        if (c.EntityField) {
                            fieldList.push(c.EntityField);
                        } else {
                            LogError(`View Field ${c.Name} doesn't match an Entity Field in entity ${entityInfo!.Name}.`);
                        }
                    }
                });
                for (const ef of entityInfo.PrimaryKeys) {
                    if (!fieldList.find((f) => f.Name?.trim().toLowerCase() === ef.Name?.toLowerCase())) fieldList.push(ef);
                }
            }
            this.addRecordChangeEntityIDField(fieldList, entityInfo);
        } catch (e) {
            LogError(e);
        }
        return fieldList;
    }

    /** A Record Changes read that lists its columns also selects EntityID, which reading the history needs. */
    private addRecordChangeEntityIDField(fieldList: EntityFieldInfo[], entityInfo: EntityInfo): void {
        if (fieldList.length === 0 || !IsRecordChangesEntity(entityInfo)) return;
        if (fieldList.some((f) => f.Name.trim().toLowerCase() === 'entityid')) return;
        const entityIDField = entityInfo.FieldByName('EntityID');
        if (entityIDField) fieldList.push(entityIDField);
    }

    /**
     * Builds user search SQL for the given entity and search string.
     *
     * Supports full-text search (if enabled) and field-by-field LIKE searching.
     * For the LIKE path:
     *   - honors EntityField.UserSearchPredicateAPI (Exact / BeginsWith / EndsWith / Contains)
     *     so index-seekable predicates can be expressed,
     *   - escapes LIKE metacharacters (%, _, [, ]) in user input with ESCAPE '\\',
     *   - skips fields that are not sensible text-search targets (non-text types,
     *     unbounded text columns when FTX is off).
     */
    /**
     * Screens a user search term with {@link ValidateUserProvidedSQLClause}. The screen reads the
     * quote-doubled term, because that is the text {@link createViewUserSearchSQL} splices, so a
     * term such as `O'Leary` is read as complete SQL tokens.
     */
    protected IsUserSearchTermAllowed(userSearchString: string): boolean {
        return this.ValidateUserProvidedSQLClause(userSearchString.replace(/'/g, "''"));
    }

    protected createViewUserSearchSQL(entityInfo: EntityInfo, userSearchString: string): string {
        let sUserSearchSQL = '';
        const safeUserSearchString = userSearchString.replace(/'/g, "''");
        if (entityInfo.FullTextSearchEnabled) {
            let u = safeUserSearchString;
            const uUpper = u.toUpperCase();
            if (uUpper.includes(' AND ') || uUpper.includes(' OR ') || uUpper.includes(' NOT ')) {
                u = uUpper.replace(/ /g, '%').replace(/%AND%/g, ' AND ').replace(/%OR%/g, ' OR ').replace(/%NOT%/g, ' NOT ');
            } else if (uUpper.includes('AND') || uUpper.includes('OR') || uUpper.includes('NOT')) {
                u = u.replace(/ /g, '%');
            } else if (u.includes(' ')) {
                if (!(u.startsWith('"') && u.endsWith('"'))) {
                    u = StripStopWords(safeUserSearchString);
                    u = u.replace(/ /g, ' AND ');
                }
            }
            const pkName = this.QuoteIdentifier(entityInfo.FirstPrimaryKey?.Name ?? 'ID');
            sUserSearchSQL = `${pkName} IN (SELECT ${pkName} FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.FullTextSearchFunction ?? '')}('${u}'))`;
        } else {
            // Outside a string literal the only safe value is a plain number, so when a format
            // splices the term unquoted, the term must be one. Anything else there would be read as
            // SQL, not data (a word becomes a column reference). A format that quotes its slot
            // (` = '{0}'`) keeps the quote-doubled term inside the literal, so text stays allowed there.
            if (this.userSearchFieldsSpliceTermUnquoted(entityInfo) && !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(safeUserSearchString)) {
                throw new Error(
                    `Invalid User Search string: this entity has a field using UserSearchParamFormatAPI, ` +
                    `which splices the term directly into SQL unquoted, so the term must be a plain number; ` +
                    `text and structural SQL characters are not allowed in the term.`,
                );
            }
            const escapedTerm = this.escapeLikeTerm(safeUserSearchString);
            for (const field of entityInfo.Fields) {
                if (!field.IncludeInUserSearchAPI) continue;
                const sParam = this.buildPerFieldSearchPredicate(field, escapedTerm, safeUserSearchString);
                if (!sParam) continue;
                if (sUserSearchSQL.length > 0) sUserSearchSQL += ' OR ';
                sUserSearchSQL += `(${this.QuoteIdentifier(field.Name)} ${sParam})`;
            }
            if (sUserSearchSQL.length > 0) sUserSearchSQL = '(' + sUserSearchSQL + ')';
        }
        // A UserSearchParamFormatAPI format may splice the term outside quotes; the term must not end the statement there.
        this.AssertClauseFragmentIsSingleStatement(sUserSearchSQL, 'UserSearchString');
        return sUserSearchSQL;
    }

    /**
     * True when a searchable field's custom format puts the term outside a string literal, as
     * ` = {0}` does.
     */
    protected userSearchFieldsSpliceTermUnquoted(entityInfo: EntityInfo): boolean {
        return entityInfo.Fields.some(
            f => f.IncludeInUserSearchAPI &&
                 !!f.UserSearchParamFormatAPI &&
                 !this.customSearchFormatQuotesTerm(f.UserSearchParamFormatAPI),
        );
    }

    /**
     * True when the `{0}` slot of a custom search format sits inside a single-quoted SQL string
     * literal, or the format has no slot. Only the first `{0}` is substituted, so only it is read.
     */
    protected customSearchFormatQuotesTerm(format: string): boolean {
        const slot = format.indexOf('{0}');
        if (slot < 0) return true;
        const closers: Record<string, string> = { "'": "'", '[': ']', '"': '"' };
        let openedBy: string | null = null;
        for (const ch of format.slice(0, slot)) {
            if (openedBy === null) {
                if (ch in closers) openedBy = ch;
            } else if (ch === closers[openedBy]) {
                // A doubled quote inside a literal closes and reopens it, which leaves the state right.
                openedBy = null;
            }
        }
        return openedBy === "'";
    }

    /**
     * Build the SQL fragment that compares one EntityField against a user search term.
     *
     * Resolution order:
     *   1. UserSearchParamFormatAPI (custom override) wins if set, with `{0}` replaced
     *      by the single-quote-escaped raw term. Caller is responsible for escaping
     *      LIKE metacharacters in their format string if needed.
     *   2. Otherwise, the field must be a text-searchable type. Non-text and unbounded-
     *      text fields return '' (caller skips them).
     *   3. Otherwise, the predicate is chosen from UserSearchPredicateAPI:
     *        Exact      -> = N'term'                     (index-seekable)
     *        BeginsWith -> LIKE N'term%' ESCAPE '\\'     (index-seekable)
     *        EndsWith   -> LIKE N'%term' ESCAPE '\\'
     *        Contains   -> LIKE N'%term%' ESCAPE '\\'   (default, non-seekable)
     */
    protected buildPerFieldSearchPredicate(
        field: EntityFieldInfo,
        escapedTerm: string,
        rawSafeTerm: string,
    ): string {
        if (field.UserSearchParamFormatAPI && field.UserSearchParamFormatAPI.length > 0) {
            return field.UserSearchParamFormatAPI.replace('{0}', rawSafeTerm);
        }
        if (!this.isTextSearchableType(field)) return '';
        const pred = (field.UserSearchPredicateAPI ?? 'Contains').trim();
        switch (pred) {
            case 'Exact':
                return ` = N'${rawSafeTerm}'`;
            case 'BeginsWith':
                return ` LIKE N'${escapedTerm}%' ESCAPE '\\'`;
            case 'EndsWith':
                return ` LIKE N'%${escapedTerm}' ESCAPE '\\'`;
            case 'Contains':
            default:
                return ` LIKE N'%${escapedTerm}%' ESCAPE '\\'`;
        }
    }

    /**
     * Escape characters that have special meaning in SQL Server LIKE patterns.
     * The backslash itself must be escaped first so its replacement isn't reprocessed.
     * Pair with `ESCAPE '\\'` on the LIKE clause.
     */
    protected escapeLikeTerm(safeTerm: string): string {
        return safeTerm.replace(/[\\%_\[\]]/g, m => '\\' + m);
    }

    /**
     * True if the field's column type is appropriate for text-pattern search.
     * Non-text types are rejected because LIKE forces an implicit per-row CONVERT
     * to nvarchar. Unbounded (MAX/ntext/text) columns are rejected because the
     * LIKE path cannot seek them; FTX is the right tool for those.
     */
    protected isTextSearchableType(field: EntityFieldInfo): boolean {
        const t = (field.Type ?? '').toLowerCase();
        if (t !== 'nvarchar' && t !== 'varchar' && t !== 'char' && t !== 'nchar') return false;
        if (field.Length === -1) return false;
        return true;
    }

    /**************************************************************************/
    // Client clause screening
    /**************************************************************************/

    /**
     * SECURITY — refuses a statement separator or comment in a filter, sort or search fragment.
     * Runs for every RunView caller, server-internal ones included, and cannot refuse a legitimate
     * fragment. The full base-view screen runs at the client entry points; see {@link ClientClauseScreen}.
     */
    protected AssertClauseFragmentIsSingleStatement(clause: string, label: string): void {
        ClientClauseScreen.AssertSingleStatementFragment(clause, label, this.Dialect);
    }

    /**
     * SECURITY — the full client-clause screen ({@link ClientClauseScreen.AssertClauseUsesEntityBaseViews})
     * against this provider's entities and dialect, with `contextUser` as the acting user. With
     * `entityInfo`, the clause is screened in the form this provider runs a client clause for that
     * entity ({@link TransformExternalSQLClause}) and checked against that entity's restricted
     * columns ({@link ClientClauseScreen.AssertNoRestrictedColumns}). Server code that hands client
     * SQL text to RunView outside the API entry points calls this: ad-hoc list sources (`ListOperations`) and the
     * saved-view save gate (`MJUserViewEntityServer`).
     */
    public ScreenClientClause(clause: string | null | undefined, label: string, contextUser?: UserInfo, entityInfo?: EntityInfo): void {
        const text = clause && entityInfo ? this.TransformExternalSQLClause(clause, entityInfo) : clause;
        ClientClauseScreen.AssertClauseUsesEntityBaseViews(text, label, this.Entities, this.Dialect, contextUser, { TargetEntity: entityInfo });
    }

    /**
     * SECURITY — screens a saved view's rendered WhereClause with the full client-clause screen.
     * Any user who can save a view can write its WhereClause, directly or through FilterState or a
     * Smart Filter. Exempt: a CustomWhereClause view loaded as an entity, whose clause only an Owner
     * can set (MJUserViewEntityServer). The flag on any other object, such as one built from a
     * request body, is not trusted. The exemption tests `instanceof BaseEntity`, so a second copy of
     * `@memberjunction/core` in the process makes loaded custom views fail closed, not open.
     */
    protected ScreenStoredViewWhereClause(viewEntity: MJUserViewEntityExtended, renderedWhere: string, user: UserInfo, entityInfo: EntityInfo): void {
        if (viewEntity instanceof BaseEntity && !!viewEntity.CustomWhereClause) return; // truthy — the DB may hand back true or 1
        this.AssertClauseFragmentIsSingleStatement(renderedWhere, 'view WhereClause');
        ClientClauseScreen.AssertClauseUsesEntityBaseViews(renderedWhere, 'view WhereClause', this.Entities, this.Dialect, user, { TargetEntity: entityInfo });
    }

    /**
     * SECURITY — screens the ORDER BY a saved view builds from its stored SortState / GridState with
     * the full client-clause screen. Any user who can save a view can write those.
     */
    protected ScreenStoredViewOrderBy(orderBy: string, user: UserInfo, entityInfo: EntityInfo): void {
        ClientClauseScreen.AssertClauseUsesEntityBaseViews(orderBy, 'OrderBy', this.Entities, this.Dialect, user, { TargetEntity: entityInfo });
    }

    /**************************************************************************/
    // RenderViewWhereClause — View Template Rendering
    /**************************************************************************/

    /**
     * Renders the WHERE clause for a saved view, replacing template variables
     * like {%UserView "viewId"%} with subquery SQL. Handles nested/recursive
     * templates with circular reference detection.
     *
     * Uses QuoteIdentifier/QuoteSchemaAndView for dialect-neutral SQL generation.
     */
    protected async RenderViewWhereClause(
        viewEntity: MJUserViewEntityExtended,
        user: UserInfo,
        stack: string[] = [],
    ): Promise<string> {
        try {
            let sWhere: string = viewEntity.WhereClause ?? '';
            if (sWhere && sWhere.length > 0) {
                const templateRegex = /{%([^%]+)%}/g;
                const matches = sWhere.match(templateRegex);
                if (matches) {
                    for (const match of matches) {
                        const variable = match.substring(2, match.length - 2);
                        const parts = variable.split(' ');
                        const variableName = parts[0];
                        if (variableName.trim().toLowerCase() === 'userview') {
                            let variableValue = parts.length > 1 ? parts[1] : null;
                            if (variableValue && variableValue.startsWith('"') && variableValue.endsWith('"'))
                                variableValue = variableValue.substring(1, variableValue.length - 1);

                            if (stack.includes(variable)) throw new Error(`Circular reference detected in view where clause for variable ${variable}`);
                            else stack.push(variable);

                            const innerViewEntity = variableValue ? await ViewInfo.GetViewEntity(variableValue, user) : null;
                            if (innerViewEntity) {
                                const innerWhere = await this.RenderViewWhereClause(innerViewEntity, user, stack);
                                const innerSQL = `SELECT ${this.QuoteIdentifier(innerViewEntity.ViewEntityInfo.FirstPrimaryKey.Name)} FROM ${this.QuoteSchemaAndView(innerViewEntity.ViewEntityInfo.SchemaName, innerViewEntity.ViewEntityInfo.BaseView)} WHERE (${innerWhere})`;
                                sWhere = sWhere.replace(match, innerSQL);
                            } else throw new Error(`View ID ${variableValue} not found in metadata`);
                        } else {
                            throw new Error(`Unknown variable ${variableName} as part of template match ${match} in view where clause`);
                        }
                    }
                }
            }
            return sWhere;
        } catch (e) {
            LogError(e);
            throw e;
        }
    }

    /**************************************************************************/
    // Cache Check Utilities
    /**************************************************************************/

    /**
     * Parses a timestamp string sent by the client.
     *
     * Accepts both ISO 8601 strings (the canonical form) and all-digit strings
     * representing milliseconds since epoch. The numeric form has been observed
     * in the wild from clients whose cache layer round-tripped a Date through a
     * lossy serializer — `new Date('1778004618383')` returns `Invalid Date`,
     * but `new Date(Number('1778004618383'))` is a valid timestamp. Returning
     * `null` on unparseable input lets callers degrade to a stale-cache fallback
     * instead of throwing `RangeError: Invalid time value` on a downstream
     * `.toISOString()`.
     */
    protected parseClientTimestamp(raw: string | null | undefined): Date | null {
        if (!raw) return null;
        const d = /^\d+$/.test(raw) ? new Date(Number(raw)) : new Date(raw);
        return isNaN(d.getTime()) ? null : d;
    }

    /**
     * Compares client cache status with server status to determine if cache is current.
     * Checks both row count and maxUpdatedAt timestamp.
     */
    protected isCacheCurrent(
        clientStatus: { maxUpdatedAt: string; rowCount: number },
        serverStatus: { maxUpdatedAt?: string; rowCount?: number },
    ): boolean {
        if (clientStatus.rowCount !== serverStatus.rowCount) return false;

        // Handle empty result sets: if both sides report no timestamp, matching row count is sufficient
        const clientEmpty = !clientStatus.maxUpdatedAt || clientStatus.maxUpdatedAt === '';
        const serverEmpty = !serverStatus.maxUpdatedAt || serverStatus.maxUpdatedAt === '';
        if (clientEmpty && serverEmpty) return true;

        const clientDate = this.parseClientTimestamp(clientStatus.maxUpdatedAt);
        if (!clientDate) return false;
        const serverDate = serverStatus.maxUpdatedAt ? new Date(serverStatus.maxUpdatedAt) : null;
        // Server has no timestamp (e.g., empty table) — current if row counts match (already checked above)
        if (!serverDate) return clientStatus.rowCount === 0;
        if (isNaN(serverDate.getTime())) return false;

        // Compare as epoch milliseconds with 1-second tolerance to handle timestamp
        // precision differences between SQL Server and JavaScript Date.toISOString()
        return Math.abs(clientDate.getTime() - serverDate.getTime()) < 1000;
    }

    /**************************************************************************/
    // RunViewsWithCacheCheck — Shared Implementation
    /**************************************************************************/

    /**
     * Smart cache validation for batch RunViews.
     * For each view request, if cacheStatus is provided, checks if the cache is current
     * by comparing MAX(__mj_UpdatedAt) and COUNT(*) with client's values.
     * Returns 'current' if cache is valid (no data), 'stale' with fresh data, or 'differential'
     * with only changed rows for entities that track record changes.
     */
    public async RunViewsWithCacheCheck<T = unknown>(
        params: RunViewWithCacheCheckParams[],
        contextUser?: UserInfo,
    ): Promise<RunViewsWithCacheCheckResponse<T>> {
        try {
            const user = contextUser || this.CurrentUser;
            if (!user) {
                return { success: false, results: [], errorMessage: 'No user context available' };
            }
            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(params.length);

            // ── Superset/projection contract (same as the ProviderBase pipeline) ──
            // For every cache-eligible item: widen Fields to ALL entity fields so any
            // cache write stores the universal superset, and remember the caller's
            // requested shape (∪ primary keys — platform contract) so every serve leg
            // projects back down before returning rows to the client. This path
            // previously cached narrow rows under the Fields-agnostic fingerprint and
            // served cached rows unprojected — one client's shape poisoned the slot
            // for every subsequent caller.
            const callerFieldsByIndex = new Map<number, string[]>();
            for (let i = 0; i < params.length; i++) {
                // Shallow-clone: widening must never leak into the caller's objects
                params[i] = { ...params[i], params: { ...params[i].params } };
                // ── PreRunView data hooks (same enforcement seam as the standard
                // PreRunView/PreRunViews pipeline) ──
                // This path executes queries via buildWhereClauseForCacheCheck and
                // InternalRunView directly, so registered hooks (e.g. tenant-filter
                // middleware injecting scoping into ExtraFilter) would otherwise be
                // SKIPPED for every CacheLocal read — and this operation is directly
                // client-invokable over GraphQL. Apply them here, once per item,
                // BEFORE the cache-currency WHERE clause is built and before any
                // execution leg, so the currency check and the returned rows always
                // agree with what the hooked non-cached path would produce.
                // PlatformSQL resolves first (hooks expect plain-string filters),
                // mirroring PreRunView's ordering.
                this.ResolvePlatformSQLInParams(params[i].params);
                params[i].params = await this.RunPreRunViewHooks(params[i].params, user);
                const p = params[i].params;
                const widenEntity = p.EntityName ? this.EntityByName(p.EntityName) : null;
                if (widenEntity && this.runViewCacheEligible(p)) {
                    const requested = p.Fields && p.Fields.length > 0
                        ? p.Fields.map(f => f.trim().toLowerCase())
                        : null;
                    p.Fields = widenEntity.Fields.map(f => f.Name);
                    if (requested) {
                        callerFieldsByIndex.set(i, ProviderBase.UnionFieldsWithPrimaryKeys(requested, widenEntity));
                    }
                }
            }
            /** Projects rows down to the caller's requested shape for a given item index. */
            const projectForCaller = (index: number, rows: unknown[]): unknown[] => {
                const callerFields = callerFieldsByIndex.get(index);
                return callerFields
                    ? ProjectRowsToFields(rows as Record<string, unknown>[], callerFields)
                    : rows;
            };

            // Separate items by type: no cache check, needs validation
            const itemsWithoutCacheCheck: Array<{ index: number; item: RunViewWithCacheCheckParams }> = [];
            const itemsNeedingValidation: Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo }> = [];
            const errorResults: RunViewWithCacheCheckResult<T>[] = [];

            for (let i = 0; i < params.length; i++) {
                const item = params[i];
                // Refused here, before any cached or database leg runs.
                const gateEntity = this.runViewNamedEntity(item.params);
                const aggregateRefusal = gateEntity ? await this.protectedAggregateRefusal(item.params, gateEntity, user) : null;
                if (aggregateRefusal) {
                    errorResults.push({ viewIndex: i, status: 'error', errorMessage: aggregateRefusal });
                    continue;
                }
                // Keyset queries bypass the cache entirely (per the AfterKey API contract):
                // each call uses a different seek key, so cached entries would never be
                // reusable. Route directly to standard execution path.
                if (!item.cacheStatus || item.params.AfterKey) {
                    itemsWithoutCacheCheck.push({ index: i, item });
                    continue;
                }

                const entityInfo = item.params.EntityName ? this.EntityByName(item.params.EntityName) : undefined;
                if (!entityInfo) {
                    errorResults.push({ viewIndex: i, status: 'error', errorMessage: `Entity ${item.params.EntityName} not found in metadata` });
                    continue;
                }

                // Read-permission gate for EVERY entity (external + local) up front. This must run before
                // the external routing below: external entities are served from the server cache on a hit
                // WITHOUT re-entering InternalRunView, so if the CanRead check only lived on the cache-miss
                // path a user lacking permission could receive rows another user warmed into the cache.
                try {
                    this.CheckUserReadPermissions(entityInfo.Name, user);
                    this.assertRecordChangesAggregatesAllowed(item.params, entityInfo, user);
                } catch (e) {
                    errorResults.push(GenericDatabaseProvider.cacheViewFailure<T>(i, e));
                    continue;
                }

                // External-data-source entities can't participate in DB-side cache validation
                // (no MJ base view / __mj_UpdatedAt to COUNT/MAX against). Route them to the
                // standard execution path, which dispatches to the external driver and TTL-caches
                // correctly via runFullQueryAndCacheResult. Mirrors the AfterKey bypass above.
                if (entityInfo.ExternalDataSourceID) {
                    itemsWithoutCacheCheck.push({ index: i, item });
                    continue;
                }

                // A PostRunView-protected entity filters rows per caller from other tables, whose
                // changes the COUNT/MAX status check cannot see: never answer 'current' or with a
                // differential, always run the full query and its PostRunView hooks.
                if (IsPostRunViewProtectedEntity(entityInfo.Name)) {
                    itemsWithoutCacheCheck.push({ index: i, item });
                    continue;
                }

                itemsNeedingValidation.push({ index: i, item, entityInfo });
            }

            // Phase 1: Check server's LocalCacheManager first (zero DB hits)
            const currentResults: RunViewWithCacheCheckResult<T>[] = [];
            const serverCacheStaleItems: Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo; serverCached: { results: unknown[]; maxUpdatedAt: string; rowCount: number; totalRowCount?: number; aggregateResults?: AggregateResult[] } }> = [];
            const serverCacheMissItems: Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo }> = [];

            for (const { index, item, entityInfo } of itemsNeedingValidation) {
                const entityLabel = item.params.EntityName || 'unknown';
                const resolved = await this.resolveFromServerCache(item, index, entityLabel, contextUser);
                if (resolved) {
                    if (resolved.status === 'current') {
                        currentResults.push(resolved.result);
                    } else {
                        serverCacheStaleItems.push({ index, item, entityInfo, serverCached: resolved.serverCached! });
                    }
                } else {
                    serverCacheMissItems.push({ index, item, entityInfo });
                }
            }

            // Phase 2: For server cache misses, fall back to DB validation
            const differentialItems: Array<{
                index: number; params: RunViewParams; entityInfo: EntityInfo; whereSQL: string;
                clientMaxUpdatedAt: string; clientRowCount: number;
                serverStatus: { maxUpdatedAt?: string; rowCount?: number };
            }> = [];
            const staleItemsNoTracking: Array<{ index: number; params: RunViewParams }> = [];

            if (serverCacheMissItems.length > 0) {
                // Build WHERE clauses and run batched DB status check only for cache misses
                const itemsForDBCheck: Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo; whereSQL: string }> = [];
                for (const { index, item, entityInfo } of serverCacheMissItems) {
                    try {
                        const whereSQL = await this.buildWhereClauseForCacheCheck(item.params, entityInfo, user);
                        itemsForDBCheck.push({ index, item, entityInfo, whereSQL });
                    } catch (e) {
                        errorResults.push({ viewIndex: index, status: 'error', errorMessage: e instanceof Error ? e.message : String(e) });
                    }
                }

                const cacheStatusResults = await this.getBatchedServerCacheStatus(itemsForDBCheck, contextUser);

                for (const { index, item, entityInfo, whereSQL } of itemsForDBCheck) {
                    const serverStatus = cacheStatusResults.get(index);
                    if (!serverStatus || !serverStatus.success) {
                        errorResults.push({ viewIndex: index, status: 'error', errorMessage: serverStatus?.errorMessage || 'Failed to get cache status' });
                        continue;
                    }

                    const entityLabel = item.params.EntityName || 'unknown';
                    if (this.isCacheCurrent(item.cacheStatus!, serverStatus)) {
                        LogStatusEx({ message: `    ✅ [SmartCache CURRENT] "${entityLabel}" — client cache matches DB (server cache miss)`, verboseOnly: true });
                        currentResults.push({ viewIndex: index, status: 'current' });
                    } else if (entityInfo.TrackRecordChanges) {
                        LogStatusEx({ message: `    🔄 [SmartCache DIFFERENTIAL] "${entityLabel}" — sending only changed rows (from DB)`, verboseOnly: true });
                        differentialItems.push({
                            index, params: item.params, entityInfo, whereSQL,
                            clientMaxUpdatedAt: item.cacheStatus!.maxUpdatedAt,
                            clientRowCount: item.cacheStatus!.rowCount,
                            serverStatus,
                        });
                    } else {
                        LogStatusEx({ message: `    🔍 [SmartCache STALE] "${entityLabel}" — full refresh from DB (no change tracking)`, verboseOnly: true });
                        staleItemsNoTracking.push({ index, params: item.params });
                    }
                }
            }

            // Phase 3: For items without cacheStatus (client has nothing), check server cache before hitting DB
            const noCacheStatusServedFromCache: Array<{ index: number; serverCached: { results: unknown[]; maxUpdatedAt: string; rowCount: number; totalRowCount?: number; aggregateResults?: AggregateResult[] } }> = [];
            const noCacheStatusNeedsDB: Array<{ index: number; item: RunViewWithCacheCheckParams }> = [];

            for (const entry of itemsWithoutCacheCheck) {
                if (LocalCacheManager.Instance.IsInitialized) {
                    const rlsWhereClause = this.ComputeRunViewRLSWhereClause(entry.item.params, contextUser);
                    const fingerprint = LocalCacheManager.Instance.GenerateRunViewFingerprint(entry.item.params, this.InstanceConnectionString, rlsWhereClause);
                    const cached = await LocalCacheManager.Instance.GetRunViewResult(fingerprint);
                    if (cached) {
                        const entityLabel = entry.item.params.EntityName || 'unknown';
                        LogStatusEx({ message: `    📦 [SmartCache SERVE-FROM-CACHE] "${entityLabel}" — client has no cache, serving ${cached.rowCount} rows from server cache, no DB hit`, verboseOnly: true });
                        noCacheStatusServedFromCache.push({ index: entry.index, serverCached: cached });
                        continue;
                    }
                }
                noCacheStatusNeedsDB.push(entry);
            }

            // Phase 4: Run queries in parallel for items needing data.
            // Every leg that returns rows projects them down to the caller's requested
            // shape (callerFieldsByIndex) — the cache always holds the wide superset.
            const queryPromises: Promise<RunViewWithCacheCheckResult<T>>[] = [
                // Items without cache check — served from server cache
                ...noCacheStatusServedFromCache.map(({ index, serverCached }) =>
                    this.serveFromServerCache<T>(index, serverCached, callerFieldsByIndex.get(index) ?? null),
                ),
                // Items without cache check — server cache miss, must hit DB
                ...noCacheStatusNeedsDB.map(({ index, item }) =>
                    this.runFullQueryAndCacheResult<T>(item.params, index, contextUser, callerFieldsByIndex.get(index) ?? null),
                ),
                // Server cache stale — serve from server's cached data (zero DB)
                ...serverCacheStaleItems.map(({ index, serverCached }) =>
                    this.serveFromServerCache<T>(index, serverCached, callerFieldsByIndex.get(index) ?? null),
                ),
                // DB-validated stale items (no change tracking)
                ...staleItemsNoTracking.map(({ index, params: viewParams }) =>
                    this.runFullQueryAndCacheResult<T>(viewParams, index, contextUser, callerFieldsByIndex.get(index) ?? null),
                ),
                // DB-validated differential items
                ...differentialItems.map(({ index, params: viewParams, entityInfo, whereSQL, clientMaxUpdatedAt, clientRowCount, serverStatus }) =>
                    this.runDifferentialQueryAndReturn<T>(viewParams, entityInfo, clientMaxUpdatedAt, clientRowCount, serverStatus, whereSQL, index, contextUser, callerFieldsByIndex.get(index) ?? null),
                ),
            ];

            const fullQueryResults = await Promise.all(queryPromises);
            const allResults = [...errorResults, ...currentResults, ...fullQueryResults];
            allResults.sort((a, b) => a.viewIndex - b.viewIndex);

            // ── PostRunView data hooks (OUTPUT half of the enforcement seam) ──
            // The Pre hooks were applied to each item's params up front; the
            // matching Post hooks (data masking / audit) run HERE, once per
            // row-bearing item at the outbound boundary — mirroring
            // ProviderBase.PostRunViews — so rows returned via ANY leg (fresh
            // query, server-cache serve, or differential) get the same masking
            // the hooked non-cached path applies. Applied AFTER projection
            // (item.results is already the caller's shape) and PER REQUEST, so
            // masking is never baked into the shared cache. 'current' and
            // 'error' items carry no rows: a 'current' client keeps its own
            // cache, which was masked when an earlier 'stale'/'differential'
            // response populated it. Uses params[viewIndex] — the same hooked
            // params object the Pre hooks produced.
            for (const item of allResults) {
                const rowBearing = item as { viewIndex: number; results?: T[]; rowCount?: number; differentialData?: { updatedRows?: unknown[] } };
                const viewParams = params[rowBearing.viewIndex]?.params;
                if (!viewParams) {
                    continue;
                }
                if (Array.isArray(rowBearing.results)) {
                    const hooked = await this.rowsPassingPostRunViewHooks(viewParams, rowBearing.results, rowBearing.rowCount, user);
                    rowBearing.results = hooked.rows;
                    rowBearing.rowCount = hooked.totalRowCount;
                    if (hooked.error !== null) {
                        Object.assign(item, { status: 'error', errorMessage: hooked.error, results: undefined, rowCount: undefined, aggregateResults: undefined });
                        continue;
                    }
                }
                if (Array.isArray(rowBearing.differentialData?.updatedRows)) {
                    rowBearing.differentialData.updatedRows = (await this.rowsPassingPostRunViewHooks(
                        viewParams,
                        rowBearing.differentialData.updatedRows,
                        undefined,
                        user,
                    )).rows;
                }
            }

            const entities = params.map(p => p.params.EntityName || 'unknown').join(', ');
            const totalServerCacheHits = (itemsNeedingValidation.length - serverCacheMissItems.length) + noCacheStatusServedFromCache.length;
            const totalChecked = itemsNeedingValidation.length + itemsWithoutCacheCheck.length;
            const totalDBQueries = noCacheStatusNeedsDB.length + staleItemsNoTracking.length + differentialItems.length;
            LogStatusEx({ message: `  📊 [SmartCache] Batch [${entities}] — ${currentResults.length} current, ${serverCacheStaleItems.length + noCacheStatusServedFromCache.length} served-from-cache, ${differentialItems.length} differential, ${totalDBQueries} full-query, ${errorResults.length} errors (server cache: ${totalServerCacheHits}/${totalChecked} hits)`, verboseOnly: true });

            if (!IsSystemUser(contextUser)) {
                for (let idx = 0; idx < allResults.length; idx++) {
                    const item = allResults[idx];
                    const viewParams = params[item.viewIndex]?.params;
                    if (!viewParams || item.status === 'error' || item.status === 'current') continue;
                    try {
                        const max = limits.ViewRows(viewParams, contextUser, this.ResolveRunViewEntitySync(viewParams)?.UserViewMaxRows);
                        if (Array.isArray(item.results)) {
                            const { results: rows, ...metadata } = item;
                            limits.Charge(rows, max, metadata);
                        } else if (Array.isArray(item.differentialData?.updatedRows)) {
                            const { differentialData, ...metadata } = item;
                            limits.Charge(differentialData.updatedRows, max, metadata);
                        }
                    } catch (err) {
                        if (!(err instanceof ReadLimitError)) throw err;
                        allResults[idx] = GenericDatabaseProvider.cacheViewFailure<T>(item.viewIndex, err);
                    }
                }
            }

            return { success: true, results: allResults };
        } catch (e) {
            LogError(e);
            const failure = ResolvePublicOperationError({ Operation: 'View', Error: e instanceof Error ? e : undefined });
            return { success: false, results: [], errorMessage: failure.Message };
        }
    }

    /**
     * Builds the WHERE clause for cache status check, using same logic as InternalRunView.
     * Handles ExtraFilter, UserSearch, and Row-Level Security.
     * Subclasses can override to add platform-specific SQL transformations (e.g., identifier quoting).
     */
    protected async buildWhereClauseForCacheCheck(
        params: RunViewParams,
        entityInfo: EntityInfo,
        user: UserInfo,
    ): Promise<string> {
        let whereSQL = '';
        let bHasWhere = false;

        // PrepareExtraFilterSQL transforms and balance-checks the filter; the single-statement
        // check then runs on the result, as on the main view path.
        const extraFilter = this.PrepareExtraFilterSQL((params.ExtraFilter as string) || '', entityInfo);
        this.AssertClauseFragmentIsSingleStatement(extraFilter, 'ExtraFilter');
        if (extraFilter.length > 0) {
            if (!this.ValidateUserProvidedSQLClause(extraFilter))
                throw new Error(`Invalid Extra Filter: ${extraFilter}`);
            whereSQL = `(${extraFilter})`;
            bHasWhere = true;
        }

        if (params.UserSearchString && params.UserSearchString.length > 0) {
            if (!this.IsUserSearchTermAllowed(params.UserSearchString))
                throw new Error(`Invalid User Search SQL clause: ${params.UserSearchString}`);
            const sUserSearchSQL = this.createViewUserSearchSQL(entityInfo, params.UserSearchString);
            if (sUserSearchSQL.length > 0) {
                whereSQL = bHasWhere ? `${whereSQL} AND (${sUserSearchSQL})` : `(${sUserSearchSQL})`;
                bHasWhere = true;
            }
        }

        const rlsWhereClause = entityInfo.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Read, '');
        if (rlsWhereClause && rlsWhereClause.length > 0) {
            whereSQL = bHasWhere ? `${whereSQL} AND (${rlsWhereClause})` : `(${rlsWhereClause})`;
        }

        return whereSQL;
    }

    /**
     * Executes cache status checks for multiple views.
     * Default: parallel individual queries (works on all platforms).
     * SQL Server overrides to use ExecuteSQLBatch for multi-result-set efficiency.
     */
    protected async getBatchedServerCacheStatus(
        items: Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo; whereSQL: string }>,
        contextUser?: UserInfo,
    ): Promise<Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>> {
        const results = new Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>();
        if (items.length === 0) return results;

        const promises = items.map(async ({ index, entityInfo, whereSQL }) => {
            try {
                const statusSQL = `SELECT COUNT(*) AS ${this.QuoteIdentifier('TotalRows')}, MAX(${this.QuoteIdentifier('__mj_UpdatedAt')}) AS ${this.QuoteIdentifier('MaxUpdatedAt')} FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseView)}${whereSQL ? ' WHERE ' + whereSQL : ''}`;
                const rows = await this.ExecuteSQL<Record<string, unknown>>(statusSQL, undefined, undefined, contextUser);
                if (rows && rows.length > 0) {
                    const row = rows[0];
                    results.set(index, {
                        success: true,
                        rowCount: Number(row['TotalRows']),
                        maxUpdatedAt: row['MaxUpdatedAt'] ? new Date(String(row['MaxUpdatedAt'])).toISOString() : undefined,
                    });
                } else {
                    results.set(index, { success: true, rowCount: 0, maxUpdatedAt: undefined });
                }
            } catch (e) {
                results.set(index, { success: false, errorMessage: e instanceof Error ? e.message : String(e) });
            }
        });

        await Promise.all(promises);
        return results;
    }

    /**
     * Runs a full view query and returns results with cache metadata.
     */
    protected async runFullQueryAndReturn<T = unknown>(
        params: RunViewParams,
        viewIndex: number,
        contextUser?: UserInfo,
    ): Promise<RunViewWithCacheCheckResult<T>> {
        const result = await this.InternalRunView<T>(params, contextUser);
        if (!result.Success) {
            const failure: RunViewWithCacheCheckResult<T> = { viewIndex, status: 'error', errorMessage: result.ErrorMessage || 'Unknown error executing view' };
            return IsClientSafeRefusal(result) ? MarkClientSafeRefusal(failure) : failure;
        }
        const maxUpdatedAt = this.extractMaxUpdatedAt(result.Results);
        // aggregateResults must ride along (B40): InternalRunView computed them, the contract
        // type declares the field, but this return omitted them — so every CacheLocal request
        // that took the cache-check transport got Success with NO aggregates, even on a cold
        // miss. The subset/aggregate differential gate routes aggregate-bearing params through
        // THIS path, which makes the omission total rather than occasional.
        return { viewIndex, status: 'stale', results: result.Results, maxUpdatedAt, rowCount: result.TotalRowCount, aggregateResults: result.AggregateResults };
    }

    /** Runs the PostRunView hooks over `rows` for `viewParams` and returns the rows they keep, their total count, and the hooks' error message (null when they succeed). */
    private async rowsPassingPostRunViewHooks<R>(
        viewParams: RunViewParams,
        rows: R[],
        totalRowCount: number | undefined,
        user: UserInfo | undefined,
    ): Promise<{ rows: R[]; totalRowCount: number; error: string | null }> {
        const hooked = await this.RunPostRunViewHooks(
            viewParams,
            { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: totalRowCount ?? rows.length } as unknown as RunViewResult<R>,
            user,
        );
        if (!hooked || !Array.isArray(hooked.Results)) {
            return { rows, totalRowCount: totalRowCount ?? rows.length, error: null };
        }
        const kept = hooked.Results as R[];
        const error = hooked.Success === false ? hooked.ErrorMessage || 'the read hooks failed' : null;
        return { rows: kept, totalRowCount: typeof hooked.TotalRowCount === 'number' ? hooked.TotalRowCount : kept.length, error };
    }

    /**
     * Runs a full query and stores the result in the server's LocalCacheManager.
     * Used by RunViewsWithCacheCheck to populate the server cache for future requests.
     */
    protected async runFullQueryAndCacheResult<T = unknown>(
        params: RunViewParams,
        viewIndex: number,
        contextUser?: UserInfo,
        callerFields: string[] | null = null,
    ): Promise<RunViewWithCacheCheckResult<T>> {
        const result = await this.runFullQueryAndReturn<T>(params, viewIndex, contextUser);
        if (result.status !== 'error' && result.results) {
            // Cache the WIDE result (params.Fields was widened by RunViewsWithCacheCheck
            // for eligible items) so subsequent calls can serve any field subset. The
            // eligibility gate matters: BypassCache/AfterKey/count_only results were
            // never widened and must NOT be written under the superset fingerprint.
            if (this.runViewCacheEligible(params) && LocalCacheManager.Instance.IsInitialized) {
                // External entities cache with a TTL (no BaseEntity events to invalidate them);
                // MJ-DB entities get undefined (event-invalidated as before). A 0 means the
                // external source has caching disabled — skip the write to avoid stale data.
                const ttlMs = await this.resolveExternalCacheTTLMs(params, contextUser);
                if (ttlMs !== 0) {
                    const rlsWhereClause = this.ComputeRunViewRLSWhereClause(params, contextUser);
                    const fingerprint = LocalCacheManager.Instance.GenerateRunViewFingerprint(params, this.InstanceConnectionString, rlsWhereClause);
                    const maxUpdatedAt = result.maxUpdatedAt || new Date().toISOString();
                    // Pass the aggregates (B38-family omission #4). This slot is ALSO written by
                    // InternalRunView's normal PostRunView path WITH aggregates — two writers,
                    // one slot, and this one dropped them. Whichever write landed last won, so a
                    // later server-cache hit served rows with or without aggregates depending on
                    // a write race. That is exactly the standalone-passes / aggregator-fails
                    // flake client-cache C13 exhibited.
                    await LocalCacheManager.Instance.SetRunViewResult(fingerprint, params, result.results, maxUpdatedAt, result.aggregateResults, result.rowCount, this, ttlMs);
                }
            }
            // Project the response down to the caller's requested shape AFTER the
            // cache write — the cache keeps the superset, the caller gets their fields.
            if (callerFields) {
                result.results = ProjectRowsToFields(result.results as Record<string, unknown>[], callerFields) as T[];
            }
        }
        return result;
    }

    /**
     * Resolves the cache TTL (in ms) for a RunView's entity, or `undefined` for MJ-DB entities
     * (which use event-based cache invalidation, not TTL). External-data-source entities MUST be
     * time-bounded — their remote data changes never emit BaseEntity events — so this returns the
     * data source's DefaultCacheTTLSeconds (via the external router) in ms, or `0` to signal "do
     * not cache" (TTL disabled on the source, or no router available to resolve one).
     */
    protected async resolveExternalCacheTTLMs(params: RunViewParams, contextUser?: UserInfo): Promise<number | undefined> {
        if (!params.EntityName) return undefined;
        const entityInfo = this.EntityByName(params.EntityName);
        if (!entityInfo?.ExternalDataSourceID) return undefined; // MJ-DB entity — event-invalidated, no TTL
        // Must check GetRegistration, not CreateInstance's return: CreateInstance returns an instance of
        // the ABSTRACT base (never null) when unregistered, so a `!router` check would be dead code.
        const cf = MJGlobal.Instance.ClassFactory;
        if (!cf.GetRegistration(ExternalDataSourceReadRouter)) return 0; // no router — don't cache (avoid stale-forever)
        const router = cf.CreateInstance<ExternalDataSourceReadRouter>(ExternalDataSourceReadRouter)!;
        const ttlSeconds = await router.GetCacheTTLSeconds(entityInfo.ExternalDataSourceID, contextUser, this);
        return ttlSeconds > 0 ? ttlSeconds * 1000 : 0;
    }

    /**
     * Resolve the External Data Sources read router, or throw a CLEAR error when the EDS engine isn't
     * loaded. IMPORTANT: `ClassFactory.CreateInstance` returns an instance of the ABSTRACT base class
     * (not null) when no concrete class is registered, so a `if (!router)` guard is dead code and the
     * caller would instead hit a cryptic "router.X is not a function" TypeError. Gate on GetRegistration.
     */
    private resolveExternalReadRouterOrThrow(context: string): ExternalDataSourceReadRouter {
        const cf = MJGlobal.Instance.ClassFactory;
        if (!cf.GetRegistration(ExternalDataSourceReadRouter)) {
            throw new Error(`${context} is backed by an external data source but no ExternalDataSourceReadRouter is registered. Ensure @memberjunction/external-data-sources is loaded.`);
        }
        return cf.CreateInstance<ExternalDataSourceReadRouter>(ExternalDataSourceReadRouter)!;
    }

    /**
     * Guards external-data-source reads against silently bypassing Row-Level Security. A remote
     * system can't enforce MJ's RLS WHERE clauses, so if RLS would filter this user's rows we
     * refuse the read with a clear error rather than returning unfiltered data. Users exempt from
     * RLS (e.g. admins) get an empty clause and pass through — RLS wouldn't restrict them on an
     * MJ-DB entity either. Called from the external RunView and Load dispatch points.
     */
    protected assertExternalReadAllowedUnderRLS(entityInfo: EntityInfo, user: UserInfo): void {
        const rlsWhereClause = entityInfo.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Read, '');
        if (rlsWhereClause && rlsWhereClause.length > 0) {
            throw new Error(
                `Entity '${entityInfo.Name}' is backed by an external data source and has Row-Level Security that applies ` +
                `to this user. RLS cannot be enforced on a remote system, so external reads are refused for RLS-protected ` +
                `entities to avoid returning unfiltered data. Remove the RLS filter, or do not back this entity with an external data source.`,
            );
        }
    }

    /**
     * Rejects RunView params an external data source can't honor, rather than silently dropping
     * them. Most important is AfterKey (keyset pagination): the external read path only supports
     * offset paging, so a silently-dropped AfterKey would return the same page on every call — an
     * infinite loop / duplicate processing in deep-pagination jobs. Aggregates and a non-empty
     * UserSearchString likewise can't be evaluated remotely. Throws a clear error naming the param.
     */
    protected assertExternalRunViewParamsSupported(params: RunViewParams, entityName: string): void {
        if (params.AfterKey) {
            throw new Error(`Keyset pagination (AfterKey) is not supported for external-data-source entity '${entityName}'. Use StartRow/MaxRows offset paging instead.`);
        }
        if (params.Aggregates && params.Aggregates.length > 0) {
            throw new Error(`Aggregates are not supported for external-data-source entity '${entityName}'. Author an external MJ Query for aggregate results instead.`);
        }
        if (typeof params.UserSearchString === 'string' && params.UserSearchString.trim().length > 0) {
            throw new Error(`UserSearchString is not supported for external-data-source entity '${entityName}'. Use ExtraFilter instead.`);
        }
        // Apply the same forbidden-keyword screen the MJ-DB path runs on caller-supplied SQL
        // clauses before they're passed to the remote driver. The driver still parameterizes
        // values, but this blocks obvious injection of statement-terminating / DDL keywords.
        // NOTE: this is a deliberately conservative cross-dialect pre-filter applied to EVERY
        // external source, including MongoDB (whose real parser is MongoFilterTranslator) — a Mongo
        // filter containing a SQL-ish token is screened here even though Mongo never builds SQL.
        // Acceptable belt-and-suspenders; scope to SQL drivers if it ever proves noisy.
        const extraFilter = (params.ExtraFilter as string) || '';
        if (extraFilter && !this.ValidateUserProvidedSQLClause(extraFilter)) {
            throw new Error(`Invalid ExtraFilter clause for external-data-source entity '${entityName}': contains one or more forbidden keywords.`);
        }
        const orderBy = (params.OrderBy as string) || '';
        if (orderBy && !this.ValidateUserProvidedSQLClause(orderBy)) {
            throw new Error(`Invalid OrderBy clause for external-data-source entity '${entityName}': contains one or more forbidden keywords.`);
        }
    }

    /**
     * Folds a saved view's stored WhereClause and OrderByClause into the RunView params before
     * external dispatch. The external branch returns before the normal SQL path that applies
     * them, so without this a UserView over an external entity would silently return unfiltered,
     * unordered rows. The view's WhereClause is ANDed with any caller ExtraFilter; the view's
     * OrderByClause is used only when the caller supplied no OrderBy. Returns params unchanged
     * when there is no saved view.
     */
    protected async mergeExternalViewParams(
        params: RunViewParams,
        viewEntity: MJUserViewEntityExtended | null,
        user: UserInfo,
    ): Promise<RunViewParams> {
        if (!viewEntity) return params;
        const merged: RunViewParams = { ...params };
        const callerFilter = (params.ExtraFilter as string) || '';
        if (viewEntity.WhereClause && viewEntity.WhereClause.length > 0) {
            const renderedWhere = (await this.RenderViewWhereClause(viewEntity, user))?.trim();
            if (renderedWhere) {
                merged.ExtraFilter = callerFilter ? `(${callerFilter}) AND (${renderedWhere})` : renderedWhere;
            }
        }
        if ((!params.OrderBy || (params.OrderBy as string).length === 0) && viewEntity.OrderByClause) {
            merged.OrderBy = viewEntity.OrderByClause;
        }
        // The view's WhereClause/OrderByClause weren't covered by the pre-merge screen in
        // assertExternalRunViewParamsSupported — validate the MERGED clauses before they reach the
        // remote driver (mirrors the MJ-DB path, which validates the post-merge OrderBy).
        const mergedFilter = (merged.ExtraFilter as string) || '';
        if (mergedFilter && !this.ValidateUserProvidedSQLClause(mergedFilter)) {
            throw new Error(`Invalid effective filter for external-data-source view '${viewEntity.Name}': the saved view's WhereClause contains one or more forbidden keywords.`);
        }
        const mergedOrderBy = (merged.OrderBy as string) || '';
        if (mergedOrderBy && !this.ValidateUserProvidedSQLClause(mergedOrderBy)) {
            throw new Error(`Invalid effective OrderBy for external-data-source view '${viewEntity.Name}': the saved view's OrderByClause contains one or more forbidden keywords.`);
        }
        return merged;
    }

    /**
     * Checks the server's LocalCacheManager for cached data matching the client's request.
     * Returns the resolution if found (either 'current' or server-cached data to serve),
     * or null if the server cache doesn't have this data.
     */
    private async resolveFromServerCache(
        item: RunViewWithCacheCheckParams,
        index: number,
        entityLabel: string,
        contextUser?: UserInfo,
    ): Promise<{ status: 'current'; result: RunViewWithCacheCheckResult<never> } | { status: 'stale'; serverCached: { results: unknown[]; maxUpdatedAt: string; rowCount: number; totalRowCount?: number } } | null> {
        if (!LocalCacheManager.Instance.IsInitialized) return null;

        const rlsWhereClause = this.ComputeRunViewRLSWhereClause(item.params, contextUser);
        const fingerprint = LocalCacheManager.Instance.GenerateRunViewFingerprint(item.params, this.InstanceConnectionString, rlsWhereClause);
        const cached = await LocalCacheManager.Instance.GetRunViewResult(fingerprint);
        if (!cached) return null;

        const serverStatus = { maxUpdatedAt: cached.maxUpdatedAt, rowCount: cached.rowCount };
        if (this.isCacheCurrent(item.cacheStatus!, serverStatus)) {
            LogStatusEx({ message: `    ✅ [SmartCache CURRENT] "${entityLabel}" — client cache matches server cache, no DB hit`, verboseOnly: true });
            return { status: 'current', result: { viewIndex: index, status: 'current' } };
        }

        // Server has newer data than client — we can serve it directly from cache
        LogStatusEx({ message: `    📦 [SmartCache SERVE-FROM-CACHE] "${entityLabel}" — serving ${cached.rowCount} rows from server cache, no DB hit`, verboseOnly: true });
        return { status: 'stale', serverCached: cached };
    }

    /**
     * Packages server-cached data as a RunViewWithCacheCheckResult for return to the client.
     */
    private async serveFromServerCache<T = unknown>(
        viewIndex: number,
        serverCached: { results: unknown[]; maxUpdatedAt: string; rowCount: number; totalRowCount?: number; aggregateResults?: AggregateResult[] },
        callerFields: string[] | null = null,
    ): Promise<RunViewWithCacheCheckResult<T>> {
        // The server cache stores the full-width superset — project down to the
        // caller's requested fields (∪ PK) before returning, exactly like the
        // ProviderBase hit path. Serving unprojected rows here previously leaked
        // whatever shape happened to be cached to every subsequent caller.
        const results = callerFields
            ? ProjectRowsToFields(serverCached.results as Record<string, unknown>[], callerFields)
            : serverCached.results;
        return {
            viewIndex,
            status: 'stale',
            results: results as T[],
            maxUpdatedAt: serverCached.maxUpdatedAt,
            rowCount: serverCached.totalRowCount ?? serverCached.rowCount,
            // Carry aggregates through (B40-family, 4th drop). The server slot stores them and
            // GetRunViewResult returns them, but this serve-leg's inline serverCached type omitted
            // the field, so TypeScript could not flag the drop. Both callers (noCacheStatus + stale)
            // now widen their type to match, so the field flows.
            aggregateResults: serverCached.aggregateResults,
        };
    }

    /**
     * Runs a differential query and returns only changes since the client's cached state.
     * Includes updated/created rows and deleted record IDs.
     * Falls back to full query if hidden deletes are detected.
     */
    protected async runDifferentialQueryAndReturn<T = unknown>(
        params: RunViewParams,
        entityInfo: EntityInfo,
        clientMaxUpdatedAt: string,
        clientRowCount: number,
        serverStatus: { maxUpdatedAt?: string; rowCount?: number },
        whereSQL: string,
        viewIndex: number,
        contextUser?: UserInfo,
        callerFields: string[] | null = null,
    ): Promise<RunViewWithCacheCheckResult<T>> {
        try {
            let updatedRows: T[];
            let deletedRecordIDs: string[];
            try {
                updatedRows = await this.getUpdatedRowsSince<T>(params, entityInfo, clientMaxUpdatedAt, whereSQL, contextUser);
                const rowLimit = GetOrCreateReadLimits().ViewRows(params, contextUser, entityInfo.UserViewMaxRows);
                deletedRecordIDs = await this.getDeletedRecordIDsSince(entityInfo.ID, clientMaxUpdatedAt, contextUser, rowLimit);
            } catch (diffErr) {
                if (diffErr instanceof ReadLimitError) {
                    LogStatus(`Differential skipped for ${entityInfo.Name}: delta exceeded read limit. Falling back to full refresh.`);
                    return this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
                }
                throw diffErr;
            }

            // Validation: detect hidden deletes not tracked in RecordChanges
            const clientMaxUpdatedDate = this.parseClientTimestamp(clientMaxUpdatedAt);
            if (!clientMaxUpdatedDate) {
                // Unparseable client timestamp — can't trust the differential math; fall
                // back to a full refresh (cached wide + projected, like every other leg).
                return this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
            }
            const newInserts = updatedRows.filter(row => {
                const createdAt = (row as Record<string, unknown>)['__mj_CreatedAt'];
                if (!createdAt) return false;
                const created = new Date(String(createdAt));
                return !isNaN(created.getTime()) && created > clientMaxUpdatedDate;
            }).length;

            const serverRowCount = serverStatus.rowCount ?? 0;
            const impliedDeletes = clientRowCount + newInserts - serverRowCount;
            const actualDeletes = deletedRecordIDs.length;

            if (impliedDeletes < 0) {
                LogStatus(`Differential validation failed for ${entityInfo.Name}: impliedDeletes=${impliedDeletes} (negative). Falling back to full refresh.`);
                return this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
            }

            if (impliedDeletes > actualDeletes) {
                LogStatus(`Differential validation failed for ${entityInfo.Name}: hidden deletes detected (implied=${impliedDeletes}, actual=${actualDeletes}). Falling back to full refresh.`);
                return this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
            }

            // Compute maxUpdatedAt BEFORE projection — the caller may not have
            // requested __mj_UpdatedAt, and projection would strip it.
            const newMaxUpdatedAt = updatedRows.length > 0
                ? this.extractMaxUpdatedAt(updatedRows)
                : serverStatus.maxUpdatedAt || new Date().toISOString();

            // Project differential rows to the caller's shape — the client merges these
            // into its per-Fields cache slot, so the shapes must match by construction.
            const projectedRows = callerFields
                ? ProjectRowsToFields(updatedRows as Record<string, unknown>[], callerFields) as T[]
                : updatedRows;

            // Never OFFER a differential the client is structurally unable to merge.
            //
            // The client refuses a delta merge for MaxRows/StartRow (subset) and aggregate-bearing
            // slots — the row window and the aggregate are not derivable from a row delta in JS.
            // But its decline path THROWS, inside a Promise.all over the whole batch, with no
            // refetch available (a differential reply carries only a delta). So one such slot
            // fails the caller's entire RunViews call.
            //
            // Verified reachable, not theoretical: a CacheLocal slot with `Aggregates`, and one
            // with a merely DEFENSIVE `MaxRows: 50` over 3 rows (a cap that does not even
            // truncate), both threw after a single external change. A returning browser with a
            // persistent IndexedDB slot is the ordinary path in.
            //
            // Deciding it HERE is the right seam: the server is the only party that can still
            // produce full data at this point, and runFullQueryAndCacheResult is the same
            // fallback the implied-deletes validation above already uses. The client then takes
            // its 'stale' branch, which carries a complete result set.
            const isSubsetShape = (params.MaxRows != null && params.MaxRows > 0)
                || (params.StartRow != null && params.StartRow > 0);
            const hasAggregateShape = !!params.Aggregates && params.Aggregates.length > 0;
            if (isSubsetShape || hasAggregateShape) {
                LogStatus(`Differential skipped for ${entityInfo.Name}: ${isSubsetShape ? 'subset (MaxRows/StartRow)' : 'aggregate-bearing'} params cannot be merged from a delta. Falling back to full refresh.`);
                return this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
            }

            return {
                viewIndex,
                status: 'differential',
                differentialData: { updatedRows: projectedRows, deletedRecordIDs },
                maxUpdatedAt: newMaxUpdatedAt,
                rowCount: serverStatus.rowCount,
            };
        } catch (e) {
            LogError(e);
            return GenericDatabaseProvider.cacheViewFailure<T>(viewIndex, e);
        }
    }

    /**
     * Gets IDs of records deleted since a given timestamp.
     * Uses dialect-neutral quoting. Subclasses can override for parameterized queries.
     */
    protected async getDeletedRecordIDsSince(
        entityID: string,
        sinceTimestamp: string,
        contextUser?: UserInfo,
        rowLimit = GetOrCreateReadLimits().ViewRows({}, contextUser),
    ): Promise<string[]> {
        const top = Number.isFinite(rowLimit) ? this.BuildTopClause(rowLimit + 1) : '';
        const limit = Number.isFinite(rowLimit) ? this.BuildNonPaginatedLimitSQL(rowLimit + 1) : '';
        const sql = `SELECT DISTINCT ${top} ${this.QuoteIdentifier('RecordID')} FROM ${this.QuoteSchemaAndView(this.MJCoreSchemaName, 'vwRecordChanges')} WHERE ${this.QuoteIdentifier('EntityID')} = '${entityID}' AND ${this.QuoteIdentifier('Type')} = 'Delete' AND ${this.QuoteIdentifier('ChangedAt')} > '${sinceTimestamp}' ${limit}`;
        const results = await this.ExecuteSQL<Record<string, unknown>>(sql, undefined, undefined, contextUser);
        GetOrCreateReadLimits().AssertRows(results.length, rowLimit);
        return results.map(r => String(r['RecordID']));
    }

    /**
     * Gets rows updated/created since a given timestamp.
     * Uses dialect-neutral quoting and TransformExternalSQLClause for OrderBy.
     */
    protected async getUpdatedRowsSince<T = unknown>(
        params: RunViewParams,
        entityInfo: EntityInfo,
        sinceTimestamp: string,
        whereSQL: string,
        contextUser?: UserInfo,
    ): Promise<T[]> {
        const timestampFilter = `${this.QuoteIdentifier('__mj_UpdatedAt')} > '${sinceTimestamp}'`;
        const combinedWhere = whereSQL
            ? `(${whereSQL}) AND ${timestampFilter}`
            : timestampFilter;

        const fields = params.Fields && params.Fields.length > 0
            ? params.Fields.map(f => this.QuoteIdentifier(f)).join(', ')
            : '*';

        const limits = GetOrCreateReadLimits();
        const rowLimit = limits.ViewRows(params, contextUser, entityInfo.UserViewMaxRows);
        const top = Number.isFinite(rowLimit) ? this.BuildTopClause(rowLimit + 1) : '';
        let sql = `SELECT ${top} ${fields} FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseView)} WHERE ${combinedWhere}`;

        const orderBy = this.TransformExternalSQLClause((params.OrderBy as string) || '', entityInfo);
        if (orderBy.length > 0) {
            if (!this.ValidateUserProvidedSQLClause(orderBy))
                throw MarkClientSafeRefusal(new Error(`Invalid OrderBy clause: ${orderBy}`));
            this.AssertClauseFragmentIsSingleStatement(orderBy, 'OrderBy');
            sql += ` ORDER BY ${orderBy}`;
        }

        if (Number.isFinite(rowLimit)) {
            const limitSQL = this.BuildNonPaginatedLimitSQL(rowLimit + 1);
            if (limitSQL) sql += ' ' + limitSQL;
        }
        const rows = await this.ExecuteSQL<T>(sql, undefined, undefined, contextUser);
        limits.AssertRows(rows.length, rowLimit);
        return rows;
    }

    /**************************************************************************/
    // RunQueriesWithCacheCheck — Shared Implementation
    /**************************************************************************/

    /**
     * Smart cache validation for batch RunQueries.
     * For each query, if cacheStatus is provided, checks CacheValidationSQL to determine staleness.
     * Returns 'current' if cache is valid, 'stale' with fresh data, or 'no_validation' if
     * the query has no CacheValidationSQL configured.
     */
    public async RunQueriesWithCacheCheck<T = unknown>(
        params: RunQueryWithCacheCheckParams[],
        contextUser?: UserInfo,
    ): Promise<RunQueriesWithCacheCheckResponse<T>> {
        try {
            const user = contextUser || this.CurrentUser;
            if (!user) {
                return { success: false, results: [], errorMessage: 'No user context available' };
            }
            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(params.length);

            const itemsNeedingCacheCheck: Array<{ index: number; item: RunQueryWithCacheCheckParams; query: MJQueryEntityExtended }> = [];
            const itemsWithoutCacheCheck: Array<{ index: number; item: RunQueryWithCacheCheckParams }> = [];
            const itemsWithoutValidationSQL: Array<{ index: number; item: RunQueryWithCacheCheckParams; query: MJQueryEntityExtended }> = [];
            const firstFetchWithValidation: Array<{ index: number; item: RunQueryWithCacheCheckParams; query: MJQueryEntityExtended }> = [];
            const errorResults: RunQueryWithCacheCheckResult<T>[] = [];

            for (let i = 0; i < params.length; i++) {
                const item = params[i];
                const query = this.resolveQuery(item.params);
                if (!query) {
                    errorResults.push({ queryIndex: i, queryId: item.params.QueryID || '', status: 'error', errorMessage: `Query not found: ${item.params.QueryID || item.params.QueryName}` });
                    continue;
                }

                const runCheck = GenericDatabaseProvider.userCanRunQuery(query, user);
                if (!runCheck.canRun) {
                    const deniedMsg = runCheck.deniedEntities.length > 0
                        ? ` Denied entities: ${runCheck.deniedEntities.join(', ')}.`
                        : '';
                    errorResults.push({ queryIndex: i, queryId: query.ID, status: 'error', errorMessage: `User does not have permission to run query: ${query.Name}.${deniedMsg}` });
                    continue;
                }

                if (!item.cacheStatus) {
                    if (query.CacheValidationSQL) {
                        // First fetch for a validated query — run the validation status
                        // anyway so the fresh response is STAMPED with the validation
                        // SQL's maxUpdatedAt/rowCount. Slots stamped from result rows
                        // (always '' for aggregate queries) could never validate
                        // 'current' on subsequent checks.
                        firstFetchWithValidation.push({ index: i, item, query });
                    } else {
                        itemsWithoutCacheCheck.push({ index: i, item });
                    }
                    continue;
                }

                if (!query.CacheValidationSQL) {
                    itemsWithoutValidationSQL.push({ index: i, item, query });
                    continue;
                }

                itemsNeedingCacheCheck.push({ index: i, item, query });
            }

            const cacheStatusResults = await this.getBatchedQueryCacheStatus(
                [...itemsNeedingCacheCheck, ...firstFetchWithValidation], contextUser);

            const staleItems: Array<{ index: number; params: RunQueryParams; query: MJQueryEntityExtended }> = [];
            const currentResults: RunQueryWithCacheCheckResult<T>[] = [];

            for (const { index, item, query } of itemsNeedingCacheCheck) {
                const serverStatus = cacheStatusResults.get(index);
                if (!serverStatus || !serverStatus.success) {
                    errorResults.push({ queryIndex: index, queryId: query.ID, status: 'error', errorMessage: serverStatus?.errorMessage || 'Failed to get cache status' });
                    continue;
                }

                if (this.isCacheCurrent(item.cacheStatus!, serverStatus)) {
                    currentResults.push({ queryIndex: index, queryId: query.ID, status: 'current' });
                } else {
                    staleItems.push({ index, params: item.params, query });
                }
            }

            const fullQueryPromises: Promise<RunQueryWithCacheCheckResult<T>>[] = [
                ...itemsWithoutCacheCheck.map(({ index, item }) =>
                    this.runFullQueryAndReturnForQuery<T>(item.params, index, 'stale', contextUser),
                ),
                ...itemsWithoutValidationSQL.map(({ index, item, query }) =>
                    this.runFullQueryAndReturnForQuery<T>(item.params, index, 'no_validation', contextUser, query.ID),
                ),
                // First fetches for validated queries — fresh rows stamped with the
                // validation SQL's status so the slot can validate 'current' later
                ...firstFetchWithValidation.map(({ index, item, query }) =>
                    this.runFullQueryAndReturnForQuery<T>(item.params, index, 'stale', contextUser, query.ID, cacheStatusResults.get(index)),
                ),
                // Stale items — same stamping rationale; the status was already computed
                ...staleItems.map(({ index, params: queryParams, query }) =>
                    this.runFullQueryAndReturnForQuery<T>(queryParams, index, 'stale', contextUser, query.ID, cacheStatusResults.get(index)),
                ),
            ];

            const fullQueryResults = await Promise.all(fullQueryPromises);
            const allResults = [...errorResults, ...currentResults, ...fullQueryResults];
            allResults.sort((a, b) => a.queryIndex - b.queryIndex);

            return { success: true, results: allResults };
        } catch (e) {
            LogError(e);
            return { success: false, results: [], errorMessage: e instanceof Error ? e.message : String(e) };
        }
    }

    /**
     * B45 override of the RunQuery cache-serve seam — enforce the SAME authorization on a
     * cache HIT that the miss path enforces. Resolution uses `resolveQuery()` (QueryEngine as
     * the single source of truth, with CategoryPath disambiguation of same-named queries — the
     * B46 pairing), and authorization is the FULL `MJQueryEntityExtended.UserCanRun` (roles +
     * entity CanRead + recursive composition) — exactly the check `ValidateQueryForExecution`
     * applies before a real execution. The base's roles-only check would let a user read cached
     * rows of a query whose underlying entities they cannot read.
     *
     * Non-throwing by contract: any resolution error degrades to `resolvable: false`, which the
     * gate treats as "fall through to authorized execution" — one extra query run, never an
     * unauthorized serve and never a crashed cache path.
     */
    protected override ResolveQueryCacheAuthorization(params: RunQueryParams, user?: UserInfo): QueryCacheAuthorization {
        try {
            const query = this.resolveQuery(params);
            if (!query) {
                return { resolvable: false, authorized: false };
            }
            return {
                resolvable: true,
                authorized: !user || GenericDatabaseProvider.userCanRunQuery(query, user).canRun,
                categoryPath: query.CategoryPath,
                queryName: query.Name
            };
        } catch (e) {
            LogStatusEx({ message: `ResolveQueryCacheAuthorization: resolution failed (${e instanceof Error ? e.message : String(e)}) — treating as unresolvable.`, verboseOnly: true });
            return { resolvable: false, authorized: false };
        }
    }

    /**
     * Resolves a query from RunQueryParams (by ID or Name+CategoryPath).
     * Uses QueryEngine as the single source of truth for query metadata.
     */
    protected resolveQuery(params: RunQueryParams): MJQueryEntityExtended | undefined {
        const engineQueries = QueryEngine.Instance?.Queries;
        if (!engineQueries || engineQueries.length === 0) return undefined;

        if (params.QueryID) {
            return engineQueries.find(q => UUIDsEqual(q.ID, params.QueryID));
        }

        if (params.QueryName) {
            const lowerName = params.QueryName.trim().toLowerCase();
            const matches = engineQueries.filter(q => q.Name.trim().toLowerCase() === lowerName);
            if (matches.length === 0) return undefined;
            if (matches.length === 1) return matches[0];

            if (params.CategoryPath) {
                const byPath = matches.find(
                    q => q.CategoryPath.toLowerCase() === params.CategoryPath?.toLowerCase(),
                );
                if (byPath) return byPath;
            }

            if (params.CategoryID) {
                const byId = matches.find(q => UUIDsEqual(q.CategoryID, params.CategoryID));
                if (byId) return byId;

                const resolvedCategoryId = this.resolveCategoryPath(params.CategoryPath ?? '');
                if (resolvedCategoryId) {
                    const byResolvedPath = matches.find(q => UUIDsEqual(q.CategoryID, resolvedCategoryId));
                    if (byResolvedPath) return byResolvedPath;
                }
            }

            return matches[0];
        }

        return undefined;
    }

    private static readonly RESTRICTED_MAGIC_LINK_ARTIFACT_QUERY_IDS = new Set<string>([
        '34d2d4d2-c727-4366-996f-3aaf87fc103e', // GetArtifactVersionsByID
        '8f84dfb4-c38e-4b8d-80e7-9ccf30039e77', // GetConversationComplete
        'ee272535-9d1d-4e4b-8613-1332cb564501', // GetConversationArtifactsMap
        'a1b2c3d4-e5f6-4789-abcd-123456789abc', // GetConversationArtifactsForAgent
    ]);

    private static isMagicLinkRestrictedArtifactQuery(query: MJQueryEntityExtended, user: UserInfo | undefined): boolean {
        if (!user || (!user.IsMagicLinkAnonymous && !user.MagicLinkScope)) {
            return false;
        }
        if (query.ID && GenericDatabaseProvider.RESTRICTED_MAGIC_LINK_ARTIFACT_QUERY_IDS.has(NormalizeUUID(query.ID))) {
            return true;
        }
        const normalized = (query.Name ?? '').trim().toLowerCase();
        return (
            normalized === 'getartifactversionsbyid' ||
            normalized === 'getconversationcomplete' ||
            normalized === 'getconversationartifactsmap' ||
            normalized === 'getconversationartifactsforagent'
        );
    }

    /**
     * {@link MJQueryEntityExtended.UserCanRun}, refusing magic-link principals the built-in
     * artifact/conversation queries first. Every saved-query gate (execution, cache serve,
     * cache-checked batch) authorizes through here.
     */
    private static userCanRunQuery(query: MJQueryEntityExtended, user: UserInfo): { canRun: boolean; deniedEntities: string[] } {
        if (GenericDatabaseProvider.isMagicLinkRestrictedArtifactQuery(query, user)) {
            return { canRun: false, deniedEntities: ['MJ: Artifacts', 'MJ: Conversations'] };
        }
        return query.UserCanRun(user);
    }

    /**
     * Validates that a query can be executed by the given user. Checks both permissions
     * and approval status. Permission failures throw an error. Non-approved status
     * emits a console warning but allows execution to proceed, enabling query testing
     * before formal approval.
     *
     * @param query - The resolved MJQueryEntityExtended to validate
     * @param contextUser - The user attempting to execute the query
     * @throws Error if the user does not have permission to run the query
     */
    protected ValidateQueryForExecution(query: MJQueryEntityExtended, contextUser?: UserInfo): void {
        const user = contextUser || this.CurrentUser;
        if (user) {
            const result = GenericDatabaseProvider.userCanRunQuery(query, user);
            if (!result.canRun) {
                const deniedMsg = result.deniedEntities.length > 0
                    ? ` Denied entities: ${result.deniedEntities.join(', ')}.`
                    : '';
                throw MarkClientSafeRefusal(new Error(
                    `User does not have permission to run query '${query.Name}' (ID: ${query.ID}).${deniedMsg}`
                ));
            }
        }

        if (query.Status !== 'Approved') {
            LogStatus(`WARNING: Executing query '${query.Name}' (ID: ${query.ID}) with status '${query.Status}'. Query has not been approved.`);
        }
    }

    /**
     * Resolves a category path string to a QueryCategoryInfo ID.
     */
    protected resolveCategoryPath(categoryPath: string): string | null {
        if (!categoryPath) return null;
        const segments = categoryPath.split('/').map(s => s.trim()).filter(s => s.length > 0);
        if (segments.length === 0) return null;

        let currentCategory: QueryCategoryInfo | null = null;
        for (const segment of segments) {
            const parentId: string | null = currentCategory !== null ? currentCategory.ID : null;
            currentCategory = this.QueryCategories.find(cat =>
                cat.Name.trim().toLowerCase() === segment.toLowerCase() && UUIDsEqual(cat.ParentID, parentId),
            ) ?? null;
            if (!currentCategory) return null;
        }
        return currentCategory?.ID || null;
    }

    /**
     * Executes cache status checks for multiple queries using their CacheValidationSQL.
     * Default: parallel individual queries. SQL Server overrides for batch execution.
     */
    protected async getBatchedQueryCacheStatus(
        items: Array<{ index: number; item: RunQueryWithCacheCheckParams; query: MJQueryEntityExtended }>,
        contextUser?: UserInfo,
    ): Promise<Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>> {
        const results = new Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>();
        if (items.length === 0) return results;

        const promises = items.map(async ({ index, query }) => {
            try {
                const rows = await this.ExecuteSQL<Record<string, unknown>>(query.CacheValidationSQL!, undefined, undefined, contextUser);
                if (rows && rows.length > 0) {
                    const row = rows[0];
                    results.set(index, {
                        success: true,
                        rowCount: Number(row['RowCount']),
                        maxUpdatedAt: row['MaxUpdatedAt'] ? new Date(String(row['MaxUpdatedAt'])).toISOString() : undefined,
                    });
                } else {
                    results.set(index, { success: true, rowCount: 0, maxUpdatedAt: undefined });
                }
            } catch (e) {
                results.set(index, { success: false, errorMessage: e instanceof Error ? e.message : String(e) });
            }
        });

        await Promise.all(promises);
        return results;
    }

    /**
     * Runs a full query and returns results with cache metadata.
     */
    protected async runFullQueryAndReturnForQuery<T = unknown>(
        params: RunQueryParams,
        queryIndex: number,
        status: 'stale' | 'no_validation',
        contextUser?: UserInfo,
        queryId?: string,
        validationStamp?: { maxUpdatedAt?: string; rowCount?: number },
    ): Promise<RunQueryWithCacheCheckResult<T>> {
        const result = await this.InternalRunQuery(params, contextUser);
        if (!result.Success) {
            const failure: RunQueryWithCacheCheckResult<T> = {
                queryIndex,
                queryId: queryId || result.QueryID || '',
                status: 'error',
                errorMessage: result.ErrorMessage || 'Unknown error executing query',
            };
            return IsClientSafeRefusal(result) ? MarkClientSafeRefusal(failure) : failure;
        }
        // Stamp the response with the VALIDATION SQL's status when available.
        // Extracting maxUpdatedAt from result rows is meaningless for aggregate
        // queries (no __mj_UpdatedAt column → always '') — a slot stamped that way
        // could never validate 'current' against the validation SQL's MAX once
        // underlying rows exist. The validation stamp is exactly the value the next
        // cache check compares against, so slots stamped with it validate correctly
        // by construction.
        const maxUpdatedAt = validationStamp?.maxUpdatedAt ?? this.extractMaxUpdatedAt(result.Results);
        const rowCount = validationStamp?.rowCount ?? result.Results.length;
        return {
            queryIndex,
            queryId: result.QueryID,
            status,
            results: result.Results as T[],
            maxUpdatedAt,
            rowCount,
        };
    }

    /**************************************************************************/
    // InternalRunQuery — Shared Pipeline Implementation
    /**************************************************************************/

    protected static renderReadQuery(...args: Parameters<typeof RenderPipeline.Run>): RenderResult {
        try {
            return RenderPipeline.Run(...args);
        } catch (error) {
            if (error instanceof Error && !IsClientSafeRefusal(error)) {
                if (/^(?:Referenced query not found: "[^"\n]+"|Parameter validation failed: |Unknown parameter: '[^'\n]+'|Required parameter '[^'\n]+' is missing)/.test(error.message)) {
                    throw MarkClientSafeRefusal(error);
                }
                const boolIdx = error.message.indexOf('Invalid boolean: ');
                if (boolIdx >= 0) {
                    const marker = '(expected true, false, 1 or 0)';
                    const markerIdx = error.message.indexOf(marker, boolIdx);
                    const lineEnd = error.message.indexOf('\n', boolIdx);
                    if (markerIdx > boolIdx && (lineEnd < 0 || markerIdx < lineEnd)) {
                        throw MarkClientSafeRefusal(new Error(error.message.slice(boolIdx, markerIdx + marker.length)));
                    }
                }
            }
            throw error;
        }
    }

    /**
     * Full query execution pipeline: resolve → validate → compose → template → cache check →
     * execute → paginate → audit → cache store. Platform providers inherit this; only
     * `ExecuteSQL()` is platform-specific.
     */
    protected async InternalRunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult> {
        // Route ad-hoc SQL queries to dedicated handler
        if (params.SQL) {
            return this.ExecuteAdhocQuery(params, contextUser);
        }

        let finalSQL: string | undefined;
        try {
            const limits = GetOrCreateReadLimits();
            const queryRowLimit = limits.QueryRows(params.MaxRows, contextUser);
            // Find and validate query
            const query = this.findAndValidateQuery(params, contextUser);

            // Process parameters (composition + Nunjucks templates)
            const resolved = this.processQueryParameters(query, params.Parameters, contextUser);
            finalSQL = resolved.finalSQL;
            const appliedParameters = resolved.appliedParameters;

            // ── External data source dispatch ──
            // Queries bound to an external data source execute their (now fully-rendered)
            // native SQL via the driver, not the MJ DB. No-op for MJ-DB queries.
            //
            // NOTE (RLS asymmetry — intentional): unlike the external RunView/Load paths, which REFUSE
            // to run when an entity has a Row-Level-Security clause (assertExternalReadAllowedUnderRLS,
            // since RLS can't be enforced on the remote system), the Query path does NOT apply that
            // refusal. This matches MJ's general model that a saved Query is trusted, admin-authored
            // raw SQL gated by query-level permissions — not by per-entity RLS. If a source backs an
            // RLS-protected entity, the query author is responsible for scoping the SQL (and the source
            // credential should be least-privilege). Do not assume EDS RLS covers the Query path.
            if (query.ExternalDataSourceID) {
                const externalRouter = this.resolveExternalReadRouterOrThrow(`Query '${query.Name}'`);
                return await this.runExternalQueryWithCache(query, finalSQL, params, externalRouter, contextUser);
            }

            // Execute query — use SQL-level paging when requested, else fetch all rows
            const useSQLPaging = QueryPagingEngine.ShouldPage(params.StartRow, params.MaxRows);
            let paginatedResult: Record<string, unknown>[];
            let totalRowCount: number;
            let executionTime: number;
            let fullResult: Record<string, unknown>[] | undefined;

            if (useSQLPaging) {
                // Check paged cache before executing SQL
                const pagedCacheHit = await this.checkPagedQueryCache(query, params, appliedParameters);
                if (pagedCacheHit) {
                    return pagedCacheHit;
                }

                const paging = QueryPagingEngine.WrapWithPaging(
                    finalSQL,
                    QueryPagingEngine.ResolveStartRow(params.StartRow),
                    params.MaxRows!,
                    this.PlatformKey as DatabasePlatform,
                );

                // Execute data + count queries in parallel
                const start = Date.now();
                const [dataResult, countResult] = await Promise.all([
                    this.ExecuteSQL<Record<string, unknown>>(paging.DataSQL, undefined, undefined, contextUser),
                    this.ExecuteSQL<Record<string, unknown>>(paging.CountSQL, undefined, undefined, contextUser),
                ]);
                executionTime = Date.now() - start;
                if (!dataResult) throw new Error('Error executing paged query SQL');

                paginatedResult = dataResult;
                totalRowCount = countResult?.[0]?.TotalRowCount != null
                    ? Number(countResult[0].TotalRowCount)
                    : paginatedResult.length;
            } else {
                // Check full-result cache before executing
                const cachedResult = await this.checkQueryCache(query, params, appliedParameters);
                if (cachedResult) {
                    limits.AssertRows(cachedResult.Results.length, queryRowLimit);
                    return cachedResult;
                }

                // No paging requested — bound full query by queryRowLimit + 1 so overflow is refused cleanly
                const fullExecSQL = Number.isFinite(queryRowLimit)
                    ? QueryPagingEngine.WrapWithMaxRows(finalSQL, queryRowLimit + 1, this.PlatformKey as DatabasePlatform)
                    : finalSQL;
                const timing = await this.executeQueryWithTiming(fullExecSQL, contextUser);
                executionTime = timing.executionTime;
                fullResult = timing.result;
                limits.AssertRows(fullResult.length, queryRowLimit);

                const paginated = this.applyQueryPagination(fullResult, params);
                paginatedResult = paginated.paginatedResult;
                totalRowCount = paginated.totalRowCount;

                // Cache full (unpaginated) results if enabled (fire-and-forget)
                void this.cacheQueryResults(query, params.Parameters || {}, fullResult);
            }

            // Optional, additive post-query enrichment (e.g. append an ML prediction
            // column). Awaited so the appended columns are present in the response.
            // Fully decoupled + resilient: resolves the enricher via the ClassFactory
            // (no-op when none is registered — i.e. the providing package isn't loaded),
            // and on ANY failure logs and leaves the rows untouched so a scoring problem
            // never breaks the query. Runs after paging so only the returned page is scored.
            if (params.Enrichment?.EnricherKey) {
                paginatedResult = await this.enrichQueryResults(paginatedResult, params, query, contextUser);
            }

            // Handle audit logging (fire-and-forget)
            this.auditQueryExecution(query, params, finalSQL, paginatedResult.length, totalRowCount, executionTime, contextUser);

            return {
                Success: true,
                QueryID: query.ID,
                QueryName: query.Name,
                Results: paginatedResult,
                RowCount: paginatedResult.length,
                TotalRowCount: totalRowCount,
                PageNumber: useSQLPaging
                    ? Math.floor(QueryPagingEngine.ResolveStartRow(params.StartRow) / params.MaxRows!) + 1
                    : undefined,
                PageSize: useSQLPaging ? params.MaxRows! : undefined,
                ExecutionTime: executionTime,
                ErrorMessage: '',
                AppliedParameters: appliedParameters,
                RenderedSQL: finalSQL,
                CacheHit: false
            };
        } catch (e) {
            if (this.isConnectionError(e)) {
                throw e;
            }

            LogError(e);
            return ReadLimits.QueryFailure(params, e instanceof Error ? e : undefined);
        }
    }

    /**
     * Batch query execution — runs all queries in parallel.
     */
    protected async InternalRunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<RunQueryResult[]> {
        return Promise.all(params.map(p => this.InternalRunQuery(p, contextUser)));
    }

    /**
     * Executes an ad-hoc SQL query directly, with security validation.
     * SQL must be a SELECT or WITH (CTE) statement — mutations are rejected.
     */
    protected async ExecuteAdhocQuery(params: RunQueryParams, contextUser?: UserInfo, limits?: ReadLimits): Promise<RunQueryResult> {
        try {
            const validator = SQLExpressionValidator.Instance;
            const validation = validator.ValidateFullQuery(params.SQL!, this.PlatformKey);
            const statementCheck = IsReadOnlyQuery(params.SQL!, this.Dialect);
            if (!validation.valid || !statementCheck.IsReadOnly) {
                return MarkClientSafeRefusal({
                    Success: false,
                    QueryID: '',
                    QueryName: 'Ad-Hoc Query',
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 0,
                    ErrorMessage: !validation.valid
                        ? validation.error || 'SQL validation failed'
                        : `Ad-hoc SQL must be a single read query: ${statementCheck.Reason}.`,
                });
            }

            const effectiveLimits = limits ?? GetEnforcedReadLimits();
            const { rows, totalRowCount, executionTime } = await this.runAdhocSQL(params, contextUser, effectiveLimits);

            return {
                Success: true,
                QueryID: '',
                QueryName: 'Ad-Hoc Query',
                Results: rows,
                RowCount: rows.length,
                TotalRowCount: totalRowCount,
                ExecutionTime: executionTime,
                ErrorMessage: '',
            };
        } catch (e) {
            LogError(e);
            return ReadLimits.QueryFailure({ QueryName: 'Ad-Hoc Query' }, e instanceof Error ? e : undefined);
        }
    }

    /**
     * Runs validated ad-hoc SQL. It is rendered the way caller-supplied SQL always is: composition
     * tokens resolved, comments removed, and a single read query required. With `MaxRows` the
     * database returns that page and a count runs beside it, as for saved queries, so the server
     * sends one page rather than every row; without it every row is returned, offset by `StartRow`
     * when one is given. `TimeoutSeconds` limits every statement the run sends.
     */
    private async runAdhocSQL(
        params: RunQueryParams,
        contextUser?: UserInfo,
        // Ad-hoc SQL is always bounded for non-system callers (unless inside an explicit unbounded server read scope).
        limits: ReadLimits = GetEnforcedReadLimits(),
    ): Promise<{ rows: Record<string, unknown>[]; totalRowCount: number; executionTime: number }> {
        const max = limits.QueryRows(params.MaxRows, contextUser);
        const usePaging = QueryPagingEngine.ShouldPage(params.StartRow, params.MaxRows);
        const startRow = QueryPagingEngine.ResolveStartRow(params.StartRow);
        const rendered = GenericDatabaseProvider.renderReadQuery(params.SQL!, {
            Platform: this.PlatformKey as DatabasePlatform,
            ContextUser: contextUser,
            RequireReadStatement: true,
            ...(usePaging
                ? { Paging: { StartRow: startRow, MaxRows: params.MaxRows! } }
                : (Number.isFinite(max) ? { MaxRows: ReadLimits.FetchRows(max, params.MaxRows) } : {})),
        });
        this.AssertAdhocReadAllowed(rendered.Trace.AfterTemplates, contextUser);
        const options = this.adhocSQLOptions(params);
        if (!usePaging) {
            const { result, executionTime } = await this.executeQueryWithTiming(rendered.FinalSQL, contextUser, undefined, options);
            limits.AssertRows(result.length, max);
            const { paginatedResult, totalRowCount } = this.applyQueryPagination(result, params);
            return { rows: paginatedResult, totalRowCount, executionTime };
        }
        const start = Date.now();
        const [dataResult, total] = await Promise.all([
            this.ExecuteSQL<Record<string, unknown>>(rendered.FinalSQL, undefined, options, contextUser),
            this.countAdhocRows(rendered.PagingResult?.CountSQL ?? null, options, contextUser),
        ]);
        const rows = dataResult ?? [];
        return { rows, totalRowCount: total ?? startRow + rows.length, executionTime: Date.now() - start };
    }

    /**
     * SECURITY — what ad-hoc SQL may read, checked in the provider so that every in-process caller
     * (agents, data contexts, actions, resolvers) is covered. `sql` is the rendered statement,
     * before the server's own paging wrap. Every table it reads must be an entity base view the
     * caller can read unscoped: CanRead with no row-level filter, because raw SQL does not apply one
     * ({@link ClientClauseScreen.AssertStatementReadsUnscopedEntityViews}). The system user runs
     * the server's own SQL and is not checked, but only when passed explicitly: a run with no
     * acting user is refused.
     *
     * @throws Error when the caller may not run `sql`
     */
    protected AssertAdhocReadAllowed(sql: string, contextUser?: UserInfo): void {
        if (!contextUser) {
            throw MarkClientSafeRefusal(new Error('Invalid ad-hoc SQL: no acting user was passed — refusing'));
        }
        if (IsSystemUser(contextUser)) {
            return;
        }
        ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(sql, this.Entities, ClientClauseScreen.DialectFor(this), contextUser, 'ad-hoc SQL');
    }

    /**
     * The total row count for a page of ad-hoc SQL, or `null` when it cannot be had. A count that
     * fails does not fail the run: some queries page fine but cannot be counted (duplicate column
     * names are legal in a result but not inside the count's wrap), so the caller reports a lower
     * bound instead.
     */
    private async countAdhocRows(countSQL: string | null, options: ExecuteSQLOptions, contextUser?: UserInfo): Promise<number | null> {
        if (!countSQL) return null;
        try {
            const countResult = await this.ExecuteSQL<{ TotalRowCount: number }>(countSQL, undefined, options, contextUser);
            const total = Number(countResult?.[0]?.TotalRowCount);
            return Number.isFinite(total) && total >= 0 ? Math.floor(total) : null;
        } catch (e) {
            LogError(`Ad-hoc query row count failed; reporting a lower-bound total. ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /** The options every statement of an ad-hoc run uses: caller-SQL protections, plus its timeout. */
    private adhocSQLOptions(params: RunQueryParams): ExecuteSQLOptions {
        const seconds = params.TimeoutSeconds;
        return seconds && seconds > 0 ? { ...CALLER_SQL_OPTIONS, timeoutMs: seconds * 1000 } : CALLER_SQL_OPTIONS;
    }

    /**
     * Finds a query from RunQueryParams and validates user permissions.
     * Uses `resolveQuery()` for lookup and `ValidateQueryForExecution()` for permissions.
     */
    /**
     * A saved query is "external" when it resolves to a Query bound to an external data source.
     * Used by the base RunQuery CacheLocal layer to defer external-query caching to
     * InternalRunQuery's runExternalQueryWithCache. Non-throwing — resolves from cached metadata.
     */
    protected override IsExternalQuery(params: RunQueryParams): boolean {
        if (params.SQL || (!params.QueryID && !params.QueryName)) return false; // ad-hoc SQL is never external-cached here
        return !!this.resolveQuery(params)?.ExternalDataSourceID;
    }

    protected findAndValidateQuery(params: RunQueryParams, contextUser?: UserInfo): MJQueryEntityExtended {
        const query = this.resolveQuery(params);
        if (!query) {
            let errorDetails = 'Query not found';
            if (params.QueryName) {
                errorDetails = `Query '${params.QueryName}' not found`;
                if (params.CategoryPath) {
                    errorDetails += ` in category path '${params.CategoryPath}'`;
                } else if (params.CategoryID) {
                    errorDetails += ` in category ID '${params.CategoryID}'`;
                }
            } else if (params.QueryID) {
                errorDetails = `Query with ID '${params.QueryID}' not found`;
            }
            throw MarkClientSafeRefusal(new Error(errorDetails));
        }

        this.ValidateQueryForExecution(query, contextUser);
        return query;
    }

    /**
     * Processes query parameters: resolves `{{query:"..."}}` composition tokens,
     * then applies Nunjucks template substitution for `{{param}}` tokens.
     *
     * Delegates to {@link RenderPipeline.Run} for the composition → template
     * pipeline. Paging is handled separately by the caller (InternalRunQuery).
     */
    protected processQueryParameters(
        query: MJQueryEntityExtended,
        parameters?: Record<string, string>,
        contextUser?: UserInfo,
    ): { finalSQL: string; appliedParameters: Record<string, string>; renderResult: RenderResult } {
        const result = GenericDatabaseProvider.renderReadQuery(
            query.GetPlatformSQL(this.PlatformKey),
            {
                Platform: this.PlatformKey as DatabasePlatform,
                ContextUser: contextUser,
                Parameters: parameters,
                UsesTemplate: query.UsesTemplate ?? false,
                QueryInfo: {
                    SQL: query.SQL ?? '',
                    UsesTemplate: query.UsesTemplate ?? false,
                    Parameters: query.QueryParameters,
                },
            }
        );

        if (!result.HasCompositions && !query.UsesTemplate && parameters && Object.keys(parameters).length > 0) {
            LogStatus('Warning: Parameters provided but query does not use templates. Parameters will be ignored.');
        }

        return { finalSQL: result.FinalSQL, appliedParameters: result.AppliedParameters, renderResult: result };
    }

    /**
     * Checks the columns an external-data-source query returned against the fields the Query
     * *declares* (its QueryField metadata) and logs a warning naming any declared field that
     * is missing — the signature of a remote object whose columns have drifted (renamed or
     * dropped).
     *
     * Per the External Data Sources plan this is intentionally NON-FATAL: the rows are still
     * returned unchanged. Drift is surfaced for diagnosis, not treated as a hard failure —
     * the declared field metadata can legitimately lag the remote schema, and the plan calls
     * for "a warning logged, rows still returned." Matching is case-insensitive because remote
     * dialects differ in column casing (e.g. Snowflake uppercases unquoted identifiers). No-op
     * when the query declares no fields or returned no rows (columns can't be inspected without
     * a row, and an empty result is legitimate). Extra columns beyond the declared set are fine.
     */
    /**
     * Executes an external-data-source query with TTL-based result caching keyed off the data
     * source's DefaultCacheTTLSeconds. External queries can't be event-invalidated (their data
     * lives on a remote system), so a time-bounded cache is the read-cost mitigation the plan
     * calls for — notably for warehouses like Snowflake. The data source's TTL is the source of
     * truth (a TTL of <= 0 disables caching for the source); field-drift warnings still apply to
     * freshly-fetched rows. Ad-hoc SQL (params.SQL) is never cached.
     */
    protected async runExternalQueryWithCache(
        query: MJQueryEntityExtended,
        finalSQL: string,
        params: RunQueryParams,
        router: ExternalDataSourceReadRouter,
        contextUser?: UserInfo,
    ): Promise<RunQueryResult> {
        const externalDataSourceID = query.ExternalDataSourceID!;
        const ttlSeconds = await router.GetCacheTTLSeconds(externalDataSourceID, contextUser, this);
        const cacheable = !params.SQL && ttlSeconds > 0 && LocalCacheManager.Instance.IsInitialized;

        let fingerprint: string | undefined;
        if (cacheable) {
            // MaxRows/StartRow shape the result set, and the data source ID disambiguates slots.
            const fingerprintParams: Record<string, unknown> = {
                ...(params.Parameters ?? {}),
                __maxRows: params.MaxRows ?? -1,
                __startRow: params.StartRow ?? 0,
                __eds: externalDataSourceID,
            };
            fingerprint = LocalCacheManager.Instance.GenerateRunQueryFingerprint(query.ID, query.Name, fingerprintParams, this.InstanceConnectionString, query.CategoryPath);
            const cached = await LocalCacheManager.Instance.GetRunQueryResult(fingerprint); // TTL-enforced
            if (cached) {
                return {
                    QueryID: cached.queryId ?? query.ID,
                    QueryName: query.Name,
                    Success: true,
                    Results: cached.results as RunQueryResult['Results'],
                    RowCount: cached.results.length,
                    TotalRowCount: cached.rowCount ?? cached.results.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    CacheHit: true,
                    CacheKey: fingerprint,
                };
            }
        }

        const externalResult = await router.RunQueryExternal(externalDataSourceID, query.ID, query.Name, finalSQL, params, contextUser, this);
        const checked = this.warnIfExternalQueryFieldsMissing(query, externalResult);
        if (!checked.Success) {
            return IsClientSafeRefusal(checked) ? checked : ReadLimits.QueryFailure(params);
        }
        const limits = GetOrCreateReadLimits();
        limits.AssertRows(checked.Results.length, limits.QueryRows(undefined, contextUser));

        // The external router returns the FULL result set (drivers don't apply Query paging), so honor
        // StartRow/MaxRows here in-memory — otherwise every "page" returned the entire set (StartRow was
        // silently ignored). The fingerprint already varies by __startRow/__maxRows, so we cache the
        // per-page slice; TotalRowCount carries the full count.
        const { paginatedResult, totalRowCount } = this.applyQueryPagination(checked.Results as Record<string, unknown>[], params);

        if (cacheable && fingerprint) {
            // Fire-and-forget store with the data source's TTL (ms).
            LocalCacheManager.Instance.SetRunQueryResult(
                fingerprint, query.Name, paginatedResult, '', totalRowCount, query.ID, ttlSeconds * 1000,
            ).catch(e => LogError(`External RunQuery cache write failed: ${e}`));
        }
        return { ...checked, Results: paginatedResult as RunQueryResult['Results'], RowCount: paginatedResult.length, TotalRowCount: totalRowCount };
    }

    protected warnIfExternalQueryFieldsMissing(query: MJQueryEntityExtended, result: RunQueryResult): RunQueryResult {
        if (!result.Success || !result.Results || result.Results.length === 0) {
            return result;
        }
        const declaredFields = query.QueryFields;
        if (!declaredFields || declaredFields.length === 0) {
            return result;
        }
        const presentKeys = new Set(
            Object.keys(result.Results[0] as Record<string, unknown>).map(k => k.trim().toLowerCase()),
        );
        const missing = declaredFields
            .map(f => f.Name)
            .filter(name => name && !presentKeys.has(name.trim().toLowerCase()));
        if (missing.length > 0) {
            LogStatus(
                `Warning: external query '${query.Name}' returned rows missing declared field(s): ${missing.join(', ')}. ` +
                `The remote object's columns may have drifted from the query's field metadata. Rows are returned as-is.`,
            );
        }
        return result;
    }

    /**
     * Lower-layer execution: resolves composition, processes templates, executes SQL.
     * This is the single execution pathway used by both saved queries (via RunQuery upper layer)
     * and transient test queries (via TestQuerySQL resolver).
     *
     * Processing order:
     * 1. Resolve {{query:"..."}} composition tokens → CTEs (inline deps checked first, then Metadata)
     * 2. Process {{ param }} Nunjucks templates (if UsesTemplate or any dependency uses templates)
     * 3. Apply MaxRows safety limit (wrap with TOP/LIMIT if specified)
     * 4. Execute the fully resolved SQL
     * 5. Return results with execution metadata
     */
    protected override async InternalExecuteQueryFromSpec(
        spec: QueryExecutionSpec,
        contextUser?: UserInfo,
    ): Promise<RunQueryResult> {
        let finalSQL: string | undefined;
        try {
            // Ad-hoc SQL is always bounded for non-system callers (unless inside an explicit unbounded server read scope).
            const limits = GetEnforcedReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(1);
            const max = limits.QueryRows(spec.MaxRows, contextUser);
            const resolved = this.resolveSpecParameters(
                { ...spec, MaxRows: Number.isFinite(max) ? ReadLimits.FetchRows(max, spec.MaxRows) : undefined },
                contextUser,
            );
            finalSQL = resolved.finalSQL;
            // Checked on the rendering that runs.
            this.AssertAdhocReadAllowed(resolved.renderResult.Trace.AfterTemplates, contextUser);

            // Execute
            const { result, executionTime } = await this.executeQueryWithTiming(finalSQL, contextUser, undefined, CALLER_SQL_OPTIONS);
            if (!IsSystemUser(contextUser)) limits.Charge(result ?? [], max);

            return {
                Success: true,
                QueryID: '',
                QueryName: '',
                Results: result ?? [],
                RowCount: result?.length ?? 0,
                TotalRowCount: result?.length ?? 0,
                ExecutionTime: executionTime,
                ErrorMessage: '',
                AppliedParameters: resolved.appliedParameters,
                RenderedSQL: finalSQL,
            };
        } catch (e) {
            LogError(e);
            return ReadLimits.QueryFailure({}, e instanceof Error ? e : undefined);
        }
    }

    /**
     * Resolves composition tokens and Nunjucks templates for a QueryExecutionSpec.
     *
     * Delegates to {@link RenderPipeline.Run} for the composition → template
     * pipeline. Supports inline dependencies for transient query testing.
     */
    private resolveSpecParameters(
        spec: QueryExecutionSpec,
        contextUser?: UserInfo,
    ): { finalSQL: string; appliedParameters: Record<string, string>; renderResult: RenderResult } {
        // QueryExecutionSpec.ParameterDefinitions is QueryParameterInfo[] (MJCore),
        // while RenderContext expects MJQueryParameterEntity[] (core-entities).
        // Both share the structural shape the processor needs (Name, DataType, IsRequired).
        const paramDefs = spec.ParameterDefinitions as MJQueryParameterEntity[] | undefined;
        const result = GenericDatabaseProvider.renderReadQuery(
            spec.SQL,
            {
                Platform: this.PlatformKey as DatabasePlatform,
                ContextUser: contextUser,
                Parameters: spec.Parameters,
                ParameterDefinitions: paramDefs,
                UsesTemplate: spec.UsesTemplate,
                Dependencies: spec.Dependencies,
                OriginalSQL: spec.SQL,
                MaxRows: spec.MaxRows,
                RequireReadStatement: true,
            }
        );

        if (!result.HasCompositions && !spec.UsesTemplate && spec.Parameters && Object.keys(spec.Parameters).length > 0) {
            LogStatus('Warning: Parameters provided but query does not use templates. Parameters will be ignored.');
        }

        return { finalSQL: result.FinalSQL, appliedParameters: result.AppliedParameters, renderResult: result };
    }

    // wrapWithMaxRows is now handled by RenderPipeline.applyMaxRows

    /**
     * Checks the query cache for existing results and returns them if valid.
     * Currently always returns null (query caching is not active).
     */
    protected async checkQueryCache(
        _query: MJQueryEntityExtended,
        _params: RunQueryParams,
        _appliedParameters: Record<string, string>,
    ): Promise<RunQueryResult | null> {
        return null;
    }

    /**
     * Checks the paged cache for a specific page of query results.
     * Returns a full RunQueryResult on hit, null on miss.
     * Currently always returns null (query caching is not active).
     */
    protected async checkPagedQueryCache(
        _query: MJQueryEntityExtended,
        _params: RunQueryParams,
        _appliedParameters: Record<string, string>,
    ): Promise<RunQueryResult | null> {
        return null;
    }

    /**
     * Executes the query SQL and tracks execution time.
     */
    protected async executeQueryWithTiming(
        sql: string,
        contextUser?: UserInfo,
        parameters?: unknown[],
        options?: ExecuteSQLOptions,
    ): Promise<{ result: Record<string, unknown>[]; executionTime: number }> {
        const start = Date.now();
        const result = await this.ExecuteSQL<Record<string, unknown>>(sql, parameters, options, contextUser);
        const executionTime = Date.now() - start;

        if (!result) {
            throw new Error('Error executing query SQL');
        }

        return { result, executionTime };
    }

    /**
     * Applies in-memory pagination to query results based on StartRow and MaxRows parameters.
     */
    protected applyQueryPagination(
        results: Record<string, unknown>[],
        params: RunQueryParams,
    ): { paginatedResult: Record<string, unknown>[]; totalRowCount: number } {
        const totalRowCount = results.length;
        const startRow = params.StartRow || 0;

        let paginatedResult = results;
        if (startRow > 0) {
            paginatedResult = paginatedResult.slice(startRow);
        }
        if (params.MaxRows && params.MaxRows > 0) {
            paginatedResult = paginatedResult.slice(0, params.MaxRows);
        }

        return { paginatedResult, totalRowCount };
    }

    /**
     * Optional, additive post-query enrichment step. Resolves the {@link QueryResultEnricherBase}
     * registered under `params.Enrichment.EnricherKey` via the MJGlobal ClassFactory and awaits
     * it on the result rows, returning whatever (column-appended) rows it produces.
     *
     * Fully decoupled + resilient by design:
     * - **Decoupled**: the enricher is resolved by string key through the ClassFactory, so this
     *   provider takes no static dependency on any concrete enricher (e.g. Predictive Studio's
     *   ML-scoring enricher). When no enricher is registered under the key — i.e. the providing
     *   package isn't loaded — {@link resolveQueryResultEnricher} returns `null` and we no-op,
     *   returning the original rows.
     * - **Resilient**: the whole call is wrapped in try/catch. On ANY failure (resolution,
     *   scorer error, bad config) we LogError and return the ORIGINAL un-enriched rows. A
     *   scoring problem must NEVER break the underlying query.
     *
     * The loaded {@link QueryInfo} (when resolvable from the executed query's id) is passed
     * through so an enricher can read the query's associated entity/fields.
     *
     * @param rows the assembled, paginated result rows to enrich
     * @param params the run params carrying the {@link RunQueryEnrichment} directive
     * @param query the executed query entity (used to resolve its {@link QueryInfo} metadata)
     * @param contextUser the request user, threaded through for isolation/audit
     * @returns the enriched rows on success, or the original rows on any failure / no-op
     */
    protected async enrichQueryResults(
        rows: Record<string, unknown>[],
        params: RunQueryParams,
        query: MJQueryEntityExtended,
        contextUser?: UserInfo,
    ): Promise<Record<string, unknown>[]> {
        const enrichment = params.Enrichment;
        if (!enrichment?.EnricherKey) {
            return rows;
        }
        try {
            const enricher = resolveQueryResultEnricher(enrichment.EnricherKey);
            if (!enricher) {
                // No enricher registered under this key (providing package not loaded) — no-op.
                return rows;
            }
            // Resolve the QueryInfo metadata for the executed query (best-effort; an enricher
            // can use it to find the query's associated entity). Undefined is acceptable.
            const queryInfo: QueryInfo | undefined = this.Queries.find(q => UUIDsEqual(q.ID, query.ID));
            return await enricher.EnrichResults({
                rows,
                config: enrichment.Config ?? {},
                query: queryInfo,
                contextUser,
                provider: this,
            });
        } catch (e) {
            LogError(e);
            // A scoring/enrichment failure must never break the query — return the original rows.
            return rows;
        }
    }

    /**
     * Creates an audit log record for query execution (fire-and-forget).
     * Only logs if the query has `AuditQueryRuns` enabled or `ForceAuditLog` is set.
     */
    protected auditQueryExecution(
        query: MJQueryEntityExtended,
        params: RunQueryParams,
        finalSQL: string,
        rowCount: number,
        totalRowCount: number,
        executionTime: number,
        contextUser?: UserInfo,
    ): void {
        if (!params.ForceAuditLog && !query.AuditQueryRuns) {
            return;
        }

        const user = contextUser || this.CurrentUser;
        if (!user) return;

        this.CreateAuditLogRecord(
            user,
            'Run Query',
            'Run Query',
            'Success',
            JSON.stringify({
                QueryID: query.ID,
                QueryName: query.Name,
                CategoryPath: query.CategoryPath,
                Description: params.AuditLogDescription,
                Parameters: params.Parameters,
                RowCount: rowCount,
                TotalRowCount: totalRowCount,
                ExecutionTime: executionTime,
                SQL: finalSQL,
            }),
            '',
            query.ID,
            params.AuditLogDescription ?? null,
            { IgnoreDirtyState: true },
        ).catch(error => {
            console.error('Error creating audit log:', error);
        });
    }

    /**
     * Caches query results if caching is enabled for the query.
     * Currently a no-op (query caching is not active).
     */
    protected async cacheQueryResults(_query: MJQueryEntityExtended, _parameters: Record<string, string>, _results: Record<string, unknown>[]): Promise<void> {
        // No-op: query caching has been removed
    }

    /**************************************************************************/
    // Load — Shared Implementation
    /**************************************************************************/

    /**
     * The UUID text of a UUID key value, trimmed and without surrounding braces. Throws when the
     * value is not a well-formed UUID, so no SQL is built from it.
     */
    protected ValidatedUUIDKeyValue(value: unknown, fieldName: string, entityName: string): string {
        const text = typeof value === 'string' ? value.trim() : '';
        const unbraced = text.startsWith('{') && text.endsWith('}') ? text.slice(1, -1) : text;
        if (!IsValidUUID(unbraced) || unbraced !== unbraced.trim()) {
            throw new Error(`Invalid UUID value provided for key field ${fieldName} on entity ${entityName}`);
        }
        return unbraced;
    }

    /**
     * Loads a single entity record by composite key, with optional relationship loading.
     * Uses dialect-neutral quoting for all SQL construction.
     */
    public async Load(
        entity: BaseEntity,
        compositeKey: CompositeKey,
        entityRelationshipsToLoad: string[] | null = null,
        user: UserInfo,
    ): Promise<Record<string, unknown> | null> {
        const entityInfo = entity.EntityInfo;

        // ── External data source dispatch ──
        // Entities backed by an external data source have no MJ view/sproc, so proxy the
        // single-record load through the external router's LoadExternalRecord, which builds a
        // quoted, parameter-bound primary-key predicate at the driver boundary (composite-key
        // aware; mixed-case / reserved-word PK columns work on case-sensitive dialects). No-op
        // for every MJ-DB entity (ExternalDataSourceID null). Relationship loading is intentionally
        // not supported for external entities (they are read-only leaf records);
        // entityRelationshipsToLoad is ignored here.
        if (entityInfo.ExternalDataSourceID) {
            // Refuse rather than silently bypass Row-Level Security (a remote system can't enforce it).
            this.assertExternalReadAllowedUnderRLS(entityInfo, user);
            const externalRouter = this.resolveExternalReadRouterOrThrow(`Entity '${entityInfo.Name}'`);
            const externalResult = await externalRouter.LoadExternalRecord<Record<string, unknown>>(
                entityInfo,
                compositeKey,
                user,
                this,
            );
            if (!externalResult.Success) {
                throw new Error(`External Load failed for '${entityInfo.Name}': ${externalResult.ErrorMessage}`);
            }
            if (externalResult.Results && externalResult.Results.length > 0) {
                // Same post-processing MJ-DB Load applies (field decryption + datetime normalization).
                const processed = await this.PostProcessRows(externalResult.Results as Record<string, unknown>[], entityInfo, user);
                return processed.length > 0 ? processed[0] : null;
            }
            return null;
        }

        // Build WHERE from composite key
        const where = compositeKey.KeyValuePairs.map(val => {
            const pk = entityInfo.PrimaryKeys.find(p => p.Name.trim().toLowerCase() === val.FieldName.trim().toLowerCase());
            if (!pk) throw new Error(`Primary key ${val.FieldName} not found in entity ${entityInfo.Name}`);
            return `${this.QuoteIdentifier(pk.CodeName)}=${this.RenderPrimaryKeyLiteral(pk, val.Value, entityInfo.Name)}`;
        }).join(' AND ');

        // Append Read RLS filter (exemption check is centralized in GetUserRowLevelSecurityWhereClause)
        let fullWhere = where;
        if (user) {
            const rlsWhereClause = entityInfo.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Read, '');
            if (rlsWhereClause && rlsWhereClause.length > 0) {
                fullWhere = `${where} AND (${rlsWhereClause})`;
            }
        }

        const sql = `SELECT * FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseView)} WHERE ${fullWhere}`;
        const rawData = await this.ExecuteSQL<Record<string, unknown>>(sql, undefined, undefined, user);
        const d = await this.PostProcessRows(rawData, entityInfo, user);

        if (d && d.length > 0) {
            const ret = d[0];

            // Trim trailing spaces for fixed-width char fields (char/nchar pad with spaces on both SQL Server and PG)
            for (const field of entityInfo.Fields) {
                if (field.TSType === EntityFieldTSType.String &&
                    field.Type.toLowerCase().includes('char') &&
                    !field.Type.toLowerCase().includes('varchar')) {
                    const val = ret[field.Name];
                    if (typeof val === 'string') ret[field.Name] = val.trimEnd();
                }
            }

            // Load entity relationships if requested
            if (entityRelationshipsToLoad && entityRelationshipsToLoad.length > 0) {
                for (const rel of entityRelationshipsToLoad) {
                    const relInfo = entityInfo.RelatedEntities.find(r => r.RelatedEntity === rel);
                    if (!relInfo) continue;

                    const relEntityInfo = this.EntityByName(relInfo.RelatedEntity);
                    if (!relEntityInfo) continue;

                    // The related entity may itself be external-data-source-backed (no local base view to
                    // query). Running the SELECT below against the local DB would fail (view doesn't exist)
                    // and abort the whole parent-record load. Loading external relationships isn't supported
                    // in this pass, so skip with a warning rather than throw. (Consistent with external
                    // records not auto-loading their own relationships.)
                    if (relEntityInfo.ExternalDataSourceID) {
                        LogStatus(`[GenericDatabaseProvider] Skipping relationship '${rel}' on '${entityInfo.Name}': related entity '${relEntityInfo.Name}' is external-data-source-backed (relationship loading not supported for external entities).`);
                        continue;
                    }

                    const relSql = this.BuildRelatedRowsLoadSQL(
                        relInfo,
                        relEntityInfo,
                        ret[entity.FirstPrimaryKey.Name],
                        entity.FirstPrimaryKey.NeedsQuotes,
                        user,
                    );
                    if (relSql === null) {
                        LogStatus(`[GenericDatabaseProvider] Skipping relationship '${rel}' on '${entityInfo.Name}': the user cannot read '${relEntityInfo.Name}'.`);
                        continue;
                    }

                    const rawRelData = await this.ExecuteSQL<Record<string, unknown>>(relSql, undefined, undefined, user);
                    if (rawRelData && rawRelData.length > 0) {
                        ret[rel] = await this.PostProcessRows(rawRelData, relEntityInfo, user);
                    }
                }
            }
            return ret;
        }
        return null;
    }

    /**
     * Builds the SELECT for one relationship of a single-record load, or returns null when the
     * user may not read the related entity at all (the caller skips the relationship).
     *
     * The related rows get the same row protection the parent row gets: the user's Read row
     * filter narrows them. A user with no row filter gets the same SQL as before. With no user
     * (server-side system work) nothing is narrowed, which matches the parent load.
     *
     * For a many-to-many relationship the row filter is applied inside a derived table over the
     * related view, so its column names cannot clash with the join view's.
     */
    protected BuildRelatedRowsLoadSQL(
        relInfo: EntityRelationshipInfo,
        relEntityInfo: EntityInfo,
        pkValue: unknown,
        pkNeedsQuotes: boolean,
        user: UserInfo | undefined,
    ): string | null {
        if (user && !relEntityInfo.GetUserPermisions(user)?.CanRead) {
            return null;
        }
        const quotes = pkNeedsQuotes ? "'" : '';
        const safeValue = pkNeedsQuotes ? String(pkValue).replace(/'/g, "''") : String(pkValue);
        const keyLiteral = `${quotes}${safeValue}${quotes}`;
        const rowFilter = user ? relEntityInfo.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Read, '') : '';
        const relatedView = this.QuoteSchemaAndView(relEntityInfo.SchemaName, relInfo.RelatedEntityBaseView);

        if (relInfo.Type.trim().toLowerCase() === 'one to many') {
            const filterClause = rowFilter ? ` AND (${rowFilter})` : '';
            return `SELECT * FROM ${relatedView} WHERE ${this.QuoteIdentifier(relInfo.RelatedEntityJoinField)} = ${keyLiteral}${filterClause}`;
        }

        // many to many — through the join view
        const source = rowFilter ? `(SELECT * FROM ${relatedView} WHERE (${rowFilter}))` : relatedView;
        return `SELECT _theview.* FROM ${source} _theview INNER JOIN ${this.QuoteSchemaAndView(relEntityInfo.SchemaName, relInfo.JoinView)} _jv ON _theview.${this.QuoteIdentifier(relInfo.RelatedEntityJoinField)} = _jv.${this.QuoteIdentifier(relInfo.JoinEntityInverseJoinField)} WHERE _jv.${this.QuoteIdentifier(relInfo.JoinEntityJoinField)} = ${keyLiteral}`;
    }

    /**************************************************************************/
    // Row-Level Security Checks
    /**************************************************************************/

    /**
     * Checks whether an existing record passes the RLS filter for a given permission type.
     * Executes: SELECT COUNT(*) AS cnt FROM view WHERE PK=value AND (RLS filter)
     * Returns true if the record matches (cnt > 0), false otherwise.
     */
    protected override async CheckRecordRLS(
        entity: BaseEntity,
        user: UserInfo,
        type: EntityPermissionType
    ): Promise<boolean> {
        const entityInfo = entity.EntityInfo;
        const rlsWhereClause = entityInfo.GetUserRowLevelSecurityWhereClause(user, type, '');
        if (!rlsWhereClause || rlsWhereClause.length === 0) {
            return true;
        }

        const pkWhere = entity.PrimaryKeys.map(pk => {
            const fieldInfo = entityInfo.FieldByName(pk.Name);
            return `${this.QuoteIdentifier(pk.Name)}=${this.RenderPrimaryKeyLiteral(fieldInfo, pk.Value, entityInfo.Name)}`;
        }).join(' AND ');

        const sql = `SELECT COUNT(*) AS cnt FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseView)} WHERE ${pkWhere} AND (${rlsWhereClause})`;
        const result = await this.ExecuteSQL<Record<string, unknown>>(sql, undefined, undefined, user);
        return result && result.length > 0 && Number(result[0]['cnt']) > 0;
    }

    /**
     * A primary key value as a SQL literal. A UUID key must be a well-formed UUID (trimmed, braces
     * removed); any other quoted key is quoted with embedded quotes escaped; a key that takes no
     * quotes must be a plain number. Anything else throws, so no SQL is built from it.
     */
    protected RenderPrimaryKeyLiteral(field: EntityFieldInfo | undefined, value: unknown, entityName: string): string {
        if (field?.IsUniqueIdentifier) {
            return `'${this.ValidatedUUIDKeyValue(value, field.Name, entityName)}'`;
        }
        if (field?.NeedsQuotes) {
            return `'${String(value).replace(/'/g, "''")}'`;
        }
        const raw = String(value);
        if (!/^-?\d+(\.\d+)?$/.test(raw)) {
            throw new Error(`Invalid non-numeric value provided for numeric key field ${field?.Name} on entity ${entityName}`);
        }
        return raw;
    }

    /**
     * Checks whether a new record's field values pass the Create RLS filter.
     * Builds a synthetic single-row subquery from entity field values, then tests the RLS filter against it.
     * Null fields are projected as typed NULLs (see {@link BuildRLSSyntheticRowProjections}), so a
     * filter that references a column the new row leaves NULL evaluates instead of failing to bind.
     * The row is what the caller sends: a column the database fills on insert (a non-literal default
     * or a trigger) is seen as NULL here.
     */
    protected override async CheckCreateRLS(
        entity: BaseEntity,
        user: UserInfo
    ): Promise<boolean> {
        const entityInfo = entity.EntityInfo;
        const rlsWhereClause = entityInfo.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Create, '');
        if (!rlsWhereClause || rlsWhereClause.length === 0) {
            return true;
        }

        const projections = this.BuildRLSSyntheticRowProjections(entity, entityInfo);
        const sql = `SELECT CASE WHEN (${rlsWhereClause}) THEN 1 ELSE 0 END AS pass FROM (SELECT ${projections}) AS newrow`;
        const result = await this.ExecuteSQL<Record<string, unknown>>(sql, undefined, undefined, user);
        return result && result.length > 0 && Number(result[0]['pass']) === 1;
    }

    /**
     * Checks whether an UPDATE's pending values still pass the Update RLS filter: the post-image
     * side of the check. {@link CheckRecordRLS} checks the row as stored (pre-image); without
     * this, a caller can update a row they may edit into a state outside their scope (for
     * example by reassigning its owning organization), which the pre-image check cannot see.
     *
     * Cost control: when the filter fully decomposes into a conjunction of simple
     * `column <op> value` terms and none of those columns is dirty, the post-image equals the
     * pre-image on every column the filter reads, so the pre-image check (already passed)
     * suffices and the query is skipped. Any filter the decomposer does not fully understand
     * runs the check; partial understanding never skips it.
     */
    protected override async CheckUpdateRLSPostImage(
        entity: BaseEntity,
        user: UserInfo
    ): Promise<boolean> {
        const entityInfo = entity.EntityInfo;
        const rlsWhereClause = entityInfo.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Update, '');
        if (!rlsWhereClause || rlsWhereClause.length === 0) {
            return true;
        }

        const referencedColumns = this.TryExtractSimpleFilterColumns(rlsWhereClause);
        if (referencedColumns) {
            const dirtyNames = new Set(
                entity.Fields.filter(f => f.Dirty).map(f => f.Name.trim().toLowerCase())
            );
            if (!referencedColumns.some(c => dirtyNames.has(c))) {
                return true; // pre-image check already passed and no filter column changed
            }
        }

        const projections = this.BuildRLSSyntheticRowProjections(entity, entityInfo);
        const sql = `SELECT CASE WHEN (${rlsWhereClause}) THEN 1 ELSE 0 END AS pass FROM (SELECT ${projections}) AS newrow`;
        const result = await this.ExecuteSQL<Record<string, unknown>>(sql, undefined, undefined, user);
        return result && result.length > 0 && Number(result[0]['pass']) === 1;
    }

    /**
     * Decomposes an RLS WHERE clause into the lower-cased column names it references. Returns
     * the columns only when the whole clause is a conjunction of simple `column <op> literal` or
     * `column IS [NOT] NULL` terms, where the literal is a string, a number or NULL; anything else
     * (OR, parentheses beyond term grouping, functions, subqueries, arithmetic, a non-literal right
     * side, unrecognized syntax) returns null, meaning "run the post-image check". Partial
     * extraction is never returned: a missed column would skip a required check.
     */
    protected TryExtractSimpleFilterColumns(rlsWhereClause: string): string[] | null {
        // Strip string literals first so quoted content cannot confuse the term parser.
        const noStrings = rlsWhereClause.replace(/'(?:[^']|'')*'/g, "''");
        if (/\bOR\b|\(|\)|\bSELECT\b|\bCASE\b|[+*/]/i.test(noStrings.replace(/^\s*\(|\)\s*$/g, ''))) {
            return null;
        }
        const terms = noStrings.replace(/^\s*\(|\)\s*$/g, '').split(/\bAND\b/i);
        const columns: string[] = [];
        // The whole term must match: the right side is a stripped string literal, a number or NULL.
        const simpleTerm = /^\s*(?:\[([^\]]+)\]|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))\s*(?:(?:=|<>|!=|<=|>=|<|>|\bLIKE\b)\s*(?:N?''|-?\d+(?:\.\d+)?|NULL)|IS\s+(?:NOT\s+)?NULL)\s*$/i;
        for (const term of terms) {
            const m = simpleTerm.exec(term);
            if (!m) {
                return null; // unrecognized term shape: do not skip the check
            }
            columns.push((m[1] ?? m[2] ?? m[3]).trim().toLowerCase());
        }
        return columns.length > 0 ? columns : null;
    }

    /**
     * Builds field projections for an RLS synthetic-row subquery (the Create check and the
     * Update post-image check).
     *
     * Every non-virtual field is projected, null fields included: a filter referencing a
     * column the row leaves NULL must see SQL NULL, not a missing column (which fails to
     * bind with `Invalid column name` instead of evaluating). A bare `SELECT NULL AS Col` is
     * untyped and can evaluate differently from a real row, so nulls are emitted as
     * `CAST(NULL AS <sqltype>)` (see {@link renderRLSProjectionValue}).
     */
    protected BuildRLSSyntheticRowProjections(entity: BaseEntity, entityInfo: EntityInfo): string {
        const parts: string[] = [];
        for (const field of entityInfo.Fields) {
            if (field.IsVirtual) continue;
            const val = entity.Get(field.Name);
            parts.push(`${this.renderRLSProjectionValue(field, val)} AS ${this.QuoteIdentifier(field.Name)}`);
        }
        return parts.join(', ');
    }

    /**
     * Renders one field value for the RLS synthetic row: quoted values are `''`-escaped,
     * booleans render as 1/0, dates as ISO strings, and numeric values must parse as finite
     * numbers (anything else throws).
     *
     * A null maps from `field.Type` (the base type), not `field.SQLFullType`, which already has
     * the length formatted in and would pass through the dialect unmapped. `field.Length` is the
     * byte length while the dialect takes a character count, so `MaxLength` is used, with the
     * `-1` MAX sentinel passed through. `MaxLength` is 0 for `binary`/`varbinary`, whose length
     * is a byte count, and SQL Server rejects `VARBINARY(0)`, so those keep `field.Length`.
     * An unresolvable type fails the save (throw) rather than emitting an untyped NULL.
     */
    private renderRLSProjectionValue(field: EntityFieldInfo, val: unknown): string {
        if (val == null) {
            const baseType = field.Type;
            if (!baseType || baseType.trim().length === 0) {
                throw new Error(
                    `Cannot build RLS row projection: field ${field.Name} has no resolvable SQL type for a typed NULL`
                );
            }
            const isBinary = /^(var)?binary$/i.test(baseType.trim());
            const charLength = field.Length === -1 || isBinary ? field.Length : field.MaxLength;
            const mapped = this.getDialect()?.MapDataTypeToString(baseType, charLength, field.Precision, field.Scale);
            return `CAST(NULL AS ${mapped ?? field.SQLFullType})`;
        }
        if (typeof val === 'boolean') {
            return val ? '1' : '0';
        }
        if (field.NeedsQuotes) {
            return `'${String(val).replace(/'/g, "''")}'`;
        }
        if (val instanceof Date) {
            return `'${val.toISOString().replace(/'/g, "''")}'`;
        }
        const num = typeof val === 'number' ? val : Number(String(val));
        if (!Number.isFinite(num)) {
            throw new Error(
                `Cannot build RLS projection: value for numeric field ${field.Name} does not parse as a number`
            );
        }
        return String(num);
    }

    /**************************************************************************/
    // GetDatasetByName — Shared Implementation
    /**************************************************************************/

    /**
     * Whether a dataset's reads run on the pool regardless of the ambient transaction. The
     * metadata dataset is read by a timer-driven refresh that is not part of any caller's unit of
     * work, so it must never land on a transaction's connection beside its COMMIT (#4514). Every
     * other dataset keeps joining the ambient transaction: a caller that writes and then loads a
     * dataset inside one transaction expects to see its own rows.
     */
    protected datasetReadsOnPool(datasetName: string): boolean {
        return datasetName === GenericDatabaseProvider._mjMetadataDatasetName;
    }

    /**
     * Builds a parameter placeholder for parameterized queries.
     * Default: PG-style ($1, $2, ...). SQL Server overrides to @p0, @p1, etc.
     */
    public BuildParameterPlaceholder(index: number): string {
        return `$${index + 1}`;
    }

    /**
     * Resolves how one dataset item reads for the caller. A caller's ItemFilter must pass the same
     * denylist as a RunView ExtraFilter. With a context user, the item's entity must be readable by
     * that user and the user's effective read row filter applies. MJ_Metadata is exempt from the
     * user checks: every authenticated client loads it to learn the schema, including principals
     * (widget guests, magic-link sessions) whose roles hold no read grant on the metadata entities.
     */
    private resolveDatasetItemScope(
        datasetName: string,
        item: Record<string, unknown>,
        itemFilters: DatasetItemFilterType[] | undefined,
        contextUser: UserInfo | undefined,
    ): DatasetItemScope {
        const code = String(item['Code']);
        const whereClause = item['WhereClause'] ? String(item['WhereClause']) : '';
        const clientFilter = itemFilters?.find(f => f?.ItemCode === code)?.Filter ?? '';
        if (clientFilter && !this.ValidateUserProvidedSQLClause(clientFilter)) {
            return { Filter: '', RowFilter: '', Refusal: `Invalid ItemFilter for dataset item '${code}': contains one or more forbidden keywords` };
        }
        const filter = whereClause && clientFilter ? `${whereClause} AND (${clientFilter})` : (whereClause || clientFilter);
        if (!contextUser || datasetName === GenericDatabaseProvider._mjMetadataDatasetName) {
            return { Filter: filter, RowFilter: '', Refusal: null };
        }

        const entityName = String(item['Entity']);
        const entity = this.EntityByName(entityName);
        if (!entity) {
            return { Filter: filter, RowFilter: '', Refusal: `Entity '${entityName}' of dataset item '${code}' not found in metadata` };
        }
        if (!entity.GetUserPermisions(contextUser)?.CanRead) {
            return { Filter: filter, RowFilter: '', Refusal: `User ${contextUser.Email} does not have read permissions on ${entity.Name}` };
        }
        return { Filter: filter, RowFilter: entity.GetUserRowLevelSecurityWhereClause(contextUser, EntityPermissionType.Read, ''), Refusal: null };
    }

    /**
     * The WHERE text for a dataset item: the caller's row filter AND'd with the item's filter. The
     * item's filter sits two parentheses deep because a client ItemFilter is screened inside one
     * level, so an OR it reaches by closing a parenthesis still cannot widen the row filter.
     */
    private datasetItemWhereClause(scope: DatasetItemScope): string {
        if (!scope.RowFilter) return scope.Filter;
        if (!scope.Filter) return scope.RowFilter;
        return `(${scope.RowFilter}) AND ((${scope.Filter}))`;
    }

    /**
     * Retrieves a dataset by name, executing all item queries via ExecuteSQLBatch
     * and aggregating results. Uses dialect-neutral quoting for all SQL construction.
     *
     * ExecuteSQLBatch gives SQL Server true multi-result-set batching automatically,
     * while PG (and the default) use parallel individual queries.
     *
     * An ItemFilter that fails the denylist refuses its item. With a context user, each item needs
     * CanRead on its entity and gets the user's read row filter (MJ_Metadata excepted). A refused
     * item runs no SQL and fails the dataset.
     */
    public async GetDatasetByName(
        datasetName: string,
        itemFilters?: DatasetItemFilterType[],
        contextUser?: UserInfo,
        providerToUse?: IMetadataProvider,
        forceRefresh?: boolean,
    ): Promise<DatasetResultType> {
        const provider = (providerToUse ?? this) as GenericDatabaseProvider;
        const schema = provider.MJCoreSchemaName;

        // Build metadata SQL with dialect-neutral quoting
        const sSQL = `SELECT di.*, ` +
            `e.${provider.QuoteIdentifier('BaseView')} AS ${provider.QuoteIdentifier('EntityBaseView')}, ` +
            `e.${provider.QuoteIdentifier('SchemaName')} AS ${provider.QuoteIdentifier('EntitySchemaName')}, ` +
            `di.${provider.QuoteIdentifier('__mj_UpdatedAt')} AS ${provider.QuoteIdentifier('DatasetItemUpdatedAt')}, ` +
            `d.${provider.QuoteIdentifier('__mj_UpdatedAt')} AS ${provider.QuoteIdentifier('DatasetUpdatedAt')} ` +
            `FROM ${provider.QuoteSchemaAndView(schema, 'vwDatasets')} d ` +
            `INNER JOIN ${provider.QuoteSchemaAndView(schema, 'vwDatasetItems')} di ON d.${provider.QuoteIdentifier('ID')} = di.${provider.QuoteIdentifier('DatasetID')} ` +
            `INNER JOIN ${provider.QuoteSchemaAndView(schema, 'vwEntities')} e ON di.${provider.QuoteIdentifier('EntityID')} = e.${provider.QuoteIdentifier('ID')} ` +
            `WHERE d.${provider.QuoteIdentifier('Name')} = ${provider.BuildParameterPlaceholder(0)}`;

        const readOptions: ExecuteSQLOptions = { ignoreAmbientTransaction: this.datasetReadsOnPool(datasetName) };
        const items = await provider.ExecuteSQL<Record<string, unknown>>(sSQL, [datasetName], readOptions, contextUser);

        if (!items || items.length === 0) {
            return {
                DatasetID: '',
                DatasetName: datasetName,
                Success: false,
                Status: 'No Dataset or Items found for DatasetName: ' + datasetName,
                LatestUpdateDate: new Date(0),
                Results: [],
            };
        }

        // Phase 1: Check LocalCacheManager for each item, build SQL only for cache misses
        // When forceRefresh is true (e.g. from a hard Refresh() call), skip the cache entirely
        // so we get fresh data from the database.
        const overallStart = performance.now();
        const cache = LocalCacheManager.Instance;
        const cacheAvailable = !forceRefresh && cache.IsInitialized && this.TrustLocalCacheCompletely;

        const errorResults: DatasetItemResultType[] = [];
        const cachedResults: DatasetItemResultType[] = [];
        const uncachedQueries: string[] = [];
        const uncachedItems: Record<string, unknown>[] = [];
        // Track fingerprints for uncached items so we can write-through after SQL
        const uncachedFingerprints: string[] = [];

        let cacheHitCount = 0;
        let cacheMissCount = 0;

        for (const item of items) {
            const entitySchemaName = String(item['EntitySchemaName'] ?? schema);
            const entityBaseView = String(item['EntityBaseView']);
            const code = String(item['Code']);
            const entityName = String(item['Entity']);
            const entityID = String(item['EntityID']);

            // External-data-source entities have no MJ base view — their data is proxied live and
            // can't be served through the dataset's batched MJ-DB SQL path. Fail loud for that item
            // rather than silently querying a non-existent (or wrongly same-named) local view.
            const itemEntity = this.EntityByName(entityName);
            if (itemEntity?.ExternalDataSourceID) {
                errorResults.push({
                    EntityID: entityID,
                    EntityName: entityName,
                    Code: code,
                    Results: [],
                    LatestUpdateDate: undefined,
                    Status: `Dataset item '${code}' references external-data-source entity '${entityName}', which is not supported in datasets (its data is proxied live, not stored in MJ).`,
                    Success: false,
                });
                continue;
            }

            // The item's filter and the caller's row filter, or why it is refused. A refused item
            // never reaches the cache or the database.
            const scope = provider.resolveDatasetItemScope(datasetName, item, itemFilters, contextUser);
            if (scope.Refusal) {
                errorResults.push({
                    EntityID: entityID,
                    EntityName: entityName,
                    Code: code,
                    Results: [],
                    LatestUpdateDate: undefined,
                    Status: scope.Refusal,
                    Success: false,
                });
                continue;
            }
            // The row filter keys the slot, so one user's filtered rows are never served to another.
            const rowFilterKey = scope.RowFilter || undefined;

            // Try cache first
            if (cacheAvailable) {
                const fingerprint = cache.GenerateRunViewFingerprint(
                    { EntityName: entityName, ExtraFilter: scope.Filter } as RunViewParams,
                    this.InstanceConnectionString,
                    rowFilterKey,
                    this.datasetCacheSegment(datasetName, code)
                );
                const cached = await cache.GetRunViewResult(fingerprint);
                if (cached) {
                    cacheHitCount++;
                    const dateFieldToCheck = String(item['DateFieldToCheck'] ?? '__mj_UpdatedAt');
                    const latestUpdateDate = this.computeLatestUpdateDate(cached.results, dateFieldToCheck, item);
                    cachedResults.push({
                        EntityID: entityID,
                        EntityName: entityName,
                        Code: code,
                        Results: cached.results as Record<string, unknown>[],
                        LatestUpdateDate: latestUpdateDate,
                        Success: true,
                    });
                    continue; // Skip SQL for this item
                }
            }

            // Cache miss — validate columns and build SQL
            cacheMissCount++;
            const columns = provider.getColumnsForDatasetItem(item, datasetName);
            if (!columns) {
                errorResults.push({
                    EntityID: entityID,
                    EntityName: entityName,
                    Code: code,
                    Results: [],
                    LatestUpdateDate: undefined,
                    Status: 'Invalid columns specified for dataset item',
                    Success: false,
                });
                continue;
            }

            const whereSQL = this.datasetItemWhereClause(scope);
            const filterSQL = whereSQL ? 'WHERE ' + whereSQL : '';
            uncachedQueries.push(`SELECT ${columns} FROM ${provider.QuoteSchemaAndView(entitySchemaName, entityBaseView)} ${filterSQL}`);
            uncachedItems.push(item);
            // Store fingerprint for write-through caching after SQL
            const fp = cacheAvailable
                ? cache.GenerateRunViewFingerprint(
                    { EntityName: entityName, ExtraFilter: scope.Filter } as RunViewParams,
                    this.InstanceConnectionString,
                    rowFilterKey,
                    this.datasetCacheSegment(datasetName, code)
                )
                : '';
            uncachedFingerprints.push(fp);
        }

        // Phase 2: Execute SQL only for cache misses
        let batchResults: Record<string, unknown>[][] = [];
        // A batch that throws is a FAILED read, not an empty one. Falling through with empty
        // results made every uncached item report Success with zero rows, the dataset report
        // Success overall, and — for MJ_Metadata — GetAllMetadata replace a good metadata cache
        // with an empty one, after which every EntityByName in the process fails until restart.
        // One dropped connection or timed-out request during a background refresh did exactly
        // that (#4486). The error is carried on each affected item and on the dataset so callers
        // can keep what they already have.
        let batchError: string | null = null;
        if (uncachedQueries.length > 0) {
            try {
                batchResults = await provider.ExecuteSQLBatch(
                    uncachedQueries, undefined, { ignoreAmbientTransaction: readOptions.ignoreAmbientTransaction }, contextUser,
                );
            } catch (err) {
                batchError = err instanceof Error ? err.message : String(err);
                LogError(`GetDatasetByName("${datasetName}"): Batch execution failed: ${batchError}`);
            }
        }

        // Phase 3: Process SQL results and write-through to cache
        const sqlResults: DatasetItemResultType[] = [];

        for (let i = 0; i < uncachedItems.length; i++) {
            const item = uncachedItems[i];
            const entityName = String(item['Entity']);
            const entityID = String(item['EntityID']);
            const code = String(item['Code']);
            const dateFieldToCheck = String(item['DateFieldToCheck'] ?? '__mj_UpdatedAt');

            if (batchError !== null) {
                // Nothing is written through to the cache for a failed read: an empty slot
                // would be served as a genuine empty result until it expired.
                sqlResults.push({
                    EntityID: entityID,
                    EntityName: entityName,
                    Code: code,
                    Results: [],
                    LatestUpdateDate: new Date(0),
                    Success: false,
                    Status: batchError,
                });
                continue;
            }

            let itemData = batchResults[i] || [];

            // Post-process rows for encryption/datetime
            if (itemData.length > 0) {
                const entityInfo = provider.EntityByName(entityName);
                if (entityInfo && contextUser) {
                    itemData = await provider.PostProcessRows(itemData, entityInfo, contextUser);
                }
            }

            const latestUpdateDate = this.computeLatestUpdateDate(itemData, dateFieldToCheck, item);

            // Write-through: cache this result for future requests (including empty results)
            if (cacheAvailable && uncachedFingerprints[i]) {
                const maxUpdatedAt = itemData.length > 0
                    ? this.extractMaxUpdatedAtFromRows(itemData, dateFieldToCheck)
                    : new Date(0).toISOString();
                const syntheticParams = { EntityName: entityName } as RunViewParams;
                await cache.SetRunViewResult(uncachedFingerprints[i], syntheticParams, itemData, maxUpdatedAt, undefined, undefined, this);
            }

            sqlResults.push({
                EntityID: entityID,
                EntityName: entityName,
                Code: code,
                Results: itemData,
                LatestUpdateDate: latestUpdateDate,
                Success: itemData !== null && itemData !== undefined,
            });
        }

        // Merge results: errors + cached + SQL (maintain original item order via code matching)
        const results: DatasetItemResultType[] = [];
        for (const item of items) {
            const code = String(item['Code']);
            const found = errorResults.find(r => r.Code === code)
                ?? cachedResults.find(r => r.Code === code)
                ?? sqlResults.find(r => r.Code === code);
            if (found) results.push(found);
        }

        const elapsedMs = (performance.now() - overallStart).toFixed(1);
        LogStatusEx({
            message: `📊 [Dataset] GetDatasetByName("${datasetName}"): ${cacheHitCount} cache hits, ${cacheMissCount} cache misses, ${errorResults.length} errors — ${elapsedMs}ms`,
            verboseOnly: true
        });

        // Aggregate results. A failed item fails the dataset, and its error becomes the
        // dataset's Status so the caller sees WHY rather than an empty success.
        const bSuccess = results.every(result => result.Success);
        const firstFailure = results.find(result => !result.Success);
        const latestUpdateDate = results.reduce(
            (acc, result) => {
                if (result?.LatestUpdateDate) {
                    const theDate = new Date(result.LatestUpdateDate);
                    if (theDate.getTime() > acc.getTime()) return theDate;
                }
                return acc;
            },
            new Date(0),
        );

        return {
            DatasetID: String(items[0]['DatasetID']),
            DatasetName: datasetName,
            Success: bSuccess,
            Status: bSuccess ? '' : (firstFailure?.Status ?? 'One or more dataset items failed to load'),
            LatestUpdateDate: latestUpdateDate,
            Results: results,
        };
    }

    /**************************************************************************/
    // GetDatasetStatusByName — Shared Implementation
    /**************************************************************************/

    /**
     * Retrieves status information for a dataset by name: per-entity row count and
     * latest update date. Uses ExecuteSQLBatch for per-item status queries.
     *
     * Items read with the same scope as {@link GetDatasetByName}. When any item is refused, the
     * status fails with the refusal and no status SQL runs.
     */
    public async GetDatasetStatusByName(
        datasetName: string,
        itemFilters?: DatasetItemFilterType[],
        contextUser?: UserInfo,
        providerToUse?: IMetadataProvider,
    ): Promise<DatasetStatusResultType> {
        const overallStart = performance.now();
        const provider = (providerToUse ?? this) as GenericDatabaseProvider;
        const schema = provider.MJCoreSchemaName;

        // Fetch dataset items metadata (lightweight — just the dataset definition, not entity data)
        const sSQL = `SELECT di.*, ` +
            `e.${provider.QuoteIdentifier('BaseView')} AS ${provider.QuoteIdentifier('EntityBaseView')}, ` +
            `e.${provider.QuoteIdentifier('SchemaName')} AS ${provider.QuoteIdentifier('EntitySchemaName')}, ` +
            `d.${provider.QuoteIdentifier('__mj_UpdatedAt')} AS ${provider.QuoteIdentifier('DatasetUpdatedAt')}, ` +
            `di.${provider.QuoteIdentifier('__mj_UpdatedAt')} AS ${provider.QuoteIdentifier('DatasetItemUpdatedAt')} ` +
            `FROM ${provider.QuoteSchemaAndView(schema, 'vwDatasets')} d ` +
            `INNER JOIN ${provider.QuoteSchemaAndView(schema, 'vwDatasetItems')} di ON d.${provider.QuoteIdentifier('ID')} = di.${provider.QuoteIdentifier('DatasetID')} ` +
            `INNER JOIN ${provider.QuoteSchemaAndView(schema, 'vwEntities')} e ON di.${provider.QuoteIdentifier('EntityID')} = e.${provider.QuoteIdentifier('ID')} ` +
            `WHERE d.${provider.QuoteIdentifier('Name')} = ${provider.BuildParameterPlaceholder(0)}`;

        // The items read and the status batch take the same route, as in GetDatasetByName.
        const readOptions: ExecuteSQLOptions = { ignoreAmbientTransaction: this.datasetReadsOnPool(datasetName) };
        const items = await provider.ExecuteSQL<Record<string, unknown>>(sSQL, [datasetName], readOptions, contextUser);

        if (!items || items.length === 0) {
            return {
                DatasetID: '',
                DatasetName: datasetName,
                Success: false,
                Status: 'No Dataset or Items found for DatasetName: ' + datasetName,
                LatestUpdateDate: new Date(0),
                EntityUpdateDates: [],
            };
        }

        // Status ALWAYS comes from SQL — never from cached dataset slots. This method is the
        // staleness ORACLE: RefreshIfNeeded/CheckToSeeIfRefreshNeeded compare its answer against
        // locally held metadata to decide whether that metadata is stale, and the client's
        // smart-cache checks ride it over the wire. Deriving the answer from the very cache whose
        // freshness is in question closes a loop: a slot the write path failed to maintain
        // reports itself current forever, and stale permission metadata is then served until
        // process restart (the FLS over-the-wire leak). The queries are cheap — one batched
        // MAX/COUNT aggregate per item — and the cache remains fully in play for the DATA reads
        // in GetDatasetByName.
        const updateDates: DatasetStatusEntityUpdateDateType[] = [];
        let overallLatestDate = new Date(1900, 1, 1);

        // Same scope as GetDatasetByName's data read — the stored item WhereClause, the caller's
        // ItemFilter and the caller's row filter — so status and data describe the same row set.
        // (Every shipped MJ_Metadata item has a NULL WhereClause and no row filter, so for
        // metadata this is an unfiltered aggregate.)
        const scopes = items.map(item => provider.resolveDatasetItemScope(datasetName, item, itemFilters, contextUser));
        const refusal = scopes.find(scope => scope.Refusal)?.Refusal;
        if (refusal) {
            return {
                DatasetID: String(items[0]['DatasetID']),
                DatasetName: datasetName,
                Success: false,
                Status: refusal,
                LatestUpdateDate: new Date(0),
                EntityUpdateDates: [],
            };
        }

        const itemMeta: Array<{ entityID: string; entityName: string }> = [];
        const queries = items.map((item, index) => {
            const entitySchemaName = String(item['EntitySchemaName'] ?? schema);
            const entityBaseView = String(item['EntityBaseView']);
            const dateFieldToCheck = String(item['DateFieldToCheck'] ?? '__mj_UpdatedAt');

            itemMeta.push({ entityID: String(item['EntityID']), entityName: String(item['Entity']) });

            // The floor for the reported timestamp: an edit to the dataset DEFINITION itself
            // (item added, filter changed) must read as a change even when no entity row moved.
            const itemUpdatedAt = new Date(String(item['DatasetItemUpdatedAt']));
            const datasetUpdatedAt = new Date(String(item['DatasetUpdatedAt']));
            const datasetMaxUpdatedAt = new Date(Math.max(itemUpdatedAt.getTime(), datasetUpdatedAt.getTime())).toISOString();

            const whereSQL = this.datasetItemWhereClause(scopes[index]);
            const filterSQL = whereSQL ? ' WHERE ' + whereSQL : '';

            return `SELECT ` +
                `CASE ` +
                `WHEN MAX(${provider.QuoteIdentifier(dateFieldToCheck)}) > '${datasetMaxUpdatedAt}' THEN MAX(${provider.QuoteIdentifier(dateFieldToCheck)}) ` +
                `ELSE '${datasetMaxUpdatedAt}' ` +
                `END AS ${provider.QuoteIdentifier('UpdateDate')}, ` +
                `COUNT(*) AS ${provider.QuoteIdentifier('TheRowCount')} ` +
                `FROM ${provider.QuoteSchemaAndView(entitySchemaName, entityBaseView)}${filterSQL}`;
        });

        let batchResults: Record<string, unknown>[][] = [];
        try {
            batchResults = await provider.ExecuteSQLBatch(
                queries, undefined, { ignoreAmbientTransaction: readOptions.ignoreAmbientTransaction }, contextUser,
            );
        } catch (err) {
            LogError(`GetDatasetStatusByName: Batch execution failed: ${err instanceof Error ? err.message : String(err)}`);
        }

        for (let i = 0; i < itemMeta.length; i++) {
            const meta = itemMeta[i];
            const statusRows = batchResults[i];
            if (statusRows && statusRows.length > 0) {
                const updateDate = new Date(String(statusRows[0]['UpdateDate']));
                updateDates.push({
                    EntityID: meta.entityID,
                    EntityName: meta.entityName,
                    RowCount: Number(statusRows[0]['TheRowCount']),
                    UpdateDate: updateDate,
                });
                if (updateDate > overallLatestDate) {
                    overallLatestDate = updateDate;
                }
            }
        }

        const elapsedMs = (performance.now() - overallStart).toFixed(1);
        LogStatusEx({
            message: `📊 [Dataset Status] GetDatasetStatusByName("${datasetName}"): ${items.length} SQL status queries — ${elapsedMs}ms`,
            verboseOnly: true
        });

        if (updateDates.length === 0) {
            return {
                DatasetID: String(items[0]['DatasetID']),
                DatasetName: datasetName,
                Success: false,
                Status: 'No update dates found for DatasetName: ' + datasetName,
                LatestUpdateDate: new Date(0),
                EntityUpdateDates: [],
            };
        }

        return {
            DatasetID: String(items[0]['DatasetID']),
            DatasetName: datasetName,
            Success: true,
            Status: '',
            LatestUpdateDate: overallLatestDate,
            EntityUpdateDates: updateDates,
        };
    }

    /**************************************************************************/
    // getColumnsForDatasetItem — Column Validation
    /**************************************************************************/

    /**
     * Validates columns for a dataset item and returns the column list string.
     * Returns null if columns are invalid.
     */
    protected getColumnsForDatasetItem(item: Record<string, unknown>, datasetName: string): string | null {
        const specifiedColumns = item['Columns'] ? String(item['Columns']).split(',').map(col => col.trim()) : [];
        if (specifiedColumns.length > 0) {
            const entity = this.EntityByID(item['EntityID'] as string);
            if (!entity && this.Entities.length > 0) {
                LogError(`Entity not found for dataset item ${item['Code']} in dataset ${datasetName}`);
                return null;
            }
            if (entity) {
                const invalidColumns: string[] = [];
                specifiedColumns.forEach(col => {
                    if (!entity.FieldByName(col)) {
                        invalidColumns.push(col);
                    }
                });
                if (invalidColumns.length > 0) {
                    LogError(`Invalid columns specified for dataset item ${item['Code']} in dataset ${datasetName}: ${invalidColumns.join(', ')}`);
                    return null;
                }
            }
            // Ensure DateFieldToCheck is included
            const dateField = item['DateFieldToCheck'] ? String(item['DateFieldToCheck']).trim() : '';
            if (dateField.length > 0 && specifiedColumns.indexOf(dateField) === -1) {
                if (!entity || entity.FieldByName(dateField))
                    specifiedColumns.push(dateField);
            }
        }
        return specifiedColumns.length > 0 ? specifiedColumns.map(col => this.QuoteIdentifier(col.trim())).join(',') : '*';
    }

    /**************************************************************************/
    // Dataset Cache Helpers
    /**************************************************************************/

    /**
     * Cache namespace for one dataset item's rows.
     *
     * `GetDatasetByName` caches each item through the same RunView fingerprint builder as an
     * ordinary read, supplying only entity + the item's WhereClause — and every shipped item has a
     * NULL WhereClause, so without this segment the two share one cache slot and the dataset is
     * served whatever an ordinary read left there, including rows deleted since.
     *
     * Keyed by dataset + item code so two items over the same entity also stay distinct. Callers
     * must use it on both the read and the write-through, or dataset reads stop finding dataset
     * writes.
     */
    protected datasetCacheSegment(datasetName: string, itemCode: string): string {
        return `${datasetName}/${itemCode}`;
    }

    /**
     * Computes the latest update date for a dataset item from its result rows and dataset metadata.
     * Used by both the cache-hit and cache-miss paths in GetDatasetByName.
     * @param rows - The result rows (from cache or SQL)
     * @param dateFieldToCheck - The field name to scan for latest date
     * @param item - The dataset item metadata row (contains DatasetItemUpdatedAt, DatasetUpdatedAt)
     * @returns The latest date across all rows and dataset metadata
     */
    protected computeLatestUpdateDate(
        rows: unknown[],
        dateFieldToCheck: string,
        item: Record<string, unknown>
    ): Date {
        const itemUpdatedAt = new Date(String(item['DatasetItemUpdatedAt']));
        const datasetUpdatedAt = new Date(String(item['DatasetUpdatedAt']));
        const datasetMaxUpdatedAt = new Date(Math.max(itemUpdatedAt.getTime(), datasetUpdatedAt.getTime()));

        let latestUpdateDate = new Date(1900, 1, 1);
        if (rows && rows.length > 0) {
            for (const data of rows) {
                const record = data as Record<string, unknown>;
                if (record[dateFieldToCheck]) {
                    const d = new Date(String(record[dateFieldToCheck]));
                    if (d > latestUpdateDate) latestUpdateDate = d;
                }
            }
        }

        if (datasetMaxUpdatedAt > latestUpdateDate) latestUpdateDate = datasetMaxUpdatedAt;
        return latestUpdateDate;
    }

    /**
     * Extracts the MAX value of a specified date field from result rows as an ISO string.
     * Used for write-through caching of dataset item results.
     * @param rows - The result rows
     * @param dateFieldToCheck - The field name to scan
     * @returns ISO string of the max date, or current time if no dates found
     */
    protected extractMaxUpdatedAtFromRows(rows: unknown[], dateFieldToCheck: string): string {
        let maxDate: Date | null = null;
        for (const row of rows) {
            const record = row as Record<string, unknown>;
            const val = record[dateFieldToCheck];
            if (val) {
                const d = val instanceof Date ? val : new Date(val as string);
                if (!isNaN(d.getTime()) && (!maxDate || d > maxDate)) {
                    maxDate = d;
                }
            }
        }
        return maxDate ? maxDate.toISOString() : new Date().toISOString();
    }

    /**
     * Server-side semantic ranking pass for {@link ProviderBase.SearchEntity}
     * (and, by extension, the batched {@link ProviderBase.SearchEntities}).
     *
     * The query embedding MUST be generated with the same model that produced
     * the indexed vectors — otherwise cosine scores compare apples to oranges
     * and rankings are garbage. We look up the EntityDocument's `AIModelID` via
     * `AIEngine.Models` to recover the driver class / APIName and call
     * `EmbedText(model, text)` directly. If the EntityDocument does not specify
     * a model (or the model isn't loaded) we fall back to
     * `EmbedTextLocal` (highest-power local model) only as a last resort.
     *
     * Vector ranking runs against the in-process `SimpleVectorServiceProvider`,
     * which rehydrates the vector pool for `entityDocumentId` from
     * `MJ: Entity Record Documents.VectorJSON` rows.
     *
     * Failures (no embedding model available, vector index miss) degrade to an
     * empty result set so hybrid mode can still surface lexical matches.
     */
    protected override async searchEntitiesSemanticPass(
        entityDocumentId: string,
        searchText: string,
        overFetch: number,
        embeddingAIModelId: string | null,
        contextUser: UserInfo | undefined
    ): Promise<ScoredCandidate[]> {
        // Ensure AIEngine is loaded so Models / EmbedText are usable. Config()
        // is a no-op when already initialized — safe to call on every search.
        try {
            await AIEngine.Instance.Config(false, contextUser);
        } catch (e) {
            LogError(`searchEntitiesSemanticPass: AIEngine.Config failed: ${e instanceof Error ? e.message : String(e)}`);
            return [];
        }

        let queryVector: number[] | null = null;
        try {
            if (embeddingAIModelId) {
                const model = AIEngine.Instance.Models.find(m => UUIDsEqual(m.ID, embeddingAIModelId));
                if (!model) {
                    LogError(`searchEntitiesSemanticPass: EntityDocument AIModelID="${embeddingAIModelId}" not found in AIEngine.Models. Index/query model mismatch is likely — refusing to fall back silently.`);
                    return [];
                }
                const result = await AIEngine.Instance.EmbedText(model, searchText);
                queryVector = result?.vector ?? null;
            } else {
                // No model on the EntityDocument — last-resort fallback to the
                // highest-power local embedder. Logged because this path means
                // indexing-time and query-time models can diverge.
                LogError(`searchEntitiesSemanticPass: no AIModelID on EntityDocument "${entityDocumentId}"; falling back to highest-power local embedding model. Index/query mismatch possible.`);
                const embed = await AIEngine.Instance.EmbedTextLocal(searchText);
                queryVector = embed?.result?.vector ?? null;
            }
        } catch (e) {
            LogError(`searchEntitiesSemanticPass: embedding generation threw: ${e instanceof Error ? e.message : String(e)}`);
            return [];
        }
        if (!queryVector) return [];

        const vectorProvider = new SimpleVectorServiceProvider();
        const result = await vectorProvider.QueryIndex(
            { id: entityDocumentId, vector: queryVector, topK: overFetch } as never,
            contextUser
        );
        if (!result.success) return [];

        const data = result.data as { matches?: Array<{ id: string; score: number; metadata?: Record<string, unknown> }> } | null;
        const matches = data?.matches ?? [];

        const out: ScoredCandidate[] = [];
        for (const m of matches) {
            const recordId = String(m.metadata?.['RecordID'] ?? '');
            if (!recordId) continue;
            out.push({
                ID: recordId,
                Score: m.score,
                Metadata: { entityRecordDocumentId: m.id },
            });
        }
        return out;
    }
}
