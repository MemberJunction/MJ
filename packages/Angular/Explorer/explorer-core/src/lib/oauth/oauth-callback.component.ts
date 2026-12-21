/**
 * @fileoverview OAuth Callback Component
 *
 * Handles OAuth provider redirects in the frontend. When an OAuth provider
 * redirects back to the application after user authorization, this component:
 * 1. Waits for the user's session to be restored (authentication)
 * 2. Extracts the code and state from URL query parameters
 * 3. Calls the backend /oauth/exchange endpoint to complete the token exchange
 * 4. Redirects to the original page with success/error notification
 *
 * @module OAuth Callback
 */

import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Metadata } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';

import { BaseAngularComponent } from '@memberjunction/ng-base-types';

const MCP_OAUTH_RETURN_PATH_SETTING = 'mj.mcp.oauthReturnPath.v1';
const DEFAULT_MCP_RETURN_PATH = '/app/ai/MCP';
/**
 * Response from the OAuth exchange endpoint
 */
interface OAuthExchangeResponse {
    success: boolean;
    connectionId?: string;
    errorCode?: string;
    errorMessage?: string;
    isRetryable?: boolean;
}

/** Maximum time to wait for provider initialization (30 seconds) */
const MAX_WAIT_TIME_MS = 30000;
/** Polling interval for checking provider readiness (500ms) */
const POLL_INTERVAL_MS = 500;

/**
 * OAuth Callback Component
 *
 * Handles the redirect from OAuth providers after user authorization.
 * This component is loaded at /oauth/callback and processes the
 * authorization code to complete the OAuth flow.
 *
 * The component waits for authentication to complete before attempting
 * the code exchange, since the user's session needs to be restored first.
 */
