import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ClearOverlayContainers } from '@memberjunction/ng-test-utils';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MJDialogComponent } from '../dialog/dialog.component';
import { PHONE_VIEWPORT_QUERY } from '../viewport/phone-viewport';
import { MJLayerComponent } from './layer.component';
import { MJ_PHONE_VIEWPORT_QUERY } from './phone-presentation';

/**
 * Keyboard and focus contract for `<mj-layer>`. jsdom does not move focus on a Tab keydown, so a Tab
 * past either end is simulated by what the browser does next: focusing the guard that sits there.
 */
@Component({
  standalone: true,
  imports: [MJLayerComponent, MJDialogComponent],
  template: `
    <button type="button" id="trigger">Open</button>
    <input id="page-field" aria-label="Page field" />

    <mj-layer
      [Open]="Kind() !== null"
      [Kind]="Kind() ?? 'dialog'"
      [Anchor]="'#trigger'"
      [Closeable]="Closeable()"
      Label="Layer"
      (AfterClose)="AfterCloseReasons.push($event.Reason)"
    >
      @switch (Content()) {
        @case ('stops') {
          <div inert><button type="button" id="inert-first">Inert</button></div>
          <button type="button" id="hidden-first" hidden>Hidden</button>
          <button type="button" id="first">First</button>
          <button type="button" id="middle">Middle</button>
          <button type="button" id="last">Last</button>
          <div inert><button type="button" id="inert-last">Inert</button></div>
        }
        @case ('text') {
          <p>Nothing to focus here.</p>
        }
        @case ('marked-hidden') {
          <button type="button" id="marked-hidden" data-autofocus hidden>Hidden</button>
          <button type="button" id="visible">Visible</button>
        }
        @case ('menu') {
          <button type="button" role="menuitem" id="disabled-item" aria-disabled="true">Off</button>
          <div role="menuitemcheckbox" tabindex="-1" id="checkbox-item" aria-checked="false">Wrap</div>
        }
        @case ('radios') {
          <button type="button" id="before-radios">Before</button>
          <input type="radio" name="size" id="radio-checked" aria-label="S" checked />
          <input type="radio" name="size" id="radio-unchecked" aria-label="M" />
        }
        @case ('close') {
          <button type="button" id="own-close" mjLayerClose>Done</button>
        }
      }
    </mj-layer>

    <mj-layer
      [Open]="NestedKind() !== null"
      [Kind]="NestedKind() ?? 'popover'"
      [Anchor]="NestedAnchor()"
      Label="Nested"
      (AfterClose)="NestedKind.set(null)"
    >
      <button type="button" id="nested-stop">Nested</button>
    </mj-layer>

    <!-- A closed modal layer keeps aria-modal on its staged panel; it must not count as an open one. -->
    <mj-layer [Open]="false" Kind="dialog" Label="Never opened"><button type="button">Staged</button></mj-layer>

    <mj-dialog [Visible]="DialogVisible()" Title="Confirm">
      <button type="button" id="in-dialog">OK</button>
    </mj-dialog>
  `,
})
class FocusHostComponent {
  public readonly Kind = signal<string | null>(null);
  public readonly Content = signal<'stops' | 'text' | 'marked-hidden' | 'menu' | 'radios' | 'close'>('stops');
  public readonly Closeable = signal(true);
  public readonly NestedKind = signal<string | null>(null);
  public readonly NestedAnchor = signal<string | null>('#middle');
  public readonly DialogVisible = signal(false);
  public readonly AfterCloseReasons: string[] = [];
}

type HostFixture = ComponentFixture<FocusHostComponent>;

const byId = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`#${id} is not in the document`);
  }
  return el;
};
const guards = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('.mj-layer-focus-guard'));

/** Where the browser lands on a Tab past the last control of the layer holding `el`. */
const guardAfter = (el: HTMLElement): HTMLElement => {
  const next = el.closest('.cdk-overlay-pane')?.nextElementSibling;
  if (!(next instanceof HTMLElement)) {
    throw new Error('nothing focusable follows this layer: Tab would leave it for the page');
  }
  return next;
};

