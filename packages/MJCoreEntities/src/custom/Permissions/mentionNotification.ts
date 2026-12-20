import { EntityInfo, IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { MJConversationEntity, MJUserEntity } from '../../generated/entity_subclasses';
import {
    IsConversationHiddenByFieldSecurity,
    ParseConversationAnchorMetadata,
    UserCanReadLinkedRecord
} from '../AnchoredConversationSecurity';
import { CONVERSATIONS_RESOURCE_TYPE_ID } from '../ConversationWriteAccess';
import { CreateShareNotification, type ShareNotificationInput } from './shareNotification';

const GLOBAL_KEY_SERVER_MENTION_READ_CHECKER = '__MJ_SERVER_CONVERSATION_MENTION_READ_CHECKER__';
const GLOBAL_KEY_MENTION_NOTIFICATION_HANDLER = '___MJ_MENTION_NOTIFICATION_HANDLER___';

/**
 * Input to {@link CreateMentionNotification} — delivers a `@mention` notification
 * via the registered `Comment Mention` handler when present, falling back to
 * {@link CreateShareNotification} otherwise.
 */
export interface MentionNotificationInput extends ShareNotificationInput {
    /** Display name of the user who wrote the `@mention`. */
    AuthorName?: string;
    /** Optional human-readable label for the anchor target (e.g., field or section name). */
    AnchorLabel?: string | null;
    /** Plain-text preview of the comment or message containing the mention. */
    CommentPreview?: string | null;
    /** Whether the mention belongs to an anchored comment thread (`AnchorType && LinkedEntityID && LinkedRecordID`). */
    IsAnchored?: boolean;
}

/**
 * Registerable handler that delivers `@mention` notifications through the dedicated
 * `Comment Mention` notification type (typically backed by `NotificationEngine.SendNotification`).
 */
export type MentionNotificationHandler = (input: MentionNotificationInput) => Promise<boolean>;

let fallbackMentionHandler: MentionNotificationHandler | null = null;

/**
 * Registers a custom `@mention` notification handler. Typically called once at server startup
 * by `@memberjunction/notifications`. Passing `null` restores fallback to {@link CreateShareNotification}.
 */
export function RegisterMentionNotificationHandler(handler: MentionNotificationHandler | null): void {
    fallbackMentionHandler = handler;
    const store = GetGlobalObjectStore();
    if (store) {
        store[GLOBAL_KEY_MENTION_NOTIFICATION_HANDLER] = handler;
    }
}

function getRegisteredMentionNotificationHandler(): MentionNotificationHandler | null {
    const store = GetGlobalObjectStore();
    if (store && GLOBAL_KEY_MENTION_NOTIFICATION_HANDLER in store) {
        return (store[GLOBAL_KEY_MENTION_NOTIFICATION_HANDLER] as MentionNotificationHandler | null) ?? null;
    }
    return fallbackMentionHandler;
}

/**
 * Delivers a `@mention` notification through the registered `Comment Mention` handler
 * ({@link RegisterMentionNotificationHandler}). Falls back cleanly to {@link CreateShareNotification}
 * when no mention handler is registered or if the handler throws.
 */
export async function CreateMentionNotification(input: MentionNotificationInput): Promise<boolean> {
    if (UUIDsEqual(input.GrantorUserID, input.GranteeUserID)) {
        return true;
    }
    if (!input.GranteeUserID || !input.ResourceRecordID) {
        return true;
    }

    const handler = getRegisteredMentionNotificationHandler();
    if (handler) {
        try {
            return await handler(input);
        } catch (err) {
            LogError(
                `Mention notification handler threw; falling back to CreateShareNotification: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
        }
    }

    return CreateShareNotification(input);
}

/**
 * Server-side callback that evaluates whether `recipientUser` may read `conversation`
 * using the canonical conversation read authorization policy (owner, active share window,
 * folder inheritance, agent-channel membership, anchored record/FLS, etc.).
 */
export type ServerConversationMentionReadChecker = (
    provider: IMetadataProvider,
    recipientUser: UserInfo,
    conversation: MJConversationEntity
) => Promise<boolean>;

/**
 * Registers the server-side conversation read checker used when gating `@mention` notifications.
 * Called by `@memberjunction/core-entities-server` at module load.
 */
export function RegisterServerConversationMentionReadChecker(
    checker: ServerConversationMentionReadChecker | null
): void {
    const store = GetGlobalObjectStore();
    if (store) {
        store[GLOBAL_KEY_SERVER_MENTION_READ_CHECKER] = checker;
    }
}

function getServerConversationMentionReadChecker(): ServerConversationMentionReadChecker | null {
    const store = GetGlobalObjectStore();
    const fn = store?.[GLOBAL_KEY_SERVER_MENTION_READ_CHECKER];
    return typeof fn === 'function' ? (fn as ServerConversationMentionReadChecker) : null;
}

/**
 * A parsed `@mention` referencing a user inside `MJ: Conversation Details.Message`.
 */
export interface MentionedUserReference {
    /** User ID (`MJ: Users.ID`). */
    ID: string;
    /** Display name embedded in the mention token. */
    Name: string;
}

/**
 * Input to {@link DispatchConversationMentionNotifications}.
 */
export interface ConversationMentionNotificationInput {
    /** Metadata provider (must be a server-side Database provider to persist notifications). */
    Provider: IMetadataProvider;
    /** Context user authorizing the save. */
    ContextUser: UserInfo;
    /** ID of the `MJ: Conversations` record containing the message. */
    ConversationID: string;
    /** ID of the `MJ: Conversation Details` record that was created or updated. */
    ConversationDetailID: string;
    /** User ID of the person who authored the message. */
    AuthorUserID: string;
    /** Current `Message` text on the saved `MJ: Conversation Details` row. */
    Message: string | null | undefined;
    /** Previous `Message` text before this save (`null` or `undefined` when creating a new row). */
    PreviousMessage?: string | null | undefined;
    /** Optional pre-loaded `MJConversationEntity` to avoid an extra load when the caller already has it. */
    Conversation?: MJConversationEntity | null;
    /** Optional resolver for target `UserInfo` (used in unit tests or custom server caches). */
    ResolveRecipientUserInfo?: (userId: string) => Promise<UserInfo | null> | UserInfo | null;
}

/** Linear-time regex matching `@{"type":"user",...}` mention tokens (CodeQL-safe `[^{}]+`). */
const JSON_MENTION_TOKEN_REGEX = /@\{[^{}]+\}/g;

/**
 * Extracts all unique `@{"type":"user","id":"...","name":"..."}` user mentions from `message`.
 * Preserves order of first appearance and deduplicates by normalized UUID.
 */
export function ExtractUserMentionsFromMessage(
    message: string | null | undefined
): MentionedUserReference[] {
    if (!message || typeof message !== 'string') {
        return [];
    }
    const matches = Array.from(message.matchAll(JSON_MENTION_TOKEN_REGEX));
    if (matches.length === 0) {
        return [];
    }

    const seen = new Set<string>();
    const results: MentionedUserReference[] = [];
    for (const match of matches) {
        const jsonPart = match[0].slice(1);
        try {
            const parsed: unknown = JSON.parse(jsonPart);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                continue;
            }
            const record = parsed as Record<string, unknown>;
            const typeVal = typeof record.type === 'string' ? record.type.trim().toLowerCase() : '';
            const idVal = typeof record.id === 'string' ? record.id.trim() : '';
            const nameVal = typeof record.name === 'string' ? record.name.trim() : '';
            if (typeVal !== 'user' || !idVal) {
                continue;
            }
            const normalized = NormalizeUUID(idVal);
            if (seen.has(normalized)) {
                continue;
            }
            seen.add(normalized);
            results.push({
                ID: idVal,
                Name: nameVal || 'User'
            });
        } catch {
            // Ignore malformed JSON fragments following '@'
        }
    }

    return results;
}

/**
 * Returns only the user mentions present in `nextMessage` that were NOT already present
 * in `previousMessage`. On a new message (`previousMessage == null`), returns all user mentions.
 */
export function ExtractNewlyAddedUserMentions(
    previousMessage: string | null | undefined,
    nextMessage: string | null | undefined
): MentionedUserReference[] {
    const nextMentions = ExtractUserMentionsFromMessage(nextMessage);
    if (nextMentions.length === 0) {
        return [];
    }
    if (!previousMessage) {
        return nextMentions;
    }
    const previousMentions = ExtractUserMentionsFromMessage(previousMessage);
    if (previousMentions.length === 0) {
        return nextMentions;
    }
    const previousIds = new Set(previousMentions.map((m) => NormalizeUUID(m.ID)));
    return nextMentions.filter((m) => !previousIds.has(NormalizeUUID(m.ID)));
}

/**
 * Converts a message containing `@{"type":"...","name":"Alice"}` tokens into a clean plain-text
 * snippet suitable for notification bodies.
 */
export function FormatMentionPlainTextPreview(
    message: string | null | undefined,
    maxLength = 180
): string {
    const raw = (message ?? '').trim();
    if (!raw) {
        return '';
    }
    const replaced = raw.replace(JSON_MENTION_TOKEN_REGEX, (token) => {
        try {
            const parsed: unknown = JSON.parse(token.slice(1));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const name = (parsed as Record<string, unknown>).name;
                if (typeof name === 'string' && name.trim().length > 0) {
                    return `@${name.trim()}`;
                }
            }
        } catch {
            // Keep original token if malformed
        }
        return token;
    });

    const singleLine = replaced.replace(/\s+/g, ' ').trim();
    if (singleLine.length <= maxLength) {
        return singleLine;
    }
    return `${singleLine.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

/**
 * Dispatches in-app / multi-channel notifications for any newly `@mentioned` users in a saved
 * `MJ: Conversation Details` message.
 *
 * Security guarantees:
 * - Never notifies the author when they `@mention` themselves.
 * - For conversations linked to an entity record (`LinkedEntityID` + `LinkedRecordID`), verifies
 *   that each mentioned user holds entity read permission, passes Row-Level Security (RLS), and is
 *   NOT denied read access on the anchored field or `AnchorMetadata.restrictedFields` (FLS).
 *   A user who cannot read a restricted field (e.g., `Salary`) never receives a notification
 *   leaking a comment about that field.
 * - Never throws — notification errors are logged so message saves never fail due to notification delivery.
 */
export async function DispatchConversationMentionNotifications(
    input: ConversationMentionNotificationInput
): Promise<number> {
    if (input.Provider?.ProviderType !== 'Database') {
        return 0;
    }

    const newlyMentioned = ExtractNewlyAddedUserMentions(input.PreviousMessage, input.Message).filter(
        (m) => !UUIDsEqual(m.ID, input.AuthorUserID)
    );
    if (newlyMentioned.length === 0) {
        return 0;
    }

    try {
        let conversation = input.Conversation ?? null;
        if (!conversation) {
            const loaded = await input.Provider.GetEntityObject<MJConversationEntity>(
                'MJ: Conversations',
                input.ContextUser
            );
            if (await loaded.Load(input.ConversationID)) {
                conversation = loaded;
            }
        }
        if (!conversation) {
            return 0;
        }

        const authorName = await resolveAuthorDisplayName(
            input.Provider,
            input.ContextUser,
            input.AuthorUserID
        );
        const metadata = ParseConversationAnchorMetadata(
            conversation.AnchorMetadataObject ?? conversation.AnchorMetadata
        );
        const isAnchored = Boolean(
            conversation.AnchorType && conversation.LinkedEntityID && conversation.LinkedRecordID
        );
        const linkedEntityInfo = isAnchored
            ? resolveLinkedEntityInfo(input.Provider, conversation.LinkedEntityID)
            : null;
        const metaRecord = metadata as (typeof metadata & { label?: string | null }) | null;
        const friendlyAnchorDisplayName =
            (metadata?.anchorDisplayName ?? '').trim() || (metaRecord?.label ?? '').trim() || null;
        const preview = FormatMentionPlainTextPreview(input.Message);
        const title = buildMentionNotificationTitle(
            conversation,
            friendlyAnchorDisplayName,
            authorName,
            isAnchored
        );

        let deliveredCount = 0;
        for (const mention of newlyMentioned) {
            const allowed = await canRecipientAccessConversation(
                input.Provider,
                input.ContextUser,
                conversation,
                mention.ID,
                input.ResolveRecipientUserInfo
            );
            if (!allowed) {
                continue;
            }

            const payload = buildMentionNotificationPayload({
                input,
                conversation,
                linkedEntityInfo,
                granteeUserId: mention.ID,
                authorName,
                anchorDisplayName: friendlyAnchorDisplayName,
                preview,
                title,
                isAnchored
            });
            const sent = await CreateMentionNotification(payload);
            if (sent) {
                deliveredCount++;
            }
        }

        return deliveredCount;
    } catch (error) {
        LogError(
            `DispatchConversationMentionNotifications failed for detail ${input.ConversationDetailID}: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return 0;
    }
}

interface MentionPayloadBuildContext {
    input: ConversationMentionNotificationInput;
    conversation: MJConversationEntity;
    linkedEntityInfo: EntityInfo | null;
    granteeUserId: string;
    authorName: string;
    anchorDisplayName: string | null;
    preview: string;
    title: string;
    isAnchored: boolean;
}

function isArtifactLinkedEntityName(entityName: string | null | undefined): boolean {
    const normalized = (entityName ?? '').trim().toLowerCase();
    return normalized === 'mj: artifacts' || normalized === 'mj: conversation artifacts';
}

function buildMentionNotificationPayload(ctx: MentionPayloadBuildContext): MentionNotificationInput {
    const { input, conversation, linkedEntityInfo, granteeUserId, authorName, anchorDisplayName, preview, title, isAnchored } = ctx;
    const linkedEntityName = linkedEntityInfo?.Name ?? conversation.LinkedEntity ?? null;
    const isArtifact = isAnchored && isArtifactLinkedEntityName(linkedEntityName);
    const anchorLabel = isAnchored ? (anchorDisplayName || conversation.AnchorKey || null) : null;
    const messageBody = preview || `${authorName} mentioned you in a comment.`;

    const baseExtra: Record<string, string | number | boolean | null | undefined> = {
        Kind: 'Mention',
        ConversationID: conversation.ID,
        ConversationDetailID: input.ConversationDetailID,
        LinkedEntityID: conversation.LinkedEntityID ?? null,
        LinkedRecordID: conversation.LinkedRecordID ?? null,
        AnchorType: conversation.AnchorType ?? null,
        AnchorKey: conversation.AnchorKey ?? null
    };

    if (isAnchored && conversation.LinkedRecordID) {
        return {
            Provider: input.Provider,
            ContextUser: input.ContextUser,
            GrantorUserID: input.AuthorUserID,
            GranteeUserID: granteeUserId,
            AuthorName: authorName,
            AnchorLabel: anchorLabel,
            CommentPreview: preview || null,
            IsAnchored: true,
            ResourceTypeLabel: isArtifact ? 'Artifact Comment' : 'Record Comment',
            ResourceTypeName: isArtifact ? 'Artifacts' : 'Records',
            ResourceName: anchorLabel || conversation.Name || 'Comment thread',
            ResourceRecordID: conversation.LinkedRecordID,
            Title: title,
            Message: messageBody,
            ExtraConfiguration: {
                ...baseExtra,
                ...(linkedEntityName ? { Entity: linkedEntityName } : {})
            }
        };
    }

    return {
        Provider: input.Provider,
        ContextUser: input.ContextUser,
        GrantorUserID: input.AuthorUserID,
        GranteeUserID: granteeUserId,
        AuthorName: authorName,
        AnchorLabel: null,
        CommentPreview: preview || null,
        IsAnchored: false,
        ResourceTypeLabel: 'Conversation',
        ResourceTypeName: 'Conversations',
        ResourceName: (conversation.Name ?? '').trim() || 'a conversation',
        ResourceRecordID: conversation.ID,
        Title: title,
        Message: messageBody,
        ExtraConfiguration: {
            type: 'conversation',
            conversationId: conversation.ID,
            messageId: input.ConversationDetailID,
            ...baseExtra
        }
    };
}

function resolveLinkedEntityInfo(
    provider: IMetadataProvider,
    linkedEntityId: string | null | undefined
): EntityInfo | null {
    if (!linkedEntityId) {
        return null;
    }
    return (
        (typeof provider?.EntityByID === 'function'
            ? provider.EntityByID(linkedEntityId)
            : undefined) ??
        provider?.Entities?.find((e) => UUIDsEqual(e.ID, linkedEntityId)) ??
        null
    );
}

function buildMentionNotificationTitle(
    conversation: MJConversationEntity,
    anchorDisplayName: string | null,
    authorName: string,
    isAnchored: boolean
): string {
    if (isAnchored) {
        const targetLabel =
            anchorDisplayName ||
            conversation.AnchorKey ||
            conversation.LinkedEntity ||
            conversation.Name ||
            'a record';
        return `${authorName} mentioned you on ${targetLabel}`;
    }
    const convName = (conversation.Name ?? '').trim();
    return convName
        ? `${authorName} mentioned you in "${convName}"`
        : `${authorName} mentioned you in a conversation`;
}

async function resolveAuthorDisplayName(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    authorUserId: string
): Promise<string> {
    if (UUIDsEqual(contextUser.ID, authorUserId) && (contextUser.Name || contextUser.Email)) {
        return contextUser.Name || contextUser.Email;
    }
    try {
        const userEntity = await provider.GetEntityObject<MJUserEntity>('MJ: Users', contextUser);
        if (await userEntity.Load(authorUserId)) {
            return userEntity.Name || userEntity.Email || 'Someone';
        }
    } catch (error) {
        LogError(
            `resolveAuthorDisplayName failed for ${authorUserId}: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
    }
    return 'Someone';
}

async function canRecipientAccessConversation(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    conversation: MJConversationEntity,
    recipientUserId: string,
    customResolver?: (userId: string) => Promise<UserInfo | null> | UserInfo | null
): Promise<boolean> {
    const recipientUser = customResolver
        ? await customResolver(recipientUserId)
        : await loadRecipientUserInfo(provider, contextUser, recipientUserId);
    if (!recipientUser || recipientUser.IsActive === false) {
        return false;
    }

    // Prefer the canonical server-side conversation read evaluator when registered,
    // except when a unit test supplies a synthetic customResolver without full server state.
    const serverChecker = customResolver ? null : getServerConversationMentionReadChecker();
    if (serverChecker) {
        return serverChecker(provider, recipientUser, conversation);
    }

    // Only anchored conversations (AnchorType IS NOT NULL + LinkedEntityID + LinkedRecordID)
    // inherit visibility from the linked record. Linked-but-unanchored conversations (such as
    // routine threads or visitor sessions) follow standard conversation ownership/sharing rules.
    const isAnchored = Boolean(
        conversation.AnchorType && conversation.LinkedEntityID && conversation.LinkedRecordID
    );
    if (!isAnchored) {
        return canRecipientAccessUnlinkedConversation(
            provider,
            contextUser,
            conversation,
            recipientUser
        );
    }

    const entityInfo = resolveLinkedEntityInfo(provider, conversation.LinkedEntityID);
    if (!entityInfo) {
        return false;
    }

    // 1. Check FLS first (0ms in-memory check) so restricted fields never leak via @mention notification
    if (
        IsConversationHiddenByFieldSecurity(
            entityInfo,
            recipientUser,
            conversation.AnchorType,
            conversation.AnchorKey,
            conversation.AnchorMetadataObject ?? conversation.AnchorMetadata
        )
    ) {
        return false;
    }

    // 2. Check entity read permission + RLS
    const recordAccess = await UserCanReadLinkedRecord(
        provider,
        recipientUser,
        conversation.LinkedEntityID!,
        conversation.LinkedRecordID!
    );
    return recordAccess.Allowed;
}

interface ResourcePermissionWindowRow {
    ID?: string;
    ResourceTypeID?: string | null;
    Status?: string | null;
    StartSharingAt?: string | Date | null;
    EndSharingAt?: string | Date | null;
}

/**
 * Verifies whether `recipientUser` can read a non-anchored `MJ: Conversations` record.
 * Only the conversation owner (`conversation.UserID`) or a user/role granted an active
 * `'Approved'` `MJ: Resource Permissions` record for `conversation.ID` (within its
 * `StartSharingAt` / `EndSharingAt` window) may receive `@mention` notifications.
 */
async function canRecipientAccessUnlinkedConversation(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    conversation: MJConversationEntity,
    recipientUser: UserInfo
): Promise<boolean> {
    if (conversation.UserID && UUIDsEqual(conversation.UserID, recipientUser.ID)) {
        return true;
    }
    if (!conversation.ID) {
        return false;
    }
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const escapedConvId = EscapeSQLString(conversation.ID);
        const escapedUserId = EscapeSQLString(recipientUser.ID);
        const escapedResTypeId = EscapeSQLString(CONVERSATIONS_RESOURCE_TYPE_ID);
        const roleIds = (recipientUser.UserRoles ?? [])
            .map((r) => (r.RoleID ?? '').trim())
            .filter((id) => id.length > 0)
            .map((id) => `'${EscapeSQLString(id)}'`);
        const granteeClause =
            roleIds.length > 0
                ? `((Type='User' AND UserID='${escapedUserId}') OR (Type='Role' AND RoleID IN (${roleIds.join(',')})))`
                : `(Type='User' AND UserID='${escapedUserId}')`;

        const permRes = await rv.RunView<ResourcePermissionWindowRow>(
            {
                EntityName: 'MJ: Resource Permissions',
                ExtraFilter: `ResourceTypeID='${escapedResTypeId}' AND ResourceRecordID='${escapedConvId}' AND Status='Approved' AND ${granteeClause}`,
                Fields: ['ID', 'ResourceTypeID', 'Status', 'StartSharingAt', 'EndSharingAt'],
                ResultType: 'simple'
            },
            contextUser
        );
        if (!permRes?.Success || !Array.isArray(permRes.Results) || permRes.Results.length === 0) {
            return false;
        }
        const now = new Date();
        return permRes.Results.some((p) => {
            if (p.ResourceTypeID && !UUIDsEqual(p.ResourceTypeID, CONVERSATIONS_RESOURCE_TYPE_ID)) {
                return false;
            }
            if (p.Status && p.Status !== 'Approved') {
                return false;
            }
            if (p.StartSharingAt && new Date(p.StartSharingAt) > now) {
                return false;
            }
            if (p.EndSharingAt && new Date(p.EndSharingAt) <= now) {
                return false;
            }
            return true;
        });
    } catch (error) {
        LogError(
            `canRecipientAccessUnlinkedConversation failed for conversation ${conversation.ID}: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return false;
    }
}

async function loadRecipientUserInfo(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    recipientUserId: string
): Promise<UserInfo | null> {
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const escapedId = EscapeSQLString(recipientUserId);
        const [userRes, rolesRes] = await rv.RunViews([
            {
                EntityName: 'MJ: Users',
                ExtraFilter: `ID='${escapedId}'`,
                Fields: ['ID', 'Name', 'Email', 'Type', 'IsActive'],
                MaxRows: 1,
                ResultType: 'simple'
            },
            {
                EntityName: 'MJ: User Roles',
                ExtraFilter: `UserID='${escapedId}'`,
                Fields: ['UserID', 'RoleID', 'Role'],
                ResultType: 'simple'
            }
        ], contextUser);

        if (!userRes?.Success || (userRes.Results?.length ?? 0) === 0) {
            return null;
        }
        const rawUser = userRes.Results[0] as Record<string, unknown>;
        const rawRoles = (rolesRes?.Success ? rolesRes.Results : []) as Array<Record<string, unknown>>;
        return new UserInfo(provider, {
            ID: String(rawUser.ID ?? recipientUserId),
            Name: String(rawUser.Name ?? ''),
            Email: String(rawUser.Email ?? ''),
            Type: String(rawUser.Type ?? 'User'),
            IsActive: rawUser.IsActive !== false && rawUser.IsActive !== 0,
            UserRoles: rawRoles.map((r) => ({
                UserID: String(r.UserID ?? recipientUserId),
                RoleID: String(r.RoleID ?? ''),
                Role: String(r.Role ?? '')
            }))
        });
    } catch (error) {
        LogError(
            `loadRecipientUserInfo failed for ${recipientUserId}: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return null;
    }
}
