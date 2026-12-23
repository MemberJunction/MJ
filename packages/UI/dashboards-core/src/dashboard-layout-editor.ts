/**
 * @fileoverview Pure edits of a dashboard's saved Golden Layout tree (`GoldenLayoutConfigLike`):
 * find a panel, insert, remove, move and resize panels, and describe the layout for an agent.
 * Every edit works on a copy and returns a new layout; the input is never changed.
 * Zero DOM, zero Angular, zero runtime `golden-layout` import.
 */
import {
    CreateDefaultGoldenLayoutConfig,
    type DashboardPanel,
    type GoldenLayoutConfigLike,
} from './dashboard-types.js';

/** The placements beside another panel, and `tab` to join that panel's stack. */
export const PANEL_PLACEMENTS = ['left', 'right', 'above', 'below', 'tab'] as const;

/** Where a panel goes beside another panel, or `tab` to join that panel's stack. */
export type PanelPlacement = (typeof PANEL_PLACEMENTS)[number];

/** Where a panel goes, relative to another panel or at the end of the root. */
export type PanelPosition =
    | { relativeTo: string; placement: PanelPlacement } // case-violation-ok-legacy-back-compat: camelCase JSON keys that agent tools send
    | { placement: 'end' }; // case-violation-ok-legacy-back-compat: camelCase JSON keys that agent tools send

/** One step from the root to a panel: the container kind and the child index taken. */
export interface LayoutPathStep {
    kind: 'row' | 'column' | 'stack'; // case-violation-ok-legacy-back-compat: camelCase keys, like the other layout shapes in this file
    index: number; // case-violation-ok-legacy-back-compat: camelCase keys, like the other layout shapes in this file
}

/** A compact description of a layout for an agent. */
export interface SimplifiedLayoutNode {
    kind: 'row' | 'column' | 'stack' | 'panel'; // case-violation-ok-legacy-back-compat: camelCase JSON keys that agent tools read
    sizePct?: number; // case-violation-ok-legacy-back-compat: camelCase JSON keys that agent tools read
    panelId?: string; // case-violation-ok-legacy-back-compat: camelCase JSON keys that agent tools read
    title?: string; // case-violation-ok-legacy-back-compat: camelCase JSON keys that agent tools read
    children?: SimplifiedLayoutNode[]; // case-violation-ok-legacy-back-compat: camelCase JSON keys that agent tools read
}

/** A layout edit that cannot be applied: an unknown panel, an invalid position or axis. */
export class LayoutEditError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'LayoutEditError';
    }
}

interface LayoutItem {
    type: 'row' | 'column' | 'stack' | 'component';
    content: LayoutItem[];
    size: number;
    sizeUnit: string;
    minSizeUnit?: string;
    id?: string;
    isClosable?: boolean;
    maximised?: boolean;
    activeItemIndex?: number;
    reorderEnabled?: boolean;
    title?: string;
    componentType?: string;
    componentState?: DashboardPanel;
}

type EditableLayout = Omit<GoldenLayoutConfigLike, 'root'> & { root?: LayoutItem };

interface PanelLocation {
    stack: LayoutItem;
    parent: LayoutItem | null;
    indexInParent: number;
}

interface ItemSlot {
    container: LayoutItem;
    index: number;
}

interface ItemSize {
    unit: '%' | 'fr';
    value: number;
}

type SidePlacement = Exclude<PanelPlacement, 'tab'>;

const MIN_PCT = 5; // Minimum 5% Golden Layout split share so no panel collapses to 0px
const MAX_PCT = 95; // Maximum 95% Golden Layout split share preserving >=5% for sibling

/** The path from the root to the panel; the last step is the panel's tab in its stack. Null when not found. */
export function FindPanelPath(layout: GoldenLayoutConfigLike | null | undefined, panelId: string): LayoutPathStep[] | null {
    const root = rootOf(layout);
    return root ? findPath(root, panelId, []) : null;
}

/** A readable address for a path, for example `row/1 › column/0 › tab 2`. */
export function DescribePath(path: LayoutPathStep[]): string {
    return path.map(step => (step.kind === 'stack' ? `tab ${step.index}` : `${step.kind}/${step.index}`)).join(' › ');
}

/**
 * The layout with a copy of `panel` added at `position`.
 */
