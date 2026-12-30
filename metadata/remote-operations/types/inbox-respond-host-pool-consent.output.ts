export interface InboxRespondHostPoolConsentOutput {
  Success: boolean;
  ErrorMessage?: string;
  ConsentStatus?: 'Accepted' | 'Revoked';
  ConsentedPolicyRevision?: number | null;
}
