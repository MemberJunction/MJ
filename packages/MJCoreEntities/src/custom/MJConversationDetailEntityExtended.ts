import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    UserInfo,
    WellKnownUserSource
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    MJConversationDetailEntity,
    MJConversationEntity,
    MJResourcePermissionEntity
} from '../generated/entity_subclasses';
import { ResourcePermissionEngine } from './ResourcePermissions/ResourcePermissionEngine';

/** `MJ: Resource Types.ID` for Conversations — seeded in the resource type catalog. */
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';

/**
 * Fields that represent the conversation owner's evaluation of an AI message.
 * Storage is a single value per message (no per-user rating column), so only
 * the owner may set or change them — even users with `Edit`-level grants on
 * the parent conversation cannot retroactively rewrite the owner's rating.
 */
const OWNER_ONLY_RATING_FIELDS = ['UserRating', 'UserFeedback'];

/**
 * The fields of a person's (`Role='User'`) message that say who wrote it and what it says: its author, its role, its
 * text, its attachment, its media type and where it sits in a thread. Only its author may change them, except
 * `Role`, which no one may change. Other fields (pinning, hiding, bookkeeping the server writes) keep the
 * conversation-level rules.
 */
const AUTHORED_FIELDS = ['UserID', 'Role', 'Message', 'ArtifactID', 'ArtifactVersionID', 'MediaType', 'ParentID'];

/**
 * The fields the access rule, which holds for everyone, decides on: which row is written (`ID`), its conversation, and
 * the owner's rating. A transaction variable sets its field at submit, after the check has run, so none of these may
 * take its value from one.
 */
const ACCESS_GATED_FIELDS = ['ID', 'ConversationID', ...OWNER_ONLY_RATING_FIELDS];

/** {@link ACCESS_GATED_FIELDS} plus the fields the authorship rules decide on, which the system user skips. */
const GATED_FIELDS = [...ACCESS_GATED_FIELDS, ...AUTHORED_FIELDS];

/**
 * Whether a `Role` value is a person's message. Compared the way validation and the database's CHECK constraint
 * compare it (trimmed, any case), so `'user'` or `'User '`, which both store, are held to the same rules.
 */
function isPersonRole(role: string | null | undefined): boolean {
    return role != null && role.trim().toLowerCase() === 'user';
}

/**
 * Server-side defense-in-depth for conversation sharing. The Angular chat UI
 * disables the message input when the current user only holds `View` access,
 * but that's a cosmetic gate — a determined caller could still hit the API
 * directly. This override blocks Create/Update/Delete of conversation
 * messages unless the context user is either:
 *
 *  1. The conversation's owner (`MJ: Conversations.UserID`), or
 *  2. A grantee on `MJ: Resource Permissions` with `PermissionLevel` of
 *     `Edit` or `Owner` (directly or via role) and `Status='Approved'`.
 *
 * Additionally, the **rating fields** (`UserRating` and `UserFeedback`) are
 * owner-only — even users with `Edit`-level grants on the conversation are
 * blocked from changing them, because the storage is a single value per
 * message (it represents the owner's evaluation, not per-grantee opinions).
 *
 * **Who a message is from.** For a `Role='User'` message, the owner and grantees alike:
 *  - post only as themselves: a new message naming another person's `UserID` is refused, and a grantee's message
 *    with no `UserID` gets the grantee's (an empty one reads as the conversation's owner). The owner's stays empty,
 *    since it already means them;
 *  - change who wrote it and what it says ({@link AUTHORED_FIELDS}) only when they wrote it, and never its role;
 *  - delete it only when they wrote it, or own the conversation.
 *
 * The system user is exempt from these authorship rules, since server code writes on people's behalf, but it still
 * needs to own the conversation or hold a grant on it, as before. Agent replies (`Role='AI'`/`'Error'`) keep the
 * conversation-level rules.
 * MJ's permissions engine has no native primitive for per-field row-conditional
 * write rules, so this gate lives here rather than in `MJ: Entity Permissions`.
 *
 * Runs on the server only (`ProviderType === 'Database'`) — client-side
 * executions pass straight through to `super` so offline/optimistic paths
 * still work. `ResourcePermissionEngine`'s cache is used to avoid per-save
 * round trips for permission lookups.
 */
