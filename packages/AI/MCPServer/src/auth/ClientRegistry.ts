/**
 * @fileoverview Client Registry for Dynamic Client Registration (RFC 7591)
 *
 * Manages dynamically registered OAuth clients for the MCP Server OAuth proxy.
 *
 * With a signing secret, a registration lives in the client ID itself (see
 * `SignedClientRegistration.ts`): nothing is stored, so it survives restarts and redeploys and
 * does not expire unless a lifetime is configured. Without one, clients are stored in memory with
 * a TTL and are lost when the process stops.
 *
 * @module @memberjunction/ai-mcp-server/auth/ClientRegistry
 */

import * as crypto from 'crypto';
import type {
  ClientRegistrationRequest,
  ClientRegistrationResponse,
  RegisteredClient,
} from './OAuthProxyTypes.js';
import { ClientRegistrationSigner } from './SignedClientRegistration.js';

/** How long an in-memory registration lasts when no lifetime is configured. */
const DEFAULT_IN_MEMORY_CLIENT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Configuration options for the ClientRegistry.
 */
export interface ClientRegistryOptions {
  /**
   * Lifetime of a registration in milliseconds; `0` means it never expires. When unset, a signed
   * registration never expires and an in-memory one lasts 24 hours.
   */
  clientTtlMs?: number;  // case-violation-ok-legacy-back-compat: the Model Context Protocol wire shape — these field names ARE the protocol, serialized to every MCP client
  /**
   * The server's secret. When set, registrations are carried in signed client IDs and nothing is
   * stored; every server instance that shares the secret accepts them.
   */
  SigningSecret?: string;
  /** Interval for cleanup of expired clients in milliseconds (default: 1 hour) */
  cleanupIntervalMs?: number;  // case-violation-ok-legacy-back-compat: the Model Context Protocol wire shape — these field names ARE the protocol, serialized to every MCP client
  /** Whether client secrets expire (default: false for MCP clients) */
  secretsExpire?: boolean;  // case-violation-ok-legacy-back-compat: the Model Context Protocol wire shape — these field names ARE the protocol, serialized to every MCP client
  /** TTL for client secrets if they expire (default: 0 = never) */
  secretTtlMs?: number;  // case-violation-ok-legacy-back-compat: the Model Context Protocol wire shape — these field names ARE the protocol, serialized to every MCP client
}

/**
 * Default configuration values.
 */
const DEFAULT_OPTIONS = {
  cleanupIntervalMs: 60 * 60 * 1000, // 1 hour
  secretsExpire: false,
  secretTtlMs: 0,
};

/**
 * Registry for dynamically registered OAuth clients.
 *
 * Implements RFC 7591 Dynamic Client Registration for MCP clients. Registrations are signed into
 * the client ID when a signing secret is configured, and otherwise stored in memory with a TTL
 * and cleaned up automatically.
 *
 * @example
 * ```typescript
 * const registry = new ClientRegistry();
 *
 * // Register a new client
 * const response = registry.registerClient({
 *   redirect_uris: ['http://localhost:8080/callback'],
 *   client_name: 'Claude Code',
 *   grant_types: ['authorization_code'],
 *   response_types: ['code'],
 * });
 *
 * // Validate a client
 * const client = registry.getClient(response.client_id);
 * if (client && registry.validateClientSecret(client, providedSecret)) {
 *   // Client is valid
 * }
 * ```
 */
export class ClientRegistry {
  private clients: Map<string, RegisteredClient> = new Map();
  private options: Required<Omit<ClientRegistryOptions, 'SigningSecret'>>;
  private readonly signer: ClientRegistrationSigner | null;
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(options: ClientRegistryOptions = {}) {
    this.signer = options.SigningSecret ? new ClientRegistrationSigner(options.SigningSecret) : null;
    this.options = {
      cleanupIntervalMs: options.cleanupIntervalMs ?? DEFAULT_OPTIONS.cleanupIntervalMs,
      secretsExpire: options.secretsExpire ?? DEFAULT_OPTIONS.secretsExpire,
      secretTtlMs: options.secretTtlMs ?? DEFAULT_OPTIONS.secretTtlMs,
      // A signed registration costs the server nothing to keep, so by default it does not expire.
      clientTtlMs: options.clientTtlMs ?? (this.signer ? 0 : DEFAULT_IN_MEMORY_CLIENT_TTL_MS),
    };
    this.startCleanupTimer();
  }