@Component({
  standalone: false,
    selector: 'mj-oauth-callback',
    templateUrl: './oauth-callback.component.html',
    styleUrls: ['./oauth-callback.component.css']
})
export class OAuthCallbackComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    /** Loading state while processing OAuth callback */
    public IsLoading = true;

    /** Error state */
    public HasError = false;

    /** Error message to display */
    public ErrorMessage = '';

    /** Error code from OAuth provider or exchange */
    public ErrorCode = '';

    /** Whether the error is retryable */
    public IsRetryable = false;

    /** Status message shown during processing */
    public StatusMessage = 'Restoring session...';

    /** Timer for polling provider readiness */
    private pollTimer: ReturnType<typeof setInterval> | null = null;

    /** Flag to prevent double processing */
    private isProcessing = false;

    constructor(
        private route: ActivatedRoute,
        private router: Router,
        private cdr: ChangeDetectorRef
    ) {
    super();}

    async ngOnInit(): Promise<void> {
        // Wait for the GraphQL provider to be ready, then process the callback
        await this.waitForProviderAndProcess();
    }

    ngOnDestroy(): void {
        // Clean up the polling timer
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }

    /**
     * Waits for the GraphQL provider to be initialized (indicating auth is complete)
     * then processes the OAuth callback.
     */
    private async waitForProviderAndProcess(): Promise<void> {
        const startTime = Date.now();

        // Check if provider is already ready
        if (this.isProviderReady()) {
            await this.safeProcessCallback();
            return;
        }

        // Poll for provider readiness
        this.StatusMessage = 'Waiting for authentication...';
        this.cdr.detectChanges();

        return new Promise<void>((resolve) => {
            this.pollTimer = setInterval(async () => {
                const elapsed = Date.now() - startTime;

                if (this.isProviderReady()) {
                    if (this.pollTimer) {
                        clearInterval(this.pollTimer);
                        this.pollTimer = null;
                    }
                    await this.safeProcessCallback();
                    resolve();
                    return;
                }

                if (elapsed >= MAX_WAIT_TIME_MS) {
                    if (this.pollTimer) {
                        clearInterval(this.pollTimer);
                        this.pollTimer = null;
                    }
                    this.showError(
                        'timeout',
                        'Timed out waiting for authentication. Please try logging in again.',
                        true
                    );
                    resolve();
                    return;
                }

                // Update status message with progress
                const secondsRemaining = Math.ceil((MAX_WAIT_TIME_MS - elapsed) / 1000);
                this.StatusMessage = `Waiting for authentication... (${secondsRemaining}s)`;
                this.cdr.detectChanges();
            }, POLL_INTERVAL_MS);
        });
    }

    /**
     * Checks if the GraphQL provider is initialized and has a valid token
     */
    private isProviderReady(): boolean {
        try {
            const provider = this.ProviderToUse as GraphQLDataProvider;
            if (!provider) {
                return false;
            }
            const configData = provider.ConfigData;
            if (!configData || !configData.Token || !configData.URL) {
                return false;
            }
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Safely processes the callback, preventing double execution
     */
    private async safeProcessCallback(): Promise<void> {
        if (this.isProcessing) {
            return;
        }
        this.isProcessing = true;

        try {
            await this.processOAuthCallback();
        } catch (error) {
            console.error('[OAuth Callback] Error in processOAuthCallback:', error);
            this.showError('component_error', error instanceof Error ? error.message : String(error), true);
        }
    }

    /**
     * Process the OAuth callback by extracting params and exchanging the code
     */
    private async processOAuthCallback(): Promise<void> {
        const params = this.route.snapshot.queryParams;

        // Check for error from OAuth provider
        if (params['error']) {
            this.showError(
                params['error'] as string,
                params['error_description'] as string || 'Authorization was denied or failed'
            );
            return;
        }

        const code = params['code'] as string;
        const state = params['state'] as string;

        // Validate required parameters
        if (!code) {
            this.showError('missing_code', 'No authorization code received from the OAuth provider');
            return;
        }

        if (!state) {
            this.showError('missing_state', 'No state parameter received from the OAuth provider');
            return;
        }

        // Exchange the code for tokens
        this.StatusMessage = 'Exchanging authorization code...';
        this.cdr.detectChanges();

        try {
            const result = await this.exchangeCode(code, state);

            if (result.success) {
                await this.handleSuccess(result.connectionId);
            } else {
                this.showError(
                    result.errorCode || 'exchange_failed',
                    result.errorMessage || 'Failed to complete authorization',
                    result.isRetryable
                );
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : 'An unexpected error occurred';
            this.showError('network_error', message, true);
        }
    }

    /** Pre-#5674 exchange URL for hosts that have not configured MJAPI_URI: derived from the GraphQL URL. */
    private legacyExchangeUrl(graphqlUrl: string): string {
        if (graphqlUrl.includes('/graphql')) {
            return graphqlUrl.replace('/graphql', '/oauth/exchange');
        }
        return graphqlUrl.replace(/\/$/, '') + '/oauth/exchange';
    }

    /**
     * Call the backend to exchange the authorization code for tokens
     */
    private async exchangeCode(code: string, state: string): Promise<OAuthExchangeResponse> {
        // Get the GraphQL provider - we know it's ready at this point
        const gqlProvider = this.ProviderToUse as GraphQLDataProvider;
        const configData = gqlProvider.ConfigData;

        // The exchange endpoint hangs off the configured MJAPI URL (MJAPI_URI, MJ #5674). Without one,
        // keep the pre-#5674 derivation from the GraphQL URL.
        const apiUrl = configData.MJAPIURL ? `${configData.MJAPIURL}/oauth/exchange` : this.legacyExchangeUrl(configData.URL);

        try {
            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${configData.Token}`
                },
                body: JSON.stringify({ code, state })
            });

            // Parse response regardless of status code
            const data = await response.json();
            return data as OAuthExchangeResponse;
        } catch (fetchError) {
            return {
                success: false,
                errorCode: 'fetch_error',
                errorMessage: fetchError instanceof Error ? fetchError.message : 'Network error during token exchange'
            };
        }
    }

    /**
     * Handle successful OAuth completion
     */
    private async handleSuccess(connectionId?: string): Promise<void> {
        this.IsLoading = false;
        this.StatusMessage = 'Authorization successful! Redirecting...';
        this.cdr.detectChanges();

        const storedPath = await this.readStoredReturnPath();
        await this.clearStoredReturnUrls();

        let returnUrl = storedPath;
        if (!returnUrl || returnUrl.trim() === '' || returnUrl === '/') {
            returnUrl = DEFAULT_MCP_RETURN_PATH;
        }

        // Build the final navigation path
        const finalPath = this.buildFinalPath(returnUrl, connectionId, DEFAULT_MCP_RETURN_PATH);

        // Use window.location for reliable navigation after OAuth
        setTimeout(() => {
            window.location.href = finalPath;
        }, 500);
    }

    /**
     * Builds the final navigation path with success query params
     */
    private buildFinalPath(returnUrl: string, connectionId: string | undefined, defaultPath: string): string {
        try {
            let finalPath: string;

            // If it's a full URL, extract just the path and search
            if (returnUrl.startsWith('http://') || returnUrl.startsWith('https://')) {
                const url = new URL(returnUrl);
                finalPath = url.pathname + url.search;
            } else {
                finalPath = returnUrl;
            }

            // Ensure we have a valid path (not empty or just "/")
            if (!finalPath || finalPath.trim() === '' || finalPath === '/') {
                finalPath = defaultPath;
            }

            // Add success query params
            const separator = finalPath.includes('?') ? '&' : '?';
            finalPath = `${finalPath}${separator}oauth=success`;
            if (connectionId) {
                finalPath += `&connectionId=${connectionId}`;
            }

            return finalPath;
        } catch (e) {
            console.error('[OAuth Callback] Error parsing return URL:', e);
            return `${defaultPath}?oauth=success${connectionId ? `&connectionId=${connectionId}` : ''}`;
        }
    }

    /**
     * Reads the OAuth return path persisted via UserInfoEngine before redirecting out to the provider.
     */
    private async readStoredReturnPath(): Promise<string | null> {
        try {
            await UserInfoEngine.Instance.Config(false, this.ProviderToUse?.CurrentUser, this.ProviderToUse);
            const stored = UserInfoEngine.Instance.GetSetting(MCP_OAUTH_RETURN_PATH_SETTING);
            return stored && stored.trim().length > 0 ? stored.trim() : null;
        } catch {
            return null;
        }
    }

    /**
     * Clears the stored OAuth return path from UserInfoEngine.
     */
    private async clearStoredReturnUrls(): Promise<void> {
        try {
            await UserInfoEngine.Instance.Config(false, this.ProviderToUse?.CurrentUser, this.ProviderToUse);
            await UserInfoEngine.Instance.SetSetting(MCP_OAUTH_RETURN_PATH_SETTING, '');
        } catch {
            // Non-fatal if user settings cannot be updated during callback cleanup
        }
    }

    /**
     * Show error state
     */
    private showError(errorCode: string, message: string, isRetryable = false): void {
        this.IsLoading = false;
        this.HasError = true;
        this.ErrorCode = errorCode;
        this.ErrorMessage = message;
        this.IsRetryable = isRetryable;
        this.cdr.detectChanges();
    }

    /**
     * Handle retry button click
     */
    public async OnRetry(): Promise<void> {
        const returnUrl = (await this.readStoredReturnPath()) || DEFAULT_MCP_RETURN_PATH;
        await this.clearStoredReturnUrls();
        await this.router.navigateByUrl(returnUrl);
    }

    /** @deprecated Use {@link OnRetry}. */
    public async onRetry(): Promise<void> {
      return this.OnRetry();
    }

    /**
     * Handle close button click (return to MCP dashboard)
     */
    public async OnClose(): Promise<void> {
        await this.clearStoredReturnUrls();
        await this.router.navigate([DEFAULT_MCP_RETURN_PATH]);
    }

    /** @deprecated Use {@link OnClose}. */
    public async onClose(): Promise<void> {
      return this.OnClose();
    }
}
