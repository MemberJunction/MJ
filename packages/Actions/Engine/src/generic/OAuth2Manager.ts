import { DescribeTokenEndpointFailure } from '@memberjunction/global';
import { Buffer } from 'node:buffer';

/** Default timeout (30s) for OAuth2 token endpoint requests when OAuth2Config.requestTimeoutMs is unset. */
const DEFAULT_TOKEN_REQUEST_TIMEOUT_MS = 30_000;
/** Default byte ceiling (1 MiB) for OAuth2 token endpoint response bodies when OAuth2Config.maxResponseBytes is unset. */
const DEFAULT_MAX_TOKEN_RESPONSE_BYTES = 1024 * 1024;

/**
 * Configuration options for OAuth2Manager
 */
export interface OAuth2Config {
    /**
     * OAuth2 client ID
     */
    clientId: string;

    /**
     * OAuth2 client secret
     */
    clientSecret: string;

    /**
     * Token endpoint URL (e.g., 'https://api.example.com/oauth/token')
     */
    tokenEndpoint: string;

    /**
     * Authorization endpoint URL (e.g., 'https://api.example.com/oauth/authorize')
     * Only needed for authorization_code flow
     */
    authorizationEndpoint?: string;

    /**
     * Redirect URI for authorization_code flow
     */
    redirectUri?: string;

    /**
     * OAuth2 scopes to request
     */
    scopes?: string[];

    /**
     * Initial access token (if already obtained)
     */
    accessToken?: string;

    /**
     * Initial refresh token (if available)
     */
    refreshToken?: string;

    /**
     * Initial token expiration timestamp (milliseconds since epoch)
     */
    tokenExpiresAt?: number;

    /**
     * Buffer time in milliseconds before token expiration to trigger refresh (default: 60000 = 1 minute)
     */
    refreshBufferMs?: number;

    /** Timeout in milliseconds for token endpoint requests (default: 30000 = 30 seconds) */
    requestTimeoutMs?: number; // case-violation-ok-legacy-back-compat: matches existing camelCase OAuth2Config properties

    /** Maximum allowed byte length of token endpoint responses (default: 1048576 = 1 MiB) */
    maxResponseBytes?: number; // case-violation-ok-legacy-back-compat: matches existing camelCase OAuth2Config properties

    /**
     * Custom transformation for token response (for non-standard OAuth2 implementations)
     */
    tokenResponseTransform?: (response: any) => OAuth2TokenResponse;

    /**
     * Custom transformation for token request body (for provider-specific requirements)
     */
    tokenRequestTransform?: (params: Record<string, string>) => Record<string, string>;

    /**
     * Additional headers to include in token requests
     */
    additionalHeaders?: Record<string, string>;

    /**
     * Callback invoked when tokens are updated (for persistence)
     */
    onTokenUpdate?: (tokens: OAuth2TokenData) => void | Promise<void>;
}

/**
 * Standard OAuth2 token response
 */
export interface OAuth2TokenResponse {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    token_type?: string;
    scope?: string;
}

/**
 * OAuth2 token data with computed expiration
 */
export interface OAuth2TokenData {
    accessToken: string;
    refreshToken?: string;
    expiresAt: number;
    tokenType?: string;
    scope?: string;
}

/** OAuth2 parameters whose values must come from the manager configuration or explicit state argument. */
const RESERVED_AUTH_URL_PARAMS: ReadonlySet<string> = new Set([
    'client_id',
    'response_type',
    'redirect_uri',
    'scope',
    'state'
]);

