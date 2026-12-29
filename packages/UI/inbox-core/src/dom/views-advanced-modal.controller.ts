/**
 * L1 Vanilla DOM Custom Views dialog — Master-Detail view manager and dual-power
 * Smart Filter + type-aware Structured Filter Rules builder backed by `MJ: User Views`.
 */

import { InboxIdsEqual } from '../engines/inbox-ids.js';
import {
  BuildDuplicateInboxViewName,
  BuildInboxViewStarterDraft,
  CoerceInboxViewRuleValue,
  DescribeInboxCustomView,
  GetAllowedInboxViewOperators,
  GetInboxViewFilterFieldMeta,
  GetInboxViewSortDirectionLabels,
  INBOX_VIEW_FILTER_FIELDS,
  INBOX_VIEW_SMART_STARTERS,
  INBOX_VIEW_SORT_FIELDS,
  IsServerAllowedInboxViewOperator,
  ParseInboxSmartFilterPreview,
  ParseInboxViewBooleanValue,
  ResolveCanonicalInboxViewField,
  type InboxSmartFilterPreviewResult,
  type InboxViewFilterMode,
} from '../engines/user-view-smart-filter.engine.js';
import type {
  InboxCategoryOptionModel,
  InboxSaveUserViewRequest,
  InboxSaveUserViewResult,
  InboxUserViewFilterOperator,
  InboxUserViewFilterRuleModel,
  InboxUserViewModel,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateInboxIconButton,
  InboxDomListenerBag,
} from './dom-helpers.js';

export interface InboxUserViewsModalOptions {
  Views: ReadonlyArray<InboxUserViewModel>;
  /** Currently active user view ID in the Inbox rail, used to display an active indicator. */
  ActiveViewID?: string | null;
  /** Optional Inbox triage categories offered as autocomplete suggestions for Category rules. */
  Categories?: ReadonlyArray<InboxCategoryOptionModel>;
  OnSaveUserView?: (request: InboxSaveUserViewRequest) => Promise<InboxSaveUserViewResult>;
  OnDeleteUserView?: (userViewID: string) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnSelectUserView?: (view: InboxUserViewModel) => void;
}

const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
let viewsModalInstanceSeq = 0;

/** L1 Vanilla DOM modal managing custom Inbox views with Smart Filter and structured rules. */
// mj-ui-layers-allow: composed internally by MJInboxWorkspaceController (mounted by MJInboxWorkspaceComponent in @memberjunction/ng-inbox)
export class MJInboxUserViewsModalController {
  private container: HTMLElement | null = null;
  private options: InboxUserViewsModalOptions;
  private readonly listeners = new InboxDomListenerBag();
  private readonly idPrefix = `mj-inbox-cv-${++viewsModalInstanceSeq}`;
  private isOpen = false;
  private isSaving = false;
  private errorMessage: string | null = null;
  private focusTargetTestIdAfterRender: string | null = null;
  private resetEditorScrollAfterRender = false;
  private previouslyFocusedEl: HTMLElement | null = null;
  private pendingDeleteView: { ID: string; Name: string; ReturnFocusTestId: string } | null = null;

  private editingViewId: string | null = null;
  private editingViewCanEdit = true;
  private draftName = '';
  private draftDescription = '';
  private draftFilterMode: InboxViewFilterMode = 'both';
  private draftLogic: 'and' | 'or' = 'and';
  private draftRules: InboxUserViewFilterRuleModel[] = [];
  private draftSmartFilterEnabled = false;
  private draftSmartFilterPrompt = '';
  private draftSortField = 'LastMessageAt';
  private draftSortDir: 'asc' | 'desc' = 'desc';
  private draftSecondarySortItems: Array<{ Field: string; Direction: 'asc' | 'desc' }> = [];
  private editingHasUnstructuredWhere = false;
  private replaceUnstructuredFilter = false;

  constructor(options: InboxUserViewsModalOptions) {
    this.options = options;
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxUserViewsModalOptions>): void {
    this.options = { ...this.options, ...next };
    if (this.isOpen) {
      this.Render();
    }
  }

  public GetIsOpen(): boolean {
    return this.isOpen;
  }

  public Open(viewToEdit?: InboxUserViewModel | null): void {
    const doc = this.container?.ownerDocument;
    if (!this.isOpen && doc?.activeElement instanceof HTMLElement) {
      this.previouslyFocusedEl = doc.activeElement;
    }
    this.isOpen = true;
    this.errorMessage = null;
    this.pendingDeleteView = null;
    this.loadDraftFromView(viewToEdit ?? null);
    this.focusTargetTestIdAfterRender = 'inbox-custom-view-name';
    this.resetEditorScrollAfterRender = true;
    this.Render();
  }

