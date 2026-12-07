/**
 * Standardized error taxonomy and normalization helpers for communication providers
 * and user-scoped email/calendar actions.
 *
 * Allows providers (Microsoft Graph, Gmail, Local JSON Mock) and actions to surface
 * structured, actionable permission/auth/policy diagnostics — including exact missing
 * OAuth scopes and remediation hints for inline incremental consent.
 */

/** Canonical machine-readable error codes for communication provider and action failures. */
export type CommunicationErrorCode =
    | 'INSUFFICIENT_PROVIDER_SCOPES'
    | 'CHANNEL_POLICY_BLOCKED'
    | 'ACCOUNT_NOT_CONNECTED'
    | 'TOKEN_EXPIRED_REAUTH_REQUIRED'
    | 'APPROVAL_REQUIRED'
    | 'FOLDER_NOT_FOUND'
    | 'PROVIDER_ERROR';

/** Actionable remediation path that a client UI or agent can offer the user. */
export type CommunicationRemediationKind =
    | 'oauth_incremental_consent'
    | 'connect_account'
    | 'reauthenticate_account'
    | 'update_agent_policy'
    | 'approve_request';

/** Standardized structured error attached to provider and action results. */
export interface CommunicationStructuredError {
    /** Machine-readable classification code. */
    Code: CommunicationErrorCode;
    /** Technical/diagnostic message suitable for logs and agent reasoning. */
    Message: string;
    /** Clear, user-facing explanation of what is missing and how to resolve it. */
    UserActionMessage: string;
    /** Canonical connected-account provider slug (e.g. `'microsoft365'`, `'google'`). */
    ProviderSlug?: string;
    /** Connected-account type code used by `/oauth/connected-accounts/:typeCode/start`. */
    AccountTypeCode?: string;
    /** Exact OAuth scopes required by the failed operation that are not yet granted. */
    MissingScopes?: string[];
    /** OAuth scopes currently granted on the connected account, when known. */
    GrantedScopes?: string[];
    /** Suggested UI/workflow remediation mechanism. */
    RemediationKind?: CommunicationRemediationKind;
    /** Governance policy field or setting that blocked execution (e.g. `'allowInboxOrganization'`). */
    PolicyField?: string;
    /** Current value of the blocking policy field (e.g. `'DraftOnly'`, `'false'`). */
    CurrentPolicyMode?: string;
    /** Required value of the policy field to permit the operation. */
    RequiredPolicyMode?: string;
    /** Upstream HTTP status code when available (e.g. `401`, `403`, `404`). */
    HttpStatus?: number;
    /** Upstream provider error code when available (e.g. `'ErrorAccessDenied'`, `'insufficientPermissions'`). */
    ProviderErrorCode?: string;
}

/**
 * Bounded parallelism for per-message mailbox batch calls (moves, archives, deletes, mark-read)
 * so bulk triage (e.g. 40+ messages) completes quickly while staying under MS Graph's per-mailbox
 * concurrency limit (4-5 simultaneous requests before 429 throttling).
 */
export const DEFAULT_MAILBOX_BATCH_CONCURRENCY = 5;

/**
 * Canonical mapping from common Google OAuth scope shorthands (e.g. `'gmail.modify'`, `'calendar.events'`)
 * to their full `https://www.googleapis.com/auth/...` URIs so {@link ComputeMissingScopes} matches both forms.
 */
const GOOGLE_SCOPE_SHORTHAND_ALIASES: Readonly<Record<string, string>> = {
    'gmail.readonly': 'https://www.googleapis.com/auth/gmail.readonly',
    'gmail.modify': 'https://www.googleapis.com/auth/gmail.modify',
    'gmail.compose': 'https://www.googleapis.com/auth/gmail.compose',
    'gmail.send': 'https://www.googleapis.com/auth/gmail.send',
    'gmail.labels': 'https://www.googleapis.com/auth/gmail.labels',
    'calendar': 'https://www.googleapis.com/auth/calendar',
    'calendar.readonly': 'https://www.googleapis.com/auth/calendar.readonly',
    'calendar.events': 'https://www.googleapis.com/auth/calendar.events',
    'meetings.space.readonly': 'https://www.googleapis.com/auth/meetings.space.readonly',
};

function normalizeScopeKey(scope: string): string {
    const lower = scope.trim().toLowerCase();
    return GOOGLE_SCOPE_SHORTHAND_ALIASES[lower] ?? lower;
}

/**
 * Redacts OAuth bearer tokens, JWTs, client secrets, and credential query/JSON parameters
 * from upstream provider error messages before surfacing them in structured errors or logs.
 */
