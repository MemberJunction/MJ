import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    HostListener,
    Input,
    OnChanges,
    OnDestroy,
    OnInit,
    Output,
    SimpleChanges,
    ViewChild,
    inject
} from '@angular/core';
import { BaseEntity, CompositeKey, IMetadataProvider, LogError, RunView } from '@memberjunction/core';
import {
    AnchoredCommentRollup,
    COMMENT_TYPE_CODES,
    ConversationAnchorMetadata,
    ConversationAnchorType,
    ConversationEngine,
    MJCommentEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJFieldSuggestionEntity,
    ParseConversationAnchorMetadata,
    UserInfoEngine
} from '@memberjunction/core-entities';
import { EscapeHTML, EscapeSQLString, MJGlobal, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { Subscription } from 'rxjs';
import { EntitySubtypeUIDriverBase } from '../subtype-ui-driver/entity-subtype-ui-driver';
import { FormNavigationEvent } from '../types/navigation-events';
import type { CommentCardDriverContext } from './comment-card-driver-host.component';
import { FieldSuggestionCardComponent } from './field-suggestion-card.component';
import {
    FormCommentAnchorNavigationRequest,
    FormCommentAnchorTarget,
    FormRecordCommentsCoordinatorService
} from './form-record-comments-coordinator.service';
import {
    CommentAgentMode,
    CommentComposerSubmitEvent,
    CommentMentionItem,
    ExtractCommentMentionsByType,
    ParseCommentMentionTokens,
    SerializeCommentMentionsToWire
} from './unified-comment-composer/comment-mention-tokens';

// Ensure built-in comment subtype UI drivers are never tree-shaken before ClassFactory registration
const _BUILTIN_COMMENT_CARD_DRIVERS = [FieldSuggestionCardComponent];
void _BUILTIN_COMMENT_CARD_DRIVERS;

/**
 * Filter pill descriptor for filtering the Notes & suggestions panel by `MJ: Comment Types`.
 */
export interface RecordCommentTypeFilterOption {
    Code: string;
    Label: string;
    Icon: string | null;
    Count: number;
}

/**
 * Candidate user or AI agent shown in the `@mention` autocomplete menu inside the comment composer.
 */
export interface CommentMentionCandidate {
    Type: 'user' | 'agent';
    ID: string;
    Name: string;
    Subtitle: string | null;
}

/**
 * Plain-text segment of a parsed comment message.
 */
export interface RecordCommentMessageTextSegment {
    Kind: 'text';
    Text: string;
}

/**
 * Interactive `@mention` chip segment of a parsed comment message, linked to `MJ: Users` or `MJ: AI Agents`.
 */
export interface RecordCommentMessageMentionSegment {
    Kind: 'mention';
    MentionType: 'user' | 'agent';
    ID: string | null;
    Name: string;
    EntityName: 'MJ: Users' | 'MJ: AI Agents';
}

export type RecordCommentMessageSegment =
    | RecordCommentMessageTextSegment
    | RecordCommentMessageMentionSegment;

/**
 * View-model for a single anchored comment thread rendered in `<mj-record-comments>`.
 */
export interface RecordCommentThreadView {
    Conversation: MJConversationEntity;
    Comment: MJCommentEntity | null;
    FieldSuggestion: MJFieldSuggestionEntity | null;
    CommentTypeCode: string;
    UIDriverClass: string | null;
    DriverContext: CommentCardDriverContext | null;
    IsFieldSuggestion: boolean;
    ShowReplyComposer: boolean;
    IsDeepLinkActive: boolean;
    WorkingAgentName: string | null;
    Metadata: ConversationAnchorMetadata | null;
    AnchorType: ConversationAnchorType;
    AnchorKey: string | null;
    AnchorBadgeLabel: string;
    AnchorIcon: string;
    SectionGroupKey: string;
    SectionGroupTitle: string;
    SectionGroupIcon: string;
    QuotedValue: string | null;
    CurrentLiveValue: string | null;
    HasValueChangedSinceComment: boolean;
    RestrictedFields: readonly string[];
    Messages: readonly MJConversationDetailEntity[];
}

/**
 * Group of anchored comment threads organized by form section / location in the side-rail drawer.
 */
export interface RecordCommentSectionGroup {
    GroupKey: string;
    GroupTitle: string;
    GroupIcon: string;
    Threads: readonly RecordCommentThreadView[];
}

/**
 * Renders threaded, anchored record comments (`MJ: Conversations` + `MJ: Conversation Details`)
 * in either a right-hand slide-in `'drawer'` or an inline field/section-tethered `'popover'`.
 */
@Component({
    standalone: false,
    selector: 'mj-record-comments',
    templateUrl: './record-comments.component.html',
    styleUrls: ['./record-comments.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class MjRecordCommentsComponent extends BaseAngularComponent implements OnInit, OnChanges, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly hostRef = inject(ElementRef<HTMLElement>);
    public readonly Coordinator = inject(FormRecordCommentsCoordinatorService, { optional: true });

    public static readonly COMMENTS_WIDTH_SETTING_KEY = 'MJ_CommentsPanel_Width';
    public static readonly DEFAULT_DRAWER_WIDTH_PX = 400;
    public static readonly MIN_DRAWER_WIDTH_PX = 340;
    public static readonly MAX_DRAWER_WIDTH_PX = 860;

    @Input() Record: BaseEntity | null = null;
    @Input() Mode: 'drawer' | 'popover' | 'inline' = 'drawer';
    @Input() IsOpen = false;
    @Input() WidthPx = 400;

    @Output() Close = new EventEmitter<void>();
    @Output() CommentCountChange = new EventEmitter<number>();
    @Output() RollupChange = new EventEmitter<AnchoredCommentRollup>();
    @Output() NavigateToAnchor = new EventEmitter<FormCommentAnchorNavigationRequest>();
    @Output() Navigate = new EventEmitter<FormNavigationEvent>();
    @Output() WidthChanged = new EventEmitter<number>();

    @ViewChild('newThreadTextarea') private newThreadTextarea?: ElementRef<HTMLTextAreaElement>;

    public NewThreadMessage = '';
    public IsSubmittingNewThread = false;
    public ReplyDraftByConversationId = new Map<string, string>();
    public ExpandedDiscussionIds = new Set<string>();
    public SubmittingReplyConversationId: string | null = null;
    public ResolvingConversationId: string | null = null;
    public ErrorBannerMessage: string | null = null;
    public IsPopoverExpanded = false;
    public IsResizingDrawer = false;
    private drawerResizeCleanup: (() => void) | null = null;

    // @Mention autocomplete state
    public MentionCandidates: CommentMentionCandidate[] = [];
    public FilteredMentionCandidates: CommentMentionCandidate[] = [];
    public SelectedMentionsByContext = new Map<string, Map<string, CommentMentionCandidate>>();
    public ActiveMentionContext: {
        Target: 'new' | string; // 'new' or conversationId
        Query: string;
        TriggerIndex: number;
        SelectedIndex: number;
    } | null = null;
    private mentionCandidatesLoaded = false;

    // IME composition tracking (per modern-web-guidance `ime-safe-enter-submit`)
    private lastCompositionEndAt: number | null = null;

    private coordinatorSub: Subscription | null = null;
    private mentionSearchTimer: ReturnType<typeof setTimeout> | null = null;
    private lastSearchedMentionQuery = '';
    private lastScrolledDeepLinkKey = '';

    public ngOnInit(): void {
        this.loadPersistedDrawerWidth();
        if (this.Coordinator) {
            this.coordinatorSub = this.Coordinator.Changed$.subscribe(() => {
                const rollup = this.Coordinator!.Rollup;
                this.CommentCountChange.emit(rollup.TotalOpenCount);
                this.RollupChange.emit(rollup);
                this.scheduleDeepLinkScroll();
                this.cdr.markForCheck();
            });
            if (this.Record) {
                this.Coordinator.BindRecord(this.Record, this.ProviderToUse);
            }
            this.scheduleDeepLinkScroll();
        }
    }

    public IsMessageDeepLinkActive(messageId: string | null | undefined): boolean {
        const activeId = this.Coordinator?.ActiveMessageID;
        return Boolean(activeId && messageId && UUIDsEqual(activeId, messageId));
    }

    private scheduleDeepLinkScroll(): void {
        if (this.Mode === 'popover') {
            return;
        }
        const activeThreadId = this.Coordinator?.ActiveThreadID ?? null;
        const activeMessageId = this.Coordinator?.ActiveMessageID ?? null;
        if (!activeThreadId && !activeMessageId) {
            this.lastScrolledDeepLinkKey = '';
            return;
        }
        const key = `${activeThreadId ?? ''}::${activeMessageId ?? ''}`;
        if (key === this.lastScrolledDeepLinkKey) {
            return;
        }
        this.lastScrolledDeepLinkKey = key;
        setTimeout(() => {
            const hostEl: HTMLElement | null = this.hostRef?.nativeElement ?? null;
            if (!hostEl) {
                return;
            }
            let target: HTMLElement | null = null;
            if (activeMessageId) {
                const escapedMsg = activeMessageId.replace(/["\\]/g, '\\$&');
                target = hostEl.querySelector(`[data-message-id="${escapedMsg}"]`);
            }
            if (!target && activeThreadId) {
                const escapedConv = activeThreadId.replace(/["\\]/g, '\\$&');
                target = hostEl.querySelector(`[data-conversation-id="${escapedConv}"]`);
            }
            target?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        }, 80);
    }

    public get EffectiveDrawerWidthPx(): number {
        if (this.WidthPx > 0) {
            return Math.max(
                MjRecordCommentsComponent.MIN_DRAWER_WIDTH_PX,
                Math.min(MjRecordCommentsComponent.MAX_DRAWER_WIDTH_PX, this.WidthPx)
            );
        }
        return MjRecordCommentsComponent.DEFAULT_DRAWER_WIDTH_PX;
    }

    private loadPersistedDrawerWidth(): void {
        if (this.Mode !== 'drawer') return;
        try {
            const saved = UserInfoEngine.Instance.GetSetting(MjRecordCommentsComponent.COMMENTS_WIDTH_SETTING_KEY);
            if (saved) {
                const parsed = parseInt(saved, 10);
                if (!isNaN(parsed) && parsed > 0) {
                    this.WidthPx = Math.max(
                        MjRecordCommentsComponent.MIN_DRAWER_WIDTH_PX,
                        Math.min(MjRecordCommentsComponent.MAX_DRAWER_WIDTH_PX, parsed)
                    );
                }
            }
        } catch {
            // Fall back to default width when UserInfoEngine is not initialized (e.g. unit tests)
        }
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if (changes['Record'] && this.Coordinator) {
            this.Coordinator.BindRecord(this.Record, this.ProviderToUse);
        }
        if (changes['IsOpen'] && this.IsOpen) {
            if (this.Coordinator && !this.Coordinator.IsLoaded && !this.Coordinator.IsLoading) {
                void this.Coordinator.LoadForRecord(this.Record, this.ProviderToUse);
            }
            setTimeout(() => {
                this.newThreadTextarea?.nativeElement?.focus();
            }, 40);
        }
    }

    public ngOnDestroy(): void {
        this.coordinatorSub?.unsubscribe();
        this.coordinatorSub = null;
        this.drawerResizeCleanup?.();
        this.drawerResizeCleanup = null;
        if (this.mentionSearchTimer) {
            clearTimeout(this.mentionSearchTimer);
            this.mentionSearchTimer = null;
        }
    }

    public get CanUserPostComments(): boolean {
        const entityInfo = this.Record?.EntityInfo;
        if (!entityInfo) return true;
        if (entityInfo.AllowRecordComments === false) return false;
        const user = this.Coordinator?.CurrentUser ?? this.ProviderToUse?.CurrentUser;
        if (!user) return true;
        return typeof entityInfo.CanUserComment === 'function' ? entityInfo.CanUserComment(user) : true;
    }

    @HostListener('document:keydown.escape', ['$event'])
    public OnEscapeKey(event: Event): void {
        if (this.ActiveMentionContext) {
            this.ActiveMentionContext = null;
            event.stopPropagation();
            this.cdr.markForCheck();
            return;
        }
        if (this.Mode === 'popover' && this.PopoverTarget) {
            this.OnClose();
            event.stopPropagation();
        }
    }

    public get PopoverTarget(): FormCommentAnchorTarget | null {
        return this.Coordinator?.ActivePopoverTarget ?? null;
    }

    public get PopoverStyle(): Record<string, string> {
        const rect = this.PopoverTarget?.AnchorRect;
        const cardWidth = this.IsPopoverExpanded ? 560 : 400;
        const cardMaxHeight = this.IsPopoverExpanded ? 640 : 480;
        if (!rect || typeof window === 'undefined') {
            return {
                top: '96px',
                right: '24px',
                width: `${cardWidth}px`
            };
        }
        const viewportW = window.innerWidth || 1280;
        const viewportH = window.innerHeight || 800;

        let left = rect.left;
        if (left + cardWidth + 16 > viewportW) {
            left = Math.max(16, viewportW - cardWidth - 16);
        }
        let top = rect.bottom + 8;
        if (top + cardMaxHeight > viewportH && rect.top - cardMaxHeight - 8 > 16) {
            top = Math.max(16, rect.top - Math.min(cardMaxHeight, 340) - 8);
        } else if (top + 280 > viewportH) {
            top = Math.max(16, viewportH - Math.min(cardMaxHeight, viewportH - 32));
        }
        return {
            top: `${Math.round(top)}px`,
            left: `${Math.round(left)}px`,
            width: `${cardWidth}px`
        };
    }

    public OnTogglePopoverExpand(): void {
        this.IsPopoverExpanded = !this.IsPopoverExpanded;
        this.cdr.markForCheck();
    }

    public OnDrawerResizeStart(event: MouseEvent): void {
        event.preventDefault();
        event.stopPropagation();
        if (typeof window === 'undefined') return;

        this.IsResizingDrawer = true;
        const onMouseMove = (moveEvent: MouseEvent) => {
            const viewportW = window.innerWidth || 1280;
            const desiredWidth = viewportW - moveEvent.clientX;
            this.WidthPx = Math.max(
                MjRecordCommentsComponent.MIN_DRAWER_WIDTH_PX,
                Math.min(MjRecordCommentsComponent.MAX_DRAWER_WIDTH_PX, Math.round(desiredWidth))
            );
            this.cdr.markForCheck();
        };
        const onMouseUp = () => {
            this.IsResizingDrawer = false;
            this.drawerResizeCleanup?.();
            this.drawerResizeCleanup = null;
            this.PersistDrawerWidth(this.WidthPx);
            this.cdr.markForCheck();
        };

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
        this.drawerResizeCleanup = () => {
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
        };
    }

    /**
     * Persists the comments drawer width in `UserInfoEngine` (`MJ_CommentsPanel_Width`) and emits `WidthChanged`.
     */
    public PersistDrawerWidth(widthPx: number): void {
        const clamped = Math.max(
            MjRecordCommentsComponent.MIN_DRAWER_WIDTH_PX,
            Math.min(MjRecordCommentsComponent.MAX_DRAWER_WIDTH_PX, Math.round(widthPx))
        );
        this.WidthPx = clamped;
        this.WidthChanged.emit(clamped);
        try {
            UserInfoEngine.Instance.SetSettingDebounced(
                MjRecordCommentsComponent.COMMENTS_WIDTH_SETTING_KEY,
                String(clamped)
            );
        } catch {
            // Ignore when UserInfoEngine is not initialized in unit tests
        }
    }

    public get StatusFilter(): 'open' | 'resolved' | 'all' {
        return this.Coordinator?.DrawerStatusFilter ?? 'open';
    }

    public get TypeFilter(): string {
        return this.Mode === 'popover'
            ? (this.Coordinator?.PopoverTypeFilter ?? 'all')
            : (this.Coordinator?.DrawerTypeFilter ?? 'all');
    }

    public get TargetFilter(): FormCommentAnchorTarget | null {
        return this.Mode === 'popover'
            ? this.PopoverTarget
            : (this.Coordinator?.DrawerTargetFilter ?? null);
    }

    public get OpenCount(): number {
        return this.Coordinator?.Rollup.TotalOpenCount ?? 0;
    }

    public get ResolvedCount(): number {
        return this.Coordinator?.Rollup.TotalResolvedCount ?? 0;
    }

    public get IsLoading(): boolean {
        return this.Coordinator?.IsLoading ?? false;
    }

    /**
     * Type filter pills (`All`, `Notes`, `Suggestions`, plus any custom `MJ: Comment Types`
     * enabled on the entity or present on the record's anchored threads).
     */
    public get AvailableTypeFilters(): RecordCommentTypeFilterOption[] {
        const coordinator = this.Coordinator;
        const candidates = coordinator ? this.getStatusAndTargetFilteredConversations(coordinator) : [];
        const countsByCode = new Map<string, number>();
        for (const conv of candidates) {
            const code = coordinator!.GetCommentTypeCodeForConversation(conv.ID);
            countsByCode.set(code, (countsByCode.get(code) ?? 0) + 1);
        }

        const noteCount = countsByCode.get(COMMENT_TYPE_CODES.COMMENT) ?? 0;
        const suggestionCount = countsByCode.get(COMMENT_TYPE_CODES.FIELD_SUGGESTION) ?? 0;
        const options: RecordCommentTypeFilterOption[] = [
            { Code: 'all', Label: 'All', Icon: null, Count: candidates.length },
            {
                Code: COMMENT_TYPE_CODES.COMMENT,
                Label: 'Notes',
                Icon: 'fa-regular fa-comment-dots',
                Count: noteCount
            },
            {
                Code: COMMENT_TYPE_CODES.FIELD_SUGGESTION,
                Label: 'Suggestions',
                Icon: 'fa-solid fa-wand-magic-sparkles',
                Count: suggestionCount
            }
        ];

        // Append any custom registered comment types present on threads or configured on the entity
        const knownCodes = new Set<string>(['ALL', COMMENT_TYPE_CODES.COMMENT, COMMENT_TYPE_CODES.FIELD_SUGGESTION]);
        for (const [code, count] of countsByCode.entries()) {
            if (knownCodes.has(code)) continue;
            knownCodes.add(code);
            const ct =
                typeof ConversationEngine.Instance.CommentTypeByCode === 'function'
                    ? ConversationEngine.Instance.CommentTypeByCode(code)
                    : undefined;
            options.push({
                Code: code,
                Label: ct?.Name ?? code,
                Icon: 'fa-regular fa-comment',
                Count: count
            });
        }

        return options;
    }

    public get ShowPopoverTypeFilters(): boolean {
        if (this.Mode !== 'popover') return false;
        const filters = this.AvailableTypeFilters;
        const nonZeroSpecific = filters.filter((f) => f.Code !== 'all' && f.Count > 0);
        return nonZeroSpecific.length > 1 || this.TypeFilter !== 'all';
    }

    public get VisibleThreads(): RecordCommentThreadView[] {
        const coordinator = this.Coordinator;
        if (!coordinator) return [];

        const activeTypeFilter = (this.TypeFilter || 'all').trim().toUpperCase();
        const filteredConvs = this.getStatusAndTargetFilteredConversations(coordinator);

        const out: RecordCommentThreadView[] = [];
        for (const conv of filteredConvs) {
            const typeCode = coordinator.GetCommentTypeCodeForConversation(conv.ID);
            if (activeTypeFilter !== 'ALL' && typeCode !== activeTypeFilter) {
                continue;
            }
            const meta = ParseConversationAnchorMetadata(conv.AnchorMetadataObject ?? conv.AnchorMetadata);
            out.push(this.buildThreadView(conv, meta, coordinator.GetDetailsForConversation(conv.ID)));
        }

        return out;
    }

    private getStatusAndTargetFilteredConversations(
        coordinator: FormRecordCommentsCoordinatorService
    ): MJConversationEntity[] {
        const statusFilter = this.Mode === 'popover' ? 'open' : this.StatusFilter;
        const targetFilter = this.TargetFilter;
        const out: MJConversationEntity[] = [];
        for (const conv of coordinator.Conversations) {
            if (!conv.AnchorType) continue;
            if (statusFilter === 'open' && conv.IsResolved) continue;
            if (statusFilter === 'resolved' && !conv.IsResolved) continue;
            if (targetFilter) {
                const meta = ParseConversationAnchorMetadata(conv.AnchorMetadataObject ?? conv.AnchorMetadata);
                if (!this.matchesTargetFilter(conv, meta, targetFilter)) {
                    continue;
                }
            }
            out.push(conv);
        }
        return out;
    }

    /**
     * Organizes `VisibleThreads` into logical section groups (`Details / Model Overview`,
     * `System Metadata`, `Record Comments`, etc.) so the side-rail drawer shows all record
     * comments clearly organized in one place.
     */
    public get GroupedVisibleThreads(): RecordCommentSectionGroup[] {
        const threads = this.VisibleThreads;
        if (threads.length === 0) return [];

        const groupsByKey = new Map<string, { GroupKey: string; GroupTitle: string; GroupIcon: string; Threads: RecordCommentThreadView[] }>();
        for (const thread of threads) {
            const key = thread.SectionGroupKey;
            let group = groupsByKey.get(key);
            if (!group) {
                group = {
                    GroupKey: key,
                    GroupTitle: thread.SectionGroupTitle,
                    GroupIcon: thread.SectionGroupIcon,
                    Threads: []
                };
                groupsByKey.set(key, group);
            }
            group.Threads.push(thread);
        }

        return Array.from(groupsByKey.values());
    }

    public OnStatusFilterChange(status: 'open' | 'resolved' | 'all'): void {
        this.Coordinator?.SetDrawerStatusFilter(status);
    }

    public OnTypeFilterChange(typeCode: string): void {
        if (this.Mode === 'popover') {
            this.Coordinator?.SetPopoverTypeFilter(typeCode);
        } else {
            this.Coordinator?.SetDrawerTypeFilter(typeCode);
        }
    }

    public OnDiscussThread(conversationId: string): void {
        if (!this.ExpandedDiscussionIds) {
            this.ExpandedDiscussionIds = new Set<string>();
        }
        this.ExpandedDiscussionIds.add(NormalizeUUID(conversationId));
        this.cdr?.markForCheck();
        const inputId =
            this.Mode === 'popover'
                ? `mj-popover-reply-${conversationId}`
                : `mj-reply-${conversationId}`;
        setTimeout(() => {
            const hostEl: HTMLElement | null = this.hostRef?.nativeElement ?? null;
            const scopedMatch = hostEl
                ? Array.from(hostEl.querySelectorAll('textarea')).find(
                      (node: HTMLTextAreaElement) => node.id === inputId
                  )
                : undefined;
            const el =
                scopedMatch ??
                (typeof document !== 'undefined'
                    ? (document.getElementById(inputId) as HTMLTextAreaElement | null)
                    : null);
            el?.focus();
        }, 20);
    }

    public OnDriverRecordMutated(): void {
        this.cdr?.markForCheck();
    }

    public OnClearTargetFilter(): void {
        this.Coordinator?.SetDrawerTargetFilter(null);
    }

    public OnSwitchPopoverToDrawer(): void {
        const activeType = this.Coordinator?.PopoverTypeFilter ?? 'all';
        this.IsPopoverExpanded = false;
        this.Coordinator?.SetDrawerTypeFilter(activeType);
        this.Coordinator?.SetDrawerOpen(true, null);
    }

    public OnClose(): void {
        if (this.Mode === 'popover') {
            this.Coordinator?.ClosePopover();
        } else {
            this.Coordinator?.SetDrawerOpen(false);
        }
        this.Close.emit();
    }

    public OnRefresh(): void {
        void this.Coordinator?.LoadForRecord(this.Record, this.ProviderToUse, true);
    }

    public OnAnchorBadgeClick(thread: RecordCommentThreadView): void {
        const req: FormCommentAnchorNavigationRequest = {
            AnchorType: thread.AnchorType,
            AnchorKey: thread.AnchorKey,
            SectionKey: thread.Metadata?.sectionKey ?? (thread.AnchorType === 'Section' ? thread.AnchorKey : null),
            GroupKey: thread.Metadata?.groupKey ?? (thread.AnchorType === 'Group' ? thread.AnchorKey : null)
        };
        this.Coordinator?.RequestNavigateToAnchor(req);
        this.NavigateToAnchor.emit(req);
        if (this.Mode === 'popover') {
            this.Coordinator?.ClosePopover();
        }
    }

    /**
     * Records the native `event.timeStamp` on `compositionend` per `ime-safe-enter-submit`
     * to prevent premature submission on Safari where `compositionend` fires before `keydown`.
     */
    public OnComposerCompositionEnd(event: CompositionEvent): void {
        this.lastCompositionEndAt = event.timeStamp;
    }

    /**
     * Handles keyboard navigation in `@mention` menu and IME-safe `Enter` (without `Shift`)
     * or `Cmd/Ctrl+Enter` submission in comment textareas.
     */
    public OnComposerKeydown(event: KeyboardEvent, contextKey: 'new' | string): void {
        if (this.ActiveMentionContext && this.ActiveMentionContext.Target === contextKey && this.FilteredMentionCandidates.length > 0) {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                this.ActiveMentionContext.SelectedIndex =
                    (this.ActiveMentionContext.SelectedIndex + 1) % this.FilteredMentionCandidates.length;
                this.cdr.markForCheck();
                return;
            }
            if (event.key === 'ArrowUp') {
                event.preventDefault();
                this.ActiveMentionContext.SelectedIndex =
                    (this.ActiveMentionContext.SelectedIndex - 1 + this.FilteredMentionCandidates.length) %
                    this.FilteredMentionCandidates.length;
                this.cdr.markForCheck();
                return;
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
                if (event.isComposing || event.keyCode === 229) {
                    return;
                }
                event.preventDefault();
                const chosen = this.FilteredMentionCandidates[this.ActiveMentionContext.SelectedIndex];
                if (chosen) {
                    this.InsertMentionCandidate(chosen, contextKey);
                }
                return;
            }
        }

        const isCmdOrCtrlEnter = event.key === 'Enter' && (event.metaKey || event.ctrlKey);
        const isPlainEnter = event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;

        if (isCmdOrCtrlEnter || isPlainEnter) {
            event.preventDefault();

            if (isPlainEnter) {
                if (event.isComposing || event.keyCode === 229) {
                    return;
                }
                if (
                    this.lastCompositionEndAt !== null &&
                    Math.abs(event.timeStamp - this.lastCompositionEndAt) < 50
                ) {
                    return;
                }
            }

            if (contextKey === 'new') {
                void this.OnSubmitNewThread();
            } else {
                void this.OnSubmitReply(contextKey);
            }
        }
    }

    public OnNewThreadInput(event: Event): void {
        const textarea = event.target as HTMLTextAreaElement;
        this.NewThreadMessage = textarea.value;
        this.updateMentionAutocomplete('new', textarea.value, textarea.selectionStart ?? textarea.value.length);
    }

    public OnReplyInput(conversationId: string, event: Event): void {
        const textarea = event.target as HTMLTextAreaElement;
        this.ReplyDraftByConversationId.set(NormalizeUUID(conversationId), textarea.value);
        this.updateMentionAutocomplete(conversationId, textarea.value, textarea.selectionStart ?? textarea.value.length);
    }

    public GetReplyDraft(conversationId: string): string {
        return this.ReplyDraftByConversationId.get(NormalizeUUID(conversationId)) ?? '';
    }

    public InsertMentionCandidate(candidate: CommentMentionCandidate, contextKey: 'new' | string): void {
        const active = this.ActiveMentionContext;
        if (!active) return;

        const normKey = contextKey === 'new' ? 'new' : NormalizeUUID(contextKey);
        let contextMap = this.SelectedMentionsByContext.get(normKey);
        if (!contextMap) {
            contextMap = new Map<string, CommentMentionCandidate>();
            this.SelectedMentionsByContext.set(normKey, contextMap);
        }
        contextMap.set(candidate.Name.trim().toLowerCase(), candidate);

        const displayToken = `@${candidate.Name} `;
        const currentText = contextKey === 'new' ? this.NewThreadMessage : this.GetReplyDraft(contextKey);
        const before = currentText.slice(0, active.TriggerIndex);
        const after = currentText.slice(active.TriggerIndex + 1 + active.Query.length);
        const updated = `${before}${displayToken}${after}`;

        if (contextKey === 'new') {
            this.NewThreadMessage = updated;
        } else {
            this.ReplyDraftByConversationId.set(normKey, updated);
        }
        this.ActiveMentionContext = null;
        this.cdr.markForCheck();
    }

    /**
     * Returns the list of mentioned users/agents currently present in the draft for `contextKey`,
     * used to render interactive tagged chips right inside the composer.
     */
    public GetDraftMentions(contextKey: 'new' | string): CommentMentionCandidate[] {
        const normKey = contextKey === 'new' ? 'new' : NormalizeUUID(contextKey);
        const text = (contextKey === 'new' ? this.NewThreadMessage : this.GetReplyDraft(contextKey)).toLowerCase();
        if (!text.includes('@')) return [];

        const candidatesByName = new Map<string, CommentMentionCandidate>();
        const contextMap = this.SelectedMentionsByContext.get(normKey);
        if (contextMap) {
            for (const [k, v] of contextMap.entries()) {
                candidatesByName.set(k, v);
            }
        }
        for (const cand of this.MentionCandidates ?? []) {
            const key = cand.Name.trim().toLowerCase();
            if (!candidatesByName.has(key)) {
                candidatesByName.set(key, cand);
            }
        }

        const matched: CommentMentionCandidate[] = [];
        for (const [nameLower, cand] of candidatesByName.entries()) {
            if (nameLower && text.includes(`@${nameLower}`)) {
                matched.push(cand);
            }
        }
        return matched;
    }

    /**
     * Removes a tagged mention chip from the composer draft.
     */
    public RemoveDraftMention(candidate: CommentMentionCandidate, contextKey: 'new' | string): void {
        const normKey = contextKey === 'new' ? 'new' : NormalizeUUID(contextKey);
        this.SelectedMentionsByContext.get(normKey)?.delete(candidate.Name.trim().toLowerCase());

        const currentText = contextKey === 'new' ? this.NewThreadMessage : this.GetReplyDraft(contextKey);
        const escapedName = candidate.Name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const cleaned = currentText.replace(new RegExp(`@${escapedName}\\s?`, 'gi'), '').trimStart();

        if (contextKey === 'new') {
            this.NewThreadMessage = cleaned;
        } else {
            this.ReplyDraftByConversationId.set(normKey, cleaned);
        }
        this.cdr.markForCheck();
    }

    /**
     * Converts human-readable `@Name` mentions in a composer draft into canonical
     * `@{"type":"user"|"agent","id":"...","name":"..."}` wire tokens before saving.
     */
    public SerializeMentionsForWire(rawText: string, contextKey: 'new' | string): string {
        if (!rawText || !rawText.includes('@')) {
            return rawText;
        }
        const normKey = contextKey === 'new' ? 'new' : NormalizeUUID(contextKey);
        const items: CommentMentionItem[] = [];
        const contextMap = this.SelectedMentionsByContext.get(normKey);
        if (contextMap) {
            for (const cand of contextMap.values()) {
                items.push({
                    Type: cand.Type,
                    ID: cand.ID,
                    Name: cand.Name,
                    Subtitle: cand.Subtitle
                });
            }
        }
        for (const cand of this.MentionCandidates ?? []) {
            items.push({
                Type: cand.Type,
                ID: cand.ID,
                Name: cand.Name,
                Subtitle: cand.Subtitle
            });
        }
        return SerializeCommentMentionsToWire(rawText, items);
    }

    public OnNewThreadDraftChange(value: string): void {
        this.NewThreadMessage = value;
        this.cdr.markForCheck();
    }

    public OnReplyDraftChange(conversationId: string, value: string): void {
        this.ReplyDraftByConversationId.set(NormalizeUUID(conversationId), value);
        this.cdr.markForCheck();
    }

    public async OnNewThreadComposerSubmit(event: CommentComposerSubmitEvent): Promise<void> {
        const text = event.WireText.trim();
        if (!text || this.IsSubmittingNewThread || !this.Coordinator) {
            return;
        }
        this.NewThreadMessage = event.PlainText;
        await this.submitNewThreadWireText(text, event.AgentMentions, event.AgentMode);
    }

    public async OnReplyComposerSubmit(
        conversationId: string,
        event: CommentComposerSubmitEvent
    ): Promise<void> {
        const normId = NormalizeUUID(conversationId);
        const text = event.WireText.trim();
        if (!text || this.SubmittingReplyConversationId || !this.Coordinator) {
            return;
        }
        this.ReplyDraftByConversationId.set(normId, event.PlainText);
        await this.submitReplyWireText(conversationId, text, event.AgentMentions, event.AgentMode);
    }

    public async OnSubmitNewThread(): Promise<void> {
        const rawText = this.NewThreadMessage.trim();
        if (!rawText || this.IsSubmittingNewThread || !this.Coordinator) {
            return;
        }
        const text = this.SerializeMentionsForWire(rawText, 'new');
        const { AgentMentions } = ExtractCommentMentionsByType(text);
        await this.submitNewThreadWireText(text, AgentMentions, 'suggest');
    }

    private async submitNewThreadWireText(
        text: string,
        agentMentions: ReadonlyArray<CommentMentionItem>,
        agentMode: CommentAgentMode
    ): Promise<void> {
        if (!this.Coordinator) {
            return;
        }
        this.IsSubmittingNewThread = true;
        this.ErrorBannerMessage = null;
        this.cdr.markForCheck();

        try {
            const target = this.TargetFilter;
            const anchorType: ConversationAnchorType = target?.AnchorType ?? 'Record';
            const anchorKey = target?.AnchorKey ?? null;
            const fieldInfo =
                anchorType === 'Field' && anchorKey
                    ? this.Record?.EntityInfo?.Fields.find(
                          (f) => f.Name.toLowerCase() === anchorKey.toLowerCase()
                      )
                    : undefined;
            const isProtectedField = Boolean(fieldInfo?.HasFieldPermissions || fieldInfo?.Encrypt);
            const metadata: ConversationAnchorMetadata = {
                anchorDisplayName: target?.Label || this.Record?.EntityInfo?.DisplayNameOrName || 'Record Comment',
                fieldName: anchorType === 'Field' ? (anchorKey ?? undefined) : undefined,
                sectionKey: target?.SectionKey,
                sectionDisplayName: target?.SectionDisplayName,
                groupKey: target?.GroupKey,
                groupDisplayName: target?.GroupDisplayName,
                quotedValue: isProtectedField ? undefined : target?.QuotedValue
            };

            const created = await this.Coordinator.StartAnchoredThread({
                AnchorType: anchorType,
                AnchorKey: anchorKey,
                AnchorMetadata: metadata,
                Message: text,
                Name: target?.Label ? `${target.Label} Comment` : undefined
            });
            this.NewThreadMessage = '';
            this.SelectedMentionsByContext.delete('new');
            this.ActiveMentionContext = null;

            if (created?.ID && agentMentions.length > 0) {
                const details = this.Coordinator.GetDetailsForConversation(created.ID);
                const firstDetailId = details.length > 0 ? details[0].ID : null;
                void this.invokeMentionedAgents(created.ID, firstDetailId, text, agentMentions, agentMode);
            }
        } catch (error) {
            this.ErrorBannerMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.IsSubmittingNewThread = false;
            this.cdr.markForCheck();
        }
    }

    public async OnSubmitReply(conversationId: string): Promise<void> {
        const normId = NormalizeUUID(conversationId);
        const rawText = (this.ReplyDraftByConversationId.get(normId) ?? '').trim();
        if (!rawText || this.SubmittingReplyConversationId || !this.Coordinator) {
            return;
        }
        const text = this.SerializeMentionsForWire(rawText, normId);
        const { AgentMentions } = ExtractCommentMentionsByType(text);
        await this.submitReplyWireText(conversationId, text, AgentMentions, 'suggest');
    }

    private async submitReplyWireText(
        conversationId: string,
        text: string,
        agentMentions: ReadonlyArray<CommentMentionItem>,
        agentMode: CommentAgentMode
    ): Promise<void> {
        if (!this.Coordinator) {
            return;
        }
        const normId = NormalizeUUID(conversationId);
        this.SubmittingReplyConversationId = conversationId;
        this.ErrorBannerMessage = null;
        this.cdr.markForCheck();

        try {
            const detail = await this.Coordinator.PostReply(conversationId, text);
            this.ReplyDraftByConversationId.delete(normId);
            this.SelectedMentionsByContext.delete(normId);
            this.ActiveMentionContext = null;

            if (agentMentions.length > 0) {
                void this.invokeMentionedAgents(
                    conversationId,
                    detail?.ID ?? null,
                    text,
                    agentMentions,
                    agentMode
                );
            }
        } catch (error) {
            this.ErrorBannerMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.SubmittingReplyConversationId = null;
            this.cdr.markForCheck();
        }
    }

    private async invokeMentionedAgents(
        conversationId: string,
        detailId: string | null,
        prompt: string,
        agentMentions: ReadonlyArray<CommentMentionItem>,
        mode: CommentAgentMode
    ): Promise<void> {
        if (!this.Coordinator || typeof this.Coordinator.InvokeAgentInThread !== 'function') {
            return;
        }
        for (const agent of agentMentions) {
            if (!agent.ID) {
                continue;
            }
            const res = await this.Coordinator.InvokeAgentInThread({
                ConversationID: conversationId,
                MessageDetailID: detailId,
                AgentID: agent.ID,
                AgentName: agent.Name,
                Prompt: prompt,
                Mode: mode
            });
            if (!res.Success && res.ErrorMessage) {
                this.ErrorBannerMessage = res.ErrorMessage;
                this.cdr.markForCheck();
            }
        }
    }

    public async OnToggleResolve(thread: RecordCommentThreadView, event: Event): Promise<void> {
        event.stopPropagation();
        if (this.ResolvingConversationId || !this.Coordinator) return;

        const convId = thread.Conversation.ID;
        this.ResolvingConversationId = convId;
        this.ErrorBannerMessage = null;
        this.cdr.markForCheck();

        try {
            await this.Coordinator.ToggleResolved(convId, !thread.Conversation.IsResolved);
        } catch (error) {
            this.ErrorBannerMessage = error instanceof Error ? error.message : String(error);
        } finally {
            this.ResolvingConversationId = null;
            this.cdr.markForCheck();
        }
    }

    /**
     * Relays record navigation events emitted by clickable `@mention` chips (`[mjRecordLink]`)
     * to the parent `<mj-record-form-container>` and closes the inline popover when active.
     */
    public OnMentionRecordNavigate(event: FormNavigationEvent): void {
        this.Navigate.emit(event);
        if (this.Mode === 'popover') {
            this.Coordinator?.ClosePopover();
        }
    }

    public OnMentionPillClick(mention: CommentMentionItem): void {
        if (!mention.ID) {
            return;
        }
        const entityName = mention.Type === 'agent' ? 'MJ: AI Agents' : 'MJ: Users';
        const entityInfo = this.ProviderToUse?.EntityByName(entityName);
        const primaryKey = entityInfo
            ? CompositeKey.FromURLSegment(entityInfo, mention.ID)
            : CompositeKey.FromID(mention.ID); // first-pk-ok: MJ: AI Agents / MJ: Users core entities
        this.OnMentionRecordNavigate({
            Kind: 'record',
            EntityName: entityName,
            PrimaryKey: primaryKey
        });
    }

    /**
     * Parses a comment message into strongly-typed text and `@mention` segments so the template
     * can render interactive chips for tagged users (`MJ: Users`) and agents (`MJ: AI Agents`).
     */
    public ParseMessageSegments(rawMessage: string | null | undefined): RecordCommentMessageSegment[] {
        const text = (rawMessage ?? '').trim();
        if (!text) return [];

        return ParseCommentMentionTokens(text).map((seg) => {
            if (seg.Kind === 'mention') {
                return {
                    Kind: 'mention',
                    MentionType: seg.Mention.Type,
                    ID: seg.Mention.ID || null,
                    Name: seg.Mention.Name,
                    EntityName: seg.Mention.Type === 'agent' ? 'MJ: AI Agents' : 'MJ: Users'
                };
            }
            return {
                Kind: 'text',
                Text: seg.Text
            };
        });
    }

    /**
     * Renders a message body as safe HTML with `@mention` tokens styled as pill badges.
     */
    public FormatMessageHtml(rawMessage: string | null | undefined): string {
        const segments = this.ParseMessageSegments(rawMessage);
        if (segments.length === 0) return '';

        return segments
            .map((seg) => {
                if (seg.Kind === 'mention') {
                    const idAttr = seg.ID ? ` data-mention-id="${EscapeHTML(seg.ID)}"` : '';
                    const entityAttr = ` data-entity-name="${EscapeHTML(seg.EntityName)}"`;
                    return `<span class="mj-record-comments__mention-pill mj-record-comments__mention-pill--${seg.MentionType}"${idAttr}${entityAttr}>@${EscapeHTML(seg.Name)}</span>`;
                }
                return EscapeHTML(seg.Text).replace(/\n/g, '<br>');
            })
            .join('');
    }

    public FormatAuthorName(detail: MJConversationDetailEntity): string {
        if (detail.Role === 'AI') {
            const agentName = detail.Agent?.trim();
            if (agentName) {
                return agentName;
            }
            if (detail.ConversationID) {
                const workingAgent = this.Coordinator?.GetWorkingAgentName?.(detail.ConversationID)?.trim();
                if (workingAgent) {
                    return workingAgent;
                }
            }
            return 'AI Assistant';
        }
        return detail.User?.trim() || 'User';
    }

    public FormatAuthorInitials(detail: MJConversationDetailEntity): string {
        if (detail.Role === 'AI') {
            const agentName = detail.Agent?.trim();
            if (!agentName) {
                return 'AI';
            }
            const words = agentName.split(/\s+/).filter(Boolean);
            if (words.length >= 2) {
                return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
            }
            return agentName.slice(0, 2).toUpperCase();
        }
        const name = (detail.User || 'User').trim();
        const words = name.split(/\s+/).filter(Boolean);
        if (words.length >= 2) {
            return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
        }
        return name.slice(0, 2).toUpperCase();
    }

    public FormatRelativeTime(value: Date | string | null | undefined): string {
        if (!value) return '';
        const date = value instanceof Date ? value : new Date(String(value));
        if (isNaN(date.getTime())) return '';
        const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
        if (diffSec < 45) return 'Just now';
        if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
        if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
        return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }

    private matchesTargetFilter(
        conv: MJConversationEntity,
        meta: ConversationAnchorMetadata | null,
        target: FormCommentAnchorTarget
    ): boolean {
        const targetKeyLower = (target.AnchorKey ?? '').trim().toLowerCase();
        if (target.AnchorType === 'Field') {
            if (conv.AnchorType !== 'Field') return false;
            const convField = (conv.AnchorKey || meta?.fieldName || '').trim().toLowerCase();
            return convField === targetKeyLower;
        }
        if (target.AnchorType === 'Section') {
            if (conv.AnchorType === 'Section' && (conv.AnchorKey ?? '').trim().toLowerCase() === targetKeyLower) {
                return true;
            }
            return (meta?.sectionKey ?? '').trim().toLowerCase() === targetKeyLower;
        }
        if (target.AnchorType === 'Group') {
            if (conv.AnchorType === 'Group' && (conv.AnchorKey ?? '').trim().toLowerCase() === targetKeyLower) {
                return true;
            }
            return (meta?.groupKey ?? '').trim().toLowerCase() === targetKeyLower;
        }
        return conv.AnchorType === target.AnchorType;
    }

    private buildThreadView(
        conv: MJConversationEntity,
        meta: ConversationAnchorMetadata | null,
        messages: readonly MJConversationDetailEntity[]
    ): RecordCommentThreadView {
        const anchorType = conv.AnchorType ?? 'Record';
        const anchorKey = conv.AnchorKey ?? null;
        const badgeLabel = this.resolveAnchorBadgeLabel(anchorType, anchorKey, meta);
        const icon = this.resolveAnchorIcon(anchorType);
        const sectionGroup = this.resolveSectionGroup(anchorType, anchorKey, meta);

        const coordinator = this.Coordinator ?? null;
        const comment = coordinator?.GetCommentForConversation(conv.ID) ?? null;
        const suggestion = coordinator?.GetSuggestionForConversation(conv.ID) ?? null;
        const commentTypeCode =
            coordinator?.GetCommentTypeCodeForConversation(conv.ID) ?? COMMENT_TYPE_CODES.COMMENT;
        const commentType = coordinator?.GetCommentTypeForConversation(conv.ID) ?? null;
        const isFieldSuggestion =
            commentTypeCode === COMMENT_TYPE_CODES.FIELD_SUGGESTION || suggestion !== null;

        const quotedValue = meta?.quotedValue ?? null;
        let currentLiveValue: string | null = null;
        let hasValueChanged = false;

        const targetFieldName =
            anchorType === 'Field' ? (anchorKey || meta?.fieldName || '').trim() : '';
        if (targetFieldName && this.Record) {
            const field = this.Record.Fields.find(
                (f) => f.Name.toLowerCase() === targetFieldName.toLowerCase()
            );
            if (field) {
                currentLiveValue =
                    field.Value != null && String(field.Value).trim() !== ''
                        ? String(field.Value).trim()
                        : '(empty)';
                if (quotedValue != null && quotedValue.trim() !== currentLiveValue) {
                    hasValueChanged = true;
                }
            }
        }

        const candidateDriverKey =
            commentType?.UIDriverClass?.trim() ||
            (isFieldSuggestion ? 'FieldSuggestionCardComponent' : null);
        const uiDriverClass =
            candidateDriverKey &&
            MJGlobal.Instance.ClassFactory.GetRegistration(
                EntitySubtypeUIDriverBase,
                candidateDriverKey
            )?.SubClass
                ? candidateDriverKey
                : null;

        const normId = NormalizeUUID(conv.ID);
        const hasDraft = (this.ReplyDraftByConversationId?.get(normId) ?? '').trim().length > 0;
        const isDiscussionExpanded = Boolean(this.ExpandedDiscussionIds?.has(normId));
        const showReplyComposer =
            !isFieldSuggestion || messages.length > 0 || hasDraft || isDiscussionExpanded;

        const driverContext: CommentCardDriverContext | null = uiDriverClass
            ? {
                  Coordinator: coordinator,
                  Conversation: conv,
                  AnchorBadgeLabel: badgeLabel,
                  CurrentLiveValue: currentLiveValue,
                  CanUserUpdateTargetField: this.canUserUpdateTargetField(targetFieldName || null),
                  CanUserDiscuss: this.CanUserPostComments,
                  OnDiscuss: () => this.OnDiscussThread(conv.ID),
                  OnError: (msg: string) => {
                      this.ErrorBannerMessage = msg;
                      this.cdr?.markForCheck();
                  }
              }
            : null;

        const activeThreadId = coordinator?.ActiveThreadID ?? null;
        const isDeepLinkActive = Boolean(activeThreadId && UUIDsEqual(activeThreadId, conv.ID));
        const workingAgentName =
            typeof coordinator?.GetWorkingAgentName === 'function'
                ? coordinator.GetWorkingAgentName(conv.ID)
                : null;

        return {
            Conversation: conv,
            Comment: comment,
            FieldSuggestion: suggestion,
            CommentTypeCode: commentTypeCode,
            UIDriverClass: uiDriverClass,
            DriverContext: driverContext,
            IsFieldSuggestion: isFieldSuggestion,
            ShowReplyComposer: showReplyComposer,
            IsDeepLinkActive: isDeepLinkActive,
            WorkingAgentName: workingAgentName,
            Metadata: meta,
            AnchorType: anchorType,
            AnchorKey: anchorKey,
            AnchorBadgeLabel: badgeLabel,
            AnchorIcon: icon,
            SectionGroupKey: sectionGroup.GroupKey,
            SectionGroupTitle: sectionGroup.GroupTitle,
            SectionGroupIcon: sectionGroup.GroupIcon,
            QuotedValue: quotedValue,
            CurrentLiveValue: currentLiveValue,
            HasValueChangedSinceComment: hasValueChanged,
            RestrictedFields: meta?.restrictedFields ?? [],
            Messages: messages
        };
    }

    private canUserUpdateTargetField(fieldName: string | null): boolean {
        const entityInfo = this.Record?.EntityInfo;
        if (!entityInfo) {
            return true;
        }
        if (entityInfo.AllowUpdateAPI === false) {
            return false;
        }
        const user = this.Coordinator?.CurrentUser ?? this.ProviderToUse?.CurrentUser ?? null;
        if (!user) {
            return true;
        }
        if (typeof entityInfo.GetUserPermisions === 'function') {
            const perms = entityInfo.GetUserPermisions(user);
            if (perms && perms.CanUpdate === false) {
                return false;
            }
        }
        if (fieldName && typeof entityInfo.IsFieldUpdatableByUser === 'function') {
            if (!entityInfo.IsFieldUpdatableByUser(fieldName, user)) {
                return false;
            }
        }
        return true;
    }

    private resolveSectionGroup(
        anchorType: ConversationAnchorType,
        anchorKey: string | null,
        meta: ConversationAnchorMetadata | null
    ): { GroupKey: string; GroupTitle: string; GroupIcon: string } {
        if (meta?.sectionDisplayName || meta?.sectionKey) {
            const title = (
                meta.sectionDisplayName ||
                (anchorType === 'Section' ? meta.anchorDisplayName : undefined) ||
                meta.sectionKey ||
                'Section'
            ).trim();
            const key = (meta.sectionKey || title).trim().toLowerCase().replace(/\s+/g, '');
            return {
                GroupKey: `section:${key}`,
                GroupTitle: title,
                GroupIcon: key.includes('system') ? 'fa-solid fa-database' : 'fa-solid fa-layer-group'
            };
        }
        if (anchorType === 'Section') {
            const title = (meta?.anchorDisplayName || meta?.sectionDisplayName || anchorKey || 'Section').trim();
            const key = (anchorKey || title).toLowerCase().replace(/\s+/g, '');
            return {
                GroupKey: `section:${key}`,
                GroupTitle: title,
                GroupIcon: key.includes('system') ? 'fa-solid fa-database' : 'fa-solid fa-layer-group'
            };
        }
        if (anchorType === 'Field') {
            const fName = (anchorKey || meta?.fieldName || '').trim();
            if (fName.startsWith('__mj_') || fName.toLowerCase() === 'id') {
                return {
                    GroupKey: 'section:systemmetadata',
                    GroupTitle: 'System Metadata',
                    GroupIcon: 'fa-solid fa-database'
                };
            }
            const fInfo = this.Record?.EntityInfo?.Fields.find(
                (f) => f.Name.toLowerCase() === fName.toLowerCase()
            );
            const category = fInfo?.Category?.trim();
            if (category) {
                return {
                    GroupKey: `section:${category.toLowerCase()}`,
                    GroupTitle: category,
                    GroupIcon: 'fa-solid fa-layer-group'
                };
            }
            return {
                GroupKey: 'section:details',
                GroupTitle: 'Details',
                GroupIcon: 'fa-solid fa-circle-info'
            };
        }
        if (anchorType === 'Group') {
            const title = (meta?.groupDisplayName || anchorKey || 'Section Group').trim();
            return {
                GroupKey: `group:${title.toLowerCase()}`,
                GroupTitle: title,
                GroupIcon: 'fa-solid fa-table-columns'
            };
        }
        return {
            GroupKey: 'record:general',
            GroupTitle: 'General Record Comments',
            GroupIcon: 'fa-regular fa-comment-dots'
        };
    }

    private resolveAnchorBadgeLabel(
        anchorType: ConversationAnchorType,
        anchorKey: string | null,
        meta: ConversationAnchorMetadata | null
    ): string {
        if (meta?.anchorDisplayName) {
            return meta.anchorDisplayName;
        }
        if (anchorType === 'Field') {
            const fName = anchorKey || meta?.fieldName || 'Field';
            const fInfo = this.Record?.EntityInfo?.Fields.find(
                (f) => f.Name.toLowerCase() === fName.toLowerCase()
            );
            return fInfo?.DisplayNameOrName || fName;
        }
        if (anchorType === 'Section') {
            return meta?.sectionDisplayName || anchorKey || 'Section';
        }
        if (anchorType === 'Group') {
            return meta?.groupDisplayName || anchorKey || 'Tab';
        }
        return 'Record';
    }

    private resolveAnchorIcon(anchorType: ConversationAnchorType): string {
        switch (anchorType) {
            case 'Field':
                return 'fa-regular fa-pen-to-square';
            case 'Section':
                return 'fa-solid fa-layer-group';
            case 'Group':
                return 'fa-solid fa-table-columns';
            case 'Contribution':
                return 'fa-solid fa-table-list';
            case 'DocBlock':
                return 'fa-solid fa-paragraph';
            case 'SlideRegion':
                return 'fa-solid fa-chalkboard';
            case 'SheetRange':
                return 'fa-solid fa-table-cells';
            case 'Record':
            default:
                return 'fa-regular fa-comment-dots';
        }
    }

    private updateMentionAutocomplete(
        targetKey: 'new' | string,
        text: string,
        cursorPosition: number
    ): void {
        const upToCursor = text.slice(0, cursorPosition);
        const match = /(?:^|\s)@([a-zA-Z0-9_.\- ]{0,24})$/.exec(upToCursor);
        if (!match) {
            if (this.ActiveMentionContext?.Target === targetKey) {
                this.ActiveMentionContext = null;
                this.cdr.markForCheck();
            }
            return;
        }

        const query = match[1];
        const triggerIndex = upToCursor.lastIndexOf('@');
        this.ActiveMentionContext = {
            Target: targetKey,
            Query: query,
            TriggerIndex: triggerIndex,
            SelectedIndex: 0
        };

        if (!this.mentionCandidatesLoaded) {
            void this.loadMentionCandidates();
        } else {
            this.filterMentionCandidates(query);
        }

        const trimmedQuery = query.trim();
        if (trimmedQuery.length >= 1 && trimmedQuery.toLowerCase() !== this.lastSearchedMentionQuery) {
            if (this.mentionSearchTimer) {
                clearTimeout(this.mentionSearchTimer);
            }
            this.mentionSearchTimer = setTimeout(() => {
                this.mentionSearchTimer = null;
                void this.searchMentionCandidatesFromServer(trimmedQuery);
            }, 180);
        }
    }

    /**
     * Queries `MJ: Users` and `MJ: AI Agents` dynamically by `Name` / `Email` so organizations
     * with more than 50 active users can `@mention` any person regardless of alphabetical order.
     */
    private async searchMentionCandidatesFromServer(query: string): Promise<void> {
        const trimmed = query.trim();
        if (!trimmed) return;
        const provider: IMetadataProvider | null = this.ProviderToUse;
        if (!provider) return;

        this.lastSearchedMentionQuery = trimmed.toLowerCase();
        const escaped = EscapeSQLString(trimmed);
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const [usersResult, agentsResult] = await rv.RunViews([
                {
                    EntityName: 'MJ: Users',
                    ExtraFilter: `IsActive=1 AND (Name LIKE '%${escaped}%' OR Email LIKE '%${escaped}%')`,
                    Fields: ['ID', 'Name', 'Email'],
                    OrderBy: 'Name ASC',
                    MaxRows: 20,
                    ResultType: 'simple'
                },
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `Status='Active' AND (IsRestricted IS NULL OR IsRestricted=0) AND Name LIKE '%${escaped}%'`,
                    Fields: ['ID', 'Name', 'Description'],
                    OrderBy: 'Name ASC',
                    MaxRows: 10,
                    ResultType: 'simple'
                }
            ]);

            const existingKeys = new Set(
                (this.MentionCandidates ?? []).map((c) => `${c.Type}:${NormalizeUUID(c.ID)}`)
            );
            const merged = [...(this.MentionCandidates ?? [])];

            if (usersResult?.Success && Array.isArray(usersResult.Results)) {
                for (const u of usersResult.Results as Array<{ ID: string; Name?: string; Email?: string }>) {
                    const key = `user:${NormalizeUUID(u.ID || '')}`;
                    if (u.ID && u.Name && !existingKeys.has(key)) {
                        existingKeys.add(key);
                        merged.push({
                            Type: 'user',
                            ID: u.ID,
                            Name: u.Name,
                            Subtitle: u.Email ?? null
                        });
                    }
                }
            }
            if (agentsResult?.Success && Array.isArray(agentsResult.Results)) {
                for (const a of agentsResult.Results as Array<{ ID: string; Name?: string; Description?: string }>) {
                    const key = `agent:${NormalizeUUID(a.ID || '')}`;
                    if (a.ID && a.Name && !existingKeys.has(key)) {
                        existingKeys.add(key);
                        merged.push({
                            Type: 'agent',
                            ID: a.ID,
                            Name: a.Name,
                            Subtitle: 'AI Agent'
                        });
                    }
                }
            }

            this.MentionCandidates = merged;
            if (this.ActiveMentionContext) {
                this.filterMentionCandidates(this.ActiveMentionContext.Query);
            }
            this.cdr.markForCheck();
        } catch (error) {
            LogError(
                `MjRecordCommentsComponent.searchMentionCandidatesFromServer failed: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
        }
    }

    private async loadMentionCandidates(): Promise<void> {
        this.mentionCandidatesLoaded = true;
        const provider: IMetadataProvider | null = this.ProviderToUse;
        if (!provider) return;

        try {
            const rv = RunView.FromMetadataProvider(provider);
            const [usersResult, agentsResult] = await rv.RunViews([
                {
                    EntityName: 'MJ: Users',
                    ExtraFilter: `IsActive=1`,
                    Fields: ['ID', 'Name', 'Email'],
                    OrderBy: 'Name ASC',
                    MaxRows: 50,
                    ResultType: 'simple'
                },
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `Status='Active' AND (IsRestricted IS NULL OR IsRestricted=0)`,
                    Fields: ['ID', 'Name', 'Description'],
                    OrderBy: 'Name ASC',
                    MaxRows: 25,
                    ResultType: 'simple'
                }
            ]);

            const list: CommentMentionCandidate[] = [];
            if (usersResult?.Success && Array.isArray(usersResult.Results)) {
                for (const u of usersResult.Results as Array<{ ID: string; Name?: string; Email?: string }>) {
                    if (u.ID && u.Name) {
                        list.push({
                            Type: 'user',
                            ID: u.ID,
                            Name: u.Name,
                            Subtitle: u.Email ?? null
                        });
                    }
                }
            }
            if (agentsResult?.Success && Array.isArray(agentsResult.Results)) {
                for (const a of agentsResult.Results as Array<{ ID: string; Name?: string; Description?: string }>) {
                    if (a.ID && a.Name) {
                        list.push({
                            Type: 'agent',
                            ID: a.ID,
                            Name: a.Name,
                            Subtitle: 'AI Agent'
                        });
                    }
                }
            }
            this.MentionCandidates = list;
            if (this.ActiveMentionContext) {
                this.filterMentionCandidates(this.ActiveMentionContext.Query);
            }
            this.cdr.markForCheck();
        } catch (error) {
            LogError(
                `MjRecordCommentsComponent.loadMentionCandidates failed: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
        }
    }

    private filterMentionCandidates(query: string): void {
        const q = query.trim().toLowerCase();
        this.FilteredMentionCandidates = this.MentionCandidates.filter(
            (c) =>
                !q ||
                c.Name.toLowerCase().includes(q) ||
                (c.Subtitle?.toLowerCase().includes(q) ?? false)
        ).slice(0, 6);
        this.cdr.markForCheck();
    }
}
