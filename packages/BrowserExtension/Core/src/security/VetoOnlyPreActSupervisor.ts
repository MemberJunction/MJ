/**
 * @fileoverview Veto-only `PreActSupervisorHook` adapter wrapping
 * {@link EvaluateVetoOnlySafety} from `@memberjunction/computer-use`.
 *
 * Enforces strict veto-only asymmetry for Browser Extension actions:
 * - If an upstream `BaseHook` denies execution, that denial is returned immediately.
 * - May downgrade `Allow: true -> Allow: false` when deterministic risky-dialog
 *   detection, prompt-injection detection, or an optional local on-device LLM
 *   `SecondOpinion` flags risk — with zero cloud egress.
 *
 * @module @memberjunction/browser-extension-core
 */

import { EvaluateVetoOnlySafety, type VetoOnlySafetyOptions } from '@memberjunction/computer-use/safety';
import type {
    PreActSupervisorContext,
    PreActSupervisorDecision,
    PreActSupervisorHook,
} from './PreActSupervisorHook.js';

/** Optional local-only dialog/target enrichment provided by the extension host before invoking the veto gate. */
export interface LocalVetoContextSupplement {
    /** Visible label of the control being clicked/activated (on-device only, never sent to cloud). */
    TargetLabel?: string;
    /** Role of the target control (e.g. 'button', 'keypress'). */
    TargetRole?: string;
    /** Visible heading/body of an active modal or nearby context (on-device only). */
    DialogOrNearbyText?: string;
    /** Summary of the last few actions executed in the current session. */
    RecentActions?: readonly string[];
}

/** Options for {@link CreateVetoOnlyPreActSupervisorHook}. */
export interface VetoOnlyPreActSupervisorOptions {
    /** Optional upstream supervisor hook whose denials are NEVER overridden. */
    BaseHook?: PreActSupervisorHook;
    /** Optional local-only context supplier (e.g. from local DOM/dialog reader on-device). */
    GetLocalSupplement?: (context: PreActSupervisorContext) => LocalVetoContextSupplement | Promise<LocalVetoContextSupplement>;
    /** Safety gate configuration (optional local LLM + log-odds threshold). */
    SafetyOptions?: VetoOnlySafetyOptions;
}

/**
 * Create a {@link PreActSupervisorHook} backed by {@link EvaluateVetoOnlySafety}.
 * Strictly veto-only: can ONLY downgrade `Allow: true -> Allow: false` and
 * NEVER overrides an existing block.
 */
export function CreateVetoOnlyPreActSupervisorHook(
    options: VetoOnlyPreActSupervisorOptions = {}
): PreActSupervisorHook {
    return async (context: PreActSupervisorContext): Promise<PreActSupervisorDecision> => {
        const priorDecision: PreActSupervisorDecision = options.BaseHook
            ? await options.BaseHook(context)
            : { Allow: true };

        if (!priorDecision.Allow) {
            return priorDecision;
        }

        const supplement = options.GetLocalSupplement
            ? await options.GetLocalSupplement(context)
            : {};

        // RunPlaybookStep executes its inner ActionKind (e.g. ClickElement) directly without
        // re-entering PreActSupervisorHook, so propagate ActionKind into ActionSummary here
        // (strictly scoped to RunPlaybookStep so passive WaitForUserAction verbs stay unaffected).
        const playbookActionKind = context.Verb === 'RunPlaybookStep'
            ? context.SanitizedMetadata.ActionKind?.trim()
            : undefined;
        const actionSummary = playbookActionKind
            ? `${context.IntentSummary} [action=${playbookActionKind}]`
            : context.IntentSummary;

        const verdict = await EvaluateVetoOnlySafety(
            {
                PriorDecision: priorDecision,
                ActionSummary: actionSummary,
                TargetLabel: supplement.TargetLabel,
                TargetRole: supplement.TargetRole,
                DialogOrNearbyText: supplement.DialogOrNearbyText,
                RecentActions: supplement.RecentActions,
                IsMutating: context.IsMutating,
            },
            options.SafetyOptions
        );

        if (!verdict.Allow) {
            return {
                Allow: false,
                ErrorCode: verdict.ErrorCode ?? 'supervisor_veto_denied',
                Reason: verdict.Reason,
            };
        }

        return priorDecision;
    };
}
