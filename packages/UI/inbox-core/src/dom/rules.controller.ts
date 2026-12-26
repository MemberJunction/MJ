/**
 * L1 Vanilla DOM Controller #7: `MJInboxRulesController`.
 * Hosts 4 utility modals from one cohesive controller:
 *  - Deterministic T0 Inbox Rules (`rules`) with full server-supported condition & action selectors
 *  - 3-Tier Monotonic Governance Settings (`governance`) displaying server-resolved effective policy & lock badges
 *  - Unified `⌘K` Search (`search`)
 *  - `?` Keyboard Shortcuts (`shortcuts`)
 */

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
import type {
  InboxChannelTypeModel,
  InboxEffectiveGovernanceState,
  InboxGovernancePolicyModel,
  InboxGovernanceSaveResult,
  InboxPromptOptionModel,
  InboxRuleActionType,
  InboxRuleConditionField,
  InboxRuleModel,
  InboxRuleSaveResult,
  InboxSearchResultItem,
  InboxThreadModel,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  InboxDomListenerBag,
  InboxIdsEqual,
} from './dom-helpers.js';

/** Active panel displayed inside {@link MJInboxRulesController}. */
export type InboxUtilityModalMode = 'rules' | 'governance' | 'search' | 'shortcuts';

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

  // Governance draft edits (baseline + dirty field tracking prevent untouched inherited fields from being written as user overrides)
  private govBaseline: InboxGovernancePolicyModel;
  private govDraft: InboxGovernancePolicyModel;
  private readonly govDirtyFields = new Set<EditableGovernanceField>();
  private govError: string | null = null;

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
    };
    const enteringGovernance =
      this.options.IsOpen &&
      this.options.Mode === 'governance' &&
      (!wasOpen || prevMode !== 'governance');
    if (enteringGovernance || (next.Governance && (!wasOpen || this.options.Mode !== 'governance'))) {
      this.resetGovernanceDraft(this.options.Governance.EffectivePolicy);
    }
    // Avoid clobbering user input while rules/governance/search modal is actively open.
    if (wasOpen && this.options.IsOpen && next.IsOpen === undefined && next.Mode === undefined) {
      return;
    }
    this.Render();
  }

  public Open(mode: InboxUtilityModalMode): void {
    this.options.Mode = mode;
    this.options.IsOpen = true;
    this.ruleError = null;
    this.govError = null;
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

    const modal = CreateEl(doc, 'div', 'mj-inbox-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', this.getModalTitle());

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

  private getModalTitle(): string {
    switch (this.options.Mode) {
      case 'rules':
        return 'Deterministic Inbox Rules (T0)';
      case 'governance':
        return 'Governance Settings (3-Tier Monotonic)';
      case 'search':
        return 'Unified Search';
      case 'shortcuts':
        return 'Keyboard Shortcuts';
      default:
        return 'Inbox';
    }
  }

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-modal-header');
    const titleWrap = CreateEl(doc, 'div');
    titleWrap.appendChild(CreateEl(doc, 'h2', 'mj-inbox-modal-title', this.getModalTitle()));

    if (this.options.Mode === 'rules' || this.options.Mode === 'governance') {
      const modeTabs = CreateEl(doc, 'div', 'mj-inbox-mode-tabs');
      const rulesTab = CreateBtn(doc, 'mj-inbox-mode-tab', 'Inbox Rules (T0)', 'inbox-tab-rules');
      rulesTab.setAttribute('aria-selected', String(this.options.Mode === 'rules'));
      this.listeners.Add(rulesTab, 'click', () => this.Open('rules'));

      const govTab = CreateBtn(doc, 'mj-inbox-mode-tab', 'Governance Policy', 'inbox-tab-governance');
      govTab.setAttribute('aria-selected', String(this.options.Mode === 'governance'));
      this.listeners.Add(govTab, 'click', () => this.Open('governance'));

      modeTabs.append(rulesTab, govTab);
      titleWrap.appendChild(modeTabs);
    }

    const closeBtn = CreateBtn(doc, 'mj-inbox-icon-btn', '×', 'inbox-utility-close');
    closeBtn.setAttribute('aria-label', 'Close dialog');
    this.listeners.Add(closeBtn, 'click', () => this.Close());
    header.append(titleWrap, closeBtn);
    return header;
  }

  private buildBody(doc: Document): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-modal-body');
    switch (this.options.Mode) {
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

  private renderRulesBody(doc: Document, body: HTMLElement): void {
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
  }

  private renderGovernanceBody(doc: Document, body: HTMLElement): void {
    const gov = this.options.Governance;
    body.appendChild(
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Resolved monotonically: Organization → Department / Role → User. Upper-tier locks cannot be loosened.',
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
