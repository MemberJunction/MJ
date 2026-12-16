/**
 * @fileoverview Abstract base class for Identity Directory & Provisioning providers.
 *
 * Concrete drivers extend {@link BaseIdentityDirectoryProvider} and register themselves with
 * `@RegisterClass(BaseIdentityDirectoryProvider, '<providerKey>')` so any MJ application or
 * downstream package (such as BC-SaaS) can consume directory operations without vendor lock-in.
 */

import { RequiresSubclass } from '@memberjunction/global';
import {
  type AddIdentityDomainInput,
  type DeprovisionIdentityUserInput,
  type EnsureExternalOrganizationInput,
  type IdentityDirectoryCapabilities,
  type IdentityDirectoryDomain,
  type IdentityDirectoryErrorCode,
  type IdentityDirectoryMembership,
  type IdentityDirectoryOrganization,
  type IdentityDirectoryProviderConfig,
  type IdentityDirectoryResult,
  type IdentityInvitationResult,
  type IIdentityDirectoryProvider,
  type InviteIdentityUserInput,
  type ProvisionIdentityUserInput,
  type RemoveIdentityDomainInput,
  type VerifyIdentityDomainInput,
} from './IIdentityDirectoryProvider.js';

/** Default outbound HTTP timeout for directory API calls (10 s balances responsiveness with cold IdP responses). */
const DEFAULT_HTTP_TIMEOUT_MS = 10_000;

/** Upper bound on paginated directory list calls to prevent runaway memory/loop exhaustion on misbehaving APIs. */
export const MAX_DIRECTORY_PAGINATION_PAGES = 50;

/** Shape of an HTTP response returned by {@link BaseIdentityDirectoryProvider.RequestJson}. */
export interface DirectoryHttpResponse<T = unknown> {
  Ok: boolean;
  Status: number;
  Data: T | null;
  RawText: string;
  ErrorMessage?: string;
  /** Optional explicit error code preserved from pre-request failures (e.g. OAuth token acquisition). */
  ErrorCode?: IdentityDirectoryErrorCode;
}

/** Options for {@link BaseIdentityDirectoryProvider.RequestJson}. */
export interface DirectoryHttpRequestOptions {
  Method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  Url: string;
  Headers?: Record<string, string>;
  Body?: unknown;
  FormEncodedBody?: Record<string, string>;
  TimeoutMs?: number;
}

/** Linear-time helper stripping trailing `'/'` characters without backtracking regexes. */
export function TrimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end--;
  }
  return value.slice(0, end);
}

/** Linear-time helper stripping leading and trailing occurrences of a single ASCII character. */
export function TrimChar(value: string, charCode: number): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === charCode) {
    start++;
  }
  while (end > start && value.charCodeAt(end - 1) === charCode) {
    end--;
  }
  return value.slice(start, end);
}

/**
 * Validates that a configurable directory API base or token URL is a well-formed `https:` URL
 * without embedded credentials (`user:pass@`), query strings, or hash fragments.
 * Returns the normalized URL with trailing slashes removed, or `null` when invalid.
 */
export function ValidateHttpsBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    return TrimTrailingSlashes(parsed.toString());
  } catch {
    return null;
  }
}

/**
 * Validates a bare RFC hostname (such as an Auth0 tenant domain) without schemes,
 * userinfo (`@`), paths, ports, query strings, or whitespace.
 */
export function ValidateHostname(raw: string): string | null {
  let cleaned = raw.trim();
  if (!cleaned) {
    return null;
  }
  if (cleaned.toLowerCase().startsWith('https://')) {
    cleaned = cleaned.slice('https://'.length);
  }
  cleaned = TrimTrailingSlashes(cleaned).toLowerCase();
  if (!cleaned || cleaned.length > 253) {
    return null;
  }
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    const ok =
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 46 ||
      code === 45;
    if (!ok) {
      return null;
    }
  }
  if (cleaned.startsWith('.') || cleaned.endsWith('.') || cleaned.includes('..')) {
    return null;
  }
  const labels = cleaned.split('.');
  if (labels.length < 2) {
    return null;
  }
  for (const label of labels) {
    if (label.length === 0 || label.length > 63 || label.startsWith('-') || label.endsWith('-')) {
      return null;
    }
  }
  try {
    const parsed = new URL(`https://${cleaned}`);
    if (parsed.hostname !== cleaned || parsed.port || parsed.username || parsed.password) {
      return null;
    }
    return cleaned;
  } catch {
    return null;
  }
}

