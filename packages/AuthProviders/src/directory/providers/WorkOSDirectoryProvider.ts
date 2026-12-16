/**
 * @fileoverview WorkOS implementation of {@link BaseIdentityDirectoryProvider}.
 *
 * Uses the WorkOS REST API (`https://api.workos.com`) with standard Bearer authentication
 * (`WORKOS_API_KEY` or linked `MJ: Credentials` secret `apiKey`). Supports organization
 * lifecycle (`external_id` linkage and safe verified-domain adoption), email domain
 * management (explicit opt-in auto-verify on initial org creation; always pending on
 * subsequent additions), domain verification triggering, invitations, user provisioning,
 * cursor-paginated membership listing, and tenant-scoped deprovisioning.
 */

import { RegisterClass } from '@memberjunction/global';
import {
  BaseIdentityDirectoryProvider,
  MAX_DIRECTORY_PAGINATION_PAGES,
  ValidateHttpsBaseUrl,
  ValidatePathSegment,
} from '../BaseIdentityDirectoryProvider.js';
import { ValidateOrganizationEmailDomain } from '../EmailDomainValidation.js';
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
  type IdentityDomainState,
  type IdentityInvitationResult,
  type InviteIdentityUserInput,
  type ProvisionIdentityUserInput,
  type RemoveIdentityDomainInput,
  type VerifyIdentityDomainInput,
} from '../IIdentityDirectoryProvider.js';

const DEFAULT_WORKOS_API_BASE_URL = 'https://api.workos.com';

/** WorkOS maximum page size for list endpoints (per WorkOS API documentation). */
const WORKOS_PAGE_LIMIT = 100;

interface WorkOSDomainPayload {
  id: string;
  domain: string;
  state?: string;
}

interface WorkOSOrganizationPayload {
  id: string;
  name: string;
  external_id?: string | null;
  domains?: WorkOSDomainPayload[];
}

interface WorkOSListResponse<T> {
  data?: T[];
  list_metadata?: {
    after?: string | null;
    before?: string | null;
  };
}

interface WorkOSInvitationPayload {
  id: string;
  email: string;
  accept_invitation_url?: string;
  state?: string;
}

interface WorkOSUserPayload {
  id: string;
  email: string;
  first_name?: string | null;
  last_name?: string | null;
}

interface WorkOSMembershipPayload {
  id: string;
  user_id: string;
  organization_id: string;
  role?: { slug?: string } | null;
  status?: string;
}

/**
 * WorkOS Identity Directory & Provisioning provider.
 *
 * Verified WorkOS AuthKit JWTs carry the active organization in the `org_id` claim.
 */
@RegisterClass(BaseIdentityDirectoryProvider, 'workos')
export class WorkOSDirectoryProvider extends BaseIdentityDirectoryProvider {
  public readonly ExternalTenantClaimName = 'org_id';

  public readonly Capabilities: Readonly<IdentityDirectoryCapabilities> = Object.freeze({
    SupportsOrganizations: true,
    SupportsDomainManagement: true,
    SupportsDomainVerification: true,
    SupportsAutoVerifyDomain: true,
    SupportsInvitations: true,
    SupportsUserProvisioning: true,
    SupportsUserDeprovisioning: true,
    SupportsMembershipListing: true,
  });

  private readonly apiKey: string | undefined;
  private readonly apiBaseUrl: string | null;
  private readonly defaultInviterUserId: string | undefined;

  constructor(config: IdentityDirectoryProviderConfig) {
    super({
      ...config,
      DisplayName: config.DisplayName ?? 'WorkOS',
    });
    this.apiKey = this.ReadConfigString('apiKey', 'WORKOS_API_KEY', 'apiSecret', 'secret');
    const configuredBase = this.ReadConfigString('apiBaseUrl', 'WORKOS_API_BASE_URL');
    this.apiBaseUrl = ValidateHttpsBaseUrl(configuredBase ?? DEFAULT_WORKOS_API_BASE_URL);
    this.defaultInviterUserId = this.ReadConfigString('inviterUserId', 'WORKOS_INVITER_USER_ID');
  }

