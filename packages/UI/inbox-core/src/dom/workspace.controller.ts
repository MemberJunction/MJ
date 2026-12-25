/**
 * L1 Vanilla DOM Controller #8: `MJInboxWorkspaceController`.
 * Single-source-of-truth full 3-pane Inbox workspace mounted identically by
 * `@memberjunction/inbox-react` (L1R) and `@memberjunction/ng-inbox` (L1A).
 *
 * Enforces:
 * - UI Name = `Inbox` (never "Unified Inbox" in user-facing nav/header chrome)
 * - 0px AI chrome at rest (`TopBannerSlot`, `InlineThreadSlot`, `RightRailSlot` stay empty when 0 contributions)
 * - Serene 0-accounts onboarding CTA navigating directly to `My Connected Accounts`
 * - Composes all 7 child L1 DOM controllers + keyboard shortcuts + 10s Server Undo Outbox toasts
 */

import { ResolveInboxKeyboardCommand } from '../engines/keyboard-shortcuts.engine.js';
import {
  ComputeViewCounts,
  CreateInitialStreamState,
  INBOX_VIEW_LABELS,
  INBOX_VIEW_ORDER,
  ResolveAdjacentThreadID,
  SelectVisibleThreads,
  type InboxStreamFilterState,
} from '../engines/stream-state.engine.js';
import {
  AfterAttachToRecordEventArgs,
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
  BeforeCancelUndoOutboxEventArgs,
  BeforeDraftReplyEventArgs,
  BeforeGovernanceSaveEventArgs,
  BeforeLinkFeedbackEventArgs,
  BeforeReplySendEventArgs,
  BeforeRuleSaveEventArgs,
  BeforeSendMessageEventArgs,
  BeforeThreadActionEventArgs,
  BeforeThreadSelectEventArgs,
  InboxViewStateChangedEventArgs,
  OpenConnectedAccountsRequestedEventArgs,
  RecordOpenRequestedEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxAttachSubmission,
  InboxChannelTypeModel,
  InboxComposeSubmission,
  InboxDensity,
  InboxDraftRequestModel,
  InboxDraftResultModel,
  InboxEntityLinkModel,
  InboxGovernancePolicyModel,
  InboxHovercardModel,
  InboxLinkFeedbackKind,
  InboxOutboxTicketModel,
  InboxReplySubmission,
  InboxRuleModel,
  InboxSearchResultItem,
  InboxSendResultModel,
  InboxSlotContributionModel,
  InboxThreadActionKind,
  InboxThreadModel,
  InboxToastModel,
  InboxViewKey,
  InboxWorkspaceData,
} from '../types/inbox-models.js';
import { MJInboxAttachModalController } from './attach-modal.controller.js';
import { MJInboxChannelRegistryController } from './channel-registry.controller.js';
import { MJInboxComposeModalController } from './compose-modal.controller.js';
import { MJInboxComposerController } from './composer.controller.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  InboxDomListenerBag,
  InboxIdsEqual,
  IsEditableDomTarget,
} from './dom-helpers.js';
import { MJInboxRulesController } from './rules.controller.js';
import { MJInboxThreadDetailController } from './thread-detail.controller.js';
import { MJInboxThreadListController } from './thread-list.controller.js';

/** Default toast dismissal lifetime in milliseconds when not tracking an Undo Outbox ticket. */
const DEFAULT_TOAST_TTL_MS = 4500; // gives users calm time to read feedback before auto-clearing

/** Host callbacks accepted by {@link MJInboxWorkspaceController}. */
export interface InboxWorkspaceControllerCallbacks {
  OnBeforeThreadSelect?: (args: BeforeThreadSelectEventArgs) => void;
  OnAfterThreadSelect?: (args: AfterThreadSelectEventArgs) => void;
  OnBeforeThreadAction?: (args: BeforeThreadActionEventArgs) => void;
  OnAfterThreadAction?: (args: AfterThreadActionEventArgs) => void;
  OnThreadAction?: (threadID: string, action: InboxThreadActionKind) => Promise<boolean> | boolean;
  OnBeforeSendMessage?: (args: BeforeSendMessageEventArgs) => void;
  OnAfterSendMessage?: (args: AfterSendMessageEventArgs) => void;
  OnSendMessage?: (payload: InboxComposeSubmission) => Promise<InboxSendResultModel>;
  OnBeforeReplySend?: (args: BeforeReplySendEventArgs) => void;
  OnAfterReplySend?: (args: AfterReplySendEventArgs) => void;
  OnSendReply?: (payload: InboxReplySubmission) => Promise<InboxSendResultModel>;
  OnBeforeDraftReply?: (args: BeforeDraftReplyEventArgs) => void;
  OnAfterDraftReply?: (args: AfterDraftReplyEventArgs) => void;
  OnDraftReply?: (request: InboxDraftRequestModel) => Promise<InboxDraftResultModel>;
  OnBeforeCancelUndoOutbox?: (args: BeforeCancelUndoOutboxEventArgs) => void;
  OnAfterCancelUndoOutbox?: (args: AfterCancelUndoOutboxEventArgs) => void;
  OnCancelUndoOutbox?: (messageID: string) => Promise<boolean> | boolean;
  OnBeforeAttach?: (args: BeforeAttachToRecordEventArgs) => void;
  OnAfterAttach?: (args: AfterAttachToRecordEventArgs) => void;
  OnAttachToRecord?: (submission: InboxAttachSubmission) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnResolveHovercard?: (link: InboxEntityLinkModel) => Promise<InboxHovercardModel>;
  OnBeforeLinkFeedback?: (args: BeforeLinkFeedbackEventArgs) => void;
  OnAfterLinkFeedback?: (args: AfterLinkFeedbackEventArgs) => void;
  OnSubmitLinkFeedback?: (linkID: string, feedback: InboxLinkFeedbackKind) => Promise<boolean> | boolean;
  OnBeforeRuleSave?: (args: BeforeRuleSaveEventArgs) => void;
  OnAfterRuleSave?: (args: AfterRuleSaveEventArgs) => void;
  OnSaveRule?: (rule: InboxRuleModel) => Promise<boolean> | boolean;
  OnBeforeGovernanceSave?: (args: BeforeGovernanceSaveEventArgs) => void;
  OnAfterGovernanceSave?: (args: AfterGovernanceSaveEventArgs) => void;
  OnSaveGovernance?: (patch: Partial<InboxGovernancePolicyModel>) => Promise<boolean> | boolean;
  OnSyncAccount?: (accountID: string) => Promise<void> | void;
  OnRemoteSearch?: (query: string) => Promise<InboxSearchResultItem[]>;
  OnRegisterDownstreamPlugin?: (plugin: InboxChannelTypeModel) => void;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
  OnOpenConnectedAccountsRequested?: (args: OpenConnectedAccountsRequestedEventArgs) => void;
  OnViewStateChanged?: (args: InboxViewStateChangedEventArgs) => void;
}

