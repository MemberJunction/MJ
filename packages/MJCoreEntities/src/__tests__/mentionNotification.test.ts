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
    ArtifactPermissionEngine,
    CreateMentionNotification,
    DispatchConversationMentionNotifications,
    ExtractNewlyAddedUserMentions,
    ExtractUserMentionsFromMessage,
    RegisterMentionNotificationHandler,
    type MentionNotificationInput,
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

function makeLinkedEntity(id: string, name: string, fieldLevelSecurityApplies = false): EntityInfo {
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
        FieldLevelSecurityApplies: fieldLevelSecurityApplies,
        // As the real EntityInfo with no record-name template surface: the effective members are the field-security ones.
        EffectiveReadFieldSecurityApplies: fieldLevelSecurityApplies,
        get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
        GetUserPermisions: vi.fn().mockReturnValue({ CanRead: true }),
        GetDeniedReadFields: vi.fn().mockReturnValue(new Set<string>()),
    } as unknown as EntityInfo;
}

function makeProvider(entities: EntityInfo[]): IMetadataProvider {
    return {
        ProviderType: 'Database',
        Entities: entities,
        EntityByID: (id: string) => entities.find((e) => e.ID === id),
        GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
            if (entityName === 'MJ: Users') {
                return { Name: 'Alice Author', Email: 'alice@example.com', Load: vi.fn().mockResolvedValue(true) };
            }
            if (entityName === 'MJ: User Notifications') {
                return {
                    NewRecord: vi.fn(),
                    Save: vi.fn().mockResolvedValue(true),
                };
            }
            throw new Error(`Unexpected entity: ${entityName}`);
        }),
    } as unknown as IMetadataProvider;
}

