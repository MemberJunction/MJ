/**
 * @fileoverview Microsoft Entra ID (formerly Azure AD / MSAL) implementation of
 * {@link BaseIdentityDirectoryProvider}.
 *
 * Uses Microsoft Graph (`https://graph.microsoft.com/v1.0`) with OAuth2 `client_credentials`
 * tokens acquired from `https://login.microsoftonline.com/<tenantId>/oauth2/v2.0/token`
 * (cached via {@link OAuthTokenCache} with single-flight deduplication and automatic 401 retry)
 * or a pre-acquired Graph access token.
 *
 * Supports tenant inspection, paginated verified domain listing/addition/verification/removal,
 * B2B guest invitations (with HTTPS redirect validation), user provisioning, user disablement
 * (deprovisioning), and paginated directory user listing.
 */

import { RegisterClass } from '@memberjunction/global';
import {
  BaseIdentityDirectoryProvider,
  type DirectoryHttpResponse,
  MAX_DIRECTORY_PAGINATION_PAGES,
  ValidateHttpsBaseUrl,
  ValidateHttpsRedirectUrl,
  ValidatePathSegment,
} from '../BaseIdentityDirectoryProvider.js';
import { ValidateOrganizationEmailDomain } from '../EmailDomainValidation.js';
import { OAuthTokenCache } from '../OAuthTokenCache.js';
import {
  type AddIdentityDomainInput,
  type DeprovisionIdentityUserInput,
  type EnsureExternalOrganizationInput,
  type IdentityDirectoryCapabilities,
  type IdentityDirectoryDomain,
  type IdentityDirectoryMembership,
  type IdentityDirectoryOrganization,
  type IdentityDirectoryProviderConfig,
  type IdentityDirectoryResult,
  type IdentityInvitationResult,
  type InviteIdentityUserInput,
  type ProvisionIdentityUserInput,
  type RemoveIdentityDomainInput,
  type VerifyIdentityDomainInput,
} from '../IIdentityDirectoryProvider.js';

const DEFAULT_GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0';
const DEFAULT_LOGIN_BASE_URL = 'https://login.microsoftonline.com';

interface EntraTokenResponse {
  access_token?: string;
  expires_in?: number;
}

interface EntraDomainPayload {
  id: string;
  isVerified?: boolean;
}

interface EntraOrganizationPayload {
  id: string;
  displayName?: string;
  verifiedDomains?: Array<{ name?: string }>;
}

interface EntraInvitationPayload {
  id: string;
  invitedUserEmailAddress?: string;
  inviteRedeemUrl?: string;
  status?: string;
}

interface EntraUserPayload {
  id: string;
  mail?: string | null;
  userPrincipalName?: string;
  displayName?: string;
  accountEnabled?: boolean;
}

interface GraphCollectionResponse<T> {
  value?: T[];
  '@odata.nextLink'?: string;
}

/**
 * Microsoft Entra ID (`msal`) Identity Directory & Provisioning provider.
 *
 * Verified Microsoft Entra ID JWTs carry the tenant identifier in the `tid` claim.
 */
@RegisterClass(BaseIdentityDirectoryProvider, 'msal')
export class EntraDirectoryProvider extends BaseIdentityDirectoryProvider {
  public readonly ExternalTenantClaimName = 'tid';

  public readonly Capabilities: Readonly<IdentityDirectoryCapabilities> = Object.freeze({
    SupportsOrganizations: false,
    SupportsDomainManagement: true,
    SupportsDomainVerification: true,
    SupportsAutoVerifyDomain: false,
    SupportsInvitations: true,
    SupportsUserProvisioning: true,
    SupportsUserDeprovisioning: true,
    SupportsMembershipListing: true,
  });

  private readonly tenantId: string | null;
  private readonly clientId: string | undefined;
  private readonly clientSecret: string | undefined;
  private readonly staticToken: string | undefined;
  private readonly graphBaseUrl: string | null;
  private readonly graphOrigin: string | null;
  private readonly loginBaseUrl: string | null;
  private readonly defaultInviteRedirectUrl: string | null;
  private readonly tokenCache = new OAuthTokenCache();

