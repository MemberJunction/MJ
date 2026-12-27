import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClearOverlayContainers, ExpectNoAxeViolations } from '@memberjunction/ng-test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MJBeforeLayerCloseEventArgs,
  MJBeforeLayerOpenEventArgs,
} from './layer-events';
import {
  MJLayerBodyDirective,
  MJLayerComponent,
  MJLayerFooterDirective,
  MJLayerHeaderDirective,
  MJLayerTitleDirective,
} from './layer.component';
import { MJLayerService } from './layer.service';
import { MJPhonePresentation, ResolvePhonePresentation } from './phone-presentation';

const SIMULATED_PAGE_HEIGHT_PX = 2000; // Exceeds viewport height so CDK BlockScrollStrategy engages.
const SIMULATED_VIEWPORT_HEIGHT_PX = 800; // Matches typical desktop viewport height for scroll-lock check.

@Component({
  standalone: true,
  imports: [
    MJLayerComponent,
    MJLayerHeaderDirective,
    MJLayerTitleDirective,
    MJLayerBodyDirective,
    MJLayerFooterDirective,
  ],
  template: `
    <button type="button" id="popover-trigger">Open Popover</button>

    <mj-layer
      [Open]="ParentModalOpen()"
      [Kind]="'sheet'"
      [Closeable]="true"
      (AfterClose)="ParentModalOpen.set(false)"
    >
      <div mjLayerHeader>
        <h2 mjLayerTitle>Parent Sheet</h2>
      </div>
      <div mjLayerBody>
        <button type="button">Sheet Action</button>
      </div>
    </mj-layer>

    <mj-layer
      [Open]="LayerOpen()"
      [Kind]="'dialog'"
      [Closeable]="DialogCloseable()"
      (BeforeOpen)="OnBeforeOpen($event)"
      (BeforeClose)="OnBeforeClose($event)"
      (AfterOpen)="AfterOpenCount = AfterOpenCount + 1"
      (AfterClose)="LayerOpen.set(false); AfterCloseCount = AfterCloseCount + 1"
    >
      <div mjLayerHeader>
        <h2 mjLayerTitle>Dialog Title</h2>
      </div>
      <div mjLayerBody>
        <button type="button" id="dialog-nested-trigger" data-autofocus>Primary Action</button>
      </div>
      <div mjLayerFooter>
        <button type="button">Close</button>
      </div>
    </mj-layer>

    <mj-layer
      [Open]="PopoverOpen()"
      [Kind]="'popover'"
      [Anchor]="PopoverAnchor()"
      [Label]="'Quick Popover'"
      (AfterClose)="PopoverOpen.set(false)"
    >
      <div mjLayerBody>
        <button type="button">Popover Action</button>
      </div>
    </mj-layer>

    <mj-layer
      [Open]="MenuOpen()"
      [Kind]="'menu'"
      [Anchor]="'#popover-trigger'"
      [PhonePresentation]="MenuPhonePresentation()"
      (AfterClose)="MenuOpen.set(false)"
    >
      <div mjLayerBody>
        <button type="button" role="menuitem">Rename</button>
        <button type="button" role="menuitem">Duplicate</button>
      </div>
    </mj-layer>
  `,
})
class LayerHostComponent {
  public readonly ParentModalOpen = signal(false);
  public readonly LayerOpen = signal(false);
  public readonly DialogCloseable = signal(true);
  public readonly PopoverOpen = signal(false);
  public readonly PopoverAnchor = signal('#popover-trigger');
  public readonly MenuOpen = signal(false);
  public readonly MenuPhonePresentation = signal<MJPhonePresentation | undefined>(undefined);
  public CancelNextOpen = false;
  public CancelNextClose = false;
  public AfterOpenCount = 0;
  public AfterCloseCount = 0;

  public OnBeforeOpen(ev: MJBeforeLayerOpenEventArgs): void {
    if (this.CancelNextOpen) {
      ev.Cancel = true;
    }
  }

