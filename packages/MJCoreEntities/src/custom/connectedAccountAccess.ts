import {
    AuthorizationEvaluator,
    type AuthorizationInfo,
    type AuthorizationRoleInfo,
    AuthorizationRoleType,
    type IMetadataProvider,
    Metadata,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    EscapeSQLString,
    FilterByUUIDs,
    IndexByUUID,
    IsValidUUID,
    NormalizeUUID,
    SafeJSONParse,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
} from '../generated/entities/__mj';
import {
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from './meetingProviderConstants';

export const AI_AGENTS_ENTITY_NAME = 'MJ: AI Agents';
export const APPLICATIONS_ENTITY_NAME = 'MJ: Applications';

/** Valid environment variable prefix pattern preventing arbitrary env-var exfiltration (e.g. AZURE_*, AWS_*). */
const ALLOWED_ENV_PREFIX_REGEX = /^OAUTH_[A-Z0-9_]+$/;
/** Strict tenantId segment whitelist preventing URL authority, path traversal (`..`), and query/fragment injection. */
const VALID_TENANT_ID_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,126}[a-zA-Z0-9])?$/;
/** Strict Font Awesome class token pattern preventing DOM attribute/CSS class injection. */
const VALID_ICON_CLASS_REGEX = /^(?:fa-(?:solid|regular|light|thin|duotone|brands)|fas|far|fal|fab|fad)(?:\s+fa-[a-z0-9-]+){1,4}$/i;
/** Matches `UserConnectedAccountType.IconClass nvarchar(100)`. */
const MAX_ICON_CLASS_LENGTH = 100;
/** Matches `UserConnectedAccountType.LogoURL nvarchar(500)`. */
const MAX_LOGO_URL_LENGTH = 500;
/** Maximum OAuth endpoint template length to prevent pathological URL parsing work. */
const MAX_OAUTH_URL_LENGTH = 1000;
/** Number of octets in a canonical IPv4 address. */
const IPV4_OCTET_COUNT = 4;
/** Number of 16-bit hextets in a canonical IPv6 address. */
const IPV6_HEXTET_COUNT = 8;
/** Maximum number of explicit scope entries allowed in `AllowedScopesJSON`. */
const MAX_BINDING_SCOPES = 100;
/** Maximum character length of a single OAuth scope token in `AllowedScopesJSON`. */
const MAX_SCOPE_TOKEN_LENGTH = 255;

/** Keys disallowed across JSON configs, schemas, and field payloads to prevent prototype pollution. */
export const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
    '__proto__',
    'constructor',
    'prototype',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'toLocaleString',
    'isPrototypeOf',
    'propertyIsEnumerable',
]);

/** OAuth protocol parameters that `extraAuthorizeParams` MUST NOT override in authorization URLs. */
export const RESERVED_OAUTH_AUTHORIZE_PARAMS: ReadonlySet<string> = new Set([
    'client_id',
    'client_secret',
    'redirect_uri',
    'response_type',
    'state',
    'nonce',
    'code_challenge',
    'code_challenge_method',
    'scope',
    'user_scope',
    'grant_type',
    'code',
    'code_verifier',
]);

/** Internal, reserved, or non-routable DNS hostname suffixes blocked from server-side OAuth fetches (SSRF). */
const BLOCKED_INTERNAL_HOST_SUFFIXES: readonly string[] = [
    '.localhost',
    '.local',
    '.internal',
    '.localdomain',
    '.arpa',
    '.home',
    '.lan',
    '.corp',
    '.intranet',
    '.private',
    '.invalid',
];

function parseIPv4ToUint32(raw: string): number | null {
    const parts = raw.split('.');
    if (parts.length !== IPV4_OCTET_COUNT) {
        return null;
    }
    let result = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) {
            return null;
        }
        const octet = Number(part);
        if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
            return null;
        }
        result = ((result << 8) | octet) >>> 0;
    }
    return result;
}

