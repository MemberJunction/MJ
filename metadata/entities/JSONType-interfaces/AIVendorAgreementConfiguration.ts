/**
 * Typed JSON configuration for `MJ: AI Vendor Agreements.Configuration`.
 * CodeGen emits a typed `ConfigurationObject` accessor on `MJAIVendorAgreementEntity`.
 */
export interface AIVendorAgreementConfiguration {
  /** External vendor account, tenant, or customer identifier covered by this agreement. */
  AccountIdentifier?: string;
  /** Internal legal contract ID, MSA/DPA/BAA addendum number, or procurement ticket reference. */
  ContractReference?: string;
  /** Optional number of days before `EffectiveTo` when renewal reminders should trigger. */
  RenewalReminderDays?: number;
}
