/** Output of `Communications.TransitionPrincipalPreference`. */
export interface CommsTransitionPrincipalPreferenceOutput {
  Success: boolean;
  PrincipalPreferenceID?: string;
  State?: 'Opted In' | 'Opted Out' | 'Pending';
  ConfirmedAt?: string | null;
  ConsentSource?: string | null;
  ChangedByUserID?: string | null;
  ConsentAuditLogID?: string;
  ErrorMessage?: string;
}
