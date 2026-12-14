/**
 * @fileoverview Organization-enforced `SupportPermissionLadder` for the MemberJunction
 * Browser Extension architecture.
 *
 * Enforces a deterministic 5-tier support & action permission ladder:
 * `Disabled` < `SeeOnly` < `CoBrowseHighlight` < `ActWithApproval` < `ActSupervised`
 *
 * Security invariants:
 * - Organizational / MDM ceilings (`EnterpriseCeiling`) can ONLY restrict permissions;
 *   user toggles can NEVER raise effective permissions above `EnterpriseCeiling`.
 * - In `Disabled`, all verbs (read, highlight, mutating) are refused.
 * - In `SeeOnly`, only read-only observation verbs (`GetPageContext`, `GetPageText`, `DescribePage`)
 *   are permitted; all highlight and mutating verbs are deterministically refused.
 * - In `CoBrowseHighlight`, read-only and visual Coach-Mark highlight verbs (`HighlightElement`,
 *   `ClearHighlights`, `WaitForUserAction`) are permitted; all mutating verbs (`ClickElement`,
 *   `FillInput`, `Navigate`, `RunPlaybookStep`, etc.) are deterministically refused regardless
 *   of any user toggle.
 *
 * @module @memberjunction/browser-extension-core
 */

import type { SupportPermissionLevel } from '../types/extension-types.js';

/**
 * Canonical ascending order of {@link SupportPermissionLevel} tiers from most restrictive to most permissive.
 */
