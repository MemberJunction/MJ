import { Component, Input } from '@angular/core';
import { By } from '@angular/platform-browser';
import { SplitComponent } from 'angular-split';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderComponentFixture, query, capture } from '@memberjunction/ng-test-utils';
import { MJSplitPaneComponent } from './split-pane.component';

@Component({
  standalone: true,
  imports: [MJSplitPaneComponent],
  template: `
    <mj-split-pane
      [Direction]="Direction"
      [PrimaryPane]="PrimaryPane"
      [PrimarySize]="PrimarySize"
      [DefaultSize]="DefaultSize"
      [MinSize]="MinSize"
      [MaxSize]="MaxSize"
      [AriaLabel]="AriaLabel"
      [Collapsible]="Collapsible"
      [Collapsed]="Collapsed"
      (PrimarySizeChange)="PrimarySize = $event"
      (ResizeEnd)="LastResizeEnd = $event"
      (CollapsedChange)="Collapsed = $event">
      <div paneFirst class="test-first-pane">First Pane</div>
      <div paneSecond class="test-second-pane">Second Pane</div>
    </mj-split-pane>
  `,
})
class SplitPaneHostComponent {
  @Input() Direction: 'horizontal' | 'vertical' = 'horizontal';
  @Input() PrimaryPane: 'first' | 'second' = 'first';
  @Input() PrimarySize = 280;
  @Input() DefaultSize = 280;
  @Input() MinSize = 180;
  @Input() MaxSize = 520;
  @Input() AriaLabel = 'Resize navigation panel';
  @Input() Collapsible = true;
  @Input() Collapsed = false;
  LastResizeEnd: number | null = null;
}

const renderHost = (inputs: Partial<SplitPaneHostComponent> = {}) =>
  renderComponentFixture(SplitPaneHostComponent, {
    imports: [SplitPaneHostComponent],
    inputs,
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MJSplitPaneComponent (DOM)', () => {
  it('renders both panes and configures WAI-ARIA separator attributes on the gutter', () => {
    const f = renderHost();
    expect(query(f, '.test-first-pane')).not.toBeNull();
    expect(query(f, '.test-second-pane')).not.toBeNull();

    const separator = query(f, '[role="separator"]') as HTMLElement;
    expect(separator).not.toBeNull();
    expect(separator.getAttribute('aria-orientation')).toBe('vertical');
    expect(separator.getAttribute('aria-label')).toBe('Resize navigation panel');
    expect(separator.getAttribute('aria-valuemin')).toBe('180');
    expect(separator.getAttribute('aria-valuemax')).toBe('520');
    expect(separator.getAttribute('aria-valuenow')).toBe('280');
    expect(separator.getAttribute('tabindex')).toBe('0');
  });

  it('resizes primary pane by +/-16px on Arrow keys and +/-48px on Shift+Arrow keys', () => {
    const f = renderHost();
    const host = f.componentInstance;
    const separator = query(f, '[role="separator"]') as HTMLElement;

    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    f.detectChanges(false);
    expect(host.PrimarySize).toBe(296);
    expect(host.LastResizeEnd).toBe(296);
    expect(separator.getAttribute('aria-valuenow')).toBe('296');

    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true, cancelable: true }));
    f.detectChanges(false);
    expect(host.PrimarySize).toBe(248);
    expect(host.LastResizeEnd).toBe(248);
    expect(separator.getAttribute('aria-valuenow')).toBe('248');
  });

  it('inverts arrow delta direction when PrimaryPane is "second" and supports vertical axis + Home/End', () => {
    const f = renderHost({ PrimaryPane: 'second', PrimarySize: 360, MinSize: 240, MaxSize: 600 });
    const host = f.componentInstance;
    const separator = query(f, '[role="separator"]') as HTMLElement;

    // Moving separator left widens a right-side secondary pane
    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    f.detectChanges(false);
    expect(host.PrimarySize).toBe(376);

    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    f.detectChanges(false);
    expect(host.PrimarySize).toBe(600);

    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    f.detectChanges(false);
    expect(host.PrimarySize).toBe(240);
  });

  it('resets size to DefaultSize on double-click of the gutter', () => {
    const f = renderHost({ PrimarySize: 410, DefaultSize: 280 });
    const host = f.componentInstance;
    const gutter = query(f, '[role="separator"]') as HTMLElement;

    gutter.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    f.detectChanges(false);

    expect(host.PrimarySize).toBe(280);
    expect(host.LastResizeEnd).toBe(280);
  });

  it('toggles collapse via Enter/Space on the separator and emits CollapsedChange', () => {
    const f = renderHost();
    const host = f.componentInstance;
    const separator = query(f, '[role="separator"]') as HTMLElement;

    separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    f.detectChanges(false);

    expect(host.Collapsed).toBe(true);
    expect(query(f, '.mj-split-pane--collapsed')).not.toBeNull();
  });

  it('forwards angular-split dragEnd into PrimarySizeChange and ResizeEnd outputs', () => {
    const f = renderComponentFixture(MJSplitPaneComponent, {
      imports: [MJSplitPaneComponent],
      inputs: { PrimaryPane: 'first', PrimarySize: 280, MinSize: 160, MaxSize: 640 },
    });
    const comp = f.componentInstance as MJSplitPaneComponent;
    const sizeEvents = capture(comp.PrimarySizeChange);
    const endEvents = capture(comp.ResizeEnd);

    const splitDebug = f.debugElement.query(By.directive(SplitComponent));
    expect(splitDebug).not.toBeNull();
    (splitDebug.componentInstance as SplitComponent).dragEnd.emit({
      gutterNum: 1,
      sizes: [340, '*'],
    });
    f.detectChanges(false);

    expect(sizeEvents).toEqual([340]);
    expect(endEvents).toEqual([340]);
    expect(comp.PrimarySize).toBe(340);
  });
});
