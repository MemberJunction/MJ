import {
  Component,
  Input,
  Output,
  EventEmitter,
  ViewChild,
  ElementRef,
  AfterViewInit,
  forwardRef,
  OnInit,
  ViewEncapsulation,
  ChangeDetectorRef,
  HostListener
} from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import {
  ComposerPopulationFilter,
  ComposerSearchField,
  ComposerSuggestionRequest,
  ComposerTriggerProvider,
  DiscoverComposerTriggerProviders,
  MentionSuggestion,
  MentionSuggestionPreset
} from '../../composer-trigger-provider';
import { ResolveSkillChipColors } from './skill-chip-colors';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

/**
 * Represents a pending attachment that hasn't been uploaded yet
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PendingAttachment {
  /** Local ID for tracking */
  id: string;
  /** Original File object (null for artifact references) */
  file: File | null;
  /** Base64 data URL for display */
  dataUrl: string;
  /** MIME type */
  mimeType: string;
  /** Original filename */
  fileName: string;
  /** File size in bytes */
  sizeBytes: number;
  /** Width in pixels (for images) */
  width?: number;
  /** Height in pixels (for images) */
  height?: number;
  /** Small thumbnail URL for preview */
  thumbnailUrl?: string;
  /** MJStorage File ID (for artifact references, mutually exclusive with inline data) */
  fileID?: string;
  /** Source of the attachment */
  source?: 'upload' | 'artifact';
  /** Artifact Version ID (for artifact references, used to create ConversationDetailArtifact) */
  artifactVersionId?: string;
}

/**
 * ContentEditable-based mention editor with visual chips/pills
 * Provides Slack/Teams-style mention UX with immutable mention tokens
 */
interface TriggerProviderWithMyAgentsScope {
  HasMyAgentsInScope?: (
    contextUser: UserInfo | null,
    provider: IMetadataProvider | null
  ) => boolean | Promise<boolean>;
}

@Component({
  standalone: false,
  selector: 'mj-mention-editor',
  templateUrl: './mention-editor.component.html',
  styleUrls: ['./mention-editor.component.css'],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => MentionEditorComponent),
      multi: true
    }
  ]
})
export class MentionEditorComponent implements OnInit, AfterViewInit, ControlValueAccessor {
  @ViewChild('editor', { static: false }) EditorRef!: ElementRef<HTMLDivElement>;

  /** @deprecated Use {@link EditorRef}. */
  get editorRef(): ElementRef<HTMLDivElement> {
    return this.EditorRef;
  }
  /** @deprecated Use {@link EditorRef}. */
  set editorRef(value: ElementRef<HTMLDivElement>) {
    this.EditorRef = value;
  }

  @Input() Placeholder: string = 'Type @ to mention agents or users, # for entities...';

  /** @deprecated Use {@link Placeholder}. */
  @Input() set placeholder(value: string) {
    this.Placeholder = value;
  }
  /** @deprecated Use {@link Placeholder}. */
  get placeholder(): string {
    return this.Placeholder;
  }
  @Input() Disabled: boolean = false;

  /** @deprecated Use {@link Disabled}. */
  @Input() set disabled(value: boolean) {
    this.Disabled = value;
  }
  /** @deprecated Use {@link Disabled}. */
  get disabled(): boolean {
    return this.Disabled;
  }
  private _currentUser?: UserInfo;

  @Input()
  set CurrentUser(value: UserInfo | undefined) {
    if (this._currentUser !== value) {
      this._currentUser = value;
      this.onTriggerScopeInputChanged();
    }
  }
  get CurrentUser(): UserInfo | undefined {
    return this._currentUser;
  }

  /** @deprecated Use {@link CurrentUser}. */
  @Input() set currentUser(value: UserInfo | undefined) {
    this.CurrentUser = value;
  }
  /** @deprecated Use {@link CurrentUser}. */
  get currentUser(): UserInfo | undefined {
    return this.CurrentUser;
  }
  /** Master switch for all mention/command triggers. When false no providers are consulted. */
  @Input() EnableMentions: boolean = true;

  /** @deprecated Use {@link EnableMentions}. */
  @Input() set enableMentions(value: boolean) {
    this.EnableMentions = value;
  }
  /** @deprecated Use {@link EnableMentions}. */
  get enableMentions(): boolean {
    return this.EnableMentions;
  }
  private _triggerProviders: ComposerTriggerProvider[] | null = null;

  /**
   * Explicit trigger-provider list — when bound, EXACTLY these providers are active
   * (explicit list wins over discovery). Leave null to discover providers registered
   * with the ClassFactory via `@RegisterClass(ComposerTriggerProvider, '<Key>')`.
   */
  @Input()
  set TriggerProviders(value: ComposerTriggerProvider[] | null) {
    if (this._triggerProviders !== value) {
      this._triggerProviders = value;
      this.onTriggerScopeInputChanged();
    }
  }
  get TriggerProviders(): ComposerTriggerProvider[] | null {
    return this._triggerProviders;
  }
  /**
   * Discovery-mode filter: providers whose stable `Key` appears here are skipped when
   * resolving registered providers. Ignored when `TriggerProviders` is bound.
   */
  @Input() ExcludedTriggerKeys: string[] = [];
  private _provider: IMetadataProvider | null = null;

  /** Optional metadata provider scoping this editor (multi-provider hosts); passed through to trigger providers. */
  @Input()
  set Provider(value: IMetadataProvider | null) {
    if (this._provider !== value) {
      this._provider = value;
      this.onTriggerScopeInputChanged();
    }
  }
  get Provider(): IMetadataProvider | null {
    return this._provider;
  }
  /** Auto-focus the editor after view init (the composer default). Disable when embedded in forms. */
  @Input() AutoFocus: boolean = true;

  /** @deprecated Use {@link AutoFocus}. */
  @Input() set autoFocus(value: boolean) {
    this.AutoFocus = value;
  }
  /** @deprecated Use {@link AutoFocus}. */
  get autoFocus(): boolean {
    return this.AutoFocus;
  }

  // Attachment settings
  @Input() EnableAttachments: boolean = true;

  /** @deprecated Use {@link EnableAttachments}. */
  @Input() set enableAttachments(value: boolean) {
    this.EnableAttachments = value;
  }
  /** @deprecated Use {@link EnableAttachments}. */
  get enableAttachments(): boolean {
    return this.EnableAttachments;
  }
  @Input() MaxAttachments: number = 10;

  /** @deprecated Use {@link MaxAttachments}. */
  @Input() set maxAttachments(value: number) {
    this.MaxAttachments = value;
  }
  /** @deprecated Use {@link MaxAttachments}. */
  get maxAttachments(): number {
    return this.MaxAttachments;
  }
  @Input() MaxAttachmentSizeBytes: number = 20 * 1024 * 1024;

  /** @deprecated Use {@link MaxAttachmentSizeBytes}. */
  @Input() set maxAttachmentSizeBytes(value: number) {
    this.MaxAttachmentSizeBytes = value;
  }
  /** @deprecated Use {@link MaxAttachmentSizeBytes}. */
  get maxAttachmentSizeBytes(): number {
    return this.MaxAttachmentSizeBytes;
  } // 20MB default
  @Input() AcceptedFileTypes: string = 'image/*';

  /** @deprecated Use {@link AcceptedFileTypes}. */
  @Input() set acceptedFileTypes(value: string) {
    this.AcceptedFileTypes = value;
  }
  /** @deprecated Use {@link AcceptedFileTypes}. */
  get acceptedFileTypes(): string {
    return this.AcceptedFileTypes;
  } // MIME types to accept

  @Output() ValueChange = new EventEmitter<string>();

  /**
   * @deprecated Use {@link ValueChange}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (valueChange) keeps working. Must stay AFTER ValueChange: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() valueChange = this.ValueChange;
  @Output() MentionSelected = new EventEmitter<MentionSuggestion>();

  /**
   * @deprecated Use {@link MentionSelected}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (mentionSelected) keeps working. Must stay AFTER MentionSelected: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() mentionSelected = this.MentionSelected;
  @Output() EnterPressed = new EventEmitter<string>();

  /**
   * @deprecated Use {@link EnterPressed}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (enterPressed) keeps working. Must stay AFTER EnterPressed: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() enterPressed = this.EnterPressed;
  @Output() AttachmentsChanged = new EventEmitter<PendingAttachment[]>();

  /**
   * @deprecated Use {@link AttachmentsChanged}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (attachmentsChanged) keeps working. Must stay AFTER AttachmentsChanged: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() attachmentsChanged = this.AttachmentsChanged;
  @Output() AttachmentError = new EventEmitter<string>();

  /**
   * @deprecated Use {@link AttachmentError}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (attachmentError) keeps working. Must stay AFTER AttachmentError: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() attachmentError = this.AttachmentError;
  @Output() AttachmentClicked = new EventEmitter<PendingAttachment>();

  /**
   * @deprecated Use {@link AttachmentClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (attachmentClicked) keeps working. Must stay AFTER AttachmentClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() attachmentClicked = this.AttachmentClicked;
  /** Fires when the contenteditable loses focus (hosts persist drafts on this). */
  @Output() EditorBlurred = new EventEmitter<void>();

  /**
   * @deprecated Use {@link EditorBlurred}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (editorBlurred) keeps working. Must stay AFTER EditorBlurred: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() editorBlurred = this.EditorBlurred;

  // Pending attachments state
  public PendingAttachments: PendingAttachment[] = [];

  /** @deprecated Use {@link PendingAttachments}. */
  public get pendingAttachments(): PendingAttachment[] {
    return this.PendingAttachments;
  }
  /** @deprecated Use {@link PendingAttachments}. */
  public set pendingAttachments(value: PendingAttachment[]) {
    this.PendingAttachments = value;
  }
  public IsDragOver: boolean = false;

  /** @deprecated Use {@link IsDragOver}. */
  public get isDragOver(): boolean {
    return this.IsDragOver;
  }
  /** @deprecated Use {@link IsDragOver}. */
  public set isDragOver(value: boolean) {
    this.IsDragOver = value;
  }

  // Mention dropdown state
  public ShowMentionDropdown: boolean = false;

  /** @deprecated Use {@link ShowMentionDropdown}. */
  public get showMentionDropdown(): boolean {
    return this.ShowMentionDropdown;
  }
  /** @deprecated Use {@link ShowMentionDropdown}. */
  public set showMentionDropdown(value: boolean) {
    this.ShowMentionDropdown = value;
  }
  public MentionSuggestions: MentionSuggestion[] = [];