  /**
   * Builds a WorkOS directory config from `WORKOS_API_KEY`.
   * Returns `null` when `WORKOS_API_KEY` is absent so deployments without WorkOS stay silent.
   */
  public static ConfigFromEnvironment(
    env: NodeJS.ProcessEnv
  ): IdentityDirectoryProviderConfig | null {
    const apiKey = env.WORKOS_API_KEY?.trim();
    if (!apiKey) {
      return null;
    }
    const clientId = env.WORKOS_CLIENT_ID?.trim();
    return {
      Name: 'workos',
      Type: 'workos',
      DisplayName: 'WorkOS',
      ExpectedIssuer: clientId
        ? `https://api.workos.com/user_management/${clientId}`
        : undefined,
      apiKey,
      apiBaseUrl: env.WORKOS_API_BASE_URL?.trim() || undefined,
      inviterUserId: env.WORKOS_INVITER_USER_ID?.trim() || undefined,
    };
  }

  public ValidateConfig(): boolean {
    return Boolean(this.apiKey && this.apiKey.length > 0 && this.apiBaseUrl !== null);
  }

  protected override MatchesDefaultIssuer(normalizedIssuer: string): boolean {
    try {
      const parsed = new URL(normalizedIssuer);
      if (parsed.protocol !== 'https:') {
        return false;
      }
      const host = parsed.hostname.toLowerCase();
      return host === 'api.workos.com' || host.endsWith('.workos.com');
    } catch {
      return false;
    }
  }

  public override async EnsureExternalOrganization(
    input: EnsureExternalOrganizationInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }

