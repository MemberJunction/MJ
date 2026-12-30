import {
    DatabaseProviderBase,
    EntityInfo,
    EntityPermissionType,
    GetEntitySingleRecordReadChecker,
    IsHardcodedRowRestrictedEntity,
    IsPostRunViewProtectedEntity,
    IsPreRunViewProtectedEntity,
    LogError,
    RLSSessionContext,
    RunView,
    type RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { Arg, Ctx, Field, ObjectType, Query, Resolver } from 'type-graphql';
import { AppContext } from '../types.js';
import { GetReadOnlyProvider } from '../util.js';

/**
 * Result type for the IS-A child entity discovery query.
 * Returns the name of the child entity type that has a record matching
 * the given parent entity's primary key, or null if no child exists.
 */
@ObjectType()
export class ISAChildEntityResult {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String, { nullable: true })
    ChildEntityName?: string;

    /**
     * True when a live IS-A child record exists for a parent row the caller can read,
     * but the caller cannot read that child (missing `CanRead` or row-level visibility).
     * `ChildEntityName` is omitted so the restricted subtype name is not disclosed while
     * letting the client stop cleanly rather than mistaking the record for a bare parent.
     */
    @Field(() => Boolean, { nullable: true })
    ChildAccessDenied?: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;
}

/**
 * Result type for the IS-A child entities discovery query (plural).
 * Returns all child entity type names that have records matching the given
 * parent entity's primary key. Used for overlapping subtype parents.
 */
@ObjectType()
export class ISAChildEntitiesResult {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => [String], { nullable: true })
    ChildEntityNames?: string[];

    /**
     * True when one or more live IS-A child records exist for a parent row the caller can read,
     * but the caller cannot read those child record(s).
     */
    @Field(() => Boolean, { nullable: true })
    ChildAccessDenied?: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;
}

/**
 * Resolver for IS-A entity hierarchy discovery.
 *
 * Provides GraphQL endpoints for client-side code to discover child entity
 * records in an IS-A hierarchy. This enables bidirectional chain construction
 * where a loaded entity discovers its more-derived child type.
 */
@Resolver(ISAChildEntityResult)
export class ISAEntityResolver {
    /**
     * Checks that the caller is authenticated and holds `CanRead` on `entityInfo`.
     * Returns an error message when unauthorized, or `null` when permitted.
     */
    private checkParentReadPermission(entityInfo: EntityInfo, user: UserInfo): string | null {
        const perms = entityInfo.GetUserPermisions(user);
        if (!perms?.CanRead) {
            return `User does not have read permission on entity '${entityInfo.Name}'`;
        }
        return null;
    }

    /**
     * Returns `EntityInfo` when `user` holds `CanRead` on `childEntityName`, else `null`.
     */
    private findReadableChildEntity(
        entities: readonly EntityInfo[],
        childEntityName: string,
        user: UserInfo
    ): EntityInfo | null {
        const childInfo = entities.find(e => e.Name === childEntityName);
        if (!childInfo) {
            return null;
        }
        return childInfo.GetUserPermisions(user)?.CanRead === true ? childInfo : null;
    }

