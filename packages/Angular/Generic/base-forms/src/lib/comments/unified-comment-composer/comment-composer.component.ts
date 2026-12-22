import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    inject
} from '@angular/core';
import { IMetadataProvider, LogError, RunView } from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
    CommentAgentMode,
    CommentComposerSubmitEvent,
    CommentMentionItem,
    ExtractCommentMentionsByType,
    FormatCommentMentionsPlainText,
    ParseCommentMentionTokens,
    SerializeCommentMentionsToWire
} from './comment-mention-tokens';

interface RawUserMentionRow {
    ID: string;
    Name?: string;
    Email?: string;
}

interface RawAgentMentionRow {
    ID: string;
    Name?: string;
    Description?: string;
}

interface MentionAutocompleteState {
    Query: string;
    TriggerIndex: number;
    SelectedIndex: number;
}

/**
 * Reusable L2 unified comment composer supporting simultaneous `@User` (`MJ: Users`)
 * and `@Agent` (`MJ: AI Agents`) autocomplete, draft mention chips, IME-safe Enter
 * submission, and an optional compact agent execution mode toggle (`Suggest` / `Edit` / `Comment`).
 */
@Component({
    standalone: true,
    selector: 'mj-comment-composer',
    templateUrl: './comment-composer.component.html',
    styleUrls: ['./comment-composer.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class CommentComposerComponent extends BaseAngularComponent implements AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);

    private static readonly MENTION_SEARCH_DEBOUNCE_MS = 180; // 180ms debounce before issuing RunViews search
    private static readonly SAFARI_IME_GUARD_WINDOW_MS = 50; // 50ms window after compositionend to swallow Safari keydown Enter
    private static readonly INITIAL_USER_MAX_ROWS = 50; // Initial alphabetical prefetch cap for active users
    private static readonly INITIAL_AGENT_MAX_ROWS = 25; // Initial alphabetical prefetch cap for active agents
    private static readonly SEARCH_USER_MAX_ROWS = 20; // Server-side search cap for matching active users
    private static readonly SEARCH_AGENT_MAX_ROWS = 10; // Server-side search cap for matching active agents
    private static readonly DROPDOWN_GROUP_MAX_ITEMS = 5; // Keep grouped dropdown compact while showing both Agents and People

    @ViewChild('composerTextarea') private composerTextarea?: ElementRef<HTMLTextAreaElement>;

    @Input() public Placeholder = 'Write a comment... (@ to mention)';
    @Input() public SubmitLabel = 'Post';
    @Input() public ShowAgentMode = false;
    @Input() public Compact = false;
    @Input() public Disabled = false;
    @Input() public AutoFocus = false;
    @Input() public InputId: string | null = null;
    @Input() public ShowCancel = false;
    @Input() public HintText = '';
    @Input() public Rows = 2;

    private _defaultAgentMode: CommentAgentMode = 'suggest';
    private _agentModeTouched = false;
    @Input()
    public set DefaultAgentMode(value: CommentAgentMode) {
        const next: CommentAgentMode = value ?? 'suggest';
        this._defaultAgentMode = next;
        if (!this._agentModeTouched) {
            this.SelectedAgentMode = next;
        }
    }
    public get DefaultAgentMode(): CommentAgentMode {
        return this._defaultAgentMode;
    }

    private _draftText = '';
    @Input()
    public set DraftText(value: string) {
        const raw = value ?? '';
        let next = raw;
        if (raw.includes('@{')) {
            const segments = ParseCommentMentionTokens(raw);
            const parsedMentions: CommentMentionItem[] = [];
            for (const seg of segments) {
                if (seg.Kind === 'mention') {
                    this.selectedMentionsByKey.set(this.buildCandidateKey(seg.Mention), seg.Mention);
                    parsedMentions.push(seg.Mention);
                }
            }
            if (parsedMentions.length > 0) {
                this.mergeCandidates(parsedMentions);
                next = FormatCommentMentionsPlainText(raw);
            }
        }
        if (next === this._draftText) {
            return;
        }
        this._draftText = next;
        if (!next.trim()) {
            this.selectedMentionsByKey.clear();
            this.ActiveMention = null;
        }
        this.cdr.markForCheck();
    }
    public get DraftText(): string {
        return this._draftText;
    }

    private _extraMentionItems: ReadonlyArray<CommentMentionItem> = [];
    @Input()
    public set ExtraMentionItems(value: ReadonlyArray<CommentMentionItem>) {
        this._extraMentionItems = value ?? [];
        this.mergeCandidates(this._extraMentionItems);
        if (this.ActiveMention) {
            this.applyMentionFilter(this.ActiveMention.Query);
        }
    }
    public get ExtraMentionItems(): ReadonlyArray<CommentMentionItem> {
        return this._extraMentionItems;
    }

    @Output() public Submitted = new EventEmitter<CommentComposerSubmitEvent>();
    @Output() public DraftChange = new EventEmitter<string>();
    @Output() public Cancelled = new EventEmitter<void>();

    public SelectedAgentMode: CommentAgentMode = 'suggest';
    public ActiveMention: MentionAutocompleteState | null = null;
    public AgentMentionResults: CommentMentionItem[] = [];
    public UserMentionResults: CommentMentionItem[] = [];
    public IsSearchingMentions = false;

    private readonly allCandidates: CommentMentionItem[] = [];
    private readonly candidateKeys = new Set<string>();
    private readonly selectedMentionsByKey = new Map<string, CommentMentionItem>();
    private initialLoadStarted = false;
    private lastSearchedQuery = '';
    private searchTimer: ReturnType<typeof setTimeout> | null = null;
    private lastCompositionEndAt: number | null = null;

    public readonly AgentModeOptions: ReadonlyArray<{ Value: CommentAgentMode; Label: string; Icon: string }> = [
        { Value: 'suggest', Label: 'Suggest', Icon: 'fa-solid fa-wand-magic-sparkles' },
        { Value: 'edit', Label: 'Edit', Icon: 'fa-solid fa-pen-to-square' },
        { Value: 'comment', Label: 'Comment', Icon: 'fa-regular fa-comment-dots' }
    ];

    public ngAfterViewInit(): void {
        if (this.AutoFocus && !this.Disabled) {
            setTimeout(() => this.Focus(), 30);
        }
    }

    public ngOnDestroy(): void {
        if (this.searchTimer) {
            clearTimeout(this.searchTimer);
            this.searchTimer = null;
        }
    }

    public Focus(): void {
        this.composerTextarea?.nativeElement?.focus();
    }

    public get FlatFilteredItems(): CommentMentionItem[] {
        return [...this.AgentMentionResults, ...this.UserMentionResults];
    }

    public get CanSubmit(): boolean {
        return !this.Disabled && this._draftText.trim().length > 0;
    }

    public get ActiveDraftMentions(): CommentMentionItem[] {
        const lower = this._draftText.toLowerCase();
        if (!lower.includes('@')) {
            return [];
        }
        const matched: CommentMentionItem[] = [];
        const seen = new Set<string>();

        const candidates = [...this.selectedMentionsByKey.values(), ...this.allCandidates];
        for (const item of candidates) {
            const nameLower = item.Name.trim().toLowerCase();
            const key = this.buildCandidateKey(item);
            if (!nameLower || seen.has(key)) {
                continue;
            }
            if (lower.includes(`@${nameLower}`)) {
                seen.add(key);
                matched.push(item);
            }
        }
        return matched;
    }

    public SelectAgentMode(mode: CommentAgentMode): void {
        this._agentModeTouched = true;
        this.SelectedAgentMode = mode;
        this.cdr.markForCheck();
    }

    public OnInput(event: Event): void {
        const textarea = event.target as HTMLTextAreaElement;
        this._draftText = textarea.value;
        this.DraftChange.emit(this._draftText);
        this.updateAutocomplete(textarea.value, textarea.selectionStart ?? textarea.value.length);
    }

    public OnCompositionEnd(event: CompositionEvent): void {
        this.lastCompositionEndAt = event.timeStamp;
    }

    public OnKeydown(event: KeyboardEvent): void {
        if (this.handleAutocompleteKeydown(event)) {
            return;
        }
        const isCmdOrCtrlEnter = event.key === 'Enter' && (event.metaKey || event.ctrlKey);
        const isPlainEnter =
            event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;

        if (!isCmdOrCtrlEnter && !isPlainEnter) {
            return;
        }
        event.preventDefault();
        if (isPlainEnter && this.isImeComposing(event)) {
            return;
        }
        this.OnSubmit();
    }

    public OnOptionMouseDown(item: CommentMentionItem, event: MouseEvent): void {
        event.preventDefault();
        this.InsertMention(item);
    }

    public InsertMention(item: CommentMentionItem): void {
        const active = this.ActiveMention;
        if (!active) {
            return;
        }
        this.selectedMentionsByKey.set(this.buildCandidateKey(item), item);
        this.mergeCandidates([item]);

        const before = this._draftText.slice(0, active.TriggerIndex);
        const after = this._draftText.slice(active.TriggerIndex + 1 + active.Query.length);
        this._draftText = `${before}@${item.Name} ${after}`;
        this.ActiveMention = null;
        this.DraftChange.emit(this._draftText);
        this.cdr.markForCheck();
        setTimeout(() => this.Focus(), 0);
    }

    public RemoveDraftMention(item: CommentMentionItem): void {
        this.selectedMentionsByKey.delete(this.buildCandidateKey(item));
        const escapedName = item.Name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        this._draftText = this._draftText.replace(new RegExp(`@${escapedName}\\s?`, 'gi'), '').trimStart();
        this.DraftChange.emit(this._draftText);
        this.cdr.markForCheck();
    }

    public OnSubmit(): void {
        if (!this.CanSubmit) {
            return;
        }
        const rawDraft = this._draftText.trim();
        const mentionPool = this.collectMentionPool();
        const wireText = SerializeCommentMentionsToWire(rawDraft, mentionPool);
        const { UserMentions, AgentMentions } = ExtractCommentMentionsByType(wireText);
        const plainText = FormatCommentMentionsPlainText(wireText);

        this.Submitted.emit({
            WireText: wireText,
            PlainText: plainText,
            UserMentions,
            AgentMentions,
            AgentMode: this.SelectedAgentMode
        });
    }

    public OnCancel(): void {
        this.ActiveMention = null;
        this.Cancelled.emit();
    }

    public IsOptionSelected(item: CommentMentionItem): boolean {
        if (!this.ActiveMention) {
            return false;
        }
        const flat = this.FlatFilteredItems;
        return flat[this.ActiveMention.SelectedIndex] === item;
    }

    private handleAutocompleteKeydown(event: KeyboardEvent): boolean {
        if (!this.ActiveMention) {
            return false;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            this.ActiveMention = null;
            this.cdr.markForCheck();
            return true;
        }
        const flat = this.FlatFilteredItems;
        if (flat.length === 0) {
            return false;
        }
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            this.ActiveMention.SelectedIndex = (this.ActiveMention.SelectedIndex + 1) % flat.length;
            this.cdr.markForCheck();
            return true;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            this.ActiveMention.SelectedIndex = (this.ActiveMention.SelectedIndex - 1 + flat.length) % flat.length;
            this.cdr.markForCheck();
            return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
            if (this.isImeComposing(event)) {
                return true;
            }
            event.preventDefault();
            const chosen = flat[this.ActiveMention.SelectedIndex];
            if (chosen) {
                this.InsertMention(chosen);
            }
            return true;
        }
        return false;
    }

    private isImeComposing(event: KeyboardEvent): boolean {
        if (event.isComposing || event.keyCode === 229) {
            return true;
        }
        return (
            this.lastCompositionEndAt !== null &&
            Math.abs(event.timeStamp - this.lastCompositionEndAt) < CommentComposerComponent.SAFARI_IME_GUARD_WINDOW_MS
        );
    }

    private updateAutocomplete(text: string, cursorPos: number): void {
        const upToCursor = text.slice(0, cursorPos);
        const match = /(?:^|\s)@([a-zA-Z0-9_.\- ]{0,24})$/.exec(upToCursor);
        if (!match) {
            if (this.ActiveMention) {
                this.ActiveMention = null;
                this.cdr.markForCheck();
            }
            return;
        }

        const query = match[1];
        const triggerIndex = upToCursor.lastIndexOf('@');
        this.ActiveMention = {
            Query: query,
            TriggerIndex: triggerIndex,
            SelectedIndex: 0
        };

        this.applyMentionFilter(query);
        if (!this.initialLoadStarted) {
            void this.loadInitialCandidates();
        }

        const trimmed = query.trim();
        if (trimmed.length >= 1 && trimmed.toLowerCase() !== this.lastSearchedQuery) {
            if (this.searchTimer) {
                clearTimeout(this.searchTimer);
            }
            this.searchTimer = setTimeout(() => {
                this.searchTimer = null;
                void this.searchCandidatesFromServer(trimmed);
            }, CommentComposerComponent.MENTION_SEARCH_DEBOUNCE_MS);
        }
    }

    private async loadInitialCandidates(): Promise<void> {
        this.initialLoadStarted = true;
        const provider: IMetadataProvider | null = this.ProviderToUse;
        if (!provider) {
            return;
        }

        this.IsSearchingMentions = true;
        this.cdr.markForCheck();
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const [usersResult, agentsResult] = await rv.RunViews([
                {
                    EntityName: 'MJ: Users',
                    ExtraFilter: 'IsActive=1',
                    Fields: ['ID', 'Name', 'Email'],
                    OrderBy: 'Name ASC',
                    MaxRows: CommentComposerComponent.INITIAL_USER_MAX_ROWS,
                    ResultType: 'simple'
                },
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: "Status='Active' AND (IsRestricted IS NULL OR IsRestricted=0)",
                    Fields: ['ID', 'Name', 'Description'],
                    OrderBy: 'Name ASC',
                    MaxRows: CommentComposerComponent.INITIAL_AGENT_MAX_ROWS,
                    ResultType: 'simple'
                }
            ]);

            this.ingestRunViewResults(usersResult, agentsResult);
            if (this.ActiveMention) {
                this.applyMentionFilter(this.ActiveMention.Query);
            }
        } catch (error) {
            LogError(
                `CommentComposerComponent.loadInitialCandidates failed: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
        } finally {
            this.IsSearchingMentions = false;
            this.cdr.markForCheck();
        }
    }

    private async searchCandidatesFromServer(query: string): Promise<void> {
        const provider: IMetadataProvider | null = this.ProviderToUse;
        if (!provider || !query) {
            return;
        }
        this.lastSearchedQuery = query.toLowerCase();
        const escaped = EscapeSQLString(query);

        this.IsSearchingMentions = true;
        this.cdr.markForCheck();
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const [usersResult, agentsResult] = await rv.RunViews([
                {
                    EntityName: 'MJ: Users',
                    ExtraFilter: `IsActive=1 AND (Name LIKE '%${escaped}%' OR Email LIKE '%${escaped}%')`,
                    Fields: ['ID', 'Name', 'Email'],
                    OrderBy: 'Name ASC',
                    MaxRows: CommentComposerComponent.SEARCH_USER_MAX_ROWS,
                    ResultType: 'simple'
                },
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `Status='Active' AND (IsRestricted IS NULL OR IsRestricted=0) AND Name LIKE '%${escaped}%'`,
                    Fields: ['ID', 'Name', 'Description'],
                    OrderBy: 'Name ASC',
                    MaxRows: CommentComposerComponent.SEARCH_AGENT_MAX_ROWS,
                    ResultType: 'simple'
                }
            ]);

            this.ingestRunViewResults(usersResult, agentsResult);
            if (this.ActiveMention) {
                this.applyMentionFilter(this.ActiveMention.Query);
            }
        } catch (error) {
            LogError(
                `CommentComposerComponent.searchCandidatesFromServer failed: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
        } finally {
            this.IsSearchingMentions = false;
            this.cdr.markForCheck();
        }
    }

    private ingestRunViewResults(
        usersResult: { Success?: boolean; Results?: unknown[] } | undefined,
        agentsResult: { Success?: boolean; Results?: unknown[] } | undefined
    ): void {
        const incoming: CommentMentionItem[] = [];
        if (agentsResult?.Success && Array.isArray(agentsResult.Results)) {
            for (const row of agentsResult.Results as RawAgentMentionRow[]) {
                if (row.ID && row.Name) {
                    incoming.push({
                        Type: 'agent',
                        ID: row.ID,
                        Name: row.Name,
                        Subtitle: row.Description?.trim() || 'AI Agent'
                    });
                }
            }
        }
        if (usersResult?.Success && Array.isArray(usersResult.Results)) {
            for (const row of usersResult.Results as RawUserMentionRow[]) {
                if (row.ID && row.Name) {
                    incoming.push({
                        Type: 'user',
                        ID: row.ID,
                        Name: row.Name,
                        Subtitle: row.Email?.trim() || null
                    });
                }
            }
        }
        this.mergeCandidates(incoming);
    }

    private mergeCandidates(items: ReadonlyArray<CommentMentionItem>): void {
        for (const item of items) {
            const key = this.buildCandidateKey(item);
            if (!this.candidateKeys.has(key)) {
                this.candidateKeys.add(key);
                this.allCandidates.push(item);
            }
        }
    }

    private applyMentionFilter(query: string): void {
        const q = query.trim().toLowerCase();
        const matches = (item: CommentMentionItem): boolean =>
            !q ||
            item.Name.toLowerCase().includes(q) ||
            (item.Subtitle?.toLowerCase().includes(q) ?? false);

        this.AgentMentionResults = this.allCandidates
            .filter((c) => c.Type === 'agent' && matches(c))
            .slice(0, CommentComposerComponent.DROPDOWN_GROUP_MAX_ITEMS);
        this.UserMentionResults = this.allCandidates
            .filter((c) => c.Type === 'user' && matches(c))
            .slice(0, CommentComposerComponent.DROPDOWN_GROUP_MAX_ITEMS);

        if (this.ActiveMention) {
            const total = this.AgentMentionResults.length + this.UserMentionResults.length;
            if (this.ActiveMention.SelectedIndex >= total) {
                this.ActiveMention.SelectedIndex = 0;
            }
        }
        this.cdr.markForCheck();
    }

    private collectMentionPool(): CommentMentionItem[] {
        const pool: CommentMentionItem[] = [];
        const seen = new Set<string>();
        for (const item of [...this.selectedMentionsByKey.values(), ...this.allCandidates]) {
            const key = this.buildCandidateKey(item);
            if (!seen.has(key)) {
                seen.add(key);
                pool.push(item);
            }
        }
        return pool;
    }

    private buildCandidateKey(item: CommentMentionItem): string {
        const idNorm = item.ID ? NormalizeUUID(item.ID) : item.Name.trim().toLowerCase();
        return `${item.Type}:${idNorm}`;
    }
}
