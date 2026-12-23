import { AfterViewInit, ChangeDetectionStrategy, Component, Directive, ElementRef, Input, inject } from '@angular/core';
import { CdkMenu, CdkMenuItem, CdkMenuTrigger } from '@angular/cdk/menu';
import { WarnIfUnnamed } from '../a11y/unnamed-control-guard';

/**
 * `[mjMenuTriggerFor]`: opens an `mj-menu` from the element it sits on, usually a `mjButton`. Built on the CDK
 * menu: the trigger carries `aria-haspopup`, `aria-expanded` and `aria-controls`, a click or the arrow keys open the
 * menu, Escape and a click outside close it, and focus returns to the trigger.
 *
 * @example
 * ```html
 * <button mjButton Variant="icon" AriaLabel="Move to" [mjMenuTriggerFor]="moveMenu">
 *   <i class="fa-solid fa-ellipsis-vertical"></i>
 * </button>
 * <ng-template #moveMenu>
 *   <mj-menu AriaLabel="Move to">
 *     <mj-menu-item Icon="fa-solid fa-expand" (Triggered)="Move('stage')">Stage</mj-menu-item>
 *     <mj-menu-item Icon="fa-regular fa-window-restore" (Triggered)="Move('pip')">Picture-in-picture</mj-menu-item>
 *     <mj-menu-divider></mj-menu-divider>
 *     <mj-menu-item Icon="fa-solid fa-eye-slash" (Triggered)="Move('hidden')">Hide</mj-menu-item>
 *   </mj-menu>
 * </ng-template>
 * ```
 */
@Directive({
  selector: '[mjMenuTriggerFor]',
  standalone: true,
  hostDirectives: [
    {
      directive: CdkMenuTrigger,
      inputs: ['cdkMenuTriggerFor: mjMenuTriggerFor'],
      outputs: ['cdkMenuOpened: MenuOpened', 'cdkMenuClosed: MenuClosed'],
    },
  ],
})
export class MJMenuTriggerDirective {
  private readonly trigger = inject(CdkMenuTrigger, { self: true });

  /** Whether this trigger's menu is open. */
  public get IsOpen(): boolean {
    return this.trigger.isOpen();
  }

  /** Closes this trigger's menu (no-op when closed) — for hosts that coordinate it with other overlays. */
  public Close(): void {
    if (this.trigger.isOpen()) {
      this.trigger.close();
    }
  }
}

/**
 * `mj-menu`: a menu panel, placed in an `ng-template` that a `[mjMenuTriggerFor]` opens. The arrow keys, Home, End
 * and typing a label move between its items. Name it with `AriaLabel` (or `AriaLabelledBy`): a menu announces its
 * name when it opens, and an unnamed one warns in dev mode.
 */
