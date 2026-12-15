import type {
    MJWorkActivityEntity,
    MJWorkSurfaceTypeEntity,
} from '../generated/entity_subclasses';

/** Canonical entity name for `WorkSurfaceType`. */
export const WORK_SURFACE_TYPE_ENTITY_NAME = 'MJ: Work Surface Types' as const;

/** Canonical entity name for `UserWorkSurfacePreference`. */
export const USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME = 'MJ: User Work Surface Preferences' as const;

/** Canonical entity name for `WorkActivity`. */
export const WORK_ACTIVITY_ENTITY_NAME = 'MJ: Work Activities' as const;

/** Hardcoded `Entity.ID` of `MJ: User Work Surface Preferences` (for audit log linkage). */
export const USER_WORK_SURFACE_PREFERENCE_ENTITY_ID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' as const;

/** Hardcoded `AuditLogType.ID` for `Work Surface Admin Opt-In` (R1). */
export const WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_ID = 'C4100003-8A2B-4E91-9D31-000000000001' as const;

/** Canonical `AuditLogType.Name` for `Work Surface Admin Opt-In` (R1). */
export const WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_NAME = 'Work Surface Admin Opt-In' as const;

/** Machine-readable error code returned when an administrator attempts to re-enable a work surface over a sticky user opt-out (R1). */
export const ERR_USER_OPTED_OUT_STICKY = 'ERR_USER_OPTED_OUT_STICKY' as const;

/** Machine-readable error code returned when a non-System caller attempts to delete a preference row that records a sticky user opt-out (B3 / R1). */
export const ERR_USER_OPTED_OUT_STICKY_DELETE = 'ERR_USER_OPTED_OUT_STICKY_DELETE' as const;

/** Machine-readable error code returned when a non-System caller attempts to delete another user's work surface preference row (B3 / R1). */
export const ERR_PREFERENCE_DELETE_DENIED = 'ERR_PREFERENCE_DELETE_DENIED' as const;

/** Machine-readable error code returned when an administrator attempts to pre-select channels while creating another user's work surface preference (SF1 / R1). */
export const ERR_ADMIN_CANNOT_PRESELECT_CHANNELS = 'ERR_ADMIN_CANNOT_PRESELECT_CHANNELS' as const;

/** Machine-readable error code returned when a non-self administrator attempts to supply ExclusionsJSON or SelectedChannelsJSON on an existing user preference (SF2). */
export const ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE = 'ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE' as const;

/** Machine-readable error code returned when a caller without Owner/System privileges attempts an administrator work-surface opt-in (R1 / B2). */
export const ERR_WORK_SURFACE_ADMIN_REQUIRED = 'ERR_WORK_SURFACE_ADMIN_REQUIRED' as const;

/** Machine-readable error code returned when a non-owner attempts to delete another user's Home Thread notes on disconnect (R4). */
export const ERR_WORK_SURFACE_NOTES_DELETE_DENIED = 'ERR_WORK_SURFACE_NOTES_DELETE_DENIED' as const;

/** Machine-readable error code returned when a work-activity store detects a cross-user read or write attempt (F9). */
export const ERR_WORK_ACTIVITY_CROSS_USER_DENIED = 'ERR_WORK_ACTIVITY_CROSS_USER_DENIED' as const;

/** Machine-readable error code returned when a work-activity store is invoked without a valid ownerUser (F9). */
export const ERR_WORK_ACTIVITY_OWNER_REQUIRED = 'ERR_WORK_ACTIVITY_OWNER_REQUIRED' as const;

/** Fallback per-surface daily USD cap used only when a `WorkSurfaceType` omits `DefaultDailyCostCapUSD`. */
export const DEFAULT_SURFACE_DAILY_COST_CAP_USD = 1;

/**
 * Fixed primary key UUIDs seeded in `metadata/work-surface-types/.work-surface-types.json`.
 */
export const WORK_SURFACE_TYPE_IDS = Object.freeze({
    MICROSOFT_MAIL: 'C4100001-8A2B-4E91-9D31-000000000001',
    GMAIL: 'C4100001-8A2B-4E91-9D31-000000000002',
    MICROSOFT_CALENDAR: 'C4100001-8A2B-4E91-9D31-000000000003',
    GOOGLE_CALENDAR: 'C4100001-8A2B-4E91-9D31-000000000004',
    SLACK: 'C4100001-8A2B-4E91-9D31-000000000005',
    TEAMS_CHAT: 'C4100001-8A2B-4E91-9D31-000000000006',
    GOOGLE_CHAT: 'FDF5905C-26F1-4773-9D05-CAFF3459C6D7',
} as const);

