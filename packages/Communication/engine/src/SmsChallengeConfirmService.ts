/**
 * @fileoverview Out-of-band SMS challenge-word confirmation service bound to `MJ: AI Agent Requests`.
 *
 * Security invariants:
 * - Challenge words are short, human-typable words from a curated dictionary, hashed with a
 *   per-challenge cryptographic salt (SHA-256) before persistence; plaintext is returned once at
 *   creation time for the outbound SMS prompt and never persisted in `ResponseData`.
 * - Every challenge is strictly bound to `(RequestForUserID, PhoneE164, BoundActionName, BoundActionParamsHash)`.
 * - Bare `"yes"` (without a challenge word) is strictly a no-op (`MISSING_WORD`) and NEVER approves.
 * - Hard 10-minute TTL ceiling (`MAX_SMS_CHALLENGE_TTL_MS`), strict expiry check (`now >= expiresAt`
 *   rejected; missing or malformed expiry fails closed; live SQL DB clock enforced at commit time),
 *   single-use atomic database CAS claim (`ExecuteSQL`) pinned to a single request ID across retries,
 *   and automatic invalidation (`Status = 'Canceled'`) after 3 wrong guesses.
 *
 * @module @memberjunction/communication-engine
 */

import * as crypto from 'node:crypto';
import {
    IMetadataProvider,
    LogError,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import { BaseSingleton, EscapeSQLString, IsValidUUID, UUIDSet } from '@memberjunction/global';
import { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { NormalizeInboundAddress } from './InboundCommsTypes.js';

/** Default SMS challenge expiry window: 10 minutes (bounds out-of-band SMS replay window). */
export const DEFAULT_SMS_CHALLENGE_TTL_MS = 10 * 60 * 1000;
/** Hard maximum SMS challenge expiry ceiling: 10 minutes (callers may not extend TTL beyond 10m). */
export const MAX_SMS_CHALLENGE_TTL_MS = 10 * 60 * 1000;

/** Default maximum wrong guesses before invalidating the pending challenge. */
export const DEFAULT_SMS_CHALLENGE_MAX_ATTEMPTS = 3;

/** Bounded CAS retry count when two concurrent workers update failed-attempt state on the same row. */
const MAX_CAS_RETRIES = 3;

/** Curated dictionary of easy-to-type, unambiguous lowercase English words for voice/SMS confirmation. */
const CHALLENGE_WORDS: ReadonlyArray<string> = [
    'maple', 'cedar', 'river', 'stone', 'amber', 'birch', 'coral', 'delta',
    'eagle', 'frost', 'grove', 'harbor', 'ivory', 'jasper', 'koala', 'lemon',
    'mango', 'north', 'olive', 'pearl', 'quartz', 'robin', 'sage', 'tiger',
    'umber', 'vivid', 'willow', 'zephyr', 'acorn', 'breeze', 'clover', 'dune',
    'ember', 'fern', 'glade', 'hazel', 'indigo', 'juniper', 'kelp', 'linden',
    'meadow', 'nectar', 'orchid', 'pebble', 'quill', 'redwood', 'spruce', 'topaz',
];

/** Persisted JSON envelope stored in `MJAIAgentRequestEntity.ResponseData`. */
export interface SmsChallengeEnvelope {
    Kind: 'sms_challenge_v1';
    PhoneE164: string;
    WordSalt: string;
    WordHash: string;
    BoundActionName: string;
    BoundActionParamsHash: string;
    BoundActionParams?: Record<string, unknown>;
    AttemptCount: number;
    MaxAttempts: number;
    ExpiresAtISO: string;
    ClaimedAtISO?: string;
    ClaimedMessageID?: string;
}

/** Input for creating a new pending SMS challenge bound to `MJ: AI Agent Requests`. */
export interface CreateSmsChallengeInput {
    AgentID: string;
    UserID: string;
    PhoneNumber: string;
    PromptText: string;
    BoundActionName: string;
    BoundActionParams: Record<string, unknown>;
    OriginatingAgentRunID?: string | null;
    /** Optional trailing metadata tag appended to `Request` (e.g., reply-binding digest). */
    RequestSuffix?: string | null;
    /** Optional structured metadata written to `Comments`. */
    Comments?: string | null;
    TTLMs?: number;
    MaxAttempts?: number;
    /** Optional deterministic word override for unit tests only. */
    ChallengeWordOverride?: string;
}

/** Result returned when a pending SMS challenge is created. */
export interface CreateSmsChallengeResult {
    Success: boolean;
    RequestID?: string;
    ChallengeWord?: string;
    ConfirmationPrompt?: string;
    ExpiresAt?: Date;
    ErrorMessage?: string;
}

/** Input for verifying an inbound SMS reply against a user's pending SMS challenge. */
export interface VerifySmsChallengeInput {
    UserID: string;
    FromPhone: string;
    MessageBody: string;
    ProviderMessageID?: string | null;
    /** Optional deterministic clock override for unit tests only. In production omit so live DB clock applies. */
    Now?: Date;
}

/** Structured outcome of evaluating an inbound SMS reply against pending challenges. */
export type SmsChallengeVerifyOutcome =
    | 'APPROVED'
    | 'MISSING_WORD'
    | 'WRONG_WORD'
    | 'INVALIDATED_MAX_ATTEMPTS'
    | 'EXPIRED'
    | 'NO_PENDING_CHALLENGE'
    | 'ALREADY_CLAIMED'
    | 'PERSISTENCE_ERROR';

/** Result returned by `VerifyAndClaimReply`. */
export interface VerifySmsChallengeResult {
    Success: boolean;
    Outcome: SmsChallengeVerifyOutcome;
    RequestID?: string;
    AgentID?: string;
    UserID?: string;
    BoundActionName?: string;
    BoundActionParamsHash?: string;
    BoundActionParams?: Record<string, unknown>;
    RemainingAttempts?: number;
    Message: string;
}

/** Parsed confirmation attempt from an inbound SMS body. */
export interface ParsedSmsChallengeReply {
    IsConfirmationAttempt: boolean;
    Word: string | null;
}

/** Minimal SQL-capable provider shape required for atomic cross-worker CAS updates. */
interface SqlCapableMetadataProvider extends IMetadataProvider {
    PlatformKey?: string;
    MJCoreSchemaName?: string;
    ExecuteSQL<T = Record<string, unknown>>(
        sql: string,
        parameters?: unknown[],
        options?: { isMutation?: boolean; description?: string },
        contextUser?: UserInfo
    ): Promise<T[]>;
}

function isSqlCapableProvider(provider: unknown): provider is SqlCapableMetadataProvider {
    return (
        typeof provider === 'object' &&
        provider !== null &&
        'ExecuteSQL' in provider &&
        typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function'
    );
}

/**
 * Parses an inbound SMS reply for `"yes <word>"` or bare `"yes"`.
 */
export function ParseSmsChallengeReply(body: string): ParsedSmsChallengeReply {
    const cleaned = (body ?? '').trim().replace(/[.!?,;:]+$/g, '').trim();
    if (!cleaned) {
        return { IsConfirmationAttempt: false, Word: null };
    }
    const tokens = cleaned.split(/\s+/);
    if (tokens.length === 0 || tokens[0].toLowerCase() !== 'yes') {
        return { IsConfirmationAttempt: false, Word: null };
    }
    if (tokens.length === 1) {
        return { IsConfirmationAttempt: true, Word: null };
    }
    if (tokens.length === 2) {
        const candidate = tokens[1].toLowerCase().replace(/[^a-z0-9]/g, '');
        return {
            IsConfirmationAttempt: true,
            Word: candidate.length > 0 ? candidate : null,
        };
    }
    return { IsConfirmationAttempt: false, Word: null };
}

/** Canonical stable JSON hash of bound action parameters. */
export function ComputeBoundActionParamsHash(params: Record<string, unknown>): string {
    const canonical = stableStringify(params);
    return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function stableStringify(value: unknown): string {
    if (value === null || value === undefined) return 'null';
    if (typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) {
        return `[${value.map((v) => stableStringify(v)).join(',')}]`;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`;
}

function hashChallengeWord(salt: string, word: string): string {
    return crypto
        .createHash('sha256')
        .update(`${salt}:${word.trim().toLowerCase()}`, 'utf8')
        .digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function selectChallengeWord(): string {
    const idx = crypto.randomInt(0, CHALLENGE_WORDS.length);
    return CHALLENGE_WORDS[idx];
}

function parseEnvelope(raw: string | null | undefined): SmsChallengeEnvelope | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as Partial<SmsChallengeEnvelope>;
        if (
            parsed.Kind === 'sms_challenge_v1' &&
            typeof parsed.PhoneE164 === 'string' &&
            typeof parsed.WordSalt === 'string' &&
            typeof parsed.WordHash === 'string' &&
            typeof parsed.BoundActionName === 'string' &&
            typeof parsed.BoundActionParamsHash === 'string' &&
            typeof parsed.ExpiresAtISO === 'string'
        ) {
            return {
                Kind: 'sms_challenge_v1',
                PhoneE164: parsed.PhoneE164,
                WordSalt: parsed.WordSalt,
                WordHash: parsed.WordHash,
                BoundActionName: parsed.BoundActionName,
                BoundActionParamsHash: parsed.BoundActionParamsHash,
                BoundActionParams: parsed.BoundActionParams,
                AttemptCount: typeof parsed.AttemptCount === 'number' ? parsed.AttemptCount : 0,
                MaxAttempts:
                    typeof parsed.MaxAttempts === 'number' && parsed.MaxAttempts > 0
                        ? parsed.MaxAttempts
                        : DEFAULT_SMS_CHALLENGE_MAX_ATTEMPTS,
                ExpiresAtISO: parsed.ExpiresAtISO,
                ClaimedAtISO: parsed.ClaimedAtISO,
                ClaimedMessageID: parsed.ClaimedMessageID,
            };
        }
    } catch {
        return null;
    }
    return null;
}

/**
 * Verifies that an approved `ResponseData` JSON string carries a claimed `sms_challenge_v1`
 * envelope cryptographically bound to the exact `expectedActionName` and `expectedActionParams`.
 */
export function VerifyApprovedSmsChallengeBinding(
    responseDataRaw: string | null | undefined,
    expectedActionName: string,
    expectedActionParams: Record<string, unknown>
): boolean {
    const env = parseEnvelope(responseDataRaw);
    if (!env || !env.ClaimedAtISO) {
        return false;
    }
    if (env.BoundActionName !== expectedActionName) {
        return false;
    }
    const expectedHash = ComputeBoundActionParamsHash(expectedActionParams);
    return timingSafeHexEqual(env.BoundActionParamsHash, expectedHash);
}

/**
 * Resolves effective expiry timestamp fail-closed. Both the DB `ExpiresAt` column and
 * `envelope.ExpiresAtISO` MUST be valid finite timestamps; if either is missing or invalid,
 * returns `null` (caller treats the challenge as expired/invalid).
 */
function resolveEffectiveExpiresAtMs(
    reqExpiresAt: Date | string | null | undefined,
    envelopeExpiresAtISO: string | null | undefined
): number | null {
    if (!reqExpiresAt || !envelopeExpiresAtISO) {
        return null;
    }
    const dbMs = reqExpiresAt instanceof Date ? reqExpiresAt.getTime() : Date.parse(reqExpiresAt);
    const envMs = Date.parse(envelopeExpiresAtISO);
    if (!Number.isFinite(dbMs) || !Number.isFinite(envMs)) {
        return null;
    }
    return Math.min(dbMs, envMs);
}

/**
 * Singleton service managing SMS challenge-word confirmations persisted on `MJ: AI Agent Requests`.
 */
export class SmsChallengeConfirmService extends BaseSingleton<SmsChallengeConfirmService> {
    public static get Instance(): SmsChallengeConfirmService {
        return super.getInstance<SmsChallengeConfirmService>();
    }

    /**
     * Creates a new pending `MJ: AI Agent Requests` row carrying a salted SHA-256 challenge word
     * bound to the user, phone number, action name, and parameter hash.
     */
    public async CreateChallenge(
        input: CreateSmsChallengeInput,
        provider: IMetadataProvider,
        contextUser: UserInfo
    ): Promise<CreateSmsChallengeResult> {
        if (!IsValidUUID(input.AgentID) || !IsValidUUID(input.UserID)) {
            return { Success: false, ErrorMessage: 'Valid AgentID and UserID are required.' };
        }
        const normalizedPhone = NormalizeInboundAddress('SMS', input.PhoneNumber);
        if (!normalizedPhone) {
            return { Success: false, ErrorMessage: 'A valid E.164 phone number is required.' };
        }

        const requestedTtlMs = input.TTLMs ?? DEFAULT_SMS_CHALLENGE_TTL_MS;
        if (!Number.isFinite(requestedTtlMs) || requestedTtlMs <= 0 || requestedTtlMs > MAX_SMS_CHALLENGE_TTL_MS) {
            return {
                Success: false,
                ErrorMessage: `SMS challenge TTLMs must be between 1 and ${MAX_SMS_CHALLENGE_TTL_MS} ms (10 minutes).`,
            };
        }

        const maxAttempts =
            typeof input.MaxAttempts === 'number' && input.MaxAttempts > 0
                ? Math.floor(input.MaxAttempts)
                : DEFAULT_SMS_CHALLENGE_MAX_ATTEMPTS;

        const word = (input.ChallengeWordOverride?.trim().toLowerCase() || selectChallengeWord()).replace(
            /[^a-z0-9]/g,
            ''
        );
        if (!word) {
            return { Success: false, ErrorMessage: 'Challenge word could not be generated.' };
        }

        const salt = crypto.randomBytes(16).toString('hex');
        const wordHash = hashChallengeWord(salt, word);
        const expiresAt = new Date(Date.now() + requestedTtlMs);
        const paramsHash = ComputeBoundActionParamsHash(input.BoundActionParams ?? {});

        const envelope: SmsChallengeEnvelope = {
            Kind: 'sms_challenge_v1',
            PhoneE164: normalizedPhone,
            WordSalt: salt,
            WordHash: wordHash,
            BoundActionName: input.BoundActionName,
            BoundActionParamsHash: paramsHash,
            BoundActionParams: input.BoundActionParams,
            AttemptCount: 0,
            MaxAttempts: maxAttempts,
            ExpiresAtISO: expiresAt.toISOString(),
        };

        const req = await provider.GetEntityObject<MJAIAgentRequestEntity>(
            'MJ: AI Agent Requests',
            contextUser
        );
        req.NewRecord();
        req.AgentID = input.AgentID;
        req.RequestForUserID = input.UserID;
        req.Status = 'Requested';
        req.Priority = 100;
        req.ExpiresAt = expiresAt;
        const basePrompt = `${input.PromptText}\nReply "yes ${word}" within ${Math.max(1, Math.round(requestedTtlMs / 60000))} minutes to confirm.`;
        req.Request = input.RequestSuffix ? `${basePrompt}\n${input.RequestSuffix}` : basePrompt;
        req.ResponseData = JSON.stringify(envelope);
        if (input.Comments) {
            req.Comments = input.Comments;
        }
        if (input.OriginatingAgentRunID && IsValidUUID(input.OriginatingAgentRunID)) {
            req.OriginatingAgentRunID = input.OriginatingAgentRunID;
        }

        const saved = await req.Save();
        if (!saved) {
            const errMsg = req.LatestResult?.CompleteMessage || req.LatestResult?.Message || 'unknown';
            LogError(`[SmsChallengeConfirmService] Failed to persist challenge request: ${errMsg}`);
            return { Success: false, ErrorMessage: `Failed to save SMS challenge request: ${errMsg}` };
        }

        return {
            Success: true,
            RequestID: req.ID,
            ChallengeWord: word,
            ConfirmationPrompt: `Reply "yes ${word}" to confirm.`,
            ExpiresAt: expiresAt,
        };
    }

    /**
     * Checks an inbound SMS from any phone number to determine whether it matches an active
     * pending SMS challenge request and handles it atomically before normal agent routing.
     */
    public async TryHandleInboundSmsReply(
        params: {
            FromPhone: string;
            MessageBody: string;
            ProviderMessageID?: string | null;
            Now?: Date;
        },
        provider: IMetadataProvider,
        contextUser: UserInfo
    ): Promise<VerifySmsChallengeResult | null> {
        const parsed = ParseSmsChallengeReply(params.MessageBody);
        if (!parsed.IsConfirmationAttempt) {
            return null;
        }
        const normalizedPhone = NormalizeInboundAddress('SMS', params.FromPhone);
        if (!normalizedPhone) {
            return null;
        }

        const rv = RunView.FromMetadataProvider(provider);
        const pendingRes = await rv.RunView<MJAIAgentRequestEntity>(
            {
                EntityName: 'MJ: AI Agent Requests',
                ExtraFilter: `Status='Requested' AND ResponseData LIKE '%"sms_challenge_v1"%'`,
                OrderBy: '__mj_CreatedAt DESC',
                ResultType: 'entity_object',
                BypassCache: true,
            },
            contextUser
        );
        if (!pendingRes.Success) {
            return {
                Success: false,
                Outcome: 'PERSISTENCE_ERROR',
                Message: `Failed to query pending SMS challenges: ${pendingRes.ErrorMessage ?? 'unknown'}`,
            };
        }

        const matchingRow = (pendingRes.Results ?? []).find((row) => {
            const env = parseEnvelope(row.ResponseData);
            return Boolean(env && env.PhoneE164 === normalizedPhone && row.RequestForUserID);
        });
        if (!matchingRow || !matchingRow.RequestForUserID) {
            return null;
        }

        return this.VerifyAndClaimReply(
            {
                UserID: matchingRow.RequestForUserID,
                FromPhone: normalizedPhone,
                MessageBody: params.MessageBody,
                ProviderMessageID: params.ProviderMessageID ?? null,
                Now: params.Now,
            },
            provider,
            contextUser
        );
    }

    /**
     * Verifies an inbound SMS reply against the user's latest pending SMS challenge bound to
     * `FromPhone`, using atomic database Compare-And-Swap (`ExecuteSQL`) pinned to the initially
     * selected request ID so concurrent workers can NEVER double-claim or drift across requests.
     */
    public async VerifyAndClaimReply(
        input: VerifySmsChallengeInput,
        provider: IMetadataProvider,
        contextUser: UserInfo
    ): Promise<VerifySmsChallengeResult> {
        if (!IsValidUUID(input.UserID)) {
            return {
                Success: false,
                Outcome: 'NO_PENDING_CHALLENGE',
                Message: 'Valid UserID is required.',
            };
        }

        const parsed = ParseSmsChallengeReply(input.MessageBody);
        if (!parsed.IsConfirmationAttempt) {
            return {
                Success: false,
                Outcome: 'NO_PENDING_CHALLENGE',
                Message: 'Message is not an SMS challenge confirmation reply.',
            };
        }

        // Bare "yes" MUST NOT approve or mutate any pending challenge.
        if (!parsed.Word) {
            return {
                Success: false,
                Outcome: 'MISSING_WORD',
                Message: 'Confirmation requires the challenge word (e.g., "yes <word>"). Bare "yes" performs no action.',
            };
        }

        const normalizedPhone = NormalizeInboundAddress('SMS', input.FromPhone);
        if (!normalizedPhone) {
            return {
                Success: false,
                Outcome: 'NO_PENDING_CHALLENGE',
                Message: 'Inbound phone number could not be normalized.',
            };
        }

        if (!isSqlCapableProvider(provider)) {
            return {
                Success: false,
                Outcome: 'PERSISTENCE_ERROR',
                Message: 'Atomic SMS challenge verification requires a SQL-capable provider with ExecuteSQL; refusing non-atomic claim.',
            };
        }

        const allowedUserIds = new UUIDSet([input.UserID]);
        let pinnedRequestId: string | null = null;

        for (let casAttempt = 0; casAttempt < MAX_CAS_RETRIES; casAttempt++) {
            const rv = RunView.FromMetadataProvider(provider);
            const filter = pinnedRequestId
                ? `ID='${EscapeSQLString(pinnedRequestId)}' AND RequestForUserID='${EscapeSQLString(input.UserID)}' AND Status='Requested'`
                : `RequestForUserID='${EscapeSQLString(input.UserID)}' AND Status='Requested'`;
            const pendingRes = await rv.RunView<MJAIAgentRequestEntity>(
                {
                    EntityName: 'MJ: AI Agent Requests',
                    ExtraFilter: filter,
                    OrderBy: '__mj_CreatedAt DESC',
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                contextUser
            );
            if (!pendingRes.Success) {
                return {
                    Success: false,
                    Outcome: 'PERSISTENCE_ERROR',
                    Message: `Failed to query pending challenges: ${pendingRes.ErrorMessage ?? 'unknown'}`,
                };
            }

            const candidates = (pendingRes.Results ?? [])
                .map((req) => ({ req, rawResponseData: req.ResponseData ?? '', env: parseEnvelope(req.ResponseData) }))
                .filter(
                    (entry): entry is { req: MJAIAgentRequestEntity; rawResponseData: string; env: SmsChallengeEnvelope } =>
                        entry.env !== null &&
                        entry.env.PhoneE164 === normalizedPhone &&
                        Boolean(entry.req.RequestForUserID && allowedUserIds.Has(entry.req.RequestForUserID))
                );

            if (candidates.length === 0) {
                return {
                    Success: false,
                    Outcome: pinnedRequestId ? 'ALREADY_CLAIMED' : 'NO_PENDING_CHALLENGE',
                    ...(pinnedRequestId ? { RequestID: pinnedRequestId } : {}),
                    Message: pinnedRequestId
                        ? 'SMS challenge was already claimed, expired, or canceled concurrently.'
                        : 'No pending SMS confirmation challenge exists for this user and phone number.',
                };
            }

            const { req, rawResponseData, env } = candidates[0];
            // Pin retries strictly to this request ID so a conflict NEVER drifts to an older request.
            if (!pinnedRequestId) {
                pinnedRequestId = req.ID;
            }

            // Capture fresh timestamp AFTER database read so delayed reads cannot commit post-expiry.
            const evalNow = input.Now ?? new Date();
            const evalNowIso = evalNow.toISOString();
            const evalNowMs = evalNow.getTime();

            if (env.ClaimedAtISO) {
                return {
                    Success: false,
                    Outcome: 'ALREADY_CLAIMED',
                    RequestID: req.ID,
                    Message: 'This SMS challenge has already been claimed.',
                };
            }

            const effectiveExpiresAtMs = resolveEffectiveExpiresAtMs(req.ExpiresAt, env.ExpiresAtISO);
            if (effectiveExpiresAtMs === null || evalNowMs >= effectiveExpiresAtMs) {
                const expireRes = await this.tryAtomicNonApprovalTransition(
                    provider,
                    {
                        RequestID: req.ID,
                        UserID: input.UserID,
                        ExpectedResponseData: rawResponseData,
                        NewStatus: 'Expired',
                        NewResponseData: rawResponseData,
                        Comments: 'SMS challenge expired or had invalid expiry metadata before confirmation.',
                    },
                    contextUser
                );
                if (expireRes.Result === 'error') {
                    return {
                        Success: false,
                        Outcome: 'PERSISTENCE_ERROR',
                        RequestID: req.ID,
                        Message: `Failed to persist expired SMS challenge state: ${expireRes.Detail ?? 'unknown'}`,
                    };
                }
                if (expireRes.Result === 'conflict') {
                    continue;
                }
                return {
                    Success: false,
                    Outcome: 'EXPIRED',
                    RequestID: req.ID,
                    Message: 'SMS challenge has expired. Request a new confirmation to proceed.',
                };
            }

            const candidateHash = hashChallengeWord(env.WordSalt, parsed.Word);
            if (!timingSafeHexEqual(candidateHash, env.WordHash)) {
                const nextAttempts = env.AttemptCount + 1;
                const nextEnvelope: SmsChallengeEnvelope = {
                    ...env,
                    AttemptCount: nextAttempts,
                };
                const exhausted = nextAttempts >= env.MaxAttempts;
                const updateRes = await this.tryAtomicNonApprovalTransition(
                    provider,
                    {
                        RequestID: req.ID,
                        UserID: input.UserID,
                        ExpectedResponseData: rawResponseData,
                        NewStatus: exhausted ? 'Canceled' : 'Requested',
                        NewResponseData: JSON.stringify(nextEnvelope),
                        Comments: exhausted
                            ? `SMS challenge invalidated after ${nextAttempts} incorrect attempts.`
                            : `Incorrect SMS challenge attempt ${nextAttempts}/${env.MaxAttempts}.`,
                    },
                    contextUser
                );
                if (updateRes.Result === 'error') {
                    return {
                        Success: false,
                        Outcome: 'PERSISTENCE_ERROR',
                        RequestID: req.ID,
                        Message: `Failed to persist failed SMS challenge attempt: ${updateRes.Detail ?? 'unknown'}`,
                    };
                }
                if (updateRes.Result === 'conflict') {
                    continue;
                }

                if (exhausted) {
                    return {
                        Success: false,
                        Outcome: 'INVALIDATED_MAX_ATTEMPTS',
                        RequestID: req.ID,
                        RemainingAttempts: 0,
                        Message: `SMS challenge invalidated after ${env.MaxAttempts} wrong guesses.`,
                    };
                }
                return {
                    Success: false,
                    Outcome: 'WRONG_WORD',
                    RequestID: req.ID,
                    RemainingAttempts: env.MaxAttempts - nextAttempts,
                    Message: `Challenge word did not match (${env.MaxAttempts - nextAttempts} attempt(s) remaining).`,
                };
            }

            // Re-check expiry immediately before SQL claim using fresh wall clock if no test Now override.
            const commitNow = input.Now ?? new Date();
            if (commitNow.getTime() >= effectiveExpiresAtMs) {
                return {
                    Success: false,
                    Outcome: 'EXPIRED',
                    RequestID: req.ID,
                    Message: 'SMS challenge expired prior to atomic claim commit.',
                };
            }
            const commitNowIso = commitNow.toISOString();
            const claimedEnvelope: SmsChallengeEnvelope = {
                ...env,
                ClaimedAtISO: commitNowIso,
                ClaimedMessageID: input.ProviderMessageID ?? undefined,
            };

            const claimRes = await this.tryAtomicApprovalTransition(
                provider,
                {
                    RequestID: req.ID,
                    UserID: input.UserID,
                    ExpectedResponseData: rawResponseData,
                    NewResponseData: JSON.stringify(claimedEnvelope),
                    ResponseText: `Approved via SMS challenge confirmation (${env.BoundActionName})`,
                    Comments: req.Comments ?? 'Approved via out-of-band SMS challenge word.',
                    EffectiveNowISO: input.Now ? evalNowIso : null,
                },
                contextUser
            );
            if (claimRes.Result === 'error') {
                return {
                    Success: false,
                    Outcome: 'PERSISTENCE_ERROR',
                    RequestID: req.ID,
                    Message: `Failed to atomically claim SMS challenge approval: ${claimRes.Detail ?? 'unknown'}`,
                };
            }
            if (claimRes.Result === 'conflict') {
                return {
                    Success: false,
                    Outcome: 'ALREADY_CLAIMED',
                    RequestID: req.ID,
                    Message: 'SMS challenge expired, was concurrently modified, or was already claimed.',
                };
            }

            return {
                Success: true,
                Outcome: 'APPROVED',
                RequestID: req.ID,
                AgentID: req.AgentID,
                UserID: req.RequestForUserID ?? input.UserID,
                BoundActionName: env.BoundActionName,
                BoundActionParamsHash: env.BoundActionParamsHash,
                BoundActionParams: env.BoundActionParams,
                Message: 'SMS challenge confirmed and claimed.',
            };
        }

        return {
            Success: false,
            Outcome: 'PERSISTENCE_ERROR',
            Message: 'Concurrent modification prevented completing SMS challenge state update.',
        };
    }

    /**
     * Atomic non-approval transition (Expired / Canceled / attempt increment) with strictly
     * contiguous SQL parameters (`$1..$6` in PostgreSQL, `@p0..@p5` in SQL Server).
     */
    private async tryAtomicNonApprovalTransition(
        provider: SqlCapableMetadataProvider,
        params: {
            RequestID: string;
            UserID: string;
            ExpectedResponseData: string;
            NewStatus: 'Canceled' | 'Expired' | 'Requested';
            NewResponseData: string;
            Comments: string;
        },
        contextUser: UserInfo
    ): Promise<{ Result: 'updated' | 'conflict' | 'error'; Detail?: string }> {
        const schema = provider.MJCoreSchemaName ?? '__mj';
        const isPostgres = provider.PlatformKey === 'postgresql';
        try {
            // Preserve Comments untouched so structured action-binding metadata (e.g. reply-binding JSON)
            // survives non-terminal wrong-guess attempts and remains intact for subsequent approval.
            const sql = isPostgres
                ? `UPDATE "${schema}"."AIAgentRequest"
                   SET "Status" = $3, "ResponseData" = $4
                   WHERE "ID" = $1
                     AND "RequestForUserID" = $2
                     AND "Status" = 'Requested'
                     AND "ResponseData" = $5
                   RETURNING "ID"`
                : `DECLARE @Updated TABLE (ID UNIQUEIDENTIFIER);
                   UPDATE [${schema}].[AIAgentRequest]
                   SET Status = @p2, ResponseData = @p3
                   OUTPUT INSERTED.ID INTO @Updated
                   WHERE ID = @p0
                     AND RequestForUserID = @p1
                     AND Status = 'Requested'
                     AND ResponseData = @p4;
                   SELECT ID FROM @Updated;`;
            const sqlParams: string[] = [
                params.RequestID,
                params.UserID,
                params.NewStatus,
                params.NewResponseData,
                params.ExpectedResponseData,
            ];
            const rows = await provider.ExecuteSQL<{ ID: string }>(
                sql,
                sqlParams,
                { isMutation: true, description: `SmsChallengeConfirmService.transition.${params.NewStatus}` },
                contextUser
            );
            return { Result: Array.isArray(rows) && rows.length === 1 ? 'updated' : 'conflict' };
        } catch (err) {
            return {
                Result: 'error',
                Detail: err instanceof Error ? err.message : String(err),
            };
        }
    }

    /**
     * Atomic single-use approval transition with strictly contiguous SQL parameters and live
     * database clock expiry enforcement (`CURRENT_TIMESTAMP` / `SYSDATETIMEOFFSET()`) when no
     * deterministic test clock is supplied.
     */
    private async tryAtomicApprovalTransition(
        provider: SqlCapableMetadataProvider,
        params: {
            RequestID: string;
            UserID: string;
            ExpectedResponseData: string;
            NewResponseData: string;
            ResponseText: string;
            Comments: string;
            EffectiveNowISO: string | null;
        },
        contextUser: UserInfo
    ): Promise<{ Result: 'updated' | 'conflict' | 'error'; Detail?: string }> {
        const schema = provider.MJCoreSchemaName ?? '__mj';
        const isPostgres = provider.PlatformKey === 'postgresql';
        try {
            let sql: string;
            let sqlParams: string[];
            if (params.EffectiveNowISO) {
                sql = isPostgres
                    ? `UPDATE "${schema}"."AIAgentRequest"
                       SET "Status" = 'Approved', "ResponseData" = $3, "Response" = $4,
                           "ResponseByUserID" = $2, "RespondedAt" = $5::timestamptz, "Comments" = $6
                       WHERE "ID" = $1
                         AND "RequestForUserID" = $2
                         AND "Status" = 'Requested'
                         AND "ResponseData" = $7
                         AND "ExpiresAt" IS NOT NULL
                         AND "ExpiresAt" > $5::timestamptz
                       RETURNING "ID"`
                    : `DECLARE @Updated TABLE (ID UNIQUEIDENTIFIER);
                       UPDATE [${schema}].[AIAgentRequest]
                       SET Status = 'Approved', ResponseData = @p2, Response = @p3,
                           ResponseByUserID = @p1, RespondedAt = CAST(@p4 AS DATETIMEOFFSET(7)), Comments = @p5
                       OUTPUT INSERTED.ID INTO @Updated
                       WHERE ID = @p0
                         AND RequestForUserID = @p1
                         AND Status = 'Requested'
                         AND ResponseData = @p6
                         AND ExpiresAt IS NOT NULL
                         AND ExpiresAt > CAST(@p4 AS DATETIMEOFFSET(7));
                       SELECT ID FROM @Updated;`;
                sqlParams = [
                    params.RequestID,
                    params.UserID,
                    params.NewResponseData,
                    params.ResponseText,
                    params.EffectiveNowISO,
                    params.Comments,
                    params.ExpectedResponseData,
                ];
            } else {
                sql = isPostgres
                    ? `UPDATE "${schema}"."AIAgentRequest"
                       SET "Status" = 'Approved', "ResponseData" = $3, "Response" = $4,
                           "ResponseByUserID" = $2, "RespondedAt" = clock_timestamp(), "Comments" = $5
                       WHERE "ID" = $1
                         AND "RequestForUserID" = $2
                         AND "Status" = 'Requested'
                         AND "ResponseData" = $6
                         AND "ExpiresAt" IS NOT NULL
                         AND "ExpiresAt" > clock_timestamp()
                       RETURNING "ID"`
                    : `DECLARE @Updated TABLE (ID UNIQUEIDENTIFIER);
                       UPDATE [${schema}].[AIAgentRequest]
                       SET Status = 'Approved', ResponseData = @p2, Response = @p3,
                           ResponseByUserID = @p1, RespondedAt = SYSDATETIMEOFFSET(), Comments = @p4
                       OUTPUT INSERTED.ID INTO @Updated
                       WHERE ID = @p0
                         AND RequestForUserID = @p1
                         AND Status = 'Requested'
                         AND ResponseData = @p5
                         AND ExpiresAt IS NOT NULL
                         AND ExpiresAt > SYSDATETIMEOFFSET();
                       SELECT ID FROM @Updated;`;
                sqlParams = [
                    params.RequestID,
                    params.UserID,
                    params.NewResponseData,
                    params.ResponseText,
                    params.Comments,
                    params.ExpectedResponseData,
                ];
            }

            const rows = await provider.ExecuteSQL<{ ID: string }>(
                sql,
                sqlParams,
                { isMutation: true, description: 'SmsChallengeConfirmService.transition.Approved' },
                contextUser
            );
            return { Result: Array.isArray(rows) && rows.length === 1 ? 'updated' : 'conflict' };
        } catch (err) {
            return {
                Result: 'error',
                Detail: err instanceof Error ? err.message : String(err),
            };
        }
    }
}