@RegisterClass(BaseEntity, 'MJ: Conversation Details')
export class MJConversationDetailEntityExtended extends MJConversationDetailEntity {
    override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const callerUserID = this.UserID; // the check may fill in a grantee's; a save that fails keeps the caller's
        if (!(await this.currentUserMayWrite('save'))) {
            return false;
        }
        const saved = await super.Save(options);
        if (!saved) {
            this.UserID = callerUserID;
        }
        return saved;
    }

    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!(await this.currentUserMayWrite('delete'))) {
            return false;
        }
        return super.Delete(options);
    }

    /**
     * Whether the context user may write this message: the conversation's owner, or a grantee with `Edit` or `Owner`
     * access. The same check `Save` runs, without saving; a refusal is recorded on `LatestResult`.
     */
    public async CurrentUserMayWrite(): Promise<boolean> {
        return this.currentUserMayWrite('save');
    }

    private async currentUserMayWrite(operation: 'save' | 'delete'): Promise<boolean> {
        const resultType: 'create' | 'update' | 'delete' =
            operation === 'delete' ? 'delete' : this.IsSaved ? 'update' : 'create';
        const provider = this.ProviderToUse as unknown as IMetadataProvider;
        if (provider?.ProviderType !== 'Database') {
            // Client-side path — trust the enforcement that already ran upstream.
            return true;
        }

        const user = this.ContextCurrentUser;
        if (!user) {
            // No user context on a server save = system operation; allow.
            return true;
        }
        const isSystemUser = this.isSystemUser(user);
        if (operation === 'save' && this.fieldSetByTransactionVariable(isSystemUser ? ACCESS_GATED_FIELDS : GATED_FIELDS)) {
            // A transaction variable sets its field after this check has passed, at submit, so the message would be
            // checked as one row, author or conversation and saved as another.
            this.RecordDenied('A conversation message cannot take its values from a transaction variable.', resultType);
            return false;
        }
        if (operation === 'save' && this.IsSaved && this.GetFieldByName('ConversationID')?.Dirty) {
            // The check below reads only the new conversation; moving a message would take it out of the old one.
            this.RecordDenied('A message cannot be moved to another conversation.', resultType);
            return false;
        }

        try {
            const conversation = await provider.GetEntityObject<MJConversationEntity>(
                'MJ: Conversations',
                user
            );
            const loaded = await conversation.Load(this.ConversationID);
            if (!loaded) {
                // The caller cannot read the conversation. Refuse when it exists; when it is
                // missing, let the FK/base save handle it.
                if (await this.conversationExists(provider)) {
                    this.RecordDenied('You do not have access to this conversation.', resultType);
                    return false;
                }
                return this.authorshipAllows(operation, user, false, isSystemUser, resultType);
            }

            const isOwner =
                !!conversation.UserID && UUIDsEqual(conversation.UserID, user.ID);
            if (isOwner) {
                return this.authorshipAllows(operation, user, true, isSystemUser, resultType);
            }

            // Non-owners are *never* allowed to touch the rating fields, even
            // when they hold Edit/Owner grants on the conversation. UserRating
            // and UserFeedback represent the owner's evaluation of an AI
            // message and there is no per-user storage to overwrite.
            if (this.dirtyRatingFieldNames().length > 0) {
                this.RecordDenied(
                    'Only the conversation owner can set or change the rating and feedback on this message.',
                    resultType
                );
                return false;
            }

            const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
                provider as IMetadataProvider,
                ResourcePermissionEngine
            ) as ResourcePermissionEngine;
            await engine.Config(false, user);

            const grant = engine
                .GetUserAvailableResources(user, CONVERSATIONS_RESOURCE_TYPE_ID)
                .find((p: MJResourcePermissionEntity) => UUIDsEqual(p.ResourceRecordID, this.ConversationID));

            if (!grant) {
                this.RecordDenied('You do not have access to this conversation.', resultType);
                return false;
            }
            if (grant.PermissionLevel === 'Edit' || grant.PermissionLevel === 'Owner') {
                return this.authorshipAllows(operation, user, false, isSystemUser, resultType);
            }

            // Only View — block writes.
            this.RecordDenied('You have view-only access to this conversation.', resultType);
            return false;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(
                `MJConversationDetailEntityExtended.currentUserMayWrite failed ` +
                    `(${operation} on conversation ${this.ConversationID}, user ${user.ID}): ${message}`
            );
            // Fail closed — safer to deny than silently allow a compromised write.
            this.RecordDenied('Unable to verify conversation permissions.', resultType);
            return false;
        }
    }

    /**
     * Applies the rules for people's messages (see the class doc) once the user may write to the conversation, and
     * records the refusal when they break one. The system user skips them.
     */
    private authorshipAllows(
        operation: 'save' | 'delete',
        user: UserInfo,
        isOwner: boolean,
        isSystemUser: boolean,
        resultType: 'create' | 'update' | 'delete'
    ): boolean {
        if (isSystemUser) {
            return true;
        }
        const refusal =
            operation === 'delete'
                ? this.deleteRefusal(user, isOwner)
                : this.IsSaved
                  ? this.changeRefusal(user, isOwner)
                  : this.postRefusal(user, isOwner);
        if (refusal) {
            this.RecordDenied(refusal, resultType);
            return false;
        }
        return true;
    }

    /** A new person's message names its author as the poster, or names no one (filled in for a grantee). */
    private postRefusal(user: UserInfo, isOwner: boolean): string | null {
        if (!isPersonRole(this.Role)) {
            return null;
        }
        if (!this.UserID) {
            // An empty UserID reads as the conversation's owner. A grantee's message gets the grantee's ID; the
            // owner's stays empty.
            if (!isOwner) {
                this.UserID = user.ID;
            }
            return null;
        }
        return UUIDsEqual(this.UserID, user.ID) ? null : 'You can post a message only as yourself.';
    }

    /**
     * An existing person's message: only its author changes who wrote it and what it says, and no one its role (to or
     * from `User`). A message with no `UserID` is the owner's.
     */
    private changeRefusal(user: UserInfo, isOwner: boolean): string | null {
        const wasPerson = isPersonRole(this.originalFieldText('Role'));
        if (this.isFieldDirty('Role') && (wasPerson || isPersonRole(this.Role))) {
            return "A message's role cannot be changed.";
        }
        if (!wasPerson) {
            return null;
        }
        const changed = AUTHORED_FIELDS.filter((name) => this.isFieldDirty(name));
        if (changed.length === 0) {
            return null;
        }
        const author = this.originalFieldText('UserID') ?? (isOwner ? user.ID : null);
        if (!author || !UUIDsEqual(author, user.ID)) {
            return 'Only the person who wrote this message can change it.';
        }
        if (changed.includes('UserID') && !(this.UserID && UUIDsEqual(this.UserID, user.ID))) {
            return 'You can post a message only as yourself.';
        }
        return null;
    }

    /** A person's message is deleted by its author or by the conversation's owner (whose it is with no `UserID`). */
    private deleteRefusal(user: UserInfo, isOwner: boolean): string | null {
        if (!isPersonRole(this.Role) || isOwner) {
            return null;
        }
        return this.UserID && UUIDsEqual(this.UserID, user.ID)
            ? null
            : "Only the message's author or the conversation's owner can delete it.";
    }

    /** Whether `user` is the MJ system user. */
    private isSystemUser(user: UserInfo): boolean {
        return WellKnownUserSource.Instance.IsSystemUser(user);
    }

    private isFieldDirty(name: string): boolean {
        return !!this.GetFieldByName(name)?.Dirty;
    }

    /** A field's value as loaded, before this save's changes; `null` when it was empty or is not text. */
    private originalFieldText(name: string): string | null {
        const original: unknown = this.GetFieldByName(name)?.OldValue;
        return typeof original === 'string' && original.length > 0 ? original : null;
    }

    /** Whether the conversation exists, read as the system user; false when there is no system user to ask. */
    private async conversationExists(provider: IMetadataProvider): Promise<boolean> {
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!systemUser) {
            LogError(
                `MJConversationDetailEntityExtended: no system user to check whether conversation ${this.ConversationID} ` +
                    'exists; treating it as missing.'
            );
            return false;
        }
        const conversation = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', systemUser);
        return conversation.Load(this.ConversationID);
    }

    /**
     * Whether a transaction variable of this message's group sets one of `fields` on it. The field is resolved the way
     * `Set` resolves it at submit (trimmed, any case).
     */
    private fieldSetByTransactionVariable(fields: string[]): boolean {
        return !!this.TransactionGroup?.Variables.some((v) => {
            const name = v.EntityObject === this && v.Type === 'Use' ? this.GetFieldByName(v.FieldName)?.Name : null;
            return !!name && fields.includes(name);
        });
    }

    /**
     * Names of the rating/feedback fields that are dirty on this save.
     * Used by `currentUserMayWrite` to detect attempts by non-owners to
     * modify the owner-only fields and surface a specific denial message.
     */
    private dirtyRatingFieldNames(): string[] {
        const matches: string[] = [];
        for (const name of OWNER_ONLY_RATING_FIELDS) {
            const field = this.Fields.find((f) => f.Name === name);
            if (field?.Dirty) matches.push(name);
        }
        return matches;
    }

    /**
     * Records WHY the write was refused as a NEW `ResultHistory` entry, so callers that read
     * `LatestResult.CompleteMessage` see the reason (issue #4791).
     *
     * It must be a new entry, not an edit of `LatestResult`: on a brand-new record there IS no
     * `LatestResult` yet (nothing has been saved), so editing it silently dropped the denial and
     * every caller logged "unknown error". Appending also leaves an earlier successful save's
     * entry untouched. Mirrors `ReadOnlyExternalBaseEntity.rejectMutation`.
     */
    private RecordDenied(message: string, type: 'create' | 'update' | 'delete'): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
    }
}

/** Tree-shaking guard — referenced from the MJCoreEntities barrel so the decorator fires. */
export function LoadMJConversationDetailEntityExtended(): void {
    // intentionally empty
}
