import { describe, it, expect, beforeEach } from 'vitest';
import { WhiteboardItem, WhiteboardState } from '../whiteboard-state.js';
import {
  CanUserApply, CanUserApplyStateStep, CanUserDelete, HoldsUndeletableItem, IsItemProtected, UserDeletableItems,
  NormalizeWhiteboardItemProtection, WHITEBOARD_ITEM_OPERATIONS, ClassifyWhiteboardItemChange,
  WhiteboardItemOperation, WhiteboardItemProtection, WhiteboardItemProtectionRule
} from '../whiteboard-item-protection.js';
import { BuildWhiteboardContextMenu, WhiteboardContextMenuActionID } from '../whiteboard-context-menu.js';

/**
 * ITEM PROTECTION — the pure predicate every user-gesture door reads (MJ#7079): rule matching,
 * normalization of host / JSON input, the Allow intersection, the undo/redo step check and the
 * page-delete check, plus the context-menu builder under a policy.
 */

/** The policy a learning host sets: the agent's widgets are not the learner's to change. */
const AGENT_WIDGETS: WhiteboardItemProtection = [{ Kind: 'html', Author: 'agent' }];

function makeItem(state: WhiteboardState, kind: WhiteboardItem['Kind'], author: 'user' | 'agent' = 'user', tag?: string): WhiteboardItem {
  const base = { Tag: tag };
  switch (kind) {
    case 'sticky': return state.AddItem({ ...base, Kind: 'sticky', X: 0, Y: 0, Text: 'note' }, author)!;
    case 'shape': return state.AddItem({ ...base, Kind: 'shape', Shape: 'rect', X: 0, Y: 0, W: 100, H: 60, Label: 'box' }, author)!;
    case 'text': return state.AddItem({ ...base, Kind: 'text', X: 0, Y: 0, Text: 'label' }, author)!;
    case 'image': return state.AddItem({ ...base, Kind: 'image', X: 0, Y: 0, Name: 'pic.png' }, author)!;
    case 'ink': return state.AddItem({ ...base, Kind: 'ink', Points: [{ X: 0, Y: 0 }, { X: 10, Y: 5 }], Color: '#fbbf24', StrokeWidth: 4 }, author)!;
    case 'connector': return state.AddItem({ ...base, Kind: 'connector', FromPoint: { X: 0, Y: 0 }, ToPoint: { X: 50, Y: 50 } }, author)!;
    case 'highlight': return state.AddItem({ ...base, Kind: 'highlight', X: 0, Y: 0, W: 80, H: 40 }, author)!;
    case 'markdown': return state.AddItem({ ...base, Kind: 'markdown', X: 0, Y: 0, W: 280, Markdown: '## hi' }, author)!;
    case 'html': return state.AddItem({ ...base, Kind: 'html', X: 0, Y: 0, W: 360, H: 240, Html: '<p>w</p>', Title: 'W' }, author)!;
    case 'artifact': return state.AddItem({ ...base, Kind: 'artifact', ArtifactID: '11111111-1111-4111-8111-111111111111', ArtifactType: 'Diagram', Mode: 'Live', Title: 'ICF Architecture', X: 0, Y: 0, W: 480, H: 320 }, author)!;
  }
}

const ALL_KINDS: WhiteboardItem['Kind'][] = ['sticky', 'shape', 'text', 'image', 'ink', 'connector', 'highlight', 'markdown', 'html', 'artifact'];