/** Configuration passed into {@link MJInboxWorkspaceController}. */
export interface InboxWorkspaceControllerOptions {
  Data: InboxWorkspaceData;
  Callbacks?: InboxWorkspaceControllerCallbacks;
  CurrentUserAddress?: string | null;
  EnableGlobalShortcuts?: boolean;
}

/** Complete L1 Vanilla DOM Inbox Workspace controller. */
export class MJInboxWorkspaceController {
  private container: HTMLElement | null = null;
  private data: InboxWorkspaceData;
  private callbacks: InboxWorkspaceControllerCallbacks;
  private currentUserAddress: string | null;
  private enableGlobalShortcuts: boolean;
  private streamState: InboxStreamFilterState;
  private toasts: InboxToastModel[] = [];
  private activeOutboxTicket: InboxOutboxTicketModel | null = null;

  private readonly listeners = new InboxDomListenerBag();
  private readonly globalListeners = new InboxDomListenerBag();
  private toastTimers: ReturnType<typeof setTimeout>[] = [];

  // Child L1 controllers
  private threadListCtrl: MJInboxThreadListController | null = null;
  private threadDetailCtrl: MJInboxThreadDetailController | null = null;
  private composerCtrl: MJInboxComposerController | null = null;
  private composeModalCtrl: MJInboxComposeModalController | null = null;
  private channelRegistryCtrl: MJInboxChannelRegistryController | null = null;
  private attachModalCtrl: MJInboxAttachModalController | null = null;
  private rulesCtrl: MJInboxRulesController | null = null;

  // Persistent DOM region references
  private topBannerSlotEl: HTMLElement | null = null;
  private inlineThreadSlotEl: HTMLElement | null = null;
  private rightRailSlotEl: HTMLElement | null = null;
  private toastRegionEl: HTMLElement | null = null;

  constructor(options: InboxWorkspaceControllerOptions) {
    this.data = this.cloneData(options.Data);
    this.callbacks = options.Callbacks ?? {};
    this.currentUserAddress = options.CurrentUserAddress ?? null;
    this.enableGlobalShortcuts = options.EnableGlobalShortcuts ?? true;
    this.streamState = CreateInitialStreamState({
      ActiveView: options.Data.InitialView ?? 'inbox',
      ChannelTypeID: options.Data.InitialChannelID ?? null,
      SelectedThreadID: options.Data.InitialThreadID ?? null,
      BusyChatCollapseThreshold:
        options.Data.Governance.EffectivePolicy.BusyChatCollapseThreshold,
    });
    this.ensureValidSelection();
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.bindGlobalShortcuts();
    this.Render();
  }

  public UpdateData(nextData: InboxWorkspaceData): void {
    this.data = this.cloneData(nextData);
    this.streamState = {
      ...this.streamState,
      BusyChatCollapseThreshold:
        nextData.Governance.EffectivePolicy.BusyChatCollapseThreshold,
    };
    this.ensureValidSelection();
    this.Render();
  }

  public UpdateCallbacks(nextCallbacks: InboxWorkspaceControllerCallbacks): void {
    this.callbacks = nextCallbacks;
    this.Render();
  }

  /** Programmatically synchronize view / channel / thread selection (used by L4A query-param round-trip). */
  public ApplyNavigationState(state: {
    View?: InboxViewKey;
    ChannelTypeID?: string | null;
    SelectedThreadID?: string | null;
  }): void {
    this.streamState = {
      ...this.streamState,
      ActiveView: state.View ?? this.streamState.ActiveView,
      ChannelTypeID: state.ChannelTypeID !== undefined ? state.ChannelTypeID : this.streamState.ChannelTypeID,
      SelectedThreadID:
        state.SelectedThreadID !== undefined ? state.SelectedThreadID : this.streamState.SelectedThreadID,
    };
    this.ensureValidSelection();
    this.Render();
  }

  public GetStreamState(): InboxStreamFilterState {
    return { ...this.streamState };
  }

  public OpenComposeModal(): void {
    this.composeModalCtrl?.Open();
  }

  public OpenSearchModal(): void {
    this.rulesCtrl?.Open('search');
  }

  public OpenGovernanceSettings(): void {
    this.rulesCtrl?.Open('governance');
  }

  public OpenRulesModal(): void {
    this.rulesCtrl?.Open('rules');
  }

  public OpenChannelRegistry(): void {
    this.channelRegistryCtrl?.Open('active');
  }