  /**
   * Registers a new OAuth client per RFC 7591.
   *
   * @param request - The client registration request
   * @returns The registration response with client_id and client_secret
   * @throws ClientRegistrationTooLargeError when a signed registration does not fit in a client ID
   */
  RegisterClient(request: ClientRegistrationRequest): ClientRegistrationResponse {
    if (this.signer) {
      return this.registerSignedClient(this.signer, request);
    }

    // Generate unique client ID
    const clientId = this.generateClientId();

    // Generate client secret
    const clientSecret = this.generateClientSecret();
    const clientSecretHash = this.hashSecret(clientSecret);

    const now = Date.now();

    // Determine secret expiration
    const secretExpiresAt = this.options.secretsExpire
      ? now + this.options.secretTtlMs
      : 0;

    // Apply defaults for grant types and response types
    const grantTypes = request.grant_types ?? ['authorization_code'];
    const responseTypes = request.response_types ?? ['code'];
    const tokenEndpointAuthMethod = request.token_endpoint_auth_method ?? 'client_secret_basic';

    // Create registered client record
    const client: RegisteredClient = {
      clientId,
      clientSecretHash,
      clientSecret, // Stored temporarily, cleared after response
      registeredAt: now,
      secretExpiresAt,
      redirectUris: request.redirect_uris,
      clientName: request.client_name,
      clientUri: request.client_uri,
      logoUri: request.logo_uri,
      grantTypes,
      responseTypes,
      tokenEndpointAuthMethod,
      scope: request.scope,
    };

    // Store client
    this.clients.set(clientId, client);

    // client_name comes from an unauthenticated registration body: strip line breaks (CWE-117 log
    // injection). Kept inline in this exact form so CodeQL's js/log-injection recognizes it; the
    // second replace drops the Unicode line/paragraph separators U+2028/U+2029. The body is only cast,
    // not validated, so String() turns an array or object client_name into text instead of throwing.
    const safeClientName = String(request.client_name ?? 'unnamed').replace(/\n|\r/g, '').replace(/[\u2028\u2029]/g, '');
    console.log(`OAuth Proxy: Registered client ${clientId} (${safeClientName})`);

    // Build response per RFC 7591 section 3.2.1
    const response: ClientRegistrationResponse = {
      client_id: clientId,
      client_secret: clientSecret,
      client_id_issued_at: Math.floor(now / 1000),
      client_secret_expires_at: secretExpiresAt > 0 ? Math.floor(secretExpiresAt / 1000) : 0,
      redirect_uris: request.redirect_uris,
      client_name: request.client_name,
      client_uri: request.client_uri,
      logo_uri: request.logo_uri,
      grant_types: grantTypes,
      response_types: responseTypes,
      token_endpoint_auth_method: tokenEndpointAuthMethod,
      scope: request.scope,
    };

    // Clear plain text secret from stored client (only hash is kept)
    client.clientSecret = undefined;

    return response;
  }

  /** @deprecated Use {@link RegisterClient}. */
  registerClient(request: ClientRegistrationRequest): ClientRegistrationResponse {
    return this.RegisterClient(request);
  }

  /**
   * Gets a registered client by ID.
   *
   * @param clientId - The client ID to look up
   * @returns The registered client, or undefined if not found or expired
   */
  GetClient(clientId: string): RegisteredClient | undefined {
    if (this.signer && ClientRegistrationSigner.LooksSigned(clientId)) {
      return this.readSignedClient(this.signer, clientId);
    }

    const client = this.clients.get(clientId);
    if (!client) {
      return undefined;
    }

    // Check if client has expired
    if (this.isClientExpired(client)) {
      this.clients.delete(clientId);
      return undefined;
    }

    return client;
  }

  /** @deprecated Use {@link GetClient}. */
  getClient(clientId: string): RegisteredClient | undefined {
    return this.GetClient(clientId);
  }

