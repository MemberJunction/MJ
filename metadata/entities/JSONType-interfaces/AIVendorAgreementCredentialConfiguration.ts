/**
 * Typed JSON configuration for `MJ: AI Vendor Agreement Credentials.Configuration`.
 * CodeGen emits a typed `ConfigurationObject` accessor on `MJAIVendorAgreementCredentialEntity`.
 */
export interface AIVendorAgreementCredentialConfiguration {
  /** Provider-side organization, workspace, or tenant ID associated with this credential. */
  ProviderOrganizationId?: string;
  /** Cloud or vendor billing project/account ID under which this credential executes. */
  BillingProjectId?: string;
  /** Optional cloud region or deployment binding associated with this credential (informational in v1). */
  RegionBinding?: string;
}