  /** Active population filter for `'@'` autocomplete sessions; reset on close. */
  public MentionPopulationFilter: ComposerPopulationFilter = 'all';

  /** Active search-field scope for `'@'` autocomplete sessions; reset on close. */
  public MentionSearchField: ComposerSearchField = 'all';

  /** True when the current '@' scope contains at least one personal derived agent (`isMyAgent`). */
  public HasMyAgentsInScope: boolean = true;
  private hasEvaluatedMyAgentsInSession: boolean = false;
  private activeSuggestionRequestTrigger: string | null = null;
  private scopeRefreshPending: boolean = false;

  /**
   * Invalidates any in-flight suggestion requests and refreshes an open (or pending) trigger menu
   * after a host mutates a provider's scope in place (e.g. `AllowedAgentIDs` or `TargetAgentId`).
   */
  public RefreshTriggerScope(triggerChar?: string): void {
    const affectsAt = !triggerChar || triggerChar === '@';
    if (affectsAt) {
      this.hasEvaluatedMyAgentsInSession = false;
    }
    const matchesActiveTrigger = !triggerChar || this.activeTrigger === triggerChar;
    const hasOpenOrPendingMenu =
      this.ShowMentionDropdown ||
      (this.activeSuggestionRequestTrigger !== null &&
        (!triggerChar || this.activeSuggestionRequestTrigger === triggerChar));
    if (hasOpenOrPendingMenu && matchesActiveTrigger) {
      // Immediately clear stale rows and block selection (e.g. Tab/Enter/click) until fresh results land.
      this.MentionSuggestions = [];
      this.scopeRefreshPending = true;
      this.cdr.markForCheck();
      void this.fetchSuggestions(this.activeTrigger, this.mentionQuery, this.ShowMentionDropdown);
      return;
    }
    // Invalidate any stale in-flight response for this trigger when the menu is not open.
    if (matchesActiveTrigger) {
      this.suggestionRequestSeq++;
      this.activeSuggestionRequestTrigger = null;
      this.scopeRefreshPending = false;
    }
    if (affectsAt) {
      this.HasMyAgentsInScope = true;
    }
  }

  private onTriggerScopeInputChanged(): void {
    this.RefreshTriggerScope();
  }

  public get ActiveTriggerChar(): string {
    return this.activeTrigger;
  }

  public get ActiveMentionQuery(): string {
    return this.mentionQuery;
  }

  public OnMentionPopulationFilterChanged(filter: ComposerPopulationFilter): void {
    this.MentionPopulationFilter = filter;
    void this.fetchSuggestions(this.activeTrigger, this.mentionQuery, true);
  }

  public OnMentionSearchFieldChanged(field: ComposerSearchField): void {
    this.MentionSearchField = field;
    void this.fetchSuggestions(this.activeTrigger, this.mentionQuery, true);
  }

  /** @deprecated Use {@link MentionSuggestions}. */
  public get mentionSuggestions(): MentionSuggestion[] {
    return this.MentionSuggestions;
  }
  /** @deprecated Use {@link MentionSuggestions}. */
  public set mentionSuggestions(value: MentionSuggestion[]) {
    this.MentionSuggestions = value;
  }
  public MentionDropdownPosition: { top: number; left: number } = { top: 0, left: 0 };

  /** @deprecated Use {@link MentionDropdownPosition}. */
  public get mentionDropdownPosition(): { top: number; left: number } {
    return this.MentionDropdownPosition;
  }
  /** @deprecated Use {@link MentionDropdownPosition}. */
  public set mentionDropdownPosition(value: { top: number; left: number }) {
    this.MentionDropdownPosition = value;
  }
  public MentionDropdownShowAbove: boolean = false;

  /** @deprecated Use {@link MentionDropdownShowAbove}. */
  public get mentionDropdownShowAbove(): boolean {
    return this.MentionDropdownShowAbove;
  }
  /** @deprecated Use {@link MentionDropdownShowAbove}. */
  public set mentionDropdownShowAbove(value: boolean) {
    this.MentionDropdownShowAbove = value;
  }
  /** Right-align the dropdown against its anchor. Only the button path sets this. */
  public MentionDropdownAlignRight: boolean = false;

  /** @deprecated Use {@link MentionDropdownAlignRight}. */
  public get mentionDropdownAlignRight(): boolean {
    return this.MentionDropdownAlignRight;
  }
  /** @deprecated Use {@link MentionDropdownAlignRight}. */
  public set mentionDropdownAlignRight(value: boolean) {
    this.MentionDropdownAlignRight = value;
  }

  private mentionStartIndex: number = -1;
  private mentionQuery: string = '';
  /** The trigger char that opened the current mention dropdown */
  private activeTrigger: string = '@';
  /**
   * Set while a dropdown was opened by {@link OpenTrigger} rather than by typing.
   *
   * In this mode the trigger character is NOT in the editor — there is nothing to strip on
   * dismissal, and nothing for the user to see until they pick something. It also changes how the
   * query and the chip insertion are measured, since neither can anchor on a character that is not
   * there; {@link virtualTriggerBaseline} stands in for it.
   */
  private virtualTriggerOpen: boolean = false;
  /** Text length at the moment a virtual trigger opened — the origin for its query and deletion. */
  private virtualTriggerBaseline: number = 0;
  /**
   * The control that opened a virtual trigger, used to anchor the dropdown to it.
   *
   * STICKY for the whole session on purpose. `positionMentionDropdown()` re-runs on every keystroke
   * while the user filters, and once there is text the caret measures real coordinates — so
   * anchoring only on first paint would open at the button and then jump to the far-left caret on
   * the first keypress, which is worse than not anchoring at all.
   */
  private virtualTriggerAnchor: HTMLElement | null = null;
  /**
   * Monotonic sequence guarding the async suggestion fetch — a response only applies
   * when no newer keystroke (or dropdown close) has superseded it.
   */
  private suggestionRequestSeq: number = 0;
  /** Cap on the suggestions displayed; passed to providers as `MaxResults`. */
  private static readonly maxSuggestions: number = 50;

  /**
   * The trigger providers this editor consults: the explicit `TriggerProviders` list
   * when bound, otherwise ClassFactory discovery filtered by `ExcludedTriggerKeys`.
   * Empty when `enableMentions` is off (or nothing is registered) — the editor then
   * behaves as a plain text editor.
   */
  private get activeProviders(): ComposerTriggerProvider[] {
    if (!this.EnableMentions) {
      return [];
    }
    return this.TriggerProviders ?? DiscoverComposerTriggerProviders(this.ExcludedTriggerKeys);
  }

  /** Unique trigger characters across the active providers (priority order preserved). */
  private get mentionTriggers(): string[] {
    const triggers: string[] = [];
    for (const provider of this.activeProviders) {
      if (!triggers.includes(provider.TriggerChar)) {
        triggers.push(provider.TriggerChar);
      }
    }
    return triggers;
  }

  private onChange: (value: string) => void = () => {};
  public OnTouched: () => void = () => {};

  /** @deprecated Use {@link OnTouched}. */
  public get onTouched(): () => void {
    return this.OnTouched;
  }
  /** @deprecated Use {@link OnTouched}. */
  public set onTouched(value: () => void) {
    this.OnTouched = value;
  }
  /** Value written via writeValue() before the view (editorRef) exists — applied in ngAfterViewInit. */
  private pendingWriteValue: string | null = null;

  constructor(
    private cdr: ChangeDetectorRef,
    private hostRef: ElementRef<HTMLElement>
  ) {}

  /**
   * Close the dropdown when the pointer goes down anywhere outside it.
   *
   * Dismissal previously relied entirely on the editor's blur, which is not enough: clicking a
   * non-focusable area (the message list, page background) does not blur a contenteditable, so the
   * dropdown stayed open with nothing to close it. That was always true for a typed trigger; the
   * Skills button makes it easy to hit, because the button deliberately keeps focus in the editor
   * so the user's next click is the FIRST thing that could dismiss it.
   *
   * `mousedown` rather than `click`: it fires before the browser moves focus, so this decides
   * before blur's own 200ms timer gets involved and the two cannot race.
   *
   * The dropdown renders with fixed positioning but stays inside this component's host, so the
   * containment check covers a click on a suggestion row — which must select, not dismiss.
   */
  @HostListener('document:mousedown', ['$event'])
  onDocumentMouseDown(event: MouseEvent): void {
    // Also fires for a press still awaiting suggestions: on a cold session the provider load takes
    // hundreds of ms, and without this the user's dismissing click is ignored and the menu pops
    // open afterwards, unbidden. closeMentionDropdown bumps the request sequence, which drops the
    // in-flight response.
    if (!this.ShowMentionDropdown && !this.virtualTriggerOpen) {
      return;
    }
    const target = event.target as Node | null;
    if (target && this.hostRef.nativeElement.contains(target)) {
      return;
    }
    this.CloseMentionDropdown();
    this.cdr.markForCheck();
  }

  async ngOnInit(): Promise<void> {
    // Warm up the active providers (best-effort — a provider that fails to warm
    // simply serves its first real request cold).
    if (this.EnableMentions) {
      const user = this.CurrentUser ?? null;
      await Promise.all(
        this.activeProviders.map((p) => p.Initialize(user).catch(() => undefined))
      );
    }
  }

  ngAfterViewInit(): void {
    // Apply any value written through the ControlValueAccessor before the view existed
    // (NgModel calls writeValue during directive init, before this component's view is ready)
    if (this.pendingWriteValue !== null) {
      this.setEditorContent(this.pendingWriteValue);
      this.pendingWriteValue = null;
    }

    // Auto-focus the editor
    if (this.AutoFocus) {
      setTimeout(() => {
        this.EditorRef?.nativeElement?.focus();
      }, 100);
    }
  }

  /**
   * Handle clicks on the container - focus the editor if clicking outside the contentEditable
   */
  OnContainerClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    const editor = this.EditorRef?.nativeElement;

    // Don't handle clicks on the dropdown or its children
    if (target.closest('mj-mention-dropdown')) {
      return;
    }