export function RedactProviderErrorText(raw: string): string {
    if (!raw) {
        return raw;
    }
    return raw
        .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, '$1 [REDACTED]')
        .replace(
            /(["']?(?:access_token|refresh_token|id_token|client_secret|authorization|api_key|apikey|x-api-key|password)["']?\s*[:=]\s*["']?)([^"'\s&,;}\]]+)/gi,
            '$1[REDACTED]'
        )
        .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, '[REDACTED_JWT]');
}

/**
 * Scope implication map: holding a broader scope (key, lowercased) satisfies all listed narrower
 * scopes (values, lowercased) when computing missing scopes before/after provider calls.
 */
const SCOPE_IMPLICATIONS: Readonly<Record<string, readonly string[]>> = {
    'mail.readwrite': ['mail.read'],
    'calendars.readwrite': ['calendars.read'],
    'https://mail.google.com/': [
        'https://www.googleapis.com/auth/gmail.modify',
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
        'https://www.googleapis.com/auth/gmail.labels',
    ],
    'https://www.googleapis.com/auth/gmail.modify': [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.labels',
    ],
    'https://www.googleapis.com/auth/calendar': [
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/calendar.readonly',
    ],
    'https://www.googleapis.com/auth/calendar.events': [
        'https://www.googleapis.com/auth/calendar.readonly',
    ],
};

/** Parses a space/comma-delimited scope string or array into a deduplicated list of trimmed scope tokens. */
export function ParseScopeList(raw: readonly string[] | string | null | undefined): string[] {
    if (!raw) {
        return [];
    }
    const tokens =
        typeof raw === 'string'
            ? raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
            : raw.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean);
    const seen = new Set<string>();
    const result: string[] = [];
    for (const token of tokens) {
        const key = token.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            result.push(token);
        }
    }
    return result;
}

/**
 * Computes which `requiredScopes` are NOT satisfied by `grantedScopes`, accounting for
 * case-insensitivity and known Graph/Google scope subsumption (e.g. `Mail.ReadWrite` implies `Mail.Read`,
 * `gmail.modify` implies `gmail.readonly`).
 */
export function ComputeMissingScopes(
    requiredScopes: readonly string[],
    grantedScopes: readonly string[] | string | null | undefined
): string[] {
    const required = ParseScopeList(requiredScopes);
    if (required.length === 0) {
        return [];
    }
    const granted = ParseScopeList(grantedScopes);
    const effective = new Set<string>();
    for (const scope of granted) {
        const normalized = normalizeScopeKey(scope);
        effective.add(normalized);
        const implied = SCOPE_IMPLICATIONS[normalized];
        if (implied) {
            for (const sub of implied) {
                effective.add(sub);
            }
        }
    }
    return required.filter((req) => !effective.has(normalizeScopeKey(req)));
}

/** Deduplicates and normalizes a single optional `MessageID` and/or `MessageIDs` array into an ordered list. */
export function ResolveBatchMessageIDs(
    singleId?: string | null,
    multipleIds?: readonly string[] | null
): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    const add = (raw: string | null | undefined): void => {
        const trimmed = (raw ?? '').trim();
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            result.push(trimmed);
        }
    };
    add(singleId);
    if (Array.isArray(multipleIds)) {
        for (const id of multipleIds) {
            add(id);
        }
    }
    return result;
}

/** Executes `worker` across `items` with at most `concurrency` in-flight promises, preserving output order. */
export async function RunBoundedConcurrency<T, R>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
    if (items.length === 0) {
        return [];
    }
    const maxWorkers = Math.max(1, Math.min(Math.floor(concurrency), items.length));
    const results = new Array<R>(items.length);
    let nextIndex = 0;

    const runWorker = async (): Promise<void> => {
        while (nextIndex < items.length) {
            const current = nextIndex++;
            results[current] = await worker(items[current], current);
        }
    };

    const workers: Promise<void>[] = [];
    for (let i = 0; i < maxWorkers; i++) {
        workers.push(runWorker());
    }
    await Promise.all(workers);
    return results;
}

/** Parameters for normalizing an upstream provider exception into a {@link CommunicationStructuredError}. */
export interface NormalizeProviderErrorParams {
    ProviderSlug: string;
    AccountTypeCode?: string;
    Operation: string;
    Channel: 'Mail' | 'Calendar';
    Error: unknown;
    RequiredScopes?: readonly string[];
    GrantedScopes?: readonly string[] | string | null;
}

interface ExtractedUpstreamError {
    HttpStatus?: number;
    ProviderErrorCode?: string;
    Message: string;
    Reasons: string[];
}

function asErrorRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function readNumericStatus(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 100 && value <= 599) {
        return value;
    }
    if (typeof value === 'string' && /^\d{3}$/.test(value.trim())) {
        return Number(value.trim());
    }
    return undefined;
}

