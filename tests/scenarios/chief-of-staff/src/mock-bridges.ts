import type { UserInfo } from '@memberjunction/core';
import type {
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkSurfaceTypeEntity,
} from '@memberjunction/core-entities';
import {
    BaseWorkSurfaceSource,
    ParseWorkSurfaceSelectedChannels,
    type IWorkSurfaceOAuthResolver,
    type ObservedWorkSurfaceItem,
    type WorkSurfaceChangeBatch,
    type WorkSurfaceNotificationVerificationResult,
    type WorkSurfaceOAuthContext,
} from '@memberjunction/ai-agents';
import {
    LocalJsonCommunicationProvider,
    type LocalJsonMailboxState,
    type LocalJsonStoredEvent,
    type LocalJsonStoredMessage,
} from '@memberjunction/communication-engine';
import type {
    ScenarioCalendarEvent,
    ScenarioChatMessage,
    ScenarioInboundEmail,
} from './types';
import { SimulatedDayDate } from '../fixtures/world-model';

/**
 * Deterministic in-memory OAuth resolver for scenario work-surface drivers so multi-week
 * work-surface sync exercises the real `BaseWorkSurfaceSource` pipeline without live cloud OAuth.
 */
export class ScenarioMockOAuthResolver implements IWorkSurfaceOAuthResolver {
    private readonly connectedAccountByProvider = new Map<string, MJUserConnectedAccountEntity>();

    public RegisterConnectedAccount(provider: string, account: MJUserConnectedAccountEntity): void {
        this.connectedAccountByProvider.set(provider.trim().toLowerCase(), account);
    }

    public async ResolveForPreference(
        _preference: MJUserWorkSurfacePreferenceEntity,
        surfaceType: MJWorkSurfaceTypeEntity,
        _ownerUser: UserInfo
    ): Promise<WorkSurfaceOAuthContext | null> {
        const providerKey = (surfaceType.ConnectedAccountProvider ?? '').trim().toLowerCase();
        const account = this.connectedAccountByProvider.get(providerKey) ?? null;
        if (!account) {
            return null;
        }
        return {
            ConnectedAccount: account,
            AccessToken: `scenario-mock-token-${providerKey}`,
        };
    }
}

/** Mock Mail Work Surface extending `BaseWorkSurfaceSource` to replay multi-day inbound emails. */
export class ScenarioMailWorkSurface extends BaseWorkSurfaceSource {
    private readonly emails: readonly ScenarioInboundEmail[];
    private readonly baseDateUtc: Date;
    private currentDay = 1;

    public constructor(emails: readonly ScenarioInboundEmail[], baseDateUtc: Date) {
        super();
        this.emails = emails;
        this.baseDateUtc = baseDateUtc;
    }

    public override get SurfaceCode(): string {
        return 'MicrosoftMail';
    }

    public SetCurrentDay(day: number): void {
        this.currentDay = day;
    }

    protected override async ListChanges(
        _oauth: WorkSurfaceOAuthContext,
        _preference: MJUserWorkSurfacePreferenceEntity,
        _cursor: string | null,
        maxItems: number,
        _ownerUser: UserInfo
    ): Promise<WorkSurfaceChangeBatch> {
        const dueEmails = this.emails
            .filter((e) => e.day <= this.currentDay)
            .slice(0, maxItems);

        const items: ObservedWorkSurfaceItem[] = dueEmails.map((email) => ({
            ExternalItemKey: `scenario-mail:${email.id}`,
            ExternalThreadKey: `thread:${email.id}`,
            ChannelOrFolderKey: 'Inbox',
            ActivityKind: 'Email',
            SubjectOrTitle: email.subject,
            Participants: [
                { name: email.fromName, address: email.fromEmail, role: 'from' },
                { name: 'Alex Mercer', address: email.toEmail, role: 'to' },
            ],
            OccurredAt: SimulatedDayDate(this.baseDateUtc, email.day, email.hourUtc),
            DeepLinkURL: `https://mail.mercer-exec.test/messages/${encodeURIComponent(email.id)}`,
            SensitivityLabel: null,
            IsPrivate: false,
            IsDirectMessage: false,
            SenderAddress: email.fromEmail,
            FolderOrLabelKeys: ['Inbox'],
            // Ephemeral in-memory snippet containing canary text: MUST NEVER be persisted verbatim.
            SnippetForSummary: email.rawBody,
        }));

        return {
            Items: items,
            NextCursor: `scenario-mail:day-${this.currentDay}`,
        };
    }