  public Render(): void {
    if (!this.container) return;
    this.teardownChildren();
    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const root = CreateEl(doc, 'div', 'mj-inbox-root');
    root.dataset['mjUiLayer'] = 'L1';
    root.dataset['mjUiName'] = 'MJInboxWorkspaceController';
    root.dataset['testid'] = 'inbox-workspace-root';

    root.appendChild(this.buildTopbar(doc));

    // Agent UI Slot #1: TopBannerSlot (STRICTLY 0px / empty when 0 contributions!)
    this.topBannerSlotEl = CreateEl(doc, 'section', 'mj-inbox-slot-top');
    this.topBannerSlotEl.setAttribute('aria-label', 'Top Banner Agent Slot');
    this.topBannerSlotEl.dataset['testid'] = 'inbox-slot-top-banner';
    this.populateAgentSlot(doc, this.topBannerSlotEl, 'TopBannerSlot');
    root.appendChild(this.topBannerSlotEl);

    // 0-Accounts serene onboarding empty state
    if (this.data.Accounts.length === 0 && !this.data.IsLoading) {
      root.appendChild(this.buildZeroAccountsOnboarding(doc));
    } else {
      root.appendChild(this.buildThreePaneWorkspace(doc));
    }

    // Mount modal controllers
    this.mountModals(doc, root);

    // Toast & 10s Undo Outbox region
    this.toastRegionEl = CreateEl(doc, 'div', 'mj-inbox-toast-region');
    this.toastRegionEl.setAttribute('aria-live', 'polite');
    this.toastRegionEl.dataset['testid'] = 'inbox-toast-region';
    this.renderToasts();
    root.appendChild(this.toastRegionEl);

    this.container.appendChild(root);
  }

  public Destroy(): void {
    this.teardownChildren();
    this.listeners.Clear();
    this.globalListeners.Clear();
    for (const t of this.toastTimers) {
      clearTimeout(t);
    }
    this.toastTimers = [];
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private cloneData(d: InboxWorkspaceData): InboxWorkspaceData {
    return {
      ...d,
      Threads: [...d.Threads],
      ChannelTypes: [...d.ChannelTypes],
      Accounts: [...d.Accounts],
      Rules: [...d.Rules],
      PromotionSinks: [...d.PromotionSinks],
      PromotionTargets: [...d.PromotionTargets],
      RecipientCandidates: [...d.RecipientCandidates],
      TriagePromptOptions: [...d.TriagePromptOptions],
      DraftPromptOptions: [...d.DraftPromptOptions],
      SlotContributions: [...d.SlotContributions],
    };
  }

  private teardownChildren(): void {
    this.threadListCtrl?.Destroy();
    this.threadDetailCtrl?.Destroy();
    this.composerCtrl?.Destroy();
    this.composeModalCtrl?.Destroy();
    this.channelRegistryCtrl?.Destroy();
    this.attachModalCtrl?.Destroy();
    this.rulesCtrl?.Destroy();
    this.threadListCtrl = null;
    this.threadDetailCtrl = null;
    this.composerCtrl = null;
    this.composeModalCtrl = null;
    this.channelRegistryCtrl = null;
    this.attachModalCtrl = null;
    this.rulesCtrl = null;
  }

  private ensureValidSelection(): void {
    const visible = SelectVisibleThreads(this.data.Threads, this.streamState);
    if (visible.length === 0) {
      this.streamState = { ...this.streamState, SelectedThreadID: null };
      return;
    }
    const stillVisible =
      this.streamState.SelectedThreadID !== null &&
      visible.some((t) => t.ID.toLowerCase() === this.streamState.SelectedThreadID?.toLowerCase());
    if (!stillVisible) {
      this.streamState = { ...this.streamState, SelectedThreadID: visible[0]?.ID ?? null };
    }
  }

  private emitViewStateChanged(): void {
    this.callbacks.OnViewStateChanged?.(
      new InboxViewStateChangedEventArgs(
        this.streamState.ActiveView,
        this.streamState.ChannelTypeID,
        this.streamState.SelectedThreadID,
      ),
    );
  }

  private buildTopbar(doc: Document): HTMLElement {
    const topbar = CreateEl(doc, 'header', 'mj-inbox-topbar');

    // UI Name = "Inbox" (NEVER "Unified Inbox" in user-facing chrome!)
    const left = CreateEl(doc, 'div', 'mj-inbox-topbar-left');
    const brand = CreateEl(doc, 'div', 'mj-inbox-brand');
    const mark = CreateEl(doc, 'span', 'mj-inbox-brand-mark');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-inbox');
    icon.setAttribute('aria-hidden', 'true');
    mark.appendChild(icon);
    brand.append(mark, CreateEl(doc, 'span', undefined, 'Inbox'));
    left.appendChild(brand);

    const searchBtn = CreateBtn(doc, 'mj-inbox-search-trigger', '', 'inbox-open-search-btn');
    searchBtn.setAttribute('aria-label', 'Search messages and records');
    const searchLeft = CreateEl(doc, 'span', 'mj-inbox-search-trigger-left', 'Search messages, people, records...');
    const kbd = CreateEl(doc, 'span', 'mj-inbox-kbd', '⌘K');
    searchBtn.append(searchLeft, kbd);
    this.listeners.Add(searchBtn, 'click', () => this.OpenSearchModal());

    const right = CreateEl(doc, 'div', 'mj-inbox-topbar-right');

    const composeBtn = CreateBtn(doc, 'mj-inbox-btn-primary', '+ Compose', 'inbox-compose-btn');
    composeBtn.disabled = this.data.Accounts.length === 0;
    this.listeners.Add(composeBtn, 'click', () => this.OpenComposeModal());

    const govBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Settings', 'inbox-open-governance-btn');
    this.listeners.Add(govBtn, 'click', () => this.OpenGovernanceSettings());

    const shortcutsBtn = CreateBtn(doc, 'mj-inbox-icon-btn', '?', 'inbox-open-shortcuts-btn');
    shortcutsBtn.setAttribute('aria-label', 'Keyboard shortcuts');
    this.listeners.Add(shortcutsBtn, 'click', () => this.rulesCtrl?.Open('shortcuts'));

    right.append(composeBtn, govBtn, shortcutsBtn);
    topbar.append(left, searchBtn, right);
    return topbar;
  }

  private buildZeroAccountsOnboarding(doc: Document): HTMLElement {
    const empty = CreateEl(doc, 'section', 'mj-inbox-onboarding');
    empty.dataset['testid'] = 'inbox-onboarding-empty';
    const iconWrap = CreateEl(doc, 'div', 'mj-inbox-onboarding-icon');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-inbox');
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    const title = CreateEl(doc, 'h2', 'mj-inbox-onboarding-title', 'Welcome to Inbox');
    const desc = CreateEl(
      doc,
      'p',
      'mj-inbox-onboarding-desc',
      'Connect your email, messaging, or shared team accounts in My Connected Accounts to start reading and replying from one calm workspace.',
    );
    const cta = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      'Connect an Account in My Connected Accounts',
      'inbox-onboarding-connect-cta',
    );
    this.listeners.Add(cta, 'click', () => {
      this.callbacks.OnOpenConnectedAccountsRequested?.(
        new OpenConnectedAccountsRequestedEventArgs('EmptyOnboarding'),
      );
    });

    empty.append(iconWrap, title, desc, cta);
    return empty;
  }

