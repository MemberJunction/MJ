import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnDestroy,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { UUIDsEqual } from '@memberjunction/global';
import { COMPACT_SUBMENU_BREAKPOINT_PX, MenuAnchor, MenuAnchorOf, NextMenuFocusIndex, PlaceMenu, PlaceSubmenu } from './home-menus';
import { FilterSwitcherDashboards, HomeSwitcherDashboard } from './home-pinned-dashboards';

/** Width of the standard button/title switcher menu, in pixels. Keep in step with `.switcher-menu`. */
const SWITCHER_MENU_WIDTH = 300;

/** Width of the primary Home gear options menu on desktop, in pixels. Keep in step with `.gear-menu`. */
const GEAR_MENU_WIDTH = 256;

/** Preferred width of the rich 2-column icon-tile Switch Dashboard flyout on desktop, in pixels. */
const GEAR_SUBMENU_WIDE_WIDTH = 540;

/** Preferred width of the inline drill-in panel on tablet/mobile when Switch Dashboard is active. */
const GEAR_COMPACT_DRILLIN_WIDTH = 440;

/** Grace delay (ms) before closing the desktop flyout submenu when pointer moves diagonally toward it. */
const SUBMENU_CLOSE_DELAY_MS = 180;

/** True when `target` is `container` or a node inside it. */
function isInside(container: Element | undefined, target: EventTarget | null): boolean {
  return !!container && target instanceof Node && container.contains(target);
}

/**
 * The Dashboards switcher & Home gear menu:
 * - `Look="button"`: the classic Pinned header "Dashboards" button (menu right-aligned).
 * - `Look="title"`: the active dashboard title in the dashboard editor view (menu left-aligned).
 * - `Look="gear"`: the whisper-quiet single gear icon on Card Grid Home, opening a compact menu with:
 *   - `Switch Dashboard` -> rich responsive visual icon-tile picker (wide 2-column flyout on desktop,
 *     inline drill-in panel with a Back button on tablet/mobile so it never overflows or clips).
 *   - `Edit Dashboard` (when viewing an editable dashboard in-place), `Customize Home` (when on Default Home),
 *     and `Open in Dashboards` (when viewing another dashboard).
 *   - `New dashboard` and `Manage pins`.
 */