/**
 * Fixed primary key UUID seeded in `metadata/conversation-detail-sources/.conversation-detail-sources.json`
 * for proactive home-thread items surfaced from observed work surfaces (strictly untrusted info, never instruction).
 */
export const OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID = '4E7B2C19-8D41-4A6F-9E23-1C8F5A40B901' as const;

/** Derived entity union for `WorkSurfaceType.Category`. */
export type WorkSurfaceCategory = MJWorkSurfaceTypeEntity['Category'];

/** Derived entity union for `WorkActivity.ActivityKind`. */
export type WorkActivityKind = MJWorkActivityEntity['ActivityKind'];

/** Derived entity union for `WorkActivity.AttentionStatus`. */
export type WorkActivityAttentionStatus = MJWorkActivityEntity['AttentionStatus'];

/** Per-user exclusion rules stored in `UserWorkSurfacePreference.ExclusionsJSON`. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface WorkSurfaceExclusionRules {
    senders?: string[];
    domains?: string[];
    channels?: string[];
    folders?: string[];
    labels?: string[];
    sensitivityLabels?: string[];
    excludePrivateEvents?: boolean;
}

/** Selected channel entry stored in `UserWorkSurfacePreference.SelectedChannelsJSON`. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface WorkSurfaceSelectedChannel {
    id: string;
    name?: string;
}

/** Participant entry stored in `WorkActivity.ParticipantsJSON`. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface WorkActivityParticipant {
    name?: string;
    address?: string;
    role?: string;
}

/**
 * Sensitivity labels excluded by default across mail and calendar work surfaces (F11).
 * Microsoft Graph `private`, `confidential`, and `personal` items (and Google Calendar
 * `private` / `confidential` events) are dropped before summarization or storage.
 */
export const DEFAULT_EXCLUDED_SENSITIVITY_LABELS: readonly string[] = Object.freeze([
    'private',
    'confidential',
    'personal',
]);

/**
 * Returns `true` when a channel selection identifier matches a direct-message or 1:1/group-chat
 * pattern on Slack or Microsoft Teams (F13).
 *
 * Refused patterns:
 * - Slack 1:1 DM channel IDs (`D...`, e.g. `D01234567`, `D_999`)
 * - Microsoft Teams 1:1 DM chat IDs (`19:...@unq.gbl.spaces`, bare or wrapped as `team::chatId`)
 * - Microsoft Teams group/meeting chat IDs (`19:...@thread.v2`; real Teams channels use `@thread.tacv2` or `@thread.skype`)
 * - Explicit DM/chat prefixes (`chat:`, `dm:`, `im:`, `mpim:`)
 */
export function IsDirectMessageChannelId(rawId: string | null | undefined): boolean {
    const trimmed = (rawId ?? '').trim();
    if (!trimmed) {
        return false;
    }
    const lower = trimmed.toLowerCase();

    if (
        lower.startsWith('chat:') ||
        lower.startsWith('dm:') ||
        lower.startsWith('im:') ||
        lower.startsWith('mpim:')
    ) {
        return true;
    }

    // Check Microsoft Teams DM / group-chat thread suffixes (both bare and `team::id` / `team/id`)
    if (lower.includes('@unq.gbl.spaces') || lower.endsWith('@thread.v2')) {
        return true;
    }

    // Google Chat space resource names (`spaces/<spaceId>`) use opaque base64-like tokens that may
    // begin with `D` (e.g. `spaces/D12345`); their DM status is determined by the Google Chat API
    // `spaceType` (`DIRECT_MESSAGE` / `GROUP_CHAT`), never by a Slack `D...` prefix.
    if (/^spaces\/[a-z0-9_-]+$/i.test(trimmed)) {
        return false;
    }

    // If formatted as `teamId::channelId` or `teamId/channelId` (including leading separators
    // such as `::D0456` or `/D0456`), inspect the channel portion recursively so prefixed forms
    // are refused while a Teams team UUID starting with `d`
    // (e.g. `d51bb773-...::19:abc@thread.tacv2`) is never misclassified.
    const doubleColon = lower.indexOf('::');
    const slash = lower.indexOf('/');
    if (doubleColon >= 0 || slash >= 0) {
        const channelPart =
            doubleColon >= 0 ? trimmed.slice(doubleColon + 2).trim() : trimmed.slice(slash + 1).trim();
        return IsDirectMessageChannelId(channelPart);
    }

    // Slack DM channel IDs start with `D` followed by alphanumeric/underscore tokens (no hyphens).
    if (/^d[a-z0-9_]{2,}$/i.test(trimmed)) {
        return true;
    }

    return false;
}

