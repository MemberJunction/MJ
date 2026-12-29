import { Injectable, OnDestroy } from '@angular/core';
import { BaseEntity, EntityInfo, IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import {
    AnchoredCommentRollup,
    BUILT_IN_COMMENT_TYPE_IDS,
    COMMENT_TYPE_CODES,
    ComputeAnchoredCommentCounts,
    ConversationAnchorMetadata,
    ConversationAnchorType,
    ConversationEngine,
    IsConversationHiddenByFieldSecurity,
    MJCommentEntity,
    MJCommentTypeEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJFieldSuggestionEntity,
    ParseConversationAnchorMetadata,
    ResolvedEvidenceSummary
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { Observable, Subject } from 'rxjs';
import { FormRecordRefreshCoordinator } from '../form-record-refresh.coordinator';
import {
    CoalescePendingFieldSuggestions,
    CoalescedFieldSuggestionGroup
} from './field-suggestion-coalescing';
import type { CommentAgentMode } from './unified-comment-composer/comment-mention-tokens';

interface GraphQLCapableProvider extends IMetadataProvider {
    ExecuteGQL(query: string, variables?: Record<string, unknown>): Promise<unknown>;
}

function isGraphQLCapableProvider(provider: IMetadataProvider | null): provider is GraphQLCapableProvider {
    return Boolean(provider && typeof (provider as Partial<GraphQLCapableProvider>).ExecuteGQL === 'function');
}

/**
 * Viewport rectangle used to tether the inline anchored comment popover to a field or section trigger button.
 */
export interface CommentPopoverAnchorRect {
    top: number;
    left: number;
    bottom: number;
    right: number;
    width: number;
    height: number;
}

/**
 * Target specification when opening an inline anchored comment popover or filtering the comments drawer.
 */
export interface FormCommentAnchorTarget {
    AnchorType: ConversationAnchorType;
    AnchorKey: string | null;
    Label: string;
    QuotedValue?: string;
    SectionKey?: string;
    SectionDisplayName?: string;
    GroupKey?: string;
    GroupDisplayName?: string;
    AnchorRect?: CommentPopoverAnchorRect;
    /** Optional comment-type code (`'all'`, `'COMMENT'`, `'FIELD_SUGGESTION'`, etc.) pre-selected when opening from a typed badge. */
    PreferredTypeFilter?: string | null;
}

/**
 * Request emitted when the user clicks an anchor badge inside the Record Comments drawer
 * to jump to, expand, and highlight the target field, section, or rail group on the form.
 */
export interface FormCommentAnchorNavigationRequest {
    AnchorType: ConversationAnchorType;
    AnchorKey: string | null;
    SectionKey?: string | null;
    GroupKey?: string | null;
    ConversationID?: string | null;
    ConversationDetailID?: string | null;
}

/**
 * Deep-link target used to open the Notes & suggestions drawer directly to a specific
 * anchored thread, message, suggestion, or form anchor.
 */
export interface RecordCommentDeepLink {
    ConversationID?: string;
    ConversationDetailID?: string;
    AnchorType?: string;
    AnchorKey?: string;
    SuggestionID?: string;
}

const INVOKE_AGENT_IN_COMMENT_THREAD_MUTATION = `
mutation InvokeAgentInCommentThread(
  $conversationId: String!
  $commentBody: String!
  $agentId: String
  $agentHandle: String
  $agentMode: String
  $linkedEntityName: String
  $linkedRecordId: String
  $anchorType: String
  $anchorKey: String
  $quotedText: String
) {
  InvokeAgentInCommentThread(
    conversationId: $conversationId
    commentBody: $commentBody
    agentId: $agentId
    agentHandle: $agentHandle
    agentMode: $agentMode
    linkedEntityName: $linkedEntityName
    linkedRecordId: $linkedRecordId
    anchorType: $anchorType
    anchorKey: $anchorKey
    quotedText: $quotedText
  ) {
    Success
    SessionID
    ConversationID
    AgentID
    AgentName
    Status
    ErrorMessage
  }
}
`;

const EMPTY_ROLLUP: AnchoredCommentRollup = {
    TotalOpenCount: 0,
    TotalResolvedCount: 0,
    RecordLevelOpenCount: 0,
    ByField: new Map(),
    BySection: new Map(),
    ByGroup: new Map(),
    ByContribution: new Map(),
    OpenNoteCount: 0,
    OpenSuggestionCount: 0,
    ByFieldSuggestions: new Map(),
    ByFieldByType: new Map()
};

/**
 * Per-form coordinator service (provided by `<mj-record-form-container>`) that manages
 * anchored conversations, notes, and field suggestions across the record as a whole, its
 * `<mj-form-field>` instances, `<mj-collapsible-panel>` sections, and left-nav rail groups.
 */
@Injectable()
export class FormRecordCommentsCoordinatorService implements OnDestroy {
    private readonly _changed$ = new Subject<void>();
    private readonly _navigateToAnchor$ = new Subject<FormCommentAnchorNavigationRequest>();

    /** Emits whenever comment threads, details, counts, drawer state, or popover state change. */
    public get Changed$(): Observable<void> {
        return this._changed$.asObservable();
    }

    /** Emits when the user clicks an anchor badge to scroll/expand/highlight a target on the form. */
    public get NavigateToAnchor$(): Observable<FormCommentAnchorNavigationRequest> {
        return this._navigateToAnchor$.asObservable();
    }

    private _record: BaseEntity | null = null;
    private _provider: IMetadataProvider | null = null;
    private _refreshCoordinator: FormRecordRefreshCoordinator | null = null;
    private _conversations: MJConversationEntity[] = [];
    private _detailsByConversationId = new Map<string, MJConversationDetailEntity[]>();
    private _commentsByConversationId = new Map<string, MJCommentEntity>();
    private _suggestionsByConversationId = new Map<string, MJFieldSuggestionEntity>();
    private _commentTypeCodeByConversationId = new Map<string, string>();
    private _coalescedPendingByField = new Map<string, CoalescedFieldSuggestionGroup>();
    private _evidenceSummaryCache = new Map<string, ResolvedEvidenceSummary>();
    private _rollup: AnchoredCommentRollup = EMPTY_ROLLUP;
    private _isLoading = false;
    private _isLoaded = false;
    private _loadGeneration = 0;

    private _isDrawerOpen = false;
    private _drawerStatusFilter: 'open' | 'resolved' | 'all' = 'open';
    private _drawerTypeFilter = 'all';
    private _popoverTypeFilter = 'all';
    private _drawerTargetFilter: FormCommentAnchorTarget | null = null;
    private _activePopoverTarget: FormCommentAnchorTarget | null = null;
    private _activeThreadID: string | null = null;
    private _activeMessageID: string | null = null;
    private _pendingDeepLink: RecordCommentDeepLink | null = null;
    private readonly _workingAgentByConversationId = new Map<string, string>();

    public get Record(): BaseEntity | null {
        return this._record;
    }

    public get Provider(): IMetadataProvider | null {
        return this._provider;
    }

    public get Conversations(): readonly MJConversationEntity[] {
        return this._conversations;
    }

    public get DetailsByConversationId(): ReadonlyMap<string, MJConversationDetailEntity[]> {
        return this._detailsByConversationId;
    }

    public get CommentsByConversationId(): ReadonlyMap<string, MJCommentEntity> {
        return this._commentsByConversationId;
    }

    public get SuggestionsByConversationId(): ReadonlyMap<string, MJFieldSuggestionEntity> {
        return this._suggestionsByConversationId;
    }

    public get CommentTypeCodeByConversationId(): ReadonlyMap<string, string> {
        return this._commentTypeCodeByConversationId;
    }

    public get Rollup(): AnchoredCommentRollup {
        return this._rollup;
    }

    public get IsLoading(): boolean {
        return this._isLoading;
    }

    public get IsLoaded(): boolean {
        return this._isLoaded;
    }

    public get IsDrawerOpen(): boolean {
        return this._isDrawerOpen;
    }

    public get DrawerStatusFilter(): 'open' | 'resolved' | 'all' {
        return this._drawerStatusFilter;
    }

    public get DrawerTypeFilter(): string {
        return this._drawerTypeFilter;
    }

    public get PopoverTypeFilter(): string {
        return this._popoverTypeFilter;
    }

    public get DrawerTargetFilter(): FormCommentAnchorTarget | null {
        return this._drawerTargetFilter;
    }

    public get ActivePopoverTarget(): FormCommentAnchorTarget | null {
        return this._activePopoverTarget;
    }

    /** Currently highlighted deep-linked conversation thread ID inside the drawer. */
    public get ActiveThreadID(): string | null {
        return this._activeThreadID;
    }

    /** Currently highlighted deep-linked message (`MJ: Conversation Details.ID`) inside the drawer. */
    public get ActiveMessageID(): string | null {
        return this._activeMessageID;
    }

    /** Active `@Agent` display names keyed by normalized conversation ID while working. */
    public get WorkingAgentByConversationId(): ReadonlyMap<string, string> {
        return this._workingAgentByConversationId;
    }

    /** Returns the display name of the agent currently working in `conversationId`, if any. */
    public GetWorkingAgentName(conversationId: string): string | null {
        return this._workingAgentByConversationId.get(NormalizeUUID(conversationId)) ?? null;
    }

    public get CurrentUser(): UserInfo | null {
        return this._provider?.CurrentUser ?? null;
    }

    public get EntityInfo(): EntityInfo | null {
        return this._record?.EntityInfo ?? null;
    }

    /**
     * Connects the host container's {@link FormRecordRefreshCoordinator} so accepting a
     * field suggestion broadcasts live field refreshes across open `<mj-form-field>` controls.
     */
    public BindRefreshCoordinator(refreshCoordinator: FormRecordRefreshCoordinator | null): void {
        this._refreshCoordinator = refreshCoordinator;
    }

    /**
     * Binds the coordinator to the active record and provider. Resets cached state if the
     * record identity changed.
     */
    public BindRecord(record: BaseEntity | null, provider: IMetadataProvider | null): void {
        const prevEntityId = this._record?.EntityInfo?.ID ?? null;
        const prevRecordId = this.getSerializedRecordId(this._record);
        const nextEntityId = record?.EntityInfo?.ID ?? null;
        const nextRecordId = this.getSerializedRecordId(record);

        this._record = record;
        this._provider = provider;

        if (prevEntityId !== nextEntityId || prevRecordId !== nextRecordId) {
            this._loadGeneration++;
            this._isLoading = false;
            this._conversations = [];
            this._detailsByConversationId.clear();
            this._commentsByConversationId.clear();
            this._suggestionsByConversationId.clear();
            this._commentTypeCodeByConversationId.clear();
            this._coalescedPendingByField.clear();
            this._evidenceSummaryCache.clear();
            this._rollup = EMPTY_ROLLUP;
            this._isLoaded = false;
            this._activePopoverTarget = null;
            this._drawerTargetFilter = null;
            this._drawerTypeFilter = 'all';
            this._popoverTypeFilter = 'all';
            this._activeThreadID = null;
            this._activeMessageID = null;
            this._pendingDeepLink = null;
            this._workingAgentByConversationId.clear();
            this.notifyChanged();
        }
    }

    /**
     * Loads all anchored conversations, their `MJ: Comments` / `MJ: Field Suggestions` subtype rows,
     * and their detail messages for the bound record, applying RLS and FLS filtering for the current user.
     */
    public async LoadForRecord(
        record?: BaseEntity | null,
        provider?: IMetadataProvider | null,
        forceRefresh = false
    ): Promise<AnchoredCommentRollup> {
        if (record !== undefined || provider !== undefined) {
            this.BindRecord(
                record !== undefined ? record : this._record,
                provider !== undefined ? provider : this._provider
            );
        }

        const activeRecord = this._record;
        const activeProvider = this._provider;
        const currentUser = activeProvider?.CurrentUser ?? null;
        const linkedEntityId = activeRecord?.EntityInfo?.ID ?? null;
        const linkedRecordId = this.getSerializedRecordId(activeRecord);

        if (!activeRecord?.IsSaved || !activeProvider || !currentUser || !linkedEntityId || !linkedRecordId) {
            this._loadGeneration++;
            this._isLoading = false;
            this._conversations = [];
            this._detailsByConversationId.clear();
            this._commentsByConversationId.clear();
            this._suggestionsByConversationId.clear();
            this._commentTypeCodeByConversationId.clear();
            this._coalescedPendingByField.clear();
            this._evidenceSummaryCache.clear();
            this._rollup = EMPTY_ROLLUP;
            this._isLoaded = false;
            this.notifyChanged();
            return this._rollup;
        }

        if (this._isLoaded && !forceRefresh) {
            return this._rollup;
        }

        const boundRecord = this.captureBoundRecordIdentity();
        const generation = ++this._loadGeneration;
        this._isLoading = true;
        this.notifyChanged();

        try {
            const conversations = await ConversationEngine.Instance.LoadAnchoredConversations(
                linkedEntityId,
                linkedRecordId,
                currentUser,
                {
                    includeResolved: true,
                    provider: activeProvider,
                    bypassCache: forceRefresh
                }
            );
            if (generation !== this._loadGeneration || !this.matchesBoundRecordIdentity(boundRecord)) {
                return this._rollup;
            }

            const visibleConversations = conversations.filter(
                (c) =>
                    !IsConversationHiddenByFieldSecurity(
                        activeRecord.EntityInfo,
                        currentUser,
                        c.AnchorType,
                        c.AnchorKey,
                        c.AnchorMetadataObject ?? c.AnchorMetadata
                    )
            );
            const visibleIds = visibleConversations.map((c) => c.ID);
            const emptyCommentsBundle = {
                CommentsByConversationId: new Map<string, MJCommentEntity>(),
                SuggestionsByConversationId: new Map<string, MJFieldSuggestionEntity>(),
                CommentTypeCodeByConversationId: new Map<string, string>()
            };
            const loadCommentsPromise =
                typeof ConversationEngine.Instance.LoadAnchoredCommentsAndSuggestions === 'function'
                    ? ConversationEngine.Instance.LoadAnchoredCommentsAndSuggestions(
                          visibleIds,
                          currentUser,
                          activeProvider,
                          forceRefresh
                      )
                    : Promise.resolve(emptyCommentsBundle);

            const [detailsMap, commentsBundle] = await Promise.all([
                ConversationEngine.Instance.LoadAnchoredConversationDetails(
                    visibleIds,
                    currentUser,
                    activeProvider,
                    forceRefresh
                ),
                loadCommentsPromise
            ]);
            if (generation !== this._loadGeneration || !this.matchesBoundRecordIdentity(boundRecord)) {
                return this._rollup;
            }

            this._conversations = visibleConversations;
            this._detailsByConversationId = detailsMap;
            this._commentsByConversationId = commentsBundle.CommentsByConversationId;
            this._suggestionsByConversationId = commentsBundle.SuggestionsByConversationId;
            this._commentTypeCodeByConversationId = commentsBundle.CommentTypeCodeByConversationId;
            this._coalescedPendingByField = CoalescePendingFieldSuggestions(
                Array.from(this._suggestionsByConversationId.values())
            );
            this._rollup = ComputeAnchoredCommentCounts(
                this._conversations,
                currentUser,
                activeRecord.EntityInfo,
                this._commentTypeCodeByConversationId
            );
            this._isLoaded = true;
            if (this._pendingDeepLink) {
                const pending = this._pendingDeepLink;
                this._pendingDeepLink = null;
                this.applyDeepLinkVisibilityAndScroll(pending);
            }
        } catch (error) {
            LogError(
                `FormRecordCommentsCoordinatorService.LoadForRecord failed: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
        } finally {
            if (generation === this._loadGeneration) {
                this._isLoading = false;
                this.notifyChanged();
            }
        }

        return this._rollup;
    }

    /**
     * Returns the total number of open anchored threads (notes + suggestions) on a specific field (`FieldName`).
     */
    public GetFieldOpenCommentCount(fieldName: string | null | undefined): number {
        const key = (fieldName ?? '').trim().toLowerCase();
        if (!key) return 0;
        return this._rollup.ByField.get(key) ?? 0;
    }

    /**
     * Returns the number of open `FIELD_SUGGESTION` threads targeting `fieldName`.
     */
    public GetFieldOpenSuggestionCount(fieldName: string | null | undefined): number {
        const key = (fieldName ?? '').trim().toLowerCase();
        if (!key) return 0;
        return this._rollup.ByFieldSuggestions?.get(key) ?? 0;
    }

    /**
     * Returns the number of open non-suggestion note threads targeting `fieldName`.
     */
    public GetFieldOpenNoteCount(fieldName: string | null | undefined): number {
        return Math.max(0, this.GetFieldOpenCommentCount(fieldName) - this.GetFieldOpenSuggestionCount(fieldName));
    }

    /**
     * Returns open thread counts targeting `fieldName`, keyed by uppercase `CommentType.Code`.
     */
    public GetFieldOpenCountByType(fieldName: string | null | undefined): ReadonlyMap<string, number> {
        const key = (fieldName ?? '').trim().toLowerCase();
        if (!key) return new Map();
        return this._rollup.ByFieldByType?.get(key) ?? new Map();
    }

    /**
     * Returns the loaded `MJ: Comments` subtype row for `conversationId`, if present.
     */
    public GetCommentForConversation(conversationId: string): MJCommentEntity | null {
        return this._commentsByConversationId.get(NormalizeUUID(conversationId)) ?? null;
    }

    /**
     * Returns the loaded `MJ: Field Suggestions` subtype row for `conversationId`, if present.
     */
    public GetSuggestionForConversation(conversationId: string): MJFieldSuggestionEntity | null {
        return this._suggestionsByConversationId.get(NormalizeUUID(conversationId)) ?? null;
    }

    /**
     * Returns the normalized uppercase `CommentType.Code` for `conversationId`
     * (defaulting to `'COMMENT'` for plain anchored comments).
     */
    public GetCommentTypeCodeForConversation(conversationId: string): string {
        const normId = NormalizeUUID(conversationId);
        const mapped = this._commentTypeCodeByConversationId.get(normId);
        if (mapped) {
            return mapped.trim().toUpperCase();
        }
        if (this._suggestionsByConversationId.has(normId)) {
            return COMMENT_TYPE_CODES.FIELD_SUGGESTION;
        }
        const comment = this._commentsByConversationId.get(normId);
        if (comment && UUIDsEqual(comment.CommentTypeID, BUILT_IN_COMMENT_TYPE_IDS.FIELD_SUGGESTION)) {
            return COMMENT_TYPE_CODES.FIELD_SUGGESTION;
        }
        return COMMENT_TYPE_CODES.COMMENT;
    }

    /**
     * Resolves the cached `MJ: Comment Types` metadata row for `conversationId`, when available.
     */
    public GetCommentTypeForConversation(conversationId: string): MJCommentTypeEntity | null {
        const comment = this.GetCommentForConversation(conversationId);
        if (comment?.CommentTypeID && typeof ConversationEngine.Instance.CommentTypeByID === 'function') {
            const byId = ConversationEngine.Instance.CommentTypeByID(comment.CommentTypeID);
            if (byId) {
                return byId;
            }
        }
        const code = this.GetCommentTypeCodeForConversation(conversationId);
        if (typeof ConversationEngine.Instance.CommentTypeByCode === 'function') {
            return ConversationEngine.Instance.CommentTypeByCode(code) ?? null;
        }
        return null;
    }

    /**
     * Returns all anchored threads (open + optionally resolved) targeting a specific field.
     */
    public GetFieldThreads(
        fieldName: string | null | undefined,
        includeResolved = true
    ): MJConversationEntity[] {
        const key = (fieldName ?? '').trim().toLowerCase();
        if (!key) return [];
        return this._conversations.filter((c) => {
            if (!includeResolved && c.IsResolved) return false;
            if (c.AnchorType !== 'Field') return false;
            const meta = ParseConversationAnchorMetadata(c.AnchorMetadataObject ?? c.AnchorMetadata);
            const candidate = (c.AnchorKey || meta?.fieldName || '').trim().toLowerCase();
            return candidate === key;
        });
    }

    /**
     * Returns the number of open comment threads belonging to a section:
     * threads anchored directly to `sectionKey` (`AnchorType === 'Section'`) OR whose
     * `AnchorMetadataObject.sectionKey` matches `sectionKey`, plus any open `Field` threads
     * whose field name is in `ownedFieldNames` (and wasn't already counted via `sectionKey`).
     */
    public GetSectionOpenCommentCount(
        sectionKey: string | null | undefined,
        ownedFieldNames?: readonly string[]
    ): number {
        const secKey = (sectionKey ?? '').trim();
        if (!secKey && (!ownedFieldNames || ownedFieldNames.length === 0)) {
            return 0;
        }

        const secLower = secKey.toLowerCase();
        const ownedFieldSet = new Set((ownedFieldNames ?? []).map((f) => f.trim().toLowerCase()));
        let count = 0;

        for (const conv of this._conversations) {
            if (conv.IsResolved || !conv.AnchorType) continue;
            const meta = ParseConversationAnchorMetadata(conv.AnchorMetadataObject ?? conv.AnchorMetadata);
            if (
                secLower &&
                ((conv.AnchorType === 'Section' && (conv.AnchorKey ?? '').trim().toLowerCase() === secLower) ||
                    (meta?.sectionKey ?? '').trim().toLowerCase() === secLower)
            ) {
                count++;
                continue;
            }
            if (conv.AnchorType === 'Field' && ownedFieldSet.size > 0) {
                const fKey = (conv.AnchorKey || meta?.fieldName || '').trim().toLowerCase();
                if (fKey && ownedFieldSet.has(fKey)) {
                    count++;
                }
            }
        }

        return count;
    }

    /**
     * Returns the number of open comment threads belonging to a left-nav rail group (`groupKey`),
     * including threads anchored directly to `groupKey` (`AnchorType === 'Group'`) or to any of
     * its `sectionKeys`.
     */
    public GetGroupOpenCommentCount(
        groupKey: string | null | undefined,
        sectionKeys?: readonly string[]
    ): number {
        const gLower = (groupKey ?? '').trim().toLowerCase();
        const secSet = new Set((sectionKeys ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean));
        if (!gLower && secSet.size === 0) {
            return 0;
        }

        let count = 0;
        for (const conv of this._conversations) {
            if (conv.IsResolved || !conv.AnchorType) continue;
            const meta = ParseConversationAnchorMetadata(conv.AnchorMetadataObject ?? conv.AnchorMetadata);
            if (
                gLower &&
                ((conv.AnchorType === 'Group' && (conv.AnchorKey ?? '').trim().toLowerCase() === gLower) ||
                    (meta?.groupKey ?? '').trim().toLowerCase() === gLower)
            ) {
                count++;
                continue;
            }
            if (secSet.size > 0) {
                const secKey =
                    conv.AnchorType === 'Section'
                        ? (conv.AnchorKey ?? '').trim().toLowerCase()
                        : (meta?.sectionKey ?? '').trim().toLowerCase();
                if (secKey && secSet.has(secKey)) {
                    count++;
                }
            }
        }

        return count;
    }

    /**
     * Returns all messages (`MJ: Conversation Details`) for a given conversation ID.
     */
    public GetDetailsForConversation(conversationId: string): readonly MJConversationDetailEntity[] {
        return this._detailsByConversationId.get(NormalizeUUID(conversationId)) ?? [];
    }

    /**
     * Creates a new anchored comment thread on the current record and posts its initial message.
     */
    public async StartAnchoredThread(params: {
        AnchorType: ConversationAnchorType;
        AnchorKey?: string | null;
        AnchorMetadata?: ConversationAnchorMetadata | null;
        Message: string;
        Name?: string;
    }): Promise<MJConversationEntity | null> {
        const record = this._record;
        const provider = this._provider;
        const currentUser = provider?.CurrentUser ?? null;
        const linkedEntityId = record?.EntityInfo?.ID ?? null;
        const linkedRecordId = this.getSerializedRecordId(record);

        if (!record?.IsSaved || !provider || !currentUser || !linkedEntityId || !linkedRecordId) {
            return null;
        }

        const boundRecord = this.captureBoundRecordIdentity();
        const { Conversation, InitialDetail } = await ConversationEngine.Instance.CreateAnchoredConversation(
            {
                name: params.Name,
                linkedEntityId,
                linkedRecordId,
                anchorType: params.AnchorType,
                anchorKey: params.AnchorKey ?? null,
                anchorMetadata: params.AnchorMetadata ?? null,
                initialMessage: params.Message,
                provider
            },
            currentUser
        );

        if (!this.matchesBoundRecordIdentity(boundRecord)) {
            return Conversation;
        }

        this._conversations = [Conversation, ...this._conversations];
        this._detailsByConversationId.set(
            NormalizeUUID(Conversation.ID),
            InitialDetail ? [InitialDetail] : []
        );
        this._coalescedPendingByField = CoalescePendingFieldSuggestions(
            Array.from(this._suggestionsByConversationId.values())
        );
        this.recomputeRollup();
        this.notifyChanged();
        return Conversation;
    }

    /**
     * Appends a new reply message (`MJ: Conversation Details`) to an existing anchored thread.
     */
    public async PostReply(
        conversationId: string,
        messageText: string
    ): Promise<MJConversationDetailEntity | null> {
        const provider = this._provider;
        const currentUser = provider?.CurrentUser ?? null;
        const text = messageText.trim();
        if (!provider || !currentUser || !text) {
            return null;
        }

        const boundRecord = this.captureBoundRecordIdentity();
        const detail = await provider.GetEntityObject<MJConversationDetailEntity>(
            'MJ: Conversation Details',
            currentUser
        );
        detail.NewRecord();
        detail.ConversationID = conversationId;
        detail.UserID = currentUser.ID;
        detail.Role = 'User';
        detail.Message = text;

        const saved = await detail.Save();
        if (!saved) {
            throw new Error(
                detail.LatestResult?.CompleteMessage ||
                    detail.LatestResult?.Message ||
                    'Failed to post reply'
            );
        }

        if (!this.matchesBoundRecordIdentity(boundRecord)) {
            return detail;
        }

        const normId = NormalizeUUID(conversationId);
        const existing = this._detailsByConversationId.get(normId) ?? [];
        this._detailsByConversationId.set(normId, [...existing, detail]);
        this.notifyChanged();
        return detail;
    }

    /**
     * Resolves or re-opens an anchored conversation thread.
     */
    public async ToggleResolved(
        conversationId: string,
        isResolved: boolean
    ): Promise<MJConversationEntity | null> {
        const provider = this._provider;
        const currentUser = provider?.CurrentUser ?? null;
        if (!provider || !currentUser) {
            return null;
        }

        const boundRecord = this.captureBoundRecordIdentity();
        const updated = await ConversationEngine.Instance.SetConversationResolved(
            conversationId,
            isResolved,
            currentUser,
            provider
        );

        if (!this.matchesBoundRecordIdentity(boundRecord)) {
            return updated;
        }

        const idx = this._conversations.findIndex((c) => UUIDsEqual(c.ID, conversationId));
        if (idx >= 0) {
            const copy = [...this._conversations];
            copy[idx] = updated;
            this._conversations = copy;
        }
        this._coalescedPendingByField = CoalescePendingFieldSuggestions(
            Array.from(this._suggestionsByConversationId.values())
        );
        this.recomputeRollup();
        this.notifyChanged();
        return updated;
    }

    /**
     * Accepts a pending `MJ: Field Suggestions` row as the current user, reloads the open
     * target record so live form fields reflect the accepted value immediately, and refreshes
     * the record's anchored comments and rollups.
     */
    public async AcceptFieldSuggestion(suggestionId: string): Promise<MJFieldSuggestionEntity | null> {
        const provider = this._provider;
        const currentUser = provider?.CurrentUser ?? null;
        if (!provider || !currentUser) {
            return null;
        }

        const boundRecord = this.captureBoundRecordIdentity();
        const updated = await ConversationEngine.Instance.AcceptFieldSuggestion(
            suggestionId,
            currentUser,
            provider
        );

        if (!this.matchesBoundRecordIdentity(boundRecord)) {
            return updated;
        }

        this.applyDisposedSuggestionOptimistically(updated, suggestionId, 'Accepted', currentUser.ID);

        const activeRecord = this._record;
        if (activeRecord?.IsSaved && activeRecord.PrimaryKey && !activeRecord.Dirty) {
            const changedField = (updated.AnchorKey ?? '').trim();
            const changedSet = new Set<string>();
            if (changedField) {
                changedSet.add(changedField);
                changedSet.add(changedField.toLowerCase());
            }
            let reloaded = false;
            if (typeof activeRecord.InnerLoad === 'function') {
                try {
                    reloaded = await activeRecord.InnerLoad(activeRecord.PrimaryKey);
                } catch (reloadError) {
                    LogError(
                        `FormRecordCommentsCoordinatorService.AcceptFieldSuggestion: target record reload failed after suggestion accept succeeded: ${
                            reloadError instanceof Error ? reloadError.message : String(reloadError)
                        }`
                    );
                }
            }
            if (!this.matchesBoundRecordIdentity(boundRecord)) {
                return updated;
            }
            if (reloaded && this._refreshCoordinator) {
                if (changedSet.size > 0) {
                    this._refreshCoordinator.NotifyRemoteUpdate(activeRecord, changedSet);
                } else {
                    this._refreshCoordinator.Notify(activeRecord);
                }
            }
        }

        if (!this.matchesBoundRecordIdentity(boundRecord)) {
            return updated;
        }

        try {
            await this.LoadForRecord(this._record, provider, true);
        } catch (refreshError) {
            LogError(
                `FormRecordCommentsCoordinatorService.AcceptFieldSuggestion: comments refresh failed after suggestion accept succeeded: ${
                    refreshError instanceof Error ? refreshError.message : String(refreshError)
                }`
            );
        }
        return updated;
    }

    /**
     * Rejects a pending `MJ: Field Suggestions` row as the current user and refreshes
     * the record's anchored comments and rollups.
     */
    public async RejectFieldSuggestion(suggestionId: string): Promise<MJFieldSuggestionEntity | null> {
        const provider = this._provider;
        const currentUser = provider?.CurrentUser ?? null;
        if (!provider || !currentUser) {
            return null;
        }

        const boundRecord = this.captureBoundRecordIdentity();
        const updated = await ConversationEngine.Instance.RejectFieldSuggestion(
            suggestionId,
            currentUser,
            provider
        );

        if (!this.matchesBoundRecordIdentity(boundRecord)) {
            return updated;
        }

        this.applyDisposedSuggestionOptimistically(updated, suggestionId, 'Rejected', currentUser.ID);

        try {
            await this.LoadForRecord(this._record, provider, true);
        } catch (refreshError) {
            LogError(
                `FormRecordCommentsCoordinatorService.RejectFieldSuggestion: comments refresh failed after suggestion reject succeeded: ${
                    refreshError instanceof Error ? refreshError.message : String(refreshError)
                }`
            );
        }
        return updated;
    }

    /**
     * Returns the coalesced pending field-suggestion group for a specific field (`FieldName`),
     * stacking identical proposed values and listing competing proposed values in confidence order.
     */
    public GetCoalescedPendingSuggestionsForField(
        fieldName: string | null | undefined
    ): CoalescedFieldSuggestionGroup | null {
        const key = (fieldName ?? '').trim().toLowerCase();
        if (!key) {
            return null;
        }
        return this._coalescedPendingByField.get(key) ?? null;
    }

    /**
     * Resolves permission-checked evidence metadata for a field suggestion's polymorphic
     * reference strictly under the current user's permissions and RLS. Never reveals text
     * or existence of inaccessible evidence records.
     */
    public async ResolveEvidenceReference(
        evidenceEntityId: string | null | undefined,
        evidenceRecordId: string | null | undefined,
        passageRef?: string | null
    ): Promise<ResolvedEvidenceSummary> {
        const unreadable: ResolvedEvidenceSummary = {
            Readable: false,
            EntityDisplayName: '',
            RecordLabel: '',
            PassageRef: null
        };
        const cleanEntityId = evidenceEntityId?.trim();
        const cleanRecordId = evidenceRecordId?.trim();
        const provider = this._provider;
        const currentUser = provider?.CurrentUser ?? null;
        if (!cleanEntityId || !cleanRecordId || !provider || !currentUser) {
            return unreadable;
        }
        const cacheKey = `${cleanEntityId.toLowerCase()}::${cleanRecordId.toLowerCase()}::${(passageRef ?? '').trim()}`;
        const cached = this._evidenceSummaryCache.get(cacheKey);
        if (cached) {
            return cached;
        }
        const resolved = await ConversationEngine.Instance.ResolveReadableEvidenceSummary(
            cleanEntityId,
            cleanRecordId,
            passageRef ?? null,
            currentUser,
            provider
        );
        this._evidenceSummaryCache.set(cacheKey, resolved);
        return resolved;
    }

    /**
     * Undoes a previously accepted or auto-applied `MJ: Field Suggestions` row as the current
     * user, reloads the open target record if clean, and refreshes anchored comments and rollups.
     */
    public async UndoFieldSuggestion(suggestionId: string): Promise<MJFieldSuggestionEntity | null> {
        const provider = this._provider;
        const currentUser = provider?.CurrentUser ?? null;
        if (!provider || !currentUser) {
            return null;
        }

        const boundRecord = this.captureBoundRecordIdentity();
        const updated = await ConversationEngine.Instance.UndoFieldSuggestion(
            suggestionId,
            currentUser,
            provider
        );

        if (!this.matchesBoundRecordIdentity(boundRecord)) {
            return updated;
        }

        this.applyDisposedSuggestionOptimistically(updated, suggestionId, 'Undone', currentUser.ID);

        const activeRecord = this._record;
        if (activeRecord?.IsSaved && activeRecord.PrimaryKey && !activeRecord.Dirty) {
            const changedField = (updated.AnchorKey ?? '').trim();
            const changedSet = new Set<string>();
            if (changedField) {
                changedSet.add(changedField);
                changedSet.add(changedField.toLowerCase());
            }
            let reloaded = false;
            if (typeof activeRecord.InnerLoad === 'function') {
                try {
                    reloaded = await activeRecord.InnerLoad(activeRecord.PrimaryKey);
                } catch (reloadError) {
                    LogError(
                        `FormRecordCommentsCoordinatorService.UndoFieldSuggestion: target record reload failed after suggestion undo succeeded: ${
                            reloadError instanceof Error ? reloadError.message : String(reloadError)
                        }`
                    );
                }
            }
            if (!this.matchesBoundRecordIdentity(boundRecord)) {
                return updated;
            }
            if (reloaded && this._refreshCoordinator) {
                if (changedSet.size > 0) {
                    this._refreshCoordinator.NotifyRemoteUpdate(activeRecord, changedSet);
                } else {
                    this._refreshCoordinator.Notify(activeRecord);
                }
            }
        }

        if (!this.matchesBoundRecordIdentity(boundRecord)) {
            return updated;
        }

        try {
            await this.LoadForRecord(this._record, provider, true);
        } catch (refreshError) {
            LogError(
                `FormRecordCommentsCoordinatorService.UndoFieldSuggestion: comments refresh failed after suggestion undo succeeded: ${
                    refreshError instanceof Error ? refreshError.message : String(refreshError)
                }`
            );
        }
        return updated;
    }

    private applyDisposedSuggestionOptimistically(
        updated: MJFieldSuggestionEntity,
        fallbackSuggestionId: string,
        outcome: NonNullable<MJFieldSuggestionEntity['Outcome']>,
        actingUserId: string
    ): void {
        const normId = NormalizeUUID(updated.ID || fallbackSuggestionId);
        this._suggestionsByConversationId.set(normId, updated);
        this._commentTypeCodeByConversationId.set(normId, COMMENT_TYPE_CODES.FIELD_SUGGESTION);

        const now = updated.ResolvedAt ?? new Date();
        const resolvedBy = updated.ResolvedByUserID ?? actingUserId;
        const acceptedAnchorKey = outcome === 'Accepted' ? (updated.AnchorKey ?? '').trim().toLowerCase() : '';

        for (const conv of this._conversations) {
            const convNormId = NormalizeUUID(conv.ID);
            if (convNormId === normId) {
                conv.IsResolved = true;
                conv.ResolvedByUserID = resolvedBy;
                conv.ResolvedAt = now;
                continue;
            }
            if (acceptedAnchorKey) {
                const sibling = this._suggestionsByConversationId.get(convNormId);
                if (
                    sibling &&
                    sibling.Outcome === null &&
                    (sibling.AnchorKey ?? '').trim().toLowerCase() === acceptedAnchorKey
                ) {
                    sibling.Outcome = 'Superseded';
                    conv.IsResolved = true;
                    conv.ResolvedByUserID = resolvedBy;
                    conv.ResolvedAt = now;
                }
            }
        }

        this._coalescedPendingByField = CoalescePendingFieldSuggestions(
            Array.from(this._suggestionsByConversationId.values())
        );
        this.recomputeRollup();
        this.notifyChanged();
    }

    /**
     * Opens the Notes & suggestions drawer and focuses a deep-linked conversation thread,
     * message, suggestion, or anchor — automatically clearing restrictive status/type/target
     * filters so the target thread is guaranteed to be visible.
     */
    public OpenAndFocusDeepLink(link: RecordCommentDeepLink): void {
        if (!link) {
            return;
        }
        this._isDrawerOpen = true;
        this._activePopoverTarget = null;
        this._popoverTypeFilter = 'all';
        this._drawerTargetFilter = null;

        this.applyDeepLinkVisibilityAndScroll(link);

        if (!this._isLoaded && !this._isLoading) {
            this._pendingDeepLink = link;
            void this.LoadForRecord();
        } else if (this._isLoading) {
            this._pendingDeepLink = link;
        }
        this.notifyChanged();
    }

    /** Clears the deep-link highlight state on the drawer. */
    public ClearDeepLinkHighlight(): void {
        if (!this._activeThreadID && !this._activeMessageID) {
            return;
        }
        this._activeThreadID = null;
        this._activeMessageID = null;
        this.notifyChanged();
    }

    /**
     * Marks an AI agent as actively working in `conversationId` and triggers the
     * `InvokeAgentInCommentThread` GraphQL mutation when running against a `GraphQLDataProvider`.
     * Gracefully degrades without throwing when the provider is non-GraphQL or the mutation
     * is unavailable.
     */
    public async InvokeAgentInThread(params: {
        ConversationID: string;
        MessageDetailID?: string | null;
        AgentID: string;
        AgentName: string;
        Prompt: string;
        Mode: CommentAgentMode;
    }): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const normConvId = NormalizeUUID(params.ConversationID);
        this._workingAgentByConversationId.set(normConvId, params.AgentName || 'AI Agent');
        this.notifyChanged();

        try {
            const provider = this._provider;
            if (!isGraphQLCapableProvider(provider)) {
                return { Success: false };
            }
            const conv = this._conversations.find((c) => UUIDsEqual(c.ID, params.ConversationID));
            const convMeta = conv
                ? ParseConversationAnchorMetadata(conv.AnchorMetadataObject ?? conv.AnchorMetadata)
                : null;
            const response = await provider.ExecuteGQL(INVOKE_AGENT_IN_COMMENT_THREAD_MUTATION, {
                conversationId: params.ConversationID,
                commentBody: params.Prompt,
                agentId: params.AgentID,
                agentHandle: params.AgentName,
                agentMode: params.Mode,
                linkedEntityName: this._record?.EntityInfo?.Name ?? null,
                linkedRecordId: this.getSerializedRecordId(this._record),
                anchorType: conv?.AnchorType ?? null,
                anchorKey: conv?.AnchorKey ?? null,
                quotedText: convMeta?.quotedValue ?? null
            }) as {
                InvokeAgentInCommentThread?: {
                    Success?: boolean;
                    Status?: string;
                    ErrorMessage?: string;
                };
            } | null;

            const result = response?.InvokeAgentInCommentThread;
            if (result && result.Success === false) {
                return {
                    Success: false,
                    ErrorMessage: result.ErrorMessage || 'Failed to invoke AI agent in this thread.'
                };
            }
            return { Success: true };
        } catch (error) {
            LogError(
                `FormRecordCommentsCoordinatorService.InvokeAgentInThread failed: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return {
                Success: false,
                ErrorMessage: error instanceof Error ? error.message : String(error)
            };
        } finally {
            this._workingAgentByConversationId.delete(normConvId);
            this.notifyChanged();
        }
    }

    private applyDeepLinkVisibilityAndScroll(link: RecordCommentDeepLink): void {
        const targetConv = this.resolveDeepLinkConversation(link);
        const resolvedConvId = targetConv?.ID ?? link.ConversationID ?? null;
        this._activeThreadID = resolvedConvId ? resolvedConvId : null;
        this._activeMessageID = link.ConversationDetailID ?? null;

        if (targetConv) {
            if (targetConv.IsResolved && this._drawerStatusFilter === 'open') {
                this._drawerStatusFilter = 'all';
            }
            const typeCode = this.GetCommentTypeCodeForConversation(targetConv.ID);
            if (this._drawerTypeFilter !== 'all' && this._drawerTypeFilter.toUpperCase() !== typeCode.toUpperCase()) {
                this._drawerTypeFilter = 'all';
            }
        } else if (link.SuggestionID) {
            if (this._drawerTypeFilter !== 'all' && this._drawerTypeFilter !== COMMENT_TYPE_CODES.FIELD_SUGGESTION) {
                this._drawerTypeFilter = 'all';
            }
        }

        const anchorType = (targetConv?.AnchorType ?? (link.AnchorType as ConversationAnchorType | undefined) ?? 'Record');
        const anchorKey = targetConv?.AnchorKey ?? link.AnchorKey ?? null;
        if (anchorKey || resolvedConvId) {
            const meta = targetConv
                ? ParseConversationAnchorMetadata(targetConv.AnchorMetadataObject ?? targetConv.AnchorMetadata)
                : null;
            this._navigateToAnchor$.next({
                AnchorType: anchorType,
                AnchorKey: anchorKey,
                SectionKey: meta?.sectionKey ?? (anchorType === 'Section' ? anchorKey : null),
                GroupKey: meta?.groupKey ?? (anchorType === 'Group' ? anchorKey : null),
                ConversationID: resolvedConvId,
                ConversationDetailID: link.ConversationDetailID ?? null
            });
        }
    }

    private resolveDeepLinkConversation(link: RecordCommentDeepLink): MJConversationEntity | null {
        if (link.ConversationID) {
            const byId = this._conversations.find((c) => UUIDsEqual(c.ID, link.ConversationID));
            if (byId) {
                return byId;
            }
        }
        if (link.SuggestionID) {
            for (const [convNormId, suggestion] of this._suggestionsByConversationId.entries()) {
                if (UUIDsEqual(suggestion.ID, link.SuggestionID)) {
                    const match = this._conversations.find((c) => NormalizeUUID(c.ID) === convNormId);
                    if (match) {
                        return match;
                    }
                }
            }
        }
        if (link.AnchorKey) {
            const keyLower = link.AnchorKey.trim().toLowerCase();
            return (
                this._conversations.find(
                    (c) =>
                        (!link.AnchorType || c.AnchorType?.toLowerCase() === link.AnchorType.toLowerCase()) &&
                        (c.AnchorKey ?? '').trim().toLowerCase() === keyLower
                ) ?? null
            );
        }
        return null;
    }

    /**
     * Opens the inline anchored comment popover tethered to a specific field or section,
     * lazy-loading the record's anchored conversations if not yet loaded.
     */
    public OpenPopoverForTarget(target: FormCommentAnchorTarget): void {
        this._activePopoverTarget = target;
        this._popoverTypeFilter = target.PreferredTypeFilter?.trim() || 'all';
        if (!this._isLoaded && !this._isLoading) {
            void this.LoadForRecord();
        }
        this.notifyChanged();
    }

    /**
     * Closes the inline anchored comment popover.
     */
    public ClosePopover(): void {
        if (!this._activePopoverTarget) return;
        this._activePopoverTarget = null;
        this._popoverTypeFilter = 'all';
        this.notifyChanged();
    }

    /**
     * Opens or closes the Notes & suggestions slide-in drawer, optionally pre-filtering to a target.
     */
    public SetDrawerOpen(open: boolean, targetFilter?: FormCommentAnchorTarget | null): void {
        this._isDrawerOpen = open;
        if (targetFilter !== undefined) {
            this._drawerTargetFilter = targetFilter;
            if (targetFilter?.PreferredTypeFilter) {
                this._drawerTypeFilter = targetFilter.PreferredTypeFilter;
            }
        }
        if (open) {
            this._activePopoverTarget = null;
            this._popoverTypeFilter = 'all';
            if (!this._isLoaded && !this._isLoading) {
                void this.LoadForRecord();
            }
        }
        this.notifyChanged();
    }

    public SetDrawerStatusFilter(status: 'open' | 'resolved' | 'all'): void {
        this._drawerStatusFilter = status;
        this.notifyChanged();
    }

    public SetDrawerTypeFilter(typeCode: string): void {
        const cleaned = (typeCode ?? '').trim();
        this._drawerTypeFilter = !cleaned || cleaned.toLowerCase() === 'all' ? 'all' : cleaned.toUpperCase();
        this.notifyChanged();
    }

    public SetPopoverTypeFilter(typeCode: string): void {
        const cleaned = (typeCode ?? '').trim();
        this._popoverTypeFilter = !cleaned || cleaned.toLowerCase() === 'all' ? 'all' : cleaned.toUpperCase();
        this.notifyChanged();
    }

    public SetDrawerTargetFilter(target: FormCommentAnchorTarget | null): void {
        this._drawerTargetFilter = target;
        this.notifyChanged();
    }

    /**
     * Requests the form container to navigate to, expand, scroll into view, and pulse
     * the specified field, section, or rail group.
     */
    public RequestNavigateToAnchor(request: FormCommentAnchorNavigationRequest): void {
        this._navigateToAnchor$.next(request);
    }

    public NotifyChanged(): void {
        this.notifyChanged();
    }

    public ngOnDestroy(): void {
        this._loadGeneration++;
        this._isLoading = false;
        this._changed$.complete();
        this._navigateToAnchor$.complete();
    }

    private captureBoundRecordIdentity(): {
        record: BaseEntity | null;
        entityId: string | null;
        recordId: string | null;
    } {
        return {
            record: this._record,
            entityId: this._record?.EntityInfo?.ID ?? null,
            recordId: this.getSerializedRecordId(this._record)
        };
    }

    private matchesBoundRecordIdentity(snapshot: {
        record: BaseEntity | null;
        entityId: string | null;
        recordId: string | null;
    }): boolean {
        const currentEntityId = this._record?.EntityInfo?.ID ?? null;
        const currentRecordId = this.getSerializedRecordId(this._record);
        if (snapshot.entityId !== null || snapshot.recordId !== null) {
            if (!currentEntityId || !currentRecordId || !snapshot.entityId || !snapshot.recordId) {
                return false;
            }
            return (
                UUIDsEqual(snapshot.entityId, currentEntityId) &&
                snapshot.recordId.toLowerCase() === currentRecordId.toLowerCase()
            );
        }
        return this._record === snapshot.record;
    }

    private recomputeRollup(): void {
        this._rollup = ComputeAnchoredCommentCounts(
            this._conversations,
            this.CurrentUser,
            this.EntityInfo,
            this._commentTypeCodeByConversationId
        );
    }

    private getSerializedRecordId(record: BaseEntity | null | undefined): string | null {
        if (!record?.IsSaved || !record.PrimaryKey) {
            return null;
        }
        const pairs = record.PrimaryKey.KeyValuePairs;
        if (!pairs || pairs.length === 0) {
            return null;
        }
        if (pairs.length === 1) {
            const val = pairs[0].Value;
            return val !== null && val !== undefined && String(val).trim().length > 0
                ? String(val).trim()
                : null;
        }
        return record.PrimaryKey.ToURLSegment();
    }

    private notifyChanged(): void {
        this._changed$.next();
    }
}
