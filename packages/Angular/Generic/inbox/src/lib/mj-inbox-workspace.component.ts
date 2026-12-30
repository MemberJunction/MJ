import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  ViewChild,
} from '@angular/core';
import {
  AfterAttachToRecordEventArgs,
  AfterBulkThreadActionEventArgs,
  AfterCancelUndoOutboxEventArgs,
  AfterDraftReplyEventArgs,
  AfterGovernanceSaveEventArgs,
  AfterLinkFeedbackEventArgs,
  AfterReplySendEventArgs,
  AfterRuleSaveEventArgs,
  AfterSendMessageEventArgs,
  AfterThreadActionEventArgs,
  AfterThreadSelectEventArgs,
  BeforeAttachToRecordEventArgs,
  BeforeBulkThreadActionEventArgs,
  BeforeCancelUndoOutboxEventArgs,
  BeforeDraftReplyEventArgs,
  BeforeGovernanceSaveEventArgs,
  BeforeLinkFeedbackEventArgs,
  BeforeReplySendEventArgs,
  BeforeRuleSaveEventArgs,
  BeforeSendMessageEventArgs,
  BeforeThreadActionEventArgs,
  BeforeThreadSelectEventArgs,
  CreateFailClosedGovernancePolicy,
  InboxMultiSelectChangedEventArgs,
  InboxViewStateChangedEventArgs,
  OpenConnectedAccountsRequestedEventArgs,
  RecordOpenRequestedEventArgs,
  type InboxEntityLinkModel,
  type InboxStreamFilterState,
  type InboxViewKey,
  type InboxWorkspaceData,
  type InboxWorkspaceLayoutPrefs,
} from '@memberjunction/inbox-core';
import {
  MJInboxWorkspaceController,
  type InboxAttachmentPreviewItem,
  type InboxWorkspaceControllerCallbacks,
} from '@memberjunction/inbox-core/dom';

function createEmptyWorkspaceData(): InboxWorkspaceData {
  return {
    Threads: [],
    ChannelTypes: [],
    Accounts: [],
    Rules: [],
    Governance: {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
    },
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
  };
}

/**
 * Pure L1A standalone Angular wrapper over `@memberjunction/inbox-core/dom`
 * {@link MJInboxWorkspaceController}. Zero duplicated DOM markup, zero MJ Core, zero Router.
 */