  constructor(config: IdentityDirectoryProviderConfig) {
    super({
      ...config,
      DisplayName: config.DisplayName ?? 'Microsoft Entra ID',
    });
    const rawTenant = this.ReadConfigString('tenantId', 'ENTRA_TENANT_ID', 'TENANT_ID');
    this.tenantId = rawTenant ? ValidatePathSegment(rawTenant) : null;
    // Prefer dedicated Graph/management daemon client credentials ahead of OIDC web `clientId`.
    this.clientId = this.ReadConfigString(
      'graphClientId',
      'managementClientId',
      'ENTRA_CLIENT_ID',
      'clientId',
      'WEB_CLIENT_ID'
    );
    this.clientSecret = this.ReadConfigString(
      'graphClientSecret',
      'managementClientSecret',
      'ENTRA_CLIENT_SECRET',
      'clientSecret',
      'CLIENT_SECRET'
    );
    this.staticToken = this.ReadConfigString('accessToken', 'ENTRA_GRAPH_ACCESS_TOKEN');
    this.graphBaseUrl = ValidateHttpsBaseUrl(
      this.ReadConfigString('graphBaseUrl', 'ENTRA_GRAPH_BASE_URL') ?? DEFAULT_GRAPH_BASE_URL
    );
    this.graphOrigin = this.graphBaseUrl ? new URL(this.graphBaseUrl).origin : null;
    this.loginBaseUrl = ValidateHttpsBaseUrl(
      this.ReadConfigString('loginBaseUrl', 'ENTRA_LOGIN_BASE_URL') ?? DEFAULT_LOGIN_BASE_URL
    );
    const rawRedirect = this.ReadConfigString('inviteRedirectUrl', 'ENTRA_INVITE_REDIRECT_URL');
    this.defaultInviteRedirectUrl = rawRedirect ? ValidateHttpsRedirectUrl(rawRedirect) : null;
  }

  /**
   * Builds an Entra directory config from environment variables.
   * Requires `ENTRA_TENANT_ID` (or `TENANT_ID`) plus dedicated Microsoft Graph credentials:
   * either `ENTRA_GRAPH_ACCESS_TOKEN` or (`ENTRA_CLIENT_ID` + `ENTRA_CLIENT_SECRET`).
   * Deliberately does NOT fall back to inbound OIDC web-app vars (`WEB_CLIENT_ID`/`CLIENT_SECRET`)
   * so interactive OIDC deployments without Graph application permissions do not silently register
   * a broken directory provider.
   */
  public static ConfigFromEnvironment(
    env: NodeJS.ProcessEnv
  ): IdentityDirectoryProviderConfig | null {
    const tenantId = env.ENTRA_TENANT_ID?.trim() || env.TENANT_ID?.trim();
    if (!tenantId) {
      return null;
    }
    const staticToken = env.ENTRA_GRAPH_ACCESS_TOKEN?.trim();
    const clientId = env.ENTRA_CLIENT_ID?.trim();
    const clientSecret = env.ENTRA_CLIENT_SECRET?.trim();
    if (!staticToken && (!clientId || !clientSecret)) {
      return null;
    }

    const rawLoginBase = env.ENTRA_LOGIN_BASE_URL?.trim() || undefined;
    const issuerBase = ValidateHttpsBaseUrl(rawLoginBase ?? DEFAULT_LOGIN_BASE_URL) ?? DEFAULT_LOGIN_BASE_URL;

    return {
      Name: 'azure',
      Type: 'msal',
      DisplayName: 'Microsoft Entra ID',
      ExpectedIssuer: `${issuerBase}/${tenantId}/v2.0`,
      tenantId,
      graphClientId: clientId,
      graphClientSecret: clientSecret,
      accessToken: staticToken,
      graphBaseUrl: env.ENTRA_GRAPH_BASE_URL?.trim() || undefined,
      loginBaseUrl: rawLoginBase,
      inviteRedirectUrl: env.ENTRA_INVITE_REDIRECT_URL?.trim() || undefined,
    };
  }

