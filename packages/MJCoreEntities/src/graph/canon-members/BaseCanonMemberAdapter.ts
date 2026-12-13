import type { BaseEntity, EntityAlternateBaseViewInfo, IMetadataProvider } from '@memberjunction/core';
import type { QueryDefinitionRows } from '../../custom/approvals';
import type { MJGraphEntity } from '../../generated/entity_subclasses';

/**
 * Unified read-model lifecycle state for any Canon graph member, projected from each entity's
 * native lifecycle columns without altering existing schemas or workflows.
 */
export type CanonState = 'Draft' | 'Proposed' | 'Approved' | 'Stale' | 'Deprecated' | 'Rejected';

/** Ordered list of all valid {@link CanonState} values. */
export const CANON_STATES: readonly CanonState[] = [
    'Draft',
    'Proposed',
    'Approved',
    'Stale',
    'Deprecated',
    'Rejected',
];

/**
 * Decision D20 stale-member visibility policy, derived directly from `MJGraphEntity['StaleMemberPolicy']`.
 */
export type StaleMemberPolicy = MJGraphEntity['StaleMemberPolicy'];

/** Default D20 policy when no graph ceiling or caller override is supplied: hide stale members. */
export const DEFAULT_STALE_MEMBER_POLICY: StaleMemberPolicy = 'Hide';

/**
 * Resolve the effective D20 {@link StaleMemberPolicy} from the graph's ceiling and an optional
 * caller preference.
 *
 * The graph's setting acts as a non-loosening governance ceiling:
 * - When `graphPolicy` is `'Hide'` (or unset), the result is always `'Hide'`, even if the caller
 *   requests `'Show With Warning'`.
 * - When `graphPolicy` is `'Show With Warning'`, a caller may tighten it to `'Hide'`, or omit it
 *   to inherit `'Show With Warning'`.
 */
export function ResolveStaleMemberPolicy(
    graphPolicy?: StaleMemberPolicy | null,
    callerPolicy?: StaleMemberPolicy | null,
): StaleMemberPolicy {
    if (graphPolicy !== 'Show With Warning') {
        return 'Hide';
    }
    return callerPolicy === 'Hide' ? 'Hide' : 'Show With Warning';
}

/**
 * Strongly-typed field value union accepted by plain-object {@link CanonMemberFieldBag} rows.
 */
export type CanonMemberFieldValue =
    | string
    | number
    | boolean
    | Date
    | null
    | undefined
    | object;

/**
 * Strongly-typed plain field bag returned by `RunView(..., { ResultType: 'simple' })` or snapshot JSON.
 */
export type CanonMemberFieldBag = Readonly<Record<string, CanonMemberFieldValue>>;

/**
 * Record shape accepted by {@link BaseCanonMemberAdapter.Evaluate}: a strongly-typed `BaseEntity`
 * instance, an `EntityAlternateBaseViewInfo` metadata descriptor, or a plain field bag from
 * `RunView(..., { ResultType: 'simple' })`.
 */
export type CanonMemberRecord = BaseEntity | EntityAlternateBaseViewInfo | CanonMemberFieldBag;

/**
 * Optional read-only context passed to {@link BaseCanonMemberAdapter.Evaluate}.
 */
export interface CanonMemberEvaluationContext {
    /** Optional query dialect/parameter rows override (defaults to `QueryEngine` rows when evaluating queries). */
    QueryRows?: QueryDefinitionRows;
    /** Optional metadata provider for read-only metadata lookups. */
    Provider?: IMetadataProvider;
}

/**
 * Result of evaluating a candidate graph member's native lifecycle into {@link CanonState}.
 */
export interface CanonMemberEvaluation {
    State: CanonState;
    /** True for entity kinds whose approval is bound to a SHA-256 definition fingerprint. */
    IsFingerprinted: boolean;
    /** Warning message populated when `State === 'Stale'`. */
    StaleWarning?: string;
    /** Timestamp of the recorded approval, when available on the entity. */
    ApprovedAt?: Date | null;
    /** Approving user ID, when available on the entity. */
    ApprovedByUserID?: string | null;
    /** Stored definition fingerprint, when available on fingerprinted entities. */
    ApprovedFingerprint?: string | null;
    /**
     * D55: true when the item is Approved with no fingerprint on record. It evaluates `Approved`,
     * and the server records its fingerprint the first time it sees it (`CanonFingerprintRecording`).
     */
    FingerprintNotRecorded?: boolean;
}

/** Options controlling whether a {@link CanonState} is admitted during traversal. */
export interface CanonStateAdmissionOptions {
    IncludeProposed?: boolean;
    StaleMemberPolicy?: StaleMemberPolicy;
}

/**
 * True when `state` is admitted for traversal under `options`:
 * - `'Approved'` is always admitted.
 * - `'Proposed'` is admitted only when `IncludeProposed` is `true`.
 * - `'Stale'` is admitted only when effective `StaleMemberPolicy` is `'Show With Warning'`.
 * - `'Draft'`, `'Deprecated'`, and `'Rejected'` are never admitted.
 */
export function IsCanonStateAdmitted(state: CanonState, options: CanonStateAdmissionOptions = {}): boolean {
    switch (state) {
        case 'Approved':
            return true;
        case 'Proposed':
            return options.IncludeProposed === true;
        case 'Stale':
            return options.StaleMemberPolicy === 'Show With Warning';
        case 'Draft':
        case 'Deprecated':
        case 'Rejected':
            return false;
        default:
            return false;
    }
}

/**
 * Build a deterministic, human-readable warning message for a `Stale` fingerprinted Canon member.
 */
export function FormatStaleMemberWarning(
    entityName: string,
    label?: string | null,
    approvedAt?: Date | null,
): string {
    const target = label?.trim() ? `${entityName} "${label.trim()}"` : entityName;
    const when = approvedAt instanceof Date && !Number.isNaN(approvedAt.getTime())
        ? ` (last approved ${approvedAt.toISOString()})`
        : '';
    return `Approval for ${target}${when} is stale because its definition changed after approval; re-approval is pending.`;
}

/**
 * Pure, stateless read-model adapter mapping one entity kind's native lifecycle columns onto
 * {@link CanonState} (`@RegisterClass(BaseCanonMemberAdapter, '<Entity Name>')`).
 *
 * Subclasses must perform zero writes and zero permission checks so they remain safe in both
 * browser and server runtimes.
 */
export abstract class BaseCanonMemberAdapter {
    /** Canonical MemberJunction entity name governed by this adapter (e.g., `'MJ: Queries'`). */
    public abstract get EntityName(): string;

    /** Whether this entity kind checks a stored definition fingerprint for staleness. */
    public get IsFingerprinted(): boolean {
        return false;
    }

    /**
     * Columns `GraphEngine` includes in batched `RunViews` `Fields` projections when reading data
     * nodes of this entity so `Evaluate` has every lifecycle and definition column it needs.
     */
    public get RequiredFields(): readonly string[] {
        return [];
    }

    /**
     * Project `record`'s native lifecycle columns into a {@link CanonMemberEvaluation}.
     * Must be pure and stateless (no writes, no permission checks).
     */
    public abstract Evaluate(
        record: CanonMemberRecord,
        ctx?: CanonMemberEvaluationContext,
    ): Promise<CanonMemberEvaluation>;
}
