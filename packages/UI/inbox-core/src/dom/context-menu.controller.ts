/**
 * L1 Vanilla DOM Controller: `MJInboxContextMenuController`.
 * Viewport-clamped, keyboard-accessible (`ArrowUp`/`ArrowDown`/`ArrowRight`/`ArrowLeft`/`Home`/`End`/`Enter`/`Space`/`Escape`)
 * right-click context menu with nested submenu support (e.g. Snooze presets), using strictly semantic `--mj-*` tokens.
 */

import { ClearEl, CreateEl, InboxDomListenerBag, InboxIdsEqual } from './dom-helpers.js';

/** Viewport margin kept around open context menus so edges never clip off-screen. */
const CONTEXT_MENU_VIEWPORT_MARGIN_PX = 8;

/** Fallback menu width used when layout metrics are unavailable (e.g. jsdom). */
const FALLBACK_MENU_WIDTH_PX = 210;

/** Fallback menu height used when layout metrics are unavailable (e.g. jsdom). */
const FALLBACK_MENU_HEIGHT_PX = 180;

/** Single clickable action entry inside {@link MJInboxContextMenuController}. */
export interface InboxContextMenuActionItem {
  Kind: 'action';
  ID: string;
  Label: string;
  IconClass?: string;
  ShortcutHint?: string;
  /** Compact trailing badge (e.g. `"3/5"` partial support or `"Unsupported"`). */
  BadgeText?: string;
  /** Optional native tooltip explaining disabled state or partial provider support. */
  Tooltip?: string;
  Disabled?: boolean;
  Tone?: 'default' | 'danger';
  TestId?: string;
  OnSelect: () => void;
}

/** Nested submenu entry inside {@link MJInboxContextMenuController}. */
export interface InboxContextMenuSubmenuItem {
  Kind: 'submenu';
  ID: string;
  Label: string;
  IconClass?: string;
  BadgeText?: string;
  Tooltip?: string;
  Disabled?: boolean;
  TestId?: string;
  Items: ReadonlyArray<InboxContextMenuItem>;
}

/** Non-interactive section header badge (e.g. `"5 threads selected"` with provider summary). */
export interface InboxContextMenuHeaderItem {
  Kind: 'header';
  ID: string;
  Label: string;
  Subtitle?: string;
  IconClass?: string;
  TestId?: string;
}

/** Visual separator between menu sections. */
export interface InboxContextMenuSeparatorItem {
  Kind: 'separator';
  ID: string;
}

/** Discriminated union of all context menu items. */
export type InboxContextMenuItem =
  | InboxContextMenuActionItem
  | InboxContextMenuSubmenuItem
  | InboxContextMenuHeaderItem
  | InboxContextMenuSeparatorItem;

/** Parameters passed to {@link MJInboxContextMenuController.Open}. */
export interface InboxContextMenuOpenRequest {
  X: number;
  Y: number;
  /** When true, aligns the menu's right edge with `X` (ideal for top-right anchor buttons). */
  AlignRightToX?: boolean;
  /** When true, aligns the menu's bottom edge with `Y` (ideal for bottom-footer anchor buttons). */
  AlignBottomToY?: boolean;
  /** Optional trigger element whose pointerdown/mousedown does not dismiss the menu (allows clean click-to-toggle). */
  AnchorTriggerEl?: HTMLElement | null;
  AriaLabel: string;
  TestId?: string;
  Items: ReadonlyArray<InboxContextMenuItem>;
  ReturnFocusEl?: HTMLElement | null;
  OnClose?: () => void;
}