  public ValidateConfig(): boolean {
    if (!this.tenantId || !this.graphBaseUrl || !this.loginBaseUrl) {
      return false;
    }
    return Boolean(this.staticToken || (this.clientId && this.clientSecret));
  }

  protected override MatchesDefaultIssuer(normalizedIssuer: string): boolean {
    if (!this.loginBaseUrl) {
      return false;
    }
    try {
      const parsed = new URL(normalizedIssuer);
      if (parsed.protocol !== 'https:') {
        return false;
      }
      const host = parsed.hostname.toLowerCase();
      const configuredLoginHost = new URL(this.loginBaseUrl).hostname.toLowerCase();
      const hostMatches =
        host === configuredLoginHost ||
        (configuredLoginHost === 'login.microsoftonline.com' && host === 'sts.windows.net');
      if (!hostMatches) {
        return false;
      }
      const tid = this.tenantId?.trim().toLowerCase();
      if (tid && tid !== 'common' && tid !== 'organizations' && tid !== 'consumers') {
        const pathLower = parsed.pathname.toLowerCase();
        return pathLower === `/${tid}` || pathLower.startsWith(`/${tid}/`);
      }
      return true;
    } catch {
      return false;
    }
  }

  public override Dispose(): void {
    this.tokenCache.Dispose();
  }

  public override async EnsureExternalOrganization(
    input: EnsureExternalOrganizationInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    if (input.EmailDomain && input.EmailDomain.trim().length > 0) {
      const validation = ValidateOrganizationEmailDomain(input.EmailDomain);
      if (!validation.Valid) {
        return {
          Success: false,
          ErrorCode: 'INVALID_INPUT',
          Message: validation.Error ?? 'Invalid email domain.',
        };
      }
    }
    // Entra tenants cannot be created via Graph; return the configured tenant record.
    const existing = await this.GetExternalOrganization(this.tenantId ?? '');
    if (!existing.Success || !existing.Data) {
      return existing;
    }
    return { Success: true, Created: false, Data: existing.Data };
  }

  public override async GetExternalOrganization(
    externalOrganizationID: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = this.assertMatchingTenant(externalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const orgRes = await this.requestGraph<GraphCollectionResponse<EntraOrganizationPayload>>(
      'GET',
      '/organization'
    );
    if (!orgRes.Ok) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(orgRes),
        Message: orgRes.ErrorMessage ?? 'Failed to fetch Microsoft Entra organization.',
      };
    }

    const org = orgRes.Data?.value?.[0];
    if (!org) {
      return {
        Success: false,
        ErrorCode: 'NOT_FOUND',
        Message: 'No Microsoft Entra organization returned for this tenant.',
      };
    }

    const requested = externalOrganizationID.trim();
    if (requested && org.id.toLowerCase() !== requested.toLowerCase()) {
      return {
        Success: false,
        ErrorCode: 'NOT_FOUND',
        Message: `Configured Entra tenant (${org.id}) does not match requested tenant (${requested}).`,
      };
    }

    const domainsRes = await this.listDomainsForConfiguredTenant();
    if (!domainsRes.Success || !domainsRes.Data) {
      return {
        Success: false,
        ErrorCode: domainsRes.ErrorCode ?? 'UPSTREAM_ERROR',
        Message: domainsRes.Message ?? 'Failed to list Microsoft Entra domains.',
      };
    }

