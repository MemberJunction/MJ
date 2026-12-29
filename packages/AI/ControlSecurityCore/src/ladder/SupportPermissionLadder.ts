/**
 * @fileoverview Organization-enforced 5-tier `SupportPermissionLadder` shared across
 * MemberJunction Browser Extension and Native Desktop OS Control.
 *
 * Canonical ascending order:
 * `Disabled` < `SeeOnly` < `CoBrowseHighlight` < `ActWithApproval` < `ActSupervised`
 *
 * @module @memberjunction/ai-control-security-core
 */

import type {
    DesktopControlTier,
    SupportPermissionCascadeInput,
    SupportPermissionLevel,
    SupportPermissionResolution,
    SupportPermissionVerbCategory,
    SupportPermissionVerbDecision,
} from '../types/control-security-types.js';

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

const READ_ONLY_VERBS: ReadonlySet<string> = new Set([
    // Browser observation verbs
    'getpagecontext',
    'getpagetext',
    'describepage',
    'getactivetabpagestate',
    'readpage',
    // Desktop OS observation verbs
    'snapshot',
    'capturescreenshot',
    'getaccessibilitytree',
    'getactivewindowinfo',
    'checkaccessibilitypermission',
    'getcursorposition',
]);

const HIGHLIGHT_VERBS: ReadonlySet<string> = new Set([
    // Browser co-browse verbs
    'highlightelement',
    'clearhighlights',
    'waitforuseraction',
    // Desktop suggestion / highlight cues
    'suggesttarget',
    'highlightregion',
    'showoverlaycue',
]);

const KNOWN_MUTATING_VERBS: ReadonlySet<string> = new Set([
    // Browser mutating verbs
    'clickelement',
    'fillinput',
    'presskey',
    'selectoption',
    'navigate',
    'runplaybookstep',
    'click',
    'fill',
    'type',
    'submit',
    'scroll',
    // Desktop OS mutating verbs
    'mousemove',
    'move',
    'mouseclick',
    'doubleclick',
    'rightclick',
    'drag',
    'mousedown',
    'mouseup',
    'typetext',
    'keypress',
    'keydown',
    'keyup',
    'hotkey',
    'focuswindow',
    'moveactivewindowtodisplay',
    'setelementvalue',
]);

/**
 * Maps a human-friendly {@link DesktopControlTier} to its canonical {@link SupportPermissionLevel}.
 */
export function MapDesktopTierToPermissionLevel(tier: DesktopControlTier): SupportPermissionLevel {
    switch (tier) {
        case 'off':
            return 'Disabled';
        case 'view-only':
            return 'SeeOnly';
        case 'suggest':
            return 'CoBrowseHighlight';
        case 'guided-click':
            return 'ActWithApproval';
        case 'autonomous':
            return 'ActSupervised';
        default:
            return 'Disabled';
    }
}

/**
 * Maps a canonical {@link SupportPermissionLevel} to its desktop UI tier identifier.
 */
export function MapPermissionLevelToDesktopTier(level: SupportPermissionLevel): DesktopControlTier {
    switch (level) {
        case 'Disabled':
            return 'off';
        case 'SeeOnly':
            return 'view-only';
        case 'CoBrowseHighlight':
            return 'suggest';
        case 'ActWithApproval':
            return 'guided-click';
        case 'ActSupervised':
            return 'autonomous';
        default:
            return 'off';
    }
}

/**
 * Returns a human-readable display label for a {@link SupportPermissionLevel}.
 */
export function FormatPermissionLevelLabel(level: SupportPermissionLevel): string {
    switch (level) {
        case 'Disabled':
            return 'Off (Disabled)';
        case 'SeeOnly':
            return 'View-Only';
        case 'CoBrowseHighlight':
            return 'Suggest & Highlight';
        case 'ActWithApproval':
            return 'Guided Click (Per-Action Approval)';
        case 'ActSupervised':
            return 'Supervised Autonomous Control';
        default:
            return 'Off (Disabled)';
    }
}

/**
 * Org-enforced 5-tier support permission ladder governing observation, visual highlights,
 * and mutating browser or desktop OS actions.
 */
export class SupportPermissionLadder {
    /**
     * Type guard checking whether a runtime value is a valid {@link SupportPermissionLevel}.
     */
    public static IsValidLevel(level: unknown): level is SupportPermissionLevel {
        return typeof level === 'string' && SUPPORT_PERMISSION_ORDER.includes(level as SupportPermissionLevel);
    }

    /**
     * Normalizes an untrusted or persisted {@link SupportPermissionLevel}, failing closed to
     * `fallback` (default `'Disabled'`) for unrecognized values.
     */
    public static NormalizeLevel(
        level: unknown,
        fallback: SupportPermissionLevel = 'Disabled'
    ): SupportPermissionLevel {
        return this.IsValidLevel(level) ? level : fallback;
    }

