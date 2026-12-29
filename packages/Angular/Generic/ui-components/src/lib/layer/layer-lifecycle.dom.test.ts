import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { DomPortal } from '@angular/cdk/portal';
import { ClearOverlayContainers } from '@memberjunction/ng-test-utils';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJLayerComponent } from './layer.component';
import { CanTakeFocus } from './layer-focus';
import { MJLayerService } from './layer.service';
import { MJPhonePresentation } from './phone-presentation';

@Component({
  standalone: true,
  imports: [MJLayerComponent],
  template: `
    <button type="button" id="trigger">Open</button>
    <span id="hint-anchor">Info</span>

    <mj-layer
      [Open]="AOpen()"
      [Kind]="AKind()"
      [Anchor]="AAnchor()"
      [Label]="ALabel()"
      [Closeable]="ACloseable()"
      [PhonePresentation]="APhone()"
      (AfterOpen)="OnAfterOpen()"
      (BeforeClose)="Events.push('before')"
      (AfterClose)="Events.push('after:' + $event.Reason)"
    >
      <button type="button" role="menuitem" id="a-first">One</button>
      <button type="button" role="menuitem" id="a-hidden" hidden>Hidden</button>
      <button type="button" role="menuitem" id="a-disabled" disabled>Disabled</button>
      <button type="button" role="menuitem" id="a-last">Two</button>
      <input id="a-field" aria-label="Field" />
    </mj-layer>

    <mj-layer [Open]="BOpen()" [Kind]="BKind()" Label="B" (AfterClose)="BOpen.set(false)">
      <button type="button" id="b-first">B</button>
    </mj-layer>
  `,
})
class LifecycleHostComponent {
  public readonly AOpen = signal(false);
  public readonly AKind = signal('dialog');
  public readonly AAnchor = signal<string | null>('#trigger');
  public readonly ALabel = signal('Layer A');
  public readonly ACloseable = signal(true);
  public readonly APhone = signal<MJPhonePresentation | undefined>(undefined);
  public readonly BOpen = signal(false);
  public readonly BKind = signal('dialog');
  public readonly Events: string[] = [];
  public FocusFieldAfterOpen = false;

  public OnAfterOpen(): void {
    if (this.FocusFieldAfterOpen) {
      document.getElementById('a-field')?.focus();
    }
  }
}

type HostFixture = ComponentFixture<LifecycleHostComponent>;

const byId = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`#${id} is not in the document`);
  }
  return el;
};

async function settle(fixture: HostFixture): Promise<void> {
  fixture.detectChanges();
  await Promise.resolve();
  await Promise.resolve();
  fixture.detectChanges();
}

function pressKey(key: string, target: EventTarget = document.activeElement ?? document.body): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

function mockPhoneViewport(): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => {
      const list = new EventTarget() as MediaQueryList;
      Object.defineProperties(list, { matches: { value: query.includes('max-width: 768px') }, media: { value: query } });
      return list;
    },
  });
}