    // If clicking on container or any element that's not the editor itself, focus the editor
    if (target !== editor && !editor?.contains(target)) {
      editor?.focus();

      // Move cursor to end of content
      const selection = window.getSelection();
      const range = document.createRange();

      if (editor && selection) {
        range.selectNodeContents(editor);
        range.collapse(false); // Collapse to end
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  }

  /** @deprecated Use {@link OnContainerClick}. */
  onContainerClick(event: MouseEvent): void {
    return this.OnContainerClick(event);
  }

  /**
   * Handle input changes in contentEditable
   */
  OnInput(): void {
    const plainText = this.getPlainText();
    this.onChange(plainText);
    this.ValueChange.emit(plainText);

    // Handle mention/command autocomplete via the active trigger providers
    if (this.EnableMentions) {
      this.handleMentionInput();
    }
  }

  /** @deprecated Use {@link OnInput}. */
  onInput(): void {
    return this.OnInput();
  }

  /**
   * Handle blur event - close dropdown when editor loses focus
   */
  OnBlur(): void {
    // Call form control touched callback
    this.OnTouched();
    this.EditorBlurred.emit();

    // Close dropdown when editor loses focus
    // Use setTimeout to allow mousedown events on dropdown to fire first
    setTimeout(() => {
      if (this.ShowMentionDropdown || this.virtualTriggerOpen) {
        this.CloseMentionDropdown();
      }
    }, 200);
  }

  /** @deprecated Use {@link OnBlur}. */
  onBlur(): void {
    return this.OnBlur();
  }

  /**
   * Handle paste event - images or plain text
   */
  OnPaste(event: ClipboardEvent): void {
    // Check for image data in clipboard
    if (this.EnableAttachments && event.clipboardData?.items) {
      const items = Array.from(event.clipboardData.items);
      const imageItems = items.filter(item => item.type.startsWith('image/'));

      if (imageItems.length > 0) {
        event.preventDefault();

        // Process each image
        for (const item of imageItems) {
          const file = item.getAsFile();
          if (file) {
            this.processFile(file);
          }
        }
        return;
      }
    }

    // No images - handle as plain text
    event.preventDefault();

    // Get plain text from clipboard
    const text = event.clipboardData?.getData('text/plain') || '';

    if (!text) return;

    // Insert plain text at cursor position
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);
    range.deleteContents();

    // Insert text as text node (not HTML)
    const textNode = document.createTextNode(text);
    range.insertNode(textNode);

    // Move cursor to end of inserted text
    range.setStartAfter(textNode);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    // Trigger input event to update model
    this.OnInput();
  }

  /** @deprecated Use {@link OnPaste}. */
  onPaste(event: ClipboardEvent): void {
    return this.OnPaste(event);
  }

  /**
   * Handle keydown events
   */
  OnKeyDown(event: KeyboardEvent): void {
    // While an open menu is awaiting a scope refresh, MentionSuggestions has been cleared to block
    // stale selection; consume plain Enter here so it cannot fall through to the empty-menu send
    // branch and submit an unfinished draft before replacement suggestions arrive.
    if (event.key === 'Enter' && !event.shiftKey && this.ShowMentionDropdown && this.scopeRefreshPending) {
      event.preventDefault();
      return;
    }

    // Enter alone: Send message. The dropdown only earns Enter when it has something to pick. A
    // button-opened menu stays open on an empty result set (so the press is not a silent no-op),
    // which made "showing but empty" reachable for the first time — and there Enter was neither
    // handled nor prevented, so it fell through to the contenteditable and inserted a newline
    // instead of sending.
    if (event.key === 'Enter' && !event.shiftKey && (!this.ShowMentionDropdown || this.MentionSuggestions.length === 0)) {
      event.preventDefault();
      if (this.ShowMentionDropdown) {
        this.CloseMentionDropdown();
      }
      const plainText = this.getPlainText();
      this.EnterPressed.emit(plainText);
      return;
    }

    // Backspace: Check if deleting a mention chip
    if (event.key === 'Backspace') {
      this.handleBackspace(event);
    }

    // Handle mention dropdown navigation
    if (this.ShowMentionDropdown) {
      // Let the dropdown handle arrow keys, enter, escape
      // (We'll pass these through to mention-dropdown component)
    }
  }

  /** @deprecated Use {@link OnKeyDown}. */
  onKeyDown(event: KeyboardEvent): void {
    return this.OnKeyDown(event);
  }

  /**
   * Handle mention/command trigger detection — finds the nearest active trigger char
   * before the cursor and kicks off the (async) provider suggestion fetch.
   */
  private handleMentionInput(): void {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const activeTriggers = this.mentionTriggers;
    if (activeTriggers.length === 0) {
      this.CloseMentionDropdown();
      return;
    }

    const range = selection.getRangeAt(0);
    const textBeforeCursor = this.getTextBeforeCursor(range);

    // Find the nearest active trigger char before the cursor — whichever is closest wins
    // A button-opened session only recognises trigger characters typed AFTER it opened. Without
    // this floor the scan runs over the whole message, so a URL ('.../docs'), an email ('a@b.io')
    // or a date ('9/11') already in the box is found instead, and the first keystroke either closes
    // the menu the button just opened or filters it by the wrong query. searchFrom is 0 on the
    // typed path, which leaves that path's behaviour byte-for-byte unchanged.
    const searchFrom = this.virtualTriggerOpen ? this.virtualTriggerBaseline : 0;
    let triggerIndex = -1;
    let triggerChar = '@';
    for (const t of activeTriggers) {
      const idx = textBeforeCursor.lastIndexOf(t);
      if (idx >= searchFrom && idx > triggerIndex) {
        triggerIndex = idx;
        triggerChar = t;
      }
    }

    if (triggerIndex === -1) {
      // A virtual trigger has no character in the text, so the search above finds nothing. Keep it
      // open and measure the query from where it opened, otherwise the first keystroke after
      // clicking the button would dismiss the list the button just produced.
      if (this.virtualTriggerOpen && textBeforeCursor.length >= this.virtualTriggerBaseline) {
        const query = textBeforeCursor.substring(this.virtualTriggerBaseline);
        if (!query.includes(' ')) {
          this.mentionQuery = query;
          void this.fetchSuggestions(this.activeTrigger, query);
          return;
        }
      }
      this.CloseMentionDropdown();
      return;
    }

    // Check if there's a space between the trigger and cursor (means mention was completed)
    const textAfterTrigger = textBeforeCursor.substring(triggerIndex + 1);
    if (textAfterTrigger.includes(' ')) {
      this.CloseMentionDropdown();
      return;
    }

    // A real trigger character now owns the session, so the virtual one must let go: otherwise
    // chip insertion still takes the virtual branch and deletes only the typed tail, orphaning the
    // trigger text, and the menu stays pinned to the button instead of the caret.
    if (this.virtualTriggerOpen) {
      this.virtualTriggerOpen = false;
      this.virtualTriggerBaseline = 0;
      this.virtualTriggerAnchor = null;
      this.MentionDropdownAlignRight = false;
    }

    if (triggerChar !== this.activeTrigger || (!this.ShowMentionDropdown && !this.virtualTriggerOpen)) {
      this.MentionPopulationFilter = 'all';
      this.MentionSearchField = 'all';
      this.HasMyAgentsInScope = true;
      this.hasEvaluatedMyAgentsInSession = false;
    }

    // Extract query
    this.mentionQuery = textAfterTrigger;
    this.mentionStartIndex = triggerIndex;
    this.activeTrigger = triggerChar;

    // Fetch suggestions from the provider(s) owning this trigger (async, race-guarded)
    void this.fetchSuggestions(triggerChar, textAfterTrigger);
  }

  /**
   * Routes the suggestion request to every active provider whose TriggerChar matches,
   * concatenates their results in priority order, caps the merged list, and opens the
   * dropdown. A monotonic sequence drops stale responses when the user keeps typing.
   */
  private async fetchSuggestions(
    triggerChar: string,
    query: string,
    keepOpenOnEmpty: boolean = false
  ): Promise<void> {
    const seq = ++this.suggestionRequestSeq;
    this.activeSuggestionRequestTrigger = triggerChar;
    const providers = this.activeProviders.filter((p) => p.TriggerChar === triggerChar);

    const request: ComposerSuggestionRequest = {
      Query: query,
      MaxResults: MentionEditorComponent.maxSuggestions,
      ContextUser: this.CurrentUser ?? null,
      Provider: this.Provider,
      ...(triggerChar === '@'
        ? {
            PopulationFilter: this.MentionPopulationFilter,
            SearchField: this.MentionSearchField,
          }
        : {}),
    };

    const resultSets = await Promise.all(
      providers.map((p) => p.GetSuggestions(request).catch(() => [] as MentionSuggestion[]))
    );

    if (seq !== this.suggestionRequestSeq) {
      return; // superseded by a newer keystroke, scope refresh, or explicit close
    }

    if (triggerChar === '@') {
      await this.evaluateHasMyAgentsInScope(providers, query, resultSets, seq);
      if (seq !== this.suggestionRequestSeq) {
        return;
      }
      if (!this.HasMyAgentsInScope && this.MentionPopulationFilter === 'my-agents') {
        this.MentionPopulationFilter = 'all';
        await this.fetchSuggestions(triggerChar, query, true);
        return;
      }
    }

    this.activeSuggestionRequestTrigger = null;
    this.scopeRefreshPending = false;
    const merged = resultSets.flat().slice(0, MentionEditorComponent.maxSuggestions);
    this.MentionSuggestions = merged;

    const hasActiveSmartFilter =
      triggerChar === '@' &&
      (this.MentionPopulationFilter !== 'all' || this.MentionSearchField !== 'all');

    if (merged.length > 0) {
      this.ShowMentionDropdown = true;
      this.positionMentionDropdown();
    } else if (this.virtualTriggerOpen || keepOpenOnEmpty || hasActiveSmartFilter) {
      // Keep the dropdown visible on empty results when opened via button or narrowed by an
      // explicit filter/scope pill so the user can see the empty state and switch filters.
      this.ShowMentionDropdown = true;
      this.positionMentionDropdown();
    } else {
      this.CloseMentionDropdown();
    }
    this.cdr.detectChanges();
  }

