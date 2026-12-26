/**
 * @fileoverview Pure L1 Vanilla DOM Bulk Edit Studio Drawer Controller (`MJBulkEditStudioController`).
 *
 * 100% framework-agnostic (zero Angular, zero React, zero MJ runtime deps) — consumed identically
 * by Angular (`@memberjunction/ng-entity-viewer`) and React (`@memberjunction/display-react`).
 * Implements progressive disclosure (Quick Multi-Field Edit -> Power Rules with Formulas, Lookups,
 * AI Prompt rules, and Conditions), "Just Ask for Bulk Edit" AI bar, Template Picker, inline
 * Dry-Run Diff Preview table, RO-3 progress tracking, and WCAG 2.1 AA accessibility.
 */

import {
  CreateDefaultBulkEditDraftRule,
  DraftRequiresDryRunPreview,
  FilterBulkEditFieldOptions,
  FilterBulkEditPreviewGroups,
  FilterBulkEditTemplates,
  FormatBulkEditDisplayValue,
  FormatRecordKeyDisplay,
  GetBulkEditFieldTypeLabel,
  GetBulkEditFormulaChips,
  GetBulkEditStarterChips,
  GroupBulkEditPreviewByRecord,
  type BulkEditDiffFilter,
  type BulkEditPreviewFieldChange,
  type BulkEditPreviewGroupSummary,
  type BulkEditPreviewRecordGroup,
  type BulkEditRuleSourceKind,
  type BulkEditStudioDraftRule,
  type BulkEditStudioFieldOption,
  type BulkEditStudioViewState,
} from '../engines/bulk-edit-studio.engine.js';
import { CreateHtmlElement } from './dom-a11y.js';

function makeEl<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  return CreateHtmlElement(doc, tag, className ? { class: className } : undefined, text);
}

/** Configuration & callbacks for {@link MJBulkEditStudioController}. */
export interface MJBulkEditStudioOptions {
  Container: HTMLElement;
  State: BulkEditStudioViewState;
  OnRulesChange?: (rules: BulkEditStudioDraftRule[]) => void;
  OnModeChange?: (mode: 'quick' | 'rules') => void;
  OnDiffFilterChange?: (filter: BulkEditDiffFilter) => void;
  OnAiPromptChange?: (prompt: string) => void;
  OnAiSuggestRequested?: (prompt: string) => void;
  OnPreviewRequested?: () => void;
  OnApplyRequested?: () => void;
  OnCancelRequested?: () => void;
  OnTemplateSelected?: (templateId: string) => void;
  OnSaveTemplateRequested?: (name: string, description?: string) => void;
  OnTemplatesRefreshRequested?: () => void;
  OnRetryFailedRequested?: () => void;
}