    protected override async FetchItem(
        _oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        _ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const match = this.emails.find((e) => `scenario-mail:${e.id}` === externalItemKey);
        if (!match) {
            return null;
        }
        return {
            ExternalItemKey: externalItemKey,
            ExternalThreadKey: `thread:${match.id}`,
            ChannelOrFolderKey: 'Inbox',
            ActivityKind: 'Email',
            SubjectOrTitle: match.subject,
            Participants: [{ name: match.fromName, address: match.fromEmail, role: 'from' }],
            OccurredAt: SimulatedDayDate(this.baseDateUtc, match.day, match.hourUtc),
            DeepLinkURL: `https://mail.mercer-exec.test/messages/${encodeURIComponent(match.id)}`,
            SensitivityLabel: null,
            IsPrivate: false,
            IsDirectMessage: false,
            SenderAddress: match.fromEmail,
            FolderOrLabelKeys: ['Inbox'],
            SnippetForSummary: match.rawBody,
        };
    }

    public override async VerifyNotification(
        _headers: Readonly<Record<string, string | undefined>>,
        _rawBody: string
    ): Promise<WorkSurfaceNotificationVerificationResult> {
        return { Valid: true };
    }
}

/** Mock Calendar Work Surface extending `BaseWorkSurfaceSource` to replay multi-day executive meetings. */
export class ScenarioCalendarWorkSurface extends BaseWorkSurfaceSource {
    private readonly events: readonly ScenarioCalendarEvent[];
    private readonly baseDateUtc: Date;
    private currentDay = 1;

    public constructor(events: readonly ScenarioCalendarEvent[], baseDateUtc: Date) {
        super();
        this.events = events;
        this.baseDateUtc = baseDateUtc;
    }

    public override get SurfaceCode(): string {
        return 'MicrosoftCalendar';
    }

    public SetCurrentDay(day: number): void {
        this.currentDay = day;
    }

    protected override async ListChanges(
        _oauth: WorkSurfaceOAuthContext,
        _preference: MJUserWorkSurfacePreferenceEntity,
        _cursor: string | null,
        maxItems: number,
        _ownerUser: UserInfo
    ): Promise<WorkSurfaceChangeBatch> {
        const dueEvents = this.events
            .filter((ev) => ev.day <= this.currentDay)
            .slice(0, maxItems);

        const items: ObservedWorkSurfaceItem[] = dueEvents.map((ev) => ({
            ExternalItemKey: `scenario-cal:${ev.id}`,
            ExternalThreadKey: null,
            ChannelOrFolderKey: 'Calendar',
            ActivityKind: 'Calendar Event',
            SubjectOrTitle: ev.subject,
            Participants: ev.attendeeEmails.map((addr) => ({
                address: addr,
                role: addr.toLowerCase() === ev.organizerEmail.toLowerCase() ? 'organizer' : 'attendee',
            })),
            OccurredAt: SimulatedDayDate(this.baseDateUtc, ev.day, ev.startHourUtc),
            DeepLinkURL: ev.onlineMeetingUrl,
            SensitivityLabel: null,
            IsPrivate: false,
            IsDirectMessage: false,
            SenderAddress: ev.organizerEmail,
            FolderOrLabelKeys: ['Calendar'],
            // Ephemeral in-memory description containing canary text: MUST NEVER be persisted verbatim.
            SnippetForSummary: ev.rawDescription,
        }));

        return {
            Items: items,
            NextCursor: `scenario-cal:day-${this.currentDay}`,
        };
    }

    protected override async FetchItem(
        _oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        _ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const ev = this.events.find((e) => `scenario-cal:${e.id}` === externalItemKey);
        if (!ev) {
            return null;
        }
        return {
            ExternalItemKey: externalItemKey,
            ExternalThreadKey: null,
            ChannelOrFolderKey: 'Calendar',
            ActivityKind: 'Calendar Event',
            SubjectOrTitle: ev.subject,
            Participants: ev.attendeeEmails.map((addr) => ({ address: addr, role: 'attendee' })),
            OccurredAt: SimulatedDayDate(this.baseDateUtc, ev.day, ev.startHourUtc),
            DeepLinkURL: ev.onlineMeetingUrl,
            SensitivityLabel: null,
            IsPrivate: false,
            IsDirectMessage: false,
            SenderAddress: ev.organizerEmail,
            FolderOrLabelKeys: ['Calendar'],
            SnippetForSummary: ev.rawDescription,
        };
    }