@Component({
  standalone: true,
  selector: 'mj-inbox-workspace',
  host: {
    'data-mj-ui-layer': 'L1A',
    'data-mj-ui-name': 'mj-inbox-workspace',
    style: 'display:block;width:100%;height:100%;min-height:0;',
  },
  template: `<div #l1Host style="width:100%;height:100%;min-height:0;"></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxWorkspaceComponent implements AfterViewInit, OnDestroy {
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

  private controller: MJInboxWorkspaceController | null = null;
  private data: InboxWorkspaceData = createEmptyWorkspaceData();
  private callbacks: InboxWorkspaceControllerCallbacks = {};
  private currentUserAddress: string | null = null;
  private currentUserID: string | null = null;
  private enableGlobalShortcuts = true;
  private layoutPrefs: Partial<InboxWorkspaceLayoutPrefs> | null = null;
  private outboxSettlementRetryDelayMs?: number;

  @Input()
  public set Data(value: InboxWorkspaceData | null | undefined) {
    this.data = value ?? createEmptyWorkspaceData();
    this.controller?.UpdateData(this.data);
  }
  public get Data(): InboxWorkspaceData {
    return this.data;
  }

  @Input()
  public set Callbacks(value: InboxWorkspaceControllerCallbacks | null | undefined) {
    this.callbacks = value ?? {};
    this.controller?.UpdateCallbacks(this.buildMergedCallbacks());
  }
  public get Callbacks(): InboxWorkspaceControllerCallbacks {
    return this.callbacks;
  }

  @Input()
  public set CurrentUserAddress(value: string | null | undefined) {
    this.currentUserAddress = value ?? null;
    this.controller?.UpdateCurrentUserAddress(this.currentUserAddress);
  }
  public get CurrentUserAddress(): string | null {
    return this.currentUserAddress;
  }

  @Input()
  public set CurrentUserID(value: string | null | undefined) {
    this.currentUserID = value ?? null;
    this.controller?.UpdateCurrentUserID(this.currentUserID);
  }
  public get CurrentUserID(): string | null {
    return this.currentUserID;
  }

  @Input()
  public set EnableGlobalShortcuts(value: boolean) {
    this.enableGlobalShortcuts = value;
  }
  public get EnableGlobalShortcuts(): boolean {
    return this.enableGlobalShortcuts;
  }

  @Input()
  public set LayoutPrefs(value: Partial<InboxWorkspaceLayoutPrefs> | null | undefined) {
    this.layoutPrefs = value ?? null;
    if (value) {
      this.controller?.UpdateLayoutPrefs(value);
    }
  }
  public get LayoutPrefs(): Partial<InboxWorkspaceLayoutPrefs> | null {
    return this.layoutPrefs;
  }

  @Input()
  public set OutboxSettlementRetryDelayMs(value: number | undefined) {
    this.outboxSettlementRetryDelayMs = value;
  }
  public get OutboxSettlementRetryDelayMs(): number | undefined {
    return this.outboxSettlementRetryDelayMs;
  }

  @Output() public readonly LayoutPrefsChange = new EventEmitter<InboxWorkspaceLayoutPrefs>();
  @Output() public readonly BeforeThreadSelect = new EventEmitter<BeforeThreadSelectEventArgs>();
  @Output() public readonly AfterThreadSelect = new EventEmitter<AfterThreadSelectEventArgs>();
  @Output() public readonly BeforeThreadAction = new EventEmitter<BeforeThreadActionEventArgs>();
  @Output() public readonly AfterThreadAction = new EventEmitter<AfterThreadActionEventArgs>();
  @Output() public readonly BeforeBulkThreadAction = new EventEmitter<BeforeBulkThreadActionEventArgs>();
  @Output() public readonly AfterBulkThreadAction = new EventEmitter<AfterBulkThreadActionEventArgs>();
  @Output() public readonly MultiSelectChanged = new EventEmitter<InboxMultiSelectChangedEventArgs>();
  @Output() public readonly BeforeSendMessage = new EventEmitter<BeforeSendMessageEventArgs>();
  @Output() public readonly AfterSendMessage = new EventEmitter<AfterSendMessageEventArgs>();
  @Output() public readonly BeforeReplySend = new EventEmitter<BeforeReplySendEventArgs>();
  @Output() public readonly AfterReplySend = new EventEmitter<AfterReplySendEventArgs>();
  @Output() public readonly BeforeDraftReply = new EventEmitter<BeforeDraftReplyEventArgs>();
  @Output() public readonly AfterDraftReply = new EventEmitter<AfterDraftReplyEventArgs>();
  @Output() public readonly BeforeCancelUndoOutbox = new EventEmitter<BeforeCancelUndoOutboxEventArgs>();
  @Output() public readonly AfterCancelUndoOutbox = new EventEmitter<AfterCancelUndoOutboxEventArgs>();
  @Output() public readonly BeforeAttachToRecord = new EventEmitter<BeforeAttachToRecordEventArgs>();
  @Output() public readonly AfterAttachToRecord = new EventEmitter<AfterAttachToRecordEventArgs>();
  @Output() public readonly BeforeLinkFeedback = new EventEmitter<BeforeLinkFeedbackEventArgs>();
  @Output() public readonly AfterLinkFeedback = new EventEmitter<AfterLinkFeedbackEventArgs>();
  @Output() public readonly BeforeRuleSave = new EventEmitter<BeforeRuleSaveEventArgs>();
  @Output() public readonly AfterRuleSave = new EventEmitter<AfterRuleSaveEventArgs>();
  @Output() public readonly BeforeGovernanceSave = new EventEmitter<BeforeGovernanceSaveEventArgs>();
  @Output() public readonly AfterGovernanceSave = new EventEmitter<AfterGovernanceSaveEventArgs>();
  @Output() public readonly SemanticDocumentOpenRequested = new EventEmitter<InboxEntityLinkModel>();
  @Output() public readonly RecordOpenRequested = new EventEmitter<RecordOpenRequestedEventArgs>();
  @Output() public readonly OpenConnectedAccountsRequested =
    new EventEmitter<OpenConnectedAccountsRequestedEventArgs>();
  @Output() public readonly ConnectAccountRequested = new EventEmitter<void>();
  @Output() public readonly ViewStateChanged = new EventEmitter<InboxViewStateChangedEventArgs>();

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.controller = new MJInboxWorkspaceController({
      Data: this.data,
      Callbacks: this.buildMergedCallbacks(),
      CurrentUserAddress: this.currentUserAddress,
      CurrentUserID: this.currentUserID,
      EnableGlobalShortcuts: this.enableGlobalShortcuts,
      LayoutPrefs: this.layoutPrefs,
      OutboxSettlementRetryDelayMs: this.outboxSettlementRetryDelayMs,
    });
    this.controller.Mount(host);
  }

  /** Invalidate cached right-rail record previews (e.g., on Refresh or SpaceGrantRevoked). */
  public InvalidatePreviewCache(recordKey?: string): void {
    this.controller?.InvalidatePreviewCache(recordKey);
  }

  /** Clear in-memory calendar window cache entries and invalidate in-flight calendar loads. */
  public InvalidateCalendarCache(): void {
    this.controller?.InvalidateCalendarCache();
  }

  /** Force a fresh foreground reload of the active calendar window and re-warm adjacent windows. */
  public async RefreshCalendar(): Promise<void> {
    await this.controller?.RefreshCalendar();
  }

  /** Open the Advanced custom `MJ: User Views` manager modal. */
  public OpenAdvancedViewsModal(): void {
    this.controller?.OpenAdvancedViewsModal();
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }

  public ApplyNavigationState(state: {
    View?: InboxViewKey;
    ChannelTypeID?: string | null;
    SelectedThreadID?: string | null;
  }): void {
    this.controller?.ApplyNavigationState(state);
  }

  public GetStreamState(): InboxStreamFilterState | null {
    return this.controller?.GetStreamState() ?? null;
  }

  public GetLayoutPrefs(): InboxWorkspaceLayoutPrefs | null {
    return this.controller?.GetLayoutPrefs() ?? null;
  }

  public GetMultiSelectedThreadIDs(): ReadonlyArray<string> {
    return this.controller?.GetMultiSelectedThreadIDs() ?? [];
  }

  public ClearMultiSelection(): void {
    this.controller?.ClearMultiSelection();
  }

  public OpenComposeModal(): void {
    this.controller?.OpenComposeModal();
  }

  public OpenDocumentInPreviewPane(item: InboxAttachmentPreviewItem): boolean {
    return this.controller?.OpenDocumentInPreviewPane(item) ?? false;
  }

  public OpenSearchModal(): void {
    this.controller?.OpenSearchModal();
  }

  public OpenGovernanceSettings(): void {
    this.controller?.OpenGovernanceSettings();
  }

  public IsDraggingSplitter(): boolean {
    return this.controller?.IsDraggingSplitter() ?? false;
  }

  private buildMergedCallbacks(): InboxWorkspaceControllerCallbacks {
    const cb = this.callbacks;
    return {
      ...cb,
      OnLayoutChange: prefs => {
        this.layoutPrefs = prefs;
        cb.OnLayoutChange?.(prefs);
        this.LayoutPrefsChange.emit(prefs);
      },
      OnBeforeThreadSelect: (e) => {
        cb.OnBeforeThreadSelect?.(e);
        this.BeforeThreadSelect.emit(e);
      },
      OnAfterThreadSelect: (e) => {
        cb.OnAfterThreadSelect?.(e);
        this.AfterThreadSelect.emit(e);
      },
      OnBeforeThreadAction: (e) => {
        cb.OnBeforeThreadAction?.(e);
        this.BeforeThreadAction.emit(e);
      },
      OnAfterThreadAction: (e) => {
        cb.OnAfterThreadAction?.(e);
        this.AfterThreadAction.emit(e);
      },
      OnBeforeBulkThreadAction: (e) => {
        cb.OnBeforeBulkThreadAction?.(e);
        this.BeforeBulkThreadAction.emit(e);
      },
      OnAfterBulkThreadAction: (e) => {
        cb.OnAfterBulkThreadAction?.(e);
        this.AfterBulkThreadAction.emit(e);
      },
      OnMultiSelectChanged: (e) => {
        cb.OnMultiSelectChanged?.(e);
        this.MultiSelectChanged.emit(e);
      },
      OnBeforeSendMessage: (e) => {
        cb.OnBeforeSendMessage?.(e);
        this.BeforeSendMessage.emit(e);
      },
      OnAfterSendMessage: (e) => {
        cb.OnAfterSendMessage?.(e);
        this.AfterSendMessage.emit(e);
      },
      OnBeforeReplySend: (e) => {
        cb.OnBeforeReplySend?.(e);
        this.BeforeReplySend.emit(e);
      },
      OnAfterReplySend: (e) => {
        cb.OnAfterReplySend?.(e);
        this.AfterReplySend.emit(e);
      },
      OnBeforeDraftReply: (e) => {
        cb.OnBeforeDraftReply?.(e);
        this.BeforeDraftReply.emit(e);
      },
      OnAfterDraftReply: (e) => {
        cb.OnAfterDraftReply?.(e);
        this.AfterDraftReply.emit(e);
      },
      OnBeforeCancelUndoOutbox: (e) => {
        cb.OnBeforeCancelUndoOutbox?.(e);
        this.BeforeCancelUndoOutbox.emit(e);
      },
      OnAfterCancelUndoOutbox: (e) => {
        cb.OnAfterCancelUndoOutbox?.(e);
        this.AfterCancelUndoOutbox.emit(e);
      },
      OnBeforeAttach: (e) => {
        cb.OnBeforeAttach?.(e);
        this.BeforeAttachToRecord.emit(e);
      },
      OnAfterAttach: (e) => {
        cb.OnAfterAttach?.(e);
        this.AfterAttachToRecord.emit(e);
      },
      OnBeforeLinkFeedback: (e) => {
        cb.OnBeforeLinkFeedback?.(e);
        this.BeforeLinkFeedback.emit(e);
      },
      OnAfterLinkFeedback: (e) => {
        cb.OnAfterLinkFeedback?.(e);
        this.AfterLinkFeedback.emit(e);
      },
      OnBeforeRuleSave: (e) => {
        cb.OnBeforeRuleSave?.(e);
        this.BeforeRuleSave.emit(e);
      },
      OnAfterRuleSave: (e) => {
        cb.OnAfterRuleSave?.(e);
        this.AfterRuleSave.emit(e);
      },
      OnBeforeGovernanceSave: (e) => {
        cb.OnBeforeGovernanceSave?.(e);
        this.BeforeGovernanceSave.emit(e);
      },
      OnAfterGovernanceSave: (e) => {
        cb.OnAfterGovernanceSave?.(e);
        this.AfterGovernanceSave.emit(e);
      },
      OnOpenSemanticDocumentPreview: (link, card) => {
        this.SemanticDocumentOpenRequested.emit(link);
        return cb.OnOpenSemanticDocumentPreview?.(link, card) ?? false;
      },
      OnRecordOpenRequested: (e) => {
        cb.OnRecordOpenRequested?.(e);
        this.RecordOpenRequested.emit(e);
      },
      OnOpenConnectedAccountsRequested: (e) => {
        cb.OnOpenConnectedAccountsRequested?.(e);
        this.OpenConnectedAccountsRequested.emit(e);
      },
      OnConnectAccountRequested:
        cb.OnConnectAccountRequested || this.ConnectAccountRequested.observed
          ? () => {
              cb.OnConnectAccountRequested?.();
              this.ConnectAccountRequested.emit();
            }
          : undefined,
      OnViewStateChanged: (e) => {
        cb.OnViewStateChanged?.(e);
        this.ViewStateChanged.emit(e);
      },
    };
  }
}