@Component({
  standalone: false,
  selector: 'mj-home-dashboard-switcher',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (Look === 'title') {
      @switch (HeadingLevel) {
        @case (1) { <h1 class="switcher-heading"><ng-container [ngTemplateOutlet]="titleTrigger"></ng-container></h1> }
        @case (2) { <h2 class="switcher-heading"><ng-container [ngTemplateOutlet]="titleTrigger"></ng-container></h2> }
        @default { <ng-container [ngTemplateOutlet]="titleTrigger"></ng-container> }
      }
    } @else if (Look === 'gear') {
      <button #trigger type="button" mjButton Variant="flat" Size="sm"
        class="home-gear-btn"
        [class.home-gear-btn--open]="IsOpen"
        [class.has-overrides]="HasCustomizations"
        [title]="Tooltip"
        [attr.aria-label]="Tooltip"
        aria-haspopup="menu"
        [attr.aria-expanded]="IsOpen"
        (click)="Toggle()">
        <span class="gear-icon-wrap" aria-hidden="true">
          <i class="fa-solid fa-gear"></i>
          @if (HasCustomizations) {
            <span class="gear-active-dot"></span>
          }
        </span>
        @if (HasCustomizations && CustomizationCount > 0) {
          <span class="gear-count-pill">{{ CustomizationCount }}</span>
        }
      </button>
    } @else {
      <button #trigger type="button" mjButton Variant="secondary" Size="sm" class="switcher-button"
        aria-haspopup="dialog" [attr.aria-expanded]="IsOpen" (click)="Toggle()">
        <i class="fa-solid fa-gauge-high" aria-hidden="true"></i>
        <span class="switcher-label">{{ Label }}</span>
        <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
      </button>
    }

    @if (IsOpen && Look !== 'gear') {
      <div #menu class="switcher-menu" role="dialog" [attr.aria-label]="HasOtherDashboards ? 'Dashboards' : 'Pinned dashboards'"
        [style.left.px]="MenuLeft" [style.top.px]="MenuTop" [style.max-height.px]="MenuMaxHeight" (keydown)="OnMenuKeydown($event)">
        <mj-page-search Icon="fa-solid fa-magnifying-glass"
          [Placeholder]="SearchPlaceholder"
          [AriaLabel]="SearchPlaceholder"
          [Value]="Query" (ValueChange)="Query = $event"></mj-page-search>
        <div class="switcher-list">
          <button type="button" class="switcher-item switcher-home" [class.current]="!CurrentId"
            [attr.aria-current]="!CurrentId ? 'true' : null" (click)="Choose(null)">
            <i class="fa-solid fa-house" aria-hidden="true"></i><span class="switcher-item-name">Home</span>
            @if (!CurrentId) { <i class="fa-solid fa-check switcher-check" aria-hidden="true"></i> }
          </button>
          <div class="switcher-divider" role="separator"></div>
          @if (ShowSectionHeaders && FilteredDashboards.length > 0) {
            <div class="switcher-section-label">Pinned</div>
          }
          @for (d of FilteredDashboards; track d.ID) {
            <button type="button" class="switcher-item switcher-dashboard" [class.current]="IsCurrent(d)"
              [attr.aria-current]="IsCurrent(d) ? 'true' : null" (click)="Choose(d.ID)">
              <i class="fa-solid fa-gauge-high" aria-hidden="true"></i><span class="switcher-item-name">{{ d.Name }}</span>
              @if (IsCurrent(d)) { <i class="fa-solid fa-check switcher-check" aria-hidden="true"></i> }
            </button>
          }
          @if (FilteredOtherDashboards.length > 0) {
            @if (FilteredDashboards.length > 0) {
              <div class="switcher-divider" role="separator"></div>
            }
            @if (ShowSectionHeaders) {
              <div class="switcher-section-label">{{ FilteredDashboards.length > 0 ? 'All Dashboards' : 'Dashboards' }}</div>
            }
            @for (d of FilteredOtherDashboards; track d.ID) {
              <button type="button" class="switcher-item switcher-other-dashboard" [class.current]="IsCurrent(d)"
                [attr.aria-current]="IsCurrent(d) ? 'true' : null" (click)="Choose(d.ID)">
                <i class="fa-solid fa-table-columns" aria-hidden="true"></i><span class="switcher-item-name">{{ d.Name }}</span>
                @if (IsCurrent(d)) { <i class="fa-solid fa-check switcher-check" aria-hidden="true"></i> }
              </button>
            }
          }
          @if (FilteredDashboards.length === 0 && FilteredOtherDashboards.length === 0) {
            <div class="switcher-empty">{{ EmptyListMessage }}</div>
          }
        </div>
        <div class="switcher-divider" role="separator"></div>
        <button type="button" class="switcher-item switcher-new" (click)="ChooseNew()">
          <i class="fa-solid fa-plus" aria-hidden="true"></i><span class="switcher-item-name">New dashboard</span>
        </button>
        <button type="button" class="switcher-item switcher-manage" (click)="ChooseManagePins()">
          <i class="fa-solid fa-thumbtack" aria-hidden="true"></i><span class="switcher-item-name">Manage pins</span>
        </button>
      </div>
    }

    @if (IsOpen && Look === 'gear') {
      <div #menu class="gear-menu" [class.gear-menu--drillin]="IsCompactDrillInActive"
        [attr.role]="IsCompactDrillInActive ? 'dialog' : 'menu'"
        [attr.aria-label]="IsCompactDrillInActive ? 'Switch dashboard' : 'Home options'"
        [style.left.px]="MenuLeft" [style.top.px]="MenuTop" [style.width.px]="MenuWidth" [style.max-height.px]="MenuMaxHeight"
        (keydown)="IsCompactDrillInActive ? OnSubmenuKeydown($event) : OnGearMenuKeydown($event)">
        @if (!IsCompactDrillInActive) {
          <button #submenuTrigger type="button" role="menuitem" class="switcher-item gear-switch-dashboard"
            [class.submenu-active]="SubmenuOpen"
            aria-haspopup="dialog" [attr.aria-expanded]="SubmenuOpen"
            (mouseenter)="OnSwitchRowMouseEnter()" (mouseleave)="ScheduleSubmenuClose()"
            (click)="ToggleSubmenuFromClick($event)">
            <i class="fa-solid fa-table-cells-large" aria-hidden="true"></i>
            <span class="switcher-item-name">Switch Dashboard</span>
            @if (TotalDashboardCount > 0) {
              <span class="gear-submenu-count">{{ TotalDashboardCount }}</span>
            }
            <i class="fa-solid fa-chevron-right gear-submenu-chevron" aria-hidden="true"></i>
          </button>
          @if (CanEditDashboard) {
            <button type="button" role="menuitem" class="switcher-item gear-edit-dashboard"
              (mouseenter)="ScheduleSubmenuClose()" (click)="ChooseEditDashboard()">
              <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
              <span class="switcher-item-name">Edit Dashboard</span>
            </button>
          }
          @if (CanCustomize) {
            <button type="button" role="menuitem" class="switcher-item gear-customize"
              (mouseenter)="ScheduleSubmenuClose()" (click)="ChooseCustomize()">
              <i class="fa-solid fa-sliders" aria-hidden="true"></i>
              <span class="switcher-item-name">Customize Home</span>
            </button>
          }
          @if (ShowOpenInDashboards) {
            <button type="button" role="menuitem" class="switcher-item gear-open-dashboards"
              (mouseenter)="ScheduleSubmenuClose()" (click)="ChooseOpenInDashboards()">
              <i class="fa-solid fa-up-right-from-square" aria-hidden="true"></i>
              <span class="switcher-item-name">Open in Dashboards</span>
            </button>
          }
          <div class="switcher-divider" role="separator"></div>
          <button type="button" role="menuitem" class="switcher-item switcher-new"
            (mouseenter)="ScheduleSubmenuClose()" (click)="ChooseNew()">
            <i class="fa-solid fa-plus" aria-hidden="true"></i>
            <span class="switcher-item-name">New dashboard</span>
          </button>
          <button type="button" role="menuitem" class="switcher-item switcher-manage"
            (mouseenter)="ScheduleSubmenuClose()" (click)="ChooseManagePins()">
            <i class="fa-solid fa-thumbtack" aria-hidden="true"></i>
            <span class="switcher-item-name">Manage pins</span>
          </button>
        } @else {
          <!-- Compact / Mobile inline drill-in panel (no overflowing side flyout!) -->
          <div class="gear-drillin-header">
            <button type="button" class="gear-drillin-back" aria-label="Back to Home options" (click)="CloseSubmenu(true)">
              <i class="fa-solid fa-arrow-left" aria-hidden="true"></i>
              <span>Back</span>
            </button>
            <span class="gear-drillin-title">Switch Dashboard</span>
          </div>
          <div #submenu class="gear-submenu-inline">
            <ng-container [ngTemplateOutlet]="richTileDashboardPicker"></ng-container>
          </div>
        }
      </div>

      @if (SubmenuOpen && !IsCompactViewport) {
        <div #submenu class="switcher-menu gear-submenu"
          [class.gear-submenu--wide]="SubmenuWidth >= 440"
          role="dialog" aria-label="Switch dashboard"
          [style.left.px]="SubmenuLeft" [style.top.px]="SubmenuTop"
          [style.width.px]="SubmenuWidth" [style.max-height.px]="SubmenuMaxHeight"
          (mouseenter)="CancelSubmenuClose()" (mouseleave)="ScheduleSubmenuClose()"
          (keydown)="OnSubmenuKeydown($event)">
          <ng-container [ngTemplateOutlet]="richTileDashboardPicker"></ng-container>
        </div>
      }
    }

    <!-- Rich visual icon-tile dashboard gallery for Home's Switch Dashboard submenu (desktop flyout & mobile drill-in) -->
    <ng-template #richTileDashboardPicker>
      <div class="tile-picker-search">
        <mj-page-search Icon="fa-solid fa-magnifying-glass"
          [Placeholder]="SearchPlaceholder"
          [AriaLabel]="SearchPlaceholder"
          [Value]="Query" (ValueChange)="Query = $event"></mj-page-search>
      </div>
      <div class="tile-picker-scroll">
        <!-- Default Home featured tile -->
        <button type="button" class="switcher-item tile-card tile-card--home switcher-home"
          [class.current]="!CurrentId"
          [attr.aria-current]="!CurrentId ? 'true' : null"
          (click)="Choose(null)">
          <span class="tile-icon tile-icon--brand" aria-hidden="true">
            <i class="fa-solid fa-house"></i>
          </span>
          <span class="tile-body">
            <span class="switcher-item-name tile-title">Default Home</span>
            <span class="tile-subtitle">Pinned shortcuts, apps &amp; notifications</span>
          </span>
          @if (!CurrentId) {
            <span class="tile-active-badge" aria-hidden="true"><i class="fa-solid fa-check"></i></span>
          }
        </button>

        @if (FilteredDashboards.length > 0) {
          <div class="tile-section-header">
            <span class="switcher-section-label">Pinned</span>
            <span class="tile-section-count">{{ FilteredDashboards.length }}</span>
          </div>
          <div class="tile-grid">
            @for (d of FilteredDashboards; track d.ID; let i = $index) {
              <button type="button" class="switcher-item tile-card switcher-dashboard"
                [class.current]="IsCurrent(d)"
                [attr.aria-current]="IsCurrent(d) ? 'true' : null"
                (click)="Choose(d.ID)">
                <span class="tile-icon" [class]="'tile-icon ' + TileToneClass(i)" aria-hidden="true">
                  <i [class]="d.Icon || 'fa-solid fa-gauge-high'"></i>
                </span>
                <span class="tile-body">
                  <span class="switcher-item-name tile-title">{{ d.Name }}</span>
                  <span class="tile-subtitle">{{ TileSubtitle(d) }}</span>
                </span>
                @if (IsCurrent(d)) {
                  <span class="tile-active-badge" aria-hidden="true"><i class="fa-solid fa-check"></i></span>
                }
              </button>
            }
          </div>
        }

        @if (FilteredOtherDashboards.length > 0) {
          <div class="tile-section-header">
            <span class="switcher-section-label">{{ FilteredDashboards.length > 0 ? 'All Dashboards' : 'Dashboards' }}</span>
            <span class="tile-section-count">{{ FilteredOtherDashboards.length }}</span>
          </div>
          <div class="tile-grid">
            @for (d of FilteredOtherDashboards; track d.ID; let i = $index) {
              <button type="button" class="switcher-item tile-card switcher-other-dashboard"
                [class.current]="IsCurrent(d)"
                [attr.aria-current]="IsCurrent(d) ? 'true' : null"
                (click)="Choose(d.ID)">
                <span class="tile-icon" [class]="'tile-icon ' + TileToneClass(i + FilteredDashboards.length)" aria-hidden="true">
                  <i [class]="d.Icon || 'fa-solid fa-table-columns'"></i>
                </span>
                <span class="tile-body">
                  <span class="switcher-item-name tile-title">{{ d.Name }}</span>
                  <span class="tile-subtitle">{{ TileSubtitle(d) }}</span>
                </span>
                @if (IsCurrent(d)) {
                  <span class="tile-active-badge" aria-hidden="true"><i class="fa-solid fa-check"></i></span>
                }
              </button>
            }
          </div>
        }

        @if (FilteredDashboards.length === 0 && FilteredOtherDashboards.length === 0) {
          <div class="switcher-empty">{{ EmptyListMessage }}</div>
        }
      </div>
    </ng-template>

    <!-- The title look's trigger; HeadingLevel puts it, and not the menu, in a heading -->
    <ng-template #titleTrigger>
      <button #trigger type="button" class="switcher-title" aria-haspopup="dialog" [attr.aria-expanded]="IsOpen" (click)="Toggle()">
        <span class="switcher-title-text">{{ Label }}</span>
        <i class="fa-solid fa-chevron-down switcher-chevron" aria-hidden="true"></i>
      </button>
    </ng-template>
  `,
  styles: [`
    :host { display: inline-flex; min-width: 0; max-width: 100%; }
    .switcher-heading { display: flex; min-width: 0; max-width: 100%; margin: 0; font: inherit; }
    /* Shifted with left, not a negative margin: a negative margin makes the heading narrower than the name */
    .switcher-title {
      display: inline-flex; align-items: center; gap: var(--mj-space-3); max-width: 100%;
      position: relative; left: calc(-1 * var(--mj-space-2)); padding: var(--mj-space-1) var(--mj-space-2);
      border: 0; border-radius: var(--mj-radius-md); background: transparent; color: var(--mj-text-primary);
      font: inherit; font-size: var(--mj-text-lg); font-weight: var(--mj-font-bold); letter-spacing: var(--mj-tracking-tight);
      cursor: pointer;
    }
    .switcher-title:hover { background: var(--mj-bg-surface-hover); }
    .switcher-title:focus-visible { outline: none; box-shadow: var(--mj-focus-ring); }
    .switcher-title-text { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .switcher-chevron { font-size: 11px; color: var(--mj-text-muted); }

    /* Whisper-quiet single gear icon trigger on Card Grid Home */
    .home-gear-btn {
      min-width: 34px; height: 34px; padding: 0 var(--mj-space-2); gap: var(--mj-space-1);
      border-radius: var(--mj-radius-md); color: var(--mj-text-muted);
    }
    .home-gear-btn:hover,
    .home-gear-btn--open { color: var(--mj-text-primary); background: var(--mj-bg-surface-hover); }
    .gear-icon-wrap { position: relative; display: inline-flex; align-items: center; justify-content: center; }
    .gear-icon-wrap > i { font-size: 15px; }
    .gear-active-dot {
      position: absolute; top: -2px; right: -3px; width: 6px; height: 6px; border-radius: 50%;
      background: var(--mj-brand-primary);
    }
    .gear-count-pill {
      display: inline-flex; align-items: center; justify-content: center;
      min-width: 16px; height: 16px; padding: 0 4px; border-radius: 999px;
      font-size: 10px; font-weight: var(--mj-font-semibold);
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, transparent);
      color: var(--mj-brand-primary);
    }

    .switcher-menu,
    .gear-menu {
      position: fixed; z-index: 10001; overflow-y: auto; padding: 6px;
      background: var(--mj-bg-surface-elevated); border: 1px solid var(--mj-border-default);
      border-radius: var(--mj-radius-lg); box-shadow: var(--mj-shadow-lg);
      animation: switcher-in var(--mj-transition-fast);
      box-sizing: border-box;
    }
    .switcher-menu { width: 300px; }
    .gear-menu { width: 256px; }
    .gear-menu--drillin { padding: 10px; }
    .gear-submenu { z-index: 10002; padding: 12px; display: flex; flex-direction: column; overflow: hidden; }
    @keyframes switcher-in { from { opacity: 0; transform: translateY(-2px); } to { opacity: 1; transform: translateY(0); } }
    .switcher-menu mj-page-search,
    .gear-menu mj-page-search { display: flex; width: 100%; min-width: 0; }
    .switcher-list { max-height: 360px; overflow: auto; margin-top: 6px; }
    .switcher-section-label {
      padding: 6px 10px 4px; text-align: left;
      font-size: 11px; font-weight: var(--mj-font-semibold); letter-spacing: 0.05em;
      text-transform: uppercase; color: var(--mj-text-muted);
    }
    .switcher-item {
      display: flex; align-items: center; gap: var(--mj-space-3); width: 100%; padding: 8px 10px;
      border: 0; border-radius: var(--mj-radius-sm); background: transparent;
      font: inherit; font-size: var(--mj-text-sm); color: var(--mj-text-primary); text-align: left; cursor: pointer;
    }
    .switcher-item:hover,
    .switcher-item.submenu-active { background: var(--mj-bg-surface-hover); }
    .switcher-item:focus-visible {
      outline: none; background: var(--mj-bg-surface-hover);
      box-shadow: inset 0 0 0 var(--mj-ring-width) var(--mj-focus-ring-color);
    }
    .switcher-item > i:first-child { width: 14px; text-align: center; font-size: 12px; color: var(--mj-text-muted); }
    .switcher-item-name { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .switcher-item.current { color: var(--mj-brand-primary); font-weight: var(--mj-font-semibold); }
    .switcher-item.current > i { color: var(--mj-brand-primary); }
    .switcher-check { margin-left: auto; font-size: 12px; }
    .gear-submenu-count {
      font-size: 11px; font-weight: var(--mj-font-semibold); color: var(--mj-text-muted);
      background: var(--mj-bg-surface-sunken); padding: 1px 7px; border-radius: 999px;
    }
    .gear-submenu-chevron { font-size: 10px; color: var(--mj-text-muted); }
    .switcher-divider { height: 1px; margin: 6px 4px; background: var(--mj-border-default); }
    .switcher-empty { padding: 14px 10px; font-size: var(--mj-text-xs); color: var(--mj-text-muted); text-align: center; }

    /* Compact / Mobile Drill-In Header */
    .gear-drillin-header {
      display: flex; align-items: center; gap: var(--mj-space-2);
      padding: 2px 2px 10px; margin-bottom: 8px;
      border-bottom: 1px solid var(--mj-border-subtle);
    }
    .gear-drillin-back {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 5px 10px; border: 0; border-radius: var(--mj-radius-sm);
      background: var(--mj-bg-surface-sunken); color: var(--mj-text-primary);
      font: inherit; font-size: var(--mj-text-xs); font-weight: var(--mj-font-semibold);
      cursor: pointer;
    }
    .gear-drillin-back:hover { background: var(--mj-bg-surface-hover); }
    .gear-drillin-back:focus-visible { outline: none; box-shadow: var(--mj-focus-ring); }
    .gear-drillin-title {
      font-size: var(--mj-text-sm); font-weight: var(--mj-font-semibold); color: var(--mj-text-primary);
    }
    .gear-submenu-inline { display: flex; flex-direction: column; min-height: 0; }

    /* Visual Icon-Tile Dashboard Picker */
    .tile-picker-search { flex-shrink: 0; margin-bottom: 10px; }
    .tile-picker-scroll {
      overflow-y: auto; max-height: 460px; padding-right: 2px;
      display: flex; flex-direction: column; gap: 8px;
    }
    .tile-section-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 4px 2px 0;
    }
    .tile-section-header .switcher-section-label { padding: 0; }
    .tile-section-count {
      font-size: 11px; font-weight: var(--mj-font-medium); color: var(--mj-text-muted);
    }
    .tile-grid {
      display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px;
    }
    .gear-submenu--wide .tile-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .tile-card {
      position: relative; display: flex; align-items: flex-start; gap: 10px;
      width: 100%; padding: 10px 11px; min-height: 54px;
      border: 1px solid var(--mj-border-subtle); border-radius: var(--mj-radius-md);
      background: var(--mj-bg-surface);
      text-align: left; cursor: pointer;
      transition: border-color var(--mj-transition-fast), background var(--mj-transition-fast), box-shadow var(--mj-transition-fast);
    }
    .tile-card:hover {
      background: var(--mj-bg-surface-hover);
      border-color: var(--mj-border-strong);
      box-shadow: var(--mj-shadow-sm);
    }
    .tile-card:focus-visible {
      outline: none;
      border-color: var(--mj-border-focus);
      box-shadow: var(--mj-focus-ring);
    }
    .tile-card.current {
      border-color: color-mix(in srgb, var(--mj-brand-primary) 55%, var(--mj-border-default));
      background: color-mix(in srgb, var(--mj-brand-primary) 7%, var(--mj-bg-surface));
    }
    .tile-card--home { min-height: 50px; }
    .tile-icon {
      flex: 0 0 34px; width: 34px; height: 34px; border-radius: var(--mj-radius-md);
      display: inline-flex; align-items: center; justify-content: center;
      font-size: 14px; margin-top: 1px;
    }
    .tile-icon--brand {
      background: color-mix(in srgb, var(--mj-brand-primary) 13%, transparent);
      color: var(--mj-brand-primary);
    }
    .tile-icon--info {
      background: color-mix(in srgb, var(--mj-status-info) 14%, transparent);
      color: var(--mj-status-info);
    }
    .tile-icon--success {
      background: color-mix(in srgb, var(--mj-status-success) 14%, transparent);
      color: var(--mj-status-success);
    }
    .tile-icon--violet {
      background: color-mix(in srgb, var(--mj-text-violet) 14%, transparent);
      color: var(--mj-text-violet);
    }
    .tile-icon--warning {
      background: color-mix(in srgb, var(--mj-status-warning) 14%, transparent);
      color: var(--mj-status-warning);
    }
    .tile-body {
      flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px;
    }
    .tile-title {
      flex: none; white-space: normal; word-break: break-word;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
      font-size: 13px; font-weight: var(--mj-font-semibold); line-height: 1.3;
      color: var(--mj-text-primary);
    }
    .tile-card.current .tile-title { color: var(--mj-brand-primary); }
    .tile-subtitle {
      font-size: 11px; line-height: 1.3; color: var(--mj-text-muted);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .tile-active-badge {
      flex: 0 0 20px; width: 20px; height: 20px; border-radius: 999px;
      display: inline-flex; align-items: center; justify-content: center;
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, transparent);
      color: var(--mj-brand-primary); font-size: 10px; align-self: center;
    }

    @media (max-width: 480px) {
      .switcher-label {
        position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
        overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;
      }
      .tile-picker-scroll { max-height: 60vh; }
    }
    @media (prefers-reduced-motion: reduce) {
      .switcher-menu,
      .gear-menu,
      .tile-card { animation: none; transition: none; }
    }
  `],
})
export class HomeDashboardSwitcherComponent implements OnDestroy {
  /** The pinned dashboards, in pin order. */
  @Input() Dashboards: HomeSwitcherDashboard[] = [];
  /** Additional accessible dashboards the user can open in Home that are not pinned. */
  @Input() OtherDashboards: HomeSwitcherDashboard[] = [];
  /** The dashboard Home shows, or null on Default Home. */
  @Input() CurrentId: string | null = null;
  /** 'button': Pinned header button. 'title': active dashboard title. 'gear': quiet Card Grid Home options gear. */
  @Input() Look: 'button' | 'title' | 'gear' = 'button';
  /** The trigger text: "Dashboards" for the button, the dashboard name for the title. */
  @Input() Label = 'Dashboards';
  /** 'right' lines the menu up with the trigger's right edge; 'left' with its left edge. */
  @Input() Align: 'left' | 'right' = 'right';
  /**
   * For the title look: 1 or 2 puts the trigger in an h1 or h2, with no margin or font of its own, and the menu stays
   * outside the heading. Null puts it in no heading. The button and gear looks ignore it.
   */
  @Input() HeadingLevel: 1 | 2 | null = null;
  /** For Look="gear": shows the subtle active dot when the user has personal Home customizations. */
  @Input() HasCustomizations = false;
  /** For Look="gear": count of active personal Home customizations shown beside the gear icon. */
  @Input() CustomizationCount = 0;
  /** For Look="gear": accessible tooltip and aria-label for the gear trigger button. */
  @Input() Tooltip = 'Home options';
  /** For Look="gear": shows Customize Home option (true on Default Home). */
  @Input() CanCustomize = true;
  /** For Look="gear": shows Edit Dashboard option (true when viewing an editable dashboard in-place on Home). */
  @Input() CanEditDashboard = false;
  /** For Look="gear": shows Open in Dashboards option (true when viewing a non-default dashboard in Home). */
  @Input() ShowOpenInDashboards = false;
  /** Emits the dashboard the user picks, or null for Default Home. */
  @Output() Pick = new EventEmitter<string | null>();
  /** Emits when the user picks New dashboard. */
  @Output() New = new EventEmitter<void>();
  /** Emits when the user picks Manage pins. */
  @Output() ManagePins = new EventEmitter<void>();
  /** Emits when the user picks Customize Home from the gear menu. */
  @Output() Customize = new EventEmitter<void>();
  /** Emits when the user picks Edit Dashboard from the gear menu. */
  @Output() EditDashboard = new EventEmitter<void>();
  /** Emits when the user picks Open in Dashboards from the gear menu. */
  @Output() OpenInDashboards = new EventEmitter<void>();

  /** True while the menu shows. */
  public IsOpen = false;
  /** True while the gear menu's "Switch Dashboard" picker shows (desktop flyout or mobile drill-in). */
  public SubmenuOpen = false;
  /** The text in the filter box. */
  public Query = '';
  /** The menu's left edge, in viewport pixels. */
  public MenuLeft = 0;
  /** The menu's top edge, in viewport pixels. */
  public MenuTop = 0;
  /** The menu's width, in viewport pixels (used for responsive gear menu & mobile drill-in). */
  public MenuWidth = GEAR_MENU_WIDTH;
  /** The menu's max height in pixels: the room on its side of the trigger. Null while the menu is measured. */
  public MenuMaxHeight: number | null = null;
  /** The desktop flyout submenu's left edge, in viewport pixels. */
  public SubmenuLeft = 0;
  /** The desktop flyout submenu's top edge, in viewport pixels. */
  public SubmenuTop = 0;
  /** The desktop flyout submenu's clamped width, in viewport pixels. */
  public SubmenuWidth = GEAR_SUBMENU_WIDE_WIDTH;
  /** The desktop flyout submenu's max height in pixels. Null while the submenu is measured. */
  public SubmenuMaxHeight: number | null = null;

  @ViewChild('trigger') private trigger?: ElementRef<HTMLButtonElement>;
  @ViewChild('menu') private menu?: ElementRef<HTMLElement>;
  @ViewChild('submenuTrigger') private submenuTrigger?: ElementRef<HTMLButtonElement>;
  @ViewChild('submenu') private submenu?: ElementRef<HTMLElement>;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly cdr = inject(ChangeDetectorRef);
  /** The window's width when the menu opened. A resize that keeps it, such as an on-screen keyboard opening, keeps the menu open. */
  private openWidth = 0;
  private submenuCloseTimer: ReturnType<typeof setTimeout> | null = null;

  private static readonly TILE_TONES = [
    'tile-icon--brand',
    'tile-icon--success',
    'tile-icon--info',
    'tile-icon--violet',
    'tile-icon--warning',
  ] as const;

  /**
   * Closes the menu on a click outside the switcher. It listens in the capture phase, so a click whose target stops
   * it still counts.
   */
  private readonly onDocumentClick = (event: MouseEvent): void => {
    if (!isInside(this.host.nativeElement, event.target)) {
      this.Close();
    }
  };

  /** Closes the menu when the page scrolls under it. A scroll inside the menu or submenu keeps it open. */
  private readonly onScroll = (event: Event): void => {
    if (!isInside(this.menu?.nativeElement, event.target) && !isInside(this.submenu?.nativeElement, event.target)) {
      this.Close();
    }
  };

  /** True on narrow / mobile viewports where side-by-side flyouts switch to clean inline drill-in mode. */
  public get IsCompactViewport(): boolean {
    return window.innerWidth < COMPACT_SUBMENU_BREAKPOINT_PX;
  }

  /** True when the gear menu is currently showing the compact/mobile inline Switch Dashboard view. */
  public get IsCompactDrillInActive(): boolean {
    return this.Look === 'gear' && this.SubmenuOpen && this.IsCompactViewport;
  }

  /** True when the switcher includes additional accessible dashboards beyond pinned ones. */
  public get HasOtherDashboards(): boolean {
    return this.OtherDashboards.length > 0;
  }

  /** Total count of switchable dashboards (pinned + other accessible). */
  public get TotalDashboardCount(): number {
    return this.Dashboards.length + this.OtherDashboards.length;
  }

  /** True when section headers ("Pinned" / "All Dashboards") should separate pinned from other accessible dashboards. */
  public get ShowSectionHeaders(): boolean {
    return this.HasOtherDashboards;
  }

  /** Search box placeholder and aria-label. */
  public get SearchPlaceholder(): string {
    return this.Look === 'gear' || this.HasOtherDashboards ? 'Find a dashboard' : 'Find a pinned dashboard';
  }

  /** Empty-list message when no dashboards match or none are available. */
  public get EmptyListMessage(): string {
    if (this.Look === 'gear' || this.HasOtherDashboards) {
      return this.Query.trim() ? 'No dashboard matches.' : 'No dashboards available yet.';
    }
    return this.Query.trim() ? 'No pinned dashboard matches.' : 'No pinned dashboards yet.';
  }

  /** The pinned dashboards whose name matches the filter box. */
  public get FilteredDashboards(): HomeSwitcherDashboard[] {
    return FilterSwitcherDashboards(this.Dashboards, this.Query);
  }

  /** The additional accessible dashboards whose name matches the filter box. */
  public get FilteredOtherDashboards(): HomeSwitcherDashboard[] {
    return FilterSwitcherDashboards(this.OtherDashboards, this.Query);
  }

  /** Semantic accent tone class for an icon tile in the visual dashboard picker. */
  public TileToneClass(index: number): string {
    const tones = HomeDashboardSwitcherComponent.TILE_TONES;
    return tones[index % tones.length];
  }

  /** Concise subtitle line for a visual dashboard tile. */
  public TileSubtitle(dashboard: HomeSwitcherDashboard): string {
    if (dashboard.Description) return dashboard.Description;
    return dashboard.LayoutMode === 'golden-layout' ? 'Multi-pane workbench' : 'Card grid dashboard';
  }

  /** True for the dashboard Home shows. */
  public IsCurrent(dashboard: HomeSwitcherDashboard): boolean {
    return UUIDsEqual(dashboard.ID, this.CurrentId);
  }

  /** Opens the menu when it is closed, and closes it when it is open. */
  public Toggle(): void {
    if (this.IsOpen) {
      this.Close();
    } else {
      this.Open();
    }
  }

  /** Opens the menu under the trigger, inside the viewport. */
  public Open(): void {
    const trigger = this.trigger?.nativeElement;
    if (!trigger) return;
    const anchor = MenuAnchorOf(trigger);
    this.Query = '';
    this.IsOpen = true;
    this.SubmenuOpen = false;
    this.CancelSubmenuClose();
    this.openWidth = window.innerWidth;
    this.placeMenu(anchor, 0);
    // Render the menu with no max height to measure its full height, then place it again with that height
    this.MenuMaxHeight = null;
    this.cdr.detectChanges();
    this.placeMenu(anchor, this.menu?.nativeElement.offsetHeight ?? 0);
    this.cdr.detectChanges();
    if (this.Look === 'gear') {
      const firstRow = this.menu?.nativeElement.querySelector<HTMLElement>('button.switcher-item');
      firstRow?.focus({ preventScroll: true });
    } else {
      const filter = this.host.nativeElement.querySelector<HTMLInputElement>('.switcher-menu mj-page-search input');
      filter?.focus({ preventScroll: true });
    }
    document.addEventListener('click', this.onDocumentClick, true);
    document.addEventListener('scroll', this.onScroll, true);
  }

  /** Closes the menu (and any open submenu). `returnFocus` puts focus back on the trigger (Escape). */
  public Close(returnFocus = false): void {
    if (!this.IsOpen) return;
    this.CancelSubmenuClose();
    this.SubmenuOpen = false;
    this.IsOpen = false;
    this.stopWatchingPage();
    this.cdr.markForCheck();
    if (returnFocus) {
      this.trigger?.nativeElement.focus();
    }
  }

  /** Hovering "Switch Dashboard" opens the wide flyout only on desktop viewports; mobile uses tap drill-in. */
  public OnSwitchRowMouseEnter(): void {
    if (!this.IsCompactViewport) {
      this.OpenSubmenu(false);
    }
  }

  /** Opens the Switch Dashboard picker (wide flyout on desktop, inline drill-in panel on tablet/mobile). */
  public OpenSubmenu(focusFilter = false): void {
    this.CancelSubmenuClose();
    const triggerEl = this.trigger?.nativeElement;
    const rowEl = this.submenuTrigger?.nativeElement;
    const parentEl = this.menu?.nativeElement;
    if (!parentEl) return;

    const wasOpen = this.SubmenuOpen;
    if (!wasOpen) {
      this.Query = '';
      this.SubmenuOpen = true;
      if (this.IsCompactViewport) {
        if (triggerEl) {
          const anchor = MenuAnchorOf(triggerEl);
          this.MenuMaxHeight = null;
          this.placeMenu(anchor, 0);
          this.cdr.detectChanges();
          this.placeMenu(anchor, this.menu?.nativeElement.offsetHeight ?? 0);
          this.cdr.detectChanges();
        }
      } else if (rowEl) {
        this.SubmenuMaxHeight = null;
        this.placeSubmenu(MenuAnchorOf(rowEl), MenuAnchorOf(parentEl), 0);
        this.cdr.detectChanges();
        this.placeSubmenu(MenuAnchorOf(rowEl), MenuAnchorOf(parentEl), this.submenu?.nativeElement.offsetHeight ?? 0);
        this.cdr.detectChanges();
      }
    }

    if (focusFilter) {
      const container = this.IsCompactViewport ? this.menu?.nativeElement : this.submenu?.nativeElement;
      const filter = container?.querySelector<HTMLInputElement>('mj-page-search input');
      filter?.focus({ preventScroll: true });
    }
  }

  /** Closes the Switch Dashboard picker, optionally returning focus to the "Switch Dashboard" row. */
  public CloseSubmenu(returnFocus = false): void {
    this.CancelSubmenuClose();
    if (!this.SubmenuOpen) return;
    const wasCompact = this.IsCompactViewport;
    this.SubmenuOpen = false;
    if (wasCompact && this.trigger?.nativeElement) {
      const anchor = MenuAnchorOf(this.trigger.nativeElement);
      this.MenuMaxHeight = null;
      this.placeMenu(anchor, 0);
      this.cdr.detectChanges();
      this.placeMenu(anchor, this.menu?.nativeElement.offsetHeight ?? 0);
    }
    this.cdr.detectChanges();
    if (returnFocus) {
      this.submenuTrigger?.nativeElement.focus();
    }
  }

  /** Opens or focuses the Switch Dashboard picker when the user clicks "Switch Dashboard". */
  public ToggleSubmenuFromClick(event: MouseEvent): void {
    event.stopPropagation();
    if (this.SubmenuOpen) {
      const container = this.IsCompactViewport ? this.menu?.nativeElement : this.submenu?.nativeElement;
      const filter = container?.querySelector<HTMLInputElement>('mj-page-search input');
      filter?.focus({ preventScroll: true });
    } else {
      this.OpenSubmenu(true);
    }
  }

  /** Schedules closing the desktop flyout after a short grace period so diagonal pointer travel works smoothly. */
  public ScheduleSubmenuClose(): void {
    if (!this.SubmenuOpen || this.IsCompactViewport) return;
    this.CancelSubmenuClose();
    this.submenuCloseTimer = setTimeout(() => {
      this.submenuCloseTimer = null;
      this.CloseSubmenu(false);
    }, SUBMENU_CLOSE_DELAY_MS);
  }

  /** Cancels any pending hover-close timer for the flyout submenu. */
  public CancelSubmenuClose(): void {
    if (this.submenuCloseTimer !== null) {
      clearTimeout(this.submenuCloseTimer);
      this.submenuCloseTimer = null;
    }
  }

  /** Closes the menu and emits the picked dashboard, or null for Default Home. */
  public Choose(dashboardId: string | null): void {
    this.Close();
    this.Pick.emit(dashboardId);
  }

  /** Closes the menu and emits Customize. */
  public ChooseCustomize(): void {
    this.Close();
    this.Customize.emit();
  }

  /** Closes the menu and emits EditDashboard. */
  public ChooseEditDashboard(): void {
    this.Close();
    this.EditDashboard.emit();
  }

  /** Closes the menu and emits OpenInDashboards. */
  public ChooseOpenInDashboards(): void {
    this.Close();
    this.OpenInDashboards.emit();
  }

  /** Closes the menu and emits New. */
  public ChooseNew(): void {
    this.Close();
    this.New.emit();
  }

  /** Closes the menu and emits ManagePins. */
  public ChooseManagePins(): void {
    this.Close();
    this.ManagePins.emit();
  }

  /**
   * Keys in the standard switcher menu: Escape closes it and puts focus back on the trigger. ArrowDown and ArrowUp
   * move from the filter box to the first or last row and between the rows; Home and End move between the rows.
   */
  public OnMenuKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.Close(true);
      return;
    }
    const rows = Array.from(this.menu?.nativeElement.querySelectorAll<HTMLElement>('button.switcher-item') ?? []);
    const next = NextMenuFocusIndex(event.key, rows.findIndex(row => row === document.activeElement), rows.length);
    if (next !== null) {
      event.preventDefault();
      rows[next].focus();
    }
  }

  /** Keyboard navigation for the primary Home gear menu. */
  public OnGearMenuKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.Close(true);
      return;
    }
    if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && document.activeElement === this.submenuTrigger?.nativeElement) {
      event.preventDefault();
      this.OpenSubmenu(true);
      return;
    }
    const rows = Array.from(this.menu?.nativeElement.querySelectorAll<HTMLElement>('button.switcher-item') ?? []);
    const next = NextMenuFocusIndex(event.key, rows.findIndex(row => row === document.activeElement), rows.length);
    if (next !== null) {
      event.preventDefault();
      rows[next].focus();
    }
  }

  /** Keyboard navigation inside the Switch Dashboard picker (both desktop flyout and mobile drill-in). */
  public OnSubmenuKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.CloseSubmenu(true);
      return;
    }
    const isInInput = document.activeElement instanceof HTMLInputElement;
    if (event.key === 'ArrowLeft' && !isInInput) {
      event.preventDefault();
      this.CloseSubmenu(true);
      return;
    }
    const container = this.IsCompactViewport ? this.menu?.nativeElement : this.submenu?.nativeElement;
    const rows = Array.from(container?.querySelectorAll<HTMLElement>('button.switcher-item') ?? []);
    const next = NextMenuFocusIndex(event.key, rows.findIndex(row => row === document.activeElement), rows.length);
    if (next !== null) {
      event.preventDefault();
      rows[next].focus();
    }
  }

  /** Closes the menu when focus moves to an element outside the switcher, as Tab does past the last row. */
  @HostListener('focusout', ['$event'])
  public OnFocusOut(event: FocusEvent): void {
    if (this.IsOpen && event.relatedTarget instanceof Node && !isInside(this.host.nativeElement, event.relatedTarget)) {
      this.Close();
    }
  }

  /**
   * Closes the menu when the window's width differs from its width at open. A resize of the height only, such as an
   * on-screen keyboard opening for the filter box, keeps the menu open.
   */
  @HostListener('window:resize')
  public OnWindowResize(): void {
    if (window.innerWidth !== this.openWidth) {
      this.Close();
    }
  }

  ngOnDestroy(): void {
    this.CancelSubmenuClose();
    this.stopWatchingPage();
  }

  /**
   * Places the menu next to the trigger, lined up by Align, and limits its height to the room on that side. A height
   * of 0 places it below the trigger.
   */
  private placeMenu(anchor: MenuAnchor, height: number): void {
    const viewport = { Width: window.innerWidth, Height: window.innerHeight };
    const preferredWidth = this.Look === 'gear'
      ? (this.IsCompactDrillInActive ? GEAR_COMPACT_DRILLIN_WIDTH : GEAR_MENU_WIDTH)
      : SWITCHER_MENU_WIDTH;
    const place = PlaceMenu(anchor, preferredWidth, height, this.Align, viewport);
    this.MenuLeft = place.Left;
    this.MenuTop = place.Top;
    this.MenuWidth = place.Width ?? preferredWidth;
    this.MenuMaxHeight = place.MaxHeight;
  }

  /** Places the desktop Switch Dashboard icon-tile flyout beside the parent gear menu inside viewport bounds. */
  private placeSubmenu(rowAnchor: MenuAnchor, parentMenuAnchor: MenuAnchor, height: number): void {
    const viewport = { Width: window.innerWidth, Height: window.innerHeight };
    const place = PlaceSubmenu(rowAnchor, parentMenuAnchor, GEAR_SUBMENU_WIDE_WIDTH, height, viewport);
    this.SubmenuLeft = place.Left;
    this.SubmenuTop = place.Top;
    this.SubmenuWidth = place.Width ?? GEAR_SUBMENU_WIDE_WIDTH;
    this.SubmenuMaxHeight = place.MaxHeight;
  }

  /** Removes the page click and scroll listeners the open menu uses. */
  private stopWatchingPage(): void {
    document.removeEventListener('click', this.onDocumentClick, true);
    document.removeEventListener('scroll', this.onScroll, true);
  }
}
