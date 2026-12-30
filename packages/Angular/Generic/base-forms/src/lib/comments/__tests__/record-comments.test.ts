import { describe, expect, it, vi } from 'vitest';
import { BaseEntity, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    COMMENT_TYPE_CODES,
    ConversationEngine,
    MJCommentEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJFieldSuggestionEntity,
    UserInfoEngine
} from '@memberjunction/core-entities';
import { NormalizeUUID } from '@memberjunction/global';
import { FormRecordCommentsCoordinatorService } from '../form-record-comments-coordinator.service';
import { MjRecordCommentsComponent } from '../record-comments.component';
import { RecordCommentsToolbarAction } from '../../toolbar/actions/record-comments-toolbar-action';
import {
    FormToolbarActionLifecycleContext,
    ResolveFormToolbarActionsForEntity
} from '../../toolbar/base-form-toolbar-action';
import { FormRecordRefreshCoordinator } from '../../form-record-refresh.coordinator';
import { CommentComposerComponent } from '../unified-comment-composer/comment-composer.component';
import { CommentComposerSubmitEvent } from '../unified-comment-composer/comment-mention-tokens';

function makeEntityInfo(deniedFields: string[] = []): EntityInfo {
    const deniedSet = new Set(deniedFields.map((f) => f.toLowerCase()));
    return {
        ID: 'E0000000-0000-0000-0000-000000000001',
        Name: 'Contacts',
        DisplayNameOrName: 'Contacts',
        FieldLevelSecurityApplies: deniedSet.size > 0,
        EffectiveReadFieldSecurityApplies: deniedSet.size > 0,
        GetDeniedReadFields: vi.fn().mockReturnValue(deniedSet),
        GetEffectiveDeniedReadFields: vi.fn().mockReturnValue(deniedSet),
        IsFieldReadableByUser: vi.fn((fieldName: string) => !deniedSet.has(fieldName.toLowerCase())),
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, DisplayNameOrName: 'ID' },
            { Name: 'Email', IsPrimaryKey: false, DisplayNameOrName: 'Email', Category: 'Contact Info' },
            { Name: 'Salary', IsPrimaryKey: false, DisplayNameOrName: 'Salary', Category: 'Compensation' }
        ]
    } as unknown as EntityInfo;
}

function makeRecord(entityInfo: EntityInfo, isSaved = true): BaseEntity {
    return {
        EntityInfo: entityInfo,
        IsSaved: isSaved,
        PrimaryKey: {
            Values: () => ['R0000000-0000-0000-0000-000000000001'],
            ToURLSegment: () => 'ID|R0000000-0000-0000-0000-000000000001',
            ToConcatenatedString: () => 'R0000000-0000-0000-0000-000000000001',
            KeyValuePairs: [{ FieldName: 'ID', Value: 'R0000000-0000-0000-0000-000000000001' }]
        },
        Fields: [
            { Name: 'ID', Value: 'R0000000-0000-0000-0000-000000000001' },
            { Name: 'Email', Value: 'alice@example.com' },
            { Name: 'Salary', Value: 150000 }
        ]
    } as unknown as BaseEntity;
}

function makeConv(overrides: Partial<MJConversationEntity>): MJConversationEntity {
    return {
        ID: overrides.ID ?? 'C0000000-0000-0000-0000-000000000001',
        Name: overrides.Name ?? 'Comment',
        LinkedEntityID: overrides.LinkedEntityID ?? 'E0000000-0000-0000-0000-000000000001',
        LinkedRecordID: overrides.LinkedRecordID ?? 'R0000000-0000-0000-0000-000000000001',
        AnchorType: overrides.AnchorType ?? 'Field',
        AnchorKey: overrides.AnchorKey ?? 'Email',
        AnchorMetadata: overrides.AnchorMetadata ?? null,
        AnchorMetadataObject: overrides.AnchorMetadataObject ?? null,
        IsResolved: overrides.IsResolved ?? false
    } as unknown as MJConversationEntity;
}

describe('FormRecordCommentsCoordinatorService', () => {
    const user = { ID: 'U0000000-0000-0000-0000-000000000001', Name: 'Alice' } as unknown as UserInfo;
    const provider = { CurrentUser: user } as unknown as IMetadataProvider;

    it('loads anchored conversations, computes field/section/group rollups, and filters FLS-denied fields', async () => {
        const entityInfo = makeEntityInfo(['Salary']);
        const record = makeRecord(entityInfo, true);
        const c1 = makeConv({
            ID: 'C1',
            AnchorType: 'Field',
            AnchorKey: 'Email',
            AnchorMetadataObject: { sectionKey: 'contactSection', groupKey: 'details' }
        });
        const c2 = makeConv({
            ID: 'C2',
            AnchorType: 'Field',
            AnchorKey: 'Salary',
            AnchorMetadataObject: { sectionKey: 'compSection', groupKey: 'details' }
        });
        const c3 = makeConv({
            ID: 'C3',
            AnchorType: 'Section',
            AnchorKey: 'contactSection',
            AnchorMetadataObject: { sectionKey: 'contactSection', groupKey: 'details' }
        });

        const loadConvSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations')
            .mockResolvedValue([c1, c2, c3]);
        const loadDetailsSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversationDetails')
            .mockResolvedValue(new Map<string, MJConversationDetailEntity[]>());
        const loadSubtypesSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredCommentsAndSuggestions')
            .mockResolvedValue({
                CommentsByConversationId: new Map<string, MJCommentEntity>(),
                SuggestionsByConversationId: new Map<string, MJFieldSuggestionEntity>(),
                CommentTypeCodeByConversationId: new Map<string, string>()
            });

        try {
            const service = new FormRecordCommentsCoordinatorService();
            const rollup = await service.LoadForRecord(record, provider);

            // Salary thread (c2) is hidden by FLS; Email (c1) and contactSection (c3) are visible
            expect(rollup.TotalOpenCount).toBe(2);
            expect(service.GetFieldOpenCommentCount('Email')).toBe(1);
            expect(service.GetFieldOpenCommentCount('Salary')).toBe(0);
            expect(service.GetSectionOpenCommentCount('contactSection', ['Email'])).toBe(2);
            expect(service.GetGroupOpenCommentCount('details', ['contactSection'])).toBe(2);
        } finally {
            loadConvSpy.mockRestore();
            loadDetailsSpy.mockRestore();
            loadSubtypesSpy.mockRestore();
        }
    });

    it('manages popover and drawer targets and emits anchor navigation requests', () => {
        const service = new FormRecordCommentsCoordinatorService();
        let navEvents = 0;
        service.NavigateToAnchor$.subscribe(() => navEvents++);

        service.OpenPopoverForTarget({
            AnchorType: 'Field',
            AnchorKey: 'Email',
            Label: 'Email'
        });
        expect(service.ActivePopoverTarget?.AnchorKey).toBe('Email');
        expect(service.IsDrawerOpen).toBe(false);

        service.SetDrawerOpen(true, service.ActivePopoverTarget);
        expect(service.IsDrawerOpen).toBe(true);
        expect(service.ActivePopoverTarget).toBeNull();
        expect(service.DrawerTargetFilter?.AnchorKey).toBe('Email');

        service.RequestNavigateToAnchor({
            AnchorType: 'Field',
            AnchorKey: 'Email',
            SectionKey: 'contactSection'
        });
        expect(navEvents).toBe(1);
    });
});

