/**
 * Router-free event emitted when a user activates an inline App Navigation chip
 * (`@{type:"app",...}` or `[[app:...]]`) inside a conversation message.
 *
 * Host applications (such as MJ Explorer) handle this event via
 * `NavigationService.SwitchToAppByNameOrID(...)`.
 */
export interface OpenAppNavigationEvent {
  /** Target application name, URL path slug, or UUID. */
  AppNameOrID: string;
  /** Optional navigation item name within the target application. */
  NavItemName?: string;
  /** Optional sanitized query parameters to apply on the target tab. */
  QueryParams?: Record<string, string>;
}
