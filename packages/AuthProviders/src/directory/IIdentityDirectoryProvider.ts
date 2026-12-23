/**
 * @fileoverview Generic, provider-agnostic interfaces for Identity Directory and
 * Provisioning providers in MemberJunction.
 *
 * Authentication providers ({@link IAuthProvider}) verify inbound tokens. Directory
 * providers ({@link IIdentityDirectoryProvider}) manage the outbound lifecycle against an
 * Identity Provider's management/directory API: tenant/organization linkage, email-domain
 * ownership & verification, invitations, user provisioning/deprovisioning, and issuer-bound
 * tenant-claim extraction from verified JWT claims.
 *
 * Adding a new directory provider is a `@RegisterClass(BaseIdentityDirectoryProvider, '<key>')`
 * subclass — no edits to core code are required.
 */

/** Standard error codes returned by directory operations. */
export type IdentityDirectoryErrorCode =
  | 'NOT_CONFIGURED'
  | 'NOT_SUPPORTED'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNAUTHORIZED'
  | 'UPSTREAM_ERROR'
  | 'TIMEOUT';

/** Verification state of an email domain registered in an external directory. */
export type IdentityDomainState = 'verified' | 'pending' | 'failed' | 'unknown';

/** Declares which directory operations a concrete provider supports. */
export interface IdentityDirectoryCapabilities {
  /** Can create or link tenant-level organization records (e.g. WorkOS Organizations, Auth0 Organizations). */
  SupportsOrganizations: boolean;
  /** Can list, add, or remove email domains associated with an organization/tenant. */
  SupportsDomainManagement: boolean;
  /** Can trigger verification of a pending domain via API. */
  SupportsDomainVerification: boolean;
  /** Can register a domain as pre-verified when creating a new organization (e.g. WorkOS `domain_data`). */
  SupportsAutoVerifyDomain: boolean;
  /** Can send user invitations to join an organization/tenant. */
  SupportsInvitations: boolean;
  /** Can create or add users directly in the external directory. */
  SupportsUserProvisioning: boolean;
  /** Can suspend, block, or remove users/memberships from the external directory. */
  SupportsUserDeprovisioning: boolean;
  /** Can list users or organization memberships from the external directory. */
  SupportsMembershipListing: boolean;
}

/**
 * Configuration bag passed to a concrete {@link BaseIdentityDirectoryProvider} subclass.
 * Concrete drivers read their own provider-specific keys (from environment variables,
 * `MJ: Authentication Providers` + `CredentialEngine`, or programmatic configuration).
 */
export interface IdentityDirectoryProviderConfig {
  /** Unique registered name for this instance (e.g. `'workos'`, `'auth0'`, `'azure'`, `'google'`). */
  Name: string;
  /** Driver registration key matching `@RegisterClass(BaseIdentityDirectoryProvider, key)`. */
  Type: string;
  /** Optional human-readable label surfaced in admin UIs. */
  DisplayName?: string;
  /** Optional expected JWT `iss` URL (exact match after lowercasing and stripping trailing slashes) used to prevent cross-provider tenant-claim confusion. */
  ExpectedIssuer?: string;
  /** Optional override for the per-request HTTP timeout in milliseconds. */
  TimeoutMs?: number;
  /** Provider-specific configuration & decrypted credential fields. */
  [key: string]: unknown;
}

/** An email domain record returned by an external identity directory. */
export interface IdentityDirectoryDomain {
  /** Provider-assigned domain identifier (or domain name when the provider keys by name). */
  ID: string;
  /** Lowercased domain name (e.g. `'acme.org'`). */
  Domain: string;
  /** Current verification state in the external provider. */
  State: IdentityDomainState;
}

/** External organization / tenant representation in an identity directory. */
export interface IdentityDirectoryOrganization {
  /** Provider-assigned organization or tenant identifier (e.g. WorkOS `org_...`, Auth0 `org_...`, Entra `tid`). */
  ExternalOrganizationID: string;
  /** Display name of the organization in the external directory. */
  Name: string;
  /** Application-supplied external ID stored on the directory record, if supported. */
  ExternalID?: string;
  /** Domains currently attached to this organization, if supported. */
  Domains: IdentityDirectoryDomain[];
}

/** A user membership record in an external directory. */
export interface IdentityDirectoryMembership {
  /** Provider-assigned membership or user identifier. */
  ID: string;
  /** Provider-assigned user identifier. */
  UserID: string;
  /** User email address, when available. */
  Email?: string;
  /** User display name, when available. */
  DisplayName?: string;
  /** Organization/tenant identifier this membership belongs to, when applicable. */
  ExternalOrganizationID?: string;
  /** Role slug or role label in the external directory, when available. */
  Role?: string;
  /** Status reported by the provider (e.g. `'active'`, `'pending'`, `'suspended'`, `'inactive'`). */
  Status?: string;
}

