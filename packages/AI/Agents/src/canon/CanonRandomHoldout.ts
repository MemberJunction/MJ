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

import type { MJGraphConceptEntity } from '@memberjunction/core-entities';
import { NormalizeUUID } from '@memberjunction/global';

/** Default D34 random-holdout feature flag (ships OFF by default). */
export const DEFAULT_RANDOM_HOLDOUT_ENABLED = false;
/** Default D34 random-holdout rate (0% = disabled). */
export const DEFAULT_RANDOM_HOLDOUT_RATE = 0.0; // Default 0% holdout rate while feature ships OFF
/** Minimum allowed random-holdout rate. */
export const MIN_RANDOM_HOLDOUT_RATE = 0.0; // Lower bound disabling holdout withholding
/** Maximum random-holdout probability allowed from host configuration (`canon.randomHoldout.rate`, D38 / Finding 597: full probability domain `[0, 1]`, no silent cap at 0.5). */
export const MAX_CONFIG_RANDOM_HOLDOUT_RATE = 1.0; // Natural upper bound of a probability in [0, 1]
/** Maximum direct holdout rate accepted by {@link ApplyRandomHoldout} (supports 100% rate verification). */
export const MAX_DIRECT_RANDOM_HOLDOUT_RATE = 1.0; // Upper bound for direct sampling calls (allows 100% rate invariant tests)
/** Hash bucket modulus providing 0.01% sampling granularity from deterministic bucketing hash. */
const HOLDOUT_HASH_MODULO = 10_000;
/** FNV-1a 32-bit offset basis for non-cryptographic statistical bucketing. */
const FNV1A_32_OFFSET_BASIS = 0x811c9dc5;
/** FNV-1a 32-bit prime multiplier for non-cryptographic statistical bucketing. */
const FNV1A_32_PRIME = 0x01000193;
/** Murmur3 32-bit avalanche mix constant 1. */
const AVALANCHE_MIX_1 = 0x85ebca6b;
/** Murmur3 32-bit avalanche mix constant 2. */
const AVALANCHE_MIX_2 = 0xc2b2ae35;
/** Bit-shift constants for 32-bit Murmur3 avalanche finalizer. */
const AVALANCHE_SHIFT_A = 16;
const AVALANCHE_SHIFT_B = 13;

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

/** Counterfactual experiment arm recorded when D34 random holdout is enabled (Finding 1172 / D34). */
export type CanonRandomHoldoutArm = 'Holdout' | 'Control';

/** Output of {@link ApplyRandomHoldout}. */
export interface CanonRandomHoldoutResult<T extends CanonHoldoutConceptCandidate> {
    readonly KeptConcepts: T[];
    readonly WithheldConceptIDs: string[];
    readonly ProtectedFromHoldoutIDs: string[];
    readonly DecisionClass: string;
    readonly HoldoutApplied: boolean;
    /** `'Holdout'` or `'Control'` whenever `Enabled === true`; `null` when random holdout is disabled. */
    readonly HoldoutArm: CanonRandomHoldoutArm | null;
    /** Deterministic bucket in `[0, 1)` whenever `Enabled === true`; `null` when random holdout is disabled. */
    readonly HoldoutBucket: number | null;
}

/**
 * Validates a host-configured `canon.randomHoldout.rate` probability in `[0, 1]` with fallback `0.0`
 * (Findings 597 & 1174 / D38: no silent clamp at 0.5; values outside `[0, 1]` are rejected with fallback).
 */