  public OnBeforeClose(ev: MJBeforeLayerCloseEventArgs): void {
    if (this.CancelNextClose) {
      ev.Cancel = true;
    }
  }
}

/**
 * jsdom has no matchMedia; mock one so MJLayerService sees an upright phone (narrow),
 * a sideways coarse-pointer phone (short), or a desktop viewport.
 */
function mockViewport(viewport: 'narrow' | 'short' | 'desktop'): void {
  const feature = { narrow: 'max-width: 768px', short: 'max-height: 480px', desktop: null }[viewport];
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => {
      const list = new EventTarget() as MediaQueryList;
      Object.defineProperties(list, {
        matches: { value: feature !== null && query.includes(feature) },
        media: { value: query },
      });
      return list;
    },
  });
}

/**
 * Stubs document/viewport heights so CDK `BlockScrollStrategy` engages in jsdom, and returns
 * a restore function for test teardown.
 */
function stubScrollableViewport(): () => void {
  const origScrollHeightDesc = Object.getOwnPropertyDescriptor(document.documentElement, 'scrollHeight');
  const origInnerHeightDesc = Object.getOwnPropertyDescriptor(window, 'innerHeight');
  const origScroll = window.scroll;
  window.scroll = vi.fn();
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    value: SIMULATED_PAGE_HEIGHT_PX,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    value: SIMULATED_VIEWPORT_HEIGHT_PX,
  });
  return () => {
    window.scroll = origScroll;
    if (origScrollHeightDesc) {
      Object.defineProperty(document.documentElement, 'scrollHeight', origScrollHeightDesc);
    } else {
      Reflect.deleteProperty(document.documentElement, 'scrollHeight');
    }
    if (origInnerHeightDesc) {
      Object.defineProperty(window, 'innerHeight', origInnerHeightDesc);
    }
  };
}

