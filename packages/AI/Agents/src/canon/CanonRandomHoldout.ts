/**
 * @fileoverview Optional per-decision-class Random Holdout with D34 Policy protection
 * (Wave 5 Slice 5.5 / D34).
 *
 * Key invariants:
 * 1. **Ships OFF by default:** `canon.randomHoldout.enabled = false`, `canon.randomHoldout.rate = 0.0`.
 *    When disabled, every concept passes through untouched with zero behavioral change.
 * 2. **Per decision class ONLY:** Holdout sampling is evaluated deterministically per
 *    `(RunID, DecisionClass)` pair — NEVER per individual concept — so counterfactual measurement
 *    withholds a coherent class slice rather than fragmenting related definitions inside one run.
 * 3. **D34 Policy protection (hard invariant):** Any human-approved `Policy` concept
 *    (`Status === 'Approved'` AND `ApprovalMode === 'Person'` AND `ConceptType` case-insensitive
 *    `'Policy'`) is NEVER withheld, even at `HoldoutRate = 1.0`.
 *
 * @module @memberjunction/ai-agents
 */

import { createHash } from 'node:crypto';
import type { MJGraphConceptEntity } from '@memberjunction/core-entities';
import { NormalizeUUID } from '@memberjunction/global';

/** Default D34 random-holdout feature flag (ships OFF by default). */
export const DEFAULT_RANDOM_HOLDOUT_ENABLED = false;
/** Default D34 random-holdout rate (0% = disabled). */
export const DEFAULT_RANDOM_HOLDOUT_RATE = 0.0; // Default 0% holdout rate while feature ships OFF
/** Minimum allowed random-holdout rate. */
export const MIN_RANDOM_HOLDOUT_RATE = 0.0; // Lower bound disabling holdout withholding
/** Maximum random-holdout rate allowed from host configuration (`canon.randomHoldout.rate`). */
export const MAX_CONFIG_RANDOM_HOLDOUT_RATE = 0.5; // Caps host-configured holdout rate at 50% to protect production answer quality
/** Maximum direct holdout rate accepted by {@link ApplyRandomHoldout} (supports 100% rate verification). */
export const MAX_DIRECT_RANDOM_HOLDOUT_RATE = 1.0; // Upper bound for direct sampling calls (allows 100% rate invariant tests)
/** Hash bucket modulus providing 0.01% sampling granularity from SHA-256 digest. */
const HOLDOUT_HASH_MODULO = 10_000;

const POLICY_CONCEPT_TYPE_LOWER = 'policy';

/** Minimal structural concept shape inspected by D34 holdout and Policy protection. */
export interface CanonHoldoutConceptCandidate {
    readonly ConceptID?: string;
    readonly ID?: string;
    readonly ConceptType: string | null | undefined;
    readonly Status: MJGraphConceptEntity['Status'];
    readonly ApprovalMode?: MJGraphConceptEntity['ApprovalMode'];
}

/** Options governing one {@link ApplyRandomHoldout} evaluation. */
export interface CanonRandomHoldoutOptions {
    /** Master switch — when `false`, returns all concepts untouched. */
    readonly Enabled: boolean;
    /** Sampling rate in `[0, 1]` applied per `(RunID, DecisionClass)`. */
    readonly HoldoutRate: number;
    /** Stable identifier for the current run/session used to hash the class-level decision. */
    readonly RunID: string;
    /** Decision class being evaluated (holdout is evaluated per class, never per concept). */
    readonly DecisionClass: string;
}

/** Output of {@link ApplyRandomHoldout}. */
export interface CanonRandomHoldoutResult<T extends CanonHoldoutConceptCandidate> {
    readonly KeptConcepts: T[];
    readonly WithheldConceptIDs: string[];
    readonly ProtectedFromHoldoutIDs: string[];
    readonly DecisionClass: string;
    readonly HoldoutApplied: boolean;
}

/**
 * Clamps a host-configured `canon.randomHoldout.rate` value to `[0, 0.5]` with fallback `0.0`.
 */
export function ClampConfigRandomHoldoutRate(
    rate: number | undefined,
    fallback: number = DEFAULT_RANDOM_HOLDOUT_RATE,
): number {
    if (typeof rate !== 'number' || !Number.isFinite(rate)) {
        return fallback;
    }
    return Math.max(MIN_RANDOM_HOLDOUT_RATE, Math.min(MAX_CONFIG_RANDOM_HOLDOUT_RATE, rate));
}