export function ValidateConfigRandomHoldoutRate(
    rate: number | undefined,
    fallback: number = DEFAULT_RANDOM_HOLDOUT_RATE,
): number {
    if (
        typeof rate !== 'number' ||
        !Number.isFinite(rate) ||
        rate < MIN_RANDOM_HOLDOUT_RATE ||
        rate > MAX_CONFIG_RANDOM_HOLDOUT_RATE
    ) {
        return fallback;
    }
    return rate;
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
 * Non-cryptographic deterministic 32-bit FNV-1a + Murmur3 avalanche hash used solely
 * for uniform statistical holdout bucketing across `(RunID, DecisionClass)` pairs.
 */
function deterministicBucketHash32(input: string): number {
    let hash = FNV1A_32_OFFSET_BASIS;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, FNV1A_32_PRIME);
    }
    hash ^= hash >>> AVALANCHE_SHIFT_A;
    hash = Math.imul(hash, AVALANCHE_MIX_1);
    hash ^= hash >>> AVALANCHE_SHIFT_B;
    hash = Math.imul(hash, AVALANCHE_MIX_2);
    hash ^= hash >>> AVALANCHE_SHIFT_A;
    return hash >>> 0;
}

/**
 * Computes the deterministic `[0, 1)` sample bucket for `(runId, decisionClass)` so both
 * `'Holdout'` and `'Control'` arms can be persisted and re-derived (Finding 1172 / D34).
 */
export function ComputeRandomHoldoutBucket(runId: string, decisionClass: string): number {
    const normRunId = NormalizeUUID(runId ?? '').trim();
    const normClass = (decisionClass ?? '').trim().toLowerCase() || 'default';
    const bucketInt = deterministicBucketHash32(`canon:random-holdout:v2:${normRunId}:${normClass}`) % HOLDOUT_HASH_MODULO;
    return bucketInt / HOLDOUT_HASH_MODULO;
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
    const bucketInt = Math.round(ComputeRandomHoldoutBucket(runId, decisionClass) * HOLDOUT_HASH_MODULO);
    const threshold = Math.round(clampedRate * HOLDOUT_HASH_MODULO);
    return bucketInt < threshold;
}

function getHoldoutConceptId(concept: CanonHoldoutConceptCandidate): string {
    return (concept.ConceptID ?? concept.ID ?? '').trim();
}

/**
 * Applies optional D34 per-decision-class random holdout to a list of resolved concepts:
 * - When `options.Enabled === false`, returns all concepts untouched (`HoldoutApplied: false`, `HoldoutArm: null`, `HoldoutBucket: null`).
 * - When enabled, ALWAYS computes the deterministic `(RunID, DecisionClass)` bucket and arm
 *   (`'Holdout'` or `'Control'`) — even when `concepts.length === 0` — so D34 counterfactual
 *   analysis can distinguish both arms cleanly (Finding 1172).
 * - When holdout fires for this class, withholds all non-protected concepts while ALWAYS keeping
 *   every concept where {@link IsD34ProtectedConcept} is `true` (recording their IDs in
 *   `ProtectedFromHoldoutIDs`).
 */
export function ApplyRandomHoldout<T extends CanonHoldoutConceptCandidate>(
    concepts: readonly T[],
    options: CanonRandomHoldoutOptions,
): CanonRandomHoldoutResult<T> {
    const decisionClass = (options.DecisionClass ?? '').trim() || 'default';
    if (!options.Enabled) {
        return {
            KeptConcepts: [...concepts],
            WithheldConceptIDs: [],
            ProtectedFromHoldoutIDs: [],
            DecisionClass: decisionClass,
            HoldoutApplied: false,
            HoldoutArm: null,
            HoldoutBucket: null,
        };
    }

    const holdoutBucket = ComputeRandomHoldoutBucket(options.RunID, decisionClass);
    const holdoutApplied = ShouldApplyRandomHoldoutForClass(
        options.RunID,
        decisionClass,
        options.HoldoutRate,
    );
    const holdoutArm: CanonRandomHoldoutArm = holdoutApplied ? 'Holdout' : 'Control';
    if (!holdoutApplied || concepts.length === 0) {
        return {
            KeptConcepts: [...concepts],
            WithheldConceptIDs: [],
            ProtectedFromHoldoutIDs: [],
            DecisionClass: decisionClass,
            HoldoutApplied: holdoutApplied,
            HoldoutArm: holdoutArm,
            HoldoutBucket: holdoutBucket,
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
        HoldoutArm: holdoutArm,
        HoldoutBucket: holdoutBucket,
    };
}