describe('MJLayerComponent', () => {
  let restoreScrollableViewport: (() => void) | null = null;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LayerHostComponent],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreScrollableViewport?.();
    restoreScrollableViewport = null;
    document.documentElement.classList.remove('cdk-global-scrollblock');
    ClearOverlayContainers();
  });

  it('defaults Modal by Kind (true for dialog/sheet, false for popover), wires aria-labelledby, and passes axe', async () => {
    const fixture = TestBed.createComponent(LayerHostComponent);
    const layerService = TestBed.inject(MJLayerService);
    fixture.detectChanges();

    expect(layerService.ActiveCount).toBe(0);

    // Popover defaults to non-modal (no aria-modal="true") when [Modal] is omitted
    fixture.componentInstance.PopoverOpen.set(true);
    fixture.detectChanges();
    const popover = document.body.querySelector<HTMLElement>('.cdk-overlay-container [role="dialog"]');
    expect(popover).toBeTruthy();
    expect(popover?.getAttribute('aria-modal')).toBeNull();
    fixture.componentInstance.PopoverOpen.set(false);
    fixture.detectChanges();

    // Dialog defaults to modal (aria-modal="true") when [Modal] is omitted
    fixture.componentInstance.LayerOpen.set(true);
    fixture.detectChanges();

    expect(layerService.ActiveCount).toBe(1);
    const dialog = document.body.querySelector<HTMLElement>(
      '.cdk-overlay-container [role="dialog"][aria-modal="true"]'
    );
    expect(dialog).toBeTruthy();

    const titleEl = dialog?.querySelector<HTMLElement>('[mjLayerTitle]') ?? null;
    expect(titleEl?.id).toBeTruthy();
    expect(dialog?.getAttribute('aria-labelledby')).toBe(titleEl?.id);

    await ExpectNoAxeViolations(fixture);

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();

    expect(fixture.componentInstance.AfterCloseCount).toBe(1);
    expect(fixture.componentInstance.LayerOpen()).toBe(false);
    expect(layerService.ActiveCount).toBe(0);
    expect(document.body.querySelector('.cdk-overlay-container [role="dialog"]')).toBeNull();
  });

  it('honors cancelable BeforeClose on Escape without leaving zombie state', () => {
    const fixture = TestBed.createComponent(LayerHostComponent);
    const layerService = TestBed.inject(MJLayerService);
    fixture.componentInstance.LayerOpen.set(true);
    fixture.detectChanges();

    fixture.componentInstance.CancelNextClose = true;
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();

    expect(fixture.componentInstance.AfterCloseCount).toBe(0);
    expect(fixture.componentInstance.LayerOpen()).toBe(true);
    expect(layerService.ActiveCount).toBe(1);

    fixture.componentInstance.CancelNextClose = false;
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(layerService.ActiveCount).toBe(0);
    expect(fixture.componentInstance.LayerOpen()).toBe(false);
  });

  it('honors cancelable BeforeOpen and restores focus to a trigger inside an open modal when a nested popover closes', async () => {
    const fixture = TestBed.createComponent(LayerHostComponent);
    const layerService = TestBed.inject(MJLayerService);
    fixture.detectChanges();

    // Cancelable BeforeOpen prevents opening
    fixture.componentInstance.CancelNextOpen = true;
    fixture.componentInstance.LayerOpen.set(true);
    fixture.detectChanges();
    expect(layerService.ActiveCount).toBe(0);
    expect(fixture.componentInstance.AfterOpenCount).toBe(0);

    // Allow opening modal dialog
    fixture.componentInstance.CancelNextOpen = false;
    fixture.componentInstance.LayerOpen.set(false);
    fixture.detectChanges();
    fixture.componentInstance.LayerOpen.set(true);
    fixture.detectChanges();
    await Promise.resolve();

    expect(layerService.ActiveCount).toBe(1);
    expect(fixture.componentInstance.AfterOpenCount).toBe(1);

    const nestedTrigger = document.body.querySelector<HTMLButtonElement>('#dialog-nested-trigger');
    expect(nestedTrigger).toBeTruthy();
    nestedTrigger?.focus();
    expect(document.activeElement).toBe(nestedTrigger);

    // Open popover anchored to button inside open modal dialog (stack length = 2)
    fixture.componentInstance.PopoverAnchor.set('#dialog-nested-trigger');
    fixture.componentInstance.PopoverOpen.set(true);
    fixture.detectChanges();
    await Promise.resolve();
    expect(layerService.ActiveCount).toBe(2);

    // Escape closes topmost popover only and restores focus back to the trigger inside the still-open modal
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.PopoverOpen()).toBe(false);
    expect(fixture.componentInstance.LayerOpen()).toBe(true);
    expect(layerService.ActiveCount).toBe(1);
    expect(document.activeElement).toBe(nestedTrigger);

    // Second Escape closes the modal dialog
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(layerService.ActiveCount).toBe(0);
    expect(fixture.componentInstance.LayerOpen()).toBe(false);
  });

  it('keeps modal scroll lock active when an underlying modal closes out of LIFO order', () => {
    restoreScrollableViewport = stubScrollableViewport();

    const fixture = TestBed.createComponent(LayerHostComponent);
    const layerService = TestBed.inject(MJLayerService);

    fixture.componentInstance.ParentModalOpen.set(true);
    fixture.detectChanges();
    expect(layerService.ActiveCount).toBe(1);
    expect(document.documentElement.classList.contains('cdk-global-scrollblock')).toBe(true);

    fixture.componentInstance.LayerOpen.set(true);
    fixture.detectChanges();
    expect(layerService.ActiveCount).toBe(2);
    expect(document.documentElement.classList.contains('cdk-global-scrollblock')).toBe(true);

    fixture.componentInstance.ParentModalOpen.set(false);
    fixture.detectChanges();
    expect(layerService.ActiveCount).toBe(1);
    expect(document.documentElement.classList.contains('cdk-global-scrollblock')).toBe(true);

    fixture.componentInstance.LayerOpen.set(false);
    fixture.detectChanges();
    expect(layerService.ActiveCount).toBe(0);
    expect(document.documentElement.classList.contains('cdk-global-scrollblock')).toBe(false);
  });
});

