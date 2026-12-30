/**
 * L1 Vanilla DOM + SVG stencil renderer for `@memberjunction/diagram-core/dom`.
 * Renders shaded nested swimlanes/groups, all built-in diagram stencil shapes via
 * shared L0 `BuildDiagramShapePaths`, badges, safe card slots, and interactive ports.
 */
import { CanonicalDiagramKey, DiagramIdMap, DiagramIdSet } from '../ids.js';
import { ComputeDiagramPortPlacements } from '../routing.js';
import { ResolveVisibleErdFields } from '../erd-layout.js';
import type { DiagramAnnotation, DiagramGroup, DiagramLayer, DiagramLayoutDirection, DiagramNode } from '../types.js';
import { CreateHtmlElement } from './dom-helpers.js';
import {
    ComputeDiagramCardSignature,
    IsRichStencilKind,
    OrderDiagramDomElementsForPaint,
    RenderDiagramCardSlot,
    RenderDiagramNodeBadges,
    RenderRichStencilBody,
    RenderSceneBackedStencilBody,
    type DiagramCardSlotRenderer,
} from './rich-stencils.js';

/** Stable identity tracker for custom node renderer callbacks so replacing a renderer invalidates cached DOM bodies. */
const customRendererIds = new WeakMap<DiagramNodeCustomRenderer, number>();
let nextCustomRendererId = 1;
/** In-memory body signatures per node element so card identifiers never leak into DOM attributes. */
const nodeBodySignatures = new WeakMap<HTMLElement, string>();
/** Maximum nested group hierarchy depth walked when calculating group shading depth. */
const MAX_GROUP_SHADING_DEPTH = 16; // Bounds ancestor lookup against malformed parent loops.
/** Default header strip height (px) on scene groups and swimlanes matching L0 `BuildDiagramScene`. */
const DEFAULT_GROUP_HEADER_PX = 36; // Matches L0 scene.ts DEFAULT_GROUP_HEADER_PX.
/** Minimum group header strip height (px) matching L0 `BuildDiagramScene`. */
const MIN_GROUP_HEADER_PX = 24; // Matches L0 scene.ts minimum header clamp.

/** Computes the rendered/collapsed header strip height (px) for a DOM group or swimlane. */
export function ComputeDiagramDomGroupHeaderHeight(group: Pick<DiagramGroup, 'Size' | 'HeaderHeight'>): number {
    return Math.min(group.Size.Height, Math.max(MIN_GROUP_HEADER_PX, group.HeaderHeight ?? DEFAULT_GROUP_HEADER_PX));
}

function getCustomRendererSignature(renderer: DiagramNodeCustomRenderer | undefined): string {
    if (!renderer) return 'none';
    let id = customRendererIds.get(renderer);
    if (id === undefined) {
        id = nextCustomRendererId++;
        customRendererIds.set(renderer, id);
    }
    return String(id);
}

/** Optional custom content renderer hook for `custom` (or host-decorated) nodes. */
export type DiagramNodeCustomRenderer = (node: DiagramNode, container: HTMLElement) => void;

/** Render context passed to `RenderDiagramGroups` and `RenderDiagramNodes`. */
export interface DiagramStencilRenderOptions {
    SelectedNodeIDs: DiagramIdSet;
    SelectedGroupIDs: DiagramIdSet;
    LockedLayerIDs?: DiagramIdSet;
    Layers?: readonly DiagramLayer[];
    ConnectSourceNodeID?: string | null;
    ReadOnly: boolean;
    LayoutDirection?: DiagramLayoutDirection;
    RenderCustomNode?: DiagramNodeCustomRenderer;
    RenderCardSlot?: DiagramCardSlotRenderer;
}

/**
 * Reconciles all swimlanes and group frames into `layer` in place by canonical ID,
 * preserving keyboard focus and nesting depth shading across re-renders.
 */
