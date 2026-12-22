import { Injectable, OnDestroy, inject, DOCUMENT } from '@angular/core';
import {
  BlockScrollStrategy,
  Overlay,
  OverlayConfig,
  OverlayRef,
  PositionStrategy,
} from '@angular/cdk/overlay';
import { DomPortal } from '@angular/cdk/portal';
import { Subscription } from 'rxjs';
import { MJLayerCloseReason } from './layer-events';
import {
  IsPhonePresentation,
  MJLayerPhoneMode,
  MJ_NARROW_PHONE_QUERY,
  MJ_PHONE_VIEWPORT_QUERY,
  MJ_SHORT_PHONE_QUERY,
  ResolvePhonePresentation,
} from './phone-presentation';

/** Options for opening a CDK-overlay-backed layer through {@link MJLayerService.Open}. */
export interface MJLayerOpenRequest {
  Id: string;
  PanelElement: HTMLElement;
  Kind: string;
  Placement: string;
  Modal: boolean;
  Closeable: boolean;
  /** `'sheet'` or `'full-screen'` when the layer opens in phone mode; `null` for desktop layout. */
  PhoneMode: MJLayerPhoneMode | null;
  /** Accessible name for the sheet container when a menu opens in a phone mode. */
  Title: string;
  Anchor: string | HTMLElement | null;
  /** Move initial focus into a CDK-portaled panel when opened. Defaults to `true`. */
  AutoFocus?: boolean;
  /** Restore focus to the prior active element on topmost close. Defaults to `true`. */
  RestoreFocus?: boolean;
  /** Base z-index for fallback `.cdk-overlay-container` stacking. Defaults to {@link MJLayerService.DEFAULT_BASE_Z_INDEX}. */
  BaseZIndex?: number;
  OnRequestClose: (reason: MJLayerCloseReason) => void;
}

/**
 * Lightweight registration for inline or externally rendered overlays (`mj-dialog`, `mj-slide-panel`,
 * `mj-bottom-sheet`, `mj-window`, custom popovers) participating in coordinated LIFO stacking,
 * topmost Escape routing, and ref-counted modal scroll locking without transferring DOM to CDK.
 */
export interface MJLayerRegistration {
  Id: string;
  Kind?: string;
  Modal: boolean;
  Closeable: boolean;
  BaseZIndex?: number;
  OnRequestClose: (reason: MJLayerCloseReason) => void;
}

interface ActiveLayerEntry {
  Id: string;
  Kind: string;
  Modal: boolean;
  Closeable: boolean;
  BaseZIndex: number;
  OnRequestClose: (reason: MJLayerCloseReason) => void;
  OverlayRef: OverlayRef | null;
  Portal: DomPortal<HTMLElement> | null;
  PreviousFocus: HTMLElement | null;
  RestoreFocus: boolean;
  AnchorElement: HTMLElement | null;
  Subscriptions: Subscription | null;
}

/**
 * Coordinated LIFO overlay stack manager across dialogs, drawers/sheets, popovers, and menus.
 *
 * Focus trapping remains owned by `mj-dialog` (`AutoFocus` / `TrapFocus` / `RestoreFocus`); this
 * service closes the gaps `mj-dialog` and standalone CDK overlays do not cover:
 * 1. One shared LIFO stack ordering z-indices and CDK top-layer panes across mixed overlay types.
 * 2. Single topmost Escape, backdrop-click, and outside-pointer dismissal routing.
 * 3. Ref-counted body scroll lock across stacked modals (survives out-of-order closes).
 * 4. Phone presentation resolution (narrow upright vs short coarse-pointer sideways vs anchored).
 */
@Injectable({ providedIn: 'root' })
export class MJLayerService implements OnDestroy {
  /** Base z-index aligned with `--mj-z-dialog` (1200) in `_tokens.scss` so stacked layers sit above drawers (1000). */
  public static readonly DEFAULT_BASE_Z_INDEX = 1200;

  /** Increment per stack slot, reserving `+0` for backdrop and `+1` for the panel. */
  public static readonly Z_INDEX_STEP = 2;

  /** Pixel offset separating anchored popovers and menus from their trigger element. */
  private static readonly ANCHOR_OFFSET_PX = 8;

  private readonly doc = inject(DOCUMENT);
  private readonly overlay = inject(Overlay);