function isPrivateOrReservedIPv4Int(ip: number): boolean {
    const first = (ip >>> 24) & 0xff;
    const second = (ip >>> 16) & 0xff;
    const third = (ip >>> 8) & 0xff;

    // 0.0.0.0/8 ("this host"), 10.0.0.0/8 (RFC 1918), 127.0.0.0/8 (loopback)
    if (first === 0 || first === 10 || first === 127) {
        return true;
    }
    // 100.64.0.0/10 (CGNAT RFC 6598 + Alibaba metadata 100.100.100.200)
    if (first === 100 && second >= 64 && second <= 127) {
        return true;
    }
    // 169.254.0.0/16 (link-local & cloud instance metadata 169.254.169.254)
    if (first === 169 && second === 254) {
        return true;
    }
    // 172.16.0.0/12 (RFC 1918)
    if (first === 172 && second >= 16 && second <= 31) {
        return true;
    }
    // 192.0.0.0/24 (IETF), 192.0.2.0/24 (TEST-NET-1), 192.88.99.0/24 (6to4 anycast), 192.168.0.0/16 (RFC 1918)
    if (first === 192 && (second === 0 && (third === 0 || third === 2))) {
        return true;
    }
    if (first === 192 && ((second === 88 && third === 99) || second === 168)) {
        return true;
    }
    // 198.18.0.0/15 (benchmarking), 198.51.100.0/24 (TEST-NET-2), 203.0.113.0/24 (TEST-NET-3)
    if (first === 198 && (second === 18 || second === 19 || (second === 51 && third === 100))) {
        return true;
    }
    if (first === 203 && second === 0 && third === 113) {
        return true;
    }
    // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved + 255.255.255.255 broadcast)
    return first >= 224;
}

function parseIPv6ToHextets(raw: string): number[] | null {
    const cleaned = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
    if (!cleaned || cleaned.includes('%')) {
        return null;
    }

    let working = cleaned.toLowerCase();
    // Handle trailing embedded IPv4 notation (e.g. ::ffff:127.0.0.1)
    const lastColon = working.lastIndexOf(':');
    let embeddedHextets: number[] | null = null;
    if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
        const ipv4Int = parseIPv4ToUint32(working.slice(lastColon + 1));
        if (ipv4Int === null) {
            return null;
        }
        embeddedHextets = [(ipv4Int >>> 16) & 0xffff, ipv4Int & 0xffff];
        working = working.slice(0, lastColon);
        if (!working) {
            working = '';
        }
    }

    const targetLen = embeddedHextets ? IPV6_HEXTET_COUNT - 2 : IPV6_HEXTET_COUNT;
    const doubleColonIdx = working.indexOf('::');
    let hextets: number[] = [];

    if (doubleColonIdx !== -1) {
        if (working.indexOf('::', doubleColonIdx + 2) !== -1) {
            return null;
        }
        const leftRaw = working.slice(0, doubleColonIdx);
        const rightRaw = working.slice(doubleColonIdx + 2);
        const leftParts = leftRaw ? leftRaw.split(':') : [];
        const rightParts = rightRaw ? rightRaw.split(':') : [];
        const missingZeros = targetLen - (leftParts.length + rightParts.length);
        if (missingZeros < 1) {
            return null;
        }
        const allParts = [...leftParts, ...Array<string>(missingZeros).fill('0'), ...rightParts];
        for (const p of allParts) {
            if (!/^[0-9a-f]{1,4}$/.test(p)) {
                return null;
            }
            hextets.push(Number.parseInt(p, 16));
        }
    } else {
        const parts = working ? working.split(':') : [];
        if (parts.length !== targetLen) {
            return null;
        }
        for (const p of parts) {
            if (!/^[0-9a-f]{1,4}$/.test(p)) {
                return null;
            }
            hextets.push(Number.parseInt(p, 16));
        }
    }

    if (embeddedHextets) {
        hextets = [...hextets, ...embeddedHextets];
    }
    return hextets.length === IPV6_HEXTET_COUNT ? hextets : null;
}

/**
 * Pure-JS IPv4/IPv6 CIDR classifier shared across browser-safe URL validation and Node server DNS
 * verification. Returns `true` for loopback, private (RFC 1918 / RFC 4193 ULA), link-local/IMDS,
 * CGNAT, multicast, broadcast, unspecified, Teredo/6to4/NAT64-embedded private IPs, or zone IDs.
 */
