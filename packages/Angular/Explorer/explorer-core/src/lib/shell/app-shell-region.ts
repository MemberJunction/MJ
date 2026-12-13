import { Directive, Input } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { BaseApplication, NavItem } from '@memberjunction/ng-base-application';
import { UserMenuElement } from '../user-menu';
import { ShellChromeFlags } from './shell-chrome-policy';

/**
 * What the shell hands an application-supplied region. The shell sets a NEW object whenever a
 * value changes, so a region can compare by reference. Everything the stock header does for a
 * user is reachable from here: if a region replaces the header and does not offer, say, sign
 * out, the user has no way to sign out.
 */
export interface AppShellContext {
  readonly ActiveApp: BaseApplication;
  /** The application's nav items, Status 'Active' only: the list the stock nav shows. */
  readonly NavItems: NavItem[];
  /** The nav item the active tab belongs to, for aria-current. Null when none matches. */
  readonly ActiveNavItem: NavItem | null;
  readonly UserName: string;
  readonly UserEmail: string;
  /** Empty string when the user has no image. */
  readonly UserImageURL: string;
  /**
   * The resolved chrome flags (Instance Config narrowed by the host's chrome policy). A region
   * MUST honor them: do not render a search control when searchBar is false, and so on.
   */
  readonly ChromeFlags: Readonly<ShellChromeFlags>;
  /**
   * True when the session is not app-locked and ChromeFlags.appSwitcher is true. Gate a full
   * application list or switcher menu on this.
   */
  readonly CanShowAppSwitcher: boolean;
  /**
   * True when the session is not app-locked and ChromeFlags.navBarApps is true. Gate curated
   * app-switch buttons on this (a host may hide the full switcher while keeping specific buttons).
   */
  readonly CanShowNavBarApps: boolean;
  readonly UnreadNotificationCount: number;

  /** Opens the nav item. Pass true to force a new tab (the stock nav does this on shift-click). */
  NavigateToNavItem(item: NavItem, forceNewTab?: boolean): void;
  /** No-op when both CanShowAppSwitcher and CanShowNavBarApps are false. */
  SwitchToApp(appId: string): Promise<void>;
  /** No-op when ChromeFlags.searchBar is false. */
  OpenSearch(): void;
  /** No-op when ChromeFlags.notifications is false. */
  OpenNotifications(): void;
  /** The host's user menu, already filtered for this user, dividers tidied. */
  GetUserMenuElements(): UserMenuElement[];
  InvokeUserMenuItem(itemId: string): Promise<void>;
  SignOut(): Promise<void>;
}

/**
 * Base class for a component an application supplies as a shell region.
 *
 * ```typescript
 * @RegisterClass(BaseAppShellRegion, 'MyApp.Top')
 * @Component({ standalone: true, selector: 'my-app-top-region', template: `...` })
 * export class MyAppTopRegion extends BaseAppShellRegion {}
 * ```
 *
 * Accessibility contract. A top region renders exactly one banner landmark (a `<header>`
 * that is not inside an article, section, nav, aside or main). A bottom region renders none.
 * No region renders a main landmark: the shell owns it.
 */
@Directive()
export abstract class BaseAppShellRegion extends BaseAngularComponent {
  private _shell: AppShellContext | null = null;

  @Input()
  set Shell(value: AppShellContext | null) {
    if (value !== this._shell) {
      this._shell = value;
      this.OnShellContextChanged();
    }
  }
  get Shell(): AppShellContext | null {
    return this._shell;
  }

  /** Override to react when the shell sets a new context. */
  protected OnShellContextChanged(): void {}
}
