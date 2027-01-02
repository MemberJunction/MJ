import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DoCheck,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  ViewChild,
  inject,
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
  type InboxAccountModel,
  type InboxEntityLinkModel,
  type InboxStreamFilterState,
  type InboxViewKey,
  type InboxWorkspaceData,
  type InboxWorkspaceLayoutPrefs,
} from '@memberjunction/inbox-core';
import {
  MJInboxWorkspaceController,
  type InboxAttachmentPreviewItem,
  type InboxProviderRendererRegistry,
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
    style: 'display:flex;flex-direction:column;width:100%;height:100%;min-height:0;',
  },
  template: `
    <div
      #l1Host
      [style.flex]="SchedulingActive ? '0 0 auto' : '1 1 auto'"
      [style.height]="SchedulingActive ? 'auto' : '100%'"
      style="width:100%;min-height:0;"
    ></div>
    @if (SchedulingActive) {
      <div
        class="mj-inbox-scheduling-slot"
        data-testid="inbox-scheduling-slot"
        style="flex:1 1 auto;width:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;"
      >
        <ng-content select="[mjInboxSchedulingContent]"></ng-content>
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxWorkspaceComponent implements AfterViewInit, OnChanges, DoCheck, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

  private controller: MJInboxWorkspaceController | null = null;
  private data: InboxWorkspaceData = createEmptyWorkspaceData();
  private callbacks: InboxWorkspaceControllerCallbacks = {};
  private currentUserAddress: string | null = null;
  private currentUserID: string | null = null;
  private enableGlobalShortcuts = true;
  private layoutPrefs: Partial<InboxWorkspaceLayoutPrefs> | null = null;
  private outboxSettlementRetryDelayMs?: number;
  private showSchedulingTab: boolean | undefined = undefined;
  private schedulingActive = false;
  private requestedSchedulingActive = false;
  private hasBoundSchedulingActive = false;
  private providerRendererRegistry: InboxProviderRendererRegistry | null = null;
  private dirtyCallbacks = false;
  private dirtyUser = false;
  private dirtyLayoutPrefs = false;
  private dirtyScheduling = false;
  private dirtyProviderRegistry = false;
  private dirtyData = false;

  @Input()
  public set Data(value: InboxWorkspaceData | null | undefined) {
    this.data = value ?? createEmptyWorkspaceData();
    this.dirtyData = true;
    this.cdr.markForCheck();
  }
  public get Data(): InboxWorkspaceData {
    return this.data;
  }

  @Input()
  public set Callbacks(value: InboxWorkspaceControllerCallbacks | null | undefined) {
    this.callbacks = value ?? {};
    this.dirtyCallbacks = true;
    this.cdr.markForCheck();
  }
  public get Callbacks(): InboxWorkspaceControllerCallbacks {
    return this.callbacks;
  }

  @Input()
  public set CurrentUserAddress(value: string | null | undefined) {
    this.currentUserAddress = value ?? null;
    this.dirtyUser = true;
    this.cdr.markForCheck();
  }
  public get CurrentUserAddress(): string | null {
    return this.currentUserAddress;
  }

  @Input()
  public set CurrentUserID(value: string | null | undefined) {
    this.currentUserID = value ?? null;
    this.dirtyUser = true;
    this.cdr.markForCheck();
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
      this.dirtyLayoutPrefs = true;
      this.cdr.markForCheck();
    }
  }
  public get LayoutPrefs(): Partial<InboxWorkspaceLayoutPrefs> | null {
    return this.layoutPrefs;
  }

  @Input()
  public set ProviderRendererRegistry(value: InboxProviderRendererRegistry | null | undefined) {
    this.providerRendererRegistry = value ?? null;
    this.dirtyProviderRegistry = true;
    this.cdr.markForCheck();
  }
  public get ProviderRendererRegistry(): InboxProviderRendererRegistry | null {
    return this.providerRendererRegistry;
  }

  @Input()
  public set OutboxSettlementRetryDelayMs(value: number | undefined) {
    this.outboxSettlementRetryDelayMs = value;
  }
  public get OutboxSettlementRetryDelayMs(): number | undefined {
    return this.outboxSettlementRetryDelayMs;
  }

  @Input()
  public set ShowSchedulingTab(value: boolean | undefined) {
    if (value === this.showSchedulingTab) return;
    this.showSchedulingTab = value;
    // Re-evaluate bound SchedulingActive intent whenever visibility changes so simultaneous
    // [SchedulingActive]="true" + [ShowSchedulingTab]="true" works in any input order (Astra R6-M1).
    this.schedulingActive =
      value === false
        ? false
        : this.hasBoundSchedulingActive
          ? this.requestedSchedulingActive
          : this.schedulingActive;
    this.dirtyScheduling = true;
    this.dirtyCallbacks = true;
    this.cdr.markForCheck();
  }
  public get ShowSchedulingTab(): boolean | undefined {
    return this.showSchedulingTab;
  }

  @Input()
  public set SchedulingActive(value: boolean) {
    this.hasBoundSchedulingActive = true;
    this.requestedSchedulingActive = Boolean(value);
    const next = this.showSchedulingTab === false ? false : this.requestedSchedulingActive;
    const changed = next !== this.schedulingActive;
    this.schedulingActive = next;
    this.dirtyScheduling = true;
    this.dirtyCallbacks = true;
    if (changed) {
      this.cdr.markForCheck();
    }
  }
  public get SchedulingActive(): boolean {
    return this.schedulingActive;
  }

  @Output() public readonly LayoutPrefsChange = new EventEmitter<InboxWorkspaceLayoutPrefs>();
  @Output() public readonly SchedulingActiveChange = new EventEmitter<{
    Active: boolean;
    TargetMode?: 'inbox' | 'calendar';
  }>();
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
  @Output() public readonly ReconnectAccountRequested = new EventEmitter<{
    Account: InboxAccountModel;
    MissingScopes: string[];
  }>();
  @Output() public readonly ViewStateChanged = new EventEmitter<InboxViewStateChangedEventArgs>();

  public ngAfterViewInit(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.dirtyCallbacks = false;
    this.dirtyUser = false;
    this.dirtyLayoutPrefs = false;
    this.dirtyScheduling = false;
    this.dirtyProviderRegistry = false;
    this.dirtyData = false;
    this.controller = new MJInboxWorkspaceController({
      Data: this.data,
      Callbacks: this.buildMergedCallbacks(),
      CurrentUserAddress: this.currentUserAddress,
      CurrentUserID: this.currentUserID,
      EnableGlobalShortcuts: this.enableGlobalShortcuts,
      LayoutPrefs: this.layoutPrefs,
      OutboxSettlementRetryDelayMs: this.outboxSettlementRetryDelayMs,
      ShowSchedulingTab: this.showSchedulingTab,
      SchedulingActive: this.schedulingActive,
      ControlledScheduling: this.hasBoundSchedulingActive,
      ProviderRendererRegistry: this.providerRendererRegistry,
    });
    this.controller.Mount(host);
  }

  public ngOnChanges(): void {
    this.syncDirtyInputsToController();
  }

  public ngDoCheck(): void {
    this.syncDirtyInputsToController();
  }

  /** Imperatively synchronize whether Scheduling mode is active under the single topbar. */
  public UpdateSchedulingActive(active: boolean): void {
    const next = this.showSchedulingTab === false ? false : Boolean(active);
    this.schedulingActive = next;
    this.dirtyScheduling = false;
    this.dirtyCallbacks = false;
    this.controller?.UpdateCallbacks(this.buildMergedCallbacks());
    this.controller?.UpdateSchedulingActive(next);
    this.cdr.markForCheck();
  }

  /** Return whether Scheduling mode is currently active in the workspace switcher. */
  public GetSchedulingActive(): boolean {
    return this.controller?.GetSchedulingActive() ?? this.schedulingActive;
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
  public async RefreshCalendar(options?: { BypassStaleWhileRevalidate?: boolean }): Promise<void> {
    await this.controller?.RefreshCalendar(options);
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
    AccountID?: string | null;
    SelectedThreadID?: string | null;
    PreserveUserView?: boolean;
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

  /** Synchronize a host-driven manual read-state toggle (e.g. Notification detail header/card) into sticky-unread state. */
  public NotifyManualReadStateChange(threadID: string, isRead: boolean): void {
    this.controller?.NotifyManualReadStateChange(threadID, isRead);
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
      OnReconnectAccountRequested:
        cb.OnReconnectAccountRequested || this.ReconnectAccountRequested.observed
          ? (account, missingScopes) => {
              cb.OnReconnectAccountRequested?.(account, missingScopes);
              this.ReconnectAccountRequested.emit({
                Account: account,
                MissingScopes: missingScopes ? [...missingScopes] : [],
              });
            }
          : undefined,
      OnViewStateChanged: (e) => {
        cb.OnViewStateChanged?.(e);
        this.ViewStateChanged.emit(e);
      },
      OnSchedulingActiveChange:
        this.showSchedulingTab === false
          ? undefined
          : this.showSchedulingTab ||
              this.schedulingActive ||
              this.hasBoundSchedulingActive ||
              cb.OnSchedulingActiveChange ||
              this.SchedulingActiveChange.observed
            ? (active, targetMode) => {
                if (!this.hasBoundSchedulingActive) {
                  this.schedulingActive = active;
                }
                cb.OnSchedulingActiveChange?.(active, targetMode);
                this.SchedulingActiveChange.emit({ Active: active, TargetMode: targetMode });
                this.cdr.markForCheck();
              }
            : undefined,
    };
  }

  /**
   * Synchronize batched Angular input updates in deterministic order:
   * callbacks -> user identity -> Scheduling mode -> layout prefs -> Data.
   * Ensures SchedulingActive suppression takes effect BEFORE Data updates so
   * simultaneous input changes never emit stale Inbox ViewStateChanged events (Astra R5-M2).
   */
  private syncDirtyInputsToController(): void {
    const ctrl = this.controller;
    if (!ctrl) return;
    if (this.dirtyCallbacks) {
      this.dirtyCallbacks = false;
      ctrl.UpdateCallbacks(this.buildMergedCallbacks());
    }
    if (this.dirtyUser) {
      this.dirtyUser = false;
      ctrl.UpdateCurrentUserID(this.currentUserID);
      ctrl.UpdateCurrentUserAddress(this.currentUserAddress);
    }
    if (this.dirtyScheduling) {
      this.dirtyScheduling = false;
      ctrl.UpdateControlledScheduling(this.hasBoundSchedulingActive);
      ctrl.UpdateShowSchedulingTab(this.showSchedulingTab);
      ctrl.UpdateSchedulingActive(this.schedulingActive);
    }
    if (this.dirtyLayoutPrefs) {
      this.dirtyLayoutPrefs = false;
      if (this.layoutPrefs) {
        ctrl.UpdateLayoutPrefs(this.layoutPrefs);
      }
    }
    if (this.dirtyProviderRegistry) {
      this.dirtyProviderRegistry = false;
      ctrl.UpdateProviderRendererRegistry(this.providerRendererRegistry);
    }
    if (this.dirtyData) {
      this.dirtyData = false;
      ctrl.UpdateData(this.data);
    }
  }
}
