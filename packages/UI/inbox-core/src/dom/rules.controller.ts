/**
 * L1 Vanilla DOM Controller #7: `MJInboxRulesController`.
 * Hosts 4 utility modals from one cohesive controller:
 *  - Deterministic T0 Inbox Rules (`rules`) with full server-supported condition & action selectors
 *  - 3-Tier Monotonic Governance Settings (`governance`) displaying server-resolved effective policy & lock badges
 *  - Unified `⌘K` Search (`search`)
 *  - `?` Keyboard Shortcuts (`shortcuts`)
 */

import {
  NormalizeTrustedImageSenders,
  ValidateAndNormalizeTrustedImageSender,
} from '../engines/email-html.engine.js';
import {
  ClampUserGovernancePatch,
  IsGovernanceFieldLocked,
} from '../engines/governance-settings.engine.js';
import { INBOX_KEYBOARD_SHORTCUTS } from '../engines/keyboard-shortcuts.engine.js';
import {
  INBOX_RULE_ACTION_OPTIONS,
  INBOX_RULE_CONDITION_OPTIONS,
  SortInboxRules,
} from '../engines/rules.engine.js';
import { SearchInboxWorkspace } from '../engines/search.engine.js';
import {
  AfterGovernanceSaveEventArgs,
  AfterRuleSaveEventArgs,
  BeforeGovernanceSaveEventArgs,
  BeforeRuleSaveEventArgs,
  RecordOpenRequestedEventArgs,
} from '../events/inbox-events.js';
import {
  DEFAULT_INBOX_AUTO_MARK_READ_DELAY_SECONDS,
  INBOX_AUTO_MARK_READ_DELAY_PRESETS,
  NormalizeInboxLayoutPrefs,
  type InboxAccountModel,
  type InboxApplyTriagePlanRequest,
  type InboxApplyTriagePlanResult,
  type InboxCategoryOptionModel,
  type InboxChannelTypeModel,
  type InboxEffectiveGovernanceState,
  type InboxGovernancePolicyModel,
  type InboxGovernanceSaveResult,
  type InboxPromptOptionModel,
  type InboxRollbackTriagePlanResult,
  type InboxRuleActionType,
  type InboxRuleConditionField,
  type InboxRuleModel,
  type InboxRuleSaveResult,
  type InboxSearchResultItem,
  type InboxSimulateTriagePlanRequest,
  type InboxSimulateTriagePlanResult,
  type InboxSimulatedThreadStateModel,
  type InboxThreadModel,
  type InboxUpdateAccountSyncPolicyRequest,
  type InboxUpdateAccountSyncPolicyResult,
  type InboxWorkspaceLayoutPrefs,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  FormatAccountProviderAddressLabel,
  GetChannelDeclaredActions,
  InboxDomListenerBag,
  InboxIdsEqual,
} from './dom-helpers.js';

/** Active panel displayed inside {@link MJInboxRulesController}. */
export type InboxUtilityModalMode = 'display' | 'ai' | 'rules' | 'governance' | 'search' | 'shortcuts';

/** Maximum character length for personal-account AI Triage Steering. */
const MAX_TRIAGE_STEERING_CHARS = 1500;

/** Governance fields editable in the Governance Policy modal. */
type EditableGovernanceField =
  | 'AllowExternalAutoSend'
  | 'RequireApprovalForExternal'
  | 'AllowAgentDrafting'
  | 'EnableAITriage'
  | 'MaxAutoSendsPerHour'
  | 'UndoWindowSeconds'
  | 'DefaultTriagePromptID'
  | 'DefaultDraftPromptID';

/** Configuration passed into {@link MJInboxRulesController}. */
export interface InboxRulesControllerOptions {
  IsOpen: boolean;
  Mode: InboxUtilityModalMode;
  Rules: InboxRuleModel[];
  Governance: InboxEffectiveGovernanceState;
  TriagePromptOptions: InboxPromptOptionModel[];
  DraftPromptOptions: InboxPromptOptionModel[];
  Threads: InboxThreadModel[];
  ChannelTypes: InboxChannelTypeModel[];
  Accounts?: InboxAccountModel[];
  LayoutPrefs?: InboxWorkspaceLayoutPrefs;
  Categories?: InboxCategoryOptionModel[];
  TriageSteering?: string | null;
  LastPlanRevisionID?: string | null;
  OnLayoutChange?: (patch: Partial<InboxWorkspaceLayoutPrefs>) => void;
  OnUndoDelayChange?: (seconds: number) => void;
  OnResetLayout?: () => void;
  OnSaveTriageSteering?: (steering: string) => Promise<boolean> | boolean;
  OnSimulateTriagePlan?: (
    request: InboxSimulateTriagePlanRequest,
  ) => Promise<InboxSimulateTriagePlanResult>;
  OnApplyTriagePlan?: (
    request: InboxApplyTriagePlanRequest,
  ) => Promise<InboxApplyTriagePlanResult>;
  OnRollbackTriagePlan?: (revisionID?: string | null) => Promise<InboxRollbackTriagePlanResult>;
  OnUpdateAccountSyncPolicy?: (
    request: InboxUpdateAccountSyncPolicyRequest,
  ) => Promise<InboxUpdateAccountSyncPolicyResult>;
  OnClose?: () => void;
  OnBeforeRuleSave?: (args: BeforeRuleSaveEventArgs) => void;
  OnAfterRuleSave?: (args: AfterRuleSaveEventArgs) => void;
  OnSaveRule?: (
    rule: InboxRuleModel,
  ) => Promise<InboxRuleSaveResult | boolean> | InboxRuleSaveResult | boolean;
  OnBeforeGovernanceSave?: (args: BeforeGovernanceSaveEventArgs) => void;
  OnAfterGovernanceSave?: (args: AfterGovernanceSaveEventArgs) => void;
  OnSaveGovernance?: (
    patch: Partial<InboxGovernancePolicyModel>,
  ) => Promise<InboxGovernanceSaveResult | boolean> | InboxGovernanceSaveResult | boolean;
  /** Invoked when governance save returns the server-resolved effective policy + locks. */
  OnGovernanceResolved?: (governance: InboxEffectiveGovernanceState) => void;
  OnRemoteSearch?: (query: string) => Promise<InboxSearchResultItem[]>;
  OnSelectSearchThread?: (threadID: string) => void;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
}

/** Standalone L1 Vanilla DOM Rules, Governance Settings, Unified Search & Shortcuts controller. */
export class MJInboxRulesController {
  private container: HTMLElement | null = null;
  private options: InboxRulesControllerOptions;
  private readonly listeners = new InboxDomListenerBag();

  // Rule creator form state
  private newRuleName = '';
  private newRuleField: InboxRuleConditionField = 'SenderDomain';
  private newRuleValue = '';
  private newRuleAction: InboxRuleActionType = 'AddTags';
  private newRuleActionValue = '';
  private ruleError: string | null = null;
  private trustedSenderError: string | null = null;

  // Governance draft edits (baseline + dirty field tracking prevent untouched inherited fields from being written as user overrides)
  private govBaseline: InboxGovernancePolicyModel;
  private govDraft: InboxGovernancePolicyModel;
  private readonly govDirtyFields = new Set<EditableGovernanceField>();
  private govError: string | null = null;

  // Personal AI Triage Steering state (persisted via UserInfoEngine Inbox/TriageSteering)
  private steeringDraft = '';
  private steeringStatus: string | null = null;
  private isSavingSteering = false;
  private isSavingGlobalSourceSync = false;

  // Read-only Dry-Run Triage Plan Preview & Rollback state
  private dryRunIncludeAI = false;
  private isSimulatingPlan = false;
  private simulationResult: InboxSimulateTriagePlanResult | null = null;
  private simulationError: string | null = null;
  private isRollingBackPlan = false;
  private rollbackStatus: string | null = null;

  // Unified search state
  private searchQuery = '';
  private searchResults: InboxSearchResultItem[] = [];
  private searchSeq = 0;

  constructor(options: InboxRulesControllerOptions) {
    this.options = {
      ...options,
      Rules: [...options.Rules],
      TriagePromptOptions: [...options.TriagePromptOptions],
      DraftPromptOptions: [...options.DraftPromptOptions],
      Threads: [...options.Threads],
      ChannelTypes: [...options.ChannelTypes],
    };
    this.govBaseline = { ...options.Governance.EffectivePolicy };
    this.govDraft = { ...options.Governance.EffectivePolicy };
    this.steeringDraft = (options.TriageSteering ?? '').trim();
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxRulesControllerOptions>): void {
    const wasOpen = this.options.IsOpen;
    const prevMode = this.options.Mode;
    this.options = {
      ...this.options,
      ...next,
      IsOpen: next.IsOpen !== undefined ? next.IsOpen : this.options.IsOpen,
      Mode: next.Mode !== undefined ? next.Mode : this.options.Mode,
      Rules: next.Rules ? [...next.Rules] : this.options.Rules,
      TriagePromptOptions: next.TriagePromptOptions
        ? [...next.TriagePromptOptions]
        : this.options.TriagePromptOptions,
      DraftPromptOptions: next.DraftPromptOptions
        ? [...next.DraftPromptOptions]
        : this.options.DraftPromptOptions,
      Threads: next.Threads ? [...next.Threads] : this.options.Threads,
      ChannelTypes: next.ChannelTypes ? [...next.ChannelTypes] : this.options.ChannelTypes,
      Accounts: next.Accounts ? [...next.Accounts] : this.options.Accounts,
    };
    const enteringGovernance =
      this.options.IsOpen &&
      this.options.Mode === 'governance' &&
      (!wasOpen || prevMode !== 'governance');
    if (next.TriageSteering !== undefined && (!wasOpen || this.options.Mode !== 'ai')) {
      this.steeringDraft = (next.TriageSteering ?? '').trim();
    }
    if (enteringGovernance || (next.Governance && (!wasOpen || this.options.Mode !== 'governance'))) {
      this.resetGovernanceDraft(this.options.Governance.EffectivePolicy);
    }
    // Re-render live when Display & Layout prefs or Account source-sync flags change while the matching tab is open; otherwise avoid clobbering form inputs.
    if (wasOpen && this.options.IsOpen && next.IsOpen === undefined && next.Mode === undefined) {
      if (this.options.Mode === 'display' && next.LayoutPrefs) {
        this.Render();
      } else if (
        this.options.Mode === 'ai' &&
        (next.Accounts || next.LayoutPrefs || next.LastPlanRevisionID !== undefined)
      ) {
        this.Render();
      } else if (this.options.Mode === 'rules' && (next.Rules || next.LastPlanRevisionID !== undefined)) {
        this.Render();
      }
      return;
    }
    this.Render();
  }