export function IsPrivateOrLoopbackIpAddress(rawIp: string): boolean {
    const trimmed = (rawIp ?? '').trim().toLowerCase();
    if (!trimmed || trimmed.includes('%')) {
        return true;
    }

    const ipv4 = parseIPv4ToUint32(trimmed);
    if (ipv4 !== null) {
        return isPrivateOrReservedIPv4Int(ipv4);
    }

    const hextets = parseIPv6ToHextets(trimmed);
    if (!hextets) {
        return trimmed.startsWith('[');
    }

    // ::/96 covers :: (unspecified), ::1 (loopback), and deprecated IPv4-compatible addresses
    const firstSixZero =
        hextets[0] === 0 &&
        hextets[1] === 0 &&
        hextets[2] === 0 &&
        hextets[3] === 0 &&
        hextets[4] === 0 &&
        hextets[5] === 0;
    if (firstSixZero) {
        return true;
    }

    // ::ffff:0:0/96 IPv4-mapped IPv6 -> inspect embedded 32-bit IPv4 address
    const isIPv4Mapped =
        hextets[0] === 0 &&
        hextets[1] === 0 &&
        hextets[2] === 0 &&
        hextets[3] === 0 &&
        hextets[4] === 0 &&
        hextets[5] === 0xffff;
    if (isIPv4Mapped) {
        const embedded = ((hextets[6] << 16) | hextets[7]) >>> 0;
        return isPrivateOrReservedIPv4Int(embedded);
    }

    // NAT64 local-use 64:ff9b:1::/48 (always private/local) and well-known 64:ff9b::/96 (check embedded IPv4)
    if (hextets[0] === 0x0064 && hextets[1] === 0xff9b) {
        if (hextets[2] === 0x0001) {
            return true;
        }
        if (hextets[2] === 0 && hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0) {
            const embedded = ((hextets[6] << 16) | hextets[7]) >>> 0;
            return isPrivateOrReservedIPv4Int(embedded);
        }
    }

    // 100::/64 discard prefix
    if (hextets[0] === 0x0100 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0) {
        return true;
    }
    // 2001::/32 Teredo, 2001:2::/48 benchmarking, 2001:10::/28 ORCHID, 2001:db8::/32 docs
    if (hextets[0] === 0x2001) {
        if (hextets[1] === 0 || hextets[1] === 0x0db8 || (hextets[1] === 0x0002 && hextets[2] === 0)) {
            return true;
        }
        if ((hextets[1] & 0xfff0) === 0x0010) {
            return true;
        }
    }
    // 2002::/16 6to4 -> inspect embedded 32-bit IPv4 in hextets[1..2]
    if (hextets[0] === 0x2002) {
        const embedded = ((hextets[1] << 16) | hextets[2]) >>> 0;
        if (isPrivateOrReservedIPv4Int(embedded)) {
            return true;
        }
    }
    // fc00::/7 Unique Local IPv6 (ULA), fe80::/10 Link-Local, fec0::/10 Site-Local, ff00::/8 Multicast
    if ((hextets[0] & 0xfe00) === 0xfc00) {
        return true;
    }
    if ((hextets[0] & 0xffc0) === 0xfe80 || (hextets[0] & 0xffc0) === 0xfec0) {
        return true;
    }
    if ((hextets[0] & 0xff00) === 0xff00) {
        return true;
    }

    return false;
}

/** Reason codes returned when {@link EvaluateConnectedAccountAccess} denies access fail-closed. */
export type ConnectedAccountAccessDenialReason =
    | 'owner_mismatch'
    | 'not_connected'
    | 'type_disabled'
    | 'binding_lookup_failed'
    | 'binding_required'
    | 'not_bound_or_disabled'
    | 'invalid_binding_scopes'
    | 'scope_denied';

/** Result of evaluating type enablement, ownership, polymorphic bindings, and scopes for a connected account. */
export type ConnectedAccountAccessDecision =
    | {
          readonly Allowed: true;
          readonly AccountType: MJUserConnectedAccountTypeEntity;
          readonly AllowedScopes: readonly string[] | null;
      }
    | {
          readonly Allowed: false;
          readonly Reason: ConnectedAccountAccessDenialReason;
      };

/** Parameters for {@link EvaluateConnectedAccountAccess}. */
export interface EvaluateConnectedAccountAccessParams {
    readonly Account: MJUserConnectedAccountEntity;
    readonly OwnerUserId: string;
    readonly SystemUser: UserInfo;
    readonly AgentId?: string | null;
    readonly ApplicationId?: string | null;
    readonly RequiredScopes?: readonly string[];
    /**
     * When `true` (or whenever `AgentId` / `ApplicationId` is supplied), an explicit enabled
     * `MJ: User Connected Account Bindings` row is REQUIRED; zero bindings denies access fail-closed.
     */
    readonly RequireExplicitBinding?: boolean;
    readonly AccountTypeOverride?: MJUserConnectedAccountTypeEntity | null;
    readonly MetadataProvider?: IMetadataProvider;
}

