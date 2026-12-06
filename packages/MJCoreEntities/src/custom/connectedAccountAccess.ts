import { type IMetadataProvider, Metadata, RunView, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
} from '../generated/entities/__mj';
import {
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from './meetingProviderConstants';

const AI_AGENTS_ENTITY_NAME = 'MJ: AI Agents';
const APPLICATIONS_ENTITY_NAME = 'MJ: Applications';

/** Valid environment variable prefix pattern preventing arbitrary env-var exfiltration (e.g. AZURE_*, AWS_*). */
const ALLOWED_ENV_PREFIX_REGEX = /^OAUTH_[A-Z0-9_]+$/;
/** Private, loopback, link-local, or internal hostnames/IPv4 ranges blocked from server-side OAuth fetches (SSRF). */
const PRIVATE_OR_LOOPBACK_HOST_PATTERNS: readonly RegExp[] = [
    /^localhost$/i,
    /\.localhost$/i,
    /\.local$/i,
    /\.internal$/i,
    /^127\./,
    /^10\./,
    /^192\.168\./,
    /^169\.254\./,
    /^0\./,
    /^172\.(1[6-9]|2\d|3[0-1])\./,
    /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
    /^\[?::\]?$/i,
    /^\[?::1\]?$/i,
    /^\[?fe80:/i,
    /^\[?fc[0-9a-f]{2}:/i,
    /^\[?fd[0-9a-f]{2}:/i,
    /^\[?::ffff:/i,
];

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
 * Validates that an OAuth endpoint URL template (`authorizeUrl`, `tokenUrl`, `userInfoUrl`) is strictly
 * `https:`, carries no embedded credentials, contains no `{accessToken}` placeholder, and does not
 * target loopback, link-local, metadata, or RFC 1918/4193 private addresses.
 */
export function ValidateConnectedAccountOAuthUrl(rawTemplate: string, fieldName: string): string | null {
    const trimmed = (rawTemplate ?? '').trim();
    if (!trimmed) {
        return `${fieldName} is required.`;
    }
    if (/\{accessToken\}/i.test(trimmed)) {
        return `${fieldName} must not interpolate {accessToken} into URLs; use Authorization headers instead.`;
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
    const host = parsed.hostname.trim().toLowerCase();
    if (!host || PRIVATE_OR_LOOPBACK_HOST_PATTERNS.some((rx) => rx.test(host))) {
        return `${fieldName} cannot target loopback, link-local, or private network hosts.`;
    }
    return null;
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

function parseBindingScopesStrict(raw: string | null | undefined): { Valid: boolean; Scopes: string[] | null } {
    if (!raw || !raw.trim()) {
        return { Valid: true, Scopes: null };
    }
    const parsed = SafeJSONParse<unknown>(raw);
    if (
        !Array.isArray(parsed) ||
        parsed.some((item) => typeof item !== 'string' || item.trim().length === 0)
    ) {
        return { Valid: false, Scopes: null };
    }
    // Preserve explicit empty array `[]` as zero permitted scopes (never widen to `null` = all scopes).
    const cleaned = parsed.map((item) => item.trim());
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
 *    disabled bindings DENY access, and malformed or insufficient `AllowedScopesJSON` DENIES access.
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

    const matchingBinding = ownerBindings.find((b) => {
        if (agentId && bindingMatchesTarget(b, AI_AGENTS_ENTITY_NAME, agentsEntityId, agentId)) {
            return true;
        }
        if (appId && bindingMatchesTarget(b, APPLICATIONS_ENTITY_NAME, appsEntityId, appId)) {
            return true;
        }
        return false;
    });

    if (!matchingBinding || !matchingBinding.IsEnabled) {
        return { Allowed: false, Reason: 'not_bound_or_disabled' };
    }

    const parsedScopes = parseBindingScopesStrict(matchingBinding.AllowedScopesJSON);
    if (!parsedScopes.Valid) {
        return { Allowed: false, Reason: 'invalid_binding_scopes' };
    }
    if (!areScopesSatisfied(parsedScopes.Scopes, params.RequiredScopes)) {
        return { Allowed: false, Reason: 'scope_denied' };
    }

    return {
        Allowed: true,
        AccountType: accountType,
        AllowedScopes: parsedScopes.Scopes,
    };
}