describe('MJLayerService coordinated stacking and Escape routing', () => {
  let restoreScrollableViewport: (() => void) | null = null;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LayerHostComponent],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreScrollableViewport?.();
    restoreScrollableViewport = null;
    document.documentElement.classList.remove('cdk-global-scrollblock');
    ClearOverlayContainers();
  });

  it('coordinates LIFO stacking order, z-index steps, and BringToFront across mixed inline and CDK layers', () => {
    const fixture = TestBed.createComponent(LayerHostComponent);
    const layerService = TestBed.inject(MJLayerService);

    const drawerRequests: string[] = [];
    const confirmRequests: string[] = [];

    // 1. Inline slide-panel registered first at bottom of stack
    layerService.Register({
      Id: 'inline-drawer',
      Kind: 'sheet',
      Modal: true,
      Closeable: true,
      OnRequestClose: (reason) => drawerRequests.push(reason),
    });

    // 2. CDK-backed <mj-layer> dialog opened above the inline drawer
    fixture.componentInstance.LayerOpen.set(true);
    fixture.detectChanges();

    // 3. Inline confirm dialog registered on top of both
    layerService.Register({
      Id: 'inline-confirm',
      Kind: 'dialog',
      Modal: true,
      Closeable: true,
      OnRequestClose: (reason) => confirmRequests.push(reason),
    });

    const ids = layerService.ActiveIds;
    expect(ids.length).toBe(3);
    const cdkDialogId = ids[1];
    expect(ids[0]).toBe('inline-drawer');
    expect(ids[2]).toBe('inline-confirm');
    expect(layerService.TopmostId).toBe('inline-confirm');
    expect(layerService.IsTopmost('inline-confirm')).toBe(true);
    expect(layerService.IsTopmost(cdkDialogId)).toBe(false);

    expect(layerService.ZIndexFor('inline-drawer')).toBe(MJLayerService.DEFAULT_BASE_Z_INDEX);
    expect(layerService.ZIndexFor(cdkDialogId)).toBe(
      MJLayerService.DEFAULT_BASE_Z_INDEX + MJLayerService.Z_INDEX_STEP
    );
    expect(layerService.ZIndexFor('inline-confirm')).toBe(
      MJLayerService.DEFAULT_BASE_Z_INDEX + 2 * MJLayerService.Z_INDEX_STEP
    );
    expect(layerService.ZIndexFor('missing-layer')).toBeNull();

    const backdrop = document.body.querySelector<HTMLElement>('.cdk-overlay-backdrop');
    const pane = document.body.querySelector<HTMLElement>('.cdk-overlay-pane');
    expect(backdrop?.style.zIndex).toBe(
      String(MJLayerService.DEFAULT_BASE_Z_INDEX + MJLayerService.Z_INDEX_STEP)
    );
    expect(pane?.style.zIndex).toBe(
      String(MJLayerService.DEFAULT_BASE_Z_INDEX + MJLayerService.Z_INDEX_STEP + 1)
    );

    // Promote the CDK dialog to front; live DOM z-index updates accordingly
    expect(layerService.BringToFront('missing-layer')).toBe(false);
    expect(layerService.BringToFront(cdkDialogId)).toBe(true);
    expect(layerService.TopmostId).toBe(cdkDialogId);
    expect(backdrop?.style.zIndex).toBe(
      String(MJLayerService.DEFAULT_BASE_Z_INDEX + 2 * MJLayerService.Z_INDEX_STEP)
    );
    expect(pane?.style.zIndex).toBe(
      String(MJLayerService.DEFAULT_BASE_Z_INDEX + 2 * MJLayerService.Z_INDEX_STEP + 1)
    );

    // Promote inline-confirm back to front; synthetic Escape closes ONLY inline-confirm once
    expect(layerService.BringToFront('inline-confirm')).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();

    expect(confirmRequests).toEqual(['escape']);
    expect(drawerRequests).toEqual([]);
    expect(fixture.componentInstance.LayerOpen()).toBe(true);

    layerService.Unregister('inline-confirm');
    layerService.Unregister('inline-drawer');
    fixture.componentInstance.LayerOpen.set(false);
    fixture.detectChanges();
    expect(layerService.ActiveCount).toBe(0);
  });

  it('prevents Escape on a non-closeable topmost layer from dismissing underlying closeable layers', () => {
    const fixture = TestBed.createComponent(LayerHostComponent);
    const layerService = TestBed.inject(MJLayerService);
    const underlyingRequests: string[] = [];

    layerService.Register({
      Id: 'underlying-closeable',
      Kind: 'dialog',
      Modal: true,
      Closeable: true,
      OnRequestClose: (reason) => underlyingRequests.push(reason),
    });

    // 1. Non-closeable inline top layer blocks Escape from hitting underlying layer
    layerService.Register({
      Id: 'blocking-modal',
      Kind: 'dialog',
      Modal: true,
      Closeable: false,
      OnRequestClose: (reason) => underlyingRequests.push(`blocking:${reason}`),
    });

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(underlyingRequests).toEqual([]);

    layerService.Unregister('blocking-modal');

    // 2. Non-closeable CDK overlay on top also blocks Escape from reaching the underlying registered layer
    fixture.componentInstance.DialogCloseable.set(false);
    fixture.componentInstance.LayerOpen.set(true);
    fixture.detectChanges();

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();

    expect(fixture.componentInstance.LayerOpen()).toBe(true);
    expect(underlyingRequests).toEqual([]);

    fixture.componentInstance.LayerOpen.set(false);
    fixture.detectChanges();
    layerService.Unregister('underlying-closeable');
  });

  it('ignores Escape events already marked defaultPrevented by child overlays', () => {
    const fixture = TestBed.createComponent(LayerHostComponent);
    const layerService = TestBed.inject(MJLayerService);
    fixture.componentInstance.LayerOpen.set(true);
    fixture.detectChanges();

    const childHandled = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    childHandled.preventDefault();
    document.body.dispatchEvent(childHandled);
    fixture.detectChanges();

    expect(fixture.componentInstance.LayerOpen()).toBe(true);
    expect(layerService.ActiveCount).toBe(1);
  });

  it('coordinates modal scroll lock across registered inline modals and CDK overlays', () => {
    restoreScrollableViewport = stubScrollableViewport();
    const fixture = TestBed.createComponent(LayerHostComponent);
    const layerService = TestBed.inject(MJLayerService);

    expect(layerService.HasOpenModal).toBe(false);

    layerService.Register({
      Id: 'inline-modal',
      Modal: true,
      Closeable: true,
      OnRequestClose: () => undefined,
    });
    expect(layerService.HasOpenModal).toBe(true);
    expect(document.documentElement.classList.contains('cdk-global-scrollblock')).toBe(true);

    fixture.componentInstance.PopoverOpen.set(true);
    fixture.detectChanges();
    expect(layerService.ActiveCount).toBe(2);
    expect(layerService.HasOpenModal).toBe(true);

    layerService.Unregister('inline-modal');
    expect(layerService.ActiveCount).toBe(1);
    expect(layerService.HasOpenModal).toBe(false);
    expect(document.documentElement.classList.contains('cdk-global-scrollblock')).toBe(false);
  });
});