/**
 * Generic OAuth2 token manager supporting multiple grant types and automatic token refresh.
 *
 * This class provides a standardized way to handle OAuth2 authentication flows including:
 * - Authorization code flow (with PKCE support)
 * - Client credentials flow
 * - Refresh token flow
 * - Direct access token usage
 *
 * Features:
 * - Automatic token refresh before expiration
 * - Thread-safe token refresh (prevents concurrent refresh requests)
 * - Provider customization hooks for non-standard OAuth2 implementations
 * - Token persistence callbacks
 * - Support for multiple grant types
 *
 * @example
 * ```typescript
 * // Initialize with client credentials
 * const oauth = new OAuth2Manager({
 *   clientId: 'your-client-id',
 *   clientSecret: 'your-client-secret',
 *   tokenEndpoint: 'https://api.example.com/oauth/token',
 *   authorizationEndpoint: 'https://api.example.com/oauth/authorize',
 *   scopes: ['read', 'write']
 * });
 *
 * // Get a valid access token (auto-refreshes if needed)
 * const token = await oauth.getAccessToken();
 *
 * // Use the token in API requests
 * const response = await fetch('https://api.example.com/data', {
 *   headers: { 'Authorization': `Bearer ${token}` }
 * });
 * ```
 */
export class OAuth2Manager {
    private config: Required<Omit<OAuth2Config, 'authorizationEndpoint' | 'redirectUri' | 'scopes' | 'accessToken' | 'refreshToken' | 'tokenExpiresAt' | 'tokenResponseTransform' | 'tokenRequestTransform' | 'additionalHeaders' | 'onTokenUpdate'>> & Pick<OAuth2Config, 'authorizationEndpoint' | 'redirectUri' | 'scopes' | 'tokenResponseTransform' | 'tokenRequestTransform' | 'additionalHeaders' | 'onTokenUpdate'> & {
        requestTimeoutMs: number;
        maxResponseBytes: number;
    };

    private accessToken: string | null = null;
    private refreshToken: string | null = null;
    private tokenExpiresAt: number = 0;

    private refreshPromise: Promise<string> | null = null;

    /**
     * Creates a new OAuth2Manager instance
     *
     * @param config - OAuth2 configuration options
     */
    constructor(config: OAuth2Config) {
        this.config = {
            clientId: config.clientId,
            clientSecret: config.clientSecret,
            tokenEndpoint: config.tokenEndpoint,
            authorizationEndpoint: config.authorizationEndpoint,
            redirectUri: config.redirectUri,
            scopes: config.scopes,
            refreshBufferMs: config.refreshBufferMs ?? 60000, // Default 1 minute buffer
            requestTimeoutMs: this.resolvePositiveInt(config.requestTimeoutMs, DEFAULT_TOKEN_REQUEST_TIMEOUT_MS, 'requestTimeoutMs'),
            maxResponseBytes: this.resolvePositiveInt(config.maxResponseBytes, DEFAULT_MAX_TOKEN_RESPONSE_BYTES, 'maxResponseBytes'),
            tokenResponseTransform: config.tokenResponseTransform,
            tokenRequestTransform: config.tokenRequestTransform,
            additionalHeaders: config.additionalHeaders,
            onTokenUpdate: config.onTokenUpdate
        };

        // Initialize with provided tokens if available
        if (config.accessToken) {
            this.accessToken = config.accessToken;
        }
        if (config.refreshToken) {
            this.refreshToken = config.refreshToken;
        }
        if (config.tokenExpiresAt) {
            this.tokenExpiresAt = config.tokenExpiresAt;
        }
    }

    private resolvePositiveInt(value: number | undefined, fallback: number, name: string): number {
        if (value === undefined) {
            return fallback;
        }
        if (!Number.isInteger(value) || value <= 0) {
            throw new Error(`${name} must be a positive integer`);
        }
        return value;
    }

    private assertContentLengthWithinLimit(response: Response, maxBytes: number): void {
        const contentLength = response.headers?.get?.('content-length');
        if (contentLength == null) {
            return;
        }

        const parsedContentLength = Number(contentLength);
        if (Number.isFinite(parsedContentLength) && parsedContentLength > maxBytes) {
            throw new Error(`Token response exceeded maximum allowed size of ${maxBytes} bytes`);
        }
    }