/** Result of fail-closed validation on `SelectedChannelsJSON` (F13). */
export interface SelectedChannelsValidationResult {
    Valid: boolean;
    Reason?: string;
    DirectMessageChannelIds: string[];
}

/**
 * Validates `SelectedChannelsJSON` fail-closed (F13):
 * - Null, undefined, or whitespace-only values are valid (meaning no channels selected).
 * - Non-empty input MUST parse as a JSON array of objects `{ id: string, name?: string }`
 *   where each `id` is a non-empty string that does not match a direct-message pattern.
 */
export function ValidateSelectedChannelsJson(
    rawSelectedChannelsJson: string | null | undefined
): SelectedChannelsValidationResult {
    if (!rawSelectedChannelsJson || !rawSelectedChannelsJson.trim()) {
        return { Valid: true, DirectMessageChannelIds: [] };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawSelectedChannelsJson);
    } catch {
        return {
            Valid: false,
            Reason: 'SelectedChannelsJSON must be valid JSON.',
            DirectMessageChannelIds: [],
        };
    }
    if (!Array.isArray(parsed)) {
        return {
            Valid: false,
            Reason: 'SelectedChannelsJSON must be a JSON array of channel objects ({ id, name? }).',
            DirectMessageChannelIds: [],
        };
    }
    const invalidDmIds: string[] = [];
    for (const entry of parsed) {
        if (
            !entry ||
            typeof entry !== 'object' ||
            Array.isArray(entry) ||
            !('id' in entry) ||
            typeof (entry as { id?: unknown }).id !== 'string'
        ) {
            return {
                Valid: false,
                Reason: 'Each entry in SelectedChannelsJSON must be an object with a non-empty string "id" property.',
                DirectMessageChannelIds: [],
            };
        }
        const id = (entry as { id: string }).id.trim();
        if (!id) {
            return {
                Valid: false,
                Reason: 'Each entry in SelectedChannelsJSON must have a non-empty string "id" property.',
                DirectMessageChannelIds: [],
            };
        }
        if (IsDirectMessageChannelId(id)) {
            invalidDmIds.push(id);
        }
    }
    if (invalidDmIds.length > 0) {
        return {
            Valid: false,
            Reason: `SelectedChannelsJSON cannot contain direct-message IDs (${invalidDmIds.join(', ')}); use the separate IncludeDirectMessages opt-in switch instead.`,
            DirectMessageChannelIds: invalidDmIds,
        };
    }
    return { Valid: true, DirectMessageChannelIds: [] };
}

/**
 * Inspects a raw `SelectedChannelsJSON` string and returns any entries whose `id` matches a
 * direct-message pattern (F13).
 */
export function FindDirectMessageChannelIds(rawSelectedChannelsJson: string | null | undefined): string[] {
    if (!rawSelectedChannelsJson || !rawSelectedChannelsJson.trim()) {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(rawSelectedChannelsJson);
        if (!Array.isArray(parsed)) {
            return [];
        }
        const invalid: string[] = [];
        for (const entry of parsed) {
            if (entry && typeof entry === 'object' && 'id' in entry && typeof entry.id === 'string') {
                const id = entry.id.trim();
                if (id && IsDirectMessageChannelId(id)) {
                    invalid.push(id);
                }
            }
        }
        return invalid;
    } catch {
        return [];
    }
}

/** Result of fail-closed validation on `ExclusionsJSON` (F10 / F13). */
export interface ExclusionsValidationResult {
    Valid: boolean;
    Reason?: string;
}

const EXCLUSION_LIST_KEYS: ReadonlyArray<
    keyof Pick<
        WorkSurfaceExclusionRules,
        'senders' | 'domains' | 'channels' | 'folders' | 'labels' | 'sensitivityLabels'
    >
