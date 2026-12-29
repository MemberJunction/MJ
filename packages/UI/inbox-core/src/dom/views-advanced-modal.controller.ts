/**
 * L1 Vanilla DOM modal for "Manage / Create Custom Views" tucked under the Views
 * Advanced menu — backed by native `MJ: User Views` on `MJ: Inbox Threads` while
 * keeping Inbox's calm native thread-list & reading-pane rendering.
 */

import type {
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
  OnSaveUserView?: (request: InboxSaveUserViewRequest) => Promise<InboxSaveUserViewResult>;
  OnDeleteUserView?: (userViewID: string) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnSelectUserView?: (view: InboxUserViewModel) => void;
}

type InboxFilterFieldKind = 'enum' | 'boolean' | 'string' | 'number' | 'date';

// R2-M5: Canonical field definitions matching server INBOX_USER_VIEW_ALLOWED_FIELDS 1:1
// so editing/renaming ANY server-accepted structured predicate preserves exact semantics!
const FILTER_FIELD_OPTIONS: ReadonlyArray<{ Value: string; Label: string; Kind: InboxFilterFieldKind }> = [
  { Value: 'Status', Label: 'Status (Open / Snoozed / Archived)', Kind: 'enum' },
  { Value: 'TriagePriority', Label: 'Priority (Urgent / High / Normal / Low)', Kind: 'enum' },
  { Value: 'PromotionState', Label: 'Promotion State', Kind: 'enum' },
  { Value: 'NeedsReply', Label: 'Needs Reply (true / false)', Kind: 'boolean' },
  { Value: 'IsStarred', Label: 'Starred (true / false)', Kind: 'boolean' },
  { Value: 'IsRead', Label: 'Read (true / false)', Kind: 'boolean' },
  { Value: 'IsArchived', Label: 'Archived (true / false)', Kind: 'boolean' },
  { Value: 'IsExternalAudience', Label: 'External Audience (true / false)', Kind: 'boolean' },
  { Value: 'Subject', Label: 'Subject', Kind: 'string' },
  { Value: 'Snippet', Label: 'Snippet', Kind: 'string' },
  { Value: 'TriageCategory', Label: 'Triage Category', Kind: 'string' },
  { Value: 'UnreadCount', Label: 'Unread Count', Kind: 'number' },
  { Value: 'MessageCount', Label: 'Message Count', Kind: 'number' },
  { Value: 'LastMessageAt', Label: 'Last Activity Date (ISO)', Kind: 'date' },
  { Value: '__mj_CreatedAt', Label: 'Created Date (ISO)', Kind: 'date' },
];

const FILTER_FIELD_ALIASES: ReadonlyMap<string, string> = new Map([
  ['createdat', '__mj_CreatedAt'],
  ['__mj_createdat', '__mj_CreatedAt'],
]);

function resolveCanonicalFilterField(rawField: string): string | null {
  const lower = rawField.trim().toLowerCase();
  if (!lower) return null;
  const alias = FILTER_FIELD_ALIASES.get(lower);
  if (alias) return alias;
  const found = FILTER_FIELD_OPTIONS.find((f) => f.Value.toLowerCase() === lower);
  return found ? found.Value : null;
}

const OPERATORS_BY_FIELD_KIND: Readonly<Record<InboxFilterFieldKind, ReadonlySet<InboxUserViewFilterOperator>>> = {
  enum: new Set<InboxUserViewFilterOperator>(['eq', 'neq']),
  boolean: new Set<InboxUserViewFilterOperator>(['eq', 'neq']),
  string: new Set<InboxUserViewFilterOperator>(['eq', 'neq', 'contains', 'startswith']),
  number: new Set<InboxUserViewFilterOperator>(['eq', 'neq', 'gt', 'lt']),
  date: new Set<InboxUserViewFilterOperator>(['eq', 'neq', 'gt', 'lt']),
};

function allowedOperatorsForField(fieldName: string): ReadonlyArray<{ Value: InboxUserViewFilterOperator; Label: string }> {
  const fieldMeta = FILTER_FIELD_OPTIONS.find((f) => f.Value === fieldName);
  const allowed = OPERATORS_BY_FIELD_KIND[fieldMeta?.Kind ?? 'string'];
  return OPERATOR_OPTIONS.filter((op) => allowed.has(op.Value));
}

