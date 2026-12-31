import { describe, it, expect } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { RealtimeWhiteboardHostComponent } from './whiteboard-host.component';
import { WhiteboardState } from './whiteboard-state';
import { WhiteboardTool, WhiteboardToolRoster } from './whiteboard-tool-roster';

/**
 * DOM spec for <mj-realtime-whiteboard-host> — the FIRST host-level spec in the package,
 * and it exists for one reason: `ToolRoster` is a single fact the host reads in three
 * places, and two of those three (the `document:keydown` tool-key gate and the
 * setter clamp) live on the host itself, over pure helpers that are unit-tested
 * but never wired end to end. This renders the real host — header, board and toolbar
 * together — and drives the roster through every door a user has: the toolbar button,
 * the single-letter shortcut, and the canvas right-click "add ... here" action.
 *
 * The keyboard cases focus the host element first rather than setting
 * `EnableGlobalShortcuts`, because the focus scope (#4121, WCAG 2.1.4) is the shipped
 * path and the opt-out is discouraged; every key case carries a positive control so a
 * dead listener cannot pass as "correctly gated".
 */
describe('RealtimeWhiteboardHostComponent (DOM)', () => {
  type Fix = ReturnType<typeof renderComponentFixture<RealtimeWhiteboardHostComponent>>;

  /** The six-tool roster LXP will set: the eleven minus shapes, markdown, widget, image, connector. */
  const LXP_ROSTER: WhiteboardToolRoster = ['select', 'pan', 'pen', 'sticky', 'text', 'eraser'];

  const render = (roster: WhiteboardToolRoster = null, state: WhiteboardState = new WhiteboardState()): Fix =>
    renderComponentFixture(RealtimeWhiteboardHostComponent, {
      inputs: roster === null ? { State: state } : { State: state, ToolRoster: roster },
    });

  /** Toolbar buttons: the tool palette PLUS the undo and redo buttons, which share `.tool`. */
  const toolButtons = (f: Fix) => Array.from(f.nativeElement.querySelectorAll('button.tool')) as HTMLButtonElement[];
  const toolTitles = (f: Fix) => toolButtons(f).map((b) => b.getAttribute('title'));

  /** Focus the host so the #4121-scoped `document:keydown` handler is live. */
  const focusHost = (f: Fix): void => (f.nativeElement as HTMLElement).focus();

  const pressKey = (f: Fix, key: string): void => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    f.detectChanges();
  };

  /** A primary-button pointerdown on the canvas — the board's item-PLACEMENT path. */
  const canvasClick = (f: Fix): void => {
    const canvas = f.nativeElement.querySelector('.board-canvas');
    if (!canvas) throw new Error('canvasClick(): no .board-canvas');
    canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 120, clientY: 90 }));
    f.detectChanges();
  };

  const rightClick = (f: Fix, selector: string): void => {
    const el = f.nativeElement.querySelector(selector);
    if (!el) throw new Error(`rightClick(): no element matched "${selector}"`);
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
    f.detectChanges();
  };

  const menuLabels = (f: Fix) =>
    Array.from(f.nativeElement.querySelectorAll('.wb-context-menu__item')).map((b) =>
      (b as HTMLElement).textContent?.trim(),
    );

  // ── 1. the control: no roster reproduces today's chrome ────────────────────────────

  it('renders today toolbar and default tool when no roster is supplied', () => {
    const f = render();
    // eleven tools plus undo and redo
    expect(toolButtons(f).length).toBe(13);
    expect(f.componentInstance.Tool).toBe('select');
  });

  // ── 2. the roster narrows the toolbar THROUGH the host ─────────────────────────────

  it('narrows the toolbar to the roster, in Tools order (not roster order)', () => {
    const f = render(['eraser', 'select', 'text', 'pen', 'pan', 'sticky']); // deliberately scrambled
    expect(toolTitles(f)).toEqual([
      'Select / move',
      'Pan',
      'Pen',
      'Sticky note',
      'Text',
      'Eraser',
      'Undo',
      'Redo',
    ]);
  });

  // ── 3. a hidden tool's keyboard shortcut is a no-op ────────────────────────────────

  it('ignores the shortcut of a tool outside the roster, and still honors one inside it', () => {
    const f = render(LXP_ROSTER);
    focusHost(f);

    pressKey(f, 'w'); // html widget — not in the roster
    expect(f.componentInstance.Tool).toBe('select');
    pressKey(f, 'm'); // markdown — not in the roster
    expect(f.componentInstance.Tool).toBe('select');

    // positive control in the same test: the listener IS live, the keys above were gated
    pressKey(f, 'p');
    expect(f.componentInstance.Tool).toBe('pen');
  });

  it('leaves every shortcut live when there is no roster', () => {
    const f = render();
    focusHost(f);
    pressKey(f, 'w');
    expect(f.componentInstance.Tool).toBe('html');
  });

  // ── 4. the setter clamp ────────────────────────────────────────────────────────────

  it('clamps the active tool to the roster first entry when a roster arrives that excludes it', () => {
    const f = render();
    focusHost(f);
    pressKey(f, 'w');
    expect(f.componentInstance.Tool).toBe('html');

    f.componentRef.setInput('ToolRoster', ['pan', 'pen']);
    f.detectChanges();
    // the roster's FIRST entry, not 'select' — a roster without 'select' is legal
    expect(f.componentInstance.Tool).toBe('pan');
  });

  it('never widens on clamp: dropping the roster leaves the active tool where it was', () => {
    const f = render(['pan', 'pen']);
    expect(f.componentInstance.Tool).toBe('pan'); // clamped on the first change

    f.componentRef.setInput('ToolRoster', null);
    f.detectChanges();
    expect(f.componentInstance.Tool).toBe('pan');
    expect(toolButtons(f).length).toBe(13); // the palette is whole again
  });

  it('clamps when a host assigns ToolRoster DIRECTLY, not through an Angular binding', () => {
    // The realtime channel wires this host by creating it dynamically and assigning
    // `instance.ToolRoster = ...`. Angular fires NO ngOnChanges for a plain property
    // assignment, so a clamp implemented there never runs on the path real consumers
    // use — verified failing in the browser before the clamp moved into the setter.
    // `setup` runs after construction but BEFORE the first change detection, which is
    // exactly when BindSurface assigns its inputs.
    const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
      inputs: { State: new WhiteboardState() },
      setup: (instance) => {
        expect(instance.Tool).toBe('select');
        instance.ToolRoster = ['pan', 'pen'];
      },
    });

    expect(f.componentInstance.Tool).toBe('pan');
    expect(toolTitles(f)).toEqual(['Pan', 'Pen', 'Undo', 'Redo']);
  });

  it('ignores a disallowed WRITE rather than clamping: Escape stays put under a roster without select', () => {
    // Escape assigns 'select'. Under ['pen','eraser'] that is disallowed, and the right answer
    // is to stay on pen, NOT to bounce to the roster fallback.
    const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
      inputs: { State: new WhiteboardState() },
      setup: (instance) => { instance.ToolRoster = ['pen', 'eraser']; },
    });
    expect(f.componentInstance.Tool).toBe('pen'); // clamped on mount: select is not on the roster

    (f.nativeElement as HTMLElement).focus();
    pressKey(f, 'Escape');

    expect(f.componentInstance.Tool).toBe('pen');
  });

  it('enforces the roster on a direct Tool write, in either assignment order', () => {
    // roster first, then a disallowed tool: the WRITE is ignored (nothing to clamp)
    const rosterFirst = renderComponentFixture(RealtimeWhiteboardHostComponent, {
      inputs: { State: new WhiteboardState() },
      setup: (instance) => {
        instance.ToolRoster = ['pan', 'pen'];
        instance.Tool = 'html'; // disallowed: must be ignored, not applied
      },
    });
    expect(rosterFirst.componentInstance.Tool).toBe('pan');

    // tool first, then a roster that excludes it: the HELD tool is clamped. Both orders land
    // on an allowed tool, which is the whole point of enforcing on the Tool setter.
    const toolFirst = renderComponentFixture(RealtimeWhiteboardHostComponent, {
      inputs: { State: new WhiteboardState() },
      setup: (instance) => {
        instance.Tool = 'html';
        instance.ToolRoster = ['pan', 'pen'];
      },
    });
    expect(toolFirst.componentInstance.Tool).toBe('pan');
  });

  it('falls back to select when a roster arrives that leaves no known tool at all', () => {
    // The regression: `w` then an empty roster left `html` held, so the board kept placing
    // widgets with no toolbar to see the tool and no key able to change it.
    const state = new WhiteboardState();
    const f = renderComponentFixture(RealtimeWhiteboardHostComponent, { inputs: { State: state } });
    (f.nativeElement as HTMLElement).focus();
    pressKey(f, 'w');
    expect(f.componentInstance.Tool).toBe('html');

    f.componentRef.setInput('ToolRoster', []);
    f.detectChanges();

    expect(f.componentInstance.Tool).toBe('select');
    // and `select` really is inert: a canvas click starts a marquee, it does not place
    canvasClick(f);
    expect(state.ElementCount).toBe(0);
  });

  it('re-binding EQUAL roster content leaves the active tool alone', () => {
    // A consumer binding a freshly-built array literal re-fires the setter every change
    // detection pass. Re-clamping there would fight the user for the active tool, so equal
    // CONTENT — not merely an equal reference — has to be a no-op.
    const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
      inputs: { State: new WhiteboardState() },
      setup: (instance) => {
        instance.ToolRoster = ['pan', 'pen'];
        instance.Tool = 'pen';
      },
    });
    expect(f.componentInstance.Tool).toBe('pen');

    f.componentRef.setInput('ToolRoster', ['pan', 'pen']); // equal content, NEW array
    f.detectChanges();

    expect(f.componentInstance.Tool).toBe('pen');
  });

  it('re-clamps when the same array is mutated in place to drop the held tool', () => {
    // The footgun an identity compare left open: same reference, different contents. The host
    // keeps a frozen COPY and compares by content, so the mutation is seen on the next bind.
    const roster: WhiteboardTool[] = ['pan', 'pen', 'html'];
    const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
      inputs: { State: new WhiteboardState() },
      setup: (instance) => {
        instance.ToolRoster = roster;
        instance.Tool = 'html';
      },
    });
    expect(f.componentInstance.Tool).toBe('html');

    roster.splice(2, 1); // drop 'html' from the consumer's own array — same reference
    f.componentRef.setInput('ToolRoster', roster);
    f.detectChanges();

    expect(f.componentInstance.Tool).toBe('pan');
    // the host's own roster is a copy, so the splice could not have reached it directly
    expect(f.componentInstance.ToolRoster).toEqual(['pan', 'pen']);
  });

  it('treats a non-array (a STATIC attribute) as no roster', () => {
    // `ToolRoster="select,pan"` — a plausible slip for the binding — sets a STRING, and a
    // string reaches the roster helpers as an accidental substring matcher: `.includes` is
    // String's, so it silently answered "allowed" for any tool name appearing anywhere in the
    // text and rendered a garbage palette. Worse, a string that does NOT contain the held
    // tool's name reaches the clamp, where `.filter` does not exist on String and the render
    // throws outright. Both are the same slip; both now read as "no roster".
    const substringMatch = render();
    substringMatch.componentRef.setInput('ToolRoster', 'select,pan');
    substringMatch.detectChanges();
    expect(substringMatch.componentInstance.ToolRoster).toBeNull();
    expect(toolTitles(substringMatch).length).toBe(13); // full palette, plus undo and redo

    const wouldThrow = render();
    expect(() => {
      wouldThrow.componentRef.setInput('ToolRoster', 'pen,pan'); // no 'select' → hits the clamp
      wouldThrow.detectChanges();
    }).not.toThrow();
    expect(wouldThrow.componentInstance.Tool).toBe('select');
    expect(toolTitles(wouldThrow).length).toBe(13);
  });

  // ── 5. the right-click door on the canvas ──────────────────────────────────────────

  it('offers every add action plus New page on the canvas menu when there is no roster', () => {
    const f = render();
    rightClick(f, '.board-canvas');
    expect(menuLabels(f)).toEqual([
      'Add sticky note here',
      'Add text here',
      'Add markdown panel here',
      'Add widget here',
      'New page',
    ]);
  });

  it('offers only the roster add actions on the canvas menu (the #845 hole)', () => {
    const f = render(LXP_ROSTER);
    rightClick(f, '.board-canvas');
    expect(menuLabels(f)).toEqual(['Add sticky note here', 'Add text here', 'New page']);
  });

  it('renders no separator above New page when the roster leaves no add actions', () => {
    const f = render([]);
    rightClick(f, '.board-canvas');
    expect(menuLabels(f)).toEqual(['New page']);
    expect(f.nativeElement.querySelectorAll('.wb-context-menu__sep').length).toBe(0);
  });

  // ── 6. item menus are deliberately untouched by the roster ─────────────────────────

  it('leaves the item menu Edit and Delete actions in place under a narrow roster', () => {
    const state = new WhiteboardState();
    state.AddItem({ Kind: 'sticky', X: 10, Y: 20, Text: 'hello' }, 'user');
    const f = render(LXP_ROSTER, state);

    rightClick(f, '.bi.sticky');
    const labels = menuLabels(f);
    // authoring controls are the NEXT input (ShowAuthoringControls), not tool selection
    expect(labels).toContain('Edit');
    expect(labels).toContain('Delete');
  });

  // ── 7. ReadOnly: the OTHER axis ────────────────────────────────────────────────────
  //
  // The roster narrows WHICH tools are offered; ReadOnly decides WHETHER anything mutates.
  // The board already guards its own entry points, so what is tested here is the chrome only
  // the host owns: the toolbar, the keyboard handler and the canvas menu. Every negative
  // carries its positive control, so a listener that died for an unrelated reason cannot pass
  // as "correctly gated".

  describe('Move to stage', () => {
    const stageButton = (f: Fix) =>
      (Array.from(f.nativeElement.querySelectorAll('button.head-btn')) as HTMLButtonElement[]).find((b) =>
        /Move to stage|Back to tab/.test(b.textContent ?? '')
      ) as HTMLButtonElement;

    it('offers "Move to stage", and asks for the stage when clicked', () => {
      const f = render();
      const asked: boolean[] = [];
      f.componentInstance.FocusModeChange.subscribe((on: boolean) => asked.push(on));
      expect(stageButton(f).textContent?.trim()).toBe('Move to stage');
      stageButton(f).click();
      f.detectChanges();
      expect(asked).toEqual([true]);
    });

    it('offers "Back to tab" once the host reports the board on the stage, and asks for the tab when clicked', () => {
      const f = render();
      const asked: boolean[] = [];
      f.componentInstance.FocusModeChange.subscribe((on: boolean) => asked.push(on));
      f.componentInstance.SetOnStage(true);
      f.detectChanges();
      expect(stageButton(f).textContent?.trim()).toBe('Back to tab');
      stageButton(f).click();
      f.detectChanges();
      expect(asked).toEqual([false]);
      f.componentInstance.SetOnStage(false);
      f.detectChanges();
      expect(stageButton(f).textContent?.trim()).toBe('Move to stage');
    });
  });

  describe('ReadOnly', () => {
    const renderRO = (
      readOnly: boolean,
      state: WhiteboardState = new WhiteboardState(),
      tool?: WhiteboardTool,
    ): Fix =>
      renderComponentFixture(RealtimeWhiteboardHostComponent, {
        inputs: { State: state, ReadOnly: readOnly },
        // `setup` runs before the first change-detection pass. A plain post-render write would
        // trip dev-mode NG0100 on the board's [Tool] binding — a test artifact, not a product
        // bug, and the same reason the roster cases above use `setup`.
        setup: tool ? (instance) => { instance.Tool = tool; } : undefined,
      });

    it('renders no toolbar at all (matching WhiteboardSnapshotComponent), but keeps the zoom cluster', () => {
      expect(toolButtons(renderRO(true)).length).toBe(0);
      // positive control: the same host renders the full palette plus undo/redo when writable
      expect(toolButtons(renderRO(false)).length).toBe(13);
      // navigation is not mutation — zoom survives
      expect(renderRO(true).nativeElement.querySelector('mj-realtime-whiteboard-zoom')).toBeTruthy();
    });

    it('ignores tool keys', () => {
      const ro = renderRO(true);
      (ro.nativeElement as HTMLElement).focus();
      pressKey(ro, 'p');
      expect(ro.componentInstance.Tool).toBe('select');

      const rw = renderRO(false);
      (rw.nativeElement as HTMLElement).focus();
      pressKey(rw, 'p');
      expect(rw.componentInstance.Tool).toBe('pen');
    });

    it('ignores Delete on a selection', () => {
      const withSticky = (): WhiteboardState => {
        const st = new WhiteboardState();
        const item = st.AddItem({ Kind: 'sticky', X: 10, Y: 20, Text: 'hello' }, 'user');
        st.Select(item.ID);
        return st;
      };

      const roState = withSticky();
      const ro = renderRO(true, roState);
      (ro.nativeElement as HTMLElement).focus();
      pressKey(ro, 'Delete');
      expect(roState.ElementCount).toBe(1);

      const rwState = withSticky();
      const rw = renderRO(false, rwState);
      (rw.nativeElement as HTMLElement).focus();
      pressKey(rw, 'Delete');
      expect(rwState.ElementCount).toBe(0);
    });

    it('opens no context menu on the canvas', () => {
      const ro = renderRO(true);
      rightClick(ro, '.board-canvas');
      expect(menuLabels(ro)).toEqual([]);

      expect(menuLabels(render())).toEqual([]); // control: nothing shown before the right-click
      const rw = renderRO(false);
      rightClick(rw, '.board-canvas');
      expect(menuLabels(rw).length).toBeGreaterThan(0);
    });

    it('places nothing on a canvas click, even holding a placing tool', () => {
      // ReadOnly deliberately does NOT reset Tool — the board ignores edits regardless, so
      // there is nothing for the host to reset and one less piece of state to restore.
      const roState = new WhiteboardState();
      canvasClick(renderRO(true, roState, 'sticky'));
      expect(roState.ElementCount).toBe(0);

      const rwState = new WhiteboardState();
      canvasClick(renderRO(false, rwState, 'sticky'));
      expect(rwState.ElementCount).toBe(1);
    });
  });

  // ── ShowFocusToggle: chrome a host can turn off (LXP P12) ─────────────────────────
  describe('ShowFocusToggle', () => {
    /** The header's "Move to stage" / "Back to tab" control, or null when it is not rendered. */
    const focusButton = (f: Fix): HTMLButtonElement | null =>
      (Array.from(f.nativeElement.querySelectorAll('button.head-btn')) as HTMLButtonElement[])
        .find((b) => /Move to stage|Back to tab/.test(b.textContent ?? '')) ?? null;

    it('renders the Focus toggle by default (MJ\'s own overlay services FocusModeChange)', () => {
      expect(focusButton(render())).not.toBeNull();
    });

    it('a host that cannot service FocusModeChange hides the toggle instead of shipping a dead button', () => {
      const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
        inputs: { State: new WhiteboardState(), ShowFocusToggle: false },
      });
      expect(focusButton(f)).toBeNull();
      // Only the Focus toggle goes: the rest of the header chrome is untouched.
      expect(f.nativeElement.querySelector('button.head-btn--more')).not.toBeNull();
    });

    it('with the toggle hidden, the stage state the host reports still lands (no button is not no feature)', () => {
      const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
        inputs: { State: new WhiteboardState(), ShowFocusToggle: false },
      });
      f.componentInstance.SetOnStage(true);
      expect(f.componentInstance.FocusMode).toBe(true);
      expect(focusButton(f)).toBeNull();
    });
  });

  // ── PenPalette: the host's palette reaches the toolbar; the pen never points off it (LXP P14.3) ──
  describe('PenPalette', () => {
    const DEFAULT_FIRST = '#cbd5e1';

    it('defaults to the five MJ pen colors with the first selected', () => {
      const f = render();
      expect(f.componentInstance.PenPalette).toBeNull();
      expect(f.componentInstance.PenColor).toBe(DEFAULT_FIRST);
    });

    it('a palette that excludes the current pen color moves the pen to its first entry', () => {
      const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
        inputs: { State: new WhiteboardState(), PenPalette: ['#1d4ed8', '#b91c1c'] },
      });
      expect(f.componentInstance.PenColor).toBe('#1d4ed8');
    });

    it('a palette that still contains the current pen color leaves the pen alone', () => {
      const f = render();
      f.componentInstance.PenColor = '#f87171';
      f.componentInstance.PenPalette = ['#f87171', '#1d4ed8'];
      expect(f.componentInstance.PenColor).toBe('#f87171');
    });

    it('membership is case-insensitive: an upper-case palette entry keeps a lower-case pen', () => {
      const f = render();
      f.componentInstance.PenColor = '#1d4ed8';
      f.componentInstance.PenPalette = ['#1D4ED8', '#b91c1c'];
      expect(f.componentInstance.PenColor).toBe('#1d4ed8');
    });

    it('blank and non-string entries are dropped; a palette with nothing usable reads as none', () => {
      const f = render();
      f.componentInstance.PenPalette = ['', ' #1d4ed8 ', 9] as unknown as string[];
      expect(f.componentInstance.PenPalette).toEqual(['#1d4ed8']);
      expect(f.componentInstance.PenColor).toBe('#1d4ed8');
      f.componentInstance.PenPalette = ['', '  '] as unknown as string[];
      expect(f.componentInstance.PenPalette).toBeNull();
      expect(f.componentInstance.PenColor).toBe(DEFAULT_FIRST);
    });

    it('a non-array reads as no palette, and the default palette comes back', () => {
      const f = render();
      f.componentInstance.PenPalette = ['#1d4ed8'];
      f.componentInstance.PenPalette = '#000' as unknown as string[];
      expect(f.componentInstance.PenPalette).toBeNull();
      expect(f.componentInstance.PenColor).toBe(DEFAULT_FIRST);
    });

    it('entries that are not hex colors are dropped, so the pen never moves to a url() or a named color', () => {
      const f = render();
      f.componentInstance.PenPalette = ['url(https://tracker.example/pixel.gif)', 'red', '#1d4ed8'];
      expect(f.componentInstance.PenPalette).toEqual(['#1d4ed8']);
      expect(f.componentInstance.PenColor).toBe('#1d4ed8');
      f.componentInstance.PenPalette = ['url(https://tracker.example/pixel.gif)', 'rgb(0, 0, 0)'];
      expect(f.componentInstance.PenPalette).toBeNull();
      expect(f.componentInstance.PenColor).toBe(DEFAULT_FIRST);
    });

    it('the toolbar renders the host palette', () => {
      const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
        inputs: { State: new WhiteboardState(), PenPalette: ['#1d4ed8', '#b91c1c'] },
        // `setup` runs before the first change-detection pass; a post-render `Tool = 'pen'`
        // trips dev-mode NG0100 on the board's [Tool] binding (a harness artifact — see renderRO).
        setup: (c) => { c.Tool = 'pen'; },
      });
      const swatches = Array.from(f.nativeElement.querySelectorAll('.pen-flyout .pen-c')) as HTMLElement[];
      expect(swatches.length).toBe(2);
    });
  });

  // ── Tag → wb-tag-<slug> on the item wrapper (LXP P14.1) ─────────────────────────────
  describe('item Tag as a wrapper class', () => {
    it('a tagged sticky carries wb-tag-<slug> beside its kind classes; an untagged one carries no wb-tag-*', () => {
      const state = new WhiteboardState();
      state.AddItem({ Kind: 'sticky', X: 10, Y: 20, Text: 'fill me', Tag: 'Slot' }, 'agent');
      state.AddItem({ Kind: 'sticky', X: 200, Y: 20, Text: 'hello' }, 'user');
      const f = render(null, state);
      const wrappers = Array.from(f.nativeElement.querySelectorAll('.bi.sticky')) as HTMLElement[];
      const taggedEl = wrappers.find((w) => w.textContent?.includes('fill me'));
      const plainEl = wrappers.find((w) => w.textContent?.includes('hello'));
      expect(taggedEl?.classList.contains('wb-tag-slot')).toBe(true);
      expect(taggedEl?.classList.contains('sticky--sage')).toBe(true); // the kind/author classes survive
      expect(Array.from(plainEl?.classList ?? []).some((c) => c.startsWith('wb-tag-'))).toBe(false);
    });

    it('an ink path and a connector group carry the class too (SVG elements take the [class] binding)', () => {
      const state = new WhiteboardState();
      const a = state.AddItem({ Kind: 'sticky', X: 10, Y: 20, Text: 'a' }, 'user')!;
      const b = state.AddItem({ Kind: 'sticky', X: 300, Y: 20, Text: 'b' }, 'user')!;
      state.AddItem({ Kind: 'ink', Points: [{ X: 0, Y: 0 }, { X: 40, Y: 40 }], Color: '#f87171', StrokeWidth: 4, Tag: 'underline' }, 'user');
      state.AddItem({ Kind: 'connector', FromItemID: a.ID, ToItemID: b.ID, FromPoint: null, ToPoint: null, Tag: 'flow' }, 'agent');
      const f = render(null, state);
      expect(f.nativeElement.querySelector('.ink-layer path.wb-tag-underline')).not.toBeNull();
      expect(f.nativeElement.querySelector('.ink-layer g.wb-tag-flow')).not.toBeNull();
    });

    it('a tagged shape box carries the class too (static-class wrappers were converted to [class] bindings)', () => {
      const state = new WhiteboardState();
      state.AddItem({ Kind: 'shape', Shape: 'rect', X: 0, Y: 0, W: 120, H: 40, Label: 'Head', Tag: 'heading' }, 'agent');
      const f = render(null, state);
      const box = f.nativeElement.querySelector('.bi.shape-box') as HTMLElement | null;
      expect(box?.classList.contains('wb-tag-heading')).toBe(true);
    });
  });

  // ── Pen flyout Escape isolation with host keydown listener (MJ#7456) ────────────────
  describe('pen flyout Escape isolation', () => {
    it('closes only the pen flyout on Escape without reverting the host tool to select, then reverts on a second Escape', () => {
      const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
        inputs: { State: new WhiteboardState() },
        setup: (c) => { c.Tool = 'pen'; },
      });
      const penBtn = f.nativeElement.querySelector('button.tool[data-tool="pen"]') as HTMLButtonElement;
      const swatch = f.nativeElement.querySelector('.pen-flyout .pen-c') as HTMLButtonElement;
      expect(penBtn).not.toBeNull();
      expect(swatch).not.toBeNull();

      swatch.focus();
      swatch.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      f.detectChanges();

      expect(f.nativeElement.querySelector('.pen-flyout')).toBeNull();
      expect(f.componentInstance.Tool).toBe('pen');
      expect(document.activeElement).toBe(penBtn);

      // Second Escape from the Pen trigger button bubbles to host and reverts to select
      penBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      f.detectChanges();
      expect(f.componentInstance.Tool).toBe('select');
    });

    it('keeps focus inside the host when switching tools via shortcut from a focused pen swatch so subsequent shortcuts still work', () => {
      const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
        inputs: { State: new WhiteboardState() },
        setup: (c) => { c.Tool = 'pen'; },
      });
      const swatches = Array.from(f.nativeElement.querySelectorAll('.pen-flyout .pen-c')) as HTMLButtonElement[];
      expect(swatches.length).toBeGreaterThanOrEqual(3);

      swatches[2].focus();
      expect(document.activeElement).toBe(swatches[2]);

      swatches[2].dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true }));
      f.detectChanges();

      expect(f.componentInstance.Tool).toBe('text');
      const textBtn = f.nativeElement.querySelector('button.tool[data-tool="text"]') as HTMLButtonElement;
      expect(document.activeElement).toBe(textBtn);
      expect(f.nativeElement.contains(document.activeElement)).toBe(true);

      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'v', bubbles: true, cancelable: true }),
      );
      f.detectChanges();
      expect(f.componentInstance.Tool).toBe('select');
    });

    it('falls back to focusing the whiteboard host when ToolRoster empties while focus is inside an open flyout', () => {
      const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
        inputs: { State: new WhiteboardState() },
        setup: (c) => { c.Tool = 'pen'; },
      });
      const swatch = f.nativeElement.querySelector('.pen-flyout .pen-c') as HTMLButtonElement;
      swatch.focus();
      expect(document.activeElement).toBe(swatch);

      f.componentRef.setInput('ToolRoster', []);
      f.detectChanges();

      expect(f.componentInstance.Tool).toBe('select');
      expect(document.activeElement).toBe(f.nativeElement);
    });

    it('does not steal focus from outside the flyout when Tool changes programmatically', () => {
      const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
        inputs: { State: new WhiteboardState() },
        setup: (c) => { c.Tool = 'pen'; },
      });
      const externalBtn = document.createElement('button');
      externalBtn.type = 'button';
      externalBtn.textContent = 'Outside';
      document.body.appendChild(externalBtn);
      try {
        externalBtn.focus();
        expect(document.activeElement).toBe(externalBtn);

        f.componentRef.setInput('ToolRoster', ['text']);
        f.detectChanges();

        expect(f.componentInstance.Tool).toBe('text');
        expect(document.activeElement).toBe(externalBtn);
      } finally {
        externalBtn.remove();
      }
    });

    it('reopens a dismissed Text flyout when Restyle is invoked on a sticky or text item and applies a style pick', () => {
      const state = new WhiteboardState();
      const sticky = state.AddItem({ Kind: 'sticky', X: 10, Y: 20, Text: 'Sticky note' }, 'user')!;
      const label = state.AddItem({ Kind: 'text', X: 220, Y: 20, Text: 'Heading label' }, 'user')!;
      const f = renderComponentFixture(RealtimeWhiteboardHostComponent, {
        inputs: { State: state },
        setup: (c) => { c.Tool = 'text'; },
      });

      const textBtn = f.nativeElement.querySelector('button.tool[data-tool="text"]') as HTMLButtonElement;
      const invokeRestyle = (selector: string): void => {
        rightClick(f, selector);
        const restyleBtn = (
          Array.from(f.nativeElement.querySelectorAll('.wb-context-menu__item')) as HTMLButtonElement[]
        ).find((b) => (b.textContent ?? '').includes('Restyle'));
        expect(restyleBtn).toBeDefined();
        restyleBtn!.click();
        f.detectChanges();
      };

      // 1. Dismiss Text flyout via Escape from a flyout control while Text is active.
      const sizeBtn = f.nativeElement.querySelector('.text-flyout .txt-s') as HTMLButtonElement;
      expect(sizeBtn).not.toBeNull();
      sizeBtn.focus();
      sizeBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      f.detectChanges();
      expect(f.componentInstance.Tool).toBe('text');
      expect(f.nativeElement.querySelector('.text-flyout')).toBeNull();
      expect(textBtn.getAttribute('aria-expanded')).toBe('false');

      // Right-click sticky -> Restyle… must reopen the Text flyout and let a style pick update it.
      invokeRestyle('.bi.sticky');
      expect(f.componentInstance.Tool).toBe('text');
      expect(f.nativeElement.querySelector('.text-flyout')).not.toBeNull();
      expect(textBtn.getAttribute('aria-expanded')).toBe('true');

      const size24Btn = f.nativeElement.querySelector('.text-flyout button[aria-label="Font size: 24 px"]') as HTMLButtonElement;
      expect(size24Btn).not.toBeNull();
      size24Btn.click();
      f.detectChanges();
      const updatedSticky = state.GetItem(sticky.ID);
      expect(updatedSticky?.Kind).toBe('sticky');
      expect(updatedSticky && updatedSticky.Kind === 'sticky' ? updatedSticky.FontSize : undefined).toBe(24);

      // 2. Dismiss Text flyout by clicking the active Text trigger button again.
      textBtn.click();
      f.detectChanges();
      expect(f.componentInstance.Tool).toBe('text');
      expect(f.nativeElement.querySelector('.text-flyout')).toBeNull();

      // Right-click text label -> Restyle… must reopen the Text flyout and let a color pick update it.
      invokeRestyle('.bi.tlabel');
      expect(f.nativeElement.querySelector('.text-flyout')).not.toBeNull();
      const skyColorBtn = f.nativeElement.querySelector('.text-flyout .txt-colors button[aria-label="Color: Sky blue"]') as HTMLButtonElement;
      expect(skyColorBtn).not.toBeNull();
      skyColorBtn.click();
      f.detectChanges();
      const updatedLabel = state.GetItem(label.ID);
      expect(updatedLabel?.Kind).toBe('text');
      expect(updatedLabel && updatedLabel.Kind === 'text' ? updatedLabel.Color : undefined).toBe('#5cc0ed');
    });

    it('reopens a dismissed flyout when its p/t/r tool shortcut is pressed while keeping click-to-toggle and roster gating', () => {
      const f = render();
      focusHost(f);

      const cases: ReadonlyArray<{ Key: string; Tool: WhiteboardTool; FlyoutSelector: string }> = [
        { Key: 'p', Tool: 'pen', FlyoutSelector: '.pen-flyout:not(.text-flyout):not(.shape-flyout)' },
        { Key: 't', Tool: 'text', FlyoutSelector: '.text-flyout' },
        { Key: 'r', Tool: 'shape', FlyoutSelector: '.shape-flyout' },
      ];

      for (const entry of cases) {
        pressKey(f, entry.Key);
        expect(f.componentInstance.Tool).toBe(entry.Tool);
        expect(f.nativeElement.querySelector(entry.FlyoutSelector)).not.toBeNull();

        // Click active trigger button to toggle flyout closed.
        const trigger = f.nativeElement.querySelector(`button.tool[data-tool="${entry.Tool}"]`) as HTMLButtonElement;
        trigger.click();
        f.detectChanges();
        expect(f.componentInstance.Tool).toBe(entry.Tool);
        expect(f.nativeElement.querySelector(entry.FlyoutSelector)).toBeNull();

        // Pressing the shortcut for the already-active tool reopens its flyout.
        trigger.focus();
        pressKey(f, entry.Key);
        expect(f.nativeElement.querySelector(entry.FlyoutSelector)).not.toBeNull();

        // Dismiss via Escape from a flyout control, then reopen again via shortcut.
        const control = f.nativeElement.querySelector(`${entry.FlyoutSelector} button`) as HTMLButtonElement;
        control.focus();
        control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        f.detectChanges();
        expect(f.nativeElement.querySelector(entry.FlyoutSelector)).toBeNull();
        expect(document.activeElement).toBe(trigger);

        pressKey(f, entry.Key);
        expect(f.nativeElement.querySelector(entry.FlyoutSelector)).not.toBeNull();
      }

      // Narrow roster: pressing a disallowed tool shortcut must NOT reopen a different tool's dismissed flyout.
      const narrow = render(['select', 'pen']);
      focusHost(narrow);
      pressKey(narrow, 'p');
      const penBtn = narrow.nativeElement.querySelector('button.tool[data-tool="pen"]') as HTMLButtonElement;
      penBtn.click();
      narrow.detectChanges();
      expect(narrow.nativeElement.querySelector('.pen-flyout')).toBeNull();

      penBtn.focus();
      pressKey(narrow, 't');
      expect(narrow.componentInstance.Tool).toBe('pen');
      expect(narrow.nativeElement.querySelector('.pen-flyout')).toBeNull();
    });
  });
});
