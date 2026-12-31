import { LogError } from '@memberjunction/core';
import {
    RegisterMentionNotificationHandler,
    ResourcePermissionEngine,
    type MentionNotificationHandler,
    type MentionNotificationInput,
    type MJUserEntity
} from '@memberjunction/core-entities';

import { NotificationEngine } from './NotificationEngine';
import { ResolveAppBaseUrl } from './appBaseUrl';
import { NOTIFICATION_ORIGIN_SCOPE, type NotificationOrigin } from './scoped-notification-config-resolver';
import { OriginForUserType } from './shareNotificationHandler';

/**
 * Notification type name used for all `@mention` notifications in comments and conversations.
 */
const NOTIFICATION_TYPE_NAME = 'Comment Mention';

/**
 * Builds a handler that converts a `@mention` notification payload into
 * `SendNotificationParams` and routes it through `NotificationEngine` using the
 * dedicated `Comment Mention` notification type (honoring per-user In-App / Email / SMS
 * preferences and rendering `Comment Mention - Email`).
 *
 * Exported separately for testability; prefer
 * {@link RegisterCommentMentionNotificationHandler} for production wiring.
 */
export function CreateCommentMentionHandler(): MentionNotificationHandler {
    return async (input: MentionNotificationInput): Promise<boolean> => {
        try {
            await NotificationEngine.Instance.Config(false, input.ContextUser, input.Provider);

            const author = await resolveAuthor(input);
            const authorName = author.name;
            const isAnchored = Boolean(input.IsAnchored);
            const resourceName =
                input.ResourceName?.trim() || (isAnchored ? 'Comment thread' : 'a conversation');
            const anchorLabel = input.AnchorLabel?.trim() || null;
            const commentPreview = (input.CommentPreview ?? input.Message ?? '').trim();
            const resourceTypeId = await resolveResourceTypeId(input);
            const resourceUrl = buildMentionResourceUrl(input);
            const entityName = readStringExtra(input.ExtraConfiguration, 'Entity');
            const sourceConversationDetailId =
                readStringExtra(input.ExtraConfiguration, 'ConversationDetailID') ??
                readStringExtra(input.ExtraConfiguration, 'messageId');

            const defaultTitle = isAnchored
                ? `${authorName} mentioned you on ${anchorLabel || resourceName}`
                : `${authorName} mentioned you in "${resourceName}"`;
            const defaultMessage = commentPreview || `${authorName} mentioned you in a comment.`;

            const result = await NotificationEngine.Instance.SendNotification(
                {
                    userId: input.GranteeUserID,
                    typeNameOrId: NOTIFICATION_TYPE_NAME,
                    title: input.Title ?? defaultTitle,
                    message: input.Message ?? defaultMessage,
                    ...(entityName ? { resourceEntityName: entityName } : {}),
                    ...(sourceConversationDetailId ? { sourceConversationDetailId } : {}),
                    resourceTypeId,
                    resourceRecordId: input.ResourceRecordID,
                    resourceConfiguration: {
                        DomainName: input.ResourceTypeLabel,
                        ...(input.ResourceTypeName ? { ResourceTypeName: input.ResourceTypeName } : {}),
                        ResourceRecordID: input.ResourceRecordID,
                        ...input.ExtraConfiguration
                    },
                    templateData: {
                        authorName,
                        resourceName,
                        anchorLabel,
                        commentPreview,
                        resourceUrl,
                        isAnchored
                    },
                    scope: { secondaryScopes: { [NOTIFICATION_ORIGIN_SCOPE]: author.origin } }
                },
                input.ContextUser
            );
            return result.success;
        } catch (err) {
            LogError(
                `CreateCommentMentionHandler: ${err instanceof Error ? err.message : String(err)}`
            );
            return false;
        }
    };
}

/**
 * Installs the `Comment Mention` handler so every {@link CreateMentionNotification} call
 * routes through `NotificationEngine.SendNotification`. Idempotent — calling again replaces
 * the previously-registered handler.
 */
export function RegisterCommentMentionNotificationHandler(): void {
    RegisterMentionNotificationHandler(CreateCommentMentionHandler());
}