  /**
   * Validates a client secret against a registered client.
   *
   * @param client - The registered client
   * @param providedSecret - The secret to validate
   * @returns true if the secret is valid
   */
  ValidateClientSecret(client: RegisteredClient, providedSecret: string): boolean {
    if (!client.clientSecretHash) {
      // Public client (no secret required)
      return true;
    }

    // Check if secret has expired
    if (client.secretExpiresAt > 0 && Date.now() > client.secretExpiresAt) {
      return false;
    }

    const providedHash = this.hashSecret(providedSecret);
    return crypto.timingSafeEqual(
      Uint8Array.from(Buffer.from(client.clientSecretHash)),
      Uint8Array.from(Buffer.from(providedHash))
    );
  }

  /** @deprecated Use {@link ValidateClientSecret}. */
  validateClientSecret(client: RegisteredClient, providedSecret: string): boolean {
    return this.ValidateClientSecret(client, providedSecret);
  }

  /**
   * Validates that a redirect URI is allowed for a client.
   *
   * @param client - The registered client
   * @param redirectUri - The redirect URI to validate
   * @returns true if the redirect URI is allowed
   */
  ValidateRedirectUri(client: RegisteredClient, redirectUri: string): boolean {
    // Exact match required per RFC 6749 section 3.1.2.3
    return client.redirectUris.includes(redirectUri);
  }

  /** @deprecated Use {@link ValidateRedirectUri}. */
  validateRedirectUri(client: RegisteredClient, redirectUri: string): boolean {
    return this.ValidateRedirectUri(client, redirectUri);
  }

  /**
   * Validates that a grant type is allowed for a client.
   *
   * @param client - The registered client
   * @param grantType - The grant type to validate
   * @returns true if the grant type is allowed
   */
  ValidateGrantType(client: RegisteredClient, grantType: string): boolean {
    return client.grantTypes.includes(grantType);
  }

  /** @deprecated Use {@link ValidateGrantType}. */
  validateGrantType(client: RegisteredClient, grantType: string): boolean {
    return this.ValidateGrantType(client, grantType);
  }

  /**
   * Removes a client from the registry.
   *
   * @param clientId - The client ID to remove
   * @returns true if the client was removed
   */
  RemoveClient(clientId: string): boolean {
    const removed = this.clients.delete(clientId);
    if (removed) {
      console.log(`OAuth Proxy: Removed client ${clientId}`);
    }
    return removed;
  }

  /** @deprecated Use {@link RemoveClient}. */
  removeClient(clientId: string): boolean {
    return this.RemoveClient(clientId);
  }

  /**
   * Gets the number of registered clients.
   */
  get Size(): number {
    return this.clients.size;
  }

  /** @deprecated Use {@link Size}. */
  get size(): number {
    return this.Size;
  }

  /**
   * Stops the cleanup timer and clears all clients.
   * Call this when shutting down the server.
   */
  Shutdown(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.clients.clear();
    console.log('OAuth Proxy: Client registry shut down');
  }

  /** @deprecated Use {@link Shutdown}. */
  shutdown(): void {
    return this.Shutdown();
  }

  /**
   * Registers a client by signing its registration into the client ID. Nothing is stored.
   */
  private registerSignedClient(signer: ClientRegistrationSigner, request: ClientRegistrationRequest): ClientRegistrationResponse {
    const now = Date.now();
    // The registration body is only cast, not validated, so keep what has the right shape.
    const grantTypes = Array.isArray(request.grant_types) && request.grant_types.every((g) => typeof g === 'string')
      ? request.grant_types
      : ['authorization_code'];
    const tokenEndpointAuthMethod = typeof request.token_endpoint_auth_method === 'string'
      ? request.token_endpoint_auth_method
      : 'client_secret_basic';
    const clientId = signer.Encode({
      RedirectUris: request.redirect_uris.filter((uri) => typeof uri === 'string'),
      ClientName: typeof request.client_name === 'string' ? request.client_name : undefined,
      GrantTypes: grantTypes,
      TokenEndpointAuthMethod: tokenEndpointAuthMethod,
      IssuedAtMs: now,
    });

    // Same sanitizing as the in-memory path below; see the comment there.
    const safeClientName = String(request.client_name ?? 'unnamed').replace(/\n|\r/g, '').replace(/[\u2028\u2029]/g, '');
    console.log(`OAuth Proxy: Registered client ${clientId.slice(0, 16)}… (${safeClientName})`);

    return {
      client_id: clientId,
      client_secret: signer.SecretFor(clientId),
      client_id_issued_at: Math.floor(now / 1000),
      client_secret_expires_at: 0,
      redirect_uris: request.redirect_uris,
      client_name: request.client_name,
      client_uri: request.client_uri,
      logo_uri: request.logo_uri,
      grant_types: grantTypes,
      response_types: request.response_types ?? ['code'],
      token_endpoint_auth_method: tokenEndpointAuthMethod,
      scope: request.scope,
    };
  }