/**
 * Returns `true` for any D34-protected human-approved `Policy` concept:
 * `Status === 'Approved'` AND `ApprovalMode === 'Person'` AND `ConceptType` is `'Policy'`
 * (case-insensitive). Protected concepts may NEVER be withheld by random holdout.
 */
export function IsD34ProtectedConcept(concept: CanonHoldoutConceptCandidate): boolean {
    if (concept.Status !== 'Approved') {
        return false;
    }
    if (concept.ApprovalMode !== 'Person') {
        return false;
    }
    return (concept.ConceptType ?? '').trim().toLowerCase() === POLICY_CONCEPT_TYPE_LOWER;
}

/**
 * Deterministically decides whether random holdout fires for `(runId, decisionClass)` at `holdoutRate`.
 * Always evaluated at the `(RunID, DecisionClass)` level — NEVER per individual concept.
 */
export function ShouldApplyRandomHoldoutForClass(
    runId: string,
    decisionClass: string,
    holdoutRate: number,
): boolean {
    if (!Number.isFinite(holdoutRate) || holdoutRate <= MIN_RANDOM_HOLDOUT_RATE) {
        return false;
    }
    const clampedRate = Math.min(MAX_DIRECT_RANDOM_HOLDOUT_RATE, holdoutRate);
    if (clampedRate >= MAX_DIRECT_RANDOM_HOLDOUT_RATE) {
        return true;
    }
    const normRunId = NormalizeUUID(runId ?? '').trim();
    const normClass = (decisionClass ?? '').trim().toLowerCase() || 'default';
    const digest = createHash('sha256')
        .update(`canon:random-holdout:v1:${normRunId}:${normClass}`, 'utf8')
        .digest();
    const bucket = digest.readUInt32BE(0) % HOLDOUT_HASH_MODULO;
    const threshold = Math.round(clampedRate * HOLDOUT_HASH_MODULO);
    return bucket < threshold;
}

function getHoldoutConceptId(concept: CanonHoldoutConceptCandidate): string {
    return (concept.ConceptID ?? concept.ID ?? '').trim();
}

/**
 * Applies optional D34 per-decision-class random holdout to a list of resolved concepts:
 * - When `options.Enabled === false`, returns all concepts untouched (`HoldoutApplied: false`).
 * - When enabled, samples deterministically per `(RunID, DecisionClass)` against `HoldoutRate`.
 * - When holdout fires for this class, withholds all non-protected concepts while ALWAYS keeping
 *   every concept where {@link IsD34ProtectedConcept} is `true` (recording their IDs in
 *   `ProtectedFromHoldoutIDs`).
 */
export function ApplyRandomHoldout<T extends CanonHoldoutConceptCandidate>(
    concepts: readonly T[],
    options: CanonRandomHoldoutOptions,
): CanonRandomHoldoutResult<T> {
    const decisionClass = (options.DecisionClass ?? '').trim() || 'default';
    if (!options.Enabled || concepts.length === 0) {
        return {
            KeptConcepts: [...concepts],
            WithheldConceptIDs: [],
            ProtectedFromHoldoutIDs: [],
            DecisionClass: decisionClass,
            HoldoutApplied: false,
        };
    }

    const holdoutApplied = ShouldApplyRandomHoldoutForClass(
        options.RunID,
        decisionClass,
        options.HoldoutRate,
    );
    if (!holdoutApplied) {
        return {
            KeptConcepts: [...concepts],
            WithheldConceptIDs: [],
            ProtectedFromHoldoutIDs: [],
            DecisionClass: decisionClass,
            HoldoutApplied: false,
        };
    }

    const kept: T[] = [];
    const withheldIds: string[] = [];
    const protectedIds: string[] = [];

    for (const concept of concepts) {
        const id = getHoldoutConceptId(concept);
        if (IsD34ProtectedConcept(concept)) {
            kept.push(concept);
            if (id) {
                protectedIds.push(id);
            }
        } else if (id) {
            withheldIds.push(id);
        }
    }

    return {
        KeptConcepts: kept,
        WithheldConceptIDs: withheldIds,
        ProtectedFromHoldoutIDs: protectedIds,
        DecisionClass: decisionClass,
        HoldoutApplied: true,
    };
}
