/**
 * @fileoverview AuthGate - Unified authentication middleware for MCP Server.
 *
 * AuthGate handles both API key and OAuth Bearer token authentication,
 * supporting all four auth modes: apiKey, oauth, both, none.
 *
 * The middleware:
 * - Extracts credentials from request headers
 * - Routes to appropriate validation (API key or OAuth)
 * - Creates MCPSessionContext with authenticated user
 * - Returns proper HTTP error responses with WWW-Authenticate headers
 *
 * @module @memberjunction/ai-mcp-server/auth/AuthGate
 */

import type { Request, Response } from 'express';
import type * as http from 'http';
import { RunView, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { GetAPIKeyEngine } from '@memberjunction/api-keys';
import type { MCPSessionContext, AuthMode, AuthResult } from './types.js';
import { GetAuthMode, IsOAuthEnabled } from './OAuthConfig.js';
import { ValidateBearerToken, ResolveOAuthUser } from './TokenValidator.js';
import { Send401Response, Send403Response, Send503Response } from './WWWAuthenticate.js';
import {
  SubstrateActorJwtVerifier,
  type SubstrateActorRunResolver,
} from './SubstrateActorJwtVerifier.js';

/**
 * Credential extraction result from HTTP request.
 */
interface ExtractedCredentials {
  /** API key from x-api-key or x-mj-api-key header */
  apiKey?: string;
  /** Bearer token from Authorization header */
  bearerToken?: string;
  /** Source of API key if found */
  apiKeySource?: 'x-api-key' | 'x-mj-api-key' | 'authorization';
}

/**
 * Configuration for the AuthGate middleware.
 */
export interface AuthGateConfig {
  /** Function to validate API keys (provided by Server.ts) */
  validateApiKey: (  // case-violation-ok-legacy-back-compat: the Model Context Protocol wire shape — these field names ARE the protocol, serialized to every MCP client
    apiKey: string,
    request: Request | http.IncomingMessage
  ) => Promise<{
    valid: boolean;
    user?: UserInfo;
    apiKeyId?: string;
    apiKeyHash?: string;
    error?: string;
  }>;
  /** Function to get system user for 'none' mode */
  getSystemUser: () => UserInfo | undefined;  // case-violation-ok-legacy-back-compat: the Model Context Protocol wire shape — these field names ARE the protocol, serialized to every MCP client
  /**
   * Optional Agent Substrate `actorJwt` verification configuration for keyless callbacks
   * from sandboxed Substrate Actors into MJ MCPServer.
   */
  substrateActorJwt?: {
    verifier: SubstrateActorJwtVerifier;
    resolveRun: SubstrateActorRunResolver;
    resolveUser: (userId: string) => Promise<UserInfo | undefined>;
  };
}

/**
 * Extracts credentials from an HTTP request.
 *
 * Credentials are accepted from headers ONLY — never from URL query parameters,
 * which leak into access logs, proxies, and browser history. Checked in order:
 * 1. x-api-key header
 * 2. x-mj-api-key header
 * 3. Authorization: Bearer header (could be API key or OAuth token)
 *
 * SECURITY: query-parameter API keys (?apiKey=/api_key=) are deliberately NOT accepted —
 * URLs land in access logs, proxy logs, and browser history, leaking the credential.
 *
 * @param request - The incoming HTTP request
 * @returns Extracted credentials
 */
export function ExtractCredentials(request: Request | http.IncomingMessage): ExtractedCredentials {
  const result: ExtractedCredentials = {};

  // Check dedicated API key headers
  const xApiKey = request.headers['x-api-key'] as string | undefined;
  const xMjApiKey = request.headers['x-mj-api-key'] as string | undefined;

  if (xApiKey) {
    result.apiKey = xApiKey;
    result.apiKeySource = 'x-api-key';
  } else if (xMjApiKey) {
    result.apiKey = xMjApiKey;
    result.apiKeySource = 'x-mj-api-key';
  }

  // Check Authorization header
  const authHeader = request.headers['authorization'] as string | undefined;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.substring(7);

    // Determine if this is an API key or OAuth token
    // API keys match the configured format (prefix + encoded entropy)
    const apiKeyEngine = GetAPIKeyEngine();
    if (apiKeyEngine.IsValidAPIKeyFormat(token) || token.startsWith('mj_pk_')) {
      // This is an MJ API key
      if (!result.apiKey) {
        result.apiKey = token;
        result.apiKeySource = 'authorization';
      }
    } else {
      // This is likely an OAuth Bearer token (JWT)
      result.bearerToken = token;
    }
  }

  // SECURITY: API keys in query parameters are no longer accepted — they leak into logs, proxies,
  // browser history and Referer headers, and the key this gate accepts can be the system key. If
  // one is present, warn so callers know to move the key into a header.
  if (!result.apiKey && request.url) {
    try {
      const url = new URL(request.url, `http://${request.headers.host}`);
      if (url.searchParams.has('apiKey') || url.searchParams.has('api_key')) {
        console.warn('[AuthGate] API keys in query parameters are no longer accepted; provide the key via the x-api-key header instead.');
      }
    } catch {
      // URL parsing failed, skip query params
    }
  }

  return result;
}