  /**
   * Rebuilds a client from its signed client ID.
   *
   * @returns undefined when this server's key did not sign the ID, or the registration has expired
   */
  private readSignedClient(signer: ClientRegistrationSigner, clientId: string): RegisteredClient | undefined {
    const registration = signer.Decode(clientId);
    if (!registration) {
      return undefined;
    }
    const client: RegisteredClient = {
      clientId,
      clientSecretHash: this.hashSecret(signer.SecretFor(clientId)),
      registeredAt: registration.IssuedAtMs,
      secretExpiresAt: 0,
      redirectUris: registration.RedirectUris,
      clientName: registration.ClientName,
      grantTypes: registration.GrantTypes,
      responseTypes: ['code'],
      tokenEndpointAuthMethod: registration.TokenEndpointAuthMethod,
    };
    return this.isClientExpired(client) ? undefined : client;
  }

  /**
   * Generates a unique client ID.
   */
  private generateClientId(): string {
    // Format: mcp_{random_bytes}
    const randomBytes = crypto.randomBytes(16).toString('hex');
    return `mcp_${randomBytes}`;
  }

  /**
   * Generates a secure client secret.
   */
  private generateClientSecret(): string {
    // 32 bytes = 256 bits of entropy
    return crypto.randomBytes(32).toString('base64url');
  }

  /**
   * Hashes a client secret for storage.
   */
  private hashSecret(secret: string): string {
    return crypto.createHash('sha256').update(secret).digest('hex');
  }

  /**
   * Checks if a client has expired based on TTL. A TTL of 0 means registrations never expire.
   */
  private isClientExpired(client: RegisteredClient): boolean {
    if (this.options.clientTtlMs <= 0) {
      return false;
    }
    const expirationTime = client.registeredAt + this.options.clientTtlMs;
    return Date.now() > expirationTime;
  }

  /**
   * Starts the periodic cleanup timer.
   */
  private startCleanupTimer(): void {
    this.cleanupTimer = setInterval(() => {
      this.cleanupExpiredClients();
    }, this.options.cleanupIntervalMs);

    // Don't prevent process exit
    this.cleanupTimer.unref();
  }

  /**
   * Removes expired clients from the registry.
   */
  private cleanupExpiredClients(): void {
    let cleanedCount = 0;
    const now = Date.now();

    for (const [clientId, client] of this.clients.entries()) {
      if (this.isClientExpired(client)) {
        this.clients.delete(clientId);
        cleanedCount++;
      }
    }

    if (cleanedCount > 0) {
      console.log(`OAuth Proxy: Cleaned up ${cleanedCount} expired client(s)`);
    }
  }
}

/**
 * Singleton instance of the ClientRegistry.
 * Use this for the shared registry across the application.
 */
let registryInstance: ClientRegistry | null = null;

/**
 * Gets the singleton ClientRegistry instance.
 *
 * @param options - Options to use when creating the registry (only used on first call)
 * @returns The shared ClientRegistry instance
 */
export function GetClientRegistry(options?: ClientRegistryOptions): ClientRegistry {
  if (!registryInstance) {
    registryInstance = new ClientRegistry(options);
  }
  return registryInstance;
}

/** @deprecated Use {@link GetClientRegistry}. */
export function getClientRegistry(options?: ClientRegistryOptions): ClientRegistry {
  return GetClientRegistry(options);
}

/**
 * Resets the singleton registry (for testing).
 */
export function ResetClientRegistry(): void {
  if (registryInstance) {
    registryInstance.shutdown();
    registryInstance = null;
  }
}

/** @deprecated Use {@link ResetClientRegistry}. */
export function resetClientRegistry(): void {
  return ResetClientRegistry();
}