describe('ResolvePhonePresentation', () => {
  it('defaults by Kind: choose-from and fill-in kinds open as a sheet, the rest stay as they are', () => {
    expect(ResolvePhonePresentation('dialog', undefined)).toBe('sheet');
    expect(ResolvePhonePresentation('sheet', undefined, 'bottom')).toBe('sheet');
    expect(ResolvePhonePresentation('sheet', undefined, 'end')).toBe('full-screen');
    expect(ResolvePhonePresentation('sheet', undefined, 'start')).toBe('full-screen');
    expect(ResolvePhonePresentation('menu', undefined)).toBe('sheet');
    expect(ResolvePhonePresentation('popover', undefined)).toBe('sheet');
    expect(ResolvePhonePresentation('tooltip', undefined)).toBe('anchored');
    expect(ResolvePhonePresentation('toast', undefined)).toBe('anchored');
    expect(ResolvePhonePresentation('custom-kind', undefined)).toBe('anchored');
  });

  it('lets an explicit value win, and ignores values it does not know', () => {
    expect(ResolvePhonePresentation('popover', 'anchored')).toBe('anchored');
    expect(ResolvePhonePresentation('dialog', 'full-screen')).toBe('full-screen');
    expect(ResolvePhonePresentation('tooltip', 'sheet')).toBe('sheet');
    expect(ResolvePhonePresentation('menu', 'sideways')).toBe('sheet');
  });
});