> = ['senders', 'domains', 'channels', 'folders', 'labels', 'sensitivityLabels'];

/**
 * Validates `ExclusionsJSON` fail-closed:
 * - Null, undefined, or whitespace-only values are valid.
 * - Non-empty input MUST parse as a plain JSON object whose array properties contain only strings
 *   and whose `excludePrivateEvents` (when present) is a boolean.
 */
export function ValidateExclusionsJson(
    rawExclusionsJson: string | null | undefined
): ExclusionsValidationResult {
    if (!rawExclusionsJson || !rawExclusionsJson.trim()) {
        return { Valid: true };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawExclusionsJson);
    } catch {
        return { Valid: false, Reason: 'ExclusionsJSON must be valid JSON.' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { Valid: false, Reason: 'ExclusionsJSON must be a JSON object.' };
    }
    const obj = parsed as Record<string, unknown>;
    for (const key of EXCLUSION_LIST_KEYS) {
        const val = obj[key];
        if (val === undefined) {
            continue;
        }
        if (!Array.isArray(val) || !val.every((entry) => typeof entry === 'string')) {
            return {
                Valid: false,
                Reason: `ExclusionsJSON.${key} must be an array of strings.`,
            };
        }
    }
    if (obj['excludePrivateEvents'] !== undefined && typeof obj['excludePrivateEvents'] !== 'boolean') {
        return {
            Valid: false,
            Reason: 'ExclusionsJSON.excludePrivateEvents must be a boolean.',
        };
    }
    return { Valid: true };
}

