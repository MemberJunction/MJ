/**
 * @fileoverview Google Workspace Admin SDK Directory implementation of
 * {@link BaseIdentityDirectoryProvider}.
 *
 * Uses the Google Admin SDK Directory API (`https://admin.googleapis.com/admin/directory/v1`)
 * with either a pre-acquired OAuth2 access token or a Google service account (domain-wide
 * delegation via RS256 JWT assertion signed using Node's built-in `node:crypto`, cached via
 * {@link OAuthTokenCache} with single-flight deduplication and automatic 401 retry).
 *
 * Supports customer/tenant inspection, domain listing/addition/removal, user provisioning,
 * user suspension (deprovisioning), and cursor-paginated directory user listing.
 */

import { createSign } from 'node:crypto';
import { RegisterClass } from '@memberjunction/global';
import {
  BaseIdentityDirectoryProvider,
  type DirectoryHttpResponse,
  MAX_DIRECTORY_PAGINATION_PAGES,
  ValidateHttpsBaseUrl,
  ValidatePathSegment,
} from '../BaseIdentityDirectoryProvider.js';
import { ValidateOrganizationEmailDomain } from '../EmailDomainValidation.js';
import { OAuthTokenCache } from '../OAuthTokenCache.js';
import {
  type AddIdentityDomainInput,
  type DeprovisionIdentityUserInput,
  type IdentityDirectoryCapabilities,
  type IdentityDirectoryDomain,
  type IdentityDirectoryMembership,
  type IdentityDirectoryOrganization,
  type IdentityDirectoryProviderConfig,
  type IdentityDirectoryResult,
  type ProvisionIdentityUserInput,
  type RemoveIdentityDomainInput,
} from '../IIdentityDirectoryProvider.js';

const DEFAULT_GOOGLE_ADMIN_BASE_URL = 'https://admin.googleapis.com/admin/directory/v1';
const DEFAULT_GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DEFAULT_GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/admin.directory.domain',
  'https://www.googleapis.com/auth/admin.directory.user',
  'https://www.googleapis.com/auth/admin.directory.customer.readonly',
].join(' ');

/** Google service-account JWT assertion validity window (1 hour, per Google OAuth2 spec). */
const JWT_ASSERTION_LIFETIME_SECONDS = 3600;

/** Google Admin SDK Directory `users.list` maximum page size (`maxResults` 1–500; 200 balances payload size). */
const GOOGLE_USERS_PAGE_SIZE = 200;

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
}

interface GoogleCustomerPayload {
  id: string;
  customerDomain?: string;
  postalAddress?: { organizationName?: string };
}

interface GoogleDomainPayload {
  domainName: string;
  verified?: boolean;
}

interface GoogleDomainsListResponse {
  domains?: GoogleDomainPayload[];
}

interface GoogleUserPayload {
  id: string;
  primaryEmail?: string;
  name?: { fullName?: string; givenName?: string; familyName?: string };
  suspended?: boolean;
}

interface GoogleUsersListResponse {
  users?: GoogleUserPayload[];
  nextPageToken?: string;
}

function extractEmailDomain(email: string | undefined): string | undefined {
  if (!email) {
    return undefined;
  }
  const parts = email.trim().split('@');
  if (parts.length !== 2) {
    return undefined;
  }
  const domain = (parts[1] ?? '').trim().toLowerCase();
  return domain.length > 0 ? domain : undefined;
}

/**
 * Google Workspace (`google`) Identity Directory & Provisioning provider.
 *
 * Verified Google ID tokens for Workspace accounts carry the hosted domain in the `hd` claim.
 */
@RegisterClass(BaseIdentityDirectoryProvider, 'google')
export class GoogleWorkspaceDirectoryProvider extends BaseIdentityDirectoryProvider {
  public readonly ExternalTenantClaimName = 'hd';

  public readonly Capabilities: Readonly<IdentityDirectoryCapabilities> = Object.freeze({
    SupportsOrganizations: false,
    SupportsDomainManagement: true,
    SupportsDomainVerification: false,
    SupportsAutoVerifyDomain: false,
    SupportsInvitations: false,
    SupportsUserProvisioning: true,
    SupportsUserDeprovisioning: true,
    SupportsMembershipListing: true,
  });