    const externalID = ValidatePathSegment(input.ExternalID);
    const name = input.Name.trim();
    if (!externalID || !name) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'A valid ExternalID and non-empty Name are required to ensure a WorkOS organization.',
      };
    }

    let normalizedDomain: string | undefined;
    if (input.EmailDomain && input.EmailDomain.trim().length > 0) {
      const validation = ValidateOrganizationEmailDomain(input.EmailDomain);
      if (!validation.Valid || !validation.Normalized) {
        return {
          Success: false,
          ErrorCode: 'INVALID_INPUT',
          Message: validation.Error ?? 'Invalid email domain.',
        };
      }
      normalizedDomain = validation.Normalized;
    }

    // 1. Lookup by external_id first (idempotent path).
    const byExternal = await this.requestWorkOS<WorkOSOrganizationPayload>(
      'GET',
      `/organizations/external_id/${encodeURIComponent(externalID)}`
    );
    if (byExternal.Ok && byExternal.Data) {
      return this.attachDomainToExistingOrgIfMissing(byExternal.Data, normalizedDomain);
    }
    if (!byExternal.Ok && byExternal.Status !== 404) {
      return {
        Success: false,
        ErrorCode: byExternal.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(byExternal.Status),
        Message: byExternal.ErrorMessage,
      };
    }

    // 2. If a domain was supplied, check whether an existing WorkOS organization already owns it.
    if (normalizedDomain) {
      const adoption = await this.tryAdoptByDomain(normalizedDomain, externalID);
      if (adoption) {
        return adoption;
      }
    }

    // 3. Create a brand-new WorkOS organization (fail closed: `pending` unless explicitly opted into auto-verify).
    const initialState: 'verified' | 'pending' =
      input.AutoVerifyInitialDomain === true ? 'verified' : 'pending';
    const body: Record<string, unknown> = {
      name,
      external_id: externalID,
    };
    if (normalizedDomain) {
      body.domain_data = [{ domain: normalizedDomain, state: initialState }];
    }

    const created = await this.requestWorkOS<WorkOSOrganizationPayload>('POST', '/organizations', body);
    if (!created.Ok || !created.Data) {
      return {
        Success: false,
        ErrorCode: created.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(created.Status),
        Message: created.ErrorMessage ?? 'Failed to create WorkOS organization.',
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

    const res = await this.requestWorkOS<WorkOSOrganizationPayload>(
      'GET',
      `/organizations/${encodeURIComponent(id)}`
    );
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: res.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(res.Status),
        Message: res.ErrorMessage ?? 'WorkOS organization not found.',
      };
    }

    return { Success: true, Data: this.mapOrganization(res.Data) };
  }

  public override async ListDomains(
    externalOrganizationID?: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryDomain[]>> {
    if (!externalOrganizationID?.trim()) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'ExternalOrganizationID is required to list WorkOS domains.',
      };
    }
    const org = await this.GetExternalOrganization(externalOrganizationID);
    if (!org.Success || !org.Data) {
      return { Success: false, ErrorCode: org.ErrorCode, Message: org.Message };
    }
    return { Success: true, Data: org.Data.Domains };
  }

  public override async AddDomain(
    input: AddIdentityDomainInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryDomain>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }
    const orgID = ValidatePathSegment(input.ExternalOrganizationID ?? '');
    if (!orgID) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'A valid ExternalOrganizationID is required to add a WorkOS domain.',
      };
    }

    const validation = ValidateOrganizationEmailDomain(input.Domain);
    if (!validation.Valid || !validation.Normalized) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: validation.Error ?? 'Invalid email domain.',
      };
    }

    // Subsequent domain additions on existing organizations are ALWAYS pending verification.
    const res = await this.requestWorkOS<WorkOSDomainPayload>('POST', '/organization_domains', {
      organization_id: orgID,
      domain: validation.Normalized,
    });
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: res.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(res.Status),
        Message: res.ErrorMessage ?? 'Failed to add WorkOS organization domain.',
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
    const domainID = ValidatePathSegment(input.DomainID);
    if (!domainID) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'A valid DomainID is required.' };
    }

    if (input.ExternalOrganizationID !== undefined) {
      const ownership = await this.verifyDomainBelongsToOrg(input.ExternalOrganizationID, domainID);
      if (!ownership.Success) {
        return { Success: false, ErrorCode: ownership.ErrorCode, Message: ownership.Message };
      }
    }

    const res = await this.requestWorkOS<WorkOSDomainPayload>(
      'POST',
      `/organization_domains/${encodeURIComponent(domainID)}/verify`
    );
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: res.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(res.Status),
        Message: res.ErrorMessage ?? 'Failed to verify WorkOS domain.',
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
    const domainID = ValidatePathSegment(input.DomainID);
    if (!domainID) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'A valid DomainID is required.' };
    }

    if (input.ExternalOrganizationID !== undefined) {
      const ownership = await this.verifyDomainBelongsToOrg(input.ExternalOrganizationID, domainID);
      if (!ownership.Success) {
        return ownership;
      }
    }

    const res = await this.requestWorkOS<unknown>(
      'DELETE',
      `/organization_domains/${encodeURIComponent(domainID)}`
    );
    if (!res.Ok) {
      return {
        Success: false,
        ErrorCode: res.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(res.Status),
        Message: res.ErrorMessage ?? 'Failed to remove WorkOS domain.',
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
    const email = input.Email.trim();
    const orgID = ValidatePathSegment(input.ExternalOrganizationID ?? '');
    if (!email || !orgID) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message: 'Email and a valid ExternalOrganizationID are required to send a WorkOS invitation.',
      };
    }

    const body: Record<string, unknown> = {
      email,
      organization_id: orgID,
    };
    if (input.RoleSlug?.trim()) {
      body.role_slug = input.RoleSlug.trim();
    }
    const inviterID = input.InviterUserID?.trim() || this.defaultInviterUserId;
    if (inviterID) {
      body.inviter_user_id = inviterID;
    }

    const res = await this.requestWorkOS<WorkOSInvitationPayload>(
      'POST',
      '/user_management/invitations',
      body
    );
    if (!res.Ok || !res.Data) {
      return {
        Success: false,
        ErrorCode: res.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(res.Status),
        Message: res.ErrorMessage ?? 'Failed to create WorkOS invitation.',
      };
    }

    return {
      Success: true,
      Created: true,
      Data: {
        InvitationID: res.Data.id,
        Email: res.Data.email,
        AcceptURL: res.Data.accept_invitation_url,
        Status: res.Data.state,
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

    const userBody: Record<string, unknown> = { email };
    if (input.FirstName?.trim()) userBody.first_name = input.FirstName.trim();
    if (input.LastName?.trim()) userBody.last_name = input.LastName.trim();
    if (input.Password) userBody.password = input.Password;

    const userRes = await this.requestWorkOS<WorkOSUserPayload>(
      'POST',
      '/user_management/users',
      userBody
    );
    if (!userRes.Ok || !userRes.Data) {
      return {
        Success: false,
        ErrorCode: userRes.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(userRes.Status),
        Message: userRes.ErrorMessage ?? 'Failed to create WorkOS user.',
      };
    }

    const user = userRes.Data;
    if (orgID) {
      const memRes = await this.requestWorkOS<WorkOSMembershipPayload>(
        'POST',
        '/user_management/organization_memberships',
        { user_id: user.id, organization_id: orgID }
      );
      if (!memRes.Ok || !memRes.Data) {
        // Compensating rollback so a transient org-membership failure does not leave an orphaned WorkOS user.
        const safeUserID = ValidatePathSegment(user.id);
        if (safeUserID) {
          await this.requestWorkOS<unknown>('DELETE', `/user_management/users/${encodeURIComponent(safeUserID)}`);
        }
        return {
          Success: false,
          ErrorCode: memRes.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(memRes.Status),
          Message: memRes.ErrorMessage ?? 'Created WorkOS user but failed to attach organization membership.',
        };
      }
      return {
        Success: true,
        Created: true,
        Data: {
          ID: memRes.Data.id,
          UserID: user.id,
          Email: user.email,
          DisplayName: [user.first_name, user.last_name].filter(Boolean).join(' ') || undefined,
          ExternalOrganizationID: orgID,
          Role: memRes.Data.role?.slug,
          Status: memRes.Data.status,
        },
      };
    }

    return {
      Success: true,
      Created: true,
      Data: {
        ID: user.id,
        UserID: user.id,
        Email: user.email,
        DisplayName: [user.first_name, user.last_name].filter(Boolean).join(' ') || undefined,
        Status: 'active',
      },
    };
  }

  public override async DeprovisionUser(
    input: DeprovisionIdentityUserInput
  ): Promise<IdentityDirectoryResult<void>> {
    if (!this.ValidateConfig()) {
      return this.NotConfiguredResult();
    }

    const membershipID = input.MembershipID ? ValidatePathSegment(input.MembershipID) : null;
    if (input.MembershipID && !membershipID) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'Invalid MembershipID.' };
    }

    const orgID = input.ExternalOrganizationID ? ValidatePathSegment(input.ExternalOrganizationID) : null;
    if (input.ExternalOrganizationID && !orgID) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'Invalid ExternalOrganizationID.' };
    }

    if (membershipID) {
      // Prevent cross-tenant IDOR: verify membership belongs to the supplied ExternalOrganizationID.
      if (orgID) {
        const memLookup = await this.requestWorkOS<WorkOSMembershipPayload>(
          'GET',
          `/user_management/organization_memberships/${encodeURIComponent(membershipID)}`
        );
        if (!memLookup.Ok || !memLookup.Data) {
          return {
            Success: false,
            ErrorCode: memLookup.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(memLookup.Status),
            Message: memLookup.ErrorMessage ?? 'WorkOS organization membership not found.',
          };
        }
        if (memLookup.Data.organization_id !== orgID) {
          return {
            Success: false,
            ErrorCode: 'NOT_FOUND',
            Message: `Membership '${membershipID}' does not belong to WorkOS organization '${orgID}'.`,
          };
        }
      }

      const delMem = await this.requestWorkOS<unknown>(
        'DELETE',
        `/user_management/organization_memberships/${encodeURIComponent(membershipID)}`
      );
      if (!delMem.Ok) {
        return {
          Success: false,
          ErrorCode: delMem.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(delMem.Status),
          Message: delMem.ErrorMessage ?? 'Failed to remove WorkOS organization membership.',
        };
      }
      return { Success: true };
    }

    const userID = ValidatePathSegment(input.UserID);
    if (!userID) {
      return { Success: false, ErrorCode: 'INVALID_INPUT', Message: 'A valid UserID or MembershipID is required.' };
    }

    if (orgID) {
      const listRes = await this.requestWorkOS<WorkOSListResponse<WorkOSMembershipPayload>>(
        'GET',
        `/user_management/organization_memberships?organization_id=${encodeURIComponent(orgID)}&user_id=${encodeURIComponent(userID)}`
      );
      if (!listRes.Ok) {
        return {
          Success: false,
          ErrorCode: listRes.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(listRes.Status),
          Message: listRes.ErrorMessage ?? 'Failed to look up WorkOS organization membership.',
        };
      }
      const match = listRes.Data?.data?.[0];
      if (!match) {
        return { Success: true, Message: 'Membership already absent in WorkOS.' };
      }
      const safeMatchID = ValidatePathSegment(match.id);
      if (!safeMatchID) {
        return { Success: false, ErrorCode: 'UPSTREAM_ERROR', Message: 'WorkOS returned an invalid membership ID.' };
      }
      const del = await this.requestWorkOS<unknown>(
        'DELETE',
        `/user_management/organization_memberships/${encodeURIComponent(safeMatchID)}`
      );
      if (!del.Ok) {
        return {
          Success: false,
          ErrorCode: del.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(del.Status),
          Message: del.ErrorMessage ?? 'Failed to delete WorkOS organization membership.',
        };
      }
      return { Success: true };
    }

    // Fail closed before permanently deleting a global WorkOS user across all organizations.
    if (input.AllowGlobalUserDelete !== true) {
      return {
        Success: false,
        ErrorCode: 'INVALID_INPUT',
        Message:
          'Provide ExternalOrganizationID or MembershipID to remove organization membership, '
          + 'or explicitly set AllowGlobalUserDelete: true to permanently delete the global WorkOS user.',
      };
    }

    const delUser = await this.requestWorkOS<unknown>(
      'DELETE',
      `/user_management/users/${encodeURIComponent(userID)}`
    );
    if (!delUser.Ok) {
      return {
        Success: false,
        ErrorCode: delUser.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(delUser.Status),
        Message: delUser.ErrorMessage ?? 'Failed to delete WorkOS user.',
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
        Message: 'A valid ExternalOrganizationID is required to list WorkOS memberships.',
      };
    }

    const items: IdentityDirectoryMembership[] = [];
    let after: string | undefined;

    for (let page = 0; page < MAX_DIRECTORY_PAGINATION_PAGES; page++) {
      const cursorParam = after ? `&after=${encodeURIComponent(after)}` : '';
      const res = await this.requestWorkOS<WorkOSListResponse<WorkOSMembershipPayload>>(
        'GET',
        `/user_management/organization_memberships?organization_id=${encodeURIComponent(orgID)}&limit=${WORKOS_PAGE_LIMIT}${cursorParam}`
      );
      if (!res.Ok) {
        return {
          Success: false,
          ErrorCode: res.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(res.Status),
          Message: res.ErrorMessage ?? 'Failed to list WorkOS organization memberships.',
        };
      }

      for (const m of res.Data?.data ?? []) {
        items.push({
          ID: m.id,
          UserID: m.user_id,
          ExternalOrganizationID: m.organization_id,
          Role: m.role?.slug,
          Status: m.status,
        });
      }

      const nextCursor = res.Data?.list_metadata?.after?.trim();
      if (!nextCursor) {
        return { Success: true, Data: items };
      }
      after = nextCursor;
    }

    return {
      Success: false,
      ErrorCode: 'UPSTREAM_ERROR',
      Message: `WorkOS membership listing exceeded safety limit of ${MAX_DIRECTORY_PAGINATION_PAGES} pages.`,
    };
  }

  private async verifyDomainBelongsToOrg(
    externalOrganizationID: string,
    domainID: string
  ): Promise<IdentityDirectoryResult<void>> {
    const orgRes = await this.GetExternalOrganization(externalOrganizationID);
    if (!orgRes.Success || !orgRes.Data) {
      return { Success: false, ErrorCode: orgRes.ErrorCode, Message: orgRes.Message };
    }
    const ownedDomainIds = new Set(orgRes.Data.Domains.map((d) => d.ID));
    if (!ownedDomainIds.has(domainID)) {
      return {
        Success: false,
        ErrorCode: 'NOT_FOUND',
        Message: `Domain '${domainID}' does not belong to WorkOS organization '${externalOrganizationID}'.`,
      };
    }
    return { Success: true };
  }

  private async attachDomainToExistingOrgIfMissing(
    org: WorkOSOrganizationPayload,
    normalizedDomain: string | undefined
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization>> {
    const mapped = this.mapOrganization(org);
    if (
      normalizedDomain &&
      !mapped.Domains.some((d) => d.Domain.toLowerCase() === normalizedDomain)
    ) {
      const added = await this.AddDomain({
        ExternalOrganizationID: mapped.ExternalOrganizationID,
        Domain: normalizedDomain,
      });
      if (added.Success && added.Data) {
        mapped.Domains.push(added.Data);
      } else {
        return {
          Success: false,
          ErrorCode: added.ErrorCode ?? 'UPSTREAM_ERROR',
          Message: added.Message ?? 'Failed to attach email domain to existing WorkOS organization.',
        };
      }
    }
    return { Success: true, Created: false, Data: mapped };
  }

  private async tryAdoptByDomain(
    normalizedDomain: string,
    externalID: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization> | null> {
    const search = await this.requestWorkOS<WorkOSListResponse<WorkOSOrganizationPayload>>(
      'GET',
      `/organizations?domains=${encodeURIComponent(normalizedDomain)}`
    );
    if (!search.Ok) {
      return {
        Success: false,
        ErrorCode: search.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(search.Status),
        Message: search.ErrorMessage ?? 'Failed to query WorkOS organizations by domain.',
      };
    }

    const candidates = search.Data?.data ?? [];
    if (candidates.length === 0) {
      return null;
    }

    // First check if any returned org already carries our own external_id (e.g. concurrent create or
    // case-variant lookup), even when its initial domain is still pending.
    const ownedMatch = candidates.find(
      (o) => o.external_id && o.external_id.trim().toLowerCase() === externalID.toLowerCase()
    );
    if (ownedMatch) {
      return this.attachDomainToExistingOrgIfMissing(ownedMatch, normalizedDomain);
    }

    if (candidates.length > 1) {
      return {
        Success: false,
        ErrorCode: 'CONFLICT',
        Message: `Multiple WorkOS organizations reference domain "${normalizedDomain}"; refusing automatic adoption.`,
      };
    }

    const existing = candidates[0]!;

    if (
      existing.external_id &&
      existing.external_id.trim().toLowerCase() !== externalID.toLowerCase()
    ) {
      return {
        Success: false,
        ErrorCode: 'CONFLICT',
        Message: `WorkOS organization "${existing.id}" already owns domain "${normalizedDomain}" and is linked to a different external organization (${existing.external_id}).`,
      };
    }

    // Refuse adopting an unlinked WorkOS org unless it exclusively owns `normalizedDomain` in `verified` state.
    const existingDomains = existing.domains ?? [];
    const verifiedMatch = existingDomains.find(
      (d) => d.domain.toLowerCase() === normalizedDomain && (d.state ?? '').toLowerCase() === 'verified'
    );
    if (!verifiedMatch || existingDomains.length !== 1) {
      return {
        Success: false,
        ErrorCode: 'CONFLICT',
        Message:
          `WorkOS organization "${existing.id}" references domain "${normalizedDomain}" `
          + 'without exclusive verified ownership; refusing automatic adoption.',
      };
    }

    const safeExistingID = ValidatePathSegment(existing.id);
    if (!safeExistingID) {
      return { Success: false, ErrorCode: 'UPSTREAM_ERROR', Message: 'WorkOS returned an invalid organization ID.' };
    }

    const adopt = await this.requestWorkOS<WorkOSOrganizationPayload>(
      'PUT',
      `/organizations/${encodeURIComponent(safeExistingID)}`,
      { external_id: externalID }
    );
    if (!adopt.Ok || !adopt.Data) {
      return {
        Success: false,
        ErrorCode: adopt.Status === 0 ? 'TIMEOUT' : this.MapHttpStatusToErrorCode(adopt.Status),
        Message: adopt.ErrorMessage ?? 'Failed to adopt existing WorkOS organization.',
      };
    }

    return {
      Success: true,
      Created: false,
      Data: this.mapOrganization(adopt.Data),
    };
  }

  private requestWorkOS<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown
  ) {
    return this.RequestJson<T>({
      Method: method,
      Url: `${this.apiBaseUrl ?? ''}${path}`,
      Headers: {
        Authorization: `Bearer ${this.apiKey ?? ''}`,
      },
      Body: body,
    });
  }

  private mapOrganization(org: WorkOSOrganizationPayload): IdentityDirectoryOrganization {
    return {
      ExternalOrganizationID: org.id,
      Name: org.name,
      ExternalID: org.external_id ?? undefined,
      Domains: (org.domains ?? []).map((d) => this.mapDomain(d)),
    };
  }

  private mapDomain(domain: WorkOSDomainPayload): IdentityDirectoryDomain {
    const rawState = (domain.state ?? '').toLowerCase();
    const state: IdentityDomainState =
      rawState === 'verified'
        ? 'verified'
        : rawState === 'pending'
          ? 'pending'
          : rawState === 'failed'
            ? 'failed'
            : 'unknown';
    return {
      ID: domain.id,
      Domain: domain.domain.toLowerCase(),
      State: state,
    };
  }
}