  private readonly stack: ActiveLayerEntry[] = [];
  private readonly handledEscapeEvents = new WeakSet<Event>();
  private modalScrollLock: BlockScrollStrategy | null = null;
  private documentKeydownAttached = false;

  private readonly onDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented || this.handledEscapeEvents.has(event)) {
      return;
    }
    const topmost = this.stack[this.stack.length - 1];
    if (!topmost) {
      return;
    }
    if (!topmost.Closeable) {
      return;
    }
    this.handledEscapeEvents.add(event);
    event.preventDefault();
    event.stopPropagation();
    topmost.OnRequestClose('escape');
  };

  /** Opens a CDK `Overlay` + `DomPortal` layer and pushes it onto the top of the LIFO stack. */
  public Open(request: MJLayerOpenRequest): OverlayRef {
    this.Close(request.Id);

    const anchorEl = this.resolveAnchor(request.Anchor);
    const restoreFocus = request.RestoreFocus !== false;
    const previousFocus = restoreFocus ? this.capturePreviousFocus(anchorEl) : null;
    this.prepareAnchorAttributes(anchorEl, request.Id, request.PanelElement);

    const overlayRef = this.overlay.create(this.buildOverlayConfig(request, anchorEl));
    const portal = new DomPortal(request.PanelElement);
    overlayRef.attach(portal);
    this.applyPhoneContainerSemantics(overlayRef.overlayElement, request);

    if (request.AutoFocus !== false) {
      this.focusInitial(overlayRef.overlayElement);
    }

    const subscriptions = this.attachOverlaySubscriptions(overlayRef, request, anchorEl);

    this.stack.push({
      Id: request.Id,
      Kind: request.Kind,
      Modal: request.Modal,
      Closeable: request.Closeable,
      BaseZIndex: request.BaseZIndex ?? MJLayerService.DEFAULT_BASE_Z_INDEX,
      OnRequestClose: request.OnRequestClose,
      OverlayRef: overlayRef,
      Portal: portal,
      PreviousFocus: previousFocus,
      RestoreFocus: restoreFocus,
      AnchorElement: anchorEl,
      Subscriptions: subscriptions,
    });
    this.syncAfterStackChange();

    return overlayRef;
  }

  /**
   * Registers an externally rendered overlay (e.g. an inline dialog or drawer) on top of the
   * coordinated LIFO stack without moving its DOM into a CDK portal.
   */
  public Register(registration: MJLayerRegistration): void {
    this.removeEntry(registration.Id, false);
    this.stack.push({
      Id: registration.Id,
      Kind: registration.Kind ?? 'dialog',
      Modal: registration.Modal,
      Closeable: registration.Closeable,
      BaseZIndex: registration.BaseZIndex ?? MJLayerService.DEFAULT_BASE_Z_INDEX,
      OnRequestClose: registration.OnRequestClose,
      OverlayRef: null,
      Portal: null,
      PreviousFocus: null,
      RestoreFocus: false,
      AnchorElement: null,
      Subscriptions: null,
    });
    this.syncAfterStackChange();
  }

  /** Removes an externally registered overlay from the coordinated stack. */
  public Unregister(id: string): void {
    this.removeEntry(id, false);
  }

  /** Closes and disposes a layer (CDK-backed or registered), syncing scroll lock and focus return. */
  public Close(id: string): void {
    this.removeEntry(id, true);
  }

  /** Promotes an active layer to the top of the LIFO stack and updates stacking order. */
  public BringToFront(id: string): boolean {
    const index = this.stack.findIndex((entry) => entry.Id === id);
    if (index === -1) {
      return false;
    }
    if (index === this.stack.length - 1) {
      return true;
    }
    const [entry] = this.stack.splice(index, 1);
    this.stack.push(entry);
    this.syncOverlayStackZIndices();
    return true;
  }

  /** Returns true when `id` is currently the topmost layer in the stack. */
  public IsTopmost(id: string): boolean {
    if (this.stack.length === 0) {
      return false;
    }
    return this.stack[this.stack.length - 1].Id === id;
  }

  /** Zero-based position of `id` in the stack (0 = bottommost), or `-1` when closed. */
  public StackOrder(id: string): number {
    return this.stack.findIndex((entry) => entry.Id === id);
  }

  /**
   * Computes the coordinated backdrop z-index for an active layer (`panel` sits at `+1`),
   * or `null` when `id` is not active.
   */
  public ZIndexFor(id: string, baseZIndex?: number): number | null {
    const index = this.StackOrder(id);
    if (index === -1) {
      return null;
    }
    const base = baseZIndex ?? this.stack[index].BaseZIndex;
    return base + index * MJLayerService.Z_INDEX_STEP;
  }

  /** Id of the currently topmost active layer, or `null` when none are open. */
  public get TopmostId(): string | null {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1].Id : null;
  }

  /** Current number of active layers on the stack. */
  public get ActiveCount(): number {
    return this.stack.length;
  }

  /** Ordered list of active layer ids from bottommost to topmost. */
  public get ActiveIds(): readonly string[] {
    return this.stack.map((entry) => entry.Id);
  }

  /** True when at least one active layer is modal. */
  public get HasOpenModal(): boolean {
    return this.stack.some((entry) => entry.Modal);
  }

  /**
   * Decides at open time whether a layer opens in a phone mode.
   * Returns `null` off phones, for `'anchored'`, for bottom sheets (already a sheet), and for
   * default side sheets on a sideways phone where the side panel fits beside the page.
   */
  public ResolvePhoneMode(
    kind: string,
    requested: string | null | undefined,
    placement?: string
  ): MJLayerPhoneMode | null {
    if (!this.IsPhoneViewport()) {
      return null;
    }
    const presentation = ResolvePhonePresentation(kind, requested, placement);
    if (presentation === 'anchored') {
      return null;
    }
    if (kind === 'sheet' && this.keepsOwnSheetPlacement(presentation, requested, placement)) {
      return null;
    }
    return presentation;
  }

  /** True when the viewport matches either upright narrow or sideways short coarse-pointer phone breakpoints. */
  public IsPhoneViewport(): boolean {
    return this.matchesMedia(MJ_PHONE_VIEWPORT_QUERY);
  }

  /** True when the viewport is a sideways phone (short height with coarse touch pointer). */
  public IsShortPhoneViewport(): boolean {
    return this.matchesMedia(MJ_SHORT_PHONE_QUERY);
  }

  /** Returns the trigger's accessible name (`aria-label`, otherwise trimmed text content). */
  public AccessibleNameOf(anchor: string | HTMLElement | null): string {
    const anchorEl = this.resolveAnchor(anchor);
    if (!anchorEl) {
      return '';
    }
    return (anchorEl.getAttribute('aria-label') ?? anchorEl.textContent ?? '').trim();
  }

  public ngOnDestroy(): void {
    while (this.stack.length > 0) {
      const top = this.stack[this.stack.length - 1];
      this.removeEntry(top.Id, false);
    }
    this.syncModalScrollLock();
    this.syncDocumentEscapeListener();
  }

  private removeEntry(id: string, allowFocusRestore: boolean): void {
    const index = this.stack.findIndex((entry) => entry.Id === id);
    if (index === -1) {
      return;
    }

    const wasTopmost = index === this.stack.length - 1;
    const [removed] = this.stack.splice(index, 1);
    this.syncAfterStackChange();

    removed.Subscriptions?.unsubscribe();
    if (removed.AnchorElement) {
      removed.AnchorElement.setAttribute('aria-expanded', 'false');
      removed.AnchorElement.removeAttribute('aria-controls');
    }
    if (removed.OverlayRef) {
      if (removed.OverlayRef.hasAttached()) {
        removed.OverlayRef.detach();
      }
      removed.OverlayRef.dispose();
    }

    if (
      allowFocusRestore &&
      wasTopmost &&
      removed.RestoreFocus &&
      removed.PreviousFocus &&
      removed.PreviousFocus.isConnected
    ) {
      removed.PreviousFocus.focus();
    }
  }

  private syncAfterStackChange(): void {
    this.syncModalScrollLock();
    this.syncOverlayStackZIndices();
    this.syncDocumentEscapeListener();
  }

  private syncOverlayStackZIndices(): void {
    for (let i = 0; i < this.stack.length; i++) {
      const entry = this.stack[i];
      if (!entry.OverlayRef) {
        continue;
      }
      const backdropZ = entry.BaseZIndex + i * MJLayerService.Z_INDEX_STEP;
      const panelZ = backdropZ + 1;
      const backdropEl = entry.OverlayRef.backdropElement;
      if (backdropEl) {
        backdropEl.style.zIndex = String(backdropZ);
      }
      entry.OverlayRef.hostElement.style.zIndex = String(panelZ);
      entry.OverlayRef.overlayElement.style.zIndex = String(panelZ);
    }
  }

  private syncDocumentEscapeListener(): void {
    if (this.stack.length > 0 && !this.documentKeydownAttached) {
      this.doc.addEventListener('keydown', this.onDocumentKeydown);
      this.documentKeydownAttached = true;
    } else if (this.stack.length === 0 && this.documentKeydownAttached) {
      this.doc.removeEventListener('keydown', this.onDocumentKeydown);
      this.documentKeydownAttached = false;
    }
  }

  private syncModalScrollLock(): void {
    if (this.HasOpenModal) {
      if (!this.modalScrollLock) {
        this.modalScrollLock = this.overlay.scrollStrategies.block();
      }
      this.modalScrollLock.enable();
    } else if (this.modalScrollLock) {
      this.modalScrollLock.disable();
    }
  }

  private capturePreviousFocus(anchorEl: HTMLElement | null): HTMLElement | null {
    return this.doc.activeElement instanceof HTMLElement ? this.doc.activeElement : anchorEl;
  }

  private prepareAnchorAttributes(
    anchorEl: HTMLElement | null,
    id: string,
    panelElement: HTMLElement
  ): void {
    if (!anchorEl) {
      return;
    }
    anchorEl.setAttribute('aria-expanded', 'true');
    // The panel portals out of its host, so point aria-controls at the panel while open.
    panelElement.id ||= `${id}-panel`;
    anchorEl.setAttribute('aria-controls', panelElement.id);
  }

  private attachOverlaySubscriptions(
    overlayRef: OverlayRef,
    request: MJLayerOpenRequest,
    anchorEl: HTMLElement | null
  ): Subscription {
    const subs = new Subscription();

    subs.add(
      overlayRef.backdropClick().subscribe(() => {
        if (request.Closeable && this.IsTopmost(request.Id)) {
          request.OnRequestClose('backdrop');
        }
      })
    );

    subs.add(
      overlayRef.keydownEvents().subscribe((event) => {
        if (!this.IsTopmost(request.Id)) {
          return;
        }
        if (event.key === 'Escape') {
          if (!event.defaultPrevented && !this.handledEscapeEvents.has(event) && request.Closeable) {
            this.handledEscapeEvents.add(event);
            event.preventDefault();
            event.stopPropagation();
            request.OnRequestClose('escape');
          }
          return;
        }
        if (request.Kind === 'menu') {
          this.handleMenuKeydown(event, overlayRef.overlayElement);
        }
      })
    );

    if (!request.Modal && request.Closeable) {
      subs.add(
        overlayRef.outsidePointerEvents().subscribe((event) => {
          if (anchorEl && event.target instanceof Node && anchorEl.contains(event.target)) {
            return;
          }
          if (this.IsTopmost(request.Id)) {
            request.OnRequestClose('backdrop');
          }
        })
      );
    }

    return subs;
  }

  private keepsOwnSheetPlacement(
    presentation: MJLayerPhoneMode,
    requested: string | null | undefined,
    placement?: string
  ): boolean {
    if (presentation === 'sheet' && placement === 'bottom') {
      return true;
    }
    const isDefault = !IsPhonePresentation(requested);
    return isDefault && !this.matchesMedia(MJ_NARROW_PHONE_QUERY);
  }

  private matchesMedia(query: string): boolean {
    const view = this.doc.defaultView;
    if (!view || typeof view.matchMedia !== 'function') {
      return false;
    }
    return view.matchMedia(query).matches;
  }

  /**
   * A menu's panel keeps `role="menu"`, so when it opens as a phone sheet the overlay pane becomes
   * the modal dialog container around it. Other kinds carry their dialog role directly on the panel.
   */
  private applyPhoneContainerSemantics(pane: HTMLElement, request: MJLayerOpenRequest): void {
    if (!request.PhoneMode || request.Kind !== 'menu') {
      return;
    }
    pane.setAttribute('role', 'dialog');
    pane.setAttribute('aria-modal', 'true');
    if (request.Title) {
      pane.setAttribute('aria-label', request.Title);
    }
  }

  private buildOverlayConfig(
    request: MJLayerOpenRequest,
    anchorEl: HTMLElement | null
  ): OverlayConfig {
    if (request.PhoneMode) {
      return this.buildPhoneOverlayConfig(request, request.PhoneMode);
    }

    const positionStrategy = this.buildDesktopPositionStrategy(request, anchorEl);
    return new OverlayConfig({
      hasBackdrop: request.Modal,
      backdropClass: 'mj-layer-backdrop',
      positionStrategy,
      scrollStrategy: request.Modal
        ? this.overlay.scrollStrategies.noop()
        : this.overlay.scrollStrategies.reposition(),
      disposeOnNavigation: true,
    });
  }

  private buildDesktopPositionStrategy(
    request: MJLayerOpenRequest,
    anchorEl: HTMLElement | null
  ): PositionStrategy {
    if (request.Kind === 'sheet') {
      if (request.Placement === 'bottom') {
        return this.overlay.position().global().centerHorizontally().bottom('0');
      }
      if (request.Placement === 'start') {
        return this.overlay.position().global().left('0').top('0');
      }
      return this.overlay.position().global().right('0').top('0');
    }

    if (request.Kind === 'popover' || request.Kind === 'menu') {
      if (anchorEl) {
        const offset = MJLayerService.ANCHOR_OFFSET_PX;
        return this.overlay
          .position()
          .flexibleConnectedTo(anchorEl)
          .withPositions([
            { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: offset },
            { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: offset },
            { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -offset },
          ]);
      }
      return this.overlay.position().global().left('24px').top('72px');
    }

    return this.overlay.position().global().centerHorizontally().centerVertically();
  }

  private buildPhoneOverlayConfig(
    request: MJLayerOpenRequest,
    mode: MJLayerPhoneMode
  ): OverlayConfig {
    const isSheet = mode === 'sheet';
    const positionStrategy = isSheet
      ? this.overlay.position().global().centerHorizontally().bottom('0')
      : this.overlay.position().global().left('0').top('0');
    const panelClass = [isSheet ? 'mj-layer-pane-phone-sheet' : 'mj-layer-pane-phone-full-screen'];
    if (this.IsShortPhoneViewport()) {
      panelClass.push('mj-layer-pane-phone-short');
    }

    return new OverlayConfig({
      hasBackdrop: request.Modal,
      backdropClass: 'mj-layer-backdrop',
      panelClass,
      positionStrategy,
      width: '100%',
      height: isSheet ? undefined : '100%',
      scrollStrategy: this.overlay.scrollStrategies.noop(),
      disposeOnNavigation: true,
    });
  }

  private resolveAnchor(anchor: string | HTMLElement | null): HTMLElement | null {
    if (!anchor) {
      return null;
    }
    if (anchor instanceof HTMLElement) {
      return anchor;
    }
    return this.doc.querySelector<HTMLElement>(anchor);
  }

  private handleMenuKeydown(event: KeyboardEvent, container: HTMLElement): void {
    if (event.defaultPrevented || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      return;
    }
    const items = Array.from(
      container.querySelectorAll<HTMLElement>(
        '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'
      )
    ).filter((el) => el.getAttribute('aria-disabled') !== 'true');

    if (items.length === 0) {
      return;
    }
    event.preventDefault();
    const currentIndex = items.indexOf(this.doc.activeElement as HTMLElement);
    let nextIndex = 0;
    if (event.key === 'ArrowDown') {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    } else if (event.key === 'ArrowUp') {
      nextIndex = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
    } else if (event.key === 'End') {
      nextIndex = items.length - 1;
    }
    items[nextIndex]?.focus();
  }

  private focusInitial(container: HTMLElement): void {
    queueMicrotask(() => {
      if (!container.isConnected) {
        return;
      }
      const autofocus = container.querySelector<HTMLElement>('[data-autofocus]');
      if (autofocus) {
        autofocus.focus();
        return;
      }
      const checkedMenuItem = container.querySelector<HTMLElement>(
        '[role="menuitemradio"][aria-checked="true"]'
      );
      if (checkedMenuItem) {
        checkedMenuItem.focus();
        return;
      }
      const firstTabbable = container.querySelector<HTMLElement>(
        '[role="menuitem"], [role="menuitemradio"], a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (firstTabbable) {
        firstTabbable.focus();
        return;
      }
      const panel = container.querySelector<HTMLElement>('.mj-layer-panel');
      panel?.focus();
    });
  }
}
