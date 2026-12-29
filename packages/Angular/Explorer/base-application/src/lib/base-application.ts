import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { Metadata, IMetadataProvider, LogError } from '@memberjunction/core';
import { ApplicationSettingEngine, DashboardEngine, MJDashboardUserPreferenceEntity } from '@memberjunction/core-entities';
import { NavItem } from './interfaces/nav-item.interface';
import { UserHasNavItemAuthorization } from './nav-item-authorization';
import { IsNavItemSettingName, MergeNavItemExtensions, NavItemSetting } from './nav-item-extensions';
import { TabRequest } from './interfaces/tab-request.interface';
import { AppShellLayout } from './app-shell-layout';

/**
 * Base class for application definitions in MemberJunction Explorer.
 *
 * Applications can extend this class to provide dynamic behavior
 * for navigation items, colors, default tabs, and lifecycle hooks.
 *
 * @example
 * ```typescript
 * import { RegisterClass } from '@memberjunction/global';
 *
 * @RegisterClass(BaseApplication, 'CRMApplication')
 * export class CRMApplication extends BaseApplication {
 *   override GetNavItems(): NavItem[] {
 *     const items = super.GetNavItems();
 *     // Add dynamic items based on permissions
 *     return items;
 *   }
 * }
 * ```
 */
export class BaseApplication {
  /** Application ID from database */
  public ID: string = '';

  /** Application name */
  public Name: string = '';

  /** Application description */
  public Description: string = '';

  /** Font Awesome icon class */
  public Icon: string = '';

  /** Hex color code for theming */
  public Color: string = '';

  /** JSON string of default navigation items */
  public DefaultNavItems: string = '';

  /** TypeScript class name for ClassFactory */
  public ClassName: string = '';

  /** Default sequence position when adding to new user's User Applications */
  public DefaultSequence: number = 100;

  /** Application lifecycle status - only Active apps are shown to users */
  public Status: 'Pending' | 'Active' | 'Disabled' | 'Deprecated' = 'Active';

  /** How the application appears in navigation */
  public NavigationStyle: 'App Switcher' | 'Nav Bar' | 'Both' = 'App Switcher';

  /** Position of permanent nav icon when NavigationStyle is Nav Bar or Both */
  public TopNavLocation: 'Left of App Switcher' | 'Left of User Menu' | null = null;

  /** When true, hide the Nav Bar icon when this application is active */
  public HideNavBarIconWhenActive: boolean = false;

  /** URL-friendly slug for the application (e.g., "data-explorer" for "Data Explorer") */
  public Path: string = '';

  /** When true, Path is automatically generated from Name on save */
  public AutoUpdatePath: boolean = true;

  constructor(data?: Partial<BaseApplication>) {
    if (data) {
      Object.assign(this, data);
    }
  }

