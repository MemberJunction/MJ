import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ClearOverlayContainers } from '@memberjunction/ng-test-utils';
import { OverlayRef } from '@angular/cdk/overlay';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJLayerKind } from './layer-events';
import { MJLayerCloseDirective, MJLayerComponent, MJLayerTitleDirective } from './layer.component';
import { MJLayerService } from './layer.service';

/**
 * Layers that depend on one another or on the page around them: a layer anchored inside another
 * layer or inside an inline modal, a layer declared inside another layer's content, and an opener
 * that is gone by the time the layer closes.
 */
@Component({
  standalone: true,
  imports: [MJLayerComponent, MJLayerTitleDirective, MJLayerCloseDirective],
  template: `
    <button type="button" id="trigger">Open</button>
    <button type="button" id="opener" [disabled]="OpenerDisabled()">Row action</button>
    @if (ShowTemp()) {
      <button type="button" id="temp">Temporary</button>
    }
    <div [style.display]="HideWrapped() ? 'none' : null"><button type="button" id="wrapped">Wrapped</button></div>
    @if (ShowInlineModal()) {
      <div role="dialog" aria-modal="true" aria-label="Inline modal">
        <button type="button" id="modal-first">First</button>
        <button type="button" id="modal-anchor">More</button>
      </div>
    }
    <button type="button" id="page-behind">Behind</button>

    <mj-layer [Open]="InModalOpen()" Kind="popover" Anchor="#modal-anchor" Label="In modal">
      <button type="button" id="in-modal-only">Only</button>
    </mj-layer>

    <mj-layer
      [Open]="AOpen()"
      [Kind]="AKind()"
      Anchor="#trigger"
      Label="A"
      (AfterClose)="Events.push('A:' + $event.Reason)"
    >
      <button type="button" id="a-btn">In A</button>
      <input id="a-input" aria-label="Field" />
    </mj-layer>

    <mj-layer [Open]="BOpen()" Kind="popover" Anchor="#a-btn" Label="B" (AfterClose)="Events.push('B:' + $event.Reason)">
      <button type="button" id="b-btn">In B</button>
    </mj-layer>

    <button type="button" id="menu-trigger">Actions</button>
    <mj-layer [Open]="ConfirmOpen()" Kind="dialog" Label="Confirm">
      <button type="button" id="confirm-ok">OK</button>
    </mj-layer>
    <mj-layer [Open]="MenuOpen()" Kind="menu" Anchor="#menu-trigger" Label="Actions">
      <button type="button" role="menuitem" id="menu-delete" (click)="ConfirmOpen.set(true); MenuOpen.set(false)">
        Delete
      </button>
    </mj-layer>

    <button type="button" id="bound-trigger" [attr.aria-expanded]="BoundOpen()" (click)="BoundOpen.set(!BoundOpen())">
      Filters
    </button>
    <mj-layer [Open]="BoundOpen()" Kind="popover" Anchor="#bound-trigger" Label="Filters" (AfterClose)="BoundOpen.set(false)">
      <button type="button">Apply</button>
    </mj-layer>

    <mj-layer [Open]="OuterOpen()" Kind="dialog" Anchor="#trigger">
      <p id="outer-body">Outer body</p>
      <mj-layer [Open]="false" Kind="dialog">
        <h2 mjLayerTitle>Inner title</h2>
        <button type="button" mjLayerClose>Inner close</button>
      </mj-layer>
    </mj-layer>
  `,
})
class NestingHostComponent {
  public readonly OpenerDisabled = signal(false);
  public readonly ShowTemp = signal(true);
  public readonly HideWrapped = signal(false);
  public readonly ShowInlineModal = signal(false);
  public readonly InModalOpen = signal(false);
  public readonly AOpen = signal(false);
  public readonly AKind = signal<MJLayerKind>('dialog');
  public readonly BOpen = signal(false);
  public readonly OuterOpen = signal(false);
  public readonly BoundOpen = signal(false);
  public readonly MenuOpen = signal(false);
  public readonly ConfirmOpen = signal(false);
  public readonly Events: string[] = [];
}

type HostFixture = ComponentFixture<NestingHostComponent>;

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

