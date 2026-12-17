import { ViewContainerRef } from '@angular/core';
import { UserInfo } from '@memberjunction/core';
import { MJUserEntity } from '@memberjunction/core-entities';
import type { ThemeDefinition } from '@memberjunction/ng-shared-generic';

/**
 * Defines a single menu item in the user context menu
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface UserMenuItem {
    /** Unique identifier for the menu item */
    id: string;

    /** Display text for the menu item */
    label: string;

    /** Font Awesome icon class (e.g., 'fa-solid fa-gear') */
    icon: string;

    /** Optional icon/text color (CSS color value) */
    color?: string;

    /** Optional CSS class for custom styling */
    cssClass?: string;

    /** Group ID for organizing items (items with same group have dividers between groups) */
    group: 'primary' | 'developer' | 'system' | 'danger' | string;

    /** Sort order within group (lower = higher in menu) */
    order: number;

    /** Whether item requires Developer role to be visible */
    developerOnly: boolean;

    /** Whether item is an administrative or workspace-management item hidden for restricted participants */
    adminOnly?: boolean;

    /** Whether the item is currently visible (dynamic control) */
    visible: boolean;

    /** Whether the item is currently enabled/clickable */
    enabled: boolean;

    /** Optional tooltip text */
    tooltip?: string;

    /** Optional keyboard shortcut hint */
    shortcut?: string;
}

/**
 * Defines a separator/divider in the menu
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface UserMenuDivider {
    type: 'divider';
    group: string;
}

/**
 * Union type for all menu element types
 */
export type UserMenuElement = UserMenuItem | UserMenuDivider;

/**
 * Type guard to check if element is a divider
 */
export function IsUserMenuDivider(element: UserMenuElement): element is UserMenuDivider {
    return 'type' in element && element.type === 'divider';
}

/** @deprecated Use {@link IsUserMenuDivider}. */
export function isUserMenuDivider(element: UserMenuElement): element is UserMenuDivider {
    return IsUserMenuDivider(element);
}

/**
 * Type guard to check if element is a menu item
 */
export function IsUserMenuItem(element: UserMenuElement): element is UserMenuItem {
    return !('type' in element);
}

/** @deprecated Use {@link IsUserMenuItem}. */
export function isUserMenuItem(element: UserMenuElement): element is UserMenuItem {
    return IsUserMenuItem(element);
}

/**
 * Minimal application info needed by user menu
 */
export interface ApplicationInfoRef {
    ID: string;
    Name: string;
    [key: string]: unknown;
}

/**
 * Minimal tab info exposed to user menu (avoids importing full WorkspaceTab)
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface WorkspaceTabRef {
    id: string;
    title: string;
    applicationId: string;
    resourceTypeId: string;
    configuration: Record<string, unknown>;
}

/**
 * Interface for workspace manager operations needed by user menu
 */
export interface WorkspaceManagerRef {
    GetConfiguration: () => unknown;
    GetActiveTabId?: () => string | null;
    GetTab?: (tabId: string) => WorkspaceTabRef | undefined;
}

/**
 * Interface for pin service operations needed by user menu
 */
export interface PinServiceRef {
    IsPinned: (resourceType: string, config: Record<string, unknown>) => boolean;
}

/**
 * Interface for auth service operations needed by user menu
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AuthServiceRef {
    logout: () => void | Promise<void>;
}

/**
 * Context passed to menu handlers
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface UserMenuContext {
    /** Current authenticated user info */
    user: UserInfo;

    /** Full user entity with all fields */
    userEntity: MJUserEntity;

    /** Reference to shell component for advanced operations */
    shell: Record<string, unknown>;

    /** View container for opening dialogs/modals */
    viewContainerRef: ViewContainerRef;

    /** Whether user has Developer role */
    isDeveloper: boolean;

    /** Whether developer mode is currently enabled (can be toggled) */
    developerModeEnabled: boolean;

    /** Current application context */
    currentApplication: ApplicationInfoRef | null;

    /** Workspace manager for layout operations */
    workspaceManager: WorkspaceManagerRef;

    /** Auth service for logout operations */
    authService: AuthServiceRef;

    /** Pin service for Home dashboard pinning */
    pinService?: PinServiceRef;

    /** Function to open settings dialog */
    openSettings: () => void;

    /** Current theme preference (theme ID or 'system') */
    themePreference?: string;

    /** All registered theme definitions, for building theme picker menus */
    availableThemes?: ThemeDefinition[];

    /** Currently applied theme ID (resolved, never 'system') */
    appliedTheme?: string;

    /** Whether the in-app feedback feature is enabled for this org */
    feedbackEnabled?: boolean;

    /** Whether administrative / workspace-management menu items should be shown (false for restricted participants) */
    showAdminMenuItems?: boolean;

    /** Whether the real authenticated user holds the `User Impersonation` authorization */
    canImpersonate?: boolean;

    /** Whether the session is currently impersonating another user */
    isImpersonating?: boolean;
}

/**
 * Result of a menu item click handler
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface UserMenuActionResult {
    /** Whether the action succeeded */
    success: boolean;

    /** Whether to close the menu after action */
    closeMenu: boolean;

    /** Optional message to display (toast notification) */
    message?: string;
}

/**
 * User display information for the menu header
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface UserDisplayInfo {
    /** User's display name */
    name: string;

    /** User's email address */
    email: string;

    /** URL to user's avatar image, or null */
    avatarUrl: string | null;

    /** Two-character initials derived from name */
    initials: string;

    /** Optional subtitle shown below email (e.g., organization name) */
    subtitle?: string;
}

/**
 * Options for menu configuration
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface UserMenuOptions {
    /** Whether to show the user name in menu header */
    showUserName: boolean;

    /** Whether to show the user email in menu header */
    showUserEmail: boolean;

    /** Menu position relative to avatar */
    menuPosition: 'below-left' | 'below-right';

    /** Animation style for menu opening */
    animationStyle: 'fade' | 'slide' | 'none';
}