/** @deprecated Use {@link ExtractCredentials}. */
export function extractCredentials(request: Request | http.IncomingMessage): ExtractedCredentials {
  return ExtractCredentials(request);
}

/**
 * Authenticates a request using the configured auth mode.
 *
 * @param request - The incoming HTTP request
 * @param config - AuthGate configuration with validation functions
 * @returns Authentication result
 */
export async function AuthenticateRequest(
  request: Request | http.IncomingMessage,
  config: AuthGateConfig
): Promise<AuthResult> {
  const mode = GetAuthMode();
  const credentials = ExtractCredentials(request);

  // Mode: none - skip authentication, use system user
  if (mode === 'none') {
    return handleNoneMode(config);
  }

  // Mode: both - try API key first (for backward compatibility), then OAuth
  if (mode === 'both') {
    return handleBothMode(credentials, request, config);
  }

  // Mode: apiKey - only accept API keys
  if (mode === 'apiKey') {
    return handleApiKeyMode(credentials, request, config);
  }

  // Mode: oauth - only accept OAuth tokens
  if (mode === 'oauth') {
    return handleOAuthMode(credentials, config);
  }

  // Should never reach here
  return {
    authenticated: false,
    method: 'none',
    error: {
      status: 401,
      code: 'invalid_mode',
      message: `Unknown auth mode: ${mode}`,
    },
  };
}

/** @deprecated Use {@link AuthenticateRequest}. */
export async function authenticateRequest(
  request: Request | http.IncomingMessage,
  config: AuthGateConfig
): Promise<AuthResult> {
  return AuthenticateRequest(request, config);
}

/**
 * Handles mode='none' - no authentication required.
 */
function handleNoneMode(config: AuthGateConfig): AuthResult {
  const systemUser = config.getSystemUser();
  if (!systemUser) {
    console.error('[AuthGate] mode=none but system user not available');
    return {
      authenticated: false,
      method: 'none',
      error: {
        status: 503,
        code: 'system_user_unavailable',
        message: 'System user not available',
      },
    };
  }

  return {
    authenticated: true,
    method: 'none',
    user: systemUser,
  };
}

/**
 * Handles mode='apiKey' - only API key authentication.
 */
async function handleApiKeyMode(
  credentials: ExtractedCredentials,
  request: Request | http.IncomingMessage,
  config: AuthGateConfig
): Promise<AuthResult> {
  if (!credentials.apiKey) {
    return {
      authenticated: false,
      method: 'apiKey',
      error: {
        status: 401,
        code: 'missing_credentials',
        message: 'API key required. Provide via x-api-key header.',
      },
    };
  }

  return validateApiKeyCredentials(credentials.apiKey, request, config);
}

/**
 * Handles mode='oauth' - only OAuth Bearer token authentication.
 */
async function handleOAuthMode(
  credentials: ExtractedCredentials,
  config: AuthGateConfig
): Promise<AuthResult> {
  if (!credentials.bearerToken) {
    return {
      authenticated: false,
      method: 'oauth',
      error: {
        status: 401,
        code: 'missing_credentials',
        message: 'OAuth Bearer token required.',
      },
    };
  }

  return validateBearerOrSubstrateJwt(credentials.bearerToken, config);
}

/**
 * Handles mode='both' - accept either API key or OAuth token.
 * API key takes precedence for backward compatibility.
 */
async function handleBothMode(
  credentials: ExtractedCredentials,
  request: Request | http.IncomingMessage,
  config: AuthGateConfig
): Promise<AuthResult> {
  // API key takes precedence (backward compatibility)
  if (credentials.apiKey) {
    const result = await validateApiKeyCredentials(credentials.apiKey, request, config);
    if (result.authenticated) {
      return result;
    }
    // API key validation failed - try OAuth / Substrate actorJwt if available
    if (credentials.bearerToken) {
      return validateBearerOrSubstrateJwt(credentials.bearerToken, config);
    }
    return result; // Return API key error
  }

  // No API key - try OAuth / Substrate actorJwt
  if (credentials.bearerToken) {
    return validateBearerOrSubstrateJwt(credentials.bearerToken, config);
  }

  // No credentials provided
  return {
    authenticated: false,
    method: 'oauth',
    error: {
      status: 401,
      code: 'missing_credentials',
      message: 'Authentication required. Provide API key or OAuth token.',
    },
  };
}

