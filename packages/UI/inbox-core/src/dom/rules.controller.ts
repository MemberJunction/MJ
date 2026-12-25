/**
 * L1 Vanilla DOM Controller #7: `MJInboxRulesController`.
 * Hosts 4 utility modals from one cohesive controller:
 *  - Deterministic T0 Inbox Rules (`rules`)
 *  - 3-Tier Monotonic Governance Settings with lock badges & swappable Prompt selectors (`governance`)
 *  - Unified `⌘K` Search (`search`)
 *  - `?` Keyboard Shortcuts (`shortcuts`)
 */

import {
  ClampUserGovernancePatch,
  IsGovernanceFieldLocked,
} from '../engines/governance-settings.engine.js';
import { INBOX_KEYBOARD_SHORTCUTS } from '../engines/keyboard-shortcuts.engine.js';
import { SortInboxRules } from '../engines/rules.engine.js';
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
  InboxPromptOptionModel,
  InboxRuleModel,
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
  OnSaveRule?: (rule: InboxRuleModel) => Promise<boolean> | boolean;
  OnBeforeGovernanceSave?: (args: BeforeGovernanceSaveEventArgs) => void;
  OnAfterGovernanceSave?: (args: AfterGovernanceSaveEventArgs) => void;
  OnSaveGovernance?: (patch: Partial<InboxGovernancePolicyModel>) => Promise<boolean> | boolean;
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
  private newRuleField: InboxRuleModel['ConditionField'] = 'SenderDomain';
  private newRuleValue = '';
  private newRuleAction: InboxRuleModel['ActionType'] = 'ApplyTag';
  private newRuleActionValue = '';

  // Governance draft edits
  private govDraft: InboxGovernancePolicyModel;

  // Unified search state
  private searchQuery = '';
  private searchResults: InboxSearchResultItem[] = [];

  constructor(options: InboxRulesControllerOptions) {
    this.options = {
      ...options,
      Rules: [...options.Rules],
      TriagePromptOptions: [...options.TriagePromptOptions],
      DraftPromptOptions: [...options.DraftPromptOptions],
      Threads: [...options.Threads],
      ChannelTypes: [...options.ChannelTypes],
    };
    this.govDraft = { ...options.Governance.EffectivePolicy };
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxRulesControllerOptions>): void {
    this.options = {
      ...this.options,
      ...next,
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
    if (next.Governance) {
      this.govDraft = { ...next.Governance.EffectivePolicy };
    }
    this.Render();
  }

  public Open(mode: InboxUtilityModalMode): void {
    this.options.Mode = mode;
    this.options.IsOpen = true;
    this.govDraft = { ...this.options.Governance.EffectivePolicy };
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
      info.append(
        CreateEl(doc, 'strong', undefined, `${rule.Name} (${rule.Scope})`),
        CreateEl(
          doc,
          'div',
          'mj-inbox-rail-item-sub',
          `IF ${rule.ConditionField} = "${rule.ConditionValue}" → ${rule.ActionType} ${rule.ActionValue}`,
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
        void this.saveRule({ ...rule, IsActive: !rule.IsActive });
      });
      row.append(info, toggleBtn);
      list.appendChild(row);
    }
    body.appendChild(list);

    // Add new personal rule form
    body.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-label', 'Add Deterministic User Rule'));
    const grid = CreateEl(doc, 'div', 'mj-inbox-form-grid');

    const nameInput = this.createLabeledInput(doc, 'Rule Name', 'inbox-new-rule-name', this.newRuleName, (v) => {
      this.newRuleName = v;
    });
    const valInput = this.createLabeledInput(doc, 'Match Value', 'inbox-new-rule-value', this.newRuleValue, (v) => {
      this.newRuleValue = v;
    });
    const actInput = this.createLabeledInput(
      doc,
      'Action Value (e.g. Tag name)',
      'inbox-new-rule-action-value',
      this.newRuleActionValue,
      (v) => {
        this.newRuleActionValue = v;
      },
    );
    grid.append(nameInput, valInput, actInput);
    body.appendChild(grid);

    const addBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Add Rule', 'inbox-add-rule-btn');
    this.listeners.Add(addBtn, 'click', () => {
      if (!this.newRuleName.trim() || !this.newRuleValue.trim()) return;
      const rule: InboxRuleModel = {
        ID: `rule-${Date.now()}`,
        Name: this.newRuleName.trim(),
        Scope: 'User',
        Priority: 100,
        ConditionField: this.newRuleField,
        ConditionValue: this.newRuleValue.trim(),
        ActionType: this.newRuleAction,
        ActionValue: this.newRuleActionValue.trim() || 'Triage',
        IsActive: true,
      };
      this.newRuleName = '';
      this.newRuleValue = '';
      this.newRuleActionValue = '';
      void this.saveRule(rule);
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
      const parsed = Number(input.value);
      if (Number.isFinite(parsed)) {
        this.govDraft = { ...this.govDraft, [field]: parsed };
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
        const q = this.searchQuery;
        void this.options.OnRemoteSearch(q).then((remoteHits) => {
          if (this.searchQuery !== q) return;
          if (remoteHits.length > 0) {
            this.searchResults = remoteHits;
            drawResults();
          }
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
    onChange: (val: string) => void,
  ): HTMLElement {
    const field = CreateEl(doc, 'label', 'mj-inbox-field', label);
    const input = doc.createElement('input');
    input.className = 'mj-inbox-input';
    input.dataset['testid'] = testId;
    input.value = value;
    this.listeners.Add(input, 'input', () => onChange(input.value));
    field.appendChild(input);
    return field;
  }

  private async saveRule(rule: InboxRuleModel): Promise<void> {
    const before = new BeforeRuleSaveEventArgs(rule);
    this.options.OnBeforeRuleSave?.(before);
    if (before.Cancel) return;
    const ok = this.options.OnSaveRule ? await this.options.OnSaveRule(rule) : true;
    this.options.OnAfterRuleSave?.(new AfterRuleSaveEventArgs(rule, ok));
    if (ok) {
      const idx = this.options.Rules.findIndex((r) => InboxIdsEqual(r.ID, rule.ID));
      if (idx >= 0) {
        this.options.Rules[idx] = rule;
      } else {
        this.options.Rules = [...this.options.Rules, rule];
      }
      this.Render();
    }
  }

  private async saveGovernance(): Promise<void> {
    const clamped = ClampUserGovernancePatch(this.options.Governance, this.govDraft);
    const before = new BeforeGovernanceSaveEventArgs(clamped);
    this.options.OnBeforeGovernanceSave?.(before);
    if (before.Cancel) return;
    const ok = this.options.OnSaveGovernance ? await this.options.OnSaveGovernance(clamped) : true;
    this.options.OnAfterGovernanceSave?.(new AfterGovernanceSaveEventArgs(clamped, ok));
    if (ok) {
      this.Close();
    }
  }
}