    return {
      Success: true,
      Data: {
        ExternalOrganizationID: org.id,
        Name: org.displayName ?? org.id,
        Domains: domainsRes.Data,
      },
    };
  }

  public override async ListDomains(
    externalOrganizationID?: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryDomain[]>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = this.assertMatchingTenant(externalOrganizationID);
    if (tenantError) {
      return tenantError;
    }
    return this.listDomainsForConfiguredTenant();
  }

  private async listDomainsForConfiguredTenant(): Promise<IdentityDirectoryResult<IdentityDirectoryDomain[]>> {

    const domains: IdentityDirectoryDomain[] = [];
    let nextUrl: string | null = `${this.graphBaseUrl ?? ''}/domains`;

    for (let page = 0; page < MAX_DIRECTORY_PAGINATION_PAGES; page++) {
      const res = await this.requestGraphUrl<GraphCollectionResponse<EntraDomainPayload>>('GET', nextUrl);
      if (!res.Ok) {
        return {
          Success: false,
          ErrorCode: this.ResolveHttpErrorCode(res),
          Message: res.ErrorMessage ?? 'Failed to list Microsoft Entra domains.',
        };
      }
      for (const d of res.Data?.value ?? []) {
        domains.push(this.mapDomain(d));
      }
      const rawNext = res.Data?.['@odata.nextLink']?.trim();
      if (!rawNext) {
        return { Success: true, Data: domains };
      }
      nextUrl = this.validateSameOriginNextLink(rawNext);
      if (!nextUrl) {
        return {
          Success: false,
          ErrorCode: 'UPSTREAM_ERROR',
          Message: 'Microsoft Graph returned an invalid or cross-origin @odata.nextLink.',
        };
      }
    }

    return {
      Success: false,
      ErrorCode: 'UPSTREAM_ERROR',
      Message: `Microsoft Entra domain listing exceeded safety limit of ${MAX_DIRECTORY_PAGINATION_PAGES} pages.`,
    };
  }

  public override async AddDomain(
    input: AddIdentityDomainInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryDomain>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = this.assertMatchingTenant(input.ExternalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const validation = ValidateOrganizationEmailDomain(input.Domain);
    if (!validation.Valid || !validation.Normalized) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: validation.Error ?? 'Invalid email domain.',
      };
    }

    const res = await this.requestGraph<EntraDomainPayload>('POST', '/domains', {
      id: validation.Normalized,
    });
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to add domain to Microsoft Entra ID.',
      };
    }

    return { Success: true, Created: true, Data: this.mapDomain(res.Data) };
  }

  public override async VerifyDomain(
    input: VerifyIdentityDomainInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryDomain>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = this.assertMatchingTenant(input.ExternalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const domainID = ValidatePathSegment(input.DomainID);
    if (!domainID) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'A valid DomainID is required.' };
    }

    const res = await this.requestGraph<EntraDomainPayload>(
      'POST',
      `/domains/${encodeURIComponent(domainID)}/verify`
    );
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to verify Microsoft Entra domain.',
      };
    }

    return { Success: true, Data: this.mapDomain(res.Data) };
  }

  public override async RemoveDomain(
    input: RemoveIdentityDomainInput
  ): Promise<IdentityDirectoryResult<void>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = this.assertMatchingTenant(input.ExternalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const domainID = ValidatePathSegment(input.DomainID);
    if (!domainID) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'A valid DomainID is required.' };
    }

    const res = await this.requestGraph<unknown>(
      'DELETE',
      `/domains/${encodeURIComponent(domainID)}`
    );
    if (!res.Ok) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to remove Microsoft Entra domain.',
      };
    }
    return { Success: true };
  }

  public override async InviteUser(
    input: InviteIdentityUserInput
  ): Promise<IdentityDirectoryResult<IdentityInvitationResult>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = this.assertMatchingTenant(input.ExternalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const email = input.Email.trim();
    const redirectUrl = input.RedirectURL
      ? ValidateHttpsRedirectUrl(input.RedirectURL)
      : this.defaultInviteRedirectUrl;
    if (!email || !redirectUrl) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'Email and a valid HTTPS RedirectURL (or ENTRA_INVITE_REDIRECT_URL) are required for Microsoft Entra B2B invitations.',
      };
    }

    const res = await this.requestGraph<EntraInvitationPayload>('POST', '/invitations', {
      invitedUserEmailAddress: email,
      inviteRedirectUrl: redirectUrl,
      sendInvitationMessage: true,
    });
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to create Microsoft Entra invitation.',
      };
    }

    return {
      Success: true,
      Created: true,
      Data: {
        InvitationID: res.Data.id,
        Email: res.Data.invitedUserEmailAddress ?? email,
        AcceptURL: res.Data.inviteRedeemUrl,
        Status: res.Data.status,
      },
    };
  }

  public override async ProvisionUser(
    input: ProvisionIdentityUserInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryMembership>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = this.assertMatchingTenant(input.ExternalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const email = input.Email.trim();
    if (!email || !input.Password) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'Email and initial Password are required to provision a Microsoft Entra user.',
      };
    }

    const mailNickname = (email.split('@')[0] ?? '').replace(/[^a-zA-Z0-9._-]/g, '') || 'user';
    const displayName =
      input.DisplayName?.trim() ||
      [input.FirstName, input.LastName].filter(Boolean).join(' ').trim() ||
      mailNickname;

    const res = await this.requestGraph<EntraUserPayload>('POST', '/users', {
      accountEnabled: true,
      displayName,
      mailNickname,
      userPrincipalName: email,
      mail: email,
      givenName: input.FirstName?.trim() || undefined,
      surname: input.LastName?.trim() || undefined,
      passwordProfile: {
        forceChangePasswordNextSignIn: true,
        password: input.Password,
      },
    });
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to provision Microsoft Entra user.',
      };
    }

    return {
      Success: true,
      Created: true,
      Data: {
        ID: res.Data.id,
        UserID: res.Data.id,
        Email: res.Data.mail ?? res.Data.userPrincipalName ?? email,
        DisplayName: res.Data.displayName,
        ExternalOrganizationID: this.tenantId ?? undefined,
        Status: res.Data.accountEnabled === false ? 'suspended' : 'active',
      },
    };
  }

  public override async DeprovisionUser(
    input: DeprovisionIdentityUserInput
  ): Promise<IdentityDirectoryResult<void>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = this.assertMatchingTenant(input.ExternalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const userID = ValidatePathSegment(input.UserID);
    if (!userID) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'A valid UserID is required.' };
    }

    const res = await this.requestGraph<unknown>(
      'PATCH',
      `/users/${encodeURIComponent(userID)}`,
      { accountEnabled: false }
    );
    if (!res.Ok) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to disable Microsoft Entra user.',
      };
    }
    return { Success: true };
  }

  public override async ListMemberships(
    externalOrganizationID?: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryMembership[]>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = this.assertMatchingTenant(externalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const items: IdentityDirectoryMembership[] = [];
    let nextUrl: string | null =
      `${this.graphBaseUrl ?? ''}/users?$select=id,mail,userPrincipalName,displayName,accountEnabled`;

    for (let page = 0; page < MAX_DIRECTORY_PAGINATION_PAGES; page++) {
      const res = await this.requestGraphUrl<GraphCollectionResponse<EntraUserPayload>>('GET', nextUrl);
      if (!res.Ok) {
        return {
          Success: false,
          ErrorCode: this.ResolveHttpErrorCode(res),
          Message: res.ErrorMessage ?? 'Failed to list Microsoft Entra users.',
        };
      }
      for (const u of res.Data?.value ?? []) {
        items.push({
          ID: u.id,
          UserID: u.id,
          Email: u.mail ?? u.userPrincipalName,
          DisplayName: u.displayName,
          ExternalOrganizationID: this.tenantId ?? undefined,
          Status: u.accountEnabled === false ? 'suspended' : 'active',
        });
      }
      const rawNext = res.Data?.['@odata.nextLink']?.trim();
      if (!rawNext) {
        return { Success: true, Data: items };
      }
      nextUrl = this.validateSameOriginNextLink(rawNext);
      if (!nextUrl) {
        return {
          Success: false,
          ErrorCode: 'UPSTREAM_ERROR',
          Message: 'Microsoft Graph returned an invalid or cross-origin @odata.nextLink.',
        };
      }
    }

    return {
      Success: false,
      ErrorCode: 'UPSTREAM_ERROR',
      Message: `Microsoft Entra user listing exceeded safety limit of ${MAX_DIRECTORY_PAGINATION_PAGES} pages.`,
    };
  }

  private assertMatchingTenant(externalOrganizationID?: string): IdentityDirectoryResult<never> | null {
    const requested = externalOrganizationID?.trim();
    if (!requested || !this.tenantId) {
      return null;
    }
    if (requested.toLowerCase() !== this.tenantId.toLowerCase()) {
      return {
        Success: false,
        ErrorCode: 'NOT_FOUND',
        Message: `Configured Entra tenant (${this.tenantId}) does not match requested tenant (${requested}).`,
      };
    }
    return null;
  }

  private validateSameOriginNextLink(rawNextLink: string): string | null {
    if (!this.graphOrigin) {
      return null;
    }
    try {
      const parsed = new URL(rawNextLink);
      if (parsed.protocol !== 'https:' || parsed.origin !== this.graphOrigin || parsed.username || parsed.password) {
        return null;
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }

  private async getAccessToken(): Promise<IdentityDirectoryResult<string>> {
    if (this.staticToken) {
      return { Success: true, Data: this.staticToken };
    }
    return this.tokenCache.GetToken(async () => {
      if (!this.tenantId || !this.clientId || !this.clientSecret || !this.loginBaseUrl || !this.graphOrigin) {
        return this.NotConfiguredResult();
      }
      const res = await this.RequestJson<EntraTokenResponse>({
        Method: 'POST',
        Url: `${this.loginBaseUrl}/${encodeURIComponent(this.tenantId)}/oauth2/v2.0/token`,
        FormEncodedBody: {
          grant_type: 'client_credentials',
          client_id: this.clientId,
          client_secret: this.clientSecret,
          scope: `${this.graphOrigin}/.default`,
        },
      });
      if (!res.Ok || !res.Data?.access_token) {
        return {
          Success: false,
          ErrorCode: this.ResolveHttpErrorCode(res),
          Message: res.ErrorMessage ?? 'Failed to acquire Microsoft Graph access token.',
        };
      }
      return {
        Success: true,
        Data: {
          AccessToken: res.Data.access_token,
          ExpiresInSeconds: res.Data.expires_in,
        },
      };
    });
  }

  private requestGraph<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown
  ): Promise<DirectoryHttpResponse<T>> {
    return this.requestGraphUrl<T>(method, `${this.graphBaseUrl ?? ''}${path}`, body);
  }

  private async requestGraphUrl<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown
  ): Promise<DirectoryHttpResponse<T>> {
    const tokenRes = await this.getAccessToken();
    if (!tokenRes.Success || !tokenRes.Data) {
      return {
        Ok: false,
        Status: tokenRes.ErrorCode === 'TIMEOUT' ? 0 : 401,
        Data: null,
        RawText: '',
        ErrorMessage: tokenRes.Message,
        ErrorCode: tokenRes.ErrorCode,
      };
    }

    const res = await this.RequestJson<T>({
      Method: method,
      Url: url,
      Headers: { Authorization: `Bearer ${tokenRes.Data}` },
      Body: body,
    });

    if (!res.Ok && res.Status === 401 && !this.staticToken) {
      this.tokenCache.InvalidateIfEquals(tokenRes.Data);
      const retryToken = await this.getAccessToken();
      if (!retryToken.Success || !retryToken.Data) {
        return res;
      }
      return this.RequestJson<T>({
        Method: method,
        Url: url,
        Headers: { Authorization: `Bearer ${retryToken.Data}` },
        Body: body,
      });
    }

    return res;
  }

  private mapDomain(domain: EntraDomainPayload): IdentityDirectoryDomain {
    return {
      ID: domain.id,
      Domain: domain.id.toLowerCase(),
      State: domain.isVerified ? 'verified' : 'pending',
    };
  }
}