/**
 * Validates that a `{tenantId}` substitution value contains only safe authority characters
 * (rejecting path traversal `..`, `/`, `\`, `@`, `?`, `#`, `%`, whitespace, and control chars).
 */
export function ValidateConnectedAccountTenantId(tenantId: string | null | undefined): string | null {
    const trimmed = (tenantId ?? '').trim();
    if (!trimmed) {
        return 'OAuth tenantId cannot be empty.';
    }
    if (trimmed.includes('..') || !VALID_TENANT_ID_REGEX.test(trimmed)) {
        return 'OAuth tenantId contains invalid characters.';
    }
    return null;
}

/**
 * Validates that an OAuth endpoint URL template (`authorizeUrl`, `tokenUrl`, `userInfoUrl`, `revokeUrl`)
 * or HTTPS image URL is strictly `https:` on default port 443, carries no embedded credentials (`@`),
 * contains no `{accessToken}` placeholder, rejects single-label/internal DNS names and non-canonical
 * IP notations, and blocks loopback, link-local, metadata, CGNAT, multicast, and RFC 1918/4193 addresses.
 */
export function ValidateConnectedAccountOAuthUrl(rawTemplate: string, fieldName: string): string | null {
    const trimmed = (rawTemplate ?? '').trim();
    if (!trimmed) {
        return `${fieldName} is required.`;
    }
    if (trimmed.length > MAX_OAUTH_URL_LENGTH) {
        return `${fieldName} exceeds maximum allowed URL length.`;
    }
    if (/\{accessToken\}/i.test(trimmed)) {
        return `${fieldName} must not interpolate {accessToken} into URLs; use Authorization headers instead.`;
    }
    if (/^https?:\/\/[^/?#]*@/i.test(trimmed) || trimmed.includes('\\')) {
        return `${fieldName} must not contain embedded URL credentials or backslashes.`;
    }
    // Replace allowed `{tenantId}` template token with a safe placeholder before parsing URL
    const sampleUrl = trimmed.replace(/\{tenantId\}/g, 'common');
    if (/\{[^}]+\}/.test(sampleUrl)) {
        return `${fieldName} contains an unsupported template placeholder (only {tenantId} is permitted).`;
    }
    let parsed: URL;
    try {
        parsed = new URL(sampleUrl);
    } catch {
        return `${fieldName} must be a valid HTTPS URL.`;
    }
    if (parsed.protocol !== 'https:') {
        return `${fieldName} must use https://.`;
    }
    if (parsed.username || parsed.password) {
        return `${fieldName} must not contain embedded URL credentials.`;
    }
    if (parsed.port !== '' && parsed.port !== '443') {
        return `${fieldName} may only use the standard HTTPS port 443.`;
    }
    const host = parsed.hostname.trim().toLowerCase();
    if (!host || host.includes('%') || host.endsWith('.')) {
        return `${fieldName} contains an invalid hostname.`;
    }
    if (!host.startsWith('[') && !host.includes('.')) {
        return `${fieldName} cannot target single-label, loopback, link-local, or private network hosts.`;
    }
    if (BLOCKED_INTERNAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
        return `${fieldName} cannot target loopback, link-local, or private network hosts.`;
    }
    if (parseIPv4ToUint32(host) !== null || host.startsWith('[')) {
        if (IsPrivateOrLoopbackIpAddress(host)) {
            return `${fieldName} cannot target loopback, link-local, or private network hosts.`;
        }
    }
    return null;
}

/** Validates that a connected account type's `IconClass` is a safe Font Awesome CSS class list. */
export function ValidateConnectedAccountIconClass(iconClass: string | null | undefined): string | null {
    if (iconClass == null || iconClass.trim() === '') {
        return null;
    }
    const trimmed = iconClass.trim();
    if (trimmed.length > MAX_ICON_CLASS_LENGTH || !VALID_ICON_CLASS_REGEX.test(trimmed)) {
        return 'IconClass must be a valid Font Awesome class sequence (for example "fa-solid fa-plug").';
    }
    return null;
}

/** Validates that a connected account type's `LogoURL` is a safe public HTTPS URL (no template tokens or SSRF). */
export function ValidateConnectedAccountLogoUrl(logoUrl: string | null | undefined): string | null {
    if (logoUrl == null || logoUrl.trim() === '') {
        return null;
    }
    const trimmed = logoUrl.trim();
    if (trimmed.length > MAX_LOGO_URL_LENGTH) {
        return 'LogoURL exceeds maximum allowed length (500 characters).';
    }
    if (/\{|\}/.test(trimmed)) {
        return 'LogoURL must not contain template placeholders.';
    }
    return ValidateConnectedAccountOAuthUrl(trimmed, 'LogoURL');
}