  private buildThreePaneWorkspace(doc: Document): HTMLElement {
    const workspace = CreateEl(doc, 'div', 'mj-inbox-workspace');

    // Pane 1: Left Navigation Rail
    workspace.appendChild(this.buildLeftRail(doc));

    // Pane 2: Stream List Host
    const visibleThreads = SelectVisibleThreads(this.data.Threads, this.streamState);
    const activeChannel = this.streamState.ChannelTypeID
      ? this.data.ChannelTypes.find(
          (c) => c.ID.toLowerCase() === this.streamState.ChannelTypeID?.toLowerCase(),
        )
      : null;

    const listHost = CreateEl(doc, 'div');
    listHost.style.display = 'flex';
    listHost.style.minHeight = '0';
    this.threadListCtrl = new MJInboxThreadListController({
      Threads: visibleThreads,
      ActiveView: this.streamState.ActiveView,
      SelectedThreadID: this.streamState.SelectedThreadID,
      UnreadOnly: this.streamState.UnreadOnly,
      Density: this.streamState.Density,
      ActiveChannelLabel: activeChannel?.DisplayName ?? null,
      BusyChatCollapseThreshold: this.streamState.BusyChatCollapseThreshold,
      OnBeforeThreadSelect: (args) => this.callbacks.OnBeforeThreadSelect?.(args),
      OnAfterThreadSelect: (args) => {
        this.streamState = { ...this.streamState, SelectedThreadID: args.ThreadID };
        this.callbacks.OnAfterThreadSelect?.(args);
        this.emitViewStateChanged();
        this.Render();
      },
      OnToggleUnreadOnly: (next) => {
        this.streamState = { ...this.streamState, UnreadOnly: next };
        this.ensureValidSelection();
        this.Render();
      },
      OnToggleDensity: (next: InboxDensity) => {
        this.streamState = { ...this.streamState, Density: next };
        this.Render();
      },
      OnClearChannelFilter: () => {
        this.streamState = { ...this.streamState, ChannelTypeID: null };
        this.ensureValidSelection();
        this.emitViewStateChanged();
        this.Render();
      },
    });
    this.threadListCtrl.Mount(listHost);
    workspace.appendChild(listHost);

    // Pane 3: Reader Pane + InlineThreadSlot + Composer
    const selectedThread =
      visibleThreads.find(
        (t) => t.ID.toLowerCase() === this.streamState.SelectedThreadID?.toLowerCase(),
      ) ?? null;

    const readerPane = CreateEl(doc, 'main', 'mj-inbox-reader-pane');
    readerPane.setAttribute('aria-label', 'Thread detail');

    const readerScroll = CreateEl(doc, 'div', 'mj-inbox-reader-scroll');
    const detailHost = CreateEl(doc, 'div');
    this.threadDetailCtrl = new MJInboxThreadDetailController({
      Thread: selectedThread,
      BusyChatCollapseThreshold: this.streamState.BusyChatCollapseThreshold,
      OnBeforeThreadAction: (args) => this.callbacks.OnBeforeThreadAction?.(args),
      OnAfterThreadAction: (args) => {
        this.callbacks.OnAfterThreadAction?.(args);
        this.applyLocalThreadAction(args.ThreadID, args.Action);
      },
      OnThreadAction: this.callbacks.OnThreadAction,
      OnOpenAttachModal: (thread) => this.attachModalCtrl?.Open(thread),
      OnResolveHovercard: this.callbacks.OnResolveHovercard,
      OnBeforeLinkFeedback: this.callbacks.OnBeforeLinkFeedback,
      OnAfterLinkFeedback: (args) => {
        this.callbacks.OnAfterLinkFeedback?.(args);
        this.pushToast(`Link ${args.Feedback.toLowerCase()}ed.`, 'info');
      },
      OnSubmitLinkFeedback: this.callbacks.OnSubmitLinkFeedback,
      OnRecordOpenRequested: this.callbacks.OnRecordOpenRequested,
    });
    this.threadDetailCtrl.Mount(detailHost);
    readerScroll.appendChild(detailHost);

    // Agent UI Slot #2: InlineThreadSlot (STRICTLY 0px / empty when 0 contributions!)
    this.inlineThreadSlotEl = CreateEl(doc, 'div', 'mj-inbox-slot-inline');
    this.inlineThreadSlotEl.setAttribute('aria-label', 'Inline Thread Agent Slot');
    this.inlineThreadSlotEl.dataset['testid'] = 'inbox-slot-inline-thread';
    if (selectedThread) {
      this.populateAgentSlot(doc, this.inlineThreadSlotEl, 'InlineThreadSlot');
    }
    readerScroll.appendChild(this.inlineThreadSlotEl);

    // Inline Reply / Reply All / Forward Composer
    const composerHost = CreateEl(doc, 'div');
    this.composerCtrl = new MJInboxComposerController({
      Thread: selectedThread,
      Governance: this.data.Governance,
      CurrentUserAddress: this.currentUserAddress,
      OnBeforeReplySend: this.callbacks.OnBeforeReplySend,
      OnAfterReplySend: (args) => {
        this.callbacks.OnAfterReplySend?.(args);
        if (args.Result.Success) {
          this.enqueueOutboxToast(
            args.Result,
            args.Payload.Subject,
            args.Payload.Recipients.map((r) => r.Address).join(', '),
          );
        }
      },
      OnSendReply: this.callbacks.OnSendReply,
      OnBeforeDraftReply: this.callbacks.OnBeforeDraftReply,
      OnAfterDraftReply: this.callbacks.OnAfterDraftReply,
      OnDraftReply: this.callbacks.OnDraftReply,
    });
    this.composerCtrl.Mount(composerHost);
    readerScroll.appendChild(composerHost);

    readerPane.appendChild(readerScroll);
    workspace.appendChild(readerPane);

    // Agent UI Slot #3: RightRailSlot (STRICTLY 0px / empty when 0 contributions!)
    this.rightRailSlotEl = CreateEl(doc, 'aside', 'mj-inbox-slot-right');
    this.rightRailSlotEl.setAttribute('aria-label', 'Right Rail Agent Slot');
    this.rightRailSlotEl.dataset['testid'] = 'inbox-slot-right-rail';
    this.populateAgentSlot(doc, this.rightRailSlotEl, 'RightRailSlot');
    workspace.appendChild(this.rightRailSlotEl);

    return workspace;
  }

