import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { MJLeftNavComponent, MJLeftNavSection } from './left-nav.component';

/**
 * DOM coverage for opt-in desktop resizing on <mj-left-nav> ([Resizable] / [(Width)] /
 * (WidthChangeEnd)). Covers handle visibility, pointer drag with min/max clamping, body
 * user-select/cursor protection, double-click reset, WAI-ARIA keyboard operation, and
 * leak-free listener teardown on ngOnDestroy.
 */

const SECTIONS: MJLeftNavSection[] = [
  {
    items: [
      { id: 'erd', icon: 'fa-solid fa-diagram-project', label: 'ERD', description: 'Entity-relationship diagram' },
      { id: 'queries', icon: 'fa-solid fa-magnifying-glass', label: 'Query Browser', description: 'Browse stored queries' },
    ],
  },
];

const render = (inputs: Record<string, unknown> = {}) =>
  renderComponentFixture(MJLeftNavComponent, {
    imports: [MJLeftNavComponent],
    inputs: { Sections: SECTIONS, ...inputs },
  });

afterEach(() => {
  vi.restoreAllMocks();
  document.body.style.userSelect = '';
  document.body.style.cursor = '';
});

describe('MJLeftNavComponent desktop resize (DOM)', () => {
  it('renders NO resize handle by default — resizing is strictly opt-in', () => {
    const f = render();
    expect(query(f, '.mj-left-nav__resize-handle')).toBeNull();
  });

  it('renders an accessible vertical separator when Resizable is true', () => {
    const f = render({ Resizable: true, Width: 240, MinWidth: 180, MaxWidth: 420 });
    const handle = query(f, '.mj-left-nav__resize-handle') as HTMLElement;
    expect(handle).not.toBeNull();
    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.getAttribute('aria-valuenow')).toBe('240');
    expect(handle.getAttribute('aria-valuemin')).toBe('180');
    expect(handle.getAttribute('aria-valuemax')).toBe('420');
    expect(handle.getAttribute('tabindex')).toBe('0');
    expect(handle.getAttribute('aria-controls')).toBe((query(f, 'aside.mj-left-nav') as HTMLElement).id);
  });

  it('hides the resize handle when collapsed and restores it when expanded', () => {
    const f = render({ Collapsible: true, Collapsed: true, Resizable: true });
    expect(query(f, '.mj-left-nav__resize-handle')).toBeNull();

    (query(f, '.mj-left-nav__collapse-toggle') as HTMLButtonElement).click();
    f.detectChanges(false);
    expect(query(f, '.mj-left-nav__resize-handle')).not.toBeNull();
  });

  it('drags to resize within [MinWidth, MaxWidth], locks body selection during drag, and emits WidthChangeEnd on mouseup', () => {
    const f = render({ Resizable: true, Width: 240, MinWidth: 180, MaxWidth: 420 });
    const comp = f.componentInstance as MJLeftNavComponent;
    const liveWidths: number[] = [];
    const endWidths: number[] = [];
    comp.WidthChange.subscribe((w: number) => liveWidths.push(w));
    comp.WidthChangeEnd.subscribe((w: number) => endWidths.push(w));

    const handle = query(f, '.mj-left-nav__resize-handle') as HTMLElement;
    handle.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 240, bubbles: true, cancelable: true }));
    f.detectChanges(false);

    expect(comp.IsResizing).toBe(true);
    expect(document.body.style.userSelect).toBe('none');
    expect(document.body.style.cursor).toBe('col-resize');

    // Drag right +80px -> 320px
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 320 }));
    f.detectChanges(false);
    expect(comp.Width).toBe(320);
    expect((query(f, 'aside.mj-left-nav') as HTMLElement).style.width).toBe('320px');

    // Drag past MaxWidth -> clamped to 420px
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 900 }));
    f.detectChanges(false);
    expect(comp.Width).toBe(420);

    // Drag below MinWidth -> clamped to 180px
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 10 }));
    f.detectChanges(false);
    expect(comp.Width).toBe(180);

    // Finish drag at 300px
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 300 }));
    window.dispatchEvent(new MouseEvent('mouseup'));
    f.detectChanges(false);

    expect(comp.IsResizing).toBe(false);
    expect(document.body.style.userSelect).toBe('');
    expect(document.body.style.cursor).toBe('');
    expect(liveWidths).toEqual([320, 420, 180, 300]);
    expect(endWidths).toEqual([300]);
  });

  it('ignores non-primary mouse buttons on the resize handle', () => {
    const f = render({ Resizable: true, Width: 240 });
    const comp = f.componentInstance as MJLeftNavComponent;
    const handle = query(f, '.mj-left-nav__resize-handle') as HTMLElement;

    handle.dispatchEvent(new MouseEvent('mousedown', { button: 2, clientX: 240, bubbles: true }));
    expect(comp.IsResizing).toBe(false);
  });

  it('resets width to DefaultWidth on double-click and emits both WidthChange and WidthChangeEnd', () => {
    const f = render({ Resizable: true, Width: 350, DefaultWidth: 240, MinWidth: 180, MaxWidth: 420 });
    const comp = f.componentInstance as MJLeftNavComponent;
    const live: number[] = [];
    const ended: number[] = [];
    comp.WidthChange.subscribe((w: number) => live.push(w));
    comp.WidthChangeEnd.subscribe((w: number) => ended.push(w));

    const handle = query(f, '.mj-left-nav__resize-handle') as HTMLElement;
    handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    f.detectChanges(false);

    expect(comp.Width).toBe(240);
    expect((query(f, 'aside.mj-left-nav') as HTMLElement).style.width).toBe('240px');
    expect(live).toEqual([240]);
    expect(ended).toEqual([240]);
  });

  it('supports keyboard resizing via ArrowLeft, ArrowRight, Shift+Arrow, Home, and End', () => {
    const f = render({ Resizable: true, Width: 240, MinWidth: 180, MaxWidth: 420 });
    const comp = f.componentInstance as MJLeftNavComponent;
    const ended: number[] = [];
    comp.WidthChangeEnd.subscribe((w: number) => ended.push(w));
    const handle = query(f, '.mj-left-nav__resize-handle') as HTMLElement;

    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    expect(comp.Width).toBe(248);

    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true, cancelable: true }));
    expect(comp.Width).toBe(208);

    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    expect(comp.Width).toBe(180);

    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    expect(comp.Width).toBe(420);

    // Unrelated key does not emit or mutate
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(comp.Width).toBe(420);
    expect(ended).toEqual([248, 208, 180, 420]);
  });

  it('cleans up window drag listeners and restores body styles when destroyed mid-drag', () => {
    const f = render({ Resizable: true, Width: 240, MinWidth: 180, MaxWidth: 420 });
    const comp = f.componentInstance as MJLeftNavComponent;
    const live: number[] = [];
    comp.WidthChange.subscribe((w: number) => live.push(w));

    const handle = query(f, '.mj-left-nav__resize-handle') as HTMLElement;
    handle.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 240, bubbles: true }));
    expect(comp.IsResizing).toBe(true);
    expect(document.body.style.userSelect).toBe('none');

    // Destroy mid-drag
    f.destroy();

    expect(comp.IsResizing).toBe(false);
    expect(document.body.style.userSelect).toBe('');
    expect(document.body.style.cursor).toBe('');

    // Further window mousemove events must not mutate or emit
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 360 }));
    expect(comp.Width).toBe(240);
    expect(live).toEqual([]);
  });
});