    /**
     * Returns the ordinal rank index of a {@link SupportPermissionLevel} (`0` = `Disabled` .. `4` = `ActSupervised`).
     */
    public static RankOf(level: SupportPermissionLevel): number {
        const idx = SUPPORT_PERMISSION_ORDER.indexOf(level);
        return idx >= 0 ? idx : 0;
    }

    /**
     * Clamps `requestedLevel` to never exceed `ceilingLevel`. Unrecognized values fail closed to `'Disabled'`.
     */
    public static ClampToCeiling(
        requestedLevel: SupportPermissionLevel,
        ceilingLevel?: SupportPermissionLevel | null
    ): SupportPermissionLevel {
        const safeRequested = this.NormalizeLevel(requestedLevel, 'Disabled');
        if (ceilingLevel === undefined || ceilingLevel === null) {
            return safeRequested;
        }
        const safeCeiling = this.NormalizeLevel(ceilingLevel, 'Disabled');
        return this.RankOf(safeRequested) <= this.RankOf(safeCeiling)
            ? safeRequested
            : safeCeiling;
    }

    /**
     * Classifies a browser or desktop verb name as `'read'`, `'highlight'`, or `'mutating'`.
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
     * Returns `true` when the given verb mutates browser DOM, navigation, or OS desktop state.
     */
    public static IsMutatingVerb(verbName: string): boolean {
        return this.GetVerbCategory(verbName) === 'mutating';
    }

    /**
     * Resolves the effective {@link SupportPermissionLevel} given brand defaults, user toggle
     * preference, and any non-overridable organization/MDM ceiling.
     */
    public static Resolve(input: SupportPermissionCascadeInput): SupportPermissionResolution {
        const hasUserLevel = input.UserRequestedLevel !== undefined && input.UserRequestedLevel !== null;
        const hasBrandLevel = input.BrandDefaultLevel !== undefined && input.BrandDefaultLevel !== null;
        const requested: SupportPermissionLevel = hasUserLevel
            ? this.NormalizeLevel(input.UserRequestedLevel, 'Disabled')
            : hasBrandLevel
              ? this.NormalizeLevel(input.BrandDefaultLevel, 'Disabled')
              : 'ActSupervised';
        const hasCeiling = input.EnterpriseCeiling !== undefined && input.EnterpriseCeiling !== null;
        const ceiling: SupportPermissionLevel | null = hasCeiling
            ? this.NormalizeLevel(input.EnterpriseCeiling, 'Disabled')
            : null;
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
        const safeLevel = this.NormalizeLevel(effectiveLevel, 'Disabled');
        const safeCeiling =
            options?.EnterpriseCeiling !== undefined && options.EnterpriseCeiling !== null
                ? this.NormalizeLevel(options.EnterpriseCeiling, 'Disabled')
                : null;
        const enforcedLevel = this.ClampToCeiling(safeLevel, safeCeiling);
        const category = this.GetVerbCategory(verbName);

        return evaluateVerbForEnforcedLevel(verbName, enforcedLevel, category, options?.ApprovedByUser === true);
    }
}

function evaluateVerbForEnforcedLevel(
    verbName: string,
    enforcedLevel: SupportPermissionLevel,
    category: SupportPermissionVerbCategory,
    approvedByUser: boolean
): SupportPermissionVerbDecision {
    switch (enforcedLevel) {
        case 'Disabled':
            return {
                Allowed: false,
                Category: category,
                EffectiveLevel: enforcedLevel,
                ErrorCode: 'support_permission_disabled',
                Reason: `Verb "${verbName}" refused: SupportPermissionLadder is Disabled by policy.`,
            };
        case 'SeeOnly':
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
        case 'CoBrowseHighlight':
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
        case 'ActWithApproval':
            if (category === 'mutating' && !approvedByUser) {
                return {
                    Allowed: false,
                    Category: category,
                    EffectiveLevel: enforcedLevel,
                    ErrorCode: 'approval_required',
                    Reason: `Verb "${verbName}" requires explicit user approval in ActWithApproval mode.`,
                };
            }
            return { Allowed: true, Category: category, EffectiveLevel: enforcedLevel };
        case 'ActSupervised':
            return { Allowed: true, Category: category, EffectiveLevel: enforcedLevel };
        default:
            return {
                Allowed: false,
                Category: category,
                EffectiveLevel: 'Disabled',
                ErrorCode: 'support_permission_disabled',
                Reason: `Verb "${verbName}" refused: unrecognized support permission level.`,
            };
    }
}
