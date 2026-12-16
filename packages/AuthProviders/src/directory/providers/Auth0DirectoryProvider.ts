/**
 * @fileoverview Auth0 implementation of {@link BaseIdentityDirectoryProvider}.
 *
 * Uses the Auth0 Management API v2 (`https://<domain>/api/v2`) with either a static
 * Management API token or OAuth2 `client_credentials` M2M token acquisition (cached
 * via {@link OAuthTokenCache} with single-flight deduplication and automatic 401 retry).
 *
 * Auth0 natively supports Organizations, invitations, user creation/blocking, and
 * cursor-paginated organization membership management. Auth0 does not provide
 * WorkOS-style per-org email-domain verification APIs (`SupportsDomainManagement: false`).
 */

import { createHash } from 'node:crypto';
import { RegisterClass } from '@memberjunction/global';
import {
  BaseIdentityDirectoryProvider,
  type DirectoryHttpResponse,
  MAX_DIRECTORY_PAGINATION_PAGES,
  TrimChar,
  ValidateHostname,
  ValidateHttpsBaseUrl,
  ValidatePathSegment,
} from '../BaseIdentityDirectoryProvider.js';
import { OAuthTokenCache } from '../OAuthTokenCache.js';
import {
  type DeprovisionIdentityUserInput,
  type EnsureExternalOrganizationInput,
  type IdentityDirectoryCapabilities,
  type IdentityDirectoryMembership,
  type IdentityDirectoryOrganization,
  type IdentityDirectoryProviderConfig,
  type IdentityDirectoryResult,
  type IdentityInvitationResult,
  type InviteIdentityUserInput,
  type ProvisionIdentityUserInput,
} from '../IIdentityDirectoryProvider.js';

/** Auth0 enforces a 50-character maximum on organization `name` slugs. */
const MAX_AUTH0_ORG_SLUG_LENGTH = 50;

/** Length of the deterministic external-ID hash suffix appended to Auth0 org slugs to prevent cross-tenant collisions. */
const AUTH0_SLUG_HASH_LENGTH = 8;

/** Auth0 Management API checkpoint page size (`take` max is 100 per Auth0 docs). */
const AUTH0_MEMBERS_PAGE_SIZE = 100;

interface Auth0TokenResponse {
  access_token?: string;
  expires_in?: number;
}

interface Auth0OrganizationPayload {
  id: string;
  name: string;
  display_name?: string;
  metadata?: Record<string, string>;
}

interface Auth0InvitationPayload {
  id: string;
  invitee?: { email?: string };
  invitation_url?: string;
}

interface Auth0UserPayload {
  user_id: string;
  email?: string;
  name?: string;
  blocked?: boolean;
}

interface Auth0MemberPayload {
  user_id: string;
  email?: string;
  name?: string;
}

interface Auth0CheckpointMembersResponse {
  members?: Auth0MemberPayload[];
  next?: string;
}

/**
 * Auth0 Identity Directory & Provisioning provider.
 *
 * Verified Auth0 Organization JWTs carry the active organization in the `org_id` claim.
 */
@RegisterClass(BaseIdentityDirectoryProvider, 'auth0')
export class Auth0DirectoryProvider extends BaseIdentityDirectoryProvider {
  public readonly ExternalTenantClaimName = 'org_id';

  public readonly Capabilities: Readonly<IdentityDirectoryCapabilities> = Object.freeze({
    SupportsOrganizations: true,
    SupportsDomainManagement: false,
    SupportsDomainVerification: false,
    SupportsAutoVerifyDomain: false,
    SupportsInvitations: true,
    SupportsUserProvisioning: true,
    SupportsUserDeprovisioning: true,
    SupportsMembershipListing: true,
  });

  private readonly domain: string | null;
  private readonly staticToken: string | undefined;
  private readonly clientId: string | undefined;
  private readonly clientSecret: string | undefined;
  private readonly managementAudience: string | null;
  private readonly defaultConnection: string;
  private readonly defaultClientIdForInvites: string | undefined;
  private readonly tokenCache = new OAuthTokenCache();

