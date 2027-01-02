/**
 * Typed JSON configuration for `MJ: AI Vendor Agreement Terms.Configuration`.
 * CodeGen emits a typed `ConfigurationObject` accessor on `MJAIVendorAgreementTermEntity`.
 */
export interface AIVendorAgreementTermConfiguration {
  /**
   * Written approval reference (ticket, amendment ID, or legal sign-off) when a Custom
   * model-specific term row acts as a signed exemption overriding a Model Developer's
   * `AppliesOnAllPlatforms` mandate. Recorded in `AIPromptRun.PrivacyEvaluationJSON`.
   */
  ExemptionApprovalReference?: string;
  /** Structured notes captured by the human reviewer during terms verification. */
  VerificationNotes?: string;
}