  private readonly staticToken: string | undefined;
  private readonly serviceAccountEmail: string | undefined;
  private readonly serviceAccountPrivateKey: string | undefined;
  private readonly delegatedAdminEmail: string | undefined;
  private readonly customerId: string | null;
  private readonly hostedDomain: string | undefined;
  private readonly adminBaseUrl: string | null;
  private readonly tokenUrl: string | null;
  private readonly tokenCache = new OAuthTokenCache();

  constructor(config: IdentityDirectoryProviderConfig) {
    super({
      ...config,
      DisplayName: config.DisplayName ?? 'Google Workspace',
    });
    this.staticToken = this.ReadConfigString('accessToken', 'GOOGLE_WORKSPACE_ACCESS_TOKEN');
    this.serviceAccountEmail = this.ReadConfigString(
      'serviceAccountEmail',
      'clientEmail',
      'GOOGLE_SERVICE_ACCOUNT_EMAIL'
    );
    const rawKey = this.ReadConfigString(
      'serviceAccountPrivateKey',
      'privateKey',
      'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY'
    );
    this.serviceAccountPrivateKey = rawKey ? rawKey.replace(/\\n/g, '\n') : undefined;
    this.delegatedAdminEmail = this.ReadConfigString(
      'delegatedAdminEmail',
      'GOOGLE_WORKSPACE_ADMIN_EMAIL'
    );
    const rawCustomer =
      this.ReadConfigString('customerId', 'GOOGLE_WORKSPACE_CUSTOMER_ID') ?? 'my_customer';
    this.customerId = ValidatePathSegment(rawCustomer);
    const rawHostedDomain = this.ReadConfigString(
      'hostedDomain',
      'GOOGLE_WORKSPACE_HOSTED_DOMAIN',
      'domain'
    );
    this.hostedDomain = rawHostedDomain ? rawHostedDomain.toLowerCase() : undefined;
    this.adminBaseUrl = ValidateHttpsBaseUrl(
      this.ReadConfigString('adminBaseUrl', 'GOOGLE_ADMIN_BASE_URL') ?? DEFAULT_GOOGLE_ADMIN_BASE_URL
    );
    this.tokenUrl = ValidateHttpsBaseUrl(
      this.ReadConfigString('tokenUrl', 'GOOGLE_TOKEN_URL') ?? DEFAULT_GOOGLE_TOKEN_URL
    );
  }

  /**
   * Builds a Google Workspace directory config from environment variables.
   * Requires either `GOOGLE_WORKSPACE_ACCESS_TOKEN` or service-account delegation variables
   * (`GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, `GOOGLE_WORKSPACE_ADMIN_EMAIL`).
   */
  public static ConfigFromEnvironment(
    env: NodeJS.ProcessEnv
  ): IdentityDirectoryProviderConfig | null {
    const staticToken = env.GOOGLE_WORKSPACE_ACCESS_TOKEN?.trim();
    const serviceAccountEmail = env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
    const serviceAccountPrivateKey = env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim();
    const delegatedAdminEmail = env.GOOGLE_WORKSPACE_ADMIN_EMAIL?.trim();

    const hasServiceAccount = Boolean(
      serviceAccountEmail && serviceAccountPrivateKey && delegatedAdminEmail
    );
    if (!staticToken && !hasServiceAccount) {
      return null;
    }

    return {
      Name: 'google',
      Type: 'google',
      DisplayName: 'Google Workspace',
      ExpectedIssuer: 'https://accounts.google.com',
      accessToken: staticToken,
      serviceAccountEmail,
      serviceAccountPrivateKey,
      delegatedAdminEmail,
      customerId: env.GOOGLE_WORKSPACE_CUSTOMER_ID?.trim() || 'my_customer',
      hostedDomain: env.GOOGLE_WORKSPACE_HOSTED_DOMAIN?.trim() || undefined,
      adminBaseUrl: env.GOOGLE_ADMIN_BASE_URL?.trim() || undefined,
      tokenUrl: env.GOOGLE_TOKEN_URL?.trim() || undefined,
    };
  }

