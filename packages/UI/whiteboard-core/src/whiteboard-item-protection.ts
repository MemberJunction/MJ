import { NormalizeWhiteboardTag, WhiteboardAuthor, WhiteboardItem } from './whiteboard-state.js';

/**
 * Every item kind the board knows — the runtime companion to `WhiteboardItem['Kind']`, so a
 * rule's `Kind` can be told apart from a typo once the union has been erased. A `Record` over the
 * union, so adding a kind to `WhiteboardItem` without listing it here fails to compile (a missing
 * kind would otherwise make rules naming it drop silently).
 */
const KNOWN_KINDS: Record<WhiteboardItem['Kind'], true> = {
  sticky: true, shape: true, text: true, image: true, ink: true,
  connector: true, highlight: true, markdown: true, html: true, artifact: true
};
const WHITEBOARD_ITEM_KINDS = Object.keys(KNOWN_KINDS) as WhiteboardItem['Kind'][];

/**
 * Something a USER can do to an EXISTING item through a board gesture.
 *
 *  - `edit`      — change its content: dblclick editors, the context menu's Edit, the widget
 *                  header's Edit HTML, the rich editor's Apply / Done;
 *  - `restyle`   — font size / family / weight, colour (context menu Restyle…, toolbar style
 *                  picks while it is selected);
 *  - `resize`    — the selection handles;
 *  - `duplicate` — the context menu's Duplicate;
 *  - `delete`    — eraser, Delete / Backspace, context menu Delete, the widget header's Remove,
 *                  clicking a highlight to dismiss it, and deleting the page that holds it.
 *                  Deleting an item also MOVES the connectors anchored to it (their ends freeze
 *                  in place), so it is refused when one of those may not move
 *                  ({@link UserDeletableItems});
 *  - `move`      — dragging it (alone or as part of a group);
 *  - `reorder`   — Bring to front / Send to back.
 *
 * Undo / Redo are not a separate operation: a step is classified into the operations above by
 * what it would change (see {@link CanUserApplyStateStep}).
 */
export type WhiteboardItemOperation = 'edit' | 'restyle' | 'resize' | 'duplicate' | 'delete' | 'move' | 'reorder';

/** Every {@link WhiteboardItemOperation}, for validation. */
export const WHITEBOARD_ITEM_OPERATIONS: readonly WhiteboardItemOperation[] = [
  'edit', 'restyle', 'resize', 'duplicate', 'delete', 'move', 'reorder'
];

/** What a protected item still allows when its rule names no `Allow`: moving it and z-order. */
export const WHITEBOARD_PROTECTED_DEFAULT_ALLOW: readonly WhiteboardItemOperation[] = Object.freeze(['move', 'reorder']);

/**
 * One protection rule. An item MATCHES when every matcher the rule sets matches (an omitted
 * matcher matches anything), and a matched item refuses every user gesture except those in
 * {@link Allow}.
 *
 * A rule with no matchers at all (`{}`) protects EVERY item. That is deliberate and different
 * from `ReadOnly`: the user can still add new items and move existing ones, but cannot change
 * or remove what is already there.
 */
export interface WhiteboardItemProtectionRule {
  /** Match items of this kind, or of any of these kinds. Omit to match every kind. */
  Kind?: WhiteboardItem['Kind'] | readonly WhiteboardItem['Kind'][];
  /** Match items placed by this author. Omit to match either. */
  Author?: WhiteboardAuthor;
  /**
   * Match items carrying this role tag ({@link WhiteboardItem} `Tag`), compared the way the
   * engine stores tags: trimmed, case-sensitive. Omit to match any tag or none.
   */
  Tag?: string;
  /**
   * What a matched item still allows. Omit for {@link WHITEBOARD_PROTECTED_DEFAULT_ALLOW}
   * (`['move', 'reorder']`); `[]` allows nothing. When several rules match one item an
   * operation is allowed only if EVERY matching rule allows it.
   */
  Allow?: readonly WhiteboardItemOperation[];
}

/**
 * A host's item-protection policy: a list of rules, or `null` (the default) for none — every
 * gesture on every item behaves as it always has.
 *
 * Protection governs USER GESTURES only. The engine ({@link WhiteboardState}) is never gated, so
 * the agent's channel tools and any embedder code calling `UpdateItem` / `RemoveItem` keep
 * working — which is the point: a host saves a learner's answer INTO the agent's protected
 * widget. Embedders who also want engine-level enforcement have the cancelable
 * `ItemUpdating$` / `ItemRemoving$` events.
 */
export type WhiteboardItemProtection = readonly WhiteboardItemProtectionRule[] | null;

/** One rule after normalization: matchers resolved, allow set built. */
interface NormalizedRule {
  Kinds: ReadonlySet<WhiteboardItem['Kind']> | null;
  Author: WhiteboardAuthor | null;
  Tag: string | null;
  Allow: ReadonlySet<WhiteboardItemOperation>;
}

