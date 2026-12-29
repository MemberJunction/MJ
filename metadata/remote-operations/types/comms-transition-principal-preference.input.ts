/** Input for `Communications.TransitionPrincipalPreference` (atomic state transition + consent audit log write). */
export interface CommsTransitionPrincipalPreferenceInput {
  /** Primary key of the `MJ: Communication Principal Preferences` record to update. */
  PrincipalPreferenceID: string;
  /** Requested consent state transition (`Confirm`, `Revoke`, or `OptIn`). */
  Action: 'Confirm' | 'Revoke' | 'OptIn';
}
