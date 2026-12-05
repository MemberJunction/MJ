import type {
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkSurfaceTypeEntity,
    WorkActivityKind,
    WorkActivityParticipant,
    WorkSurfaceExclusionRules,
    WorkSurfaceSelectedChannel,
} from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';

/** Server-only OAuth bundle resolved strictly for the owning user's connected account. */
export interface WorkSurfaceOAuthContext {
    ConnectedAccount: MJUserConnectedAccountEntity;
    AccessToken: string;
}

/**
 * Ephemeral item returned by a {@link BaseWorkSurfaceSource} subclass during sync or fetch.
 * Notice: `SnippetForSummary` is used ONLY in memory to generate a short summary and is NEVER
 * persisted as a raw body column in `MJ: Work Activities`.
 */
export interface ObservedWorkSurfaceItem {
    ExternalItemKey: string;
    ExternalThreadKey?: string | null;
    ChannelOrFolderKey?: string | null;
    ActivityKind: WorkActivityKind;
    SubjectOrTitle?: string | null;
    Participants?: readonly WorkActivityParticipant[];
    OccurredAt: Date;
    DeepLinkURL?: string | null;
    SensitivityLabel?: string | null;
    IsPrivate?: boolean;
    IsDirectMessage?: boolean;
    SenderAddress?: string | null;
    FolderOrLabelKeys?: readonly string[];
    /** Ephemeral preview/text passed to the summarizer in memory only — never stored raw. */
    SnippetForSummary?: string | null;
    SourceEntityID?: string | null;
    SourceRecordID?: string | null;
}

/** Batch returned by {@link BaseWorkSurfaceSource.ListChanges}. */
export interface WorkSurfaceChangeBatch {
    Items: readonly ObservedWorkSurfaceItem[];
    NextCursor: string | null;
}

/** Webhook verification result returned by {@link BaseWorkSurfaceSource.VerifyNotification}. */
export interface WorkSurfaceNotificationVerificationResult {
    Valid: boolean;
    Reason?: string;
    ExternalItemKeys?: readonly string[];
    SubscriptionExternalID?: string | null;
}

/** Outcome of summarizing a single observed work-surface item. */
export interface WorkSurfaceSummaryResult {
    Summary: string;
    CostUSD: number;
}

/** Injectable summarizer seam for {@link BaseWorkSurfaceSource} (deterministic in unit tests). */
export interface IWorkSurfaceSummarizer {
    Summarize(
        item: ObservedWorkSurfaceItem,
        surfaceType: MJWorkSurfaceTypeEntity
    ): Promise<WorkSurfaceSummaryResult>;
}

/** Aggregate result returned by {@link BaseWorkSurfaceSource.SyncForUserPreference}. */
export interface WorkSurfaceSyncResult {
    SurfaceCode: string;
    PreferenceID: string;
    Status: 'Synced' | 'Disabled' | 'NotConnected' | 'CostCapReached' | 'Error';
    ItemsFetched: number;
    ItemsExcluded: number;
    ItemsDeduplicated: number;
    ItemsRecorded: number;
    SpendAddedUSD: number;
    NextCursor: string | null;
    ErrorMessage?: string;
}

function normalizeToken(value: string | null | undefined): string {
    return (value ?? '').trim().toLowerCase();
}

function normalizeTokenSet(values: readonly string[] | undefined): Set<string> {
    const out = new Set<string>();
    if (!values) {
        return out;
    }
    for (const v of values) {
        const clean = normalizeToken(v);
        if (clean.length > 0) {
            out.add(clean);
        }
    }
    return out;
}

function extractEmailDomain(address: string | null | undefined): string {
    const normalized = normalizeToken(address);
    const atIndex = normalized.lastIndexOf('@');
    return atIndex > 0 && atIndex < normalized.length - 1 ? normalized.slice(atIndex + 1) : '';
}

/** Safely parses `UserWorkSurfacePreference.ExclusionsJSON`. */
export function ParseWorkSurfaceExclusionRules(
    raw: string | null | undefined
): WorkSurfaceExclusionRules {
    if (!raw || !raw.trim()) {
        return {};
    }
    const parsed = SafeJSONParse<WorkSurfaceExclusionRules>(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
    }
    return parsed;
}

/** Safely parses `UserWorkSurfacePreference.SelectedChannelsJSON`. */
export function ParseWorkSurfaceSelectedChannels(
    raw: string | null | undefined
): WorkSurfaceSelectedChannel[] {
    if (!raw || !raw.trim()) {
        return [];
    }
    const parsed = SafeJSONParse<WorkSurfaceSelectedChannel[]>(raw);
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed.filter(
        (entry): entry is WorkSurfaceSelectedChannel =>
            Boolean(entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id.trim().length > 0)
    );
}