describe('MJLayerComponent phone presentation', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LayerHostComponent],
    }).compileComponents();
  });

  afterEach(() => {
    Reflect.deleteProperty(window, 'matchMedia');
    document.documentElement.classList.remove('cdk-global-scrollblock');
    ClearOverlayContainers();
  });

  function openMenu(phonePresentation: MJPhonePresentation | undefined) {
    const fixture = TestBed.createComponent(LayerHostComponent);
    fixture.componentInstance.MenuPhonePresentation.set(phonePresentation);
    fixture.componentInstance.MenuOpen.set(true);
    fixture.detectChanges();
    fixture.detectChanges();
    const panel = document.body.querySelector<HTMLElement>('.cdk-overlay-container [role="menu"]');
    const pane = panel?.closest<HTMLElement>('.cdk-overlay-pane') ?? null;
    return { fixture, panel, pane };
  }

  it('opens a menu on a phone as a modal bottom sheet that keeps role="menu" and gets a title', () => {
    mockViewport('narrow');
    const { fixture, panel, pane } = openMenu(undefined);
    const layerService = TestBed.inject(MJLayerService);

    expect(panel).toBeTruthy();
    expect(pane?.classList.contains('mj-layer-pane-phone-sheet')).toBe(true);
    expect(pane?.getAttribute('role')).toBe('dialog');
    expect(pane?.getAttribute('aria-modal')).toBe('true');
    expect(pane?.getAttribute('aria-label')).toBe('Open Popover');
    expect(document.body.querySelector('.cdk-overlay-backdrop')).toBeTruthy();
    expect(panel?.querySelector('.mj-layer-sheet-title')?.textContent?.trim()).toBe('Open Popover');

    const close = panel?.querySelector<HTMLButtonElement>('.mj-layer-sheet-close');
    expect(close?.getAttribute('role')).toBe('menuitem');
    expect(close?.textContent?.trim()).toBe('Close');
    // One button system: the generated Close is a full-width outline mjButton.
    expect(close?.classList.contains('mj-btn')).toBe(true);
    expect(close?.classList.contains('mj-btn--outline')).toBe(true);
    expect(close?.classList.contains('mj-btn--full')).toBe(true);
    const trigger = document.getElementById('popover-trigger');
    expect(trigger?.getAttribute('aria-controls')).toBe(panel?.id);

    close?.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.MenuOpen()).toBe(false);
    expect(trigger?.hasAttribute('aria-controls')).toBe(false);

    fixture.componentInstance.MenuOpen.set(true);
    fixture.detectChanges();

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.MenuOpen()).toBe(false);
    expect(layerService.ActiveCount).toBe(0);
  });

  it('keeps a menu anchored on a phone when PhonePresentation is "anchored"', () => {
    mockViewport('narrow');
    const { panel, pane } = openMenu('anchored');

    expect(panel).toBeTruthy();
    expect(pane?.classList.contains('mj-layer-pane-phone-sheet')).toBe(false);
    expect(pane?.getAttribute('role')).toBeNull();
    expect(document.body.querySelector('.cdk-overlay-backdrop')).toBeNull();
    expect(panel?.querySelector('.mj-layer-sheet-title')).toBeNull();
  });

  it('keeps a menu anchored off phones, and never marks the panel with a phone class', () => {
    mockViewport('desktop');
    const { panel, pane } = openMenu(undefined);

    expect(pane?.classList.contains('mj-layer-pane-phone-sheet')).toBe(false);
    expect(panel?.className).not.toContain('phone');
    expect(panel?.querySelector('.mj-layer-sheet-close')).toBeNull();
    expect(document.body.querySelector('.cdk-overlay-backdrop')).toBeNull();
  });

  it('treats a phone held sideways as a phone and marks the sheet short, so it stops spanning the full width', () => {
    mockViewport('short');
    const { panel, pane } = openMenu(undefined);

    expect(panel).toBeTruthy();
    expect(pane?.classList.contains('mj-layer-pane-phone-sheet')).toBe(true);
    expect(pane?.classList.contains('mj-layer-pane-phone-short')).toBe(true);
    expect(pane?.getAttribute('aria-modal')).toBe('true');
  });

  it('does not mark an upright phone sheet short', () => {
    mockViewport('narrow');
    const { pane } = openMenu(undefined);

    expect(pane?.classList.contains('mj-layer-pane-phone-sheet')).toBe(true);
    expect(pane?.classList.contains('mj-layer-pane-phone-short')).toBe(false);
  });

  it('fills an upright phone with a side sheet, so no strip of page shows beside it', () => {
    mockViewport('narrow');
    const fixture = TestBed.createComponent(LayerHostComponent);
    fixture.componentInstance.ParentModalOpen.set(true);
    fixture.detectChanges();
    fixture.detectChanges();

    const pane = document.body.querySelector('.mj-layer-kind-sheet')?.closest('.cdk-overlay-pane');
    expect(pane?.classList.contains('mj-layer-pane-phone-full-screen')).toBe(true);
    expect(pane?.classList.contains('mj-layer-pane-phone-sheet')).toBe(false);
  });

  it('keeps a side sheet as a side panel on a phone held sideways, where it fits beside the page', () => {
    mockViewport('short');
    const fixture = TestBed.createComponent(LayerHostComponent);
    fixture.componentInstance.ParentModalOpen.set(true);
    fixture.detectChanges();
    fixture.detectChanges();

    const pane = document.body.querySelector('.mj-layer-kind-sheet')?.closest('.cdk-overlay-pane');
    expect(pane).toBeTruthy();
    expect(pane?.className).not.toContain('mj-layer-pane-phone');
  });

  it('presents a dialog as a sheet on a phone with no generated title when the consumer gives one, and resolves full-screen when asked', () => {
    mockViewport('narrow');
    const fixture = TestBed.createComponent(LayerHostComponent);
    fixture.componentInstance.LayerOpen.set(true);
    fixture.detectChanges();
    fixture.detectChanges();

    const dialog = document.body.querySelector<HTMLElement>(
      '.cdk-overlay-container [role="dialog"][aria-modal="true"]'
    );
    expect(dialog?.closest('.cdk-overlay-pane')?.classList.contains('mj-layer-pane-phone-sheet')).toBe(
      true
    );
    expect(dialog?.querySelector('.mj-layer-sheet-title')).toBeNull();
    fixture.componentInstance.LayerOpen.set(false);
    fixture.detectChanges();

    const fullScreen = TestBed.inject(MJLayerService).ResolvePhoneMode('dialog', 'full-screen');
    expect(fullScreen).toBe('full-screen');
  });
});