const OPERATOR_OPTIONS: ReadonlyArray<{ Value: InboxUserViewFilterOperator; Label: string }> = [
  { Value: 'eq', Label: 'equals' },
  { Value: 'neq', Label: 'does not equal' },
  { Value: 'contains', Label: 'contains' },
  { Value: 'startswith', Label: 'starts with' },
  { Value: 'gt', Label: 'greater than' },
  { Value: 'lt', Label: 'less than' },
];

const SORT_FIELD_OPTIONS: ReadonlyArray<{ Value: string; Label: string }> = [
  { Value: 'LastMessageAt', Label: 'Last Activity' },
  { Value: '__mj_CreatedAt', Label: 'Created Date' },
  { Value: 'Subject', Label: 'Subject' },
  { Value: 'TriagePriority', Label: 'Priority' },
  { Value: 'UnreadCount', Label: 'Unread Count' },
  { Value: 'MessageCount', Label: 'Message Count' },
];

/** L1 Vanilla DOM modal managing user-owned `MJ: User Views` for Inbox. */
// mj-ui-layers-allow: composed internally by MJInboxWorkspaceController (mounted by MJInboxWorkspaceComponent in @memberjunction/ng-inbox)
export class MJInboxUserViewsModalController {
  private container: HTMLElement | null = null;
  private options: InboxUserViewsModalOptions;
  private readonly listeners = new InboxDomListenerBag();
  private isOpen = false;
  private isSaving = false;
  private errorMessage: string | null = null;

