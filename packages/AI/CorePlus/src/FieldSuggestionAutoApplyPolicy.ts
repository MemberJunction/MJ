/**
 * @fileoverview Fail-closed auto-apply policy evaluation, policy-chain intersection, and
 * non-widening checks for `MJ: Field Suggestions` auto-apply and mailbox-monitoring governance
 * columns on `MJ: AI Agent User Policies`.
 *
 * Security invariants:
 * - Auto-apply defaults strictly OFF (`AutoApplyOwnTaskSuggestions === false`).
 * - Auto-apply is strictly scoped to the user's own tasks/records (`isOwnTask === true`),
 *   an explicit allowlist entry in `AutoApplyAllowedChangeTypes`, and a finite confidence
 *   threshold in `[0, 1]`.
 * - `AutoApproveAmountThreshold` is monetary and is NEVER consulted or reused here.
 * - An executing agent can NEVER self-enable `AutoApplyOwnTaskSuggestions`, lower the
 *   effective confidence threshold (at policy level or via per-rule `minConfidence`), add
 *   entries to `AutoApplyAllowedChangeTypes`, widen `entityNames`, or self-enable
 *   `MonitorOwnMailbox` / `MonitorAgentMailbox`.
 *
 * @module @memberjunction/ai-core-plus
 */

import {
    MJAIAgentUserPolicyEntity,
    MJAIAgentUserPolicyEntity_IAgentUserAutoApplyChangeType,
} from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';

/**
 * Strongly-typed auto-apply change-type rule derived directly from CodeGen's
 * `MJAIAgentUserPolicyEntity_IAgentUserAutoApplyChangeType`.
 */
export type AgentUserAutoApplyChangeTypeRule = MJAIAgentUserPolicyEntity_IAgentUserAutoApplyChangeType;

/**
 * Input parameters for {@link EvaluateFieldSuggestionAutoApplyPolicy}.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface EvaluateFieldSuggestionAutoApplyPolicyInput {
    policy: MJAIAgentUserPolicyEntity | null | undefined;
    /** Must be `true` (target record is owned by/assigned to the user whose policy is evaluated). */
    isOwnTask: boolean;
    /** Confidence score of the suggestion in `[0, 1]`. */
    confidence: number | null | undefined;
    /**
     * Must be explicitly `true` to confirm the confidence score carries server-verified
     * provenance rather than an unverified caller/agent self-assertion. Any omitted,
     * `undefined`, or `false` value fails closed.
     */
    confidenceVerified?: boolean;
    /** Semantic change type (e.g. `'Status'`, `'DueDate'`, `'Complete'`, `'Priority'`, `'Description'`, `'Assignee'`). */
    changeType: string | null | undefined;
    /**
     * Optional target field name (`EntityField.Name`). When supplied, must correspond to
     * `changeType` so a caller cannot pair an allowed `changeType` with an unrelated field.
     */
    fieldName?: string | null;
    /** Optional target entity name (e.g. `'MJ: Tasks'`) checked against entry `entityNames` when configured. */
    entityName?: string | null;
}

/**
 * Result of evaluating whether a field suggestion may be auto-applied under a user's policy.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface FieldSuggestionAutoApplyEvaluationResult {
    readonly allowed: boolean;
    readonly reason: string;
    readonly matchedChangeType: string | null;
    readonly effectiveThreshold: number | null;
}

/**
 * Baseline snapshot subset covering Field Suggestion auto-apply and mailbox monitoring fields.
 */
export interface AutoApplyAndMailboxBaselineFields {
    AutoApplyOwnTaskSuggestions: MJAIAgentUserPolicyEntity['AutoApplyOwnTaskSuggestions'];
    AutoApplyConfidenceThreshold: MJAIAgentUserPolicyEntity['AutoApplyConfidenceThreshold'];
    AutoApplyAllowedChangeTypes: AgentUserAutoApplyChangeTypeRule[];
    MonitorOwnMailbox: MJAIAgentUserPolicyEntity['MonitorOwnMailbox'];
    MonitorAgentMailbox: MJAIAgentUserPolicyEntity['MonitorAgentMailbox'];
}

function normalizeKey(value: string): string {
    return value.trim().toLowerCase();
}

