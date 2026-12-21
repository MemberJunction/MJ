import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockSendNotification, mockConfig, mockResourceTypeIdByName, mockEngineConfig } = vi.hoisted(() => ({
    mockSendNotification: vi.fn(),
    mockConfig: vi.fn().mockResolvedValue(undefined),
    mockResourceTypeIdByName: vi.fn(),
    mockEngineConfig: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../NotificationEngine', () => ({
    NotificationEngine: {
        Instance: {
            Config: mockConfig,
            SendNotification: mockSendNotification,
        },
    },
}));

vi.mock('@memberjunction/core-entities', () => {
    let registeredHandler: unknown = null;
    return {
        RegisterMentionNotificationHandler: vi.fn((h: unknown) => {
            registeredHandler = h;
        }),
        GetRegisteredMentionNotificationHandlerForTest: () => registeredHandler,
        RegisterShareNotificationHandler: vi.fn(),
        ResourcePermissionEngine: {
            Instance: {
                Config: mockEngineConfig,
                ResourceTypeIdByName: mockResourceTypeIdByName,
            },
            GetProviderInstance: () => ({
                Config: mockEngineConfig,
                ResourceTypeIdByName: mockResourceTypeIdByName,
            }),
        },
    };
});

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MentionNotificationInput } from '@memberjunction/core-entities';
import {
    BuildMentionResourceUrl,
    CreateCommentMentionHandler,
    RegisterCommentMentionNotificationHandler,
} from '../mentionNotificationHandler';
import { RegisterMentionNotificationHandler } from '@memberjunction/core-entities';

function makeProvider(authorType = 'User', authorName = 'Alice Author'): IMetadataProvider {
    return {
        GetEntityObject: vi.fn().mockResolvedValue({
            Name: authorName,
            Email: 'alice@example.com',
            Type: authorType,
            Load: vi.fn().mockResolvedValue(true),
        }),
    } as unknown as IMetadataProvider;
}