describe('IsItemProtected / CanUserApply — matching', () => {
  let state: WhiteboardState;
  beforeEach(() => {
    state = new WhiteboardState();
  });

  it('null / undefined / [] protect nothing and allow every operation on every kind', () => {
    for (const kind of ALL_KINDS) {
      const item = makeItem(state, kind, 'agent');
      for (const policy of [null, undefined, []] as WhiteboardItemProtection[]) {
        expect(IsItemProtected(policy, item)).toBe(false);
        for (const op of WHITEBOARD_ITEM_OPERATIONS) {
          expect(CanUserApply(policy, item, op)).toBe(true);
        }
      }
    }
  });

  it('matches on Kind AND Author together: the agent widget, not the user widget, not the agent sticky', () => {
    const agentWidget = makeItem(state, 'html', 'agent');
    const userWidget = makeItem(state, 'html', 'user');
    const agentSticky = makeItem(state, 'sticky', 'agent');
    expect(IsItemProtected(AGENT_WIDGETS, agentWidget)).toBe(true);
    expect(IsItemProtected(AGENT_WIDGETS, userWidget)).toBe(false);
    expect(IsItemProtected(AGENT_WIDGETS, agentSticky)).toBe(false);
  });

  it('default Allow is move + reorder; edit / restyle / resize / duplicate / delete are refused', () => {
    const w = makeItem(state, 'html', 'agent');
    const allowed = WHITEBOARD_ITEM_OPERATIONS.filter((op) => CanUserApply(AGENT_WIDGETS, w, op));
    expect(allowed).toEqual(['move', 'reorder']);
  });

  it('Allow re-opens exactly what it lists; [] allows nothing', () => {
    const w = makeItem(state, 'html', 'agent');
    const editable: WhiteboardItemProtection = [{ Kind: 'html', Allow: ['edit', 'move'] }];
    expect(WHITEBOARD_ITEM_OPERATIONS.filter((op) => CanUserApply(editable, w, op))).toEqual(['edit', 'move']);
    const frozen: WhiteboardItemProtection = [{ Kind: 'html', Allow: [] }];
    expect(WHITEBOARD_ITEM_OPERATIONS.filter((op) => CanUserApply(frozen, w, op))).toEqual([]);
  });

  it('several matching rules INTERSECT: an op is allowed only if every matching rule allows it', () => {
    const w = makeItem(state, 'html', 'agent', 'quiz');
    const policy: WhiteboardItemProtection = [
      { Kind: 'html', Allow: ['move', 'reorder', 'resize'] },
      { Tag: 'quiz', Allow: ['move'] }
    ];
    expect(WHITEBOARD_ITEM_OPERATIONS.filter((op) => CanUserApply(policy, w, op))).toEqual(['move']);
  });

  it('Kind accepts a list', () => {
    const md = makeItem(state, 'markdown', 'agent');
    const sticky = makeItem(state, 'sticky', 'agent');
    const policy: WhiteboardItemProtection = [{ Kind: ['html', 'markdown'], Author: 'agent' }];
    expect(IsItemProtected(policy, md)).toBe(true);
    expect(IsItemProtected(policy, sticky)).toBe(false);
  });

  it('Tag matches the stored tag (trimmed, case-sensitive); an untagged item never matches a Tag rule', () => {
    const tagged = makeItem(state, 'shape', 'user', '  slot ');
    const untagged = makeItem(state, 'shape', 'user');
    const policy = NormalizeWhiteboardItemProtection([{ Tag: ' slot' }]);
    expect(IsItemProtected(policy, tagged)).toBe(true);
    expect(IsItemProtected(policy, untagged)).toBe(false);
    expect(IsItemProtected(NormalizeWhiteboardItemProtection([{ Tag: 'Slot' }]), tagged)).toBe(false);
  });

  it('a rule with no matchers ({}) protects EVERY item (documented: not the same as ReadOnly)', () => {
    const policy: WhiteboardItemProtection = [{}];
    for (const kind of ALL_KINDS) {
      expect(IsItemProtected(policy, makeItem(state, kind, 'user'))).toBe(true);
    }
  });
});