function extractUpstreamError(err: unknown): ExtractedUpstreamError {
    const rec = asErrorRecord(err);
    const reasons: string[] = [];
    let httpStatus: number | undefined;
    let providerErrorCode: string | undefined;
    let message = err instanceof Error ? err.message : String(err ?? 'Unknown provider error');

    if (!rec) {
        return { Message: message, Reasons: reasons };
    }

    httpStatus =
        readNumericStatus(rec['statusCode']) ??
        readNumericStatus(rec['status']) ??
        readNumericStatus(rec['code']);

    if (typeof rec['code'] === 'string' && rec['code'].trim()) {
        providerErrorCode = rec['code'].trim();
        reasons.push(providerErrorCode);
    }

    // Parse MS Graph SDK `body` string or object (`{ error: { code, message } }`)
    const rawBody = rec['body'];
    let bodyObj = asErrorRecord(rawBody);
    if (typeof rawBody === 'string' && rawBody.trim().startsWith('{')) {
        try {
            bodyObj = asErrorRecord(JSON.parse(rawBody));
        } catch {
            bodyObj = null;
        }
    }
    const bodyError = asErrorRecord(bodyObj?.['error']);
    if (bodyError) {
        if (typeof bodyError['code'] === 'string' && bodyError['code'].trim()) {
            providerErrorCode = providerErrorCode ?? bodyError['code'].trim();
            reasons.push(bodyError['code'].trim());
        }
        if (typeof bodyError['message'] === 'string' && bodyError['message'].trim()) {
            message = bodyError['message'].trim();
        }
    }

    // Parse Google gaxios / googleapis error structure (`response.status`, `response.data.error`)
    const response = asErrorRecord(rec['response']);
    if (response) {
        httpStatus = httpStatus ?? readNumericStatus(response['status']);
        const data = asErrorRecord(response['data']);
        const dataErr = asErrorRecord(data?.['error']);
        if (dataErr) {
            httpStatus = httpStatus ?? readNumericStatus(dataErr['code']);
            if (typeof dataErr['status'] === 'string' && dataErr['status'].trim()) {
                providerErrorCode = providerErrorCode ?? dataErr['status'].trim();
                reasons.push(dataErr['status'].trim());
            }
            if (typeof dataErr['message'] === 'string' && dataErr['message'].trim()) {
                message = dataErr['message'].trim();
            }
            if (Array.isArray(dataErr['errors'])) {
                for (const item of dataErr['errors']) {
                    const itemRec = asErrorRecord(item);
                    if (typeof itemRec?.['reason'] === 'string' && itemRec['reason'].trim()) {
                        reasons.push(itemRec['reason'].trim());
                        providerErrorCode = providerErrorCode ?? itemRec['reason'].trim();
                    }
                }
            }
            if (Array.isArray(dataErr['details'])) {
                for (const detail of dataErr['details']) {
                    const detailRec = asErrorRecord(detail);
                    if (typeof detailRec?.['reason'] === 'string' && detailRec['reason'].trim()) {
                        reasons.push(detailRec['reason'].trim());
                        providerErrorCode = providerErrorCode ?? detailRec['reason'].trim();
                    }
                }
            }
        }
        if (typeof data?.['error'] === 'string' && data['error'].trim()) {
            reasons.push(data['error'].trim());
            providerErrorCode = providerErrorCode ?? data['error'].trim();
        }
    }

    if (Array.isArray(rec['errors'])) {
        for (const item of rec['errors']) {
            const itemRec = asErrorRecord(item);
            if (typeof itemRec?.['reason'] === 'string' && itemRec['reason'].trim()) {
                reasons.push(itemRec['reason'].trim());
                providerErrorCode = providerErrorCode ?? itemRec['reason'].trim();
            }
        }
    }

    return {
        HttpStatus: httpStatus,
        ProviderErrorCode: providerErrorCode,
        Message: message,
        Reasons: reasons,
    };
}

function providerDisplayLabel(slug: string): string {
    switch (slug.trim().toLowerCase()) {
        case 'microsoft365':
        case 'microsoft graph':
        case 'msgraph':
            return 'Microsoft 365';
        case 'google':
        case 'gmail':
            return 'Google';
        default:
            return slug;
    }
}

/**
 * Normalizes an upstream provider error (Microsoft Graph, Gmail/Google Calendar, etc.) into a
 * strongly-typed {@link CommunicationStructuredError} with exact classification and remediation metadata.
 */