  public Open(mode: InboxUtilityModalMode): void {
    this.options.Mode = mode;
    this.options.IsOpen = true;
    this.ruleError = null;
    this.govError = null;
    this.steeringStatus = null;
    this.steeringDraft = (this.options.TriageSteering ?? '').trim();
    this.resetGovernanceDraft(this.options.Governance.EffectivePolicy);
    if (mode === 'search') {
      this.searchQuery = '';
      this.searchResults = SearchInboxWorkspace('', this.options.Threads, this.options.ChannelTypes);
    }
    this.Render();
  }

  public Close(): void {
    this.options.IsOpen = false;
    this.Render();
    this.options.OnClose?.();
  }

  public GetIsOpen(): boolean {
    return this.options.IsOpen;
  }

  public Render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    const backdrop = CreateEl(doc, 'div', 'mj-inbox-modal-backdrop');
    backdrop.dataset['open'] = String(this.options.IsOpen);
    backdrop.dataset['testid'] = `inbox-utility-modal-${this.options.Mode}`;

    if (!this.options.IsOpen) {
      this.container.appendChild(backdrop);
      return;
    }

    const isSettingsDrawer = this.isSettingsDrawerMode(this.options.Mode);
    if (isSettingsDrawer) {
      backdrop.classList.add('mj-inbox-drawer-backdrop');
      backdrop.dataset['drawer'] = 'true';
    }
    this.listeners.Add(backdrop, 'click', (evt) => {
      if (evt.target === backdrop) this.Close();
    });

    const modal = CreateEl(
      doc,
      'div',
      isSettingsDrawer ? 'mj-inbox-modal mj-inbox-settings-drawer' : 'mj-inbox-modal',
    );
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', this.getModalTitle());
    if (isSettingsDrawer) {
      modal.dataset['testid'] = 'inbox-settings-drawer';
    }