/**
 * Validates a redirect URL (e.g. Entra B2B invitation redirect) as a clean `https:` URL
 * without embedded userinfo credentials.
 */
export function ValidateHttpsRedirectUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Validates a single URL path segment (ID, slug, domain, or user key) before interpolation.
 * Blocks dot-traversal segments (`'.'`, `'..'`), slashes, query/fragment delimiters,
 * control characters, and pre-encoded `%2e`/`%2f`/`%5c` smuggling sequences.
 */
export function ValidatePathSegment(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) {
    return null;
  }
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (
      code <= 31 ||
      code === 127 ||
      code === 47 || // '/'
      code === 92 || // '\'
      code === 63 || // '?'
      code === 35 // '#'
    ) {
      return null;
    }
  }
  return trimmed;
}

/**
 * Base implementation of {@link IIdentityDirectoryProvider}.
 *
 * Marked `@RequiresSubclass()` so `ClassFactory.CreateInstance` returns `null` (and
 * {@link IdentityDirectoryProviderFactory.CreateProvider} throws cleanly) for unregistered
 * driver keys rather than returning a hollow base instance.
 */
@RequiresSubclass()
export abstract class BaseIdentityDirectoryProvider implements IIdentityDirectoryProvider {
  public readonly Name: string;
  public readonly ProviderKey: string;
  public readonly DisplayName: string;
  public abstract readonly ExternalTenantClaimName: string;
  public abstract readonly Capabilities: Readonly<IdentityDirectoryCapabilities>;

  protected readonly expectedIssuer: string | undefined;
  protected readonly timeoutMs: number;
  private readonly rawConfig: Readonly<IdentityDirectoryProviderConfig>;

  constructor(config: IdentityDirectoryProviderConfig) {
    const name = typeof config.Name === 'string' ? config.Name.trim() : '';
    const type = typeof config.Type === 'string' ? config.Type.trim().toLowerCase() : '';
    if (!name || !type) {
      throw new Error('IdentityDirectoryProviderConfig requires non-empty Name and Type.');
    }
    this.rawConfig = config;
    this.Name = name;
    this.ProviderKey = type;
    this.DisplayName = config.DisplayName?.trim() || name;
    const configuredIssuer =
      typeof config.ExpectedIssuer === 'string'
        ? config.ExpectedIssuer.trim()
        : typeof config.issuer === 'string'
          ? config.issuer.trim()
          : '';
    this.expectedIssuer = configuredIssuer ? TrimTrailingSlashes(configuredIssuer.toLowerCase()) : undefined;
    this.timeoutMs =
      typeof config.TimeoutMs === 'number' && Number.isFinite(config.TimeoutMs) && config.TimeoutMs > 0
        ? config.TimeoutMs
        : DEFAULT_HTTP_TIMEOUT_MS;
  }

  public abstract ValidateConfig(): boolean;

  /**
   * Checks whether a verified JWT `iss` claim belongs to this provider.
   * When `ExpectedIssuer` (or `issuer`) is configured on the provider, enforces exact match;
   * otherwise delegates to {@link MatchesDefaultIssuer}.
   */
  public MatchesIssuer(issuer: string): boolean {
    const normalized = TrimTrailingSlashes(issuer.trim().toLowerCase());
    if (!normalized) {
      return false;
    }
    if (this.expectedIssuer) {
      return normalized === this.expectedIssuer;
    }
    return this.MatchesDefaultIssuer(normalized);
  }

  /**
   * Subclasses override to match their provider's canonical issuer domain/pattern when
   * `ExpectedIssuer` was not explicitly configured. Defaults to fail-closed (`false`)
   * so custom plugins must either configure `ExpectedIssuer` or override explicitly.
   */
  protected MatchesDefaultIssuer(_normalizedIssuer: string): boolean {
    return false;
  }