/** Reusable L1 viewport-clamped keyboard-accessible context menu controller. */
// mj-ui-layers-allow: mounted internally by MJInboxWorkspaceController (consumed by MJInboxWorkspaceComponent in @memberjunction/ng-inbox)
export class MJInboxContextMenuController {
  private container: HTMLElement | null = null;
  private readonly menuListeners = new InboxDomListenerBag();
  private readonly submenuListeners = new InboxDomListenerBag();
  private readonly docListeners = new InboxDomListenerBag();
  private menuEl: HTMLElement | null = null;
  private submenuEl: HTMLElement | null = null;
  private openSubmenuId: string | null = null;
  private returnFocusEl: HTMLElement | null = null;
  private anchorTriggerEl: HTMLElement | null = null;
  private onCloseCallback: (() => void) | null = null;
  private isOpen = false;
  private isDestroyed = false;

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
  }

  public GetIsOpen(): boolean {
    return this.isOpen;
  }

  public Open(request: InboxContextMenuOpenRequest): void {
    if (this.isDestroyed || !this.container) return;
    this.Close(false);

    const doc = this.container.ownerDocument;
    this.returnFocusEl = request.ReturnFocusEl ?? null;
    this.anchorTriggerEl = request.AnchorTriggerEl ?? null;
    this.onCloseCallback = request.OnClose ?? null;
    this.isOpen = true;
    this.openSubmenuId = null;

    const menu = CreateEl(doc, 'div', 'mj-inbox-context-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', request.AriaLabel);
    menu.dataset['testid'] = request.TestId ?? 'inbox-context-menu';
    menu.tabIndex = -1;

    this.populateMenuItems(doc, menu, request.Items, false);
    this.menuEl = menu;
    this.container.appendChild(menu);
    this.positionMenuWithinViewport(
      doc,
      menu,
      request.X,
      request.Y,
      Boolean(request.AlignRightToX),
      Boolean(request.AlignBottomToY),
    );

    const firstEnabled = this.getEnabledMenuItems(menu)[0] ?? null;
    if (firstEnabled) {
      firstEnabled.focus();
    } else {
      menu.focus();
    }

    this.bindDismissAndKeyboardListeners(doc, menu);
  }

  public Close(restoreFocus = false): void {
    const wasOpen = this.isOpen;
    const onClose = this.onCloseCallback;
    const focusTarget = restoreFocus ? this.returnFocusEl : null;
    this.menuListeners.Clear();
    this.docListeners.Clear();
    this.closeSubmenu();
    if (this.menuEl) {
      this.menuEl.remove();
      this.menuEl = null;
    }
    this.isOpen = false;
    this.openSubmenuId = null;
    this.returnFocusEl = null;
    this.anchorTriggerEl = null;
    this.onCloseCallback = null;
    if (wasOpen && onClose) {
      onClose();
    }
    if (focusTarget && focusTarget.isConnected) {
      focusTarget.focus();
    }
  }

  public Destroy(): void {
    this.isDestroyed = true;
    this.Close(false);
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private populateMenuItems(
    doc: Document,
    menu: HTMLElement,
    items: ReadonlyArray<InboxContextMenuItem>,
    isSubmenu: boolean,
  ): void {
    for (const item of items) {
      if (item.Kind === 'separator') {
        const sep = CreateEl(doc, 'div', 'mj-inbox-context-menu-sep');
        sep.setAttribute('role', 'separator');
        menu.appendChild(sep);
        continue;
      }

      if (item.Kind === 'header') {
        const header = CreateEl(doc, 'div', 'mj-inbox-context-menu-header');
        header.setAttribute('role', 'presentation');
        if (item.TestId) {
          header.dataset['testid'] = item.TestId;
        }
        const topRow = CreateEl(doc, 'div', 'mj-inbox-context-menu-header-row');
        if (item.IconClass) {
          const ic = CreateEl(doc, 'i', `${item.IconClass} mj-inbox-context-menu-header-icon`);
          ic.setAttribute('aria-hidden', 'true');
          topRow.appendChild(ic);
        }
        topRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-context-menu-header-badge', item.Label));
        header.appendChild(topRow);
        if (item.Subtitle) {
          header.appendChild(CreateEl(doc, 'span', 'mj-inbox-context-menu-header-sub', item.Subtitle));
        }
        menu.appendChild(header);
        continue;
      }

      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'mj-inbox-context-menu-item';
      btn.setAttribute('role', 'menuitem');
      btn.tabIndex = -1;
      btn.disabled = Boolean(item.Disabled);
      btn.dataset['menuItemId'] = item.ID;
      if (item.TestId) {
        btn.dataset['testid'] = item.TestId;
      }
      if (item.Tooltip) {
        btn.title = item.Tooltip;
      }
      if (item.Kind === 'action' && item.Tone === 'danger') {
        btn.dataset['tone'] = 'danger';
      }

      if (item.IconClass) {
        const icon = CreateEl(doc, 'i', `${item.IconClass} mj-inbox-context-menu-icon`);
        icon.setAttribute('aria-hidden', 'true');
        btn.appendChild(icon);
      } else {
        const spacer = CreateEl(doc, 'span', 'mj-inbox-context-menu-icon-spacer');
        spacer.setAttribute('aria-hidden', 'true');
        btn.appendChild(spacer);
      }

      btn.appendChild(CreateEl(doc, 'span', 'mj-inbox-context-menu-label', item.Label));

      if (item.BadgeText) {
        btn.appendChild(CreateEl(doc, 'span', 'mj-inbox-context-menu-badge', item.BadgeText));
      }

      if (item.Kind === 'action' && item.ShortcutHint) {
        btn.appendChild(CreateEl(doc, 'span', 'mj-inbox-context-menu-shortcut', item.ShortcutHint));
      }

      const targetBag = isSubmenu ? this.submenuListeners : this.menuListeners;
      if (item.Kind === 'submenu') {
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-expanded', 'false');
        const caret = CreateEl(doc, 'i', 'fa-solid fa-chevron-right mj-inbox-context-menu-caret');
        caret.setAttribute('aria-hidden', 'true');
        btn.appendChild(caret);

        const openThisSubmenu = (focusFirstChild: boolean): void => {
          if (item.Disabled) return;
          this.openSubmenu(doc, btn, item, focusFirstChild);
        };
        targetBag.Add(btn, 'mouseenter', () => {
          if (!item.Disabled) {
            btn.focus();
            openThisSubmenu(false);
          }
        });
        targetBag.Add(btn, 'click', (evt) => {
          evt.stopPropagation();
          openThisSubmenu(true);
        });
      } else {
        if (!isSubmenu) {
          targetBag.Add(btn, 'mouseenter', () => {
            if (!item.Disabled) {
              this.closeSubmenu();
              btn.focus();
            }
          });
        } else {
          targetBag.Add(btn, 'mouseenter', () => {
            if (!item.Disabled) {
              btn.focus();
            }
          });
        }
        targetBag.Add(btn, 'click', (evt) => {
          evt.stopPropagation();
          if (item.Disabled) return;
          const callback = item.OnSelect;
          this.Close(true);
          callback();
        });
      }

      menu.appendChild(btn);
    }
  }

  private openSubmenu(
    doc: Document,
    triggerBtn: HTMLButtonElement,
    item: InboxContextMenuSubmenuItem,
    focusFirstChild: boolean,
  ): void {
    if (!this.container) return;
    if (InboxIdsEqual(this.openSubmenuId, item.ID) && this.submenuEl) {
      if (focusFirstChild) {
        this.getEnabledMenuItems(this.submenuEl)[0]?.focus();
      }
      return;
    }

    this.closeSubmenu();
    this.openSubmenuId = item.ID;
    triggerBtn.setAttribute('aria-expanded', 'true');

    const sub = CreateEl(doc, 'div', 'mj-inbox-context-menu mj-inbox-context-submenu');
    sub.setAttribute('role', 'menu');
    sub.setAttribute('aria-label', item.Label);
    sub.dataset['testid'] = item.TestId ? `${item.TestId}-submenu` : `inbox-context-submenu-${item.ID}`;
    sub.dataset['parentTriggerId'] = item.ID;
    sub.tabIndex = -1;

    this.populateMenuItems(doc, sub, item.Items, true);
    this.submenuEl = sub;
    this.container.appendChild(sub);

    const win = doc.defaultView;
    const viewportW = win?.innerWidth || 1280;
    const viewportH = win?.innerHeight || 800;
    const triggerRect = triggerBtn.getBoundingClientRect();
    const subRect = sub.getBoundingClientRect();
    const subW = subRect.width > 0 ? subRect.width : FALLBACK_MENU_WIDTH_PX;
    const subH = subRect.height > 0 ? subRect.height : FALLBACK_MENU_HEIGHT_PX;

    let left = triggerRect.right - 2;
    if (left + subW + CONTEXT_MENU_VIEWPORT_MARGIN_PX > viewportW) {
      left = Math.max(CONTEXT_MENU_VIEWPORT_MARGIN_PX, triggerRect.left - subW + 2);
    }
    const maxTop = Math.max(CONTEXT_MENU_VIEWPORT_MARGIN_PX, viewportH - subH - CONTEXT_MENU_VIEWPORT_MARGIN_PX);
    const top = Math.max(CONTEXT_MENU_VIEWPORT_MARGIN_PX, Math.min(triggerRect.top - 4, maxTop));

    sub.style.left = `${Math.round(left)}px`;
    sub.style.top = `${Math.round(top)}px`;

    this.submenuListeners.Add(sub, 'keydown', (evt) => {
      this.handleMenuKeyDown(evt as KeyboardEvent, sub, true);
    });

    if (focusFirstChild) {
      this.getEnabledMenuItems(sub)[0]?.focus();
    }
  }

  private findItemById(menu: HTMLElement | null, itemId: string | null): HTMLButtonElement | null {
    if (!menu || !itemId) return null;
    const buttons = menu.querySelectorAll<HTMLButtonElement>(':scope > button[role="menuitem"]');
    for (const btn of buttons) {
      if (btn.dataset['menuItemId'] === itemId) {
        return btn;
      }
    }
    return null;
  }

  private closeSubmenu(): void {
    this.submenuListeners.Clear();
    if (this.menuEl && this.openSubmenuId) {
      const trigger = this.findItemById(this.menuEl, this.openSubmenuId);
      trigger?.setAttribute('aria-expanded', 'false');
    }
    if (this.submenuEl) {
      this.submenuEl.remove();
      this.submenuEl = null;
    }
    this.openSubmenuId = null;
  }

  private positionMenuWithinViewport(
    doc: Document,
    menu: HTMLElement,
    x: number,
    y: number,
    alignRightToX = false,
    alignBottomToY = false,
  ): void {
    const win = doc.defaultView;
    const viewportW = win?.innerWidth || 1280;
    const viewportH = win?.innerHeight || 800;
    const rect = menu.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : FALLBACK_MENU_WIDTH_PX;
    const height = rect.height > 0 ? rect.height : FALLBACK_MENU_HEIGHT_PX;

    const desiredX = alignRightToX ? x - width : x;
    const desiredY = alignBottomToY ? y - height : y;
    const maxLeft = Math.max(CONTEXT_MENU_VIEWPORT_MARGIN_PX, viewportW - width - CONTEXT_MENU_VIEWPORT_MARGIN_PX);
    const maxTop = Math.max(CONTEXT_MENU_VIEWPORT_MARGIN_PX, viewportH - height - CONTEXT_MENU_VIEWPORT_MARGIN_PX);
    const left = Math.max(CONTEXT_MENU_VIEWPORT_MARGIN_PX, Math.min(desiredX, maxLeft));
    const top = Math.max(CONTEXT_MENU_VIEWPORT_MARGIN_PX, Math.min(desiredY, maxTop));

    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  private getEnabledMenuItems(menu: HTMLElement): HTMLButtonElement[] {
    return Array.from(menu.querySelectorAll<HTMLButtonElement>(':scope > button[role="menuitem"]:not(:disabled)'));
  }

  private bindDismissAndKeyboardListeners(doc: Document, menu: HTMLElement): void {
    this.menuListeners.Add(menu, 'keydown', (evt) => {
      this.handleMenuKeyDown(evt as KeyboardEvent, menu, false);
    });

    const isInsideMenu = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return false;
      return Boolean(menu.contains(target) || this.submenuEl?.contains(target));
    };

    const isInsideMenuOrAnchor = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return false;
      return Boolean(
        menu.contains(target) ||
          this.submenuEl?.contains(target) ||
          this.anchorTriggerEl?.contains(target),
      );
    };

    this.docListeners.Add(
      doc,
      'pointerdown',
      (evt) => {
        if (!isInsideMenuOrAnchor(evt.target)) {
          this.Close(false);
        }
      },
      { capture: true },
    );

    this.docListeners.Add(
      doc,
      'mousedown',
      (evt) => {
        if (!isInsideMenuOrAnchor(evt.target)) {
          this.Close(false);
        }
      },
      { capture: true },
    );

    this.docListeners.Add(
      doc,
      'keydown',
      (evt) => {
        const keyEvt = evt as KeyboardEvent;
        if (keyEvt.key === 'Escape') {
          keyEvt.preventDefault();
          keyEvt.stopPropagation();
          if (this.submenuEl) {
            const parentId = this.submenuEl.dataset['parentTriggerId'] ?? this.openSubmenuId;
            this.closeSubmenu();
            this.findItemById(this.menuEl, parentId)?.focus();
          } else {
            this.Close(true);
          }
        }
      },
      { capture: true },
    );

    this.docListeners.Add(
      doc,
      'scroll',
      (evt) => {
        if (!isInsideMenu(evt.target)) {
          this.Close(false);
        }
      },
      { capture: true },
    );

    const win = doc.defaultView;
    if (win) {
      this.docListeners.Add(win, 'resize', () => this.Close(false));
      this.docListeners.Add(win, 'blur', () => this.Close(false));
    }
  }

  private handleMenuKeyDown(evt: KeyboardEvent, menu: HTMLElement, isSubmenu: boolean): void {
    const items = this.getEnabledMenuItems(menu);
    if (items.length === 0) return;

    const active = menu.ownerDocument.activeElement as HTMLButtonElement | null;
    const currentIdx = active ? items.indexOf(active) : -1;

    switch (evt.key) {
      case 'ArrowDown': {
        evt.preventDefault();
        evt.stopPropagation();
        if (!isSubmenu) this.closeSubmenu();
        const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
        items[nextIdx]?.focus();
        break;
      }
      case 'ArrowUp': {
        evt.preventDefault();
        evt.stopPropagation();
        if (!isSubmenu) this.closeSubmenu();
        const prevIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
        items[prevIdx]?.focus();
        break;
      }
      case 'Home': {
        evt.preventDefault();
        evt.stopPropagation();
        if (!isSubmenu) this.closeSubmenu();
        items[0]?.focus();
        break;
      }
      case 'End': {
        evt.preventDefault();
        evt.stopPropagation();
        if (!isSubmenu) this.closeSubmenu();
        items[items.length - 1]?.focus();
        break;
      }
      case 'ArrowRight': {
        if (!isSubmenu && active && active.getAttribute('aria-haspopup') === 'menu') {
          evt.preventDefault();
          evt.stopPropagation();
          active.click();
        }
        break;
      }
      case 'ArrowLeft': {
        if (isSubmenu) {
          evt.preventDefault();
          evt.stopPropagation();
          const parentId = menu.dataset['parentTriggerId'] ?? null;
          this.closeSubmenu();
          this.findItemById(this.menuEl, parentId)?.focus();
        }
        break;
      }
      case 'Enter':
      case ' ': {
        if (active && items.includes(active)) {
          evt.preventDefault();
          evt.stopPropagation();
          active.click();
        }
        break;
      }
      case 'Tab': {
        this.Close(true);
        break;
      }
      case 'Escape': {
        evt.preventDefault();
        evt.stopPropagation();
        if (isSubmenu) {
          const parentId = menu.dataset['parentTriggerId'] ?? null;
          this.closeSubmenu();
          this.findItemById(this.menuEl, parentId)?.focus();
        } else {
          this.Close(true);
        }
        break;
      }
      default:
        break;
    }
  }
}