  public Close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.errorMessage = null;
    this.pendingDeleteView = null;
    this.focusTargetTestIdAfterRender = null;
    this.Render();
    const opener = this.previouslyFocusedEl;
    this.previouslyFocusedEl = null;
    if (opener && opener.isConnected) {
      opener.focus();
    }
  }

  public Destroy(): void {
    this.listeners.Clear();
    this.previouslyFocusedEl = null;
    this.pendingDeleteView = null;
    if (this.container) {
      ClearEl(this.container);
    }
    this.container = null;
  }

  public Render(): void {
    if (!this.container) return;
    const doc = this.container.ownerDocument;
    const prevFocusedTestId = this.captureFocusedTestId(doc);
    const prevSidebarScroll =
      this.container.querySelector<HTMLElement>('.mj-inbox-views-sidebar-scroll')?.scrollTop ?? 0;
    const prevEditorScroll = this.resetEditorScrollAfterRender
      ? 0
      : (this.container.querySelector<HTMLElement>('.mj-inbox-views-editor-pane')?.scrollTop ?? 0);
    this.resetEditorScrollAfterRender = false;

    this.listeners.Clear();
    ClearEl(this.container);
    if (!this.isOpen) return;

    const backdrop = CreateEl(doc, 'div', 'mj-inbox-modal-backdrop');
    backdrop.dataset['open'] = 'true';
    backdrop.dataset['testid'] = 'inbox-views-advanced-modal';

    const titleId = `${this.idPrefix}-title`;
    const dialog = CreateEl(doc, 'div', 'mj-inbox-modal mj-inbox-views-modal');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', titleId);

    const customViews = this.options.Views.filter((v) => v.IsCustom);

    dialog.append(
      this.buildHeader(doc, titleId),
      this.buildSplitBody(doc, customViews),
      this.buildFooter(doc),
    );
    backdrop.appendChild(dialog);
    this.bindDismissAndFocusListeners(doc, backdrop, dialog);
    this.container.appendChild(backdrop);

    const nextSidebarScroll = dialog.querySelector<HTMLElement>('.mj-inbox-views-sidebar-scroll');
    if (nextSidebarScroll && prevSidebarScroll > 0) {
      nextSidebarScroll.scrollTop = prevSidebarScroll;
    }
    const nextEditorScroll = dialog.querySelector<HTMLElement>('.mj-inbox-views-editor-pane');
    if (nextEditorScroll && prevEditorScroll > 0) {
      nextEditorScroll.scrollTop = prevEditorScroll;
    }

    const focusTestId = this.focusTargetTestIdAfterRender ?? prevFocusedTestId;
    this.focusTargetTestIdAfterRender = null;
    if (focusTestId) {
      const target = dialog.querySelector<HTMLElement>(`[data-testid="${focusTestId}"]`);
      target?.focus();
    }
  }

  private captureFocusedTestId(doc: Document): string | null {
    if (!this.container) return null;
    const active = doc.activeElement;
    if (!(active instanceof HTMLElement) || !this.container.contains(active)) {
      return null;
    }
    return active.dataset['testid'] ?? null;
  }

  private bindDismissAndFocusListeners(
    doc: Document,
    backdrop: HTMLElement,
    dialog: HTMLElement,
  ): void {
    let pointerDownTarget: EventTarget | null = null;
    this.listeners.Add(backdrop, 'pointerdown', (ev) => {
      pointerDownTarget = ev.target;
    });
    this.listeners.Add(backdrop, 'click', (ev) => {
      const startedOnBackdropOrSynthetic =
        pointerDownTarget === null || pointerDownTarget === backdrop;
      pointerDownTarget = null;
      if (ev.target === backdrop && startedOnBackdropOrSynthetic) {
        this.Close();
      }
    });
    this.listeners.Add(
      doc,
      'keydown',
      (ev) => {
        const ke = ev as KeyboardEvent;
        if (!this.isOpen || ke.isComposing) return;
        if (ke.key === 'Escape') {
          ke.preventDefault();
          ke.stopPropagation();
          if (this.pendingDeleteView) {
            this.focusTargetTestIdAfterRender = this.pendingDeleteView.ReturnFocusTestId;
            this.pendingDeleteView = null;
            this.Render();
          } else {
            this.Close();
          }
          return;
        }
        if (ke.key === 'Tab') {
          this.trapFocusInDialog(ke, dialog, doc);
        }
      },
      { capture: true },
    );
  }

  private trapFocusInDialog(ke: KeyboardEvent, dialog: HTMLElement, doc: Document): void {
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = doc.activeElement;
    if (ke.shiftKey) {
      if (active === first || !dialog.contains(active)) {
        ke.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialog.contains(active)) {
      ke.preventDefault();
      first.focus();
    }
  }

  private buildHeader(doc: Document, titleId: string): HTMLElement {
    const head = CreateEl(doc, 'header', 'mj-inbox-modal-header mj-inbox-views-header');
    const titleGroup = CreateEl(doc, 'div', 'mj-inbox-views-header-group');
    const iconBadge = CreateEl(doc, 'span', 'mj-inbox-views-header-icon');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-layer-group');
    icon.setAttribute('aria-hidden', 'true');
    iconBadge.appendChild(icon);

    const textStack = CreateEl(doc, 'div', 'mj-inbox-views-header-text');
    const title = CreateEl(doc, 'h2', 'mj-inbox-modal-title', 'Custom Views');
    title.id = titleId;
    const sub = CreateEl(
      doc,
      'p',
      'mj-inbox-modal-sub',
      'Save filtered slices of your inbox with Smart Filter or rules',
    );
    textStack.append(title, sub);
    titleGroup.append(iconBadge, textStack);

    const closeBtn = CreateInboxIconButton(
      doc,
      'fa-solid fa-xmark',
      'Close Custom Views',
      'inbox-views-modal-close',
    );
    this.listeners.Add(closeBtn, 'click', () => this.Close());
    head.append(titleGroup, closeBtn);
    return head;
  }

  private buildSplitBody(
    doc: Document,
    customViews: ReadonlyArray<InboxUserViewModel>,
  ): HTMLElement {
    const split = CreateEl(doc, 'div', 'mj-inbox-views-split');
    split.append(
      this.buildSidebarPane(doc, customViews),
      this.buildEditorPane(doc, customViews),
    );
    return split;
  }

  private buildSidebarPane(
    doc: Document,
    customViews: ReadonlyArray<InboxUserViewModel>,
  ): HTMLElement {
    const sidebar = CreateEl(doc, 'aside', 'mj-inbox-views-sidebar');
    sidebar.setAttribute('aria-label', 'Saved Custom Views');
    sidebar.dataset['testid'] = 'inbox-custom-views-sidebar';

    const top = CreateEl(doc, 'div', 'mj-inbox-views-sidebar-top');
    const headingRow = CreateEl(doc, 'div', 'mj-inbox-views-sidebar-heading-row');
    headingRow.append(
      CreateEl(doc, 'span', 'mj-inbox-views-sidebar-heading', 'Saved Views'),
      CreateEl(doc, 'span', 'mj-inbox-pill', String(customViews.length)),
    );

    const newBtn = CreateBtn(doc, 'mj-inbox-views-new-btn', '', 'inbox-custom-view-new');
    newBtn.dataset['active'] = String(this.editingViewId === null);
    const plusIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
    plusIcon.setAttribute('aria-hidden', 'true');
    newBtn.append(plusIcon, doc.createTextNode('New View'));
    this.listeners.Add(newBtn, 'click', () => {
      this.errorMessage = null;
      this.pendingDeleteView = null;
      this.loadDraftFromView(null);
      this.focusTargetTestIdAfterRender = 'inbox-custom-view-name';
      this.resetEditorScrollAfterRender = true;
      this.Render();
    });

    top.append(headingRow, newBtn);
    sidebar.appendChild(top);

    const scroll = CreateEl(doc, 'div', 'mj-inbox-views-sidebar-scroll');
    if (customViews.length === 0) {
      scroll.appendChild(this.buildSidebarEmptyState(doc));
    } else {
      const list = CreateEl(doc, 'div', 'mj-inbox-views-saved-list');
      list.setAttribute('role', 'list');
      for (const view of customViews) {
        list.appendChild(this.buildSavedViewCard(doc, view, customViews));
      }
      scroll.appendChild(list);
    }
    sidebar.appendChild(scroll);
    return sidebar;
  }

  private buildSidebarEmptyState(doc: Document): HTMLElement {
    const empty = CreateEl(doc, 'div', 'mj-inbox-views-empty');
    empty.dataset['testid'] = 'inbox-custom-views-empty';

    const iconWrap = CreateEl(doc, 'span', 'mj-inbox-views-empty-icon');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-wand-magic-sparkles');
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    empty.append(
      iconWrap,
      CreateEl(doc, 'p', 'mj-inbox-views-empty-title', 'No saved views yet'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-views-empty-sub',
        'Start from a one-click template or configure your own filter on the right.',
      ),
    );

    const starters = CreateEl(doc, 'div', 'mj-inbox-views-empty-starters');
    for (const starter of INBOX_VIEW_SMART_STARTERS) {
      const btn = CreateBtn(
        doc,
        'mj-inbox-views-empty-starter-btn',
        '',
        `inbox-custom-view-empty-starter-${starter.ID}`,
      );
      const sIcon = CreateEl(doc, 'i', starter.IconClass);
      sIcon.setAttribute('aria-hidden', 'true');
      const copy = CreateEl(doc, 'span', 'mj-inbox-views-empty-starter-copy');
      copy.append(
        CreateEl(doc, 'span', 'mj-inbox-views-empty-starter-label', starter.ChipLabel),
        CreateEl(doc, 'span', 'mj-inbox-views-empty-starter-desc', starter.Description),
      );
      btn.append(sIcon, copy);
      this.listeners.Add(btn, 'click', () => this.applyStarterTemplate(starter.ID));
      starters.appendChild(btn);
    }
    empty.appendChild(starters);
    return empty;
  }

  private buildSavedViewCard(
    doc: Document,
    view: InboxUserViewModel,
    allCustomViews: ReadonlyArray<InboxUserViewModel>,
  ): HTMLElement {
    const summary = DescribeInboxCustomView(view);
    const isEditing = InboxIdsEqual(this.editingViewId, view.ID);
    const isActiveInInbox = InboxIdsEqual(this.options.ActiveViewID, view.ID);

    const card = CreateEl(doc, 'div', 'mj-inbox-views-saved-card');
    card.setAttribute('role', 'listitem');
    card.dataset['selected'] = String(isEditing);
    card.dataset['activeView'] = String(isActiveInInbox);
    card.dataset['testid'] = `inbox-custom-view-card-${view.ID}`;

    const selectBtn = CreateBtn(
      doc,
      'mj-inbox-views-saved-select',
      '',
      `inbox-custom-view-edit-${view.ID}`,
    );
    if (isEditing) {
      selectBtn.setAttribute('aria-current', 'true');
    }

    const iconClass =
      summary.BadgeKind === 'smart' || summary.BadgeKind === 'both'
        ? 'fa-solid fa-wand-magic-sparkles'
        : 'fa-solid fa-filter';
    const iconBadge = CreateEl(doc, 'span', 'mj-inbox-views-saved-icon');
    iconBadge.dataset['kind'] = summary.BadgeKind;
    const iconEl = CreateEl(doc, 'i', iconClass);
    iconEl.setAttribute('aria-hidden', 'true');
    iconBadge.appendChild(iconEl);

    const info = CreateEl(doc, 'span', 'mj-inbox-views-saved-info');
    const titleRow = CreateEl(doc, 'span', 'mj-inbox-views-saved-title-row');
    titleRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-views-saved-name', view.Name));
    if (isActiveInInbox) {
      const dot = CreateEl(doc, 'span', 'mj-inbox-views-active-dot');
      dot.title = 'Active in Inbox';
      dot.setAttribute('aria-hidden', 'true');
      dot.dataset['testid'] = `inbox-custom-view-active-dot-${view.ID}`;
      const srStatus = CreateEl(doc, 'span', 'mj-inbox-sr-only', ' (Active in Inbox)');
      titleRow.append(dot, srStatus);
    }

    const metaRow = CreateEl(doc, 'span', 'mj-inbox-views-saved-meta-row');
    const badge = CreateEl(doc, 'span', 'mj-inbox-views-type-badge');
    badge.dataset['kind'] = summary.BadgeKind;
    if (summary.BadgeKind === 'smart' || summary.BadgeKind === 'both') {
      const bIcon = CreateEl(doc, 'i', 'fa-solid fa-wand-magic-sparkles');
      bIcon.setAttribute('aria-hidden', 'true');
      badge.appendChild(bIcon);
    }
    badge.appendChild(doc.createTextNode(summary.BadgeLabel));
    metaRow.appendChild(badge);
    if (summary.SummaryLine) {
      metaRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-views-saved-caption', summary.SummaryLine));
    }

    info.append(titleRow, metaRow);
    selectBtn.append(iconBadge, info);
    this.listeners.Add(selectBtn, 'click', () => {
      this.errorMessage = null;
      this.pendingDeleteView = null;
      this.loadDraftFromView(view);
      this.resetEditorScrollAfterRender = true;
      this.Render();
    });

    const quickActions = CreateEl(doc, 'div', 'mj-inbox-views-saved-quick-actions');
    const openBtn = CreateInboxIconButton(
      doc,
      'fa-solid fa-arrow-up-right-from-square',
      `Open ${view.Name}`,
      `inbox-custom-view-open-${view.ID}`,
    );
    openBtn.classList.add('mj-inbox-views-quick-btn');
    this.listeners.Add(openBtn, 'click', () => {
      this.options.OnSelectUserView?.(view);
      this.Close();
    });

    const isUnrepresentable = this.isViewUnrepresentable(view);
    const dupBtn = CreateInboxIconButton(
      doc,
      'fa-regular fa-copy',
      isUnrepresentable
        ? `Cannot duplicate ${view.Name}: uses a legacy custom SQL filter`
        : `Duplicate ${view.Name}`,
      `inbox-custom-view-duplicate-${view.ID}`,
    );
    dupBtn.classList.add('mj-inbox-views-quick-btn');
    dupBtn.disabled = isUnrepresentable;
    this.listeners.Add(dupBtn, 'click', () => {
      this.duplicateViewIntoDraft(view, allCustomViews);
    });

    quickActions.append(openBtn, dupBtn);

    if (view.CanEdit && this.options.OnDeleteUserView) {
      const delBtn = CreateInboxIconButton(
        doc,
        'fa-regular fa-trash-can',
        `Delete ${view.Name}`,
        `inbox-custom-view-delete-${view.ID}`,
      );
      delBtn.classList.add('mj-inbox-views-quick-btn', 'mj-inbox-views-quick-btn-danger');
      this.listeners.Add(delBtn, 'click', () => {
        this.requestDeleteConfirmation(view.ID, view.Name, `inbox-custom-view-delete-${view.ID}`);
      });
      quickActions.appendChild(delBtn);
    }

    card.append(selectBtn, quickActions);
    return card;
  }

  private buildEditorPane(
    doc: Document,
    customViews: ReadonlyArray<InboxUserViewModel>,
  ): HTMLElement {
    const pane = CreateEl(doc, 'section', 'mj-inbox-views-editor-pane');
    pane.setAttribute('aria-label', this.editingViewId ? 'Edit Custom View' : 'Create Custom View');
    pane.dataset['testid'] = 'inbox-custom-views-editor';

    const editingView = this.editingViewId
      ? customViews.find((v) => InboxIdsEqual(v.ID, this.editingViewId)) ?? null
      : null;

    pane.append(
      this.buildEditorBar(doc, editingView, customViews),
      this.buildIdentitySection(doc),
    );

    if (this.editingHasUnstructuredWhere) {
      pane.appendChild(this.buildLegacySqlWarning(doc));
    }

    pane.appendChild(this.buildFilterModeBar(doc));

    if (this.draftFilterMode === 'smart' || this.draftFilterMode === 'both') {
      pane.appendChild(this.buildSmartFilterCard(doc));
    }
    if (this.draftFilterMode === 'rules' || this.draftFilterMode === 'both') {
      pane.appendChild(this.buildStructuredRulesCard(doc));
    }

    pane.appendChild(this.buildSortCard(doc));

    if (this.errorMessage) {
      const err = CreateEl(doc, 'div', 'mj-inbox-error-banner', this.errorMessage);
      err.setAttribute('role', 'alert');
      err.dataset['testid'] = 'inbox-custom-view-error';
      pane.appendChild(err);
    }

    return pane;
  }

  private buildEditorBar(
    doc: Document,
    editingView: InboxUserViewModel | null,
    allCustomViews: ReadonlyArray<InboxUserViewModel>,
  ): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-views-editor-bar');
    const left = CreateEl(doc, 'div', 'mj-inbox-views-editor-bar-left');
    const heading = CreateEl(
      doc,
      'h3',
      'mj-inbox-views-editor-heading',
      editingView ? 'Edit View' : 'New View',
    );
    left.appendChild(heading);

    if (editingView && !editingView.CanEdit) {
      left.appendChild(CreateEl(doc, 'span', 'mj-inbox-pill', 'Read-only shared view'));
    }

    const right = CreateEl(doc, 'div', 'mj-inbox-views-editor-bar-actions');
    if (editingView) {
      if (!editingView.CanEdit && !this.isViewUnrepresentable(editingView)) {
        const dupBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Duplicate as Mine', 'inbox-custom-view-editor-duplicate');
        this.listeners.Add(dupBtn, 'click', () => {
          this.duplicateViewIntoDraft(editingView, allCustomViews);
        });
        right.appendChild(dupBtn);
      }
      const openBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', '', 'inbox-custom-view-editor-open');
      const icon = CreateEl(doc, 'i', 'fa-solid fa-arrow-up-right-from-square');
      icon.setAttribute('aria-hidden', 'true');
      openBtn.append(icon, doc.createTextNode('Open in Inbox'));
      this.listeners.Add(openBtn, 'click', () => {
        this.options.OnSelectUserView?.(editingView);
        this.Close();
      });
      right.appendChild(openBtn);
    }

    bar.append(left, right);
    return bar;
  }

  private buildIdentitySection(doc: Document): HTMLElement {
    const grid = CreateEl(doc, 'div', 'mj-inbox-views-identity-grid');
    const readOnly = Boolean(this.editingViewId && !this.editingViewCanEdit);

    const nameField = CreateEl(doc, 'div', 'mj-inbox-field');
    const nameId = `${this.idPrefix}-name`;
    const nameLabel = doc.createElement('label');
    nameLabel.htmlFor = nameId;
    nameLabel.className = 'mj-inbox-views-field-label';
    nameLabel.textContent = 'View Name';
    const nameInput = doc.createElement('input');
    nameInput.id = nameId;
    nameInput.type = 'text';
    nameInput.required = true;
    nameInput.disabled = readOnly;
    nameInput.className = 'mj-inbox-input';
    nameInput.dataset['testid'] = 'inbox-custom-view-name';
    nameInput.placeholder = 'e.g., Urgent Executive Replies';
    nameInput.value = this.draftName;
    this.listeners.Add(nameInput, 'input', () => {
      this.draftName = nameInput.value;
      if (this.errorMessage) {
        this.errorMessage = null;
        this.clearErrorBannerInPlace();
      }
    });
    nameField.append(nameLabel, nameInput);

    const descField = CreateEl(doc, 'div', 'mj-inbox-field');
    const descId = `${this.idPrefix}-desc`;
    const descLabel = doc.createElement('label');
    descLabel.htmlFor = descId;
    descLabel.className = 'mj-inbox-views-field-label';
    descLabel.textContent = 'Description';
    const optTag = CreateEl(doc, 'span', 'mj-inbox-views-optional-tag', 'optional');
    descLabel.appendChild(optTag);
    const descInput = doc.createElement('input');
    descInput.id = descId;
    descInput.type = 'text';
    descInput.disabled = readOnly;
    descInput.className = 'mj-inbox-input';
    descInput.dataset['testid'] = 'inbox-custom-view-desc';
    descInput.placeholder = 'Short note about what this view tracks';
    descInput.value = this.draftDescription;
    this.listeners.Add(descInput, 'input', () => {
      this.draftDescription = descInput.value;
    });
    descField.append(descLabel, descInput);

    grid.append(nameField, descField);
    return grid;
  }

  private buildLegacySqlWarning(doc: Document): HTMLElement {
    const legacyBox = CreateEl(doc, 'div', 'mj-inbox-views-legacy-warning');
    legacyBox.dataset['testid'] = 'inbox-custom-view-legacy-warning';

    const icon = CreateEl(doc, 'i', 'fa-solid fa-triangle-exclamation mj-inbox-views-legacy-icon');
    icon.setAttribute('aria-hidden', 'true');

    const body = CreateEl(doc, 'div', 'mj-inbox-views-legacy-body');
    body.appendChild(
      CreateEl(
        doc,
        'div',
        'mj-inbox-views-legacy-text',
        'This view has a legacy custom filter that is not represented in the visual rule builder. Confirm below before replacing it.',
      ),
    );
    const legacyLabel = doc.createElement('label');
    legacyLabel.className = 'mj-inbox-views-checkbox-label';
    const legacyChk = doc.createElement('input');
    legacyChk.type = 'checkbox';
    legacyChk.checked = this.replaceUnstructuredFilter;
    legacyChk.dataset['testid'] = 'inbox-custom-view-replace-legacy-checkbox';
    this.listeners.Add(legacyChk, 'change', () => {
      this.replaceUnstructuredFilter = legacyChk.checked;
      this.errorMessage = null;
      this.Render();
    });
    legacyLabel.append(legacyChk, doc.createTextNode('Replace existing legacy SQL filter'));
    body.appendChild(legacyLabel);

    legacyBox.append(icon, body);
    return legacyBox;
  }

  private buildFilterModeBar(doc: Document): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-views-mode-bar');
    row.appendChild(CreateEl(doc, 'span', 'mj-inbox-views-mode-label', 'Filter Mode'));

    const segmented = CreateEl(doc, 'div', 'mj-inbox-views-segmented');
    segmented.setAttribute('role', 'group');
    segmented.setAttribute('aria-label', 'Filter mode');
    segmented.dataset['testid'] = 'inbox-custom-view-filter-mode';

    const modes: ReadonlyArray<{ Key: InboxViewFilterMode; Label: string; Icon: string }> = [
      { Key: 'smart', Label: 'Smart Filter', Icon: 'fa-solid fa-wand-magic-sparkles' },
      { Key: 'rules', Label: 'Filter Rules', Icon: 'fa-solid fa-filter' },
      { Key: 'both', Label: 'Smart + Rules', Icon: 'fa-solid fa-sliders' },
    ];

    for (const m of modes) {
      const btn = CreateBtn(
        doc,
        'mj-inbox-views-seg-btn',
        '',
        `inbox-custom-view-mode-${m.Key}`,
      );
      const isSelected = this.draftFilterMode === m.Key;
      btn.setAttribute('aria-pressed', String(isSelected));
      const icon = CreateEl(doc, 'i', m.Icon);
      icon.setAttribute('aria-hidden', 'true');
      btn.append(icon, doc.createTextNode(m.Label));
      this.listeners.Add(btn, 'click', () => this.switchFilterMode(m.Key));
      segmented.appendChild(btn);
    }

    row.appendChild(segmented);
    return row;
  }

  private switchFilterMode(nextMode: InboxViewFilterMode): void {
    if (this.draftFilterMode === nextMode) return;
    this.draftFilterMode = nextMode;
    this.errorMessage = null;
    if (nextMode === 'smart') {
      this.draftSmartFilterEnabled = true;
    } else if (nextMode === 'rules') {
      this.draftSmartFilterEnabled = false;
      if (this.draftRules.length === 0 && !this.editingHasUnstructuredWhere) {
        this.draftRules = [{ Field: 'NeedsReply', Operator: 'eq', Value: true }];
      }
    } else {
      this.draftSmartFilterEnabled = this.draftSmartFilterPrompt.trim().length > 0;
    }
    this.Render();
  }

  private buildSmartFilterCard(doc: Document): HTMLElement {
    const readOnly = Boolean(this.editingViewId && !this.editingViewCanEdit);
    const card = CreateEl(doc, 'div', 'mj-inbox-views-section mj-inbox-views-smart-card');
    card.dataset['testid'] = 'inbox-custom-view-smart-card';

    const preview = ParseInboxSmartFilterPreview(this.draftSmartFilterPrompt);

    const head = CreateEl(doc, 'div', 'mj-inbox-views-section-head');
    const titleWrap = CreateEl(doc, 'div', 'mj-inbox-views-section-title-group');
    const sparkIcon = CreateEl(doc, 'i', 'fa-solid fa-wand-magic-sparkles mj-inbox-views-smart-icon');
    sparkIcon.setAttribute('aria-hidden', 'true');
    const promptId = `${this.idPrefix}-smart-prompt`;
    const titleLabel = doc.createElement('label');
    titleLabel.htmlFor = promptId;
    titleLabel.className = 'mj-inbox-views-section-title';
    titleLabel.textContent = 'Smart Filter';
    const aiPill = CreateEl(doc, 'span', 'mj-inbox-views-ai-pill', 'AI');
    titleWrap.append(sparkIcon, titleLabel, aiPill);

    const statusBadge = CreateEl(doc, 'span', 'mj-inbox-views-smart-status');
    statusBadge.dataset['testid'] = 'inbox-custom-view-smart-status';
    this.applySmartStatusBadge(statusBadge, preview);
    head.append(titleWrap, statusBadge);
    card.appendChild(head);

    const promptInput = doc.createElement('textarea');
    promptInput.id = promptId;
    promptInput.className = 'mj-inbox-views-smart-textarea';
    promptInput.rows = 2;
    promptInput.disabled = readOnly;
    promptInput.dataset['testid'] = 'inbox-custom-view-smart-prompt';
    promptInput.placeholder =
      'Describe the threads you want in this view — e.g., urgent external threads that need reply';
    promptInput.value = this.draftSmartFilterPrompt;

    const previewHost = CreateEl(doc, 'div', 'mj-inbox-views-smart-preview');
    previewHost.setAttribute('aria-live', 'polite');
    previewHost.setAttribute('aria-atomic', 'true');
    previewHost.dataset['testid'] = 'inbox-custom-view-smart-preview';
    this.populateSmartPreviewEl(doc, previewHost, preview);

    this.listeners.Add(promptInput, 'input', () => {
      this.draftSmartFilterPrompt = promptInput.value;
      this.draftSmartFilterEnabled =
        this.draftFilterMode === 'smart' || this.draftSmartFilterPrompt.trim().length > 0;
      const nextPreview = ParseInboxSmartFilterPreview(this.draftSmartFilterPrompt);
      this.applySmartStatusBadge(statusBadge, nextPreview);
      this.populateSmartPreviewEl(doc, previewHost, nextPreview);
      if (this.errorMessage) {
        this.errorMessage = null;
        this.clearErrorBannerInPlace();
      }
    });

    card.appendChild(promptInput);
    card.appendChild(this.buildSmartStarterChips(doc, readOnly));
    card.appendChild(previewHost);
    return card;
  }

  private applySmartStatusBadge(badge: HTMLElement, preview: InboxSmartFilterPreviewResult): void {
    if (preview.IsEmpty) {
      badge.dataset['state'] = 'idle';
      badge.textContent = this.draftFilterMode === 'smart' ? 'Required' : 'Optional';
    } else if (preview.IsValid) {
      badge.dataset['state'] = 'valid';
      badge.textContent = 'Ready';
    } else {
      badge.dataset['state'] = 'hint';
      badge.textContent = 'Needs adjustment';
    }
  }

  private populateSmartPreviewEl(
    doc: Document,
    host: HTMLElement,
    preview: InboxSmartFilterPreviewResult,
  ): void {
    ClearEl(host);
    if (preview.IsEmpty) {
      host.dataset['state'] = 'empty';
      host.appendChild(
        CreateEl(
          doc,
          'span',
          'mj-inbox-views-smart-hint',
          'Keywords: urgent, high, unread, needs reply, starred, external, internal, open, snoozed, archived, subject contains "..."',
        ),
      );
      return;
    }

    if (!preview.IsValid) {
      host.dataset['state'] = 'hint';
      const icon = CreateEl(doc, 'i', 'fa-solid fa-circle-info');
      icon.setAttribute('aria-hidden', 'true');
      host.append(icon, CreateEl(doc, 'span', 'mj-inbox-views-smart-hint-warn', preview.HintMessage ?? ''));
      return;
    }

    host.dataset['state'] = 'valid';
    const label = CreateEl(doc, 'span', 'mj-inbox-views-smart-preview-label', 'Matches:');
    const chips = CreateEl(doc, 'div', 'mj-inbox-views-smart-preview-tokens');
    for (const tok of preview.Tokens) {
      if (tok.Kind === 'operator') {
        chips.appendChild(CreateEl(doc, 'span', 'mj-inbox-views-preview-op', tok.Text));
      } else {
        const pill = CreateEl(doc, 'span', 'mj-inbox-views-preview-token');
        pill.append(
          CreateEl(doc, 'span', 'mj-inbox-views-preview-field', tok.FieldLabel),
          doc.createTextNode(` ${tok.OperatorLabel} `),
          CreateEl(doc, 'strong', undefined, tok.ValueLabel),
        );
        chips.appendChild(pill);
      }
    }
    host.append(label, chips);
  }

  private buildSmartStarterChips(doc: Document, readOnly: boolean): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-views-starter-row');
    wrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-views-starter-label', 'Starters:'));
    const list = CreateEl(doc, 'div', 'mj-inbox-views-starter-chips');
    for (const starter of INBOX_VIEW_SMART_STARTERS) {
      const chip = CreateBtn(
        doc,
        'mj-inbox-views-starter-chip',
        '',
        `inbox-custom-view-starter-${starter.ID}`,
      );
      chip.disabled = readOnly;
      chip.title = starter.Description;
      const icon = CreateEl(doc, 'i', starter.IconClass);
      icon.setAttribute('aria-hidden', 'true');
      chip.append(icon, doc.createTextNode(starter.ChipLabel));
      this.listeners.Add(chip, 'click', () => this.applyStarterTemplate(starter.ID));
      list.appendChild(chip);
    }
    wrap.appendChild(list);
    return wrap;
  }

  private applyStarterTemplate(starterID: string): void {
    const template = BuildInboxViewStarterDraft(starterID);
    if (!template) return;
    this.errorMessage = null;
    if (!this.editingViewId || !this.draftName.trim()) {
      this.draftName = template.Name;
    }
    if (!this.editingViewId || !this.draftDescription.trim()) {
      this.draftDescription = template.Description;
    }
    this.draftFilterMode = template.FilterMode;
    this.draftSmartFilterEnabled = template.SmartFilterPrompt.length > 0;
    this.draftSmartFilterPrompt = template.SmartFilterPrompt;
    this.draftLogic = template.Logic;
    this.draftRules = template.Rules.map((r) => ({ ...r }));
    this.draftSortField = template.SortField;
    this.draftSortDir = template.SortDir;
    this.Render();
  }

  private buildStructuredRulesCard(doc: Document): HTMLElement {
    const readOnly = Boolean(this.editingViewId && !this.editingViewCanEdit);
    const card = CreateEl(doc, 'div', 'mj-inbox-views-section mj-inbox-views-rules-card');
    card.dataset['testid'] = 'inbox-custom-view-rules-card';

    const head = CreateEl(doc, 'div', 'mj-inbox-views-section-head');
    const titleWrap = CreateEl(doc, 'div', 'mj-inbox-views-section-title-group');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-filter mj-inbox-views-section-icon');
    icon.setAttribute('aria-hidden', 'true');
    titleWrap.append(
      icon,
      CreateEl(doc, 'span', 'mj-inbox-views-section-title', 'Filter Rules'),
      CreateEl(doc, 'span', 'mj-inbox-pill', String(this.draftRules.length)),
    );

    const logicGroup = CreateEl(doc, 'div', 'mj-inbox-views-segmented mj-inbox-views-segmented-sm');
    logicGroup.setAttribute('role', 'group');
    logicGroup.setAttribute('aria-label', 'Rule match logic');
    logicGroup.dataset['testid'] = 'inbox-custom-view-logic';
    logicGroup.dataset['logic'] = this.draftLogic;

    for (const opt of [
      { Value: 'and' as const, Label: 'Match ALL (AND)' },
      { Value: 'or' as const, Label: 'Match ANY (OR)' },
    ]) {
      const btn = CreateBtn(
        doc,
        'mj-inbox-views-seg-btn',
        opt.Label,
        `inbox-custom-view-logic-${opt.Value}`,
      );
      btn.disabled = readOnly;
      btn.setAttribute('aria-pressed', String(this.draftLogic === opt.Value));
      this.listeners.Add(btn, 'click', () => {
        if (this.draftLogic === opt.Value) return;
        this.draftLogic = opt.Value;
        this.Render();
      });
      logicGroup.appendChild(btn);
    }

    head.append(titleWrap, logicGroup);
    card.appendChild(head);

    // Optional datalist for TriageCategory autocomplete
    const categories = this.options.Categories ?? [];
    const catListId = `${this.idPrefix}-categories`;
    if (categories.length > 0) {
      const dl = doc.createElement('datalist');
      dl.id = catListId;
      for (const cat of categories) {
        const opt = doc.createElement('option');
        opt.value = cat.Name;
        dl.appendChild(opt);
      }
      card.appendChild(dl);
    }

    const rulesWrap = CreateEl(doc, 'div', 'mj-inbox-views-rules');
    if (this.draftRules.length === 0) {
      rulesWrap.appendChild(
        CreateEl(
          doc,
          'p',
          'mj-inbox-views-rules-empty',
          'No structured rules yet. Add a rule to narrow threads by specific fields.',
        ),
      );
    } else {
      this.draftRules.forEach((rule, idx) => {
        rulesWrap.appendChild(
          this.buildRuleRow(doc, rule, idx, readOnly, categories.length > 0 ? catListId : null),
        );
      });
    }

    const addRuleBtn = CreateBtn(
      doc,
      'mj-inbox-btn-subtle mj-inbox-views-add-rule-btn',
      '',
      'inbox-custom-view-add-rule',
    );
    addRuleBtn.disabled = readOnly;
    const plusIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
    plusIcon.setAttribute('aria-hidden', 'true');
    addRuleBtn.append(plusIcon, doc.createTextNode('Add Filter Rule'));
    this.listeners.Add(addRuleBtn, 'click', () => {
      this.draftRules.push({ Field: 'TriagePriority', Operator: 'eq', Value: 'Urgent' });
      this.errorMessage = null;
      this.Render();
    });

    card.append(rulesWrap, addRuleBtn);
    return card;
  }

  private buildRuleRow(
    doc: Document,
    rule: InboxUserViewFilterRuleModel,
    idx: number,
    readOnly: boolean,
    categoryDatalistId: string | null,
  ): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-views-filter-row');
    row.dataset['testid'] = `inbox-custom-view-rule-row-${idx}`;

    const fieldSel = doc.createElement('select');
    fieldSel.className = 'mj-inbox-select';
    fieldSel.disabled = readOnly;
    fieldSel.setAttribute('aria-label', `Rule ${idx + 1} field`);
    fieldSel.dataset['testid'] = `inbox-custom-view-rule-field-${idx}`;
    for (const f of INBOX_VIEW_FILTER_FIELDS) {
      const o = doc.createElement('option');
      o.value = f.Value;
      o.textContent = f.Label;
      o.selected = rule.Field === f.Value;
      fieldSel.appendChild(o);
    }

    const allowedOps = GetAllowedInboxViewOperators(rule.Field, rule.Operator);
    const effectiveOp = allowedOps.some((op) => op.Value === rule.Operator)
      ? rule.Operator
      : (allowedOps[0]?.Value ?? 'eq');
    if (effectiveOp !== rule.Operator) {
      this.draftRules[idx] = { ...rule, Operator: effectiveOp };
    }

    this.listeners.Add(fieldSel, 'change', () => {
      const prevField = this.draftRules[idx]!.Field;
      const nextField = fieldSel.value;
      const nextAllowed = GetAllowedInboxViewOperators(nextField);
      const curOp = this.draftRules[idx]!.Operator;
      const coercedOp = nextAllowed.some((op) => op.Value === curOp)
        ? curOp
        : (nextAllowed[0]?.Value ?? 'eq');
      const coercedValue = CoerceInboxViewRuleValue(nextField, this.draftRules[idx]!.Value, prevField);
      this.draftRules[idx] = { Field: nextField, Operator: coercedOp, Value: coercedValue };
      this.errorMessage = null;
      this.Render();
    });

    const opSel = doc.createElement('select');
    opSel.className = 'mj-inbox-select';
    opSel.disabled = readOnly;
    opSel.setAttribute('aria-label', `Rule ${idx + 1} operator`);
    opSel.dataset['testid'] = `inbox-custom-view-rule-op-${idx}`;
    for (const op of allowedOps) {
      const o = doc.createElement('option');
      o.value = op.Value;
      o.textContent = op.Label;
      o.selected = effectiveOp === op.Value;
      opSel.appendChild(o);
    }
    this.listeners.Add(opSel, 'change', () => {
      this.draftRules[idx] = {
        ...this.draftRules[idx]!,
        Operator: opSel.value as InboxUserViewFilterOperator,
      };
    });

    const valueControl = this.buildRuleValueControl(
      doc,
      this.draftRules[idx]!,
      idx,
      readOnly,
      categoryDatalistId,
    );

    const removeBtn = CreateInboxIconButton(
      doc,
      'fa-regular fa-trash-can',
      `Remove rule ${idx + 1}`,
      `inbox-custom-view-rule-remove-${idx}`,
    );
    removeBtn.classList.add('mj-inbox-views-rule-remove');
    removeBtn.disabled = readOnly;
    this.listeners.Add(removeBtn, 'click', () => {
      this.draftRules.splice(idx, 1);
      this.errorMessage = null;
      this.Render();
    });

    row.append(fieldSel, opSel, valueControl, removeBtn);
    return row;
  }

  private buildRuleValueControl(
    doc: Document,
    rule: InboxUserViewFilterRuleModel,
    idx: number,
    readOnly: boolean,
    categoryDatalistId: string | null,
  ): HTMLElement {
    const fieldMeta = GetInboxViewFilterFieldMeta(rule.Field);
    const kind = fieldMeta?.Kind ?? 'string';

    if (kind === 'boolean') {
      return this.buildBooleanRuleToggle(doc, rule, idx, readOnly);
    }

    if (kind === 'enum' && fieldMeta?.EnumOptions) {
      const sel = doc.createElement('select');
      sel.className = 'mj-inbox-select';
      sel.disabled = readOnly;
      sel.setAttribute('aria-label', `Rule ${idx + 1} value`);
      sel.dataset['testid'] = `inbox-custom-view-rule-val-${idx}`;
      const curStr = String(rule.Value ?? '');
      const hasKnown = fieldMeta.EnumOptions.some((o) => o.Value === curStr);
      if (curStr && !hasKnown) {
        const customOpt = doc.createElement('option');
        customOpt.value = curStr;
        customOpt.textContent = curStr;
        customOpt.selected = true;
        sel.appendChild(customOpt);
      }
      for (const opt of fieldMeta.EnumOptions) {
        const o = doc.createElement('option');
        o.value = opt.Value;
        o.textContent = opt.Label;
        o.selected = curStr === opt.Value;
        sel.appendChild(o);
      }
      this.listeners.Add(sel, 'change', () => {
        this.draftRules[idx] = { ...this.draftRules[idx]!, Value: sel.value };
      });
      return sel;
    }

    const input = doc.createElement('input');
    input.className = 'mj-inbox-input';
    input.disabled = readOnly;
    input.setAttribute('aria-label', `Rule ${idx + 1} value`);
    input.dataset['testid'] = `inbox-custom-view-rule-val-${idx}`;

    const strVal = String(rule.Value ?? '');
    if (kind === 'number') {
      input.type = 'number';
      input.min = '0';
      input.inputMode = 'numeric';
      input.placeholder = fieldMeta?.Placeholder ?? 'Number';
      input.value = strVal;
      this.listeners.Add(input, 'input', () => {
        const trimmed = input.value.trim();
        this.draftRules[idx] = {
          ...this.draftRules[idx]!,
          Value: trimmed === '' ? '' : Number(trimmed),
        };
      });
      return input;
    }

    if (kind === 'date') {
      const useNativeDate = strVal === '' || ISO_DATE_ONLY_RE.test(strVal);
      input.type = useNativeDate ? 'date' : 'text';
      input.placeholder = fieldMeta?.Placeholder ?? 'YYYY-MM-DD';
      input.value = strVal;
      this.listeners.Add(input, 'input', () => {
        this.draftRules[idx] = { ...this.draftRules[idx]!, Value: input.value };
      });
      return input;
    }

    input.type = 'text';
    input.placeholder = fieldMeta?.Placeholder ?? 'Value';
    input.value = strVal;
    if (rule.Field === 'TriageCategory' && categoryDatalistId) {
      input.setAttribute('list', categoryDatalistId);
    }
    this.listeners.Add(input, 'input', () => {
      this.draftRules[idx] = { ...this.draftRules[idx]!, Value: input.value };
    });
    return input;
  }

  private buildBooleanRuleToggle(
    doc: Document,
    rule: InboxUserViewFilterRuleModel,
    idx: number,
    readOnly: boolean,
  ): HTMLElement {
    const isYes = ParseInboxViewBooleanValue(rule.Value);
    const group = CreateEl(doc, 'div', 'mj-inbox-views-bool-toggle');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `Rule ${idx + 1} boolean value`);
    group.dataset['testid'] = `inbox-custom-view-rule-val-${idx}`;
    group.dataset['value'] = String(isYes);

    const yesBtn = CreateBtn(
      doc,
      'mj-inbox-views-bool-btn',
      'Yes',
      `inbox-custom-view-rule-val-${idx}-true`,
    );
    yesBtn.disabled = readOnly;
    yesBtn.setAttribute('aria-pressed', String(isYes));
    this.listeners.Add(yesBtn, 'click', () => {
      this.draftRules[idx] = { ...this.draftRules[idx]!, Value: true };
      this.Render();
    });

    const noBtn = CreateBtn(
      doc,
      'mj-inbox-views-bool-btn',
      'No',
      `inbox-custom-view-rule-val-${idx}-false`,
    );
    noBtn.disabled = readOnly;
    noBtn.setAttribute('aria-pressed', String(!isYes));
    this.listeners.Add(noBtn, 'click', () => {
      this.draftRules[idx] = { ...this.draftRules[idx]!, Value: false };
      this.Render();
    });

    group.append(yesBtn, noBtn);
    return group;
  }

  private buildSortCard(doc: Document): HTMLElement {
    const readOnly = Boolean(this.editingViewId && !this.editingViewCanEdit);
    const card = CreateEl(doc, 'div', 'mj-inbox-views-section mj-inbox-views-sort-card');

    const sortRow = CreateEl(doc, 'div', 'mj-inbox-views-sort-row');
    const sortId = `${this.idPrefix}-sort-field`;
    const sortLabelWrap = CreateEl(doc, 'div', 'mj-inbox-views-section-title-group');
    const sortIcon = CreateEl(doc, 'i', 'fa-solid fa-arrow-down-wide-short mj-inbox-views-section-icon');
    sortIcon.setAttribute('aria-hidden', 'true');
    const sortLabel = doc.createElement('label');
    sortLabel.htmlFor = sortId;
    sortLabel.className = 'mj-inbox-views-section-title';
    sortLabel.textContent = 'Sort By';
    sortLabelWrap.append(sortIcon, sortLabel);

    const sortFieldSel = doc.createElement('select');
    sortFieldSel.id = sortId;
    sortFieldSel.className = 'mj-inbox-select mj-inbox-views-sort-select';
    sortFieldSel.disabled = readOnly;
    sortFieldSel.dataset['testid'] = 'inbox-custom-view-sort-field';
    const hasKnownSortField = INBOX_VIEW_SORT_FIELDS.some(
      (s) => s.Value.toLowerCase() === this.draftSortField.toLowerCase(),
    );
    if (this.draftSortField && !hasKnownSortField) {
      const customSortOpt = doc.createElement('option');
      customSortOpt.value = this.draftSortField;
      customSortOpt.textContent =
        GetInboxViewFilterFieldMeta(this.draftSortField)?.Label ?? this.draftSortField;
      customSortOpt.selected = true;
      sortFieldSel.appendChild(customSortOpt);
    }
    for (const s of INBOX_VIEW_SORT_FIELDS) {
      const o = doc.createElement('option');
      o.value = s.Value;
      o.textContent = s.Label;
      o.selected = this.draftSortField.toLowerCase() === s.Value.toLowerCase();
      sortFieldSel.appendChild(o);
    }
    this.listeners.Add(sortFieldSel, 'change', () => {
      this.draftSortField = sortFieldSel.value;
      this.Render();
    });

    const dirLabels = GetInboxViewSortDirectionLabels(this.draftSortField);
    const dirGroup = CreateEl(doc, 'div', 'mj-inbox-views-segmented mj-inbox-views-segmented-sm');
    dirGroup.setAttribute('role', 'group');
    dirGroup.setAttribute('aria-label', 'Sort direction');
    dirGroup.dataset['testid'] = 'inbox-custom-view-sort-dir';
    dirGroup.dataset['direction'] = this.draftSortDir;

    const descBtn = CreateBtn(
      doc,
      'mj-inbox-views-seg-btn',
      dirLabels.DescLabel,
      'inbox-custom-view-sort-dir-desc',
    );
    descBtn.disabled = readOnly;
    descBtn.setAttribute('aria-pressed', String(this.draftSortDir === 'desc'));
    this.listeners.Add(descBtn, 'click', () => {
      if (this.draftSortDir === 'desc') return;
      this.draftSortDir = 'desc';
      this.Render();
    });

    const ascBtn = CreateBtn(
      doc,
      'mj-inbox-views-seg-btn',
      dirLabels.AscLabel,
      'inbox-custom-view-sort-dir-asc',
    );
    ascBtn.disabled = readOnly;
    ascBtn.setAttribute('aria-pressed', String(this.draftSortDir === 'asc'));
    this.listeners.Add(ascBtn, 'click', () => {
      if (this.draftSortDir === 'asc') return;
      this.draftSortDir = 'asc';
      this.Render();
    });

    dirGroup.append(descBtn, ascBtn);
    sortRow.append(sortLabelWrap, sortFieldSel, dirGroup);
    card.appendChild(sortRow);
    return card;
  }

  private buildFooter(doc: Document): HTMLElement {
    const footer = CreateEl(doc, 'footer', 'mj-inbox-modal-footer mj-inbox-views-footer');

    if (this.pendingDeleteView) {
      return this.buildDeleteConfirmFooter(doc, footer, this.pendingDeleteView);
    }

    const primaryActions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
    const readOnly = Boolean(this.editingViewId && !this.editingViewCanEdit);
    // MJ Convention: Primary action MUST ALWAYS be leftmost, followed by Cancel.
    const saveBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      this.isSaving ? 'Saving...' : this.editingViewId ? 'Save Changes' : 'Create View',
      'inbox-custom-view-save',
    );
    saveBtn.disabled = this.isSaving || !this.options.OnSaveUserView || readOnly;
    if (readOnly) {
      saveBtn.title = 'Shared views owned by another user are read-only. Duplicate to create your own editable view.';
    }
    this.listeners.Add(saveBtn, 'click', () => {
      void this.handleSave();
    });

    const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Cancel', 'inbox-custom-view-cancel');
    this.listeners.Add(cancelBtn, 'click', () => this.Close());

    primaryActions.append(saveBtn, cancelBtn);
    footer.appendChild(primaryActions);

    if (this.editingViewId && this.editingViewCanEdit && this.options.OnDeleteUserView) {
      const rightGroup = CreateEl(doc, 'div', 'mj-inbox-views-footer-right');
      const deleteBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle mj-inbox-btn-danger',
        '',
        'inbox-custom-view-footer-delete',
      );
      deleteBtn.disabled = this.isSaving;
      const trashIcon = CreateEl(doc, 'i', 'fa-regular fa-trash-can');
      trashIcon.setAttribute('aria-hidden', 'true');
      deleteBtn.append(trashIcon, doc.createTextNode('Delete View'));
      const deleteId = this.editingViewId;
      const storedView = this.options.Views.find((v) => InboxIdsEqual(v.ID, deleteId));
      const deleteName = storedView?.Name?.trim() || this.draftName.trim() || 'this view';
      this.listeners.Add(deleteBtn, 'click', () => {
        this.requestDeleteConfirmation(deleteId, deleteName, 'inbox-custom-view-footer-delete');
      });
      rightGroup.appendChild(deleteBtn);
      footer.appendChild(rightGroup);
    }

    return footer;
  }

  private buildDeleteConfirmFooter(
    doc: Document,
    footer: HTMLElement,
    target: { ID: string; Name: string; ReturnFocusTestId: string },
  ): HTMLElement {
    footer.dataset['testid'] = 'inbox-custom-view-delete-confirm';
    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');

    // MJ Convention: Confirm/Destructive action LEFT, Cancel RIGHT.
    const confirmBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary mj-inbox-btn-danger-solid',
      this.isSaving ? 'Deleting...' : 'Delete View',
      'inbox-custom-view-confirm-delete',
    );
    confirmBtn.disabled = this.isSaving;
    this.listeners.Add(confirmBtn, 'click', () => {
      void this.handleDelete(target.ID);
    });

    const cancelBtn = CreateBtn(
      doc,
      'mj-inbox-btn-secondary',
      'Cancel',
      'inbox-custom-view-cancel-delete',
    );
    cancelBtn.disabled = this.isSaving;
    this.listeners.Add(cancelBtn, 'click', () => {
      this.focusTargetTestIdAfterRender = target.ReturnFocusTestId;
      this.pendingDeleteView = null;
      this.Render();
    });

    actions.append(confirmBtn, cancelBtn);
    const prompt = CreateEl(
      doc,
      'span',
      'mj-inbox-views-delete-prompt',
      `Delete "${target.Name}"? This cannot be undone.`,
    );
    prompt.setAttribute('role', 'alert');
    footer.append(actions, prompt);
    return footer;
  }

  private requestDeleteConfirmation(
    viewId: string,
    viewName: string,
    returnFocusTestId: string,
  ): void {
    if (!this.options.OnDeleteUserView || this.isSaving) return;
    this.pendingDeleteView = { ID: viewId, Name: viewName, ReturnFocusTestId: returnFocusTestId };
    this.focusTargetTestIdAfterRender = 'inbox-custom-view-cancel-delete';
    this.Render();
  }

  private isViewUnrepresentable(view: InboxUserViewModel): boolean {
    const parsed = this.parseFilterStateFromView(view);
    if (parsed.HasUnrepresentableRule) return true;
    if (view.HasUnstructuredWhereClause !== undefined) {
      return Boolean(view.HasUnstructuredWhereClause);
    }
    const rawWhere = (view.WhereClause ?? '').trim();
    const meaningfulRules = parsed.Rules.filter((r) => r.Field.trim().toLowerCase() !== 'deletionstate');
    return (
      meaningfulRules.length === 0 &&
      !view.SmartFilterEnabled &&
      rawWhere.length > 0 &&
      !/^DeletionState\s*=\s*'Active'$/i.test(rawWhere)
    );
  }

  private clearErrorBannerInPlace(): void {
    const existing = this.container?.querySelector('[data-testid="inbox-custom-view-error"]');
    existing?.remove();
  }

  private duplicateViewIntoDraft(
    view: InboxUserViewModel,
    allCustomViews: ReadonlyArray<InboxUserViewModel>,
  ): void {
    if (this.isViewUnrepresentable(view)) {
      this.errorMessage =
        'Views with a legacy custom SQL filter cannot be duplicated in the visual builder.';
      this.Render();
      return;
    }
    this.errorMessage = null;
    this.pendingDeleteView = null;
    this.loadDraftFromView(view);
    this.editingViewId = null;
    this.editingViewCanEdit = true;
    this.editingHasUnstructuredWhere = false;
    this.replaceUnstructuredFilter = false;
    this.draftName = BuildDuplicateInboxViewName(
      view.Name,
      allCustomViews.map((v) => v.Name),
    );
    this.focusTargetTestIdAfterRender = 'inbox-custom-view-name';
    this.resetEditorScrollAfterRender = true;
    this.Render();
  }

  private loadDraftFromView(view: InboxUserViewModel | null): void {
    if (!view) {
      this.editingViewId = null;
      this.editingViewCanEdit = true;
      this.editingHasUnstructuredWhere = false;
      this.replaceUnstructuredFilter = false;
      this.draftName = '';
      this.draftDescription = '';
      this.draftFilterMode = 'both';
      this.draftLogic = 'and';
      this.draftRules = [{ Field: 'NeedsReply', Operator: 'eq', Value: true }];
      this.draftSmartFilterEnabled = false;
      this.draftSmartFilterPrompt = '';
      this.draftSortField = 'LastMessageAt';
      this.draftSortDir = 'desc';
      this.draftSecondarySortItems = [];
      return;
    }

    this.editingViewId = view.ID;
    this.editingViewCanEdit = Boolean(view.CanEdit);
    this.draftName = view.Name;
    this.draftDescription = view.Description ?? '';
    this.draftSmartFilterEnabled = Boolean(view.SmartFilterEnabled);
    this.draftSmartFilterPrompt = view.SmartFilterPrompt ?? '';

    const parsedFilter = this.parseFilterStateFromView(view);
    this.draftLogic = parsedFilter.Logic;
    this.draftRules = parsedFilter.Rules;

    const rawWhere = (view.WhereClause ?? '').trim();
    const meaningfulRules = this.draftRules.filter((r) => r.Field.trim().toLowerCase() !== 'deletionstate');
    this.editingHasUnstructuredWhere =
      parsedFilter.HasUnrepresentableRule ||
      (view.HasUnstructuredWhereClause !== undefined
        ? Boolean(view.HasUnstructuredWhereClause)
        : meaningfulRules.length === 0 &&
          rawWhere.length > 0 &&
          !/^DeletionState\s*=\s*'Active'$/i.test(rawWhere));
    this.replaceUnstructuredFilter = false;

    if (this.draftSmartFilterEnabled && this.draftRules.length > 0) {
      this.draftFilterMode = 'both';
    } else if (this.draftSmartFilterEnabled) {
      this.draftFilterMode = 'smart';
    } else if (this.draftRules.length > 0) {
      this.draftFilterMode = 'rules';
    } else {
      this.draftFilterMode = 'both';
    }

    this.loadSortFromView(view.SortStateJSON);
  }

  private parseFilterStateFromView(view: InboxUserViewModel): {
    Logic: 'and' | 'or';
    Rules: InboxUserViewFilterRuleModel[];
    HasUnrepresentableRule: boolean;
  } {
    let logic: 'and' | 'or' = 'and';
    const rules: InboxUserViewFilterRuleModel[] = [];
    let hasUnrepresentableRule = false;

    if (!view.FilterStateJSON || !view.FilterStateJSON.trim()) {
      return { Logic: logic, Rules: rules, HasUnrepresentableRule: hasUnrepresentableRule };
    }

    try {
      const parsed = JSON.parse(view.FilterStateJSON) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { Logic: logic, Rules: rules, HasUnrepresentableRule: true };
      }
      const rawLogic =
        typeof parsed['logic'] === 'string'
          ? parsed['logic']
          : typeof parsed['Logic'] === 'string'
            ? parsed['Logic']
            : 'and';
      logic = rawLogic.trim().toLowerCase() === 'or' ? 'or' : 'and';
      const rawFilters = Array.isArray(parsed['filters'])
        ? (parsed['filters'] as unknown[])
        : Array.isArray(parsed['Filters'])
          ? (parsed['Filters'] as unknown[])
          : null;
      if (!rawFilters) {
        return { Logic: logic, Rules: rules, HasUnrepresentableRule: true };
      }
      for (const item of rawFilters) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          hasUnrepresentableRule = true;
          continue;
        }
        const f = item as Record<string, unknown>;
        const rawField =
          typeof f['field'] === 'string' ? f['field'] : typeof f['Field'] === 'string' ? f['Field'] : '';
        const rawOp =
          typeof f['operator'] === 'string'
            ? f['operator']
            : typeof f['Operator'] === 'string'
              ? f['Operator']
              : '';
        const opLower = rawOp.trim().toLowerCase() as InboxUserViewFilterOperator;
        const rawVal = 'value' in f ? f['value'] : f['Value'];
        if (rawField.trim().toLowerCase() === 'deletionstate') {
          continue;
        }
        const canonicalField = ResolveCanonicalInboxViewField(rawField);
        if (!canonicalField) {
          hasUnrepresentableRule = true;
          continue;
        }
        if (!IsServerAllowedInboxViewOperator(canonicalField, opLower)) {
          hasUnrepresentableRule = true;
          continue;
        }
        rules.push({
          Field: canonicalField,
          Operator: opLower,
          Value: typeof rawVal === 'boolean' || typeof rawVal === 'number' ? rawVal : String(rawVal ?? ''),
        });
      }
    } catch {
      return { Logic: 'and', Rules: [], HasUnrepresentableRule: true };
    }
    return { Logic: logic, Rules: rules, HasUnrepresentableRule: hasUnrepresentableRule };
  }

  private loadSortFromView(sortStateJson: string | null | undefined): void {
    this.draftSortField = 'LastMessageAt';
    this.draftSortDir = 'desc';
    this.draftSecondarySortItems = [];
    if (!sortStateJson) return;
    try {
      const parsedSort = JSON.parse(sortStateJson) as Array<Record<string, unknown>>;
      if (!Array.isArray(parsedSort) || parsedSort.length === 0) return;
      const readSortItem = (
        item: Record<string, unknown>,
      ): { Field: string; Direction: 'asc' | 'desc' } | null => {
        const f = (
          typeof item['field'] === 'string' ? item['field'] : typeof item['Field'] === 'string' ? item['Field'] : ''
        ).trim();
        if (!f) return null;
        const d =
          typeof item['direction'] === 'string'
            ? item['direction']
            : typeof item['Direction'] === 'string'
              ? item['Direction']
              : 'desc';
        return { Field: f, Direction: d.toLowerCase() === 'asc' ? 'asc' : 'desc' };
      };
      const first = readSortItem(parsedSort[0]!);
      if (first) {
        this.draftSortField = first.Field;
        this.draftSortDir = first.Direction;
      }
      for (let i = 1; i < parsedSort.length; i++) {
        const sec = readSortItem(parsedSort[i]!);
        if (sec) this.draftSecondarySortItems.push(sec);
      }
    } catch {
      // keep default sort
    }
  }

  private async handleSave(): Promise<void> {
    if (!this.options.OnSaveUserView || this.isSaving) return;
    const trimmedName = this.draftName.trim();
    if (!trimmedName) {
      this.errorMessage = 'Please provide a name for the custom view.';
      this.Render();
      return;
    }

    const useSmart =
      this.draftFilterMode === 'smart' ||
      (this.draftFilterMode === 'both' && this.draftSmartFilterPrompt.trim().length > 0);
    const useRules = this.draftFilterMode === 'rules' || this.draftFilterMode === 'both';

    if (this.draftFilterMode === 'smart' && !this.draftSmartFilterPrompt.trim()) {
      this.errorMessage = 'Describe what threads to match in Smart Filter or pick a starter template.';
      this.Render();
      return;
    }

    if (useRules) {
      const hasIncompleteRule = this.draftRules.some(
        (r) => r.Field.trim().length === 0 || String(r.Value ?? '').trim().length === 0,
      );
      if (hasIncompleteRule) {
        this.errorMessage = 'Every filter rule requires a field and a value (or remove incomplete rows).';
        this.Render();
        return;
      }
    }

    if (!this.editingHasUnstructuredWhere && !useSmart && (!useRules || this.draftRules.length === 0)) {
      this.errorMessage = 'Add at least one filter rule or describe a Smart Filter.';
      this.Render();
      return;
    }

    if (this.editingHasUnstructuredWhere && !this.replaceUnstructuredFilter) {
      this.errorMessage =
        'This view has an existing legacy SQL filter. Check "Replace existing legacy SQL filter" and define replacement rules or a Smart Filter before saving.';
      this.Render();
      return;
    }

    this.isSaving = true;
    this.errorMessage = null;
    this.Render();
    try {
      const cleanedRules = useRules
        ? this.draftRules.map((r) => ({
            Field: r.Field.trim(),
            Operator: r.Operator,
            Value: r.Value,
          }))
        : [];
      const res = await this.options.OnSaveUserView({
        ID: this.editingViewId ?? undefined,
        Name: trimmedName,
        Description: this.draftDescription.trim() || undefined,
        FilterSpec: { Logic: this.draftLogic, Filters: cleanedRules },
        SmartFilterEnabled: useSmart,
        SmartFilterPrompt: useSmart ? this.draftSmartFilterPrompt.trim() || undefined : undefined,
        SortItems: [
          { Field: this.draftSortField, Direction: this.draftSortDir },
          ...this.draftSecondarySortItems.filter(
            (s) => s.Field.toLowerCase() !== this.draftSortField.toLowerCase(),
          ),
        ],
        ...(this.editingHasUnstructuredWhere
          ? { ReplaceUnstructuredFilter: this.replaceUnstructuredFilter }
          : {}),
      });
      if (!res.Success) {
        this.errorMessage = res.ErrorMessage ?? 'Unable to save custom view.';
      } else if (res.View) {
        this.options.OnSelectUserView?.(res.View);
        this.Close();
      }
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      this.isSaving = false;
      if (this.isOpen) this.Render();
    }
  }

  private async handleDelete(userViewId: string): Promise<void> {
    if (!this.options.OnDeleteUserView || this.isSaving) return;
    this.isSaving = true;
    this.errorMessage = null;
    this.Render();
    try {
      const res = await this.options.OnDeleteUserView(userViewId);
      if (!res.Success) {
        this.errorMessage = res.ErrorMessage ?? 'Unable to delete custom view.';
      } else {
        this.pendingDeleteView = null;
        if (InboxIdsEqual(this.editingViewId, userViewId)) {
          this.loadDraftFromView(null);
          this.focusTargetTestIdAfterRender = 'inbox-custom-view-name';
        } else {
          this.focusTargetTestIdAfterRender = 'inbox-custom-view-new';
        }
      }
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      this.isSaving = false;
      if (this.isOpen) this.Render();
    }
  }
}
