import { Component, Input, Output, EventEmitter, ViewChild, ElementRef, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { ApplicationManager, BaseApplication } from '@memberjunction/ng-base-application';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UserAppConfigContentComponent } from '@memberjunction/ng-explorer-settings/user-settings.module';
import { UUIDsEqual, NormalizeUUID } from '@memberjunction/global';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { Subject, takeUntil } from 'rxjs';

/** UserInfoEngine setting key holding the recently-switched-to apps */
const RECENT_APPS_KEY = 'mj.shell.recentApps.v1';
/** UserInfoEngine setting key for the launcher's All-apps sort preference */
const LAUNCHER_SORT_KEY = 'mj.shell.launcherSort.v1';
/** How many recent entries to persist (display shows fewer) */
const RECENT_STORE_MAX = 8;
/** How many recent cards to display */
const RECENT_DISPLAY_MAX = 3;
/** 'auto' style: below this many apps the compact anchored panel is used */
const COMPACT_AUTO_THRESHOLD = 8;
/** Compact mode: the filter input appears only at or above this many apps */
const COMPACT_FILTER_THRESHOLD = 10;

/**
 * Presentation style for the app switcher, resolved from the
 * `Shell.AppSwitcher.Style` instance-config key:
 * - 'launcher': always the centered card launcher
 * - 'compact': always the anchored compact panel (dropdown-like)
 * - 'auto' (default): compact below {@link COMPACT_AUTO_THRESHOLD} apps
 */
export type AppSwitcherStyle = 'launcher' | 'compact' | 'auto';

interface RecentAppEntry {
  id: string;
  ts: number;
}

/**
 * App switcher in the header: the trigger shows the active app's identity
 * glyph; activating it opens a centered launcher overlay — a filterable grid
 * of app cards (identity glyph + name + Description summary), with the user's
 * most recently used apps surfaced first.
 *
 * Rendering model: the panel is a native <dialog> opened with showModal(),
 * so it lives in the browser's TOP LAYER — above every stacking context in
 * the app (the shell header's z-index:500 context, chat FAB, toasts). The
 * modal state also makes the rest of the document inert (focus cannot
 * escape) and the browser restores focus to the trigger on close.
 *
 * Accessibility model: every app card is a real focusable control (via
 * mjClickable), so Tab walks filter → close → cards → Configure, and
 * Enter/Space activate the focused card. Arrow keys are the fast path:
 * ArrowDown from the filter focuses the first card; arrows move between
 * cards; ArrowUp from the first card returns to the filter. Escape layers:
 * discard-bar → config view → filter → close. Exiting the config view with
 * unsaved changes shows an inline discard bar (a body-appended confirm
 * dialog would be inert/beneath the top layer).
 */