  public ValidateConfig(): boolean {
    if (!this.customerId || !this.adminBaseUrl || !this.tokenUrl) {
      return false;
    }
    if (this.staticToken) {
      return true;
    }
    return Boolean(
      this.serviceAccountEmail && this.serviceAccountPrivateKey && this.delegatedAdminEmail
    );
  }

  protected override MatchesDefaultIssuer(normalizedIssuer: string): boolean {
    try {
      const parsed = new URL(normalizedIssuer);
      return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'accounts.google.com';
    } catch {
      return false;
    }
  }

  private resolvedCustomerTargets: Set<string> | null = null;

  public override Dispose(): void {
    this.tokenCache.Dispose();
    this.resolvedCustomerTargets = null;
  }

  public override async GetExternalOrganization(
    externalOrganizationID: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization>> {
    if (!this.ValidateConfig() || !this.customerId) {
      return this.NotConfiguredResult();
    }
    const tenantError = await this.assertMatchingTenant(externalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const res = await this.requestAdmin<GoogleCustomerPayload>(
      'GET',
      `/customers/${encodeURIComponent(this.customerId)}`
    );
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to fetch Google Workspace customer.',
      };
    }

    const customer = res.Data;
    const requested = externalOrganizationID.trim().toLowerCase();
    const primaryDomain = customer.customerDomain?.trim().toLowerCase();
    if (
      requested &&
      requested !== 'my_customer' &&
      requested !== customer.id.toLowerCase() &&
      (!primaryDomain || requested !== primaryDomain)
    ) {
      return {
        Success: false,
        ErrorCode: 'NOT_FOUND',
        Message: `Google Workspace customer (${primaryDomain ?? customer.id}) does not match requested domain/ID (${externalOrganizationID}).`,
      };
    }

    const domainsRes = await this.listDomainsForConfiguredCustomer();
    if (!domainsRes.Success || !domainsRes.Data) {
      return {
        Success: false,
        ErrorCode: domainsRes.ErrorCode ?? 'UPSTREAM_ERROR',
        Message: domainsRes.Message ?? 'Failed to list Google Workspace domains.',
      };
    }

    return {
      Success: true,
      Data: {
        ExternalOrganizationID: primaryDomain ?? customer.id,
        Name: customer.postalAddress?.organizationName ?? primaryDomain ?? customer.id,
        Domains: domainsRes.Data,
      },
    };
  }

  public override async ListDomains(
    externalOrganizationID?: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryDomain[]>> {
    if (!this.ValidateConfig() || !this.customerId) {
      return this.NotConfiguredResult();
    }
    const tenantError = await this.assertMatchingTenant(externalOrganizationID);
    if (tenantError) {
      return tenantError;
    }
    return this.listDomainsForConfiguredCustomer();
  }

  private async listDomainsForConfiguredCustomer(): Promise<IdentityDirectoryResult<IdentityDirectoryDomain[]>> {
    if (!this.customerId) {
      return this.NotConfiguredResult();
    }
    const res = await this.requestAdmin<GoogleDomainsListResponse>(
      'GET',
      `/customer/${encodeURIComponent(this.customerId)}/domains`
    );
    if (!res.Ok) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to list Google Workspace domains.',
      };
    }