describe('Comment Mention notification handler', () => {
    const contextUser = { ID: 'user-alice', Name: 'Alice Author' } as UserInfo;
    const origAppBaseUrl = process.env.APP_BASE_URL;
    const origMagicUrl = process.env.MJ_MAGIC_LINK_EXPLORER_URL;

    beforeEach(() => {
        vi.clearAllMocks();
        process.env.APP_BASE_URL = 'https://app.example.com/';
        delete process.env.MJ_MAGIC_LINK_EXPLORER_URL;
        mockSendNotification.mockResolvedValue({
            success: true,
            deliveryChannels: { inApp: true, email: true, sms: false },
        });
        mockResourceTypeIdByName.mockImplementation((name: string) => {
            if (name === 'Artifacts') return 'rt-artifacts';
            if (name === 'Records') return 'rt-records';
            if (name === 'Conversations') return 'rt-conversations';
            return null;
        });
    });

    afterEach(() => {
        if (origAppBaseUrl === undefined) {
            delete process.env.APP_BASE_URL;
        } else {
            process.env.APP_BASE_URL = origAppBaseUrl;
        }
        if (origMagicUrl === undefined) {
            delete process.env.MJ_MAGIC_LINK_EXPLORER_URL;
        } else {
            process.env.MJ_MAGIC_LINK_EXPLORER_URL = origMagicUrl;
        }
    });

    it('routes artifact mentions through Comment Mention with templateData and query params', async () => {
        const handler = CreateCommentMentionHandler();
        const input: MentionNotificationInput = {
            Provider: makeProvider(),
            ContextUser: contextUser,
            GrantorUserID: 'user-alice',
            GranteeUserID: 'user-bob',
            AuthorName: 'Alice Author',
            AnchorLabel: 'Executive Summary',
            CommentPreview: '@Bob please review this paragraph.',
            IsAnchored: true,
            ResourceTypeLabel: 'Artifact Comment',
            ResourceTypeName: 'Artifacts',
            ResourceName: 'Q4 Strategy Doc',
            ResourceRecordID: 'art-123',
            Title: 'Alice Author mentioned you on Executive Summary',
            Message: '@Bob please review this paragraph.',
            ExtraConfiguration: {
                Kind: 'Mention',
                Entity: 'MJ: Artifacts',
                ConversationID: 'conv-1',
                ConversationDetailID: 'detail-1',
                AnchorType: 'DocBlock',
                AnchorKey: 'block-9',
            },
        };

        const ok = await handler(input);
        expect(ok).toBe(true);
        expect(mockConfig).toHaveBeenCalledWith(false, contextUser, input.Provider);
        expect(mockSendNotification).toHaveBeenCalledTimes(1);

        const [params, passedUser] = mockSendNotification.mock.calls[0];
        expect(passedUser).toBe(contextUser);
        expect(params.typeNameOrId).toBe('Comment Mention');
        expect(params.userId).toBe('user-bob');
        expect(params.resourceTypeId).toBe('rt-artifacts');
        expect(params.resourceRecordId).toBe('art-123');
        expect(params.resourceEntityName).toBe('MJ: Artifacts');
        expect(params.forceDeliveryChannels).toBeUndefined();
        expect(params.scope).toEqual({ secondaryScopes: { origin: 'Person' } });
        expect(params.templateData).toEqual({
            authorName: 'Alice Author',
            resourceName: 'Q4 Strategy Doc',
            anchorLabel: 'Executive Summary',
            commentPreview: '@Bob please review this paragraph.',
            resourceUrl:
                'https://app.example.com/resource/artifact/art-123?conversationId=conv-1&conversationDetailId=detail-1&anchorType=DocBlock&anchorKey=block-9',
            isAnchored: true,
        });
    });

    it('builds deep-link URLs for Records (with encoded Entity) and Conversations', () => {
        const recordUrl = BuildMentionResourceUrl({
            Provider: makeProvider(),
            ContextUser: contextUser,
            GrantorUserID: 'user-alice',
            GranteeUserID: 'user-bob',
            ResourceTypeLabel: 'Record Comment',
            ResourceTypeName: 'Records',
            ResourceRecordID: 'rec-42',
            ExtraConfiguration: {
                Entity: 'MJ: AI Agents',
                ConversationID: 'conv-rec',
                ConversationDetailID: 'detail-rec',
                AnchorType: 'Field',
                AnchorKey: 'Description',
            },
        });
        expect(recordUrl).toBe(
            'https://app.example.com/resource/record/MJ%3A%20AI%20Agents/rec-42?conversationId=conv-rec&conversationDetailId=detail-rec&anchorType=Field&anchorKey=Description'
        );

        const convUrl = BuildMentionResourceUrl({
            Provider: makeProvider(),
            ContextUser: contextUser,
            GrantorUserID: 'user-alice',
            GranteeUserID: 'user-bob',
            ResourceTypeLabel: 'Conversation',
            ResourceTypeName: 'Conversations',
            ResourceRecordID: 'conv-chat',
            ExtraConfiguration: {
                type: 'conversation',
                conversationId: 'conv-chat',
                messageId: 'msg-9',
            },
        });
        expect(convUrl).toBe(
            'https://app.example.com/app/chat/conversations?conversationId=conv-chat&messageId=msg-9'
        );
    });

    it('returns null resourceUrl when no base URL env var is configured', () => {
        delete process.env.APP_BASE_URL;
        delete process.env.MJ_MAGIC_LINK_EXPLORER_URL;
        const url = BuildMentionResourceUrl({
            Provider: makeProvider(),
            ContextUser: contextUser,
            GrantorUserID: 'user-alice',
            GranteeUserID: 'user-bob',
            ResourceTypeLabel: 'Conversation',
            ResourceTypeName: 'Conversations',
            ResourceRecordID: 'conv-chat',
        });
        expect(url).toBeNull();
    });

    it('registers handler via RegisterCommentMentionNotificationHandler and returns false on delivery error', async () => {
        RegisterCommentMentionNotificationHandler();
        expect(RegisterMentionNotificationHandler).toHaveBeenCalled();

        mockSendNotification.mockRejectedValueOnce(new Error('smtp offline'));
        const handler = CreateCommentMentionHandler();
        const ok = await handler({
            Provider: makeProvider(),
            ContextUser: contextUser,
            GrantorUserID: 'user-alice',
            GranteeUserID: 'user-bob',
            ResourceTypeLabel: 'Conversation',
            ResourceTypeName: 'Conversations',
            ResourceRecordID: 'conv-1',
        });
        expect(ok).toBe(false);
    });
});