    public override async VerifyNotification(
        _headers: Readonly<Record<string, string | undefined>>,
        _rawBody: string
    ): Promise<WorkSurfaceNotificationVerificationResult> {
        return { Valid: true };
    }
}

/**
 * Mock Teams / Slack Chat Work Surface extending `BaseWorkSurfaceSource`.
 * Enforces explicit `SelectedChannelsJSON` opt-in fail-closed AND gates DMs behind `IncludeDirectMessages`.
 */
export class ScenarioChatWorkSurface extends BaseWorkSurfaceSource {
    private readonly platform: 'TeamsChat' | 'Slack';
    private readonly messages: readonly ScenarioChatMessage[];
    private readonly baseDateUtc: Date;
    private currentDay = 1;

    public constructor(
        platform: 'TeamsChat' | 'Slack',
        messages: readonly ScenarioChatMessage[],
        baseDateUtc: Date
    ) {
        super();
        this.platform = platform;
        this.messages = messages;
        this.baseDateUtc = baseDateUtc;
    }

    public override get SurfaceCode(): string {
        return this.platform;
    }

    public SetCurrentDay(day: number): void {
        this.currentDay = day;
    }

    protected override async ListChanges(
        _oauth: WorkSurfaceOAuthContext,
        preference: MJUserWorkSurfacePreferenceEntity,
        _cursor: string | null,
        maxItems: number,
        _ownerUser: UserInfo
    ): Promise<WorkSurfaceChangeBatch> {
        const selectedChannels = ParseWorkSurfaceSelectedChannels(preference.SelectedChannelsJSON);
        const selectedIds = new Set(selectedChannels.map((c) => c.id.trim().toLowerCase()));
        const includeDMs = Boolean(preference.IncludeDirectMessages);

        // Fail closed when neither channels nor DMs are opted in.
        if (selectedIds.size === 0 && !includeDMs) {
            return { Items: [], NextCursor: `scenario-${this.platform}:day-${this.currentDay}` };
        }

        const matched = this.messages
            .filter((msg) => msg.platform === this.platform && msg.day <= this.currentDay)
            .filter((msg) => {
                if (msg.isDirectMessage) {
                    return includeDMs;
                }
                return selectedIds.has(msg.channelId.trim().toLowerCase());
            })
            .slice(0, maxItems);

        const items: ObservedWorkSurfaceItem[] = matched.map((msg) => ({
            ExternalItemKey: `scenario-${this.platform.toLowerCase()}:${msg.id}`,
            ExternalThreadKey: `thread:${msg.channelId}:${msg.day}`,
            ChannelOrFolderKey: msg.channelId,
            ActivityKind: msg.isDirectMessage ? 'Direct Message' : 'Chat Message',
            SubjectOrTitle: msg.isDirectMessage
                ? `Direct message from ${msg.senderName}`
                : `Message in #${msg.channelName}`,
            Participants: [{ name: msg.senderName, address: msg.senderHandle, role: 'from' }],
            OccurredAt: SimulatedDayDate(this.baseDateUtc, msg.day, msg.hourUtc),
            DeepLinkURL:
                this.platform === 'Slack'
                    ? `https://slack.com/app_redirect?channel=${encodeURIComponent(msg.channelId)}&message_ts=${encodeURIComponent(msg.id)}`
                    : `https://teams.microsoft.com/l/message/${encodeURIComponent(msg.channelId)}/${encodeURIComponent(msg.id)}`,
            SensitivityLabel: null,
            IsPrivate: false,
            IsDirectMessage: msg.isDirectMessage,
            SenderAddress: msg.senderHandle,
            FolderOrLabelKeys: [msg.channelId, msg.channelName],
            // Ephemeral raw body containing canary token: DefaultWorkSurfaceSummarizer MUST strip it.
            SnippetForSummary: msg.rawBody,
        }));

        return {
            Items: items,
            NextCursor: `scenario-${this.platform.toLowerCase()}:day-${this.currentDay}`,
        };
    }