  constructor(config: IdentityDirectoryProviderConfig) {
    super({
      ...config,
      DisplayName: config.DisplayName ?? 'Auth0',
    });
    const rawDomain = this.ReadConfigString('domain', 'AUTH0_DOMAIN');
    this.domain = rawDomain ? ValidateHostname(rawDomain) : null;
    this.staticToken = this.ReadConfigString('managementApiToken', 'apiToken', 'AUTH0_MGMT_API_TOKEN');
    this.clientId = this.ReadConfigString(
      'managementClientId',
      'AUTH0_MGMT_CLIENT_ID',
      'clientId',
      'AUTH0_CLIENT_ID'
    );
    this.clientSecret = this.ReadConfigString(
      'managementClientSecret',
      'AUTH0_MGMT_CLIENT_SECRET',
      'clientSecret',
      'AUTH0_CLIENT_SECRET'
    );
    const configuredAudience = this.ReadConfigString('managementAudience', 'AUTH0_MGMT_AUDIENCE');
    const validatedAudience = configuredAudience
      ? ValidateHttpsBaseUrl(configuredAudience)
      : this.domain
        ? `https://${this.domain}/api/v2`
        : null;
    this.managementAudience = validatedAudience ? `${validatedAudience}/` : null;
    this.defaultConnection =
      this.ReadConfigString('defaultConnection', 'AUTH0_DEFAULT_CONNECTION') ??
      'Username-Password-Authentication';
    this.defaultClientIdForInvites = this.ReadConfigString('inviteClientId', 'clientId', 'AUTH0_CLIENT_ID');
  }

  /**
   * Builds an Auth0 directory config from environment variables.
   * Requires `AUTH0_DOMAIN` plus either `AUTH0_MGMT_API_TOKEN` or M2M client credentials
   * (`AUTH0_MGMT_CLIENT_ID` + `AUTH0_MGMT_CLIENT_SECRET`, falling back to `AUTH0_CLIENT_ID` + `AUTH0_CLIENT_SECRET`).
   */
  public static ConfigFromEnvironment(
    env: NodeJS.ProcessEnv
  ): IdentityDirectoryProviderConfig | null {
    const rawDomain = env.AUTH0_DOMAIN?.trim();
    const domain = rawDomain ? ValidateHostname(rawDomain) : null;
    if (!domain) {
      return null;
    }
    const staticToken = env.AUTH0_MGMT_API_TOKEN?.trim();
    const clientId = env.AUTH0_MGMT_CLIENT_ID?.trim() || env.AUTH0_CLIENT_ID?.trim();
    const clientSecret = env.AUTH0_MGMT_CLIENT_SECRET?.trim() || env.AUTH0_CLIENT_SECRET?.trim();
    if (!staticToken && (!clientId || !clientSecret)) {
      return null;
    }

    return {
      Name: 'auth0',
      Type: 'auth0',
      DisplayName: 'Auth0',
      ExpectedIssuer: `https://${domain}`,
      domain,
      managementApiToken: staticToken,
      managementClientId: clientId,
      managementClientSecret: clientSecret,
      inviteClientId: env.AUTH0_CLIENT_ID?.trim() || clientId,
      managementAudience: env.AUTH0_MGMT_AUDIENCE?.trim() || undefined,
      defaultConnection: env.AUTH0_DEFAULT_CONNECTION?.trim() || undefined,
    };
  }

  public ValidateConfig(): boolean {
    if (!this.domain || !this.managementAudience) {
      return false;
    }
    return Boolean(this.staticToken || (this.clientId && this.clientSecret));
  }

  protected override MatchesDefaultIssuer(normalizedIssuer: string): boolean {
    if (!this.domain) {
      return false;
    }
    try {
      const parsed = new URL(normalizedIssuer);
      return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === this.domain;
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

    const externalID = input.ExternalID.trim();
    const name = input.Name.trim();
    if (!externalID || !name) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'ExternalID and Name are required to ensure an Auth0 organization.',
      };
    }