  private editingViewId: string | null = null;
  private draftName = '';
  private draftDescription = '';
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
    this.isOpen = true;
    this.errorMessage = null;
    this.loadDraftFromView(viewToEdit ?? null);
    this.Render();
  }

  public Close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.errorMessage = null;
    this.Render();
  }

  public Destroy(): void {
    this.listeners.Clear();
    if (this.container) {
      ClearEl(this.container);
    }
    this.container = null;
  }

  public Render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    ClearEl(this.container);
    if (!this.isOpen) return;

    const doc = this.container.ownerDocument;
    const backdrop = CreateEl(doc, 'div', 'mj-inbox-modal-backdrop');
    backdrop.dataset['open'] = 'true';
    backdrop.dataset['testid'] = 'inbox-views-advanced-modal';

    const dialog = CreateEl(doc, 'div', 'mj-inbox-modal mj-inbox-views-modal');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'Manage Custom Inbox Views');

    const head = CreateEl(doc, 'header', 'mj-inbox-modal-head');
    head.appendChild(CreateEl(doc, 'h3', undefined, 'Custom Inbox Views (MJ: User Views)'));
    const closeBtn = CreateInboxIconButton(doc, 'fa-solid fa-xmark', 'Close custom views dialog', 'inbox-views-modal-close');
    this.listeners.Add(closeBtn, 'click', () => this.Close());
    head.appendChild(closeBtn);
    dialog.appendChild(head);

    const body = CreateEl(doc, 'div', 'mj-inbox-modal-body');

    // Existing custom views list
    const customViews = this.options.Views.filter((v) => v.IsCustom);
    const listSection = CreateEl(doc, 'div', 'mj-inbox-views-saved-list');
    const listTitleRow = CreateEl(doc, 'div', 'mj-inbox-views-section-head');
    listTitleRow.appendChild(CreateEl(doc, 'strong', undefined, `Saved Custom Views (${customViews.length})`));
    const newBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', '+ New View', 'inbox-custom-view-new');
    this.listeners.Add(newBtn, 'click', () => {
      this.loadDraftFromView(null);
      this.Render();
    });
    listTitleRow.appendChild(newBtn);
    listSection.appendChild(listTitleRow);

    if (customViews.length === 0) {
      listSection.appendChild(
        CreateEl(doc, 'p', 'mj-inbox-rail-item-sub', 'No custom views yet. Create one below using filters, Smart Filter, and sort order.'),
      );
    } else {
      for (const view of customViews) {
        const row = CreateEl(doc, 'div', 'mj-inbox-views-saved-row');
        const info = CreateEl(doc, 'div', 'mj-inbox-views-saved-info');
        info.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-item-name', view.Name));
        if (view.Description) {
          info.appendChild(CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', view.Description));
        }
        const actions = CreateEl(doc, 'div', 'mj-inbox-views-saved-actions');
        const openBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Open', `inbox-custom-view-open-${view.ID}`);
        this.listeners.Add(openBtn, 'click', () => {
          this.options.OnSelectUserView?.(view);
          this.Close();
        });
        const editBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Edit', `inbox-custom-view-edit-${view.ID}`);
        this.listeners.Add(editBtn, 'click', () => {
          this.loadDraftFromView(view);
          this.Render();
        });
        actions.append(openBtn, editBtn);
        if (view.CanEdit && this.options.OnDeleteUserView) {
          const delBtn = CreateBtn(doc, 'mj-inbox-btn-subtle mj-inbox-btn-danger', 'Delete', `inbox-custom-view-delete-${view.ID}`);
          this.listeners.Add(delBtn, 'click', () => {
            void this.handleDelete(view.ID);
          });
          actions.appendChild(delBtn);
        }
        row.append(info, actions);
        listSection.appendChild(row);
      }
    }
    body.appendChild(listSection);

    // Editor form
    const form = CreateEl(doc, 'div', 'mj-inbox-views-editor');
    form.appendChild(
      CreateEl(doc, 'h4', undefined, this.editingViewId ? 'Edit Custom View' : 'Create Custom View'),
    );

    const nameLabel = CreateEl(doc, 'label', 'mj-inbox-field-label', 'View Name');
    const nameInput = doc.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'mj-inbox-input';
    nameInput.dataset['testid'] = 'inbox-custom-view-name';
    nameInput.placeholder = 'e.g., Urgent Executive Replies';
    nameInput.value = this.draftName;
    this.listeners.Add(nameInput, 'input', () => {
      this.draftName = nameInput.value;
    });
    nameLabel.appendChild(nameInput);
    form.appendChild(nameLabel);

    const descLabel = CreateEl(doc, 'label', 'mj-inbox-field-label', 'Description (optional)');
    const descInput = doc.createElement('input');
    descInput.type = 'text';
    descInput.className = 'mj-inbox-input';
    descInput.dataset['testid'] = 'inbox-custom-view-desc';
    descInput.placeholder = 'Optional note shown in Advanced view manager';
    descInput.value = this.draftDescription;
    this.listeners.Add(descInput, 'input', () => {
      this.draftDescription = descInput.value;
    });
    descLabel.appendChild(descInput);
    form.appendChild(descLabel);

    // Filter Builder
    const filterHead = CreateEl(doc, 'div', 'mj-inbox-views-section-head');
    filterHead.appendChild(CreateEl(doc, 'strong', undefined, 'Filter Builder'));
    const logicSel = doc.createElement('select');
    logicSel.className = 'mj-inbox-input mj-inbox-views-logic-select';
    logicSel.dataset['testid'] = 'inbox-custom-view-logic';
    for (const opt of [
      { Value: 'and', Label: 'Match ALL rules (AND)' },
      { Value: 'or', Label: 'Match ANY rule (OR)' },
    ]) {
      const o = doc.createElement('option');
      o.value = opt.Value;
      o.textContent = opt.Label;
      o.selected = this.draftLogic === opt.Value;
      logicSel.appendChild(o);
    }
    this.listeners.Add(logicSel, 'change', () => {
      this.draftLogic = logicSel.value === 'or' ? 'or' : 'and';
    });
    filterHead.appendChild(logicSel);
    form.appendChild(filterHead);
    if (this.editingHasUnstructuredWhere) {
      const legacyBox = CreateEl(doc, 'div', 'mj-inbox-views-legacy-warning');
      legacyBox.dataset['testid'] = 'inbox-custom-view-legacy-warning';
      const legacyText = CreateEl(
        doc,
        'div',
        'mj-inbox-views-legacy-text',
        'This view has a legacy SQL filter that is not represented in the visual rule list. Confirm below before replacing it.',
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
      legacyLabel.appendChild(legacyChk);
      legacyLabel.appendChild(doc.createTextNode(' Replace existing legacy SQL filter'));
      legacyBox.appendChild(legacyText);
      legacyBox.appendChild(legacyLabel);
      form.appendChild(legacyBox);
    }

    const rulesWrap = CreateEl(doc, 'div', 'mj-inbox-views-rules');
    this.draftRules.forEach((rule, idx) => {
      const row = CreateEl(doc, 'div', 'mj-inbox-views-filter-row');

      const fieldSel = doc.createElement('select');
      fieldSel.className = 'mj-inbox-input';
      fieldSel.dataset['testid'] = `inbox-custom-view-rule-field-${idx}`;
      for (const f of FILTER_FIELD_OPTIONS) {
        const o = doc.createElement('option');
        o.value = f.Value;
        o.textContent = f.Label;
        o.selected = rule.Field === f.Value;
        fieldSel.appendChild(o);
      }
      const fieldOps = allowedOperatorsForField(rule.Field);
      const effectiveOp = fieldOps.some((op) => op.Value === rule.Operator)
        ? rule.Operator
        : (fieldOps[0]?.Value ?? 'eq');
      if (effectiveOp !== rule.Operator) {
        this.draftRules[idx] = { ...rule, Operator: effectiveOp };
      }
      this.listeners.Add(fieldSel, 'change', () => {
        const nextField = fieldSel.value;
        const nextAllowed = allowedOperatorsForField(nextField);
        const curOp = this.draftRules[idx]!.Operator;
        const coercedOp = nextAllowed.some((op) => op.Value === curOp)
          ? curOp
          : (nextAllowed[0]?.Value ?? 'eq');
        this.draftRules[idx] = { ...this.draftRules[idx]!, Field: nextField, Operator: coercedOp };
        this.Render();
      });

      const opSel = doc.createElement('select');
      opSel.className = 'mj-inbox-input';
      opSel.dataset['testid'] = `inbox-custom-view-rule-op-${idx}`;
      for (const op of fieldOps) {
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

      const valInput = doc.createElement('input');
      valInput.type = 'text';
      valInput.className = 'mj-inbox-input';
      valInput.dataset['testid'] = `inbox-custom-view-rule-val-${idx}`;
      valInput.placeholder = 'Value';
      valInput.value = String(rule.Value ?? '');
      this.listeners.Add(valInput, 'input', () => {
        this.draftRules[idx] = { ...this.draftRules[idx]!, Value: valInput.value };
      });

      const removeBtn = CreateInboxIconButton(doc, 'fa-solid fa-trash', 'Remove filter rule', `inbox-custom-view-rule-remove-${idx}`);
      this.listeners.Add(removeBtn, 'click', () => {
        this.draftRules.splice(idx, 1);
        this.Render();
      });

      row.append(fieldSel, opSel, valInput, removeBtn);
      rulesWrap.appendChild(row);
    });
    const addRuleBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', '+ Add Filter Rule', 'inbox-custom-view-add-rule');
    this.listeners.Add(addRuleBtn, 'click', () => {
      this.draftRules.push({ Field: 'TriagePriority', Operator: 'eq', Value: 'Urgent' });
      this.Render();
    });
    rulesWrap.appendChild(addRuleBtn);
    form.appendChild(rulesWrap);

    // Smart Filter
    const smartWrap = CreateEl(doc, 'div', 'mj-inbox-views-smart');
    const smartToggleLabel = CreateEl(doc, 'label', 'mj-inbox-checkbox-label');
    const smartCheck = doc.createElement('input');
    smartCheck.type = 'checkbox';
    smartCheck.dataset['testid'] = 'inbox-custom-view-smart-toggle';
    smartCheck.checked = this.draftSmartFilterEnabled;
    this.listeners.Add(smartCheck, 'change', () => {
      this.draftSmartFilterEnabled = smartCheck.checked;
      this.Render();
    });
    smartToggleLabel.append(smartCheck, doc.createTextNode(' Enable MJ Smart Filter prompt'));
    smartWrap.appendChild(smartToggleLabel);

    if (this.draftSmartFilterEnabled) {
      const promptInput = doc.createElement('textarea');
      promptInput.className = 'mj-inbox-input';
      promptInput.rows = 2;
      promptInput.dataset['testid'] = 'inbox-custom-view-smart-prompt';
      promptInput.placeholder = 'e.g., urgent external threads that need reply and are unread (or subject contains "renewal")';
      promptInput.value = this.draftSmartFilterPrompt;
      this.listeners.Add(promptInput, 'input', () => {
        this.draftSmartFilterPrompt = promptInput.value;
      });
      smartWrap.appendChild(promptInput);
    }
    form.appendChild(smartWrap);

    // Sort State
    const sortRow = CreateEl(doc, 'div', 'mj-inbox-views-sort-row');
    sortRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-field-label', 'Sort By'));
    const sortFieldSel = doc.createElement('select');
    sortFieldSel.className = 'mj-inbox-input';
    sortFieldSel.dataset['testid'] = 'inbox-custom-view-sort-field';
    for (const s of SORT_FIELD_OPTIONS) {
      const o = doc.createElement('option');
      o.value = s.Value;
      o.textContent = s.Label;
      o.selected = this.draftSortField === s.Value;
      sortFieldSel.appendChild(o);
    }
    this.listeners.Add(sortFieldSel, 'change', () => {
      this.draftSortField = sortFieldSel.value;
    });
    const sortDirSel = doc.createElement('select');
    sortDirSel.className = 'mj-inbox-input';
    sortDirSel.dataset['testid'] = 'inbox-custom-view-sort-dir';
    for (const d of [
      { Value: 'desc', Label: 'Descending' },
      { Value: 'asc', Label: 'Ascending' },
    ]) {
      const o = doc.createElement('option');
      o.value = d.Value;
      o.textContent = d.Label;
      o.selected = this.draftSortDir === d.Value;
      sortDirSel.appendChild(o);
    }
    this.listeners.Add(sortDirSel, 'change', () => {
      this.draftSortDir = sortDirSel.value === 'asc' ? 'asc' : 'desc';
    });
    sortRow.append(sortFieldSel, sortDirSel);
    form.appendChild(sortRow);

    if (this.errorMessage) {
      form.appendChild(CreateEl(doc, 'div', 'mj-inbox-error-banner', this.errorMessage));
    }
    body.appendChild(form);
    dialog.appendChild(body);

    const footer = CreateEl(doc, 'footer', 'mj-inbox-modal-foot');
    const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Close', 'inbox-custom-view-cancel');
    this.listeners.Add(cancelBtn, 'click', () => this.Close());
    const saveBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      this.isSaving ? 'Saving...' : this.editingViewId ? 'Save Changes' : 'Create Custom View',
      'inbox-custom-view-save',
    );
    saveBtn.disabled = this.isSaving || !this.options.OnSaveUserView;
    this.listeners.Add(saveBtn, 'click', () => {
      void this.handleSave();
    });
    footer.append(cancelBtn, saveBtn);
    dialog.appendChild(footer);

    backdrop.appendChild(dialog);
    this.listeners.Add(backdrop, 'click', (ev) => {
      if (ev.target === backdrop) this.Close();
    });
    this.container.appendChild(backdrop);
  }

  private loadDraftFromView(view: InboxUserViewModel | null): void {
    if (!view) {
      this.editingViewId = null;
      this.editingHasUnstructuredWhere = false;
      this.replaceUnstructuredFilter = false;
      this.draftName = '';
      this.draftDescription = '';
      this.draftLogic = 'and';
      this.draftRules = [{ Field: 'NeedsReply', Operator: 'eq', Value: 'true' }];
      this.draftSmartFilterEnabled = false;
      this.draftSmartFilterPrompt = '';
      this.draftSortField = 'LastMessageAt';
      this.draftSortDir = 'desc';
      this.draftSecondarySortItems = [];
      return;
    }
    this.editingViewId = view.ID;
    this.draftName = view.Name;
    this.draftDescription = view.Description ?? '';
    this.draftSmartFilterEnabled = Boolean(view.SmartFilterEnabled);
    this.draftSmartFilterPrompt = view.SmartFilterPrompt ?? '';
    this.draftLogic = 'and';
    this.draftRules = [];
    let hasUnrepresentableStructuredRule = false;
    if (view.FilterStateJSON && view.FilterStateJSON.trim()) {
      try {
        // R2-M5: Parse FilterState identically to server parseMjFilterState() (case-insensitive Logic/Operator,
        // canonical field names & aliases). If ANY stored rule cannot be represented verbatim, require explicit replacement!
        const parsed = JSON.parse(view.FilterStateJSON) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          hasUnrepresentableStructuredRule = true;
        } else {
          const rawLogic = typeof parsed['logic'] === 'string'
            ? parsed['logic']
            : typeof parsed['Logic'] === 'string'
              ? parsed['Logic']
              : 'and';
          this.draftLogic = rawLogic.trim().toLowerCase() === 'or' ? 'or' : 'and';
          const rawFilters = Array.isArray(parsed['filters'])
            ? (parsed['filters'] as unknown[])
            : Array.isArray(parsed['Filters'])
              ? (parsed['Filters'] as unknown[])
              : null;
          if (!rawFilters) {
            hasUnrepresentableStructuredRule = true;
          } else {
            for (const item of rawFilters) {
              if (!item || typeof item !== 'object' || Array.isArray(item)) {
                hasUnrepresentableStructuredRule = true;
                continue;
              }
              const f = item as Record<string, unknown>;
              const rawField = typeof f['field'] === 'string' ? f['field'] : typeof f['Field'] === 'string' ? f['Field'] : '';
              const rawOp = typeof f['operator'] === 'string'
                ? f['operator']
                : typeof f['Operator'] === 'string'
                  ? f['Operator']
                  : '';
              const opLower = rawOp.trim().toLowerCase() as InboxUserViewFilterOperator;
              const rawVal = 'value' in f ? f['value'] : f['Value'];
              if (rawField.trim().toLowerCase() === 'deletionstate') {
                continue;
              }
              const canonicalField = resolveCanonicalFilterField(rawField);
              if (!canonicalField) {
                hasUnrepresentableStructuredRule = true;
                continue;
              }
              const allowedOps = allowedOperatorsForField(canonicalField);
              if (!allowedOps.some((o) => o.Value === opLower)) {
                hasUnrepresentableStructuredRule = true;
                continue;
              }
              this.draftRules.push({
                Field: canonicalField,
                Operator: opLower,
                Value: typeof rawVal === 'boolean' || typeof rawVal === 'number' ? rawVal : String(rawVal ?? ''),
              });
            }
          }
        }
      } catch {
        this.draftRules = [];
        hasUnrepresentableStructuredRule = true;
      }
    }
    const rawWhere = (view.WhereClause ?? '').trim();
    const meaningfulRules = this.draftRules.filter((r) => r.Field.trim().toLowerCase() !== 'deletionstate');
    this.editingHasUnstructuredWhere =
      hasUnrepresentableStructuredRule ||
      (view.HasUnstructuredWhereClause !== undefined
        ? Boolean(view.HasUnstructuredWhereClause)
        : meaningfulRules.length === 0 &&
          rawWhere.length > 0 &&
          !/^DeletionState\s*=\s*'Active'$/i.test(rawWhere));
    this.replaceUnstructuredFilter = false;
    this.draftSortField = 'LastMessageAt';
    this.draftSortDir = 'desc';
    this.draftSecondarySortItems = [];
    if (view.SortStateJSON) {
      try {
        const parsedSort = JSON.parse(view.SortStateJSON) as Array<Record<string, unknown>>;
        if (Array.isArray(parsedSort) && parsedSort.length > 0) {
          const readSortItem = (item: Record<string, unknown>): { Field: string; Direction: 'asc' | 'desc' } | null => {
            const f = (typeof item['field'] === 'string' ? item['field'] : typeof item['Field'] === 'string' ? item['Field'] : '').trim();
            if (!f) return null;
            const d = typeof item['direction'] === 'string' ? item['direction'] : typeof item['Direction'] === 'string' ? item['Direction'] : 'desc';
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
        }
      } catch {
        // default sort
      }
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
    this.isSaving = true;
    this.errorMessage = null;
    this.Render();
    try {
      // Never silently drop incomplete filter rules and broaden a custom view to all threads (R2-M5).
      const hasIncompleteRule = this.draftRules.some(
        (r) => r.Field.trim().length === 0 || String(r.Value ?? '').trim().length === 0,
      );
      if (hasIncompleteRule) {
        this.errorMessage = 'Every filter rule requires a field and a value (or remove incomplete rows).';
        return;
      }
      if (this.editingHasUnstructuredWhere && !this.replaceUnstructuredFilter) {
        this.errorMessage =
          'This view has an existing legacy SQL filter. Check "Replace existing legacy SQL filter" and define replacement rules or a Smart Filter before saving.';
        return;
      }
      const cleanedRules = this.draftRules.map((r) => ({
        Field: r.Field.trim(),
        Operator: r.Operator,
        Value: r.Value,
      }));
      const res = await this.options.OnSaveUserView({
        ID: this.editingViewId ?? undefined,
        Name: trimmedName,
        Description: this.draftDescription.trim() || undefined,
        FilterSpec: { Logic: this.draftLogic, Filters: cleanedRules },
        SmartFilterEnabled: this.draftSmartFilterEnabled,
        SmartFilterPrompt: this.draftSmartFilterEnabled ? this.draftSmartFilterPrompt.trim() || undefined : undefined,
        SortItems: [
          { Field: this.draftSortField, Direction: this.draftSortDir },
          ...this.draftSecondarySortItems.filter((s) => s.Field.toLowerCase() !== this.draftSortField.toLowerCase()),
        ],
        ...(this.editingHasUnstructuredWhere ? { ReplaceUnstructuredFilter: this.replaceUnstructuredFilter } : {}),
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
      } else if (this.editingViewId === userViewId) {
        this.loadDraftFromView(null);
      }
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      this.isSaving = false;
      if (this.isOpen) this.Render();
    }
  }
}