/**
 * Loads scopes for an API key from the APIKeyScope entity.
 *
 * @param apiKeyId - The ID of the API key
 * @param contextUser - The system user to run the lookup as
 * @returns Array of scope names
 */
async function loadApiKeyScopes(apiKeyId: string, contextUser?: UserInfo): Promise<string[]> {
  // System API key has all scopes
  if (apiKeyId === 'system') {
    return ['*']; // Wildcard means all scopes
  }

  try {
    const rv = new RunView();
    const result = await rv.RunView<{ Scope: string }>({
      EntityName: 'MJ: API Key Scopes',
      ExtraFilter: `APIKeyID = '${EscapeSQLString(apiKeyId)}'`,
      ResultType: 'simple',
    }, contextUser);

    if (!result.Success) {
      console.warn(`[AuthGate] Failed to load scopes for API key ${apiKeyId}: ${result.ErrorMessage}`);
      return [];
    }

    return result.Results.map((r) => r.Scope).filter(Boolean);
  } catch (error) {
    console.warn(`[AuthGate] Error loading scopes for API key ${apiKeyId}:`, error);
    return [];
  }
}

/**
 * Validates API key credentials.
 */
async function validateApiKeyCredentials(
  apiKey: string,
  request: Request | http.IncomingMessage,
  config: AuthGateConfig
): Promise<AuthResult> {
  try {
    const validation = await config.validateApiKey(apiKey, request);

    if (!validation.valid || !validation.user) {
      return {
        authenticated: false,
        method: 'apiKey',
        error: {
          status: 401,
          code: 'invalid_api_key',
          message: validation.error || 'Invalid API key',
        },
      };
    }

    // Load scopes for this API key
    const scopes = await loadApiKeyScopes(validation.apiKeyId!, config.getSystemUser());

    return {
      authenticated: true,
      method: 'apiKey',
      user: validation.user,
      scopes,
      apiKeyContext: {
        apiKey,
        apiKeyId: validation.apiKeyId!,
        apiKeyHash: validation.apiKeyHash!,
      },
    };
  } catch (error) {
    console.error('[AuthGate] API key validation error:', error);
    return {
      authenticated: false,
      method: 'apiKey',
      error: {
        status: 401,
        code: 'validation_error',
        message: error instanceof Error ? error.message : 'API key validation failed',
      },
    };
  }
}

/**
 * Validates a Bearer token as an Agent Substrate `actorJwt` when configured (matching `sub: actor/...`),
 * falling back to standard OAuth Bearer validation otherwise.
 */
async function validateBearerOrSubstrateJwt(
  token: string,
  config: AuthGateConfig
): Promise<AuthResult> {
  if (config.substrateActorJwt && isLikelySubstrateActorJwt(token)) {
    const verified = await config.substrateActorJwt.verifier.Verify(
      token,
      config.substrateActorJwt.resolveRun
    );
    if (verified.valid === false) {
      const failure = verified as { valid: false; statusCode: 401 | 403; reason: string };
      return {
        authenticated: false,
        method: 'oauth',
        error: {
          status: failure.statusCode,
          code: failure.statusCode === 403 ? 'actor_run_inactive' : 'invalid_token',
          message: failure.reason,
        },
      };
    }
    const user = verified.run.UserId
      ? await config.substrateActorJwt.resolveUser(verified.run.UserId)
      : config.getSystemUser();
    if (!user) {
      return {
        authenticated: false,
        method: 'oauth',
        error: {
          status: 403,
          code: 'access_denied',
          message: 'Access denied',
        },
      };
    }
    return {
      authenticated: true,
      method: 'oauth',
      user,
      scopes: ['*'],
    };
  }
  return validateOAuthCredentials(token);
}

function isLikelySubstrateActorJwt(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { sub?: unknown };
    return typeof payload.sub === 'string' && payload.sub.startsWith('actor/');
  } catch {
    return false;
  }
}

/**
 * Validates OAuth Bearer token credentials.
 *
 * Audience validation uses the auth provider's configured audience
 * (auto-populated from environment variables like WEB_CLIENT_ID for Azure AD),
 * matching the same approach as MJExplorer.
 */
