/**
 * @fileoverview Zero-DOM, Zero-Pixel `PreActSupervisorHook` contract and metadata sanitizer
 * for `LocalBrowserChannel.ApplyVerb`.
 *
 * Ensures that pre-action supervisor hooks receive ONLY sanitized intent, policy, and verb metadata
 * — NEVER raw DOM nodes, HTML strings, `VisibleTextExcerpt`, input values, or base64 screenshot/pixel
 * buffers.
 *
 * @module @memberjunction/browser-extension-core
 */

import type { JSONObject } from '@memberjunction/ai';
import type { RealtimeChannelActor, RealtimeChannelExposure } from '@memberjunction/ai-core-plus';
import type {
    ConcreteBrowserControlBackend,
    ExtensionRunPrivacyMode,
    SupportPermissionLevel,
} from '../types/extension-types.js';
import { SupportPermissionLadder } from './SupportPermissionLadder.js';

/**
 * Maximum character length retained for sanitized selector metadata in supervisor hooks.
 * Prevents oversized selector strings or embedded payloads from crossing the supervisor boundary.
 */
const MAX_SUPERVISOR_SELECTOR_CHARS = 200;

/**
 * Strictly zero-DOM, zero-HTML, zero-pixel metadata passed to {@link PreActSupervisorHook}.
 */
export interface PreActSupervisorContext {
    /** Channel verb name being invoked (e.g. `'ClickElement'`, `'FillInput'`, `'Navigate'`). */
    Verb: string;
    /** Actor invoking the verb (`'agent'` or `'user'`). */
    Actor: RealtimeChannelActor;
    /** True when the verb mutates browser/DOM/navigation state. */
    IsMutating: boolean;
    /** Human-readable intent summary constructed strictly from verb and non-sensitive target metadata. */
    IntentSummary: string;
    /** Strictly sanitized verb parameter metadata (never contains raw DOM, HTML, input values, or pixel buffers). */
    SanitizedMetadata: {
        TargetUrlHostname?: string;
        Selector?: string;
        ElementIndex?: number;
        HasInputValue?: boolean;
        InputValueLength?: number;
        PlaybookId?: string;
        StepId?: string;
        ActionKind?: string;
    };
    /** Active runtime security policy state at invocation time. */
    Policy: {
        SupportPermissionLevel: SupportPermissionLevel;
        Exposure: RealtimeChannelExposure;
        ActiveBackend: ConcreteBrowserControlBackend;
        IsAuthOrMfaScreen: boolean;
        TenantOrganizationID: string | null;
        RunPrivacyMode: ExtensionRunPrivacyMode;
    };
    /** ISO-8601 timestamp when the supervisor hook was invoked. */
    TimestampIso: string;
}

/**
 * Decision returned by a {@link PreActSupervisorHook}.
 */
export interface PreActSupervisorDecision {
    /** When `false`, aborts verb execution before reaching the browser control adapter. */
    Allow: boolean;
    /** Optional machine-readable error code when denied (defaults to `'supervisor_denied'`). */
    ErrorCode?: string;
    /** Optional human- and model-readable explanation when denied. */
    Reason?: string;
}

/**
 * Synchronous or asynchronous supervisor hook invoked by `LocalBrowserChannel.ApplyVerb`
 * prior to browser adapter execution. Receives strictly zero-DOM, zero-pixel metadata.
 */
export type PreActSupervisorHook = (
    context: PreActSupervisorContext
) => PreActSupervisorDecision | Promise<PreActSupervisorDecision>;

function sanitizeSelectorForSupervisor(raw: unknown): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    // Strip angle brackets so HTML/markup fragments can never cross the supervisor boundary.
    const cleaned = raw.replace(/[<>]/g, '').trim();
    if (!cleaned) {
        return undefined;
    }
    return cleaned.slice(0, MAX_SUPERVISOR_SELECTOR_CHARS);
}

function extractHostnameSafe(rawUrl: unknown): string | undefined {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        return undefined;
    }
    try {
        return new URL(rawUrl.trim()).hostname.toLowerCase() || undefined;
    } catch {
        return undefined;
    }
}