/** Where the browser lands on a Shift+Tab past the first control of the layer holding `el`. */
const guardBefore = (el: HTMLElement): HTMLElement => {
  const previous = el.closest('.cdk-overlay-pane')?.previousElementSibling;
  if (!(previous instanceof HTMLElement)) {
    throw new Error('nothing focusable precedes this layer: Shift+Tab would leave it for the page');
  }
  return previous;
};

async function settle(fixture: HostFixture): Promise<void> {
  fixture.detectChanges();
  await Promise.resolve();
  await Promise.resolve();
}

async function setKind(fixture: HostFixture, kind: string | null): Promise<void> {
  fixture.componentInstance.Kind.set(kind);
  await settle(fixture);
}

function pressTab(shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
}

function blurToBody(): void {
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
}

describe('MJLayerComponent focus', () => {
  afterEach(() => {
    document.documentElement.classList.remove('cdk-global-scrollblock');
    ClearOverlayContainers();
  });

  function create(content: 'stops' | 'text' | 'marked-hidden' | 'menu' | 'radios' | 'close' = 'stops'): HostFixture {
    const fixture = TestBed.createComponent(FocusHostComponent);
    fixture.componentInstance.Content.set(content);
    fixture.detectChanges();
    return fixture;
  }

  describe('trap', () => {
    it.each(['dialog', 'sheet'])('wraps Tab past the end of a modal %s to its first usable stop', async (kind) => {
      const fixture = create();
      await setKind(fixture, kind);
      byId('last').focus();

      guards().at(-1)?.focus();

      expect(document.activeElement).toBe(byId('first'));
    });

    it('wraps Shift+Tab past the start to the last usable stop', async () => {
      const fixture = create();
      await setKind(fixture, 'dialog');

      guards()[0]?.focus();

      expect(document.activeElement).toBe(byId('last'));
    });

    it('keeps focus on the panel when the layer has nothing to tab to', async () => {
      const fixture = create('text');
      await setKind(fixture, 'dialog');
      const panel = document.querySelector('.cdk-overlay-pane .mj-layer-panel');
      expect(document.activeElement).toBe(panel);

      guards().at(-1)?.focus();

      expect(document.activeElement).toBe(panel);
    });

    it('brings Tab back into the layer when focus was lost to the page behind it', async () => {
      const fixture = create();
      await setKind(fixture, 'dialog');

      blurToBody();
      expect(pressTab().defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(byId('first'));

      byId('page-field').focus();
      expect(pressTab(true).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(byId('last'));
    });

    it('wraps back to the checked radio of a group, as the browser would', async () => {
      const fixture = create('radios');
      await setKind(fixture, 'dialog');

      guards()[0]?.focus();

      expect(document.activeElement).toBe(byId('radio-checked'));
    });

    it('carries Tab on from the anchor of a popover opened inside a modal, not to the page behind', async () => {
      const fixture = create();
      await setKind(fixture, 'sheet');
      byId('middle').focus();
      fixture.componentInstance.NestedKind.set('popover');
      await settle(fixture);
      expect(document.activeElement).toBe(byId('nested-stop'));

      guardAfter(byId('nested-stop')).focus();
      await settle(fixture);

      expect(document.activeElement).toBe(byId('last'));
      expect(fixture.componentInstance.NestedKind()).toBeNull();
    });

    it('returns Tab from an unanchored layer over a modal to the modal', async () => {
      const fixture = create();
      await setKind(fixture, 'sheet');
      fixture.componentInstance.NestedAnchor.set(null);
      fixture.componentInstance.NestedKind.set('toast');
      await settle(fixture);
      byId('nested-stop').focus();

      guardAfter(byId('nested-stop')).focus();

      expect(document.activeElement).toBe(byId('first'));
    });

    it('leaves focus and Tab to an mj-dialog opened over the layer', async () => {
      const fixture = create();
      await setKind(fixture, 'sheet');
      fixture.componentInstance.DialogVisible.set(true);
      await settle(fixture);
      const inDialog = byId('in-dialog');
      inDialog.focus();
      await new Promise((resolve) => setTimeout(resolve));
      expect(document.activeElement).toBe(inDialog);

      pressTab();

      expect(document.activeElement?.closest('.mj-dialog-container')).not.toBeNull();
    });

    it('removes its guards when the layer closes', async () => {
      const fixture = create();
      await setKind(fixture, 'dialog');
      expect(guards()).toHaveLength(2);
      await setKind(fixture, null);
      expect(guards()).toHaveLength(0);
    });
  });

  // The layer is drawn at the end of the document, but it belongs right after its anchor.
  describe('Tab out of a popover or menu', () => {
    async function openFromTrigger(fixture: HostFixture, kind: string): Promise<void> {
      byId('trigger').focus();
      await setKind(fixture, kind);
    }

    it('closes a popover on Tab past its last control and moves on from the anchor', async () => {
      const fixture = create();
      await openFromTrigger(fixture, 'popover');

      guardAfter(byId('last')).focus();
      await settle(fixture);

      expect(document.activeElement).toBe(byId('page-field'));
      expect(fixture.componentInstance.AfterCloseReasons).toEqual(['programmatic']);
    });

    it('closes a popover on Shift+Tab past its first control and returns to the anchor', async () => {
      const fixture = create();
      await openFromTrigger(fixture, 'popover');

      guardBefore(byId('first')).focus();
      await settle(fixture);

      expect(document.activeElement).toBe(byId('trigger'));
      expect(fixture.componentInstance.AfterCloseReasons).toEqual(['programmatic']);
    });

    it('still moves focus on, but stays open, when the popover is not Closeable', async () => {
      const fixture = create();
      fixture.componentInstance.Closeable.set(false);
      await openFromTrigger(fixture, 'popover');

      guardAfter(byId('last')).focus();
      await settle(fixture);

      expect(document.activeElement).toBe(byId('page-field'));
      expect(fixture.componentInstance.AfterCloseReasons).toEqual([]);
    });

    it('closes a menu on Tab from any item and moves on from the anchor', async () => {
      const fixture = create();
      fixture.componentInstance.Content.set('menu');
      await openFromTrigger(fixture, 'menu');
      expect(document.activeElement).toBe(byId('checkbox-item'));

      const event = pressTab();
      await settle(fixture);

      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(byId('page-field'));
      expect(fixture.componentInstance.AfterCloseReasons).toEqual(['programmatic']);
    });

    it('closes a menu on Shift+Tab and returns to the anchor', async () => {
      const fixture = create();
      fixture.componentInstance.Content.set('menu');
      await openFromTrigger(fixture, 'menu');

      pressTab(true);
      await settle(fixture);

      expect(document.activeElement).toBe(byId('trigger'));
      expect(fixture.componentInstance.AfterCloseReasons).toEqual(['programmatic']);
    });
  });

  describe('initial focus', () => {
    it.each(['toast', 'tooltip'])('does not take focus from the field being used when a %s opens or closes', async (kind) => {
      const fixture = create();
      byId('page-field').focus();

      await setKind(fixture, kind);
      expect(document.activeElement).toBe(byId('page-field'));

      byId('trigger').focus();
      await setKind(fixture, null);
      expect(document.activeElement).toBe(byId('trigger'));
    });

    it('passes over hidden and inert controls', async () => {
      const fixture = create();
      await setKind(fixture, 'dialog');
      expect(document.activeElement).toBe(byId('first'));
    });

    it('ignores data-autofocus on a hidden control', async () => {
      const fixture = create('marked-hidden');
      await setKind(fixture, 'dialog');
      expect(document.activeElement).toBe(byId('visible'));
    });

    it('starts a menu on its first enabled item, including a menuitemcheckbox', async () => {
      const fixture = create('menu');
      await setKind(fixture, 'menu');
      expect(document.activeElement).toBe(byId('checkbox-item'));
    });

    it('does not jump to a menu item inside a layer that is not a menu', async () => {
      const fixture = create('menu');
      await setKind(fixture, 'dialog');
      expect(document.activeElement).toBe(document.querySelector('.cdk-overlay-pane .mj-layer-panel'));
    });
  });

  describe('focus return', () => {
    it('returns to the anchor when nothing had focus at open', async () => {
      const fixture = create();
      blurToBody();
      await setKind(fixture, 'dialog');
      await setKind(fixture, null);
      expect(document.activeElement).toBe(byId('trigger'));
    });

    it('does not pull focus back from a field the user moved to while a popover was open', async () => {
      const fixture = create();
      byId('trigger').focus();
      await setKind(fixture, 'popover');
      byId('page-field').focus();
      await setKind(fixture, null);
      expect(document.activeElement).toBe(byId('page-field'));
    });
  });

  describe('close', () => {
    it('emits AfterClose once when the parent sets Open to false', async () => {
      const fixture = create();
      await setKind(fixture, 'dialog');
      await setKind(fixture, null);
      expect(fixture.componentInstance.AfterCloseReasons).toEqual(['programmatic']);
    });

    it('emits AfterClose once when Escape closes and the parent then syncs Open', async () => {
      const fixture = create();
      await setKind(fixture, 'dialog');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await setKind(fixture, null);
      expect(fixture.componentInstance.AfterCloseReasons).toEqual(['escape']);
    });

    it('closes from an mjLayerClose control even when the directive is not imported', async () => {
      const fixture = create('close');
      await setKind(fixture, 'dialog');
      byId('own-close').click();
      expect(fixture.componentInstance.AfterCloseReasons).toEqual(['programmatic']);
    });
  });
});

describe('mj-layer presentation contract', () => {
  /** jsdom does not lay out or animate, so these read the stylesheet as text. */
  const css = readFileSync(join(__dirname, 'layer.component.css'), 'utf8');

  function declared(selector: string, property: string): string | null {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const block = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
    const decl = block && new RegExp(`(?:^|[\\s;])${property}\\s*:\\s*([^;]+);`).exec(block[1]);
    return decl ? decl[1].replace(/\s+/g, ' ').trim() : null;
  }

  it('lets a long menu or popover scroll, since their content is not wrapped in a body', () => {
    expect(declared('.mj-layer-panel.mj-layer-kind-popover,\n.mj-layer-panel.mj-layer-kind-menu', 'overflow-y')).toBe('auto');
  });

  it('treats the same width as a phone as the rest of the package', () => {
    expect(MJ_PHONE_VIEWPORT_QUERY.split(', ')[0]).toBe(PHONE_VIEWPORT_QUERY);
  });

  it('slides a start sheet in from its own edge, on desktop and filling a phone', () => {
    const start = '.mj-layer-panel.mj-layer-kind-sheet.mj-layer-placement-start';
    expect(declared(start, 'animation')).toContain('mj-layer-sheet-in-start');
    expect(declared(`.mj-layer-pane-phone-full-screen > ${start}`, 'animation')).toContain('mj-layer-sheet-in-start');
  });

  it('keeps only the border that faces the page on each sheet placement', () => {
    const sheet = '.mj-layer-panel.mj-layer-kind-sheet';
    const edge = 'var(--_mj-layer-border-width)';
    expect(declared(sheet, 'border-width')).toBe(`0 0 0 ${edge}`);
    expect(declared(`${sheet}.mj-layer-placement-start`, 'border-width')).toBe(`0 ${edge} 0 0`);
    expect(declared(`${sheet}.mj-layer-placement-bottom`, 'border-width')).toBe(`${edge} 0 0 0`);
  });
});