describe('MJLayerComponent with other layers and a changing page', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(window, 'matchMedia');
    document.documentElement.classList.remove('cdk-global-scrollblock');
    ClearOverlayContainers();
  });

  function create(): HostFixture {
    const fixture = TestBed.createComponent(NestingHostComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    return fixture;
  }

  async function openA(fixture: HostFixture, from: string, kind: MJLayerKind = 'dialog'): Promise<void> {
    byId(from).focus();
    fixture.componentInstance.AKind.set(kind);
    fixture.componentInstance.AOpen.set(true);
    await settle(fixture);
  }

  async function closeA(fixture: HostFixture): Promise<void> {
    fixture.componentInstance.AOpen.set(false);
    await settle(fixture);
  }

  describe('Tab out of a popover anchored inside an inline modal', () => {
    it('stays inside the modal, wrapping to its first control, not the page behind', async () => {
      const fixture = create();
      fixture.componentInstance.ShowInlineModal.set(true);
      await settle(fixture);
      byId('modal-anchor').focus();
      fixture.componentInstance.InModalOpen.set(true);
      await settle(fixture);

      const guards = document.querySelectorAll<HTMLElement>('.mj-layer-focus-guard');
      guards[guards.length - 1].focus();
      await settle(fixture);

      expect(document.activeElement).toBe(byId('modal-first'));
    });
  });

  describe('focus return when the opener cannot take focus back', () => {
    it('goes to the anchor when the opener was removed', async () => {
      const fixture = create();
      await openA(fixture, 'temp');
      fixture.componentInstance.ShowTemp.set(false);
      await settle(fixture);
      byId('a-btn').focus();

      await closeA(fixture);

      expect(document.activeElement).toBe(byId('trigger'));
    });

    it('goes to the anchor when the opener was disabled', async () => {
      const fixture = create();
      await openA(fixture, 'opener');
      fixture.componentInstance.OpenerDisabled.set(true);
      await settle(fixture);

      await closeA(fixture);

      expect(document.activeElement).toBe(byId('trigger'));
    });

    it('goes to the anchor when the opener was hidden', async () => {
      const fixture = create();
      await openA(fixture, 'wrapped');
      fixture.componentInstance.HideWrapped.set(true);
      await settle(fixture);

      await closeA(fixture);

      expect(document.activeElement).toBe(byId('trigger'));
    });
  });

  describe('a dialog opened from a menu item', () => {
    it('returns focus to the menu trigger, since the menu item is gone by the time it closes', async () => {
      const fixture = create();
      byId('menu-trigger').focus();
      fixture.componentInstance.MenuOpen.set(true);
      await settle(fixture);
      byId('menu-delete').focus();
      byId('menu-delete').click();
      await settle(fixture);
      expect(byId('confirm-ok').closest('.cdk-overlay-pane')).not.toBeNull();

      fixture.componentInstance.ConfirmOpen.set(false);
      await settle(fixture);

      expect(document.activeElement).toBe(byId('menu-trigger'));
    });
  });

  describe('a layer anchored inside another layer', () => {
    it('closes with the layer that holds its anchor, and focus returns to the page', async () => {
      const fixture = create();
      const service = TestBed.inject(MJLayerService);
      await openA(fixture, 'trigger');
      byId('a-btn').focus();
      fixture.componentInstance.BOpen.set(true);
      await settle(fixture);

      await closeA(fixture);

      expect(service.ActiveCount).toBe(0);
      expect(fixture.componentInstance.Events).toEqual(['B:programmatic', 'A:programmatic']);
      expect(byId('a-btn').getAttribute('aria-expanded')).not.toBe('true');
      expect(document.activeElement).toBe(byId('trigger'));
    });
  });

  describe('navigation while a popover is open inside a layer', () => {
    it('closes both when CDK disposes the outer layer first', async () => {
      const fixture = create();
      const service = TestBed.inject(MJLayerService);
      const open = vi.spyOn(service, 'Open');
      await openA(fixture, 'trigger');
      byId('a-btn').focus();
      fixture.componentInstance.BOpen.set(true);
      await settle(fixture);

      (open.mock.results[0].value as OverlayRef).dispose();
      await settle(fixture);

      expect(service.ActiveCount).toBe(0);
      expect(service.HasOpenModal).toBe(false);
      expect(fixture.componentInstance.Events).toEqual(['B:programmatic', 'A:programmatic']);
    });
  });

  describe('a closed layer declared inside another layer', () => {
    it('does not lend its title to the outer layer', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const fixture = create();
      fixture.componentInstance.OuterOpen.set(true);
      await settle(fixture);
      await fixture.whenStable();

      const panel = byId('outer-body').closest<HTMLElement>('.mj-layer-panel');

      expect(panel?.getAttribute('aria-labelledby')).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('no accessible name'), panel);
    });

    it('does not stop the outer phone sheet from generating its own Close', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      mockPhoneViewport();
      const fixture = create();
      fixture.componentInstance.OuterOpen.set(true);
      await settle(fixture);

      const panel = byId('outer-body').closest<HTMLElement>('.mj-layer-panel');

      expect(panel?.querySelector(':scope > .mj-layer-sheet-close')).not.toBeNull();
    });
  });

  describe('Kind', () => {
    it('reads a miscased kind as the kind it names', async () => {
      const fixture = create();
      await openA(fixture, 'trigger', 'Menu' as MJLayerKind);

      const panel = byId('a-btn').closest<HTMLElement>('.mj-layer-panel');

      expect(panel?.getAttribute('role')).toBe('menu');
      expect(panel?.getAttribute('aria-modal')).toBeNull();
    });
  });

  describe('Escape while an input method is composing', () => {
    it('leaves the layer open, since Escape there cancels the composition', async () => {
      const fixture = create();
      await openA(fixture, 'trigger');

      byId('a-input').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true })
      );
      await settle(fixture);

      expect(fixture.componentInstance.Events).toEqual([]);
    });
  });

  describe('anchor ARIA state', () => {
    it('puts the anchor back as it was once the layer closes', async () => {
      const fixture = create();
      const trigger = byId('trigger');
      trigger.setAttribute('aria-controls', 'consumer-region');
      await openA(fixture, 'trigger', 'popover');
      expect(trigger.getAttribute('aria-expanded')).toBe('true');

      await closeA(fixture);

      expect(trigger.hasAttribute('aria-expanded')).toBe(false);
      expect(trigger.getAttribute('aria-controls')).toBe('consumer-region');
    });

    it('leaves an anchor that binds its own aria-expanded as the binding set it', async () => {
      const fixture = create();
      const trigger = byId('bound-trigger');

      trigger.click();
      await settle(fixture);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      trigger.click();
      await settle(fixture);

      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });

    it('keeps aria-expanded="false" on an anchor that declared it', async () => {
      const fixture = create();
      const trigger = byId('trigger');
      trigger.setAttribute('aria-expanded', 'false');
      await openA(fixture, 'trigger', 'popover');

      await closeA(fixture);

      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });
  });
});