  /**
   * Computes `HasMyAgentsInScope` against the full un-truncated provider scope (never from the
   * `maxSuggestions`-truncated UI list): prefers a provider's `HasMyAgentsInScope` capability when
   * present, otherwise checks un-truncated empty-query results and probes truncated providers with
   * `PopulationFilter: 'my-agents'`.
   */
  private async evaluateHasMyAgentsInScope(
    providers: ComposerTriggerProvider[],
    query: string,
    resultSets: MentionSuggestion[][],
    seq: number
  ): Promise<void> {
    const capabilityProviders: Array<ComposerTriggerProvider & TriggerProviderWithMyAgentsScope> = [];
    const fallbackEntries: Array<{ provider: ComposerTriggerProvider; results: MentionSuggestion[] }> = [];
    for (let i = 0; i < providers.length; i++) {
      const provider = providers[i];
      if (typeof (provider as TriggerProviderWithMyAgentsScope).HasMyAgentsInScope === 'function') {
        capabilityProviders.push(provider as ComposerTriggerProvider & TriggerProviderWithMyAgentsScope);
      } else {
        fallbackEntries.push({ provider, results: resultSets[i] ?? [] });
      }
    }

    if (capabilityProviders.length > 0) {
      const checks = await Promise.all(
        capabilityProviders.map(async (p) => {
          try {
            return Boolean(await p.HasMyAgentsInScope!(this.CurrentUser ?? null, this.Provider));
          } catch {
            return false;
          }
        })
      );
      if (seq !== this.suggestionRequestSeq) {
        return;
      }
      if (checks.some(Boolean)) {
        this.HasMyAgentsInScope = true;
        this.hasEvaluatedMyAgentsInSession = true;
        return;
      }
      // Only return false immediately when every '@' provider supports HasMyAgentsInScope;
      // otherwise continue checking fallback providers so one provider's false never hides
      // another provider's personal agents.
      if (fallbackEntries.length === 0) {
        this.HasMyAgentsInScope = false;
        this.hasEvaluatedMyAgentsInSession = true;
        return;
      }
    }

    if (fallbackEntries.length === 0) {
      this.HasMyAgentsInScope = false;
      this.hasEvaluatedMyAgentsInSession = true;
      return;
    }

    if (fallbackEntries.some((entry) => entry.results.some((s) => s.type === 'agent' && Boolean(s.isMyAgent)))) {
      this.HasMyAgentsInScope = true;
      this.hasEvaluatedMyAgentsInSession = true;
      return;
    }

    if (!query.trim() && this.MentionPopulationFilter === 'all') {
      const truncatedProviders = fallbackEntries
        .filter((entry) => entry.results.length >= MentionEditorComponent.maxSuggestions)
        .map((entry) => entry.provider);
      if (truncatedProviders.length === 0) {
        this.HasMyAgentsInScope = false;
        this.hasEvaluatedMyAgentsInSession = true;
        return;
      }
      await this.probeFallbackProvidersForMyAgents(truncatedProviders, seq);
      return;
    }

    if (this.MentionPopulationFilter === 'my-agents' && !query.trim()) {
      this.HasMyAgentsInScope = false;
      this.hasEvaluatedMyAgentsInSession = true;
      return;
    }

    // When filtered results are inconclusive (e.g. non-empty query under 'my-agents', or mixed '@'
    // providers where capability providers returned false and fallback providers weren't checked
    // across the full scope), reuse the empty-query 'my-agents' probe on the fallback providers.
    if (capabilityProviders.length > 0 || this.MentionPopulationFilter === 'my-agents') {
      await this.probeFallbackProvidersForMyAgents(
        fallbackEntries.map((entry) => entry.provider),
        seq
      );
    }
  }

  private async probeFallbackProvidersForMyAgents(
    providersToProbe: ComposerTriggerProvider[],
    seq: number
  ): Promise<void> {
    const probeRequest: ComposerSuggestionRequest = {
      Query: '',
      MaxResults: 1,
      ContextUser: this.CurrentUser ?? null,
      Provider: this.Provider,
      PopulationFilter: 'my-agents',
      SearchField: 'all',
    };
    const probeSets = await Promise.all(
      providersToProbe.map((p) => p.GetSuggestions(probeRequest).catch(() => [] as MentionSuggestion[]))
    );
    if (seq !== this.suggestionRequestSeq) {
      return;
    }
    this.HasMyAgentsInScope = probeSets.some((set) =>
      set.some((s) => s.type === 'agent' && Boolean(s.isMyAgent))
    );
    this.hasEvaluatedMyAgentsInSession = true;
  }

  /**
   * Get text before cursor position
   */
  private getTextBeforeCursor(range: Range): string {
    const tempRange = range.cloneRange();
    tempRange.selectNodeContents(this.EditorRef.nativeElement);
    tempRange.setEnd(range.startContainer, range.startOffset);
    return tempRange.toString();
  }

  /**
   * Position the mention dropdown
   */
  private positionMentionDropdown(): void {
    const editor = this.EditorRef?.nativeElement;
    if (!editor) return;

    // Get the parent container (message-input-box-container) for alignment
    const container = editor.closest('.message-input-box-container');
    const containerRect = container?.getBoundingClientRect();

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    // A button-opened trigger anchors to the BUTTON, not the caret. On the typed path the user's
    // eyes and query are at the caret so the caret is right; on the button path nobody is looking at
    // the caret, they are looking at the control they just pressed. Sticky for the session (see
    // virtualTriggerAnchor) so filtering does not yank the menu to the caret on the first keystroke.
    if (this.virtualTriggerOpen && this.virtualTriggerAnchor) {
      this.positionToAnchor(this.virtualTriggerAnchor, containerRect);
      return;
    }

    const range = selection.getRangeAt(0);
    let cursorRect = range.getBoundingClientRect();

    // A collapsed range in an EMPTY editor measures 0x0 at 0,0 in every browser, which pinned the
    // dropdown to the bottom-left corner of the viewport and ran it off screen. Rare while typing
    // (there is text to measure) but the normal case when a BUTTON opens the trigger on an empty
    // composer. Fall back to the editor's own box so the menu lands over the composer either way.
    if (cursorRect.width === 0 && cursorRect.height === 0 && cursorRect.top === 0 && cursorRect.left === 0) {
      const editorRect = editor.getBoundingClientRect();
      cursorRect = editorRect as DOMRect;
    }

    // Check space below vs above
    const spaceBelow = window.innerHeight - cursorRect.bottom;
    const spaceAbove = cursorRect.top;
    const dropdownHeight = Math.min(this.MentionSuggestions.length * 56, 300);

    // Prefer ABOVE. The composer sits at the bottom of the chat, so a dropdown that grows downward
    // lands on top of the very text being typed. Below is the fallback for the rare host that
    // mounts the composer high in a tall viewport.
    this.MentionDropdownAlignRight = false;
    this.MentionDropdownShowAbove = spaceAbove >= dropdownHeight || spaceAbove > spaceBelow;

    if (this.MentionDropdownShowAbove) {
      // Position above, aligning with container top if possible
      this.MentionDropdownPosition = {
        top: (containerRect ? containerRect.top : cursorRect.top) + window.scrollY - 8,
        left: cursorRect.left + window.scrollX
      };
    } else {
      // Position below cursor, but align bottom edge with container top
      this.MentionDropdownPosition = {
        top: containerRect ? containerRect.top + window.scrollY : cursorRect.bottom + window.scrollY + 4,
        left: cursorRect.left + window.scrollX
      };
    }
  }


  /**
   * Right-align the dropdown above a trigger control, matching where the voice-options picker puts
   * its popover so two buttons in the same strip do not open menus on opposite corners.
   *
   * Right alignment is applied as a transform in CSS (`align-right`) rather than computed here,
   * because the dropdown's width is content-based; `left` is still clamped so no anchor position can
   * push it off the left edge on a narrow viewport.
   */
  private positionToAnchor(anchor: HTMLElement, containerRect: DOMRect | undefined): void {
    const GUTTER = 16;
    const rect = anchor.getBoundingClientRect();
    // The dropdown is rendered with `useFixedPositioning`, so `top`/`left` are VIEWPORT coordinates.
    // Never add window.scrollX/scrollY here — getBoundingClientRect is already viewport-relative, and
    // adding scroll converts to document coordinates, which under `position: fixed` drags the menu
    // off by exactly the scroll offset.

    // HORIZONTAL. Align the box's LEFT edge to the button's left edge and let it grow rightward.
    // Right-alignment is wrong for this control: the Skills button sits in `.attach-buttons` on the
    // LEFT of the composer, so pinning the box's right edge to the button's right edge sends a
    // 280-400px menu off the left of the screen, and clamping it back parks it over the middle of
    // the composer. Flip to right-aligned only when growing right would overflow the viewport,
    // which is what a menu anchored to a right-hand control needs.
    const assumedWidth = Math.min(400, window.innerWidth - GUTTER * 2);
    const overflowsRight = rect.left + assumedWidth > window.innerWidth - GUTTER;
    this.MentionDropdownAlignRight = overflowsRight;
    // align-right shifts the box back by its own width, so `left` is then its RIGHT edge; otherwise
    // `left` is its left edge. Clamp both forms inside the gutter.
    //
    // When flipping, align to the CONTAINER's right edge, not the button's. `.attach-buttons` is
    // pinned to the composer's bottom-right and Skills is the leftmost of five icons, so pinning the
    // box to that one button's right edge hangs its whole 400px body out to the left of the icon the
    // user pressed. Aligning to the composer instead puts the menu above the button cluster, which is
    // what "above the button" means when the menu is ten times the button's width.
    const flippedRightEdge = containerRect
      ? Math.min(containerRect.right, window.innerWidth - GUTTER)
      : Math.min(rect.right, window.innerWidth - GUTTER);
    const left = overflowsRight
      ? Math.max(assumedWidth + GUTTER, flippedRightEdge)
      : Math.min(Math.max(GUTTER, rect.left), window.innerWidth - GUTTER - assumedWidth);

    // VERTICAL. Prefer the composer's top edge so the menu clears the whole input box rather than
    // overlapping the text the user is composing; fall back to the button when there is no container.
    // Not unconditional: `show-above` lifts the box by its own height, so forcing it where there is
    // no room renders it off the top of the viewport where it cannot be reached.
    const anchorTop = containerRect ? containerRect.top : rect.top;
    const dropdownHeight = Math.min(Math.max(this.MentionSuggestions.length, 1) * 56, 300);
    // Prefer above, but when it does not fit, take whichever side has MORE room rather than
    // dropping below unconditionally — the composer is bottom-docked, so below is usually the worse
    // side. In a short viewport (a popped-out chat, or mobile with the keyboard up) that difference
    // is the whole menu versus a clipped sliver.
    const spaceBelow = window.innerHeight - rect.bottom;
    const showAbove = anchorTop >= dropdownHeight + GUTTER || anchorTop > spaceBelow;
    this.MentionDropdownShowAbove = showAbove;
    // Above: `top` is the box's BOTTOM edge (the transform lifts it). Below: it is the top edge.
    // Clamped either way, because dropdownHeight is an estimate (rows with descriptions run taller
    // than 56px) and an underestimate would otherwise clip the first row off the top of the screen.
    const rawTop = showAbove ? anchorTop - 8 : rect.bottom + 8;
    const top = showAbove
      ? Math.max(GUTTER + dropdownHeight, Math.min(rawTop, window.innerHeight - GUTTER))
      : Math.max(GUTTER, Math.min(rawTop, window.innerHeight - GUTTER - dropdownHeight));

    this.MentionDropdownPosition = { top, left };
  }

