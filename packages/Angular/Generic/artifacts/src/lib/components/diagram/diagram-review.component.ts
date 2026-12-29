import { ChangeDetectionStrategy, Component, EventEmitter, HostListener, Input, Output } from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    ExtractAnchoredCommentMentions,
    type CommentAgentMode,
    type DocumentAnchoredThread,
} from '@memberjunction/artifacts-core';
import type { DiagramStudioSuggestionOverlay } from '@memberjunction/ng-diagram-studio';

/** Maximum character length of a `DocBlock` anchor key column (`MJ: Conversations`, §2.6). */
export const MAX_DIAGRAM_ANCHOR_KEY_LENGTH = 255; // Matches MJ: Conversations DocBlock column ceiling (§2.6).

export interface DiagramCommentSubmitEvent {
    AnchorKey: string;
    AnchorLabel: string;
    Body: string;
    Mentions: string[];
    AgentMode: CommentAgentMode;
    ConversationID?: string;
}

export interface DiagramThreadResolveEvent {
    ConversationID: string;
    Resolved: boolean;
}

export interface DiagramSuggestionReviewActionEvent {
    SuggestionID: string;
    Decision: 'accept' | 'reject';
    ExpectedTargetHash?: string;
}

/** Encodes a length-prefixed, escaped `DocBlock` anchor tuple, hashing cleanly above 255 chars (§2.6). */
export function EncodeDiagramAnchorKey(params: {
    Domain: 'diagram' | 'workflow';
    PageID: string;
    ElementKind: 'node' | 'edge' | 'group' | 'annotation' | 'canvas';
    ElementID?: string;
    Point?: { X: number; Y: number };
}): string {
    const parts = [
        params.Domain,
        params.PageID,
        params.ElementKind,
        params.ElementKind === 'canvas' && params.Point
            ? `${Math.round(params.Point.X)},${Math.round(params.Point.Y)}`
            : (params.ElementID ?? 'root'),
    ];
    const encoded = parts.map((p) => `${p.length}:${p}`).join('|');
    if (encoded.length <= MAX_DIAGRAM_ANCHOR_KEY_LENGTH) return encoded;
    let hash = 0x811c9dc5;
    for (let i = 0; i < encoded.length; i++) {
        hash ^= encoded.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    const hex = (hash >>> 0).toString(16).padStart(8, '0');
    return `${params.Domain}:sha:${hex}:${encoded.slice(0, 180)}`;
}

/**
 * L3A Suggesting View & `@Agent` anchored comment threads rail (`<mj-diagram-review>`, §2.6, §5.1).
 */
@Component({
    selector: 'mj-diagram-review',
    standalone: true,
    imports: [MJButtonDirective],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="mj-dr" data-testid="diagram-review-rail">
            <div class="mj-dr__tabs" role="tablist">
                <button type="button" role="tab" class="mj-dr__tab" [class.mj-dr__tab--active]="ActiveSection === 'suggestions'" [attr.aria-selected]="ActiveSection === 'suggestions'" data-testid="review-tab-suggestions" (click)="ActiveSection = 'suggestions'">Suggestions ({{ PendingSuggestions.length }})</button>
                <button type="button" role="tab" class="mj-dr__tab" [class.mj-dr__tab--active]="ActiveSection === 'threads'" [attr.aria-selected]="ActiveSection === 'threads'" data-testid="review-tab-threads" (click)="ActiveSection = 'threads'">Threads ({{ OpenThreads.length }})</button>
            </div>

            @if (ActiveSection === 'suggestions') {
                <div class="mj-dr__list" data-testid="diagram-suggestions-list">
                    @if (Suggestions.length === 0) { <p class="mj-dr__empty">No pending visual suggestions.</p> }
                    @for (sug of Suggestions; track sug.SuggestionID) {
                        <article class="mj-dr__card" [class.mj-dr__card--focused]="FocusedSuggestionID === sug.SuggestionID" [attr.data-suggestion-id]="sug.SuggestionID" tabindex="0" (focus)="FocusedSuggestionID = sug.SuggestionID" (click)="FocusedSuggestionID = sug.SuggestionID">
                            <div class="mj-dr__card-head"><span class="mj-dr__pill">{{ sug.Kind }}</span><span class="mj-dr__status" [attr.data-status]="sug.Status">{{ sug.Status }}</span></div>
                            <div class="mj-dr__title">{{ sug.Label }}</div>
                            @if (sug.Rationale) { <div class="mj-dr__rationale">{{ sug.Rationale }}</div> }
                            @if (sug.OriginalSummary || sug.ProposedSummary) {
                                <div class="mj-dr__diff">
                                    @if (sug.OriginalSummary) { <div class="mj-dr__del">− {{ sug.OriginalSummary }}</div> }
                                    @if (sug.ProposedSummary) { <div class="mj-dr__ins">+ {{ sug.ProposedSummary }}</div> }
                                </div>
                            }
                            @if (sug.IsStale) { <div class="mj-dr__stale" data-testid="suggestion-stale-banner"><i class="fa-solid fa-triangle-exclamation"></i> Stale proposal — diagram changed since creation</div> }
                            @if (sug.Status === 'Pending') {
                                <div class="mj-dr__actions">
                                    <button type="button" mjButton variant="primary" size="sm" data-testid="review-accept-btn" [disabled]="ReadOnly || sug.IsStale" (click)="OnReview(sug, 'accept')">Accept</button>
                                    <button type="button" mjButton variant="outline" size="sm" data-testid="review-reject-btn" [disabled]="ReadOnly" (click)="OnReview(sug, 'reject')">Reject</button>
                                </div>
                            }
                        </article>
                    }
                </div>
            } @else {
                <div class="mj-dr__threads" data-testid="diagram-threads-panel">
                    @if (CanComment) {
                        <div class="mj-dr__composer">
                            <div class="mj-dr__anchor-label"><i class="fa-solid fa-thumbtack"></i><span>Anchor: {{ ActiveAnchorLabel }}</span></div>
                            <textarea class="mj-dr__textarea" rows="3" placeholder="Add a comment or @Agent mention (e.g. @DiagramBuilder align phases)..." data-testid="thread-composer-input" [value]="DraftComment" (input)="OnDraftCommentInput($event)"></textarea>
                            <div class="mj-dr__composer-bar">
                                <select class="mj-dr__select" data-testid="thread-agent-mode" [value]="SelectedAgentMode" (change)="OnAgentModeChange($event)">
                                    <option value="suggest">Agent: Suggest</option>
                                    <option value="comment">Agent: Reply only</option>
                                    @if (!ReadOnly) { <option value="edit">Agent: Edit</option> }
                                </select>
                                <button type="button" mjButton variant="primary" size="sm" data-testid="thread-submit-btn" [disabled]="!DraftComment.trim()" (click)="OnSubmitComment()">Post</button>
                            </div>
                        </div>
                    }
                    @if (Threads.length === 0) { <p class="mj-dr__empty">No anchored threads yet.</p> }
                    @for (thread of Threads; track thread.ConversationID) {
                        <article class="mj-dr__card" [attr.data-thread-id]="thread.ConversationID">
                            <div class="mj-dr__card-head"><strong class="mj-dr__thread-anchor">{{ thread.AnchorLabel }}</strong><span class="mj-dr__status" [attr.data-status]="thread.Status">{{ thread.Status }}</span></div>
                            @if (IsOrphanedThread(thread)) { <div class="mj-dr__stale" data-testid="thread-orphaned-badge">Orphaned anchor (original element removed)</div> }
                            @for (msg of thread.Messages; track msg.DetailID) {
                                <div class="mj-dr__msg" [class.mj-dr__msg--agent]="msg.Role === 'Agent'">
                                    <div class="mj-dr__msg-meta"><strong>{{ msg.UserName }}</strong><span>{{ msg.Role }}</span></div>
                                    <div>{{ msg.Message }}</div>
                                </div>
                            }
                            @if (CanResolveThreads) {
                                <div class="mj-dr__actions">
                                    <button type="button" mjButton variant="outline" size="sm" data-testid="thread-resolve-btn" (click)="OnToggleResolve(thread)">{{ thread.Status === 'Resolved' ? 'Reopen' : 'Resolve' }}</button>
                                </div>
                            }
                        </article>
                    }
                </div>
            }
        </div>
    `,
    styles: [`
        .mj-dr { display: flex; flex-direction: column; gap: 10px; color: var(--mj-text-primary); font-size: 12px; }
        .mj-dr__tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--mj-border-subtle); padding-bottom: 6px; }
        .mj-dr__tab { flex: 1; padding: 5px 8px; border: 1px solid var(--mj-border-subtle); border-radius: 6px; background: var(--mj-bg-surface-card); color: var(--mj-text-secondary); font-size: 11px; font-weight: 600; cursor: pointer; }
        .mj-dr__tab--active { border-color: var(--mj-brand-primary); color: var(--mj-brand-primary); background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface)); }
        .mj-dr__list, .mj-dr__threads { display: flex; flex-direction: column; gap: 8px; }
        .mj-dr__empty { margin: 8px 0; color: var(--mj-text-muted); text-align: center; }
        .mj-dr__card { display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: 6px; border: 1px solid var(--mj-border-default); background: var(--mj-bg-surface-card); }
        .mj-dr__card--focused { border-color: var(--mj-border-focus); }
        .mj-dr__card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
        .mj-dr__pill { padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; text-transform: uppercase; background: var(--mj-status-info-bg); color: var(--mj-status-info-text); }
        .mj-dr__status { font-size: 10px; font-weight: 600; color: var(--mj-text-muted); }
        .mj-dr__title { font-weight: 600; }
        .mj-dr__rationale { color: var(--mj-text-secondary); }
        .mj-dr__diff { display: flex; flex-direction: column; gap: 2px; padding: 4px 6px; border-radius: 4px; background: var(--mj-bg-surface-sunken); }
        .mj-dr__del { color: var(--mj-status-error-text); }
        .mj-dr__ins { color: var(--mj-status-success-text); }
        .mj-dr__stale { display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 4px; background: var(--mj-status-warning-bg); color: var(--mj-status-warning-text); font-size: 11px; }
        .mj-dr__actions { display: flex; gap: 6px; }
        .mj-dr__composer { display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: 6px; border: 1px solid var(--mj-border-default); background: var(--mj-bg-surface); }
        .mj-dr__anchor-label { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--mj-text-secondary); }
        .mj-dr__textarea, .mj-dr__select { padding: 6px; border-radius: 6px; border: 1px solid var(--mj-border-default); background: var(--mj-bg-surface); color: var(--mj-text-primary); font-size: 12px; }
        .mj-dr__composer-bar { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
        .mj-dr__msg { padding: 6px; border-radius: 4px; background: var(--mj-bg-surface); border: 1px solid var(--mj-border-subtle); }
        .mj-dr__msg--agent { border-left: 3px solid var(--mj-text-violet); }
        .mj-dr__msg-meta { display: flex; justify-content: space-between; font-size: 10px; color: var(--mj-text-muted); margin-bottom: 2px; }
    `],
})
export class DiagramReviewComponent {
    private _suggestions: ReadonlyArray<DiagramStudioSuggestionOverlay> = [];
    private _threads: ReadonlyArray<DocumentAnchoredThread> = [];
    private _knownElementIDs: ReadonlySet<string> = new Set();
    private _readOnly = false;
    private _canComment = true;
    private _canResolveThreads = true;
    private _activeAnchorKey = '7:diagram|4:main|6:canvas|3:0,0';
    private _activeAnchorLabel = 'Canvas';
    private _currentTargetHash = '';

    public ActiveSection: 'suggestions' | 'threads' = 'suggestions';
    public FocusedSuggestionID: string | null = null;
    public DraftComment = '';
    public SelectedAgentMode: CommentAgentMode = 'suggest';

    @Input() public set Suggestions(value: ReadonlyArray<DiagramStudioSuggestionOverlay> | null) { this._suggestions = value ?? []; }
    public get Suggestions(): ReadonlyArray<DiagramStudioSuggestionOverlay> { return this._suggestions; }

    @Input() public set Threads(value: ReadonlyArray<DocumentAnchoredThread> | null) { this._threads = value ?? []; }
    public get Threads(): ReadonlyArray<DocumentAnchoredThread> { return this._threads; }

    @Input() public set KnownElementIDs(value: ReadonlySet<string> | null) { this._knownElementIDs = value ?? new Set(); }
    public get KnownElementIDs(): ReadonlySet<string> { return this._knownElementIDs; }

    @Input() public set ReadOnly(value: boolean) {
        this._readOnly = Boolean(value);
        if (this._readOnly && this.SelectedAgentMode === 'edit') this.SelectedAgentMode = 'suggest';
    }
    public get ReadOnly(): boolean { return this._readOnly; }

    @Input() public set CanComment(value: boolean) { this._canComment = Boolean(value); }
    public get CanComment(): boolean { return this._canComment; }

    @Input() public set CanResolveThreads(value: boolean) { this._canResolveThreads = Boolean(value); }
    public get CanResolveThreads(): boolean { return this._canResolveThreads; }

    @Input() public set ActiveAnchorKey(value: string) { if (value) this._activeAnchorKey = value; }
    public get ActiveAnchorKey(): string { return this._activeAnchorKey; }

    @Input() public set ActiveAnchorLabel(value: string) { if (value) this._activeAnchorLabel = value; }
    public get ActiveAnchorLabel(): string { return this._activeAnchorLabel; }

    @Input() public set CurrentTargetHash(value: string) { this._currentTargetHash = value ?? ''; }
    public get CurrentTargetHash(): string { return this._currentTargetHash; }

    @Output() public readonly ReviewAction = new EventEmitter<DiagramSuggestionReviewActionEvent>();
    @Output() public readonly CommentSubmitted = new EventEmitter<DiagramCommentSubmitEvent>();
    @Output() public readonly ThreadResolveToggled = new EventEmitter<DiagramThreadResolveEvent>();

    public get PendingSuggestions(): ReadonlyArray<DiagramStudioSuggestionOverlay> {
        return this._suggestions.filter((s) => s.Status === 'Pending');
    }

    public get OpenThreads(): ReadonlyArray<DocumentAnchoredThread> {
        return this._threads.filter((t) => t.Status === 'Open');
    }

    public IsOrphanedThread(thread: DocumentAnchoredThread): boolean {
        if (this._knownElementIDs.size === 0) return false;
        const segments = thread.AnchorKey.split('|');
        const kindPart = segments[2]?.split(':')[1];
        const idPart = segments[3]?.split(':').slice(1).join(':');
        if (!kindPart || kindPart === 'canvas' || !idPart) return false;
        return !this._knownElementIDs.has(idPart);
    }

    public OnReview(sug: DiagramStudioSuggestionOverlay, decision: 'accept' | 'reject'): void {
        if (this._readOnly || (decision === 'accept' && sug.IsStale)) return;
        this.ReviewAction.emit({
            SuggestionID: sug.SuggestionID,
            Decision: decision,
            ExpectedTargetHash: this._currentTargetHash || undefined,
        });
    }

    public OnDraftCommentInput(event: Event): void { this.DraftComment = (event.target as HTMLTextAreaElement).value; }

    public OnAgentModeChange(event: Event): void {
        const mode = (event.target as HTMLSelectElement).value as CommentAgentMode;
        this.SelectedAgentMode = this._readOnly && mode === 'edit' ? 'suggest' : mode;
    }

    public OnSubmitComment(): void {
        const body = this.DraftComment.trim();
        if (!body || !this._canComment) return;
        this.CommentSubmitted.emit({
            AnchorKey: this._activeAnchorKey,
            AnchorLabel: this._activeAnchorLabel,
            Body: body,
            Mentions: ExtractAnchoredCommentMentions(body),
            AgentMode: this.SelectedAgentMode,
        });
        this.DraftComment = '';
    }

    public OnToggleResolve(thread: DocumentAnchoredThread): void {
        if (!this._canResolveThreads) return;
        this.ThreadResolveToggled.emit({ ConversationID: thread.ConversationID, Resolved: thread.Status !== 'Resolved' });
    }

    @HostListener('keydown', ['$event'])
    public OnKeyDown(event: KeyboardEvent): void {
        if (!event.altKey || !this.FocusedSuggestionID || this._readOnly) return;
        const sug = this._suggestions.find((s) => s.SuggestionID === this.FocusedSuggestionID && s.Status === 'Pending');
        if (!sug) return;
        const key = event.key.toLowerCase();
        if (key === 'a' && !sug.IsStale) {
            event.preventDefault();
            this.OnReview(sug, 'accept');
        } else if (key === 'r') {
            event.preventDefault();
            this.OnReview(sug, 'reject');
        }
    }
}