  private buildLeftRail(doc: Document): HTMLElement {
    const rail = CreateEl(doc, 'aside', 'mj-inbox-rail');
    rail.setAttribute('aria-label', 'Inbox navigation');

    const scroll = CreateEl(doc, 'div', 'mj-inbox-rail-scroll');
    const counts = ComputeViewCounts(this.data.Threads);
    const countMap: Record<InboxViewKey, number> = {
      inbox: counts.Inbox,
      needsReply: counts.NeedsReply,
      starred: counts.Starred,
      snoozed: counts.Snoozed,
      archive: counts.Archive,
      sent: counts.Sent,
    };

    // Views section
    const viewsWrap = CreateEl(doc, 'div');
    viewsWrap.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-label', 'Views'));
    const viewsList = CreateEl(doc, 'ul', 'mj-inbox-rail-list');
    for (const viewKey of INBOX_VIEW_ORDER) {
      const li = CreateEl(doc, 'li');
      const btn = CreateBtn(doc, 'mj-inbox-rail-item', '', `inbox-view-${viewKey}`);
      if (this.streamState.ActiveView === viewKey && !this.streamState.ChannelTypeID) {
        btn.setAttribute('aria-current', 'page');
      }
      btn.append(
        CreateEl(doc, 'span', 'mj-inbox-rail-item-name', INBOX_VIEW_LABELS[viewKey]),
        CreateEl(doc, 'span', 'mj-inbox-rail-count', String(countMap[viewKey])),
      );
      this.listeners.Add(btn, 'click', () => {
        this.streamState = { ...this.streamState, ActiveView: viewKey, ChannelTypeID: null };
        this.ensureValidSelection();
        this.emitViewStateChanged();
        this.Render();
      });
      li.appendChild(btn);
      viewsList.appendChild(li);
    }
    viewsWrap.appendChild(viewsList);
    scroll.appendChild(viewsWrap);

    // First-Party Channels
    const firstParty = this.data.ChannelTypes.filter((c) => c.Category === 'FirstParty' && c.IsActive);
    if (firstParty.length > 0) {
      scroll.appendChild(this.buildChannelSection(doc, 'Channels', firstParty));
    }

    // Downstream OpenApp Plugins
    const openApps = this.data.ChannelTypes.filter((c) => c.Category !== 'FirstParty' && c.IsActive);
    if (openApps.length > 0) {
      scroll.appendChild(this.buildChannelSection(doc, 'OpenApp Plugins', openApps));
    }

    rail.appendChild(scroll);

    // Rail Footer
    const footer = CreateEl(doc, 'div', 'mj-inbox-rail-footer');

    const accountsBtn = CreateBtn(doc, 'mj-inbox-rail-footer-btn', '', 'inbox-open-accounts-btn');
    accountsBtn.append(
      CreateEl(doc, 'span', undefined, 'Accounts & Plugins'),
      CreateEl(doc, 'span', 'mj-inbox-pill', `${this.data.Accounts.length} active`),
    );
    this.listeners.Add(accountsBtn, 'click', () => this.OpenChannelRegistry());

    const rulesBtn = CreateBtn(doc, 'mj-inbox-rail-footer-btn', '', 'inbox-open-rules-btn');
    rulesBtn.append(
      CreateEl(doc, 'span', undefined, 'Rules & Governance'),
      CreateEl(doc, 'span', 'mj-inbox-pill', `${this.data.Rules.length} rules`),
    );
    this.listeners.Add(rulesBtn, 'click', () => this.OpenRulesModal());

    footer.append(accountsBtn, rulesBtn);
    rail.appendChild(footer);
    return rail;
  }