/** Validates that an `OAuthConfigJSON.envPrefix` starts with `OAUTH_` so arbitrary secrets cannot be read. */
export function ValidateConnectedAccountEnvPrefix(envPrefix: string | null | undefined): string | null {
    if (envPrefix == null || envPrefix.trim() === '') {
        return null;
    }
    if (!ALLOWED_ENV_PREFIX_REGEX.test(envPrefix.trim())) {
        return `OAuthConfigJSON.envPrefix must match ${ALLOWED_ENV_PREFIX_REGEX.source}.`;
    }
    return null;
}

/** Maps a communication provider + channel to the minimum OAuth scope required to execute. */
export function ResolveRequiredScopesForCommunicationChannel(
    providerName: string,
    channel: 'Mail' | 'Calendar'
): readonly string[] {
    const norm = providerName.trim().toLowerCase();
    if (norm === 'microsoft graph' || norm === 'msgraph' || norm === 'microsoft 365' || norm === 'microsoft365') {
        return channel === 'Mail' ? ['Mail.ReadWrite'] : ['Calendars.ReadWrite'];
    }
    if (norm === 'gmail' || norm === 'google') {
        return channel === 'Mail'
            ? ['https://www.googleapis.com/auth/gmail.compose']
            : ['https://www.googleapis.com/auth/calendar'];
    }
    return [];
}

/** Maps a work surface code to the minimum OAuth scope required to sync that surface. */
export function ResolveRequiredScopesForWorkSurface(surfaceCode: string): readonly string[] {
    switch (surfaceCode.trim().toLowerCase()) {
        case 'microsoftmail':
        case 'microsoft_mail':
        case 'outlookmail':
            return ['Mail.ReadWrite'];
        case 'microsoftcalendar':
        case 'microsoft_calendar':
            return ['Calendars.ReadWrite'];
        case 'gmail':
            return ['https://www.googleapis.com/auth/gmail.readonly'];
        case 'googlecalendar':
        case 'google_calendar':
            return ['https://www.googleapis.com/auth/calendar'];
        case 'slack':
            return ['channels:read'];
        case 'teamschat':
        case 'teams_chat':
            return ['ChannelMessage.Read.All'];
        case 'googlechat':
        case 'google_chat':
            return [
                'https://www.googleapis.com/auth/chat.spaces.readonly',
                'https://www.googleapis.com/auth/chat.messages.readonly',
            ];
        default:
            return [];
    }
}

/** Maps a meeting provider code/name + operation to the minimum OAuth scope required. */
export function ResolveRequiredScopesForMeetingProvider(
    providerCodeOrName: string | null | undefined,
    operation: 'CreateMeeting' | 'GetTranscript'
): readonly string[] {
    const norm = (providerCodeOrName ?? '').trim().toLowerCase();
    if (norm === 'zoom') {
        return operation === 'CreateMeeting' ? ['meeting:write'] : ['cloud_recording:read'];
    }
    if (
        norm === 'microsoft teams' ||
        norm === 'teams' ||
        norm === 'microsoft 365' ||
        norm === 'microsoft365' ||
        norm === 'microsoftteams'
    ) {
        return operation === 'CreateMeeting'
            ? ['OnlineMeetings.ReadWrite']
            : ['OnlineMeetingTranscript.Read.All'];
    }
    if (norm === 'google meet' || norm === 'googlemeet' || norm === 'google') {
        return operation === 'CreateMeeting'
            ? ['https://www.googleapis.com/auth/calendar']
            : ['https://www.googleapis.com/auth/meetings.space.readonly'];
    }
    return [];
}

/**
 * Validates and parses a raw `AllowedScopesJSON` string strictly: rejects non-arrays, wildcards (`*`),
 * scope tokens containing whitespace or commas, oversized arrays, and non-string items while preserving
 * an explicit empty array `[]` (zero permitted scopes) separately from `null` (all account scopes).
 */