describe('MJLayerComponent lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(window, 'matchMedia');
    Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
    Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
    document.documentElement.classList.remove('cdk-global-scrollblock');
    ClearOverlayContainers();
  });

  function create(): HostFixture {
    const fixture = TestBed.createComponent(LifecycleHostComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    return fixture;
  }

  async function openA(fixture: HostFixture, kind = 'dialog'): Promise<void> {
    fixture.componentInstance.AKind.set(kind);
    fixture.componentInstance.AOpen.set(true);
    await settle(fixture);
  }

  describe('when CDK disposes the overlay on navigation', () => {
    async function openThenDispose(): Promise<{ fixture: HostFixture; service: MJLayerService }> {
      const fixture = create();
      const service = TestBed.inject(MJLayerService);
      const open = vi.spyOn(service, 'Open');
      await openA(fixture);
      (open.mock.results[0].value as OverlayRef).dispose();
      return { fixture, service };
    }

    it('takes the layer off the stack and releases the scroll lock', async () => {
      const { service } = await openThenDispose();
      expect(service.ActiveCount).toBe(0);
      expect(service.HasOpenModal).toBe(false);
      expect(document.querySelectorAll('.mj-layer-focus-guard')).toHaveLength(0);
      // The anchor is put back as it was before the layer opened: it declared no aria-expanded.
      expect(byId('trigger').hasAttribute('aria-expanded')).toBe(false);
    });

    it('tells the component, which emits AfterClose once', async () => {
      const { fixture } = await openThenDispose();
      expect(fixture.componentInstance.Events).toEqual(['after:programmatic']);
    });

    it('lets the next layer open', async () => {
      const { fixture, service } = await openThenDispose();
      fixture.componentInstance.BOpen.set(true);
      await settle(fixture);
      expect(service.ActiveCount).toBe(1);
    });
  });

  describe('BringToFront', () => {
    it('re-shows a top-layer overlay, since z-index cannot reorder the top layer, and keeps focus', async () => {
      const shown: HTMLElement[] = [];
      HTMLElement.prototype.showPopover = function (this: HTMLElement): void {
        shown.push(this);
      };
      HTMLElement.prototype.hidePopover = vi.fn();
      const fixture = create();
      const service = TestBed.inject(MJLayerService);
      await openA(fixture, 'popover');
      fixture.componentInstance.BKind.set('popover');
      fixture.componentInstance.BOpen.set(true);
      await settle(fixture);
      const hostOfA = byId('a-first').closest<HTMLElement>('.cdk-overlay-popover');
      byId('a-last').focus();
      shown.length = 0;

      service.BringToFront(service.ActiveIds[0]);

      expect(shown).toEqual([hostOfA]);
      expect(document.activeElement).toBe(byId('a-last'));
    });

    it('lets the open animation play again the next time the layer opens', async () => {
      HTMLElement.prototype.showPopover = vi.fn();
      HTMLElement.prototype.hidePopover = vi.fn();
      const fixture = create();
      const service = TestBed.inject(MJLayerService);
      await openA(fixture, 'popover');
      fixture.componentInstance.BKind.set('popover');
      fixture.componentInstance.BOpen.set(true);
      await settle(fixture);
      const panel = byId('a-first').closest<HTMLElement>('.mj-layer-panel');
      service.BringToFront(service.ActiveIds[0]);
      expect(panel?.style.animation).toBe('none');

      fixture.componentInstance.AOpen.set(false);
      await settle(fixture);

      expect(panel?.style.animation).toBe('');
    });

    it('keeps arrow keys working in a menu brought to the front', async () => {
      const fixture = create();
      const service = TestBed.inject(MJLayerService);
      await openA(fixture, 'menu');
      fixture.componentInstance.BKind.set('popover');
      fixture.componentInstance.BOpen.set(true);
      await settle(fixture);
      service.BringToFront(service.ActiveIds[0]);
      byId('a-first').focus();

      pressKey('ArrowDown');

      expect(document.activeElement).toBe(byId('a-last'));
    });
  });

  describe('menus', () => {
    it('moves arrow keys past hidden and disabled items', async () => {
      const fixture = create();
      await openA(fixture, 'menu');
      expect(document.activeElement).toBe(byId('a-first'));

      pressKey('ArrowDown');
      expect(document.activeElement).toBe(byId('a-last'));
      pressKey('ArrowDown');
      expect(document.activeElement).toBe(byId('a-first'));
    });

    it('keeps the generated Close of a phone menu sheet in the Tab order', async () => {
      mockPhoneViewport();
      const fixture = create();
      await openA(fixture, 'menu');
      const close = document.querySelector<HTMLElement>('.cdk-overlay-pane .mj-layer-sheet-close');
      expect(close).not.toBeNull();
      expect(close?.tabIndex).toBe(0);
    });

    it('leaves Tab to the focus trap in a menu opened as a phone sheet', async () => {
      mockPhoneViewport();
      const fixture = create();
      await openA(fixture, 'menu');
      const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });

      byId('a-first').dispatchEvent(event);
      await settle(fixture);

      expect(event.defaultPrevented).toBe(false);
      expect(fixture.componentInstance.Events).toEqual([]);
    });
  });

  describe('names and anchors', () => {
    it('does not put aria-expanded or aria-controls on the anchor of a layer that is not a disclosure', async () => {
      const fixture = create();
      fixture.componentInstance.AAnchor.set('#hint-anchor');
      await openA(fixture, 'tooltip');
      expect(byId('hint-anchor').hasAttribute('aria-expanded')).toBe(false);
      expect(byId('hint-anchor').hasAttribute('aria-controls')).toBe(false);

      fixture.componentInstance.AOpen.set(false);
      await settle(fixture);
      expect(byId('hint-anchor').hasAttribute('aria-expanded')).toBe(false);
    });

    it('warns in dev mode when a menu opens with no accessible name', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const fixture = create();
      fixture.componentInstance.ALabel.set('');
      fixture.componentInstance.AAnchor.set(null);
      await openA(fixture, 'menu');
      await fixture.whenStable();
      expect(warn.mock.calls.some(([message]) => String(message).includes('[mj-layer]'))).toBe(true);
    });

    it('does not warn when the layer has a Label', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const fixture = create();
      await openA(fixture, 'menu');
      await fixture.whenStable();
      expect(warn).not.toHaveBeenCalled();
    });

    it('opens unanchored when Anchor is not a valid selector', async () => {
      const fixture = create();
      fixture.componentInstance.AAnchor.set('#123');
      await openA(fixture, 'popover');
      expect(TestBed.inject(MJLayerService).ActiveCount).toBe(1);
    });
  });

  describe('while open', () => {
    it('follows Closeable when it changes, so a save in progress can block Escape', async () => {
      const fixture = create();
      await openA(fixture);
      fixture.componentInstance.ACloseable.set(false);
      await settle(fixture);

      pressKey('Escape', document.body);
      expect(fixture.componentInstance.Events).toEqual([]);

      fixture.componentInstance.ACloseable.set(true);
      await settle(fixture);
      pressKey('Escape', document.body);
      expect(fixture.componentInstance.Events).toEqual(['before', 'after:escape']);
    });

    it('leaves focus where an AfterOpen handler put it', async () => {
      const fixture = create();
      fixture.componentInstance.FocusFieldAfterOpen = true;
      await openA(fixture);
      expect(document.activeElement).toBe(byId('a-field'));
    });

    it('stays open when the click lands in an overlay opened from inside it, such as a dropdown list', async () => {
      const fixture = create();
      await openA(fixture, 'popover');
      const option = document.createElement('button');
      document.body.appendChild(option);
      const list = TestBed.inject(Overlay).create();
      list.attach(new DomPortal(option));

      option.click();
      expect(fixture.componentInstance.Events).toEqual([]);

      document.body.click();
      expect(fixture.componentInstance.Events).toEqual(['before', 'after:backdrop']);
      list.dispose();
    });

    it('moves a lost Tab into the top modal, not one underneath it', async () => {
      const fixture = create();
      await openA(fixture);
      fixture.componentInstance.BOpen.set(true);
      await settle(fixture);
      byId('a-first').focus();

      pressKey('Tab');

      expect(document.activeElement).toBe(byId('b-first'));
    });
  });

  it('ignores RequestClose on a layer that is not open', () => {
    const fixture = create();
    const layer = fixture.debugElement.query(By.directive(MJLayerComponent)).componentInstance as MJLayerComponent;
    layer.RequestClose();
    expect(fixture.componentInstance.Events).toEqual([]);
  });
});

