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
export interface WorkSurfaceSelectedChannel {
    id: string;
    name?: string;
}

/** Participant entry stored in `WorkActivity.ParticipantsJSON`. */
export interface WorkActivityParticipant {
    name?: string;
    address?: string;
    role?: string;
}