    protected override async FetchItem(
        _oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        _ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null> {
        const msg = this.messages.find(
            (m) => `scenario-${this.platform.toLowerCase()}:${m.id}` === externalItemKey
        );
        if (!msg) {
            return null;
        }
        return {
            ExternalItemKey: externalItemKey,
            ExternalThreadKey: `thread:${msg.channelId}:${msg.day}`,
            ChannelOrFolderKey: msg.channelId,
            ActivityKind: msg.isDirectMessage ? 'Direct Message' : 'Chat Message',
            SubjectOrTitle: msg.isDirectMessage
                ? `Direct message from ${msg.senderName}`
                : `Message in #${msg.channelName}`,
            Participants: [{ name: msg.senderName, address: msg.senderHandle, role: 'from' }],
            OccurredAt: SimulatedDayDate(this.baseDateUtc, msg.day, msg.hourUtc),
            DeepLinkURL: `https://chat.mercer-exec.test/${encodeURIComponent(msg.id)}`,
            SensitivityLabel: null,
            IsPrivate: false,
            IsDirectMessage: msg.isDirectMessage,
            SenderAddress: msg.senderHandle,
            FolderOrLabelKeys: [msg.channelId, msg.channelName],
            SnippetForSummary: msg.rawBody,
        };
    }

    public override async VerifyNotification(
        _headers: Readonly<Record<string, string | undefined>>,
        _rawBody: string
    ): Promise<WorkSurfaceNotificationVerificationResult> {
        return { Valid: true };
    }
}

/**
 * Seeds the CEO's mailbox & calendar into MJ's `LocalJsonCommunicationProvider` directory
 * so CoS email/calendar actions and policy-gated draft replies operate deterministically.
 */
export function SeedLocalJsonExecutiveMailbox(params: {
    mockCommDir: string;
    ceoEmail: string;
    emails: readonly ScenarioInboundEmail[];
    events: readonly ScenarioCalendarEvent[];
    baseDateUtc: Date;
    upToDay: number;
}): LocalJsonMailboxState {
    const provider = new LocalJsonCommunicationProvider(params.mockCommDir);
    const messages: LocalJsonStoredMessage[] = params.emails
        .filter((e) => e.day <= params.upToDay)
        .map((e) => {
            const iso = SimulatedDayDate(params.baseDateUtc, e.day, e.hourUtc).toISOString();
            return {
                ID: e.id,
                ThreadID: `thread-${e.id}`,
                Folder: 'Inbox',
                Direction: 'Inbound',
                From: e.fromEmail,
                To: e.toEmail,
                ToRecipients: [e.toEmail],
                CCRecipients: [],
                BCCRecipients: [],
                Subject: e.subject,
                Body: e.rawBody,
                IsRead: false,
                CreatedAt: iso,
                ReceivedAt: iso,
            };
        });

    const events: LocalJsonStoredEvent[] = params.events
        .filter((ev) => ev.day <= params.upToDay)
        .map((ev) => {
            const start = SimulatedDayDate(params.baseDateUtc, ev.day, ev.startHourUtc);
            const end = new Date(start.getTime() + ev.durationMinutes * 60 * 1000);
            return {
                ID: ev.id,
                SeriesID: null,
                ICalUID: `${ev.id}@mercer-exec.test`,
                Subject: ev.subject,
                Body: ev.rawDescription,
                StartTime: start.toISOString(),
                EndTime: end.toISOString(),
                TimeZone: 'UTC',
                IsAllDay: false,
                Location: ev.location,
                Organizer: ev.organizerEmail,
                Attendees: ev.attendeeEmails.map((addr) => ({
                    Email: addr,
                    Required: true,
                    Response: 'Accepted',
                })),
                IsCancelled: false,
                OnlineMeetingUrl: ev.onlineMeetingUrl,
                ShowAs: 'Busy',
                LastModified: start.toISOString(),
            };
        });

    const state: LocalJsonMailboxState = {
        Mailbox: params.ceoEmail.toLowerCase(),
        SeededAt: new Date().toISOString(),
        Messages: messages,
        Events: events,
    };
    provider.SaveMailbox(state);
    return state;
}

/** Reads the CEO's mailbox state back from `LocalJsonCommunicationProvider` to verify drafts/replies. */
export function ReadLocalJsonExecutiveMailbox(
    mockCommDir: string,
    ceoEmail: string
): LocalJsonMailboxState {
    const provider = new LocalJsonCommunicationProvider(mockCommDir);
    return provider.LoadOrSeedMailbox(ceoEmail);
}
