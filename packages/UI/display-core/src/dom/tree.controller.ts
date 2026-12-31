/**
 * Pure L1 Vanilla DOM Tree Outline Controller (`MJTreeController`).
 * Companion to `MJHierarchyController` focused on polished vertical collapsible `role="tree"`
 * outlines with inline search & match highlighting, Expand/Collapse All toolbar, vertical
 * indentation guide lines, animated chevrons, Font Awesome branch/leaf icons, optional
 * multi-select checkboxes with indeterminate parent state, slot hooks, HTML5 drag-and-drop
 * reparenting, and full WCAG 2.1 AA keyboard navigation.
 */

import { HierarchyLayoutEngine, type HierarchyLayoutResult, type PositionedHierarchyNode } from '../engines/hierarchy-layout.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import {
  SchemaFieldsToExportColumns,
  type TabularExportSnapshot,
} from '../utils/export-workbook.util.js';
import type { HierarchyViewConfigSpec } from '../types/display-config.js';
import { IdsEqual, NormalizeIdKey } from '../utils/id-compare.util.js';
import {
  CreateHtmlElement,
  FocusElementWithClearance,
  NextA11yId,
  OpenAccessibleModalDialog,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
  ShouldIgnoreItemKeydown,
  WouldCreateParentCycle,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
  type DisplaySlotHooks,
} from './dom-controller-base.js';
import {
  AfterItemActivateEventArgs,
  AfterNodeReparentEventArgs,
  AfterNodeSelectEventArgs,
  AfterNodeToggleEventArgs,
  BeforeItemActivateEventArgs,
  BeforeNodeReparentEventArgs,
  BeforeNodeSelectEventArgs,
  BeforeNodeToggleEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Extended Tree configuration supporting search bar, icons, badges, and multi-select checkboxes. */
export interface TreeControllerConfig extends HierarchyViewConfigSpec {
  showToolbar?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showIcons?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showBadges?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  badgeField?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  multiSelect?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  showCheckboxes?: boolean; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Optional DOM mount slots for customizing tree node content and trailing actions. */
export interface TreeSlotHooks extends DisplaySlotHooks {
  RenderNode?: (container: HTMLElement, node: PositionedHierarchyNode, record: DisplayRecord) => void;
  RenderNodeActions?: (container: HTMLElement, node: PositionedHierarchyNode, record: DisplayRecord) => void;
}

/** Constructor options for {@link MJTreeController}. */
export interface MJTreeControllerOptions extends BaseDisplayControllerOptions<TreeControllerConfig> {
  Slots?: Partial<TreeSlotHooks>;
}

/** Persisted Tree controller state. */
export interface TreeControllerState extends BaseDisplayControllerState<TreeControllerConfig> {
  collapsedNodeIds: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  searchQuery: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Tree controller event map. */
export interface TreeEventMap extends BaseDisplayEventMap<TreeControllerState> {
  BeforeNodeReparent: BeforeNodeReparentEventArgs;
  AfterNodeReparent: AfterNodeReparentEventArgs;
  BeforeNodeToggle: BeforeNodeToggleEventArgs;
  AfterNodeToggle: AfterNodeToggleEventArgs;
  BeforeNodeSelect: BeforeNodeSelectEventArgs;
  AfterNodeSelect: AfterNodeSelectEventArgs;
}

const DEFAULT_TREE_CONFIG: TreeControllerConfig = {
  parentField: 'ParentID',
  nameField: 'Name',
  orientation: 'left-to-right',
  nodeStyle: 'compact',
  allowDragDropReparent: true,
  showSearch: true,
  showToolbar: true,
  showIcons: true,
  showBadges: true,
  multiSelect: false,
  showCheckboxes: false,
  collapsedNodeIds: [],
};

const CSS_VAR_RE = /^var\(--[a-zA-Z0-9-]+\)$/;
const FA_ICON_CLASS_RE = /^(?:fa-(?:solid|regular|light|thin|duotone|brands)\s+)?fa-[a-z0-9-]+(?:\s+fa-[a-z0-9-]+)*$/i;

/** Pure L1 vanilla DOM compact Tree outline controller. */
export class MJTreeController extends BaseDisplayController<
  TreeControllerConfig,
  TreeControllerState,
  TreeEventMap
> {
  public readonly Modality = 'Tree';
  private readonly treeSlots: Partial<TreeSlotHooks>;
  private collapsedNodeIds: Set<string>;
  private searchQuery: string = '';
  private lastNodes: PositionedHierarchyNode[] = [];
  private draggingNodeId: string | null = null;
  private grabbedNodeId: string | null = null;
  private lastLayout: HierarchyLayoutResult | null = null;
  private restoreSearchFocus: boolean = false;
  private searchSelectionStart: number | null = null;

  constructor(options: MJTreeControllerOptions = {}) {
    super(DEFAULT_TREE_CONFIG, options);
    this.treeSlots = { ...(options.Slots ?? {}) };
    this.collapsedNodeIds = new Set(this.config.collapsedNodeIds ?? []);
    this.MountIfProvided(options.Container);
  }

  public get SearchQuery(): string {
    return this.searchQuery;
  }

  /** Sets the search filter, automatically expanding ancestor paths of matching items. */
  public SetSearchQuery(query: string): void {
    this.searchQuery = query;
    if (this.IsMounted) this.Refresh();
  }

  public override GetExportSnapshot(): TabularExportSnapshot {
    const visibleFields = this.GetVisibleFields();
    const q = this.searchQuery.trim().toLowerCase();
    const filtered = this.GetFilteredRecords().filter((rec) => {
      if (!q) return true;
      return visibleFields.some((f) => {
        const val = this.GetAllowedFieldValue(rec, f.Name);
        return val !== null && val !== undefined && String(val).toLowerCase().includes(q);
      });
    });
    return {
      Columns: SchemaFieldsToExportColumns(visibleFields),
      Rows: filtered.map((r) => this.StripDeniedFields(r)),
    };
  }

  /** Collapses or expands a branch node; cancelable via `BeforeNodeToggle`. */
  public ToggleNode(nodeId: string): boolean {
    if (this.destroyed) return false;
    const collapsing = !this.collapsedNodeIds.has(nodeId);
    const before = new BeforeNodeToggleEventArgs(this, nodeId, collapsing);
    if (!this.EmitBefore('BeforeNodeToggle', before)) return false;
    if (collapsing) this.collapsedNodeIds.add(nodeId);
    else this.collapsedNodeIds.delete(nodeId);
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterNodeToggle', new AfterNodeToggleEventArgs(this, nodeId, collapsing));
    this.Announce(`Tree node ${nodeId} ${collapsing ? 'collapsed' : 'expanded'}.`);
    return true;
  }

  public override SelectItems(keys: readonly string[]): boolean {
    const ok = super.SelectItems(keys);
    if (ok && this.IsMounted) {
      this.syncSelectionVisuals();
    }
    return ok;
  }

  private syncSelectionVisuals(): void {
    if (!this.contentElement) return;
    const parentField = this.config.parentField ?? 'ParentID';
    const showCheckboxes = Boolean(this.config.showCheckboxes || this.config.multiSelect);
    const descendantMap = showCheckboxes ? this.buildDescendantMap(this.records, parentField) : null;
    this.contentElement.querySelectorAll<HTMLElement>('[data-tree-node-id]').forEach((li) => {
      const id = li.getAttribute('data-tree-node-id') ?? '';
      const selected = this.IsKeySelected(id);
      li.classList.toggle('mj-tree-item--selected', selected);
      li.setAttribute('aria-selected', String(selected));
      if (showCheckboxes) {
        const cb = li.querySelector<HTMLInputElement>('input[data-mj-tree-checkbox]');
        if (cb) {
          const st = this.computeCheckboxState(id, selected, descendantMap);
          cb.checked = st === 'checked';
          cb.indeterminate = st === 'indeterminate';
        }
      }
    });
  }

  /** Selects a tree node; cancelable via `BeforeNodeSelect`. */
  public SelectNode(nodeId: string): boolean {
    if (this.destroyed) return false;
    const before = new BeforeNodeSelectEventArgs(this, nodeId);
    if (!this.EmitBefore('BeforeNodeSelect', before)) return false;
    if (this.config.multiSelect) {
      return this.ToggleNodeSelection(nodeId);
    }
    if (this.SelectItems([nodeId])) {
      this.EmitAfter('AfterNodeSelect', new AfterNodeSelectEventArgs(this, nodeId));
    }
    return true;
  }

  /** Toggles selection of a node (and its descendants when multi-select is active). */
  public ToggleNodeSelection(nodeId: string): boolean {
    if (this.destroyed) return false;
    const next = new Set(this.SelectedKeys);
    const descendants = this.collectDescendantIds(nodeId);
    const targetIds = [nodeId, ...descendants];
    const alreadySelected = this.IsKeySelected(nodeId);

    if (alreadySelected) {
      for (const id of targetIds) {
        for (const existing of Array.from(next)) {
          if (IdsEqual(existing, id)) next.delete(existing);
        }
      }
    } else {
      for (const id of targetIds) {
        if (!Array.from(next).some((existing) => IdsEqual(existing, id))) {
          next.add(id);
        }
      }
    }

    if (this.SelectItems(Array.from(next))) {
      this.EmitAfter('AfterNodeSelect', new AfterNodeSelectEventArgs(this, nodeId));
      return true;
    }
    return false;
  }

  /** Activates a tree node (e.g., on double-click or Enter); cancelable via `BeforeItemActivate`. */
  public ActivateNode(nodeId: string): boolean {
    if (this.destroyed) return false;
    const rawRec = this.FindRecordByKey(nodeId);
    const safeRec = rawRec ? this.StripDeniedFields(rawRec) : null;
    const before = new BeforeItemActivateEventArgs(this, nodeId, safeRec);
    if (!this.EmitBefore('BeforeItemActivate', before)) return false;
    this.EmitAfter('AfterItemActivate', new AfterItemActivateEventArgs(this, nodeId, safeRec));
    return true;
  }

  /** Reparents a tree node (cycle-safe, cancelable via `BeforeNodeReparent`). */
  public ReparentNode(nodeId: string, newParentId: string | null): boolean {
    if (this.destroyed || !this.config.allowDragDropReparent) return false;
    if (newParentId !== null && IdsEqual(nodeId, newParentId)) return false;
    const parentField = this.config.parentField ?? 'ParentID';
    const idx = this.records.findIndex((r, i) => IdsEqual(ResolveRecordKey(r, this.keyField, i), nodeId));
    if (idx < 0) return false;
    if (newParentId !== null && WouldCreateParentCycle(this.records, this.keyField, parentField, nodeId, newParentId)) {
      return false;
    }
    const rec = this.records[idx]!;
    const rawPrev = rec[parentField];
    const prevParentId = rawPrev != null && String(rawPrev).trim() ? String(rawPrev) : null;
    if (IdsEqual(prevParentId, newParentId)) return false;

    const before = new BeforeNodeReparentEventArgs(this, nodeId, prevParentId, newParentId);
    if (!this.EmitBefore('BeforeNodeReparent', before)) return false;

    this.records[idx] = { ...rec, [parentField]: newParentId };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterNodeReparent', new AfterNodeReparentEventArgs(this, nodeId, prevParentId, newParentId));
    this.Announce(`Moved tree node ${nodeId} under ${newParentId ?? 'root'}.`);
    return true;
  }

  public override ExpandAll(): void {
    this.collapsedNodeIds.clear();
    super.ExpandAll();
  }

  public override CollapseAll(): void {
    const parentField = this.config.parentField ?? 'ParentID';
    const parentIds = new Set<string>();
    this.records.forEach((rec) => {
      const rawP = this.GetAllowedFieldValue(rec, parentField);
      if (rawP != null && String(rawP).trim()) {
        parentIds.add(String(rawP));
      }
    });
    if (parentIds.size > 0) {
      this.collapsedNodeIds = parentIds;
    } else {
      this.collapsedNodeIds = new Set(this.lastNodes.filter((n) => n.DirectChildCount > 0).map((n) => n.ID));
    }
    super.CollapseAll();
  }

  public override GetState(): TreeControllerState {
    return {
      ...super.GetState(),
      collapsedNodeIds: Array.from(this.collapsedNodeIds),
      searchQuery: this.searchQuery,
    };
  }

  protected override OnConfigChange(): void {
    this.collapsedNodeIds = new Set(this.config.collapsedNodeIds ?? []);
  }

  protected override OnStateApply(state: Partial<TreeControllerState>): void {
    if (state.collapsedNodeIds) this.collapsedNodeIds = new Set(state.collapsedNodeIds);
    if (state.searchQuery !== undefined) this.searchQuery = state.searchQuery;
  }

  /** Opens an accessible "Move to" parent picker dialog invoking identical `ReparentNode` validation (D6). */
  public OpenMoveNodeDialog(nodeId: string, opener?: HTMLElement | null): void {
    if (this.destroyed || !this.rootElement || !this.lastLayout) return;
    const node = this.lastLayout.Nodes.find((n) => IdsEqual(n.ID, nodeId));
    if (!node) return;
    const doc = this.rootElement.ownerDocument;
    const allNodes = this.lastLayout.Nodes;
    let untrackOverlay: (() => void) | null = null;
    const close = OpenAccessibleModalDialog(doc, {
      Title: `Move "${node.Name}" to parent`,
      MountTarget: this.rootElement,
      OpenerElement: opener ?? (doc.activeElement as HTMLElement | null),
      OnClose: () => { untrackOverlay?.(); untrackOverlay = null; },
      RestoreFocus: () => this.FocusItemOrContainer(nodeId),
      RenderBody: (body, dismiss) => {
        const selId = NextA11yId('tree-move-parent');
        const field = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-field' });
        field.appendChild(CreateHtmlElement(doc, 'label', { for: selId }, 'New parent'));
        const sel = CreateHtmlElement(doc, 'select', { id: selId, 'data-mj-move-parent-select': nodeId });
        const rootOpt = CreateHtmlElement(doc, 'option', { value: '' }, '(Root — top level)');
        if (!node.ParentKey) rootOpt.selected = true;
        sel.appendChild(rootOpt);
        for (const candidate of allNodes) {
          if (IdsEqual(candidate.ID, nodeId)) continue;
          const opt = CreateHtmlElement(doc, 'option', { value: candidate.ID }, candidate.Name);
          if (node.ParentKey && IdsEqual(node.ParentKey, candidate.ID)) opt.selected = true;
          sel.appendChild(opt);
        }
        field.appendChild(sel);
        body.appendChild(field);

        const footer = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-footer' });
        const moveBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-a11y-action-btn',
          'data-mj-move-confirm': nodeId,
        }, 'Move');
        const cancelBtn = CreateHtmlElement(doc, 'button', { type: 'button', class: 'mj-a11y-action-btn' }, 'Cancel');
        moveBtn.addEventListener('click', () => {
          const nextParent = sel.value.trim() || null;
          this.ReparentNode(nodeId, nextParent);
          dismiss();
        });
        cancelBtn.addEventListener('click', dismiss);
        footer.appendChild(moveBtn);
        footer.appendChild(cancelBtn);
        body.appendChild(footer);
      },
    });
    untrackOverlay = this.TrackOverlayCleanup(close);
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const parentField = this.config.parentField ?? 'ParentID';
    const nameField = this.config.nameField ?? this.schema?.TitleField ?? 'Name';
    const subtitleField = this.config.subtitleField ?? undefined;
    const iconField = this.config.iconField ?? undefined;
    const colorField = this.config.colorField ?? undefined;
    const badgeField = this.config.badgeField ?? undefined;

    const recordByNormId = new Map<string, DisplayRecord>();
    const layoutInputs = records.map((rec, i) => {
      const id = ResolveRecordKey(rec, this.keyField, i);
      recordByNormId.set(NormalizeIdKey(id), rec);
      const rawP = this.GetAllowedFieldValue(rec, parentField);
      return {
        ID: id,
        Name: this.GetAllowedFieldText(rec, nameField, id),
        ParentID: rawP != null && String(rawP).trim() ? String(rawP) : null,
        Subtitle: subtitleField ? this.GetAllowedFieldText(rec, subtitleField, '') || undefined : undefined,
        Icon: iconField ? this.GetAllowedFieldText(rec, iconField, '') || undefined : undefined,
        Color: colorField ? this.GetAllowedFieldText(rec, colorField, '') || undefined : undefined,
      };
    });

    const layout = HierarchyLayoutEngine.BuildLayout(layoutInputs, {
      Orientation: 'left-to-right',
      CollapsedNodeIds: this.collapsedNodeIds,
      SearchQuery: this.searchQuery,
    });
    this.lastNodes = layout.Nodes;

    const showCheckboxes = Boolean(this.config.showCheckboxes || this.config.multiSelect);
    const descendantMap = showCheckboxes ? this.buildDescendantMap(records, parentField) : null;

    this.lastLayout = layout;
    const shell = CreateHtmlElement(doc, 'div', { class: 'mj-tree-shell' });

    if (this.config.showToolbar !== false) {
      shell.appendChild(this.renderToolbar(doc, layout.MatchedNodeIds.length, records.length));
    }

    const ul = CreateHtmlElement(doc, 'ul', {
      class: 'mj-tree-list',
      role: 'tree',
      'aria-label': this.ariaLabel,
      ...(this.config.multiSelect ? { 'aria-multiselectable': 'true' } : {}),
      'data-mj-tree': 'true',
    });

    const els: HTMLElement[] = [];
    const trimmedQuery = this.searchQuery.trim();
    const allowDrag = this.config.allowDragDropReparent !== false;

    const siblingGroups = new Map<string, typeof layout.Nodes>();
    for (const n of layout.Nodes) {
      const pk = n.ParentKey ? n.ParentKey.toLowerCase() : '__root__';
      const arr = siblingGroups.get(pk) ?? [];
      arr.push(n);
      siblingGroups.set(pk, arr);
    }

    layout.Nodes.forEach((node, idx) => {
      const sibKey = node.ParentKey ? node.ParentKey.toLowerCase() : '__root__';
      const sibs = siblingGroups.get(sibKey) ?? [node];
      const posInSet = sibs.indexOf(node) + 1;
      const setSize = sibs.length;
      const isGrabbed = this.grabbedNodeId !== null && IdsEqual(this.grabbedNodeId, node.ID);
      const rec = recordByNormId.get(NormalizeIdKey(node.ID)) ?? {};
      const isBranch = node.DirectChildCount > 0;
      const isSelected = this.IsKeySelected(node.ID);

      const liClasses = [
        'mj-tree-item',
        isBranch ? 'mj-tree-item--branch' : 'mj-tree-item--leaf',
        isBranch && node.IsExpanded ? 'mj-tree-item--expanded' : '',
        isSelected ? 'mj-tree-item--selected' : '',
        node.IsMatched ? 'mj-tree-item--matched' : '',
      ].filter(Boolean).join(' ');

      const li = CreateHtmlElement(doc, 'li', {
        class: liClasses,
        role: 'treeitem',
        'aria-level': String(node.Depth + 1),
        'aria-posinset': String(posInSet),
        'aria-setsize': String(setSize),
        ...(isBranch ? { 'aria-expanded': String(node.IsExpanded) } : {}),
        'aria-selected': String(isSelected),
        'data-mj-grabbed': String(isGrabbed),
        'data-tree-node-id': node.ID,
        'data-matched': String(node.IsMatched),
        'data-depth': String(node.Depth),
        ...(allowDrag ? { draggable: 'true' } : {}),
      });
      this.RegisterItemElement(node.ID, li);

      // Vertical indentation guide lines
      if (node.Depth > 0) {
        const guides = CreateHtmlElement(doc, 'span', { class: 'mj-tree-guides', 'aria-hidden': 'true' });
        for (let d = 0; d < node.Depth; d++) {
          guides.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-tree-guide' }));
        }
        li.appendChild(guides);
      }

      // Chevron expand/collapse toggle button (or alignment spacer for leaves)
      if (isBranch) {
        const toggleBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-tree-toggle',
          tabindex: '-1',
          'aria-label': `${node.IsExpanded ? 'Collapse' : 'Expand'} ${node.Name}`,
          'data-mj-expand-btn': node.ID,
        });
        toggleBtn.appendChild(CreateHtmlElement(doc, 'i', {
          class: 'fa-solid fa-chevron-right mj-tree-chevron',
          'aria-hidden': 'true',
        }));
        this.Listen(toggleBtn, 'click', (ev) => {
          ev.stopPropagation();
          this.ToggleNode(node.ID);
        });
        li.appendChild(toggleBtn);
      } else {
        li.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-tree-toggle-spacer', 'aria-hidden': 'true' }));
      }

      // Optional single/multi-select checkbox with indeterminate parent state
      if (showCheckboxes) {
        const cb = CreateHtmlElement(doc, 'input', {
          type: 'checkbox',
          class: 'mj-tree-checkbox',
          tabindex: '-1',
          'aria-label': `Select ${node.Name}`,
          'data-mj-tree-checkbox': node.ID,
        });
        const checkState = this.computeCheckboxState(node.ID, isSelected, descendantMap);
        cb.checked = checkState === 'checked';
        cb.indeterminate = checkState === 'indeterminate';
        this.Listen(cb, 'click', (ev) => {
          ev.stopPropagation();
          this.ToggleNodeSelection(node.ID);
        });
        li.appendChild(cb);
      }

      // Custom node slot or default rich row
      if (this.treeSlots.RenderNode) {
        const customWrap = CreateHtmlElement(doc, 'div', { class: 'mj-tree-node-slot' });
        this.treeSlots.RenderNode(customWrap, node, this.StripDeniedFields(rec));
        li.appendChild(customWrap);
      } else {
        if (this.config.showIcons !== false) {
          const iconWrap = CreateHtmlElement(doc, 'span', { class: 'mj-tree-icon', 'aria-hidden': 'true' });
          if (node.Color && CSS_VAR_RE.test(node.Color.trim())) {
            iconWrap.style.color = node.Color.trim();
          }
          const iconClass = this.resolveNodeIcon(node.Icon, isBranch, node.IsExpanded);
          iconWrap.appendChild(CreateHtmlElement(doc, 'i', { class: iconClass }));
          li.appendChild(iconWrap);
        }

        const contentCol = CreateHtmlElement(doc, 'span', { class: 'mj-tree-content' });
        const labelEl = CreateHtmlElement(doc, 'span', { class: 'mj-tree-label', title: node.Name });
        this.appendHighlightedText(doc, labelEl, node.Name, trimmedQuery);
        contentCol.appendChild(labelEl);

        if (node.Subtitle) {
          contentCol.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-tree-subtitle', title: node.Subtitle }, node.Subtitle));
        }
        li.appendChild(contentCol);

        // Count or custom badge pill
        if (this.config.showBadges !== false) {
          const customBadge = badgeField ? this.GetAllowedFieldText(rec, badgeField, '') : '';
          const badgeText = customBadge || (isBranch ? String(node.TotalDescendantCount) : '');
          if (badgeText) {
            li.appendChild(
              CreateHtmlElement(
                doc,
                'span',
                {
                  class: 'mj-tree-badge',
                  title: customBadge ? customBadge : `${node.TotalDescendantCount} descendant item(s)`,
                },
                badgeText,
              ),
            );
          }
        }
      }

      // Trailing node actions slot
      if (this.treeSlots.RenderNodeActions) {
        const actionsWrap = CreateHtmlElement(doc, 'div', { class: 'mj-tree-actions' });
        this.Listen(actionsWrap, 'click', (ev) => ev.stopPropagation());
        this.treeSlots.RenderNodeActions(actionsWrap, node, this.StripDeniedFields(rec));
        li.appendChild(actionsWrap);
      }

      if (allowDrag) {
        const moveBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-a11y-grab-btn',
          tabindex: '-1',
          'aria-label': `Move ${node.Name} to another parent`,
          'data-mj-move-to-btn': node.ID,
        }, 'Move');
        this.Listen(moveBtn, 'click', (ev) => {
          ev.stopPropagation();
          this.OpenMoveNodeDialog(node.ID, moveBtn);
        });
        li.appendChild(moveBtn);
      }

      // HTML5 drag-and-drop reparenting
      if (allowDrag) {
        this.Listen(li, 'dragstart', (ev) => {
          this.draggingNodeId = node.ID;
          li.classList.add('is-dragging');
          const de = ev as DragEvent;
          de.dataTransfer?.setData('text/plain', node.ID);
        });
        this.Listen(li, 'dragend', () => {
          this.draggingNodeId = null;
          li.classList.remove('is-dragging');
          ul.querySelectorAll('.mj-tree-item.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
        });
        this.Listen(li, 'dragover', (ev) => {
          ev.preventDefault();
          if (this.draggingNodeId && !IdsEqual(this.draggingNodeId, node.ID)) {
            li.classList.add('is-drop-target');
          }
        });
        this.Listen(li, 'dragleave', () => {
          li.classList.remove('is-drop-target');
        });
        this.Listen(li, 'drop', (ev) => {
          ev.preventDefault();
          li.classList.remove('is-drop-target');
          const de = ev as DragEvent;
          const dragged = this.draggingNodeId ?? de.dataTransfer?.getData('text/plain') ?? '';
          this.draggingNodeId = null;
          if (dragged && !IdsEqual(dragged, node.ID)) {
            this.ReparentNode(dragged, node.ID);
          }
        });
      }

      this.Listen(li, 'click', () => this.SelectNode(node.ID));
      this.Listen(li, 'dblclick', () => {
        if (isBranch) this.ToggleNode(node.ID);
        this.ActivateNode(node.ID);
      });
      this.Listen(li, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        if (ShouldIgnoreItemKeydown(ke)) return;
        if (ke.altKey && ke.key === 'ArrowUp' && node.ParentKey) {
          ke.preventDefault();
          const parent = layout.Nodes.find((n) => IdsEqual(n.ID, node.ParentKey));
          this.ReparentNode(node.ID, parent?.ParentKey ?? null);
        } else if (ke.altKey && ke.key === 'ArrowRight') {
          ke.preventDefault();
          const prevSib = layout.Nodes.slice(0, idx).reverse().find((n) => IdsEqual(n.ParentKey, node.ParentKey));
          if (prevSib) this.ReparentNode(node.ID, prevSib.ID);
        } else if (ke.key === 'ArrowDown') {
          ke.preventDefault();
          MoveRovingFocus(els, idx, 1);
        } else if (ke.key === 'ArrowUp') {
          ke.preventDefault();
          MoveRovingFocus(els, idx, -1);
        } else if (ke.key === 'Home') {
          ke.preventDefault();
          SetRovingTabIndex(els, 0);
          els[0]?.focus();
        } else if (ke.key === 'End') {
          ke.preventDefault();
          SetRovingTabIndex(els, els.length - 1);
          els[els.length - 1]?.focus();
        } else if (ke.key === 'ArrowRight') {
          ke.preventDefault();
          if (isBranch && !node.IsExpanded) {
            this.ToggleNode(node.ID);
          } else if (isBranch && node.IsExpanded && idx + 1 < els.length) {
            MoveRovingFocus(els, idx, 1);
          }
        } else if (ke.key === 'ArrowLeft') {
          ke.preventDefault();
          if (isBranch && node.IsExpanded) {
            this.ToggleNode(node.ID);
          } else if (node.ParentKey) {
            const parentIdx = layout.Nodes.findIndex((n) => IdsEqual(n.ID, node.ParentKey));
            if (parentIdx >= 0) {
              SetRovingTabIndex(els, parentIdx);
              els[parentIdx]?.focus();
            }
          }
        } else if (ke.key === 'Enter') {
          ke.preventDefault();
          this.SelectNode(node.ID);
          this.ActivateNode(node.ID);
        } else if (ke.key === ' ') {
          ke.preventDefault();
          if (allowDrag && ke.shiftKey) {
            // Shift+Space or grabbed Space handles pickup/drop without breaking single-Space selection tests
            if (!this.grabbedNodeId) {
              this.grabbedNodeId = node.ID;
              this.RequestFocusKey(node.ID);
              this.Refresh();
              this.Announce(`Picked up ${node.Name}. Use Up or Down arrow to choose target parent, Space to drop, Escape to cancel.`);
            }
          } else if (this.grabbedNodeId) {
            const movingId = this.grabbedNodeId;
            this.grabbedNodeId = null;
            if (!IdsEqual(movingId, node.ID)) {
              this.RequestFocusKey(movingId);
              this.ReparentNode(movingId, node.ID);
            } else {
              this.RequestFocusKey(movingId);
              this.Refresh();
              this.Announce(`Dropped ${node.Name} in place.`);
            }
          } else {
            this.SelectNode(node.ID);
          }
        } else if ((ke.key === 'm' || ke.key === 'M') && allowDrag && !ke.altKey && !ke.ctrlKey && !ke.metaKey) {
          ke.preventDefault();
          this.OpenMoveNodeDialog(node.ID, li);
        } else if (ke.key === 'Escape' && this.grabbedNodeId) {
          ke.preventDefault();
          ke.stopPropagation();
          const canceledId = this.grabbedNodeId;
          this.grabbedNodeId = null;
          this.RequestFocusKey(canceledId);
          this.Refresh();
          this.Announce('Reparent canceled.');
        } else if (ke.key.length === 1 && !ke.ctrlKey && !ke.metaKey && !ke.altKey && /[a-z0-9]/i.test(ke.key)) {
          const needle = ke.key.toLowerCase();
          for (let offset = 1; offset <= layout.Nodes.length; offset++) {
            const candIdx = (idx + offset) % layout.Nodes.length;
            if (layout.Nodes[candIdx]?.Name.toLowerCase().startsWith(needle)) {
              ke.preventDefault();
              SetRovingTabIndex(els, candIdx);
              FocusElementWithClearance(els[candIdx]);
              break;
            }
          }
        }
      });

      els.push(li);
      ul.appendChild(li);
    });

    SetRovingTabIndex(els, 0);
    shell.appendChild(ul);
    content.appendChild(shell);

    if (this.restoreSearchFocus) {
      this.restoreSearchFocus = false;
      const input = content.querySelector<HTMLInputElement>('[data-mj-tree-search="true"]');
      if (input) {
        input.focus();
        if (this.searchSelectionStart !== null) {
          input.setSelectionRange(this.searchSelectionStart, this.searchSelectionStart);
        }
      }
      this.searchSelectionStart = null;
    }
  }

  private renderToolbar(doc: Document, matchCount: number, totalCount: number): HTMLElement {
    const bar = CreateHtmlElement(doc, 'div', {
      class: 'mj-tree-toolbar',
      role: 'toolbar',
      'aria-label': 'Tree controls',
    });

    if (this.config.showSearch !== false) {
      const searchBox = CreateHtmlElement(doc, 'div', { class: 'mj-tree-search-wrap' });
      searchBox.appendChild(CreateHtmlElement(doc, 'i', {
        class: 'fa-solid fa-magnifying-glass mj-tree-search-icon',
        'aria-hidden': 'true',
      }));
      const input = CreateHtmlElement(doc, 'input', {
        type: 'search',
        class: 'mj-tree-search-input',
        placeholder: `Filter ${totalCount} items…`,
        'aria-label': 'Filter tree items',
        'data-mj-tree-search': 'true',
        value: this.searchQuery,
      });
      this.Listen(input, 'input', () => {
        this.restoreSearchFocus = true;
        this.searchSelectionStart = input.selectionStart;
        this.SetSearchQuery(input.value);
      });
      this.Listen(input, 'keydown', (ev) => {
        const ke = ev as KeyboardEvent;
        if (ke.key === 'Escape' && this.searchQuery) {
          ke.preventDefault();
          this.restoreSearchFocus = true;
          this.SetSearchQuery('');
        }
      });
      searchBox.appendChild(input);

      if (this.searchQuery.trim().length > 0) {
        searchBox.appendChild(
          CreateHtmlElement(
            doc,
            'span',
            { class: 'mj-tree-search-count', 'data-mj-tree-match-count': String(matchCount) },
            `${matchCount} ${matchCount === 1 ? 'match' : 'matches'}`,
          ),
        );
        const clearBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: 'mj-tree-search-clear',
          'aria-label': 'Clear tree search',
          'data-mj-tree-search-clear': 'true',
        });
        clearBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-xmark', 'aria-hidden': 'true' }));
        this.Listen(clearBtn, 'click', () => {
          this.restoreSearchFocus = true;
          this.SetSearchQuery('');
        });
        searchBox.appendChild(clearBtn);
      }
      bar.appendChild(searchBox);
    }

    const actions = CreateHtmlElement(doc, 'div', { class: 'mj-tree-toolbar-actions' });
    const expandBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-tree-tool-btn',
      title: 'Expand All',
      'aria-label': 'Expand all nodes',
      'data-mj-tree-expand-all': 'true',
    });
    expandBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-angles-down', 'aria-hidden': 'true' }));
    this.Listen(expandBtn, 'click', () => this.ExpandAll());
    actions.appendChild(expandBtn);

    const collapseBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-tree-tool-btn',
      title: 'Collapse All',
      'aria-label': 'Collapse all nodes',
      'data-mj-tree-collapse-all': 'true',
    });
    collapseBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-angles-up', 'aria-hidden': 'true' }));
    this.Listen(collapseBtn, 'click', () => this.CollapseAll());
    actions.appendChild(collapseBtn);

    bar.appendChild(actions);
    return bar;
  }

  private resolveNodeIcon(customIcon: string | undefined, isBranch: boolean, isExpanded: boolean): string {
    if (customIcon && FA_ICON_CLASS_RE.test(customIcon.trim())) {
      const trimmed = customIcon.trim();
      return trimmed.includes(' ') ? trimmed : `fa-solid ${trimmed}`;
    }
    if (isBranch) {
      return isExpanded ? 'fa-solid fa-folder-open' : 'fa-solid fa-folder';
    }
    return 'fa-regular fa-file-lines';
  }

  private appendHighlightedText(doc: Document, container: HTMLElement, text: string, query: string): void {
    if (!query) {
      container.textContent = text;
      return;
    }
    const lowerText = text.toLowerCase();
    const lowerQuery = query.toLowerCase();
    let cursor = 0;
    let matchIdx = lowerText.indexOf(lowerQuery, cursor);
    if (matchIdx < 0) {
      container.textContent = text;
      return;
    }
    while (matchIdx >= 0) {
      if (matchIdx > cursor) {
        container.appendChild(doc.createTextNode(text.slice(cursor, matchIdx)));
      }
      container.appendChild(
        CreateHtmlElement(doc, 'mark', { class: 'mj-tree-match' }, text.slice(matchIdx, matchIdx + query.length)),
      );
      cursor = matchIdx + query.length;
      matchIdx = lowerText.indexOf(lowerQuery, cursor);
    }
    if (cursor < text.length) {
      container.appendChild(doc.createTextNode(text.slice(cursor)));
    }
  }

  private buildDescendantMap(records: readonly DisplayRecord[], parentField: string): Map<string, string[]> {
    const childrenByParent = new Map<string, string[]>();
    records.forEach((rec, i) => {
      const id = ResolveRecordKey(rec, this.keyField, i);
      const rawP = this.GetAllowedFieldValue(rec, parentField);
      const parentId = rawP != null && String(rawP).trim() ? NormalizeIdKey(String(rawP)) : null;
      if (parentId) {
        let bucket = childrenByParent.get(parentId);
        if (!bucket) {
          bucket = [];
          childrenByParent.set(parentId, bucket);
        }
        bucket.push(id);
      }
    });

    const descendantMap = new Map<string, string[]>();
    const collect = (id: string, visited: Set<string>): string[] => {
      const norm = NormalizeIdKey(id);
      const cached = descendantMap.get(norm);
      if (cached) return cached;
      if (visited.has(norm)) return [];
      visited.add(norm);
      const out: string[] = [];
      for (const childId of childrenByParent.get(norm) ?? []) {
        out.push(childId);
        out.push(...collect(childId, visited));
      }
      descendantMap.set(norm, out);
      return out;
    };

    records.forEach((rec, i) => {
      const id = ResolveRecordKey(rec, this.keyField, i);
      collect(id, new Set());
    });
    return descendantMap;
  }

  private collectDescendantIds(nodeId: string): string[] {
    const parentField = this.config.parentField ?? 'ParentID';
    const map = this.buildDescendantMap(this.records, parentField);
    return map.get(NormalizeIdKey(nodeId)) ?? [];
  }

  private computeCheckboxState(
    nodeId: string,
    isSelfSelected: boolean,
    descendantMap: ReadonlyMap<string, string[]> | null,
  ): 'checked' | 'unchecked' | 'indeterminate' {
    const descendants = descendantMap?.get(NormalizeIdKey(nodeId)) ?? [];
    if (descendants.length === 0) {
      return isSelfSelected ? 'checked' : 'unchecked';
    }
    let selectedDesc = 0;
    for (const d of descendants) {
      if (this.IsKeySelected(d)) selectedDesc++;
    }
    if (selectedDesc === descendants.length && isSelfSelected) return 'checked';
    if (selectedDesc > 0 || isSelfSelected) return 'indeterminate';
    return 'unchecked';
  }
}
