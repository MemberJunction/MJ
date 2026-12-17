import {
    DatabaseProviderBase,
    EntityInfo,
    EntityPermissionType,
    IEntityDataProvider,
    IsPostRunViewProtectedEntity,
    LogError,
    RunView,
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
     * True when `user` holds `CanRead` on the child entity named `childEntityName`.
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
     * Enforces row-level read visibility when `entityInfo` carries a read row-level filter
     * or post-RunView protection. Returns `true` immediately when no row filter applies so
     * unfiltered entities incur no extra round-trip.
     */
    private async canUserSeeRecord(
        provider: DatabaseProviderBase,
        entityInfo: EntityInfo,
        recordId: string,
        user: UserInfo
    ): Promise<boolean> {
        if (WellKnownUserSource.Instance.IsSystemUser(user)) {
            return true;
        }
        const rowFilter =
            typeof entityInfo.GetEffectiveRowFilterWhereClause === 'function'
                ? entityInfo.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '').trim()
                : '';
        const isProtected =
            IsPostRunViewProtectedEntity(entityInfo.Name) ||
            entityInfo.Name === 'MJ: Conversations' ||
            entityInfo.Name === 'MJ: Conversation Details';
        if (!rowFilter && !isProtected) {
            return true;
        }

        const pkField = entityInfo.FirstPrimaryKey; // first-pk-ok: IS-A entities share a single-column primary key
        if (!pkField || typeof provider.RunView !== 'function') {
            return false;
        }

        const col = typeof provider.QuoteIdentifier === 'function' ? provider.QuoteIdentifier(pkField.Name) : pkField.Name;
        const rv = RunView.FromMetadataProvider(provider);
        const visRes = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityInfo.Name,
                ExtraFilter: `${col} = '${EscapeSQLString(recordId)}'`,
                Fields: [pkField.Name],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            user
        );
        return Boolean(visRes.Success && visRes.Results && visRes.Results.length > 0);
    }

    /**
     * Discovers which IS-A child entity, if any, has a record with the given
     * primary key value. The server executes a single UNION ALL query across
     * all child entity base views for maximum efficiency.
     *
     * @param EntityName The parent entity name to check children for
     * @param RecordID The primary key value to search for in child views
     * @returns The child entity name if found, or null with Success=true if no child exists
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
            const entityInfo = provider.Entities.find(e => e.Name === EntityName);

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

            if (!(await this.canUserSeeRecord(provider, entityInfo, RecordID, user))) {
                return { Success: true };
            }

            // Cast to IEntityDataProvider to access the optional FindISAChildEntity method
            const entityProvider = provider as unknown as IEntityDataProvider;
            if (!entityProvider.FindISAChildEntity) {
                return {
                    Success: false,
                    ErrorMessage: 'Provider does not support FindISAChildEntity'
                };
            }

            const result = await entityProvider.FindISAChildEntity(
                entityInfo,
                RecordID,
                user
            );

            if (result) {
                const childInfo = this.findReadableChildEntity(provider.Entities, result.ChildEntityName, user);
                if (childInfo && (await this.canUserSeeRecord(provider, childInfo, RecordID, user))) {
                    return {
                        Success: true,
                        ChildEntityName: result.ChildEntityName
                    };
                }
            }

            return { Success: true };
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
     * @returns Array of child entity names found (empty if none)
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
            const entityInfo = provider.Entities.find(e => e.Name === EntityName);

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

            if (!(await this.canUserSeeRecord(provider, entityInfo, RecordID, user))) {
                return { Success: true, ChildEntityNames: [] };
            }

            const entityProvider = provider as unknown as IEntityDataProvider;
            if (!entityProvider.FindISAChildEntities) {
                return {
                    Success: false,
                    ErrorMessage: 'Provider does not support FindISAChildEntities'
                };
            }

            const results = await entityProvider.FindISAChildEntities(
                entityInfo,
                RecordID,
                user
            );

            const visibleNames: string[] = [];
            for (const r of results) {
                const childInfo = this.findReadableChildEntity(provider.Entities, r.ChildEntityName, user);
                if (childInfo && (await this.canUserSeeRecord(provider, childInfo, RecordID, user))) {
                    visibleNames.push(r.ChildEntityName);
                }
            }

            return {
                Success: true,
                ChildEntityNames: visibleNames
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