/**
 * Builds a strictly sanitized {@link PreActSupervisorContext} containing ONLY verb intent,
 * non-secret structural target metadata, and active security policy — zero raw DOM nodes,
 * zero HTML, zero plaintext form values, and zero screenshot/pixel buffers.
 */
export function BuildPreActSupervisorContext(params: {
    Verb: string;
    Args: JSONObject;
    Actor: RealtimeChannelActor;
    SupportPermissionLevel: SupportPermissionLevel;
    Exposure: RealtimeChannelExposure;
    ActiveBackend: ConcreteBrowserControlBackend;
    IsAuthOrMfaScreen: boolean;
    TenantOrganizationID: string | null;
    RunPrivacyMode: ExtensionRunPrivacyMode;
    ActiveTabUrl?: string;
}): PreActSupervisorContext {
    const isMutating = SupportPermissionLadder.IsMutatingVerb(params.Verb);
    const selector = sanitizeSelectorForSupervisor(params.Args['selector']);
    const elementIndex = typeof params.Args['index'] === 'number' ? params.Args['index'] : undefined;
    const targetHostname =
        extractHostnameSafe(params.Args['url']) ?? extractHostnameSafe(params.ActiveTabUrl);
    const rawValue = typeof params.Args['value'] === 'string' ? params.Args['value'] : undefined;
    const playbookId =
        typeof params.Args['playbookId'] === 'string'
            ? params.Args['playbookId'].slice(0, MAX_SUPERVISOR_SELECTOR_CHARS)
            : undefined;
    const stepId =
        typeof params.Args['stepId'] === 'string'
            ? params.Args['stepId'].slice(0, MAX_SUPERVISOR_SELECTOR_CHARS)
            : undefined;
    const actionKind =
        typeof params.Args['actionKind'] === 'string'
            ? params.Args['actionKind'].slice(0, MAX_SUPERVISOR_SELECTOR_CHARS)
            : undefined;

    const sanitizedMetadata: PreActSupervisorContext['SanitizedMetadata'] = {};
    if (targetHostname !== undefined) {
        sanitizedMetadata.TargetUrlHostname = targetHostname;
    }
    if (selector !== undefined) {
        sanitizedMetadata.Selector = selector;
    }
    if (elementIndex !== undefined) {
        sanitizedMetadata.ElementIndex = elementIndex;
    }
    if (rawValue !== undefined) {
        sanitizedMetadata.HasInputValue = true;
        sanitizedMetadata.InputValueLength = rawValue.length;
    }
    if (playbookId !== undefined) {
        sanitizedMetadata.PlaybookId = playbookId;
    }
    if (stepId !== undefined) {
        sanitizedMetadata.StepId = stepId;
    }
    if (actionKind !== undefined) {
        sanitizedMetadata.ActionKind = actionKind;
    }

    const targetParts: string[] = [];
    if (targetHostname) {
        targetParts.push(`host=${targetHostname}`);
    }
    if (elementIndex !== undefined) {
        targetParts.push(`index=${elementIndex}`);
    } else if (selector) {
        targetParts.push(`selector=${selector}`);
    }
    if (playbookId && stepId) {
        targetParts.push(`playbook=${playbookId}/${stepId}`);
    }

    const intentSummary =
        targetParts.length > 0
            ? `${params.Actor} invoked ${params.Verb} (${targetParts.join(', ')})`
            : `${params.Actor} invoked ${params.Verb}`;

    return {
        Verb: params.Verb,
        Actor: params.Actor,
        IsMutating: isMutating,
        IntentSummary: intentSummary,
        SanitizedMetadata: sanitizedMetadata,
        Policy: {
            SupportPermissionLevel: params.SupportPermissionLevel,
            Exposure: params.Exposure,
            ActiveBackend: params.ActiveBackend,
            IsAuthOrMfaScreen: params.IsAuthOrMfaScreen,
            TenantOrganizationID: params.TenantOrganizationID,
            RunPrivacyMode: params.RunPrivacyMode,
        },
        TimestampIso: new Date().toISOString(),
    };
}
