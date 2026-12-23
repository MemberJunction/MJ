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
import { PHONE_VIEWPORT_QUERY } from '../viewport/phone-viewport';
import { MJLayerCloseReason } from './layer-events';
import { CanTakeFocus, FocusEdge, MJLayerFocusGuards, TabStopsIn } from './layer-focus';
import {
  IsPhonePresentation,
  MJLayerPhoneMode,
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
  /**
   * Move focus into the layer when it opens. Defaults to `true` for modal layers, popovers and menus,
   * and `false` for anything else, so a toast or tooltip never interrupts what the user is doing.
   */
  AutoFocus?: boolean;
  /**
   * On topmost close, return focus to the element that had it at open, or to `Anchor` when nothing
   * did. Focus the user has already moved elsewhere is left alone. Defaults to `true`.
   */
  RestoreFocus?: boolean;
  /** Base z-index for fallback `.cdk-overlay-container` stacking. Defaults to {@link MJLayerService.DEFAULT_BASE_Z_INDEX}. */
  BaseZIndex?: number;
  OnRequestClose: (reason: MJLayerCloseReason) => void;
  /**
   * Called when the layer is closed from outside: CDK disposed the overlay itself (it does on back
   * and forward navigation, and the layer is already off the stack), or the layer holding this
   * one's anchor closed. Finish the close here; it cannot be vetoed.
   */
  OnDisposed?: () => void;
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
  /** Where focus goes when `PreviousFocus` was inside another layer that has since closed. */
  FocusFallbacks: HTMLElement[];
  RestoreFocus: boolean;
  FocusGuards: MJLayerFocusGuards | null;
  /** What the anchor's `aria-expanded` and `aria-controls` were before opening set them, or `null` when it did not. */
  AnchorStateBefore: AnchorAriaState | null;
  OnForcedClose: (() => void) | null;
  AnchorElement: HTMLElement | null;
  Subscriptions: Subscription | null;
}

interface AnchorAriaState {
  Expanded: string | null;
  Controls: string | null;
}