    const slug = this.toAuth0OrgSlug(name, externalID);
    const existingRes = await this.requestAuth0<Auth0OrganizationPayload>(
      'GET',
      `/organizations/name/${encodeURIComponent(slug)}`
    );

    if (existingRes.Ok && existingRes.Data) {
      // Fail closed: never adopt an existing Auth0 org unless its metadata.external_id matches our ExternalID.
      const existingExternalID = existingRes.Data.metadata?.external_id?.trim();
      if (!existingExternalID || existingExternalID.toLowerCase() !== externalID.toLowerCase()) {
        return {
          Success: false,
          ErrorCode: 'CONFLICT',
          Message: `Auth0 organization "${existingRes.Data.id}" (slug "${slug}") does not carry matching external_id metadata.`,
        };
      }
      return {
        Success: true,
        Created: false,
        Data: this.mapOrganization(existingRes.Data),
      };
    }
    if (!existingRes.Ok && existingRes.Status !== 404) {
      return {
        Success: false,
        ErrorCode:
          this.ResolveHttpErrorCode(existingRes),
        Message: existingRes.ErrorMessage,
      };
    }

    const created = await this.requestAuth0<Auth0OrganizationPayload>('POST', '/organizations', {
      name: slug,
      display_name: name,
      metadata: { external_id: externalID },
    });
    if (!created.Ok || !created.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(created),
        Message: created.ErrorMessage ?? 'Failed to create Auth0 organization.',
      };
    }

    return {
      Success: true,
      Created: true,
      Data: this.mapOrganization(created.Data),
    };
  }

  public override async GetExternalOrganization(
    externalOrganizationID: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const id = ValidatePathSegment(externalOrganizationID);
    if (!id) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'A valid ExternalOrganizationID is required.' };
    }

    const res = await this.requestAuth0<Auth0OrganizationPayload>(
      'GET',
      `/organizations/${encodeURIComponent(id)}`
    );
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Auth0 organization not found.',
      };
    }

    return { Success: true, Data: this.mapOrganization(res.Data) };
  }

  public override async InviteUser(
    input: InviteIdentityUserInput
  ): Promise<IdentityDirectoryResult<IdentityInvitationResult>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const email = input.Email.trim();
    const orgID = ValidatePathSegment(input.ExternalOrganizationID ?? '');
    if (!email || !orgID) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'Email and a valid ExternalOrganizationID are required to send an Auth0 organization invitation.',
      };
    }
    const inviteClientId = this.defaultClientIdForInvites;
    if (!inviteClientId) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'Auth0 clientId is required to send organization invitations.',
      };
    }

    const body: Record<string, unknown> = {
      inviter: { name: input.InviterName?.trim() || 'Administrator' },
      invitee: { email },
      client_id: inviteClientId,
      send_invitation_email: true,
    };
    if (input.RoleSlug?.trim()) {
      body.roles = [input.RoleSlug.trim()];
    }

    const res = await this.requestAuth0<Auth0InvitationPayload>(
      'POST',
      `/organizations/${encodeURIComponent(orgID)}/invitations`,
      body
    );
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(res),
        Message: res.ErrorMessage ?? 'Failed to create Auth0 organization invitation.',
      };
    }

    return {
      Success: true,
      Created: true,
      Data: {
        InvitationID: res.Data.id,
        Email: res.Data.invitee?.email ?? email,
        AcceptURL: res.Data.invitation_url,
        Status: 'pending',
      },
    };
  }

  public override async ProvisionUser(
    input: ProvisionIdentityUserInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryMembership>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const email = input.Email.trim();
    if (!email) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'Email is required.' };
    }
    let orgID: string | undefined;
    if (input.ExternalOrganizationID !== undefined) {
      const safeOrgID = ValidatePathSegment(input.ExternalOrganizationID);
      if (!safeOrgID) {
        return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'Invalid ExternalOrganizationID.' };
      }
      orgID = safeOrgID;
    }

    const connection =
      typeof input.Extra?.connection === 'string' && input.Extra.connection.trim().length > 0
        ? input.Extra.connection.trim()
        : this.defaultConnection;

    const userBody: Record<string, unknown> = {
      email,
      connection,
    };
    if (input.FirstName?.trim()) userBody.given_name = input.FirstName.trim();
    if (input.LastName?.trim()) userBody.family_name = input.LastName.trim();
    if (input.DisplayName?.trim()) userBody.name = input.DisplayName.trim();
    if (input.Password) userBody.password = input.Password;

    const userRes = await this.requestAuth0<Auth0UserPayload>('POST', '/users', userBody);
    if (!userRes.Ok || !userRes.Data) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(userRes),
        Message: userRes.ErrorMessage ?? 'Failed to create Auth0 user.',
      };
    }

    const user = userRes.Data;
    if (orgID) {
      const addMember = await this.requestAuth0<unknown>(
        'POST',
        `/organizations/${encodeURIComponent(orgID)}/members`,
        { members: [user.user_id] }
      );
      if (!addMember.Ok) {
        // Compensating rollback so failed membership attachment does not orphan the newly created Auth0 user.
        const safeUserID = ValidatePathSegment(user.user_id);
        if (safeUserID) {
          await this.requestAuth0<unknown>('DELETE', `/users/${encodeURIComponent(safeUserID)}`);
        }
        return {
          Success: false,
          ErrorCode:
            this.ResolveHttpErrorCode(addMember),
          Message: addMember.ErrorMessage ?? 'Created Auth0 user but failed to add organization membership.',
        };
      }
    }

    return {
      Success: true,
      Created: true,
      Data: {
        ID: user.user_id,
        UserID: user.user_id,
        Email: user.email ?? email,
        DisplayName: user.name,
        ExternalOrganizationID: orgID,
        Status: user.blocked ? 'suspended' : 'active',
      },
    };
  }

  public override async DeprovisionUser(
    input: DeprovisionIdentityUserInput
  ): Promise<IdentityDirectoryResult<void>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const userID = ValidatePathSegment(input.UserID);
    if (!userID) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'A valid UserID is required.' };
    }

    const orgID = input.ExternalOrganizationID ? ValidatePathSegment(input.ExternalOrganizationID) : null;
    if (input.ExternalOrganizationID && !orgID) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'Invalid ExternalOrganizationID.' };
    }

    if (orgID) {
      const removeRes = await this.requestAuth0<unknown>(
        'DELETE',
        `/organizations/${encodeURIComponent(orgID)}/members`,
        { members: [userID] }
      );
      if (!removeRes.Ok) {
        return {
          Success: false,
          ErrorCode:
            this.ResolveHttpErrorCode(removeRes),
          Message: removeRes.ErrorMessage ?? 'Failed to remove member from Auth0 organization.',
        };
      }
      return { Success: true };
    }

    const blockRes = await this.requestAuth0<Auth0UserPayload>(
      'PATCH',
      `/users/${encodeURIComponent(userID)}`,
      { blocked: true }
    );
    if (!blockRes.Ok) {
      return {
        Success: false,
        ErrorCode: this.ResolveHttpErrorCode(blockRes),
        Message: blockRes.ErrorMessage ?? 'Failed to block Auth0 user.',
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
    const orgID = ValidatePathSegment(externalOrganizationID ?? '');
    if (!orgID) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'A valid ExternalOrganizationID is required to list Auth0 organization members.',
      };
    }

    const items: IdentityDirectoryMembership[] = [];
    let nextCursor: string | undefined;

    for (let page = 0; page < MAX_DIRECTORY_PAGINATION_PAGES; page++) {
      const fromParam = nextCursor ? `&from=${encodeURIComponent(nextCursor)}` : '';
      const res = await this.requestAuth0<Auth0MemberPayload[] | Auth0CheckpointMembersResponse>(
        'GET',
        `/organizations/${encodeURIComponent(orgID)}/members?take=${AUTH0_MEMBERS_PAGE_SIZE}${fromParam}`
      );
      if (!res.Ok) {
        return {
          Success: false,
          ErrorCode: this.ResolveHttpErrorCode(res),
          Message: res.ErrorMessage ?? 'Failed to list Auth0 organization members.',
        };
      }

      const batch: Auth0MemberPayload[] = Array.isArray(res.Data)
        ? res.Data
        : Array.isArray(res.Data?.members)
          ? res.Data.members
          : [];
      for (const m of batch) {
        items.push({
          ID: m.user_id,
          UserID: m.user_id,
          Email: m.email,
          DisplayName: m.name,
          ExternalOrganizationID: orgID,
          Status: 'active',
        });
      }

      const cursor = !Array.isArray(res.Data) ? res.Data?.next?.trim() : undefined;
      if (!cursor) {
        return { Success: true, Data: items };
      }
      nextCursor = cursor;
    }

    return {
      Success: false,
      ErrorCode: 'UPSTREAM_ERROR',
      Message: `Auth0 membership listing exceeded safety limit of ${MAX_DIRECTORY_PAGINATION_PAGES} pages.`,
    };
  }

  private async getAccessToken(): Promise<IdentityDirectoryResult<string>> {
    if (this.staticToken) {
      return { Success: true, Data: this.staticToken };
    }
    return this.tokenCache.GetToken(async () => {
      if (!this.domain || !this.clientId || !this.clientSecret || !this.managementAudience) {
        return this.NotConfiguredResult();
      }
      const res = await this.RequestJson<Auth0TokenResponse>({
        Method: 'POST',
        Url: `https://${this.domain}/oauth/token`,
        Body: {
          grant_type: 'client_credentials',
          client_id: this.clientId,
          client_secret: this.clientSecret,
          audience: this.managementAudience,
        },
      });
      if (!res.Ok || !res.Data?.access_token) {
        return {
          Success: false,
          ErrorCode: this.ResolveHttpErrorCode(res),
          Message: res.ErrorMessage ?? 'Failed to acquire Auth0 Management API access token.',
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

  private async requestAuth0<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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
      Url: `https://${this.domain ?? ''}/api/v2${path}`,
      Headers: { Authorization: `Bearer ${tokenRes.Data}` },
      Body: body,
    });

    // Retry once on 401 when using dynamic M2M tokens (handles early token revocation or clock skew).
    if (!res.Ok && res.Status === 401 && !this.staticToken) {
      this.tokenCache.InvalidateIfEquals(tokenRes.Data);
      const retryToken = await this.getAccessToken();
      if (!retryToken.Success || !retryToken.Data) {
        return res;
      }
      return this.RequestJson<T>({
        Method: method,
        Url: `https://${this.domain ?? ''}/api/v2${path}`,
        Headers: { Authorization: `Bearer ${retryToken.Data}` },
        Body: body,
      });
    }

    return res;
  }

  private mapOrganization(org: Auth0OrganizationPayload): IdentityDirectoryOrganization {
    return {
      ExternalOrganizationID: org.id,
      Name: org.display_name ?? org.name,
      ExternalID: org.metadata?.external_id,
      Domains: [],
    };
  }

  private toAuth0OrgSlug(name: string, externalID: string): string {
    const hashSuffix = createHash('sha256')
      .update(externalID.trim().toLowerCase())
      .digest('hex')
      .slice(0, AUTH0_SLUG_HASH_LENGTH);
    const cleaned = TrimChar(name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'), 45); // 45 = '-'
    const prefixMax = MAX_AUTH0_ORG_SLUG_LENGTH - AUTH0_SLUG_HASH_LENGTH - 1;
    const rawPrefix = cleaned.length > 0 && /^[a-z0-9]/.test(cleaned) ? cleaned : 'org';
    const prefix = TrimChar(rawPrefix.slice(0, prefixMax), 45) || 'org';
    return `${prefix}-${hashSuffix}`;
  }
}