/** Input for {@link IIdentityDirectoryProvider.EnsureExternalOrganization}. */
export interface EnsureExternalOrganizationInput {
  /** Application-side organization ID stored as `external_id` to prevent cross-tenant collisions. */
  ExternalID: string;
  /** Organization display name. */
  Name: string;
  /** Optional corporate email domain to attach when creating/linking the organization. */
  EmailDomain?: string;
  /**
   * Explicit opt-in: when `true` and the provider sets `Capabilities.SupportsAutoVerifyDomain`,
   * a newly created organization registers its initial domain as `verified`. Defaults to `false`
   * (fail closed: `pending`) so untrusted/self-service flows cannot claim unverified domains.
   * Subsequent domain additions on existing organizations are never auto-verified.
   */
  AutoVerifyInitialDomain?: boolean;
}

/** Input for {@link IIdentityDirectoryProvider.AddDomain}. */
export interface AddIdentityDomainInput {
  /** External organization/tenant ID (optional for tenant-wide directories like Entra/Google). */
  ExternalOrganizationID?: string;
  /** Corporate email domain to add (validated before any network request). */
  Domain: string;
}

/** Input for {@link IIdentityDirectoryProvider.VerifyDomain}. */
export interface VerifyIdentityDomainInput {
  /** External organization/tenant ID used to verify resource ownership when provided. */
  ExternalOrganizationID?: string;
  /** Provider-assigned domain ID or domain name. */
  DomainID: string;
}

/** Input for {@link IIdentityDirectoryProvider.RemoveDomain}. */
export interface RemoveIdentityDomainInput {
  /** External organization/tenant ID used to verify resource ownership when provided. */
  ExternalOrganizationID?: string;
  /** Provider-assigned domain ID or domain name. */
  DomainID: string;
}

/** Input for {@link IIdentityDirectoryProvider.InviteUser}. */
export interface InviteIdentityUserInput {
  /** External organization/tenant ID (required for org-scoped providers like WorkOS/Auth0). */
  ExternalOrganizationID?: string;
  /** Email address of the person to invite. */
  Email: string;
  /** Optional provider role slug or role ID. */
  RoleSlug?: string;
  /** Optional HTTPS redirect URL after invitation acceptance (used by Entra B2B). */
  RedirectURL?: string;
  /** Optional display name of the inviter (used by Auth0). */
  InviterName?: string;
  /** Optional provider user ID of the inviter (used by WorkOS). */
  InviterUserID?: string;
}

/** Result payload for {@link IIdentityDirectoryProvider.InviteUser}. */
export interface IdentityInvitationResult {
  /** Provider-assigned invitation identifier. */
  InvitationID: string;
  /** Email address invited. */
  Email: string;
  /** Optional URL the invitee can open to accept the invitation. */
  AcceptURL?: string;
  /** Provider status string (e.g. `'pending'`, `'sent'`). */
  Status?: string;
}

/** Input for {@link IIdentityDirectoryProvider.ProvisionUser}. */
export interface ProvisionIdentityUserInput {
  /** Email address for the user account. */
  Email: string;
  /** Given / first name. */
  FirstName?: string;
  /** Family / last name. */
  LastName?: string;
  /** Full display name. */
  DisplayName?: string;
  /** Optional external organization ID to add the provisioned user to. */
  ExternalOrganizationID?: string;
  /** Optional initial password (required by some providers when creating non-SSO users). */
  Password?: string;
  /** Optional provider-specific attributes. */
  Extra?: Record<string, unknown>;
}

/** Input for {@link IIdentityDirectoryProvider.DeprovisionUser}. */
export interface DeprovisionIdentityUserInput {
  /** Provider-assigned user ID (or email key for Google Workspace). */
  UserID: string;
  /** Optional external organization ID; scopes removal to that organization and verifies ownership. */
  ExternalOrganizationID?: string;
  /** Optional provider-assigned membership ID when already known (verified against `ExternalOrganizationID` when supplied). */
  MembershipID?: string;
  /**
   * Required opt-in for destructive global user deletion in multi-org directories (such as WorkOS)
   * when `ExternalOrganizationID` and `MembershipID` are both omitted. Prevents accidental deletion
   * of a user across all organizations.
   */
  AllowGlobalUserDelete?: boolean;
}

/** Standard discriminated result wrapper for all identity directory operations. */
export interface IdentityDirectoryResult<T = void> {
  /** `true` when the operation completed cleanly. */
  Success: boolean;
  /** Result data on success. */
  Data?: T;
  /** Machine-readable error category when {@link Success} is `false`. */
  ErrorCode?: IdentityDirectoryErrorCode;
  /** Human-readable status or error detail. */
  Message?: string;
  /** True when the operation created a brand-new remote resource rather than reusing an existing one. */
  Created?: boolean;
}