/**
 * Pure pre-write exclusion gate evaluated BEFORE any LLM summarization or database write.
 * Returns a non-null exclusion reason when the item MUST be dropped (leaving zero activity rows
 * and zero summaries), or `null` when the item is permitted.
 */
export function EvaluateWorkSurfaceExclusion(
    item: ObservedWorkSurfaceItem,
    surfaceType: Pick<MJWorkSurfaceTypeEntity, 'SupportsChannelSelection' | 'SupportsDirectMessages'>,
    preference: Pick<
        MJUserWorkSurfacePreferenceEntity,
        'IncludeDirectMessages' | 'SelectedChannelsJSON' | 'ExclusionsJSON'
    >
): string | null {
    const rules = ParseWorkSurfaceExclusionRules(preference.ExclusionsJSON);

    // 1. Private calendar events / private items are excluded by default unless explicitly opted in.
    if (item.IsPrivate && rules.excludePrivateEvents !== false) {
        return 'private_event';
    }

    // 2. Separate direct-message switch (off by default).
    if (item.IsDirectMessage && !preference.IncludeDirectMessages) {
        return 'direct_messages_disabled';
    }

    // 3. Sensitivity labels (e.g. Strictly Confidential, Private, Attorney-Client Privileged).
    const excludedLabels = normalizeTokenSet(rules.sensitivityLabels);
    const itemSensitivity = normalizeToken(item.SensitivityLabel);
    if (itemSensitivity && excludedLabels.has(itemSensitivity)) {
        return `sensitivity_label:${itemSensitivity}`;
    }

    // 4. Channel allowlist for chat surfaces (Slack / Teams) when not a direct message.
    const itemChannel = normalizeToken(item.ChannelOrFolderKey);
    if (surfaceType.SupportsChannelSelection && !item.IsDirectMessage) {
        const selectedChannels = ParseWorkSurfaceSelectedChannels(preference.SelectedChannelsJSON);
        const allowedSet = new Set(selectedChannels.map((c) => normalizeToken(c.id)));
        if (!itemChannel || !allowedSet.has(itemChannel)) {
            return 'channel_not_selected';
        }
    }

    // 5. Explicit channel exclusions.
    const excludedChannels = normalizeTokenSet(rules.channels);
    if (itemChannel && excludedChannels.has(itemChannel)) {
        return `excluded_channel:${itemChannel}`;
    }

    // 6. Folder and label exclusions (mail folders, Gmail labels, calendars).
    const excludedFolders = normalizeTokenSet(rules.folders);
    const excludedMailLabels = normalizeTokenSet(rules.labels);
    const allFolderKeys = [
        ...(itemChannel ? [itemChannel] : []),
        ...(item.FolderOrLabelKeys ?? []).map((k) => normalizeToken(k)).filter(Boolean),
    ];
    for (const key of allFolderKeys) {
        if (excludedFolders.has(key)) {
            return `excluded_folder:${key}`;
        }
        if (excludedMailLabels.has(key)) {
            return `excluded_label:${key}`;
        }
    }

    // 7. Sender & domain exclusions.
    const excludedSenders = normalizeTokenSet(rules.senders);
    const excludedDomains = normalizeTokenSet(rules.domains);
    const candidateAddresses = new Set<string>();
    const senderAddr = normalizeToken(item.SenderAddress);
    if (senderAddr) {
        candidateAddresses.add(senderAddr);
    }
    for (const participant of item.Participants ?? []) {
        const addr = normalizeToken(participant.address);
        if (addr && (!participant.role || normalizeToken(participant.role) === 'from' || normalizeToken(participant.role) === 'organizer' || normalizeToken(participant.role) === 'sender')) {
            candidateAddresses.add(addr);
        }
    }
    for (const addr of candidateAddresses) {
        if (excludedSenders.has(addr)) {
            return `excluded_sender:${addr}`;
        }
        const domain = extractEmailDomain(addr);
        if (domain && excludedDomains.has(domain)) {
            return `excluded_domain:${domain}`;
        }
    }

    return null;
}

/** Formats a UTC YYYY-MM-DD calendar date string for rolling daily cost-cap checks. */
export function FormatUtcDateKey(date: Date = new Date()): string {
    return date.toISOString().slice(0, 10);
}
