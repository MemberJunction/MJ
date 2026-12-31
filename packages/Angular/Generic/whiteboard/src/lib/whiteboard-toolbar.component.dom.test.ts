import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { RealtimeWhiteboardToolbarComponent } from './whiteboard-toolbar.component';

/**
 * DOM spec for <mj-realtime-whiteboard-toolbar> — the floating left-edge tool palette.
 * Covers the @for tool rendering, [class.active] on the active tool, the @if pen/text/
 * shape flyouts that only render when their tool is active, the undo/redo [disabled]
 * gating, and the @Output emissions (tool change, pen color/width, undo/redo, and the
 * compound text-style picks that emit BOTH a *Change and StyleSelection).
 */
describe('RealtimeWhiteboardToolbarComponent (DOM)', () => {
  type Fix = ReturnType<typeof renderComponentFixture<RealtimeWhiteboardToolbarComponent>>;
  const toolButtons = (f: Fix) => Array.from(f.nativeElement.querySelectorAll('button.tool')) as HTMLButtonElement[];

  it('renders one tool button per entry in Tools (plus undo + redo)', () => {
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent);
    // 11 tools + undo + redo = 13 .tool buttons
    expect(toolButtons(f).length).toBe(f.componentInstance.Tools.length + 2);
  });

  it('narrows the palette to the ToolRoster (plus undo + redo), in Tools order', () => {
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs: { ToolRoster: ['eraser', 'select', 'pen'] } });
    const titles = toolButtons(f).map((b) => b.getAttribute('title'));
    // 3 roster tools + undo + redo
    expect(toolButtons(f).length).toBe(5);
    expect(titles.slice(0, 3)).toEqual(['Select / move', 'Pen', 'Eraser']);
  });

  it('a roster entry that names no tool is ignored, and a null roster is the full palette', () => {
    const typo = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs: { ToolRoster: ['pen', 'lasso'] } });
    expect(toolButtons(typo).length).toBe(1 + 2);
    const all = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs: { ToolRoster: null } });
    expect(toolButtons(all).length).toBe(all.componentInstance.Tools.length + 2);
  });

  it('marks the active tool button with the .active class and only that one', () => {
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs: { ActiveTool: 'pen' } });
    const active = toolButtons(f).filter((b) => b.classList.contains('active'));
    expect(active.length).toBe(1);
    expect(active[0].getAttribute('title')).toBe('Pen');
  });

  it('does not render the pen flyout when pen is not the active tool', () => {
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs: { ActiveTool: 'select' } });
    expect(f.nativeElement.querySelector('.pen-flyout')).toBeNull();
  });

  it('renders the pen flyout (with one swatch per pen color) when pen is active', () => {
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs: { ActiveTool: 'pen' } });
    const flyout = f.nativeElement.querySelector('.pen-flyout');
    expect(flyout).not.toBeNull();
    expect(flyout!.querySelectorAll('.pen-c').length).toBe(f.componentInstance.PenColors.length);
  });

  it('shows the agent name in the pen-flyout violet note', () => {
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs: { ActiveTool: 'pen', AgentName: 'Sage' } });
    expect(f.nativeElement.querySelector('.pen-note')?.textContent).toContain("violet = Sage's");
  });

  it('renders the text-style flyout only when text is the active tool', () => {
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs: { ActiveTool: 'text' } });
    expect(f.nativeElement.querySelector('.text-flyout')).not.toBeNull();
  });

  it('renders the shape flyout only when shape is the active tool', () => {
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs: { ActiveTool: 'shape' } });
    const flyout = f.nativeElement.querySelector('.shape-flyout');
    expect(flyout).not.toBeNull();
    expect(flyout!.querySelectorAll('.shape-c').length).toBe(f.componentInstance.ShapeKinds.length);
  });

  it('disables undo/redo by default and enables them when CanUndo/CanRedo are true', () => {
    const disabled = renderComponentFixture(RealtimeWhiteboardToolbarComponent);
    const undoD = disabled.nativeElement.querySelector('button[title="Undo"]') as HTMLButtonElement;
    const redoD = disabled.nativeElement.querySelector('button[title="Redo"]') as HTMLButtonElement;
    expect(undoD.disabled).toBe(true);
    expect(redoD.disabled).toBe(true);

    const enabled = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs: { CanUndo: true, CanRedo: true } });
    expect((enabled.nativeElement.querySelector('button[title="Undo"]') as HTMLButtonElement).disabled).toBe(false);
    expect((enabled.nativeElement.querySelector('button[title="Redo"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('emits ToolChange with the clicked tool', () => {
    const spy = vi.fn();
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { setup: (c) => c.ToolChange.subscribe(spy) });
    // the pen tool button (3rd entry, index 2)
    const penBtn = f.nativeElement.querySelector('button[title="Pen"]') as HTMLButtonElement;
    penBtn.click();
    expect(spy).toHaveBeenCalledWith('pen');
  });

  it('emits PenColorChange when a pen swatch is clicked', () => {
    const spy = vi.fn();
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
      inputs: { ActiveTool: 'pen' },
      setup: (c) => c.PenColorChange.subscribe(spy),
    });
    const swatch = f.nativeElement.querySelector('.pen-flyout .pen-c') as HTMLElement;
    swatch.click();
    expect(spy).toHaveBeenCalledWith(f.componentInstance.PenColors[0]);
  });

  it('emits BOTH TextSizeChange and StyleSelection when a text size is picked', () => {
    const sizeSpy = vi.fn();
    const styleSpy = vi.fn();
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
      inputs: { ActiveTool: 'text' },
      setup: (c) => {
        c.TextSizeChange.subscribe(sizeSpy);
        c.StyleSelection.subscribe(styleSpy);
      },
    });
    const sizeEl = f.nativeElement.querySelector('.text-flyout .txt-s') as HTMLElement;
    sizeEl.click();
    const firstSize = f.componentInstance.TextSizes[0];
    expect(sizeSpy).toHaveBeenCalledWith(firstSize);
    expect(styleSpy).toHaveBeenCalledWith({ FontSize: firstSize });
  });

  it('emits Undo / Redo when those buttons are enabled and clicked', () => {
    const undoSpy = vi.fn();
    const redoSpy = vi.fn();
    const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
      inputs: { CanUndo: true, CanRedo: true },
      setup: (c) => {
        c.Undo.subscribe(undoSpy);
        c.Redo.subscribe(redoSpy);
      },
    });
    (f.nativeElement.querySelector('button[title="Undo"]') as HTMLButtonElement).click();
    (f.nativeElement.querySelector('button[title="Redo"]') as HTMLButtonElement).click();
    expect(undoSpy).toHaveBeenCalledTimes(1);
    expect(redoSpy).toHaveBeenCalledTimes(1);
  });

  // ── PenColors input (LXP P14.3) ────────────────────────────────────────────────────
  describe('PenColors input', () => {
    const swatchBackgrounds = (f: Fix): string[] =>
      (Array.from(f.nativeElement.querySelectorAll('.pen-flyout .pen-c')) as HTMLElement[]).map((s) => s.style.background);

    it('renders the host palette as the pen swatches, in order', () => {
      const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
        inputs: { ActiveTool: 'pen', PenColors: ['#111111', '#222222'] },
      });
      expect(f.componentInstance.PenColors).toEqual(['#111111', '#222222']);
      expect(swatchBackgrounds(f)).toHaveLength(2);
    });

    it('falls back to the default palette for a non-array or empty value', () => {
      const asString = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
        inputs: { ActiveTool: 'pen', PenColors: '#111,#222' as unknown as string[] },
      });
      expect(asString.componentInstance.PenColors.length).toBe(5);
      const empty = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
        inputs: { ActiveTool: 'pen', PenColors: [] },
      });
      expect(empty.componentInstance.PenColors.length).toBe(5);
    });

    it('drops blank and non-string entries, trims the rest, and falls back when nothing survives', () => {
      const dirty = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
        inputs: { ActiveTool: 'pen', PenColors: ['', '  #111111 ', 42, null, '#222222'] as unknown as string[] },
      });
      expect(dirty.componentInstance.PenColors).toEqual(['#111111', '#222222']);
      const nothing = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
        inputs: { ActiveTool: 'pen', PenColors: ['', '   ', 7] as unknown as string[] },
      });
      expect(nothing.componentInstance.PenColors.length).toBe(5);
    });

    it('drops entries that are not hex colors, so a url() can never reach a swatch background', () => {
      const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
        inputs: {
          ActiveTool: 'pen',
          PenColors: ['url(https://tracker.example/pixel.gif)', 'rgb(0, 0, 0)', 'red', '#1d4ed8', '#ABC', '#12345'],
        },
      });
      expect(f.componentInstance.PenColors).toEqual(['#1d4ed8', '#ABC']);
      expect(swatchBackgrounds(f).some((bg) => bg.includes('url('))).toBe(false);
      const nothing = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
        inputs: { ActiveTool: 'pen', PenColors: ['url(https://tracker.example/pixel.gif)', 'red'] },
      });
      expect(nothing.componentInstance.PenColors.length).toBe(5);
    });

    it('keeps a frozen copy: mutating the bound array afterwards does not reach the toolbar', () => {
      const palette = ['#111111', '#222222'];
      const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, {
        inputs: { ActiveTool: 'pen', PenColors: palette },
      });
      palette.push('#333333');
      expect(f.componentInstance.PenColors).toEqual(['#111111', '#222222']);
    });
  });

  // ── Pen / Text / Shape flyout accessibility & keyboard navigation (MJ#7456) ─────────
  describe('flyout accessibility & keyboard navigation', () => {
    const fixtures: Fix[] = [];

    afterEach(() => {
      while (fixtures.length > 0) {
        fixtures.pop()!.destroy();
      }
    });

    const mount = (
      inputs: Partial<Record<string, unknown>> = {},
      setup?: (c: RealtimeWhiteboardToolbarComponent) => void,
    ): Fix => {
      const f = renderComponentFixture(RealtimeWhiteboardToolbarComponent, { inputs, setup });
      fixtures.push(f);
      return f;
    };

    const dispatchKey = (f: Fix, target: HTMLElement, key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(event);
      f.detectChanges();
      return event;
    };

    it('never nests the pen, text, or shape flyout or any swatch inside a <button>', () => {
      for (const tool of ['pen', 'text', 'shape'] as const) {
        const f = mount({ ActiveTool: tool });
        const trigger = f.nativeElement.querySelector(`button.tool[data-tool="${tool}"]`) as HTMLButtonElement | null;
        const flyout = f.nativeElement.querySelector('.pen-flyout') as HTMLElement | null;
        expect(trigger).not.toBeNull();
        expect(flyout).not.toBeNull();
        expect(trigger!.contains(flyout!)).toBe(false);
        expect(flyout!.closest('button')).toBeNull();
        expect(f.nativeElement.querySelectorAll('button.tool .pen-flyout, button.tool .pen-c, button.tool .pen-w, button button').length).toBe(0);
        expect(flyout!.querySelectorAll('span.pen-c, .pen-w > span').length).toBe(0);
      }
    });

    it('renders every pen color swatch as a focusable <button type="button"> with aria-label and accurate aria-pressed', () => {
      const f = mount({ ActiveTool: 'pen', PenColor: '#fbbf24' });
      const swatches = Array.from(f.nativeElement.querySelectorAll('.pen-flyout .pen-c')) as HTMLButtonElement[];
      expect(swatches.length).toBe(5);
      for (const swatch of swatches) {
        expect(swatch.tagName).toBe('BUTTON');
        expect(swatch.getAttribute('type')).toBe('button');
        expect(swatch.tabIndex).toBe(0);
        expect(swatch.getAttribute('aria-label')).toMatch(/^Color: .+/);
      }
      expect(swatches.map((s) => s.getAttribute('aria-label'))).toEqual([
        'Color: Slate',
        'Color: Amber',
        'Color: Sky blue',
        'Color: Green',
        'Color: Red',
      ]);
      expect(swatches.map((s) => s.getAttribute('aria-pressed'))).toEqual([
        'false',
        'true',
        'false',
        'false',
        'false',
      ]);
    });

    it('formats custom host palette color labels and matches aria-pressed case-insensitively', () => {
      const f = mount({ ActiveTool: 'pen', PenColors: ['#1d4ed8', '#b91c1c'], PenColor: '#1D4ED8' });
      const swatches = Array.from(f.nativeElement.querySelectorAll('.pen-flyout .pen-c')) as HTMLButtonElement[];
      expect(swatches.map((s) => s.getAttribute('aria-label'))).toEqual(['Color: #1d4ed8', 'Color: #b91c1c']);
      expect(swatches.map((s) => s.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
      expect(swatches[0].classList.contains('sel')).toBe(true);
    });

    it('renders every pen width swatch as a focusable <button type="button"> with aria-label and accurate aria-pressed', () => {
      const f = mount({ ActiveTool: 'pen', PenWidth: 7 });
      const widths = Array.from(f.nativeElement.querySelectorAll('.pen-flyout .pen-w button')) as HTMLButtonElement[];
      expect(widths.length).toBe(3);
      for (const btn of widths) {
        expect(btn.tagName).toBe('BUTTON');
        expect(btn.getAttribute('type')).toBe('button');
        expect(btn.tabIndex).toBe(0);
      }
      expect(widths.map((b) => b.getAttribute('aria-label'))).toEqual([
        'Width: 2 px',
        'Width: 4 px',
        'Width: 7 px',
      ]);
      expect(widths.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true']);
    });

    it('groups pen color and width swatches in labelled role="toolbar" containers and sets aria-expanded on the Pen trigger', () => {
      const f = mount({ ActiveTool: 'pen' });
      const penBtn = f.nativeElement.querySelector('button.tool[data-tool="pen"]') as HTMLButtonElement;
      expect(penBtn.getAttribute('aria-expanded')).toBe('true');

      const colorGroup = f.nativeElement.querySelector('.pen-flyout .pen-colors') as HTMLElement | null;
      const widthGroup = f.nativeElement.querySelector('.pen-flyout .pen-w') as HTMLElement | null;
      expect(colorGroup?.getAttribute('role')).toBe('toolbar');
      expect(colorGroup?.getAttribute('aria-label')).toBe('Pen color');
      expect(widthGroup?.getAttribute('role')).toBe('toolbar');
      expect(widthGroup?.getAttribute('aria-label')).toBe('Pen width');
    });

    it('supports ArrowRight, ArrowLeft, ArrowDown, ArrowUp, Home, and End navigation across color and width swatches', () => {
      const f = mount({ ActiveTool: 'pen' });
      const colors = Array.from(f.nativeElement.querySelectorAll('.pen-flyout .pen-c')) as HTMLButtonElement[];
      const widths = Array.from(f.nativeElement.querySelectorAll('.pen-flyout .pen-w button')) as HTMLButtonElement[];

      colors[0].focus();
      expect(document.activeElement).toBe(colors[0]);

      dispatchKey(f, colors[0], 'ArrowRight');
      expect(document.activeElement).toBe(colors[1]);

      dispatchKey(f, colors[1], 'ArrowDown');
      expect(document.activeElement).toBe(colors[2]);

      dispatchKey(f, colors[2], 'ArrowLeft');
      expect(document.activeElement).toBe(colors[1]);

      dispatchKey(f, colors[1], 'ArrowUp');
      expect(document.activeElement).toBe(colors[0]);

      // Wrap backwards from first -> last
      dispatchKey(f, colors[0], 'ArrowLeft');
      expect(document.activeElement).toBe(colors[colors.length - 1]);

      // Wrap forwards from last -> first
      dispatchKey(f, colors[colors.length - 1], 'ArrowRight');
      expect(document.activeElement).toBe(colors[0]);

      dispatchKey(f, colors[0], 'End');
      expect(document.activeElement).toBe(colors[colors.length - 1]);

      dispatchKey(f, colors[colors.length - 1], 'Home');
      expect(document.activeElement).toBe(colors[0]);

      // Width swatch group arrow-key navigation & wrapping
      widths[0].focus();
      dispatchKey(f, widths[0], 'ArrowRight');
      expect(document.activeElement).toBe(widths[1]);
      dispatchKey(f, widths[1], 'ArrowRight');
      expect(document.activeElement).toBe(widths[2]);
      dispatchKey(f, widths[2], 'ArrowRight');
      expect(document.activeElement).toBe(widths[0]);
    });

    it('leaves Enter and Space to native <button> activation (including held Space repeats) and selects on click', () => {
      const colorSpy = vi.fn();
      const widthSpy = vi.fn();
      const f = mount(
        { ActiveTool: 'pen' },
        (c) => {
          c.PenColorChange.subscribe(colorSpy);
          c.PenWidthChange.subscribe(widthSpy);
        },
      );
      const colors = Array.from(f.nativeElement.querySelectorAll('.pen-flyout .pen-c')) as HTMLButtonElement[];
      const widths = Array.from(f.nativeElement.querySelectorAll('.pen-flyout .pen-w button')) as HTMLButtonElement[];

      colors[2].focus();
      const colorEnter = dispatchKey(f, colors[2], 'Enter');
      expect(colorEnter.defaultPrevented).toBe(false);
      expect(colorSpy).not.toHaveBeenCalled();
      colors[2].click();
      expect(colorSpy).toHaveBeenCalledTimes(1);
      expect(colorSpy).toHaveBeenCalledWith(f.componentInstance.PenColors[2]);

      colors[3].focus();
      const colorSpace = dispatchKey(f, colors[3], ' ');
      const colorSpaceRepeat = dispatchKey(f, colors[3], ' ', { repeat: true });
      expect(colorSpace.defaultPrevented).toBe(false);
      expect(colorSpaceRepeat.defaultPrevented).toBe(false);
      expect(colorSpy).toHaveBeenCalledTimes(1);
      colors[3].click();
      expect(colorSpy).toHaveBeenCalledTimes(2);
      expect(colorSpy).toHaveBeenCalledWith(f.componentInstance.PenColors[3]);

      widths[0].focus();
      const widthEnter = dispatchKey(f, widths[0], 'Enter');
      expect(widthEnter.defaultPrevented).toBe(false);
      expect(widthSpy).not.toHaveBeenCalled();
      widths[0].click();
      expect(widthSpy).toHaveBeenCalledTimes(1);
      expect(widthSpy).toHaveBeenCalledWith(2);

      widths[2].focus();
      const widthSpace = dispatchKey(f, widths[2], ' ');
      const widthSpaceRepeat = dispatchKey(f, widths[2], ' ', { repeat: true });
      expect(widthSpace.defaultPrevented).toBe(false);
      expect(widthSpaceRepeat.defaultPrevented).toBe(false);
      expect(widthSpy).toHaveBeenCalledTimes(1);
      widths[2].click();
      expect(widthSpy).toHaveBeenCalledTimes(2);
      expect(widthSpy).toHaveBeenCalledWith(7);

      // Bold toggle in text flyout: repeated Space keydowns must not trigger a synthetic click
      // before the native button fires its single click on release.
      const boldSpy = vi.fn();
      const textFixture = mount(
        { ActiveTool: 'text', TextBold: true },
        (c) => {
          c.TextBoldChange.subscribe(boldSpy);
        },
      );
      const boldBtn = textFixture.nativeElement.querySelector('.text-flyout .txt-b') as HTMLButtonElement;
      boldBtn.focus();
      const boldSpace = dispatchKey(textFixture, boldBtn, ' ');
      const boldSpaceRepeat = dispatchKey(textFixture, boldBtn, ' ', { repeat: true });
      expect(boldSpace.defaultPrevented).toBe(false);
      expect(boldSpaceRepeat.defaultPrevented).toBe(false);
      expect(boldSpy).not.toHaveBeenCalled();
      boldBtn.click();
      expect(boldSpy).toHaveBeenCalledTimes(1);
      expect(boldSpy).toHaveBeenCalledWith(false);
    });

    it('moves focus to the new tool trigger when ActiveTool changes while focus is inside an open flyout', () => {
      const f = mount({ ActiveTool: 'pen' });
      const penSwatch = f.nativeElement.querySelector('.pen-flyout .pen-c') as HTMLButtonElement;
      penSwatch.focus();
      expect(document.activeElement).toBe(penSwatch);

      f.componentRef.setInput('ActiveTool', 'text');
      f.detectChanges();
      const textBtn = f.nativeElement.querySelector('button.tool[data-tool="text"]') as HTMLButtonElement;
      expect(document.activeElement).toBe(textBtn);

      const textSizeBtn = f.nativeElement.querySelector('.text-flyout .txt-s') as HTMLButtonElement;
      textSizeBtn.focus();
      expect(document.activeElement).toBe(textSizeBtn);

      f.componentRef.setInput('ActiveTool', 'select');
      f.detectChanges();
      const selectBtn = f.nativeElement.querySelector('button.tool[data-tool="select"]') as HTMLButtonElement;
      expect(document.activeElement).toBe(selectBtn);
    });

    it('falls back to the previous tool trigger when the new tool trigger is absent from the roster', () => {
      const f = mount({ ActiveTool: 'pen', ToolRoster: ['pen'] });
      const penBtn = f.nativeElement.querySelector('button.tool[data-tool="pen"]') as HTMLButtonElement;
      const penSwatch = f.nativeElement.querySelector('.pen-flyout .pen-c') as HTMLButtonElement;
      penSwatch.focus();
      expect(document.activeElement).toBe(penSwatch);

      f.componentRef.setInput('ActiveTool', 'select');
      f.detectChanges();
      expect(document.activeElement).toBe(penBtn);
    });

    it('does not move focus when ActiveTool changes while focus is outside the open flyout', () => {
      const f = mount({ ActiveTool: 'pen' });
      const penBtn = f.nativeElement.querySelector('button.tool[data-tool="pen"]') as HTMLButtonElement;
      penBtn.focus();
      expect(document.activeElement).toBe(penBtn);

      f.componentRef.setInput('ActiveTool', 'text');
      f.detectChanges();
      expect(document.activeElement).toBe(penBtn);

      const externalBtn = document.createElement('button');
      externalBtn.type = 'button';
      externalBtn.textContent = 'External';
      document.body.appendChild(externalBtn);
      try {
        externalBtn.focus();
        expect(document.activeElement).toBe(externalBtn);

        f.componentRef.setInput('ActiveTool', 'pen');
        f.detectChanges();
        expect(document.activeElement).toBe(externalBtn);
      } finally {
        externalBtn.remove();
      }
    });

    it('closes the pen flyout on Escape, stops propagation, restores focus to the Pen trigger button, and reopens on click or tool re-selection', () => {
      const f = mount({ ActiveTool: 'pen' });
      const penBtn = f.nativeElement.querySelector('button.tool[data-tool="pen"]') as HTMLButtonElement;
      const swatch = f.nativeElement.querySelector('.pen-flyout .pen-c') as HTMLButtonElement;

      const parentKeydownSpy = vi.fn();
      f.nativeElement.addEventListener('keydown', parentKeydownSpy);

      swatch.focus();
      expect(document.activeElement).toBe(swatch);

      dispatchKey(f, swatch, 'Escape');
      expect(parentKeydownSpy).not.toHaveBeenCalled();
      expect(f.nativeElement.querySelector('.pen-flyout')).toBeNull();
      expect(penBtn.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(penBtn);

      // Clicking the active Pen button again reopens the flyout
      penBtn.click();
      f.detectChanges();
      expect(f.nativeElement.querySelector('.pen-flyout')).not.toBeNull();
      expect(penBtn.getAttribute('aria-expanded')).toBe('true');

      // Closing via Escape again, then switching tool away and back also reopens the flyout
      const swatch2 = f.nativeElement.querySelector('.pen-flyout .pen-c') as HTMLButtonElement;
      swatch2.focus();
      dispatchKey(f, swatch2, 'Escape');
      expect(f.nativeElement.querySelector('.pen-flyout')).toBeNull();

      f.componentRef.setInput('ActiveTool', 'select');
      f.detectChanges();
      f.componentRef.setInput('ActiveTool', 'pen');
      f.detectChanges();
      expect(f.nativeElement.querySelector('.pen-flyout')).not.toBeNull();
    });

    it('renders shape and text flyout controls as accessible buttons and restores focus on Escape', () => {
      const shapeFixture = mount({ ActiveTool: 'shape', ShapeKind: 'ellipse' });
      const shapes = Array.from(shapeFixture.nativeElement.querySelectorAll('.shape-flyout .shape-c')) as HTMLButtonElement[];
      expect(shapes.length).toBe(3);
      expect(shapes.every((s) => s.tagName === 'BUTTON' && s.getAttribute('type') === 'button')).toBe(true);
      expect(shapes.map((s) => s.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
      shapes[1].focus();
      dispatchKey(shapeFixture, shapes[1], 'Escape');
      expect(shapeFixture.nativeElement.querySelector('.shape-flyout')).toBeNull();
      expect(document.activeElement).toBe(shapeFixture.nativeElement.querySelector('button.tool[data-tool="shape"]'));

      const textFixture = mount({ ActiveTool: 'text', TextSize: 18, TextFamily: 'serif', TextBold: true });
      const sizes = Array.from(textFixture.nativeElement.querySelectorAll('.text-flyout .txt-s')) as HTMLButtonElement[];
      expect(sizes.every((s) => s.tagName === 'BUTTON' && s.getAttribute('type') === 'button')).toBe(true);
      expect(sizes.find((s) => s.getAttribute('aria-pressed') === 'true')?.getAttribute('aria-label')).toBe('Font size: 18 px');
      sizes[0].focus();
      dispatchKey(textFixture, sizes[0], 'Escape');
      expect(textFixture.nativeElement.querySelector('.text-flyout')).toBeNull();
      expect(document.activeElement).toBe(textFixture.nativeElement.querySelector('button.tool[data-tool="text"]'));
    });

    it('OpenFlyout reopens a dismissed flyout only for the currently active flyout tool', () => {
      const f = mount({ ActiveTool: 'text' });
      const textBtn = f.nativeElement.querySelector('button.tool[data-tool="text"]') as HTMLButtonElement;
      const sizeBtn = f.nativeElement.querySelector('.text-flyout .txt-s') as HTMLButtonElement;

      sizeBtn.focus();
      dispatchKey(f, sizeBtn, 'Escape');
      expect(f.nativeElement.querySelector('.text-flyout')).toBeNull();
      expect(textBtn.getAttribute('aria-expanded')).toBe('false');

      // Calling OpenFlyout for a different tool or a non-flyout tool must not reopen Text's flyout.
      f.componentInstance.OpenFlyout('pen');
      f.componentInstance.OpenFlyout('select');
      f.detectChanges();
      expect(f.nativeElement.querySelector('.text-flyout')).toBeNull();
      expect(textBtn.getAttribute('aria-expanded')).toBe('false');

      // Calling OpenFlyout for the active tool reopens it.
      f.componentInstance.OpenFlyout('text');
      f.detectChanges();
      expect(f.nativeElement.querySelector('.text-flyout')).not.toBeNull();
      expect(textBtn.getAttribute('aria-expanded')).toBe('true');
    });
  });
});