async function validateOAuthCredentials(token: string): Promise<AuthResult> {
  // Validate the token - audience is derived from the auth provider
  const validation = await ValidateBearerToken(token);

  if (!validation.valid || !validation.userInfo) {
    const errorCode = validation.error?.code || 'invalid_token';
    const errorMessage = validation.error?.message || 'Token validation failed';

    // Check for provider unavailable
    if (errorCode === 'provider_unavailable') {
      console.error('[AuthGate] OAuth provider unavailable');
      return {
        authenticated: false,
        method: 'oauth',
        error: {
          status: 503,
          code: errorCode,
          message: errorMessage,
        },
      };
    }

    return {
      authenticated: false,
      method: 'oauth',
      error: {
        status: 401,
        code: errorCode,
        message: errorMessage,
      },
    };
  }

  // Resolve user in MemberJunction
  const userResult = await ResolveOAuthUser(validation.userInfo);

  if (userResult.error) {
    const is403 = userResult.error.code === 'user_not_found' || userResult.error.code === 'user_inactive';
    if (is403) {
      // SECURITY: keep the detailed reason (which includes the probed email) server-side only.
      // Returning distinct "user not found" vs. signature-failure responses lets any IdP token
      // holder enumerate which emails exist in MemberJunction.
      console.warn(`[AuthGate] OAuth user resolution denied (${userResult.error.code}): ${userResult.error.message}`);
      return {
        authenticated: false,
        method: 'oauth',
        error: {
          status: 403,
          code: 'access_denied',
          message: 'Access denied',
        },
      };
    }
    return {
      authenticated: false,
      method: 'oauth',
      error: {
        status: 401,
        code: userResult.error.code,
        message: userResult.error.message,
      },
    };
  }

  const payload = validation.payload!;

  // Extract scopes from payload if available (proxy-issued tokens have 'scopes' claim)
  const scopes = (payload as { scopes?: string[] }).scopes;

  console.log(`[AuthGate] Authenticated via OAuth: ${validation.userInfo.email} (issuer: ${payload.iss}${scopes ? `, scopes: ${scopes.length}` : ''})`);

  return {
    authenticated: true,
    method: 'oauth',
    user: userResult.user!,
    scopes, // Unified scopes field
    oauthContext: {
      issuer: payload.iss!,
      subject: payload.sub!,
      email: validation.userInfo.email!,
      expiresAt: new Date((payload.exp || 0) * 1000),
      scopes,
    },
  };
}

/**
 * Converts an AuthResult to MCPSessionContext.
 * This maintains backward compatibility with existing Server.ts code.
 *
 * @param result - The authentication result
 * @returns MCPSessionContext for use with MCP handlers
 */
export function ToSessionContext(result: AuthResult): MCPSessionContext {
  if (!result.authenticated || !result.user) {
    throw new Error('Cannot create session context from unauthenticated result');
  }

  // Map oauthContext.expiresAt to oauth.tokenExpiresAt for MCPSessionContext
  const oauth = result.oauthContext
    ? {
        issuer: result.oauthContext.issuer,
        subject: result.oauthContext.subject,
        email: result.oauthContext.email,
        tokenExpiresAt: result.oauthContext.expiresAt,
        scopes: result.oauthContext.scopes,
      }
    : undefined;

  return {
    user: result.user,
    authMethod: result.method,
    scopes: result.scopes, // Unified scopes from either auth method
    apiKey: result.apiKeyContext?.apiKey,
    apiKeyId: result.apiKeyContext?.apiKeyId,
    apiKeyHash: result.apiKeyContext?.apiKeyHash,
    oauth,
  };
}

/** @deprecated Use {@link ToSessionContext}. */
export function toSessionContext(result: AuthResult): MCPSessionContext {
  return ToSessionContext(result);
}

/**
 * Sends an appropriate error response based on the AuthResult.
 *
 * @param res - Express response object
 * @param result - The authentication result containing error details
 */
export function SendAuthErrorResponse(res: Response, result: AuthResult): void {
  if (result.authenticated) {
    throw new Error('Cannot send error response for authenticated result');
  }

  const error = result.error!;

  if (error.status === 503) {
    Send503Response(res, error.message);
  } else if (error.status === 403) {
    Send403Response(res, error.message, error.message);
  } else {
    // 401 Unauthorized
    const options = IsOAuthEnabled() ? {} : { resourceMetadataUrl: undefined };
    Send401Response(res, error.message, options);
  }
}

/** @deprecated Use {@link SendAuthErrorResponse}. */
export function sendAuthErrorResponse(res: Response, result: AuthResult): void {
  return SendAuthErrorResponse(res, result);
}
