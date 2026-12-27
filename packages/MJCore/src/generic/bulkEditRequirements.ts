/**
 * @fileoverview Single source of truth for Bulk Edit authorization capability names, row caps,
 * rule-shape validation, and rule-set authorization classification — shared across `@memberjunction/core`,
 * `@memberjunction/record-set-processor`, `@memberjunction/viewing-core`, and `@memberjunction/server`.
 */

import type { FieldRule, FieldRuleSet } from '@memberjunction/global';
import { AuthorizationEvaluator } from './authEvaluator';
import type { IMetadataProvider } from './interfaces';
import type { UserInfo } from './securityInfo';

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

const KNOWN_FIELD_RULE_SOURCE_KINDS: ReadonlySet<string> = new Set([
    'static',
    'field',
    'formula',
    'lookup',
    'prompt',
    'entityDocument',
]);

/** Result of evaluating whether a user's authorizations and row caps cover a Bulk Edit rule set. */
export interface BulkEditAuthorizationCheckResult {
    Authorized: boolean;
    MissingAuthorizations: string[];
    ExceedsMaxRows: boolean;
    MaxAllowedRows: number;
}

/**
 * Returns true when `user` is missing, an anonymous magic-link guest, or pinned to a resource scope.
 * Matches server `IsScopeLimitedPrincipal` so both `@memberjunction/record-set-processor` and
 * `@memberjunction/server` enforce the identical fail-closed boundary.
 */
export function IsScopeLimitedBulkEditPrincipal(user: UserInfo | null | undefined): boolean {
    if (!user) return true;
    if (user.IsMagicLinkAnonymous) return true;
    const scope = user.MagicLinkScope;
    return Boolean(scope?.ResourceID || scope?.ResourceType);
}

/**
 * Runtime structural guard verifying a single rule has a non-empty string `TargetField` and a
 * `Source` object with a recognized `FieldRuleValueSource['Kind']`. Prevents malformed input from
 * throwing `TypeError` inside `Authorize()` hooks.
 */
export function IsValidFieldRuleShape(candidate: unknown): candidate is FieldRule {
    if (!candidate || typeof candidate !== 'object') return false;
    const rec = candidate as Record<string, unknown>;
    if (typeof rec['TargetField'] !== 'string' || rec['TargetField'].trim().length === 0) return false;
    const source = rec['Source'];
    if (!source || typeof source !== 'object') return false;
    const kind = (source as Record<string, unknown>)['Kind'];
    return typeof kind === 'string' && KNOWN_FIELD_RULE_SOURCE_KINDS.has(kind);
}

/**
 * Evaluates a single named `MJ: Authorizations` capability using ancestor inheritance.
 * Strictly fail-closed: returns `false` if user, roles, provider, or authorization is missing/inactive.
 */
export function HasBulkEditAuthorization(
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
 * Lists every `Bulk Edit:*` authorization required to execute `ruleSet` over `rowCount` records.
 */
export function RequiredBulkEditAuthorizationsForRuleSet(ruleSet: FieldRuleSet, rowCount: number): string[] {
    const required = new Set<string>([BULK_EDIT_AUTH_NAMES.Quick]);
    for (const rule of ruleSet.Rules) {
        if (!IsValidFieldRuleShape(rule)) {
            required.add(BULK_EDIT_AUTH_NAMES.Root);
            continue;
        }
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
 * Verifies that `user` holds every authorization and row-cap allowance required to execute `ruleSet`.
 */
export function CheckBulkEditRuleSetAuthorization(
    ruleSet: FieldRuleSet,
    rowCount: number,
    user: UserInfo | null | undefined,
    provider?: IMetadataProvider | null,
): BulkEditAuthorizationCheckResult {
    if (!ruleSet || !Array.isArray(ruleSet.Rules) || ruleSet.Rules.length === 0) {
        return {
            Authorized: false,
            MissingAuthorizations: [BULK_EDIT_AUTH_NAMES.Quick],
            ExceedsMaxRows: false,
            MaxAllowedRows: DEFAULT_BULK_EDIT_STANDARD_MAX_ROWS,
        };
    }
    if (!ruleSet.Rules.every((r) => IsValidFieldRuleShape(r))) {
        return {
            Authorized: false,
            MissingAuthorizations: [BULK_EDIT_AUTH_NAMES.Root],
            ExceedsMaxRows: false,
            MaxAllowedRows: DEFAULT_BULK_EDIT_STANDARD_MAX_ROWS,
        };
    }

    const required = RequiredBulkEditAuthorizationsForRuleSet(ruleSet, rowCount);
    const missing: string[] = [];

    for (const authName of required) {
        if (authName === BULK_EDIT_AUTH_NAMES.Quick) {
            const hasQuickOrHigher =
                HasBulkEditAuthorization(user, BULK_EDIT_AUTH_NAMES.Quick, provider) ||
                HasBulkEditAuthorization(user, BULK_EDIT_AUTH_NAMES.RulesAndFormulas, provider) ||
                HasBulkEditAuthorization(user, BULK_EDIT_AUTH_NAMES.AiRules, provider);
            if (!hasQuickOrHigher) missing.push(authName);
        } else if (!HasBulkEditAuthorization(user, authName, provider)) {
            missing.push(authName);
        }
    }

    const canHighVol = HasBulkEditAuthorization(user, BULK_EDIT_AUTH_NAMES.HighVolume, provider);
    const maxAllowed = canHighVol ? DEFAULT_BULK_EDIT_HIGH_VOLUME_MAX_ROWS : DEFAULT_BULK_EDIT_STANDARD_MAX_ROWS;
    const exceedsMaxRows = rowCount <= 0 || rowCount > maxAllowed;

    return {
        Authorized: missing.length === 0 && !exceedsMaxRows,
        MissingAuthorizations: missing,
        ExceedsMaxRows: exceedsMaxRows,
        MaxAllowedRows: maxAllowed,
    };
}