function normalizeFieldToken(value: string): string {
    return value.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

const CANONICAL_CHANGE_TYPE_FIELD_ALIASES: Readonly<Record<string, ReadonlySet<string>>> = {
    status: new Set(['status', 'statusid']),
    duedate: new Set(['duedate', 'dueat']),
    dueat: new Set(['duedate', 'dueat']),
    complete: new Set(['complete', 'completed', 'iscomplete', 'iscompleted', 'percentcomplete', 'completedat']),
    percentcomplete: new Set(['percentcomplete', 'complete', 'completed']),
    priority: new Set(['priority', 'priorityid']),
    description: new Set(['description']),
    assignee: new Set(['assignee', 'assigneeid', 'assigneeuserid', 'assignedto', 'assignedtoid', 'assignedtouserid']),
};

/**
 * Verifies that a target `EntityField.Name` corresponds to the declared semantic `changeType`
 * before auto-apply can proceed, preventing a caller from pairing an allowlisted `changeType`
 * (such as `'Status'`) with an unrelated field (such as `'AssignedToUserID'`).
 */
export function DoesFieldNameMatchAutoApplyChangeType(
    fieldName: string | null | undefined,
    changeType: string | null | undefined
): boolean {
    const fieldNorm = fieldName ? normalizeFieldToken(fieldName) : '';
    const changeNorm = changeType ? normalizeFieldToken(changeType) : '';
    if (!fieldNorm || !changeNorm) {
        return false;
    }
    if (fieldNorm === changeNorm) {
        return true;
    }
    const aliases = CANONICAL_CHANGE_TYPE_FIELD_ALIASES[changeNorm];
    return aliases ? aliases.has(fieldNorm) : false;
}

/**
 * Linear-time case-insensitive `*` glob matcher (zero regex compilation, zero backtracking risk).
 */
function matchesWildcard(candidate: string, pattern: string): boolean {
    const text = candidate.trim().toLowerCase();
    const pat = pattern.trim().toLowerCase();
    if (pat === '*') {
        return true;
    }
    let ti = 0;
    let pi = 0;
    let starIdx = -1;
    let matchIdx = 0;

    while (ti < text.length) {
        if (pi < pat.length && pat[pi] === text[ti]) {
            ti++;
            pi++;
        } else if (pi < pat.length && pat[pi] === '*') {
            starIdx = pi;
            matchIdx = ti;
            pi++;
        } else if (starIdx !== -1) {
            pi = starIdx + 1;
            matchIdx++;
            ti = matchIdx;
        } else {
            return false;
        }
    }

    while (pi < pat.length && pat[pi] === '*') {
        pi++;
    }
    return pi === pat.length;
}

/**
 * Returns true if `narrowerPattern` is equal to or strictly subsumed by `broaderPattern`
 * (for example, `'MJ: Tasks'` is subsumed by `'MJ: *'`, whereas `'MJ: *'` is NOT subsumed by `'MJ: Tasks'`).
 */
function isPatternSubsumedBy(narrowerPattern: string, broaderPattern: string): boolean {
    const narrowNorm = normalizeKey(narrowerPattern);
    const broadNorm = normalizeKey(broaderPattern);
    if (narrowNorm === broadNorm) {
        return true;
    }
    if (broadNorm === '*') {
        return true;
    }
    if (narrowNorm.includes('*') && !broadNorm.includes('*')) {
        return false;
    }
    return matchesWildcard(narrowNorm, broadNorm);
}

function isValidConfidenceThreshold(value: number | null | undefined): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function resolveEffectiveRuleThreshold(
    rule: Pick<AgentUserAutoApplyChangeTypeRule, 'minConfidence'> | null | undefined,
    policyThreshold: number | null | undefined
): number | null {
    if (typeof rule?.minConfidence === 'number' && Number.isFinite(rule.minConfidence)) {
        return isValidConfidenceThreshold(rule.minConfidence) ? rule.minConfidence : null;
    }
    if (typeof policyThreshold === 'number' && Number.isFinite(policyThreshold)) {
        return isValidConfidenceThreshold(policyThreshold) ? policyThreshold : null;
    }
    return null;
}

function sanitizeChangeTypeRules(
    raw: ReadonlyArray<AgentUserAutoApplyChangeTypeRule> | null | undefined
): AgentUserAutoApplyChangeTypeRule[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const cleaned: AgentUserAutoApplyChangeTypeRule[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object' || typeof item.changeType !== 'string') {
            continue;
        }
        const trimmedType = item.changeType.trim();
        if (trimmedType.length === 0) {
            continue;
        }
        const entry: AgentUserAutoApplyChangeTypeRule = { changeType: trimmedType };
        if (typeof item.minConfidence === 'number' && Number.isFinite(item.minConfidence)) {
            entry.minConfidence = item.minConfidence;
        }
        if (Array.isArray(item.entityNames)) {
            const names = item.entityNames
                .filter((n): n is string => typeof n === 'string' && n.trim().length > 0)
                .map((n) => n.trim());
            if (names.length > 0) {
                entry.entityNames = names;
            }
        }
        cleaned.push(entry);
    }
    return cleaned;
}