  private buildChannelSection(
    doc: Document,
    title: string,
    channels: ReadonlyArray<InboxChannelTypeModel>,
  ): HTMLElement {
    const section = CreateEl(doc, 'div');
    section.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-label', title));
    const list = CreateEl(doc, 'ul', 'mj-inbox-rail-list');
    for (const ch of channels) {
      const li = CreateEl(doc, 'li');
      const btn = CreateBtn(doc, 'mj-inbox-rail-item', '', `inbox-channel-${ch.ID}`);
      const isSelected = InboxIdsEqual(this.streamState.ChannelTypeID, ch.ID);
      btn.setAttribute('aria-pressed', String(isSelected));

      const left = CreateEl(doc, 'span', 'mj-inbox-rail-item-left');
      const badge = CreateEl(doc, 'span', 'mj-inbox-channel-badge');
      const icon = CreateEl(doc, 'i', ch.Icon || 'fa-solid fa-envelope');
      icon.setAttribute('aria-hidden', 'true');
      badge.appendChild(icon);
      const text = CreateEl(doc, 'span', 'mj-inbox-rail-item-text');
      text.append(
        CreateEl(doc, 'span', 'mj-inbox-rail-item-name', ch.DisplayName),
        CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', ch.DriverClass),
      );
      left.append(badge, text);

      const acct = this.data.Accounts.find((a) => InboxIdsEqual(a.ChannelTypeID, ch.ID));
      const pip = CreateEl(doc, 'span', 'mj-inbox-health-pip');
      pip.dataset['health'] = acct?.HealthStatus ?? 'Healthy';
      btn.append(left, pip);

      this.listeners.Add(btn, 'click', () => {
        this.streamState = {
          ...this.streamState,
          ChannelTypeID: isSelected ? null : ch.ID,
        };
        this.ensureValidSelection();
        this.emitViewStateChanged();
        this.Render();
      });
      li.appendChild(btn);
      list.appendChild(li);
    }
    section.appendChild(list);
    return section;
  }

  private populateAgentSlot(
    doc: Document,
    slotEl: HTMLElement,
    slotName: InboxSlotContributionModel['Slot'],
  ): void {
    ClearEl(slotEl);
    const matching = this.data.SlotContributions.filter((c) => c.Slot === slotName);
    if (matching.length === 0) {
      // Strictly empty -> CSS `:empty { display: none }` guarantees 0px AI chrome at rest!
      return;
    }

    for (const contrib of matching) {
      const card = CreateEl(doc, 'div', 'mj-inbox-slot-card');
      card.dataset['testid'] = `inbox-slot-card-${contrib.ExtensionDriverClass}`;

      const head = CreateEl(doc, 'div', 'mj-inbox-slot-head');
      const title = CreateEl(doc, 'span', 'mj-inbox-slot-title', contrib.Title);
      title.appendChild(CreateEl(doc, 'span', 'mj-inbox-slot-badge', contrib.Slot));
      head.appendChild(title);
      card.appendChild(head);

      if (contrib.Summary) {
        card.appendChild(CreateEl(doc, 'div', 'mj-inbox-slot-summary', contrib.Summary));
      }

      if (contrib.Metrics && contrib.Metrics.length > 0) {
        const grid = CreateEl(doc, 'div', 'mj-inbox-form-grid');
        for (const m of contrib.Metrics) {
          const box = CreateEl(doc, 'div', 'mj-inbox-card-row');
          box.append(
            CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', m.Label),
            CreateEl(doc, 'strong', undefined, m.Value),
          );
          grid.appendChild(box);
        }
        card.appendChild(grid);
      }

      if (contrib.ActionLabel && contrib.ActionDraftText) {
        const draftText = contrib.ActionDraftText;
        const btn = CreateBtn(doc, 'mj-inbox-btn-secondary', contrib.ActionLabel, 'inbox-slot-insert-draft');
        this.listeners.Add(btn, 'click', () => {
          this.composerCtrl?.InsertDraftText(draftText);
          this.pushToast('Agent draft inserted into composer for human review.', 'info');
        });
        card.appendChild(btn);
      }

      slotEl.appendChild(card);
    }
  }

