import {
  ChangeDetectorRef,
  Component,
  EventEmitter,
  HostBinding,
  HostListener,
  Input,
  NgZone,
  OnDestroy,
  Output,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';

/** Source of per-instance DOM ids — see {@link MJLeftNavComponent.NavRegionId}. */
let navRegionSeq = 0;

/**
 * A single item in an `<mj-left-nav>`.
 */
export interface MJLeftNavItem {
  /** Stable identifier — used for active-state matching and emitted on click. */
  id: string;
  /** Primary label rendered as the item's main text. */
  label: string;
  /** Optional Font Awesome icon class (e.g. `'fa-solid fa-users'`). */
  icon?: string;
  /** Optional muted secondary line shown under the label. */
  description?: string;
  /** Optional count badge rendered at the right of the item. */
  badge?: string | number;
  /** When `true`, the item renders dimmed and is not clickable. */
  disabled?: boolean;
  /**
   * Optional child items for tree-structured nav (e.g. Testing Explorer's
   * Test Suites tree). When `children` is `undefined` the item renders as a
   * plain flat-list item (existing behavior). When defined — even as an empty
   * array — the item participates in tree rendering: a chevron toggle shows
   * for non-empty arrays, and an equal-width placeholder reserves alignment
   * space for leaves so siblings line up. Expansion state is owned by the
   * consumer via `[ExpandedIds]` on `<mj-left-nav>`.
   */
  children?: MJLeftNavItem[];
}

/**
 * A grouped section in an `<mj-left-nav>`. The optional `label` renders as an
 * uppercase section header above the items. Sections WITHOUT a label still
 * group items together (use multiple unlabeled sections to get visual dividers
 * without headers).
 */
export interface MJLeftNavSection {
  /** Optional uppercase header above the items in this section. */
  label?: string;
  /** The clickable items in this section. */
  items: MJLeftNavItem[];
}

/**
 * `<mj-left-nav>` — Canonical left rail for MJ Explorer dashboards that have
 * an internal section-nav (Admin shells, KH Config, KH Analytics, AI Analytics,
 * Communication, Credentials, APIKeys, etc.).
 *
 * Replaces the bespoke `.{name}-nav` / `.{name}-nav-item` patterns each of
 * those dashboards used to declare in their own CSS files.
 *
 * Supports:
 *  - Plain items (icon + label)
 *  - Items with a muted secondary description line (Admin shells pattern)
 *  - Items with a count badge (APIKeys pattern)
 *  - Sections with uppercase headers (Communication / Credentials pattern)
 *  - Optional `[header]` and `[footer]` content slots (KH Config logo header, etc.)
 *  - Responsive mobile drawer (≤700px): the rail hides off-canvas and a compact
 *    section switcher takes its place; tapping it slides the full rail in over a
 *    scrim. The rail keeps its full content (trees, slots, descriptions, badges)
 *    inside the drawer — no flattening. Set `[MobileTitle]` for the drawer label.
 *
 * ## Example
 *
 * ```typescript
 * sections: MJLeftNavSection[] = [
 *   {
 *     items: [
 *       { id: 'users',  icon: 'fa-solid fa-users',         label: 'Users',  description: 'Manage user accounts' },
 *       { id: 'roles',  icon: 'fa-solid fa-user-shield',   label: 'Roles',  description: 'Define roles and assignments' },
 *     ]
 *   }
 * ];
 * activeId = 'users';
 * ```
 *
 * ```html
 * <mj-left-nav
 *   [Sections]="sections"
 *   [ActiveId]="activeId"
 *   (ItemClicked)="onItemClicked($event)">
 * </mj-left-nav>
 * ```
 *
 * Responsive — at ≤700px the rail becomes an off-canvas drawer (see the feature
 * list above). The consumer should still switch the parent's flex-direction from
 * row → column at the same breakpoint (e.g. `<mj-page-body>` Direction="row" with
 * a `@media` override) so the in-flow section switcher stacks above the content
 * pane rather than competing with it for horizontal space.
 */
@Component({
  selector: 'mj-left-nav',
  standalone: true,
  imports: [CommonModule],
  template: `
    <!-- Mobile-only section switcher (hidden ≥701px via CSS). Shows the active
         section and opens the full rail as an off-canvas drawer on tap. The rail
         itself is too rich (trees, header/footer slots, descriptions, badges) to
         flatten into a dropdown or tab strip, so we surface it as-is in a drawer. -->
    <button
      type="button"
      class="mj-left-nav__switcher"
      [attr.aria-expanded]="MobileNavOpen"
      aria-haspopup="dialog"
      (click)="OpenMobileNav()">
      @if (ActiveTriggerItem?.icon) {
        <i class="mj-left-nav__switcher-icon" [class]="ActiveTriggerItem!.icon" aria-hidden="true"></i>
      }
      <span class="mj-left-nav__switcher-label">{{ ActiveTriggerItem?.label || MobileTitle }}</span>
      <i class="fa-solid fa-bars-staggered mj-left-nav__switcher-hint" aria-hidden="true"></i>
    </button>

    <!-- Scrim behind the mobile drawer (hidden ≥701px / when closed via CSS). -->
    <div class="mj-left-nav__scrim" (click)="CloseMobileNav()" aria-hidden="true"></div>

    <aside
      class="mj-left-nav"
      [id]="NavRegionId"
      [style.width.px]="EffectiveWidth"
      role="navigation"
      [attr.aria-modal]="MobileNavOpen ? true : null">
      <!-- Desktop collapse toggle (opt-in via [Collapsible]) — a compact double-angle chip, NOT a
           hamburger (a lone hamburger row reads as a broken nav item) and NOT a nav-row lookalike.
           The chip is LOCKED in one spot — centred in the collapsed band — in BOTH modes: only the
           glyph flips on toggle, so the user never re-aims (a control that relocates when clicked
           makes the user chase it). « = collapse toward the left edge, » = expand. Hidden ≤700px:
           the mobile drawer is its own affordance and collapsing a drawer is meaningless. -->
      @if (Collapsible) {
        <button
          type="button"
          class="mj-left-nav__collapse-toggle"
          [style.margin-left.px]="CollapseToggleMarginPx"
          [attr.aria-label]="Collapsed ? 'Expand navigation' : 'Collapse navigation'"
          [attr.aria-expanded]="!Collapsed"
          [attr.aria-controls]="NavRegionId"
          [title]="Collapsed ? 'Expand navigation' : 'Collapse navigation'"
          (click)="ToggleCollapsed()">
          <i
            class="fa-solid mj-left-nav__collapse-icon"
            [class.fa-angles-right]="Collapsed"
            [class.fa-angles-left]="!Collapsed"
            aria-hidden="true"></i>
        </button>
        <!-- Wordless hairline between the toggle and the nav content: without a boundary the chip
             reads as a destination. Same height in both modes, so items never shift on toggle. -->
        <div class="mj-left-nav__collapse-divider" aria-hidden="true"></div>
      }

      <!-- Drawer header — only visible on mobile when the rail is a drawer. -->
      <div class="mj-left-nav__drawer-header">
        <span class="mj-left-nav__drawer-title">{{ MobileTitle }}</span>
        <button
          type="button"
          class="mj-left-nav__drawer-close"
          aria-label="Close menu"
          (click)="CloseMobileNav()">
          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
      </div>

      <ng-content select="[header]"></ng-content>

      @for (section of Sections; track $index) {
        @if (section.label) {
          <div class="mj-left-nav__section-label" [class.mj-left-nav__section-label--first]="$first && Collapsible">{{ section.label }}</div>
        }
        @for (item of section.items; track item.id) {
          <!-- hasExpandable goes false while icons-only, collapsing each section to its TOP-LEVEL
               items only — see ShowTreeStructure for why a tree can't survive a 60px rail. -->
          <ng-container
            *ngTemplateOutlet="itemTpl; context: { item: item, depth: 0, hasExpandable: ShowTreeStructure && HasExpandableItems(section.items) }">
          </ng-container>
        }
      }

      <ng-content select="[footer]"></ng-content>
    </aside>

    @if (Resizable && !IsNativelyCollapsed) {
      <div
        class="mj-left-nav__resize-handle"
        [class.mj-left-nav__resize-handle--active]="IsResizing"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize navigation rail"
        [attr.aria-controls]="NavRegionId"
        [attr.aria-valuenow]="EffectiveWidth"
        [attr.aria-valuemin]="MinWidth"
        [attr.aria-valuemax]="MaxWidth"
        tabindex="0"
        title="Drag to resize navigation rail (double-click to reset)"
        (mousedown)="OnResizeMouseDown($event)"
        (dblclick)="OnResizeReset()"
        (keydown)="OnResizeKeydown($event)">
        <div class="mj-left-nav__resize-grip" aria-hidden="true"></div>
      </div>
    }

    <!-- Recursive item template — renders one item plus, when expanded,
         its children indented by depth. The hasExpandable flag is computed
         once per section and threaded through the recursion so leaf nodes
         only reserve a chevron-column placeholder when a sibling actually
         shows a chevron. -->
    <ng-template #itemTpl let-item="item" let-depth="depth" let-hasExpandable="hasExpandable">
      @if (TreeStyle === 'accordion' && hasExpandable && item.children && item.children.length > 0) {
        <!-- Accordion sidebar dropdown: flush-left item with right-aligned down/up chevron,
             and compact indented sub-items directly below when expanded. -->
        <ng-container
          *ngTemplateOutlet="itemBtn; context: { item: item, isSubItem: false, showAccordionCaret: true }">
        </ng-container>
        @if (IsExpanded(item.id)) {
          <div class="mj-left-nav__submenu" [id]="SubmenuId(item)">
            @for (child of item.children; track child.id) {
              <ng-container
                *ngTemplateOutlet="itemBtn; context: { item: child, isSubItem: true, showAccordionCaret: false }">
              </ng-container>
            }
          </div>
        }
      } @else if (TreeStyle === 'tree' && item.children !== undefined && hasExpandable) {
        <!-- Tree row: chevron (when this node has children) or placeholder
             (when a sibling has children but this leaf needs alignment). -->
        <div
          class="mj-left-nav__row"
          [style.padding-left.px]="depth * 14">
          @if (item.children.length > 0) {
            <button
              type="button"
              class="mj-left-nav__chevron"
              [attr.aria-label]="IsExpanded(item.id) ? 'Collapse' : 'Expand'"
              [attr.aria-expanded]="IsExpanded(item.id)"
              (click)="OnItemToggle($event, item)">
              <i class="fa-solid"
                 [class.fa-chevron-down]="IsExpanded(item.id)"
                 [class.fa-chevron-right]="!IsExpanded(item.id)"
                 aria-hidden="true"></i>
            </button>
          } @else {
            <span class="mj-left-nav__chevron-placeholder" aria-hidden="true"></span>
          }
          <ng-container
            *ngTemplateOutlet="itemBtn; context: { item: item, isSubItem: false, showAccordionCaret: false }">
          </ng-container>
        </div>

        @if (item.children.length > 0 && IsExpanded(item.id)) {
          @for (child of item.children; track child.id) {
            <ng-container
              *ngTemplateOutlet="itemTpl; context: { item: child, depth: depth + 1, hasExpandable: hasExpandable }">
            </ng-container>
          }
        }
      } @else {
        <!-- Flat render: item.children is undefined, OR no sibling in this
             section is actually expandable — render the button directly with
             no chevron column reserved. -->
        <ng-container
          *ngTemplateOutlet="itemBtn; context: { item: item, isSubItem: false, showAccordionCaret: false }">
        </ng-container>
      }
    </ng-template>

    <!-- Item button — shared by flat, tree, and accordion rendering paths -->
    <ng-template #itemBtn let-item="item" let-isSubItem="isSubItem" let-showAccordionCaret="showAccordionCaret">
      <button
        type="button"
        class="mj-left-nav__item"
        [class.mj-left-nav__item--active]="IsItemActive(item)"
        [class.mj-left-nav__item--sub]="isSubItem"
        [class.mj-left-nav__item--branch-open]="showAccordionCaret && IsExpanded(item.id)"
        [class.mj-left-nav__item--disabled]="item.disabled"
        [disabled]="item.disabled"
        [attr.aria-current]="AriaCurrentFor(item)"
        [attr.aria-expanded]="showAccordionCaret ? IsExpanded(item.id) : null"
        [attr.aria-controls]="showAccordionCaret ? SubmenuId(item) : null"
        [attr.title]="EffectiveIconOnly ? ItemTooltip(item) : null"
        [attr.aria-label]="EffectiveIconOnly ? ItemTooltip(item) : null"
        (click)="OnItemClick(item)">
        @if (item.icon) {
          <i class="mj-left-nav__icon" [class]="item.icon" aria-hidden="true"></i>
        } @else if (EffectiveIconOnly) {
          <!-- An icon-less item collapses to a button with NOTHING visible in it (the label is the
               only content and it is clipped away) — an invisible-but-clickable row. The icon is
               optional on MJLeftNavItem, so the rail cannot require one; a monogram keeps every item
               identifiable and hittable. Only rendered icons-only: expanded rails are unchanged. -->
          <span class="mj-left-nav__initial" aria-hidden="true">{{ ItemInitial(item) }}</span>
        }
        <span class="mj-left-nav__text">
          <span class="mj-left-nav__label">{{ item.label }}</span>
          @if (item.description && !isSubItem) {
            <span class="mj-left-nav__description">{{ item.description }}</span>
          }
        </span>
        @if (item.badge != null) {
          <span class="mj-left-nav__badge">{{ item.badge }}</span>
        }
        @if (showAccordionCaret && !EffectiveIconOnly) {
          <i class="fa-solid mj-left-nav__accordion-caret"
             [class.fa-chevron-up]="IsExpanded(item.id)"
             [class.fa-chevron-down]="!IsExpanded(item.id)"
             aria-hidden="true"></i>
        }
      </button>
    </ng-template>
  `,
  styles: [`
    :host {
      display: block;
      flex-shrink: 0;
      position: relative;
    }

    .mj-left-nav {
      height: 100%;
      background: var(--mj-bg-surface);
      border-right: 1px solid var(--mj-border-default);
      overflow-y: auto;
      padding: 8px;
      box-sizing: border-box;
    }

    .mj-left-nav__section-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--mj-text-muted);
      padding: 12px 12px 6px;
    }

    .mj-left-nav__section-label:first-child {
      padding-top: 6px;
    }

    .mj-left-nav__item {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 10px 12px;
      width: 100%;
      border: none;
      background: transparent;
      border-radius: 8px;
      cursor: pointer;
      transition: background-color 0.12s ease, color 0.12s ease;
      margin-bottom: 2px;
      font-family: inherit;
      color: var(--mj-text-secondary);
      text-align: left;
    }

    .mj-left-nav__item:hover:not(.mj-left-nav__item--disabled) {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-left-nav__item--active {
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
      color: var(--mj-brand-primary);
    }

    .mj-left-nav__item--active:hover {
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, transparent);
    }

    .mj-left-nav__item--disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .mj-left-nav__icon {
      width: 18px;
      text-align: center;
      font-size: 13px;
      margin-top: 1px;
      flex-shrink: 0;
      color: inherit;
    }

    /* Stand-in glyph for an icon-less item while the rail is icons-only. Same 18px box as
       .mj-left-nav__icon so it sits on the identical optical column — the rail reads as one
       consistent strip whether an item brought an icon or not. */
    .mj-left-nav__initial {
      width: 18px;
      text-align: center;
      font-size: 12px;
      font-weight: 600;
      line-height: 1.2;
      margin-top: 1px;
      flex-shrink: 0;
      color: inherit;
      text-transform: uppercase;
    }

    .mj-left-nav__text {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }

    .mj-left-nav__label {
      font-size: 13px;
      font-weight: 500;
      line-height: 1.2;
    }

    .mj-left-nav__description {
      font-size: 11px;
      color: var(--mj-text-muted);
      margin-top: 3px;
      line-height: 1.3;
    }

    .mj-left-nav__item--active .mj-left-nav__description {
      color: color-mix(in srgb, var(--mj-brand-primary) 70%, var(--mj-text-muted));
    }

    .mj-left-nav__badge {
      margin-left: auto;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
      align-self: center;
    }

    .mj-left-nav__item--active .mj-left-nav__badge {
      background: color-mix(in srgb, var(--mj-brand-primary) 18%, transparent);
      color: var(--mj-brand-primary);
    }

    /* ── Tree rendering ─────────────────────────────────────────────────────
       Used when MJLeftNavItem.children is defined (even as an empty array).
       The row wraps a chevron/placeholder + the item button so they sit on
       one line, and depth-based padding-left is applied to the row (not the
       item) so the chevron aligns with the depth column. */

    .mj-left-nav__row {
      display: flex;
      align-items: stretch;
      gap: 2px;
    }

    .mj-left-nav__row .mj-left-nav__item {
      flex: 1;
      min-width: 0;
    }

    .mj-left-nav__chevron {
      flex-shrink: 0;
      width: 20px;
      height: 32px;
      align-self: center;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: none;
      background: transparent;
      border-radius: 4px;
      cursor: pointer;
      color: var(--mj-text-muted);
      font-size: 10px;
      padding: 0;
      transition: background-color 0.12s ease, color 0.12s ease;
      font-family: inherit;
    }

    .mj-left-nav__chevron:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-left-nav__chevron-placeholder {
      flex-shrink: 0;
      width: 20px;
      display: inline-block;
    }

    /* ── Accordion dropdown rendering (TreeStyle="accordion") ─────────────── */
    .mj-left-nav__accordion-caret {
      margin-left: auto;
      padding-left: 6px;
      font-size: 11px;
      color: var(--mj-text-muted);
      align-self: center;
      flex-shrink: 0;
      transition: color 0.15s ease;
    }

    .mj-left-nav__item:hover .mj-left-nav__accordion-caret,
    .mj-left-nav__item--branch-open .mj-left-nav__accordion-caret {
      color: var(--mj-text-primary);
    }

    .mj-left-nav__submenu {
      display: flex;
      flex-direction: column;
      gap: 2px;
      margin: 2px 0 6px 18px;
      padding-left: 10px;
      border-left: 1px solid var(--mj-border-subtle);
    }

    .mj-left-nav__item--sub {
      padding: 6px 10px;
      gap: 8px;
      border-radius: 6px;
      align-items: center;
    }

    .mj-left-nav__item--sub .mj-left-nav__icon {
      font-size: 12px;
      width: 15px;
      margin-top: 0;
      opacity: 0.8;
    }

    .mj-left-nav__item--sub.mj-left-nav__item--active .mj-left-nav__icon {
      opacity: 1;
    }

    .mj-left-nav__item--sub .mj-left-nav__label {
      font-size: 12.5px;
      font-weight: 500;
    }

    .mj-left-nav__item--sub.mj-left-nav__item--active .mj-left-nav__label {
      font-weight: 600;
    }

    /* ── Desktop collapse (opt-in via [Collapsible]) ──────────────────────────
       The toggle chip + the icons-only collapsed presentation. DESKTOP ONLY: below 701px the rail
       is the off-canvas drawer, which is already dismissable — collapsing it would be nonsense —
       so the toggle hides and the collapsed rules never apply there. Hover-to-peek is deliberately
       NOT part of this feature (removed by ruling 2026-07-30: a rail that expands when the pointer
       grazes it moves the target the user was aiming at). */

    .mj-left-nav__collapse-toggle {
      display: flex;
      align-items: center;
      justify-content: center;
      width: fit-content;
      padding: 8px 10px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--mj-text-muted);
      font-family: inherit;
      cursor: pointer;
      box-sizing: border-box;
      transition: background-color 0.12s ease, color 0.12s ease;
      margin-bottom: 2px;
    }

    .mj-left-nav__collapse-toggle:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-left-nav__collapse-toggle:focus-visible {
      outline: 2px solid var(--mj-border-focus);
      outline-offset: -2px;
    }

    /* 18px box = the same footprint as .mj-left-nav__icon, so the chip sits on the items' optical
       icon column when centred in the collapsed band. Slightly smaller glyph than the nav icons —
       this is a chrome control, not a destination. */
    .mj-left-nav__collapse-icon {
      width: 18px;
      text-align: center;
      font-size: 12px;
      flex-shrink: 0;
    }

    .mj-left-nav__collapse-divider {
      height: 1px;
      margin: 4px 0;
      background: var(--mj-border-default);
    }

    /* ── Desktop resize handle (opt-in via [Resizable]) ───────────────────── */
    .mj-left-nav__resize-handle {
      position: absolute;
      top: 0;
      right: -3px;
      bottom: 0;
      width: 6px;
      cursor: col-resize;
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      z-index: 10;
      transition: background-color 0.15s ease;
    }

    .mj-left-nav__resize-handle:hover,
    .mj-left-nav__resize-handle:focus-visible,
    .mj-left-nav__resize-handle--active {
      background: color-mix(in srgb, var(--mj-brand-primary) 16%, transparent);
    }

    .mj-left-nav__resize-handle:focus-visible {
      outline: 2px solid var(--mj-border-focus);
      outline-offset: -1px;
    }

    .mj-left-nav__resize-grip {
      width: 2px;
      height: 32px;
      border-radius: 1px;
      background: color-mix(in srgb, var(--mj-border-strong) 60%, transparent);
      transition: background-color 0.15s ease;
    }

    .mj-left-nav__resize-handle:hover .mj-left-nav__resize-grip,
    .mj-left-nav__resize-handle:focus-visible .mj-left-nav__resize-grip,
    .mj-left-nav__resize-handle--active .mj-left-nav__resize-grip {
      background: var(--mj-brand-primary);
    }

    @media (max-width: 768px) {
      .mj-left-nav__collapse-toggle,
      .mj-left-nav__collapse-divider,
      .mj-left-nav__resize-handle {
        display: none;
      }
    }

    @media (min-width: 769px) {
      /* ITEM labels are HIDDEN VISUALLY, NOT REMOVED. display:none would drop them from the
         accessibility tree too, leaving every rail button unnamed — an icon-only rail a screen
         reader cannot read. This keeps the name and only takes the pixels. (The tooltips/aria the
         items grow while collapsed come from EffectiveIconOnly.) */
      :host(.mj-left-nav-host--collapsed) .mj-left-nav__text {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: -1px;
        padding: 0;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
        border: 0;
      }

      /* With the text out of flow the icon is the only thing left; centre it in the narrow rail. */
      :host(.mj-left-nav-host--collapsed) .mj-left-nav__item {
        justify-content: center;
        gap: 0;
        margin-inline: auto;
        position: relative;
      }

      /* SECTION labels become a small centred divider line, keeping the label's OWN box (padding +
         height) so the vertical rhythm is IDENTICAL to the expanded rail — the words come back in
         the exact same place on expand. color: transparent hides the glyphs without removing them
         from the a11y tree or changing the box height; overflow clips the transparent glyphs so
         they can never make the narrow rail horizontally scrollable. */
      :host(.mj-left-nav-host--collapsed) .mj-left-nav__section-label {
        position: relative;
        color: transparent;
        overflow: hidden;
      }
      :host(.mj-left-nav-host--collapsed) .mj-left-nav__section-label::after {
        content: '';
        position: absolute;
        left: 50%;
        top: 50%;
        transform: translate(-50%, -50%);
        width: 20px;
        height: 1px;
        background: var(--mj-border-default);
      }

      /* When the collapse row already renders a divider at the top of the rail, suppress
         the first section's collapsed bar so two horizontal lines never stack at the top. */
      :host(.mj-left-nav-host--collapsed) .mj-left-nav__section-label--first {
        height: 0;
        padding: 0;
        margin: 0;
      }
      :host(.mj-left-nav-host--collapsed) .mj-left-nav__section-label--first::after {
        display: none;
      }

      /* No row edge exists in the narrow rail, so the badge docks on the icon's top-right corner
         (the activity-bar idiom) as a compact attention count — presence = action needed. The
         centred icon itself never moves. */
      :host(.mj-left-nav-host--collapsed) .mj-left-nav__badge {
        margin-left: 0;
        align-self: auto;
        position: absolute;
        left: calc(50% + 4px);
        top: 4px;
        min-width: 15px;
        height: 15px;
        padding: 0 4px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 9px;
        line-height: 1;
        white-space: nowrap;
        background: var(--mj-brand-primary);
        color: var(--mj-text-inverse);
      }

      /* Belt-and-braces: a collapsed rail never scrolls sideways. */
      :host(.mj-left-nav-host--collapsed) .mj-left-nav {
        overflow-x: hidden;
      }
    }

    /* ── Mobile drawer pattern (≤768px) ──────────────────────────────────────
       Desktop shows the rail inline. On mobile the rail would otherwise eat the
       top of the screen, so we hide it off-canvas and surface a compact section
       switcher in its place. Tapping the switcher slides the full rail in from
       the left over a scrim — preserving trees, header/footer slots and badges
       (item descriptions hide in the drawer for a tighter list).

       The switcher / scrim / drawer-header are display:none above the
       breakpoint; the rail keeps its desktop layout there. */
    .mj-left-nav__switcher,
    .mj-left-nav__scrim,
    .mj-left-nav__drawer-header {
      display: none;
    }

    @media (max-width: 768px) {
      /* Host collapses to the switcher's footprint; the rail goes out of flow. */
      :host {
        width: 100% !important;
      }

      /* Hide item descriptions in the drawer — the label + icon are enough on a
         narrow sheet; the secondary line just adds clutter. */
      .mj-left-nav__description {
        display: none;
      }

      /* Section switcher — reads as a picker for the current section. */
      .mj-left-nav__switcher {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        padding: 11px 14px;
        border: none;
        border-bottom: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-family: inherit;
        font-size: 14px;
        font-weight: 600;
        text-align: left;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
      }
      .mj-left-nav__switcher:active {
        background: var(--mj-bg-surface-active);
      }
      .mj-left-nav__switcher-icon {
        width: 18px;
        text-align: center;
        font-size: 14px;
        flex-shrink: 0;
        color: var(--mj-brand-primary);
      }
      .mj-left-nav__switcher-label {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-left-nav__switcher-hint {
        flex-shrink: 0;
        font-size: 15px;
        color: var(--mj-text-muted);
      }

      /* Scrim — fades in with the drawer. */
      .mj-left-nav__scrim {
        display: block;
        position: fixed;
        inset: 0;
        background: var(--mj-bg-overlay);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.24s ease;
        z-index: 9998;
      }
      :host(.mj-left-nav-host--open) .mj-left-nav__scrim {
        opacity: 1;
        pointer-events: auto;
      }

      /* Rail becomes a left off-canvas drawer. */
      .mj-left-nav {
        position: fixed;
        top: 0;
        left: 0;
        bottom: 0;
        width: min(320px, 84vw) !important;
        height: 100%;
        max-height: none;
        border-right: 1px solid var(--mj-border-default);
        box-shadow: var(--mj-shadow-lg);
        transform: translateX(-100%);
        transition: transform 0.24s ease;
        z-index: 9999;
        padding-top: 0;
      }
      :host(.mj-left-nav-host--open) .mj-left-nav {
        transform: translateX(0);
      }

      /* Drawer header — sticky title + close button. */
      .mj-left-nav__drawer-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        position: sticky;
        top: 0;
        z-index: 1;
        padding: 14px 12px 10px;
        margin: 0 -8px 4px;
        padding-left: 16px;
        background: var(--mj-bg-surface);
        border-bottom: 1px solid var(--mj-border-subtle);
      }
      .mj-left-nav__drawer-title {
        font-size: 13px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--mj-text-muted);
      }
      .mj-left-nav__drawer-close {
        flex-shrink: 0;
        width: 32px;
        height: 32px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: none;
        background: transparent;
        border-radius: 8px;
        cursor: pointer;
        color: var(--mj-text-secondary);
        font-size: 16px;
        font-family: inherit;
      }
      .mj-left-nav__drawer-close:active {
        background: var(--mj-bg-surface-active);
      }
    }

    @media (max-width: 768px) and (prefers-reduced-motion: reduce) {
      .mj-left-nav,
      .mj-left-nav__scrim {
        transition: none;
      }
    }
  `]
})
export class MJLeftNavComponent implements OnDestroy {
  /** Minimum pixel width allowed when {@link Resizable} is enabled. */
  public static readonly DEFAULT_MIN_WIDTH_PX = 180; // minimum readable desktop rail width for icon + label
  /** Maximum pixel width allowed when {@link Resizable} is enabled. */
  public static readonly DEFAULT_MAX_WIDTH_PX = 420; // maximum desktop rail width so main workspace retains usable space
  /** Default desktop rail width restored on double-click reset. */
  public static readonly DEFAULT_WIDTH_PX = 240; // standard desktop left-nav rail width
  private static readonly KEYBOARD_STEP_PX = 8; // standard arrow-key increment per WAI-ARIA window splitter guidance
  private static readonly KEYBOARD_FAST_STEP_PX = 40; // Shift+arrow increment (5x standard step) for fast keyboard resizing

  /**
   * DOM id of the `<aside>`, so the collapse toggle's `aria-expanded` can name the region it
   * expands via `aria-controls`. Per-instance because a page may host more than one rail.
   */
  public readonly NavRegionId: string = `mj-left-nav-${++navRegionSeq}`;

  /**
   * The sections + items that make up the rail. Sections render top-to-bottom
   * in array order; items inside each section render in array order.
   */
  @Input() Sections: MJLeftNavSection[] = [];

  /**
   * The id of the currently active item. Items matching this id get the
   * active styling and `aria-current="page"`.
   */
  @Input() ActiveId: string | null = null;

  /**
   * Width of the rail in pixels. Defaults to 240. Set to a smaller value
   * (e.g., 200) for denser shells. Only applies to the desktop rail — on mobile
   * the rail becomes a fixed-width off-canvas drawer.
   */
  @Input() Width: number = MJLeftNavComponent.DEFAULT_WIDTH_PX;

  /**
   * Opt-in desktop drag-to-resize handle docked on the right edge of the rail.
   * Hidden automatically when collapsed or on mobile viewports (≤700px).
   */
  @Input() Resizable: boolean = false;

  /** Minimum rail width in pixels when {@link Resizable} is enabled. */
  @Input() MinWidth: number = MJLeftNavComponent.DEFAULT_MIN_WIDTH_PX;

  /** Maximum rail width in pixels when {@link Resizable} is enabled. */
  @Input() MaxWidth: number = MJLeftNavComponent.DEFAULT_MAX_WIDTH_PX;

  /** Default rail width in pixels restored when the user double-clicks the resize handle. */
  @Input() DefaultWidth: number = MJLeftNavComponent.DEFAULT_WIDTH_PX;

  /** Emitted continuously as the user resizes the rail (two-way bindable via `[(Width)]`). */
  @Output() WidthChange = new EventEmitter<number>();

  /** Emitted once when a resize drag finishes, on double-click reset, or on keyboard resize. */
  @Output() WidthChangeEnd = new EventEmitter<number>();

  /** True while the user is actively dragging the resize handle. */
  public IsResizing = false;

  @HostBinding('class.mj-left-nav-host--resizing')
  get isResizingHost(): boolean {
    return this.IsResizing;
  }

  private resizeStartX = 0;
  private resizeStartWidth = MJLeftNavComponent.DEFAULT_WIDTH_PX;
  private boundMouseMove?: (event: MouseEvent) => void;
  private boundMouseUp?: () => void;
  private previousBodyUserSelect: string | null = null;
  private previousBodyCursor: string | null = null;

  /**
   * Set by a consumer that has visually collapsed the rail to an icons-only strip (via `Width` plus
   * its own CSS hiding the labels). When true, each item gains a native `title` tooltip AND an
   * `aria-label` carrying its full text.
   *
   * Why it is opt-in rather than always-on:
   *  - **Tooltip**: with labels visible, a tooltip that just repeats the label is redundant noise on
   *    every hover. Icon-only rails everywhere (VS Code's activity bar, Slack, Linear, Jira, Figma)
   *    show one; expanded rails do not.
   *  - **aria-label**: when the label IS visible it already names the button, and adding an identical
   *    aria-label is at best a no-op. When the consumer's CSS hides `.mj-left-nav__text`, the button's
   *    accessible name goes EMPTY — a screen reader announces "button" with no destination. That is
   *    the hole this closes.
   *
   * Leaving it false reproduces the previous markup exactly, so existing consumers are unaffected.
   */
  @Input() IconOnly: boolean = false;

  /**
   * Opt-in desktop collapse: renders a compact double-angle toggle chip at the top of the rail and,
   * when {@link Collapsed}, presents the rail as an icons-only strip ({@link CollapsedWidth} wide) —
   * labels visually hidden but kept in the a11y tree, section labels folded to divider lines,
   * badges docked on the icon corner, and per-item tooltips/aria auto-enabled.
   *
   * The component owns the PRESENTATION only — the consumer owns the STATE (bind `[(Collapsed)]`
   * and persist it however the app persists preferences), the same split as `ExpandedIds`.
   * Desktop-only: ≤700px the rail is the off-canvas drawer and the toggle hides.
   *
   * Two things to know when the rail's content is richer than a flat icon list:
   *  - **Tree sections fold to their top level while collapsed** (see {@link ShowTreeStructure});
   *    a top-level item stands in as active for an active descendant, and the tree returns intact
   *    on expand. Items with no `icon` render a monogram so they stay visible and hittable.
   *  - **The `[header]` / `[footer]` slots are yours.** The rail can't restyle projected content,
   *    so a wide header (logo lockup + wordmark, a filter box) will overflow a `CollapsedWidth`
   *    strip. Bind the same collapsed flag in the consumer and project a compact variant.
   *
   * Deliberately NOT included: hover-to-peek (auto-expand on pointer hover) — removed by ruling
   * (2026-07-30): a rail that expands when the pointer grazes it moves the target the user was
   * aiming at. Deliberate toggling beats clever hovering.
   */
  @Input() Collapsible: boolean = false;

  /** Whether the rail is currently collapsed to icons. Two-way bindable via `[(Collapsed)]`. */
  @Input() Collapsed: boolean = false;

  /** Emitted when the user clicks the collapse toggle. Consumer updates + persists the state. */
  @Output() CollapsedChange = new EventEmitter<boolean>();

  /**
   * Width of the collapsed icons-only strip. The default 60 is derived from the rail's own
   * numbers — 8+8 container padding, 12+12 item padding, 18px icon, 1px border — so icons stay
   * centred; retune it if those change.
   */
  @Input() CollapsedWidth: number = 60;

  /**
   * True below the 701px breakpoint, where the rail stops being a rail and becomes the off-canvas
   * drawer. Tracked in TS — not just CSS — because collapse is more than styling: it also decides
   * whether tree sections fold and whether items are named by tooltip. The collapsed STYLES are
   * gated to ≥701px, so without this the drawer would keep the collapsed BEHAVIOR while showing
   * full labels: a flattened tree, and a monogram beside the very label it stands in for.
   *
   * Mirrors the matchMedia pattern in `mj-filter-popover` (same package).
   */
  private isMobileViewport: boolean = false;

  private readonly zone = inject(NgZone);
  private readonly cdr = inject(ChangeDetectorRef);

  private readonly mediaQuery: MediaQueryList | null =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 768px)')
      : null;

  // matchMedia 'change' fires OUTSIDE Angular's zone, so re-enter before flipping state the
  // template reads.
  private readonly onMediaChange = (e: MediaQueryListEvent): void => {
    this.zone.run(() => {
      this.isMobileViewport = e.matches;
      this.cdr.markForCheck();
    });
  };

  constructor() {
    if (this.mediaQuery) {
      this.isMobileViewport = this.mediaQuery.matches;
      this.mediaQuery.addEventListener('change', this.onMediaChange);
    }
  }

  ngOnDestroy(): void {
    this.mediaQuery?.removeEventListener('change', this.onMediaChange);
    this.cleanupResizeListeners();
  }

  /**
   * Whether the rail is collapsed *and* in a viewport where collapse means anything. Below 701px
   * the rail is the off-canvas drawer — already dismissable, already showing full labels — so a
   * persisted `Collapsed = true` must not follow the user down there.
   */
  public get IsNativelyCollapsed(): boolean {
    return this.Collapsible && this.Collapsed && !this.isMobileViewport;
  }

  /** The width the rail actually renders at, honoring the collapse and resize bounds. */
  public get EffectiveWidth(): number {
    if (this.IsNativelyCollapsed) {
      return this.CollapsedWidth;
    }
    return this.Resizable ? this.ClampWidth(this.Width) : this.Width;
  }

  /** Clamps a candidate rail width to `[MinWidth, MaxWidth]`, falling back to `DefaultWidth`. */
  public ClampWidth(width: number): number {
    const min = Math.min(this.MinWidth, this.MaxWidth);
    const max = Math.max(this.MinWidth, this.MaxWidth);
    if (!Number.isFinite(width)) {
      return Math.min(max, Math.max(min, Math.round(this.DefaultWidth)));
    }
    return Math.min(max, Math.max(min, Math.round(width)));
  }

  /** Starts a pointer drag on the vertical resize handle. */
  public OnResizeMouseDown(event: MouseEvent): void {
    if (!this.Resizable || this.IsNativelyCollapsed || event.button !== 0) {
      return;
    }
    event.preventDefault();
    (event.currentTarget as HTMLElement | null)?.focus?.();
    this.cleanupResizeListeners();
    this.IsResizing = true;
    this.resizeStartX = event.clientX;
    this.resizeStartWidth = this.EffectiveWidth;

    if (typeof document !== 'undefined' && document.body) {
      this.previousBodyUserSelect = document.body.style.userSelect;
      this.previousBodyCursor = document.body.style.cursor;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';
    }

    this.boundMouseMove = (moveEvent: MouseEvent) => this.onWindowMouseMove(moveEvent);
    this.boundMouseUp = () => this.onWindowMouseUp();
    if (typeof window !== 'undefined') {
      window.addEventListener('mousemove', this.boundMouseMove);
      window.addEventListener('mouseup', this.boundMouseUp);
    }
    this.cdr.markForCheck();
  }

  /** Resets the rail width back to {@link DefaultWidth} (triggered by double-clicking the handle). */
  public OnResizeReset(): void {
    if (!this.Resizable || this.IsNativelyCollapsed) {
      return;
    }
    const resetWidth = this.ClampWidth(this.DefaultWidth);
    this.Width = resetWidth;
    this.WidthChange.emit(resetWidth);
    this.WidthChangeEnd.emit(resetWidth);
    this.cdr.markForCheck();
  }

  /** Keyboard resize support per WAI-ARIA window splitter pattern (ArrowLeft/Right, Home/End). */
  public OnResizeKeydown(event: KeyboardEvent): void {
    if (!this.Resizable || this.IsNativelyCollapsed) {
      return;
    }
    const step = event.shiftKey
      ? MJLeftNavComponent.KEYBOARD_FAST_STEP_PX
      : MJLeftNavComponent.KEYBOARD_STEP_PX;
    let nextWidth: number | null = null;
    if (event.key === 'ArrowLeft') {
      nextWidth = this.ClampWidth(this.EffectiveWidth - step);
    } else if (event.key === 'ArrowRight') {
      nextWidth = this.ClampWidth(this.EffectiveWidth + step);
    } else if (event.key === 'Home') {
      nextWidth = this.ClampWidth(this.MinWidth);
    } else if (event.key === 'End') {
      nextWidth = this.ClampWidth(this.MaxWidth);
    }
    if (nextWidth === null) {
      return;
    }
    event.preventDefault();
    this.Width = nextWidth;
    this.WidthChange.emit(nextWidth);
    this.WidthChangeEnd.emit(nextWidth);
    this.cdr.markForCheck();
  }

  private onWindowMouseMove(event: MouseEvent): void {
    if (!this.IsResizing) {
      return;
    }
    const nextWidth = this.ClampWidth(this.resizeStartWidth + (event.clientX - this.resizeStartX));
    if (nextWidth !== this.Width) {
      this.Width = nextWidth;
      this.WidthChange.emit(nextWidth);
      this.cdr.markForCheck();
    }
  }

  private onWindowMouseUp(): void {
    if (!this.IsResizing) {
      return;
    }
    this.cleanupResizeListeners();
    this.WidthChangeEnd.emit(this.EffectiveWidth);
    this.cdr.markForCheck();
  }

  private cleanupResizeListeners(): void {
    this.IsResizing = false;
    if (typeof window !== 'undefined') {
      if (this.boundMouseMove) {
        window.removeEventListener('mousemove', this.boundMouseMove);
        this.boundMouseMove = undefined;
      }
      if (this.boundMouseUp) {
        window.removeEventListener('mouseup', this.boundMouseUp);
        this.boundMouseUp = undefined;
      }
    }
    if (typeof document !== 'undefined' && document.body) {
      if (this.previousBodyUserSelect !== null) {
        document.body.style.userSelect = this.previousBodyUserSelect;
        this.previousBodyUserSelect = null;
      }
      if (this.previousBodyCursor !== null) {
        document.body.style.cursor = this.previousBodyCursor;
        this.previousBodyCursor = null;
      }
    }
  }

  /**
   * Icon-only presentation is on when the consumer forces it OR the rail is natively collapsed.
   *
   * `IconOnly` is deliberately NOT viewport-gated: that flag means the CONSUMER's own CSS has
   * narrowed the rail, and we can't know which breakpoints they gated it to. Withdrawing the
   * accessible names on their behalf could leave a genuinely icons-only rail unnamed — the exact
   * hole `IconOnly` exists to close. Native collapse is ours to gate; theirs is theirs.
   */
  public get EffectiveIconOnly(): boolean {
    return this.IconOnly || this.IsNativelyCollapsed;
  }

  /**
   * Whether tree structure (chevrons, depth indentation, expanded children) renders at all.
   *
   * An icons-only rail is ~60px wide and shows nothing but a centred glyph per row, which leaves a
   * tree with no way to express itself: the chevron would eat a third of the width and shove the
   * icon off-centre, each depth level would push its icon 14px further right until the rail clipped
   * it, and a child's icon (optional, and usually absent on tree leaves) would say nothing about
   * which branch it belongs to. So while icons-only, each section renders its TOP-LEVEL items only —
   * the same choice every icon rail makes (VS Code's activity bar shows one icon per container and
   * defers the tree to the expanded pane).
   *
   * Nothing is lost on the way back: `ExpandedIds` is consumer-owned and untouched here, so the tree
   * returns exactly as the user left it the moment the rail expands.
   */
  public get ShowTreeStructure(): boolean {
    return !this.EffectiveIconOnly;
  }

  /**
   * Whether an item paints as active. Normally an exact {@link ActiveId} match — but while the tree
   * is suppressed (see {@link ShowTreeStructure}) the active item may be a child that isn't rendered,
   * which would leave the collapsed rail with NOTHING highlighted and no sense of place. In that
   * state a top-level item stands in for its active descendant.
   */
  public IsItemActive(item: MJLeftNavItem): boolean {
    if (item.id === this.ActiveId) return true;
    return this.EffectiveIconOnly && this.hasActiveDescendant(item);
  }

  /**
   * `'page'` for the active item itself; `'true'` for a stand-in ancestor, which is current in the
   * set but is not the page the user is on. Distinguishing them keeps the announcement honest.
   */
  public AriaCurrentFor(item: MJLeftNavItem): 'page' | 'true' | null {
    if (item.id === this.ActiveId) return 'page';
    return this.IsItemActive(item) ? 'true' : null;
  }

  private hasActiveDescendant(item: MJLeftNavItem): boolean {
    if (!this.ActiveId || !item.children?.length) return false;
    return this.findItemById(item.children, this.ActiveId) !== undefined;
  }

  /**
   * Monogram for an icon-less item in an icons-only rail. `Array.from` rather than `charAt` so a
   * label starting with an emoji or an astral character yields that whole character instead of half
   * a surrogate pair. Falls back to a bullet for a blank label so the button is never empty.
   */
  public ItemInitial(item: MJLeftNavItem): string {
    return Array.from(item.label?.trim() ?? '')[0] ?? '•';
  }

  /**
   * Left margin that pins the toggle chip at the collapsed band's centre in BOTH modes, so the
   * chip never relocates on toggle (the user never re-aims). Derived, not magic:
   * (CollapsedWidth − 38px chip)/2 from the rail edge, minus the rail's 8px container padding.
   * 38 = the 18px icon box + 2×10px chip padding.
   */
  public get CollapseToggleMarginPx(): number {
    return Math.max(0, Math.round((this.CollapsedWidth - 38) / 2 - 8));
  }

  /** Reflects the collapsed state onto the host so the collapsed CSS can scope to it. */
  @HostBinding('class.mj-left-nav-host--collapsed')
  get isCollapsedHost(): boolean {
    return this.IsNativelyCollapsed;
  }

  /** Flip + announce. The consumer receives the new value and persists it. */
  public ToggleCollapsed(): void {
    this.Collapsed = !this.Collapsed;
    this.CollapsedChange.emit(this.Collapsed);
  }

  /**
   * The text surfaced as an icon-only item's tooltip / accessible name. Folds in the description and
   * badge because collapsing the rail hides both: the badge survives as an unlabeled corner count,
   * so "Batch approvals (2)" is the only place a hovering user learns what the 2 counts.
   */
  public ItemTooltip(item: MJLeftNavItem): string {
    const parts = [item.label];
    if (item.description) parts.push(`— ${item.description}`);
    if (item.badge != null) parts.push(`(${item.badge})`);
    return parts.join(' ');
  }

  /**
   * Label shown on the mobile drawer header and used as the switcher fallback
   * label when no item is active. Defaults to `'Menu'`. Set to something
   * domain-specific (e.g. `'Sections'`, `'Test Suites'`) for clearer context.
   */
  @Input() MobileTitle: string = 'Menu';

  /**
   * Ids of currently-expanded tree items. Items whose id appears here render
   * with a down-chevron and their `children` are visible; items not in this
   * list render with a right-chevron and their children stay collapsed.
   * Consumer owns the state — toggle in response to `(ItemToggled)`.
   *
   * Only applies to items where `children !== undefined`; flat items ignore it.
   */
  @Input() ExpandedIds: string[] = [];

  /**
   * Visual presentation for items with `children`:
   * - `'tree'` (default): left-side expand chevron with depth indentation (file/suite trees).
   * - `'accordion'`: flush-left parent items with a right-aligned down/up chevron and compact
   *   indented submenu items directly below when expanded.
   */
  @Input() TreeStyle: 'tree' | 'accordion' = 'tree';

  /**
   * Emitted when a non-disabled item is clicked.
   */
  @Output() ItemClicked = new EventEmitter<MJLeftNavItem>();

  /**
   * Emitted when a tree item's chevron is clicked. Consumer should toggle
   * the item's id in / out of `ExpandedIds`. Does NOT also fire `ItemClicked`.
   */
  @Output() ItemToggled = new EventEmitter<MJLeftNavItem>();

  /**
   * Whether the mobile off-canvas drawer is open. Component-owned, transient UI
   * state — no effect above the 700px breakpoint where the rail is always inline.
   */
  public MobileNavOpen = false;

  /** Reflects {@link MobileNavOpen} onto the host so CSS can drive the drawer. */
  @HostBinding('class.mj-left-nav-host--open')
  get isMobileNavOpen(): boolean {
    return this.MobileNavOpen;
  }

  OpenMobileNav(): void {
    this.MobileNavOpen = true;
  }

  CloseMobileNav(): void {
    this.MobileNavOpen = false;
  }

  /** Escape closes the mobile drawer. No-op when it's already closed. */
  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.MobileNavOpen) {
      this.MobileNavOpen = false;
    }
  }

  OnItemClick(item: MJLeftNavItem): void {
    if (item.disabled) return;
    if (this.TreeStyle === 'accordion' && this.ShowTreeStructure && item.children && item.children.length > 0) {
      // Accordion parents expand/collapse in place, keep the mobile drawer open, and follow
      // the ItemToggled contract so all consumers can manage ExpandedIds uniformly.
      this.ItemToggled.emit(item);
      return;
    }
    // Selecting a leaf dismisses the mobile drawer; harmless on desktop.
    this.MobileNavOpen = false;
    this.ItemClicked.emit(item);
  }

  /** Stable DOM id for an accordion parent's submenu, referenced by aria-controls. */
  public SubmenuId(item: MJLeftNavItem): string {
    const safeId = item.id.replace(/[^a-zA-Z0-9_-]/g, '-');
    return `${this.NavRegionId}-submenu-${safeId}`;
  }

  OnItemToggle(event: Event, item: MJLeftNavItem): void {
    event.stopPropagation();
    // Expanding/collapsing a tree branch keeps the drawer open.
    this.ItemToggled.emit(item);
  }

  /**
   * The item matching {@link ActiveId} (searched recursively through trees),
   * used to label the mobile section switcher with the current section's icon
   * and label. Returns `undefined` when nothing is active.
   */
  get ActiveTriggerItem(): MJLeftNavItem | undefined {
    if (!this.ActiveId) return undefined;
    return this.findItemById(this.Sections.flatMap((s) => s.items), this.ActiveId);
  }

  private findItemById(items: MJLeftNavItem[], id: string): MJLeftNavItem | undefined {
    for (const item of items) {
      if (item.id === id) return item;
      if (item.children?.length) {
        const found = this.findItemById(item.children, id);
        if (found) return found;
      }
    }
    return undefined;
  }

  IsExpanded(id: string): boolean {
    return this.ExpandedIds.indexOf(id) >= 0;
  }

  /**
   * Whether any top-level item in this section actually has children to expand.
   * The template calls this once per section; the result is threaded through
   * the recursive itemTpl so leaf nodes only reserve a chevron-column
   * placeholder when a sibling will actually render a chevron.
   *
   * Top-level check is sufficient — if a deeply-nested item has children, its
   * parent's `children.length > 0` already qualifies the section as expandable.
   */
  HasExpandableItems(items: MJLeftNavItem[]): boolean {
    for (const item of items) {
      if (item.children && item.children.length > 0) return true;
    }
    return false;
  }
}