describe('RecordCommentsToolbarAction', () => {
    it('is registered with Mode both so comments work in read and edit modes', () => {
        // Ensure class decorator side-effect ran
        expect(RecordCommentsToolbarAction).toBeDefined();
        const actions = ResolveFormToolbarActionsForEntity('Contacts');
        const commentsAction = actions.find((a) => a.Metadata.Key === 'comments');
        expect(commentsAction?.Metadata.Mode).toBe('both');
    });

    it('syncs badge and active state with the form container context', () => {
        const action = new RecordCommentsToolbarAction();
        let badgeVal: string | number | null | undefined;
        let activeVal = false;
        let drawerOpen = false;
        let commentCount = 4;

        const ctx: FormToolbarActionLifecycleContext = {
            Record: makeRecord(makeEntityInfo(), true),
            EntityInfo: makeEntityInfo(),
            Provider: {} as unknown as IMetadataProvider,
            EditMode: false,
            IsDirty: false,
            IsPinned: true,
            IsVisibleOnBar: true,
            FormComponent: null,
            SetBadge: (b) => {
                badgeVal = b;
            },
            SetLoading: () => undefined,
            SetDisabled: () => undefined,
            SetActive: (a) => {
                activeVal = a;
            },
            SetRecordLinksDrawerOpen: () => undefined,
            IsRecordLinksDrawerOpen: () => false,
            SetLinksSummary: () => undefined,
            SetRecordCommentsDrawerOpen: (open) => {
                drawerOpen = open;
            },
            IsRecordCommentsDrawerOpen: () => drawerOpen,
            GetRecordCommentCount: () => commentCount,
            RequestChangeDetection: () => undefined
        };

        expect(action.IsApplicable(ctx)).toBe(true);
        action.OnPrewarm(ctx);
        expect(badgeVal).toBe(4);
        expect(activeVal).toBe(false);

        action.OnExecute(ctx);
        expect(drawerOpen).toBe(true);
        expect(activeVal).toBe(true);

        commentCount = 0;
        action.OnRecordRefreshed(ctx);
        expect(badgeVal).toBeUndefined();

        // When AllowRecordComments is false on EntityInfo, IsApplicable returns false
        const disabledEntity = makeEntityInfo();
        Object.defineProperty(disabledEntity, 'AllowRecordComments', { get: () => false });
        const disabledCtx: FormToolbarActionLifecycleContext = {
            ...ctx,
            EntityInfo: disabledEntity,
            Record: makeRecord(disabledEntity, true)
        };
        expect(action.IsApplicable(disabledCtx)).toBe(false);
    });
});