  private mountModals(doc: Document, root: HTMLElement): void {
    const composeHost = CreateEl(doc, 'div');
    this.composeModalCtrl = new MJInboxComposeModalController({
      IsOpen: false,
      Accounts: this.data.Accounts,
      RecipientCandidates: this.data.RecipientCandidates,
      Governance: this.data.Governance,
      OnBeforeSendMessage: this.callbacks.OnBeforeSendMessage,
      OnAfterSendMessage: (args) => {
        this.callbacks.OnAfterSendMessage?.(args);
        if (args.Result.Success) {
          this.enqueueOutboxToast(
            args.Result,
            args.Payload.Subject,
            args.Payload.To.map((r) => r.Address).join(', '),
          );
        }
      },
      OnSendMessage: this.callbacks.OnSendMessage,
    });
    this.composeModalCtrl.Mount(composeHost);
    root.appendChild(composeHost);

    const channelsHost = CreateEl(doc, 'div');
    this.channelRegistryCtrl = new MJInboxChannelRegistryController({
      IsOpen: false,
      ChannelTypes: this.data.ChannelTypes,
      Accounts: this.data.Accounts,
      OnSyncAccount: this.callbacks.OnSyncAccount,
      OnOpenConnectedAccounts: this.callbacks.OnOpenConnectedAccountsRequested,
      OnRegisterDownstreamPlugin: (plugin) => {
        this.data.ChannelTypes = [...this.data.ChannelTypes, plugin];
        this.callbacks.OnRegisterDownstreamPlugin?.(plugin);
        this.pushToast(`Registered channel plugin "${plugin.DisplayName}" (${plugin.DriverClass}).`, 'success');
        this.Render();
      },
    });
    this.channelRegistryCtrl.Mount(channelsHost);
    root.appendChild(channelsHost);

    const attachHost = CreateEl(doc, 'div');
    this.attachModalCtrl = new MJInboxAttachModalController({
      IsOpen: false,
      Thread: null,
      Sinks: this.data.PromotionSinks,
      Targets: this.data.PromotionTargets,
      OnBeforeAttach: this.callbacks.OnBeforeAttach,
      OnAfterAttach: (args) => {
        this.callbacks.OnAfterAttach?.(args);
        if (args.Success) {
          this.pushToast(
            `${args.Submission.Mode} saved to ${args.Submission.TargetEntityName}.`,
            'success',
          );
        }
      },
      OnAttachToRecord: this.callbacks.OnAttachToRecord,
    });
    this.attachModalCtrl.Mount(attachHost);
    root.appendChild(attachHost);

    const rulesHost = CreateEl(doc, 'div');
    this.rulesCtrl = new MJInboxRulesController({
      IsOpen: false,
      Mode: 'rules',
      Rules: this.data.Rules,
      Governance: this.data.Governance,
      TriagePromptOptions: this.data.TriagePromptOptions,
      DraftPromptOptions: this.data.DraftPromptOptions,
      Threads: this.data.Threads,
      ChannelTypes: this.data.ChannelTypes,
      OnBeforeRuleSave: this.callbacks.OnBeforeRuleSave,
      OnAfterRuleSave: (args) => {
        this.callbacks.OnAfterRuleSave?.(args);
        if (args.Success) {
          const idx = this.data.Rules.findIndex((r) => InboxIdsEqual(r.ID, args.Rule.ID));
          if (idx >= 0) this.data.Rules[idx] = args.Rule;
          else this.data.Rules = [...this.data.Rules, args.Rule];
          this.pushToast(`Saved Inbox rule "${args.Rule.Name}".`, 'success');
        }
      },
      OnSaveRule: this.callbacks.OnSaveRule,
      OnBeforeGovernanceSave: this.callbacks.OnBeforeGovernanceSave,
      OnAfterGovernanceSave: (args) => {
        this.callbacks.OnAfterGovernanceSave?.(args);
        if (args.Success) {
          this.data.Governance = {
            ...this.data.Governance,
            EffectivePolicy: { ...this.data.Governance.EffectivePolicy, ...args.Patch },
          };
          this.pushToast('Governance settings updated.', 'success');
          this.Render();
        }
      },
      OnSaveGovernance: this.callbacks.OnSaveGovernance,
      OnRemoteSearch: this.callbacks.OnRemoteSearch,
      OnSelectSearchThread: (threadID) => {
        this.streamState = { ...this.streamState, SelectedThreadID: threadID };
        this.emitViewStateChanged();
        this.Render();
      },
      OnRecordOpenRequested: this.callbacks.OnRecordOpenRequested,
    });
    this.rulesCtrl.Mount(rulesHost);
    root.appendChild(rulesHost);
  }

  private applyLocalThreadAction(threadID: string, action: InboxThreadActionKind): void {
    this.data.Threads = this.data.Threads.map((t) => {
      if (t.ID.toLowerCase() !== threadID.toLowerCase()) return t;
      switch (action) {
        case 'MarkRead':
          return { ...t, IsRead: true };
        case 'MarkUnread':
          return { ...t, IsRead: false };
        case 'Archive':
          return { ...t, Status: 'Archived' };
        case 'Reopen':
          return { ...t, Status: 'Open', SnoozedUntil: null };
        case 'Snooze':
          return { ...t, Status: 'Snoozed' };
        case 'Star':
          return { ...t, IsStarred: true };
        case 'Unstar':
          return { ...t, IsStarred: false };
        default:
          return t;
      }
    });
    this.ensureValidSelection();
    this.Render();
  }

  private enqueueOutboxToast(
    result: InboxSendResultModel,
    subject: string,
    recipientSummary: string,
  ): void {
    const windowSecs = this.data.Governance.EffectivePolicy.UndoWindowSeconds;
    const nowMs = Date.now();
    const sendsAtMs = result.OutboxSendsAt ? Date.parse(result.OutboxSendsAt) : nowMs + windowSecs * 1000;
    const ticket: InboxOutboxTicketModel = {
      MessageID: result.MessageID ?? `outbox-${nowMs}`,
      ThreadID: result.ThreadID ?? null,
      Subject: subject,
      RecipientSummary: recipientSummary,
      QueuedAtMs: nowMs,
      SendsAtMs: Number.isNaN(sendsAtMs) ? nowMs + windowSecs * 1000 : sendsAtMs,
      UndoWindowSeconds: windowSecs,
    };
    this.activeOutboxTicket = ticket;
    this.pushToast(`Queued "${subject}" (${windowSecs}s Server Undo)`, 'info', ticket);
  }