  /**
   * Handle mention selection from dropdown
   */
  OnMentionSelected(suggestion: MentionSuggestion): void {
    if (this.scopeRefreshPending) {
      return;
    }
    const matchingProviders = this.activeProviders.filter((p) => p.TriggerChar === this.activeTrigger);
    for (const provider of matchingProviders) {
      provider.OnSuggestionSelected(suggestion, this.CurrentUser ?? null);
    }
    this.insertMentionChip(suggestion);
    this.CloseMentionDropdown();
    this.MentionSelected.emit(suggestion);

    // Refocus the editor after selection
    setTimeout(() => {
      this.EditorRef?.nativeElement?.focus();
    }, 50);
  }

  /** @deprecated Use {@link OnMentionSelected}. */
  onMentionSelected(suggestion: MentionSuggestion): void {
    return this.OnMentionSelected(suggestion);
  }

  /**
   * Insert a mention chip at the current cursor position
   */
  /**
   * Programmatically inserts a RESOLVED mention chip (+ a single trailing space) at
   * the END of the editor content and places the caret after it — the exact state a
   * user reaches by typing a trigger and picking from the dropdown. Unlike the
   * dropdown path this needs no active trigger context, so hosts can pre-address a
   * message (e.g. the omnibar's '@agent' flow staging a Sage pill) and leave the
   * user ready to type.
   *
   * @returns false when the editor view isn't mounted yet — callers may retry.
   */
  /** Focuses the editor and places the caret at the very end of its content. */
  public FocusCaretAtEnd(): boolean {
    const editor = this.EditorRef?.nativeElement;
    if (!editor) {
      return false;
    }
    editor.focus();
    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    return true;
  }

  /**
   * Open the suggestion dropdown for a trigger character, exactly as if the user had typed it.
   *
   * Exists so a trigger can have a BUTTON as well as a keystroke. `/` commands were previously
   * reachable only by knowing to type `/`, which is not an affordance — nothing on screen says the
   * feature is there.
   *
   * Deliberately inserts the character and re-runs the normal input path rather than opening the
   * dropdown directly. Everything downstream (which providers own the char, permission filtering,
   * the query the user then types, replacing the char with the chosen chip) is already driven by
   * that path; short-circuiting it would fork the flow and leave `mentionStartIndex` /
   * `activeTrigger` unset, so the first selection would insert in the wrong place.
   *
   * @returns false when the editor is disabled, unavailable, or no active provider owns the char.
   */
  public OpenTrigger(triggerChar: string, anchorEl?: HTMLElement | null): boolean {
    const editor = this.EditorRef?.nativeElement;
    if (!editor || this.Disabled) {
      return false;
    }
    if (!this.mentionTriggers.includes(triggerChar)) {
      return false;
    }
    if (!this.FocusCaretAtEnd()) {
      return false;
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      return false;
    }

    if (triggerChar !== this.activeTrigger || !this.ShowMentionDropdown) {
      this.MentionPopulationFilter = 'all';
      this.MentionSearchField = 'all';
      this.HasMyAgentsInScope = true;
      this.hasEvaluatedMyAgentsInSession = false;
    }

    // NOTHING is written into the editor. An earlier version inserted the trigger character to
    // reuse the typed path, and cleaned it up on dismissal — but a character the user never typed,
    // appearing and then vanishing, is visible churn in their own message. The dropdown is opened
    // directly instead, and the character only ever exists as the chip the user chooses.
    this.virtualTriggerOpen = true;
    this.virtualTriggerAnchor = anchorEl ?? null;
    this.virtualTriggerBaseline = this.getTextBeforeCursor(selection.getRangeAt(0)).length;
    this.activeTrigger = triggerChar;
    this.mentionQuery = '';
    void this.fetchSuggestions(triggerChar, '');
    return true;
  }

  /**
   * True when the suggestion dropdown is open FOR THIS trigger character.
   *
   * Lets a control that opens a trigger render its own pressed state without duplicating the
   * editor's state. Both halves matter: `showMentionDropdown` alone would light the Skills button
   * while an unrelated `@` mention dropdown is open.
   */
  public IsTriggerOpen(triggerChar: string): boolean {
    // virtualTriggerOpen covers the window between the press and the provider's response. Reporting
    // "closed" there makes the second press of a quick double-click re-run the open path instead of
    // toggling, re-emitting the Before/After pair.
    return (this.ShowMentionDropdown || this.virtualTriggerOpen) && this.activeTrigger === triggerChar;
  }

  /** True when keyboard focus currently sits inside this editor. */
  public get HasFocus(): boolean {
    const editor = this.EditorRef?.nativeElement;
    return !!editor && (editor === document.activeElement || editor.contains(document.activeElement));
  }

  public InsertMention(suggestion: MentionSuggestion, focus: boolean = true): boolean {
    const editor = this.EditorRef?.nativeElement;
    if (!editor) {
      return false;
    }
    editor.focus();
    const selection = window.getSelection();
    if (!selection) {
      return false;
    }
    // Caret to the end of the current content, then chip + space + caret-after.
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const chip = this.createMentionChip(suggestion);
    range.insertNode(chip);
    const space = document.createTextNode(' ');
    range.setStartAfter(chip);
    range.collapse(true);
    range.insertNode(space);
    range.setStartAfter(space);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    if (!focus) {
      editor.blur();
    }
    this.OnInput();
    return true;
  }

  private insertMentionChip(suggestion: MentionSuggestion): void {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);

    // Delete the trigger + query text (use the active trigger char). A VIRTUAL trigger has no
    // character in the editor, so the span to remove is only what the user typed since it opened —
    // anchoring on the trigger char here would delete an unrelated earlier one, or nothing.
    const textBeforeCursor = this.getTextBeforeCursor(range);
    const deleteLength = this.virtualTriggerOpen
      ? Math.max(0, textBeforeCursor.length - this.virtualTriggerBaseline)
      : textBeforeCursor.length - textBeforeCursor.lastIndexOf(this.activeTrigger);

    if (deleteLength > 0) {
      range.setStart(range.startContainer, range.startOffset - deleteLength);
      range.deleteContents();
    }

    // Create mention chip element
    const chip = this.createMentionChip(suggestion);

    // Insert chip
    range.insertNode(chip);

    // Add space after chip
    const space = document.createTextNode(' ');
    range.collapse(false);
    range.insertNode(space);

