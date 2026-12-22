/** Input for `Communications.CreateSendingDomain` / `VerifySendingDomain` / `DeleteSendingDomain`. */
export interface CommsSendingDomainInput {
  DomainID: string;
  /** Optional return-path subdomain when registering domain authentication with a provider. */
  Subdomain?: string;
  /** Whether to request provider-managed automated CNAME DKIM rotation (defaults to true). */
  AutomaticSecurity?: boolean;
  /** Optional custom DKIM selector (e.g., 3-char alphanumeric selector for SendGrid). */
  CustomDkimSelector?: string;
  /** Whether to request custom SPF instead of automated SPF when supported by the provider. */
  CustomSpf?: boolean;
  /** Whether to set this domain as the provider's default authenticated domain. */
  Default?: boolean;
}
