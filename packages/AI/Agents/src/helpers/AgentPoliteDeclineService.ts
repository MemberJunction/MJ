/**
 * @fileoverview RFC 3834 Fixed-Template Polite Decline Service for Agent Inboxes.
 *
 * Hard security & anti-backscatter invariants:
 * 1. Fixed template ONLY — NEVER model-generated, NEVER echoes attacker-controlled subject/body prose,
 *    and NEVER discloses what the agent can do or private owner details.
 * 2. Sent ONLY when `Mode === 'PoliteDecline'` (under `'None'`, zero replies are ever sent).
 * 3. Sent ONLY to DKIM/SPF/DMARC authenticated senders (`SenderAuthVerified === true`) so forged
 *    addresses never receive backscatter spam.
 * 4. NEVER sent to automated mail: bounces (`Return-Path: <>`), auto-replies (`Auto-Submitted` != `'no'`),
 *    newsletters/mailing lists (`List-Unsubscribe`, `List-Id`, `Precedence: bulk|junk|list|auto_reply`),
 *    `X-Autoreply` / `X-Autorespond` / `X-Auto-Response-Suppress`, system senders (`noreply@`,
 *    `no-reply@`, `mailer-daemon@`, `postmaster@`), or the agent's own address.
 * 5. Enforces at most ONE polite decline per sender per UTC 24-hour window via the durable,
 *    multi-pod `AgentChannelSafetyGuard.TryClaimDailyPoliteDecline` ledger.
 *
 * @module @memberjunction/ai-agents
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { AgentChannelSafetyGuard } from '../AgentChannelSafetyGuard';

export type UnmatchedExternalReplyMode = 'None' | 'PoliteDecline';

/** Fixed non-leaking RFC 3834 polite decline subject (zero echoed untrusted prose). */
export const POLITE_DECLINE_FIXED_SUBJECT = 'Automated response';

/** Fixed non-leaking RFC 3834 polite decline plain-text body (never model-generated). */
export const POLITE_DECLINE_FIXED_BODY =
    'Thank you for your message. This assistant is not configured to handle requests from external senders, and your message has not been acted on.';

const AUTOMATED_PRECEDENCE_VALUES = new Set(['bulk', 'junk', 'list', 'auto_reply', 'auto-reply']);
const AUTOMATED_LOCAL_PART_PATTERNS: ReadonlyArray<RegExp> = [
    /^no[-_.]?reply$/i,
    /^do[-_.]?not[-_.]?reply$/i,
    /^mailer[-_.]?daemon$/i,
    /^postmaster$/i,
    /^bounces?$/i,
    /^autoresponder$/i,
];

export interface PoliteDeclineEligibilityInput {
    readonly Mode: UnmatchedExternalReplyMode;
    readonly SenderAddress: string | null | undefined;
    readonly AgentEmailAddress: string | null | undefined;
    readonly SenderAuthVerified: boolean;
    readonly LoopSuppressed?: boolean;
    readonly InboundHeaders?: Readonly<Record<string, string | null | undefined>> | null;
}

export interface PoliteDeclineEligibilityResult {
    readonly Eligible: boolean;
    readonly NormalizedSenderAddress?: string;
    readonly SkipReason?:
        | 'mode_none'
        | 'unauthenticated_sender'
        | 'invalid_sender'
        | 'self_sender'
        | 'loop_suppressed'
        | 'automated_header'
        | 'automated_sender_address';
}

function normalizeEmail(raw: string | null | undefined): string {
    const trimmed = (raw ?? '').trim().toLowerCase();
    const angle = trimmed.match(/<([^<>\s]+@[^<>\s]+)>/);
    const addr = (angle ? angle[1] : trimmed).trim();
    const atIdx = addr.indexOf('@');
    if (atIdx <= 0 || atIdx === addr.length - 1 || addr.includes(' ')) {
        return '';
    }
    return addr;
}

function getHeaderCI(
    headers: Readonly<Record<string, string | null | undefined>> | null | undefined,
    name: string,
): string | null {
    if (!headers) return null;
    const target = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === target && typeof v === 'string') {
            return v.trim();
        }
    }
    return null;
}

/**
 * Deterministic pre-claim check verifying RFC 3834 & anti-backscatter rules before touching the DB ledger.
 */
