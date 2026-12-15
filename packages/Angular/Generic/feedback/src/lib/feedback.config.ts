import { InjectionToken } from '@angular/core';

/**
 * Configuration for which optional fields are shown in the form
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FeedbackFieldConfig {
  /** Show steps to reproduce field for bugs (default: true) */
  showStepsToReproduce?: boolean;
  /** Show expected behavior field for bugs (default: true) */
  showExpectedBehavior?: boolean;
  /** Show actual behavior field for bugs (default: true) */
  showActualBehavior?: boolean;
  /** Show severity dropdown for bugs (default: true) */
  showSeverity?: boolean;

  /** Show use case field for feature requests (default: true) */
  showUseCase?: boolean;
  /** Show proposed solution field for feature requests (default: true) */
  showProposedSolution?: boolean;

  /** Show email field (default: false - auto-populated from authenticated user) */
  showEmail?: boolean;
  /** Show name field (default: false - auto-populated from authenticated user) */
  showName?: boolean;
  /** Show environment dropdown (default: false) */
  showEnvironment?: boolean;
  /** Show affected area dropdown (default: false) */
  showAffectedArea?: boolean;

  /** Custom affected areas for this app */
  affectedAreas?: string[];
}

/**
 * Main configuration for the feedback module
 *
 * Note: Feedback is submitted via GraphQL mutation (SubmitFeedback) to the
 * standard MJ GraphQL endpoint. No separate API endpoint configuration is needed.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FeedbackConfig {
  /** Application name shown in feedback details (required) */
  appName: string;

  /** Application version shown in feedback details */
  appVersion?: string;

  /** Dialog title (default: 'Submit Feedback') */
  title?: string;

  /** Dialog subtitle */
  subtitle?: string;

  /** Submit button text (default: 'Submit') */
  submitButtonText?: string;

  /** Success message (default: 'Thank you! Your feedback has been submitted.') */
  successMessage?: string;

  /** Show link to created issue (default: true) */
  showIssueLink?: boolean;

  /** Field visibility configuration */
  fields?: FeedbackFieldConfig;
}

/**
 * Injection token for feedback configuration
 */
export const FEEDBACK_CONFIG = new InjectionToken<FeedbackConfig>('FEEDBACK_CONFIG');

/**
 * Default field configuration
 * Note: showEmail and showName default to false since user info is auto-populated
 * from the authenticated session via Metadata.CurrentUser
 */
export const DEFAULT_FIELD_CONFIG: Required<FeedbackFieldConfig> = {
  showStepsToReproduce: true,
  showExpectedBehavior: true,
  showActualBehavior: true,
  showSeverity: true,
  showUseCase: true,
  showProposedSolution: true,
  showEmail: false,
  showName: false,
  showEnvironment: false,
  showAffectedArea: false,
  affectedAreas: []
};

/**
 * Merge user config with defaults
 */
export function MergeFieldConfig(config?: FeedbackFieldConfig): Required<FeedbackFieldConfig> {
  return {
    ...DEFAULT_FIELD_CONFIG,
    ...config
  };
}

/** @deprecated Use {@link MergeFieldConfig}. */
export function mergeFieldConfig(config?: FeedbackFieldConfig): Required<FeedbackFieldConfig> {
  return MergeFieldConfig(config);
}