    /**
     * True when `entityInfo` itself requires a row-level visibility check for `user`
     * (declarative read row filter, registered `PostRunView` hook, single-record read checker,
     * or hardcoded row-restricted ACL entity). Returns `false` for unrestricted entities and
     * the System user so unfiltered entities incur zero extra round-trips.
     */
    private entityNeedsOwnRowCheck(entityInfo: EntityInfo, user: UserInfo): boolean {
        if (WellKnownUserSource.Instance.IsSystemUser(user)) {
            return false;
        }
        const rowFilter =
            typeof entityInfo.GetEffectiveRowFilterWhereClause === 'function'
                ? entityInfo.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '').trim()
                : '';
        return (
            rowFilter.length > 0 ||
            IsPostRunViewProtectedEntity(entityInfo.Name) ||
            IsPreRunViewProtectedEntity(entityInfo.Name) ||
            GetEntitySingleRecordReadChecker(entityInfo.Name) !== null ||
            IsHardcodedRowRestrictedEntity(entityInfo.Name)
        );
    }

    /**
     * Executes provider child discovery as the System user when available so native DB RLS
     * does not silently mask an existing child row from the resolver — allowing the resolver to
     * verify parent and child visibility cleanly and report `ChildAccessDenied` rather than
     * falsely claiming no child exists.
     */
    private async runUnfilteredDiscovery<T>(
        provider: DatabaseProviderBase,
        user: UserInfo,
        fn: (discoveryUser: UserInfo) => Promise<T>
    ): Promise<T> {
        if (WellKnownUserSource.Instance.IsSystemUser(user)) {
            return fn(user);
        }
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (systemUser) {
            return RLSSessionContext.Instance.RunWithUser(systemUser, () => fn(systemUser));
        }
        return fn(user);
    }

    /**
     * Evaluates row-level read visibility for each entity in `entities` that requires a row
     * check, batching multiple checks into a single `RunViews` call so parent + child checks
     * take at most one extra round-trip (and zero round-trips when no row security applies).
     */
    private async checkRecordVisibilityBatch(
        provider: DatabaseProviderBase,
        entities: readonly EntityInfo[],
        recordId: string,
        user: UserInfo
    ): Promise<Map<string, boolean>> {
        const visibility = new Map<string, boolean>();
        const toQuery: Array<{ entity: EntityInfo; params: RunViewParams }> = [];
        const seen = new Set<string>();

        for (const entityInfo of entities) {
            if (seen.has(entityInfo.Name)) {
                continue;
            }
            seen.add(entityInfo.Name);

            if (!this.entityNeedsOwnRowCheck(entityInfo, user)) {
                visibility.set(entityInfo.Name, true);
                continue;
            }

            const pkField = entityInfo.FirstPrimaryKey; // first-pk-ok: IS-A entities share a single-column primary key
            if (!pkField || typeof provider.RunView !== 'function') {
                visibility.set(entityInfo.Name, false);
                continue;
            }

            const col = typeof provider.QuoteIdentifier === 'function' ? provider.QuoteIdentifier(pkField.Name) : pkField.Name;
            toQuery.push({
                entity: entityInfo,
                params: {
                    EntityName: entityInfo.Name,
                    ExtraFilter: `${col} = '${EscapeSQLString(recordId)}'`,
                    Fields: [pkField.Name],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
            });
        }

        if (toQuery.length === 0) {
            return visibility;
        }

        const rv = RunView.FromMetadataProvider(provider);
        if (toQuery.length === 1) {
            const res = await rv.RunView<Record<string, unknown>>(toQuery[0].params, user);
            visibility.set(toQuery[0].entity.Name, Boolean(res?.Success && res.Results && res.Results.length > 0));
            return visibility;
        }

        const results = await rv.RunViews<Record<string, unknown>>(
            toQuery.map(item => item.params),
            user
        );
        for (let i = 0; i < toQuery.length; i++) {
            const res = results[i];
            visibility.set(toQuery[i].entity.Name, Boolean(res?.Success && res.Results && res.Results.length > 0));
        }
        return visibility;
    }

    /**
     * Discovers which IS-A child entity, if any, has a record with the given
     * primary key value. The server executes a single UNION ALL query across
     * all child entity base views for maximum efficiency.
     *
     * @param EntityName The parent entity name to check children for
     * @param RecordID The primary key value to search for in child views
     * @returns The child entity name if found, `ChildAccessDenied: true` if a child exists on a
     *   visible parent but the caller cannot read it, or empty `Success: true` if no child exists
     */
    @Query(() => ISAChildEntityResult)
    async FindISAChildEntity(
        @Arg('EntityName', () => String) EntityName: string,
        @Arg('RecordID', () => String) RecordID: string,
        @Ctx() { providers, userPayload }: AppContext
    ): Promise<ISAChildEntityResult> {
        try {
            const user = userPayload?.userRecord;
            if (!user) {
                return {
                    Success: false,
                    ErrorMessage: 'Authentication required'
                };
            }

            const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
            const entityInfo = provider.EntityByName(EntityName);

            if (!entityInfo) {
                return {
                    Success: false,
                    ErrorMessage: `Entity '${EntityName}' not found`
                };
            }

            const permError = this.checkParentReadPermission(entityInfo, user);
            if (permError) {
                return {
                    Success: false,
                    ErrorMessage: permError
                };
            }

            if (!entityInfo.IsParentType) {
                return { Success: true };
            }

            if (typeof provider.FindISAChildEntity !== 'function') {
                return {
                    Success: false,
                    ErrorMessage: 'Provider does not support FindISAChildEntity'
                };
            }

            const result = await this.runUnfilteredDiscovery(
                provider,
                user,
                (discoveryUser) => provider.FindISAChildEntity(entityInfo, RecordID, discoveryUser)
            );

            // No live child exists (e.g. bare parent or nonexistent ID): return immediately
            // with zero RunView round-trips and without disclosing parent existence.
            if (!result?.ChildEntityName) {
                return { Success: true };
            }

            if (WellKnownUserSource.Instance.IsSystemUser(user)) {
                return {
                    Success: true,
                    ChildEntityName: result.ChildEntityName
                };
            }

            const childInfo = this.findReadableChildEntity(provider.Entities, result.ChildEntityName, user);
            const entitiesToCheck = childInfo ? [entityInfo, childInfo] : [entityInfo];
            const visibility = await this.checkRecordVisibilityBatch(provider, entitiesToCheck, RecordID, user);

            // Never disclose that a child exists on a parent row the caller cannot see.
            if (visibility.get(entityInfo.Name) !== true) {
                return { Success: true };
            }

            if (childInfo && visibility.get(childInfo.Name) === true) {
                return {
                    Success: true,
                    ChildEntityName: result.ChildEntityName
                };
            }

            return {
                Success: false,
                ChildAccessDenied: true,
                ErrorMessage: `An IS-A child record exists for '${EntityName}', but the current user does not have permission to read it`
            };
        }
        catch (e) {
            LogError(`ISAEntityResolver.FindISAChildEntity failed for '${EntityName}': ${e instanceof Error ? e.message : String(e)}`);
            return {
                Success: false,
                ErrorMessage: `Failed to resolve IS-A child entity for '${EntityName}'`
            };
        }
    }

    /**
     * Discovers ALL IS-A child entities that have records with the given primary
     * key value. Used for overlapping subtype parents (AllowMultipleSubtypes = true)
     * where multiple children can coexist. The server executes a single UNION ALL
     * query across all child entity base views for maximum efficiency.
     *
     * @param EntityName The parent entity name to check children for
     * @param RecordID The primary key value to search for in child views
     * @returns Array of readable child entity names found, with `ChildAccessDenied: true` if
     *   additional child record(s) exist on a visible parent that the caller cannot read
     */
    @Query(() => ISAChildEntitiesResult)
    async FindISAChildEntities(
        @Arg('EntityName', () => String) EntityName: string,
        @Arg('RecordID', () => String) RecordID: string,
        @Ctx() { providers, userPayload }: AppContext
    ): Promise<ISAChildEntitiesResult> {
        try {
            const user = userPayload?.userRecord;
            if (!user) {
                return {
                    Success: false,
                    ErrorMessage: 'Authentication required'
                };
            }

            const provider = GetReadOnlyProvider(providers, { allowFallbackToReadWrite: true });
            const entityInfo = provider.EntityByName(EntityName);

            if (!entityInfo) {
                return {
                    Success: false,
                    ErrorMessage: `Entity '${EntityName}' not found`
                };
            }

            const permError = this.checkParentReadPermission(entityInfo, user);
            if (permError) {
                return {
                    Success: false,
                    ErrorMessage: permError
                };
            }

            if (!entityInfo.IsParentType) {
                return { Success: true, ChildEntityNames: [] };
            }

            if (typeof provider.FindISAChildEntities !== 'function') {
                return {
                    Success: false,
                    ErrorMessage: 'Provider does not support FindISAChildEntities'
                };
            }

            const results = await this.runUnfilteredDiscovery(
                provider,
                user,
                (discoveryUser) => provider.FindISAChildEntities(entityInfo, RecordID, discoveryUser)
            );

            if (results.length === 0) {
                return { Success: true, ChildEntityNames: [] };
            }

            if (WellKnownUserSource.Instance.IsSystemUser(user)) {
                return {
                    Success: true,
                    ChildEntityNames: results.map(r => r.ChildEntityName)
                };
            }

            const readableCandidates: EntityInfo[] = [];
            let hasDeniedChild = false;
            for (const r of results) {
                const childInfo = this.findReadableChildEntity(provider.Entities, r.ChildEntityName, user);
                if (childInfo) {
                    readableCandidates.push(childInfo);
                } else {
                    hasDeniedChild = true;
                }
            }

            const visibility = await this.checkRecordVisibilityBatch(
                provider,
                [entityInfo, ...readableCandidates],
                RecordID,
                user
            );

            // Never disclose child existence for a parent row the caller cannot see.
            if (visibility.get(entityInfo.Name) !== true) {
                return { Success: true, ChildEntityNames: [] };
            }

            const visibleNames: string[] = [];
            for (const childInfo of readableCandidates) {
                if (visibility.get(childInfo.Name) === true) {
                    visibleNames.push(childInfo.Name);
                } else {
                    hasDeniedChild = true;
                }
            }

            if (!hasDeniedChild) {
                return {
                    Success: true,
                    ChildEntityNames: visibleNames
                };
            }

            if (visibleNames.length > 0) {
                return {
                    Success: true,
                    ChildEntityNames: visibleNames,
                    ChildAccessDenied: true
                };
            }

            return {
                Success: false,
                ChildEntityNames: [],
                ChildAccessDenied: true,
                ErrorMessage: `One or more IS-A child records exist for '${EntityName}', but the current user does not have permission to read them`
            };
        }
        catch (e) {
            LogError(`ISAEntityResolver.FindISAChildEntities failed for '${EntityName}': ${e instanceof Error ? e.message : String(e)}`);
            return {
                Success: false,
                ErrorMessage: `Failed to resolve IS-A child entities for '${EntityName}'`
            };
        }
    }
}

export default ISAEntityResolver;
