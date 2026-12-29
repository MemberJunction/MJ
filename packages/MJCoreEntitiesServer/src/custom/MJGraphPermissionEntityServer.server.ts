import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJGraphPermissionEntity } from '@memberjunction/core-entities';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import { ValidatePersonalGraphPermissionWriteAsync } from './personalGraphAgentBindingGuard';
import { ApproveEdgesDenialReason } from './MJGraphEdgeEntityServer.server';
import {
    CheckGraphApproveAuthorization,
    CollectAffectedGraphIds,
    GRAPH_PERMISSION_WRITE_DENIED_MESSAGE,
    IsGraphCreatorBootstrapScopeActive,
    IsGraphOwnerUser,
    ResolveStoredGraphId,
} from './graphPermissionGuard';
import {
    CaptureGraphCacheInvalidationToken,
    GRAPH_PERMISSION_DEPENDENT_ENTITIES,
    InvalidateDependentGraphCaches,
    IsGraphLinkMetadataProvider,
    ScheduleDependentGraphCacheInvalidation,
} from './graphRlsCacheInvalidation';

export { GRAPH_PERMISSION_DEPENDENT_ENTITIES, InvalidateDependentGraphCaches };

/**
 * Server-side entity class for `MJ: Graph Permissions` (Findings 334, 358, 361, 362, 363).
 *
 * Enforces:
 * 1. Write authorization on `Save()` (including `ReplayOnly`/`SkipAsyncValidation`) and `Delete()`:
 *    only `Owner`, the creator-bootstrap scope on a brand-new graph, or a caller who holds
 *    `Approve` on EVERY affected graph (both old and new `GraphID` on a move) or global
 *    `Graph: Approve Edges` (with no explicit user-direct `'None'` deny) may create, modify, or
 *    delete permission rows. Nobody can self-grant or grant above their own level (Finding 358).
 * 2. Refuses transaction-variable-bound `GraphID` or `PermissionLevel` so a `TransactionGroup`
 *    cannot retarget or elevate a grant after validation (Finding 361).
 * 3. Invalidates `LocalCacheManager` RunView slots for graph entities whose RLS predicates depend
 *    on `GraphPermission` rows strictly after commit (Finding 334).
 */
@RegisterClass(BaseEntity, 'MJ: Graph Permissions')
export class MJGraphPermissionEntityServer extends MJGraphPermissionEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        const err = await this.evaluateWriteAuthorizationAsync();
        if (err) {
            result.Errors.push(err);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const opType: BaseEntityResult['Type'] = this.IsSaved ? 'update' : 'create';
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const err = await this.evaluateWriteAuthorizationAsync();
            if (err) {
                return this.refuseOperation(opType, err.Message);
            }
        }
        const postCommitToken = CaptureGraphCacheInvalidationToken(this.ProviderToUse);
        const saved = await super.Save(options);
        if (saved) {
            await ScheduleDependentGraphCacheInvalidation(
                this.ProviderToUse,
                'MJGraphPermissionEntityServer',
                postCommitToken,
                this.TransactionGroup,
            );
        }
        return saved;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const err = await this.evaluateDeleteAuthorizationAsync();
        if (err) {
            return this.refuseOperation('delete', err.Message);
        }
        const postCommitToken = CaptureGraphCacheInvalidationToken(this.ProviderToUse);
        const deleted = await super.Delete(options);
        if (deleted) {
            await ScheduleDependentGraphCacheInvalidation(
                this.ProviderToUse,
                'MJGraphPermissionEntityServer',
                postCommitToken,
                this.TransactionGroup,
            );
        }
        return deleted;
    }

    private resolveProvider(): IMetadataProvider | null {
        return IsGraphLinkMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
    }

    private async evaluateWriteAuthorizationAsync(): Promise<ValidationErrorInfo | null> {
        if (IsSetByTransactionVariable(this, ['GraphID', 'PermissionLevel'])) {
            return new ValidationErrorInfo(
                'GraphID',
                'GraphID and PermissionLevel on MJ: Graph Permissions cannot be bound via transaction variables.',
                this.GraphID,
                ValidationErrorType.Failure,
            );
        }
        const user = this.ContextCurrentUser;
        if (!user || !user.ID || user.IsActive === false) {
            return new ValidationErrorInfo(
                'GraphID',
                GRAPH_PERMISSION_WRITE_DENIED_MESSAGE,
                null,
                ValidationErrorType.Failure,
            );
        }
        const personalPermErr = await ValidatePersonalGraphPermissionWriteAsync(this, this.IsSaved ? 'update' : 'create');
        if (personalPermErr) {
            return personalPermErr;
        }
        if (IsGraphOwnerUser(user)) {
            return null;
        }
        // Creator-bootstrap scope: MJGraphEntityServer writing the initial Approve row for the
        // graph's creator inside the same transaction as the new graph (Finding 363 / A27).
        if (!this.IsSaved && IsGraphCreatorBootstrapScopeActive(this.GraphID, user)) {
            return null;
        }
        const provider = this.resolveProvider();
        if (!provider) {
            return new ValidationErrorInfo(
                'GraphID',
                GRAPH_PERMISSION_WRITE_DENIED_MESSAGE,
                this.GraphID,
                ValidationErrorType.Failure,
            );
        }
        const affectedGraphIds = CollectAffectedGraphIds(this);
        const globalDenial = ApproveEdgesDenialReason(user, provider.Authorizations);
        const denial = await CheckGraphApproveAuthorization(user, affectedGraphIds, provider, globalDenial);
        if (denial) {
            return new ValidationErrorInfo(
                'GraphID',
                `${GRAPH_PERMISSION_WRITE_DENIED_MESSAGE} Managing graph permissions ${denial}.`,
                this.GraphID,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }

    private async evaluateDeleteAuthorizationAsync(): Promise<ValidationErrorInfo | null> {
        const user = this.ContextCurrentUser;
        if (!user || !user.ID || user.IsActive === false) {
            return new ValidationErrorInfo(
                'GraphID',
                GRAPH_PERMISSION_WRITE_DENIED_MESSAGE,
                null,
                ValidationErrorType.Failure,
            );
        }
        const personalPermErr = await ValidatePersonalGraphPermissionWriteAsync(this, 'delete');
        if (personalPermErr) {
            return personalPermErr;
        }
        if (IsGraphOwnerUser(user)) {
            return null;
        }
        const provider = this.resolveProvider();
        if (!provider) {
            return new ValidationErrorInfo(
                'GraphID',
                GRAPH_PERMISSION_WRITE_DENIED_MESSAGE,
                this.GraphID,
                ValidationErrorType.Failure,
            );
        }
        const storedGraphId = ResolveStoredGraphId(this);
        if (IsGraphCreatorBootstrapScopeActive(storedGraphId, user)) {
            return null;
        }
        const globalDenial = ApproveEdgesDenialReason(user, provider.Authorizations);
        const denial = await CheckGraphApproveAuthorization(user, [storedGraphId], provider, globalDenial);
        if (denial) {
            return new ValidationErrorInfo(
                'GraphID',
                `${GRAPH_PERMISSION_WRITE_DENIED_MESSAGE} Managing graph permissions ${denial}.`,
                storedGraphId,
                ValidationErrorType.Failure,
            );
        }
        return null;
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
