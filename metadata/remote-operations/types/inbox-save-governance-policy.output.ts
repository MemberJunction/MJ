/** Output of `Inbox.SaveGovernancePolicy`. */
export interface InboxSaveGovernancePolicyOutput {
  Success: boolean;
  PolicyID?: string;
  EffectivePolicyJSON?: string;
  LockedByTierJSON?: string;
  ErrorMessage?: string;
}