/**
 * Cache of normalized rule lists, keyed by the policy array. Only arrays PRODUCED by
 * {@link NormalizeWhiteboardItemProtection} (deep-frozen; what the components hold) are cached:
 * a caller passing its own array — even a shallow-frozen one whose rules it later mutates — gets a
 * fresh answer every time, never a stale one.
 */
const normalizedOutputs = new WeakSet<readonly WhiteboardItemProtectionRule[]>();
const normalizedCache = new WeakMap<readonly WhiteboardItemProtectionRule[], NormalizedRule[]>();

/**
 * Normalize a host-supplied policy into the frozen value the board holds.
 *
 * The input is typed, but a realtime channel's `BindSurface` (and a session config) can assign
 * JSON, and a static template attribute hands over a string. Anything that is not an array
 * reads as `null`. Inside the array, a rule that is not an object, names an unknown `Author`,
 * has a non-string `Tag`, or has a `Kind` naming no real kind is DROPPED — a malformed rule
 * must fail to "matches nothing", never to "matches everything". Unknown `Allow` entries are
 * dropped; a non-array `Allow` reads as omitted. An array whose every rule was dropped reads as
 * `null`.
 *
 * The result is a frozen deep copy, so a consumer mutating their own array later changes
 * their array, not the policy being enforced.
 */
export function NormalizeWhiteboardItemProtection(value: unknown): WhiteboardItemProtection {
  if (!Array.isArray(value)) {
    return null;
  }
  const kept: WhiteboardItemProtectionRule[] = [];
  for (const entry of value) {
    const rule = normalizeRule(entry);
    if (rule) {
      kept.push(rule);
    }
  }
  if (kept.length === 0) {
    return null;
  }
  const frozen = Object.freeze(kept);
  normalizedOutputs.add(frozen);
  return frozen;
}

function normalizeRule(entry: unknown): WhiteboardItemProtectionRule | null {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    return null;
  }
  const raw = entry as Record<string, unknown>;
  const rule: WhiteboardItemProtectionRule = {};
  if (raw['Kind'] !== undefined) {
    const kinds = (Array.isArray(raw['Kind']) ? raw['Kind'] : [raw['Kind']])
      .filter((k): k is WhiteboardItem['Kind'] => typeof k === 'string' && (WHITEBOARD_ITEM_KINDS as readonly string[]).includes(k));
    if (kinds.length === 0) {
      return null;
    }
    rule.Kind = Object.freeze(kinds);
  }
  if (raw['Author'] !== undefined) {
    if (raw['Author'] !== 'user' && raw['Author'] !== 'agent') {
      return null;
    }
    rule.Author = raw['Author'];
  }
  if (raw['Tag'] !== undefined) {
    if (typeof raw['Tag'] !== 'string') {
      return null;
    }
    const tag = NormalizeWhiteboardTag(raw['Tag']);
    if (tag === undefined) {
      return null; // a blank tag matches no stored tag (the engine stores blank as "no tag")
    }
    rule.Tag = tag;
  }
  if (Array.isArray(raw['Allow'])) {
    rule.Allow = Object.freeze(raw['Allow'].filter((op): op is WhiteboardItemOperation =>
      typeof op === 'string' && (WHITEBOARD_ITEM_OPERATIONS as readonly string[]).includes(op)));
  }
  return Object.freeze(rule);
}

function normalizedRules(rules: readonly WhiteboardItemProtectionRule[]): NormalizedRule[] {
  const cacheable = normalizedOutputs.has(rules);
  const hit = cacheable ? normalizedCache.get(rules) : undefined;
  if (hit) {
    return hit;
  }
  const built = rules.map((r): NormalizedRule => ({
    Kinds: r.Kind === undefined ? null : new Set(Array.isArray(r.Kind) ? r.Kind : [r.Kind as WhiteboardItem['Kind']]),
    Author: r.Author ?? null,
    Tag: r.Tag === undefined ? null : r.Tag.trim(),
    Allow: new Set(r.Allow ?? WHITEBOARD_PROTECTED_DEFAULT_ALLOW)
  }));
  if (cacheable) {
    normalizedCache.set(rules, built);
  }
  return built;
}

function ruleMatches(rule: NormalizedRule, item: WhiteboardItem): boolean {
  return (rule.Kinds === null || rule.Kinds.has(item.Kind))
    && (rule.Author === null || rule.Author === item.Author)
    && (rule.Tag === null || rule.Tag === item.Tag);
}

/**
 * Is `item` protected under `rules` — does at least one rule match it?
 *
 * `== null` deliberately (the package compiles with `strictNullChecks: false`): an `undefined`
 * policy reads as none rather than throwing.
 */