@Component({
  standalone: false,
  selector: 'mj-app-switcher',
  templateUrl: './app-switcher.component.html',
  styleUrls: ['./app-switcher.component.css']
})
export class AppSwitcherComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  @Input() ActiveApp: BaseApplication | null = null;

  /** @deprecated Use {@link ActiveApp}. */
  @Input() set activeApp(value: BaseApplication | null) {
    this.ActiveApp = value;
  }
  /** @deprecated Use {@link ActiveApp}. */
  get activeApp(): BaseApplication | null {
    return this.ActiveApp;
  }
  @Input() IsViewingSystemTab = false;

  /** @deprecated Use {@link IsViewingSystemTab}. */
  @Input() set isViewingSystemTab(value: AppSwitcherComponent['IsViewingSystemTab']) {
    this.IsViewingSystemTab = value;
  }
  /** @deprecated Use {@link IsViewingSystemTab}. */
  get isViewingSystemTab(): AppSwitcherComponent['IsViewingSystemTab'] {
    return this.IsViewingSystemTab;
  }
  /** ID of the app currently being loaded (shows loading indicator) */
  @Input() LoadingAppId: string | null = null;

  /** @deprecated Use {@link LoadingAppId}. */
  @Input() set loadingAppId(value: string | null) {
    this.LoadingAppId = value;
  }
  /** @deprecated Use {@link LoadingAppId}. */
  get loadingAppId(): string | null {
    return this.LoadingAppId;
  }
  /** Presentation style (from Shell.AppSwitcher.Style instance config) */
  @Input() SwitcherStyle: AppSwitcherStyle = 'auto';
  /** Controls visibility of the "Configure…" button in the launcher footer. */
  @Input() ShowConfigure = true;
  @Output() AppSelected = new EventEmitter<string>();

  /**
   * @deprecated Use {@link AppSelected}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (appSelected) keeps working. Must stay AFTER AppSelected: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() appSelected = this.AppSelected;

  @ViewChild('filterInput') private filterInputRef?: ElementRef<HTMLInputElement>;
  @ViewChild('trigger') private triggerRef?: ElementRef<HTMLElement>;
  @ViewChild('panel') private panelRef?: ElementRef<HTMLDialogElement>;
  @ViewChild(UserAppConfigContentComponent) private configContent?: UserAppConfigContentComponent;

  ShowDropdown = false;

  /** @deprecated Use {@link ShowDropdown}. */
  get showDropdown() {
    return this.ShowDropdown;
  }
  /** @deprecated Use {@link ShowDropdown}. */
  set showDropdown(value) {
    this.ShowDropdown = value;
  }
  /** When true, the launcher body shows the app-configuration view instead of the card grid */
  public ConfigMode = false;
  /** Pending action awaiting the inline unsaved-changes discard bar ('exit' = back to grid, 'close' = close launcher) */
  public PendingDiscard: 'exit' | 'close' | null = null;
  /** True when the panel renders as the compact anchored dropdown (few apps) */
  public CompactMode = false;
  /** All-apps sort: the user's configured order ('custom') or A–Z ('alpha').
   *  Per-user preference, persisted via UserInfoEngine. */
  public SortMode: 'custom' | 'alpha' = 'custom';
  /** Anchor position for the compact panel (px, from the trigger's rect) */
  public AnchorLeft = 0;
  public AnchorTop = 0;

  /** Live filter text — matches app names AND Description summaries */
  public FilterText = '';

  private recentEntries: RecentAppEntry[] = [];

  constructor(private appManager: ApplicationManager, private cdr: ChangeDetectorRef) {
    super();
  }

  /**
   * UserInfoEngine scoped to this component's provider (multi-provider rule:
   * never reach for the global singleton in per-provider code paths). For the
   * default single-provider shell this resolves to the already-loaded engine
   * registered under the default connection. When no provider is available at
   * all (test environments), fall back to the global singleton rather than
   * letting GetProviderInstance construct a fresh unloaded engine.
   */
  private get userInfoEngine(): UserInfoEngine {
    const provider = this.ProviderToUse;
    return provider
      ? UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine
      : UserInfoEngine.Instance;
  }

  ngOnInit(): void {
    // The launcher's presentation (compact vs full, filter visibility) is
    // resolved from the app COUNT — which can change while the panel is open
    // (the user saves config changes that cross the auto threshold). React to
    // the same stream the app list uses so the presentation can't go stale.
    // Optional-chained: lightweight test stubs may not provide the observable.
    this.appManager.Applications?.pipe(takeUntil(this.destroy$)).subscribe(() => {
      if (this.ShowDropdown) {
        this.RefreshPresentation();
      }
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /**
   * Re-resolve the presentation for the CURRENT app count. No-op while the
   * config view is open (the panel is promoted to full size there anyway);
   * called when the app stream emits and when the config view exits.
   */
  RefreshPresentation(): void {
    if (this.ConfigMode) {
      return;
    }
    const wasCompact = this.CompactMode;
    this.CompactMode = this.resolveCompactMode();
    if (this.CompactMode && !wasCompact) {
      this.computeCompactAnchor();
    }
    // Mode flips can add/remove the filter input — if the focused element got
    // torn out of the DOM, focus would drop into the inert background. Re-home
    // it after the view settles.
    // Zoneless: an RxJS-driven mutation needs an explicit CD kick (same
    // pattern as AppNavComponent's workspace subscription).
    this.cdr.markForCheck();
    try {
      this.cdr.detectChanges();
    } catch {
      // Re-entrant CD — harmless.
    }
    if (wasCompact !== this.CompactMode) {
      requestAnimationFrame(() => {
        const panel = this.panelRef?.nativeElement;
        if (panel && !panel.contains(document.activeElement)) {
          if (this.ShowFilter) {
            this.filterInputRef?.nativeElement?.focus();
          } else {
            panel.querySelector<HTMLElement>('.app-card')?.focus();
          }
        }
      });
    }
  }

  /** Template handler for the filter input's input event */
  OnFilterInput(event: Event): void {
    this.FilterText = (event.target as HTMLInputElement).value;
    this.OnFilterChange();
  }

  /**
   * Check if the app switcher should show loading state
   */
  get isLoading(): boolean {
    return this.LoadingAppId !== null;
  }

  /**
   * Visible trigger label: the current app's name, or "Apps" when there's no
   * app context (system tabs, nothing active yet).
   */
  get TriggerLabel(): string {
    return this.ActiveApp && !this.IsViewingSystemTab ? this.ActiveApp.Name : 'Apps';
  }

  /** Accessible name for the trigger — names the control AND the current app */
  get TriggerAriaLabel(): string {
    return this.ActiveApp && !this.IsViewingSystemTab
      ? `Switch application — current: ${this.ActiveApp.Name}`
      : 'Switch application';
  }

  /**
   * Get applications that should appear in the app switcher
   * (NavigationStyle = 'App Switcher' or 'Both')
   */
  get Apps(): BaseApplication[] {
    return this.appManager.GetAppSwitcherApps();
  }

  /** @deprecated Use {@link Apps}. */
  get apps(): BaseApplication[] {
    return this.Apps;
  }

  /** Recently-used apps (persisted per user), newest first, capped for display.
   *  Compact mode skips the Recent section — with a handful of apps it's noise. */
  get RecentApps(): BaseApplication[] {
    if (this.CompactMode) {
      return [];
    }
    const byId = new Map(this.Apps.map(a => [NormalizeUUID(a.ID), a]));
    const result: BaseApplication[] = [];
    for (const entry of this.recentEntries) {
      const app = byId.get(NormalizeUUID(entry.id));
      if (app) {
        result.push(app);
        if (result.length >= RECENT_DISPLAY_MAX) {
          break;
        }
      }
    }
    return this.applyFilter(result);
  }

  /** All switcher apps in the user's chosen sort (custom Sequence order or A–Z) */
  private get sortedApps(): BaseApplication[] {
    return this.SortMode === 'alpha'
      ? [...this.Apps].sort((a, b) => a.Name.localeCompare(b.Name))
      : this.Apps;
  }

  /** The complete "All apps" section, in the user's chosen sort. Apps shown in
   *  Recent appear here TOO — being recently used must not make an app vanish
   *  from its expected place in the full list. */
  get OtherApps(): BaseApplication[] {
    return this.applyFilter(this.sortedApps);
  }

  /** Flat visible list in RENDERED card order — the keyboard-navigation index
   *  space. Filtering collapses the sections into one deduplicated list;
   *  otherwise it's Recent followed by the full All-apps list (a recent app
   *  intentionally appears twice, matching the two cards on screen). */
  get VisibleApps(): BaseApplication[] {
    if (this.IsFiltering) {
      return this.applyFilter(this.sortedApps);
    }
    return [...this.RecentApps, ...this.OtherApps];
  }

  /** Distinct app count for the screen-reader status (VisibleApps can contain
   *  the same app twice when it's in both Recent and All apps) */
  get AnnouncedAppCount(): number {
    return this.IsFiltering ? this.VisibleApps.length : this.applyFilter(this.Apps).length;
  }

  /** True when a filter is active (sections collapse into one result list) */
  get IsFiltering(): boolean {
    return this.FilterText.trim().length > 0;
  }

  /** Compact mode hides the filter under a handful of apps — it's noise there */
  get ShowFilter(): boolean {
    return !this.CompactMode || this.Apps.length >= COMPACT_FILTER_THRESHOLD;
  }

  private applyFilter(apps: BaseApplication[]): BaseApplication[] {
    const q = this.FilterText.trim().toLowerCase();
    if (!q) {
      return apps;
    }
    return apps.filter(a =>
      a.Name.toLowerCase().includes(q) || (a.Description || '').toLowerCase().includes(q));
  }

  /** Stable DOM id for a card (arrow-key focus target) */
  OptionId(index: number): string {
    return `mj-launcher-opt-${index}`;
  }

  /** Trigger handler: open the launcher panel, or close it if already open */
  ToggleLauncher(): void {
    if (this.ShowDropdown) {
      this.closeLauncher();
    } else {
      this.openLauncher();
    }
  }

  /** Flip the All-apps sort and persist it (fail-silent, like recents) */
  ToggleSortMode(): void {
    this.SortMode = this.SortMode === 'alpha' ? 'custom' : 'alpha';
    try {
      this.userInfoEngine.SetSettingDebounced(LAUNCHER_SORT_KEY, this.SortMode);
    } catch {
      // Preference persistence must never break the launcher
    }
  }

  private loadSortMode(): void {
    try {
      this.SortMode = this.userInfoEngine.GetSetting(LAUNCHER_SORT_KEY) === 'alpha' ? 'alpha' : 'custom';
    } catch {
      this.SortMode = 'custom';
    }
  }

  private openLauncher(): void {
    this.loadRecents();
    this.loadSortMode();
    this.FilterText = '';
    this.ConfigMode = false;
    this.PendingDiscard = null;
    this.CompactMode = this.resolveCompactMode();
    if (this.CompactMode) {
      this.computeCompactAnchor();
    }
    this.ShowDropdown = true;
    // The dialog element renders under @if next frame: put it in the top
    // layer via showModal() (jsdom fallback: plain open attribute), then
    // focus the filter (or the first card when compact mode hides it).
    requestAnimationFrame(() => {
      const dialog = this.panelRef?.nativeElement;
      if (dialog && !dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
      if (this.ShowFilter) {
        this.filterInputRef?.nativeElement?.focus();
      } else {
        dialog?.querySelector<HTMLElement>('.app-card')?.focus();
      }
    });
  }

  /** Resolve the presentation for this open (auto = compact under the threshold) */
  private resolveCompactMode(): boolean {
    if (this.SwitcherStyle === 'compact') {
      return true;
    }
    if (this.SwitcherStyle === 'launcher') {
      return false;
    }
    return this.Apps.length < COMPACT_AUTO_THRESHOLD;
  }

  /** Anchor the compact panel under the trigger, clamped to the viewport */
  private computeCompactAnchor(): void {
    const rect = this.triggerRef?.nativeElement?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    const panelWidth = 320; // Keep in sync with .launcher-panel--compact width
    const margin = 8;
    this.AnchorLeft = Math.max(margin, Math.min(rect.left, window.innerWidth - panelWidth - margin));
    this.AnchorTop = rect.bottom + margin;
  }

  private closeLauncher(restoreFocus = true): void {
    const dialog = this.panelRef?.nativeElement;
    if (dialog?.open && typeof dialog.close === 'function') {
      dialog.close(); // Browser restores focus to the trigger automatically
    }
    this.ShowDropdown = false;
    this.FilterText = '';
    this.ConfigMode = false;
    this.PendingDiscard = null;
    if (restoreFocus) {
      requestAnimationFrame(() => {
        this.triggerRef?.nativeElement?.focus();
      });
    }
  }

  /** Guarded close for template paths (backdrop / close button): unsaved
   *  config changes surface the inline discard bar instead of closing. */
  CloseLauncher(): void {
    if (this.ConfigMode && this.configContent?.HasChanges()) {
      this.PendingDiscard = 'close';
      return;
    }
    this.closeLauncher();
  }

  /** Backdrop clicks arrive as clicks on the <dialog> element itself */
  OnDialogClick(event: MouseEvent): void {
    if (event.target === this.panelRef?.nativeElement) {
      this.CloseLauncher();
    }
  }

  /** Native cancel (Esc while the browser owns the dialog) — route through
   *  our layered Escape handling instead of closing unconditionally. */
  OnDialogCancel(event: Event): void {
    event.preventDefault();
    this.handleEscape();
  }

  /** Inline discard bar: confirm — perform the pending action, dropping changes */
  ConfirmDiscard(): void {
    const action = this.PendingDiscard;
    this.PendingDiscard = null;
    if (action === 'close') {
      this.closeLauncher();
    } else if (action === 'exit') {
      this.ExitConfigMode();
    }
  }

  /** Inline discard bar: keep editing */
  CancelDiscard(): void {
    this.PendingDiscard = null;
  }

  OnFilterChange(): void {
    // Filtering re-renders the card set; nothing else to sync — focus stays
    // in the input and Tab/arrows reach the new result set naturally.
  }

  /** Keyboard model on the filter input */
  OnFilterKeydown(event: KeyboardEvent): void {
    const visible = this.VisibleApps;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.focusCard(0);
        break;
      case 'Enter':
        event.preventDefault();
        // While filtering, Enter opens the top result (omnibar semantics —
        // the footer advertises "↵ open"); unfiltered it needs an unambiguous
        // single app.
        if (this.IsFiltering && visible.length > 0) {
          this.SelectApp(visible[0]);
        } else if (visible.length === 1) {
          this.SelectApp(visible[0]);
        }
        break;
      case 'Escape':
        event.preventDefault();
        // Stop the bubble: the panel's own Escape handler would otherwise
        // re-evaluate AFTER we've mutated state and double-handle the key.
        event.stopPropagation();
        this.handleEscape();
        break;
    }
  }

  /** Arrow-key navigation between focused cards */
  OnCardKeydown(index: number, event: KeyboardEvent): void {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        event.preventDefault();
        this.focusCard(index + 1);
        break;
      case 'ArrowUp':
      case 'ArrowLeft':
        event.preventDefault();
        if (index === 0) {
          this.filterInputRef?.nativeElement?.focus();
        } else {
          this.focusCard(index - 1);
        }
        break;
      case 'Home':
        event.preventDefault();
        this.focusCard(0);
        break;
      case 'End':
        event.preventDefault();
        this.focusCard(this.VisibleApps.length - 1);
        break;
    }
  }

  /** Move DOM focus to the card at the given VisibleApps index (clamped) */
  private focusCard(index: number): void {
    const count = this.VisibleApps.length;
    if (count === 0) {
      return;
    }
    const clamped = Math.min(count - 1, Math.max(0, index));
    const el = document.getElementById(this.OptionId(clamped));
    if (el) {
      el.focus();
      // jsdom (unit tests) doesn't implement scrollIntoView — guard it.
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  /** Keep Tab cycling within the launcher's real focusables (filter, close, Configure) */
  /** Escape layering: discard bar → config view (guarded) → filter → close.
   *  Tab is NOT manually trapped — showModal() makes the background inert,
   *  which is a real trap (no leak when focus sits on a non-focusable). */
  OnPanelKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.handleEscape();
    }
  }

  private handleEscape(): void {
    if (this.PendingDiscard) {
      this.CancelDiscard();
    } else if (this.ConfigMode) {
      this.RequestExitConfigMode();
    } else if (this.IsFiltering) {
      this.FilterText = '';
      this.filterInputRef?.nativeElement?.focus();
    } else {
      this.closeLauncher();
    }
  }

  /**
   * Select an application.
   * When viewing a system tab, always emit to allow returning to the app.
   */
  SelectApp(app: BaseApplication): void {
    this.recordRecent(app);
    this.closeLauncher(false); // Focus moves into the app, not back to the trigger
    if (!UUIDsEqual(app.ID, this.ActiveApp?.ID) || this.IsViewingSystemTab) {
      this.AppSelected.emit(app.ID);
    }
  }

  /** @deprecated Use {@link SelectApp}. */
  selectApp(app: BaseApplication): void {
    return this.SelectApp(app);
  }

  /** Case-insensitive UUID check whether an app is the currently active app. */
  IsActiveApp(app: BaseApplication): boolean {
    return UUIDsEqual(app.ID, this.ActiveApp?.ID);
  }

  /** Case-insensitive UUID check whether an app is the one currently loading. */
  IsLoadingApp(app: BaseApplication): boolean {
    return UUIDsEqual(app.ID, this.LoadingAppId);
  }

  // ---- Recents persistence (MJ: User Settings via UserInfoEngine) ----

  private loadRecents(): void {
    try {
      const raw = this.userInfoEngine.GetSetting(RECENT_APPS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      this.recentEntries = Array.isArray(parsed)
        ? parsed.filter((e: RecentAppEntry) => e && typeof e.id === 'string' && typeof e.ts === 'number')
        : [];
    } catch {
      this.recentEntries = [];
    }
  }

  private recordRecent(app: BaseApplication): void {
    const id = NormalizeUUID(app.ID);
    this.recentEntries = [
      { id, ts: Date.now() },
      ...this.recentEntries.filter(e => NormalizeUUID(e.id) !== id)
    ].slice(0, RECENT_STORE_MAX);
    try {
      this.userInfoEngine.SetSettingDebounced(RECENT_APPS_KEY, JSON.stringify(this.recentEntries));
    } catch {
      // Settings persistence must never block app switching (e.g. engine not
      // configured in tests or permission-constrained sessions).
    }
  }

  /**
   * Swap the launcher body to the app-configuration view (in-panel, seamless —
   * no separate dialog). The embedded mj-user-app-config-content loads on
   * creation.
   */
  EnterConfigMode(): void {
    this.ConfigMode = true;
    this.FilterText = '';
    this.PendingDiscard = null;
    // Move focus into the config view (the back button is its first focusable)
    requestAnimationFrame(() => {
      this.panelRef?.nativeElement
        ?.querySelector<HTMLElement>('.launcher-back')?.focus();
    });
  }

  /** Guarded exit from the config view: unsaved changes surface the inline
   *  discard bar instead of silently dropping the user's edits. */
  RequestExitConfigMode(): void {
    if (this.configContent?.HasChanges()) {
      this.PendingDiscard = 'exit';
      return;
    }
    this.ExitConfigMode();
  }

  /**
   * Return from the configuration view to the app grid.
   * The app list refreshes reactively after a save: each UserApplication save
   * fires a BaseEntity event, UserInfoEngine's debounced refresh emits
   * DataChange$, and ApplicationManager.syncFromEngine() pushes the new list
   * to applications$, which the `apps` getter reads. No explicit reload needed.
   */
  ExitConfigMode(): void {
    this.ConfigMode = false;
    // The config session may have changed the app count across the compact
    // threshold — re-resolve the presentation for the view we're returning to.
    // (The Applications stream also triggers this when the post-save engine
    // refresh lands, whichever comes last wins with the freshest count.)
    this.RefreshPresentation();
    requestAnimationFrame(() => {
      if (this.ShowFilter) {
        this.filterInputRef?.nativeElement?.focus();
      } else {
        this.panelRef?.nativeElement?.querySelector<HTMLElement>('.app-card')?.focus();
      }
    });
  }
}
