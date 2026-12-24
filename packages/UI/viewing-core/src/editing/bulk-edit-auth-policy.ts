/**
 * @fileoverview Pure Bulk Edit capability & threshold policy (`BulkEditAuthPolicy`).
 *
 * Evaluates MemberJunction's hierarchical `MJ: Authorizations` tree (`Bulk Edit` root and children)
 * alongside target entity update permissions (`AllowUpdateAPI` + `EntityPermission.CanUpdate`),
 * row caps, and mandatory Dry-Run Preview thresholds.
 */

import {
  AuthorizationEvaluator,
  type EntityInfo,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type { FieldRuleSet } from '@memberjunction/global';
import type { BulkEditStudioCapabilities } from '@memberjunction/display-core';

/** Canonical `MJ: Authorizations.Name` entries for the Bulk Edit capability hierarchy. */
export const BULK_EDIT_AUTH_NAMES = {
  Root: 'Bulk Edit',
  Quick: 'Bulk Edit: Quick',
  RulesAndFormulas: 'Bulk Edit: Rules & Formulas',
  AiRules: 'Bulk Edit: AI Rules',
  AiAssistant: 'Bulk Edit: AI Assistant',
  SaveSharedTemplates: 'Bulk Edit: Save Shared Templates',
  HighVolume: 'Bulk Edit: High Volume',
} as const;

/** Default per-run selection cap for standard Bulk Edit users lacking `Bulk Edit: High Volume`. */
export const DEFAULT_BULK_EDIT_STANDARD_MAX_ROWS = 500; // Standard user bulk selection guardrail before requiring High Volume authorization

/** Per-run selection ceiling for users holding `Bulk Edit: High Volume` (matches remote op ceiling). */
export const DEFAULT_BULK_EDIT_HIGH_VOLUME_MAX_ROWS = 5000; // Matches MAX_REMOTE_BULK_UPDATE_RECORDS remote operation payload ceiling

/** Selections above this count require a verified server Dry-Run Preview before Apply for standard users. */
export const DEFAULT_BULK_EDIT_STANDARD_DRY_RUN_THRESHOLD = 25; // Human-in-the-loop safety threshold requiring dry-run diff preview

/** Selections above this count require a verified server Dry-Run Preview even for High Volume users. */
export const DEFAULT_BULK_EDIT_HIGH_VOLUME_DRY_RUN_THRESHOLD = 100; // High-volume safety threshold requiring dry-run diff preview

/** Result of verifying whether a user's authorizations cover a specific rule set and row count. */
export interface BulkEditAuthorizationCheckResult {
  Authorized: boolean;
  MissingAuthorizations: string[];
  ExceedsMaxRows: boolean;
  MaxAllowedRows: number;
}

/**
 * Pure, strongly-typed Bulk Edit authorization and guardrail policy evaluator.
 * Shared across L2 client (`BulkEditSessionCore`) and server Remote Operations (`MJServer`).
 */
export class BulkEditAuthPolicy {
  /**
   * Evaluates a single named `MJ: Authorizations` capability using ancestor inheritance.
   * Strictly fail-closed: returns `false` if user, roles, provider, or authorization is missing/inactive.
   */
  public static HasAuthorization(
    user: UserInfo | null | undefined,
    authName: string,
    provider?: IMetadataProvider | null,
  ): boolean {
    if (!user || !user.ID || user.IsActive === false || !Array.isArray(user.UserRoles)) {
      return false;
    }
    const auths = provider?.Authorizations;
    if (!Array.isArray(auths) || auths.length === 0) {
      return false;
    }
    const target = auths.find((a) => a.Name.toLowerCase() === authName.toLowerCase());
    if (!target || !target.IsActive) {
      return false;
    }
    return new AuthorizationEvaluator().UserCanExecuteWithAncestors(target, user, auths);
  }

  /**
   * Resolves the full set of Bulk Edit capabilities and thresholds for `(entity, user, provider)`.
   */
  public static ResolveCapabilities(
    entity: EntityInfo | null | undefined,
    user: UserInfo | null | undefined,
    provider?: IMetadataProvider | null,
  ): BulkEditStudioCapabilities {
    const canEntityUpdate = Boolean(
      entity &&
      user &&
      user.IsActive !== false &&
      entity.AllowUpdateAPI !== false &&
      entity.GetUserPermisions(user).CanUpdate,
    );

    if (!canEntityUpdate) {
      return {
        CanQuickEdit: false,
        CanUseRules: false,
        CanUseAiRules: false,
        CanUseAiAssistant: false,
        CanSaveSharedTemplates: false,
        CanHighVolume: false,
        MaxRecords: 0,
        DryRunThreshold: DEFAULT_BULK_EDIT_STANDARD_DRY_RUN_THRESHOLD,
      };
    }

    const canQuick = BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.Quick, provider);
    const canRules = BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.RulesAndFormulas, provider);
    const canAiRules = BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.AiRules, provider);
    const canAiAssistant = BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.AiAssistant, provider);
    const canShare = BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.SaveSharedTemplates, provider);
    const canHighVol = BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.HighVolume, provider);

    return {
      CanQuickEdit: canQuick || canRules || canAiRules,
      CanUseRules: canRules,
      CanUseAiRules: canAiRules,
      CanUseAiAssistant: canAiAssistant,
      CanSaveSharedTemplates: canShare,
      CanHighVolume: canHighVol,
      MaxRecords: canHighVol ? DEFAULT_BULK_EDIT_HIGH_VOLUME_MAX_ROWS : DEFAULT_BULK_EDIT_STANDARD_MAX_ROWS,
      DryRunThreshold: canHighVol
        ? DEFAULT_BULK_EDIT_HIGH_VOLUME_DRY_RUN_THRESHOLD
        : DEFAULT_BULK_EDIT_STANDARD_DRY_RUN_THRESHOLD,
    };
  }

  /**
   * Determines whether applying `ruleSet` across `rowCount` records requires a verified Dry-Run Preview first.
   */
  public static RequiresDryRunPreview(
    rowCount: number,
    ruleSet: FieldRuleSet,
    capabilities: BulkEditStudioCapabilities,
  ): boolean {
    if (rowCount > capabilities.DryRunThreshold) {
      return true;
    }
    return ruleSet.Rules.some(
      (rule) =>
        rule.Source.Kind !== 'static' ||
        (typeof rule.Condition === 'string' && rule.Condition.trim().length > 0) ||
        (Array.isArray(rule.Transforms) && rule.Transforms.length > 0),
    );
  }

  /**
   * Lists every `Bulk Edit:*` authorization required to execute `ruleSet` over `rowCount` records.
   */
  public static RequiredAuthorizationsForRuleSet(ruleSet: FieldRuleSet, rowCount: number): string[] {
    const required = new Set<string>([BULK_EDIT_AUTH_NAMES.Quick]);
    for (const rule of ruleSet.Rules) {
      if (rule.Source.Kind === 'prompt' || rule.Source.Kind === 'entityDocument') {
        required.add(BULK_EDIT_AUTH_NAMES.AiRules);
      } else if (
        rule.Source.Kind !== 'static' ||
        (typeof rule.Condition === 'string' && rule.Condition.trim().length > 0) ||
        (Array.isArray(rule.Transforms) && rule.Transforms.length > 0)
      ) {
        required.add(BULK_EDIT_AUTH_NAMES.RulesAndFormulas);
      }
    }
    if (rowCount > DEFAULT_BULK_EDIT_STANDARD_MAX_ROWS) {
      required.add(BULK_EDIT_AUTH_NAMES.HighVolume);
    }
    return Array.from(required);
  }

  /**
   * Verifies that `user` holds every authorization and row-cap allowance required to run `ruleSet`.
   */
  public static CheckRuleSetAuthorization(
    ruleSet: FieldRuleSet,
    rowCount: number,
    user: UserInfo | null | undefined,
    provider?: IMetadataProvider | null,
  ): BulkEditAuthorizationCheckResult {
    const required = BulkEditAuthPolicy.RequiredAuthorizationsForRuleSet(ruleSet, rowCount);
    const missing: string[] = [];

    for (const authName of required) {
      if (authName === BULK_EDIT_AUTH_NAMES.Quick) {
        const hasQuickOrHigher =
          BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.Quick, provider) ||
          BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.RulesAndFormulas, provider) ||
          BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.AiRules, provider);
        if (!hasQuickOrHigher) missing.push(authName);
      } else if (!BulkEditAuthPolicy.HasAuthorization(user, authName, provider)) {
        missing.push(authName);
      }
    }

    const canHighVol = BulkEditAuthPolicy.HasAuthorization(user, BULK_EDIT_AUTH_NAMES.HighVolume, provider);
    const maxAllowed = canHighVol ? DEFAULT_BULK_EDIT_HIGH_VOLUME_MAX_ROWS : DEFAULT_BULK_EDIT_STANDARD_MAX_ROWS;
    const exceedsMaxRows = rowCount > maxAllowed;

    return {
      Authorized: missing.length === 0 && !exceedsMaxRows,
      MissingAuthorizations: missing,
      ExceedsMaxRows: exceedsMaxRows,
      MaxAllowedRows: maxAllowed,
    };
  }
}