    modal.append(this.buildHeader(doc), this.buildBody(doc), this.buildFooter(doc));
    backdrop.appendChild(modal);
    this.container.appendChild(backdrop);
  }

  public Destroy(): void {
    this.listeners.Clear();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private isSettingsDrawerMode(mode: InboxUtilityModalMode): boolean {
    return mode === 'display' || mode === 'ai' || mode === 'rules' || mode === 'governance';
  }

  private getModalTitle(): string {
    switch (this.options.Mode) {
      case 'display':
      case 'ai':
      case 'rules':
      case 'governance':
        return 'Inbox Settings';
      case 'search':
        return 'Unified Search';
      case 'shortcuts':
        return 'Keyboard Shortcuts';
      default:
        return 'Inbox';
    }
  }

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-modal-header mj-inbox-settings-header');
    const topRow = CreateEl(doc, 'div', 'mj-inbox-settings-header-top');
    topRow.appendChild(CreateEl(doc, 'h2', 'mj-inbox-modal-title', this.getModalTitle()));

    const closeBtn = CreateBtn(doc, 'mj-inbox-icon-btn', '×', 'inbox-utility-close');
    closeBtn.setAttribute('aria-label', 'Close dialog');
    this.listeners.Add(closeBtn, 'click', () => this.Close());
    topRow.appendChild(closeBtn);
    header.appendChild(topRow);

    if (this.isSettingsDrawerMode(this.options.Mode)) {
      const modeTabs = CreateEl(doc, 'div', 'mj-inbox-mode-tabs mj-inbox-settings-tabs');
      modeTabs.setAttribute('role', 'tablist');
      const tabs: ReadonlyArray<{ Mode: InboxUtilityModalMode; Label: string; TestId: string }> = [
        { Mode: 'display', Label: 'Display & Layout', TestId: 'inbox-tab-display' },
        { Mode: 'ai', Label: 'AI & Categories', TestId: 'inbox-tab-ai' },
        { Mode: 'rules', Label: 'Rules', TestId: 'inbox-tab-rules' },
        { Mode: 'governance', Label: 'Governance', TestId: 'inbox-tab-governance' },
      ];
      for (const tab of tabs) {
        const btn = CreateBtn(doc, 'mj-inbox-mode-tab', tab.Label, tab.TestId);
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', String(this.options.Mode === tab.Mode));
        this.listeners.Add(btn, 'click', () => this.Open(tab.Mode));
        modeTabs.appendChild(btn);
      }
      header.appendChild(modeTabs);
    }

    return header;
  }

  private buildBody(doc: Document): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-modal-body');
    switch (this.options.Mode) {
      case 'display':
        this.renderDisplayBody(doc, body);
        break;
      case 'ai':
        this.renderAiCategoriesBody(doc, body);
        break;
      case 'rules':
        this.renderRulesBody(doc, body);
        break;
      case 'governance':
        this.renderGovernanceBody(doc, body);
        break;
      case 'search':
        this.renderSearchBody(doc, body);
        break;
      case 'shortcuts':
        this.renderShortcutsBody(doc, body);
        break;
    }
    return body;
  }

  private renderDisplayBody(doc: Document, body: HTMLElement): void {
    const prefs = this.options.LayoutPrefs ?? NormalizeInboxLayoutPrefs(null);
    body.appendChild(
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Customize how your inbox looks and reads. Changes save automatically to your MemberJunction profile.',
      ),
    );

    const list = CreateEl(doc, 'div', 'mj-inbox-card-list');

    list.appendChild(
      this.buildSegmentedPrefRow(doc, 'Thread Reading Style', 'Choose between clean card view or connected conversation timeline.', [
        { Label: 'Classic', Active: prefs.ThreadViewMode === 'classic', TestId: 'inbox-view-mode-classic', OnClick: () => this.options.OnLayoutChange?.({ ThreadViewMode: 'classic' }) },
        { Label: 'Timeline', Active: prefs.ThreadViewMode === 'timeline', TestId: 'inbox-view-mode-timeline', OnClick: () => this.options.OnLayoutChange?.({ ThreadViewMode: 'timeline' }) },
      ]),
    );

    list.appendChild(
      this.buildSegmentedPrefRow(doc, 'Thread List Density', 'Comfortable shows previews; Compact fits more conversations on screen.', [
        { Label: 'Comfortable', Active: prefs.Density === 'comfortable', TestId: 'inbox-pref-density-comfortable', OnClick: () => this.options.OnLayoutChange?.({ Density: 'comfortable' }) },
        { Label: 'Compact', Active: prefs.Density === 'compact', TestId: 'inbox-pref-density-compact', OnClick: () => this.options.OnLayoutChange?.({ Density: 'compact' }) },
      ]),
    );

    list.appendChild(
      this.buildSegmentedPrefRow(doc, 'Left Navigation Rail', 'Switch between full sidebar, slim icon rail, or hidden.', [
        { Label: 'Full', Active: prefs.NavMode === 'full', TestId: 'inbox-pref-nav-full', OnClick: () => this.options.OnLayoutChange?.({ NavMode: 'full', NavCollapsed: false }) },
        { Label: 'Slim Icon Rail', Active: prefs.NavMode === 'slim', TestId: 'inbox-pref-nav-slim', OnClick: () => this.options.OnLayoutChange?.({ NavMode: 'slim', NavCollapsed: false }) },
        { Label: 'Hidden', Active: prefs.NavMode === 'hidden', TestId: 'inbox-pref-nav-hidden', OnClick: () => this.options.OnLayoutChange?.({ NavMode: 'hidden', NavCollapsed: true }) },
      ]),
    );

    list.appendChild(
      this.buildSegmentedPrefRow(doc, 'Connected Records Inspector', 'Show linked CRM & MJ records alongside the active conversation.', [
        { Label: 'Open', Active: !prefs.InspectorCollapsed, TestId: 'inbox-pref-inspector-open', OnClick: () => this.options.OnLayoutChange?.({ InspectorCollapsed: false }) },
        { Label: 'Collapsed', Active: Boolean(prefs.InspectorCollapsed), TestId: 'inbox-pref-inspector-collapsed', OnClick: () => this.options.OnLayoutChange?.({ InspectorCollapsed: true }) },
      ]),
    );

    const canvasMode = prefs.HtmlEmailCanvasMode ?? 'match-theme';
    list.appendChild(
      this.buildSegmentedPrefRow(doc, 'HTML Email Background', 'Match Explorer dark/light theme or always render HTML emails on white paper.', [
        { Label: 'Match Explorer Theme', Active: canvasMode === 'match-theme', TestId: 'inbox-pref-canvas-match', OnClick: () => this.options.OnLayoutChange?.({ HtmlEmailCanvasMode: 'match-theme' }) },
        { Label: 'Always Light Paper', Active: canvasMode === 'light-paper', TestId: 'inbox-pref-canvas-light', OnClick: () => this.options.OnLayoutChange?.({ HtmlEmailCanvasMode: 'light-paper' }) },
      ]),
    );

    const defaultReplyMode = prefs.DefaultEmailReplyMode ?? 'reply';
    list.appendChild(
      this.buildSegmentedPrefRow(
        doc,
        'Default Email Reply Mode',
        'Pre-select Reply or Reply All when responding to multi-recipient email threads.',
        [
          {
            Label: 'Reply',
            Active: defaultReplyMode === 'reply',
            TestId: 'inbox-pref-default-reply-reply',
            OnClick: () => this.options.OnLayoutChange?.({ DefaultEmailReplyMode: 'reply' }),
          },
          {
            Label: 'Reply All',
            Active: defaultReplyMode === 'reply-all',
            TestId: 'inbox-pref-default-reply-all',
            OnClick: () => this.options.OnLayoutChange?.({ DefaultEmailReplyMode: 'reply-all' }),
          },
        ],
      ),
    );

    const alwaysShowEmailComposer = Boolean(prefs.AlwaysShowEmailComposer);
    list.appendChild(
      this.buildSegmentedPrefRow(
        doc,
        'Email Reply Composer',
        'Show a compact bottom action bar until you click Reply, or keep the full email composer open.',
        [
          {
            Label: 'Compact Action Bar',
            Active: !alwaysShowEmailComposer,
            TestId: 'inbox-pref-email-composer-collapsed',
            OnClick: () => this.options.OnLayoutChange?.({ AlwaysShowEmailComposer: false }),
          },
          {
            Label: 'Always Expanded',
            Active: alwaysShowEmailComposer,
            TestId: 'inbox-pref-email-composer-always',
            OnClick: () => this.options.OnLayoutChange?.({ AlwaysShowEmailComposer: true }),
          },
        ],
      ),
    );

    const readingPaneWidth = prefs.ReadingPaneWidth ?? 'full';
    list.appendChild(
      this.buildSegmentedPrefRow(
        doc,
        'Reading Pane Width',
        'Use full available width with balanced padding (default), or center conversations in a focused 860px column.',
        [
          {
            Label: 'Full Width',
            Active: readingPaneWidth === 'full',
            TestId: 'inbox-pref-reading-width-full',
            OnClick: () => this.options.OnLayoutChange?.({ ReadingPaneWidth: 'full' }),
          },
          {
            Label: 'Focused (860px)',
            Active: readingPaneWidth === 'focused',
            TestId: 'inbox-pref-reading-width-focused',
            OnClick: () => this.options.OnLayoutChange?.({ ReadingPaneWidth: 'focused' }),
          },
        ],
      ),
    );

    const bumpOnOwnReply = prefs.BumpOnOwnReply ?? 'chat-only';
    list.appendChild(
      this.buildSegmentedPrefRow(
        doc,
        'Bump Thread on My Reply',
        'Move conversations to the top when you reply — chats only (default), all channels, or never.',
        [
          {
            Label: 'Chats Only',
            Active: bumpOnOwnReply === 'chat-only',
            TestId: 'inbox-pref-bump-reply-chat-only',
            OnClick: () => this.options.OnLayoutChange?.({ BumpOnOwnReply: 'chat-only' }),
          },
          {
            Label: 'Always',
            Active: bumpOnOwnReply === 'always',
            TestId: 'inbox-pref-bump-reply-always',
            OnClick: () => this.options.OnLayoutChange?.({ BumpOnOwnReply: 'always' }),
          },
          {
            Label: 'Never',
            Active: bumpOnOwnReply === 'never',
            TestId: 'inbox-pref-bump-reply-never',
            OnClick: () => this.options.OnLayoutChange?.({ BumpOnOwnReply: 'never' }),
          },
        ],
      ),
    );

    const extLocked = IsGovernanceFieldLocked(this.options.Governance, 'RequireExternalSendConfirm');
    const reqExt = extLocked
      ? true
      : Boolean(prefs.RequireExternalConfirmation) ||
        Boolean(this.options.Governance.EffectivePolicy.RequireExternalSendConfirm);
    list.appendChild(this.buildExternalConfirmationPrefRow(doc, reqExt, extLocked));

    const currentUndoDelay = Math.max(
      0,
      this.options.Governance.EffectivePolicy.UndoWindowSeconds ?? 0,
      prefs.UndoSendDelaySeconds ?? 0,
    );
    list.appendChild(this.buildUndoDelayPrefRow(doc, currentUndoDelay));

    const autoSyncEnabled = (prefs.AutoSyncIntervalSeconds ?? 90) > 0;
    list.appendChild(
      this.buildSegmentedPrefRow(
        doc,
        'Background Auto-Sync',
        'Silently check connected accounts every 90 seconds while Inbox is open.',
        [
          {
            Label: 'Every 90s',
            Active: autoSyncEnabled,
            TestId: 'inbox-pref-autosync-on',
            OnClick: () => this.options.OnLayoutChange?.({ AutoSyncIntervalSeconds: 90 }),
          },
          {
            Label: 'Off',
            Active: !autoSyncEnabled,
            TestId: 'inbox-pref-autosync-off',
            OnClick: () => this.options.OnLayoutChange?.({ AutoSyncIntervalSeconds: 0 }),
          },
        ],
      ),
    );

    const autoMarkReadMode = prefs.AutoMarkReadMode ?? 'on-open';
    list.appendChild(
      this.buildSegmentedPrefRow(
        doc,
        'Mark messages as read',
        'Choose when opening or navigating past unread conversations marks them read.',
        [
          {
            Label: 'Automatically when opened',
            Active: autoMarkReadMode === 'on-open',
            TestId: 'inbox-pref-auto-mark-read-on-open',
            OnClick: () => this.options.OnLayoutChange?.({ AutoMarkReadMode: 'on-open' }),
          },
          {
            Label: 'When moving to another message',
            Active: autoMarkReadMode === 'on-selection-change',
            TestId: 'inbox-pref-auto-mark-read-on-selection-change',
            OnClick: () => this.options.OnLayoutChange?.({ AutoMarkReadMode: 'on-selection-change' }),
          },
          {
            Label: 'Manually only',
            Active: autoMarkReadMode === 'manual',
            TestId: 'inbox-pref-auto-mark-read-manual',
            OnClick: () => this.options.OnLayoutChange?.({ AutoMarkReadMode: 'manual' }),
          },
        ],
      ),
    );

    if (autoMarkReadMode === 'on-open') {
      const currentDelaySec =
        prefs.AutoMarkReadDelaySeconds ?? DEFAULT_INBOX_AUTO_MARK_READ_DELAY_SECONDS;
      const delayRow = this.buildSegmentedPrefRow(
        doc,
        'Wait before marking read',
        'Wait this many seconds after opening an unread conversation before marking it read. Switching away earlier keeps it unread.',
        INBOX_AUTO_MARK_READ_DELAY_PRESETS.map((sec) => ({
          Label: sec === 0 ? 'Instant' : `${sec}s`,
          Active: currentDelaySec === sec,
          TestId: `inbox-pref-auto-mark-read-delay-${sec}`,
          OnClick: () => this.options.OnLayoutChange?.({ AutoMarkReadDelaySeconds: sec }),
        })),
      );
      delayRow.dataset['testid'] = 'inbox-pref-auto-mark-read-delay-row';
      list.appendChild(delayRow);
    }

    list.appendChild(this.buildTrustedImageSendersRow(doc, prefs.TrustedImageSenders ?? []));

    body.appendChild(list);

    const resetWrap = CreateEl(doc, 'div', 'mj-inbox-settings-reset-row');
    const resetBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Reset Layout to Defaults', 'inbox-reset-layout-btn');
    this.listeners.Add(resetBtn, 'click', () => {
      if (this.options.OnResetLayout) {
        this.options.OnResetLayout();
      } else {
        this.options.OnLayoutChange?.(NormalizeInboxLayoutPrefs(null));
      }
    });
    resetWrap.appendChild(resetBtn);
    body.appendChild(resetWrap);
  }

  private buildSegmentedPrefRow(
    doc: Document,
    title: string,
    description: string,
    choices: ReadonlyArray<{ Label: string; Active: boolean; TestId: string; OnClick: () => void }>,
  ): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-card-row mj-inbox-pref-row');
    const info = CreateEl(doc, 'div', 'mj-inbox-pref-info');
    info.append(
      CreateEl(doc, 'strong', undefined, title),
      CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', description),
    );
    const group = CreateEl(doc, 'div', 'mj-inbox-view-modes');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', title);
    for (const c of choices) {
      const btn = CreateBtn(doc, 'mj-inbox-view-mode', c.Label, c.TestId);
      btn.setAttribute('aria-pressed', String(c.Active));
      this.listeners.Add(btn, 'click', () => {
        if (!c.Active) c.OnClick();
      });
      group.appendChild(btn);
    }
    row.append(info, group);
    return row;
  }

  private buildExternalConfirmationPrefRow(
    doc: Document,
    enabled: boolean,
    lockedByOrg: boolean,
  ): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-card-row mj-inbox-pref-row');
    row.dataset['testid'] = 'inbox-pref-ext-confirm-row';
    const info = CreateEl(doc, 'div', 'mj-inbox-pref-info');
    const titleWrap = CreateEl(doc, 'div');
    titleWrap.appendChild(CreateEl(doc, 'strong', undefined, 'External Send Confirmation'));
    if (lockedByOrg) {
      const tier = this.options.Governance.LockedByTier.RequireExternalSendConfirm ?? 'Organization';
      titleWrap.appendChild(doc.createTextNode(' '));
      titleWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-lock-badge', `Locked by ${tier}`));
    }
    info.append(
      titleWrap,
      CreateEl(
        doc,
        'div',
        'mj-inbox-rail-item-sub',
        'Require checking a confirmation box before sending messages to external recipients.',
      ),
    );
    const group = CreateEl(doc, 'div', 'mj-inbox-view-modes');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'External Send Confirmation');

    const offBtn = CreateBtn(doc, 'mj-inbox-view-mode', 'Off', 'inbox-pref-ext-confirm-off');
    offBtn.setAttribute('aria-pressed', String(!enabled));
    offBtn.disabled = lockedByOrg;
    this.listeners.Add(offBtn, 'click', () => {
      if (enabled && !lockedByOrg) {
        this.options.OnLayoutChange?.({ RequireExternalConfirmation: false });
      }
    });

    const onBtn = CreateBtn(doc, 'mj-inbox-view-mode', 'On', 'inbox-pref-ext-confirm-on');
    onBtn.setAttribute('aria-pressed', String(enabled));
    onBtn.disabled = lockedByOrg;
    this.listeners.Add(onBtn, 'click', () => {
      if (!enabled && !lockedByOrg) {
        this.options.OnLayoutChange?.({ RequireExternalConfirmation: true });
      }
    });

    group.append(offBtn, onBtn);
    row.append(info, group);
    return row;
  }

  private buildUndoDelayPrefRow(doc: Document, currentSeconds: number): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-card-row mj-inbox-pref-row');
    row.dataset['testid'] = 'inbox-pref-undo-delay-row';
    const info = CreateEl(doc, 'div', 'mj-inbox-pref-info');
    info.append(
      CreateEl(doc, 'strong', undefined, 'Undo Send Delay'),
      CreateEl(
        doc,
        'div',
        'mj-inbox-rail-item-sub',
        'Send immediately (0s) or hold outbound messages briefly so you can cancel before dispatch.',
      ),
    );

    const controls = CreateEl(doc, 'div', 'mj-inbox-undo-delay-controls');
    const presets: ReadonlyArray<{ Seconds: number; Label: string }> = [
      { Seconds: 0, Label: 'Immediate (0s)' },
      { Seconds: 5, Label: '5s' },
      { Seconds: 10, Label: '10s' },
      { Seconds: 15, Label: '15s' },
      { Seconds: 30, Label: '30s' },
    ];
    const applyDelay = (nextSec: number): void => {
      const clamped = Math.max(0, Math.min(120, Math.round(nextSec)));
      if (this.options.OnUndoDelayChange) {
        this.options.OnUndoDelayChange(clamped);
      } else {
        this.options.OnLayoutChange?.({ UndoSendDelaySeconds: clamped });
      }
    };

    const group = CreateEl(doc, 'div', 'mj-inbox-view-modes');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Undo Send Delay');
    for (const preset of presets) {
      const btn = CreateBtn(
        doc,
        'mj-inbox-view-mode',
        preset.Label,
        `inbox-pref-undo-delay-${preset.Seconds}`,
      );
      btn.setAttribute('aria-pressed', String(currentSeconds === preset.Seconds));
      this.listeners.Add(btn, 'click', () => {
        if (currentSeconds !== preset.Seconds) {
          applyDelay(preset.Seconds);
        }
      });
      group.appendChild(btn);
    }

    const customWrap = CreateEl(doc, 'label', 'mj-inbox-undo-custom-wrap');
    customWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', 'Custom (s):'));
    const customInput = doc.createElement('input');
    customInput.type = 'number';
    customInput.min = '0';
    customInput.max = '120';
    customInput.className = 'mj-inbox-input mj-inbox-undo-custom-input';
    customInput.value = String(currentSeconds);
    customInput.dataset['testid'] = 'inbox-pref-undo-delay-custom';
    customInput.setAttribute('aria-label', 'Custom undo send delay in seconds');
    this.listeners.Add(customInput, 'change', () => {
      const parsed = Number(customInput.value);
      if (Number.isFinite(parsed)) {
        applyDelay(parsed);
      }
    });
    customWrap.appendChild(customInput);

    controls.append(group, customWrap);
    row.append(info, controls);
    return row;
  }

  private buildTrustedImageSendersRow(
    doc: Document,
    trustedSenders: ReadonlyArray<string>,
  ): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-card-row mj-inbox-pref-row mj-inbox-trusted-senders-row');
    row.dataset['testid'] = 'inbox-trusted-senders-section';

    const info = CreateEl(doc, 'div', 'mj-inbox-pref-info');
    info.append(
      CreateEl(doc, 'strong', undefined, 'Trusted Image Senders'),
      CreateEl(
        doc,
        'div',
        'mj-inbox-rail-item-sub',
        'External images auto-load for your organization domain and senders listed here (never auto-loaded on forwarded messages).',
      ),
    );
    row.appendChild(info);

    const listWrap = CreateEl(doc, 'div', 'mj-inbox-trusted-senders-list');
    listWrap.dataset['testid'] = 'inbox-trusted-senders-list';
    const normalizedEntries = NormalizeTrustedImageSenders(trustedSenders);
    if (normalizedEntries.length === 0) {
      listWrap.appendChild(
        CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', 'No external senders trusted yet.'),
      );
    } else {
      normalizedEntries.forEach((entry, idx) => {
        const chip = CreateEl(doc, 'span', 'mj-inbox-trusted-sender-chip');
        chip.dataset['testid'] = `inbox-trusted-sender-chip-${idx}`;
        chip.appendChild(CreateEl(doc, 'span', undefined, entry));
        const removeBtn = CreateBtn(
          doc,
          'mj-inbox-recipient-chip-remove',
          '×',
          `inbox-trusted-sender-remove-${idx}`,
        );
        removeBtn.setAttribute('aria-label', `Remove trusted sender ${entry}`);
        this.listeners.Add(removeBtn, 'click', () => {
          this.trustedSenderError = null;
          const liveList = NormalizeTrustedImageSenders(this.options.LayoutPrefs?.TrustedImageSenders);
          const next = liveList.filter((s) => s !== entry);
          this.options.OnLayoutChange?.({ TrustedImageSenders: next });
        });
        chip.appendChild(removeBtn);
        listWrap.appendChild(chip);
      });
    }
    row.appendChild(listWrap);

    const addForm = CreateEl(doc, 'form', 'mj-inbox-trusted-sender-add-form');
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'mj-inbox-input mj-inbox-trusted-sender-input';
    input.placeholder = 'sender@partner.org or partner.org';
    input.dataset['testid'] = 'inbox-trusted-sender-add-input';
    input.setAttribute('aria-label', 'Add trusted image sender or domain');

    const addBtn = CreateBtn(
      doc,
      'mj-inbox-btn-secondary',
      'Add',
      'inbox-trusted-sender-add-btn',
    );
    const submitAdd = (): void => {
      const normalized = ValidateAndNormalizeTrustedImageSender(input.value);
      if (!normalized) {
        this.trustedSenderError = 'Enter a valid email address (user@domain.com) or domain (domain.com).';
        this.Render();
        return;
      }
      this.trustedSenderError = null;
      const liveList = NormalizeTrustedImageSenders(this.options.LayoutPrefs?.TrustedImageSenders);
      if (liveList.includes(normalized)) {
        input.value = '';
        this.Render();
        return;
      }
      input.value = '';
      this.options.OnLayoutChange?.({ TrustedImageSenders: [...liveList, normalized] });
    };
    this.listeners.Add(addForm, 'submit', (evt) => {
      evt.preventDefault();
      submitAdd();
    });
    this.listeners.Add(addBtn, 'click', () => submitAdd());
    addForm.append(input, addBtn);
    row.appendChild(addForm);

    if (this.trustedSenderError) {
      const errEl = CreateEl(doc, 'div', 'mj-inbox-trusted-sender-error', this.trustedSenderError);
      errEl.setAttribute('role', 'alert');
      errEl.dataset['testid'] = 'inbox-trusted-sender-error';
      row.appendChild(errEl);
    }

    return row;
  }

  private renderAiCategoriesBody(doc: Document, body: HTMLElement): void {
    const steeringSection = CreateEl(doc, 'div', 'mj-inbox-settings-section');
    steeringSection.append(
      CreateEl(doc, 'h3', 'mj-inbox-settings-section-title', 'Personal AI Triage Steering'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Tell AI Triage in plain English how you prioritize messages on your personal accounts (e.g. "Flag board members as High; treat newsletters as Low"). Never applied to Org Shared mailboxes, and Organization governance always takes precedence.',
      ),
    );

    const textarea = doc.createElement('textarea');
    textarea.className = 'mj-inbox-textarea mj-inbox-steering-textarea';
    textarea.dataset['testid'] = 'inbox-triage-steering-input';
    textarea.maxLength = MAX_TRIAGE_STEERING_CHARS;
    textarea.rows = 4;
    textarea.placeholder = 'Example: Treat messages from board members or enterprise renewals as High priority. Mark automated SaaS digests and receipts as Low.';
    textarea.value = this.steeringDraft;

    const charCounter = CreateEl(
      doc,
      'span',
      'mj-inbox-rail-item-sub',
      `${this.steeringDraft.length} / ${MAX_TRIAGE_STEERING_CHARS} characters`,
    );
    this.listeners.Add(textarea, 'input', () => {
      this.steeringDraft = textarea.value.slice(0, MAX_TRIAGE_STEERING_CHARS);
      charCounter.textContent = `${this.steeringDraft.length} / ${MAX_TRIAGE_STEERING_CHARS} characters`;
    });

    const actionsRow = CreateEl(doc, 'div', 'mj-inbox-steering-actions');
    actionsRow.appendChild(charCounter);
    const saveSteeringBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      this.isSavingSteering ? 'Saving…' : 'Save Preferences',
      'inbox-save-triage-steering-btn',
    );
    saveSteeringBtn.disabled = this.isSavingSteering || !this.options.OnSaveTriageSteering;
    this.listeners.Add(saveSteeringBtn, 'click', () => {
      void this.handleSaveTriageSteering();
    });
    actionsRow.appendChild(saveSteeringBtn);

    steeringSection.append(textarea, actionsRow);
    if (this.steeringStatus) {
      const statusEl = CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', this.steeringStatus);
      statusEl.dataset['testid'] = 'inbox-triage-steering-status';
      steeringSection.appendChild(statusEl);
    }
    body.appendChild(steeringSection);

    const dryRunSection = this.buildDryRunSection(doc);
    if (dryRunSection) {
      body.appendChild(dryRunSection);
    }

    const sourceSyncSection = this.buildSourceSyncSection(doc);
    if (sourceSyncSection) {
      body.appendChild(sourceSyncSection);
    }

    const capabilitiesSection = this.buildConnectedCapabilitiesSection(doc);
    if (capabilitiesSection) {
      body.appendChild(capabilitiesSection);
    }

    const catSection = CreateEl(doc, 'div', 'mj-inbox-settings-section');
    catSection.append(
      CreateEl(doc, 'h3', 'mj-inbox-settings-section-title', 'Active Triage Categories'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Categories automatically injected into AI Triage and available for Rules.',
      ),
    );
    const categories = this.options.Categories ?? [];
    if (categories.length === 0) {
      catSection.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', 'Default system categories are active.'));
    } else {
      const catList = CreateEl(doc, 'div', 'mj-inbox-card-list');
      for (const cat of categories) {
        const row = CreateEl(doc, 'div', 'mj-inbox-card-row');
        row.dataset['testid'] = `inbox-category-row-${cat.ID}`;
        const info = CreateEl(doc, 'div');
        info.appendChild(CreateEl(doc, 'strong', undefined, cat.Name));
        if (cat.Description) {
          info.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', cat.Description));
        }
        row.appendChild(info);
        catList.appendChild(row);
      }
      catSection.appendChild(catList);
    }
    body.appendChild(catSection);
  }

  private buildDryRunSection(doc: Document): HTMLElement | null {
    if (!this.options.OnSimulateTriagePlan && !this.options.OnRollbackTriagePlan) {
      return null;
    }
    const section = CreateEl(doc, 'div', 'mj-inbox-settings-section mj-inbox-dry-run-section');
    section.dataset['testid'] = 'inbox-dry-run-section';
    section.append(
      CreateEl(doc, 'h3', 'mj-inbox-settings-section-title', 'Test & Dry-Run Triage Plan'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Preview how your active rules and steering would classify your last 20 threads — 100% read-only with zero mailbox or database writes.',
      ),
    );

    const controls = CreateEl(doc, 'div', 'mj-inbox-dry-run-controls');
    if (this.options.OnSimulateTriagePlan) {
      const previewBtn = CreateBtn(
        doc,
        'mj-inbox-btn-secondary',
        this.isSimulatingPlan ? 'Previewing…' : 'Preview on Last 20 Threads',
        'inbox-dry-run-preview-btn',
      );
      previewBtn.disabled = this.isSimulatingPlan;
      this.listeners.Add(previewBtn, 'click', () => {
        void this.handleSimulateTriagePlan();
      });
      controls.appendChild(previewBtn);

      const aiToggleLabel = CreateEl(doc, 'label', 'mj-inbox-dry-run-toggle');
      const aiCheck = doc.createElement('input');
      aiCheck.type = 'checkbox';
      aiCheck.checked = this.dryRunIncludeAI;
      aiCheck.disabled = this.isSimulatingPlan;
      aiCheck.dataset['testid'] = 'inbox-dry-run-include-ai';
      this.listeners.Add(aiCheck, 'change', () => {
        this.dryRunIncludeAI = aiCheck.checked;
      });
      aiToggleLabel.append(aiCheck, CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', 'Include AI preview'));
      controls.appendChild(aiToggleLabel);
    }

    if (this.options.OnRollbackTriagePlan && this.options.LastPlanRevisionID) {
      const rollbackBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle',
        this.isRollingBackPlan ? 'Undoing…' : 'Undo Last Plan Change',
        'inbox-rollback-plan-btn',
      );
      rollbackBtn.disabled = this.isRollingBackPlan;
      this.listeners.Add(rollbackBtn, 'click', () => {
        void this.handleRollbackTriagePlan();
      });
      controls.appendChild(rollbackBtn);
    }
    section.appendChild(controls);

    if (this.rollbackStatus) {
      const rbStatus = CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', this.rollbackStatus);
      rbStatus.dataset['testid'] = 'inbox-rollback-status';
      section.appendChild(rbStatus);
    }

    if (this.simulationError) {
      const err = CreateEl(doc, 'div', 'mj-inbox-preflight', this.simulationError);
      err.dataset['testid'] = 'inbox-dry-run-error';
      section.appendChild(err);
    }

    if (this.simulationResult) {
      section.appendChild(this.buildDryRunResultsView(doc, this.simulationResult));
    }

    return section;
  }

  private buildDryRunResultsView(
    doc: Document,
    result: InboxSimulateTriagePlanResult,
  ): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-dry-run-results');
    wrap.dataset['testid'] = 'inbox-dry-run-results';

    const summaryText =
      result.ChangedThreadCount === 0
        ? `Evaluated ${result.EvaluatedThreadCount} thread${result.EvaluatedThreadCount === 1 ? '' : 's'} — no changes would occur.`
        : `Evaluated ${result.EvaluatedThreadCount} thread${result.EvaluatedThreadCount === 1 ? '' : 's'} · ${result.ChangedThreadCount} would change`;
    const summaryEl = CreateEl(doc, 'div', 'mj-inbox-dry-run-summary', summaryText);
    summaryEl.dataset['testid'] = 'inbox-dry-run-summary';
    wrap.appendChild(summaryEl);

    if (result.Warnings.length > 0) {
      const warnBox = CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', result.Warnings.join(' '));
      warnBox.dataset['testid'] = 'inbox-dry-run-warnings';
      wrap.appendChild(warnBox);
    }

    const changedThreads = result.Threads.filter((t) => t.Changed);
    if (changedThreads.length === 0) {
      wrap.appendChild(
        CreateEl(
          doc,
          'div',
          'mj-inbox-rail-item-sub',
          'Your current rules and steering match existing classifications on these threads.',
        ),
      );
      return wrap;
    }

    const table = CreateEl(doc, 'div', 'mj-inbox-dry-run-table');
    for (const item of changedThreads) {
      const row = CreateEl(doc, 'div', 'mj-inbox-dry-run-row');
      row.dataset['testid'] = `inbox-dry-run-row-${item.ThreadID}`;

      const header = CreateEl(doc, 'div', 'mj-inbox-dry-run-row-head');
      header.append(
        CreateEl(doc, 'strong', 'mj-inbox-dry-run-subject', item.Subject || '(No subject)'),
        CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', item.Sender),
      );

      const diffLine = CreateEl(doc, 'div', 'mj-inbox-dry-run-diff');
      diffLine.append(
        CreateEl(doc, 'span', 'mj-inbox-chip', formatSimulatedStateSummary(item.Before)),
        CreateEl(doc, 'span', 'mj-inbox-dry-run-arrow', '→'),
        CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-ai', formatSimulatedStateSummary(item.After)),
      );
      if (item.WouldSkipAI) {
        diffLine.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-rule', 'Skips AI ($0)'));
      }
      row.append(header, diffLine);

      if (item.MatchedRuleNames.length > 0 || item.ProposedActions.length > 0) {
        const metaParts = [
          item.MatchedRuleNames.length > 0 ? `Rules: ${item.MatchedRuleNames.join(', ')}` : null,
          item.ProposedActions.length > 0 ? `Actions: ${item.ProposedActions.join(', ')}` : null,
        ].filter(Boolean);
        row.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', metaParts.join(' · ')));
      }
      table.appendChild(row);
    }
    wrap.appendChild(table);
    return wrap;
  }

  private async handleSimulateTriagePlan(): Promise<void> {
    if (!this.options.OnSimulateTriagePlan || this.isSimulatingPlan) return;
    this.isSimulatingPlan = true;
    this.simulationError = null;
    this.Render();
    try {
      const res = await this.options.OnSimulateTriagePlan({
        ProposedSteeringText: this.steeringDraft.trim() || null,
        SampleSize: 20,
        IncludeAITriage: this.dryRunIncludeAI,
      });
      if (res.Success) {
        this.simulationResult = res;
      } else {
        this.simulationError = res.ErrorMessage ?? 'Dry-run preview failed.';
      }
    } catch (err) {
      this.simulationError = err instanceof Error ? err.message : 'Dry-run preview failed.';
    } finally {
      this.isSimulatingPlan = false;
      this.Render();
    }
  }

  private async handleRollbackTriagePlan(): Promise<void> {
    if (!this.options.OnRollbackTriagePlan || this.isRollingBackPlan) return;
    this.isRollingBackPlan = true;
    this.rollbackStatus = null;
    this.Render();
    try {
      const res = await this.options.OnRollbackTriagePlan(this.options.LastPlanRevisionID ?? null);
      this.rollbackStatus = res.Success
        ? `Restored prior plan (${res.RestoredRuleCount} rule${res.RestoredRuleCount === 1 ? '' : 's'} restored${res.DeactivatedRuleCount > 0 ? `, ${res.DeactivatedRuleCount} deactivated` : ''}).`
        : (res.ErrorMessage ?? 'Unable to undo last plan change.');
    } catch (err) {
      this.rollbackStatus = err instanceof Error ? err.message : 'Unable to undo last plan change.';
    } finally {
      this.isRollingBackPlan = false;
      this.Render();
    }
  }

  private getActiveSourceSyncAccounts(): {
    TagCapable: InboxAccountModel[];
    CorrCapable: InboxAccountModel[];
    SnoozeMirrorCapable: InboxAccountModel[];
  } {
    const activeAccounts = (this.options.Accounts ?? []).filter((acct) => acct.IsActive !== false);
    const tagCapable: InboxAccountModel[] = [];
    const corrCapable: InboxAccountModel[] = [];
    const snoozeMirrorCapable: InboxAccountModel[] = [];
    for (const acct of activeAccounts) {
      const ch = this.options.ChannelTypes.find((c) => InboxIdsEqual(c.ID, acct.ChannelTypeID));
      const fallbackCapable =
        acct.DriverClass === 'OutlookGraph' ||
        acct.DriverClass === 'SharedMailbox' ||
        acct.DriverClass === 'LocalJsonMultiSource';
      const fallbackSnoozeMirrorCapable =
        acct.DriverClass === 'OutlookGraph' ||
        acct.DriverClass === 'GmailOAuth' ||
        acct.DriverClass === 'LocalJsonMultiSource';
      if (ch?.Capabilities.SupportsSourceTags ?? fallbackCapable) {
        tagCapable.push(acct);
      }
      if (ch?.Capabilities.SupportsSourceCorrelationMetadata ?? fallbackCapable) {
        corrCapable.push(acct);
      }
      if (ch?.Capabilities.SupportsSnoozeFolderMirror ?? fallbackSnoozeMirrorCapable) {
        snoozeMirrorCapable.push(acct);
      }
    }
    return { TagCapable: tagCapable, CorrCapable: corrCapable, SnoozeMirrorCapable: snoozeMirrorCapable };
  }

  private buildSourceSyncSection(doc: Document): HTMLElement | null {
    const { TagCapable, CorrCapable, SnoozeMirrorCapable } = this.getActiveSourceSyncAccounts();
    if (TagCapable.length === 0 && CorrCapable.length === 0 && SnoozeMirrorCapable.length === 0) {
      return null;
    }

    const section = CreateEl(doc, 'div', 'mj-inbox-settings-section');
    section.dataset['testid'] = 'inbox-source-sync-section';
    section.append(
      CreateEl(doc, 'h3', 'mj-inbox-settings-section-title', 'Source Tag & Correlation Sync'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Global write-back defaults applied across all active supported providers and inherited by newly connected accounts.',
      ),
    );

    const prefs = this.options.LayoutPrefs ?? NormalizeInboxLayoutPrefs(null);
    const list = CreateEl(doc, 'div', 'mj-inbox-card-list');
    const canToggle = Boolean(this.options.OnUpdateAccountSyncPolicy || this.options.OnLayoutChange);

    if (TagCapable.length > 0) {
      const enabled =
        TagCapable.length > 0
          ? TagCapable.every((a) => a.SyncTagsToSource ?? prefs.SyncTagsToSourceDefault ?? true)
          : (prefs.SyncTagsToSourceDefault ?? true);
      list.appendChild(
        this.buildSourceSyncToggleRow(
          doc,
          'Sync MJ tags back to source',
          'Mirror AI triage, rule, and manual tags back to all supported providers (e.g. Outlook categories, Gmail labels).',
          enabled,
          this.isSavingGlobalSourceSync || !canToggle,
          'inbox-pref-sync-tags',
          (nextVal) => {
            void this.handleUpdateGlobalSourceSyncFlag({ SyncTagsToSource: nextVal });
          },
        ),
      );
    }

    if (CorrCapable.length > 0) {
      const enabled =
        CorrCapable.length > 0
          ? CorrCapable.every(
              (a) => a.WriteCorrelationIdToSource ?? prefs.WriteCorrelationIdToSourceDefault ?? true,
            )
          : (prefs.WriteCorrelationIdToSourceDefault ?? true);
      list.appendChild(
        this.buildSourceSyncToggleRow(
          doc,
          'Write MJ correlation ID to source metadata',
          'Stamp invisible MJ thread & message IDs once per synced item on supported providers.',
          enabled,
          this.isSavingGlobalSourceSync || !canToggle,
          'inbox-pref-write-corr',
          (nextVal) => {
            void this.handleUpdateGlobalSourceSyncFlag({ WriteCorrelationIdToSource: nextVal });
          },
        ),
      );
    }

    if (SnoozeMirrorCapable.length > 0) {
      const mirrorEnabled = Boolean(prefs.MirrorSnoozeToFolder);
      list.appendChild(
        this.buildSourceSyncToggleRow(
          doc,
          'Mirror snooze to MJ Snoozed',
          'Opt-in: move snoozed mail to MJ Snoozed (Outlook/Gmail) and restore on wake.',
          mirrorEnabled,
          this.isSavingGlobalSourceSync || !this.options.OnLayoutChange,
          'inbox-pref-mirror-snooze',
          (nextVal) => {
            this.options.OnLayoutChange?.({ MirrorSnoozeToFolder: nextVal });
          },
        ),
      );
    }

    section.appendChild(list);
    return section;
  }

  private buildConnectedCapabilitiesSection(doc: Document): HTMLElement | null {
    const activeAccounts = (this.options.Accounts ?? []).filter((acct) => acct.IsActive !== false);
    if (activeAccounts.length === 0) {
      return null;
    }

    const rows: Array<{ Account: InboxAccountModel; Label: string; Actions: ReadonlyArray<string> }> = [];
    for (const acct of activeAccounts) {
      const ch = this.options.ChannelTypes.find((c) => InboxIdsEqual(c.ID, acct.ChannelTypeID));
      const declared = GetChannelDeclaredActions(ch, acct.DriverClass);
      const actionLabels = declared.map((d) => d.DisplayName);
      rows.push({
        Account: acct,
        Label: FormatAccountProviderAddressLabel(acct, this.options.ChannelTypes),
        Actions: actionLabels,
      });
    }

    const section = CreateEl(doc, 'div', 'mj-inbox-settings-section');
    section.dataset['testid'] = 'inbox-provider-capabilities-section';
    section.append(
      CreateEl(doc, 'h3', 'mj-inbox-settings-section-title', 'Connected Provider Capabilities'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Declarative actions available to rules and AI recommendations on your active connected accounts.',
      ),
    );

    const list = CreateEl(doc, 'div', 'mj-inbox-card-list');
    for (const entry of rows) {
      const row = CreateEl(doc, 'div', 'mj-inbox-card-row mj-inbox-capability-row');
      row.dataset['testid'] = `inbox-provider-capability-${entry.Account.ID}`;
      const info = CreateEl(doc, 'div', 'mj-inbox-capability-info');
      info.appendChild(CreateEl(doc, 'strong', undefined, entry.Label));
      const badges = CreateEl(doc, 'div', 'mj-inbox-capability-badges');
      if (entry.Actions.length === 0) {
        badges.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', 'Read & reply only'));
      } else {
        for (const actionLabel of entry.Actions) {
          badges.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip', actionLabel));
        }
      }
      info.appendChild(badges);
      row.appendChild(info);
      list.appendChild(row);
    }

    section.appendChild(list);
    return section;
  }

  private buildSourceSyncToggleRow(
    doc: Document,
    title: string,
    description: string,
    enabled: boolean,
    disabled: boolean,
    testIdPrefix: string,
    onChange: (nextValue: boolean) => void,
  ): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-card-row mj-inbox-pref-row');
    row.dataset['testid'] = `${testIdPrefix}-row`;
    const info = CreateEl(doc, 'div', 'mj-inbox-pref-info');
    info.append(
      CreateEl(doc, 'strong', undefined, title),
      CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', description),
    );
    const group = CreateEl(doc, 'div', 'mj-inbox-view-modes');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', title);

    const onBtn = CreateBtn(doc, 'mj-inbox-view-mode', 'On', `${testIdPrefix}-on`);
    onBtn.setAttribute('aria-pressed', String(enabled));
    onBtn.disabled = disabled;
    this.listeners.Add(onBtn, 'click', () => {
      if (!enabled && !disabled) onChange(true);
    });

    const offBtn = CreateBtn(doc, 'mj-inbox-view-mode', 'Off', `${testIdPrefix}-off`);
    offBtn.setAttribute('aria-pressed', String(!enabled));
    offBtn.disabled = disabled;
    this.listeners.Add(offBtn, 'click', () => {
      if (enabled && !disabled) onChange(false);
    });

    group.append(onBtn, offBtn);
    row.append(info, group);
    return row;
  }

  private async handleUpdateGlobalSourceSyncFlag(
    patch: { SyncTagsToSource?: boolean; WriteCorrelationIdToSource?: boolean },
  ): Promise<void> {
    if (this.isSavingGlobalSourceSync) return;
    this.isSavingGlobalSourceSync = true;
    this.Render();
    try {
      // Persist user-level default preference so newly connected accounts inherit it.
      if (this.options.OnLayoutChange) {
        const prefPatch: Partial<InboxWorkspaceLayoutPrefs> = {};
        if (typeof patch.SyncTagsToSource === 'boolean') {
          prefPatch.SyncTagsToSourceDefault = patch.SyncTagsToSource;
        }
        if (typeof patch.WriteCorrelationIdToSource === 'boolean') {
          prefPatch.WriteCorrelationIdToSourceDefault = patch.WriteCorrelationIdToSource;
        }
        this.options.OnLayoutChange(prefPatch);
      }

      if (this.options.OnUpdateAccountSyncPolicy) {
        const { TagCapable, CorrCapable } = this.getActiveSourceSyncAccounts();
        const targets =
          typeof patch.SyncTagsToSource === 'boolean' && typeof patch.WriteCorrelationIdToSource !== 'boolean'
            ? TagCapable
            : typeof patch.WriteCorrelationIdToSource === 'boolean' && typeof patch.SyncTagsToSource !== 'boolean'
              ? CorrCapable
              : [...new Map([...TagCapable, ...CorrCapable].map((a) => [a.ID.toLowerCase(), a])).values()];

        for (const acct of targets) {
          const res = await this.options.OnUpdateAccountSyncPolicy({
            AccountID: acct.ID,
            ...patch,
          });
          if (res.Success && this.options.Accounts) {
            this.options.Accounts = this.options.Accounts.map((a) =>
              InboxIdsEqual(a.ID, acct.ID)
                ? {
                    ...a,
                    ...(typeof res.SyncTagsToSource === 'boolean'
                      ? { SyncTagsToSource: res.SyncTagsToSource }
                      : typeof patch.SyncTagsToSource === 'boolean'
                        ? { SyncTagsToSource: patch.SyncTagsToSource }
                        : {}),
                    ...(typeof res.WriteCorrelationIdToSource === 'boolean'
                      ? { WriteCorrelationIdToSource: res.WriteCorrelationIdToSource }
                      : typeof patch.WriteCorrelationIdToSource === 'boolean'
                        ? { WriteCorrelationIdToSource: patch.WriteCorrelationIdToSource }
                        : {}),
                  }
                : a,
            );
          }
        }
      }
    } finally {
      this.isSavingGlobalSourceSync = false;
      this.Render();
    }
  }

  private async handleSaveTriageSteering(): Promise<void> {
    if (!this.options.OnSaveTriageSteering || this.isSavingSteering) return;
    this.isSavingSteering = true;
    this.steeringStatus = null;
    this.Render();
    try {
      const ok = await this.options.OnSaveTriageSteering(this.steeringDraft.trim());
      this.steeringStatus = ok ? 'Saved to your profile.' : 'Failed to save preferences.';
    } catch (err) {
      this.steeringStatus = err instanceof Error ? err.message : 'Failed to save preferences.';
    } finally {
      this.isSavingSteering = false;
      this.Render();
    }
  }

  private renderRulesBody(doc: Document, body: HTMLElement): void {
    body.appendChild(
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Runs first at $0 before AI — match senders, domains, or keywords to categorize, tag, or prioritize automatically.',
      ),
    );
    const list = CreateEl(doc, 'div', 'mj-inbox-card-list');
    for (const rule of SortInboxRules(this.options.Rules)) {
      const row = CreateEl(doc, 'div', 'mj-inbox-card-row');
      row.dataset['testid'] = `inbox-rule-row-${rule.ID}`;
      const info = CreateEl(doc, 'div');
      const actionSummary = rule.ActionValue ? `${rule.ActionType} ${rule.ActionValue}` : rule.ActionType;
      info.append(
        CreateEl(doc, 'strong', undefined, `${rule.Name} (${rule.Scope})`),
        CreateEl(
          doc,
          'div',
          'mj-inbox-rail-item-sub',
          `IF ${rule.ConditionField} = "${rule.ConditionValue}" → ${actionSummary}`,
        ),
      );
      const toggleBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle',
        rule.IsActive ? 'Active' : 'Paused',
        `inbox-rule-toggle-${rule.ID}`,
      );
      toggleBtn.disabled = rule.Scope === 'Org Lock';
      this.listeners.Add(toggleBtn, 'click', () => {
        // Preserve RawConditionsJSON & RawActionsJSON when toggling IsActive!
        void this.saveRule({ ...rule, IsActive: !rule.IsActive });
      });
      row.append(info, toggleBtn);
      list.appendChild(row);
    }
    body.appendChild(list);

    // Add new personal rule form with full server-supported condition & action selectors
    body.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-label', 'Add Deterministic User Rule'));
    const grid = CreateEl(doc, 'div', 'mj-inbox-form-grid');

    const nameInput = this.createLabeledInput(
      doc,
      'Rule Name',
      'inbox-new-rule-name',
      this.newRuleName,
      'e.g. Tag Member Renewals',
      (v) => {
        this.newRuleName = v;
      },
    );

    const condMeta =
      INBOX_RULE_CONDITION_OPTIONS.find((c) => c.Field === this.newRuleField) ??
      INBOX_RULE_CONDITION_OPTIONS[0]!;
    const condFieldWrap = CreateEl(doc, 'label', 'mj-inbox-field', 'Condition Field');
    const condSelect = doc.createElement('select');
    condSelect.className = 'mj-inbox-select';
    condSelect.dataset['testid'] = 'inbox-new-rule-field';
    for (const opt of INBOX_RULE_CONDITION_OPTIONS) {
      const el = doc.createElement('option');
      el.value = opt.Field;
      el.textContent = opt.Label;
      el.selected = opt.Field === this.newRuleField;
      condSelect.appendChild(el);
    }
    this.listeners.Add(condSelect, 'change', () => {
      this.newRuleField = condSelect.value as InboxRuleConditionField;
      this.Render();
    });
    condFieldWrap.appendChild(condSelect);

    const valInput = this.createLabeledInput(
      doc,
      'Match Value',
      'inbox-new-rule-value',
      this.newRuleValue,
      condMeta.Placeholder,
      (v) => {
        this.newRuleValue = v;
      },
    );

    const actMeta =
      INBOX_RULE_ACTION_OPTIONS.find((a) => a.Type === this.newRuleAction) ??
      INBOX_RULE_ACTION_OPTIONS[0]!;
    const actFieldWrap = CreateEl(doc, 'label', 'mj-inbox-field', 'Action Type');
    const actSelect = doc.createElement('select');
    actSelect.className = 'mj-inbox-select';
    actSelect.dataset['testid'] = 'inbox-new-rule-action';
    for (const opt of INBOX_RULE_ACTION_OPTIONS) {
      const el = doc.createElement('option');
      el.value = opt.Type;
      el.textContent = opt.Label;
      el.selected = opt.Type === this.newRuleAction;
      actSelect.appendChild(el);
    }
    this.listeners.Add(actSelect, 'change', () => {
      this.newRuleAction = actSelect.value as InboxRuleActionType;
      this.Render();
    });
    actFieldWrap.appendChild(actSelect);

    const actInput = this.createLabeledInput(
      doc,
      actMeta.NeedsValue ? 'Action Value' : 'Action Value (not required)',
      'inbox-new-rule-action-value',
      this.newRuleActionValue,
      actMeta.Placeholder,
      (v) => {
        this.newRuleActionValue = v;
      },
      !actMeta.NeedsValue,
    );

    grid.append(nameInput, condFieldWrap, valInput, actFieldWrap, actInput);
    body.appendChild(grid);

    if (this.ruleError) {
      const err = CreateEl(doc, 'div', 'mj-inbox-preflight', this.ruleError);
      err.dataset['testid'] = 'inbox-rule-error';
      body.appendChild(err);
    }

    const addBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Add Rule', 'inbox-add-rule-btn');
    this.listeners.Add(addBtn, 'click', () => {
      if (!this.newRuleName.trim() || !this.newRuleValue.trim()) {
        this.ruleError = 'Enter both a rule name and match value.';
        this.Render();
        return;
      }
      if (actMeta.NeedsValue && !this.newRuleActionValue.trim()) {
        this.ruleError = `Enter a value for "${actMeta.Label}".`;
        this.Render();
        return;
      }
      this.ruleError = null;
      const rule: InboxRuleModel = {
        ID: `rule-${Date.now()}`,
        Name: this.newRuleName.trim(),
        Scope: 'User',
        Priority: 100,
        ConditionField: this.newRuleField,
        ConditionValue: this.newRuleValue.trim(),
        ActionType: this.newRuleAction,
        ActionValue: actMeta.NeedsValue ? this.newRuleActionValue.trim() : 'true',
        IsActive: true,
      };
      void this.saveRule(rule, true);
    });
    body.appendChild(addBtn);

    const dryRunSection = this.buildDryRunSection(doc);
    if (dryRunSection) {
      body.appendChild(dryRunSection);
    }
  }

  private renderGovernanceBody(doc: Document, body: HTMLElement): void {
    const gov = this.options.Governance;
    body.appendChild(
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Control AI automation, drafting, and external-recipient safeguards. Organization-level locks cannot be loosened.',
      ),
    );

    const list = CreateEl(doc, 'div', 'mj-inbox-card-list');
    list.append(
      this.buildGovToggleRow(doc, 'AllowExternalAutoSend', 'Allow External Auto-Send', this.govDraft.AllowExternalAutoSend),
      this.buildGovToggleRow(doc, 'RequireApprovalForExternal', 'Require Approval for External', this.govDraft.RequireApprovalForExternal),
      this.buildGovToggleRow(doc, 'AllowAgentDrafting', 'Allow AI Draft Reply in Composer', this.govDraft.AllowAgentDrafting),
      this.buildGovToggleRow(doc, 'EnableAITriage', 'Enable Fast AI Triage', this.govDraft.EnableAITriage),
      this.buildGovNumberRow(doc, 'MaxAutoSendsPerHour', 'Max Auto-Sends / Hour', this.govDraft.MaxAutoSendsPerHour, 0, 500),
      this.buildGovNumberRow(doc, 'UndoWindowSeconds', 'Server Undo Window (seconds)', this.govDraft.UndoWindowSeconds, 0, 120),
      this.buildGovPromptRow(doc, 'DefaultTriagePromptID', 'Triage Prompt', this.govDraft.DefaultTriagePromptID, this.options.TriagePromptOptions),
      this.buildGovPromptRow(doc, 'DefaultDraftPromptID', 'Draft Reply Prompt', this.govDraft.DefaultDraftPromptID, this.options.DraftPromptOptions),
    );
    body.appendChild(list);

    if (this.govError) {
      const err = CreateEl(doc, 'div', 'mj-inbox-preflight', this.govError);
      err.dataset['testid'] = 'inbox-gov-error';
      body.appendChild(err);
    }

    if (gov.AppliedPolicyIDs.length > 0) {
      body.appendChild(
        CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', `Applied policy tiers: ${gov.AppliedPolicyIDs.length}`),
      );
    }
  }

  private buildGovToggleRow(
    doc: Document,
    field: 'AllowExternalAutoSend' | 'RequireApprovalForExternal' | 'AllowAgentDrafting' | 'EnableAITriage',
    label: string,
    value: boolean,
  ): HTMLElement {
    const locked = IsGovernanceFieldLocked(this.options.Governance, field);
    const lockTier = this.options.Governance.LockedByTier[field];
    const row = CreateEl(doc, 'div', 'mj-inbox-card-row');
    row.dataset['testid'] = `inbox-gov-row-${field}`;

    const left = CreateEl(doc, 'div');
    left.appendChild(CreateEl(doc, 'strong', undefined, label));
    if (locked && lockTier) {
      const badge = CreateEl(doc, 'span', 'mj-inbox-lock-badge', `Locked by ${lockTier}`);
      badge.dataset['testid'] = `inbox-gov-lock-${field}`;
      left.appendChild(doc.createTextNode(' '));
      left.appendChild(badge);
    }

    const checkbox = doc.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = value;
    checkbox.disabled = locked;
    checkbox.dataset['testid'] = `inbox-gov-input-${field}`;
    this.listeners.Add(checkbox, 'change', () => {
      this.govDraft = { ...this.govDraft, [field]: checkbox.checked };
      this.updateGovDirtyField(field);
    });

    row.append(left, checkbox);
    return row;
  }

  private buildGovNumberRow(
    doc: Document,
    field: 'MaxAutoSendsPerHour' | 'UndoWindowSeconds',
    label: string,
    value: number,
    min: number,
    max: number,
  ): HTMLElement {
    const locked = IsGovernanceFieldLocked(this.options.Governance, field);
    const lockTier = this.options.Governance.LockedByTier[field];
    const row = CreateEl(doc, 'div', 'mj-inbox-card-row');
    row.dataset['testid'] = `inbox-gov-row-${field}`;

    const left = CreateEl(doc, 'div');
    left.appendChild(CreateEl(doc, 'strong', undefined, label));
    if (locked && lockTier) {
      const badge = CreateEl(doc, 'span', 'mj-inbox-lock-badge', `Bounded by ${lockTier}`);
      badge.dataset['testid'] = `inbox-gov-lock-${field}`;
      left.appendChild(doc.createTextNode(' '));
      left.appendChild(badge);
    }

    const input = doc.createElement('input');
    input.type = 'number';
    input.className = 'mj-inbox-input';
    input.style.width = '100px';
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    input.dataset['testid'] = `inbox-gov-input-${field}`;
    this.listeners.Add(input, 'input', () => {
      const raw = input.value.trim();
      if (raw === '') return;
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        this.govDraft = { ...this.govDraft, [field]: parsed };
        this.updateGovDirtyField(field);
      }
    });

    row.append(left, input);
    return row;
  }

  private buildGovPromptRow(
    doc: Document,
    field: 'DefaultTriagePromptID' | 'DefaultDraftPromptID',
    label: string,
    selectedID: string | null,
    promptOptions: ReadonlyArray<InboxPromptOptionModel>,
  ): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-card-row');
    row.appendChild(CreateEl(doc, 'strong', undefined, label));

    const select = doc.createElement('select');
    select.className = 'mj-inbox-select';
    select.dataset['testid'] = `inbox-gov-select-${field}`;

    const defaultOpt = doc.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = 'Default Platform Prompt';
    defaultOpt.selected = !selectedID;
    select.appendChild(defaultOpt);

    for (const optItem of promptOptions) {
      const opt = doc.createElement('option');
      opt.value = optItem.ID;
      opt.textContent = optItem.Name;
      opt.selected = InboxIdsEqual(optItem.ID, selectedID);
      select.appendChild(opt);
    }

    this.listeners.Add(select, 'change', () => {
      this.govDraft = { ...this.govDraft, [field]: select.value || null };
      this.updateGovDirtyField(field);
    });

    row.appendChild(select);
    return row;
  }

  private renderSearchBody(doc: Document, body: HTMLElement): void {
    const input = doc.createElement('input');
    input.type = 'search';
    input.className = 'mj-inbox-input';
    input.dataset['testid'] = 'inbox-search-input';
    input.placeholder = 'Search messages, participants, MJ records, or channels...';
    input.value = this.searchQuery;
    body.appendChild(input);

    const resultsHost = CreateEl(doc, 'div', 'mj-inbox-card-list');
    resultsHost.dataset['testid'] = 'inbox-search-results';
    body.appendChild(resultsHost);

    const drawResults = () => {
      ClearEl(resultsHost);
      if (this.searchResults.length === 0) {
        resultsHost.appendChild(CreateEl(doc, 'span', 'mj-inbox-modal-sub', 'No matching results.'));
        return;
      }
      for (const item of this.searchResults) {
        const btn = CreateBtn(doc, 'mj-inbox-card-row', '', `inbox-search-hit-${item.ID}`);
        btn.style.width = '100%';
        const info = CreateEl(doc, 'div');
        info.style.textAlign = 'left';
        info.append(
          CreateEl(doc, 'strong', undefined, item.Title),
          CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', item.Subtitle),
        );
        btn.append(info, CreateEl(doc, 'span', 'mj-inbox-mono-tag', item.MetaLabel ?? item.Kind));
        this.listeners.Add(btn, 'click', () => {
          if (item.Kind === 'Thread' && item.ThreadID) {
            this.options.OnSelectSearchThread?.(item.ThreadID);
          } else if (item.Kind === 'EntityRecord' && item.EntityName && item.RecordID) {
            this.options.OnRecordOpenRequested?.(
              new RecordOpenRequestedEventArgs(item.EntityName, item.RecordID),
            );
          }
          this.Close();
        });
        resultsHost.appendChild(btn);
      }
    };

    drawResults();

    this.listeners.Add(input, 'input', () => {
      this.searchQuery = input.value;
      this.searchResults = SearchInboxWorkspace(
        this.searchQuery,
        this.options.Threads,
        this.options.ChannelTypes,
      );
      drawResults();
      if (this.options.OnRemoteSearch && this.searchQuery.trim().length >= 2) {
        const seq = ++this.searchSeq;
        const q = this.searchQuery;
        void this.options
          .OnRemoteSearch(q)
          .then((remoteHits) => {
            if (seq !== this.searchSeq || this.searchQuery !== q) return;
            if (remoteHits.length > 0) {
              this.searchResults = remoteHits;
              drawResults();
            }
          })
          .catch(() => {
            // Keep local search hits visible on transient remote search errors.
          });
      }
    });
  }

  private renderShortcutsBody(doc: Document, body: HTMLElement): void {
    const grid = CreateEl(doc, 'div', 'mj-inbox-form-grid');
    grid.dataset['testid'] = 'inbox-shortcuts-grid';
    for (const sc of INBOX_KEYBOARD_SHORTCUTS) {
      const row = CreateEl(doc, 'div', 'mj-inbox-card-row');
      row.append(
        CreateEl(doc, 'span', undefined, sc.Label),
        CreateEl(doc, 'kbd', 'mj-inbox-kbd', sc.Keys),
      );
      grid.appendChild(row);
    }
    body.appendChild(grid);
  }

  private buildFooter(doc: Document): HTMLElement {
    const footer = CreateEl(doc, 'div', 'mj-inbox-modal-footer');
    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');

    if (this.options.Mode === 'governance') {
      // MJ Convention: Primary LEFT, Cancel RIGHT
      const saveBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Save Governance Settings', 'inbox-gov-save-btn');
      this.listeners.Add(saveBtn, 'click', () => {
        void this.saveGovernance();
      });
      const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Cancel', 'inbox-gov-cancel-btn');
      this.listeners.Add(cancelBtn, 'click', () => this.Close());
      actions.append(saveBtn, cancelBtn);
    } else {
      const doneBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Done', 'inbox-utility-done-btn');
      this.listeners.Add(doneBtn, 'click', () => this.Close());
      actions.appendChild(doneBtn);
    }

    footer.appendChild(actions);
    return footer;
  }

  private createLabeledInput(
    doc: Document,
    label: string,
    testId: string,
    value: string,
    placeholder: string,
    onChange: (val: string) => void,
    disabled = false,
  ): HTMLElement {
    const field = CreateEl(doc, 'label', 'mj-inbox-field', label);
    const input = doc.createElement('input');
    input.className = 'mj-inbox-input';
    input.dataset['testid'] = testId;
    input.placeholder = placeholder;
    input.value = value;
    input.disabled = disabled;
    this.listeners.Add(input, 'input', () => onChange(input.value));
    field.appendChild(input);
    return field;
  }

  private async saveRule(rule: InboxRuleModel, clearForm = false): Promise<void> {
    const before = new BeforeRuleSaveEventArgs(rule);
    this.options.OnBeforeRuleSave?.(before);
    if (before.Cancel) return;

    let normalized: InboxRuleSaveResult;
    try {
      const raw = this.options.OnSaveRule ? await this.options.OnSaveRule(rule) : true;
      normalized =
        typeof raw === 'boolean'
          ? { Success: raw, RuleID: rule.ID }
          : raw;
    } catch (err) {
      normalized = { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }

    const persistedRule: InboxRuleModel =
      normalized.Success && normalized.RuleID
        ? { ...rule, ID: normalized.RuleID }
        : rule;

    this.options.OnAfterRuleSave?.(new AfterRuleSaveEventArgs(persistedRule, normalized.Success));
    if (normalized.Success) {
      this.ruleError = null;
      if (clearForm) {
        this.newRuleName = '';
        this.newRuleValue = '';
        this.newRuleActionValue = '';
      }
      const idx = this.options.Rules.findIndex(
        (r) => InboxIdsEqual(r.ID, rule.ID) || InboxIdsEqual(r.ID, persistedRule.ID),
      );
      if (idx >= 0) {
        this.options.Rules[idx] = persistedRule;
      } else {
        this.options.Rules = [...this.options.Rules, persistedRule];
      }
      this.Render();
    } else {
      this.ruleError = normalized.ErrorMessage ?? 'Unable to save rule.';
      this.Render();
    }
  }

  private resetGovernanceDraft(policy: InboxGovernancePolicyModel): void {
    this.govBaseline = { ...policy };
    this.govDraft = { ...policy };
    this.govDirtyFields.clear();
  }

  private isGovFieldChanged(field: EditableGovernanceField): boolean {
    if (field === 'DefaultTriagePromptID' || field === 'DefaultDraftPromptID') {
      const draftVal = this.govDraft[field];
      const baseVal = this.govBaseline[field];
      if (draftVal === null && baseVal === null) return false;
      return !InboxIdsEqual(draftVal, baseVal);
    }
    return this.govDraft[field] !== this.govBaseline[field];
  }

  private updateGovDirtyField(field: EditableGovernanceField): void {
    if (this.isGovFieldChanged(field)) {
      this.govDirtyFields.add(field);
    } else {
      this.govDirtyFields.delete(field);
    }
  }

  private buildChangedGovernancePatch(): Partial<InboxGovernancePolicyModel> {
    const patch: Partial<InboxGovernancePolicyModel> = {};
    for (const field of this.govDirtyFields) {
      if (!this.isGovFieldChanged(field)) continue;
      switch (field) {
        case 'AllowExternalAutoSend':
          patch.AllowExternalAutoSend = this.govDraft.AllowExternalAutoSend;
          break;
        case 'RequireApprovalForExternal':
          patch.RequireApprovalForExternal = this.govDraft.RequireApprovalForExternal;
          break;
        case 'AllowAgentDrafting':
          patch.AllowAgentDrafting = this.govDraft.AllowAgentDrafting;
          break;
        case 'EnableAITriage':
          patch.EnableAITriage = this.govDraft.EnableAITriage;
          break;
        case 'MaxAutoSendsPerHour':
          patch.MaxAutoSendsPerHour = this.govDraft.MaxAutoSendsPerHour;
          break;
        case 'UndoWindowSeconds':
          patch.UndoWindowSeconds = this.govDraft.UndoWindowSeconds;
          break;
        case 'DefaultTriagePromptID':
          patch.DefaultTriagePromptID = this.govDraft.DefaultTriagePromptID;
          break;
        case 'DefaultDraftPromptID':
          patch.DefaultDraftPromptID = this.govDraft.DefaultDraftPromptID;
          break;
      }
    }
    return patch;
  }

  private async saveGovernance(): Promise<void> {
    const proposed = this.buildChangedGovernancePatch();
    const clamped = ClampUserGovernancePatch(this.options.Governance, proposed);
    if (Object.keys(clamped).length === 0) {
      this.govError = null;
      this.Close();
      return;
    }
    const before = new BeforeGovernanceSaveEventArgs(clamped);
    this.options.OnBeforeGovernanceSave?.(before);
    if (before.Cancel) return;

    let normalized: InboxGovernanceSaveResult;
    try {
      const raw = this.options.OnSaveGovernance ? await this.options.OnSaveGovernance(clamped) : true;
      normalized = typeof raw === 'boolean' ? { Success: raw } : raw;
    } catch (err) {
      normalized = { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }

    if (normalized.Success && normalized.Governance) {
      this.options.Governance = normalized.Governance;
      this.resetGovernanceDraft(normalized.Governance.EffectivePolicy);
      this.options.OnGovernanceResolved?.(normalized.Governance);
    } else if (normalized.Success) {
      this.resetGovernanceDraft({ ...this.govBaseline, ...clamped });
    }

    this.options.OnAfterGovernanceSave?.(new AfterGovernanceSaveEventArgs(clamped, normalized.Success));
    if (normalized.Success) {
      this.govError = null;
      this.Close();
    } else {
      this.govError = normalized.ErrorMessage ?? 'Unable to save governance settings.';
      this.Render();
    }
  }
}

function formatSimulatedStateSummary(state: InboxSimulatedThreadStateModel): string {
  const parts: string[] = [];
  if (state.Priority) parts.push(state.Priority);
  if (state.CategoryName) parts.push(state.CategoryName);
  if (state.Status !== 'Open') parts.push(state.Status);
  if (state.Collapsed) parts.push('Collapsed');
  if (state.Tags.length > 0) parts.push(`#${state.Tags.slice(0, 3).join(', #')}`);
  return parts.length > 0 ? parts.join(' · ') : 'Unclassified';
}