    // Move cursor after the space
    range.setStartAfter(space);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    // Trigger change detection
    this.OnInput();
  }

  /**
   * Create a mention chip DOM element
   */
  private createMentionChip(suggestion: MentionSuggestion): HTMLSpanElement {
    const chip = document.createElement('span');
    chip.className = 'mention-chip';
    chip.contentEditable = 'false'; // Make chip non-editable
    chip.setAttribute('data-mention-id', suggestion.id);
    chip.setAttribute('data-mention-type', suggestion.type);
    chip.setAttribute('data-mention-name', suggestion.name);

    // Configuration presets ride along on the suggestion itself (supplied by the trigger
    // provider — e.g. the agent-mentions provider maps AI Agent Configuration presets in).
    // The composer has no knowledge of what a preset IS; it just stores the default's
    // ID/Name on the chip and offers a picker when there are 2+.
    const presets: MentionSuggestionPreset[] = suggestion.presets ?? [];
    if (presets.length > 0) {
      const defaultPreset = presets.find(p => p.IsDefault) || presets[0];
      if (defaultPreset) {
        chip.setAttribute('data-preset-id', defaultPreset.ID || '');
        chip.setAttribute('data-preset-name', defaultPreset.Name || '');
      }
    }

    // Apply inline styles directly — color by mention type. Skills carry their own accent Color
    // (AISkill.Color UX metadata); ResolveSkillChipColors picks the fill and a label that reads on
    // it. message-item's renderMentionHTML uses the same helper for the saved-message badge.
    const skillColors = suggestion.type === 'skill' ? ResolveSkillChipColors(suggestion.color) : null;
    const skillPalette = skillColors
      ? { bg: skillColors.Background, border: 'rgba(255, 255, 255, 0.35)' }
      : null;
    // The other mention types keep their fixed vivid gradients under a white label.
    const label = skillColors ? skillColors.Label : 'white';
    const palette =
      skillPalette
        ? skillPalette
        : suggestion.type === 'user'
        ? { bg: 'linear-gradient(135deg, #f093fb 0%, #f5576c 100%)', border: 'rgba(240, 147, 251, 0.4)' }
        : suggestion.type === 'entity'
          ? { bg: 'linear-gradient(135deg, #11998e 0%, #38ef7d 100%)', border: 'rgba(17, 153, 142, 0.4)' }
          : suggestion.type === 'query'
            ? { bg: 'linear-gradient(135deg, #FF6A00 0%, #FF9E2C 100%)', border: 'rgba(255, 106, 0, 0.4)' }
            : { bg: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)', border: 'rgba(102, 126, 234, 0.4)' };
    // Skills render as a sharp-cornered rectangle (vs. the rounded pill for agents/users/entities)
    // — the shape is the at-a-glance differentiator. Same shape in the saved-message badge.
    const chipRadius = suggestion.type === 'skill' ? '4px' : '16px';
    chip.style.cssText = `
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 12px;
      margin: 0 3px;
      border-radius: ${chipRadius};
      font-size: 13px;
      font-weight: 600;
      cursor: default;
      user-select: none;
      vertical-align: middle;
      white-space: nowrap;
      pointer-events: all;
      background: ${palette.bg};
      color: ${label};
      border: 2px solid ${palette.border};
      box-shadow: 0 2px 5px rgba(0, 0, 0, 0.2), 0 1px 2px rgba(0, 0, 0, 0.1);
    `;

    // Add icon or image
    if (suggestion.type === 'agent' && suggestion.imageUrl) {
      // Use image if available (LogoURL from agent)
      const img = document.createElement('img');
      img.src = suggestion.imageUrl;
      img.alt = suggestion.displayName;
      img.style.cssText = 'width: 16px; height: 16px; border-radius: 50%; object-fit: cover;';
      chip.appendChild(img);
    } else if (suggestion.type === 'agent' && suggestion.icon === 'mj-icon-skip') {
      // Special handling for mj-icon-skip: use the SVG data URI as an image
      const img = document.createElement('img');
      img.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 101.89918457031249 96.83947368421053'%3E%3Cg transform='translate(-0.1288232421875,-0.0)'%3E%3Cpath d='M93.85,41.56c-.84,0-1.62.2-2.37.55-3-4.35-7.49-8.12-13.04-11.04l.04-7.18v-14.44h-10.24v17.6c-1.52-.43-3.07-.8-4.67-1.11V0h-10.24v24.72s-.09,0-.14,0h-4.38s-.1,0-.14,0V7.3h-10.24v18.62c-1.6.32-3.15.69-4.67,1.11v-11.67h-10.24v6.09l.04,9.6c-5.55,2.92-10.04,6.7-13.04,11.04-.75-.35-1.53-.55-2.37-.55-4.5,0-8.14,5.61-8.14,12.51s3.64,12.53,8.14,12.53c.58,0,1.14-.12,1.67-.29,4.1,6.62,11.54,12.06,20.98,15.28l.79.13v7.05c0,2.97,1.45,5.58,3.87,6.99,1.18.69,2.5,1.04,3.85,1.03,1.4,0,2.83-.37,4.15-1.12l7.54-4.29,7.56,4.3c1.31.74,2.73,1.12,4.13,1.12s2.67-.35,3.85-1.04c2.42-1.41,3.86-4.02,3.86-6.98v-7.05l.79-.13c9.44-3.22,16.89-8.66,20.98-15.28.54.17,1.09.29,1.68.29,4.5,0,8.14-5.61,8.14-12.53s-3.63-12.51-8.14-12.51' fill='%23AAAAAA'/%3E%3Cpath d='M86.69,50.87c0-12.22-13.6-19.1-28.94-20.66-4.48-.47-9.19-.54-13.52,0-15.34,1.53-28.93,8.41-28.93,20.66,0,8.55,5.7,15.55,12.68,15.55h7.94c3.05,2.5,6.93,4.1,11.08,4.71,2.65.4,5.44.46,8.01,0,4.15-.6,8.05-2.2,11.1-4.71h7.92c6.97,0,12.68-7,12.68-15.55' fill='white' opacity='0.9'/%3E%3Cpath d='M57.83,55.82c-1.19,2.58-3.8,4.35-6.84,4.35s-5.65-1.77-6.84-4.35h13.68Z' fill='%23AAAAAA'/%3E%3Cpath d='M32.52,41.14c1.74,0,3.18,2.13,3.18,4.76s-1.44,4.74-3.18,4.74-3.16-2.13-3.16-4.74,1.41-4.76,3.16-4.76' fill='%23AAAAAA'/%3E%3Cpath d='M69.46,41.14c1.74,0,3.16,2.13,3.16,4.76s-1.41,4.74-3.16,4.74-3.18-2.13-3.18-4.74,1.41-4.76,3.18-4.76' fill='%23AAAAAA'/%3E%3Cpath d='M63.91,76.15c-.82-.48-1.84-.43-2.8.12l-10.13,5.75-10.11-5.75c-.96-.55-1.98-.59-2.8-.12-.82.47-1.29,1.38-1.29,2.49v10.12c0,1.11.47,2.02,1.28,2.49.38.22.8.33,1.24.33.51,0,1.05-.15,1.57-.44l10.12-5.75,10.11,5.75c.52.29,1.05.44,1.56.44.44,0,.86-.11,1.24-.33.81-.48,1.28-1.38,1.28-2.49v-10.12c0-1.11-.47-2.02-1.28-2.49' fill='white' opacity='0.9'/%3E%3C/g%3E%3C/svg%3E";
      img.alt = suggestion.displayName;
      img.style.cssText = 'width: 16px; height: 16px; border-radius: 50%; object-fit: cover;';
      chip.appendChild(img);
    } else {
      // Use icon for users or agents without images
      const icon = document.createElement('i');
      icon.style.cssText = 'font-size: 12px; opacity: 0.95;';
      if (suggestion.type === 'agent' && suggestion.icon) {
        icon.className = this.getIconClasses(suggestion.icon);
      } else if (suggestion.type === 'user') {
        icon.className = 'fa-solid fa-user';
      } else if (suggestion.type === 'entity') {
        icon.className = this.getIconClasses(suggestion.icon || 'fa-solid fa-table');
      } else if (suggestion.type === 'query') {
        icon.className = this.getIconClasses(suggestion.icon || 'fa-solid fa-database');
      } else if (suggestion.type === 'skill') {
        icon.className = this.getIconClasses(suggestion.icon || 'fa-solid fa-wand-magic-sparkles');
      } else {
        icon.className = 'fa-solid fa-robot';
      }
      chip.appendChild(icon);
    }

    // Add space between icon/image and text
    const space = document.createTextNode(' ');
    chip.appendChild(space);

    // Add text
    const text = document.createTextNode(suggestion.displayName);
    chip.appendChild(text);

    // Add dropdown when the suggestion carries 2+ presets
    if (presets.length >= 2) {
      this.addConfigurationDropdown(chip, presets);
    }

    return chip;
  }

  /**
   * Add configuration preset dropdown to a mention chip
   */
  private addConfigurationDropdown(chip: HTMLSpanElement, presets: MentionSuggestionPreset[]): void {
    // Store default preset for comparison
    const defaultPreset = presets.find(p => p.IsDefault) || presets[0];

    // Add preset indicator text (only shown when non-default selected)
    const presetIndicator = document.createElement('span');
    presetIndicator.className = 'preset-indicator';
    presetIndicator.style.cssText = `
      display: none;
      font-size: 10px;
      font-weight: 600;
      font-family: 'SF Mono', 'Monaco', 'Inconsolata', 'Roboto Mono', 'Courier New', monospace;
      background: rgba(255, 255, 255, 0.25);
      padding: 2px 6px;
      border-radius: 4px;
      margin-left: 4px;
      letter-spacing: 0.3px;
      text-transform: uppercase;
      border: 1px solid rgba(255, 255, 255, 0.15);
    `;
    chip.appendChild(presetIndicator);

    // Add dropdown chevron button
    const chevron = document.createElement('i');
    chevron.className = 'fa-solid fa-chevron-down';
    chevron.style.cssText = `
      font-size: 10px;
      opacity: 0.9;
      cursor: pointer;
      padding: 2px;
    `;
    chip.appendChild(chevron);

    // Create dropdown menu (initially hidden) - append to body for global positioning
    const dropdown = document.createElement('div');
    dropdown.className = 'preset-dropdown';
    dropdown.style.cssText = `
      display: none;
      position: fixed;
      background: white;
      border: 1px solid #ddd;
      border-radius: 8px;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
      min-width: 200px;
      max-width: 300px;
      z-index: 10000;
      overflow: hidden;
    `;

    // Add preset options to dropdown
    presets.forEach(preset => {
      const option = document.createElement('div');
      option.className = 'preset-option';
      option.style.cssText = `
        padding: 10px 12px;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 8px;
        transition: background 0.2s;
      `;

      // Check if this is the selected preset
      const currentPresetId = chip.getAttribute('data-preset-id');
      const isSelected = UUIDsEqual(preset.ID, currentPresetId);

      // Add checkmark for selected option
      const checkmark = document.createElement('i');
      checkmark.className = 'fa-solid fa-check';
      checkmark.style.cssText = `
        font-size: 12px;
        color: #667eea;
        opacity: ${isSelected ? '1' : '0'};
        width: 14px;
      `;
      option.appendChild(checkmark);

      // Add preset text content
      const textContainer = document.createElement('div');
      textContainer.style.cssText = 'flex: 1;';

      const displayName = document.createElement('div');
      displayName.textContent = preset.DisplayName || preset.Name;
      displayName.style.cssText = `
        font-weight: 600;
        color: #333;
        font-size: 13px;
      `;
      textContainer.appendChild(displayName);

      if (preset.Description) {
        const description = document.createElement('div');
        description.textContent = preset.Description;
        description.style.cssText = `
          font-size: 11px;
          color: #666;
          margin-top: 2px;
        `;
        textContainer.appendChild(description);
      }

      option.appendChild(textContainer);

      // Hover effects
      option.addEventListener('mouseenter', () => {
        option.style.background = '#f5f5f5';
      });
      option.addEventListener('mouseleave', () => {
        option.style.background = 'white';
      });

      // Click handler to select preset
      option.addEventListener('click', (e) => {
        e.stopPropagation();

        // Update chip data attributes
        // IMPORTANT: Store preset.ID (AIAgentConfiguration.ID), not AIConfigurationID
        chip.setAttribute('data-preset-id', preset.ID || '');
        chip.setAttribute('data-preset-name', preset.Name || '');

        // Update preset indicator visibility and text
        const isDefault = UUIDsEqual(preset.ID, defaultPreset.ID);
        if (isDefault) {
          presetIndicator.style.display = 'none';
        } else {
          presetIndicator.style.display = 'inline';
          presetIndicator.textContent = preset.DisplayName || preset.Name;
        }

        // Update checkmarks
        dropdown.querySelectorAll('.preset-option').forEach((opt, idx) => {
          const check = opt.querySelector('i.fa-check') as HTMLElement;
          if (check) {
            check.style.opacity = idx === presets.indexOf(preset) ? '1' : '0';
          }
        });

        // Close dropdown
        dropdown.style.display = 'none';
      });

      dropdown.appendChild(option);
    });

    // Append dropdown to document body for global positioning
    document.body.appendChild(dropdown);

    // Helper function to position dropdown relative to chip
    const positionDropdown = () => {
      const chipRect = chip.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const spaceBelow = viewportHeight - chipRect.bottom;

      // Set left position (same for both above/below)
      dropdown.style.left = `${chipRect.left}px`;

      // First, show dropdown to measure its actual height
      const wasHidden = dropdown.style.display === 'none';
      if (wasHidden) {
        dropdown.style.visibility = 'hidden';
        dropdown.style.display = 'block';
      }

      const dropdownHeight = dropdown.offsetHeight;
      const spaceAbove = chipRect.top;

      // Position dropdown above chip if not enough space below
      if (spaceBelow < dropdownHeight && spaceAbove > spaceBelow) {
        // Show above - position so bottom of dropdown is 4px above top of chip
        dropdown.style.top = `${chipRect.top - dropdownHeight - 4}px`;
      } else {
        // Show below (default) - position 4px below bottom of chip
        dropdown.style.top = `${chipRect.bottom + 4}px`;
      }

      // Restore visibility
      if (wasHidden) {
        dropdown.style.visibility = 'visible';
      }
    };

    // Toggle dropdown on chevron click
    chevron.addEventListener('click', (e) => {
      e.stopPropagation();
      const isVisible = dropdown.style.display === 'block';

      if (isVisible) {
        dropdown.style.display = 'none';
      } else {
        positionDropdown();
        dropdown.style.display = 'block';
      }
    });

    // Close dropdown when clicking outside
    const closeDropdown = (e: MouseEvent) => {
      if (!dropdown.contains(e.target as Node) && !chip.contains(e.target as Node)) {
        dropdown.style.display = 'none';
      }
    };
    document.addEventListener('click', closeDropdown);

    // Cleanup: remove dropdown from body and event listeners when chip is removed
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.removedNodes.forEach((node) => {
          if (node === chip) {
            document.removeEventListener('click', closeDropdown);
            if (dropdown.parentNode) {
              dropdown.parentNode.removeChild(dropdown);
            }
            observer.disconnect();
          }
        });
      });
    });
    if (chip.parentNode) {
      observer.observe(chip.parentNode, { childList: true });
    }
  }

  /**
   * Get icon classes with proper FA prefix
   */
  private getIconClasses(iconClass: string): string {
    if (!iconClass) return 'fa-solid fa-robot';
    if (iconClass.includes('fa-')) {
      if (iconClass.match(/\b(fa-solid|fa-regular|fa-light|fa-brands)\b/)) {
        return iconClass;
      }
      return `fa-solid ${iconClass}`;
    }
    return iconClass;
  }

  /**
   * Handle backspace key - delete entire chip if cursor is right after one
   */
  private handleBackspace(event: KeyboardEvent): void {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);

    // Check if cursor is right after a mention chip
    if (range.collapsed && range.startOffset > 0) {
      const prevNode = range.startContainer.childNodes[range.startOffset - 1];

      if (prevNode && (prevNode as HTMLElement).classList?.contains('mention-chip')) {
        event.preventDefault();
        prevNode.remove();
        this.OnInput();
      }
    }
  }

  /**
   * Close mention dropdown
   */
  CloseMentionDropdown(): void {
    // No text cleanup: a virtual trigger never wrote anything into the editor, which is the whole
    // point of it. Dismissing leaves the message exactly as the user left it.
    this.virtualTriggerOpen = false;
    this.virtualTriggerBaseline = 0;
    this.virtualTriggerAnchor = null;
    this.MentionDropdownAlignRight = false;
    // Invalidate any in-flight suggestion fetch so a late response can't reopen the dropdown
    this.suggestionRequestSeq++;
    this.activeSuggestionRequestTrigger = null;
    this.scopeRefreshPending = false;
    this.ShowMentionDropdown = false;
    this.MentionSuggestions = [];
    this.mentionStartIndex = -1;
    this.mentionQuery = '';
    this.activeTrigger = '@';
    this.MentionPopulationFilter = 'all';
    this.MentionSearchField = 'all';
    this.HasMyAgentsInScope = true;
    this.hasEvaluatedMyAgentsInSession = false;
  }

  /** @deprecated Use {@link CloseMentionDropdown}. */
  closeMentionDropdown(): void {
    return this.CloseMentionDropdown();
  }

  /**
   * Convert editor HTML to plain text with @mentions
   */
  private getPlainText(): string {
    const editor = this.EditorRef?.nativeElement;
    if (!editor) return '';

    let text = '';
    const nodes = editor.childNodes;

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];

      if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent || '';
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as HTMLElement;

        if (element.classList.contains('mention-chip')) {
          const name = element.getAttribute('data-mention-name') || '';
          const mentionType = element.getAttribute('data-mention-type');
          const prefix = mentionType === 'entity' || mentionType === 'query' ? '#' : mentionType === 'skill' ? '/' : '@';
          // Use quoted format if name has spaces
          text += name.includes(' ') ? `${prefix}"${name}"` : `${prefix}${name}`;
        } else if (element.tagName === 'BR') {
          text += '\n';
        } else if (element.tagName === 'DIV') {
          // Handle line breaks from contentEditable
          if (i > 0) text += '\n';
          text += this.getNodeText(element);
        } else {
          text += element.textContent || '';
        }
      }
    }

    return text;
  }

  /**
   * Get text from a node recursively
   */
  private getNodeText(node: Node): string {
    let text = '';
    const children = node.childNodes;

    for (let i = 0; i < children.length; i++) {
      const child = children[i];

      if (child.nodeType === Node.TEXT_NODE) {
        text += child.textContent || '';
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const element = child as HTMLElement;

        if (element.classList.contains('mention-chip')) {
          const name = element.getAttribute('data-mention-name') || '';
          const mentionType = element.getAttribute('data-mention-type');
          const prefix = mentionType === 'entity' || mentionType === 'query' ? '#' : mentionType === 'skill' ? '/' : '@';
          text += name.includes(' ') ? `${prefix}"${name}"` : `${prefix}${name}`;
        } else {
          text += this.getNodeText(element);
        }
      }
    }

    return text;
  }

  /**
   * Set editor content from plain text (for programmatic updates)
   */
  /**
   * Renders a value into the editor, REHYDRATING any serialized mention tokens
   * (the `@{"type":…,"id":…,"name":…}` format produced by
   * {@link getPlainTextWithJsonMentions}) back into real chips — so persisted
   * drafts and any host-written serialized value round-trip losslessly. Plain
   * strings (no tokens) take the fast path.
   */
  private setEditorContent(text: string): void {
    const editor = this.EditorRef?.nativeElement;
    if (!editor) return;

    const segments = MentionEditorComponent.ParseSerializedMentions(text);
    if (segments.every((seg) => typeof seg === 'string')) {
      editor.textContent = text;
      return;
    }
    editor.textContent = '';
    for (const seg of segments) {
      if (typeof seg === 'string') {
        if (seg.length > 0) {
          editor.appendChild(document.createTextNode(seg));
        }
      } else {
        const chip = this.createMentionChip(seg.suggestion);
        if (seg.configId) {
          chip.setAttribute('data-preset-id', seg.configId);
        }
        if (seg.config) {
          chip.setAttribute('data-preset-name', seg.config);
        }
        editor.appendChild(chip);
      }
    }
  }

  /**
   * Splits text containing serialized mention tokens into plain-string segments and
   * parsed mention segments. Token = '@' followed by a JSON object with at least
   * {type,id,name}; brace matching is string-aware so names containing braces or
   * escaped quotes parse correctly. Malformed candidates stay as literal text.
   */
  public static ParseSerializedMentions(
    text: string
  ): Array<string | { suggestion: MentionSuggestion; configId?: string; config?: string }> {
    const segments: Array<string | { suggestion: MentionSuggestion; configId?: string; config?: string }> = [];
    let cursor = 0;
    let searchFrom = 0;
    while (true) {
      const start = text.indexOf('@{', searchFrom);
      if (start === -1) {
        break;
      }
      const end = MentionEditorComponent.findJsonEnd(text, start + 1);
      if (end === -1) {
        searchFrom = start + 2;
        continue;
      }
      const candidate = text.substring(start + 1, end + 1);
      let parsed: { type?: string; id?: string; name?: string; configId?: string; config?: string } | null = null;
      try {
        parsed = JSON.parse(candidate);
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed.type !== 'string' || typeof parsed.id !== 'string' || typeof parsed.name !== 'string') {
        searchFrom = start + 2; // not a mention token — keep scanning past it
        continue;
      }
      if (start > cursor) {
        segments.push(text.substring(cursor, start));
      }
      segments.push({
        suggestion: { type: parsed.type, id: parsed.id, name: parsed.name, displayName: parsed.name },
        configId: parsed.configId,
        config: parsed.config,
      });
      cursor = end + 1;
      searchFrom = cursor;
    }
    if (cursor < text.length) {
      segments.push(text.substring(cursor));
    }
    if (segments.length === 0) {
      segments.push(text);
    }
    return segments;
  }

  /** Index of the matching closing brace for the object starting at `openIndex` ('{'), string-aware. -1 when unbalanced. */
  private static findJsonEnd(text: string, openIndex: number): number {
    let depth = 0;
    let inString = false;
    for (let i = openIndex; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (ch === '\\') {
          i++; // skip escaped char
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return i;
        }
      }
    }
    return -1;
  }

  // ControlValueAccessor implementation
  writeValue(value: string): void {
    const editor = this.EditorRef?.nativeElement;
    if (!editor) {
      // View not created yet — buffer the value; ngAfterViewInit applies it
      this.pendingWriteValue = value ?? '';
      return;
    }
    if (value) {
      this.setEditorContent(value);
    } else {
      editor.textContent = '';
    }
  }

  registerOnChange(fn: (value: string) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.OnTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.Disabled = isDisabled;
    if (this.EditorRef?.nativeElement) {
      this.EditorRef.nativeElement.contentEditable = (!isDisabled).toString();
    }
  }

  /**
   * Focus the editor
   */
  public Focus(): void {
    this.EditorRef?.nativeElement?.focus();
  }

  /** @deprecated Use {@link Focus}. */
  public focus(): void {
    return this.Focus();
  }

  /**
   * Clear the editor content and pending attachments
   */
  public Clear(): void {
    if (this.EditorRef?.nativeElement) {
      this.EditorRef.nativeElement.textContent = '';
      this.OnInput();
    }
    this.ClearPendingAttachments();
  }

  /** @deprecated Use {@link Clear}. */
  public clear(): void {
    return this.Clear();
  }

  /**
   * Extract mention chips with their configuration data
   * Returns array of objects containing mention info and preset configuration
   */
  public GetMentionChipsData(): Array<{ id: string; type: string; name: string; presetId?: string; presetName?: string }> {
    const editor = this.EditorRef?.nativeElement;
    if (!editor) return [];

    const chips: Array<{ id: string; type: string; name: string; presetId?: string; presetName?: string }> = [];
    const mentionElements = editor.querySelectorAll('.mention-chip');

    mentionElements.forEach(chip => {
      const element = chip as HTMLElement;
      const id = element.getAttribute('data-mention-id') || '';
      const type = element.getAttribute('data-mention-type') || '';
      const name = element.getAttribute('data-mention-name') || '';
      const presetId = element.getAttribute('data-preset-id') || undefined;
      const presetName = element.getAttribute('data-preset-name') || undefined;

      chips.push({
        id,
        type,
        name,
        ...(presetId ? { presetId } : {}),
        ...(presetName ? { presetName } : {})
      });
    });

    return chips;
  }

  /** @deprecated Use {@link GetMentionChipsData}. */
  public getMentionChipsData(): Array<{ id: string; type: string; name: string; presetId?: string; presetName?: string }> {
    return this.GetMentionChipsData();
  }

  /**
   * Get the plain text value with mentions encoded as JSON
   * This format preserves configuration information when messages are saved
   * Format: @{type:"agent",id:"uuid",name:"Agent Name",configId:"uuid",config:"High"}
   */
  public GetPlainTextWithJsonMentions(): string {
    const editor = this.EditorRef?.nativeElement;
    if (!editor) return '';

    let plainText = '';
    const childNodes = Array.from(editor.childNodes);

    for (const node of childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        // Regular text node
        plainText += node.textContent || '';
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as HTMLElement;

        if (element.classList.contains('mention-chip')) {
          // Extract mention data attributes
          const type = element.getAttribute('data-mention-type') || '';
          const id = element.getAttribute('data-mention-id') || '';
          const name = element.getAttribute('data-mention-name') || '';
          const presetId = element.getAttribute('data-preset-id');
          const presetName = element.getAttribute('data-preset-name');

          // Build JSON mention object (compact format - no spaces)
          const mentionObj: Record<string, string> = {
            type,
            id,
            name
          };

          // Add configuration fields if present (for agents with non-default presets)
          if (presetId) {
            mentionObj.configId = presetId;
          }
          if (presetName) {
            mentionObj.config = presetName;
          }

          // Encode as JSON mention
          // Don't remove spaces from the JSON string - spaces in values (like agent names) need to be preserved
          plainText += `@${JSON.stringify(mentionObj)}`;
        } else {
          // Other HTML element (e.g., <br>)
          if (element.tagName === 'BR') {
            plainText += '\n';
          } else {
            plainText += element.textContent || '';
          }
        }
      }
    }

    return plainText;
  }

  /** @deprecated Use {@link GetPlainTextWithJsonMentions}. */
  public getPlainTextWithJsonMentions(): string {
    return this.GetPlainTextWithJsonMentions();
  }

  // ==================== Attachment Handling Methods ====================

  /**
   * Handle drag over event
   */
  OnDragOver(event: DragEvent): void {
    if (this.Disabled || !this.EnableAttachments) return;

    event.preventDefault();
    event.stopPropagation();
    this.IsDragOver = true;
  }

  /** @deprecated Use {@link OnDragOver}. */
  onDragOver(event: DragEvent): void {
    return this.OnDragOver(event);
  }

  /**
   * Handle drag leave event
   */
  OnDragLeave(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.IsDragOver = false;
  }

  /** @deprecated Use {@link OnDragLeave}. */
  onDragLeave(event: DragEvent): void {
    return this.OnDragLeave(event);
  }

  /**
   * Handle drop event
   */
  OnDrop(event: DragEvent): void {
    if (this.Disabled || !this.EnableAttachments) return;

    event.preventDefault();
    event.stopPropagation();
    this.IsDragOver = false;

    if (event.dataTransfer?.files) {
      const files = Array.from(event.dataTransfer.files);
      for (const file of files) {
        if (this.isAcceptedFile(file)) {
          this.processFile(file);
        }
      }
    }
  }

  /** @deprecated Use {@link OnDrop}. */
  onDrop(event: DragEvent): void {
    return this.OnDrop(event);
  }

  /**
   * Handle file input change (from file picker)
   */
  OnFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files) {
      const files = Array.from(input.files);
      for (const file of files) {
        this.processFile(file);
      }
      // Reset input so same file can be selected again
      input.value = '';
    }
  }

  /** @deprecated Use {@link OnFileSelected}. */
  onFileSelected(event: Event): void {
    return this.OnFileSelected(event);
  }

  /**
   * Process a file for attachment
   */
  private async processFile(file: File): Promise<void> {
    // Validate file
    const validation = this.validateFile(file);
    if (!validation.valid) {
      this.AttachmentError.emit(validation.error!);
      return;
    }

    // Read file as data URL
    const dataUrl = await this.readFileAsDataUrl(file);
    if (!dataUrl) {
      this.AttachmentError.emit('Failed to read file');
      return;
    }

    // Get image dimensions if applicable
    let width: number | undefined;
    let height: number | undefined;

    if (file.type.startsWith('image/')) {
      const dimensions = await this.getImageDimensions(dataUrl);
      width = dimensions.width;
      height = dimensions.height;
    }

    // Create pending attachment
    const attachment: PendingAttachment = {
      id: this.generateAttachmentId(),
      file,
      dataUrl,
      mimeType: file.type,
      fileName: file.name,
      sizeBytes: file.size,
      width,
      height,
      thumbnailUrl: file.type.startsWith('image/') ? dataUrl : undefined
    };

    // Add to pending attachments
    this.PendingAttachments.push(attachment);
    this.AttachmentsChanged.emit([...this.PendingAttachments]);
    this.cdr.detectChanges();
  }

  /**
   * Validate a file against settings
   */
  private validateFile(file: File): { valid: boolean; error?: string } {
    // Check count limit
    if (this.PendingAttachments.length >= this.MaxAttachments) {
      return {
        valid: false,
        error: `Maximum ${this.MaxAttachments} attachments allowed`
      };
    }

    // Check size limit
    if (file.size > this.MaxAttachmentSizeBytes) {
      const maxMB = (this.MaxAttachmentSizeBytes / (1024 * 1024)).toFixed(1);
      const fileMB = (file.size / (1024 * 1024)).toFixed(1);
      return {
        valid: false,
        error: `File size (${fileMB}MB) exceeds maximum (${maxMB}MB)`
      };
    }

    // Check file type
    if (!this.isAcceptedFile(file)) {
      return {
        valid: false,
        error: `File type ${file.type || 'unknown'} not accepted`
      };
    }

    return { valid: true };
  }

  /**
   * Check if file type is accepted
   */
  private isAcceptedFile(file: File): boolean {
    if (this.AcceptedFileTypes === '*' || this.AcceptedFileTypes === '*/*') {
      return true;
    }

    const acceptedTypes = this.AcceptedFileTypes.split(',').map(t => t.trim());

    for (const accepted of acceptedTypes) {
      // Handle universal wildcard */* anywhere in the list
      if (accepted === '*/*') {
        return true;
      }
      // Handle wildcard MIME types like "image/*"
      if (accepted.endsWith('/*')) {
        const category = accepted.slice(0, -2);
        if (file.type.startsWith(category + '/')) {
          return true;
        }
      } else if (accepted.startsWith('.')) {
        // Handle file extensions like ".png"
        if (file.name.toLowerCase().endsWith(accepted.toLowerCase())) {
          return true;
        }
      } else if (file.type === accepted) {
        // Exact MIME type match
        return true;
      }
    }

    return false;
  }

  /**
   * Read file as data URL
   */
  private readFileAsDataUrl(file: File): Promise<string | null> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }

  /**
   * Get image dimensions
   */
  private getImageDimensions(dataUrl: string): Promise<{ width: number; height: number }> {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        resolve({ width: 0, height: 0 });
      };
      img.src = dataUrl;
    });
  }

  /**
   * Generate unique attachment ID
   */
  private generateAttachmentId(): string {
    return `att_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Remove a pending attachment by ID
   */
  public RemoveAttachment(id: string): void {
    const index = this.PendingAttachments.findIndex(a => a.id === id);
    if (index !== -1) {
      this.PendingAttachments.splice(index, 1);
      this.AttachmentsChanged.emit([...this.PendingAttachments]);
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link RemoveAttachment}. */
  public removeAttachment(id: string): void {
    return this.RemoveAttachment(id);
  }

  /**
   * Get all pending attachments
   */
  public GetPendingAttachments(): PendingAttachment[] {
    return [...this.PendingAttachments];
  }

  /** @deprecated Use {@link GetPendingAttachments}. */
  public getPendingAttachments(): PendingAttachment[] {
    return this.GetPendingAttachments();
  }

  /**
   * Add an artifact as a pending attachment programmatically.
   * Used by the artifact picker to attach artifacts as conversation inputs.
   */
  public AddArtifactAttachment(artifact: {
    fileID: string; fileName: string; mimeType: string;
    sizeBytes: number; artifactVersionId?: string;
  }): PendingAttachment {
    const attachment: PendingAttachment = {
      id: crypto.randomUUID(),
      file: null,
      dataUrl: '',
      mimeType: artifact.mimeType,
      fileName: artifact.fileName,
      sizeBytes: artifact.sizeBytes,
      fileID: artifact.fileID,
      source: 'artifact',
      artifactVersionId: artifact.artifactVersionId
    };
    this.PendingAttachments.push(attachment);
    this.AttachmentsChanged.emit([...this.PendingAttachments]);
    return attachment;
  }

  /**
   * Clear all pending attachments
   */
  public ClearPendingAttachments(): void {
    this.PendingAttachments = [];
    this.AttachmentsChanged.emit([]);
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link ClearPendingAttachments}. */
  public clearPendingAttachments(): void {
    return this.ClearPendingAttachments();
  }

  /**
   * Handle click on an attachment thumbnail
   */
  public OnAttachmentClick(attachment: PendingAttachment): void {
    this.AttachmentClicked.emit(attachment);
  }

  /** @deprecated Use {@link OnAttachmentClick}. */
  public onAttachmentClick(attachment: PendingAttachment): void {
    return this.OnAttachmentClick(attachment);
  }

  /**
   * Check if there are any pending attachments
   */
  public HasAttachments(): boolean {
    return this.PendingAttachments.length > 0;
  }

  /** @deprecated Use {@link HasAttachments}. */
  public hasAttachments(): boolean {
    return this.HasAttachments();
  }

  /**
   * Trigger file picker programmatically
   */
  public OpenFilePicker(): void {
    const input = document.createElement('input');
    input.type = 'file';
    // If */* is in the list, accept all files (some browsers don't handle */* correctly)
    input.accept = this.AcceptedFileTypes.includes('*/*') ? '' : this.AcceptedFileTypes;
    input.multiple = true;
    input.onchange = (e) => this.OnFileSelected(e);
    input.click();
  }

  /** @deprecated Use {@link OpenFilePicker}. */
  public openFilePicker(): void {
    return this.OpenFilePicker();
  }
}