function idsEqual(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

const DEFAULT_AI_EST_COST_PER_ROW = 0.002; // Fallback USD estimate per row when prompt pricing metadata is unavailable

/** Pure L1 Vanilla DOM controller rendering the Bulk Edit Studio slide-over drawer. */
export class MJBulkEditStudioController {
  private readonly container: HTMLElement;
  private state: BulkEditStudioViewState;
  private onRulesChange?: (rules: BulkEditStudioDraftRule[]) => void;
  private onModeChange?: (mode: 'quick' | 'rules') => void;
  private onDiffFilterChange?: (filter: BulkEditDiffFilter) => void;
  private onAiPromptChange?: (prompt: string) => void;
  private onAiSuggestRequested?: (prompt: string) => void;
  private onPreviewRequested?: () => void;
  private onApplyRequested?: () => void;
  private onCancelRequested?: () => void;
  private onTemplateSelected?: (templateId: string) => void;
  private onSaveTemplateRequested?: (name: string, description?: string) => void;
  private onTemplatesRefreshRequested?: () => void;
  private onRetryFailedRequested?: () => void;

  private rootEl: HTMLElement | null = null;
  private templatePopoverOpen = false;
  private templateSearchQuery = '';
  private saveTemplateOpen = false;
  private saveTemplateName = '';
  private saveTemplateDescription = '';
  private dismissedTemplateStatus: string | null = null;
  private openFieldPickerRuleId: string | null = null;
  private fieldPickerQuery = '';
  private fieldPickerHighlightIndex = 0;
  private pendingFocusId: string | null = null;
  private nextRuleCounter = 1;
  private destroyed = false;

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.state.IsOpen && !this.state.Progress.IsRunning) {
      if (this.openFieldPickerRuleId) {
        const triggerId = `mj-bes-rule-target-${this.openFieldPickerRuleId}`;
        this.closeFieldPicker();
        this.pendingFocusId = triggerId;
        this.render();
        return;
      }
      if (this.templatePopoverOpen) {
        this.templatePopoverOpen = false;
        this.templateSearchQuery = '';
        this.render();
        return;
      }
      if (this.saveTemplateOpen) {
        this.saveTemplateOpen = false;
        this.render();
        return;
      }
      this.onCancelRequested?.();
    }
  };

  private readonly handleDocumentMouseDown = (e: MouseEvent): void => {
    if (!this.state.IsOpen) return;
    const target = e.target as Node | null;
    if (!target) return;

    let changed = false;
    if (this.openFieldPickerRuleId) {
      const pickerEl = this.rootEl?.querySelector(`[data-rule-picker-id="${this.openFieldPickerRuleId}"]`);
      if (pickerEl && !pickerEl.contains(target)) {
        this.closeFieldPicker();
        changed = true;
      }
    }
    if (this.templatePopoverOpen) {
      const actionsEl = this.rootEl?.querySelector('.mj-bes-header-actions');
      if (actionsEl && !actionsEl.contains(target)) {
        this.templatePopoverOpen = false;
        this.templateSearchQuery = '';
        changed = true;
      }
    }
    if (changed) {
      this.render();
    }
  };

  constructor(options: MJBulkEditStudioOptions) {
    this.container = options.Container;
    this.state = options.State;
    this.bindCallbacks(options);
    const doc = this.container.ownerDocument;
    doc.addEventListener('keydown', this.handleKeyDown);
    doc.addEventListener('mousedown', this.handleDocumentMouseDown);
    this.render();
  }

  /** Updates the controller state and callbacks, re-rendering cleanly while preserving focus when possible. */
  public Update(patch: Partial<Omit<MJBulkEditStudioOptions, 'Container'>>): void {
    if (this.destroyed) return;
    const wasSaving = Boolean(this.state.TemplateFeedback?.IsSaving);
    const prevStatus = this.state.TemplateFeedback?.StatusMessage;
    if (patch.State !== undefined) this.state = patch.State;
    const nextFeedback = this.state.TemplateFeedback;
    if (wasSaving && nextFeedback && !nextFeedback.IsSaving && !nextFeedback.ErrorMessage) {
      this.saveTemplateOpen = false;
      this.saveTemplateName = '';
      this.saveTemplateDescription = '';
      this.dismissedTemplateStatus = null;
    } else if (nextFeedback?.StatusMessage && nextFeedback.StatusMessage !== prevStatus) {
      this.dismissedTemplateStatus = null;
    }
    this.bindCallbacks(patch);
    this.render();
  }

  /** Returns the active backdrop root element if open, or `null` when closed. */
  public GetRootElement(): HTMLElement | null {
    return this.rootEl;
  }

  /** Removes DOM nodes and detaches document listeners. */
  public Destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    const doc = this.container.ownerDocument;
    doc.removeEventListener('keydown', this.handleKeyDown);
    doc.removeEventListener('mousedown', this.handleDocumentMouseDown);
    this.container.innerHTML = '';
    this.rootEl = null;
  }

  private closeFieldPicker(): void {
    this.openFieldPickerRuleId = null;
    this.fieldPickerQuery = '';
    this.fieldPickerHighlightIndex = 0;
  }

  private bindCallbacks(opts: Partial<MJBulkEditStudioOptions>): void {
    if (opts.OnRulesChange !== undefined) this.onRulesChange = opts.OnRulesChange;
    if (opts.OnModeChange !== undefined) this.onModeChange = opts.OnModeChange;
    if (opts.OnDiffFilterChange !== undefined) this.onDiffFilterChange = opts.OnDiffFilterChange;
    if (opts.OnAiPromptChange !== undefined) this.onAiPromptChange = opts.OnAiPromptChange;
    if (opts.OnAiSuggestRequested !== undefined) this.onAiSuggestRequested = opts.OnAiSuggestRequested;
    if (opts.OnPreviewRequested !== undefined) this.onPreviewRequested = opts.OnPreviewRequested;
    if (opts.OnApplyRequested !== undefined) this.onApplyRequested = opts.OnApplyRequested;
    if (opts.OnCancelRequested !== undefined) this.onCancelRequested = opts.OnCancelRequested;
    if (opts.OnTemplateSelected !== undefined) this.onTemplateSelected = opts.OnTemplateSelected;
    if (opts.OnSaveTemplateRequested !== undefined) this.onSaveTemplateRequested = opts.OnSaveTemplateRequested;
    if (opts.OnTemplatesRefreshRequested !== undefined) {
      this.onTemplatesRefreshRequested = opts.OnTemplatesRefreshRequested;
    }
    if (opts.OnRetryFailedRequested !== undefined) this.onRetryFailedRequested = opts.OnRetryFailedRequested;
  }

  private render(): void {
    const doc = this.container.ownerDocument;
    const activeId = doc.activeElement instanceof HTMLElement ? doc.activeElement.id : '';
    const selStart = doc.activeElement instanceof HTMLInputElement ? doc.activeElement.selectionStart : null;
    const selEnd = doc.activeElement instanceof HTMLInputElement ? doc.activeElement.selectionEnd : null;

    this.container.innerHTML = '';
    this.rootEl = null;

    if (!this.state.IsOpen) {
      return;
    }

    const backdrop = makeEl(doc, 'div', 'mj-bes-backdrop');
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !this.state.Progress.IsRunning) {
        this.onCancelRequested?.();
      }
    });

    const isCompact = this.state.Mode === 'quick' && !this.state.Preview.HasCompletedPreview;
    const drawer = makeEl(doc, 'div', isCompact ? 'mj-bes-drawer mj-bes-drawer--compact' : 'mj-bes-drawer');
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    drawer.setAttribute('aria-labelledby', 'mj-bes-dialog-title');

    drawer.appendChild(this.renderHeader(doc));
    drawer.appendChild(this.renderBody(doc));
    drawer.appendChild(this.renderFooter(doc));

    const liveRegion = makeEl(doc, 'div', 'mj-bes-sr-only');
    liveRegion.setAttribute('aria-live', 'polite');
    liveRegion.setAttribute('role', 'status');
    liveRegion.textContent = this.buildLiveAnnouncement();
    drawer.appendChild(liveRegion);

    backdrop.appendChild(drawer);
    this.container.appendChild(backdrop);
    this.rootEl = backdrop;

    const focusTargetId = this.pendingFocusId || activeId;
    const isExplicitFocus = Boolean(this.pendingFocusId);
    this.pendingFocusId = null;
    if (focusTargetId) {
      const restored = doc.getElementById(focusTargetId);
      if (restored instanceof HTMLElement) {
        restored.focus();
        if (!isExplicitFocus && restored instanceof HTMLInputElement && selStart !== null && selEnd !== null) {
          try {
            restored.setSelectionRange(selStart, selEnd);
          } catch {
            // Input types such as number/date do not support setSelectionRange
          }
        }
      }
    }
  }

  private renderHeader(doc: Document): HTMLElement {
    const header = makeEl(doc, 'header', 'mj-bes-header');
    const titleGroup = makeEl(doc, 'div', 'mj-bes-title-group');

    const titleRow = makeEl(doc, 'div', 'mj-bes-title-row');
    const heading = makeEl(doc, 'h2', 'mj-bes-title', 'Bulk Edit Studio');
    heading.id = 'mj-bes-dialog-title';
    titleRow.appendChild(heading);

    const scopeText = `${this.state.SelectedCount} Selected ${this.state.EntityDisplayName}`;
    titleRow.appendChild(makeEl(doc, 'span', 'mj-bes-scope-badge', scopeText));
    titleGroup.appendChild(titleRow);

    titleGroup.appendChild(this.renderAuthChips(doc));
    header.appendChild(titleGroup);
    header.appendChild(this.renderHeaderActions(doc));
    return header;
  }

  private renderAuthChips(doc: Document): HTMLElement {
    const wrap = makeEl(doc, 'div', 'mj-bes-auth-chips');
    const caps = this.state.Capabilities;
    wrap.appendChild(
      makeEl(
        doc,
        'span',
        'mj-bes-auth-chip',
        `FLS Filtered (${this.state.WritableFields.length} writable)`,
      ),
    );
    wrap.appendChild(
      makeEl(
        doc,
        'span',
        caps.CanUseRules ? 'mj-bes-auth-chip' : 'mj-bes-auth-chip mj-bes-auth-chip--locked',
        caps.CanUseRules ? 'Rules & Formulas' : 'Rules Locked',
      ),
    );
    wrap.appendChild(
      makeEl(
        doc,
        'span',
        caps.CanUseAiRules ? 'mj-bes-auth-chip' : 'mj-bes-auth-chip mj-bes-auth-chip--locked',
        caps.CanUseAiRules ? 'AI Prompt Rules' : 'AI Prompt Rules Locked',
      ),
    );
    return wrap;
  }

  private renderHeaderActions(doc: Document): HTMLElement {
    const actions = makeEl(doc, 'div', 'mj-bes-header-actions');

    const tplCountSuffix = this.state.Templates.length > 0 ? ` (${this.state.Templates.length})` : '';
    const loadBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--sm', `Load Template${tplCountSuffix} ▾`);
    loadBtn.type = 'button';
    loadBtn.setAttribute('aria-expanded', String(this.templatePopoverOpen));
    loadBtn.setAttribute('aria-haspopup', 'menu');
    loadBtn.addEventListener('click', () => {
      this.templatePopoverOpen = !this.templatePopoverOpen;
      if (this.templatePopoverOpen) {
        this.closeFieldPicker();
        this.saveTemplateOpen = false;
        this.templateSearchQuery = '';
        this.pendingFocusId = 'mj-bes-tpl-search';
        this.onTemplatesRefreshRequested?.();
      }
      this.render();
    });
    actions.appendChild(loadBtn);

    if (this.state.CanSaveTemplate && this.onSaveTemplateRequested) {
      const saveBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--sm', 'Save Template');
      saveBtn.type = 'button';
      saveBtn.setAttribute('aria-expanded', String(this.saveTemplateOpen));
      saveBtn.disabled = this.state.Rules.length === 0 || this.state.Progress.IsRunning;
      saveBtn.addEventListener('click', () => {
        this.saveTemplateOpen = !this.saveTemplateOpen;
        if (this.saveTemplateOpen) {
          this.templatePopoverOpen = false;
          this.closeFieldPicker();
          this.pendingFocusId = 'mj-bes-save-tpl-name';
        }
        this.render();
      });
      actions.appendChild(saveBtn);
    }

    const closeBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--sm mj-bes-action--ghost', '✕');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close Bulk Edit Studio');
    closeBtn.disabled = this.state.Progress.IsRunning;
    closeBtn.addEventListener('click', () => this.onCancelRequested?.());
    actions.appendChild(closeBtn);

    if (this.templatePopoverOpen) {
      actions.appendChild(this.renderTemplatePopover(doc));
    }
    return actions;
  }

  private renderTemplatePopover(doc: Document): HTMLElement {
    const pop = makeEl(doc, 'div', 'mj-bes-template-popover');
    pop.dataset['testid'] = 'bulk-edit-template-popover';

    const header = makeEl(doc, 'div', 'mj-bes-popover-search-wrap');
    const search = makeEl(doc, 'input', 'mj-bes-field-search');
    search.id = 'mj-bes-tpl-search';
    search.type = 'text';
    search.placeholder = `Search ${this.state.EntityDisplayName} templates…`;
    search.value = this.templateSearchQuery;
    search.setAttribute('aria-label', 'Search saved templates');
    search.addEventListener('input', () => {
      this.templateSearchQuery = search.value;
      const menuHost = pop.querySelector('.mj-bes-tpl-list-host');
      if (menuHost instanceof HTMLElement) {
        menuHost.innerHTML = '';
        menuHost.appendChild(this.renderTemplateList(doc));
      }
    });
    header.appendChild(search);
    pop.appendChild(header);

    const listHost = makeEl(doc, 'div', 'mj-bes-tpl-list-host');
    listHost.appendChild(this.renderTemplateList(doc));
    pop.appendChild(listHost);
    return pop;
  }

  private renderTemplateList(doc: Document): HTMLElement {
    const filtered = FilterBulkEditTemplates(this.state.Templates, this.templateSearchQuery);
    if (this.state.Templates.length === 0) {
      const msg = this.state.TemplateFeedback?.IsLoadingTemplates
        ? 'Loading saved templates…'
        : `No FieldRules templates found for ${this.state.EntityDisplayName}.`;
      return makeEl(doc, 'div', 'mj-bes-popover-empty', msg);
    }
    if (filtered.length === 0) {
      return makeEl(doc, 'div', 'mj-bes-popover-empty', 'No templates match your search.');
    }

    const menu = makeEl(doc, 'div', 'mj-bes-popover-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Bulk Edit Templates');

    for (const tpl of filtered) {
      const isActive = Boolean(this.state.ActiveTemplateId && idsEqual(tpl.ID, this.state.ActiveTemplateId));
      const item = makeEl(
        doc,
        'button',
        isActive ? 'mj-bes-popover-item mj-bes-popover-item--active' : 'mj-bes-popover-item',
      );
      item.type = 'button';
      item.setAttribute('role', 'menuitem');

      const titleLine = makeEl(doc, 'div', 'mj-bes-popover-item-title');
      const leftTitle = makeEl(doc, 'span', 'mj-bes-popover-item-name');
      if (isActive) {
        leftTitle.appendChild(makeEl(doc, 'span', 'mj-bes-check-mark', '✓ '));
      }
      leftTitle.appendChild(doc.createTextNode(tpl.Name));
      titleLine.appendChild(leftTitle);

      const ruleWord = tpl.RulesCount === 1 ? 'rule' : 'rules';
      titleLine.appendChild(makeEl(doc, 'span', 'mj-bes-scope-tag', `${tpl.RulesCount} ${ruleWord}`));
      item.appendChild(titleLine);

      const subText = tpl.RuleSummary || tpl.Description || `${tpl.RulesCount} ${ruleWord}`;
      item.appendChild(makeEl(doc, 'div', 'mj-bes-popover-item-sub', subText));
      item.addEventListener('click', () => {
        this.templatePopoverOpen = false;
        this.templateSearchQuery = '';
        this.onTemplateSelected?.(tpl.ID);
        this.render();
      });
      menu.appendChild(item);
    }
    return menu;
  }

  private renderBody(doc: Document): HTMLElement {
    const body = makeEl(doc, 'div', 'mj-bes-body');

    const tplFeedback = this.state.TemplateFeedback;
    if (
      tplFeedback?.StatusMessage &&
      tplFeedback.StatusMessage !== this.dismissedTemplateStatus &&
      !this.saveTemplateOpen
    ) {
      body.appendChild(this.renderTemplateStatusBanner(doc, tplFeedback.StatusMessage));
    }

    if (this.saveTemplateOpen && this.state.CanSaveTemplate) {
      body.appendChild(this.renderSaveTemplateBar(doc));
    }

    if (this.state.Capabilities.CanUseAiAssistant) {
      body.appendChild(this.renderAiBar(doc));
    }

    body.appendChild(this.renderRulesSectionBar(doc));

    if (this.state.WritableFields.length === 0) {
      const emptyAlert = makeEl(
        doc,
        'div',
        'mj-bes-banner mj-bes-banner--warn',
        'No editable fields are available on this entity for your current Field-Level Security permissions.',
      );
      emptyAlert.setAttribute('role', 'alert');
      body.appendChild(emptyAlert);
    } else {
      body.appendChild(this.renderRulesList(doc));
    }

    if (this.state.Preview.ValidationErrors.length > 0) {
      const errBox = makeEl(doc, 'div', 'mj-bes-banner mj-bes-banner--error');
      errBox.setAttribute('role', 'alert');
      errBox.appendChild(makeEl(doc, 'strong', '', 'Validation issues:'));
      for (const err of this.state.Preview.ValidationErrors) {
        errBox.appendChild(makeEl(doc, 'div', '', `• ${err}`));
      }
      body.appendChild(errBox);
    }

    if (this.state.Preview.HasCompletedPreview || this.state.Preview.IsLoading || this.state.Mode === 'rules') {
      body.appendChild(this.renderDiffPanel(doc));
    }

    if (this.state.Progress.IsRunning || this.state.Progress.Completed || this.state.Progress.ErrorMessage) {
      body.appendChild(this.renderProgressBanner(doc));
    }

    return body;
  }

  private renderTemplateStatusBanner(doc: Document, message: string): HTMLElement {
    const banner = makeEl(doc, 'div', 'mj-bes-banner mj-bes-banner--success mj-bes-tpl-status');
    banner.setAttribute('role', 'status');
    banner.dataset['testid'] = 'bulk-edit-template-status';
    banner.appendChild(makeEl(doc, 'span', '', `✓ ${message}`));
    const dismissBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--sm mj-bes-action--ghost', '✕');
    dismissBtn.type = 'button';
    dismissBtn.setAttribute('aria-label', 'Dismiss template notice');
    dismissBtn.addEventListener('click', () => {
      this.dismissedTemplateStatus = message;
      this.render();
    });
    banner.appendChild(dismissBtn);
    return banner;
  }

  private renderSaveTemplateBar(doc: Document): HTMLElement {
    const feedback = this.state.TemplateFeedback;
    const isSaving = Boolean(feedback?.IsSaving);
    const card = makeEl(doc, 'section', 'mj-bes-save-tpl-card');
    card.setAttribute('aria-label', 'Save Bulk Edit Template');
    card.dataset['testid'] = 'bulk-edit-save-template-card';

    const head = makeEl(doc, 'div', 'mj-bes-save-tpl-head');
    head.appendChild(makeEl(doc, 'strong', 'mj-bes-save-tpl-title', 'Save Rules as Reusable Template'));
    const ruleWord = this.state.Rules.length === 1 ? 'rule' : 'rules';
    head.appendChild(makeEl(doc, 'span', 'mj-bes-scope-tag', `${this.state.Rules.length} ${ruleWord}`));
    card.appendChild(head);

    const submitSave = (): void => {
      const trimmed = this.saveTemplateName.trim();
      if (!trimmed || isSaving) return;
      const desc = this.saveTemplateDescription.trim() || undefined;
      this.onSaveTemplateRequested?.(trimmed, desc);
    };

    const fields = makeEl(doc, 'div', 'mj-bes-save-tpl-fields');
    const nameInput = makeEl(doc, 'input', 'mj-bes-ctrl');
    nameInput.id = 'mj-bes-save-tpl-name';
    nameInput.type = 'text';
    nameInput.placeholder = 'Template name (e.g., Standardize People Names)';
    nameInput.value = this.saveTemplateName;
    nameInput.disabled = isSaving;
    nameInput.setAttribute('aria-label', 'Template name');
    nameInput.addEventListener('input', () => {
      this.saveTemplateName = nameInput.value;
    });
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitSave();
      }
    });
    fields.appendChild(nameInput);

    const descInput = makeEl(doc, 'input', 'mj-bes-ctrl');
    descInput.id = 'mj-bes-save-tpl-desc';
    descInput.type = 'text';
    descInput.placeholder = 'Optional description (what these rules do)…';
    descInput.value = this.saveTemplateDescription;
    descInput.disabled = isSaving;
    descInput.setAttribute('aria-label', 'Template description');
    descInput.addEventListener('input', () => {
      this.saveTemplateDescription = descInput.value;
    });
    descInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitSave();
      }
    });
    fields.appendChild(descInput);
    card.appendChild(fields);

    if (feedback?.ErrorMessage) {
      const err = makeEl(doc, 'div', 'mj-bes-banner mj-bes-banner--error', feedback.ErrorMessage);
      err.setAttribute('role', 'alert');
      err.dataset['testid'] = 'bulk-edit-template-error';
      card.appendChild(err);
    }

    const actions = makeEl(doc, 'div', 'mj-bes-save-tpl-actions');
    const confirmBtn = makeEl(
      doc,
      'button',
      'mj-bes-action mj-bes-action--sm mj-bes-action--primary',
      isSaving ? 'Saving…' : 'Save Template',
    );
    confirmBtn.type = 'button';
    confirmBtn.disabled = isSaving;
    confirmBtn.addEventListener('click', submitSave);
    actions.appendChild(confirmBtn);

    const cancelBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--sm mj-bes-action--ghost', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.disabled = isSaving;
    cancelBtn.addEventListener('click', () => {
      this.saveTemplateOpen = false;
      this.render();
    });
    actions.appendChild(cancelBtn);
    card.appendChild(actions);

    return card;
  }

  private renderAiBar(doc: Document): HTMLElement {
    const box = makeEl(doc, 'section', 'mj-bes-ai-box');
    box.setAttribute('aria-label', 'Just Ask for Bulk Edit AI Assistant');

    const row = makeEl(doc, 'div', 'mj-bes-ai-row');
    const input = makeEl(doc, 'input', 'mj-bes-ai-input');
    input.id = 'mj-bes-ai-prompt-input';
    input.type = 'text';
    input.placeholder = "Just Ask: e.g. Append '-y' to LastName, set Status to Active, follow up +14d";
    input.value = this.state.Ai.PromptText;
    input.disabled = this.state.Ai.IsGenerating || this.state.Progress.IsRunning;
    input.setAttribute('aria-label', 'Describe the bulk edit you want AI to draft');
    input.addEventListener('input', () => {
      this.onAiPromptChange?.(input.value);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && input.value.trim().length > 0 && !this.state.Ai.IsGenerating) {
        e.preventDefault();
        this.onAiSuggestRequested?.(input.value.trim());
      }
    });
    row.appendChild(input);

    const goBtn = makeEl(
      doc,
      'button',
      'mj-bes-action mj-bes-action--sm mj-bes-action--ai',
      this.state.Ai.IsGenerating ? 'Drafting…' : '✨ Draft Rules',
    );
    goBtn.type = 'button';
    goBtn.disabled =
      this.state.Ai.IsGenerating ||
      this.state.Progress.IsRunning ||
      this.state.Ai.PromptText.trim().length === 0;
    goBtn.addEventListener('click', () => {
      const prompt = this.state.Ai.PromptText.trim();
      if (prompt) this.onAiSuggestRequested?.(prompt);
    });
    row.appendChild(goBtn);
    box.appendChild(row);

    const chipsRow = makeEl(doc, 'div', 'mj-bes-ai-chips');
    chipsRow.appendChild(makeEl(doc, 'span', 'mj-bes-ai-chips-label', 'Try:'));
    for (const chip of GetBulkEditStarterChips(this.state.WritableFields)) {
      const btn = makeEl(doc, 'button', 'mj-bes-chip', chip.Label);
      btn.type = 'button';
      btn.disabled = this.state.Ai.IsGenerating || this.state.Progress.IsRunning;
      btn.addEventListener('click', () => {
        this.onAiPromptChange?.(chip.Prompt);
        this.onAiSuggestRequested?.(chip.Prompt);
      });
      chipsRow.appendChild(btn);
    }
    box.appendChild(chipsRow);

    if (this.state.Ai.Summary) {
      box.appendChild(makeEl(doc, 'div', 'mj-bes-ai-summary', this.state.Ai.Summary));
    }

    if (this.state.Ai.Warnings.length > 0) {
      const warn = makeEl(doc, 'div', 'mj-bes-banner mj-bes-banner--warn');
      for (const w of this.state.Ai.Warnings) {
        warn.appendChild(makeEl(doc, 'div', '', w));
      }
      box.appendChild(warn);
    }

    if (this.state.Ai.ErrorMessage) {
      const err = makeEl(doc, 'div', 'mj-bes-banner mj-bes-banner--error', this.state.Ai.ErrorMessage);
      err.setAttribute('role', 'alert');
      box.appendChild(err);
    }

    return box;
  }

  private renderRulesSectionBar(doc: Document): HTMLElement {
    const bar = makeEl(doc, 'div', 'mj-bes-section-bar');
    bar.appendChild(makeEl(doc, 'h3', 'mj-bes-section-heading', `Field Rules (${this.state.Rules.length})`));

    const controls = makeEl(doc, 'div', 'mj-bes-section-controls');
    const toggle = makeEl(doc, 'div', 'mj-bes-seg-toggle');
    toggle.setAttribute('role', 'group');
    toggle.setAttribute('aria-label', 'Bulk edit mode');

    const quickBtn = makeEl(
      doc,
      'button',
      this.state.Mode === 'quick' ? 'mj-bes-seg-btn mj-bes-seg-btn--active' : 'mj-bes-seg-btn',
      'Quick Edit',
    );
    quickBtn.type = 'button';
    quickBtn.setAttribute('aria-pressed', String(this.state.Mode === 'quick'));
    quickBtn.addEventListener('click', () => this.onModeChange?.('quick'));
    toggle.appendChild(quickBtn);

    const rulesBtn = makeEl(
      doc,
      'button',
      this.state.Mode === 'rules' ? 'mj-bes-seg-btn mj-bes-seg-btn--active' : 'mj-bes-seg-btn',
      'Power Rules',
    );
    rulesBtn.type = 'button';
    rulesBtn.disabled = !this.state.Capabilities.CanUseRules;
    rulesBtn.setAttribute('aria-pressed', String(this.state.Mode === 'rules'));
    if (!this.state.Capabilities.CanUseRules) {
      rulesBtn.title = 'Requires Bulk Edit: Rules & Formulas authorization';
    }
    rulesBtn.addEventListener('click', () => this.onModeChange?.('rules'));
    toggle.appendChild(rulesBtn);
    controls.appendChild(toggle);

    const addBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--sm', '+ Add Field');
    addBtn.type = 'button';
    addBtn.disabled = this.state.WritableFields.length === 0 || this.state.Progress.IsRunning;
    addBtn.addEventListener('click', () => this.addRule());
    controls.appendChild(addBtn);

    bar.appendChild(controls);
    return bar;
  }

  private renderRulesList(doc: Document): HTMLElement {
    const list = makeEl(doc, 'div', 'mj-bes-rules-list');
    this.state.Rules.forEach((rule, index) => {
      list.appendChild(this.renderRuleCard(doc, rule, index));
    });
    return list;
  }

  private renderRuleCard(doc: Document, rule: BulkEditStudioDraftRule, index: number): HTMLElement {
    const card = makeEl(doc, 'div', 'mj-bes-rule-card');
    const fieldMeta = this.state.WritableFields.find((f) => f.Name === rule.TargetField) ?? this.state.WritableFields[0];
    const isPower = this.state.Mode === 'rules';

    card.appendChild(this.renderRuleTopRow(doc, rule, index, isPower));
    card.appendChild(this.renderRuleValueRow(doc, rule, index, fieldMeta));

    if (isPower && rule.SourceKind === 'formula') {
      card.appendChild(this.renderFormulaChips(doc, rule, index, fieldMeta));
    }

    if (rule.SourceKind === 'prompt') {
      card.appendChild(this.renderPromptCostBanner(doc, rule));
    }

    if (rule.Explanation) {
      card.appendChild(makeEl(doc, 'div', 'mj-bes-rule-explain', `AI note: ${rule.Explanation}`));
    }

    if (isPower) {
      const live = this.state.LiveRowPreviews[rule.Id];
      if (live) {
        card.appendChild(this.renderLiveRowPreview(doc, rule, live));
      }
      card.appendChild(this.renderConditionRow(doc, rule, index));
    }

    return card;
  }

  private renderRuleTopRow(
    doc: Document,
    rule: BulkEditStudioDraftRule,
    index: number,
    isPower: boolean,
  ): HTMLElement {
    const top = makeEl(doc, 'div', 'mj-bes-rule-top');
    top.appendChild(makeEl(doc, 'span', 'mj-bes-rule-num', String(index + 1)));

    top.appendChild(this.renderFieldCombobox(doc, rule, index));

    if (isPower) {
      top.appendChild(this.renderSourceKindSelect(doc, rule, index));
    } else {
      top.appendChild(makeEl(doc, 'span', 'mj-bes-field-label', '='));
      if (this.state.Capabilities.CanUseRules) {
        const fxBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--sm mj-bes-action--ghost', 'fx');
        fxBtn.type = 'button';
        fxBtn.title = 'Promote to Power Rules formula mode';
        fxBtn.setAttribute('aria-label', `Switch rule ${index + 1} to formula mode`);
        fxBtn.addEventListener('click', () => {
          this.patchRule(index, {
            SourceKind: 'formula',
            FormulaExpression: rule.FormulaExpression || `fields.${rule.TargetField}`,
          });
          this.onModeChange?.('rules');
        });
        top.appendChild(fxBtn);
      }
    }

    const delBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--sm mj-bes-action--ghost', '✕');
    delBtn.type = 'button';
    delBtn.style.marginLeft = 'auto';
    delBtn.setAttribute('aria-label', `Remove rule ${index + 1}`);
    delBtn.disabled = this.state.Rules.length <= 1 || this.state.Progress.IsRunning;
    delBtn.addEventListener('click', () => this.removeRule(index));
    top.appendChild(delBtn);

    return top;
  }

  private renderFieldCombobox(
    doc: Document,
    rule: BulkEditStudioDraftRule,
    index: number,
  ): HTMLElement {
    const isOpen = this.openFieldPickerRuleId === rule.Id;
    const currentField = this.state.WritableFields.find((f) => f.Name === rule.TargetField);
    const wrap = makeEl(doc, 'div', 'mj-bes-field-picker');
    wrap.dataset['rulePickerId'] = rule.Id;

    const trigger = makeEl(
      doc,
      'button',
      isOpen ? 'mj-bes-field-trigger mj-bes-field-trigger--open' : 'mj-bes-field-trigger',
    );
    trigger.id = `mj-bes-rule-target-${rule.Id}`;
    trigger.type = 'button';
    trigger.disabled = this.state.Progress.IsRunning;
    trigger.setAttribute('aria-label', `Rule ${index + 1} target field`);
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', String(isOpen));
    trigger.dataset['testid'] = `bulk-edit-field-trigger-${index + 1}`;

    trigger.appendChild(
      makeEl(doc, 'span', 'mj-bes-field-trigger-name', currentField?.DisplayName ?? (rule.TargetField || 'Select field…')),
    );
    const metaRight = makeEl(doc, 'span', 'mj-bes-field-trigger-meta');
    metaRight.appendChild(makeEl(doc, 'span', 'mj-bes-type-chip', GetBulkEditFieldTypeLabel(currentField)));
    const caret = makeEl(doc, 'span', 'mj-bes-caret', '▾');
    caret.setAttribute('aria-hidden', 'true');
    metaRight.appendChild(caret);
    trigger.appendChild(metaRight);

    trigger.addEventListener('click', () => {
      if (isOpen) {
        this.closeFieldPicker();
      } else {
        this.templatePopoverOpen = false;
        this.openFieldPickerRuleId = rule.Id;
        this.fieldPickerQuery = '';
        this.fieldPickerHighlightIndex = Math.max(
          0,
          this.state.WritableFields.findIndex((f) => f.Name === rule.TargetField),
        );
        this.pendingFocusId = `mj-bes-field-search-${rule.Id}`;
      }
      this.render();
    });
    wrap.appendChild(trigger);

    if (isOpen) {
      wrap.appendChild(this.renderFieldComboboxPopover(doc, rule, index));
    }
    return wrap;
  }

  private renderFieldComboboxPopover(
    doc: Document,
    rule: BulkEditStudioDraftRule,
    index: number,
  ): HTMLElement {
    const pop = makeEl(doc, 'div', 'mj-bes-field-popover');
    pop.dataset['testid'] = 'bulk-edit-field-popover';

    const searchWrap = makeEl(doc, 'div', 'mj-bes-popover-search-wrap');
    const search = makeEl(doc, 'input', 'mj-bes-field-search');
    search.id = `mj-bes-field-search-${rule.Id}`;
    search.type = 'text';
    search.placeholder = `Search ${this.state.WritableFields.length} writable fields…`;
    search.value = this.fieldPickerQuery;
    search.setAttribute('aria-label', `Search writable fields for rule ${index + 1}`);
    searchWrap.appendChild(search);
    pop.appendChild(searchWrap);

    const listHost = makeEl(doc, 'div', 'mj-bes-field-list-host');
    const refreshList = (): void => {
      listHost.innerHTML = '';
      listHost.appendChild(this.renderFieldOptionsList(doc, rule, index));
    };
    refreshList();
    pop.appendChild(listHost);

    search.addEventListener('input', () => {
      this.fieldPickerQuery = search.value;
      this.fieldPickerHighlightIndex = 0;
      refreshList();
    });
    search.addEventListener('keydown', (e) => {
      const filtered = FilterBulkEditFieldOptions(this.state.WritableFields, this.fieldPickerQuery);
      if (e.key === 'ArrowDown' && filtered.length > 0) {
        e.preventDefault();
        this.fieldPickerHighlightIndex = (this.fieldPickerHighlightIndex + 1) % filtered.length;
        refreshList();
      } else if (e.key === 'ArrowUp' && filtered.length > 0) {
        e.preventDefault();
        this.fieldPickerHighlightIndex = (this.fieldPickerHighlightIndex - 1 + filtered.length) % filtered.length;
        refreshList();
      } else if (e.key === 'Enter' && filtered.length > 0) {
        e.preventDefault();
        const chosen = filtered[this.fieldPickerHighlightIndex] ?? filtered[0];
        if (chosen) {
          this.selectFieldForRule(index, rule, chosen);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeFieldPicker();
        this.pendingFocusId = `mj-bes-rule-target-${rule.Id}`;
        this.render();
      }
    });

    return pop;
  }

  private renderFieldOptionsList(
    doc: Document,
    rule: BulkEditStudioDraftRule,
    index: number,
  ): HTMLElement {
    const filtered = FilterBulkEditFieldOptions(this.state.WritableFields, this.fieldPickerQuery);
    if (filtered.length === 0) {
      return makeEl(doc, 'div', 'mj-bes-popover-empty', 'No matching writable fields.');
    }

    const listbox = makeEl(doc, 'div', 'mj-bes-field-list');
    listbox.setAttribute('role', 'listbox');
    listbox.setAttribute('aria-label', `Writable fields for rule ${index + 1}`);

    filtered.forEach((field, optIdx) => {
      const isSelected = field.Name === rule.TargetField;
      const isHighlighted = optIdx === this.fieldPickerHighlightIndex;
      const cls = [
        'mj-bes-field-option',
        isSelected ? 'mj-bes-field-option--selected' : '',
        isHighlighted ? 'mj-bes-field-option--active' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const optBtn = makeEl(doc, 'button', cls);
      optBtn.type = 'button';
      optBtn.setAttribute('role', 'option');
      optBtn.setAttribute('aria-selected', String(isSelected));
      optBtn.dataset['fieldName'] = field.Name;

      const left = makeEl(doc, 'span', 'mj-bes-field-opt-left');
      left.appendChild(makeEl(doc, 'span', 'mj-bes-field-opt-check', isSelected ? '✓' : ''));
      const nameStack = makeEl(doc, 'span', 'mj-bes-field-opt-names');
      nameStack.appendChild(makeEl(doc, 'span', 'mj-bes-field-opt-label', field.DisplayName));
      if (field.Name.toLowerCase() !== field.DisplayName.toLowerCase()) {
        nameStack.appendChild(makeEl(doc, 'span', 'mj-bes-field-opt-tech', field.Name));
      }
      left.appendChild(nameStack);
      optBtn.appendChild(left);
      optBtn.appendChild(makeEl(doc, 'span', 'mj-bes-type-chip', GetBulkEditFieldTypeLabel(field)));

      optBtn.addEventListener('click', () => this.selectFieldForRule(index, rule, field));
      listbox.appendChild(optBtn);
    });

    return listbox;
  }

  private selectFieldForRule(
    index: number,
    rule: BulkEditStudioDraftRule,
    nextMeta: BulkEditStudioFieldOption,
  ): void {
    const nextStatic =
      nextMeta.DataType === 'valuelist' && nextMeta.ValueListOptions.length > 0
        ? (nextMeta.ValueListOptions[0] ?? '')
        : nextMeta.DataType === 'boolean'
          ? true
          : '';
    this.closeFieldPicker();
    this.pendingFocusId = `mj-bes-rule-target-${rule.Id}`;
    this.patchRule(index, {
      TargetField: nextMeta.Name,
      StaticValue: rule.SourceKind === 'static' ? nextStatic : rule.StaticValue,
    });
  }

  private renderSourceKindSelect(doc: Document, rule: BulkEditStudioDraftRule, index: number): HTMLSelectElement {
    const select = makeEl(doc, 'select', 'mj-bes-ctrl');
    select.id = `mj-bes-rule-kind-${rule.Id}`;
    select.setAttribute('aria-label', `Rule ${index + 1} source kind`);
    select.disabled = this.state.Progress.IsRunning;

    const kinds: { value: BulkEditRuleSourceKind; label: string; disabled: boolean }[] = [
      { value: 'static', label: 'Fixed Value', disabled: false },
      { value: 'formula', label: 'Formula (fx)', disabled: !this.state.Capabilities.CanUseRules },
      { value: 'field', label: 'Another Field', disabled: !this.state.Capabilities.CanUseRules },
      { value: 'lookup', label: 'Entity Lookup', disabled: !this.state.Capabilities.CanUseRules },
      {
        value: 'prompt',
        label: this.state.Capabilities.CanUseAiRules ? 'AI Prompt' : 'AI Prompt (Locked)',
        disabled: !this.state.Capabilities.CanUseAiRules,
      },
    ];
    for (const k of kinds) {
      const opt = makeEl(doc, 'option', '', k.label);
      opt.value = k.value;
      opt.selected = k.value === rule.SourceKind;
      opt.disabled = k.disabled;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      const nextKind = select.value as BulkEditRuleSourceKind;
      const patch: Partial<BulkEditStudioDraftRule> = { SourceKind: nextKind };
      if (nextKind === 'formula' && !rule.FormulaExpression) {
        patch.FormulaExpression = `fields.${rule.TargetField}`;
      } else if (nextKind === 'field' && !rule.SourceField) {
        patch.SourceField = this.state.ReadableFields[0]?.Name ?? rule.TargetField;
      } else if (nextKind === 'lookup' && !rule.LookupEntity && this.state.LookupEntities[0]) {
        const firstEntity = this.state.LookupEntities[0];
        patch.LookupEntity = firstEntity.Name;
        patch.LookupMatchField = firstEntity.Fields[0]?.Name ?? '';
        patch.LookupReturnField = firstEntity.Fields[1]?.Name ?? firstEntity.Fields[0]?.Name ?? '';
      } else if (nextKind === 'prompt' && !rule.PromptID && this.state.PromptOptions[0]) {
        patch.PromptID = this.state.PromptOptions[0].ID;
      }
      this.patchRule(index, patch);
    });
    return select;
  }

  private renderRuleValueRow(
    doc: Document,
    rule: BulkEditStudioDraftRule,
    index: number,
    fieldMeta: BulkEditStudioFieldOption | undefined,
  ): HTMLElement {
    if (rule.SourceKind === 'lookup') {
      return this.renderLookupEditor(doc, rule, index);
    }

    const row = makeEl(doc, 'div', 'mj-bes-rule-val-row');
    if (rule.SourceKind === 'field') {
      const select = makeEl(doc, 'select', 'mj-bes-ctrl');
      select.id = `mj-bes-rule-srcfield-${rule.Id}`;
      select.setAttribute('aria-label', `Rule ${index + 1} source field`);
      select.disabled = this.state.Progress.IsRunning;
      for (const rf of this.state.ReadableFields) {
        const opt = makeEl(doc, 'option', '', `Copy from ${rf.DisplayName}`);
        opt.value = rf.Name;
        opt.selected = rf.Name === rule.SourceField;
        select.appendChild(opt);
      }
      select.addEventListener('change', () => this.patchRule(index, { SourceField: select.value }));
      row.appendChild(select);
      return row;
    }

    if (rule.SourceKind === 'prompt') {
      const select = makeEl(doc, 'select', 'mj-bes-ctrl');
      select.id = `mj-bes-rule-prompt-${rule.Id}`;
      select.setAttribute('aria-label', `Rule ${index + 1} AI prompt`);
      select.disabled = this.state.Progress.IsRunning;
      if (this.state.PromptOptions.length === 0) {
        const empty = makeEl(doc, 'option', '', 'No active AI Prompts available');
        empty.value = '';
        select.appendChild(empty);
      } else {
        for (const p of this.state.PromptOptions) {
          const opt = makeEl(doc, 'option', '', p.Name);
          opt.value = p.ID;
          opt.selected = idsEqual(p.ID, rule.PromptID);
          select.appendChild(opt);
        }
      }
      select.addEventListener('change', () => this.patchRule(index, { PromptID: select.value }));
      row.appendChild(select);
      return row;
    }

    if (rule.SourceKind === 'formula') {
      const input = makeEl(doc, 'input', 'mj-bes-ctrl mj-bes-ctrl--mono');
      input.id = `mj-bes-rule-formula-${rule.Id}`;
      input.type = 'text';
      input.value = rule.FormulaExpression;
      input.placeholder = "e.g. fields.LastName + '-y' or ADD_DAYS(TODAY(), 14)";
      input.setAttribute('aria-label', `Rule ${index + 1} formula expression`);
      input.disabled = this.state.Progress.IsRunning;
      input.addEventListener('input', () => this.patchRule(index, { FormulaExpression: input.value }));
      row.appendChild(input);
      return row;
    }

    // Static value control (type-aware)
    this.appendStaticValueControl(doc, row, rule, index, fieldMeta);
    return row;
  }

  private appendStaticValueControl(
    doc: Document,
    row: HTMLElement,
    rule: BulkEditStudioDraftRule,
    index: number,
    fieldMeta: BulkEditStudioFieldOption | undefined,
  ): void {
    if (fieldMeta?.DataType === 'valuelist' && fieldMeta.ValueListOptions.length > 0) {
      const select = makeEl(doc, 'select', 'mj-bes-ctrl');
      select.id = `mj-bes-rule-val-${rule.Id}`;
      select.setAttribute('aria-label', `Rule ${index + 1} replacement value`);
      select.disabled = this.state.Progress.IsRunning;
      if (fieldMeta.AllowsNull) {
        const emptyOpt = makeEl(doc, 'option', '', '(Empty)');
        emptyOpt.value = '__MJ_NULL__';
        emptyOpt.selected = rule.StaticValue === null;
        select.appendChild(emptyOpt);
      }
      for (const option of fieldMeta.ValueListOptions) {
        const opt = makeEl(doc, 'option', '', option);
        opt.value = option;
        opt.selected = rule.StaticValue === option;
        select.appendChild(opt);
      }
      select.addEventListener('change', () => {
        this.patchRule(index, { StaticValue: select.value === '__MJ_NULL__' ? null : select.value });
      });
      row.appendChild(select);
      return;
    }

    if (fieldMeta?.DataType === 'boolean') {
      const select = makeEl(doc, 'select', 'mj-bes-ctrl');
      select.id = `mj-bes-rule-val-${rule.Id}`;
      select.setAttribute('aria-label', `Rule ${index + 1} boolean value`);
      select.disabled = this.state.Progress.IsRunning;
      const opts: [string, string, boolean][] = [
        ['true', 'True', rule.StaticValue === true],
        ['false', 'False', rule.StaticValue === false],
      ];
      if (fieldMeta.AllowsNull) {
        opts.push(['null', '(Empty)', rule.StaticValue === null]);
      }
      for (const [val, label, selected] of opts) {
        const opt = makeEl(doc, 'option', '', label);
        opt.value = val;
        opt.selected = selected;
        select.appendChild(opt);
      }
      select.addEventListener('change', () => {
        const parsed = select.value === 'true' ? true : select.value === 'false' ? false : null;
        this.patchRule(index, { StaticValue: parsed });
      });
      row.appendChild(select);
      return;
    }

    const input = makeEl(doc, 'input', 'mj-bes-ctrl');
    input.id = `mj-bes-rule-val-${rule.Id}`;
    input.type = fieldMeta?.DataType === 'number' ? 'number' : fieldMeta?.DataType === 'date' ? 'date' : 'text';
    input.value = rule.StaticValue === null || rule.StaticValue === undefined ? '' : String(rule.StaticValue);
    input.placeholder = rule.StaticValue === null ? '(Will be cleared / NULL)' : 'Enter replacement value';
    input.setAttribute('aria-label', `Rule ${index + 1} replacement value`);
    input.disabled = this.state.Progress.IsRunning;
    input.addEventListener('input', () => {
      const raw = input.value;
      if (fieldMeta?.DataType === 'number') {
        this.patchRule(index, { StaticValue: raw === '' ? null : Number(raw) });
      } else {
        this.patchRule(index, { StaticValue: raw });
      }
    });
    row.appendChild(input);

    if (fieldMeta?.AllowsNull) {
      const clearBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--sm', 'Clear (NULL)');
      clearBtn.type = 'button';
      clearBtn.disabled = this.state.Progress.IsRunning;
      clearBtn.addEventListener('click', () => this.patchRule(index, { StaticValue: null }));
      row.appendChild(clearBtn);
    }
  }

  private renderLookupEditor(doc: Document, rule: BulkEditStudioDraftRule, index: number): HTMLElement {
    const grid = makeEl(doc, 'div', 'mj-bes-lookup-grid');
    const selectedEntity = this.state.LookupEntities.find((e) => e.Name === rule.LookupEntity);

    // Entity
    const entityGroup = makeEl(doc, 'div', 'mj-bes-field-group');
    entityGroup.appendChild(makeEl(doc, 'span', 'mj-bes-field-label', 'Lookup Entity'));
    const entitySel = makeEl(doc, 'select', 'mj-bes-ctrl');
    entitySel.id = `mj-bes-lookup-entity-${rule.Id}`;
    entitySel.setAttribute('aria-label', `Rule ${index + 1} lookup entity`);
    for (const ent of this.state.LookupEntities) {
      const opt = makeEl(doc, 'option', '', ent.DisplayName);
      opt.value = ent.Name;
      opt.selected = ent.Name === rule.LookupEntity;
      entitySel.appendChild(opt);
    }
    entitySel.addEventListener('change', () => {
      const next = this.state.LookupEntities.find((e) => e.Name === entitySel.value);
      this.patchRule(index, {
        LookupEntity: entitySel.value,
        LookupMatchField: next?.Fields[0]?.Name ?? '',
        LookupReturnField: next?.Fields[1]?.Name ?? next?.Fields[0]?.Name ?? '',
      });
    });
    entityGroup.appendChild(entitySel);
    grid.appendChild(entityGroup);

    // Match Field on Lookup Entity
    const matchGroup = makeEl(doc, 'div', 'mj-bes-field-group');
    matchGroup.appendChild(makeEl(doc, 'span', 'mj-bes-field-label', 'Match Field'));
    const matchSel = makeEl(doc, 'select', 'mj-bes-ctrl');
    matchSel.id = `mj-bes-lookup-match-${rule.Id}`;
    matchSel.setAttribute('aria-label', `Rule ${index + 1} lookup match field`);
    for (const f of selectedEntity?.Fields ?? []) {
      const opt = makeEl(doc, 'option', '', f.DisplayName);
      opt.value = f.Name;
      opt.selected = f.Name === rule.LookupMatchField;
      matchSel.appendChild(opt);
    }
    matchSel.addEventListener('change', () => this.patchRule(index, { LookupMatchField: matchSel.value }));
    matchGroup.appendChild(matchSel);
    grid.appendChild(matchGroup);

    // Match Value From Current Record
    const fromGroup = makeEl(doc, 'div', 'mj-bes-field-group');
    fromGroup.appendChild(makeEl(doc, 'span', 'mj-bes-field-label', 'Match Value From'));
    const fromSel = makeEl(doc, 'select', 'mj-bes-ctrl');
    fromSel.id = `mj-bes-lookup-from-${rule.Id}`;
    fromSel.setAttribute('aria-label', `Rule ${index + 1} lookup match source field`);
    for (const rf of this.state.ReadableFields) {
      const opt = makeEl(doc, 'option', '', rf.DisplayName);
      opt.value = rf.Name;
      opt.selected = rf.Name === rule.LookupMatchValueField;
      fromSel.appendChild(opt);
    }
    fromSel.addEventListener('change', () => this.patchRule(index, { LookupMatchValueField: fromSel.value }));
    fromGroup.appendChild(fromSel);
    grid.appendChild(fromGroup);

    // Return Field
    const retGroup = makeEl(doc, 'div', 'mj-bes-field-group');
    retGroup.appendChild(makeEl(doc, 'span', 'mj-bes-field-label', 'Return Field'));
    const retSel = makeEl(doc, 'select', 'mj-bes-ctrl');
    retSel.id = `mj-bes-lookup-return-${rule.Id}`;
    retSel.setAttribute('aria-label', `Rule ${index + 1} lookup return field`);
    for (const f of selectedEntity?.Fields ?? []) {
      const opt = makeEl(doc, 'option', '', f.DisplayName);
      opt.value = f.Name;
      opt.selected = f.Name === rule.LookupReturnField;
      retSel.appendChild(opt);
    }
    retSel.addEventListener('change', () => this.patchRule(index, { LookupReturnField: retSel.value }));
    retGroup.appendChild(retSel);
    grid.appendChild(retGroup);

    return grid;
  }

  private renderFormulaChips(
    doc: Document,
    rule: BulkEditStudioDraftRule,
    index: number,
    fieldMeta: BulkEditStudioFieldOption | undefined,
  ): HTMLElement {
    const wrap = makeEl(doc, 'div', 'mj-bes-helper-chips');
    wrap.appendChild(makeEl(doc, 'span', 'mj-bes-field-label', 'Insert:'));
    for (const chip of GetBulkEditFormulaChips(fieldMeta, this.state.ReadableFields)) {
      const btn = makeEl(doc, 'button', 'mj-bes-helper-chip', chip.Label);
      btn.type = 'button';
      btn.title = chip.Expression;
      btn.addEventListener('click', () => this.patchRule(index, { FormulaExpression: chip.Expression }));
      wrap.appendChild(btn);
    }
    return wrap;
  }

  private renderPromptCostBanner(doc: Document, rule: BulkEditStudioDraftRule): HTMLElement {
    const promptMeta = this.state.PromptOptions.find((p) => idsEqual(p.ID, rule.PromptID));
    const perRow = promptMeta?.EstimatedCostPerRowUsd ?? DEFAULT_AI_EST_COST_PER_ROW;
    const estUsd = (perRow * this.state.SelectedCount).toFixed(3);
    return makeEl(
      doc,
      'div',
      'mj-bes-banner mj-bes-banner--warn',
      `AI Prompt Rule: ${this.state.SelectedCount} row(s) × ~$${perRow.toFixed(3)} = Est. $${estUsd} · Dry-Run preview required before apply.`,
    );
  }

  private renderLiveRowPreview(
    doc: Document,
    rule: BulkEditStudioDraftRule,
    live: { RecordLabel: string; OldValue: unknown; NewValue: unknown; Skipped: boolean; Error?: string },
  ): HTMLElement {
    const bar = makeEl(doc, 'div', 'mj-bes-live-eval');
    const left = makeEl(doc, 'span', '');
    const looksLikeRawKey =
      live.RecordLabel.includes('|') ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(live.RecordLabel.trim());
    const liveLabel = looksLikeRawKey ? FormatRecordKeyDisplay('', live.RecordLabel).Label : live.RecordLabel;
    left.appendChild(doc.createTextNode(`Row 1 (${liveLabel}): `));
    if (live.Error) {
      left.appendChild(makeEl(doc, 'span', 'mj-bes-eval-err', `⚠ ${live.Error}`));
    } else if (live.Skipped) {
      left.appendChild(makeEl(doc, 'span', 'mj-bes-status-skip', 'Skipped by condition'));
    } else {
      left.appendChild(makeEl(doc, 'span', 'mj-bes-val-old', FormatBulkEditDisplayValue(live.OldValue)));
      left.appendChild(doc.createTextNode('→ '));
      left.appendChild(makeEl(doc, 'span', 'mj-bes-eval-ok', FormatBulkEditDisplayValue(live.NewValue)));
    }
    bar.appendChild(left);
    if (rule.SourceKind === 'formula') {
      bar.appendChild(makeEl(doc, 'span', 'mj-bes-field-label', live.Error ? 'AST Invalid' : 'AST Sandboxed ✓'));
    }
    return bar;
  }

  private renderConditionRow(doc: Document, rule: BulkEditStudioDraftRule, index: number): HTMLElement {
    const row = makeEl(doc, 'div', 'mj-bes-cond-row');
    const label = makeEl(doc, 'label', '', 'Only when:');
    const inputId = `mj-bes-rule-cond-${rule.Id}`;
    label.htmlFor = inputId;
    row.appendChild(label);

    const input = makeEl(doc, 'input', 'mj-bes-ctrl mj-bes-ctrl--mono');
    input.id = inputId;
    input.type = 'text';
    input.value = rule.Condition;
    input.placeholder = "(always) — e.g. Status === 'Lead'";
    input.disabled = this.state.Progress.IsRunning;
    input.addEventListener('input', () => this.patchRule(index, { Condition: input.value }));
    row.appendChild(input);
    return row;
  }

  private renderDiffPanel(doc: Document): HTMLElement {
    const panel = makeEl(doc, 'section', 'mj-bes-diff-panel');
    panel.setAttribute('aria-label', 'Dry-Run Diff Preview');

    const fieldMetaMap = this.buildFieldDisplayMap();
    const summary = GroupBulkEditPreviewByRecord(this.state.Preview.Items, fieldMetaMap);

    const head = makeEl(doc, 'div', 'mj-bes-diff-head');
    head.appendChild(this.renderDiffFilterPills(doc, summary));

    const refreshBtn = makeEl(
      doc,
      'button',
      'mj-bes-action mj-bes-action--sm',
      this.state.Preview.IsLoading ? 'Computing…' : '↻ Recompute Dry-Run',
    );
    refreshBtn.type = 'button';
    refreshBtn.disabled = this.state.Preview.IsLoading || this.state.Progress.IsRunning || this.state.Rules.length === 0;
    refreshBtn.addEventListener('click', () => this.onPreviewRequested?.());
    head.appendChild(refreshBtn);
    panel.appendChild(head);

    if (this.state.Preview.HasCompletedPreview && !this.state.Preview.IsLoading) {
      panel.appendChild(this.renderDiffSummaryBar(doc, summary));
    }

    if (this.state.Preview.ErrorMessage) {
      const err = makeEl(doc, 'div', 'mj-bes-banner mj-bes-banner--error', this.state.Preview.ErrorMessage);
      err.setAttribute('role', 'alert');
      panel.appendChild(err);
    }

    if (this.state.Preview.Warnings.length > 0) {
      const warn = makeEl(doc, 'div', 'mj-bes-banner mj-bes-banner--warn');
      for (const w of this.state.Preview.Warnings) {
        warn.appendChild(makeEl(doc, 'div', '', w));
      }
      panel.appendChild(warn);
    }

    panel.appendChild(this.renderGroupedDiffBody(doc, summary));
    return panel;
  }

  private buildFieldDisplayMap(): Map<string, string> {
    const map = new Map<string, string>();
    for (const f of this.state.WritableFields) {
      map.set(f.Name.toLowerCase(), f.DisplayName);
    }
    for (const rf of this.state.ReadableFields) {
      if (!map.has(rf.Name.toLowerCase())) {
        map.set(rf.Name.toLowerCase(), rf.DisplayName);
      }
    }
    return map;
  }

  private renderDiffSummaryBar(doc: Document, summary: BulkEditPreviewGroupSummary): HTMLElement {
    const preview = this.state.Preview;
    const isSampled = Boolean(preview.PreviewSampled && preview.PreviewedRecordCount != null);
    const barCls = isSampled ? 'mj-bes-diff-summary mj-bes-diff-summary--sampled' : 'mj-bes-diff-summary';
    const bar = makeEl(doc, 'div', barCls);

    if (isSampled) {
      const sampledCount = (preview.PreviewedRecordCount ?? summary.AllRecords).toLocaleString();
      const totalCount = preview.TotalRecordCount.toLocaleString();
      bar.appendChild(
        makeEl(
          doc,
          'span',
          'mj-bes-diff-summary-text',
          `Showing first ${sampledCount} of ${totalCount} records — all ${totalCount} will be updated on Apply`,
        ),
      );
      const changeWord = summary.TotalFieldChanges === 1 ? 'field change' : 'field changes';
      bar.appendChild(
        makeEl(doc, 'span', 'mj-bes-diff-summary-meta', `${summary.TotalFieldChanges.toLocaleString()} ${changeWord} in sample`),
      );
      return bar;
    }

    const recWord = summary.AllRecords === 1 ? 'record' : 'records';
    const changeWord = summary.TotalFieldChanges === 1 ? 'field change' : 'field changes';
    const caption =
      summary.TotalFieldChanges > 0
        ? `${summary.TotalFieldChanges.toLocaleString()} ${changeWord} across ${summary.AllRecords.toLocaleString()} ${recWord}`
        : `No field changes across ${summary.AllRecords.toLocaleString()} ${recWord}`;
    bar.appendChild(makeEl(doc, 'span', 'mj-bes-diff-summary-text', caption));
    return bar;
  }

  private renderGroupedDiffBody(doc: Document, summary: BulkEditPreviewGroupSummary): HTMLElement {
    const scroll = makeEl(doc, 'div', 'mj-bes-diff-scroll');
    const visibleGroups = FilterBulkEditPreviewGroups(summary.Groups, this.state.DiffFilter);

    if (this.state.Preview.IsLoading) {
      scroll.appendChild(makeEl(doc, 'div', 'mj-bes-diff-empty', 'Running server dry-run preview…'));
      return scroll;
    }

    if (visibleGroups.length === 0) {
      const msg = this.state.Preview.HasCompletedPreview
        ? 'No records match the current filter.'
        : 'Click Preview Diff to inspect exact Before → After changes before applying.';
      scroll.appendChild(makeEl(doc, 'div', 'mj-bes-diff-empty', msg));
      return scroll;
    }

    const list = makeEl(doc, 'div', 'mj-bes-diff-list');
    list.setAttribute('role', 'list');
    list.setAttribute('aria-label', 'Previewed record changes');
    for (const group of visibleGroups) {
      list.appendChild(this.renderDiffRecordGroup(doc, group));
    }
    scroll.appendChild(list);
    return scroll;
  }

  private renderDiffFilterPills(doc: Document, summary: BulkEditPreviewGroupSummary): HTMLElement {
    const pills = makeEl(doc, 'div', 'mj-bes-pills');
    const defs: { key: BulkEditDiffFilter; label: string; extra?: string }[] = [
      { key: 'all', label: `All (${summary.AllRecords})` },
      {
        key: 'changed',
        label: `Changed (${summary.ChangedRecords})`,
        extra: summary.ChangedRecords > 0 ? 'mj-bes-pill--ok' : undefined,
      },
      {
        key: 'errors',
        label: `Errors (${summary.ErrorRecords})`,
        extra: summary.ErrorRecords > 0 ? 'mj-bes-pill--err' : undefined,
      },
      { key: 'unchanged', label: `Unchanged (${summary.UnchangedRecords})` },
    ];

    for (const d of defs) {
      const cls = ['mj-bes-pill', this.state.DiffFilter === d.key ? 'mj-bes-pill--active' : (d.extra ?? '')]
        .filter(Boolean)
        .join(' ');
      const btn = makeEl(doc, 'button', cls, d.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(this.state.DiffFilter === d.key));
      btn.addEventListener('click', () => this.onDiffFilterChange?.(d.key));
      pills.appendChild(btn);
    }
    return pills;
  }

  private renderDiffRecordGroup(doc: Document, group: BulkEditPreviewRecordGroup): HTMLElement {
    const toneMod =
      group.Status === 'error'
        ? 'mj-bes-rec-card--error'
        : group.Status === 'ready'
          ? 'mj-bes-rec-card--ready'
          : 'mj-bes-rec-card--unchanged';
    const card = makeEl(doc, 'div', `mj-bes-rec-card ${toneMod}`);
    card.setAttribute('role', 'listitem');
    card.dataset['recordKey'] = group.RecordKey;

    const formatted = FormatRecordKeyDisplay(group.RecordDisplayName, group.RecordKey);
    const head = makeEl(doc, 'div', 'mj-bes-rec-head');
    const titleWrap = makeEl(doc, 'div', 'mj-bes-rec-title');
    const pillCls = formatted.IsAbbreviatedKey
      ? 'mj-bes-rec-name-pill mj-bes-rec-name-pill--key'
      : 'mj-bes-rec-name-pill';
    const nameEl = makeEl(doc, 'span', pillCls, formatted.Label);
    nameEl.dataset['testid'] = 'bulk-edit-preview-record-pill';
    if (formatted.FullKeyTooltip) {
      nameEl.title = formatted.FullKeyTooltip;
    }
    titleWrap.appendChild(nameEl);
    head.appendChild(titleWrap);
    head.appendChild(this.renderRecordGroupBadge(doc, group));
    card.appendChild(head);

    const changesWrap = makeEl(doc, 'div', 'mj-bes-rec-changes');
    for (const change of group.Changes) {
      changesWrap.appendChild(this.renderRecordFieldChangeRow(doc, change));
    }
    card.appendChild(changesWrap);
    return card;
  }

  private renderRecordGroupBadge(doc: Document, group: BulkEditPreviewRecordGroup): HTMLElement {
    if (group.Status === 'error') {
      const errWord = group.ErrorFieldCount === 1 ? 'error' : 'errors';
      const label =
        group.ChangedFieldCount > 0
          ? `✕ ${group.ErrorFieldCount} ${errWord} · ${group.ChangedFieldCount} ready`
          : `✕ ${group.ErrorFieldCount} ${errWord}`;
      return makeEl(doc, 'span', 'mj-bes-rec-badge mj-bes-rec-badge--error', label);
    }
    if (group.Status === 'ready') {
      const chWord = group.ChangedFieldCount === 1 ? 'change' : 'changes';
      return makeEl(doc, 'span', 'mj-bes-rec-badge mj-bes-rec-badge--ready', `✓ ${group.ChangedFieldCount} ${chWord}`);
    }
    const label = group.Status === 'skipped' ? 'Skipped' : 'No changes';
    return makeEl(doc, 'span', 'mj-bes-rec-badge mj-bes-rec-badge--skip', label);
  }

  private renderRecordFieldChangeRow(doc: Document, change: BulkEditPreviewFieldChange): HTMLElement {
    const row = makeEl(doc, 'div', 'mj-bes-rec-change-row');
    const fieldEl = makeEl(doc, 'span', 'mj-bes-rec-field', change.FieldDisplayName);
    fieldEl.title = change.FieldDisplayName;
    row.appendChild(fieldEl);

    const valEl = makeEl(doc, 'div', 'mj-bes-rec-val');
    if (change.Status === 'error') {
      valEl.appendChild(makeEl(doc, 'span', 'mj-bes-status-err', `✕ ${change.Message ?? 'Evaluation error'}`));
    } else if (change.Status === 'skipped') {
      valEl.appendChild(makeEl(doc, 'span', 'mj-bes-status-skip', change.Message ?? 'Condition false (unchanged)'));
    } else if (change.Status === 'unchanged') {
      valEl.appendChild(
        makeEl(doc, 'span', 'mj-bes-status-skip', `${FormatBulkEditDisplayValue(change.OldValue)} (unchanged)`),
      );
    } else {
      valEl.appendChild(makeEl(doc, 'span', 'mj-bes-val-old', FormatBulkEditDisplayValue(change.OldValue)));
      const arrow = makeEl(doc, 'span', 'mj-bes-val-arrow', '→');
      arrow.setAttribute('aria-hidden', 'true');
      valEl.appendChild(arrow);
      valEl.appendChild(makeEl(doc, 'span', 'mj-bes-val-new', FormatBulkEditDisplayValue(change.NewValue)));
    }
    row.appendChild(valEl);
    return row;
  }

  private renderProgressBanner(doc: Document): HTMLElement {
    const p = this.state.Progress;
    const tone = p.ErrorMessage || p.FailedCount > 0 ? 'mj-bes-banner--error' : p.Completed ? 'mj-bes-banner--success' : 'mj-bes-banner--info';
    const box = makeEl(doc, 'div', `mj-bes-banner ${tone}`);
    box.setAttribute('role', p.ErrorMessage ? 'alert' : 'status');

    box.appendChild(makeEl(doc, 'strong', '', p.Message || (p.IsRunning ? 'Applying bulk changes…' : 'Completed')));

    if (p.IsRunning && p.Total > 0) {
      const pct = Math.min(100, Math.round((p.Processed / p.Total) * 100));
      const track = makeEl(doc, 'div', 'mj-bes-progress-track');
      track.setAttribute('role', 'progressbar');
      track.setAttribute('aria-valuenow', String(pct));
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', '100');
      track.setAttribute('aria-label', 'Bulk edit apply progress');
      const fill = makeEl(doc, 'div', 'mj-bes-progress-fill');
      fill.style.width = `${pct}%`;
      track.appendChild(fill);
      box.appendChild(track);
    }

    if (p.FailedCount > 0 && !p.IsRunning && this.onRetryFailedRequested) {
      const retryRow = makeEl(doc, 'div', '');
      const retryBtn = makeEl(
        doc,
        'button',
        'mj-bes-action mj-bes-action--sm',
        `Retry ${p.FailedCount} Failed Record(s)`,
      );
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', () => this.onRetryFailedRequested?.());
      retryRow.appendChild(retryBtn);
      box.appendChild(retryRow);
    }

    return box;
  }

  private renderFooter(doc: Document): HTMLElement {
    const footer = makeEl(doc, 'footer', 'mj-bes-footer');
    const left = makeEl(doc, 'div', 'mj-bes-footer-left');

    const requiresPreview = DraftRequiresDryRunPreview(
      this.state.Rules,
      this.state.SelectedCount,
      this.state.Capabilities,
    );
    const hasFreshValidPreview =
      this.state.Preview.HasCompletedPreview &&
      !this.state.Preview.IsStale &&
      this.state.Preview.ErrorCount === 0 &&
      this.state.Preview.ValidationErrors.length === 0;
    const canApply =
      !this.state.Progress.IsRunning &&
      !this.state.Preview.IsLoading &&
      this.state.Rules.length > 0 &&
      this.state.SelectedCount > 0 &&
      this.state.Preview.ValidationErrors.length === 0 &&
      (!requiresPreview || hasFreshValidPreview);

    const applyLabel = this.state.Progress.IsRunning
      ? 'Applying…'
      : hasFreshValidPreview && this.state.Preview.TotalFieldUpdates > 0
        ? this.state.Preview.PreviewSampled
          ? `✓ Apply to All ${this.state.SelectedCount.toLocaleString()} Record(s)`
          : `✓ Apply ${this.state.Preview.TotalFieldUpdates} Changes to ${this.state.Preview.ChangedRecordCount} Record(s)`
        : `✓ Apply to ${this.state.SelectedCount.toLocaleString()} Record(s)`;

    const applyBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--primary', applyLabel);
    applyBtn.type = 'button';
    applyBtn.disabled = !canApply;
    applyBtn.addEventListener('click', () => this.onApplyRequested?.());
    left.appendChild(applyBtn);

    const previewBtn = makeEl(
      doc,
      'button',
      'mj-bes-action',
      this.state.Preview.IsLoading ? 'Previewing…' : 'Preview Diff',
    );
    previewBtn.type = 'button';
    previewBtn.disabled =
      this.state.Preview.IsLoading ||
      this.state.Progress.IsRunning ||
      this.state.Rules.length === 0;
    previewBtn.addEventListener('click', () => this.onPreviewRequested?.());
    left.appendChild(previewBtn);

    const noteText = requiresPreview && !hasFreshValidPreview
      ? 'Dry-Run Preview required before Apply'
      : 'Audited via MJ: Process Runs + RecordChange';
    left.appendChild(makeEl(doc, 'span', 'mj-bes-guardrail-note', noteText));

    footer.appendChild(left);

    const cancelBtn = makeEl(doc, 'button', 'mj-bes-action mj-bes-action--ghost', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.disabled = this.state.Progress.IsRunning;
    cancelBtn.addEventListener('click', () => this.onCancelRequested?.());
    footer.appendChild(cancelBtn);

    return footer;
  }

  private addRule(): void {
    const used = new Set(this.state.Rules.map((r) => r.TargetField));
    const nextRule = CreateDefaultBulkEditDraftRule(
      this.state.WritableFields,
      `rule-${Date.now()}-${this.nextRuleCounter++}`,
      used,
    );
    this.onRulesChange?.([...this.state.Rules, nextRule]);
  }

  private removeRule(index: number): void {
    const next = this.state.Rules.filter((_, idx) => idx !== index);
    this.onRulesChange?.(next);
  }

  private patchRule(index: number, patch: Partial<BulkEditStudioDraftRule>): void {
    const next = this.state.Rules.map((rule, idx) => (idx === index ? { ...rule, ...patch } : rule));
    this.onRulesChange?.(next);
  }

  private buildLiveAnnouncement(): string {
    if (this.state.Progress.IsRunning) return this.state.Progress.Message;
    if (this.state.Progress.Completed) return this.state.Progress.Message;
    if (this.state.Preview.IsLoading) return 'Computing dry-run preview.';
    if (this.state.Preview.HasCompletedPreview && !this.state.Preview.IsStale) {
      return `Dry-run preview ready: ${this.state.Preview.ChangedRecordCount} records will change.`;
    }
    return '';
  }
}