export function RenderDiagramGroups(
    doc: Document,
    layer: HTMLElement,
    groups: readonly DiagramGroup[],
    options: DiagramStencilRenderOptions,
): void {
    const existingByKey = new Map<string, HTMLElement>();
    for (const child of Array.from(layer.children)) {
        const el = child as HTMLElement;
        const id = el.dataset['groupId'];
        if (id) existingByKey.set(CanonicalDiagramKey(id), el);
    }

    const groupById = new DiagramIdMap<DiagramGroup>();
    for (const g of groups) groupById.Set(g.ID, g);

    const paintOrdered = OrderDiagramDomElementsForPaint(groups, 0, options.Layers);
    const activeKeys = new Set<string>();
    const ordered: HTMLElement[] = [];
    for (const { Item: group, ZIndex: paintZIndex } of paintOrdered) {
        const key = CanonicalDiagramKey(group.ID);
        activeKeys.add(key);
        const depth = computeGroupNestingDepth(group, groupById);
        const existing = existingByKey.get(key);
        if (existing) {
            updateGroupElement(doc, existing, group, depth, paintZIndex, options);
            ordered.push(existing);
        } else {
            const el = CreateHtmlElement(doc, 'div', 'mj-diagram-group');
            updateGroupElement(doc, el, group, depth, paintZIndex, options);
            ordered.push(el);
        }
    }

    for (const [key, el] of existingByKey.entries()) {
        if (!activeKeys.has(key)) el.remove();
    }
    for (let i = 0; i < ordered.length; i++) {
        const groupEl = ordered[i]!;
        const currentAtIdx = layer.children[i];
        if (currentAtIdx !== groupEl) {
            layer.insertBefore(groupEl, currentAtIdx ?? null);
        }
    }
}

function computeGroupNestingDepth(group: DiagramGroup, byId: DiagramIdMap<DiagramGroup>): number {
    let depth = 0;
    let current = group.ParentGroupID;
    const seen = new DiagramIdSet([group.ID]);
    while (current && depth < MAX_GROUP_SHADING_DEPTH && !seen.Has(current)) {
        seen.Add(current);
        const parent = byId.Get(current);
        if (!parent) break;
        depth++;
        current = parent.ParentGroupID;
    }
    return depth;
}