/**
 * Provider-agnostic contract for outbound Identity Directory & Provisioning integrations
 * (WorkOS, Auth0, Microsoft Entra ID, Google Workspace, Okta, etc.).
 */
export interface IIdentityDirectoryProvider {
  /** Registered instance name (e.g. `'workos'`, `'auth0'`, `'azure'`, `'google'`). */
  readonly Name: string;
  /** Normalized provider driver key (e.g. `'workos'`, `'auth0'`, `'msal'`, `'google'`). */
  readonly ProviderKey: string;
  /** Human-readable provider label (e.g. `'WorkOS'`, `'Auth0'`, `'Microsoft Entra ID'`, `'Google Workspace'`). */
  readonly DisplayName: string;
  /** JWT claim name carrying this provider's external tenant/organization ID (e.g. `'org_id'`, `'tid'`, `'hd'`). */
  readonly ExternalTenantClaimName: string;
  /** Capability flags declaring which directory operations this provider supports. */
  readonly Capabilities: Readonly<IdentityDirectoryCapabilities>;

  /** Validates that required management API credentials/settings are present and well-formed. */
  ValidateConfig(): boolean;

  /**
   * Checks whether a verified JWT `iss` claim belongs to this identity provider.
   * Used by {@link ExtractExternalTenantID} to prevent cross-provider claim confusion
   * (e.g., an Auth0 `org_id` satisfying a WorkOS policy).
   */
  MatchesIssuer(issuer: string): boolean;

  /**
   * Extracts the external tenant/organization identifier from a verified JWT claim set.
   * Returns `null` when the token does not carry a non-empty tenant claim for this provider
   * or when `claims.iss` is present and does not match {@link MatchesIssuer}.
   */
  ExtractExternalTenantID(claims: Record<string, unknown> | null | undefined): string | null;

  /** Finds or creates an external organization linked to `input.ExternalID`. */
  EnsureExternalOrganization(
    input: EnsureExternalOrganizationInput
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization>>;

  /** Retrieves an external organization/tenant and its attached domains. */
  GetExternalOrganization(
    externalOrganizationID: string
  ): Promise<IdentityDirectoryResult<IdentityDirectoryOrganization>>;

  /** Lists email domains associated with an organization or tenant. */
  ListDomains(externalOrganizationID?: string): Promise<IdentityDirectoryResult<IdentityDirectoryDomain[]>>;

  /** Adds a new email domain to an organization or tenant (always pending verification). */
  AddDomain(input: AddIdentityDomainInput): Promise<IdentityDirectoryResult<IdentityDirectoryDomain>>;

  /** Triggers domain ownership verification in the external provider. */
  VerifyDomain(input: VerifyIdentityDomainInput): Promise<IdentityDirectoryResult<IdentityDirectoryDomain>>;

  /** Removes an email domain from an organization or tenant. */
  RemoveDomain(input: RemoveIdentityDomainInput): Promise<IdentityDirectoryResult<void>>;

  /** Sends an invitation for a user to join an organization or tenant. */
  InviteUser(input: InviteIdentityUserInput): Promise<IdentityDirectoryResult<IdentityInvitationResult>>;

  /** Provisions a user account (and optional organization membership) in the external directory. */
  ProvisionUser(input: ProvisionIdentityUserInput): Promise<IdentityDirectoryResult<IdentityDirectoryMembership>>;

  /** Suspends, blocks, or removes a user or organization membership in the external directory. */
  DeprovisionUser(input: DeprovisionIdentityUserInput): Promise<IdentityDirectoryResult<void>>;

  /** Lists user memberships for an organization or tenant. */
  ListMemberships(externalOrganizationID?: string): Promise<IdentityDirectoryResult<IdentityDirectoryMembership[]>>;

  /** Releases cached tokens or timers when the provider instance is replaced or cleared. */
  Dispose?(): void;
}

/**
 * Optional static contract a directory provider class implements to configure itself from
 * environment variables — mirroring {@link IEnvironmentConfigurableProvider} for auth providers.
 */
export interface IEnvironmentConfigurableDirectoryProvider {
  /**
   * Builds this provider's directory configuration from environment variables.
   * MUST return `null` when its required variables are absent or incomplete.
   */
  ConfigFromEnvironment(env: NodeJS.ProcessEnv): IdentityDirectoryProviderConfig | null;
}

/** Narrows an unknown directory provider class to one offering environment-variable discovery. */
export function IsEnvironmentConfigurableDirectoryProvider(
  subject: unknown
): subject is IEnvironmentConfigurableDirectoryProvider {
  return (
    typeof (subject as IEnvironmentConfigurableDirectoryProvider | undefined)?.ConfigFromEnvironment ===
    'function'
  );
}