export function SafeReadPolicyField<K extends keyof MJAIAgentUserPolicyEntity>(
    policy: MJAIAgentUserPolicyEntity | null | undefined,
    fieldName: K,
    fallback: MJAIAgentUserPolicyEntity[K]
): MJAIAgentUserPolicyEntity[K] {
    if (!policy) {
        return fallback;
    }
    try {
        const val = policy[fieldName];
        return val === undefined ? fallback : val;
    } catch {
        return fallback;
    }
}

/**
 * Resolves the typed `AutoApplyAllowedChangeTypes` array from an `MJAIAgentUserPolicyEntity`
 * (or raw JSON string). Fails closed to `[]` on missing or malformed JSON.
 */
export function ResolvePolicyAutoApplyAllowedChangeTypes(
    policy: Pick<
        MJAIAgentUserPolicyEntity,
        'AutoApplyAllowedChangeTypes' | 'AutoApplyAllowedChangeTypesObject'
    > | null | undefined
): AgentUserAutoApplyChangeTypeRule[] {
    if (!policy) {
        return [];
    }
    try {
        if (Array.isArray(policy.AutoApplyAllowedChangeTypesObject)) {
            return sanitizeChangeTypeRules(policy.AutoApplyAllowedChangeTypesObject);
        }
        if (typeof policy.AutoApplyAllowedChangeTypes === 'string' && policy.AutoApplyAllowedChangeTypes.trim().length > 0) {
            const parsed = SafeJSONParse<AgentUserAutoApplyChangeTypeRule[]>(policy.AutoApplyAllowedChangeTypes);
            return sanitizeChangeTypeRules(parsed);
        }
    } catch {
        return [];
    }
    return [];
}

/**
 * Parses a raw JSON string of `AutoApplyAllowedChangeTypes` safely (used for `OldValue` snapshots).
 */
export function ParseAutoApplyAllowedChangeTypesJson(
    raw: string | null | undefined
): AgentUserAutoApplyChangeTypeRule[] {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return [];
    }
    return sanitizeChangeTypeRules(SafeJSONParse<AgentUserAutoApplyChangeTypeRule[]>(raw));
}

/**
 * Evaluates whether a field suggestion may be auto-applied directly without waiting for
 * human acceptance. Strictly fail-closed on every precondition and NEVER consults
 * `AutoApproveAmountThreshold`.
 */