describe('NormalizeWhiteboardItemProtection — host / JSON input', () => {
  it('non-arrays read as null (a static template attribute hands over a string)', () => {
    for (const junk of ['html', 42, {}, true, undefined, null]) {
      expect(NormalizeWhiteboardItemProtection(junk)).toBeNull();
    }
  });

  it('drops malformed RULES rather than widening them: they fail to "matches nothing"', () => {
    const dropped = [
      null, 'html', 7, [],
      { Author: 'robot' },
      { Tag: 12 },
      { Tag: '   ' },
      { Kind: 'widget' },
      { Kind: ['nope', 'also-nope'] }
    ];
    expect(NormalizeWhiteboardItemProtection(dropped)).toBeNull();
  });

  it('keeps good rules beside dropped ones, filters unknown kinds and Allow entries', () => {
    const out = NormalizeWhiteboardItemProtection([
      { Author: 'robot' },
      { Kind: ['html', 'bogus'], Author: 'agent', Allow: ['move', 'teleport'] }
    ]);
    expect(out).toEqual([{ Kind: ['html'], Author: 'agent', Allow: ['move'] }]);
  });

  it('returns a frozen copy: mutating the caller array afterwards changes nothing enforced', () => {
    const mine = [{ Kind: 'html' as const, Author: 'agent' as const }];
    const held = NormalizeWhiteboardItemProtection(mine);
    mine.length = 0;
    expect(held).toHaveLength(1);
    expect(Object.isFrozen(held)).toBe(true);
    expect(Object.isFrozen(held![0])).toBe(true);
  });
});

describe('ClassifyWhiteboardItemChange — classifying a change', () => {
  let state: WhiteboardState;
  beforeEach(() => {
    state = new WhiteboardState();
  });

  const opsOf = (from: WhiteboardItem, patch: Partial<Record<string, unknown>>): WhiteboardItemOperation[] =>
    [...ClassifyWhiteboardItemChange(from, { ...from, ...patch } as WhiteboardItem)].sort();

  it('X/Y/Points are move, Z is reorder, W/H resize, font/colour/tint restyle, content edit', () => {
    const w = makeItem(state, 'html', 'agent');
    expect(opsOf(w, { X: 50, Y: 9 })).toEqual(['move']);
    expect(opsOf(w, { Z: 99 })).toEqual(['reorder']);
    expect(opsOf(w, { W: 10, H: 10 })).toEqual(['resize']);
    expect(opsOf(w, { Html: '<p>changed</p>' })).toEqual(['edit']);
    expect(opsOf(w, { Title: 'New' })).toEqual(['edit']);
    expect(opsOf(w, { Tag: 'quiz' })).toEqual(['edit']);
    const s = makeItem(state, 'sticky', 'agent');
    expect(opsOf(s, { FontSize: 20, Tint: 'pink' })).toEqual(['restyle']);
    const ink = makeItem(state, 'ink', 'agent');
    expect(opsOf(ink, { Points: [{ X: 5, Y: 5 }, { X: 15, Y: 10 }] })).toEqual(['move']);
  });

  it('an identical copy is no change; undefined and an absent key are the same', () => {
    const w = makeItem(state, 'html', 'agent');
    expect(opsOf(w, {})).toEqual([]);
    const s = makeItem(state, 'sticky', 'user');
    expect(opsOf(s, { Tint: undefined })).toEqual([]);
  });
});

