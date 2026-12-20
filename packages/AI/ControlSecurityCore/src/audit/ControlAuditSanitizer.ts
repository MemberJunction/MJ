/**
 * @fileoverview Redacted, immutable audit log builder for desktop and browser control actions.
 *
 * Guarantees that raw typed text, passwords, OTP codes, and sensitive window titles never
 * enter audit records.
 *
 * @module @memberjunction/ai-control-security-core
 */

import type {
    ControlAuditLogEntry,
    ControlAuditOutcome,
    SupportPermissionLevel,
} from '../types/control-security-types.js';
import { REDACTED_SENTINEL, SensitiveTargetGuard } from '../guard/SensitiveTargetGuard.js';

const MAX_AUDIT_SUMMARY_CHARS = 240; // Caps audit summary strings so logs stay bounded and scannable
const MAX_AUDIT_TITLE_CHARS = 140; // Caps recorded window titles in audit entries

const TEXT_ENTRY_VERBS: ReadonlySet<string> = new Set([
    'typetext',
    'type',
    'fillinput',
    'fill',
]);

/** Input payload passed to {@link CreateSanitizedControlAuditEntry}. */
export interface CreateControlAuditEntryInput {
    readonly AuditId: string;
    readonly SessionId: string;
    readonly LeaseId: string | null;
    readonly Actor: string;
    readonly ActorKind: 'agent' | 'operator' | 'user' | 'system';
    readonly PermissionTier: SupportPermissionLevel;
    readonly ActionVerb: string;
    readonly ActionSummary?: string;
    /** Raw input text (NEVER persisted — used only to compute character length). */
    readonly TypedTextLength?: number;
    readonly TargetApp?: string;
    readonly TargetWindowTitle?: string;
    readonly TargetHostname?: string;
    readonly Outcome: ControlAuditOutcome;
    readonly ErrorCode?: string;
    readonly Reason?: string;
    readonly TimestampIso?: string;
    readonly Metadata?: Readonly<Record<string, string | number | boolean>>;
}

/**
 * Constructs a frozen, zero-secret {@link ControlAuditLogEntry}, redacting any raw text-entry
 * payload, sensitive metadata keys, or sensitive window titles via {@link SensitiveTargetGuard}.
 */
export function CreateSanitizedControlAuditEntry(
    input: CreateControlAuditEntryInput,
    guard: SensitiveTargetGuard = new SensitiveTargetGuard()
): ControlAuditLogEntry {
    const verbLower = (input.ActionVerb ?? '').trim().toLowerCase();
    const isTextEntryVerb = TEXT_ENTRY_VERBS.has(verbLower);

    const safeSummary = buildSafeActionSummary(input, isTextEntryVerb);
    const safeWindowTitle = sanitizeWindowTitle(input.TargetWindowTitle, input.TargetApp, guard);
    const safeMetadata = sanitizeAuditMetadata(input.Metadata);

    const entry: ControlAuditLogEntry = {
        AuditId: input.AuditId,
        SessionId: input.SessionId,
        LeaseId: input.LeaseId,
        Actor: input.Actor,
        ActorKind: input.ActorKind,
        PermissionTier: input.PermissionTier,
        ActionVerb: input.ActionVerb,
        ActionSummary: safeSummary,
        ...(input.TargetApp ? { TargetApp: input.TargetApp.slice(0, MAX_AUDIT_TITLE_CHARS) } : {}),
        ...(safeWindowTitle ? { TargetWindowTitle: safeWindowTitle } : {}),
        ...(input.TargetHostname ? { TargetHostname: input.TargetHostname } : {}),
        Outcome: input.Outcome,
        ...(input.ErrorCode ? { ErrorCode: input.ErrorCode } : {}),
        ...(input.Reason ? { Reason: redactInlineSecrets(input.Reason).slice(0, MAX_AUDIT_SUMMARY_CHARS) } : {}),
        TimestampIso: input.TimestampIso ?? new Date().toISOString(),
        ...(safeMetadata ? { Metadata: safeMetadata } : {}),
    };

    return Object.freeze(entry);
}


const DATA_URI_REDACT_PATTERN = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi;
const URL_QUERY_REDACT_PATTERN = /(https?:\/\/[^\s?#]+)\?[^\s#]+/gi;
const INLINE_SECRET_KV_PATTERN = /\b(password|passcode|secret|token|apikey|api_key|authorization|bearer|otp|cvv|ssn)\s*[:=]\s*[^\s,;]+/gi;

function redactInlineSecrets(raw: string): string {
    return raw
        .replace(DATA_URI_REDACT_PATTERN, () => REDACTED_SENTINEL)
        .replace(URL_QUERY_REDACT_PATTERN, (_match: string, baseUrl: string) => `${baseUrl}?${REDACTED_SENTINEL}`)
        .replace(INLINE_SECRET_KV_PATTERN, (_match: string, key: string) => `${key}=${REDACTED_SENTINEL}`);
}

function buildSafeActionSummary(
    input: CreateControlAuditEntryInput,
    isTextEntryVerb: boolean
): string {
    if (isTextEntryVerb) {
        const len =
            typeof input.TypedTextLength === 'number' && Number.isFinite(input.TypedTextLength) && input.TypedTextLength >= 0
                ? Math.floor(input.TypedTextLength)
                : 0;
        return input.Outcome === 'blocked'
            ? `${input.ActionVerb} blocked (${REDACTED_SENTINEL})`
            : `${input.ActionVerb} (${REDACTED_SENTINEL}, ${len} chars)`;
    }
    const raw = (input.ActionSummary ?? `${input.ActionVerb} (${input.Outcome})`).trim();
    return redactInlineSecrets(raw).slice(0, MAX_AUDIT_SUMMARY_CHARS);
}

function sanitizeWindowTitle(
    title: string | undefined,
    appName: string | undefined,
    guard: SensitiveTargetGuard
): string | undefined {
    if (!title) {
        return undefined;
    }
    const evalResult = guard.EvaluateTarget({
        AppName: appName,
        WindowTitle: title,
    });
    if (evalResult.Blocked) {
        return `[Redacted Sensitive Window ${REDACTED_SENTINEL}]`;
    }
    return title.trim().slice(0, MAX_AUDIT_TITLE_CHARS);
}

const FORBIDDEN_METADATA_KEY_PATTERN = /(password|passcode|secret|token|text|value|keystroke|credential|otp|cvv|ssn)/i;

function sanitizeAuditMetadata(
    raw: Readonly<Record<string, string | number | boolean>> | undefined
): Readonly<Record<string, string | number | boolean>> | undefined {
    if (!raw) {
        return undefined;
    }
    const cleaned: Record<string, string | number | boolean> = {};
    let count = 0;
    for (const [key, val] of Object.entries(raw)) {
        if (FORBIDDEN_METADATA_KEY_PATTERN.test(key)) {
            cleaned[key] = REDACTED_SENTINEL;
        } else {
            cleaned[key] = val;
        }
        count += 1;
    }
    return count > 0 ? Object.freeze(cleaned) : undefined;
}