export function InsertPanel(
    layout: GoldenLayoutConfigLike | null | undefined,
    panel: DashboardPanel,
    position: PanelPosition,
): GoldenLayoutConfigLike {
    assertValidPosition(position);
    const copy = cloneLayout(layout);
    const item = componentItem(cloneJson(panel));
    if (position.placement === 'end') {
        copy.root = copy.root ? appendToRoot(copy.root, stackItem([item])) : stackItem([item]);
        return copy;
    }
    const root = copy.root;
    const location = root ? locate(root, position.relativeTo) : null;
    if (!root || !location) throw new LayoutEditError(`Panel "${position.relativeTo}" is not in the layout.`);
    if (position.placement === 'tab') {
        addTab(location.stack, item);
    } else {
        copy.root = splitBeside(root, location, stackItem([item]), position.placement);
    }
    return copy;
}

/**
 * The layout without the panel. Empty stacks are removed and single-child containers lifted.
 */
export function RemovePanelFromLayout(
    layout: GoldenLayoutConfigLike | null | undefined,
    panelId: string,
): GoldenLayoutConfigLike {
    const copy = cloneLayout(layout);
    const location = copy.root ? locate(copy.root, panelId) : null;
    if (!copy.root || !location) throw new LayoutEditError(`Panel "${panelId}" is not in the layout.`);
    removeTab(location.stack, panelId);
    copy.root = prune(copy.root);
    return copy;
}

/**
 * The layout with the panel removed from where it is and inserted at `position`.
 */
export function MovePanel(
    layout: GoldenLayoutConfigLike | null | undefined,
    panelId: string,
    position: PanelPosition,
): GoldenLayoutConfigLike {
    assertValidPosition(position);
    if (position.placement !== 'end' && position.relativeTo === panelId) {
        throw new LayoutEditError('A panel cannot be placed relative to itself.');
    }
    const current = findComponent(rootOf(layout), panelId);
    if (!current?.componentState) throw new LayoutEditError(`Panel "${panelId}" is not in the layout.`);
    return InsertPanel(RemovePanelFromLayout(layout, panelId), current.componentState, position);
}

/**
 * Exchanges two panels in place without altering container topology, parent rows/columns,
 * tab order, or percentage split sizes.
 */
export function SwapPanels(
    layout: GoldenLayoutConfigLike | null | undefined,
    panelIdA: string,
    panelIdB: string,
): GoldenLayoutConfigLike {
    if (!panelIdA?.trim() || !panelIdB?.trim()) {
        throw new LayoutEditError('Both panelIdA and panelIdB are required.');
    }
    if (panelIdA === panelIdB) {
        throw new LayoutEditError('Cannot swap a panel with itself.');
    }
    const copy = cloneLayout(layout);
    const nodeA = findComponent(copy.root, panelIdA);
    if (!nodeA?.componentState) throw new LayoutEditError(`Panel "${panelIdA}" is not in the layout.`);
    const nodeB = findComponent(copy.root, panelIdB);
    if (!nodeB?.componentState) throw new LayoutEditError(`Panel "${panelIdB}" is not in the layout.`);

    const stateA = nodeA.componentState;
    const titleA = nodeA.title;
    nodeA.componentState = nodeB.componentState;
    nodeA.title = nodeB.title;
    nodeB.componentState = stateA;
    nodeB.title = titleA;
    return copy;
}

/**
 * The layout with the panel resized along its nearest shared row/column container.
 */
export function ResizePanel(
    layout: GoldenLayoutConfigLike | null | undefined,
    panelId: string,
    size: { widthPct?: number; heightPct?: number },
): GoldenLayoutConfigLike {
    const copy = cloneLayout(layout);
    const path = copy.root ? findPath(copy.root, panelId, []) : null;
    if (!copy.root || !path) throw new LayoutEditError(`Panel "${panelId}" is not in the layout.`);
    if (size.widthPct === undefined && size.heightPct === undefined) throw new LayoutEditError('Give widthPct, heightPct or both.');
    if (size.widthPct !== undefined) resizeAlong(copy.root, path, 'row', size.widthPct, panelId);
    if (size.heightPct !== undefined) resizeAlong(copy.root, path, 'column', size.heightPct, panelId);
    return copy;
}

/** A compact tree of the layout: containers with integer percentage sizes and panels with their IDs. */
export function SimplifyLayout(layout: GoldenLayoutConfigLike | null | undefined): SimplifiedLayoutNode | null {
    const root = rootOf(layout);
    return root ? simplify(root, false) : null;
}

function assertValidPosition(position: PanelPosition): void {
    const placement: string | undefined = position.placement;
    if (placement === 'end') return;
    if (!PANEL_PLACEMENTS.some(allowed => allowed === placement)) {
        const shown = typeof placement === 'string' ? `"${placement}"` : String(placement);
        throw new LayoutEditError(`position.placement must be one of ${[...PANEL_PLACEMENTS, 'end'].join(', ')}; got ${shown}.`);
    }
    const relativeTo: string | undefined = 'relativeTo' in position ? position.relativeTo : undefined;
    if (typeof relativeTo !== 'string' || !relativeTo.trim()) {
        throw new LayoutEditError(`position.relativeTo is required for placement "${placement}".`);
    }
}

