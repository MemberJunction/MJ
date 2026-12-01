import {
    BaseEntity,
    BaseEntityResult,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import { MJGraphEntity, MJGraphPermissionEntity } from '@memberjunction/core-entities';
import { ApproveEdgesDenialReason } from './MJGraphEdgeEntityServer.server';
import {
    CheckGraphApproveAuthorization,
    GRAPH_PERMISSION_WRITE_DENIED_MESSAGE,
    IsGraphOwnerUser,
    RunInGraphCreatorBootstrapScope,
} from './graphPermissionGuard';
import { IsGraphLinkMetadataProvider } from './graphRlsCacheInvalidation';

const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';

interface TransactionalGraphProvider extends IMetadataProvider {
    BeginTransaction(): Promise<void>;
    CommitTransaction(): Promise<void>;
    RollbackTransaction(): Promise<void>;
}

function isTransactionalProvider(candidate: object | null | undefined): candidate is TransactionalGraphProvider {
    if (!candidate) {
        return false;
    }
    if (candidate instanceof DatabaseProviderBase) {
        return true;
    }
    return (
        IsGraphLinkMetadataProvider(candidate) &&
        'BeginTransaction' in candidate &&
        typeof candidate.BeginTransaction === 'function' &&
        'CommitTransaction' in candidate &&
        typeof candidate.CommitTransaction === 'function' &&
        'RollbackTransaction' in candidate &&
        typeof candidate.RollbackTransaction === 'function' &&
        'GetEntityObject' in candidate &&
        typeof candidate.GetEntityObject === 'function'
    );
}

/**
 * Server-side entity class for `MJ: Graphs` (Finding 363 / A27).
 *
 * Every newly created graph grants nothing to anyone except an initial user-direct `Approve`
 * permission row to its creator (`ContextCurrentUser`), written atomically in the SAME database
 * transaction as the graph so a graph never commits without its creator being able to read, use,
 * and manage it.
 */
@RegisterClass(BaseEntity, 'MJ: Graphs')
export class MJGraphEntityServer extends MJGraphEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isCreate = !this.IsSaved;
        const creator = this.ContextCurrentUser;
        const provider = this.ProviderToUse;

        if (
            !isCreate ||
            options?.ReplayOnly ||
            !creator?.ID ||
            this.TransactionGroup != null ||
            !isTransactionalProvider(provider) ||
            !provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)
        ) {
            return super.Save(options);
        }

        await provider.BeginTransaction();
        try {
            const saved = await super.Save(options);
            if (!saved) {
                await provider.RollbackTransaction();
                return false;
            }

            const granted = await this.grantCreatorApprovePermission(provider, creator);
            if (!granted) {
                await provider.RollbackTransaction();
                return this.refuseCreate(
                    'Failed to grant initial Approve permission to the graph creator; graph creation was rolled back.',
                );
            }

            await provider.CommitTransaction();
            return true;
        } catch (err: unknown) {
            try {
                await provider.RollbackTransaction();
            } catch (rbErr: unknown) {
                LogError(
                    `MJGraphEntityServer: rollback failed after error creating graph '${this.Name}': ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`,
                );
            }
            throw err;
        }
    }

    private async grantCreatorApprovePermission(
        provider: TransactionalGraphProvider,
        creator: UserInfo,
    ): Promise<boolean> {
        const permEntityInfo = provider.EntityByName(GRAPH_PERMISSIONS_ENTITY);
        const creatorCanCreatePerm = Boolean(permEntityInfo?.GetUserPermisions(creator)?.CanCreate);
        let writerUser = creator;
        if (!creatorCanCreatePerm) {
            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider).catch((err: unknown) => {
                LogError(
                    `MJGraphEntityServer: failed resolving system user for creator grant: ${err instanceof Error ? err.message : String(err)}`,
                );
                return null;
            });
            if (systemUser) {
                writerUser = systemUser;
            }
        }

        const perm = await provider.GetEntityObject<MJGraphPermissionEntity>(GRAPH_PERMISSIONS_ENTITY, writerUser);
        perm.NewRecord();
        perm.GraphID = this.ID;
        perm.UserID = creator.ID;
        perm.RoleID = null;
        perm.PermissionLevel = 'Approve';

        const saved = await RunInGraphCreatorBootstrapScope(this.ID, writerUser.ID, () => perm.Save());
        if (!saved) {
            const detail = perm.LatestResult?.CompleteMessage || perm.LatestResult?.Message || 'unknown error';
            LogError(
                `MJGraphEntityServer: failed saving creator Approve grant for graph '${this.ID}' and user '${creator.ID}': ${detail}`,
            );
        }
        return saved;
    }

    /**
     * Removes child `MJ: Graph Permissions` rows (including the auto-created creator `Approve` row)
     * in the same database transaction before deleting the graph so `FK_GraphPermission_Graph`
     * never orphans or blocks legitimate graph deletion (and rolls back cleanly if graph delete fails).
     */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const actor = this.ContextCurrentUser;
        const provider = this.ProviderToUse;
        if (
            !this.IsSaved ||
            options?.ReplayOnly ||
            !actor?.ID ||
            this.TransactionGroup != null ||
            !isTransactionalProvider(provider) ||
            !provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)
        ) {
            return super.Delete(options);
        }

        await provider.BeginTransaction();
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const permRes = await rv.RunView<MJGraphPermissionEntity>(
                {
                    EntityName: GRAPH_PERMISSIONS_ENTITY,
                    ExtraFilter: `GraphID = '${EscapeSQLString(this.ID)}'`,
                    ResultType: 'entity_object',
                },
                actor,
            );
            if (!permRes.Success) {
                await provider.RollbackTransaction();
                return this.refuseOperation(
                    'delete',
                    `Failed loading graph permissions prior to deleting graph '${this.ID}': ${permRes.ErrorMessage}`,
                );
            }
            const permRows = permRes.Results ?? [];
            if (permRows.length > 0 && !IsGraphOwnerUser(actor)) {
                const globalDenial = ApproveEdgesDenialReason(actor, provider.Authorizations);
                const denial = await CheckGraphApproveAuthorization(actor, [this.ID], provider, globalDenial);
                if (denial) {
                    await provider.RollbackTransaction();
                    return this.refuseOperation(
                        'delete',
                        `${GRAPH_PERMISSION_WRITE_DENIED_MESSAGE} Deleting graph permissions ${denial}.`,
                    );
                }
            }

            // Delete child permissions inside the scoped transaction so deleting the actor's own
            // Approve row first cannot lock out deleting sibling permission rows on the same graph.
            const cascadeOk = await RunInGraphCreatorBootstrapScope(this.ID, actor.ID, async () => {
                for (const perm of permRows) {
                    if (!(await perm.Delete())) {
                        const detail =
                            perm.LatestResult?.CompleteMessage || perm.LatestResult?.Message || 'permission delete refused';
                        await provider.RollbackTransaction();
                        this.refuseOperation('delete', detail);
                        return false;
                    }
                }
                return true;
            });
            if (!cascadeOk) {
                return false;
            }

            const deleted = await super.Delete(options);
            if (!deleted) {
                await provider.RollbackTransaction();
                return false;
            }
            await provider.CommitTransaction();
            return true;
        } catch (err: unknown) {
            try {
                await provider.RollbackTransaction();
            } catch (rbErr: unknown) {
                LogError(
                    `MJGraphEntityServer: rollback failed after error deleting graph '${this.ID}': ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`,
                );
            }
            throw err;
        }
    }

    private refuseCreate(message: string): false {
        return this.refuseOperation('create', message);
    }

    private refuseOperation(type: BaseEntityResult['Type'], message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }
}
