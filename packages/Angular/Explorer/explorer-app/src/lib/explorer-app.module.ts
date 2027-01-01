/**
 * MemberJunction Explorer Application Module
 *
 * Provides the complete branded Explorer application shell.
 * Use forRoot() to configure with environment settings.
 *
 * Example:
 *   imports: [
 *     MJExplorerAppModule.forRoot(environment)
 *   ]
 */

import { NgModule, ModuleWithProviders, enableProdMode, isDevMode } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { ResolveMJAPIURL } from '@memberjunction/core';
import { MJExplorerAppComponent } from './explorer-app.component';
import { MJLoginSlotDirective } from './login-slot.directive';
import { MJLoginPickerComponent, MJLoginRegionComponent } from '@memberjunction/ng-auth-services';
import { MJEnvironmentConfig, MJ_ENVIRONMENT, MJ_STARTUP_VALIDATION } from '@memberjunction/ng-bootstrap/types';
import { GUEST_MEETING_ENDPOINT_CONFIG, PUBLIC_BOOKING_ENDPOINT_CONFIG, ShellModule, StartupValidationService, SystemValidationBannerComponent, ServerConnectivityBannerComponent, TemplateUserBannerComponent } from '@memberjunction/ng-explorer-core';
import { BrowserTabControlHost, ConversationsModule, MJ_SHARED_SURFACE_CONTROL_HOST } from '@memberjunction/ng-conversations';
import { FeedbackModule } from '@memberjunction/ng-feedback';
import { MJServiceWorkerModule, UpdateNotificationComponent } from '@memberjunction/ng-explorer-service-worker';

@NgModule({
  declarations: [
    MJExplorerAppComponent
  ],
  imports: [
    CommonModule,
    RouterModule,
    ShellModule,
    MJLoginPickerComponent,  // Standalone — shared multi-IdP picker on the login surface
    MJLoginSlotDirective,  // Standalone — host templates for the login screen's slots
    MJLoginRegionComponent,  // Standalone — draws a sign-in page published in Login Studio
    SystemValidationBannerComponent,  // Standalone component
    ServerConnectivityBannerComponent,  // Standalone component
    TemplateUserBannerComponent,  // Standalone component
    ConversationsModule,
    UpdateNotificationComponent,  // Standalone — bottom-right "Update available" toast (no-op when SW disabled)
    FeedbackModule.forRoot({
      appName: 'MemberJunction Explorer',
      title: 'Report an Issue',
      subtitle: 'Help us improve MemberJunction Explorer',
      fields: {
        showSeverity: true,
        showEnvironment: true,
        affectedAreas: [
          'Entities',
          'Views',
          'Queries',
          'Reports',
          'Dashboards',
          'User Management',
          'Admin Settings',
          'Navigation',
          'Search',
          'Other'
        ]
      }
    })
  ],
  exports: [
    MJExplorerAppComponent,
    // Re-exported so a host that imports this module can write <ng-template mjLoginSlot="…">
    // against <mj-explorer-app> without a second import.
    MJLoginSlotDirective
  ]
})
export class MJExplorerAppModule {
  /**
   * Configure the Explorer App module with environment settings.
   * Should be called once in the root application module.
   */
  static ForRoot(environment: MJEnvironmentConfig): ModuleWithProviders<MJExplorerAppModule> {
    // Enable Angular's production mode before bootstrap completes. This
    // disables development-only assertions (extra change-detection passes,
    // assert-equality checks) and shaves real time off every digest cycle.
    // Safe to call from forRoot() because @NgModule decorator metadata for
    // the consumer's AppModule is evaluated BEFORE platformBrowserDynamic()
    // .bootstrapModule() runs, so this lands in time. enableProdMode() is
    // idempotent and guards against being called twice — also why we gate
    // on `isDevMode()` (avoids the "called too late" warning if bootstrap
    // somehow already ran in a hot-reload scenario).
    if (environment.production && isDevMode()) {
      enableProdMode();
    }

    // Pull in the SW providers conditionally based on the environment kill
    // switch. The module is always loaded (so the toast component injection
    // works), but `enabled: false` means no actual worker is registered and
    // SwUpdate.isEnabled returns false.
    const useWebPushWorker = environment.enableWebPush === true;
    const swModule = MJServiceWorkerModule.ForRoot({
      enabled: !!(environment.production && (environment.enableServiceWorker || useWebPushWorker)),
      scriptPath: useWebPushWorker ? 'mj-push-sw.js' : 'ngsw-worker.js',
    });

    return {
      ngModule: MJExplorerAppModule,
      providers: [
        {
          provide: MJ_SHARED_SURFACE_CONTROL_HOST,
          useFactory: () => new BrowserTabControlHost({
            NavigationSelector: [
              'mj-app-nav .nav-item', 'button.nav-bar-app-btn', 'mj-app-switcher .app-switcher-button',
              'mj-app-switcher .app-card', '.rail-view-item[role="button"]', '.rail-shortcut-item[role="button"]',
              'button.studio-pill',
            ].join(','),
            CardSelector: 'mj-card.studio-view-card,mj-card.view-library-card',
            CardTitleSelector: '.svc-title,.vlc-title',
          }),
        },
        {
          provide: MJ_ENVIRONMENT,
          useValue: environment
        },
        {
          provide: GUEST_MEETING_ENDPOINT_CONFIG,
          useValue: { GRAPHQL_URI: environment.GRAPHQL_URI }
        },
        {
          provide: PUBLIC_BOOKING_ENDPOINT_CONFIG,
          useValue: (() => {
            const resolvedMjApi = ResolveMJAPIURL(environment.MJAPI_URI);
            return {
              GRAPHQL_URI: environment.GRAPHQL_URI,
              MJAPI_URI: environment.MJAPI_URI,
              ...(resolvedMjApi ? { BOOKING_API_URL: `${resolvedMjApi}/booking` } : {}),
            };
          })(),
        },
        {
          provide: MJ_STARTUP_VALIDATION,
          useClass: StartupValidationService
        },
        ...(swModule.providers ?? [])
      ]
    };
  }

  /** @deprecated Use {@link ForRoot}. */
  static forRoot(environment: MJEnvironmentConfig): ModuleWithProviders<MJExplorerAppModule> {
    return this.ForRoot(environment);
  }
}