describe('MjRecordCommentsComponent', () => {
    it('formats user and agent @mentions into safe pill HTML while escaping untrusted HTML', () => {
        const comp = Object.create(MjRecordCommentsComponent.prototype) as MjRecordCommentsComponent;
        const html = comp.FormatMessageHtml(
            'Hello @{"type":"user","id":"u1","name":"Alice <Admin>"} and @{"type":"agent","id":"a1","name":"Sage"} <script>alert(1)</script>'
        );
        expect(html).toContain('mj-record-comments__mention-pill--user');
        expect(html).toContain('@Alice &lt;Admin&gt;');
        expect(html).toContain('mj-record-comments__mention-pill--agent');
        expect(html).toContain('@Sage');
        expect(html).not.toContain('<script>');
        expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    });

    it('inserts human-readable @Name into composer, tracks draft mention chips, serializes to wire tokens on submit, and parses clickable record-link segments', () => {
        const comp = Object.assign(Object.create(MjRecordCommentsComponent.prototype), {
            NewThreadMessage: 'Hey @ad',
            ReplyDrafts: new Map<string, string>(),
            SelectedMentionsByContext: new Map(),
            ActiveMentionContext: {
                Target: 'new' as const,
                Query: 'ad',
                TriggerIndex: 4,
                SelectedIndex: 0
            },
            FilteredMentionCandidates: [],
            cdr: { markForCheck: vi.fn() }
        }) as unknown as MjRecordCommentsComponent;

        const adaCandidate = {
            Type: 'user' as const,
            ID: 'D2000001-0000-4000-8000-000000000001',
            Name: 'Ada Owner',
            Subtitle: 'ada@example.com'
        };
        const sageCandidate = {
            Type: 'agent' as const,
            ID: 'A2000001-0000-4000-8000-000000000002',
            Name: 'Sage Agent'
        };

        // 1. Selecting a candidate inserts clean @Ada Owner instead of raw JSON
        comp.InsertMentionCandidate(adaCandidate, 'new');
        expect(comp.NewThreadMessage).toBe('Hey @Ada Owner ');
        expect(comp.NewThreadMessage).not.toContain('@{"type"');

        // 2. Draft mention chip is returned while @Ada Owner is in the text
        const draftMentions = comp.GetDraftMentions('new');
        expect(draftMentions).toHaveLength(1);
        expect(draftMentions[0].Name).toBe('Ada Owner');

        // Add a second mention
        comp.NewThreadMessage = 'Hey @Ada Owner and @sa';
        comp.ActiveMentionContext = {
            Target: 'new',
            Query: 'sa',
            TriggerIndex: 19,
            SelectedIndex: 0
        };
        comp.InsertMentionCandidate(sageCandidate, 'new');
        expect(comp.NewThreadMessage).toBe('Hey @Ada Owner and @Sage Agent ');
        expect(comp.GetDraftMentions('new')).toHaveLength(2);

        // 3. SerializeMentionsForWire converts @Name tokens to @{"type":...} wire format
        const wireText = comp.SerializeMentionsForWire(
            'Hey @Ada Owner and @Sage Agent please check this',
            'new'
        );
        expect(wireText).toBe(
            'Hey @{"type":"user","id":"D2000001-0000-4000-8000-000000000001","name":"Ada Owner"} and @{"type":"agent","id":"A2000001-0000-4000-8000-000000000002","name":"Sage Agent"} please check this'
        );

        // 4. ParseMessageSegments produces clickable mention segments with EntityName + ID for [mjRecordLink]
        const segments = comp.ParseMessageSegments(wireText);
        expect(segments).toEqual([
            { Kind: 'text', Text: 'Hey ' },
            {
                Kind: 'mention',
                MentionType: 'user',
                ID: 'D2000001-0000-4000-8000-000000000001',
                Name: 'Ada Owner',
                EntityName: 'MJ: Users'
            },
            { Kind: 'text', Text: ' and ' },
            {
                Kind: 'mention',
                MentionType: 'agent',
                ID: 'A2000001-0000-4000-8000-000000000002',
                Name: 'Sage Agent',
                EntityName: 'MJ: AI Agents'
            },
            { Kind: 'text', Text: ' please check this' }
        ]);

        // 5. Removing a draft mention chip strips @Ada Owner from composer text
        comp.RemoveDraftMention(adaCandidate, 'new');
        expect(comp.NewThreadMessage).not.toContain('@Ada Owner');
        expect(comp.GetDraftMentions('new')).toHaveLength(1);
    });

    it('detects when a field value has changed since the comment quotedValue snapshot', async () => {
        const entityInfo = makeEntityInfo();
        const record = makeRecord(entityInfo, true);
        const c1 = makeConv({
            ID: 'C1',
            AnchorType: 'Field',
            AnchorKey: 'Email',
            AnchorMetadataObject: {
                fieldName: 'Email',
                quotedValue: 'old-email@example.com',
                restrictedFields: ['Salary']
            }
        });

        const loadConvSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations')
            .mockResolvedValue([c1]);
        const loadDetailsSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversationDetails')
            .mockResolvedValue(new Map<string, MJConversationDetailEntity[]>());
        const loadSubtypesSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredCommentsAndSuggestions')
            .mockResolvedValue({
                CommentsByConversationId: new Map<string, MJCommentEntity>(),
                SuggestionsByConversationId: new Map<string, MJFieldSuggestionEntity>(),
                CommentTypeCodeByConversationId: new Map<string, string>()
            });

        try {
            const coordinator = new FormRecordCommentsCoordinatorService();
            await coordinator.LoadForRecord(record, { CurrentUser: { ID: 'u1' } } as unknown as IMetadataProvider);

            const comp = Object.assign(Object.create(MjRecordCommentsComponent.prototype), {
                Coordinator: coordinator,
                Record: record,
                Mode: 'drawer' as const
            }) as MjRecordCommentsComponent;

            const threads = comp.VisibleThreads;
            expect(threads).toHaveLength(1);
            expect(threads[0].QuotedValue).toBe('old-email@example.com');
            expect(threads[0].CurrentLiveValue).toBe('alice@example.com');
            expect(threads[0].HasValueChangedSinceComment).toBe(true);
            expect(threads[0].RestrictedFields).toEqual(['Salary']);
        } finally {
            loadConvSpy.mockRestore();
            loadDetailsSpy.mockRestore();
            loadSubtypesSpy.mockRestore();
        }
    });

    it('suppresses Enter submission during IME composition and submits cleanly after composition', () => {
        const submitSpy = vi.fn().mockResolvedValue(undefined);
        const comp = Object.assign(Object.create(MjRecordCommentsComponent.prototype), {
            ActiveMentionContext: null,
            FilteredMentionCandidates: [],
            lastCompositionEndAt: null,
            OnSubmitNewThread: submitSpy,
            cdr: { markForCheck: vi.fn() }
        }) as unknown as MjRecordCommentsComponent;

        // 1. Enter while IME is composing -> must NOT submit
        comp.OnComposerKeydown(
            {
                key: 'Enter',
                isComposing: true,
                keyCode: 229,
                shiftKey: false,
                metaKey: false,
                ctrlKey: false,
                altKey: false,
                timeStamp: 1000,
                preventDefault: vi.fn()
            } as unknown as KeyboardEvent,
            'new'
        );
        expect(submitSpy).not.toHaveBeenCalled();

        // 2. Safari quirk: compositionend fires <50ms before keydown Enter -> must NOT submit
        comp.OnComposerCompositionEnd({ timeStamp: 2000 } as unknown as CompositionEvent);
        comp.OnComposerKeydown(
            {
                key: 'Enter',
                isComposing: false,
                keyCode: 13,
                shiftKey: false,
                metaKey: false,
                ctrlKey: false,
                altKey: false,
                timeStamp: 2020,
                preventDefault: vi.fn()
            } as unknown as KeyboardEvent,
            'new'
        );
        expect(submitSpy).not.toHaveBeenCalled();

        // 3. Standard Enter well after composition -> submits
        comp.OnComposerKeydown(
            {
                key: 'Enter',
                isComposing: false,
                keyCode: 13,
                shiftKey: false,
                metaKey: false,
                ctrlKey: false,
                altKey: false,
                timeStamp: 2500,
                preventDefault: vi.fn()
            } as unknown as KeyboardEvent,
            'new'
        );
        expect(submitSpy).toHaveBeenCalledOnce();
    });

    it('groups visible threads by section/category in GroupedVisibleThreads and supports expanding popover size', async () => {
        const entityInfo = makeEntityInfo();
        const record = makeRecord(entityInfo, true);
        const cField = makeConv({
            ID: 'C-FIELD',
            AnchorType: 'Field',
            AnchorKey: 'Email',
            AnchorMetadataObject: { fieldName: 'Email' }
        });
        const cSection = makeConv({
            ID: 'C-SEC',
            AnchorType: 'Section',
            AnchorKey: 'systemMetadata',
            AnchorMetadataObject: { sectionKey: 'systemMetadata', anchorDisplayName: 'System Metadata' }
        });
        const cRecord = makeConv({
            ID: 'C-REC',
            AnchorType: 'Record',
            AnchorKey: null,
            AnchorMetadataObject: {}
        });

        const loadConvSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations')
            .mockResolvedValue([cField, cSection, cRecord]);
        const loadDetailsSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversationDetails')
            .mockResolvedValue(new Map<string, MJConversationDetailEntity[]>());
        const loadSubtypesSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredCommentsAndSuggestions')
            .mockResolvedValue({
                CommentsByConversationId: new Map<string, MJCommentEntity>(),
                SuggestionsByConversationId: new Map<string, MJFieldSuggestionEntity>(),
                CommentTypeCodeByConversationId: new Map<string, string>()
            });

        try {
            const coordinator = new FormRecordCommentsCoordinatorService();
            await coordinator.LoadForRecord(record, { CurrentUser: { ID: 'u1' } } as unknown as IMetadataProvider);

            const comp = Object.assign(Object.create(MjRecordCommentsComponent.prototype), {
                Coordinator: coordinator,
                Record: record,
                Mode: 'drawer' as const,
                IsPopoverExpanded: false,
                cdr: { markForCheck: vi.fn() }
            }) as MjRecordCommentsComponent;

            const groups = comp.GroupedVisibleThreads;
            expect(groups).toHaveLength(3);
            expect(groups[0].GroupTitle).toBe('Contact Info');
            expect(groups[1].GroupTitle).toBe('System Metadata');
            expect(groups[2].GroupTitle).toBe('General Record Comments');

            expect(comp.PopoverStyle.width).toBe('400px');
            comp.OnTogglePopoverExpand();
            expect(comp.IsPopoverExpanded).toBe(true);
            expect(comp.PopoverStyle.width).toBe('560px');
        } finally {
            loadConvSpy.mockRestore();
            loadDetailsSpy.mockRestore();
            loadSubtypesSpy.mockRestore();
        }
    });

    it('persists drawer width to UserInfoEngine (MJ_CommentsPanel_Width) and emits WidthChanged', () => {
        const setSettingSpy = vi
            .spyOn(UserInfoEngine.Instance, 'SetSettingDebounced')
            .mockResolvedValue(undefined);
        const getSettingSpy = vi
            .spyOn(UserInfoEngine.Instance, 'GetSetting')
            .mockReturnValue('480');

        try {
            const emittedWidths: number[] = [];
            const comp = Object.assign(Object.create(MjRecordCommentsComponent.prototype), {
                Mode: 'drawer' as const,
                WidthPx: 380,
                WidthChanged: { emit: (w: number) => emittedWidths.push(w) },
                cdr: { markForCheck: vi.fn() }
            }) as unknown as MjRecordCommentsComponent;

            comp.PersistDrawerWidth(512);
            expect(comp.WidthPx).toBe(512);
            expect(comp.EffectiveDrawerWidthPx).toBe(512);
            expect(emittedWidths).toEqual([512]);
            expect(setSettingSpy).toHaveBeenCalledWith('MJ_CommentsPanel_Width', '512');
        } finally {
            setSettingSpy.mockRestore();
            getSettingSpy.mockRestore();
        }
    });

    it('computes per-type field badge counts, filters threads by type, resolves FieldSuggestionCardComponent UIDriverClass, and expands Discuss composer on demand', async () => {
        const entityInfo = makeEntityInfo();
        const record = makeRecord(entityInfo, true);
        const noteId = 'C0000000-0000-0000-0000-000000000010';
        const suggId = 'C0000000-0000-0000-0000-000000000020';

        const cNote = makeConv({
            ID: noteId,
            AnchorType: 'Field',
            AnchorKey: 'Email',
            AnchorMetadataObject: { fieldName: 'Email' }
        });
        const cSuggestion = makeConv({
            ID: suggId,
            AnchorType: 'Field',
            AnchorKey: 'Email',
            AnchorMetadataObject: { fieldName: 'Email' }
        });

        const suggestionEntity = {
            ID: suggId,
            AnchorKey: 'Email',
            SuggestedValue: 'updated@example.com',
            Confidence: 0.91,
            Source: 'Agent',
            Outcome: null
        } as unknown as MJFieldSuggestionEntity;

        const loadConvSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations')
            .mockResolvedValue([cNote, cSuggestion]);
        const loadDetailsSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversationDetails')
            .mockResolvedValue(new Map<string, MJConversationDetailEntity[]>());
        const loadSubtypesSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredCommentsAndSuggestions')
            .mockResolvedValue({
                CommentsByConversationId: new Map<string, MJCommentEntity>(),
                SuggestionsByConversationId: new Map<string, MJFieldSuggestionEntity>([
                    [NormalizeUUID(suggId), suggestionEntity]
                ]),
                CommentTypeCodeByConversationId: new Map<string, string>([
                    [NormalizeUUID(noteId), COMMENT_TYPE_CODES.COMMENT],
                    [NormalizeUUID(suggId), COMMENT_TYPE_CODES.FIELD_SUGGESTION]
                ])
            });

        try {
            const coordinator = new FormRecordCommentsCoordinatorService();
            await coordinator.LoadForRecord(record, { CurrentUser: { ID: 'u1' } } as unknown as IMetadataProvider);

            // Per-type field badge counts
            expect(coordinator.GetFieldOpenCommentCount('Email')).toBe(2);
            expect(coordinator.GetFieldOpenNoteCount('Email')).toBe(1);
            expect(coordinator.GetFieldOpenSuggestionCount('Email')).toBe(1);
            expect(coordinator.GetFieldOpenCountByType('Email').get(COMMENT_TYPE_CODES.COMMENT)).toBe(1);
            expect(coordinator.GetFieldOpenCountByType('Email').get(COMMENT_TYPE_CODES.FIELD_SUGGESTION)).toBe(1);

            const comp = Object.assign(Object.create(MjRecordCommentsComponent.prototype), {
                Coordinator: coordinator,
                Record: record,
                Mode: 'drawer' as const,
                ReplyDraftByConversationId: new Map<string, string>(),
                ExpandedDiscussionIds: new Set<string>(),
                cdr: { markForCheck: vi.fn() }
            }) as unknown as MjRecordCommentsComponent;

            // AvailableTypeFilters shows All (2), Notes (1), Suggestions (1)
            const filters = comp.AvailableTypeFilters;
            expect(filters.find((f) => f.Code === 'all')?.Count).toBe(2);
            expect(filters.find((f) => f.Code === COMMENT_TYPE_CODES.COMMENT)?.Count).toBe(1);
            expect(filters.find((f) => f.Code === COMMENT_TYPE_CODES.FIELD_SUGGESTION)?.Count).toBe(1);

            // Filter by FIELD_SUGGESTION
            comp.OnTypeFilterChange(COMMENT_TYPE_CODES.FIELD_SUGGESTION);
            const suggestionThreads = comp.VisibleThreads;
            expect(suggestionThreads).toHaveLength(1);
            expect(suggestionThreads[0].IsFieldSuggestion).toBe(true);
            expect(suggestionThreads[0].UIDriverClass).toBe('FieldSuggestionCardComponent');
            expect(suggestionThreads[0].FieldSuggestion?.SuggestedValue).toBe('updated@example.com');
            // Reply composer stays tucked until Discuss is clicked on a message-less suggestion
            expect(suggestionThreads[0].ShowReplyComposer).toBe(false);

            comp.OnDiscussThread(suggId);
            expect(comp.VisibleThreads[0].ShowReplyComposer).toBe(true);

            // Filter by COMMENT
            comp.OnTypeFilterChange(COMMENT_TYPE_CODES.COMMENT);
            const noteThreads = comp.VisibleThreads;
            expect(noteThreads).toHaveLength(1);
            expect(noteThreads[0].IsFieldSuggestion).toBe(false);
            expect(noteThreads[0].UIDriverClass).toBeNull();
            expect(noteThreads[0].ShowReplyComposer).toBe(true);
        } finally {
            loadConvSpy.mockRestore();
            loadDetailsSpy.mockRestore();
            loadSubtypesSpy.mockRestore();
        }
    });

    it('accepts and rejects field suggestions through Coordinator, reloading the open record and broadcasting FormRecordRefreshCoordinator updates', async () => {
        const entityInfo = makeEntityInfo();
        const innerLoadSpy = vi.fn().mockResolvedValue(true);
        const record = Object.assign(makeRecord(entityInfo, true), {
            Dirty: false,
            InnerLoad: innerLoadSpy
        }) as unknown as BaseEntity;

        const suggId = 'C0000000-0000-0000-0000-000000000099';
        const acceptedSuggestion = {
            ID: suggId,
            AnchorKey: 'Email',
            SuggestedValue: 'accepted@example.com',
            Outcome: 'Accepted'
        } as unknown as MJFieldSuggestionEntity;
        const rejectedSuggestion = {
            ID: suggId,
            AnchorKey: 'Email',
            SuggestedValue: 'accepted@example.com',
            Outcome: 'Rejected'
        } as unknown as MJFieldSuggestionEntity;

        const acceptSpy = vi
            .spyOn(ConversationEngine.Instance, 'AcceptFieldSuggestion')
            .mockResolvedValue(acceptedSuggestion);
        const rejectSpy = vi
            .spyOn(ConversationEngine.Instance, 'RejectFieldSuggestion')
            .mockResolvedValue(rejectedSuggestion);
        const loadConvSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations')
            .mockResolvedValue([]);
        const loadDetailsSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversationDetails')
            .mockResolvedValue(new Map());
        const loadSubtypesSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredCommentsAndSuggestions')
            .mockResolvedValue({
                CommentsByConversationId: new Map(),
                SuggestionsByConversationId: new Map(),
                CommentTypeCodeByConversationId: new Map()
            });

        try {
            const refreshCoordinator = new FormRecordRefreshCoordinator();
            const remoteUpdates: string[][] = [];
            refreshCoordinator.RemoteUpdated$.subscribe((evt) => {
                remoteUpdates.push(Array.from(evt.changedFieldNames));
            });

            const coordinator = new FormRecordCommentsCoordinatorService();
            coordinator.BindRefreshCoordinator(refreshCoordinator);
            const provider = { CurrentUser: { ID: 'u1', Name: 'Alice' } } as unknown as IMetadataProvider;
            coordinator.BindRecord(record, provider);

            const accepted = await coordinator.AcceptFieldSuggestion(suggId);
            expect(accepted?.Outcome).toBe('Accepted');
            expect(acceptSpy).toHaveBeenCalledOnce();
            expect(innerLoadSpy).toHaveBeenCalledOnce();
            expect(remoteUpdates).toHaveLength(1);
            expect(remoteUpdates[0]).toContain('Email');

            const rejected = await coordinator.RejectFieldSuggestion(suggId);
            expect(rejected?.Outcome).toBe('Rejected');
            expect(rejectSpy).toHaveBeenCalledOnce();
        } finally {
            acceptSpy.mockRestore();
            rejectSpy.mockRestore();
            loadConvSpy.mockRestore();
            loadDetailsSpy.mockRestore();
            loadSubtypesSpy.mockRestore();
        }
    });

    it('fails closed without misclassifying suggestions as plain notes when LoadAnchoredCommentsAndSuggestions rejects', async () => {
        const entityInfo = makeEntityInfo();
        const record = makeRecord(entityInfo, true);
        const cSugg = makeConv({
            ID: 'C0000000-0000-0000-0000-000000000081',
            AnchorType: 'Field',
            AnchorKey: 'Email'
        });

        const loadConvSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations')
            .mockResolvedValue([cSugg]);
        const loadDetailsSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversationDetails')
            .mockResolvedValue(new Map<string, MJConversationDetailEntity[]>());
        const loadSubtypesSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredCommentsAndSuggestions')
            .mockRejectedValue(new Error('Subtype view query failed'));

        try {
            const coordinator = new FormRecordCommentsCoordinatorService();
            const provider = { CurrentUser: { ID: 'u1', Name: 'Alice' } } as Partial<IMetadataProvider> as IMetadataProvider;
            const rollup = await coordinator.LoadForRecord(record, provider);

            // Must NOT mark IsLoaded=true or expose cSugg as a plain note with OpenNoteCount=1
            expect(coordinator.IsLoaded).toBe(false);
            expect(coordinator.Conversations).toHaveLength(0);
            expect(rollup.OpenNoteCount).toBe(0);
        } finally {
            loadConvSpy.mockRestore();
            loadDetailsSpy.mockRestore();
            loadSubtypesSpy.mockRestore();
        }
    });

    it('preserves optimistic Accepted/Superseded state when post-accept reload fails and skips InnerLoad/NotifyRemoteUpdate when record is Dirty', async () => {
        const entityInfo = makeEntityInfo();
        const innerLoadSpy = vi.fn().mockRejectedValue(new Error('Network glitch during InnerLoad'));
        const cleanRecord = Object.assign(makeRecord(entityInfo, true), {
            Dirty: false,
            InnerLoad: innerLoadSpy
        }) as BaseEntity;

        const sugg1Id = 'C0000000-0000-0000-0000-000000000091';
        const sugg2Id = 'C0000000-0000-0000-0000-000000000092';
        const conv1 = makeConv({ ID: sugg1Id, AnchorType: 'Field', AnchorKey: 'Email', IsResolved: false });
        const conv2 = makeConv({ ID: sugg2Id, AnchorType: 'Field', AnchorKey: 'Email', IsResolved: false });
        const pending1 = {
            ID: sugg1Id,
            AnchorKey: 'Email',
            SuggestedValue: 'first@example.com',
            Outcome: null
        } as Partial<MJFieldSuggestionEntity> as MJFieldSuggestionEntity;
        const pending2 = {
            ID: sugg2Id,
            AnchorKey: 'Email',
            SuggestedValue: 'second@example.com',
            Outcome: null
        } as Partial<MJFieldSuggestionEntity> as MJFieldSuggestionEntity;
        const accepted1 = {
            ID: sugg1Id,
            AnchorKey: 'Email',
            SuggestedValue: 'first@example.com',
            Outcome: 'Accepted'
        } as Partial<MJFieldSuggestionEntity> as MJFieldSuggestionEntity;

        const loadConvSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations')
            .mockResolvedValueOnce([conv1, conv2])
            .mockRejectedValueOnce(new Error('Refresh comments failed'));
        const loadDetailsSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversationDetails')
            .mockResolvedValue(new Map());
        const loadSubtypesSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredCommentsAndSuggestions')
            .mockResolvedValue({
                CommentsByConversationId: new Map(),
                SuggestionsByConversationId: new Map([
                    [NormalizeUUID(sugg1Id), pending1],
                    [NormalizeUUID(sugg2Id), pending2]
                ]),
                CommentTypeCodeByConversationId: new Map([
                    [NormalizeUUID(sugg1Id), COMMENT_TYPE_CODES.FIELD_SUGGESTION],
                    [NormalizeUUID(sugg2Id), COMMENT_TYPE_CODES.FIELD_SUGGESTION]
                ])
            });
        const acceptSpy = vi
            .spyOn(ConversationEngine.Instance, 'AcceptFieldSuggestion')
            .mockResolvedValue(accepted1);

        try {
            const refreshCoordinator = new FormRecordRefreshCoordinator();
            let remoteUpdateCount = 0;
            refreshCoordinator.RemoteUpdated$.subscribe(() => remoteUpdateCount++);

            const coordinator = new FormRecordCommentsCoordinatorService();
            coordinator.BindRefreshCoordinator(refreshCoordinator);
            const provider = {
                CurrentUser: { ID: 'U0000000-0000-0000-0000-000000000001', Name: 'Alice' } as Partial<UserInfo> as UserInfo
            } as Partial<IMetadataProvider> as IMetadataProvider;

            await coordinator.LoadForRecord(cleanRecord, provider);
            expect(coordinator.GetFieldOpenSuggestionCount('Email')).toBe(2);

            // 1. Accept succeeds and updates optimistic state even though InnerLoad AND refresh LoadForRecord fail
            const res = await coordinator.AcceptFieldSuggestion(sugg1Id);
            expect(res?.Outcome).toBe('Accepted');
            expect(coordinator.SuggestionsByConversationId.get(NormalizeUUID(sugg1Id))?.Outcome).toBe('Accepted');
            expect(coordinator.SuggestionsByConversationId.get(NormalizeUUID(sugg2Id))?.Outcome).toBe('Superseded');
            expect(coordinator.GetFieldOpenSuggestionCount('Email')).toBe(0);
            expect(remoteUpdateCount).toBe(0);

            // 2. When activeRecord.Dirty === true, AcceptFieldSuggestion must NOT call InnerLoad or clobber dirty edits
            const dirtyInnerLoadSpy = vi.fn().mockResolvedValue(true);
            const dirtyRecord = Object.assign(makeRecord(entityInfo, true), {
                Dirty: true,
                InnerLoad: dirtyInnerLoadSpy
            }) as BaseEntity;
            coordinator.BindRecord(dirtyRecord, provider);
            await coordinator.AcceptFieldSuggestion(sugg1Id);
            expect(dirtyInnerLoadSpy).not.toHaveBeenCalled();
            expect(remoteUpdateCount).toBe(0);
        } finally {
            acceptSpy.mockRestore();
            loadConvSpy.mockRestore();
            loadDetailsSpy.mockRestore();
            loadSubtypesSpy.mockRestore();
        }
    });

    it('OpenAndFocusDeepLink opens the drawer, clears restrictive filters for resolved/suggestion threads, and emits anchor navigation', async () => {
        const user = { ID: 'U0000000-0000-0000-0000-000000000001', Name: 'Alice' } as unknown as UserInfo;
        const provider = { CurrentUser: user } as unknown as IMetadataProvider;
        const entityInfo = makeEntityInfo();
        const record = makeRecord(entityInfo, true);
        const resolvedConvId = 'C0000000-0000-0000-0000-000000000777';
        const resolvedConv = makeConv({
            ID: resolvedConvId,
            AnchorType: 'Field',
            AnchorKey: 'Email',
            IsResolved: true,
            AnchorMetadataObject: { fieldName: 'Email', sectionKey: 'contactSection' }
        });
        const suggestion = {
            ID: 'S0000000-0000-0000-0000-000000000777',
            AnchorKey: 'Email',
            SuggestedValue: 'updated@example.com',
            Outcome: null
        } as unknown as MJFieldSuggestionEntity;

        const loadConvSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations')
            .mockResolvedValue([resolvedConv]);
        const loadDetailsSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversationDetails')
            .mockResolvedValue(new Map<string, MJConversationDetailEntity[]>());
        const loadSubtypesSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredCommentsAndSuggestions')
            .mockResolvedValue({
                CommentsByConversationId: new Map<string, MJCommentEntity>(),
                SuggestionsByConversationId: new Map<string, MJFieldSuggestionEntity>([
                    [NormalizeUUID(resolvedConvId), suggestion]
                ]),
                CommentTypeCodeByConversationId: new Map<string, string>([
                    [NormalizeUUID(resolvedConvId), COMMENT_TYPE_CODES.FIELD_SUGGESTION]
                ])
            });

        try {
            const service = new FormRecordCommentsCoordinatorService();
            await service.LoadForRecord(record, provider);

            service.SetDrawerStatusFilter('open');
            service.SetDrawerTypeFilter(COMMENT_TYPE_CODES.COMMENT);

            const navEvents: unknown[] = [];
            service.NavigateToAnchor$.subscribe((req) => navEvents.push(req));

            service.OpenAndFocusDeepLink({
                SuggestionID: suggestion.ID,
                ConversationDetailID: 'D0000000-0000-0000-0000-000000000777'
            });

            expect(service.IsDrawerOpen).toBe(true);
            expect(service.DrawerStatusFilter).toBe('all');
            expect(service.DrawerTypeFilter).toBe('all');
            expect(service.ActiveThreadID).toBe(resolvedConvId);
            expect(service.ActiveMessageID).toBe('D0000000-0000-0000-0000-000000000777');
            expect(navEvents).toHaveLength(1);
            expect(navEvents[0]).toMatchObject({
                AnchorType: 'Field',
                AnchorKey: 'Email',
                ConversationID: resolvedConvId,
                ConversationDetailID: 'D0000000-0000-0000-0000-000000000777'
            });
        } finally {
            loadConvSpy.mockRestore();
            loadDetailsSpy.mockRestore();
            loadSubtypesSpy.mockRestore();
        }
    });

    it('CommentComposerComponent separates @User and @Agent mentions on submit', () => {
        const composer = Object.assign(Object.create(CommentComposerComponent.prototype), {
            _draftText: 'Looping in @Alice Smith and @Sage to check this',
            SelectedAgentMode: 'suggest',
            Disabled: false,
            allCandidates: [],
            candidateKeys: new Set<string>(),
            selectedMentionsByKey: new Map([
                ['user:u1', { Type: 'user', ID: 'u1', Name: 'Alice Smith' }],
                ['agent:a1', { Type: 'agent', ID: 'a1', Name: 'Sage' }]
            ]),
            Submitted: { emit: vi.fn() }
        }) as unknown as CommentComposerComponent;

        composer.OnSubmit();

        const emitMock = composer.Submitted.emit as ReturnType<typeof vi.fn>;
        expect(emitMock).toHaveBeenCalledTimes(1);
        const payload = emitMock.mock.calls[0][0] as CommentComposerSubmitEvent;
        expect(payload.UserMentions).toEqual([{ Type: 'user', ID: 'u1', Name: 'Alice Smith' }]);
        expect(payload.AgentMentions).toEqual([{ Type: 'agent', ID: 'a1', Name: 'Sage' }]);
        expect(payload.AgentMode).toBe('suggest');
        expect(payload.PlainText).toBe('Looping in @Alice Smith and @Sage to check this');
    });

    it('FormatAuthorName and FormatAuthorInitials display the real Agent name when Role is AI', () => {
        const comp = Object.assign(Object.create(MjRecordCommentsComponent.prototype), {
            Coordinator: {
                GetWorkingAgentName: (convId: string) => (convId === 'conv-working' ? 'Researcher Agent' : null)
            }
        }) as unknown as MjRecordCommentsComponent;

        const sageReply = {
            Role: 'AI',
            Agent: 'Sage',
            ConversationID: 'conv-1',
            User: null
        } as unknown as MJConversationDetailEntity;
        expect(comp.FormatAuthorName(sageReply)).toBe('Sage');
        expect(comp.FormatAuthorInitials(sageReply)).toBe('SA');

        const workingFallback = {
            Role: 'AI',
            Agent: null,
            ConversationID: 'conv-working',
            User: null
        } as unknown as MJConversationDetailEntity;
        expect(comp.FormatAuthorName(workingFallback)).toBe('Researcher Agent');
        expect(comp.FormatAuthorInitials(workingFallback)).toBe('AI');

        const anonAi = {
            Role: 'AI',
            Agent: null,
            ConversationID: 'conv-anon',
            User: null
        } as unknown as MJConversationDetailEntity;
        expect(comp.FormatAuthorName(anonAi)).toBe('AI Assistant');
        expect(comp.FormatAuthorInitials(anonAi)).toBe('AI');

        const humanMsg = {
            Role: 'User',
            Agent: null,
            ConversationID: 'conv-1',
            User: 'Sarah Chen'
        } as unknown as MJConversationDetailEntity;
        expect(comp.FormatAuthorName(humanMsg)).toBe('Sarah Chen');
        expect(comp.FormatAuthorInitials(humanMsg)).toBe('SC');
    });
});