function cloneJson<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function cloneLayout(layout: GoldenLayoutConfigLike | null | undefined): EditableLayout {
    return JSON.parse(JSON.stringify(layout ?? CreateDefaultGoldenLayoutConfig())) as EditableLayout;
}

function rootOf(layout: GoldenLayoutConfigLike | null | undefined): LayoutItem | undefined {
    return (layout as EditableLayout | null | undefined)?.root;
}

function componentItem(panel: DashboardPanel): LayoutItem {
    return {
        type: 'component', content: [], size: 1, sizeUnit: 'fr', minSizeUnit: 'px', id: '', maximised: false, isClosable: true,
        reorderEnabled: true, title: panel.title, componentType: 'dashboard-panel', componentState: panel,
    };
}

function stackItem(content: LayoutItem[]): LayoutItem {
    return { type: 'stack', content, size: 50, sizeUnit: '%', minSizeUnit: 'px', id: '', isClosable: true, maximised: false, activeItemIndex: 0 };
}

function groupItem(type: 'row' | 'column', content: LayoutItem[]): LayoutItem {
    return { type, content, size: 1, sizeUnit: 'fr', minSizeUnit: 'px', id: '', isClosable: true };
}

function findPath(node: LayoutItem, panelId: string, path: LayoutPathStep[]): LayoutPathStep[] | null {
    if (node.type === 'component') return node.componentState?.id === panelId ? path : null;
    for (let i = 0; i < node.content.length; i++) {
        const found = findPath(node.content[i], panelId, [...path, { kind: node.type, index: i }]);
        if (found) return found;
    }
    return null;
}

function findComponent(node: LayoutItem | undefined, panelId: string): LayoutItem | null {
    if (!node) return null;
    if (node.type === 'component') return node.componentState?.id === panelId ? node : null;
    for (const child of node.content) {
        const found = findComponent(child, panelId);
        if (found) return found;
    }
    return null;
}

function locate(node: LayoutItem, panelId: string, parent: LayoutItem | null = null, indexInParent = -1): PanelLocation | null {
    if (node.type === 'stack') {
        return node.content.some(c => c.componentState?.id === panelId) ? { stack: node, parent, indexInParent } : null;
    }
    if (node.type === 'component') return null;
    for (let i = 0; i < node.content.length; i++) {
        const found = locate(node.content[i], panelId, node, i);
        if (found) return found;
    }
    return null;
}

function appendToRoot(root: LayoutItem, newStack: LayoutItem): LayoutItem {
    const row = root.type === 'row' ? root : groupItem('row', [root]);
    row.content.push(newStack);
    shareEvenly(row.content);
    return row;
}

function addTab(stack: LayoutItem, item: LayoutItem): void {
    stack.content.push(item);
    stack.activeItemIndex = stack.content.length - 1;
}

function splitBeside(root: LayoutItem, location: PanelLocation, newStack: LayoutItem, placement: SidePlacement): LayoutItem {
    const { stack, parent, indexInParent } = location;
    const axis: 'row' | 'column' = placement === 'left' || placement === 'right' ? 'row' : 'column';
    const after = placement === 'right' || placement === 'below';
    if (parent && parent.type === axis) {
        parent.content.splice(indexInParent + (after ? 1 : 0), 0, newStack);
        shareEvenly(parent.content);
        return root;
    }
    const wrapper = groupItem(axis, after ? [stack, newStack] : [newStack, stack]);
    wrapper.size = stack.size;
    wrapper.sizeUnit = stack.sizeUnit;
    shareEvenly(wrapper.content);
    if (!parent) return wrapper;
    parent.content[indexInParent] = wrapper;
    return root;
}

function removeTab(stack: LayoutItem, panelId: string): void {
    const index = stack.content.findIndex(c => c.componentState?.id === panelId);
    stack.content.splice(index, 1);
    const active = stack.activeItemIndex ?? 0;
    stack.activeItemIndex = clamp(active > index ? active - 1 : active, 0, Math.max(0, stack.content.length - 1));
}

function prune(node: LayoutItem): LayoutItem | undefined {
    if (node.type === 'component') return node;
    if (node.type === 'stack') return node.content.length ? node : undefined;
    const kept = node.content.map(prune).filter((c): c is LayoutItem => !!c);
    if (kept.length === 0) return undefined;
    if (kept.length === 1) {
        const only = kept[0];
        only.size = node.size;
        only.sizeUnit = node.sizeUnit;
        return only;
    }
    if (kept.length < node.content.length) shareEvenlyIfNeeded(kept);
    node.content = kept;
    return node;
}