/**
 * Builds the clickable deep-link URL (including conversation/anchor query parameters)
 * for `Artifacts`, `Records`, and `Conversations` `@mention` notifications.
 */
export function BuildMentionResourceUrl(input: MentionNotificationInput): string | null {
    return buildMentionResourceUrl(input);
}

function buildMentionResourceUrl(input: MentionNotificationInput): string | null {
    const baseUrl = ResolveAppBaseUrl();
    if (!baseUrl) {
        return null;
    }
    const extra = input.ExtraConfiguration;
    const resourceTypeName = (input.ResourceTypeName ?? '').trim().toLowerCase();

    const conversationId =
        readStringExtra(extra, 'ConversationID') ?? readStringExtra(extra, 'conversationId');
    const conversationDetailId =
        readStringExtra(extra, 'ConversationDetailID') ?? readStringExtra(extra, 'messageId');
    const anchorType = readStringExtra(extra, 'AnchorType');
    const anchorKey = readStringExtra(extra, 'AnchorKey');
    const entityName = readStringExtra(extra, 'Entity');

    if (resourceTypeName === 'artifacts') {
        const recordId = encodeURIComponent(input.ResourceRecordID);
        const query = buildQueryString([
            ['conversationId', conversationId],
            ['conversationDetailId', conversationDetailId],
            ['anchorType', anchorType],
            ['anchorKey', anchorKey]
        ]);
        return `${baseUrl}/resource/artifact/${recordId}${query}`;
    }

    if (resourceTypeName === 'records' && entityName) {
        const recordId = encodeURIComponent(input.ResourceRecordID);
        const query = buildQueryString([
            ['conversationId', conversationId],
            ['conversationDetailId', conversationDetailId],
            ['anchorType', anchorType],
            ['anchorKey', anchorKey]
        ]);
        return `${baseUrl}/resource/record/${encodeURIComponent(entityName)}/${recordId}${query}`;
    }

    if (resourceTypeName === 'conversations' || (!resourceTypeName && conversationId)) {
        const targetConversationId = conversationId ?? input.ResourceRecordID;
        const query = buildQueryString([
            ['conversationId', targetConversationId],
            ['messageId', conversationDetailId]
        ]);
        return `${baseUrl}/app/chat/conversations${query}`;
    }

    return null;
}

function readStringExtra(
    extra: Record<string, string | number | boolean | null | undefined> | undefined,
    key: string
): string | null {
    const val = extra?.[key];
    if (typeof val !== 'string') {
        return null;
    }
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function buildQueryString(entries: Array<[string, string | null]>): string {
    const params = new URLSearchParams();
    for (const [key, value] of entries) {
        if (value) {
            params.set(key, value);
        }
    }
    const serialized = params.toString();
    return serialized ? `?${serialized}` : '';
}

async function resolveAuthor(
    input: MentionNotificationInput
): Promise<{ name: string; origin: NotificationOrigin }> {
    const fallbackName = input.AuthorName?.trim() || 'Another user';
    try {
        const user = await input.Provider.GetEntityObject<MJUserEntity>('MJ: Users', input.ContextUser);
        await user.Load(input.GrantorUserID);
        return {
            name: input.AuthorName?.trim() || user.Name || user.Email || 'Another user',
            origin: OriginForUserType(user.Type)
        };
    } catch {
        return { name: fallbackName, origin: 'Person' };
    }
}

async function resolveResourceTypeId(input: MentionNotificationInput): Promise<string | undefined> {
    const name = input.ResourceTypeName;
    if (!name) {
        return undefined;
    }
    try {
        const engine =
            input.Provider && typeof ResourcePermissionEngine.GetProviderInstance === 'function'
                ? (ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
                      input.Provider,
                      ResourcePermissionEngine
                  ) as ResourcePermissionEngine)
                : ResourcePermissionEngine.Instance;
        await engine.Config(false, input.ContextUser, input.Provider);
        return engine.ResourceTypeIdByName(name) ?? undefined;
    } catch {
        return undefined;
    }
}

// Auto-wire the Comment Mention handler on package import alongside Resource Shared.
RegisterCommentMentionNotificationHandler();