describe('FormRecordCommentsCoordinatorService async record-switch safety', () => {
    const user = { ID: 'U0000000-0000-0000-0000-000000000001', Name: 'Alice' } as unknown as UserInfo;
    const provider = { CurrentUser: user } as unknown as IMetadataProvider;

    function makeRecordWithId(entityInfo: EntityInfo, id: string, isSaved = true): BaseEntity {
        return {
            EntityInfo: entityInfo,
            IsSaved: isSaved,
            Dirty: false,
            PrimaryKey: {
                Values: () => [id],
                ToURLSegment: () => `ID|${id}`,
                ToConcatenatedString: () => id,
                KeyValuePairs: [{ FieldName: 'ID', Value: id }]
            },
            Fields: [
                { Name: 'ID', Value: id },
                { Name: 'Email', Value: 'alice@example.com' }
            ]
        } as unknown as BaseEntity;
    }

    it('resets IsLoading and invalidates stale in-flight load when BindRecord switches to another record', async () => {
        const entityInfo = makeEntityInfo();
        const recordA = makeRecordWithId(entityInfo, 'R0000000-0000-0000-0000-00000000000A', true);
        const recordB = makeRecordWithId(entityInfo, 'R0000000-0000-0000-0000-00000000000B', true);
        const convA = makeConv({
            ID: 'CA000000-0000-0000-0000-000000000001',
            LinkedRecordID: 'R0000000-0000-0000-0000-00000000000A',
            AnchorKey: 'Email'
        });
        const convB = makeConv({
            ID: 'CB000000-0000-0000-0000-000000000001',
            LinkedRecordID: 'R0000000-0000-0000-0000-00000000000B',
            AnchorKey: 'Email'
        });

        let resolveLoadA!: (convs: MJConversationEntity[]) => void;
        const loadConvSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations')
            .mockImplementationOnce(
                () =>
                    new Promise<MJConversationEntity[]>((resolve) => {
                        resolveLoadA = resolve;
                    })
            )
            .mockResolvedValueOnce([convB]);

        const loadDetailsSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversationDetails')
            .mockResolvedValue(new Map<string, MJConversationDetailEntity[]>());
        const loadSubtypesSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredCommentsAndSuggestions')
            .mockResolvedValue({
                CommentsByConversationId: new Map<string, MJCommentEntity>(),
                SuggestionsByConversationId: new Map<string, MJFieldSuggestionEntity>(),
                CommentTypeCodeByConversationId: new Map<string, string>()
            });

        try {
            const service = new FormRecordCommentsCoordinatorService();
            const loadA = service.LoadForRecord(recordA, provider);
            expect(service.IsLoading).toBe(true);

            // Switch to Record B while Record A's load is still in flight
            service.BindRecord(recordB, provider);
            expect(service.IsLoading).toBe(false);
            expect(service.IsLoaded).toBe(false);

            // Opening popover on Record B must NOT be blocked by stale _isLoading=true
            service.OpenPopoverForTarget({ AnchorType: 'Field', AnchorKey: 'Email', Label: 'Email' });
            expect(loadConvSpy).toHaveBeenCalledTimes(2);

            // Wait for Record B's load to finish
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();

            // Now stale Record A resolves — must NOT overwrite Record B's state
            resolveLoadA([convA]);
            await loadA;

            expect(service.Conversations.map((c) => c.ID)).toEqual([convB.ID]);
            expect(service.IsLoading).toBe(false);
        } finally {
            loadConvSpy.mockRestore();
            loadDetailsSpy.mockRestore();
            loadSubtypesSpy.mockRestore();
        }
    });

    it('invalidates stale in-flight load when LoadForRecord short-circuits on an unsaved record', async () => {
        const entityInfo = makeEntityInfo();
        const recordA = makeRecordWithId(entityInfo, 'R0000000-0000-0000-0000-00000000000A', true);
        const unsaved = makeRecordWithId(entityInfo, '', false);
        const convA = makeConv({
            ID: 'CA000000-0000-0000-0000-000000000002',
            LinkedRecordID: 'R0000000-0000-0000-0000-00000000000A'
        });

        let resolveLoadA!: (convs: MJConversationEntity[]) => void;
        const loadConvSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversations')
            .mockImplementationOnce(
                () =>
                    new Promise<MJConversationEntity[]>((resolve) => {
                        resolveLoadA = resolve;
                    })
            );
        const loadDetailsSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredConversationDetails')
            .mockResolvedValue(new Map<string, MJConversationDetailEntity[]>());
        const loadSubtypesSpy = vi
            .spyOn(ConversationEngine.Instance, 'LoadAnchoredCommentsAndSuggestions')
            .mockResolvedValue({
                CommentsByConversationId: new Map<string, MJCommentEntity>(),
                SuggestionsByConversationId: new Map<string, MJFieldSuggestionEntity>(),
                CommentTypeCodeByConversationId: new Map<string, string>()
            });

        try {
            const service = new FormRecordCommentsCoordinatorService();
            const loadA = service.LoadForRecord(recordA, provider);
            expect(service.IsLoading).toBe(true);

            // Short-circuit on unsaved record
            await service.LoadForRecord(unsaved, provider);
            expect(service.IsLoading).toBe(false);
            expect(service.Conversations).toHaveLength(0);

            // Stale Record A resolves — must NOT leak onto unsaved record
            resolveLoadA([convA]);
            await loadA;

            expect(service.Conversations).toHaveLength(0);
            expect(service.IsLoaded).toBe(false);
            expect(service.IsLoading).toBe(false);
        } finally {
            loadConvSpy.mockRestore();
            loadDetailsSpy.mockRestore();
            loadSubtypesSpy.mockRestore();
        }
    });

    it('does not mutate coordinator state when bound record changes during StartAnchoredThread, PostReply, ToggleResolved, or suggestion actions', async () => {
        const entityInfo = makeEntityInfo();
        const recordA = makeRecordWithId(entityInfo, 'R0000000-0000-0000-0000-00000000000A', true);
        const recordB = makeRecordWithId(entityInfo, 'R0000000-0000-0000-0000-00000000000B', true);
        const convA = makeConv({
            ID: 'CA000000-0000-0000-0000-000000000003',
            LinkedRecordID: 'R0000000-0000-0000-0000-00000000000A'
        });

        let resolveCreate!: (val: { Conversation: MJConversationEntity; InitialDetail: MJConversationDetailEntity | null }) => void;
        const createSpy = vi
            .spyOn(ConversationEngine.Instance, 'CreateAnchoredConversation')
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        resolveCreate = resolve;
                    })
            );

        try {
            const service = new FormRecordCommentsCoordinatorService();
            service.BindRecord(recordA, provider);

            const createPromise = service.StartAnchoredThread({
                AnchorType: 'Field',
                AnchorKey: 'Email',
                Message: 'Thread on A'
            });

            // Switch to Record B before CreateAnchoredConversation resolves
            service.BindRecord(recordB, provider);

            resolveCreate({
                Conversation: convA,
                InitialDetail: { ID: 'D1', ConversationID: convA.ID, Message: 'Thread on A' } as unknown as MJConversationDetailEntity
            });
            await createPromise;

            // Record A's newly created thread MUST NOT leak into Record B's conversations
            expect(service.Conversations).toHaveLength(0);
            expect(service.GetDetailsForConversation(convA.ID)).toHaveLength(0);

            // Also verify PostReply, ToggleResolved, AcceptFieldSuggestion, RejectFieldSuggestion, and UndoFieldSuggestion
            let resolveSaveReply!: (ok: boolean) => void;
            const replyProvider = {
                CurrentUser: user,
                GetEntityObject: vi.fn().mockResolvedValue({
                    NewRecord: vi.fn(),
                    Save: vi.fn(() => new Promise<boolean>((resolve) => { resolveSaveReply = resolve; }))
                })
            } as unknown as IMetadataProvider;
            service.BindRecord(recordA, replyProvider);
            const replyPromise = service.PostReply(convA.ID, 'Reply on A');
            await Promise.resolve();
            service.BindRecord(recordB, replyProvider);
            resolveSaveReply(true);
            await replyPromise;
            expect(service.GetDetailsForConversation(convA.ID)).toHaveLength(0);

            let resolveToggle!: (c: MJConversationEntity) => void;
            const toggleSpy = vi
                .spyOn(ConversationEngine.Instance, 'SetConversationResolved')
                .mockImplementationOnce(() => new Promise((resolve) => { resolveToggle = resolve; }));
            service.BindRecord(recordA, provider);
            const togglePromise = service.ToggleResolved(convA.ID, true);
            service.BindRecord(recordB, provider);
            resolveToggle(makeConv({ ID: convA.ID, IsResolved: true }));
            await togglePromise;
            expect(service.Conversations).toHaveLength(0);
            toggleSpy.mockRestore();

            let resolveAccept!: (s: MJFieldSuggestionEntity) => void;
            const acceptSpy = vi
                .spyOn(ConversationEngine.Instance, 'AcceptFieldSuggestion')
                .mockImplementationOnce(() => new Promise((resolve) => { resolveAccept = resolve; }));
            service.BindRecord(recordA, provider);
            const acceptPromise = service.AcceptFieldSuggestion('SA000000-0000-0000-0000-000000000001');
            service.BindRecord(recordB, provider);
            resolveAccept({
                ID: 'SA000000-0000-0000-0000-000000000001',
                AnchorKey: 'Email',
                Outcome: 'Accepted'
            } as unknown as MJFieldSuggestionEntity);
            await acceptPromise;
            expect(service.GetSuggestionForConversation('SA000000-0000-0000-0000-000000000001')).toBeNull();
            acceptSpy.mockRestore();

            let resolveReject!: (s: MJFieldSuggestionEntity) => void;
            const rejectSpy = vi
                .spyOn(ConversationEngine.Instance, 'RejectFieldSuggestion')
                .mockImplementationOnce(() => new Promise((resolve) => { resolveReject = resolve; }));
            service.BindRecord(recordA, provider);
            const rejectPromise = service.RejectFieldSuggestion('SR000000-0000-0000-0000-000000000001');
            service.BindRecord(recordB, provider);
            resolveReject({
                ID: 'SR000000-0000-0000-0000-000000000001',
                AnchorKey: 'Email',
                Outcome: 'Rejected'
            } as unknown as MJFieldSuggestionEntity);
            await rejectPromise;
            expect(service.GetSuggestionForConversation('SR000000-0000-0000-0000-000000000001')).toBeNull();
            rejectSpy.mockRestore();

            let resolveUndo!: (s: MJFieldSuggestionEntity) => void;
            const undoSpy = vi
                .spyOn(ConversationEngine.Instance, 'UndoFieldSuggestion')
                .mockImplementationOnce(() => new Promise((resolve) => { resolveUndo = resolve; }));
            service.BindRecord(recordA, provider);
            const undoPromise = service.UndoFieldSuggestion('SU000000-0000-0000-0000-000000000001');
            service.BindRecord(recordB, provider);
            resolveUndo({
                ID: 'SU000000-0000-0000-0000-000000000001',
                AnchorKey: 'Email',
                Outcome: 'Undone'
            } as unknown as MJFieldSuggestionEntity);
            await undoPromise;
            expect(service.GetSuggestionForConversation('SU000000-0000-0000-0000-000000000001')).toBeNull();
            undoSpy.mockRestore();
        } finally {
            createSpy.mockRestore();
        }
    });
});