export function ParseBindingAllowedScopesStrict(
    raw: string | null | undefined
): { Valid: boolean; Scopes: string[] | null } {
    if (!raw || !raw.trim()) {
        return { Valid: true, Scopes: null };
    }
    const parsed = SafeJSONParse<unknown>(raw);
    if (!Array.isArray(parsed) || parsed.length > MAX_BINDING_SCOPES) {
        return { Valid: false, Scopes: null };
    }
    const cleaned: string[] = [];
    for (const item of parsed) {
        if (typeof item !== 'string') {
            return { Valid: false, Scopes: null };
        }
        const trimmed = item.trim();
        if (
            !trimmed ||
            trimmed.length > MAX_SCOPE_TOKEN_LENGTH ||
            trimmed === '*' ||
            /[\s,*]/.test(trimmed) ||
            FORBIDDEN_PROTOTYPE_KEYS.has(trimmed)
        ) {
            return { Valid: false, Scopes: null };
        }
        cleaned.push(trimmed);
    }
    // Preserve explicit empty array `[]` as zero permitted scopes (never widen to `null` = all scopes).
    return { Valid: true, Scopes: cleaned };
}

function areScopesSatisfied(
    grantedOrAllowed: readonly string[] | null,
    requiredScopes: readonly string[] | undefined
): boolean {
    if (grantedOrAllowed === null) {
        return true;
    }
    // Fail closed whenever an explicit AllowedScopesJSON allowlist is configured:
    // empty allowlist `[]` permits nothing, and unmapped/undeclared callers (`requiredScopes` empty)
    // cannot bypass an explicit scope restriction.
    if (grantedOrAllowed.length === 0 || !requiredScopes || requiredScopes.length === 0) {
        return false;
    }
    const allowedSet = new Set(grantedOrAllowed.map((s) => s.trim().toLowerCase()));
    return requiredScopes.every((req) => allowedSet.has(req.trim().toLowerCase()));
}

function intersectScopeAllowlists(
    primary: readonly string[] | null,
    secondary: readonly string[] | null
): readonly string[] | null {
    if (primary === null) {
        return secondary;
    }
    if (secondary === null) {
        return primary;
    }
    const secondarySet = new Set(secondary.map((s) => s.trim().toLowerCase()));
    return primary.filter((s) => secondarySet.has(s.trim().toLowerCase()));
}

function bindingMatchesTarget(
    binding: MJUserConnectedAccountBindingEntity,
    expectedEntityName: string,
    expectedEntityId: string | null,
    targetRecordId: string
): boolean {
    if (!UUIDsEqual(binding.TargetRecordID, targetRecordId)) {
        return false;
    }
    if (expectedEntityId && UUIDsEqual(binding.TargetEntityID, expectedEntityId)) {
        return true;
    }
    if (binding.TargetEntity && binding.TargetEntity.trim().toLowerCase() === expectedEntityName.toLowerCase()) {
        return true;
    }
    return false;
}

/**
 * Single-source server-side gate for using a user's `MJ: User Connected Accounts` record:
 * 1. Verifies strict owner match (`account.UserID === ownerUserId`) and `Status === 'Connected'`.
 * 2. Verifies the parent `MJ: User Connected Account Types` record is `Status === 'Active'` AND `IsEnabledForOrg === true`.
 * 3. When an `AgentId` or `ApplicationId` is supplied (or `RequireExplicitBinding` is true), enforces
 *    strict fail-closed `MJ: User Connected Account Bindings` authorization — zero bindings DENIES access,
 *    disabled bindings DENY access, an Application binding NEVER bypasses an unbound/disabled Agent, and
 *    malformed or insufficient `AllowedScopesJSON` DENIES access.
 */
