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
 * Maximum character length retained for playbook/step/action identifier metadata in supervisor hooks.
 * Prevents oversized identifier strings from crossing the supervisor boundary.
 */
const MAX_SUPERVISOR_ID_CHARS = 200;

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
    /** Strictly sanitized verb parameter metadata (never contains raw DOM, HTML, selector strings, input values, or pixel buffers). */
    SanitizedMetadata: {
        TargetUrlHostname?: string;
        HasSelector?: boolean;
        HasElementIndex?: boolean;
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
 * non-secret structural presence indicators, and active security policy — zero raw DOM nodes,
 * zero HTML, zero selector contents, zero plaintext form values, and zero screenshot/pixel buffers.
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
    PlaybookStepMetadata?: {
        NavigateUrl?: string;
        ActionKind?: string;
        HasSelector?: boolean;
        HasInputValue?: boolean;
        InputValueLength?: number;
    };
}): PreActSupervisorContext {
    const isMutating = SupportPermissionLadder.IsMutatingVerb(params.Verb);
    const stepMeta = params.PlaybookStepMetadata;
    const hasSelector =
        (typeof params.Args['selector'] === 'string' && params.Args['selector'].trim().length > 0) ||
        stepMeta?.HasSelector === true;
    const hasElementIndex =
        typeof params.Args['index'] === 'number' && Number.isFinite(params.Args['index']);
    const targetHostname =
        extractHostnameSafe(params.Args['url']) ??
        extractHostnameSafe(stepMeta?.NavigateUrl) ??
        extractHostnameSafe(params.ActiveTabUrl);
    const rawValue = typeof params.Args['value'] === 'string' ? params.Args['value'] : undefined;
    const hasInputValue = rawValue !== undefined || stepMeta?.HasInputValue === true;
    const inputValueLength =
        rawValue !== undefined
            ? rawValue.length
            : typeof stepMeta?.InputValueLength === 'number'
              ? stepMeta.InputValueLength
              : undefined;
    const playbookId =
        typeof params.Args['playbookId'] === 'string'
            ? params.Args['playbookId'].slice(0, MAX_SUPERVISOR_ID_CHARS)
            : undefined;
    const stepId =
        typeof params.Args['stepId'] === 'string'
            ? params.Args['stepId'].slice(0, MAX_SUPERVISOR_ID_CHARS)
            : undefined;
    const rawActionKind =
        typeof params.Args['actionKind'] === 'string'
            ? params.Args['actionKind']
            : stepMeta?.ActionKind;
    const actionKind =
        typeof rawActionKind === 'string'
            ? rawActionKind.slice(0, MAX_SUPERVISOR_ID_CHARS)
            : undefined;

    const sanitizedMetadata: PreActSupervisorContext['SanitizedMetadata'] = {};
    if (targetHostname !== undefined) {
        sanitizedMetadata.TargetUrlHostname = targetHostname;
    }
    if (hasSelector) {
        sanitizedMetadata.HasSelector = true;
    }
    if (hasElementIndex) {
        sanitizedMetadata.HasElementIndex = true;
    }
    if (hasInputValue) {
        sanitizedMetadata.HasInputValue = true;
        if (inputValueLength !== undefined) {
            sanitizedMetadata.InputValueLength = inputValueLength;
        }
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
    if (hasElementIndex) {
        targetParts.push('target=indexed-element');
    } else if (hasSelector) {
        targetParts.push('target=selector');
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