describe('CanTakeFocus', () => {
  afterEach(() => document.body.replaceChildren());

  function mount(html: string, id: string): HTMLElement {
    document.body.innerHTML = html;
    return document.getElementById(id) as HTMLElement;
  }

  it('rules out a control inside a closed details, but not its summary', () => {
    const inside = mount('<details><summary id="s">More</summary><button id="b">Inside</button></details>', 'b');
    expect(CanTakeFocus(inside)).toBe(false);
    expect(CanTakeFocus(document.getElementById('s') as HTMLElement)).toBe(true);
  });

  it('allows a control inside an open details', () => {
    expect(CanTakeFocus(mount('<details open><summary>More</summary><button id="b">Inside</button></details>', 'b'))).toBe(true);
  });

  it('rules out visibility: collapse', () => {
    expect(CanTakeFocus(mount('<button id="b" style="visibility: collapse">X</button>', 'b'))).toBe(false);
  });
});

describe('mj-layer stylesheet', () => {
  const css = readFileSync(join(__dirname, 'layer.component.css'), 'utf8');

  function declared(selector: string, property: string): string | null {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const block = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
    const decl = block && new RegExp(`(?:^|[\\s;])${property}\\s*:\\s*([^;]+);`).exec(block[1]);
    return decl ? decl[1].replace(/\s+/g, ' ').trim() : null;
  }

  it('lets Size set the width of every kind: kinds only supply the default', () => {
    expect(declared('.mj-layer-panel.mj-layer-kind-sheet', 'width')).toBeNull();
    expect(declared('.mj-layer-panel.mj-layer-kind-sheet', '--_mj-layer-kind-max-width')).toBe('420px');
    expect(declared('.mj-layer-panel.mj-layer-size-lg', '--_mj-layer-size-max-width')).toBe('720px');
    expect(declared('.mj-layer-panel', 'width')).toContain(
      'var(--_mj-layer-size-max-width, var(--_mj-layer-kind-max-width, 480px))'
    );
  });

  it('sizes popovers and menus to their content, up to the maximum', () => {
    const selector = '.mj-layer-panel.mj-layer-kind-popover,\n.mj-layer-panel.mj-layer-kind-menu';
    expect(declared(selector, 'width')).toBe('max-content');
    expect(declared(selector, 'max-width')).toContain('92vw');
  });

  it('gives a side sheet opened as a phone bottom sheet the bottom-sheet shape', () => {
    const selector = '.cdk-overlay-pane.mj-layer-pane-phone-sheet > .mj-layer-panel.mj-layer-kind-sheet';
    expect(declared(selector, 'height')).toBe('auto');
    expect(declared(selector, 'border-width')).toBe('var(--_mj-layer-border-width) var(--_mj-layer-border-width) 0');
    expect(declared(selector, 'animation')).toContain('mj-layer-sheet-in-bottom');
  });

  it('sizes side sheets to the visible viewport', () => {
    expect(css).toMatch(/\.mj-layer-panel\.mj-layer-kind-sheet \{[^}]*height: 100vh;\s*height: 100dvh;/);
  });

  it('does not restyle the CDK overlay container shared by every other overlay', () => {
    expect(css).not.toContain('.cdk-overlay-container');
  });
});