  /**
   * Optional explicit metadata provider. When set, all provider lookups
   * use this instead of falling back to `Metadata.Provider`. This allows
   * multi-provider Angular apps to scope per-app metadata access.
   */
  private _provider: IMetadataProvider | null = null;

  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
  }

  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }

  private _defaultNavItems: NavItem[] | null = null;
  /**
   * Returns navigation items for this application: its `DefaultNavItems` plus any items other
   * apps add through `NavItem.*` application settings (see `MergeNavItemExtensions`).
   * Override in subclass for dynamic behavior based on permissions, context, etc.
   */
  async GetNavItems(): Promise<NavItem[]> {
    const appItems = this.getDefaultNavItems();
    const settings = await this.getNavItemSettings();
    const merged = settings.length > 0 ? MergeNavItemExtensions(appItems, settings) : appItems;
    return merged.filter((item) => UserHasNavItemAuthorization(item.AuthorizationName, this.Provider));
  }

  /** The parsed `DefaultNavItems`, cached; an empty list when unset or invalid. */
  private getDefaultNavItems(): NavItem[] {
    if (this._defaultNavItems) {
      return this._defaultNavItems;
    }

    if (this.DefaultNavItems) {
      try {
        this._defaultNavItems = JSON.parse(this.DefaultNavItems) as NavItem[];
        return this._defaultNavItems;
      } catch (e) {
        console.error(`Failed to parse DefaultNavItems for ${this.Name}:`, e);
        return [];
      }
    }
    return [];
  }

  /**
   * This application's `NavItem.*` settings, read from the cached ApplicationSettingEngine.
   * A failure to load settings never hides the application's own items.
   */
  private async getNavItemSettings(): Promise<NavItemSetting[]> {
    if (!this.ID) {
      return [];
    }
    try {
      const engine = ApplicationSettingEngine.Instance;
      await engine.Config(false, this.Provider.CurrentUser, this.Provider);
      return engine.GetAllForApplication(this.ID)
        .filter((s) => IsNavItemSettingName(s.Name))
        .map((s) => ({ Name: s.Name, Value: s.Value }));
    } catch (e) {
      LogError(`Failed to load nav item settings for ${this.Name}: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  }

  /**
   * Returns the application color for theming.
   * Override in subclass for dynamic color based on context.
   */
  GetColor(): string {
    return this.Color || 'var(--mj-text-muted)';
  }

  /**
   * Creates the default tab request when user switches to this app.
   * If app has navigation items, uses the nav item flagged `isDefault` (falling back to
   * the first item) — the same resolution the shell applies on explicit app switches
   * and deep links, so landing on an app opens the same tab as clicking it would.
   * If app has no nav items, loads the first available dashboard preference for this app.
   * Override in subclass for custom default tab logic.
   */
  async CreateDefaultTab(): Promise<TabRequest | null> {
    const navItems = await this.GetNavItems();

    if (navItems.length > 0) {
      const firstItem = navItems.find(item => item.isDefault) || navItems[0];
      const tabRequest: TabRequest = {
        ApplicationId: this.ID,
        Title: firstItem.Label
      };

      // Handle resource-based nav items
      if (firstItem.ResourceType) {
        tabRequest.ResourceType = firstItem.ResourceType;
        tabRequest.ResourceRecordId = firstItem.RecordID;
        // Put resourceType in Configuration so it gets stored properly
        // Include appName and navItemName so buildResourceUrl() can construct
        // proper /app/:appName/:navItemName URLs without fallback matching
        tabRequest.Configuration = {
          resourceType: firstItem.ResourceType,
          recordId: firstItem.RecordID,
          appName: this.Name,
          navItemName: firstItem.Label,
          ...(firstItem.Configuration || {})
        };

        // For Custom resource types, include the DriverClass
        if (firstItem.ResourceType === 'Custom' && firstItem.DriverClass) {
          tabRequest.Configuration.driverClass = firstItem.DriverClass;
        }
      }
      // Handle route-based nav items (legacy)
      else if (firstItem.Route) {
        tabRequest.Route = firstItem.Route;

        // Include query params in the configuration if present
        if (firstItem.queryParams) {
          tabRequest.Configuration = { queryParams: firstItem.queryParams };
        }
      }

      return tabRequest;
    }

    // If this application defines explicit nav items but the user is not authorized for any of them,
    // do not fall through to an app-default dashboard that may bypass tab authorization gates.
    if (this.DefaultNavItems && this.DefaultNavItems.length > 0) {
      return null;
    }

    // No nav items defined - try to load default dashboard for this app
    return await this.loadDefaultDashboard();
  }

  /**
   * Loads the default dashboard for this app from DashboardUserPreference.
   * Uses a simple cascading pattern:
   * For the app scope: return user preferences if they exist, otherwise system defaults.
   *
   * Leverages DashboardEngine which is pre-warmed on login, so no database queries are needed.
   * Returns null if no dashboards are available.
   */
  private async loadDefaultDashboard(): Promise<TabRequest | null> {
    try {
      const md = this.Provider;
      const currentUserId = md.CurrentUser?.ID;

      if (!currentUserId) {
        console.log(`[${this.Name}] No current user, returning null`);
        return null;
      }

      // Ensure DashboardEngine is configured (no-op if already loaded)
      await DashboardEngine.Instance.Config(false);

      // Get all preferences from the cached engine
      const allPreferences = DashboardEngine.Instance.DashboardUserPreferences;

      // Find preferences for this app with App scope
      const appPreferences = allPreferences.filter(
        p => p.Scope === 'App' && UUIDsEqual(p.ApplicationID, this.ID)
      );

      // First, look for user-specific preferences
      const preference = this.findBestPreference(appPreferences, currentUserId);

      if (preference?.DashboardID) {
        return {
          ApplicationId: this.ID,
          Title: this.Name, // Use app name instead of dashboard name
          ResourceType: 'Dashboards',
          ResourceRecordId: preference.DashboardID,
          Configuration: {
            resourceType: 'Dashboards',
            recordId: preference.DashboardID,
            appName: this.Name,  // Mark this as an app-level dashboard
            isAppDefault: true   // Flag to indicate this is the app's default view
          }
        };
      }
    } catch (error) {
      console.error(`[${this.Name}] Error loading default dashboard:`, error);
    }

    // No dashboard configured - fall back to Data Explorer filtered by this application
    return this.createDataExplorerTab();
  }

  /**
   * Finds the best dashboard preference using cascading logic:
   * 1. User-specific preferences (lowest DisplayOrder)
   * 2. System defaults (UserID is null) if no user preferences exist
   */
  private findBestPreference(
    preferences: Array<MJDashboardUserPreferenceEntity>,
    currentUserId: string
  ): MJDashboardUserPreferenceEntity | null {
    // Sort by DisplayOrder
    const sorted = [...preferences].sort((a, b) => a.DisplayOrder - b.DisplayOrder);

    // First, look for user-specific preference
    const userPreference = sorted.find(p => UUIDsEqual(p.UserID, currentUserId));
    if (userPreference) {
      return userPreference;
    }

    // Fall back to system default (UserID is null)
    const systemDefault = sorted.find(p => p.UserID == null)
    return systemDefault || null;
  }

  /**
   * Creates a Data Explorer tab filtered to entities within this application.
   * Used as a fallback when no dashboard or nav items are configured.
   */
  private createDataExplorerTab(): TabRequest {
    return {
      ApplicationId: this.ID,
      Title: this.Name,
      ResourceType: 'Dashboards',
      ResourceRecordId: 'DataExplorer',
      Configuration: {
        resourceType: 'Dashboards',
        dashboardType: 'DataExplorer',
        appName: this.Name,
        appIcon: this.Icon,
        isAppDefault: true,
        // Pass filter configuration for Data Explorer
        entityFilter: {
          applicationId: this.ID
        }
      }
    };
  }

  /**
   * The shell chrome this application wants while it is active. Null (the default) means
   * stock Explorer. The shell calls this every time the application becomes active, so keep
   * it fast: no network calls, cache anything expensive. Return null for users who should
   * get stock chrome (staff, say) and a layout for the ones who should not.
   */
  async GetShellLayout(): Promise<AppShellLayout | null> {
    return null;
  }

  /**
   * Called when this application becomes the active app.
   * Override in subclass for custom initialization logic.
   */
  async OnActivate(): Promise<void> {
    // Default: no-op
  }

  /**
   * Called when user navigates away from this application.
   * Override in subclass for cleanup logic.
   */
  async OnDeactivate(): Promise<void> {
    // Default: no-op
  }

  /**
   * Called to check if user has permission for a specific action.
   * Override in subclass for permission checks.
   */
  HasPermission(action: string): boolean {
    // Default: allow all
    return true;
  }
}