export function IsItemProtected(rules: WhiteboardItemProtection, item: WhiteboardItem): boolean {
  if (rules == null || rules.length === 0) {
    return false;
  }
  return normalizedRules(rules).some((r) => ruleMatches(r, item));
}

/**
 * May the USER apply `op` to `item` under `rules`? `true` when no rule matches the item, or
 * when every matching rule's `Allow` includes `op`.
 *
 * This is the ONE predicate every user-gesture door on the board reads — the context menu, the
 * dblclick editors, the widget header buttons, the resize handles, drag, the eraser, the Delete
 * key, highlight dismissal, toolbar style picks, page deletion and Undo / Redo — so a door
 * cannot be protected in one place and open in another. The item delete doors read it through
 * {@link CanUserDelete} / {@link UserDeletableItems}, which add the connectors a delete would move.
 */
export function CanUserApply(rules: WhiteboardItemProtection, item: WhiteboardItem, op: WhiteboardItemOperation): boolean {
  if (rules == null || rules.length === 0) {
    return true;
  }
  for (const rule of normalizedRules(rules)) {
    if (ruleMatches(rule, item) && !rule.Allow.has(op)) {
      return false;
    }
  }
  return true;
}

/** Fields that are not the user's to change and never differ between versions of one item. */
const IDENTITY_FIELDS: ReadonlySet<string> = new Set(['ID', 'Kind', 'Author']);
/**
 * Fields whose change is a MOVE: position, ink points, and a connector's ends — whether an end
 * floats at a point or is anchored to an item. Re-anchoring an end (`FromItemID` / `ToItemID`)
 * changes where it sits, not what the connector says; removing the anchored item does exactly
 * that, so the Undo of deleting the user's own item re-anchors a protected connector as a move.
 */
const MOVE_FIELDS: ReadonlySet<string> = new Set(['X', 'Y', 'Points', 'FromPoint', 'ToPoint', 'FromItemID', 'ToItemID']);
/** The MOVE fields that position by points or anchors rather than X / Y (never part of a resize). */
const POINT_FIELDS: readonly string[] = ['Points', 'FromPoint', 'ToPoint', 'FromItemID', 'ToItemID'];
const REORDER_FIELDS: ReadonlySet<string> = new Set(['Z']);
const RESIZE_FIELDS: ReadonlySet<string> = new Set(['W', 'H']);
const RESTYLE_FIELDS: ReadonlySet<string> = new Set([
  'FontSize', 'FontFamily', 'FontWeight', 'Color', 'Tint', 'StrokeWidth', 'Rotation', 'Shape'
]);

/** Which operation a change to `field` amounts to. Anything unlisted is content: `edit`. */
function operationForField(field: string): WhiteboardItemOperation | null {
  if (IDENTITY_FIELDS.has(field)) {
    return null;
  }
  if (MOVE_FIELDS.has(field)) {
    return 'move';
  }
  if (REORDER_FIELDS.has(field)) {
    return 'reorder';
  }
  if (RESIZE_FIELDS.has(field)) {
    return 'resize';
  }
  if (RESTYLE_FIELDS.has(field)) {
    return 'restyle';
  }
  return 'edit';
}

function sameFieldValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    // `undefined` and an absent key are the same thing to a persisted item
    return (a ?? null) === (b ?? null);
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The operations that turning `from` into `to` amounts to (two versions of the same item).
 * Exported for tests and for hosts that want to explain a refusal.
 */
export function ClassifyWhiteboardItemChange(from: WhiteboardItem, to: WhiteboardItem): Set<WhiteboardItemOperation> {
  const ops = new Set<WhiteboardItemOperation>();
  // Items are plain persisted records; compare them field by field without knowing the kind.
  const fromFields = new Map<string, unknown>(Object.entries(from));
  const toFields = new Map<string, unknown>(Object.entries(to));
  const fields = new Set([...fromFields.keys(), ...toFields.keys()]);
  for (const field of fields) {
    const op = operationForField(field);
    if (op && !sameFieldValue(fromFields.get(field), toFields.get(field))) {
      ops.add(op);
    }
  }
  // A resize from a top or left handle moves X / Y with W / H. That is one resize, not a resize
  // plus a move — otherwise `Allow: ['resize']` would permit the gesture but refuse its Undo.
  if (ops.has('resize') && ops.has('move') && !pointsChanged(fromFields, toFields)) {
    ops.delete('move');
  }
  return ops;
}

/** Whether a POINT-based position (ink points, connector ends) changed — a real move, never a resize. */
function pointsChanged(from: Map<string, unknown>, to: Map<string, unknown>): boolean {
  return POINT_FIELDS.some((f) => !sameFieldValue(from.get(f), to.get(f)));
}