export async function EvaluateConnectedAccountAccess(
    params: EvaluateConnectedAccountAccessParams
): Promise<ConnectedAccountAccessDecision> {
    const { Account, OwnerUserId, SystemUser, MetadataProvider } = params;
    if (!OwnerUserId?.trim() || !UUIDsEqual(Account.UserID, OwnerUserId)) {
        return { Allowed: false, Reason: 'owner_mismatch' };
    }
    if (Account.Status !== 'Connected') {
        return { Allowed: false, Reason: 'not_connected' };
    }

    const rv = MetadataProvider ? RunView.FromMetadataProvider(MetadataProvider) : new RunView();

    // 1. Account Type MUST be Active and EnabledForOrg (immediately halts token use when admin disables a type).
    let accountType = params.AccountTypeOverride ?? null;
    if (!accountType) {
        if (!IsValidUUID(Account.TypeID)) {
            return { Allowed: false, Reason: 'type_disabled' };
        }
        const typeRes = await rv.RunView<MJUserConnectedAccountTypeEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
                ExtraFilter: `ID='${EscapeSQLString(Account.TypeID)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            SystemUser
        );
        if (!typeRes.Success || typeRes.Results.length === 0) {
            return { Allowed: false, Reason: 'type_disabled' };
        }
        accountType = typeRes.Results[0];
    }
    if (accountType.Status !== 'Active' || !accountType.IsEnabledForOrg) {
        return { Allowed: false, Reason: 'type_disabled' };
    }

    // 2. Enforce polymorphic MJ: User Connected Account Bindings strictly fail-closed.
    const agentId = params.AgentId?.trim() || null;
    const appId = params.ApplicationId?.trim() || null;
    const enforceBindings = Boolean(agentId || appId || params.RequireExplicitBinding);

    if (!enforceBindings) {
        return { Allowed: true, AccountType: accountType, AllowedScopes: null };
    }

    if (!agentId && !appId) {
        return { Allowed: false, Reason: 'binding_required' };
    }

    const bindingRes = await rv.RunView<MJUserConnectedAccountBindingEntity>(
        {
            EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
            ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(Account.ID)}'`,
            ResultType: 'entity_object',
        },
        SystemUser
    );
    if (!bindingRes.Success) {
        return { Allowed: false, Reason: 'binding_lookup_failed' };
    }

    const ownerBindings = bindingRes.Results.filter((b) => UUIDsEqual(b.UserID, OwnerUserId));
    if (ownerBindings.length === 0) {
        // Strict fail-closed: zero bindings NEVER grants access to an agent or application.
        return { Allowed: false, Reason: 'binding_required' };
    }

    const md = MetadataProvider ?? Metadata.Provider; // global-provider-ok: entity metadata lookup fallback
    const agentsEntityId = md?.EntityByName(AI_AGENTS_ENTITY_NAME)?.ID ?? null;
    const appsEntityId = md?.EntityByName(APPLICATIONS_ENTITY_NAME)?.ID ?? null;

    const agentBinding = agentId
        ? ownerBindings.find((b) => bindingMatchesTarget(b, AI_AGENTS_ENTITY_NAME, agentsEntityId, agentId)) ?? null
        : null;
    const appBinding = appId
        ? ownerBindings.find((b) => bindingMatchesTarget(b, APPLICATIONS_ENTITY_NAME, appsEntityId, appId)) ?? null
        : null;

    if (agentId) {
        // When an Agent identity is present, an enabled Agent binding is mandatory (never bypassed by an App binding).
        if (!agentBinding || !agentBinding.IsEnabled) {
            return { Allowed: false, Reason: 'not_bound_or_disabled' };
        }
        // If ApplicationId also has an explicit disabled binding, fail closed; if enabled, intersect scopes.
        if (appBinding && !appBinding.IsEnabled) {
            return { Allowed: false, Reason: 'not_bound_or_disabled' };
        }
        const parsedAgentScopes = ParseBindingAllowedScopesStrict(agentBinding.AllowedScopesJSON);
        if (!parsedAgentScopes.Valid) {
            return { Allowed: false, Reason: 'invalid_binding_scopes' };
        }
        let effectiveScopes: readonly string[] | null = parsedAgentScopes.Scopes;
        if (appBinding && appBinding.IsEnabled) {
            const parsedAppScopes = ParseBindingAllowedScopesStrict(appBinding.AllowedScopesJSON);
            if (!parsedAppScopes.Valid) {
                return { Allowed: false, Reason: 'invalid_binding_scopes' };
            }
            effectiveScopes = intersectScopeAllowlists(effectiveScopes, parsedAppScopes.Scopes);
        }
        if (!areScopesSatisfied(effectiveScopes, params.RequiredScopes)) {
            return { Allowed: false, Reason: 'scope_denied' };
        }
        return {
            Allowed: true,
            AccountType: accountType,
            AllowedScopes: effectiveScopes,
        };
    }

    // ApplicationId-only invocation (no AgentId)
    if (!appBinding || !appBinding.IsEnabled) {
        return { Allowed: false, Reason: 'not_bound_or_disabled' };
    }
    const parsedAppScopes = ParseBindingAllowedScopesStrict(appBinding.AllowedScopesJSON);
    if (!parsedAppScopes.Valid) {
        return { Allowed: false, Reason: 'invalid_binding_scopes' };
    }
    if (!areScopesSatisfied(parsedAppScopes.Scopes, params.RequiredScopes)) {
        return { Allowed: false, Reason: 'scope_denied' };
    }

    return {
        Allowed: true,
        AccountType: accountType,
        AllowedScopes: parsedAppScopes.Scopes,
    };
}