  private pushToast(
    message: string,
    tone: InboxToastModel['Tone'],
    outboxTicket: InboxOutboxTicketModel | null = null,
  ): void {
    const toast: InboxToastModel = {
      ID: `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      Message: message,
      Tone: tone,
      OutboxTicket: outboxTicket,
      CreatedAtMs: Date.now(),
    };
    this.toasts = [...this.toasts, toast];
    this.renderToasts();

    const ttlMs = outboxTicket
      ? Math.max(1500, outboxTicket.UndoWindowSeconds * 1000)
      : DEFAULT_TOAST_TTL_MS;
    const timer = setTimeout(() => {
      this.toasts = this.toasts.filter((t) => !InboxIdsEqual(t.ID, toast.ID));
      if (outboxTicket && this.activeOutboxTicket?.MessageID === outboxTicket.MessageID) {
        this.activeOutboxTicket = null;
      }
      this.renderToasts();
    }, ttlMs);
    this.toastTimers.push(timer);
  }

  private renderToasts(): void {
    const region = this.toastRegionEl;
    if (!region) return;
    ClearEl(region);
    const doc = region.ownerDocument;
    for (const toast of this.toasts) {
      const card = CreateEl(doc, 'div', 'mj-inbox-toast');
      card.dataset['testid'] = toast.OutboxTicket ? 'inbox-outbox-toast' : 'inbox-toast';
      const row = CreateEl(doc, 'div', 'mj-inbox-toast-row');
      row.appendChild(CreateEl(doc, 'span', undefined, toast.Message));

      const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
      if (toast.OutboxTicket) {
        const msgID = toast.OutboxTicket.MessageID;
        const undoBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Undo', 'inbox-outbox-undo-btn');
        undoBtn.addEventListener('click', () => {
          void this.handleCancelOutbox(msgID, toast.ID);
        });
        actions.appendChild(undoBtn);
      }
      row.appendChild(actions);
      card.appendChild(row);

      if (toast.OutboxTicket) {
        const bar = CreateEl(doc, 'div', 'mj-inbox-outbox-bar');
        const fill = CreateEl(doc, 'div', 'mj-inbox-outbox-fill');
        fill.style.width = '100%';
        bar.appendChild(fill);
        card.appendChild(bar);
      }
      region.appendChild(card);
    }
  }

  private async handleCancelOutbox(messageID: string, toastID: string): Promise<void> {
    const before = new BeforeCancelUndoOutboxEventArgs(messageID);
    this.callbacks.OnBeforeCancelUndoOutbox?.(before);
    if (before.Cancel) return;

    const ok = this.callbacks.OnCancelUndoOutbox
      ? await this.callbacks.OnCancelUndoOutbox(messageID)
      : true;
    this.callbacks.OnAfterCancelUndoOutbox?.(new AfterCancelUndoOutboxEventArgs(messageID, ok));

    this.toasts = this.toasts.filter((t) => !InboxIdsEqual(t.ID, toastID));
    if (this.activeOutboxTicket?.MessageID === messageID) {
      this.activeOutboxTicket = null;
    }
    this.renderToasts();
    if (ok) {
      this.pushToast('Send cancelled before dispatch.', 'success');
    }
  }

  private bindGlobalShortcuts(): void {
    this.globalListeners.Clear();
    if (!this.enableGlobalShortcuts || !this.container) return;
    const doc = this.container.ownerDocument;
    this.globalListeners.Add(doc, 'keydown', (evt) => {
      const keyEvt = evt as KeyboardEvent;
      const command = ResolveInboxKeyboardCommand({
        Key: keyEvt.key,
        MetaKey: keyEvt.metaKey,
        CtrlKey: keyEvt.ctrlKey,
        AltKey: keyEvt.altKey,
        ShiftKey: keyEvt.shiftKey,
        IsEditableTarget: IsEditableDomTarget(keyEvt.target),
      });
      if (!command) return;

      if (command === 'OpenSearch') {
        keyEvt.preventDefault();
        this.OpenSearchModal();
        return;
      }
      this.executeKeyboardCommand(command);
    });
  }

  private executeKeyboardCommand(
    command: NonNullable<ReturnType<typeof ResolveInboxKeyboardCommand>>,
  ): void {
    const visible = SelectVisibleThreads(this.data.Threads, this.streamState);
    const current =
      visible.find(
        (t) => t.ID.toLowerCase() === this.streamState.SelectedThreadID?.toLowerCase(),
      ) ?? null;

    switch (command) {
      case 'Compose':
        if (this.data.Accounts.length > 0) this.OpenComposeModal();
        break;
      case 'NextThread':
      case 'PrevThread': {
        const nextId = ResolveAdjacentThreadID(
          visible,
          this.streamState.SelectedThreadID,
          command === 'NextThread' ? 'next' : 'prev',
        );
        if (nextId && nextId !== this.streamState.SelectedThreadID) {
          this.streamState = { ...this.streamState, SelectedThreadID: nextId };
          this.emitViewStateChanged();
          this.Render();
        }
        break;
      }
      case 'Archive':
        if (current) this.applyLocalThreadAction(current.ID, 'Archive');
        break;
      case 'ToggleUnread':
        if (current) this.applyLocalThreadAction(current.ID, current.IsRead ? 'MarkUnread' : 'MarkRead');
        break;
      case 'Reply':
        this.composerCtrl?.SetMode('reply');
        this.composerCtrl?.FocusEditor();
        break;
      case 'ReplyAll':
        this.composerCtrl?.SetMode('replyAll');
        this.composerCtrl?.FocusEditor();
        break;
      case 'Forward':
        this.composerCtrl?.SetMode('forward');
        this.composerCtrl?.FocusEditor();
        break;
      case 'AttachToRecord':
        if (current) this.attachModalCtrl?.Open(current);
        break;
      case 'Snooze':
        if (current) this.applyLocalThreadAction(current.ID, 'Snooze');
        break;
      case 'UndoOutbox':
        if (this.activeOutboxTicket) {
          const toast = this.toasts.find(
            (t) => t.OutboxTicket?.MessageID === this.activeOutboxTicket?.MessageID,
          );
          if (toast) {
            void this.handleCancelOutbox(this.activeOutboxTicket.MessageID, toast.ID);
          }
        }
        break;
      case 'OpenShortcuts':
        this.rulesCtrl?.Open('shortcuts');
        break;
      case 'CloseModal':
        this.composeModalCtrl?.Close();
        this.channelRegistryCtrl?.Close();
        this.attachModalCtrl?.Close();
        this.rulesCtrl?.Close();
        this.threadDetailCtrl?.CloseHovercard();
        break;
      default:
        break;
    }
  }
}