/**
 * May the USER apply a whole-board state step — an Undo or Redo — that turns the items in
 * `current` (every page) into the items in `target` (every page)?
 *
 * A step is refused when it would DELETE a currently protected item whose rules forbid
 * `delete`, or CHANGE one in a way its rules forbid (see {@link ClassifyWhiteboardItemChange}).
 * Restoring an item that does not exist now is never refused: that adds, and protection is
 * about what already exists. Only protected items are compared, so the cost is proportional to
 * them, not to the board.
 *
 * Why this exists: Undo restores a whole-board SNAPSHOT and so bypasses the per-item events, so
 * without it a user pressing Ctrl+Z — or the agent toast's Undo — right after the agent placed
 * a protected widget would delete it.
 */
export function CanUserApplyStateStep(
  rules: WhiteboardItemProtection,
  current: readonly WhiteboardItem[],
  target: readonly WhiteboardItem[] | null
): boolean {
  if (rules == null || rules.length === 0 || target == null) {
    return true;
  }
  let targetById: Map<string, WhiteboardItem> | null = null;
  for (const item of current) {
    if (!IsItemProtected(rules, item)) {
      continue;
    }
    targetById ??= new Map(target.map((t) => [t.ID, t]));
    const after = targetById.get(item.ID);
    if (!after) {
      if (!CanUserApply(rules, item, 'delete')) {
        return false;
      }
      continue;
    }
    for (const op of ClassifyWhiteboardItemChange(item, after)) {
      if (!CanUserApply(rules, item, op)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Which of `targets` the USER may delete together, as ONE gesture, from a page holding `pageItems`.
 *
 * A target is deletable when its own rules allow `delete` AND deleting it would not move a
 * protected connector that may not be moved. Removing an item re-anchors every connector end
 * attached to it to a fixed point (see `WhiteboardState.RemoveItem`), which is a `move` of that
 * connector — and its Undo is a move back. Checking it here keeps the gesture and its Undo in
 * agreement: a delete the user can make is a delete the user can undo. A connector that is
 * itself among the deletable targets is removed, not moved, so it does not block.
 *
 * Every user delete door reads this (through `CanUserDelete` or directly): the eraser, the
 * Delete / Backspace key (mixed selections drop the members it refuses), the context menu, the
 * widget header's Remove and highlight dismissal. With no policy every target is returned.
 */
export function UserDeletableItems(
  rules: WhiteboardItemProtection,
  targets: readonly WhiteboardItem[],
  pageItems: readonly WhiteboardItem[]
): WhiteboardItem[] {
  if (rules == null || rules.length === 0) {
    return [...targets];
  }
  let kept = targets.filter((item) => CanUserApply(rules, item, 'delete'));
  if (kept.length === 0) {
    return kept;
  }
  // The connectors a delete could move — protected ones whose rules forbid `move` — indexed by
  // the item each end is anchored to (the same exact-ID match `RemoveItem` re-anchors by).
  const pinnedByAnchor = new Map<string, string[]>();
  for (const c of pageItems) {
    if (c.Kind !== 'connector' || CanUserApply(rules, c, 'move')) {
      continue;
    }
    for (const anchor of new Set([c.FromItemID, c.ToItemID])) {
      if (anchor) {
        pinnedByAnchor.set(anchor, [...(pinnedByAnchor.get(anchor) ?? []), c.ID]);
      }
    }
  }
  if (pinnedByAnchor.size === 0) {
    return kept;
  }
  // Repeat until nothing more drops: a dropped target STAYS on the board, so a pinned connector
  // that was only exempt because it was being removed with it (a connector anchored to a
  // connector the agent drew) now moves after all, and its other end's target must drop too.
  for (;;) {
    const removing = new Set(kept.map((item) => item.ID));
    const next = kept.filter((item) => (pinnedByAnchor.get(item.ID) ?? []).every((connId) => removing.has(connId)));
    if (next.length === kept.length) {
      return kept;
    }
    kept = next;
  }
}

/**
 * May the USER delete `item` from a page holding `pageItems`? Its rules allow `delete`, and no
 * protected connector that may not move is anchored to it — see {@link UserDeletableItems}.
 */
export function CanUserDelete(rules: WhiteboardItemProtection, item: WhiteboardItem, pageItems: readonly WhiteboardItem[]): boolean {
  return UserDeletableItems(rules, [item], pageItems).length === 1;
}

/**
 * Does `items` (one page's) hold an item the user may not delete? Deleting a page deletes
 * everything on it, so such a page offers no delete.
 */
export function HoldsUndeletableItem(rules: WhiteboardItemProtection, items: readonly WhiteboardItem[]): boolean {
  if (rules == null || rules.length === 0) {
    return false;
  }
  return items.some((item) => !CanUserApply(rules, item, 'delete'));
}
