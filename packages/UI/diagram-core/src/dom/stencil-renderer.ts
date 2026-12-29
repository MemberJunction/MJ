/**
 * L1 Vanilla DOM + SVG stencil renderer for `@memberjunction/diagram-core/dom`.
 * Renders swimlanes/groups, all built-in Lucidchart/Visio stencil shapes
 * (`process`, `decision`, `start-end`, `database`, `note`, `custom`), badges,
 * and interactive connection ports.
 */
import { CanonicalDiagramKey, DiagramIdSet } from '../ids.js';
import { ComputeDiagramPortPlacements } from '../routing.js';
import { ResolveVisibleErdFields } from '../erd-layout.js';
import type { DiagramAnnotation, DiagramGroup, DiagramLayoutDirection, DiagramNode } from '../types.js';
import { CreateHtmlElement, CreateSvgElement } from './dom-helpers.js';

/** Stable identity tracker for custom node renderer callbacks so replacing a renderer invalidates cached DOM bodies. */
const customRendererIds = new WeakMap<DiagramNodeCustomRenderer, number>();
let nextCustomRendererId = 1;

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
    ConnectSourceNodeID?: string | null;
    ReadOnly: boolean;
    LayoutDirection?: DiagramLayoutDirection;
    RenderCustomNode?: DiagramNodeCustomRenderer;
}

/** Renders all swimlanes and group frames into `layer`. */
export function RenderDiagramGroups(
    doc: Document,
    layer: HTMLElement,
    groups: readonly DiagramGroup[],
    options: DiagramStencilRenderOptions,
): void {
    const frag = doc.createDocumentFragment();
    for (const group of groups) {
        frag.appendChild(createGroupElement(doc, group, options));
    }
    layer.replaceChildren(frag);
}