describe('mentionNotification payloads & handler hook', () => {
    afterEach(() => {
        RegisterMentionNotificationHandler(null);
        vi.restoreAllMocks();
    });

    it('dispatches anchored record mentions under Records with Entity in ExtraConfiguration', async () => {
        const captured: MentionNotificationInput[] = [];
        RegisterMentionNotificationHandler(async (payload) => {
            captured.push(payload);
            return true;
        });

        const contactsEntity = makeLinkedEntity('ent-contacts', 'Contacts');
        const provider = makeProvider([contactsEntity]);
        const author = makeUser('user-alice', 'Alice Author');
        const recipient = makeUser('user-bob', 'Bob Recipient');

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: 'contact-42' }] }),
        } as unknown as RunView);

        const conversation = {
            ID: 'conv-rec-1',
            Name: 'Contact note',
            UserID: author.ID,
            LinkedEntityID: 'ent-contacts',
            LinkedEntity: 'Contacts',
            LinkedRecordID: 'contact-42',
            AnchorType: 'Field',
            AnchorKey: 'AnnualRevenue',
            AnchorMetadata: JSON.stringify({ anchorDisplayName: 'Annual Revenue' }),
            AnchorMetadataObject: { anchorDisplayName: 'Annual Revenue' },
        } as unknown as MJConversationEntity;

        const count = await DispatchConversationMentionNotifications({
            Provider: provider,
            ContextUser: author,
            ConversationID: conversation.ID,
            ConversationDetailID: 'detail-rec-1',
            AuthorUserID: author.ID,
            Message: 'Hey @{"type":"user","id":"user-bob","name":"Bob Recipient"} check this number.',
            Conversation: conversation,
            ResolveRecipientUserInfo: (id) => (id === recipient.ID ? recipient : null),
        });

        expect(count).toBe(1);
        expect(captured).toHaveLength(1);
        expect(captured[0].ResourceTypeName).toBe('Records');
        expect(captured[0].ResourceRecordID).toBe('contact-42');
        expect(captured[0].IsAnchored).toBe(true);
        expect(captured[0].AuthorName).toBe('Alice Author');
        expect(captured[0].AnchorLabel).toBe('Annual Revenue');
        expect(captured[0].CommentPreview).toBe('Hey @Bob Recipient check this number.');
        expect(captured[0].ExtraConfiguration).toMatchObject({
            Kind: 'Mention',
            Entity: 'Contacts',
            ConversationID: 'conv-rec-1',
            ConversationDetailID: 'detail-rec-1',
            LinkedEntityID: 'ent-contacts',
            LinkedRecordID: 'contact-42',
            AnchorType: 'Field',
            AnchorKey: 'AnnualRevenue',
        });
    });

    it('dispatches anchored MJ: Artifacts and MJ: Conversation Artifacts mentions under Artifacts', async () => {
        const captured: MentionNotificationInput[] = [];
        RegisterMentionNotificationHandler(async (payload) => {
            captured.push(payload);
            return true;
        });

        const artifactEntity = makeLinkedEntity('ent-artifacts', 'MJ: Artifacts');
        const convArtifactEntity = makeLinkedEntity('ent-conv-artifacts', 'MJ: Conversation Artifacts');
        const provider = makeProvider([artifactEntity, convArtifactEntity]);
        const author = makeUser('user-alice', 'Alice Author');
        const recipient = makeUser('user-bob', 'Bob Recipient');

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: 'art-1' }] }),
        } as unknown as RunView);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: 'art-1',
            CanRead: true,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'ArtifactPermission',
            Reason: 'View grant',
        });

        for (const entity of [artifactEntity, convArtifactEntity]) {
            const conversation = {
                ID: `conv-${entity.ID}`,
                Name: 'Artifact review',
                UserID: author.ID,
                LinkedEntityID: entity.ID,
                LinkedEntity: entity.Name,
                LinkedRecordID: 'art-1',
                AnchorType: 'DocBlock',
                AnchorKey: 'block-7',
                AnchorMetadata: JSON.stringify({ anchorDisplayName: 'Intro Section' }),
                AnchorMetadataObject: { anchorDisplayName: 'Intro Section' },
            } as unknown as MJConversationEntity;

            const count = await DispatchConversationMentionNotifications({
                Provider: provider,
                ContextUser: author,
                ConversationID: conversation.ID,
                ConversationDetailID: `detail-${entity.ID}`,
                AuthorUserID: author.ID,
                Message: 'Review @{"type":"user","id":"user-bob","name":"Bob Recipient"}',
                Conversation: conversation,
                ResolveRecipientUserInfo: (id) => (id === recipient.ID ? recipient : null),
            });

            expect(count).toBe(1);
        }

        expect(captured).toHaveLength(2);
        for (const payload of captured) {
            expect(payload.ResourceTypeName).toBe('Artifacts');
            expect(payload.ResourceRecordID).toBe('art-1');
            expect(payload.IsAnchored).toBe(true);
            expect(payload.ExtraConfiguration).toMatchObject({
                Kind: 'Mention',
                AnchorType: 'DocBlock',
                AnchorKey: 'block-7',
            });
        }
        expect(captured[0].ExtraConfiguration?.Entity).toBe('MJ: Artifacts');
        expect(captured[1].ExtraConfiguration?.Entity).toBe('MJ: Conversation Artifacts');
    });

    it('dispatches unanchored chat mentions under Conversations with type, conversationId, and messageId', async () => {
        const captured: MentionNotificationInput[] = [];
        RegisterMentionNotificationHandler(async (payload) => {
            captured.push(payload);
            return true;
        });

        const provider = makeProvider([]);
        const author = makeUser('user-alice', 'Alice Author');
        const recipient = makeUser('user-bob', 'Bob Recipient');

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Resource Permissions') {
                    return {
                        Success: true,
                        Results: [{ ID: 'perm-1', Status: 'Approved', StartSharingAt: null, EndSharingAt: null }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const conversation = {
            ID: 'conv-chat-9',
            Name: 'Q4 Launch Chat',
            UserID: author.ID,
            LinkedEntityID: null,
            LinkedRecordID: null,
            AnchorType: null,
            AnchorKey: null,
            AnchorMetadata: null,
            AnchorMetadataObject: null,
        } as unknown as MJConversationEntity;

        const count = await DispatchConversationMentionNotifications({
            Provider: provider,
            ContextUser: author,
            ConversationID: conversation.ID,
            ConversationDetailID: 'msg-55',
            AuthorUserID: author.ID,
            Message: 'Looping in @{"type":"user","id":"user-bob","name":"Bob Recipient"}',
            Conversation: conversation,
            ResolveRecipientUserInfo: (id) => (id === recipient.ID ? recipient : null),
        });

        expect(count).toBe(1);
        expect(captured).toHaveLength(1);
        expect(captured[0].ResourceTypeName).toBe('Conversations');
        expect(captured[0].ResourceRecordID).toBe('conv-chat-9');
        expect(captured[0].IsAnchored).toBe(false);
        expect(captured[0].ExtraConfiguration).toMatchObject({
            type: 'conversation',
            conversationId: 'conv-chat-9',
            messageId: 'msg-55',
            Kind: 'Mention',
            ConversationID: 'conv-chat-9',
            ConversationDetailID: 'msg-55',
        });
    });

    it('treats AnchorType with missing LinkedEntityID as unanchored (consistent with access check)', async () => {
        const captured: MentionNotificationInput[] = [];
        RegisterMentionNotificationHandler(async (payload) => {
            captured.push(payload);
            return true;
        });

        const provider = makeProvider([]);
        const author = makeUser('user-alice', 'Alice Author');
        const recipient = makeUser('user-bob', 'Bob Recipient');

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: 'perm-1', Status: 'Approved', StartSharingAt: null, EndSharingAt: null }],
            }),
        } as unknown as RunView);

        const conversation = {
            ID: 'conv-partial-anchor',
            Name: 'Partial Anchor',
            UserID: author.ID,
            LinkedEntityID: null,
            LinkedRecordID: 'some-id',
            AnchorType: 'Field',
            AnchorKey: 'Name',
            AnchorMetadata: null,
            AnchorMetadataObject: null,
        } as unknown as MJConversationEntity;

        const count = await DispatchConversationMentionNotifications({
            Provider: provider,
            ContextUser: author,
            ConversationID: conversation.ID,
            ConversationDetailID: 'msg-partial',
            AuthorUserID: author.ID,
            Message: 'Hi @{"type":"user","id":"user-bob","name":"Bob Recipient"}',
            Conversation: conversation,
            ResolveRecipientUserInfo: (id) => (id === recipient.ID ? recipient : null),
        });

        expect(count).toBe(1);
        expect(captured[0].IsAnchored).toBe(false);
        expect(captured[0].ResourceTypeName).toBe('Conversations');
        expect(captured[0].ResourceRecordID).toBe('conv-partial-anchor');
    });

    it('skips self-mentions, diffs newly added mentions, and suppresses FLS-denied recipients', async () => {
        const captured: MentionNotificationInput[] = [];
        RegisterMentionNotificationHandler(async (payload) => {
            captured.push(payload);
            return true;
        });

        const contactsEntity = makeLinkedEntity('ent-contacts', 'Contacts', true);
        (contactsEntity.GetDeniedReadFields as ReturnType<typeof vi.fn>).mockImplementation((u: UserInfo) =>
            u.ID === 'user-intern' ? new Set(['salary']) : new Set<string>()
        );
        const provider = makeProvider([contactsEntity]);
        const author = makeUser('user-alice', 'Alice Author');
        const intern = makeUser('user-intern', 'Intern');
        const hr = makeUser('user-hr', 'HR Manager');

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: 'emp-1' }] }),
        } as unknown as RunView);

        const prevMsg = 'Hi @{"type":"user","id":"user-existing","name":"Existing"}';
        const nextMsg =
            'Hi @{"type":"user","id":"user-existing","name":"Existing"} ' +
            '@{"type":"user","id":"user-alice","name":"Alice Author"} ' +
            '@{"type":"user","id":"user-intern","name":"Intern"} ' +
            '@{"type":"user","id":"user-hr","name":"HR Manager"}';

        expect(ExtractUserMentionsFromMessage(nextMsg).map((m) => m.ID)).toEqual([
            'user-existing',
            'user-alice',
            'user-intern',
            'user-hr',
        ]);
        expect(ExtractNewlyAddedUserMentions(prevMsg, nextMsg).map((m) => m.ID)).toEqual([
            'user-alice',
            'user-intern',
            'user-hr',
        ]);

        const conversation = {
            ID: 'conv-fls',
            Name: 'Salary Thread',
            UserID: author.ID,
            LinkedEntityID: 'ent-contacts',
            LinkedEntity: 'Contacts',
            LinkedRecordID: 'emp-1',
            AnchorType: 'Field',
            AnchorKey: 'Salary',
            AnchorMetadata: null,
            AnchorMetadataObject: null,
        } as unknown as MJConversationEntity;

        const count = await DispatchConversationMentionNotifications({
            Provider: provider,
            ContextUser: author,
            ConversationID: conversation.ID,
            ConversationDetailID: 'detail-fls',
            AuthorUserID: author.ID,
            PreviousMessage: prevMsg,
            Message: nextMsg,
            Conversation: conversation,
            ResolveRecipientUserInfo: (id) => {
                if (id === intern.ID) return intern;
                if (id === hr.ID) return hr;
                return null;
            },
        });

        expect(count).toBe(1);
        expect(captured.map((c) => c.GranteeUserID)).toEqual(['user-hr']);
    });

    it('falls back to CreateShareNotification when no mention handler is registered or handler throws', async () => {
        const provider = makeProvider([]);
        const saveSpy = vi.fn().mockResolvedValue(true);
        (provider.GetEntityObject as ReturnType<typeof vi.fn>).mockImplementation(async (entityName: string) => {
            if (entityName === 'MJ: Users') {
                return { Name: 'Alice Author', Email: 'alice@example.com', Load: vi.fn().mockResolvedValue(true) };
            }
            if (entityName === 'MJ: User Notifications') {
                return { Save: saveSpy };
            }
            throw new Error(`Unexpected entity: ${entityName}`);
        });

        const basePayload: MentionNotificationInput = {
            Provider: provider,
            ContextUser: makeUser('user-alice', 'Alice Author'),
            GrantorUserID: 'user-alice',
            GranteeUserID: 'user-bob',
            ResourceTypeLabel: 'Conversation',
            ResourceRecordID: 'conv-1',
            Title: 'Mention',
            Message: 'Hello',
        };

        // No handler registered
        const fallbackOk = await CreateMentionNotification(basePayload);
        expect(fallbackOk).toBe(true);
        expect(saveSpy).toHaveBeenCalledTimes(1);

        // Handler throws → falls back cleanly
        RegisterMentionNotificationHandler(async () => {
            throw new Error('boom');
        });
        const thrownFallbackOk = await CreateMentionNotification(basePayload);
        expect(thrownFallbackOk).toBe(true);
        expect(saveSpy).toHaveBeenCalledTimes(2);
    });

    it('prefers AnchorMetadata.anchorDisplayName (then label) over raw AnchorKey in notification title', async () => {
        const captured: MentionNotificationInput[] = [];
        RegisterMentionNotificationHandler(async (payload) => {
            captured.push(payload);
            return true;
        });

        const artifactEntity = makeLinkedEntity('ent-art', 'MJ: Artifacts');
        const provider = makeProvider([artifactEntity]);
        const author = makeUser('user-sarah', 'Sarah Chen');
        const recipient = makeUser('user-amith', 'Amith Nagarajan');

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: 'art-1' }] }),
        } as unknown as RunView);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: 'art-1',
            CanRead: true,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'ArtifactPermission',
            Reason: 'View grant',
        });

        const cases = [
            { meta: { anchorDisplayName: 'Slide 1 · Pillar 2' }, expected: 'Sarah Chen mentioned you on Slide 1 · Pillar 2' },
            { meta: { label: 'Forecast · C2:C3' }, expected: 'Sarah Chen mentioned you on Forecast · C2:C3' },
            { meta: {}, expected: 'Sarah Chen mentioned you on slide-1:region-pillar-2' },
        ];

        for (let i = 0; i < cases.length; i++) {
            const conversation = {
                ID: `conv-title-${i}`,
                Name: 'Thread',
                UserID: author.ID,
                LinkedEntityID: artifactEntity.ID,
                LinkedRecordID: 'art-1',
                AnchorType: 'SlideRegion',
                AnchorKey: 'slide-1:region-pillar-2',
                AnchorMetadata: JSON.stringify(cases[i].meta),
                AnchorMetadataObject: cases[i].meta,
            } as unknown as MJConversationEntity;

            await DispatchConversationMentionNotifications({
                Provider: provider,
                ContextUser: author,
                ConversationID: conversation.ID,
                ConversationDetailID: `detail-${i}`,
                AuthorUserID: author.ID,
                Message: 'Hey @{"type":"user","id":"user-amith","name":"Amith Nagarajan"}',
                Conversation: conversation,
                ResolveRecipientUserInfo: (id) => (id === recipient.ID ? recipient : null),
            });
        }

        expect(captured.map((p) => p.Title)).toEqual(cases.map((c) => c.expected));
    });
});
