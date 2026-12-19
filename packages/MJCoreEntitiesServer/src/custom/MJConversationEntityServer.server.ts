import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    GetSystemUserLookup,
    IMetadataProvider,
    LogError,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJConversationEntity, UserMayDeleteConversation } from '@memberjunction/core-entities';
import { CheckAnonymousOwnershipKeyChange, IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';

/**
 * Server-side `MJ: Conversations` entity.
 *
 * Keeps `ExternalID` — the scope identity an anonymous visitor's realtime session is owned through — out
 * of an anonymous visitor's reach once the conversation exists. See {@link CheckAnonymousOwnershipKeyChange}.
 * Keeps who a conversation belongs to and which folder it is in in its owner's hands: see
 * {@link checkOwnerOnlyChange}. Uses the synchronous `Validate()` so the rules run on every save, like
 * `MJAIAgentSessionEntityServer`.
 *
 * Also decides who may delete a conversation for everyone: the owner, an Owner-level grantee, or a user
 * in the Developer or Integration role ({@link UserMayDeleteConversation}). Refusals return `false` and
 * record a `BaseEntityResult`, as `MJListEntityServer.Delete` does.
 */
@RegisterClass(BaseEntity, 'MJ: Conversations')
export class MJConversationEntityServer extends MJConversationEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        for (const violation of [CheckAnonymousOwnershipKeyChange(this, 'ExternalID'), checkOwnerOnlyChange(this)]) {
            if (violation) {
                result.Errors.push(violation);
                result.Success = false;
            }
        }
        return result;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        let refusal: string | null;
        try {
            const decision = await UserMayDeleteConversation(
                this.ProviderToUse as unknown as IMetadataProvider,
                this.ContextCurrentUser,
                { ID: this.ID, UserID: this.UserID }
            );
            refusal = decision.Allowed ? null : decision.Reason ?? 'You do not have permission to delete this conversation.';
        } catch (error) {
            LogError(`MJConversationEntityServer: delete permission check failed for conversation ${this.ID}: ${error instanceof Error ? error.message : String(error)}`);
            refusal = 'Unable to verify permission to delete this conversation.';
        }
        if (refusal) {
            const result = new BaseEntityResult();
            result.StartedAt = new Date();
            result.Success = false;
            result.Type = 'delete';
            result.Message = refusal;
            result.EndedAt = new Date();
            this.RegisterResultHistoryEntry(result);
            return false;
        }
        return super.Delete(options);
    }
}

/**
 * Whether `user` is the MJ system user, from the lookup the server registers. The registered lookup answers
 * synchronously; one that answers with a promise cannot be used from `Validate()`, so it is logged and counts as no.
 */
function isSystemUser(entity: MJConversationEntity, user: UserInfo): boolean {
    const lookup = GetSystemUserLookup();
    const systemUser = lookup ? lookup(entity.ProviderToUse as unknown as IMetadataProvider) : null;
    if (systemUser instanceof Promise) {
        systemUser.catch((error: unknown) =>
            LogError(`MJConversationEntityServer: system user lookup failed: ${error instanceof Error ? error.message : String(error)}`)
        );
        LogError('MJConversationEntityServer: the system user lookup is asynchronous; treating the caller as a regular user.');
        return false;
    }
    return !!systemUser && UUIDsEqual(systemUser.ID, user.ID);
}

/**
 * Refuses a change to an existing conversation's folder (`ProjectID`) or owner (`UserID`) by anyone but its owner.
 * An Edit grant lets someone work in a conversation, not move it or hand it to someone else. The server itself (no
 * context user, or the system user) is exempt, as is a conversation with no owner on record. A transaction variable
 * that sets one of these fields, or `ID`, counts as a change: it is applied at submit, after this check has run.
 */
function checkOwnerOnlyChange(entity: MJConversationEntity): ValidationErrorInfo | null {
    const user = entity.ContextCurrentUser;
    if (!entity.IsSaved || !user || isSystemUser(entity, user)) {
        return null;
    }
    const owner = entity.GetFieldByName('UserID')?.OldValue as string | null | undefined;
    if (!owner || UUIDsEqual(owner, user.ID)) {
        return null;
    }
    const changed = ['ProjectID', 'UserID'].find((name) => entity.GetFieldByName(name)?.Dirty)
        ?? (IsSetByTransactionVariable(entity, ['ProjectID', 'UserID', 'ID']) ? 'ProjectID' : undefined);
    if (!changed) {
        return null;
    }
    return new ValidationErrorInfo(
        changed,
        "Only the conversation's owner can move it to another folder or change its owner.",
        null,
        ValidationErrorType.Failure,
    );
}