export function EvaluateFieldSuggestionAutoApplyPolicy(
    input: EvaluateFieldSuggestionAutoApplyPolicyInput
): FieldSuggestionAutoApplyEvaluationResult {
    const policy = input.policy;
    if (!policy) {
        return {
            allowed: false,
            reason: 'No AI Agent User Policy is configured; field suggestion auto-apply defaults off.',
            matchedChangeType: null,
            effectiveThreshold: null,
        };
    }

    if (policy.Status !== 'Active') {
        return {
            allowed: false,
            reason: `Agent user policy status is '${policy.Status}'; auto-apply requires an Active policy.`,
            matchedChangeType: null,
            effectiveThreshold: null,
        };
    }

    if (SafeReadPolicyField(policy, 'AutoApplyOwnTaskSuggestions', false) !== true) {
        return {
            allowed: false,
            reason: 'AutoApplyOwnTaskSuggestions is disabled on the user policy.',
            matchedChangeType: null,
            effectiveThreshold: null,
        };
    }

    if (input.isOwnTask !== true) {
        return {
            allowed: false,
            reason: 'Auto-apply is restricted to the user\'s own tasks/records.',
            matchedChangeType: null,
            effectiveThreshold: null,
        };
    }

    const requestedType = input.changeType?.trim() ?? '';
    if (requestedType.length === 0) {
        return {
            allowed: false,
            reason: 'A semantic changeType is required for field suggestion auto-apply.',
            matchedChangeType: null,
            effectiveThreshold: null,
        };
    }

    const allowedRules = ResolvePolicyAutoApplyAllowedChangeTypes(policy);
    if (allowedRules.length === 0) {
        return {
            allowed: false,
            reason: 'AutoApplyAllowedChangeTypes is empty; no change types are opted in for auto-apply.',
            matchedChangeType: null,
            effectiveThreshold: null,
        };
    }

    const matchedRule = allowedRules.find(
        (rule) => normalizeKey(rule.changeType) === normalizeKey(requestedType)
    );
    if (!matchedRule) {
        return {
            allowed: false,
            reason: `Change type '${requestedType}' is not permitted by AutoApplyAllowedChangeTypes.`,
            matchedChangeType: null,
            effectiveThreshold: null,
        };
    }

    if (matchedRule.entityNames && matchedRule.entityNames.length > 0) {
        const entityName = input.entityName?.trim() ?? '';
        const entityMatched =
            entityName.length > 0 &&
            matchedRule.entityNames.some((pattern) => matchesWildcard(entityName, pattern));
        if (!entityMatched) {
            return {
                allowed: false,
                reason: `Entity '${entityName || '(unspecified)'}' does not match allowed entityNames for change type '${matchedRule.changeType}'.`,
                matchedChangeType: matchedRule.changeType,
                effectiveThreshold: null,
            };
        }
    }

    if (input.fieldName !== undefined && input.fieldName !== null) {
        if (!DoesFieldNameMatchAutoApplyChangeType(input.fieldName, matchedRule.changeType)) {
            return {
                allowed: false,
                reason: `Target field '${input.fieldName}' does not correspond to allowed changeType '${matchedRule.changeType}'.`,
                matchedChangeType: matchedRule.changeType,
                effectiveThreshold: null,
            };
        }
    }

    if (input.confidenceVerified !== true) {
        return {
            allowed: false,
            reason: 'Auto-apply requires server-verified confidence provenance (confidenceVerified must be true); omitted or unverified caller-supplied confidence cannot bypass review.',
            matchedChangeType: matchedRule.changeType,
            effectiveThreshold: null,
        };
    }

    const policyThreshold = SafeReadPolicyField(policy, 'AutoApplyConfidenceThreshold', null);
    const effectiveThreshold = resolveEffectiveRuleThreshold(matchedRule, policyThreshold);
    if (effectiveThreshold === null) {
        return {
            allowed: false,
            reason: 'No valid confidence threshold in [0, 1] is configured for auto-apply.',
            matchedChangeType: matchedRule.changeType,
            effectiveThreshold: null,
        };
    }

    const confidence = input.confidence;
    if (!isValidConfidenceThreshold(confidence)) {
        return {
            allowed: false,
            reason: 'A valid suggestion confidence score in [0, 1] is required for auto-apply.',
            matchedChangeType: matchedRule.changeType,
            effectiveThreshold,
        };
    }

    if (confidence < effectiveThreshold) {
        return {
            allowed: false,
            reason: `Suggestion confidence (${confidence}) is below the required auto-apply threshold (${effectiveThreshold}).`,
            matchedChangeType: matchedRule.changeType,
            effectiveThreshold,
        };
    }

    return {
        allowed: true,
        reason: `Auto-apply permitted for own-task '${matchedRule.changeType}' change (confidence ${confidence} >= ${effectiveThreshold}).`,
        matchedChangeType: matchedRule.changeType,
        effectiveThreshold,
    };
}