function shareEvenly(items: LayoutItem[]): void {
    const each = Math.floor(100 / items.length);
    items.forEach((item, i) => setPercent(item, i === 0 ? 100 - each * (items.length - 1) : each));
}

function shareEvenlyIfNeeded(items: LayoutItem[]): void {
    const percentTotal = sum(items.map(item => (item.sizeUnit === '%' ? item.size : 0)));
    if (Math.round(percentTotal) !== 100) shareEvenly(items);
}

function resizeAlong(root: LayoutItem, path: LayoutPathStep[], axis: 'row' | 'column', pct: number, panelId: string): void {
    const dimension = axis === 'row' ? 'width' : 'height';
    if (!Number.isFinite(pct)) throw new LayoutEditError(`The ${dimension} must be a finite percentage.`);
    const slot = nearestSlot(root, path, axis);
    if (!slot) throw new LayoutEditError(`Panel "${panelId}" has no ${dimension} to change: it does not share a ${axis} with other panels.`);
    setShare(slot.container.content, slot.index, pct);
}

function nearestSlot(root: LayoutItem, path: LayoutPathStep[], axis: 'row' | 'column'): ItemSlot | null {
    let node = root;
    let slot: ItemSlot | null = null;
    for (const step of path) {
        if (node.type === axis && node.content.length > 1) slot = { container: node, index: step.index };
        node = node.content[step.index];
    }
    return slot;
}

function setShare(items: LayoutItem[], index: number, pct: number): void {
    const floor = Math.min(MIN_PCT, Math.floor(100 / items.length));
    const target = clamp(Math.round(pct), floor, Math.min(MAX_PCT, 100 - floor * (items.length - 1)));
    const otherShares = currentShares(items).filter((_, i) => i !== index);
    const otherSizes = apportion(100 - target, otherShares, floor);
    items.filter((_, i) => i !== index).forEach((item, i) => setPercent(item, otherSizes[i]));
    setPercent(items[index], target);
}

function currentShares(items: LayoutItem[]): number[] {
    const sizes = items.map(readSize);
    const percentTotal = sum(sizes.filter(s => s.unit === '%').map(s => s.value));
    const fractionTotal = sum(sizes.filter(s => s.unit === 'fr').map(s => s.value));
    const fractionSpace = Math.round(percentTotal) < 100 ? 100 - percentTotal : 50;
    const amounts = sizes.map(s => (s.unit === '%' ? s.value : (fractionSpace * s.value) / fractionTotal));
    const total = sum(amounts);
    return amounts.map(amount => (amount * 100) / total);
}

function readSize(item: LayoutItem): ItemSize {
    if (Number.isFinite(item.size) && item.size > 0) {
        if (item.sizeUnit === '%') return { unit: '%', value: item.size };
        if (item.sizeUnit === 'fr') return { unit: 'fr', value: item.size };
    }
    return { unit: 'fr', value: 1 };
}

function apportion(total: number, weights: number[], floor: number, atFloor: ReadonlySet<number> = new Set()): number[] {
    const freeTotal = total - floor * atFloor.size;
    const freeWeight = sum(weights.filter((_, i) => !atFloor.has(i)));
    const parts = weights.map((weight, i) => (atFloor.has(i) ? floor : (freeTotal * weight) / freeWeight));
    const below = parts.flatMap((part, i) => (!atFloor.has(i) && part < floor ? [i] : []));
    return below.length > 0 ? apportion(total, weights, floor, new Set([...atFloor, ...below])) : roundToTotal(parts, total);
}

function roundToTotal(parts: number[], total: number): number[] {
    const rounded = parts.map(part => Math.floor(part));
    const left = total - sum(rounded);
    const byRemainder = parts.map((_, i) => i).sort((a, b) => parts[b] - rounded[b] - (parts[a] - rounded[a]));
    byRemainder.slice(0, left).forEach(i => rounded[i]++);
    return rounded;
}

function setPercent(item: LayoutItem, pct: number): void {
    item.size = pct;
    item.sizeUnit = '%';
}

function clamp(value: number, low: number, high: number): number {
    return Math.max(low, Math.min(high, value));
}

function sum(values: number[]): number {
    return values.reduce((total, value) => total + value, 0);
}

function simplify(node: LayoutItem, sized: boolean): SimplifiedLayoutNode {
    if (node.type === 'component') {
        return { kind: 'panel', panelId: node.componentState?.id, title: node.componentState?.title ?? node.title };
    }
    const out: SimplifiedLayoutNode = { kind: node.type, children: node.content.map(c => simplify(c, true)) };
    if (sized && node.sizeUnit === '%') out.sizePct = Math.round(node.size);
    return out;
}