@Component({
  selector: 'mj-menu',
  standalone: true,
  hostDirectives: [CdkMenu],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'mj-menu',
    '[attr.aria-label]': 'AriaLabel || null',
    '[attr.aria-labelledby]': 'AriaLabelledBy || null',
  },
  template: '<ng-content></ng-content>',
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        min-width: var(--mj-menu-min-width, 180px);
        max-width: var(--mj-menu-max-width, 320px);
        box-sizing: border-box;
        padding: var(--mj-menu-padding, 4px 0);
        /* Border, radius and shadow keep their current fallbacks so nothing shifts today. Wave 1 moves them to the
           overlay role tier: --mj-surface-overlay-border, --mj-radius-overlay, --mj-surface-overlay-shadow. */
        background: var(--mj-menu-bg, var(--mj-surface-overlay-bg, var(--mj-bg-surface-elevated)));
        border: var(--mj-menu-border-width, 1px) solid var(--mj-menu-border, var(--mj-border-default));
        border-radius: var(--mj-menu-radius, var(--mj-radius-sm));
        box-shadow: var(--mj-menu-shadow, var(--mj-shadow-lg, 0 10px 15px -3px rgba(0, 0, 0, 0.1)));
        font-family: var(--mj-menu-font-family, inherit);
        outline: none;
      }
    `,
  ],
})
export class MJMenuComponent implements AfterViewInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The menu's name, when no visible label names it. */
  @Input() AriaLabel: string | null = null;

  /** The id of a visible element that names the menu. */
  @Input() AriaLabelledBy: string | null = null;

  public ngAfterViewInit(): void {
    WarnIfUnnamed(this.host.nativeElement, 'mj-menu');
  }
}

/**
 * `mj-menu-item`: one action in an `mj-menu`. `Triggered` fires on a click, Enter or Space, and then the menu
 * closes. A `Disabled` item stays focusable, so it is announced, but cannot be triggered.
 *
 * An item with `[mjMenuTriggerFor]` opens a submenu instead: a click, Enter, Space or ArrowRight opens it,
 * ArrowLeft or Escape closes it, and an arrow after the label shows that it has one.
 */
@Component({
  selector: 'mj-menu-item',
  standalone: true,
  hostDirectives: [
    {
      directive: CdkMenuItem,
      inputs: ['cdkMenuItemDisabled: Disabled'],
      outputs: ['cdkMenuItemTriggered: Triggered'],
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mj-menu-item' },
  template: `
    @if (Icon) {
      <i class="mj-menu-item-icon" [class]="Icon" aria-hidden="true"></i>
    }
    <span class="mj-menu-item-label"><ng-content></ng-content></span>
    @if (HasSubmenu) {
      <i class="mj-menu-item-submenu fa-solid fa-chevron-right" aria-hidden="true"></i>
    }
  `,
  styles: [
    `
      :host {
        display: flex;
        align-items: center;
        --_mj-menu-item-min-height: var(--mj-menu-item-min-height, 36px);
        gap: var(--mj-menu-item-gap, 10px);
        min-height: var(--_mj-menu-item-min-height);
        padding: var(--mj-menu-item-padding, 8px 12px);
        border-radius: var(--mj-menu-item-radius, 0);
        box-sizing: border-box;
        font-size: var(--mj-menu-item-font-size, var(--mj-text-sm));
        line-height: var(--mj-menu-item-line-height, inherit);
        color: var(--mj-menu-item-text, var(--mj-text-primary));
        cursor: pointer;
        user-select: none;
        outline: none;
        transition: background var(--mj-transition-fast);
      }
      @media (pointer: coarse) {
        :host {
          --_mj-menu-item-min-height: max(44px, var(--mj-menu-item-min-height, 44px));
        }
      }
      :host(:hover) {
        background: var(--mj-menu-item-bg-hover, var(--mj-surface-overlay-bg-hover, var(--mj-bg-surface-hover)));
      }
      :host(:focus) {
        background: var(
          --mj-menu-item-bg-focus,
          var(--mj-menu-item-bg-hover, var(--mj-surface-overlay-bg-hover, var(--mj-bg-surface-hover)))
        );
      }
      :host(:focus-visible) {
        box-shadow: var(--mj-menu-item-shadow-focus, inset 0 0 0 2px var(--mj-border-focus));
      }
      /* Forced colors drops box-shadow, so the ring becomes an outline, inset so the menu edge does not clip it. */
      @media (forced-colors: active) {
        :host(:focus-visible) {
          outline: var(--mj-ring-width, 2px) solid Highlight;
          outline-offset: calc(-1 * var(--mj-ring-width, 2px));
        }
      }
      :host([aria-disabled='true']) {
        color: var(--mj-menu-item-text-disabled, var(--mj-text-disabled));
        cursor: default;
      }
      :host([aria-disabled='true']:hover) {
        background: transparent;
      }
      .mj-menu-item-icon {
        width: var(--mj-menu-item-icon-size, 16px);
        font-size: var(--mj-menu-item-icon-size, inherit);
        flex-shrink: 0;
        text-align: center;
        color: var(--mj-menu-item-icon-text, var(--mj-text-secondary));
      }
      :host([aria-disabled='true']) .mj-menu-item-icon {
        color: var(--mj-menu-item-text-disabled, var(--mj-text-disabled));
      }
      .mj-menu-item-label {
        flex: 1;
        min-width: 0;
      }
      .mj-menu-item-submenu {
        flex-shrink: 0;
        font-size: 0.75em;
        color: var(--mj-menu-item-icon-text, var(--mj-text-secondary));
      }
      :host([aria-disabled='true']) .mj-menu-item-submenu {
        color: var(--mj-menu-item-text-disabled, var(--mj-text-disabled));
      }
    `,
  ],
})
export class MJMenuItemComponent {
  private readonly item = inject(CdkMenuItem, { self: true });

  /** A Font Awesome class list for the icon before the label, e.g. `fa-solid fa-expand`. */
  @Input() Icon: string | null = null;

  /** Whether the item opens a submenu: it also carries `[mjMenuTriggerFor]`, and shows an arrow after its label. */
  public get HasSubmenu(): boolean {
    return this.item.hasMenu;
  }
}

/** `mj-menu-divider`: a line between groups of items in an `mj-menu`. */
@Component({
  selector: 'mj-menu-divider',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'separator', class: 'mj-menu-divider' },
  template: '',
  styles: [
    `
      :host {
        display: block;
        margin: 4px 0;
        border-top: 1px solid var(--mj-menu-divider-border, var(--mj-border-default));
      }
    `,
  ],
})
export class MJMenuDividerComponent {}