    private async readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
        this.assertContentLengthWithinLimit(response, maxBytes);

        if (response.body && typeof response.body.getReader === 'function') {
            const reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let totalBytes = 0;

            while (true) {
                const { done, value } = await reader.read();
                if (done) {
                    break;
                }
                if (value) {
                    chunks.push(value);
                    totalBytes += value.byteLength;
                    if (totalBytes > maxBytes) {
                        await reader.cancel().catch(() => {});
                        throw new Error(`Token response exceeded maximum allowed size of ${maxBytes} bytes`);
                    }
                }
            }

            return Buffer.concat(chunks).toString('utf8');
        }

        const text = await response.text();
        if (Buffer.byteLength(text, 'utf8') > maxBytes) {
            throw new Error(`Token response exceeded maximum allowed size of ${maxBytes} bytes`);
        }
        return text;
    }

    /**
     * Gets the authorization URL for the authorization code flow
     *
     * @param state - Optional state parameter for CSRF protection
     * @param additionalParams - Additional query parameters to include
     * @returns The authorization URL
     */
    public GetAuthorizationUrl(state?: string, additionalParams?: Record<string, string>): string {
        if (!this.config.authorizationEndpoint) {
            throw new Error('Authorization endpoint not configured');
        }

        const params = new URLSearchParams();
        params.set('client_id', this.config.clientId);
        params.set('response_type', 'code');

        if (additionalParams) {
            for (const [key, value] of Object.entries(additionalParams)) {
                if (RESERVED_AUTH_URL_PARAMS.has(key.toLowerCase())) {
                    throw new Error(
                        `Reserved OAuth2 parameter "${key}" cannot be overridden via additionalParams`
                    );
                }
                params.append(key, value);
            }
        }

        if (this.config.redirectUri) {
            params.set('redirect_uri', this.config.redirectUri);
        }

        if (this.config.scopes && this.config.scopes.length > 0) {
            params.set('scope', this.config.scopes.join(' '));
        }

        if (state) {
            params.set('state', state);
        }

        return `${this.config.authorizationEndpoint}?${params.toString()}`;
    }

    /** @deprecated Use {@link GetAuthorizationUrl}. */
    public getAuthorizationUrl(state?: string, additionalParams?: Record<string, string>): string {
        return this.GetAuthorizationUrl(state, additionalParams);
    }

    /**
     * Exchanges an authorization code for an access token
     *
     * @param code - The authorization code received from the authorization endpoint
     * @returns The token data
     */
    public async ExchangeAuthorizationCode(code: string): Promise<OAuth2TokenData> {
        const params: Record<string, string> = {
            grant_type: 'authorization_code',
            code,
            client_id: this.config.clientId,
            client_secret: this.config.clientSecret
        };

        if (this.config.redirectUri) {
            params.redirect_uri = this.config.redirectUri;
        }

        return this.requestToken(params);
    }

    /** @deprecated Use {@link ExchangeAuthorizationCode}. */
    public async exchangeAuthorizationCode(code: string): Promise<OAuth2TokenData> {
        return this.ExchangeAuthorizationCode(code);
    }

    /**
     * Obtains an access token using client credentials flow
     *
     * @returns The token data
     */
    public async GetClientCredentialsToken(): Promise<OAuth2TokenData> {
        const params: Record<string, string> = {
            grant_type: 'client_credentials',
            client_id: this.config.clientId,
            client_secret: this.config.clientSecret
        };

        if (this.config.scopes && this.config.scopes.length > 0) {
            params.scope = this.config.scopes.join(' ');
        }

        return this.requestToken(params);
    }

    /** @deprecated Use {@link GetClientCredentialsToken}. */
    public async getClientCredentialsToken(): Promise<OAuth2TokenData> {
        return this.GetClientCredentialsToken();
    }

    /**
     * Refreshes the access token using the refresh token
     *
     * @returns The new token data
     * @throws Error if no refresh token is available
     */
    public async RefreshAccessToken(): Promise<OAuth2TokenData> {
        if (!this.refreshToken) {
            throw new Error('No refresh token available');
        }

        const params: Record<string, string> = {
            grant_type: 'refresh_token',
            refresh_token: this.refreshToken,
            client_id: this.config.clientId,
            client_secret: this.config.clientSecret
        };

        return this.requestToken(params);
    }

    /** @deprecated Use {@link RefreshAccessToken}. */
    public async refreshAccessToken(): Promise<OAuth2TokenData> {
        return this.RefreshAccessToken();
    }

    /**
     * Gets a valid access token, automatically refreshing if needed
     *
     * This is the main method to use when you need an access token for API requests.
     * It handles token refresh automatically if the current token is expired or about to expire.
     *
     * @returns A valid access token
     * @throws Error if no token is available and cannot be obtained
     */
    public async GetAccessToken(): Promise<string> {
        // If we have a valid token, return it
        if (this.accessToken && this.IsTokenValid()) {
            return this.accessToken;
        }

        // If a refresh is already in progress, wait for it
        if (this.refreshPromise) {
            return this.refreshPromise;
        }

        // Start a new refresh operation
        this.refreshPromise = this.performTokenRefresh();

        try {
            const token = await this.refreshPromise;
            return token;
        } finally {
            this.refreshPromise = null;
        }
    }

    /** @deprecated Use {@link GetAccessToken}. */
    public async getAccessToken(): Promise<string> {
        return this.GetAccessToken();
    }

    /**
     * Performs the actual token refresh operation
     *
     * @private
     * @returns The new access token
     */
    private async performTokenRefresh(): Promise<string> {
        try {
            let tokenData: OAuth2TokenData;

            if (this.refreshToken) {
                // Use refresh token if available
                tokenData = await this.RefreshAccessToken();
            } else {
                // Fall back to client credentials if no refresh token
                tokenData = await this.GetClientCredentialsToken();
            }

            return tokenData.accessToken;
        } catch (error) {
            throw new Error(`Failed to refresh access token: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Makes a token request to the OAuth2 server
     *
     * @private
     * @param params - Token request parameters
     * @returns The token data
     */
    private async requestToken(params: Record<string, string>): Promise<OAuth2TokenData> {
        const controller = new AbortController();
        let timedOut = false;
        const timeoutId = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, this.config.requestTimeoutMs);

        try {
            // Allow provider-specific transformations
            const requestParams = this.config.tokenRequestTransform
                ? this.config.tokenRequestTransform(params)
                : params;

            const headers: Record<string, string> = {
                'Content-Type': 'application/x-www-form-urlencoded',
                ...this.config.additionalHeaders
            };

            const response = await fetch(this.config.tokenEndpoint, {
                method: 'POST',
                headers,
                body: new URLSearchParams(requestParams),
                signal: controller.signal
            });

            if (!response.ok) {
                // SECURITY: never put the raw response body in the error message. Token
                // endpoints routinely echo the failing request back in their error body,
                // and that request carries `client_secret` (and, on a refresh, the
                // refresh token). Only the RFC 6749 §5.2 error fields are surfaced —
                // they describe the failure and by spec carry no credentials.
                const errorText = await this.readBoundedResponseText(response, this.config.maxResponseBytes);
                throw new Error(
                    `Token request failed: ${response.status} ${response.statusText}` +
                    `${DescribeTokenEndpointFailure(errorText)}`
                );
            }

            this.assertContentLengthWithinLimit(response, this.config.maxResponseBytes);
            let responseData: unknown;
            if ((response.body && typeof response.body.getReader === 'function') || typeof response.text === 'function') {
                responseData = JSON.parse(await this.readBoundedResponseText(response, this.config.maxResponseBytes));
            } else {
                // Backwards compatibility for lightweight mocks that only implement json().
                responseData = await response.json();
            }

            // Allow provider-specific response transformations
            const tokenResponse = this.config.tokenResponseTransform
                ? this.config.tokenResponseTransform(responseData)
                : responseData as OAuth2TokenResponse;

            // Update internal state
            this.accessToken = tokenResponse.access_token;

            if (tokenResponse.refresh_token) {
                this.refreshToken = tokenResponse.refresh_token;
            }

            if (tokenResponse.expires_in) {
                this.tokenExpiresAt = Date.now() + (tokenResponse.expires_in * 1000);
            } else {
                // If no expires_in, assume token is long-lived (1 year)
                this.tokenExpiresAt = Date.now() + (365 * 24 * 60 * 60 * 1000);
            }

            const tokenData: OAuth2TokenData = {
                accessToken: this.accessToken,
                refreshToken: this.refreshToken || undefined,
                expiresAt: this.tokenExpiresAt,
                tokenType: tokenResponse.token_type,
                scope: tokenResponse.scope
            };

            // Invoke token update callback if provided
            if (this.config.onTokenUpdate) {
                await this.config.onTokenUpdate(tokenData);
            }

            return tokenData;
        } catch (error) {
            if (timedOut) {
                throw new Error(`OAuth2 token request failed: Request timed out after ${this.config.requestTimeoutMs}ms`);
            }
            throw new Error(`OAuth2 token request failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            clearTimeout(timeoutId);
        }
    }

    /**
     * Checks if the current access token is valid (exists and not expired)
     *
     * @returns True if the token is valid, false otherwise
     */
    public IsTokenValid(): boolean {
        if (!this.accessToken) {
            return false;
        }

        // Check if token is expired or about to expire (within buffer time)
        const now = Date.now();
        const expiresWithBuffer = this.tokenExpiresAt - this.config.refreshBufferMs;

        return now < expiresWithBuffer;
    }

    /** @deprecated Use {@link IsTokenValid}. */
    public isTokenValid(): boolean {
        return this.IsTokenValid();
    }

    /**
     * Sets the access token directly (for cases where token is obtained externally)
     *
     * @param accessToken - The access token
     * @param refreshToken - Optional refresh token
     * @param expiresIn - Optional expiration time in seconds
     */
    public SetTokens(accessToken: string, refreshToken?: string, expiresIn?: number): void {
        this.accessToken = accessToken;

        if (refreshToken) {
            this.refreshToken = refreshToken;
        }

        if (expiresIn) {
            this.tokenExpiresAt = Date.now() + (expiresIn * 1000);
        }

        // Invoke token update callback if provided
        if (this.config.onTokenUpdate) {
            this.config.onTokenUpdate({
                accessToken: this.accessToken,
                refreshToken: this.refreshToken || undefined,
                expiresAt: this.tokenExpiresAt
            });
        }
    }

    /** @deprecated Use {@link SetTokens}. */
    public setTokens(accessToken: string, refreshToken?: string, expiresIn?: number): void {
        return this.SetTokens(accessToken, refreshToken, expiresIn);
    }

    /**
     * Clears all stored tokens
     */
    public ClearTokens(): void {
        this.accessToken = null;
        this.refreshToken = null;
        this.tokenExpiresAt = 0;
    }

    /** @deprecated Use {@link ClearTokens}. */
    public clearTokens(): void {
        return this.ClearTokens();
    }

    /**
     * Gets the current token state (for debugging or persistence)
     *
     * @returns The current token data or null if no tokens are available
     */
    public GetTokenState(): OAuth2TokenData | null {
        if (!this.accessToken) {
            return null;
        }

        return {
            accessToken: this.accessToken,
            refreshToken: this.refreshToken || undefined,
            expiresAt: this.tokenExpiresAt
        };
    }

    /** @deprecated Use {@link GetTokenState}. */
    public getTokenState(): OAuth2TokenData | null {
        return this.GetTokenState();
    }
}
