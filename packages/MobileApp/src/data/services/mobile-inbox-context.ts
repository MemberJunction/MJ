/**
 * @fileoverview Live MemberJunction Unified Inbox context & mutation helpers backed by
 * registered server Remote Operations (`Inbox.GetThread`, `Inbox.SetStarred`,
 * `Inbox.SubmitLinkFeedback`, `Inbox.RespondToMeetingInvite`).
 *
 * Uses shared L0 `NormalizeMeetingInvite` from `@memberjunction/inbox-core/calendar` so
 * meeting invite URLs are strictly `https:`-validated identically across Web and Mobile.
 */

import {
    Metadata,
    type IMetadataProvider,
    type IRemoteOperationProvider,
    type RemoteOpResult,
    type UserInfo,
} from '@memberjunction/core';
import {
    NormalizeMeetingInvite,
    ResolveEffectiveMeetingMessageType,
    ResolveMeetingResponder,
    ResolveMeetingResponseVerb,
    ShouldCheckMeetingInviteConflicts,
    type CalendarRsvpAction,
} from '@memberjunction/inbox-core/calendar';
import type {
    InboxAttachmentPreviewItem,
    InboxLinkedEntity,
    InboxSemanticLinkKind,
    InboxThreadMeetingInvite,
} from '@/inbox/inbox-triage-state';

export const MOBILE_INBOX_CONTEXT_OPS = {
    GetThread: 'Inbox.GetThread',
    SetStarred: 'Inbox.SetStarred',
    SubmitLinkFeedback: 'Inbox.SubmitLinkFeedback',
    RespondToMeetingInvite: 'Inbox.RespondToMeetingInvite',
} as const;

export interface LiveInboxThreadContext {
    readonly Available: boolean;
    readonly LinkedEntities: readonly InboxLinkedEntity[];
    readonly MeetingInvite: InboxThreadMeetingInvite | null;
    readonly Attachments: readonly InboxAttachmentPreviewItem[];
}

interface RawGetThreadOutput {
    readonly Found?: boolean;
    readonly MessagesJSON?: string;
    readonly LinksJSON?: string;
}

interface RawSimpleOpOutput {
    readonly Success?: boolean;
    readonly ErrorMessage?: string;
}

interface RawRespondInviteOutput {
    readonly Success?: boolean;
    readonly MessageID?: string;
    readonly MeetingInviteJSON?: string;
    readonly ErrorMessage?: string;
}

function resolveOpProvider(provider?: IMetadataProvider): {
    op: IRemoteOperationProvider | null;
    md: IMetadataProvider | undefined;
    user: UserInfo | undefined;
} {
    const md = provider ?? Metadata.Provider;
    if (!md || typeof md !== 'object') return { op: null, md: undefined, user: undefined };
    const candidate = md as Partial<IRemoteOperationProvider>;
    const op =
        typeof candidate.RouteOperation === 'function'
            ? (candidate as IRemoteOperationProvider)
            : null;
    return { op, md, user: md.CurrentUser };
}

function isUnknownOp<T>(res: RemoteOpResult<T>): boolean {
    if (res.Success) return false;
    const code = (res.ResultCode ?? '').trim().toUpperCase();
    return (
        code === 'UNKNOWN_OPERATION' ||
        code === 'NOT_FOUND' ||
        code === 'OPERATION_NOT_FOUND' ||
        code === 'NOT_REGISTERED' ||
        code === 'NOT_SUPPORTED'
    );
}

