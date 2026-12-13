import { Ctx, Field, Int, Mutation, ObjectType, Resolver } from 'type-graphql';
import { LogError, type DatabaseProviderBase } from '@memberjunction/core';
import { MANAGE_METADATA_OVERRIDES_AUTHORIZATION, UserCanManageMetadataOverrides } from '@memberjunction/core-entities';
import { MetadataOverrideApplierService } from '@memberjunction/core-entities-server';
import { GetServerPrincipal } from '@memberjunction/generic-database-provider';
import { ResolverBase } from '../generic/ResolverBase.js';
import { RefuseImpersonationSessions, RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { AssertNotImpersonationSession } from '../auth/impersonationGuard.js';
import { GetReadWriteProvider } from '../util.js';
import type { AppContext } from '../types.js';

@ObjectType()
export class ApplyMetadataOverridesResultGQL {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => Int)
    AppliedCount: number;

    @Field(() => Int)
    ActiveCount: number;

    @Field(() => Int)
    CoreChangedCount: number;

    @Field(() => Int)
    ConflictCount: number;

    @Field(() => Int)
    InvalidCount: number;

    @Field(() => Int)
    OrphanedCount: number;

    @Field(() => Int)
    DisabledCount: number;

    @Field(() => Int)
    NotifiedCount: number;

    @Field(() => [String])
    MutatedEntityNames: string[];

    @Field(() => String)
    Summary: string;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;
}

/**
 * GraphQL endpoint for administrators to trigger on-demand Metadata Override reconciliation
 * ("Apply Now"), gated by the `Manage Metadata Overrides` authorization.
 */
@RefuseScopeLimitedPrincipals()
@RefuseImpersonationSessions()
@Resolver()
export class MetadataOverrideResolver extends ResolverBase {
    @Mutation(() => ApplyMetadataOverridesResultGQL)
    async ApplyMetadataOverrides(
        @Ctx() { userPayload, providers }: AppContext = {} as AppContext,
    ): Promise<ApplyMetadataOverridesResultGQL> {
        AssertNotImpersonationSession(userPayload, 'ApplyMetadataOverrides');
        await this.CheckAPIKeyScopeAuthorization('entity:update', 'MJ: Metadata Overrides', userPayload);

        const emptyFailure = (message: string): ApplyMetadataOverridesResultGQL => ({
            Success: false,
            AppliedCount: 0,
            ActiveCount: 0,
            CoreChangedCount: 0,
            ConflictCount: 0,
            InvalidCount: 0,
            OrphanedCount: 0,
            DisabledCount: 0,
            NotifiedCount: 0,
            MutatedEntityNames: [],
            Summary: message,
            ErrorMessage: message,
        });

        try {
            const currentUser = this.GetUserFromPayload(userPayload);
            if (!currentUser) {
                return emptyFailure('Unable to determine current user.');
            }

            const provider: DatabaseProviderBase | undefined = GetReadWriteProvider(providers);
            if (!provider) {
                return emptyFailure('Read-write database provider is unavailable.');
            }

            if (!UserCanManageMetadataOverrides(currentUser, provider)) {
                return emptyFailure(
                    `Unauthorized: '${MANAGE_METADATA_OVERRIDES_AUTHORIZATION}' authorization is required to apply Metadata Overrides.`,
                );
            }

            const systemUser = GetServerPrincipal() ?? currentUser;
            const summary = await MetadataOverrideApplierService.Instance.ApplyPendingOverrides(
                provider,
                systemUser,
                { Trigger: 'manual' },
            );

            return {
                Success: summary.Success,
                AppliedCount: summary.AppliedCount,
                ActiveCount: summary.ActiveCount,
                CoreChangedCount: summary.CoreChangedCount,
                ConflictCount: summary.ConflictCount,
                InvalidCount: summary.InvalidCount,
                OrphanedCount: summary.OrphanedCount,
                DisabledCount: summary.DisabledCount,
                NotifiedCount: summary.NotifiedCount,
                MutatedEntityNames: summary.MutatedEntityNames,
                Summary: summary.LogSummary,
                ErrorMessage: summary.Errors.length > 0 ? summary.Errors.join('; ') : undefined,
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`ApplyMetadataOverrides failed: ${msg}`);
            return emptyFailure(msg);
        }
    }
}