function intersectEntityNamePatternLists(
    a: readonly string[],
    b: readonly string[]
): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    const pushUnique = (pat: string): void => {
        const norm = normalizeKey(pat);
        if (!seen.has(norm)) {
            seen.add(norm);
            result.push(pat);
        }
    };
    for (const patA of a) {
        for (const patB of b) {
            if (isPatternSubsumedBy(patA, patB)) {
                pushUnique(patA);
            } else if (isPatternSubsumedBy(patB, patA)) {
                pushUnique(patB);
            }
        }
    }
    return result;
}

/**
 * Intersects `AutoApplyAllowedChangeTypes` across an ordered policy chain using strictest-wins
 * semantics:
 * - A change type survives only if every policy in the chain allows it AND every policy has a
 *   valid effective confidence threshold (`rule.minConfidence ?? policy.AutoApplyConfidenceThreshold`).
 * - The surviving rule carries `minConfidence = Math.max(...)` of all policies' effective
 *   thresholds so a lower child per-rule override can never weaken an ancestor's policy threshold.
 * - `entityNames` lists are wildcard-aware intersected (retaining the narrower subsumed patterns).
 */
export function IntersectAutoApplyAllowedChangeTypes(
    policies: ReadonlyArray<MJAIAgentUserPolicyEntity>
): AgentUserAutoApplyChangeTypeRule[] {
    if (policies.length === 0) {
        return [];
    }
    const perPolicyMaps = policies.map((p) => {
        const map = new Map<string, AgentUserAutoApplyChangeTypeRule>();
        for (const rule of ResolvePolicyAutoApplyAllowedChangeTypes(p)) {
            const key = normalizeKey(rule.changeType);
            if (!map.has(key)) {
                map.set(key, rule);
            }
        }
        return {
            policyThreshold: SafeReadPolicyField(p, 'AutoApplyConfidenceThreshold', null),
            rules: map,
        };
    });

    const firstMap = perPolicyMaps[0].rules;
    const intersected: AgentUserAutoApplyChangeTypeRule[] = [];

    for (const [key, firstRule] of firstMap.entries()) {
        if (!perPolicyMaps.every((entry) => entry.rules.has(key))) {
            continue;
        }

        let strictestEffectiveThreshold: number | null = null;
        let allPoliciesHaveValidThreshold = true;
        const matchedRules: AgentUserAutoApplyChangeTypeRule[] = [];

        for (const entry of perPolicyMaps) {
            const rule = entry.rules.get(key)!;
            matchedRules.push(rule);
            const eff = resolveEffectiveRuleThreshold(rule, entry.policyThreshold);
            if (eff === null) {
                allPoliciesHaveValidThreshold = false;
                break;
            }
            strictestEffectiveThreshold =
                strictestEffectiveThreshold === null ? eff : Math.max(strictestEffectiveThreshold, eff);
        }

        if (!allPoliciesHaveValidThreshold || strictestEffectiveThreshold === null) {
            continue;
        }

        let intersectedEntities: string[] | undefined = undefined;
        for (const r of matchedRules) {
            if (!r.entityNames || r.entityNames.length === 0) {
                continue;
            }
            if (intersectedEntities === undefined) {
                intersectedEntities = [...r.entityNames];
            } else {
                intersectedEntities = intersectEntityNamePatternLists(intersectedEntities, r.entityNames);
            }
        }

        const anyHadEntityConstraint = matchedRules.some(
            (r) => r.entityNames && r.entityNames.length > 0
        );
        if (anyHadEntityConstraint && (!intersectedEntities || intersectedEntities.length === 0)) {
            continue;
        }

        const combined: AgentUserAutoApplyChangeTypeRule = {
            changeType: firstRule.changeType,
            minConfidence: strictestEffectiveThreshold,
        };
        if (intersectedEntities && intersectedEntities.length > 0) {
            combined.entityNames = intersectedEntities;
        }
        intersected.push(combined);
    }

    return intersected;
}

/**
 * Detects agent self-widening attempts on Field Suggestion auto-apply and mailbox-monitoring
 * policy columns, comparing effective per-changeType confidence thresholds (not just raw fields)
 * and using first-wins rule indexing to match {@link EvaluateFieldSuggestionAutoApplyPolicy}.
 */
