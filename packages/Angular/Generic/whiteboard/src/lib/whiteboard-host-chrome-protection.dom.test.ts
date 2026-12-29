import { describe, it, expect, afterEach } from 'vitest';
import { ChangeDetectorRef } from '@angular/core';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { RealtimeWhiteboardHostComponent } from './whiteboard-host.component';
import { RealtimeWhiteboardBoardComponent } from './whiteboard-board.component';
import { WhiteboardSnapshotComponent } from './whiteboard-snapshot.component';
import { WhiteboardHtmlItem, WhiteboardItem, WhiteboardState } from './whiteboard-state';
import { WhiteboardItemProtection } from './whiteboard-item-protection';
import { WhiteboardWidgetSubmitEvent } from './whiteboard-widget-bridge';
import { WHITEBOARD_TOOL_NAMES } from './whiteboard-tools';

/**
 * DOM spec for MJ#7079: the host's chrome inputs (`Show*`) and per-item protection
 * (`ItemProtection`), driven through the real host → board → toolbar / zoom / pages tree.
 *
 * Every chrome case asserts BOTH directions — `false` removes the element, the default renders
 * it — and every protection case carries a control that must NOT move: the user's own item
 * under the same policy stays editable and deletable, and the agent's write path stays open.
 */
describe('RealtimeWhiteboardHostComponent — chrome inputs and item protection (DOM)', () => {
  type Fix = ReturnType<typeof renderComponentFixture<RealtimeWhiteboardHostComponent>>;
  const fixtures: { destroy(): void }[] = [];

  afterEach(() => {
    while (fixtures.length > 0) {
      fixtures.pop()!.destroy();
    }
  });

  /** The policy a learning host sets: the agent's widgets are not the learner's to change. */
  const AGENT_WIDGETS: WhiteboardItemProtection = [{ Kind: 'html', Author: 'agent' }];

  const render = (inputs: Partial<Record<string, unknown>> = {}, state: WhiteboardState = new WhiteboardState()): Fix => {
    const f = renderComponentFixture(RealtimeWhiteboardHostComponent, { inputs: { State: state, ...inputs } });
    fixtures.push(f);
    f.detectChanges();
    return f;
  };

  const q = (f: Fix, selector: string): HTMLElement | null => f.nativeElement.querySelector(selector);
  const qa = (f: Fix, selector: string): HTMLElement[] => Array.from(f.nativeElement.querySelectorAll(selector));

  /** A board holding the agent's widget, the user's widget and the user's sticky. */
  const seeded = (): { state: WhiteboardState; agentWidget: WhiteboardHtmlItem; userWidget: WhiteboardHtmlItem; userSticky: WhiteboardItem } => {
    const state = new WhiteboardState();
    const agentWidget = state.AddItem({ Kind: 'html', X: 40, Y: 40, W: 300, H: 200, Html: '<p>quiz</p>', Title: 'Quiz' }, 'agent') as WhiteboardHtmlItem;
    const userWidget = state.AddItem({ Kind: 'html', X: 400, Y: 40, W: 300, H: 200, Html: '<p>mine</p>', Title: 'Mine' }, 'user') as WhiteboardHtmlItem;
    const userSticky = state.AddItem({ Kind: 'sticky', X: 40, Y: 400, Text: 'my note' }, 'user')!;
    return { state, agentWidget, userWidget, userSticky };
  };

  /** The rendered card for an item, found by its title / text (the template carries no id attribute). */
  const widgetCard = (f: Fix, title: string): HTMLElement => {
    const card = qa(f, '.bi.html-card').find((c) => c.querySelector('.html-card__title')?.textContent?.trim() === title);
    if (!card) throw new Error(`no widget card titled "${title}"`);
    return card;
  };

  const fire = (f: Fix, el: Element, type: string, init: MouseEventInit = {}): void => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 60, clientY: 60, ...init }));
    f.detectChanges();
  };

  /** Mark the host for check after a programmatic (non-template) change, then render. */
  const refresh = (f: Fix): void => {
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
  };

  /** Select an item the way a user does: press and release on it with the select tool. */
  const clickSelect = (f: Fix, el: Element): void => {
    fire(f, el, 'pointerdown');
    window.dispatchEvent(new MouseEvent('pointerup', {}));
    f.detectChanges();
  };

  const focusHost = (f: Fix): void => (f.nativeElement as HTMLElement).focus();
  const pressKey = (f: Fix, key: string, init: KeyboardEventInit = {}): void => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
    f.detectChanges();
  };

  const menuLabels = (f: Fix): string[] =>
    qa(f, '.wb-context-menu__item').map((b) => b.textContent?.trim() ?? '');

  // ── 1. chrome: each Show* removes its element; the default renders it ─────────────────

  describe('Show* chrome inputs', () => {
    const cases: Array<{ input: string; selector: string }> = [
      { input: 'ShowHeader', selector: '.board-head' },
      { input: 'ShowStatusBar', selector: '.board-status' },
      { input: 'ShowPageStrip', selector: 'mj-realtime-whiteboard-pages' },
      { input: 'ShowMinimap', selector: '.zoom-cluster button[title="Mini-map"]' },
      { input: 'ShowShortcutHints', selector: '.board-toolbar .tool .kbd' }
    ];

    for (const c of cases) {
      it(`${c.input}: default renders "${c.selector}", false removes it from the DOM`, () => {
        expect(q(render(), c.selector)).not.toBeNull();
        expect(q(render({ [c.input]: false }), c.selector)).toBeNull();
      });
    }

    it('ShowMinimap=false keeps the mini-map PANEL out of the DOM even when the board toggles it open', () => {
      const f = render({ ShowMinimap: false });
      f.componentInstance.Board!.ToggleMinimap();
      refresh(f);
      expect(q(f, '.minimap')).toBeNull();
      // control: default host opens it
      const d = render();
      d.componentInstance.Board!.ToggleMinimap();
      refresh(d);
      expect(q(d, '.minimap')).not.toBeNull();
    });

    it('ShowMinimap=false leaves the rest of the zoom cluster: zoom out, zoom in, Fit (three buttons)', () => {
      expect(qa(render({ ShowMinimap: false }), '.zoom-cluster button').map((b) => b.getAttribute('aria-label')))
        .toEqual(['Zoom out', 'Zoom in', 'Fit to content']);
      expect(qa(render(), '.zoom-cluster button')).toHaveLength(4);
    });

    it('ShowAuthorship=false removes item chips and the agent text feather, but keeps the widget header caption', () => {
      const state = new WhiteboardState();
      state.AddItem({ Kind: 'sticky', X: 0, Y: 0, Text: 'a' }, 'user');
      state.AddItem({ Kind: 'shape', Shape: 'rect', X: 0, Y: 100, W: 100, H: 60, Label: 'b' }, 'agent');
      state.AddItem({ Kind: 'text', X: 0, Y: 200, Text: 'c' }, 'agent');
      state.AddItem({ Kind: 'markdown', X: 0, Y: 300, W: 200, Markdown: 'd' }, 'agent');
      state.AddItem({ Kind: 'image', X: 0, Y: 400, Name: 'e.png' }, 'user');
      state.AddItem({ Kind: 'html', X: 300, Y: 0, W: 200, H: 150, Html: '<p>f</p>' }, 'agent');

      const on = render({}, state);
      expect(qa(on, '.bi > .author-chip')).toHaveLength(4); // sticky, shape, markdown, image (the html chip sits in its header)
      expect(qa(on, '.tlabel > i.fa-feather')).toHaveLength(1);
      expect(qa(on, '.author-chip--inline')).toHaveLength(1);

      const off = render({ ShowAuthorship: false }, state);
      expect(qa(off, '.bi > .author-chip')).toHaveLength(0);
      expect(qa(off, '.tlabel > i.fa-feather')).toHaveLength(0);
      // scope: the widget header caption is part of the title bar and stays
      expect(qa(off, '.author-chip--inline')).toHaveLength(1);
    });

    it('ShowHeader=false keeps the header\'s functions reachable as API (FocusMode / SetOnStage)', () => {
      const f = render({ ShowHeader: false });
      f.componentInstance.SetOnStage(true);
      expect(f.componentInstance.FocusMode).toBe(true);
    });

    it('defaults: the full chrome is present (today\'s embedders see no change)', () => {
      const f = render();
      for (const sel of ['.board-head', '.board-status', 'mj-realtime-whiteboard-pages', '.board-toolbar', '.zoom-cluster']) {
        expect(q(f, sel)).not.toBeNull();
      }
      expect(qa(f, '.board-toolbar .tool .kbd')).toHaveLength(11);
    });
  });

  // ── 2. toolbar accessible names ───────────────────────────────────────────────────────

  describe('toolbar accessibility', () => {
    const toolButtons = (f: Fix): HTMLButtonElement[] => qa(f, '.board-toolbar button.tool') as HTMLButtonElement[];

    it('each tool button is NAMED by its title (not its hint letter), with hints on and off', () => {
      for (const hints of [true, false]) {
        const f = render({ ShowShortcutHints: hints });
        const names = toolButtons(f).map((b) => b.getAttribute('aria-label'));
        expect(names.slice(0, 3)).toEqual(['Select / move', 'Pan', 'Pen']);
        expect(names.slice(-2)).toEqual(['Undo', 'Redo']);
        expect(names.every((n) => !!n)).toBe(true);
      }
    });

    it('the shortcut is announced via aria-keyshortcuts whether or not the hint shows; the hint is aria-hidden', () => {
      const on = render();
      expect(toolButtons(on)[2].getAttribute('aria-keyshortcuts')).toBe('p');
      expect(qa(on, '.tool .kbd').every((k) => k.getAttribute('aria-hidden') === 'true')).toBe(true);
      const off = render({ ShowShortcutHints: false });
      expect(toolButtons(off)[2].getAttribute('aria-keyshortcuts')).toBe('p');
    });
  });

  // ── 3. item protection: every user door, and the controls that must not move ─────────

  describe('ItemProtection', () => {
    it('the protected widget has no Edit HTML / Remove widget buttons; the user\'s own widget keeps both', () => {
      const { state } = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      expect(widgetCard(f, 'Quiz').querySelectorAll('.html-card__btn')).toHaveLength(0);
      expect(Array.from(widgetCard(f, 'Mine').querySelectorAll('.html-card__btn')).map((b) => b.getAttribute('title')))
        .toEqual(['Edit HTML', 'Remove widget']);
      // control: no policy → both buttons on the agent's widget too (today)
      const d = render({}, seeded().state);
      expect(widgetCard(d, 'Quiz').querySelectorAll('.html-card__btn')).toHaveLength(2);
    });

    it('right-click on the protected widget offers z-order only; on the user\'s sticky, the full menu', () => {
      const { state } = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      fire(f, widgetCard(f, 'Quiz'), 'contextmenu');
      expect(menuLabels(f)).toEqual(['Bring to front', 'Send to back']);
      fire(f, q(f, '.board-canvas')!, 'pointerdown'); // close
      fire(f, q(f, '.bi.sticky')!, 'contextmenu');
      expect(menuLabels(f)).toEqual(['Edit', 'Restyle…', 'Duplicate', 'Bring to front', 'Send to back', 'Delete']);
    });

    it('dblclick on the protected widget header opens no editor; on the user\'s own widget it does', () => {
      const { state } = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      fire(f, widgetCard(f, 'Quiz').querySelector('.html-card__head')!, 'dblclick');
      expect(q(f, '.rich-editor')).toBeNull();
      fire(f, widgetCard(f, 'Mine').querySelector('.html-card__head')!, 'dblclick');
      expect(q(f, '.rich-editor')).not.toBeNull();
    });

    it('a rich editor opened BEFORE the policy arrived cannot write through it', () => {
      const { state, agentWidget } = seeded();
      const f = render({}, state);
      fire(f, widgetCard(f, 'Quiz').querySelector('.html-card__head')!, 'dblclick');
      expect(q(f, '.rich-editor')).not.toBeNull();
      f.componentInstance.ItemProtection = AGENT_WIDGETS;
      f.componentInstance.Board!.ItemProtection = AGENT_WIDGETS; // the template binding, applied now
      f.componentInstance.Board!.OnRichEditorDraftChange('<p>hijacked</p>');
      f.componentInstance.Board!.RichEditorApply();
      expect((state.GetItem(agentWidget.ID) as WhiteboardHtmlItem).Html).toBe('<p>quiz</p>');
    });

    it('the user\'s own sticky is still editable by dblclick under the policy (control)', () => {
      const { state } = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      fire(f, q(f, '.bi.sticky')!, 'dblclick');
      expect(q(f, 'textarea.wb-edit')).not.toBeNull();
    });

    it('Delete removes only the unprotected part of a selection, as one undo step', () => {
      const { state, agentWidget, userWidget, userSticky } = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      state.SelectMany([agentWidget.ID, userWidget.ID, userSticky.ID]);
      focusHost(f);
      pressKey(f, 'Delete');
      expect(state.GetItem(agentWidget.ID)).toBeDefined();
      expect(state.GetItem(userWidget.ID)).toBeUndefined();
      expect(state.GetItem(userSticky.ID)).toBeUndefined();
      // one undo step brings both back
      state.Undo();
      expect(state.GetItem(userWidget.ID)).toBeDefined();
      expect(state.GetItem(userSticky.ID)).toBeDefined();
    });

    it('Delete on the protected widget alone leaves it; with no policy the same key removes it', () => {
      const a = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, a.state);
      a.state.Select(a.agentWidget.ID);
      focusHost(f);
      pressKey(f, 'Backspace');
      expect(a.state.GetItem(a.agentWidget.ID)).toBeDefined();

      const b = seeded();
      const d = render({}, b.state);
      b.state.Select(b.agentWidget.ID);
      focusHost(d);
      pressKey(d, 'Backspace');
      expect(b.state.GetItem(b.agentWidget.ID)).toBeUndefined();
    });

    it('the eraser leaves the protected widget and erases the user\'s own', () => {
      const { state, agentWidget, userWidget } = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      focusHost(f);
      pressKey(f, 'e'); // the eraser, the way a user picks it
      fire(f, widgetCard(f, 'Quiz'), 'pointerdown');
      expect(state.GetItem(agentWidget.ID)).toBeDefined();
      fire(f, widgetCard(f, 'Mine'), 'pointerdown');
      expect(state.GetItem(userWidget.ID)).toBeUndefined();
    });

    it('drag still MOVES the protected widget (move is allowed by default)', () => {
      const { state, agentWidget } = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      fire(f, widgetCard(f, 'Quiz'), 'pointerdown', { clientX: 100, clientY: 100 });
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 190, clientY: 100 }));
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 190, clientY: 100 }));
      f.detectChanges();
      expect((state.GetItem(agentWidget.ID) as WhiteboardHtmlItem).X).toBeGreaterThan(40);
    });

    it('Allow: [] refuses the drag too (selects, never moves)', () => {
      const { state, agentWidget } = seeded();
      const f = render({ ItemProtection: [{ Kind: 'html', Author: 'agent', Allow: [] }] }, state);
      fire(f, widgetCard(f, 'Quiz'), 'pointerdown', { clientX: 100, clientY: 100 });
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 190, clientY: 100 }));
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 190, clientY: 100 }));
      f.detectChanges();
      expect(state.GetItem(agentWidget.ID)!.ID).toBe(agentWidget.ID);
      expect((state.GetItem(agentWidget.ID) as WhiteboardHtmlItem).X).toBe(40);
      expect(state.SelectedID).toBe(agentWidget.ID);
    });

    it('no resize handles on the selected protected widget; handles on the user\'s own', () => {
      const { state, agentWidget, userWidget } = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      clickSelect(f, widgetCard(f, 'Quiz'));
      expect(state.SelectedID).toBe(agentWidget.ID);
      expect(widgetCard(f, 'Quiz').querySelectorAll('.sel-h')).toHaveLength(0);
      clickSelect(f, widgetCard(f, 'Mine'));
      expect(state.SelectedID).toBe(userWidget.ID);
      expect(widgetCard(f, 'Mine').querySelectorAll('.sel-h')).toHaveLength(8);
    });

    it('the protected widget still delivers WidgetSubmitted from inside it (using it is not editing it)', () => {
      const { state } = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      const seen: WhiteboardWidgetSubmitEvent[] = [];
      f.componentInstance.WidgetSubmitted.subscribe((e) => seen.push(e));
      const frame = widgetCard(f, 'Quiz').querySelector('iframe.html-card__frame') as HTMLIFrameElement | null;
      expect(frame?.contentWindow).toBeTruthy();
      window.dispatchEvent(new MessageEvent('message', { data: { __mjWhiteboardSubmit: true, data: { answer: 'Mercury' } }, source: frame!.contentWindow }));
      expect(seen).toHaveLength(1);
      expect(seen[0].Title).toBe('Quiz');
    });

    it('the AGENT can still update and remove its protected widget (the channel path is not gated)', () => {
      const { state, agentWidget } = seeded();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      const upd = JSON.parse(f.componentInstance.ApplyAgentTool(WHITEBOARD_TOOL_NAMES.UpdateContent, JSON.stringify({ itemId: agentWidget.ID, html: '<p>v2</p>' })));
      expect(upd.success).toBe(true);
      expect((state.GetItem(agentWidget.ID) as WhiteboardHtmlItem).Html).toBe('<p>v2</p>');
      const rem = JSON.parse(f.componentInstance.ApplyAgentTool(WHITEBOARD_TOOL_NAMES.RemoveItem, JSON.stringify({ itemId: agentWidget.ID })));
      expect(rem.success).toBe(true);
      expect(state.GetItem(agentWidget.ID)).toBeUndefined();
    });

    it('Undo cannot delete the agent\'s just-placed widget: Ctrl+Z is a no-op, toolbar Undo disabled, toast Undo hidden', () => {
      const state = new WhiteboardState();
      state.AddItem({ Kind: 'sticky', X: 0, Y: 0, Text: 'mine' }, 'user');
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      const res = JSON.parse(f.componentInstance.ApplyAgentTool(WHITEBOARD_TOOL_NAMES.AddHtml, JSON.stringify({ html: '<p>quiz</p>', title: 'Quiz' })));
      expect(res.success).toBe(true);
      f.detectChanges();
      const undoBtn = qa(f, '.board-toolbar button.tool').find((b) => b.getAttribute('title') === 'Undo') as HTMLButtonElement;
      expect(undoBtn.disabled).toBe(true);
      expect(q(f, '.board-toast')).not.toBeNull();
      expect(q(f, '.board-toast .undo')).toBeNull();
      focusHost(f);
      pressKey(f, 'z', { ctrlKey: true });
      expect(state.GetItem(res.itemId)).toBeDefined();
    });

    it('control: with no policy the same toast offers Undo and Ctrl+Z removes the agent\'s widget (today)', () => {
      const state = new WhiteboardState();
      const f = render({}, state);
      const res = JSON.parse(f.componentInstance.ApplyAgentTool(WHITEBOARD_TOOL_NAMES.AddHtml, JSON.stringify({ html: '<p>quiz</p>', title: 'Quiz' })));
      f.detectChanges();
      expect(q(f, '.board-toast .undo')).not.toBeNull();
      const undoBtn = qa(f, '.board-toolbar button.tool').find((b) => b.getAttribute('title') === 'Undo') as HTMLButtonElement;
      expect(undoBtn.disabled).toBe(false);
      focusHost(f);
      pressKey(f, 'z', { ctrlKey: true });
      expect(state.GetItem(res.itemId)).toBeUndefined();
    });

    it('Undo of the user\'s own work ABOVE the protected widget still works', () => {
      const state = new WhiteboardState();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      f.componentInstance.ApplyAgentTool(WHITEBOARD_TOOL_NAMES.AddHtml, JSON.stringify({ html: '<p>quiz</p>' }));
      const sticky = state.AddItem({ Kind: 'sticky', X: 0, Y: 0, Text: 'after' }, 'user')!;
      f.detectChanges();
      focusHost(f);
      pressKey(f, 'z', { metaKey: true });
      expect(state.GetItem(sticky.ID)).toBeUndefined();
      expect(state.Items.some((i) => i.Kind === 'html')).toBe(true);
    });

    it('a page holding the protected widget shows no × and its context menu has no Delete', () => {
      const { state } = seeded();
      state.AddPage('Two', 'user'); // the widget's page is now "Page 1", inactive
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      const chips = qa(f, '.wb-page-chip');
      expect(chips).toHaveLength(2);
      expect(chips[0].querySelector('.wb-page-chip__close')).toBeNull();
      expect(chips[1].querySelector('.wb-page-chip__close')).not.toBeNull();
      fire(f, chips[0], 'contextmenu');
      expect(menuLabels(f)).toEqual(['Rename page']);
    });

    it('a highlight protected against delete is not dismissed by clicking it', () => {
      const state = new WhiteboardState();
      const hl = state.AddItem({ Kind: 'highlight', X: 0, Y: 0, W: 80, H: 40 }, 'agent')!;
      const f = render({ ItemProtection: [{ Kind: 'highlight' }] }, state);
      fire(f, q(f, '.sage-highlight')!, 'pointerdown');
      expect(state.GetItem(hl.ID)).toBeDefined();
      const d = render({}, state);
      fire(d, q(d, '.sage-highlight')!, 'pointerdown');
      expect(state.GetItem(hl.ID)).toBeUndefined();
    });

    it('an item whose rules leave NO action opens no menu at all — not the canvas "add … here" menu', () => {
      const { state } = seeded();
      const f = render({ ItemProtection: [{ Kind: 'html', Author: 'agent', Allow: [] }] }, state);
      fire(f, widgetCard(f, 'Quiz'), 'contextmenu');
      expect(q(f, '.wb-context-menu')).toBeNull();
      // control: empty canvas still opens its menu
      fire(f, q(f, '.board-canvas')!, 'contextmenu');
      expect(menuLabels(f)).toContain('New page');
    });

    it('group drag: the protected member neither previews nor commits a move; the others move', () => {
      const { state, agentWidget, userSticky } = seeded();
      const f = render({ ItemProtection: [{ Kind: 'html', Author: 'agent', Allow: [] }] }, state);
      state.SelectMany([agentWidget.ID, userSticky.ID]);
      refresh(f);
      const stickyX = (state.GetItem(userSticky.ID) as { X: number }).X;
      fire(f, q(f, '.bi.sticky')!, 'pointerdown', { clientX: 100, clientY: 100 });
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 190, clientY: 100 }));
      f.detectChanges();
      const board = f.componentInstance.Board!;
      expect(board.IsDragging(state.GetItem(agentWidget.ID)!)).toBe(false);
      expect(board.ItemX(state.GetItem(agentWidget.ID)!)).toBe(40); // preview stays put
      expect(board.IsDragging(state.GetItem(userSticky.ID)!)).toBe(true);
      window.dispatchEvent(new MouseEvent('pointerup', {}));
      f.detectChanges();
      expect((state.GetItem(agentWidget.ID) as WhiteboardHtmlItem).X).toBe(40);
      expect((state.GetItem(userSticky.ID) as { X: number }).X).toBeGreaterThan(stickyX);
    });

    it('toolbar style picks do not restyle a protected sticky; they do restyle the user\'s own', () => {
      const state = new WhiteboardState();
      const agentSticky = state.AddItem({ Kind: 'sticky', X: 0, Y: 0, Text: 'agent' }, 'agent')!;
      const mine = state.AddItem({ Kind: 'sticky', X: 0, Y: 200, Text: 'mine' }, 'user')!;
      const f = render({ ItemProtection: [{ Kind: 'sticky', Author: 'agent' }] }, state);
      state.Select(agentSticky.ID);
      f.componentInstance.Board!.ApplyTextStyleToSelection({ FontSize: 20 });
      expect((state.GetItem(agentSticky.ID) as { FontSize?: number }).FontSize).toBeUndefined();
      state.Select(mine.ID);
      f.componentInstance.Board!.ApplyTextStyleToSelection({ FontSize: 20 });
      expect((state.GetItem(mine.ID) as { FontSize?: number }).FontSize).toBe(20);
    });

    it('a menu opened BEFORE the policy arrived cannot delete through it (dispatcher re-check)', () => {
      const { state, agentWidget } = seeded();
      const f = render({}, state);
      fire(f, widgetCard(f, 'Quiz'), 'contextmenu');
      expect(menuLabels(f)).toContain('Delete');
      f.componentInstance.Board!.ItemProtection = AGENT_WIDGETS;
      f.componentInstance.Board!.OnContextMenuAction('delete');
      expect(state.GetItem(agentWidget.ID)).toBeDefined();
    });

    it('a page menu opened BEFORE the policy arrived cannot delete the protected page', () => {
      const { state } = seeded();
      const firstPage = state.ActivePageID;
      state.AddPage('Two', 'user');
      const f = render({}, state);
      fire(f, qa(f, '.wb-page-chip')[0], 'contextmenu');
      expect(menuLabels(f).some((l) => l.startsWith('Delete'))).toBe(true);
      f.componentInstance.Board!.ItemProtection = AGENT_WIDGETS;
      f.componentInstance.Board!.OnContextMenuAction('page-delete');
      expect(state.FindPage(firstPage)).toBeDefined();
    });

    it('Redo is refused when it would delete a protected item again (Ctrl+Shift+Z and Ctrl+Y)', () => {
      const state = new WhiteboardState();
      const f = render({ ItemProtection: AGENT_WIDGETS }, state);
      const res = JSON.parse(f.componentInstance.ApplyAgentTool(WHITEBOARD_TOOL_NAMES.AddHtml, JSON.stringify({ html: '<p>q</p>' })));
      f.componentInstance.ApplyAgentTool(WHITEBOARD_TOOL_NAMES.RemoveItem, JSON.stringify({ itemId: res.itemId }));
      focusHost(f);
      pressKey(f, 'z', { ctrlKey: true }); // undoing the agent's REMOVE restores it: allowed
      expect(state.GetItem(res.itemId)).toBeDefined();
      expect(f.componentInstance.RedoRefused).toBe(true);
      const redoBtn = qa(f, '.board-toolbar button.tool').find((b) => b.getAttribute('title') === 'Redo') as HTMLButtonElement;
      expect(redoBtn.disabled).toBe(true);
      pressKey(f, 'z', { ctrlKey: true, shiftKey: true });
      pressKey(f, 'y', { ctrlKey: true });
      expect(state.GetItem(res.itemId)).toBeDefined();
    });

    it('placing a widget under a rule that matches it: the placement editor still commits (creation is not gated)', () => {
      const state = new WhiteboardState();
      const f = render({ ItemProtection: [{ Kind: 'html' }] }, state);
      focusHost(f);
      pressKey(f, 'w'); // the widget tool
      fire(f, q(f, '.board-canvas')!, 'pointerdown', { clientX: 300, clientY: 300 });
      const board = f.componentInstance.Board!;
      expect(q(f, '.rich-editor')).not.toBeNull();
      const placed = state.Items.find((i) => i.Kind === 'html') as WhiteboardHtmlItem;
      board.OnRichEditorDraftChange('<p>my widget</p>');
      board.RichEditorDone();
      expect((state.GetItem(placed.ID) as WhiteboardHtmlItem).Html).toBe('<p>my widget</p>');
      // ...and once that creation session is over, the rule applies: no editor re-opens
      f.detectChanges();
      fire(f, widgetCard(f, 'New widget').querySelector('.html-card__head')!, 'dblclick');
      expect(q(f, '.rich-editor')).toBeNull();
    });

    it('placing a markdown panel under a rule that matches it: the placement editor still commits (creation is not gated)', () => {
      const state = new WhiteboardState();
      const f = render({ ItemProtection: [{ Kind: 'markdown' }] }, state);
      focusHost(f);
      pressKey(f, 'm'); // the markdown tool
      fire(f, q(f, '.board-canvas')!, 'pointerdown', { clientX: 300, clientY: 300 });
      const board = f.componentInstance.Board!;
      expect(q(f, '.rich-editor')).not.toBeNull();
      const placed = state.Items.find((i) => i.Kind === 'markdown')!;
      board.OnRichEditorDraftChange('## my notes');
      board.RichEditorDone();
      expect((state.GetItem(placed.ID) as { Markdown: string }).Markdown).toBe('## my notes');
      // ...and once that creation session is over, the rule applies: no editor re-opens
      f.detectChanges();
      fire(f, q(f, '.bi.md-card')!, 'dblclick');
      expect(q(f, '.rich-editor')).toBeNull();
    });

    // ── deleting an item a protected connector is attached to ──────────────────────────
    // RemoveItem freezes the attached end of every connector anchored to the removed item,
    // which is a MOVE of that connector (and its Undo moves it back). The delete and its Undo
    // must agree: allowed when the connector may move, refused up front when it may not.

    /** The user's sticky, the agent's box, and the agent's connector between them. */
    const anchored = (): { state: WhiteboardState; sticky: WhiteboardItem; box: WhiteboardItem; conn: WhiteboardItem } => {
      const state = new WhiteboardState();
      const sticky = state.AddItem({ Kind: 'sticky', X: 40, Y: 400, Text: 'mine' }, 'user')!;
      const box = state.AddItem({ Kind: 'shape', Shape: 'rect', X: 400, Y: 400, W: 100, H: 60, Label: 'b' }, 'agent')!;
      const conn = state.AddItem({ Kind: 'connector', FromItemID: sticky.ID, ToItemID: box.ID }, 'agent')!;
      return { state, sticky, box, conn };
    };
    const AGENT_ITEMS: WhiteboardItemProtection = [{ Author: 'agent' }];
    const AGENT_ITEMS_FROZEN: WhiteboardItemProtection = [{ Author: 'agent', Allow: [] }];

    it('deleting my sticky under a protected connector (move allowed): Delete removes it, and Ctrl+Z restores it AND re-anchors the connector', () => {
      const { state, sticky, conn } = anchored();
      const f = render({ ItemProtection: AGENT_ITEMS }, state);
      state.Select(sticky.ID);
      focusHost(f);
      pressKey(f, 'Delete');
      expect(state.GetItem(sticky.ID)).toBeUndefined();
      expect((state.GetItem(conn.ID) as { FromItemID: string | null }).FromItemID).toBeNull();
      expect(f.componentInstance.UndoRefused).toBe(false);
      pressKey(f, 'z', { ctrlKey: true });
      expect(state.GetItem(sticky.ID)).toBeDefined();
      expect((state.GetItem(conn.ID) as { FromItemID: string | null }).FromItemID).toBe(sticky.ID);
      // Redo is the same delete again: allowed, and the connector detaches again
      expect(f.componentInstance.RedoRefused).toBe(false);
      pressKey(f, 'y', { ctrlKey: true });
      expect(state.GetItem(sticky.ID)).toBeUndefined();
      expect((state.GetItem(conn.ID) as { FromItemID: string | null }).FromItemID).toBeNull();
    });

    it('Allow: [] on the connector refuses deleting my sticky on EVERY door, and nothing changes', () => {
      const { state, sticky, conn } = anchored();
      const f = render({ ItemProtection: AGENT_ITEMS_FROZEN }, state);
      const before = JSON.stringify(state.AllItems);
      const undoTop = JSON.stringify(state.PeekUndoItems());
      const stickyEl = (): HTMLElement => q(f, '.bi.sticky')!;
      // context menu: no Delete entry; the dispatcher refuses too
      fire(f, stickyEl(), 'contextmenu');
      expect(menuLabels(f)).not.toContain('Delete');
      expect(menuLabels(f)).toContain('Edit'); // the sticky itself is not protected
      f.componentInstance.Board!.OnContextMenuAction('delete');
      // Delete / Backspace
      state.Select(sticky.ID);
      focusHost(f);
      pressKey(f, 'Delete');
      pressKey(f, 'Backspace');
      // the eraser
      pressKey(f, 'e');
      fire(f, stickyEl(), 'pointerdown');
      expect(state.GetItem(sticky.ID)).toBeDefined();
      expect((state.GetItem(conn.ID) as { FromItemID: string | null }).FromItemID).toBe(sticky.ID);
      expect(JSON.stringify(state.AllItems)).toBe(before);
      expect(JSON.stringify(state.PeekUndoItems())).toBe(undoTop); // no undo step was recorded
    });

    it('Allow: [] on the connector: a mixed selection drops only the members whose delete would move it', () => {
      const { state, sticky, box, conn } = anchored();
      const other = state.AddItem({ Kind: 'sticky', X: 700, Y: 40, Text: 'unrelated' }, 'user')!;
      const f = render({ ItemProtection: AGENT_ITEMS_FROZEN }, state);
      state.SelectMany([sticky.ID, other.ID, box.ID, conn.ID]);
      focusHost(f);
      pressKey(f, 'Delete');
      expect(state.GetItem(other.ID)).toBeUndefined(); // nothing attached: deleted as before
      expect(state.GetItem(sticky.ID)).toBeDefined();
      expect(state.GetItem(box.ID)).toBeDefined();
      expect(state.GetItem(conn.ID)).toBeDefined();
    });

    it('a connector that may be DELETED but not moved does not block when it is deleted in the same gesture', () => {
      const { state, sticky, conn } = anchored();
      const f = render({ ItemProtection: [{ Kind: 'connector', Allow: ['delete'] }] }, state);
      state.Select(sticky.ID);
      focusHost(f);
      pressKey(f, 'Delete'); // alone it would move the connector: refused
      expect(state.GetItem(sticky.ID)).toBeDefined();
      state.SelectMany([sticky.ID, conn.ID]);
      pressKey(f, 'Delete'); // with the connector: both go, one undo step
      expect(state.GetItem(sticky.ID)).toBeUndefined();
      expect(state.GetItem(conn.ID)).toBeUndefined();
      expect(f.componentInstance.UndoRefused).toBe(false);
      pressKey(f, 'z', { ctrlKey: true });
      expect(state.GetItem(sticky.ID)).toBeDefined();
      expect(state.GetItem(conn.ID)).toBeDefined();
    });

    it('control: with no policy, deleting my sticky detaches the agent\'s connector exactly as today', () => {
      const { state, sticky, conn } = anchored();
      const f = render({}, state);
      fire(f, q(f, '.bi.sticky')!, 'contextmenu');
      expect(menuLabels(f)).toEqual(['Edit', 'Restyle…', 'Duplicate', 'Bring to front', 'Send to back', 'Delete']);
      f.componentInstance.Board!.OnContextMenuAction('delete');
      expect(state.GetItem(sticky.ID)).toBeUndefined();
      expect((state.GetItem(conn.ID) as { FromItemID: string | null }).FromItemID).toBeNull();
    });

    it('junk policy input (a string, as a static attribute would pass) reads as no protection', () => {
      const { state } = seeded();
      const f = render({ ItemProtection: 'html' }, state);
      expect(f.componentInstance.ItemProtection).toBeNull();
      expect(widgetCard(f, 'Quiz').querySelectorAll('.html-card__btn')).toHaveLength(2);
    });
  });

  // ── 4. standalone board + snapshot pass-throughs ──────────────────────────────────────

  describe('standalone board and snapshot', () => {
    it('a read-only board no longer opens the inline editor on dblclick (pre-existing hole, same gate)', () => {
      const state = new WhiteboardState();
      state.AddItem({ Kind: 'sticky', X: 0, Y: 0, Text: 'saved' }, 'user');
      const f = renderComponentFixture(RealtimeWhiteboardBoardComponent, { inputs: { State: state, ReadOnly: true } });
      fixtures.push(f);
      f.detectChanges();
      const sticky = f.nativeElement.querySelector('.bi.sticky') as HTMLElement;
      sticky.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      f.detectChanges();
      expect(f.nativeElement.querySelector('textarea.wb-edit')).toBeNull();
      // control: the same standalone board, not read-only, does open it
      const e = renderComponentFixture(RealtimeWhiteboardBoardComponent, { inputs: { State: state } });
      fixtures.push(e);
      e.detectChanges();
      (e.nativeElement.querySelector('.bi.sticky') as HTMLElement).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      e.detectChanges();
      expect(e.nativeElement.querySelector('textarea.wb-edit')).not.toBeNull();
    });

    it('snapshot: ShowPageStrip / ShowAuthorship pass through; defaults render both', () => {
      const state = new WhiteboardState();
      state.AddItem({ Kind: 'sticky', X: 0, Y: 0, Text: 'a' }, 'agent');
      const json = state.ToJSON();
      const on = renderComponentFixture(WhiteboardSnapshotComponent, { inputs: { StateJson: json } });
      fixtures.push(on);
      on.detectChanges();
      expect(on.nativeElement.querySelector('mj-realtime-whiteboard-pages')).not.toBeNull();
      expect(on.nativeElement.querySelector('.bi > .author-chip')).not.toBeNull();
      const off = renderComponentFixture(WhiteboardSnapshotComponent, { inputs: { StateJson: json, ShowPageStrip: false, ShowAuthorship: false } });
      fixtures.push(off);
      off.detectChanges();
      expect(off.nativeElement.querySelector('mj-realtime-whiteboard-pages')).toBeNull();
      expect(off.nativeElement.querySelector('.bi > .author-chip')).toBeNull();
    });
  });
});
