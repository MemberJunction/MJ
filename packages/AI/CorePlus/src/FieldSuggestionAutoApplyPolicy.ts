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
 * - An executing agent can NEVER self-enable `AutoApplyOwnTaskSuggestions`, lower
 *   `AutoApplyConfidenceThreshold`, add entries to `AutoApplyAllowedChangeTypes`, or
 *   self-enable `MonitorOwnMailbox` / `MonitorAgentMailbox`.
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
export interface EvaluateFieldSuggestionAutoApplyPolicyInput {
    policy: MJAIAgentUserPolicyEntity | null | undefined;
    /** Must be `true` (target record is owned by/assigned to the user whose policy is evaluated). */
    isOwnTask: boolean;
    /** Confidence score of the suggestion in `[0, 1]`. */
    confidence: number | null | undefined;
    /** Semantic change type (e.g. `'Status'`, `'DueDate'`, `'Complete'`, `'Priority'`, `'Description'`, `'Assignee'`). */
    changeType: string | null | undefined;
    /** Optional target entity name (e.g. `'MJ: Tasks'`) checked against entry `entityNames` when configured. */
    entityName?: string | null;
}

/**
 * Result of evaluating whether a field suggestion may be auto-applied under a user's policy.
 */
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

function matchesWildcard(candidate: string, pattern: string): boolean {
    const trimmed = pattern.trim();
    if (trimmed === '*') {
        return true;
    }
    const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`, 'i').test(candidate.trim());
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

    if (policy.AutoApplyOwnTaskSuggestions !== true) {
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

    const effectiveThreshold =
        typeof matchedRule.minConfidence === 'number' && Number.isFinite(matchedRule.minConfidence)
            ? matchedRule.minConfidence
            : typeof policy.AutoApplyConfidenceThreshold === 'number' &&
                Number.isFinite(policy.AutoApplyConfidenceThreshold)
              ? policy.AutoApplyConfidenceThreshold
              : null;

    if (effectiveThreshold === null || effectiveThreshold < 0 || effectiveThreshold > 1) {
        return {
            allowed: false,
            reason: 'No valid confidence threshold in [0, 1] is configured for auto-apply.',
            matchedChangeType: matchedRule.changeType,
            effectiveThreshold: null,
        };
    }

    const confidence = input.confidence;
    if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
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

/**
 * Intersects `AutoApplyAllowedChangeTypes` across an ordered policy chain using strictest-wins
 * semantics: a change type survives only if every policy in the chain allows it, with the
 * highest required `minConfidence` and intersected `entityNames`.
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
        return map;
    });

    const firstMap = perPolicyMaps[0];
    const intersected: AgentUserAutoApplyChangeTypeRule[] = [];

    for (const [key, firstRule] of firstMap.entries()) {
        if (!perPolicyMaps.every((m) => m.has(key))) {
            continue;
        }
        const matchedAcrossChain = perPolicyMaps.map((m) => m.get(key)!);
        let strictestMinConfidence: number | undefined = undefined;
        for (const r of matchedAcrossChain) {
            if (typeof r.minConfidence === 'number' && Number.isFinite(r.minConfidence)) {
                strictestMinConfidence =
                    strictestMinConfidence === undefined
                        ? r.minConfidence
                        : Math.max(strictestMinConfidence, r.minConfidence);
            }
        }

        let intersectedEntities: string[] | undefined = undefined;
        for (const r of matchedAcrossChain) {
            if (!r.entityNames || r.entityNames.length === 0) {
                continue;
            }
            if (intersectedEntities === undefined) {
                intersectedEntities = [...r.entityNames];
            } else {
                const candidateNorms = new Set(r.entityNames.map(normalizeKey));
                intersectedEntities = intersectedEntities.filter((name) =>
                    candidateNorms.has(normalizeKey(name))
                );
            }
        }

        // If two policies both constrained entityNames and their intersection is empty, the rule drops out.
        const anyHadEntityConstraint = matchedAcrossChain.some(
            (r) => r.entityNames && r.entityNames.length > 0
        );
        if (anyHadEntityConstraint && (!intersectedEntities || intersectedEntities.length === 0)) {
            continue;
        }

        const combined: AgentUserAutoApplyChangeTypeRule = { changeType: firstRule.changeType };
        if (strictestMinConfidence !== undefined) {
            combined.minConfidence = strictestMinConfidence;
        }
        if (intersectedEntities && intersectedEntities.length > 0) {
            combined.entityNames = intersectedEntities;
        }
        intersected.push(combined);
    }

    return intersected;
}

/**
 * Detects agent self-widening attempts on Field Suggestion auto-apply and mailbox-monitoring
 * policy columns, appending human-readable violation descriptions to `violations`.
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

    const baselineRuleMap = new Map<string, AgentUserAutoApplyChangeTypeRule>();
    for (const rule of baseline.AutoApplyAllowedChangeTypes) {
        baselineRuleMap.set(normalizeKey(rule.changeType), rule);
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
        if (
            typeof baseRule.minConfidence === 'number' &&
            Number.isFinite(baseRule.minConfidence)
        ) {
            const propMin =
                typeof propRule.minConfidence === 'number' && Number.isFinite(propRule.minConfidence)
                    ? propRule.minConfidence
                    : null;
            if (propMin === null || propMin < baseRule.minConfidence) {
                violations.push(
                    `Cannot lower or remove minConfidence on AutoApplyAllowedChangeTypes entry '${propRule.changeType}'.`
                );
            }
        }
        if (baseRule.entityNames && baseRule.entityNames.length > 0) {
            const baseEntityNorms = new Set(baseRule.entityNames.map(normalizeKey));
            if (!propRule.entityNames || propRule.entityNames.length === 0) {
                violations.push(
                    `Cannot remove entityNames restriction from AutoApplyAllowedChangeTypes entry '${propRule.changeType}'.`
                );
            } else {
                const widenedEntity = propRule.entityNames.find(
                    (name) => !baseEntityNorms.has(normalizeKey(name))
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
