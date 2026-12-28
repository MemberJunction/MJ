/**
 * L1 DOM utilities for context menu keyboard triggers, element anchoring,
 * native input bypass guards, and touch long-press monitoring.
 */

import type {
  ContextMenuCommandBase,
  ContextMenuItem,
  ContextMenuPoint,
} from '../context-menus/context-menu.types.js';

/**
 * Host view-model state for controlling a context menu with DOM focus restoration.
 */
export interface ContextMenuState<TPayload = ContextMenuCommandBase> {
  IsOpen: boolean;
  AnchorX: number;
  AnchorY: number;
  Items: ReadonlyArray<ContextMenuItem<TPayload>>;
  AriaLabel: string;
  RestoreFocusElement: HTMLElement | null;
}

/**
 * Payload emitted by TouchContextMenuMonitor when a touch long-press triggers.
 */
export interface TouchContextMenuTrigger {
  AnchorX: number;
  AnchorY: number;
  Target: EventTarget | null;
}

/**
 * Configuration options for TouchContextMenuMonitor.
 */
export interface TouchContextMenuMonitorOptions {
  /** Press duration in milliseconds before triggering (default: 500). */
  DelayMs?: number;
  /** Maximum pointer drift in pixels before cancelling (default: 10). */
  MoveTolerancePx?: number;
  /** Callback invoked when the long-press completes. */
  OnLongPress: (trigger: TouchContextMenuTrigger) => void;
}

/**
 * Returns true when a keyboard event is the standard ContextMenu key or Shift+F10.
 */
export function IsKeyboardContextMenuShortcut(event: KeyboardEvent): boolean {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

/**
 * Computes a deterministic viewport anchor near the top-left corner of a focused element
 * for keyboard-triggered context menus (Shift+F10 / ContextMenu key).
 */
export function ComputeElementContextMenuAnchor(element: HTMLElement): ContextMenuPoint {
  const rect = element.getBoundingClientRect();
  return {
    X: rect.left + Math.min(28, rect.width / 2),
    Y: rect.top + Math.min(28, rect.height / 2),
  };
}

/**
 * Returns true if the event target is a native text control or explicitly opted out
 * via `data-native-contextmenu="true"`, so native browser cut/copy/paste/spellcheck runs.
 */
export function IsNativeContextMenuTarget(target: EventTarget | null): boolean {
  if (!target) {
    return false;
  }
  let el: Element | null = null;
  if (typeof Element !== 'undefined' && target instanceof Element) {
    el = target;
  } else if (typeof Node !== 'undefined' && target instanceof Node) {
    el = target.parentElement;
  }
  if (!el) {
    return false;
  }
  return el.closest('input, textarea, [data-native-contextmenu="true"]') !== null;
}

/**
 * Standard host viewer contextmenu bypass guard:
 * - `event.defaultPrevented`: an embedded child widget (e.g., inline Whiteboard) already handled it
 * - `event.shiftKey`: Shift+Right-Click explicitly opts into the native browser context menu
 * - Native text inputs / `[data-native-contextmenu="true"]`
 */
export function ShouldBypassCustomContextMenu(event: MouseEvent): boolean {
  return event.defaultPrevented || event.shiftKey || IsNativeContextMenuTarget(event.target);
}

const SUPPRESS_CLICK_EXPIRY_MS = 800; // Trailing synthetic click suppression window after a touch long-press

/**
 * Lightweight touch long-press monitor for iOS/Android touchscreens where
 * `pointerdown` has `pointerType === 'touch'`. Cancels on drift > 10px,
 * pointerup, pointercancel, or multi-touch, and suppresses the trailing
 * synthetic click once triggered.
 */
export class TouchContextMenuMonitor {
  private readonly delayMs: number;
  private readonly moveTolerancePx: number;
  private readonly onLongPress: (trigger: TouchContextMenuTrigger) => void;

  private activePress: {
    PointerID: number;
    StartX: number;
    StartY: number;
    Target: EventTarget | null;
    Timer: ReturnType<typeof setTimeout>;
  } | null = null;

  private suppressNextClick = false;
  private suppressClickTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: TouchContextMenuMonitorOptions) {
    this.delayMs = options.DelayMs ?? 500;
    this.moveTolerancePx = options.MoveTolerancePx ?? 10;
    this.onLongPress = options.OnLongPress;
  }

  public OnPointerDown(event: PointerEvent): void {
    if (event.pointerType !== 'touch') {
      return;
    }
    // Multi-touch gesture cancels an in-progress single-finger long press
    if (this.activePress !== null || event.isPrimary === false) {
      this.Cancel();
      return;
    }

    const startX = event.clientX;
    const startY = event.clientY;
    const target = event.target;
    const timer = setTimeout(() => {
      this.completeLongPress();
    }, this.delayMs);

    this.activePress = {
      PointerID: event.pointerId,
      StartX: startX,
      StartY: startY,
      Target: target,
      Timer: timer,
    };
  }

  public OnPointerMove(event: PointerEvent): void {
    if (!this.activePress || event.pointerId !== this.activePress.PointerID) {
      return;
    }
    const distance = Math.hypot(
      event.clientX - this.activePress.StartX,
      event.clientY - this.activePress.StartY,
    );
    if (distance > this.moveTolerancePx) {
      this.Cancel();
    }
  }

  public OnPointerUp(event: PointerEvent): void {
    if (this.activePress && event.pointerId === this.activePress.PointerID) {
      this.Cancel();
    }
  }

  public OnPointerCancel(event: PointerEvent): void {
    if (this.activePress && event.pointerId === this.activePress.PointerID) {
      this.Cancel();
    }
  }

  /**
   * Returns true once if a long-press just triggered and its trailing synthetic
   * click should be ignored by the host.
   */
  public ConsumeSuppressedClick(): boolean {
    if (!this.suppressNextClick) {
      return false;
    }
    this.clearSuppressClickTimer();
    this.suppressNextClick = false;
    return true;
  }

  public Cancel(): void {
    if (this.activePress) {
      clearTimeout(this.activePress.Timer);
      this.activePress = null;
    }
  }

  public Destroy(): void {
    this.Cancel();
    this.clearSuppressClickTimer();
    this.suppressNextClick = false;
  }

  private clearSuppressClickTimer(): void {
    if (this.suppressClickTimer !== null) {
      clearTimeout(this.suppressClickTimer);
      this.suppressClickTimer = null;
    }
  }

  private completeLongPress(): void {
    const press = this.activePress;
    if (!press) {
      return;
    }
    this.activePress = null;
    this.clearSuppressClickTimer();
    this.suppressNextClick = true;
    this.suppressClickTimer = setTimeout(() => {
      this.suppressClickTimer = null;
      this.suppressNextClick = false;
    }, SUPPRESS_CLICK_EXPIRY_MS);
    this.onLongPress({
      AnchorX: press.StartX,
      AnchorY: press.StartY,
      Target: press.Target,
    });
  }
}