describe('CanUserApplyStateStep — Undo / Redo over protected items', () => {
  let state: WhiteboardState;
  beforeEach(() => {
    state = new WhiteboardState();
  });

  it('refuses an Undo that would DELETE a protected item (Ctrl+Z right after the agent placed it)', () => {
    makeItem(state, 'sticky', 'user');
    makeItem(state, 'html', 'agent'); // the agent's add is the top undo step
    expect(CanUserApplyStateStep(AGENT_WIDGETS, state.AllItems, state.PeekUndoItems())).toBe(false);
    // control: with no policy the same step is allowed
    expect(CanUserApplyStateStep(null, state.AllItems, state.PeekUndoItems())).toBe(true);
  });

  it('refuses an Undo that would revert the agent\'s EDIT of a protected widget', () => {
    const w = makeItem(state, 'html', 'agent');
    state.UpdateItem(w.ID, { Html: '<p>v2</p>' }, 'agent');
    expect(CanUserApplyStateStep(AGENT_WIDGETS, state.AllItems, state.PeekUndoItems())).toBe(false);
  });

  it('allows an Undo that only MOVES a protected item back (move is allowed by default)', () => {
    const w = makeItem(state, 'html', 'agent');
    state.MoveItem(w.ID, 300, 300, 'user');
    expect(CanUserApplyStateStep(AGENT_WIDGETS, state.AllItems, state.PeekUndoItems())).toBe(true);
  });

  it('allows an Undo of the user\'s own work above the protected item (the stack is not frozen)', () => {
    makeItem(state, 'html', 'agent');
    makeItem(state, 'sticky', 'user');
    expect(CanUserApplyStateStep(AGENT_WIDGETS, state.AllItems, state.PeekUndoItems())).toBe(true);
  });

  it('never refuses RESTORING an item that does not exist now, and allows an empty stack (null)', () => {
    const w = makeItem(state, 'html', 'agent');
    state.RemoveItem(w.ID, 'agent'); // the agent removed its own widget
    expect(CanUserApplyStateStep(AGENT_WIDGETS, state.AllItems, state.PeekUndoItems())).toBe(true);
    expect(CanUserApplyStateStep(AGENT_WIDGETS, state.AllItems, null)).toBe(true);
  });

  it('sees protected items on OTHER pages too (undo restores the whole board)', () => {
    makeItem(state, 'html', 'agent');
    state.AddPage('Two', 'user'); // switches; the widget is now on a non-active page
    // the top step is the page add — undoing it keeps the widget, so it is allowed
    expect(CanUserApplyStateStep(AGENT_WIDGETS, state.AllItems, state.PeekUndoItems())).toBe(true);
    expect(state.AllItems.some((i) => i.Kind === 'html')).toBe(true);
    expect(state.Items.some((i) => i.Kind === 'html')).toBe(false);
  });
});

describe('protection edges found in review', () => {
  it('refuses an Undo that would delete a protected item on a NON-active page (peeks span pages)', () => {
    const state = new WhiteboardState();
    const first = state.ActivePageID;
    state.AddPage('Two', 'user');
    state.SwitchPage(first, 'user');
    const w = makeItem(state, 'html', 'agent'); // the top undo step: adding the widget
    state.SwitchPage('Two', 'user'); // a page switch is not an undo step
    expect(state.Items.some((i) => i.ID === w.ID)).toBe(false); // not on the active page
    expect(CanUserApplyStateStep(AGENT_WIDGETS, state.AllItems, state.PeekUndoItems())).toBe(false);
    // control: judged against the ACTIVE page only, the step would wrongly look harmless
    expect(CanUserApplyStateStep(AGENT_WIDGETS, state.Items, state.PeekUndoItems())).toBe(true);
  });

  it('a top/left-handle resize (X/Y + W/H) classifies as resize only; an ink move stays a move', () => {
    const state = new WhiteboardState();
    const w = makeItem(state, 'html', 'agent');
    expect([...ClassifyWhiteboardItemChange(w, { ...w, X: w.X - 20, W: (w as { W: number }).W + 20 } as WhiteboardItem)]).toEqual(['resize']);
    expect(CanUserApplyStateStep([{ Kind: 'html', Allow: ['resize'] }], [w], [{ ...w, X: 0, W: 999 } as WhiteboardItem])).toBe(true);
    const ink = makeItem(state, 'ink', 'agent');
    expect([...ClassifyWhiteboardItemChange(ink, { ...ink, Points: [{ X: 1, Y: 1 }, { X: 11, Y: 6 }] } as WhiteboardItem)]).toEqual(['move']);
  });

  it('a caller\'s MUTABLE policy array is never answered from a stale cache', () => {
    const state = new WhiteboardState();
    const w = makeItem(state, 'html', 'agent');
    const mine: WhiteboardItemProtectionRule[] = [{ Kind: 'html' }];
    expect(CanUserApply(mine, w, 'delete')).toBe(false);
    mine[0] = { Kind: 'sticky' };
    expect(CanUserApply(mine, w, 'delete')).toBe(true);
  });

  it('a shallow-frozen caller array whose rule is mutated is not answered from the cache either', () => {
    const state = new WhiteboardState();
    const w = makeItem(state, 'html', 'agent');
    const rule: WhiteboardItemProtectionRule = { Kind: 'html' };
    const frozen = Object.freeze([rule]);
    expect(CanUserApply(frozen, w, 'delete')).toBe(false);
    rule.Kind = 'sticky';
    expect(CanUserApply(frozen, w, 'delete')).toBe(true);
  });

  it('WhiteboardState.MoveItemsBy over a subset moves exactly as the engine group move does (bounds captured first)', () => {
    const build = (): { state: WhiteboardState; ids: string[]; connId: string; widgetId: string } => {
      const state = new WhiteboardState();
      const sticky = makeItem(state, 'sticky', 'user');
      const widget = makeItem(state, 'html', 'agent');
      const conn = state.AddItem({ Kind: 'connector', FromItemID: sticky.ID, ToPoint: { X: 500, Y: 500 } }, 'user')!;
      return { state, ids: [sticky.ID, conn.ID], connId: conn.ID, widgetId: widget.ID };
    };
    const viaEngine = build();
    viaEngine.state.SelectMany(viaEngine.ids);
    viaEngine.state.MoveSelectedBy(40, 30, 'user');
    const viaSubset = build();
    expect(viaSubset.state.MoveItemsBy(viaSubset.ids, 40, 30, 'user')).toBe(2);
    expect(viaSubset.state.GetItem(viaSubset.connId)).toEqual(viaEngine.state.GetItem(viaEngine.connId));
    expect((viaSubset.state.GetItem(viaSubset.widgetId) as { X: number }).X).toBe(0);
    viaSubset.state.Undo(); // one undo step reverts the whole subset move
    expect((viaSubset.state.GetItem(viaSubset.connId) as { ToPoint: { X: number } }).ToPoint.X).toBe(500);
  });
});