function normalizeExclusionToken(value: unknown): string {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeExclusionTokenSet(values: readonly unknown[] | undefined): Set<string> {
    const out = new Set<string>();
    if (!Array.isArray(values)) {
        return out;
    }
    for (const v of values) {
        const clean = normalizeExclusionToken(v);
        if (clean) {
            out.add(clean);
        }
    }
    return out;
}

function extractDomainFromAddress(address: string | null | undefined): string {
    const normalized = normalizeExclusionToken(address);
    const atIndex = normalized.lastIndexOf('@');
    return atIndex > 0 && atIndex < normalized.length - 1 ? normalized.slice(atIndex + 1) : '';
}

/**
 * Normalizes a channel identifier into all equivalent matching forms (`team::chan`, `team/chan`,
 * and bare `chan`) for consistent channel-selection and exclusion comparisons across server and
 * agent packages.
 */
export function ExpandWorkSurfaceChannelMatchKeys(rawId: string): string[] {
    const clean = normalizeExclusionToken(rawId);
    if (!clean) {
        return [];
    }
    const keys = new Set<string>([clean]);
    const doubleColon = clean.indexOf('::');
    if (doubleColon > 0 && doubleColon + 2 < clean.length) {
        const team = clean.slice(0, doubleColon).trim();
        const chan = clean.slice(doubleColon + 2).trim();
        keys.add(`${team}::${chan}`);
        keys.add(`${team}/${chan}`);
        keys.add(chan);
    } else {
        const slash = clean.indexOf('/');
        if (slash > 0 && slash + 1 < clean.length) {
            const team = clean.slice(0, slash).trim();
            const chan = clean.slice(slash + 1).trim();
            keys.add(`${team}::${chan}`);
            keys.add(`${team}/${chan}`);
            keys.add(chan);
        }
    }
    return [...keys];
}

/**
 * Evaluates whether a persisted `MJ: Work Activities` row matches a user's `ExclusionsJSON` rules
 * (or default restricted sensitivity labels) so both retroactive purges (F10) and live attention
 * pass re-checks share identical semantics.
 */
export function DoesStoredWorkActivityMatchExclusions(
    activity: Pick<MJWorkActivityEntity, 'ChannelOrFolderKey' | 'SensitivityLabel' | 'ParticipantsJSON'>,
    exclusions: WorkSurfaceExclusionRules
): boolean {
    const sensitivity = normalizeExclusionToken(activity.SensitivityLabel);
    if (sensitivity) {
        if (sensitivity === 'private' && exclusions.excludePrivateEvents !== false) {
            return true;
        }
        const defaultRestricted = new Set(
            DEFAULT_EXCLUDED_SENSITIVITY_LABELS.filter((l) => l !== 'private')
        );
        const userLabels = normalizeExclusionTokenSet(exclusions.sensitivityLabels);
        if (defaultRestricted.has(sensitivity) || userLabels.has(sensitivity)) {
            return true;
        }
    }

    const channelOrFolder = normalizeExclusionToken(activity.ChannelOrFolderKey);
    if (channelOrFolder) {
        const rowKeys = ExpandWorkSurfaceChannelMatchKeys(channelOrFolder);
        const excludedChannels = normalizeExclusionTokenSet(exclusions.channels);
        const excludedFolders = normalizeExclusionTokenSet(exclusions.folders);
        const excludedLabels = normalizeExclusionTokenSet(exclusions.labels);
        for (const key of rowKeys) {
            if (excludedChannels.has(key) || excludedFolders.has(key) || excludedLabels.has(key)) {
                return true;
            }
        }
    }

    const excludedSenders = normalizeExclusionTokenSet(exclusions.senders);
    const excludedDomains = normalizeExclusionTokenSet(exclusions.domains);
    if (excludedSenders.size > 0 || excludedDomains.size > 0) {
        let participants: WorkActivityParticipant[] | null = null;
        if (activity.ParticipantsJSON) {
            try {
                const parsed: unknown = JSON.parse(activity.ParticipantsJSON);
                if (Array.isArray(parsed)) {
                    participants = parsed as WorkActivityParticipant[];
                }
            } catch {
                participants = null;
            }
        }
        if (Array.isArray(participants)) {
            for (const p of participants) {
                const role = normalizeExclusionToken(p?.role);
                if (role && role !== 'from' && role !== 'organizer' && role !== 'sender') {
                    continue;
                }
                const addr = normalizeExclusionToken(p?.address);
                if (!addr) {
                    continue;
                }
                if (excludedSenders.has(addr)) {
                    return true;
                }
                const domain = extractDomainFromAddress(addr);
                if (domain && excludedDomains.has(domain)) {
                    return true;
                }
            }
        }
    }

    return false;
}

/**
 * Evaluates whether a stored `MJ: Work Activities` row is still permitted by a live
 * `UserWorkSurfacePreference` snapshot (enabled, DM opt-in, explicit channel selection, and
 * exclusions). Used by the attention pass before evaluating or posting Home Thread notes.
 */
export function IsStoredWorkActivityAllowedByPreference(
    activity: Pick<
        MJWorkActivityEntity,
        'ActivityKind' | 'ChannelOrFolderKey' | 'SensitivityLabel' | 'ParticipantsJSON'
    >,
    surfaceSupportsChannelSelection: boolean,
    snapshot: {
        IsEnabled: boolean;
        IncludeDirectMessages: boolean;
        SelectedChannelsJSON: string | null;
        ExclusionsJSON: string | null;
    }
): boolean {
    if (!snapshot.IsEnabled) {
        return false;
    }
    if (activity.ActivityKind === 'Direct Message' && !snapshot.IncludeDirectMessages) {
        return false;
    }
    if (surfaceSupportsChannelSelection && activity.ActivityKind !== 'Direct Message') {
        const selectedKeys = new Set<string>();
        if (snapshot.SelectedChannelsJSON && snapshot.SelectedChannelsJSON.trim()) {
            try {
                const parsed: unknown = JSON.parse(snapshot.SelectedChannelsJSON);
                if (Array.isArray(parsed)) {
                    for (const entry of parsed) {
                        if (entry && typeof entry === 'object' && 'id' in entry && typeof entry.id === 'string') {
                            for (const k of ExpandWorkSurfaceChannelMatchKeys(entry.id)) {
                                selectedKeys.add(k);
                            }
                        }
                    }
                }
            } catch {
                return false;
            }
        }
        if (selectedKeys.size === 0) {
            return false;
        }
        const rowKeys = ExpandWorkSurfaceChannelMatchKeys(activity.ChannelOrFolderKey ?? '');
        if (rowKeys.length === 0 || !rowKeys.some((k) => selectedKeys.has(k))) {
            return false;
        }
    }
    let exclusions: WorkSurfaceExclusionRules = {};
    if (snapshot.ExclusionsJSON && snapshot.ExclusionsJSON.trim()) {
        try {
            const parsed: unknown = JSON.parse(snapshot.ExclusionsJSON);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                exclusions = parsed as WorkSurfaceExclusionRules;
            }
        } catch {
            return false;
        }
    }
    return !DoesStoredWorkActivityMatchExclusions(activity, exclusions);
}