/**
 * Canonical `MJ: Authorizations` capability name governing access to the
 * `Organization Connectors` administration tab and `/oauth/connected-accounts/:typeCode/org-enabled`.
 */
export const CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION =
    'Connected Accounts: Manage Organization Connectors';

/**
 * Minimal provider metadata surface needed to evaluate organization-connector management authority
 * without reaching for the global `Metadata.Provider` singleton.
 */
export type ConnectedAccountAuthorizationMetadata = Pick<IMetadataProvider, 'Authorizations'> &
    Partial<Pick<IMetadataProvider, 'AuthorizationRoles'>>;

/**
 * Shared client + server check for whether `user` can view/manage **Organization Connectors**
 * (both the Explorer `Organization Connectors` tab and `POST /oauth/connected-accounts/:typeCode/org-enabled`).
 *
 * Evaluation is strictly fail-closed:
 * 1. Missing/empty `user.ID` -> `false`.
 * 2. `User.Type?.trim().toLowerCase() === 'owner'` or `WellKnownUserSource.Instance.IsSystemUser(user)` -> `true`.
 * 3. Active `MJ: Authorizations` `'Connected Accounts: Manage Organization Connectors'` evaluated with
 *    ancestors and fail-closed explicit `Deny` precedence (matching `EvaluateActionRunAuthorization`).
 */
export function CanUserManageOrganizationConnectors(
    user: UserInfo | null | undefined,
    provider?: ConnectedAccountAuthorizationMetadata | null
): boolean {
    if (!user?.ID?.trim()) {
        return false;
    }
    // User.Type is NCHAR(15) on SQL Server and can be space-padded (e.g. 'Owner          ').
    if (
        user.Type?.trim().toLowerCase() === 'owner' ||
        WellKnownUserSource.Instance.IsSystemUser(user)
    ) {
        return true;
    }
    const authorizations: AuthorizationInfo[] =
        provider && Array.isArray(provider.Authorizations) ? provider.Authorizations : [];
    if (authorizations.length === 0) {
        return false;
    }
    const targetAuth = authorizations.find(
        (a) =>
            a.Name?.trim().toLowerCase() === CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION.toLowerCase()
    );
    if (!targetAuth || !targetAuth.IsActive) {
        return false;
    }
    const authorizationRoles = provider?.AuthorizationRoles;
    if (Array.isArray(authorizationRoles)) {
        return userHoldsAuthorizationWithExplicitDeny(targetAuth, user, authorizations, authorizationRoles);
    }
    return new AuthorizationEvaluator().UserCanExecuteWithAncestors(targetAuth, user, authorizations);
}

function userHoldsAuthorizationWithExplicitDeny(
    targetAuth: AuthorizationInfo,
    user: UserInfo,
    authorizations: readonly AuthorizationInfo[],
    authorizationRoles: readonly AuthorizationRoleInfo[]
): boolean {
    const userRoleIDs = (user.UserRoles ?? []).map((ur) => ur.RoleID);
    const userGrants = FilterByUUIDs(authorizationRoles, userRoleIDs, (g) => g.RoleID);
    const grantTypesFor = (auth: AuthorizationInfo): AuthorizationRoleType[] =>
        userGrants.filter((g) => UUIDsEqual(g.AuthorizationID, auth.ID)).map((g) => g.AuthorizationType());

    // Fail closed if the target authorization itself is inactive or explicitly denied to any of user's roles.
    if (!targetAuth.IsActive || grantTypesFor(targetAuth).includes(AuthorizationRoleType.Deny)) {
        return false;
    }
    const authsById = IndexByUUID(authorizations);
    const visited = new Set<string>();
    let node: AuthorizationInfo | undefined = targetAuth;
    while (node && !visited.has(NormalizeUUID(node.ID))) {
        const types = grantTypesFor(node);
        if (node.IsActive && types.includes(AuthorizationRoleType.Allow) && !types.includes(AuthorizationRoleType.Deny)) {
            return true;
        }
        visited.add(NormalizeUUID(node.ID));
        node = node.ParentID ? authsById.Get(node.ParentID) : undefined;
    }
    return false;
}