  /**
   * Extracts the external tenant/organization identifier from verified JWT claims using
   * {@link ExternalTenantClaimName}. Uses `Object.hasOwn` to avoid prototype lookups and
   * validates `claims.iss` via {@link MatchesIssuer} when present (rejecting empty or
   * non-string `iss` values) to block cross-provider claim confusion.
   */
  public ExtractExternalTenantID(claims: Record<string, unknown> | null | undefined): string | null {
    if (!claims || typeof claims !== 'object') {
      return null;
    }
    if (Object.hasOwn(claims, 'iss') && claims['iss'] !== undefined) {
      const iss = claims['iss'];
      if (typeof iss !== 'string' || !this.MatchesIssuer(iss)) {
        return null;
      }
    }
    if (!Object.hasOwn(claims, this.ExternalTenantClaimName)) {
      return null;
    }
    const raw = claims[this.ExternalTenantClaimName];
    if (typeof raw !== 'string') {
      return null;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  public async EnsureExternalOrganization(
    _input: EnsureExternalOrganizationInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization>> {
    return this.UnsupportedResult('EnsureExternalOrganization');
  }

  public async GetExternalOrganization(
    _externalOrganizationID: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization>> {
    return this.UnsupportedResult('GetExternalOrganization');
  }

  public async ListDomains(
    _externalOrganizationID?: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryDomain[]>> {
    return this.UnsupportedResult('ListDomains');
  }

  public async AddDomain(
    _input: AddIdentityDomainInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryDomain>> {
    return this.UnsupportedResult('AddDomain');
  }

  public async VerifyDomain(
    _input: VerifyIdentityDomainInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryDomain>> {
    return this.UnsupportedResult('VerifyDomain');
  }

  public async RemoveDomain(
    _input: RemoveIdentityDomainInput
  ): Promise<IdentityDirectoryResult<void>> {
    return this.UnsupportedResult('RemoveDomain');
  }

  public async InviteUser(
    _input: InviteIdentityUserInput
  ): Promise<IdentityDirectoryResult<IdentityInvitationResult>> {
    return this.UnsupportedResult('InviteUser');
  }

  public async ProvisionUser(
    _input: ProvisionIdentityUserInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryMembership>> {
    return this.UnsupportedResult('ProvisionUser');
  }

  public async DeprovisionUser(
    _input: DeprovisionIdentityUserInput
  ): Promise<IdentityDirectoryResult<void>> {
    return this.UnsupportedResult('DeprovisionUser');
  }

  public async ListMemberships(
    _externalOrganizationID?: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryMembership[]>> {
    return this.UnsupportedResult('ListMemberships');
  }

  public Dispose(): void {
    // Subclasses holding cached tokens or timers override this.
  }

  /** Helper returning a standardized `NOT_SUPPORTED` result for unsupported provider capabilities. */
  protected UnsupportedResult<T = void>(operation: string): IdentityDirectoryResult<T> {
    return {
      Success: false,
      ErrorCode: 'NOT_SUPPORTED',
      Message: `${this.DisplayName} directory provider does not support ${operation}.`,
    };
  }

  /** Helper returning a standardized `NOT_CONFIGURED` result when required credentials are absent. */
  protected NotConfiguredResult<T = void>(): IdentityDirectoryResult<T> {
    return {
      Success: false,
      ErrorCode: 'NOT_CONFIGURED',
      Message: `${this.DisplayName} directory provider is not configured.`,
    };
  }

  /** Reads a trimmed non-empty string value from the initial config bag across candidate keys. */
  protected ReadConfigString(...keys: string[]): string | undefined {
    for (const key of keys) {
      if (!Object.hasOwn(this.rawConfig, key)) {
        continue;
      }
      const value = this.rawConfig[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
    }
    return undefined;
  }

  /** Resolves an `IdentityDirectoryErrorCode` from a failed HTTP response, preserving explicit `ErrorCode`. */
  protected ResolveHttpErrorCode<T>(res: DirectoryHttpResponse<T>): IdentityDirectoryErrorCode {
    if (res.ErrorCode) {
      return res.ErrorCode;
    }
    return res.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(res.Status);
  }

  /** Maps an HTTP status code to a standardized {@link IdentityDirectoryErrorCode}. */
  protected MapHttpStatusToErrorCode(status: number): IdentityDirectoryErrorCode {
    if (status === 401 || status === 403) {
      return 'UNAUTHORIZED';
    }
    if (status === 404) {
      return 'NOT_FOUND';
    }
    if (status === 409) {
      return 'CONFLICT';
    }
    if (status === 400 || status === 422) {
      return 'INVALID_INPUT';
    }
    return 'UPSTREAM_ERROR';
  }

  /**
   * Executes an outbound HTTP request with timeout protection and strict JSON validation.
   * Never throws on non-2xx responses; malformed 2xx JSON fails closed with `Ok: false`.
   */
  protected async RequestJson<T = unknown>(
    options: DirectoryHttpRequestOptions
  ): Promise<DirectoryHttpResponse<T>> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(options.Headers ?? {}),
    };

    let body: string | undefined;
    if (options.FormEncodedBody) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(options.FormEncodedBody).toString();
    } else if (options.Body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.Body);
    }

    const timeout =
      typeof options.TimeoutMs === 'number' &&
      Number.isFinite(options.TimeoutMs) &&
      options.TimeoutMs > 0
        ? options.TimeoutMs
        : this.timeoutMs;

    try {
      const response = await fetch(options.Url, {
        method: options.Method,
        headers,
        body,
        signal: AbortSignal.timeout(timeout),
      });

      const rawText = await response.text();
      let data: T | null = null;
      let parseFailed = false;
      if (rawText.trim().length > 0) {
        try {
          data = JSON.parse(rawText) as T;
        } catch {
          data = null;
          parseFailed = true;
        }
      }

      if (!response.ok) {
        return {
          Ok: false,
          Status: response.status,
          Data: data,
          RawText: rawText,
          ErrorMessage: this.ExtractApiErrorMessage(data, rawText, response.status),
        };
      }

      if (response.status !== 204 && parseFailed) {
        return {
          Ok: false,
          Status: response.status,
          Data: null,
          RawText: rawText,
          ErrorMessage: `${this.DisplayName} API returned malformed JSON (HTTP ${response.status}).`,
        };
      }

      return {
        Ok: true,
        Status: response.status,
        Data: data,
        RawText: rawText,
      };
    } catch (error: unknown) {
      const isTimeout =
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError');
      const message = error instanceof Error ? error.message : String(error);
      return {
        Ok: false,
        Status: 0,
        Data: null,
        RawText: '',
        ErrorMessage: isTimeout
          ? `${this.DisplayName} directory request timed out after ${timeout}ms.`
          : `${this.DisplayName} directory request failed: ${message}`,
      };
    }
  }

  /**
   * Extracts a clean human-readable message from common IdP error response shapes
   * (WorkOS `{ message, errors }`, Auth0 `{ message, error_description }`,
   * Microsoft Graph `{ error: { message } }`, Google `{ error: { message, errors } }`).
   */
  protected ExtractApiErrorMessage(parsed: unknown, rawText: string, status: number): string {
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const nestedErrors = this.extractNestedErrorMessages(obj.errors);
      if (typeof obj.message === 'string' && obj.message.trim().length > 0) {
        return nestedErrors.length > 0
          ? `${obj.message.trim()} (${nestedErrors.join('; ')})`
          : obj.message.trim();
      }
      if (typeof obj.error_description === 'string' && obj.error_description.trim().length > 0) {
        return obj.error_description.trim();
      }
      if (obj.error && typeof obj.error === 'object') {
        const errObj = obj.error as Record<string, unknown>;
        const subErrors = this.extractNestedErrorMessages(errObj.errors);
        if (typeof errObj.message === 'string' && errObj.message.trim().length > 0) {
          return subErrors.length > 0
            ? `${errObj.message.trim()} (${subErrors.join('; ')})`
            : errObj.message.trim();
        }
      }
      if (typeof obj.error === 'string' && obj.error.trim().length > 0) {
        return obj.error.trim();
      }
      if (nestedErrors.length > 0) {
        return nestedErrors.join('; ');
      }
    }

    const trimmed = rawText.trim();
    if (trimmed.length > 0 && trimmed.length <= 300) {
      return trimmed;
    }
    return `${this.DisplayName} API returned HTTP ${status}.`;
  }

  private extractNestedErrorMessages(errors: unknown): string[] {
    if (!Array.isArray(errors)) {
      return [];
    }
    const messages: string[] = [];
    for (const entry of errors) {
      if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        if (typeof rec.message === 'string' && rec.message.trim().length > 0) {
          messages.push(rec.message.trim());
        } else if (typeof rec.code === 'string' && rec.code.trim().length > 0) {
          messages.push(rec.code.trim());
        }
      } else if (typeof entry === 'string' && entry.trim().length > 0) {
        messages.push(entry.trim());
      }
    }
    return messages;
  }
}