export const SUPPORT_PERMISSION_ORDER: readonly SupportPermissionLevel[] = Object.freeze([
    'Disabled',
    'SeeOnly',
    'CoBrowseHighlight',
    'ActWithApproval',
    'ActSupervised',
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

const READ_ONLY_VERBS: ReadonlySet<string> = new Set([
    'getpagecontext',
    'getpagetext',
    'describepage',
]);

const HIGHLIGHT_VERBS: ReadonlySet<string> = new Set([
    'highlightelement',
    'clearhighlights',
    'waitforuseraction',
]);

const KNOWN_MUTATING_VERBS: ReadonlySet<string> = new Set([
    'clickelement',
    'fillinput',
    'navigate',
    'runplaybookstep',
    'click',
    'fill',
    'type',
    'submit',
    'scroll',
]);

/**
 * Org-enforced 5-tier support permission ladder governing observation, co-browsing highlights,
 * and mutating browser actions.
 */
export class SupportPermissionLadder {
    /**
     * Returns the ordinal rank index of a {@link SupportPermissionLevel} (`0` = `Disabled` .. `4` = `ActSupervised`).
     */
    public static RankOf(level: SupportPermissionLevel): number {
        const idx = SUPPORT_PERMISSION_ORDER.indexOf(level);
        return idx >= 0 ? idx : 0;
    }

    /**
     * Clamps `requestedLevel` to never exceed `ceilingLevel`.
     */
    public static ClampToCeiling(
        requestedLevel: SupportPermissionLevel,
        ceilingLevel?: SupportPermissionLevel | null
    ): SupportPermissionLevel {
        if (!ceilingLevel) {
            return requestedLevel;
        }
        return this.RankOf(requestedLevel) <= this.RankOf(ceilingLevel)
            ? requestedLevel
            : ceilingLevel;
    }

    /**
     * Classifies a channel verb name as `'read'`, `'highlight'`, or `'mutating'`.
     * Unknown verbs fail closed as `'mutating'`.
     */
    public static GetVerbCategory(verbName: string): SupportPermissionVerbCategory {
        const normalized = (verbName ?? '').trim().toLowerCase();
        if (READ_ONLY_VERBS.has(normalized)) {
            return 'read';
        }
        if (HIGHLIGHT_VERBS.has(normalized)) {
            return 'highlight';
        }
        if (KNOWN_MUTATING_VERBS.has(normalized)) {
            return 'mutating';
        }
        return 'mutating';
    }

    /**
     * Returns `true` when the given verb mutates browser/DOM/navigation state.
     */
    public static IsMutatingVerb(verbName: string): boolean {
        return this.GetVerbCategory(verbName) === 'mutating';
    }

    /**
     * Resolves the effective {@link SupportPermissionLevel} given brand defaults, user toggle
     * preference, and any non-overridable organization/MDM ceiling.
     */
    public static Resolve(input: SupportPermissionCascadeInput): SupportPermissionResolution {
        const requested: SupportPermissionLevel =
            input.UserRequestedLevel ?? input.BrandDefaultLevel ?? 'ActSupervised';
        const ceiling: SupportPermissionLevel | null = input.EnterpriseCeiling ?? null;
        const effective = this.ClampToCeiling(requested, ceiling);
        const clamped = ceiling !== null && this.RankOf(effective) < this.RankOf(requested);
        const rank = this.RankOf(effective);

        return {
            EffectiveLevel: effective,
            RequestedLevel: requested,
            CeilingLevel: ceiling,
            ClampedByOrgCeiling: clamped,
            AllowRead: rank >= this.RankOf('SeeOnly'),
            AllowHighlight: rank >= this.RankOf('CoBrowseHighlight'),
            AllowMutating: rank >= this.RankOf('ActWithApproval'),
            RequiresExplicitApproval: effective === 'ActWithApproval',
            Reason: clamped
                ? `Support permission clamped from "${requested}" to org-enforced ceiling "${effective}".`
                : `Effective support permission resolved to "${effective}".`,
        };
    }

    /**
     * Deterministically evaluates whether `verbName` is permitted under `effectiveLevel`
     * (optionally enforcing an explicit enterprise ceiling even if a caller passes a higher level).
     */
    public static EvaluateVerb(
        verbName: string,
        effectiveLevel: SupportPermissionLevel,
        options?: {
            EnterpriseCeiling?: SupportPermissionLevel | null;
            ApprovedByUser?: boolean;
        }
    ): SupportPermissionVerbDecision {
        const enforcedLevel = this.ClampToCeiling(effectiveLevel, options?.EnterpriseCeiling);
        const category = this.GetVerbCategory(verbName);

        if (enforcedLevel === 'Disabled') {
            return {
                Allowed: false,
                Category: category,
                EffectiveLevel: enforcedLevel,
                ErrorCode: 'support_permission_disabled',
                Reason: `Verb "${verbName}" refused: SupportPermissionLadder is Disabled by policy.`,
            };
        }

        if (enforcedLevel === 'SeeOnly') {
            if (category === 'read') {
                return { Allowed: true, Category: category, EffectiveLevel: enforcedLevel };
            }
            return {
                Allowed: false,
                Category: category,
                EffectiveLevel: enforcedLevel,
                ErrorCode:
                    category === 'highlight'
                        ? 'support_permission_highlight_blocked'
                        : 'support_permission_mutating_blocked',
                Reason: `Verb "${verbName}" refused: "${enforcedLevel}" mode permits read-only observation only.`,
            };
        }

        if (enforcedLevel === 'CoBrowseHighlight') {
            if (category === 'read' || category === 'highlight') {
                return { Allowed: true, Category: category, EffectiveLevel: enforcedLevel };
            }
            return {
                Allowed: false,
                Category: category,
                EffectiveLevel: enforcedLevel,
                ErrorCode: 'support_permission_mutating_blocked',
                Reason: `Verb "${verbName}" refused: mutating actions are deterministically blocked in CoBrowseHighlight mode.`,
            };
        }

        if (enforcedLevel === 'ActWithApproval' && category === 'mutating' && !options?.ApprovedByUser) {
            return {
                Allowed: false,
                Category: category,
                EffectiveLevel: enforcedLevel,
                ErrorCode: 'approval_required',
                Reason: `Verb "${verbName}" requires explicit user approval in ActWithApproval mode.`,
            };
        }

        return {
            Allowed: true,
            Category: category,
            EffectiveLevel: enforcedLevel,
        };
    }
}