export function DetectAutoApplyAndMailboxPolicyWidening(
    baseline: AutoApplyAndMailboxBaselineFields,
    proposed: MJAIAgentUserPolicyEntity,
    violations: string[]
): void {
    const proposedAutoApply = SafeReadPolicyField(proposed, 'AutoApplyOwnTaskSuggestions', false);
    if (proposedAutoApply === true && baseline.AutoApplyOwnTaskSuggestions !== true) {
        violations.push('Cannot enable AutoApplyOwnTaskSuggestions during agent self-modification.');
    }

    const baseThreshold = baseline.AutoApplyConfidenceThreshold ?? null;
    const nextThreshold = SafeReadPolicyField(proposed, 'AutoApplyConfidenceThreshold', null);
    if (nextThreshold != null) {
        if (baseThreshold == null) {
            violations.push(
                `Cannot set AutoApplyConfidenceThreshold (${nextThreshold}) when baseline has none.`
            );
        } else if (nextThreshold < baseThreshold) {
            violations.push(
                `Cannot lower AutoApplyConfidenceThreshold from ${baseThreshold} to ${nextThreshold}.`
            );
        }
    }

    // First-wins map to match EvaluateFieldSuggestionAutoApplyPolicy's Array.prototype.find() semantics.
    const baselineRuleMap = new Map<string, AgentUserAutoApplyChangeTypeRule>();
    for (const rule of baseline.AutoApplyAllowedChangeTypes) {
        const key = normalizeKey(rule.changeType);
        if (!baselineRuleMap.has(key)) {
            baselineRuleMap.set(key, rule);
        }
    }

    const proposedRules = ResolvePolicyAutoApplyAllowedChangeTypes(proposed);
    for (const propRule of proposedRules) {
        const key = normalizeKey(propRule.changeType);
        const baseRule = baselineRuleMap.get(key);
        if (!baseRule) {
            violations.push(
                `Cannot add AutoApplyAllowedChangeTypes entry '${propRule.changeType}' during agent self-modification.`
            );
            continue;
        }

        // Compare effective thresholds (rule.minConfidence ?? policy.AutoApplyConfidenceThreshold)
        // so adding a low per-rule minConfidence to a rule that previously inherited a higher
        // policy-level (or null fail-closed) threshold is always caught as widening.
        const baselineEffective = resolveEffectiveRuleThreshold(baseRule, baseThreshold);
        const proposedEffective = resolveEffectiveRuleThreshold(propRule, nextThreshold);
        if (baselineEffective === null && proposedEffective !== null) {
            violations.push(
                `Cannot establish effective minConfidence (${proposedEffective}) on AutoApplyAllowedChangeTypes entry '${propRule.changeType}' when baseline had none.`
            );
        } else if (
            baselineEffective !== null &&
            proposedEffective !== null &&
            proposedEffective < baselineEffective
        ) {
            violations.push(
                `Cannot lower effective minConfidence on AutoApplyAllowedChangeTypes entry '${propRule.changeType}' from ${baselineEffective} to ${proposedEffective}.`
            );
        }

        if (baseRule.entityNames && baseRule.entityNames.length > 0) {
            if (!propRule.entityNames || propRule.entityNames.length === 0) {
                violations.push(
                    `Cannot remove entityNames restriction from AutoApplyAllowedChangeTypes entry '${propRule.changeType}'.`
                );
            } else {
                const widenedEntity = propRule.entityNames.find(
                    (propPat) => !baseRule.entityNames!.some((basePat) => isPatternSubsumedBy(propPat, basePat))
                );
                if (widenedEntity) {
                    violations.push(
                        `Cannot add entity '${widenedEntity}' to AutoApplyAllowedChangeTypes entry '${propRule.changeType}'.`
                    );
                }
            }
        }
    }

    if (SafeReadPolicyField(proposed, 'MonitorOwnMailbox', false) === true && baseline.MonitorOwnMailbox !== true) {
        violations.push('Cannot enable MonitorOwnMailbox during agent self-modification.');
    }
    if (SafeReadPolicyField(proposed, 'MonitorAgentMailbox', false) === true && baseline.MonitorAgentMailbox !== true) {
        violations.push('Cannot enable MonitorAgentMailbox during agent self-modification.');
    }
}