describe('deleting an item a protected connector is anchored to (the delete and its Undo agree)', () => {
  /** The user's sticky, the agent's box, and the agent's connector anchored to both. */
  const build = (): { s: WhiteboardState; sticky: WhiteboardItem; box: WhiteboardItem; conn: WhiteboardItem } => {
    const s = new WhiteboardState();
    const sticky = s.AddItem({ Kind: 'sticky', X: 0, Y: 0, Text: 'mine' }, 'user')!;
    const box = s.AddItem({ Kind: 'shape', Shape: 'rect', X: 300, Y: 0, W: 100, H: 60, Label: 'b' }, 'agent')!;
    const conn = s.AddItem({ Kind: 'connector', FromItemID: sticky.ID, ToItemID: box.ID }, 'agent')!;
    return { s, sticky, box, conn };
  };

  it('re-anchoring a connector end (FromItemID / ToItemID) is a MOVE, not an edit', () => {
    const { conn } = build();
    expect([...ClassifyWhiteboardItemChange(conn, { ...conn, FromItemID: null, FromPoint: { X: 1, Y: 2 } } as WhiteboardItem)]).toEqual(['move']);
    expect([...ClassifyWhiteboardItemChange(conn, { ...conn, ToItemID: 'other' } as WhiteboardItem)]).toEqual(['move']);
  });

  it('the reviewer\'s repro: the user deletes their own sticky (allowed), and its Undo is allowed', () => {
    const { s, sticky } = build();
    const rules = NormalizeWhiteboardItemProtection([{ Author: 'agent' }]);
    expect(CanUserDelete(rules, sticky, s.Items)).toBe(true);
    s.RemoveItem(sticky.ID, 'user');
    expect(CanUserApplyStateStep(rules, s.AllItems, s.PeekUndoItems())).toBe(true);
    s.Undo();
    // Redo is the same delete again, and is allowed the same way
    expect(CanUserApplyStateStep(rules, s.AllItems, s.PeekRedoItems())).toBe(true);
  });

  it('Allow: [] on the connector refuses the delete itself (the Undo it would leave is unappliable)', () => {
    const { s, sticky, box, conn } = build();
    const rules = NormalizeWhiteboardItemProtection([{ Author: 'agent', Allow: [] }]);
    expect(CanUserApply(rules, sticky, 'delete')).toBe(true); // the sticky's OWN rules allow it...
    expect(CanUserDelete(rules, sticky, s.Items)).toBe(false); // ...the connector it would move does not
    // ...and that is exactly the Undo the gesture would have left behind
    s.RemoveItem(sticky.ID, 'user');
    expect(CanUserApplyStateStep(rules, s.AllItems, s.PeekUndoItems())).toBe(false);
    expect(UserDeletableItems(rules, [box], s.Items)).toEqual([]); // the box itself is protected
    void conn;
  });

  it('a connector deleted in the same gesture does not block; one that is not, does', () => {
    const { s, sticky, conn } = build();
    const rules = NormalizeWhiteboardItemProtection([{ Kind: 'connector', Allow: ['delete'] }]);
    expect(UserDeletableItems(rules, [sticky], s.Items)).toEqual([]);
    expect(UserDeletableItems(rules, [sticky, conn], s.Items).map((i) => i.ID)).toEqual([sticky.ID, conn.ID]);
  });

  it('a connector anchored to a connector: dropping the inner one keeps its anchored ends\' targets too', () => {
    const { s, sticky, conn } = build();
    // the agent hangs a second, frozen connector off the first one
    const outer = s.AddItem({ Kind: 'connector', FromItemID: conn.ID, ToPoint: { X: 900, Y: 900 }, Tag: 'frozen' }, 'agent')!;
    const rules = NormalizeWhiteboardItemProtection([{ Kind: 'connector', Allow: ['delete'] }, { Tag: 'frozen', Allow: [] }]);
    // sticky + conn would be fine together, but deleting conn moves the frozen outer one, so conn
    // stays — and then deleting the sticky would move conn after all
    expect(UserDeletableItems(rules, [sticky, conn], s.Items)).toEqual([]);
    void outer;
  });

  it('control: no protected connector attached — the answer is CanUserApply\'s, exactly as before', () => {
    const s = new WhiteboardState();
    const free = makeItem(s, 'sticky', 'user');
    const widget = makeItem(s, 'html', 'agent');
    makeItem(s, 'connector', 'agent'); // floating both ends: anchored to nothing
    for (const rules of [null, AGENT_WIDGETS, NormalizeWhiteboardItemProtection([{ Author: 'agent', Allow: [] }])]) {
      for (const item of [free, widget]) {
        expect(CanUserDelete(rules, item, s.Items)).toBe(CanUserApply(rules, item, 'delete'));
      }
    }
  });

  it('a null policy returns every target without looking at the page (today\'s behaviour)', () => {
    const { s, sticky, box, conn } = build();
    expect(UserDeletableItems(null, [sticky, box, conn], s.Items)).toEqual([sticky, box, conn]);
    expect(CanUserDelete(null, sticky, s.Items)).toBe(true);
  });

  it('the context menu omits Delete when it would move a frozen connector — only when given the page', () => {
    const { s, sticky } = build();
    const rules = NormalizeWhiteboardItemProtection([{ Author: 'agent', Allow: [] }]);
    expect(BuildWhiteboardContextMenu(sticky, null, rules, s.Items).map((a) => a.ID)).not.toContain('delete');
    expect(BuildWhiteboardContextMenu(sticky, null, rules).map((a) => a.ID)).toContain('delete');
    expect(BuildWhiteboardContextMenu(sticky, null, null, s.Items)).toEqual(BuildWhiteboardContextMenu(sticky));
  });
});

