import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    GetSystemUserLookup,
    IMetadataProvider,
    LogError,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJConversationEntity, ResourcePermissionEngine, UserMayDeleteConversation } from '@memberjunction/core-entities';
import { CheckAnonymousOwnershipKeyChange, IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';

/**
 * Server-side `MJ: Conversations` entity.
 *
 * Keeps `ExternalID` — the scope identity an anonymous visitor's realtime session is owned through — out
 * of an anonymous visitor's reach once the conversation exists. See {@link CheckAnonymousOwnershipKeyChange}.
 * Keeps who a conversation belongs to in its owner's hands: see {@link checkOwnerOnlyChange}. Uses the synchronous `Validate()` so the rules run on every save, like
 * `MJAIAgentSessionEntityServer`.
 *
 * Lets only those who may write a saved conversation change it: see {@link checkConversationWriteAccess} and
 * {@link checkIdFromTransactionVariable}. Leaves meeting-room conversations to the server: see
 * {@link checkMeetingRoomChange}.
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
        for (const violation of [
            CheckAnonymousOwnershipKeyChange(this, 'ExternalID'),
            checkIdFromTransactionVariable(this),
            checkOwnerOnlyChange(this),
            checkMeetingRoomChange(this),
        ]) {
            if (violation) {
                result.Errors.push(violation);
                result.Success = false;
            }
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const refusal = await checkConversationWriteAccess(this);
        if (refusal) {
            this.recordRefusal('update', refusal);
            return false;
        }
        return super.Save(options);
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
            this.recordRefusal('delete', refusal);
            return false;
        }
        return super.Delete(options);
    }

    private recordRefusal(type: 'update' | 'delete', message: string): void {
        const result = new BaseEntityResult();
        result.StartedAt = new Date();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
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
 * Refuses a change to an existing conversation's owner (`UserID`) by anyone but its owner. An Edit grant lets someone
 * work in a conversation, not hand it to someone else. The server itself (no context user, or the system user) is
 * exempt, as is a conversation with no owner on record. A transaction variable that sets `UserID`, or `ID`, counts as
 * a change: it is applied at submit, after this check has run.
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
    if (!entity.GetFieldByName('UserID')?.Dirty && !IsSetByTransactionVariable(entity, ['UserID', 'ID'])) {
        return null;
    }
    return new ValidationErrorInfo(
        'UserID',
        "Only the conversation's owner can change its owner.",
        null,
        ValidationErrorType.Failure,
    );
}

/**
 * Refuses a change that takes a saved conversation's `ID` from a transaction variable, from anyone but the server
 * itself (no context user, or the system user).
 */
function checkIdFromTransactionVariable(entity: MJConversationEntity): ValidationErrorInfo | null {
    const user = entity.ContextCurrentUser;
    if (!entity.IsSaved || !user || isSystemUser(entity, user)) {
        return null;
    }
    if (!IsSetByTransactionVariable(entity, ['ID'])) {
        return null;
    }
    return new ValidationErrorInfo('ID', 'This change to the conversation is not allowed.', null, ValidationErrorType.Failure);
}

const MEETING_ROOM_TYPE = 'meeting room';
const MEETING_ROOM_SERVER_FIELDS = ['Type', 'ExternalID', 'EgressID', 'RecordingFileID'];

function isMeetingRoomType(value: unknown): boolean {
    return typeof value === 'string' && value.trim().toLowerCase() === MEETING_ROOM_TYPE;
}

/**
 * Leaves meeting-room conversations (`Type` 'Meeting Room') to the server: only the server itself (no context
 * user, or the system user) creates one, makes a conversation one, or changes its `Type`, room (`ExternalID`) or
 * recording (`EgressID`, `RecordingFileID`). Their owner can still rename or archive them.
 */
function checkMeetingRoomChange(entity: MJConversationEntity): ValidationErrorInfo | null {
    const user = entity.ContextCurrentUser;
    if (!user || isSystemUser(entity, user)) {
        return null;
    }
    const type = entity.GetFieldByName('Type');
    const isMeetingRoom =
        isMeetingRoomType(type?.Value) ||
        (entity.IsSaved && isMeetingRoomType(type?.OldValue)) ||
        IsSetByTransactionVariable(entity, ['Type']);
    const changed =
        !entity.IsSaved ||
        MEETING_ROOM_SERVER_FIELDS.some((name) => entity.GetFieldByName(name)?.Dirty) ||
        IsSetByTransactionVariable(entity, MEETING_ROOM_SERVER_FIELDS);
    if (!isMeetingRoom || !changed) {
        return null;
    }
    return new ValidationErrorInfo('Type', 'Meeting room conversations are managed by the server.', null, ValidationErrorType.Failure);
}

/** `MJ: Resource Types.ID` for conversations. */
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';

/**
 * Refuses a change to a saved conversation by anyone but its owner (by the stored `UserID`) or a user with an Edit
 * or Owner grant on it, directly or through a role. Applies to named users other than the system user (not anonymous
 * visitors). A change that takes its `ID` from a transaction variable is refused. A check that cannot finish refuses.
 */
async function checkConversationWriteAccess(entity: MJConversationEntity): Promise<string | null> {
    const provider = entity.ProviderToUse as unknown as IMetadataProvider | undefined;
    const user = entity.ContextCurrentUser;
    if (!entity.IsSaved || provider?.ProviderType !== 'Database' || !user) {
        return null;
    }
    if (isSystemUser(entity, user) || user.IsMagicLinkAnonymous) {
        return null;
    }
    if (IsSetByTransactionVariable(entity, ['ID'])) {
        return 'This change to the conversation is not allowed.';
    }
    const owner = entity.GetFieldByName('UserID')?.OldValue as string | null | undefined;
    if (owner && UUIDsEqual(owner, user.ID)) {
        return null;
    }
    try {
        const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(provider, ResourcePermissionEngine) as ResourcePermissionEngine;
        await engine.Config(false, user);
        const level = engine.GetUserResourcePermissionLevel(CONVERSATIONS_RESOURCE_TYPE_ID, entity.ID, user);
        return level === 'Edit' || level === 'Owner' ? null : 'You do not have permission to change this conversation.';
    } catch (error) {
        LogError(`MJConversationEntityServer: write permission check failed for conversation ${entity.ID}: ${error instanceof Error ? error.message : String(error)}`);
        return 'Could not confirm you may change this conversation.';
    }
}
