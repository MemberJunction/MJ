import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    EntityFieldInfo,
    EntityInfo,
    IMetadataProvider,
    RunView,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import {
    DispatchConversationMentionNotifications,
    type MJConversationEntity,
} from '../index';

function makeUser(id: string, name: string): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    u.Name = name;
    u.Email = `${id}@example.com`;
    u.IsActive = true;
    return u;
}

function makeLinkedEntity(id: string, name: string): EntityInfo {
    const pkField = {
        Name: 'ID',
        IsPrimaryKey: true,
        HasFieldPermissions: false,
    } as EntityFieldInfo;
    return {
        ID: id,
        Name: name,
        DisplayNameOrName: name,
        PrimaryKeys: [pkField],
        FirstPrimaryKey: pkField,
        Fields: [pkField],
        FieldLevelSecurityApplies: false,
        GetUserPermisions: vi.fn().mockReturnValue({ CanRead: true }),
        GetDeniedReadFields: vi.fn().mockReturnValue(new Set<string>()),
    } as unknown as EntityInfo;
}

describe('DispatchConversationMentionNotifications — linked-unanchored & share-window enforcement', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('suppresses mention notifications on a linked-but-unanchored conversation (AnchorType=null) when the recipient has no conversation share', async () => {
        const savedNotifications: Array<{ UserID: string; Title: string }> = [];
        const routineEntity = makeLinkedEntity('entity-routine', 'MJ: User Routines');
        const routineConv = {
            ID: 'conv-routine-1',
            Name: 'Private Routine Thread',
            UserID: 'user-author',
            LinkedEntityID: 'entity-routine',
            LinkedRecordID: 'routine-rec-1',
            AnchorType: null,
            AnchorKey: null,
            AnchorMetadata: null,
            AnchorMetadataObject: null,
            Load: vi.fn().mockResolvedValue(true),
        } as unknown as MJConversationEntity;

        const usersById: Record<string, UserInfo> = {
            'user-author': makeUser('user-author', 'Author'),
            'user-colleague': makeUser('user-colleague', 'Colleague'),
        };

        const provider = {
            ProviderType: 'Database',
            Entities: [routineEntity],
            EntityByID: (id: string) => (id === 'entity-routine' ? routineEntity : undefined),
            GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') return routineConv;
                if (entityName === 'MJ: Users') {
                    return { Name: 'Author', Email: 'author@example.com', Load: vi.fn().mockResolvedValue(true) };
                }
                if (entityName === 'MJ: User Notifications') {
                    const notif: Record<string, unknown> = {
                        NewRecord: vi.fn(),
                        Save: vi.fn().mockImplementation(async () => {
                            savedNotifications.push({
                                UserID: String(notif['UserID']),
                                Title: String(notif['Title']),
                            });
                            return true;
                        }),
                    };
                    return notif;
                }
                throw new Error(`Unexpected entity: ${entityName}`);
            }),
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                // Colleague CAN read the linked record, but has NO Resource Permission on the conversation.
                if (params.EntityName === 'MJ: User Routines') {
                    return { Success: true, Results: [{ ID: 'routine-rec-1' }] };
                }
                if (params.EntityName === 'MJ: Resource Permissions') {
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const mentionColleague = '@{"type":"user","id":"user-colleague","name":"Colleague"}';
        const delivered = await DispatchConversationMentionNotifications({
            Provider: provider,
            ContextUser: usersById['user-author'],
            ConversationID: 'conv-routine-1',
            ConversationDetailID: 'detail-r1',
            AuthorUserID: 'user-author',
            Message: `Checking with ${mentionColleague} on a private routine.`,
            Conversation: routineConv,
            ResolveRecipientUserInfo: (id) => usersById[id] ?? null,
        });

        expect(delivered).toBe(0);
        expect(savedNotifications).toHaveLength(0);
    });

    it('suppresses mention notifications when the recipient share has expired (EndSharingAt in the past)', async () => {
        const savedNotifications: Array<{ UserID: string; Title: string }> = [];
        const privateConv = {
            ID: 'conv-expired-share',
            Name: 'Expired Share Chat',
            UserID: 'user-author',
            LinkedEntityID: null,
            LinkedRecordID: null,
            AnchorType: null,
            AnchorKey: null,
            AnchorMetadata: null,
            AnchorMetadataObject: null,
            Load: vi.fn().mockResolvedValue(true),
        } as unknown as MJConversationEntity;

        const usersById: Record<string, UserInfo> = {
            'user-author': makeUser('user-author', 'Author'),
            'user-former': makeUser('user-former', 'Former Recipient'),
        };

        const provider = {
            ProviderType: 'Database',
            GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') return privateConv;
                if (entityName === 'MJ: Users') {
                    return { Name: 'Author', Email: 'author@example.com', Load: vi.fn().mockResolvedValue(true) };
                }
                if (entityName === 'MJ: User Notifications') {
                    const notif: Record<string, unknown> = {
                        NewRecord: vi.fn(),
                        Save: vi.fn().mockImplementation(async () => {
                            savedNotifications.push({
                                UserID: String(notif['UserID']),
                                Title: String(notif['Title']),
                            });
                            return true;
                        }),
                    };
                    return notif;
                }
                throw new Error(`Unexpected entity: ${entityName}`);
            }),
        } as unknown as IMetadataProvider;

        const yesterdayIso = new Date(Date.now() - 86_400_000).toISOString();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Resource Permissions') {
                    // Simulate DB returning an Approved permission row whose EndSharingAt is in the past
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'perm-expired',
                                Status: 'Approved',
                                StartSharingAt: null,
                                EndSharingAt: yesterdayIso,
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const mentionFormer = '@{"type":"user","id":"user-former","name":"Former Recipient"}';
        const delivered = await DispatchConversationMentionNotifications({
            Provider: provider,
            ContextUser: usersById['user-author'],
            ConversationID: 'conv-expired-share',
            ConversationDetailID: 'detail-exp-1',
            AuthorUserID: 'user-author',
            Message: `Follow-up for ${mentionFormer}`,
            Conversation: privateConv,
            ResolveRecipientUserInfo: (id) => usersById[id] ?? null,
        });

        expect(delivered).toBe(0);
        expect(savedNotifications).toHaveLength(0);
    });
});
