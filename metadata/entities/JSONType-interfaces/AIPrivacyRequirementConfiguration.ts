/**
 * Typed JSON configuration for `MJ: AI Privacy Requirements.Configuration`.
 * CodeGen emits a typed `ConfigurationObject` accessor on `MJAIPrivacyRequirementEntity`.
 */
export interface AIPrivacyRequirementConfiguration {
  /**
   * Advisory stale-term warning threshold in days when `MaxTermAgeDays` is NULL.
   * Terms whose `LastVerifiedAt` is missing or older than this many days emit a non-blocking
   * warning in logs and `AIPromptRun.PrivacyEvaluationJSON.StalenessWarnings`.
   */
  StaleTermWarningDays?: number;
  /** Optional compliance or governance tag included in `AIPromptRun.PrivacyEvaluationJSON`. */
  AuditTag?: string;
}