function updateGroupElement(
    doc: Document,
    el: HTMLElement,
    group: DiagramGroup,
    depth: number,
    paintZIndex: number | undefined,
    options: DiagramStencilRenderOptions,
): void {
    const selected = options.SelectedGroupIDs.Has(group.ID);
    const locked = Boolean(group.Locked || options.LockedLayerIDs?.Has(group.LayerID));
    const collapsed = Boolean(group.Collapsed);
    const orientation = group.Orientation ?? 'horizontal';
    const headerHeight = ComputeDiagramDomGroupHeaderHeight(group);

    el.className = [
        'mj-diagram-group',
        `mj-diagram-group--${group.Kind}`,
        `mj-diagram-group--orientation-${orientation}`,
        depth > 0 ? 'mj-diagram-group--nested' : '',
        selected ? 'mj-diagram-group--selected' : '',
        locked ? 'mj-diagram-group--locked' : '',
        collapsed ? 'mj-diagram-group--collapsed' : '',
    ]
        .filter(Boolean)
        .join(' ');
    el.dataset['groupId'] = group.ID;
    el.dataset['groupDepth'] = String(depth);
    el.dataset['groupCollapsed'] = String(collapsed);
    if (group.ParentGroupID) el.dataset['parentGroupId'] = group.ParentGroupID;
    else delete el.dataset['parentGroupId'];

    el.tabIndex = 0;
    el.setAttribute('role', 'group');
    el.setAttribute('aria-pressed', String(selected));
    el.setAttribute('aria-label', `${group.Kind === 'swimlane' ? 'Swimlane' : 'Group'}: ${group.Label}`);
    el.style.left = `${group.Position.X}px`;
    el.style.top = `${group.Position.Y}px`;
    el.style.width = `${group.Size.Width}px`;
    el.style.height = `${collapsed ? headerHeight : group.Size.Height}px`;
    if (paintZIndex !== undefined) el.style.zIndex = String(paintZIndex);
    else el.style.removeProperty('z-index');
    if (group.AccentColor) el.style.setProperty('--mj-diagram-group-accent', group.AccentColor);
    else el.style.removeProperty('--mj-diagram-group-accent');

    const headerSig = JSON.stringify([group.Label, group.Subtitle ?? '', collapsed, locked, options.ReadOnly]);
    if (el.dataset['groupHeaderSig'] !== headerSig) {
        const activeEl = doc.activeElement as HTMLElement | null;
        const hadCollapseFocus = Boolean(activeEl && el.contains(activeEl) && activeEl.closest('[data-group-collapse]'));
        el.dataset['groupHeaderSig'] = headerSig;
        const header = CreateHtmlElement(doc, 'div', 'mj-diagram-group-header');
        header.dataset['groupDragHandle'] = group.ID;
        header.appendChild(CreateHtmlElement(doc, 'span', 'mj-diagram-group-title', group.Label));
        if (group.Subtitle) {
            header.appendChild(CreateHtmlElement(doc, 'span', 'mj-diagram-group-subtitle', group.Subtitle));
        }
        let toggle: HTMLButtonElement | null = null;
        if (!options.ReadOnly && !locked) {
            toggle = CreateHtmlElement(doc, 'button', 'mj-diagram-group-collapse-btn', collapsed ? '+' : '−');
            toggle.type = 'button';
            toggle.dataset['groupCollapse'] = group.ID;
            toggle.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} ${group.Label}`);
            toggle.setAttribute('aria-expanded', String(!collapsed));
            header.appendChild(toggle);
        }
        el.replaceChildren(header);
        if (hadCollapseFocus) {
            (toggle ?? el).focus();
        }
    }
}

/**
 * Reconciles all diagram nodes and their connection ports into `layer` by node ID,
 * preserving existing element identity and keyboard focus across re-renders.
 */
export function RenderDiagramNodes(
    doc: Document,
    layer: HTMLElement,
    nodes: readonly DiagramNode[],
    options: DiagramStencilRenderOptions,
): void {
    const existingByKey = new Map<string, HTMLElement>();
    for (const child of Array.from(layer.children)) {
        const el = child as HTMLElement;
        const id = el.dataset['nodeId'];
        if (id) existingByKey.set(CanonicalDiagramKey(id), el);
    }

    const paintOrdered = OrderDiagramDomElementsForPaint(nodes, 2, options.Layers);
    const activeKeys = new Set<string>();
    const ordered: HTMLElement[] = [];
    for (const { Item: node, ZIndex: paintZIndex } of paintOrdered) {
        if (node.BoundRecordHandle) continue;
        const key = CanonicalDiagramKey(node.ID);
        activeKeys.add(key);
        const existing = existingByKey.get(key);
        if (existing) {
            updateNodeElement(doc, existing, node, paintZIndex, options);
            ordered.push(existing);
        } else {
            ordered.push(createNodeElement(doc, node, paintZIndex, options));
        }
    }

    for (const [key, el] of existingByKey.entries()) {
        if (!activeKeys.has(key)) el.remove();
    }

    for (let i = 0; i < ordered.length; i++) {
        const nodeEl = ordered[i]!;
        const currentAtIdx = layer.children[i];
        if (currentAtIdx !== nodeEl) {
            layer.insertBefore(nodeEl, currentAtIdx ?? null);
        }
    }
}

function createNodeElement(
    doc: Document,
    node: DiagramNode,
    paintZIndex: number | undefined,
    options: DiagramStencilRenderOptions,
): HTMLElement {
    const el = CreateHtmlElement(doc, 'div', 'mj-diagram-node');
    updateNodeElement(doc, el, node, paintZIndex, options);
    return el;
}

function updateNodeElement(
    doc: Document,
    el: HTMLElement,
    node: DiagramNode,
    paintZIndex: number | undefined,
    options: DiagramStencilRenderOptions,
): void {
    const selected = options.SelectedNodeIDs.Has(node.ID);
    const locked = Boolean(node.Locked || options.LockedLayerIDs?.Has(node.LayerID));
    const isConnectSrc =
        options.ConnectSourceNodeID != null &&
        CanonicalDiagramKey(options.ConnectSourceNodeID) === CanonicalDiagramKey(node.ID);
    const statusClass = node.Status && node.Status !== 'default' ? ` mj-diagram-node--status-${node.Status}` : '';
    const classes = [
        'mj-diagram-node',
        `mj-diagram-node--kind-${node.Kind}`,
        selected ? 'mj-diagram-node--selected' : '',
        locked ? 'mj-diagram-node--locked' : '',
        isConnectSrc ? 'mj-diagram-node--connect-source' : '',
        statusClass.trim(),
    ]
        .filter(Boolean)
        .join(' ');

    el.className = classes;
    el.dataset['nodeId'] = node.ID;
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-pressed', String(selected));
    el.setAttribute('aria-label', `${node.Kind}: ${node.Label}${node.Subtitle ? `, ${node.Subtitle}` : ''}`);
    el.style.left = `${node.Position.X}px`;
    el.style.top = `${node.Position.Y}px`;
    el.style.width = `${node.Size.Width}px`;
    el.style.height = `${node.Size.Height}px`;
    if (paintZIndex !== undefined) el.style.zIndex = String(paintZIndex);
    else el.style.removeProperty('z-index');
    if (node.AccentColor) el.style.setProperty('--mj-diagram-accent', node.AccentColor);
    else el.style.removeProperty('--mj-diagram-accent');

    const bodySig = computeNodeBodySignature(node, options.RenderCustomNode, options.RenderCardSlot);
    const existingBody = el.querySelector<HTMLElement>(':scope > [data-node-body]');
    if (!existingBody || nodeBodySignatures.get(el) !== bodySig) {
        const body = renderNodeStencilBody(doc, node, options.RenderCustomNode, options.RenderCardSlot);
        body.dataset['nodeBody'] = 'true';
        nodeBodySignatures.set(el, bodySig);
        if (existingBody) {
            existingBody.replaceWith(body);
        } else {
            el.prepend(body);
        }
    }

    reconcilePortHandles(doc, el, node, options.ReadOnly || locked, options.LayoutDirection ?? 'horizontal');
}

function computeNodeBodySignature(
    node: DiagramNode,
    customRenderer?: DiagramNodeCustomRenderer,
    renderCardSlot?: DiagramCardSlotRenderer,
): string {
    if (node.Kind === 'custom' && customRenderer) {
        const { Position: _pos, Ports: _ports, ...visualState } = node;
        try {
            return `custom:${getCustomRendererSignature(customRenderer)}|${JSON.stringify(visualState)}`;
        } catch {
            // Non-serializable custom payloads force a fresh render rather than displaying stale DOM
            return `custom:${getCustomRendererSignature(customRenderer)}|non-serializable:${Math.random()}`;
        }
    }
    return JSON.stringify([
        node.Kind,
        node.Label,
        node.Subtitle ?? '',
        node.Size.Width,
        node.Size.Height,
        node.TargetPageID ?? '',
        node.LayoutPin ?? '',
        node.Collapsed ?? false,
        node.ErdBinding?.FieldSignatureHash ?? '',
        node.ErdBinding?.VisibleFieldNames ?? [],
        ComputeDiagramCardSignature(node.Card, renderCardSlot),
        node.Badges?.map((b) => [b.Label, b.Value, b.Tone ?? '', b.Icon ?? '', b.Color ?? '']) ?? [],
    ]);
}

function renderNodeStencilBody(
    doc: Document,
    node: DiagramNode,
    customRenderer?: DiagramNodeCustomRenderer,
    renderCardSlot?: DiagramCardSlotRenderer,
): HTMLElement {
    if (node.Kind === 'custom' && customRenderer) {
        const container = CreateHtmlElement(doc, 'div', 'mj-diagram-stencil-process');
        customRenderer(node, container);
        return container;
    }
    if (node.Kind === 'start-end') {
        const pill = CreateHtmlElement(doc, 'div', 'mj-diagram-stencil-start-end');
        pill.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-node-title', node.Label));
        if (node.Subtitle) pill.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-node-subtitle', node.Subtitle));
        const badgesRow = RenderDiagramNodeBadges(doc, node.Badges);
        if (badgesRow) pill.appendChild(badgesRow);
        if (node.Card) pill.appendChild(RenderDiagramCardSlot(doc, node.ID, 'node', node.Card, renderCardSlot));
        return pill;
    }
    if (node.Kind === 'table' && node.ErdBinding) {
        return renderErdTableCard(doc, node);
    }
    if (node.Card?.Kind === 'LiveEntityRecord' || (node.Kind === 'card' && !node.Card && !renderCardSlot)) {
        return renderLiveEntityCard(doc, node);
    }
    if (node.Kind === 'decision' || node.Kind === 'database' || node.Kind === 'note') {
        return renderSvgBackedStencil(doc, node, renderCardSlot);
    }
    if (IsRichStencilKind(node.Kind)) {
        return RenderRichStencilBody(doc, node, renderCardSlot);
    }
    return renderProcessCard(doc, node, renderCardSlot);
}

function renderProcessCard(
    doc: Document,
    node: DiagramNode,
    renderCardSlot?: DiagramCardSlotRenderer,
): HTMLElement {
    const card = CreateHtmlElement(doc, 'div', 'mj-diagram-stencil-process');
    const header = CreateHtmlElement(doc, 'div', 'mj-diagram-node-header');
    header.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-node-title', node.Label));
    card.appendChild(header);

    if (node.Subtitle) {
        card.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-node-subtitle', node.Subtitle));
    }
    const badgesRow = RenderDiagramNodeBadges(doc, node.Badges);
    if (badgesRow) {
        card.appendChild(badgesRow);
    }
    if (node.Card) {
        card.appendChild(RenderDiagramCardSlot(doc, node.ID, 'node', node.Card, renderCardSlot));
    }
    return card;
}

function renderSvgBackedStencil(
    doc: Document,
    node: DiagramNode,
    renderCardSlot?: DiagramCardSlotRenderer,
): HTMLElement {
    return RenderSceneBackedStencilBody(doc, node, {
        FillToken: node.Kind === 'note' ? 'var(--mj-status-warning-bg)' : 'var(--mj-bg-surface)',
        BorderToken: node.Kind === 'note' ? 'var(--mj-status-warning-border)' : 'var(--mj-border-strong)',
        RenderCardSlot: renderCardSlot,
    });
}

function reconcilePortHandles(
    doc: Document,
    nodeEl: HTMLElement,
    node: DiagramNode,
    readOnly: boolean,
    layoutDirection: DiagramLayoutDirection,
): void {
    const existingPorts = Array.from(nodeEl.querySelectorAll<HTMLElement>(':scope > .mj-diagram-port'));
    if (readOnly) {
        for (const el of existingPorts) el.remove();
        return;
    }

    const placements = ComputeDiagramPortPlacements(node, undefined, layoutDirection);
    const existingByKey = new Map<string, HTMLElement>();
    for (const el of existingPorts) {
        const pid = el.dataset['portId'];
        if (pid) existingByKey.set(CanonicalDiagramKey(pid), el);
        else el.remove();
    }

    const activeKeys = new Set<string>();
    for (const placement of placements) {
        const port = placement.Port;
        const key = CanonicalDiagramKey(port.ID);
        activeKeys.add(key);
        const handle = existingByKey.get(key) ?? CreateHtmlElement(doc, 'div', 'mj-diagram-port');
        handle.className = `mj-diagram-port${port.Disabled ? ' mj-diagram-port--disabled' : ''}`;
        handle.dataset['portId'] = port.ID;
        handle.dataset['nodeId'] = node.ID;
        handle.dataset['portSide'] = placement.Side;
        handle.dataset['portDir'] = port.Direction;
        handle.setAttribute('aria-label', port.Label ?? `${port.Direction} port (${placement.Side})`);

        const leftPct =
            node.Size.Width > 0
                ? `${Math.round(((placement.Point.X - node.Position.X) / node.Size.Width) * 10000) / 100}%`
                : placement.Side === 'right'
                  ? '100%'
                  : '0%';
        const topPct =
            node.Size.Height > 0
                ? `${Math.round(((placement.Point.Y - node.Position.Y) / node.Size.Height) * 10000) / 100}%`
                : placement.Side === 'bottom'
                  ? '100%'
                  : '0%';
        handle.style.left = leftPct;
        handle.style.top = topPct;
        if (!handle.parentElement) nodeEl.appendChild(handle);
    }

    for (const [key, el] of existingByKey.entries()) {
        if (!activeKeys.has(key)) el.remove();
    }
}

function renderErdTableCard(doc: Document, node: DiagramNode): HTMLElement {
    const card = CreateHtmlElement(doc, 'div', 'mj-diagram-erd-card');
    card.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-erd-accent'));
    const header = CreateHtmlElement(doc, 'div', 'mj-diagram-erd-header');
    const titleWrap = CreateHtmlElement(doc, 'div', 'mj-diagram-erd-title-wrap');
    titleWrap.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-erd-title', node.Label));
    titleWrap.appendChild(
        CreateHtmlElement(doc, 'div', 'mj-diagram-erd-schema', node.ErdBinding?.SchemaName ?? node.Subtitle ?? ''),
    );
    header.appendChild(titleWrap);
    if (node.LayoutPin === 'user') {
        const pinEl = CreateHtmlElement(doc, 'span', 'mj-diagram-pin-badge', 'Pinned');
        pinEl.dataset['pinToggle'] = node.ID;
        pinEl.title = 'User-pinned position';
        header.appendChild(pinEl);
    }
    card.appendChild(header);
    const fieldsEl = CreateHtmlElement(doc, 'div', 'mj-diagram-erd-fields');
    if (!node.Collapsed && node.ErdBinding) {
        for (const field of ResolveVisibleErdFields(node.ErdBinding)) {
            const row = CreateHtmlElement(doc, 'div', 'mj-diagram-erd-row');
            row.dataset['fieldId'] = field.FieldID;
            if (field.PrimaryKey) {
                row.appendChild(CreateHtmlElement(doc, 'span', 'mj-diagram-erd-tag mj-diagram-erd-tag--pk', 'PK'));
            }
            row.appendChild(CreateHtmlElement(doc, 'span', 'mj-diagram-erd-field-name', field.Name));
            row.appendChild(CreateHtmlElement(doc, 'span', 'mj-diagram-erd-field-type', field.Type));
            fieldsEl.appendChild(row);
        }
    }
    card.appendChild(fieldsEl);
    return card;
}

function renderLiveEntityCard(doc: Document, node: DiagramNode): HTMLElement {
    const card = CreateHtmlElement(doc, 'div', 'mj-diagram-live-card');
    const header = CreateHtmlElement(doc, 'div', 'mj-diagram-live-header');
    header.appendChild(CreateHtmlElement(doc, 'span', 'mj-diagram-live-beacon'));
    const meta = CreateHtmlElement(doc, 'div', 'mj-diagram-live-meta');
    meta.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-live-title', node.Label));
    if (node.Subtitle) meta.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-live-subtitle', node.Subtitle));
    header.appendChild(meta);
    if (node.LayoutPin === 'user') {
        const pinEl = CreateHtmlElement(doc, 'span', 'mj-diagram-pin-badge', 'Pinned');
        pinEl.dataset['pinToggle'] = node.ID;
        header.appendChild(pinEl);
    }
    card.appendChild(header);
    if (node.Badges && node.Badges.length > 0) {
        const badgesRow = CreateHtmlElement(doc, 'div', 'mj-diagram-node-badges');
        for (const badge of node.Badges) {
            const tone = badge.Tone ? ` mj-diagram-badge--${badge.Tone}` : '';
            const label = badge.Value ? (badge.Label ? `${badge.Label}: ${badge.Value}` : badge.Value) : badge.Label;
            badgesRow.appendChild(CreateHtmlElement(doc, 'span', `mj-diagram-badge${tone}`, label));
        }
        card.appendChild(badgesRow);
    }
    return card;
}
