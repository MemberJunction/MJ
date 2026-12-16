import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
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
 * The fields the permission check decides on: which row is written (`ID`), its conversation, and the owner's rating.
 * A transaction variable sets its field at submit, after the check has run, so none of these may take its value from one.
 */
const VARIABLE_GATED_FIELDS = ['ID', 'ConversationID', ...OWNER_ONLY_RATING_FIELDS];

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
        if (!(await this.currentUserMayWrite('save'))) {
            return false;
        }
        return super.Save(options);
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
        if (operation === 'save' && this.fieldSetByTransactionVariable(VARIABLE_GATED_FIELDS)) {
            // A transaction variable sets its field after this check has passed, at submit, so the message would be
            // checked as one row or conversation and saved as another.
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
                return true;
            }

            const isOwner =
                !!conversation.UserID && UUIDsEqual(conversation.UserID, user.ID);
            if (isOwner) {
                return true;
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
                return true;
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