describe('HoldsUndeletableItem + engine page reads', () => {
  it('a page holding the agent widget is undeletable; a page without one is not', () => {
    const state = new WhiteboardState();
    makeItem(state, 'html', 'agent');
    const first = state.ActivePageID;
    state.AddPage('Two', 'user');
    makeItem(state, 'sticky', 'user');
    const second = state.ActivePageID;
    expect(HoldsUndeletableItem(AGENT_WIDGETS, state.GetPageItems(first))).toBe(true);
    expect(HoldsUndeletableItem(AGENT_WIDGETS, state.GetPageItems(second))).toBe(false);
    expect(HoldsUndeletableItem(null, state.GetPageItems(first))).toBe(false);
    expect(state.GetPageItems('no-such-page')).toEqual([]);
  });

  it('a policy that ALLOWS delete does not make the page undeletable', () => {
    const state = new WhiteboardState();
    makeItem(state, 'html', 'agent');
    expect(HoldsUndeletableItem([{ Kind: 'html', Allow: ['delete'] }], state.Items)).toBe(false);
  });
});

describe('BuildWhiteboardContextMenu — under ItemProtection', () => {
  let state: WhiteboardState;
  beforeEach(() => {
    state = new WhiteboardState();
  });

  const ids = (item: WhiteboardItem | null, protection: WhiteboardItemProtection): WhiteboardContextMenuActionID[] =>
    BuildWhiteboardContextMenu(item, null, protection).map((a) => a.ID);

  it('a protected agent widget offers only z-order: no Edit, Duplicate or Delete (absent, not disabled)', () => {
    expect(ids(makeItem(state, 'html', 'agent'), AGENT_WIDGETS)).toEqual(['bring-front', 'send-back']);
  });

  it('control: the USER\'s own widget under the same policy keeps the full menu', () => {
    expect(ids(makeItem(state, 'html', 'user'), AGENT_WIDGETS)).toEqual(['edit', 'duplicate', 'bring-front', 'send-back', 'delete']);
  });

  it('a null policy gives today\'s exact menus (pinned, not compared with itself)', () => {
    const shape = (k: WhiteboardItem['Kind']) => BuildWhiteboardContextMenu(makeItem(state, k, 'agent'), null, null)
      .map((a) => `${a.SeparatorBefore ? '|' : ''}${a.ID}`);
    expect(shape('sticky')).toEqual(['edit', 'restyle', 'duplicate', '|bring-front', 'send-back', '|delete']);
    expect(shape('html')).toEqual(['edit', 'duplicate', '|bring-front', 'send-back', '|delete']);
    expect(shape('connector')).toEqual(['bring-front', 'send-back', '|delete']);
    expect(shape('highlight')).toEqual(['delete']);
  });

  it('a null policy leaves every kind\'s menu identical to today (the 2-argument call)', () => {
    for (const kind of ALL_KINDS) {
      const item = makeItem(state, kind, 'agent');
      expect(BuildWhiteboardContextMenu(item, null, null)).toEqual(BuildWhiteboardContextMenu(item));
    }
    expect(BuildWhiteboardContextMenu(null, null, AGENT_WIDGETS)).toEqual(BuildWhiteboardContextMenu(null));
  });

  it('an item whose rules allow nothing gets [] (the board then opens no menu)', () => {
    expect(ids(makeItem(state, 'sticky', 'agent'), [{ Kind: 'sticky', Allow: [] }])).toEqual([]);
    expect(ids(makeItem(state, 'highlight', 'agent'), [{ Kind: 'highlight' }])).toEqual([]);
  });

  it('a protected sticky loses Edit and Restyle… but the separators stay well formed', () => {
    const menu = BuildWhiteboardContextMenu(makeItem(state, 'sticky', 'agent'), null, [{ Kind: 'sticky', Allow: ['move', 'reorder', 'delete'] }]);
    expect(menu.map((a) => a.ID)).toEqual(['bring-front', 'send-back', 'delete']);
    expect(menu[0].SeparatorBefore).toBe(false);
    expect(menu[2].SeparatorBefore).toBe(true);
  });
});