function safeParseJsonArray(raw: string | undefined): Array<Record<string, unknown>> {
    if (!raw || typeof raw !== 'string') return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');
    } catch {
        return [];
    }
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> | null {
    if (!raw) return null;
    if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
    if (typeof raw !== 'string') return null;
    try {
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

function formatByteSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return 'Attachment';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function inferSemanticKind(entityName: string): InboxSemanticLinkKind {
    const lower = entityName.toLowerCase();
    if (lower.includes('document') || lower.includes('policy') || lower.includes('file')) {
        return 'document';
    }
    if (lower.includes('task') || lower.includes('commitment') || lower.includes('action')) {
        return 'commitment';
    }
    return 'entity';
}

function formatInviteTimeBadge(startIso: string): string | undefined {
    const d = new Date(startIso);
    if (Number.isNaN(d.getTime())) return undefined;
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/**
 * Loads server-FLS-projected thread context (`LinkedEntities`, `MeetingInvite`, `Attachments`)
 * via `Inbox.GetThread` so Mobile Thread Detail renders live production data without bypassing RLS/FLS.
 */
export async function LoadUnifiedInboxThreadContextFromMJ(
    threadId: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<LiveInboxThreadContext> {
    const cleanId = threadId.trim();
    const { op, md, user } = resolveOpProvider(provider);
    if (!cleanId || !op) {
        return { Available: false, LinkedEntities: [], MeetingInvite: null, Attachments: [] };
    }

    try {
        const res = await op.RouteOperation<{ ThreadID: string }, RawGetThreadOutput>(
            MOBILE_INBOX_CONTEXT_OPS.GetThread,
            { ThreadID: cleanId },
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (isUnknownOp(res) || !res.Success || !res.Output?.Found) {
            return { Available: false, LinkedEntities: [], MeetingInvite: null, Attachments: [] };
        }

        const rawLinks = safeParseJsonArray(res.Output.LinksJSON);
        const linkedEntities: InboxLinkedEntity[] = [];
        for (const row of rawLinks) {
            const state = String(row['State'] ?? '').trim().toLowerCase();
            if (state === 'dismissed' || state === 'rejected') continue;
            const linkId = String(row['ID'] ?? '').trim();
            const targetEntityId = String(row['TargetEntityID'] ?? '').trim();
            const entityById =
                targetEntityId && Array.isArray(md?.Entities)
                    ? md.Entities.find((e) => e.ID.toLowerCase() === targetEntityId.toLowerCase())
                    : undefined;
            const entityName =
                String(row['TargetEntity'] ?? '').trim() ||
                entityById?.Name ||
                targetEntityId;
            const recordId = String(row['TargetRecordID'] ?? '').trim();
            if (!entityName || !recordId) continue;
            const label = String(row['TargetDisplayName'] ?? '').trim() || recordId;
            const rawConf = typeof row['Confidence'] === 'number' ? row['Confidence'] : undefined;
            const confidence =
                rawConf !== undefined
                    ? rawConf <= 1
                        ? Math.round(rawConf * 100)
                        : Math.round(rawConf)
                    : undefined;
            linkedEntities.push({
                LinkID: linkId || undefined,
                EntityName: entityName,
                RecordID: recordId,
                Label: label,
                SemanticKind: inferSemanticKind(entityName),
                SourcePath: `MJ Core · ${entityName}`,
                Confidence: confidence,
                Confirmed: state === 'confirmed',
                Dismissed: false,
            });
        }

        const rawMessages = safeParseJsonArray(res.Output.MessagesJSON);
        let meetingInvite: InboxThreadMeetingInvite | null = null;
        const attachments: InboxAttachmentPreviewItem[] = [];
        const seenAttachIds = new Set<string>();

        for (const msg of rawMessages) {
            const msgId = String(msg['ID'] ?? '').trim();
            const meta = safeParseJsonObject(msg['MetadataJSON']);
            if (!meta) continue;

            if (meta['meetingInvite'] && msgId) {
                const normalized = NormalizeMeetingInvite(meta['meetingInvite']);
                if (normalized && normalized.StartISO && normalized.EndISO) {
                    const rawProvider = String(normalized.JoinProvider ?? '').toLowerCase();
                    const providerLabel = rawProvider.includes('team')
                        ? 'Microsoft Teams'
                        : rawProvider.includes('meet')
                          ? 'Google Meet'
                          : rawProvider.includes('zoom')
                            ? 'Zoom'
                            : normalized.JoinProvider ?? null;
                    const myStatus =
                        normalized.MyResponseStatus === 'Accepted' ||
                        normalized.MyResponseStatus === 'Tentative' ||
                        normalized.MyResponseStatus === 'Declined'
                            ? normalized.MyResponseStatus
                            : 'None';
                    const msgContext = {
                        Subject: typeof msg['Subject'] === 'string' ? msg['Subject'] : null,
                        SenderName: typeof msg['SenderName'] === 'string' ? msg['SenderName'] : null,
                        SenderAddress: typeof msg['SenderAddress'] === 'string' ? msg['SenderAddress'] : null,
                    };
                    const effectiveType = ResolveEffectiveMeetingMessageType(normalized, msgContext);
                    const responder = ResolveMeetingResponder(normalized, msgContext);
                    const responseVerb = ResolveMeetingResponseVerb(normalized, msgContext);
                    meetingInvite = {
                        MessageID: msgId,
                        AccountID: typeof msg['AccountID'] === 'string' ? msg['AccountID'] : null,
                        CalendarID: 'primary',
                        ExternalEventID: normalized.EventID ?? null,
                        Title: normalized.Title || String(msg['Subject'] ?? 'Meeting Invite'),
                        StartIso: normalized.StartISO,
                        EndIso: normalized.EndISO,
                        TimeBadgeLabel: formatInviteTimeBadge(normalized.StartISO),
                        Location: normalized.Location ?? null,
                        AttendeeCount: normalized.Attendees?.length,
                        JoinUrl: normalized.JoinUrl ?? null,
                        JoinProviderLabel: providerLabel,
                        MyResponseStatus: myStatus,
                        MeetingMessageType: effectiveType,
                        ResponseVerb: responseVerb,
                        ResponderName: responder?.Name ?? responder?.Email ?? null,
                        IsCancelled: effectiveType === 'Cancellation',
                        CanRespond: ShouldCheckMeetingInviteConflicts(normalized, msgContext) && normalized.CanRespond !== false,
                    };
                }
            }

            const rawAtts = Array.isArray(meta['attachments']) ? meta['attachments'] : [];
            for (let i = 0; i < rawAtts.length; i++) {
                const att = safeParseJsonObject(rawAtts[i]);
                if (!att) continue;
                const fileName = String(att['name'] ?? att['fileName'] ?? att['FileName'] ?? '').trim();
                if (!fileName) continue;
                const attId = String(att['id'] ?? att['ID'] ?? `${msgId}-att-${i}`);
                if (seenAttachIds.has(attId)) continue;
                seenAttachIds.add(attId);
                const sizeBytes = Number(att['size'] ?? att['sizeBytes'] ?? att['SizeBytes'] ?? 0);
                attachments.push({
                    ID: attId,
                    FileName: fileName,
                    MimeType: String(att['contentType'] ?? att['mimeType'] ?? 'application/octet-stream'),
                    SizeLabel: formatByteSize(sizeBytes),
                    PreviewSummary:
                        typeof att['summary'] === 'string' ? att['summary'] : undefined,
                });
            }
        }

        return {
            Available: true,
            LinkedEntities: linkedEntities,
            MeetingInvite: meetingInvite,
            Attachments: attachments,
        };
    } catch {
        return { Available: false, LinkedEntities: [], MeetingInvite: null, Attachments: [] };
    }
}

/** Persists thread star/unstar via `Inbox.SetStarred`. Throws on error so stores roll back cleanly. */
export async function SetUnifiedInboxThreadStarredInMJ(
    threadId: string,
    isStarred: boolean,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<void> {
    const cleanId = threadId.trim();
    if (!cleanId) throw new Error('Thread ID is required to star a thread.');
    const { op, user } = resolveOpProvider(provider);
    if (!op) throw new Error('Star persistence is unavailable on the current provider.');

    const res = await op.RouteOperation<
        { ThreadID: string; IsStarred: boolean },
        RawSimpleOpOutput
    >(
        MOBILE_INBOX_CONTEXT_OPS.SetStarred,
        { ThreadID: cleanId, IsStarred: isStarred },
        (contextUser ?? user) ? { user: contextUser ?? user } : {},
    );
    if (!res.Success || res.Output?.Success === false) {
        throw new Error(res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Unable to update starred state.');
    }
}

/** Persists Confirm/Dismiss feedback on an `MJ: Inbox Entity Links` record via `Inbox.SubmitLinkFeedback`. */
export async function SubmitUnifiedInboxLinkFeedbackInMJ(
    linkId: string,
    action: 'confirm' | 'dismiss',
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<void> {
    const cleanLinkId = linkId.trim();
    if (!cleanLinkId) throw new Error('Link ID is required to submit link feedback.');
    const { op, user } = resolveOpProvider(provider);
    if (!op) throw new Error('Link feedback persistence is unavailable on the current provider.');

    const res = await op.RouteOperation<
        { LinkID: string; Feedback: 'Confirm' | 'Dismiss' },
        RawSimpleOpOutput
    >(
        MOBILE_INBOX_CONTEXT_OPS.SubmitLinkFeedback,
        { LinkID: cleanLinkId, Feedback: action === 'confirm' ? 'Confirm' : 'Dismiss' },
        (contextUser ?? user) ? { user: contextUser ?? user } : {},
    );
    if (!res.Success || res.Output?.Success === false) {
        throw new Error(res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Unable to save connected record feedback.');
    }
}

/** Sends a meeting invite RSVP via `Inbox.RespondToMeetingInvite`. */
export async function RespondToUnifiedInboxInviteInMJ(
    messageId: string,
    response: CalendarRsvpAction,
    comment?: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<{ readonly Success: boolean; readonly Error: string | null }> {
    const cleanMsgId = messageId.trim();
    if (!cleanMsgId) return { Success: false, Error: 'Message ID is required for RSVP.' };
    const { op, user } = resolveOpProvider(provider);
    if (!op) return { Success: false, Error: 'Invite RSVP is unavailable on the current provider.' };

    try {
        const res = await op.RouteOperation<
            { MessageID: string; Response: CalendarRsvpAction; Comment?: string },
            RawRespondInviteOutput
        >(
            MOBILE_INBOX_CONTEXT_OPS.RespondToMeetingInvite,
            { MessageID: cleanMsgId, Response: response, ...(comment ? { Comment: comment } : {}) },
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (!res.Success || res.Output?.Success === false) {
            return {
                Success: false,
                Error: res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Unable to send meeting response.',
            };
        }
        return { Success: true, Error: null };
    } catch (err) {
        return {
            Success: false,
            Error: err instanceof Error ? err.message : 'Unable to send meeting response.',
        };
    }
}
