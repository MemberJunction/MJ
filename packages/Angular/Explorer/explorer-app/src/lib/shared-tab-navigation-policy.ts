import type { RealtimeTabNavigationPolicy } from '@memberjunction/ng-conversations';

/**
 * Navigation widgets a live voice agent may click while the user shares their MJ tab. Each selector
 * must match the element that handles the click: the control skips anything covered by another button.
 */
export const EXPLORER_TAB_NAVIGATION_POLICY: RealtimeTabNavigationPolicy = {
  NavigationSelector: [
    'mj-app-nav .nav-item', 'button.nav-bar-app-btn', 'mj-app-switcher .app-switcher-button',
    'mj-app-switcher .app-card', 'button.rail-view-item', 'button.rail-shortcut-item',
    'button.studio-pill', 'button.svc-open-btn', 'button.vlc-preview-btn',
  ].join(','),
  CardSelector: '',
  CardTitleSelector: '',
};
