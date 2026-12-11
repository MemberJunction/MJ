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
import { MenuAnchor, MenuAnchorOf, NextMenuFocusIndex, PlaceMenu, PlaceSubmenu } from './home-menus';
import { FilterSwitcherDashboards, HomeSwitcherDashboard } from './home-pinned-dashboards';

/** Width of the dashboard switcher menu / flyout submenu, in pixels. Keep in step with `.switcher-menu`. */
const SWITCHER_MENU_WIDTH = 300;

/** Width of the primary Home gear options menu, in pixels. Keep in step with `.gear-menu`. */
const GEAR_MENU_WIDTH = 260;

/** Grace delay (ms) before closing the Switch Dashboard flyout submenu when pointer moves toward it. */
const SUBMENU_CLOSE_DELAY_MS = 160;

/** True when `target` is `container` or a node inside it. */
function isInside(container: Element | undefined, target: EventTarget | null): boolean {
  return !!container && target instanceof Node && container.contains(target);
}

/**
 * The Dashboards switcher & Home gear menu:
 * - `Look="button"`: the classic Pinned header "Dashboards" button (menu right-aligned).
 * - `Look="title"`: the active dashboard title in the dashboard view (menu left-aligned, optional HeadingLevel).
 * - `Look="gear"`: the whisper-quiet single gear icon on Card Grid Home, opening a compact menu with
 *   Customize Home, a "Switch Dashboard" flyout submenu (Home + Pinned + all accessible dashboards),
 *   New dashboard, and Manage pins.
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
        <ng-container [ngTemplateOutlet]="dashboardListPanel"></ng-container>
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
      <div #menu class="gear-menu" role="menu" aria-label="Home options"
        [style.left.px]="MenuLeft" [style.top.px]="MenuTop" [style.max-height.px]="MenuMaxHeight" (keydown)="OnGearMenuKeydown($event)">
        <button type="button" role="menuitem" class="switcher-item gear-customize"
          (mouseenter)="ScheduleSubmenuClose()" (click)="ChooseCustomize()">
          <i class="fa-solid fa-sliders" aria-hidden="true"></i>
          <span class="switcher-item-name">Customize Home</span>
        </button>
        <button #submenuTrigger type="button" role="menuitem" class="switcher-item gear-switch-dashboard"
          [class.submenu-active]="SubmenuOpen"
          aria-haspopup="dialog" [attr.aria-expanded]="SubmenuOpen"
          (mouseenter)="OpenSubmenu(false)" (mouseleave)="ScheduleSubmenuClose()"
          (click)="ToggleSubmenuFromClick($event)">
          <i class="fa-solid fa-gauge-high" aria-hidden="true"></i>
          <span class="switcher-item-name">Switch Dashboard</span>
          @if (TotalDashboardCount > 0) {
            <span class="gear-submenu-count">{{ TotalDashboardCount }}</span>
          }
          <i class="fa-solid fa-chevron-right gear-submenu-chevron" aria-hidden="true"></i>
        </button>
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
      </div>

      @if (SubmenuOpen) {
        <div #submenu class="switcher-menu gear-submenu" role="dialog" aria-label="Switch dashboard"
          [style.left.px]="SubmenuLeft" [style.top.px]="SubmenuTop" [style.max-height.px]="SubmenuMaxHeight"
          (mouseenter)="CancelSubmenuClose()" (mouseleave)="ScheduleSubmenuClose()"
          (keydown)="OnSubmenuKeydown($event)">
          <ng-container [ngTemplateOutlet]="dashboardListPanel"></ng-container>
        </div>
      }
    }

    <!-- Shared searchable dashboard list used by both the standard switcher and the gear flyout submenu -->
    <ng-template #dashboardListPanel>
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
      border-radius: var(--mj-radius-md); box-shadow: var(--mj-shadow-lg);
      animation: switcher-in var(--mj-transition-fast);
    }
    .switcher-menu { width: 300px; }
    .gear-menu { width: 260px; }
    .gear-submenu { z-index: 10002; }
    @keyframes switcher-in { from { opacity: 0; } to { opacity: 1; } }
    .switcher-menu mj-page-search { display: flex; width: 100%; min-width: 0; }
    .switcher-list { max-height: 380px; overflow: auto; margin-top: 6px; }
    .switcher-section-label {
      padding: 6px 10px 4px; text-align: left;
      font-size: 11px; font-weight: var(--mj-font-semibold); letter-spacing: 0.04em;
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
    .switcher-item.current i { color: var(--mj-brand-primary); }
    .switcher-check { margin-left: auto; font-size: 12px; }
    .gear-submenu-count {
      font-size: 11px; font-weight: var(--mj-font-medium); color: var(--mj-text-muted);
      background: var(--mj-bg-surface-sunken); padding: 1px 6px; border-radius: 999px;
    }
    .gear-submenu-chevron { font-size: 10px; color: var(--mj-text-muted); }
    .switcher-divider { height: 1px; margin: 6px 4px; background: var(--mj-border-default); }
    .switcher-empty { padding: 8px 10px; font-size: var(--mj-text-xs); color: var(--mj-text-muted); }
    @media (max-width: 480px) {
      .switcher-label {
        position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
        overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .switcher-menu,
      .gear-menu { animation: none; }
    }
  `],
})
export class HomeDashboardSwitcherComponent implements OnDestroy {
  /** The pinned dashboards, in pin order. */
  @Input() Dashboards: HomeSwitcherDashboard[] = [];
  /** Additional accessible dashboards the user can open in Home that are not pinned. */
  @Input() OtherDashboards: HomeSwitcherDashboard[] = [];
  /** The dashboard Home shows, or null on the overview. */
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
  /** Emits the dashboard the user picks, or null for Home. */
  @Output() Pick = new EventEmitter<string | null>();
  /** Emits when the user picks New dashboard. */
  @Output() New = new EventEmitter<void>();
  /** Emits when the user picks Manage pins. */
  @Output() ManagePins = new EventEmitter<void>();
  /** Emits when the user picks Customize Home from the gear menu. */
  @Output() Customize = new EventEmitter<void>();

  /** True while the menu shows. */
  public IsOpen = false;
  /** True while the gear menu's "Switch Dashboard" flyout submenu shows. */
  public SubmenuOpen = false;
  /** The text in the filter box. */
  public Query = '';
  /** The menu's left edge, in viewport pixels. */
  public MenuLeft = 0;
  /** The menu's top edge, in viewport pixels. */
  public MenuTop = 0;
  /** The menu's max height in pixels: the room on its side of the trigger. Null while the menu is measured. */
  public MenuMaxHeight: number | null = null;
  /** The flyout submenu's left edge, in viewport pixels. */
  public SubmenuLeft = 0;
  /** The flyout submenu's top edge, in viewport pixels. */
  public SubmenuTop = 0;
  /** The flyout submenu's max height in pixels. Null while the submenu is measured. */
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

  /** Opens the Switch Dashboard flyout submenu beside the gear menu. */
  public OpenSubmenu(focusFilter = false): void {
    this.CancelSubmenuClose();
    const rowEl = this.submenuTrigger?.nativeElement;
    const parentEl = this.menu?.nativeElement;
    if (!rowEl || !parentEl) return;

    const wasOpen = this.SubmenuOpen;
    if (!wasOpen) {
      this.Query = '';
      this.SubmenuOpen = true;
      this.SubmenuMaxHeight = null;
      this.placeSubmenu(MenuAnchorOf(rowEl), MenuAnchorOf(parentEl), 0);
      this.cdr.detectChanges();
      this.placeSubmenu(MenuAnchorOf(rowEl), MenuAnchorOf(parentEl), this.submenu?.nativeElement.offsetHeight ?? 0);
      this.cdr.detectChanges();
    }

    if (focusFilter) {
      const filter = this.submenu?.nativeElement.querySelector<HTMLInputElement>('mj-page-search input');
      filter?.focus({ preventScroll: true });
    }
  }

  /** Closes the flyout submenu, optionally returning focus to the "Switch Dashboard" row. */
  public CloseSubmenu(returnFocus = false): void {
    this.CancelSubmenuClose();
    if (!this.SubmenuOpen) return;
    this.SubmenuOpen = false;
    this.cdr.markForCheck();
    if (returnFocus) {
      this.submenuTrigger?.nativeElement.focus();
    }
  }

  /** Toggles or focuses the flyout submenu when the user clicks "Switch Dashboard". */
  public ToggleSubmenuFromClick(event: MouseEvent): void {
    event.stopPropagation();
    if (this.SubmenuOpen) {
      const filter = this.submenu?.nativeElement.querySelector<HTMLInputElement>('mj-page-search input');
      filter?.focus({ preventScroll: true });
    } else {
      this.OpenSubmenu(true);
    }
  }

  /** Schedules closing the submenu after a short grace period so diagonal pointer travel works smoothly. */
  public ScheduleSubmenuClose(): void {
    if (!this.SubmenuOpen) return;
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

  /** Closes the menu and emits the picked dashboard, or null for Home. */
  public Choose(dashboardId: string | null): void {
    this.Close();
    this.Pick.emit(dashboardId);
  }

  /** Closes the menu and emits Customize. */
  public ChooseCustomize(): void {
    this.Close();
    this.Customize.emit();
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

  /** Keyboard navigation inside the gear menu's Switch Dashboard flyout submenu. */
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
    const rows = Array.from(this.submenu?.nativeElement.querySelectorAll<HTMLElement>('button.switcher-item') ?? []);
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
    const width = this.Look === 'gear' ? GEAR_MENU_WIDTH : SWITCHER_MENU_WIDTH;
    const place = PlaceMenu(anchor, width, height, this.Align, viewport);
    this.MenuLeft = place.Left;
    this.MenuTop = place.Top;
    this.MenuMaxHeight = place.MaxHeight;
  }

  /** Places the Switch Dashboard flyout submenu beside the parent gear menu inside viewport bounds. */
  private placeSubmenu(rowAnchor: MenuAnchor, parentMenuAnchor: MenuAnchor, height: number): void {
    const viewport = { Width: window.innerWidth, Height: window.innerHeight };
    const place = PlaceSubmenu(rowAnchor, parentMenuAnchor, SWITCHER_MENU_WIDTH, height, viewport);
    this.SubmenuLeft = place.Left;
    this.SubmenuTop = place.Top;
    this.SubmenuMaxHeight = place.MaxHeight;
  }

  /** Removes the page click and scroll listeners the open menu uses. */
  private stopWatchingPage(): void {
    document.removeEventListener('click', this.onDocumentClick, true);
    document.removeEventListener('scroll', this.onScroll, true);
  }
}