export function NormalizeProviderError(params: NormalizeProviderErrorParams): CommunicationStructuredError {
    const extracted = extractUpstreamError(params.Error);
    const sanitizedMessage = RedactProviderErrorText(extracted.Message);
    const reasonText = [extracted.ProviderErrorCode ?? '', ...extracted.Reasons, sanitizedMessage]
        .join(' ')
        .toLowerCase();
    const requiredScopes = ParseScopeList(params.RequiredScopes);
    const grantedScopes = ParseScopeList(params.GrantedScopes);
    const providerLabel = providerDisplayLabel(params.ProviderSlug);
    const accountTypeCode = params.AccountTypeCode ?? params.ProviderSlug;

    const isAuthExpired =
        extracted.HttpStatus === 401 ||
        reasonText.includes('invalidauthenticationtoken') ||
        reasonText.includes('expiredauthenticationtoken') ||
        reasonText.includes('invalid_grant') ||
        reasonText.includes('unauthenticated') ||
        reasonText.includes('invalid credentials') ||
        reasonText.includes('token has been expired or revoked');

    if (isAuthExpired) {
        return {
            Code: 'TOKEN_EXPIRED_REAUTH_REQUIRED',
            Message: `${providerLabel} rejected credentials during ${params.Operation}: ${sanitizedMessage}`,
            UserActionMessage: `Your ${providerLabel} connection has expired or been revoked. Re-authenticate your ${providerLabel} account to continue.`,
            ProviderSlug: params.ProviderSlug,
            AccountTypeCode: accountTypeCode,
            GrantedScopes: grantedScopes.length > 0 ? grantedScopes : undefined,
            MissingScopes: requiredScopes.length > 0 ? requiredScopes : undefined,
            RemediationKind: 'reauthenticate_account',
            HttpStatus: extracted.HttpStatus ?? 401,
            ProviderErrorCode: extracted.ProviderErrorCode,
        };
    }

    const isInsufficientScope =
        extracted.HttpStatus === 403 ||
        reasonText.includes('erroraccessdenied') ||
        reasonText.includes('accessdenied') ||
        reasonText.includes('insufficientpermissions') ||
        reasonText.includes('access_token_scope_insufficient') ||
        reasonText.includes('insufficient_scope') ||
        reasonText.includes('insufficient authentication scopes') ||
        reasonText.includes('insufficient permission') ||
        reasonText.includes('authorization_requestdenied');

    if (isInsufficientScope) {
        const missingScopes =
            grantedScopes.length > 0
                ? ComputeMissingScopes(requiredScopes, grantedScopes)
                : requiredScopes;
        const effectiveMissing = missingScopes.length > 0 ? missingScopes : requiredScopes;
        const scopeSummary = effectiveMissing.length > 0 ? effectiveMissing.join(', ') : `${params.Channel} write access`;
        return {
            Code: 'INSUFFICIENT_PROVIDER_SCOPES',
            Message: `${providerLabel} denied ${params.Operation} due to insufficient OAuth permissions (${sanitizedMessage}). Required scope(s): ${scopeSummary}.`,
            UserActionMessage: `Your ${providerLabel} account is missing required permission(s) (${scopeSummary}) for ${params.Operation}. Grant the additional permission(s) to continue.`,
            ProviderSlug: params.ProviderSlug,
            AccountTypeCode: accountTypeCode,
            MissingScopes: effectiveMissing.length > 0 ? effectiveMissing : undefined,
            GrantedScopes: grantedScopes.length > 0 ? grantedScopes : undefined,
            RemediationKind: 'oauth_incremental_consent',
            HttpStatus: extracted.HttpStatus ?? 403,
            ProviderErrorCode: extracted.ProviderErrorCode,
        };
    }

    const isFolderNotFound =
        (extracted.HttpStatus === 404 ||
            reasonText.includes('erroritemnotfound') ||
            reasonText.includes('errorfoldernotfound') ||
            reasonText.includes('not found')) &&
        /folder|label/i.test(params.Operation + ' ' + sanitizedMessage);

    if (isFolderNotFound) {
        return {
            Code: 'FOLDER_NOT_FOUND',
            Message: `${providerLabel} could not find the requested folder/label during ${params.Operation}: ${sanitizedMessage}`,
            UserActionMessage: `The requested mail folder or label could not be found in ${providerLabel}. Create it first or pass CreateFolderIfMissing=true.`,
            ProviderSlug: params.ProviderSlug,
            AccountTypeCode: accountTypeCode,
            HttpStatus: extracted.HttpStatus ?? 404,
            ProviderErrorCode: extracted.ProviderErrorCode,
        };
    }

    return {
        Code: 'PROVIDER_ERROR',
        Message: `${providerLabel} ${params.Operation} failed: ${sanitizedMessage}`,
        UserActionMessage: `${providerLabel} could not complete ${params.Operation}: ${sanitizedMessage}`,
        ProviderSlug: params.ProviderSlug,
        AccountTypeCode: accountTypeCode,
        HttpStatus: extracted.HttpStatus,
        ProviderErrorCode: extracted.ProviderErrorCode,
    };
}
