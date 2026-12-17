/**
 * MemberJunction Initialization Service
 *
 * Handles all core initialization tasks:
 * - Generated entities loading
 * - GraphQL client setup
 * - Token refresh configuration
 * - System validation
 */

import { Injectable, Inject, NgZone, Optional } from '@angular/core';
import { Router } from '@angular/router';
import { Metadata } from '@memberjunction/core';
import { GraphQLProviderConfigData, GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { SetupAngularGraphQLClient } from '@memberjunction/ng-shared-generic';
import { MJAuthBase, StandardUserInfo, AuthErrorType } from '@memberjunction/ng-auth-services';
import { SharedService } from '@memberjunction/ng-shared';
import { MJEnvironmentConfig, MJ_ENVIRONMENT, MJStartupValidationService, MJ_STARTUP_VALIDATION } from '../bootstrap.types';

/**
 * The server's permission error for a user who cannot read their own roles. The entity is named
 * `MJ: User Roles` since v5 (older servers say `User Roles`). SetupGraphQLClient appends it to its
 * own message when the boot's metadata download fails for that reason (#4887). Intentionally
 * duplicated in the Explorer WorkspaceInitializerService, which classifies the same boot error.
 */
const NO_USER_ROLES_PERMISSION_TEXT = /does not have read permissions on (MJ: )?User Roles/;

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface InitializationResult {
  success: boolean;
  error?: {
    message: string;
    type: 'no_access' | 'no_roles' | 'auth_error' | 'unknown';
    showValidationOnly?: boolean;
  };
}

@Injectable({
  providedIn: 'root'
})
export class MJInitializationService {
  constructor(
    private router: Router,
    private authBase: MJAuthBase,
    @Inject(MJ_STARTUP_VALIDATION) private startupValidationService: MJStartupValidationService | null,
    @Optional() private ngZone?: NgZone
  ) {}

  /**
   * Initialize GraphQL client with authentication token and refresh callback
   */
  async InitializeGraphQL(token: string, environment: MJEnvironmentConfig): Promise<void> {
    const url: string = environment.GRAPHQL_URI;
    const wsurl: string = environment.GRAPHQL_WS_URI;

    const start = Date.now();
    const config = new GraphQLProviderConfigData(
      token,
      url,
      wsurl,
      async () => {
        // Token refresh callback - refreshToken() returns StandardAuthToken directly or throws
        const token = await this.authBase.refreshToken();
        return token.idToken;
      },
      environment.MJ_CORE_SCHEMA_NAME
    );

    await SetupAngularGraphQLClient(config, this.ngZone);
    const end = Date.now();
    console.log(`✓ GraphQL Client Setup Complete: ${end - start}ms`);

    // Subscribe to cross-server cache invalidation events via GraphQL WebSocket
    // This enables real-time data refresh when other servers modify entities
    if (GraphQLDataProvider.Instance) {
        GraphQLDataProvider.Instance.SubscribeToCacheInvalidation();
    }
  }

  /** @deprecated Use {@link InitializeGraphQL}. */
  async initializeGraphQL(token: string, environment: MJEnvironmentConfig): Promise<void> {
    return this.InitializeGraphQL(token, environment);
  }

  /**
   * Refresh shared data and validate user access
   */
  async ValidateUserAccess(): Promise<InitializationResult> {
    await SharedService.RefreshData(true);

    const md = new Metadata(); // global-provider-ok: app bootstrap — runs once during initialization to validate the default provider's CurrentUser

    if (!md.CurrentUser) {
      return {
        success: false,
        error: {
          message: "You don't have access to the application, contact your system administrator.",
          type: 'no_access'
        }
      };
    }

    return { success: true };
  }

  /** @deprecated Use {@link ValidateUserAccess}. */
  async validateUserAccess(): Promise<InitializationResult> {
    return this.ValidateUserAccess();
  }

  /**
   * Run startup validation checks (if validation service is provided)
   */
  RunValidationChecks(): void {
    if (!this.startupValidationService) {
      return; // No validation service provided
    }

    // Small delay to ensure everything is initialized
    setTimeout(() => {
      this.startupValidationService?.validateSystemSetup();
    }, 500);
  }

  /** @deprecated Use {@link RunValidationChecks}. */
  runValidationChecks(): void {
    return this.RunValidationChecks();
  }

  /**
   * Navigate to the initial route after a successful login. A deep link is replayed
   * through the router; a bare `/` is left to the router's default route (the Home app).
   *
   * @param _document No longer used; kept so existing callers (`AuthShellComponent`) and
   *                  the deprecated alias keep compiling.
   */
  NavigateToInitialRoute(initialPath: string, _document: Document): void {
    localStorage.removeItem('jwt-retry-ts');

    if (initialPath !== '/') {
      this.router.navigateByUrl(initialPath, { replaceUrl: true });
    }
  }

  /** @deprecated Use {@link NavigateToInitialRoute}. */
  navigateToInitialRoute(initialPath: string, document: Document): void {
    return this.NavigateToInitialRoute(initialPath, document);
  }

  /**
   * Check if error is related to missing user roles
   */
  IsNoUserRolesError(err: any): boolean {
    try {
      if (!err || typeof err !== 'object') return false;

      // Check for GraphQL-style errors
      if (err.response && Array.isArray(err.response.errors)) {
        return err.response.errors.some((e: any) =>
          e && e.message && typeof e.message === 'string' &&
          NO_USER_ROLES_PERMISSION_TEXT.test(e.message)
        );
      }

      // Check for specific "ResourceTypes" error
      if (err.toString && typeof err.toString === 'function') {
        const errorString = err.toString();
        if (errorString.includes("Cannot read properties of undefined (reading 'ResourceTypes')")) {
          return true;
        }
      }

      // Check for error message directly on the error object
      if (err.message && typeof err.message === 'string') {
        const message = err.message;
        return NO_USER_ROLES_PERMISSION_TEXT.test(message) ||
               message.includes("Cannot read properties of undefined (reading 'ResourceTypes')");
      }

      // Check for nested error object
      if (err.error && typeof err.error === 'object') {
        return this.IsNoUserRolesError(err.error);
      }

      return false;
    } catch (e) {
      console.error('Error while checking for user roles error:', e);
      return false;
    }
  }

  /** @deprecated Use {@link IsNoUserRolesError}. */
  isNoUserRolesError(err: any): boolean {
    return this.IsNoUserRolesError(err);
  }

  /**
   * Handle no roles error by showing validation banner (if validation service is provided)
   */
  HandleNoRolesError(): InitializationResult {
    this.startupValidationService?.addNoRolesValidationIssue();

    return {
      success: false,
      error: {
        message: 'User has no roles assigned',
        type: 'no_roles',
        showValidationOnly: true
      }
    };
  }

  /** @deprecated Use {@link HandleNoRolesError}. */
  handleNoRolesError(): InitializationResult {
    return this.HandleNoRolesError();
  }

  /**
   * Handle authentication retry logic
   */
  async HandleAuthRetry(err: any): Promise<boolean> {
    const retryKey = 'auth-retry-dt';
    const lastRetryDateTime = localStorage.getItem(retryKey);
    const yesterday = +new Date(Date.now() - 1 * 24 * 60 * 60 * 1000);
    const retriedRecently = lastRetryDateTime && +new Date(lastRetryDateTime) > yesterday;

    const authError = this.authBase.classifyError(err);
    const isTokenExpired = authError.type === AuthErrorType.TOKEN_EXPIRED;

    if (!retriedRecently && isTokenExpired) {
      console.log('JWT Expired, retrying once: ' + err);
      localStorage.setItem(retryKey, new Date().toISOString());
      await this.authBase.login({ appState: { target: window.location.pathname } }).toPromise();
      return true;
    }

    return false;
  }

  /** @deprecated Use {@link HandleAuthRetry}. */
  async handleAuthRetry(err: any): Promise<boolean> {
    return this.HandleAuthRetry(err);
  }

  /**
   * Get auth error message for display
   */
  GetAuthErrorMessage(err: unknown): string {
    const authError = this.authBase.classifyError(err);

    switch (authError.type) {
      case AuthErrorType.NO_ACTIVE_SESSION:
        return "Welcome back! Please log in to your account.";
      case AuthErrorType.INTERACTION_REQUIRED:
      case AuthErrorType.TOKEN_EXPIRED:
        return "Your session has expired. Please log in to your account.";
      default:
        return authError.userMessage || "Welcome back! Please log in to your account.";
    }
  }

  /** @deprecated Use {@link GetAuthErrorMessage}. */
  getAuthErrorMessage(err: unknown): string {
    return this.GetAuthErrorMessage(err);
  }
}