    const domains = (res.Data?.domains ?? []).map((d) => this.mapDomain(d));
    return { Success: true, Data: domains };
  }

  public override async AddDomain(
    input: AddIdentityDomainInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryDomain>> {
    if (!this.ValidateConfig() || !this.customerId) {
      return this.NotConfiguredResult();
    }
    const tenantError = await this.assertMatchingTenant(input.ExternalOrganizationID);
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

    const res = await this.requestAdmin<GoogleDomainPayload>(
      'POST',
      `/customer/${encodeURIComponent(this.customerId)}/domains`,
      { domainName: validation.Normalized }
    );
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to add Google Workspace domain.',
      };
    }

    return { Success: true, Created: true, Data: this.mapDomain(res.Data) };
  }

  public override async RemoveDomain(
    input: RemoveIdentityDomainInput
  ): Promise<IdentityDirectoryResult<void>> {
    if (!this.ValidateConfig() || !this.customerId) {
      return this.NotConfiguredResult();
    }
    const tenantError = await this.assertMatchingTenant(input.ExternalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const domain = ValidatePathSegment(input.DomainID);
    if (!domain) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'A valid DomainID is required.' };
    }

    const res = await this.requestAdmin<unknown>(
      'DELETE',
      `/customer/${encodeURIComponent(this.customerId)}/domains/${encodeURIComponent(domain)}`
    );
    if (!res.Ok) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to remove Google Workspace domain.',
      };
    }
    return { Success: true };
  }

  public override async ProvisionUser(
    input: ProvisionIdentityUserInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryMembership>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = await this.assertMatchingTenant(input.ExternalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const email = input.Email.trim();
    const emailDomain = extractEmailDomain(email);
    if (!email || !emailDomain || !input.Password) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'A valid Email and initial Password are required to provision a Google Workspace user.',
      };
    }

    const givenName = input.FirstName?.trim() || input.DisplayName?.trim().split(' ')[0] || 'User';
    const familyName =
      input.LastName?.trim() || input.DisplayName?.trim().split(' ').slice(1).join(' ') || givenName;

    const res = await this.requestAdmin<GoogleUserPayload>('POST', '/users', {
      primaryEmail: email,
      name: { givenName, familyName },
      password: input.Password,
      changePasswordAtNextLogin: true,
    });
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to provision Google Workspace user.',
      };
    }

    return {
      Success: true,
      Created: true,
      Data: {
        ID: res.Data.id,
        UserID: res.Data.id,
        Email: res.Data.primaryEmail ?? email,
        DisplayName: res.Data.name?.fullName,
        ExternalOrganizationID: extractEmailDomain(res.Data.primaryEmail) ?? emailDomain,
        Status: res.Data.suspended ? 'suspended' : 'active',
      },
    };
  }

  public override async DeprovisionUser(
    input: DeprovisionIdentityUserInput
  ): Promise<IdentityDirectoryResult<void>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const tenantError = await this.assertMatchingTenant(input.ExternalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const userKey = ValidatePathSegment(input.UserID);
    if (!userKey) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'A valid UserID (or primary email) is required.' };
    }

    const res = await this.requestAdmin<GoogleUserPayload>(
      'PUT',
      `/users/${encodeURIComponent(userKey)}`,
      { suspended: true }
    );
    if (!res.Ok) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to suspend Google Workspace user.',
      };
    }
    return { Success: true };
  }

  public override async ListMemberships(
    externalOrganizationID?: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryMembership[]>> {
    if (!this.ValidateConfig() || !this.customerId) {
      return this.NotConfiguredResult();
    }
    const tenantError = await this.assertMatchingTenant(externalOrganizationID);
    if (tenantError) {
      return tenantError;
    }

    const items: IdentityDirectoryMembership[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < MAX_DIRECTORY_PAGINATION_PAGES; page++) {
      const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
      const res = await this.requestAdmin<GoogleUsersListResponse>(
        'GET',
        `/users?customer=${encodeURIComponent(this.customerId)}&maxResults=${GOOGLE_USERS_PAGE_SIZE}${tokenParam}`
      );
      if (!res.Ok) {
        return {
          Success: false,
          ErrorCode: this.ResolveHttpErrorCode(res),
          Message: res.ErrorMessage ?? 'Failed to list Google Workspace users.',
        };
      }

      for (const u of res.Data?.users ?? []) {
        items.push({
          ID: u.id,
          UserID: u.id,
          Email: u.primaryEmail,
          DisplayName: u.name?.fullName,
          ExternalOrganizationID: extractEmailDomain(u.primaryEmail),
          Status: u.suspended ? 'suspended' : 'active',
        });
      }

      const nextToken = res.Data?.nextPageToken?.trim();
      if (!nextToken) {
        return { Success: true, Data: items };
      }
      pageToken = nextToken;
    }

    return {
      Success: false,
      ErrorCode: 'UPSTREAM_ERROR',
      Message: `Google Workspace user listing exceeded safety limit of ${MAX_DIRECTORY_PAGINATION_PAGES} pages.`,
    };
  }

  private async assertMatchingTenant(
    externalOrganizationID?: string
  ): Promise<IdentityDirectoryResult<never> | null> {
    const requested = externalOrganizationID?.trim().toLowerCase();
    if (!requested || requested === 'my_customer') {
      return null;
    }
    const allowedTargets = new Set<string>();
    if (this.hostedDomain) {
      allowedTargets.add(this.hostedDomain);
    }
    if (this.customerId && this.customerId.toLowerCase() !== 'my_customer') {
      allowedTargets.add(this.customerId.toLowerCase());
    }
    if (this.resolvedCustomerTargets) {
      for (const t of this.resolvedCustomerTargets) {
        allowedTargets.add(t);
      }
    }
    if (allowedTargets.size === 0 && this.customerId) {
      // Neither hostedDomain nor an explicit customerId was configured (default `my_customer`):
      // resolve the configured customer once so we never fail open for a foreign tenant ID.
      const res = await this.requestAdmin<GoogleCustomerPayload>(
        'GET',
        `/customers/${encodeURIComponent(this.customerId)}`
      );
      if (!res.Ok || !res.Data) {
        return {
          Success: false,
          ErrorCode: this.ResolveHttpErrorCode(res),
          Message: res.ErrorMessage ?? 'Failed to verify Google Workspace tenant identity.',
        };
      }
      const discovered = new Set<string>();
      if (res.Data.id) discovered.add(res.Data.id.trim().toLowerCase());
      if (res.Data.customerDomain) discovered.add(res.Data.customerDomain.trim().toLowerCase());
      this.resolvedCustomerTargets = discovered;
      for (const t of discovered) {
        allowedTargets.add(t);
      }
    }
    if (!allowedTargets.has(requested)) {
      return {
        Success: false,
        ErrorCode: 'NOT_FOUND',
        Message: `Configured Google Workspace tenant does not match requested tenant (${externalOrganizationID}).`,
      };
    }
    return null;
  }

  private async getAccessToken(): Promise<IdentityDirectoryResult<string>> {
    if (this.staticToken) {
      return { Success: true, Data: this.staticToken };
    }
    return this.tokenCache.GetToken(async () => {
      if (
        !this.serviceAccountEmail ||
        !this.serviceAccountPrivateKey ||
        !this.delegatedAdminEmail ||
        !this.tokenUrl
      ) {
        return this.NotConfiguredResult();
      }

      let assertion: string;
      try {
        assertion = this.buildSignedJwtAssertion(this.tokenUrl);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          Success: false,
          ErrorCode: 'INVALID_INPUT',
          Message: `Failed to sign Google Workspace service-account assertion: ${message}`,
        };
      }

      const res = await this.RequestJson<GoogleTokenResponse>({
        Method: 'POST',
        Url: this.tokenUrl,
        FormEncodedBody: {
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion,
        },
      });
      if (!res.Ok || !res.Data?.access_token) {
        return {
          Success: false,
          ErrorCode: this.ResolveHttpErrorCode(res),
          Message: res.ErrorMessage ?? 'Failed to exchange Google service-account assertion for access token.',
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

  private buildSignedJwtAssertion(tokenUrl: string): string {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        iss: this.serviceAccountEmail,
        sub: this.delegatedAdminEmail,
        scope: DEFAULT_GOOGLE_SCOPES,
        aud: tokenUrl,
        iat: nowSeconds,
        exp: nowSeconds + JWT_ASSERTION_LIFETIME_SECONDS,
      })
    ).toString('base64url');

    const signingInput = `${header}.${payload}`;
    const signer = createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    const signature = signer.sign(this.serviceAccountPrivateKey ?? '').toString('base64url');
    return `${signingInput}.${signature}`;
  }

  private async requestAdmin<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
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
      Url: `${this.adminBaseUrl ?? ''}${path}`,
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
        Url: `${this.adminBaseUrl ?? ''}${path}`,
        Headers: { Authorization: `Bearer ${retryToken.Data}` },
        Body: body,
      });
    }

    return res;
  }

  private mapDomain(domain: GoogleDomainPayload): IdentityDirectoryDomain {
    return {
      ID: domain.domainName.toLowerCase(),
      Domain: domain.domainName.toLowerCase(),
      State: domain.verified ? 'verified' : 'pending',
    };
  }
}
