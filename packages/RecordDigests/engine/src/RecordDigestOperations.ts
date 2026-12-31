/**
 * @fileoverview Server-side implementations of all 10 `RecordDigest.*` Remote Operations.
 * @module @memberjunction/record-digests-engine
 */

import {
    BaseRemotableOperation,
    IMetadataProvider,
    PermissionDeniedError,
    RemoteOperationError,
    RemoteOpServerContext,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    RecordDigestAdvanceEpochOperation,
    RecordDigestCancelOperation,
    RecordDigestCompareOperation,
    RecordDigestGetCitationOperation,
    RecordDigestGetHistoryOperation,
    RecordDigestGetOperation,
    RecordDigestGetOrBuildOperation,
    RecordDigestGetStatusOperation,
    RecordDigestRefreshOperation,
    RecordDigestResolveDisambiguationOperation,
    type RecordDigestAdvanceEpochInput,
    type RecordDigestAdvanceEpochOutput,
    type RecordDigestBuildOutput,
    type RecordDigestCancelInput,
    type RecordDigestCancelOutput,
    type RecordDigestCompareInput,
    type RecordDigestCompareOutput,
    type RecordDigestGetCitationInput,
    type RecordDigestGetCitationOutput,
    type RecordDigestGetHistoryInput,
    type RecordDigestGetHistoryOutput,
    type RecordDigestGetInput,
    type RecordDigestGetOrBuildInput,
    type RecordDigestGetOutput,
    type RecordDigestGetStatusInput,
    type RecordDigestGetStatusOutput,
    type RecordDigestRefreshInput,
    type RecordDigestResolveDisambiguationInput,
    type RecordDigestResolveDisambiguationOutput,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import type { RecordDigestEpochScopeKind } from '@memberjunction/record-digests-base';
import { RecordDigestEngine } from './RecordDigestEngine.js';
import { RecordDigestSecurityService } from './RecordDigestSecurityService.js';

function rethrowPermissionDeniedAsForbidden(error: unknown, fallbackMessage?: string): never {
    if (error instanceof PermissionDeniedError) {
        const message =
            fallbackMessage ??
            (error.Action === 'Create'
                ? 'You do not have permission to generate or refresh this digest.'
                : 'You do not have permission to access this digest.');
        throw new RemoteOperationError('FORBIDDEN', message);
    }
    throw error;
}

@RegisterClass(BaseRemotableOperation, 'RecordDigest.GetOrBuild')
export class RecordDigestGetOrBuildServerOperation extends RecordDigestGetOrBuildOperation {
    protected override async Authorize(
        _input: RecordDigestGetOrBuildInput,
        user: UserInfo,
    ): Promise<boolean> {
        return Boolean(user && user.ID && user.IsActive !== false);
    }

    protected async InternalExecute(
        input: RecordDigestGetOrBuildInput,
        provider: IMetadataProvider,
        user: UserInfo,
        context: RemoteOpServerContext,
    ): Promise<RecordDigestBuildOutput> {
        context.emitProgress({
            OperationKey: this.OperationKey,
            Processed: 0,
            Total: 1,
            Status: 'Running',
            Message: `Building Record Digest (${input.DigestTypeKey}) for ${input.EntityName}`,
        });
        let output: RecordDigestBuildOutput;
        try {
            output = await RecordDigestEngine.Instance.GetOrBuild(input, user, provider);
        } catch (error) {
            rethrowPermissionDeniedAsForbidden(error);
        }
        context.emitProgress({
            OperationKey: this.OperationKey,
            Processed: 1,
            Total: 1,
            Status: 'Completed',
            Message: `Record Digest ${output.Status} (v${output.VersionNumber})`,
        });
        return output;
    }
}

@RegisterClass(BaseRemotableOperation, 'RecordDigest.Refresh')
export class RecordDigestRefreshServerOperation extends RecordDigestRefreshOperation {
    protected override async Authorize(
        _input: RecordDigestRefreshInput,
        user: UserInfo,
    ): Promise<boolean> {
        return Boolean(user && user.ID && user.IsActive !== false);
    }

    protected async InternalExecute(
        input: RecordDigestRefreshInput,
        provider: IMetadataProvider,
        user: UserInfo,
        context: RemoteOpServerContext,
    ): Promise<RecordDigestBuildOutput> {
        context.emitProgress({
            OperationKey: this.OperationKey,
            Processed: 0,
            Total: 1,
            Status: 'Running',
            Message: `Refreshing Record Digest (${input.DigestTypeKey})`,
        });
        try {
            return await RecordDigestEngine.Instance.GetOrBuild(
                { ...input, ForceRefresh: true },
                user,
                provider,
            );
        } catch (error) {
            rethrowPermissionDeniedAsForbidden(error);
        }
    }
}

@RegisterClass(BaseRemotableOperation, 'RecordDigest.Get')
export class RecordDigestGetServerOperation extends RecordDigestGetOperation {
    protected async InternalExecute(
        input: RecordDigestGetInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RecordDigestGetOutput> {
        return RecordDigestEngine.Instance.Get(input, user, provider);
    }
}

@RegisterClass(BaseRemotableOperation, 'RecordDigest.GetStatus')
export class RecordDigestGetStatusServerOperation extends RecordDigestGetStatusOperation {
    protected async InternalExecute(
        input: RecordDigestGetStatusInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RecordDigestGetStatusOutput> {
        try {
            return await RecordDigestEngine.Instance.GetStatus(input, user, provider);
        } catch (error) {
            rethrowPermissionDeniedAsForbidden(error);
        }
    }
}

@RegisterClass(BaseRemotableOperation, 'RecordDigest.Cancel')
export class RecordDigestCancelServerOperation extends RecordDigestCancelOperation {
    protected async InternalExecute(
        input: RecordDigestCancelInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RecordDigestCancelOutput> {
        return RecordDigestEngine.Instance.Cancel(input, user, provider);
    }
}

@RegisterClass(BaseRemotableOperation, 'RecordDigest.GetHistory')
export class RecordDigestGetHistoryServerOperation extends RecordDigestGetHistoryOperation {
    protected async InternalExecute(
        input: RecordDigestGetHistoryInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RecordDigestGetHistoryOutput> {
        return RecordDigestEngine.Instance.GetHistory(input, user, provider);
    }
}

@RegisterClass(BaseRemotableOperation, 'RecordDigest.Compare')
export class RecordDigestCompareServerOperation extends RecordDigestCompareOperation {
    protected async InternalExecute(
        input: RecordDigestCompareInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RecordDigestCompareOutput> {
        return RecordDigestEngine.Instance.Compare(input, user, provider);
    }
}

@RegisterClass(BaseRemotableOperation, 'RecordDigest.GetCitation')
export class RecordDigestGetCitationServerOperation extends RecordDigestGetCitationOperation {
    protected async InternalExecute(
        input: RecordDigestGetCitationInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RecordDigestGetCitationOutput> {
        return RecordDigestEngine.Instance.GetCitation(input, user, provider);
    }
}

@RegisterClass(BaseRemotableOperation, 'RecordDigest.ResolveDisambiguation')
export class RecordDigestResolveDisambiguationServerOperation extends RecordDigestResolveDisambiguationOperation {
    protected async InternalExecute(
        input: RecordDigestResolveDisambiguationInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RecordDigestResolveDisambiguationOutput> {
        try {
            return await RecordDigestEngine.Instance.ResolveDisambiguation(input, user, provider);
        } catch (error) {
            rethrowPermissionDeniedAsForbidden(error, 'You do not have permission to resolve disambiguations on this digest.');
        }
    }
}

@RegisterClass(BaseRemotableOperation, 'RecordDigest.AdvanceEpoch')
export class RecordDigestAdvanceEpochServerOperation extends RecordDigestAdvanceEpochOperation {
    protected override async Authorize(
        _input: RecordDigestAdvanceEpochInput,
        user: UserInfo,
    ): Promise<boolean> {
        if (!user || !user.ID || user.IsActive === false) {
            return false;
        }
        return user.IsOwner || (user.UserRoles ?? []).some((r) => r.Role === 'System' || r.Role === 'Developer');
    }

    protected async InternalExecute(
        input: RecordDigestAdvanceEpochInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RecordDigestAdvanceEpochOutput> {
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!systemUser) {
            throw new Error('System user unavailable');
        }
        const epoch = await RecordDigestSecurityService.AdvanceEpoch(
            input.ScopeKind as RecordDigestEpochScopeKind,
            input.ScopeKey,
            input.Reason,
            user,
            provider,
            systemUser,
        );
        return {
            EpochID: epoch.ID,
            ScopeKind: epoch.ScopeKind,
            ScopeKey: epoch.ScopeKey,
            Generation: Number(epoch.Generation),
        };
    }
}

/** Tree-shaking anchor retaining all RecordDigest Remote Operation registrations. */
export function LoadRecordDigestOperations(): void {
    // Intentionally empty — ensures @RegisterClass decorators execute at bootstrap.
}
