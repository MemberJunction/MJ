/**
 * @fileoverview Organization-enforced `SupportPermissionLadder` for the MemberJunction
 * Browser Extension architecture — delegates core 5-tier ladder evaluation to
 * `@memberjunction/ai-control-security-core`.
 *
 * @module @memberjunction/browser-extension-core
 */

import {
    SUPPORT_PERMISSION_ORDER as CORE_SUPPORT_PERMISSION_ORDER,
    SupportPermissionLadder as CoreSupportPermissionLadder,
} from '@memberjunction/ai-control-security-core';
import type { SupportPermissionLevel } from '../types/extension-types.js';

/**
 * Canonical ascending order of {@link SupportPermissionLevel} tiers from most restrictive to most permissive.
 */
export const SUPPORT_PERMISSION_ORDER: readonly SupportPermissionLevel[] = Object.freeze([
    ...CORE_SUPPORT_PERMISSION_ORDER,
]);

/**
 * Category classification of a browser channel verb against {@link SupportPermissionLadder}.
 */
export type SupportPermissionVerbCategory = 'read' | 'highlight' | 'mutating';

/**
 * Input to {@link SupportPermissionLadder.Resolve}.
 */
export interface SupportPermissionCascadeInput {
    /** Brand/application default support permission level. */
    BrandDefaultLevel?: SupportPermissionLevel;
    /** User-requested level from a Side Panel toggle or persisted domain preference. */
    UserRequestedLevel?: SupportPermissionLevel;
    /** Non-overridable organization/MDM ceiling (`LockedSupportPermissionCeiling`). */
    EnterpriseCeiling?: SupportPermissionLevel | null;
}

/**
 * Resolved state returned by {@link SupportPermissionLadder.Resolve}.
 */
export interface SupportPermissionResolution {
    /** Effective permission level enforced at runtime. */
    EffectiveLevel: SupportPermissionLevel;
    /** Level requested before applying the enterprise ceiling. */
    RequestedLevel: SupportPermissionLevel;
    /** Active organization/MDM ceiling (`null` when unconstrained). */
    CeilingLevel: SupportPermissionLevel | null;
    /** True when the enterprise ceiling clamped a higher requested level. */
    ClampedByOrgCeiling: boolean;
    /** Whether read-only page observation verbs are permitted. */
    AllowRead: boolean;
    /** Whether non-mutating Coach-Mark highlight verbs are permitted. */
    AllowHighlight: boolean;
    /** Whether mutating page verbs (`ClickElement`, `FillInput`, `Navigate`, etc.) are permitted. */
    AllowMutating: boolean;
    /** Whether explicit user confirmation is required before mutating verbs execute. */
    RequiresExplicitApproval: boolean;
    /** Human-readable explanation of the resolution. */
    Reason: string;
}

/**
 * Decision returned by {@link SupportPermissionLadder.EvaluateVerb}.
 */
export interface SupportPermissionVerbDecision {
    /** True when the verb is allowed to proceed to supervisor/adapter execution. */
    Allowed: boolean;
    /** Classified category of the evaluated verb. */
    Category: SupportPermissionVerbCategory;
    /** Effective permission level applied. */
    EffectiveLevel: SupportPermissionLevel;
    /** Machine-readable refusal code when `Allowed === false`. */
    ErrorCode?:
        | 'support_permission_disabled'
        | 'support_permission_mutating_blocked'
        | 'support_permission_highlight_blocked'
        | 'approval_required';
    /** Human- and model-readable explanation when `Allowed === false`. */
    Reason?: string;
}

/**
 * Org-enforced 5-tier support permission ladder governing observation, co-browsing highlights,
 * and mutating browser actions. Delegates directly to `@memberjunction/ai-control-security-core`.
 */
export class SupportPermissionLadder {
    public static IsValidLevel(level: unknown): level is SupportPermissionLevel {
        return CoreSupportPermissionLadder.IsValidLevel(level);
    }

    public static NormalizeLevel(
        level: unknown,
        fallback: SupportPermissionLevel = 'Disabled'
    ): SupportPermissionLevel {
        return CoreSupportPermissionLadder.NormalizeLevel(level, fallback);
    }

    public static RankOf(level: SupportPermissionLevel): number {
        return CoreSupportPermissionLadder.RankOf(level);
    }

    public static ClampToCeiling(
        requestedLevel: SupportPermissionLevel,
        ceilingLevel?: SupportPermissionLevel | null
    ): SupportPermissionLevel {
        return CoreSupportPermissionLadder.ClampToCeiling(requestedLevel, ceilingLevel);
    }

    public static GetVerbCategory(verbName: string): SupportPermissionVerbCategory {
        return CoreSupportPermissionLadder.GetVerbCategory(verbName);
    }

    public static IsMutatingVerb(verbName: string): boolean {
        return CoreSupportPermissionLadder.IsMutatingVerb(verbName);
    }

    public static Resolve(input: SupportPermissionCascadeInput): SupportPermissionResolution {
        return CoreSupportPermissionLadder.Resolve(input);
    }

    public static EvaluateVerb(
        verbName: string,
        effectiveLevel: SupportPermissionLevel,
        options?: {
            EnterpriseCeiling?: SupportPermissionLevel | null;
            ApprovedByUser?: boolean;
        }
    ): SupportPermissionVerbDecision {
        return CoreSupportPermissionLadder.EvaluateVerb(verbName, effectiveLevel, options);
    }
}