export function EvaluatePoliteDeclineEligibility(
    input: PoliteDeclineEligibilityInput,
): PoliteDeclineEligibilityResult {
    if (input.Mode !== 'PoliteDecline') {
        return { Eligible: false, SkipReason: 'mode_none' };
    }
    if (!input.SenderAuthVerified) {
        return { Eligible: false, SkipReason: 'unauthenticated_sender' };
    }
    if (input.LoopSuppressed) {
        return { Eligible: false, SkipReason: 'loop_suppressed' };
    }

    const sender = normalizeEmail(input.SenderAddress);
    if (!sender) {
        return { Eligible: false, SkipReason: 'invalid_sender' };
    }
    const agentAddr = normalizeEmail(input.AgentEmailAddress);
    if (agentAddr && sender === agentAddr) {
        return { Eligible: false, SkipReason: 'self_sender' };
    }

    const localPart = sender.slice(0, sender.indexOf('@'));
    if (AUTOMATED_LOCAL_PART_PATTERNS.some((re) => re.test(localPart))) {
        return { Eligible: false, SkipReason: 'automated_sender_address' };
    }

    const headers = input.InboundHeaders;
    if (headers) {
        const returnPath = getHeaderCI(headers, 'Return-Path');
        if (returnPath === '<>' || returnPath === '') {
            return { Eligible: false, SkipReason: 'automated_header' };
        }
        const autoSubmitted = getHeaderCI(headers, 'Auto-Submitted');
        if (autoSubmitted && autoSubmitted.toLowerCase() !== 'no') {
            return { Eligible: false, SkipReason: 'automated_header' };
        }
        const precedence = getHeaderCI(headers, 'Precedence');
        if (precedence && AUTOMATED_PRECEDENCE_VALUES.has(precedence.toLowerCase())) {
            return { Eligible: false, SkipReason: 'automated_header' };
        }
        if (
            getHeaderCI(headers, 'List-Unsubscribe') ||
            getHeaderCI(headers, 'List-Id') ||
            getHeaderCI(headers, 'X-Autoreply') ||
            getHeaderCI(headers, 'X-Autorespond') ||
            getHeaderCI(headers, 'X-Auto-Response-Suppress') ||
            getHeaderCI(headers, 'X-MJ-Agent-Origin')
        ) {
            return { Eligible: false, SkipReason: 'automated_header' };
        }
    }

    return { Eligible: true, NormalizedSenderAddress: sender };
}

/**
 * Builds RFC 3834 compliant outbound headers for a fixed-template Polite Decline email.
 */
export function BuildPoliteDeclineHeaders(params: {
    InboundInternetMessageID?: string | null;
    InboundReferences?: string | null;
    AgentOriginHeaderValue?: string | null;
}): Record<string, string> {
    const headers: Record<string, string> = {
        'Auto-Submitted': 'auto-replied',
        'X-Auto-Response-Suppress': 'All',
        Precedence: 'auto_reply',
    };
    const msgId = (params.InboundInternetMessageID ?? '').trim();
    if (msgId) {
        headers['In-Reply-To'] = msgId;
        const refs = (params.InboundReferences ?? '').trim();
        headers['References'] = refs ? `${refs} ${msgId}` : msgId;
    }
    const origin = (params.AgentOriginHeaderValue ?? '').trim();
    if (origin) {
        headers['X-MJ-Agent-Origin'] = origin;
    }
    return headers;
}

export interface PoliteDeclineDispatchPayload {
    readonly ToAddress: string;
    readonly FromAddress: string;
    readonly Subject: string;
    readonly BodyPlainText: string;
    readonly Headers: Record<string, string>;
}

export interface ExecutePoliteDeclineInput extends PoliteDeclineEligibilityInput {
    readonly Provider: IMetadataProvider;
    readonly ContextUser: UserInfo;
    readonly AgentID: string;
    readonly OwnerUserID: string;
    readonly ChannelKey?: string;
    readonly InboundInternetMessageID?: string | null;
    readonly InboundReferences?: string | null;
    readonly AgentOriginHeaderValue?: string | null;
    readonly Now?: Date;
    readonly SafetyGuard?: AgentChannelSafetyGuard;
    readonly SendDecline: (payload: PoliteDeclineDispatchPayload) => Promise<void>;
}

export interface ExecutePoliteDeclineResult {
    readonly Sent: boolean;
    readonly Reason: string;
}

/**
 * Evaluates RFC 3834 eligibility, atomically claims the durable 1/day/sender DB slot via
 * `AgentChannelSafetyGuard.TryClaimDailyPoliteDecline`, and dispatches the fixed template.
 */
export async function ExecutePoliteDeclineIfEligible(
    input: ExecutePoliteDeclineInput,
): Promise<ExecutePoliteDeclineResult> {
    const eligibility = EvaluatePoliteDeclineEligibility(input);
    if (!eligibility.Eligible || !eligibility.NormalizedSenderAddress) {
        return { Sent: false, Reason: eligibility.SkipReason ?? 'ineligible' };
    }

    const fromAddress = normalizeEmail(input.AgentEmailAddress);
    if (!fromAddress) {
        return { Sent: false, Reason: 'missing_agent_address' };
    }

    const guard = input.SafetyGuard ?? new AgentChannelSafetyGuard();
    const claimed = await guard.TryClaimDailyPoliteDecline({
        Provider: input.Provider,
        ContextUser: input.ContextUser,
        AgentID: input.AgentID,
        OwnerUserID: input.OwnerUserID,
        ChannelKey: input.ChannelKey ?? 'Email',
        SenderKey: eligibility.NormalizedSenderAddress,
        Now: input.Now,
    });
    if (!claimed) {
        return { Sent: false, Reason: 'daily_polite_decline_cap_reached' };
    }

    const headers = BuildPoliteDeclineHeaders({
        InboundInternetMessageID: input.InboundInternetMessageID,
        InboundReferences: input.InboundReferences,
        AgentOriginHeaderValue: input.AgentOriginHeaderValue,
    });

    await input.SendDecline({
        ToAddress: eligibility.NormalizedSenderAddress,
        FromAddress: fromAddress,
        Subject: POLITE_DECLINE_FIXED_SUBJECT,
        BodyPlainText: POLITE_DECLINE_FIXED_BODY,
        Headers: headers,
    });

    return { Sent: true, Reason: 'sent_fixed_polite_decline' };
}