/**
 * Coordinated LIFO overlay stack manager across dialogs, drawers/sheets, popovers, and menus.
 *
 * Layers opened through {@link Open} get focus entry, a Tab trap while modal, and focus return.
 * Overlays added through {@link Register} keep managing their own focus. The service also covers
 * what `mj-dialog` and standalone CDK overlays do not:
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

  private readonly doc = inject(DOCUMENT);
  private readonly overlay = inject(Overlay);

  private readonly stack: ActiveLayerEntry[] = [];
  private readonly handledEscapeEvents = new WeakSet<Event>();
  private modalScrollLock: BlockScrollStrategy | null = null;
  private documentKeydownAttached = false;

  private readonly onDocumentKeydown = (event: KeyboardEvent): void => {
    const topmost = this.stack.at(-1);
    if (event.key === 'Tab') {
      if (!topmost || !this.tabOutOfMenu(event, topmost)) {
        this.recaptureLostTab(event);
      }
      return;
    }
    if (!topmost) {
      return;
    }
    if (event.key !== 'Escape') {
      // Not through OverlayRef.keydownEvents(): CDK routes those by attach order, which BringToFront changes.
      if (topmost.Kind === 'menu' && topmost.OverlayRef) {
        this.handleMenuKeydown(event, topmost.OverlayRef.overlayElement);
      }
      return;
    }
    // Escape during composition cancels the input method's candidate window, not the layer.
    const handled = event.defaultPrevented || event.isComposing || this.handledEscapeEvents.has(event);
    if (handled || !topmost.Closeable) {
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

    const overlayRef = this.overlay.create(this.buildOverlayConfig(request, anchorEl));
    const portal = new DomPortal(request.PanelElement);
    overlayRef.attach(portal);
    this.applyPhoneContainerSemantics(overlayRef.overlayElement, request);

    // A layer the user works in. Anything else (a status message, a hint) must not interrupt them,
    // and its anchor is not a control that "expands".
    const isWorkedIn = request.Modal || request.Kind === 'popover' || request.Kind === 'menu';
    const anchorStateBefore =
      isWorkedIn && anchorEl ? this.markAnchorExpanded(anchorEl, request.Id, request.PanelElement) : null;
    if (request.AutoFocus ?? isWorkedIn) {
      this.focusInitial(request.Id, overlayRef.overlayElement, request.PanelElement);
    }

    const focusGuards = this.createFocusGuards(overlayRef.overlayElement, request, anchorEl, isWorkedIn);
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
      FocusFallbacks: this.returnTargetsOfLayerHolding(previousFocus),
      RestoreFocus: restoreFocus,
      FocusGuards: focusGuards,
      AnchorStateBefore: anchorStateBefore,
      OnForcedClose: request.OnDisposed ?? null,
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
    this.removeEntry(registration.Id, 'unregister');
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
      FocusFallbacks: [],
      RestoreFocus: false,
      FocusGuards: null,
      AnchorStateBefore: null,
      OnForcedClose: null,
      AnchorElement: null,
      Subscriptions: null,
    });
    this.syncAfterStackChange();
  }

  /** Removes an externally registered overlay from the coordinated stack. */
  public Unregister(id: string): void {
    this.removeEntry(id, 'unregister');
  }

  /** Closes and disposes a layer (CDK-backed or registered), syncing scroll lock and focus return. */
  public Close(id: string): void {
    this.removeEntry(id, 'close');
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
    this.reshowInTopLayer(entry);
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
   * or `null` when `id` is not active. For overlays that render themselves: where the browser has
   * a top layer, CDK overlays paint in the order they were shown and z-index does not apply.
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
      this.removeEntry(top.Id, 'unregister');
    }
    this.syncModalScrollLock();
    this.syncDocumentEscapeListener();
  }

  /** Sets whether Escape, the backdrop and outside clicks may close an open layer. */
  public SetCloseable(id: string, closeable: boolean): void {
    const entry = this.stack.find((candidate) => candidate.Id === id);
    if (entry) {
      entry.Closeable = closeable;
    }
  }

  /**
   * `close` disposes the overlay and returns focus. `unregister` disposes without touching focus.
   * `disposed` is for an overlay CDK has already disposed: only the bookkeeping is left to do.
   */
  private removeEntry(id: string, mode: 'close' | 'unregister' | 'disposed'): void {
    const closing = this.stack.find((entry) => entry.Id === id);
    if (!closing) {
      return;
    }
    this.closeLayersAnchoredIn(closing);
    const index = this.stack.indexOf(closing);
    if (index === -1) {
      return;
    }

    const wasTopmost = index === this.stack.length - 1;
    // Read before the overlay is disposed: removing the focused element drops focus to the body.
    const layerHoldsFocus = this.holdsFocusOrNothingDoes(this.stack[index]);
    const [removed] = this.stack.splice(index, 1);
    this.syncAfterStackChange();

    removed.Subscriptions?.unsubscribe();
    if (removed.AnchorElement && removed.AnchorStateBefore) {
      this.restoreAnchorState(removed.AnchorElement, removed.AnchorStateBefore, removed.Portal?.element.id);
    }
    removed.FocusGuards?.Destroy();
    // BringToFront switches the open animation off. The panel is reused, so let it play next time.
    removed.Portal?.element.style.removeProperty('animation');
    if (removed.OverlayRef && mode !== 'disposed') {
      if (removed.OverlayRef.hasAttached()) {
        removed.OverlayRef.detach();
      }
      removed.OverlayRef.dispose();
    }

    if (mode === 'close' && wasTopmost && layerHoldsFocus && removed.RestoreFocus) {
      this.focusReturnTarget(removed)?.focus();
    }
  }

  /**
   * A popover or menu anchored to a control inside this layer cannot outlive it: its anchor is
   * about to be hidden. Closed first, so its focus returns into this layer before this layer's does.
   */
  private closeLayersAnchoredIn(closing: ActiveLayerEntry): void {
    const panel = closing.Portal?.element;
    if (!panel) {
      return;
    }
    const anchoredInside = this.stack.filter(
      (entry) => entry !== closing && entry.AnchorElement !== null && panel.contains(entry.AnchorElement)
    );
    for (const child of anchoredInside.reverse()) {
      if (child.OnForcedClose) {
        child.OnForcedClose();
      } else {
        this.removeEntry(child.Id, 'close');
      }
    }
  }

  /**
   * Where focus goes on close: the element that had it at open, or the anchor when that element was
   * removed, disabled or hidden while the layer was open. Focusing such an element does nothing,
   * which would leave focus on the body. Last come the fallbacks: a dialog opened from a menu item
   * has no anchor, and the item is gone once the menu closes.
   */
  private focusReturnTarget(removed: ActiveLayerEntry): HTMLElement | undefined {
    return [removed.PreviousFocus, removed.AnchorElement, ...removed.FocusFallbacks].find(
      (el): el is HTMLElement => el !== null && el.isConnected && CanTakeFocus(el)
    );
  }

  /** The return targets of the open layer that holds `el`, in the order that layer would try them. */
  private returnTargetsOfLayerHolding(el: HTMLElement | null): HTMLElement[] {
    const holder = el && this.stack.find((entry) => this.paneOf(entry)?.contains(el));
    if (!holder) {
      return [];
    }
    return [holder.PreviousFocus, holder.AnchorElement, ...holder.FocusFallbacks].filter(
      (target): target is HTMLElement => target !== null
    );
  }

  /**
   * Puts back what the layer overwrote, and only that. An anchor that binds its own `aria-expanded`
   * has usually set it to "false" already by the time the layer closes, and that value stands.
   */
  private restoreAnchorState(anchorEl: HTMLElement, before: AnchorAriaState, panelId: string | undefined): void {
    const restore = (name: string, written: string | undefined, value: string | null): void => {
      if (anchorEl.getAttribute(name) !== written) {
        return;
      }
      if (value === null) {
        anchorEl.removeAttribute(name);
      } else {
        anchorEl.setAttribute(name, value);
      }
    };
    restore('aria-expanded', 'true', before.Expanded);
    restore('aria-controls', panelId, before.Controls);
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
      // CDK may already have disposed this overlay (navigation) while its entry is still being
      // removed: a layer anchored inside it is closed first. A disposed overlay has no elements.
      const host: HTMLElement | null | undefined = entry.OverlayRef.hostElement;
      const pane = this.paneOf(entry);
      if (!host || !pane) {
        continue;
      }
      const backdropZ = entry.BaseZIndex + i * MJLayerService.Z_INDEX_STEP;
      const panelZ = backdropZ + 1;
      const backdropEl = entry.OverlayRef.backdropElement;
      if (backdropEl) {
        backdropEl.style.zIndex = String(backdropZ);
      }
      host.style.zIndex = String(panelZ);
      pane.style.zIndex = String(panelZ);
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
    // With nothing focused (Safari does not focus a clicked button) activeElement is the body.
    const active = this.doc.activeElement;
    return active instanceof HTMLElement && active !== this.doc.body ? active : anchorEl;
  }

  /** The layer's pane, or `null` for a registered overlay and for one CDK has disposed. */
  private paneOf(entry: ActiveLayerEntry): HTMLElement | null {
    const pane: HTMLElement | null | undefined = entry.OverlayRef?.overlayElement;
    return pane ?? null;
  }

  /**
   * Top-layer overlays paint in the order they were shown, whatever their z-index, so the overlay
   * is shown again. Its open animation is switched off first so it does not replay.
   */
  private reshowInTopLayer(entry: ActiveLayerEntry): void {
    const host = entry.OverlayRef?.hostElement;
    if (!host?.hasAttribute('popover')) {
      return;
    }
    const active = this.doc.activeElement;
    if (entry.Portal) {
      entry.Portal.element.style.animation = 'none';
    }
    host.hidePopover();
    host.showPopover();
    if (active instanceof HTMLElement && this.doc.activeElement !== active) {
      active.focus();
    }
  }

  private holdsFocusOrNothingDoes(entry: ActiveLayerEntry): boolean {
    const active = this.doc.activeElement;
    return !active || active === this.doc.body || this.paneOf(entry)?.contains(active) === true;
  }

  /**
   * Focus guards only see Tab from inside the layer. When focus was lost to the page (a click
   * on the backdrop, a focused control that was removed), this brings the next Tab back in.
   * An inline modal such as `mj-dialog` manages its own Tab, so this stands down while one is open.
   */
  private recaptureLostTab(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const modal = this.topmostModal();
    if (!modal?.Portal || this.hasInlineModal()) {
      return;
    }
    // Focus in the modal, in a layer over it, or in another CDK overlay (an open dropdown) is where
    // it should be. Focus on the page or in a layer underneath the modal has strayed.
    const active = this.doc.activeElement;
    const underneath = this.stack.slice(0, this.stack.indexOf(modal));
    const strayed =
      !active?.closest('.cdk-overlay-container') ||
      underneath.some((entry) => this.paneOf(entry)?.contains(active) === true);
    if (!strayed) {
      return;
    }
    event.preventDefault();
    this.focusEdgeOf(modal, event.shiftKey ? 'last' : 'first');
  }

  /**
   * A modal layer wraps Tab at its ends. An anchored popover or menu closes and lets Tab carry on
   * from its anchor. Any other layer over a modal hands Tab back to its anchor inside that modal,
   * or to the modal itself, and otherwise leaves Tab alone.
   */
  private createFocusGuards(
    pane: HTMLElement,
    request: MJLayerOpenRequest,
    anchorEl: HTMLElement | null,
    isWorkedIn: boolean
  ): MJLayerFocusGuards | null {
    if (request.Modal) {
      const panel = request.PanelElement;
      return new MJLayerFocusGuards(
        pane,
        () => FocusEdge('last', pane, panel),
        () => FocusEdge('first', pane, panel)
      );
    }
    if (isWorkedIn && anchorEl) {
      return new MJLayerFocusGuards(
        pane,
        () => this.tabOut(request.Id, anchorEl, 'backward'),
        () => this.tabOut(request.Id, anchorEl, 'forward')
      );
    }
    if (!this.topmostModal()?.OverlayRef) {
      return null;
    }
    const returnToModal = (edge: 'first' | 'last'): void => {
      const modal = this.topmostModal();
      if (anchorEl && modal?.OverlayRef?.overlayElement.contains(anchorEl)) {
        anchorEl.focus();
      } else if (modal) {
        this.focusEdgeOf(modal, edge);
      }
    };
    return new MJLayerFocusGuards(pane, () => returnToModal('last'), () => returnToModal('first'));
  }

  /**
   * Tab has left a popover or menu. The layer is drawn at the end of the document but belongs right
   * after its anchor, so focus goes where Tab would take it from there, and the layer closes.
   */
  private tabOut(id: string, anchor: HTMLElement, direction: 'forward' | 'backward'): void {
    (direction === 'forward' ? this.tabStopAfter(anchor) : anchor).focus();
    const entry = this.stack.find((candidate) => candidate.Id === id);
    if (entry?.Closeable) {
      entry.OnRequestClose('programmatic');
    }
  }

  /** In a menu, Tab from any item leaves the menu: arrow keys are what move between items. */
  private tabOutOfMenu(event: KeyboardEvent, entry: ActiveLayerEntry): boolean {
    const inMenu = event.target instanceof Node && this.paneOf(entry)?.contains(event.target) === true;
    if (entry.Kind !== 'menu' || entry.Modal || !entry.AnchorElement || !inMenu || event.defaultPrevented) {
      return false;
    }
    event.preventDefault();
    this.tabOut(entry.Id, entry.AnchorElement, event.shiftKey ? 'backward' : 'forward');
    return true;
  }

  /**
   * The stop Tab reaches from `anchor`: inside the layer that holds it, inside the inline modal
   * that holds it (an `mj-dialog`), or on the page. Tab wraps inside a modal and never leaves it.
   */
  private tabStopAfter(anchor: HTMLElement): HTMLElement {
    const holder = this.stack.find((entry) => this.paneOf(entry)?.contains(anchor) === true);
    const holderPane = holder ? this.paneOf(holder) : null;
    const inlineModal = holderPane ? null : anchor.closest<HTMLElement>('[aria-modal="true"]');
    const scope = holderPane ?? inlineModal;
    const stops = scope
      ? TabStopsIn(scope)
      : TabStopsIn(this.doc.body).filter((el) => !el.closest('.cdk-overlay-container'));
    const index = stops.indexOf(anchor);
    const next = index === -1 ? undefined : stops[index + 1];
    const wraps = holder?.Modal === true || inlineModal !== null;
    return next ?? (wraps ? stops[0] : undefined) ?? anchor;
  }

  private topmostModal(): ActiveLayerEntry | undefined {
    return this.stack.filter((entry) => entry.Modal).at(-1);
  }

  private focusEdgeOf(entry: ActiveLayerEntry, edge: 'first' | 'last'): void {
    if (entry.OverlayRef && entry.Portal) {
      FocusEdge(edge, entry.OverlayRef.overlayElement, entry.Portal.element);
    }
  }

  /** An open modal outside CDK's container. A closed `mj-layer` keeps `aria-modal` on its staged panel. */
  private hasInlineModal(): boolean {
    return Array.from(this.doc.querySelectorAll('[aria-modal="true"]')).some(
      (el) => !el.closest('.cdk-overlay-container, .mj-layer-staging')
    );
  }

  /** Marks the anchor as the control of an open layer, and returns what it said before. */
  private markAnchorExpanded(anchorEl: HTMLElement, id: string, panelElement: HTMLElement): AnchorAriaState {
    const before: AnchorAriaState = {
      Expanded: anchorEl.getAttribute('aria-expanded'),
      Controls: anchorEl.getAttribute('aria-controls'),
    };
    anchorEl.setAttribute('aria-expanded', 'true');
    // The panel portals out of its host, so point aria-controls at the panel while open.
    panelElement.id ||= `${id}-panel`;
    anchorEl.setAttribute('aria-controls', panelElement.id);
    return before;
  }

  private attachOverlaySubscriptions(
    overlayRef: OverlayRef,
    request: MJLayerOpenRequest,
    anchorEl: HTMLElement | null
  ): Subscription {
    const subs = new Subscription();

    subs.add(
      overlayRef.backdropClick().subscribe(() => {
        if (this.isCloseable(request.Id) && this.IsTopmost(request.Id)) {
          request.OnRequestClose('backdrop');
        }
      })
    );

    // CDK disposes the overlay itself on navigation. Our own removal unsubscribes before it detaches.
    subs.add(
      overlayRef.detachments().subscribe(() => {
        this.removeEntry(request.Id, 'disposed');
        request.OnDisposed?.();
      })
    );

    subs.add(overlayRef.keydownEvents().subscribe((event) => this.closeOnEscape(event, request)));

    if (!request.Modal) {
      subs.add(
        overlayRef.outsidePointerEvents().subscribe((event) => this.closeOnOutsidePointer(event, request, anchorEl))
      );
    }

    return subs;
  }

  private closeOnEscape(event: KeyboardEvent, request: MJLayerOpenRequest): void {
    if (!this.IsTopmost(request.Id)) {
      return;
    }
    const unhandledEscape =
      event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !this.handledEscapeEvents.has(event);
    if (unhandledEscape && this.isCloseable(request.Id)) {
      this.handledEscapeEvents.add(event);
      event.preventDefault();
      event.stopPropagation();
      request.OnRequestClose('escape');
    }
  }

  /** A press on the anchor is left to the anchor, and one in a list this layer opened is not outside. */
  private closeOnOutsidePointer(event: MouseEvent, request: MJLayerOpenRequest, anchorEl: HTMLElement | null): void {
    const target = event.target instanceof Element ? event.target : null;
    if ((anchorEl && target && anchorEl.contains(target)) || this.isInChildOverlay(target)) {
      return;
    }
    if (this.isCloseable(request.Id) && this.IsTopmost(request.Id)) {
      request.OnRequestClose('backdrop');
    }
  }

  /**
   * A dropdown, datepicker or combobox inside a layer renders its list in a CDK overlay of its own,
   * outside the layer's pane. A click there is still a click inside the layer.
   */
  private isInChildOverlay(target: Element | null): boolean {
    const pane = target?.closest('.cdk-overlay-pane');
    return !!pane && !this.stack.some((entry) => this.paneOf(entry) === pane);
  }

  private isCloseable(id: string): boolean {
    return this.stack.some((entry) => entry.Id === id && entry.Closeable);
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
    return isDefault && !this.matchesMedia(PHONE_VIEWPORT_QUERY);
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
        // No offsetY: CDK applies it as a transform on the pane, which would make the pane the
        // containing block for any position: fixed control inside. The gap is a margin on the panel.
        return this.overlay
          .position()
          .flexibleConnectedTo(anchorEl)
          .withPositions([
            { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top' },
            { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top' },
            { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom' },
            { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom' },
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
    try {
      return this.doc.querySelector<HTMLElement>(anchor);
    } catch {
      // Not a valid selector. The layer opens unanchored.
      return null;
    }
  }

  private handleMenuKeydown(event: KeyboardEvent, container: HTMLElement): void {
    if (event.defaultPrevented || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      return;
    }
    if (!(event.target instanceof Node) || !container.contains(event.target)) {
      return;
    }
    const items = Array.from(
      container.querySelectorAll<HTMLElement>(
        '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'
      )
    ).filter((el) => el.getAttribute('aria-disabled') !== 'true' && CanTakeFocus(el));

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

  private focusInitial(id: string, container: HTMLElement, panel: HTMLElement): void {
    queueMicrotask(() => {
      // An AfterOpen handler may already have placed focus, or opened another layer over this one.
      const stillWanted = this.IsTopmost(id) && !container.contains(this.doc.activeElement);
      if (container.isConnected && stillWanted) {
        this.initialFocusTarget(container, panel).focus();
      }
    });
  }

  /** `data-autofocus`, then a menu's checked or first enabled item, then the first tab stop, then the panel. */
  private initialFocusTarget(container: HTMLElement, panel: HTMLElement): HTMLElement {
    const firstUsable = (selector: string): HTMLElement | undefined =>
      Array.from(container.querySelectorAll<HTMLElement>(selector)).find(
        (el) => CanTakeFocus(el) && el.getAttribute('aria-disabled') !== 'true'
      );
    const firstMenuItem = (): HTMLElement | undefined =>
      firstUsable('[role="menuitemradio"][aria-checked="true"]') ??
      firstUsable('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]');
    return (
      firstUsable('[data-autofocus]') ??
      (panel.getAttribute('role') === 'menu' ? firstMenuItem() : undefined) ??
      TabStopsIn(container).find((el) => el.getAttribute('aria-disabled') !== 'true') ??
      panel
    );
  }
}