function createGroupElement(doc: Document, group: DiagramGroup, options: DiagramStencilRenderOptions): HTMLElement {
    const selected = options.SelectedGroupIDs.Has(group.ID);
    const el = CreateHtmlElement(
        doc,
        'div',
        `mj-diagram-group mj-diagram-group--${group.Kind}${selected ? ' mj-diagram-group--selected' : ''}`,
    );
    el.dataset['groupId'] = group.ID;
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', `${group.Kind === 'swimlane' ? 'Swimlane' : 'Group'}: ${group.Label}`);
    el.style.left = `${group.Position.X}px`;
    el.style.top = `${group.Position.Y}px`;
    el.style.width = `${group.Size.Width}px`;
    el.style.height = `${group.Size.Height}px`;
    if (group.AccentColor) {
        el.style.setProperty('--mj-diagram-group-accent', group.AccentColor);
    }

    const header = CreateHtmlElement(doc, 'div', 'mj-diagram-group-header');
    header.dataset['groupDragHandle'] = group.ID;
    header.appendChild(CreateHtmlElement(doc, 'span', 'mj-diagram-group-title', group.Label));
    if (group.Subtitle) {
        header.appendChild(CreateHtmlElement(doc, 'span', 'mj-diagram-group-subtitle', group.Subtitle));
    }
    el.appendChild(header);
    return el;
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

    const activeKeys = new Set<string>();
    const ordered: HTMLElement[] = [];
    for (const node of nodes) {
        if (node.BoundRecordHandle) continue;
        const key = CanonicalDiagramKey(node.ID);
        activeKeys.add(key);
        const existing = existingByKey.get(key);
        if (existing) {
            updateNodeElement(doc, existing, node, options);
            ordered.push(existing);
        } else {
            ordered.push(createNodeElement(doc, node, options));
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

function createNodeElement(doc: Document, node: DiagramNode, options: DiagramStencilRenderOptions): HTMLElement {
    const el = CreateHtmlElement(doc, 'div', 'mj-diagram-node');
    updateNodeElement(doc, el, node, options);
    return el;
}

function updateNodeElement(
    doc: Document,
    el: HTMLElement,
    node: DiagramNode,
    options: DiagramStencilRenderOptions,
): void {
    const selected = options.SelectedNodeIDs.Has(node.ID);
    const isConnectSrc =
        options.ConnectSourceNodeID != null &&
        CanonicalDiagramKey(options.ConnectSourceNodeID) === CanonicalDiagramKey(node.ID);
    const statusClass = node.Status && node.Status !== 'default' ? ` mj-diagram-node--status-${node.Status}` : '';
    const classes = [
        'mj-diagram-node',
        `mj-diagram-node--kind-${node.Kind}`,
        selected ? 'mj-diagram-node--selected' : '',
        node.Locked ? 'mj-diagram-node--locked' : '',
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
    if (node.ZIndex !== undefined) el.style.zIndex = String(node.ZIndex);
    else el.style.removeProperty('z-index');
    if (node.AccentColor) el.style.setProperty('--mj-diagram-accent', node.AccentColor);
    else el.style.removeProperty('--mj-diagram-accent');

    const bodySig = computeNodeBodySignature(node, options.RenderCustomNode);
    const existingBody = el.querySelector<HTMLElement>(':scope > [data-node-body]');
    if (!existingBody || el.dataset['bodySig'] !== bodySig) {
        const body = renderNodeStencilBody(doc, node, options.RenderCustomNode);
        body.dataset['nodeBody'] = 'true';
        el.dataset['bodySig'] = bodySig;
        if (existingBody) {
            existingBody.replaceWith(body);
        } else {
            el.prepend(body);
        }
    }

    reconcilePortHandles(doc, el, node, options.ReadOnly, options.LayoutDirection ?? 'horizontal');
}

function computeNodeBodySignature(node: DiagramNode, customRenderer?: DiagramNodeCustomRenderer): string {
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
        node.LayoutPin ?? '',
        node.Collapsed ?? false,
        node.ErdBinding?.FieldSignatureHash ?? '',
        node.ErdBinding?.VisibleFieldNames ?? [],
        node.Card?.Kind ?? '',
        node.Badges?.map((b) => [b.Label, b.Value, b.Tone ?? '', b.Icon ?? '', b.Color ?? '']) ?? [],
    ]);
}

function renderNodeStencilBody(
    doc: Document,
    node: DiagramNode,
    customRenderer?: DiagramNodeCustomRenderer,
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
        return pill;
    }
    if (node.Kind === 'table' && node.ErdBinding) {
        return renderErdTableCard(doc, node);
    }
    if (node.Kind === 'card' || node.Card) {
        return renderLiveEntityCard(doc, node);
    }
    if (node.Kind === 'decision' || node.Kind === 'database' || node.Kind === 'note') {
        return renderSvgBackedStencil(doc, node);
    }
    return renderProcessCard(doc, node);
}

function renderProcessCard(doc: Document, node: DiagramNode): HTMLElement {
    const card = CreateHtmlElement(doc, 'div', 'mj-diagram-stencil-process');
    const header = CreateHtmlElement(doc, 'div', 'mj-diagram-node-header');
    header.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-node-title', node.Label));
    card.appendChild(header);

    if (node.Subtitle) {
        card.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-node-subtitle', node.Subtitle));
    }
    if (node.Badges && node.Badges.length > 0) {
        const badgesRow = CreateHtmlElement(doc, 'div', 'mj-diagram-node-badges');
        for (const badge of node.Badges) {
            const tone = badge.Tone ? ` mj-diagram-badge--${badge.Tone}` : '';
            const badgeText = badge.Value ? (badge.Label ? `${badge.Label}: ${badge.Value}` : badge.Value) : badge.Label;
            const chip = CreateHtmlElement(doc, 'span', `mj-diagram-badge${tone}`, badgeText);
            badgesRow.appendChild(chip);
        }
        card.appendChild(badgesRow);
    }
    return card;
}

function renderSvgBackedStencil(doc: Document, node: DiagramNode): HTMLElement {
    const wrap = CreateHtmlElement(doc, 'div', 'mj-diagram-stencil-svg-wrap');
    const w = Math.max(40, node.Size.Width);
    const h = Math.max(32, node.Size.Height);
    const svg = CreateSvgElement(doc, 'svg', {
        class: 'mj-diagram-stencil-bg',
        viewBox: `0 0 ${w} ${h}`,
        preserveAspectRatio: 'none',
        'aria-hidden': 'true',
    });

    if (node.Kind === 'decision') {
        svg.appendChild(
            CreateSvgElement(doc, 'polygon', {
                class: 'mj-diagram-stencil-shape-fill',
                points: `${w / 2},2 ${w - 2},${h / 2} ${w / 2},${h - 2} 2,${h / 2}`,
            }),
        );
    } else if (node.Kind === 'database') {
        const ry = Math.min(14, Math.max(8, Math.round(h * 0.14)));
        const bodyD = `M 2 ${ry + 2} L 2 ${h - ry - 2} A ${w / 2 - 2} ${ry} 0 0 0 ${w - 2} ${h - ry - 2} L ${w - 2} ${ry + 2}`;
        svg.appendChild(CreateSvgElement(doc, 'path', { class: 'mj-diagram-stencil-shape-fill', d: bodyD }));
        svg.appendChild(
            CreateSvgElement(doc, 'ellipse', {
                class: 'mj-diagram-stencil-shape-fill',
                cx: w / 2,
                cy: ry + 2,
                rx: w / 2 - 2,
                ry,
            }),
        );
    } else {
        const fold = 16;
        const bodyD = `M 2 2 L ${w - fold - 2} 2 L ${w - 2} ${fold + 2} L ${w - 2} ${h - 2} L 2 ${h - 2} Z`;
        const foldD = `M ${w - fold - 2} 2 L ${w - fold - 2} ${fold + 2} L ${w - 2} ${fold + 2}`;
        svg.appendChild(
            CreateSvgElement(doc, 'path', { class: 'mj-diagram-stencil-shape-fill mj-diagram-stencil-shape-fill--note', d: bodyD }),
        );
        svg.appendChild(CreateSvgElement(doc, 'path', { class: 'mj-diagram-stencil-shape-fill', d: foldD, fill: 'none' }));
    }

    const contentClass =
        node.Kind === 'database'
            ? 'mj-diagram-stencil-content mj-diagram-stencil-content--database'
            : node.Kind === 'note'
              ? 'mj-diagram-stencil-content mj-diagram-stencil-content--note'
              : 'mj-diagram-stencil-content';
    const content = CreateHtmlElement(doc, 'div', contentClass);
    content.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-node-title', node.Label));
    if (node.Subtitle) {
        content.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-node-subtitle', node.Subtitle));
    }

    wrap.append(svg, content);
    return wrap;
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
        const pct = `${Math.round(placement.Ratio * 10000) / 100}%`;
        const handle = existingByKey.get(key) ?? CreateHtmlElement(doc, 'div', 'mj-diagram-port');
        handle.className = `mj-diagram-port${port.Disabled ? ' mj-diagram-port--disabled' : ''}`;
        handle.dataset['portId'] = port.ID;
        handle.dataset['nodeId'] = node.ID;
        handle.dataset['portSide'] = placement.Side;
        handle.dataset['portDir'] = port.Direction;
        handle.setAttribute('aria-label', port.Label ?? `${port.Direction} port (${placement.Side})`);

        if (placement.Side === 'left') {
            handle.style.left = '0%';
            handle.style.top = pct;
        } else if (placement.Side === 'right') {
            handle.style.left = '100%';
            handle.style.top = pct;
        } else if (placement.Side === 'top') {
            handle.style.left = pct;
            handle.style.top = '0%';
        } else {
            handle.style.left = pct;
            handle.style.top = '100%';
        }
        if (!handle.parentElement) nodeEl.appendChild(handle);
    }

    for (const [key, el] of existingByKey.entries()) {
        if (!activeKeys.has(key)) el.remove();
    }
}

/** Renders all sticky notes and anchored callout annotations into `layer`. */
export function RenderDiagramAnnotations(
    doc: Document,
    layer: HTMLElement,
    annotations: readonly DiagramAnnotation[],
): void {
    const frag = doc.createDocumentFragment();
    for (const ann of annotations) {
        const tone = ann.Tone ? ` mj-diagram-annotation--tone-${ann.Tone}` : '';
        const el = CreateHtmlElement(
            doc,
            'div',
            `mj-diagram-annotation mj-diagram-annotation--${ann.Kind}${tone}`,
        );
        el.dataset['annotationId'] = ann.ID;
        el.style.left = `${ann.Position.X}px`;
        el.style.top = `${ann.Position.Y}px`;
        el.style.width = `${ann.Size.Width}px`;
        el.style.height = `${ann.Size.Height}px`;
        el.setAttribute('role', 'note');
        el.setAttribute('aria-label', `${ann.Kind}: ${ann.Text}`);
        el.appendChild(CreateHtmlElement(doc, 'div', 'mj-diagram-annotation-text', ann.Text));
        frag.appendChild(el);
    }
    layer.replaceChildren(frag);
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
