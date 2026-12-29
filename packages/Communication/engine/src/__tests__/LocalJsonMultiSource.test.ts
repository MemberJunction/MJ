import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ProcessedMessage } from '@memberjunction/communication-types';
import {
    AppendLocalJsonItems,
    CompareSlackTs,
    LocalJsonCommunicationProvider,
    type LocalJsonMailboxState,
} from '../index';

class SimpleProcessedMessage extends ProcessedMessage {
    public async Process(): Promise<{ Success: boolean; Message?: string }> {
        this.ProcessedSubject = this.Subject ?? '';
        this.ProcessedBody = this.Body ?? '';
        this.ProcessedHTMLBody = this.HTMLBody ?? '';
        return { Success: true };
    }
}

function makeProcessedMessage(fields: {
    From: string;
    To: string;
    Subject: string;
    Body: string;
}): ProcessedMessage {
    const msg = new SimpleProcessedMessage();
    msg.From = fields.From;
    msg.To = fields.To;
    msg.Subject = fields.Subject;
    msg.ProcessedSubject = fields.Subject;
    msg.Body = fields.Body;
    msg.ProcessedBody = fields.Body;
    msg.ProcessedHTMLBody = '';
    return msg;
}

function createFixtureBundle(mailbox: string): LocalJsonMailboxState {
    return {
        Mailbox: mailbox,
        SeededAt: '2026-12-25T10:00:00.000Z',
        Folders: ['Inbox', 'Sent', 'Archive', 'Drafts', 'Trash'],
        Messages: [
            {
                ID: 'em-001',
                ThreadID: 'thr-em-001',
                Folder: 'Inbox',
                Direction: 'Inbound',
                From: 'partner@external.example',
                FromName: 'External Partner',
                To: mailbox,
                ToRecipients: [mailbox],
                CCRecipients: ['ops@meridian.example'],
                BCCRecipients: [],
                Subject: 'Renewal Terms Review',
                Body: 'Please review the attached renewal schedule.',
                HTMLBody: '<p>Please review the attached renewal schedule.</p>',
                Attachments: [
                    {
                        ID: 'att-001',
                        FileName: 'renewal-schedule.pdf',
                        ContentType: 'application/pdf',
                        SizeBytes: 12480,
                    },
                ],
                IsRead: false,
                IsArchived: false,
                IsStarred: false,
                CreatedAt: '2026-12-25T09:00:00.000Z',
                ReceivedAt: '2026-12-25T09:00:00.000Z',
            },
        ],
        Events: [
            {
                ID: 'cal-001',
                SeriesID: null,
                ICalUID: 'ical-cal-001@meridian.example',
                Subject: 'Executive Forecast Review',
                Body: 'Quarterly ARR forecast walkthrough.',
                StartTime: '2026-12-26T14:00:00.000Z',
                EndTime: '2026-12-26T15:00:00.000Z',
                TimeZone: 'UTC',
                IsAllDay: false,
                Location: 'Boardroom A',
                Organizer: 'cfo@meridian.example',
                Attendees: [{ Email: mailbox, Name: 'Exec', Required: true, Response: 'Accepted' }],
                IsCancelled: false,
                OnlineMeetingUrl: null,
                ShowAs: 'Busy',
                LastModified: '2026-12-25T09:05:00.000Z',
                ConflictsWithEventIDs: ['cal-002'],
                IsRead: false,
            },
        ],
        SlackChannels: [
            {
                ID: 'sl-ch-exec',
                Name: 'exec-ops',
                Kind: 'Channel',
                IsPrivate: true,
                IsBusy: false,
                Participants: [
                    { Email: mailbox, Name: 'Exec', Handle: '@exec' },
                    { Email: 'ops@meridian.example', Name: 'Ops Lead', Handle: '@ops' },
                ],
                LastReadTs: null,
            },
        ],
        SlackMessages: [
            {
                ID: 'sl-msg-001',
                ChannelID: 'sl-ch-exec',
                ThreadTs: null,
                Ts: '1766653200.000100',
                SenderEmail: 'ops@meridian.example',
                SenderName: 'Ops Lead',
                SenderHandle: '@ops',
                Body: 'Deployment checklist is ready for sign-off.',
                Reactions: [{ Name: 'white_check_mark', Users: ['ops@meridian.example'] }],
                CreatedAt: '2026-12-25T09:10:00.000Z',
                IsRead: false,
            },
        ],
        TeamsChats: [
            {
                ID: 'tm-chat-1on1',
                Topic: '1:1 with Finance Lead',
                ChatType: 'OneOnOne',
                Participants: [
                    { Email: mailbox, Name: 'Exec' },
                    { Email: 'cfo@meridian.example', Name: 'Finance Lead' },
                ],
                LastReadAt: null,
            },
        ],
        TeamsMessages: [
            {
                ID: 'tm-msg-001',
                ChatID: 'tm-chat-1on1',
                ReplyToMessageID: null,
                SenderEmail: 'cfo@meridian.example',
                SenderName: 'Finance Lead',
                Body: 'Can we lock Q4 board deck numbers before noon?',
                CreatedAt: '2026-12-25T09:15:00.000Z',
                IsRead: false,
            },
        ],
    };
}

describe('LocalJsonCommunicationProvider — Multi-Source, Overlay vs Disk, and Loom Continuous Append', () => {
    let tempDir: string;
    const mailbox = 'inbox.exec@meridian.example';

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-local-multisource-'));
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('keeps checked-in fixtures 100% immutable in in-memory overlay mode (PersistWrites: false)', async () => {
        const fixturePath = path.join(tempDir, 'world-fixture.json');
        const initialJson = JSON.stringify(createFixtureBundle(mailbox), null, 2);
        fs.writeFileSync(fixturePath, initialJson, 'utf8');

        const provider = new LocalJsonCommunicationProvider(tempDir, {
            PersistWrites: false,
            FixtureFilePath: fixturePath,
        });

        await provider.MarkAsRead({ MessageIDs: ['em-001'], IsRead: true, ContextData: { Email: mailbox } });
        provider.SetMessageStarred({ MessageIDs: ['em-001'], IsStarred: true, ContextData: { Email: mailbox } });
        provider.SnoozeMessages({
            MessageIDs: ['em-001'],
            SnoozedUntil: '2026-12-27T12:00:00.000Z',
            ContextData: { Email: mailbox },
        });
        await provider.ArchiveMessage({ MessageID: 'em-001', ContextData: { Email: mailbox } });
        await provider.SendSingleMessage(
            makeProcessedMessage({
                From: mailbox,
                To: 'ops@meridian.example',
                Subject: 'Overlay Compose',
                Body: 'Should live only in memory.',
            })
        );

        const slackReply = provider.PostSlackMessage({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            ThreadTs: '1766653200.000100',
            Body: 'Signed off on Slack.',
        });
        expect(slackReply.ID).toContain('mock-slack-');
        const slackRead = provider.MarkSlackChannelRead({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            LastReadTs: slackReply.Ts,
        });
        expect(slackRead.LastReadTs).toBe(slackReply.Ts);

        const teamsReply = provider.PostTeamsMessage({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            ReplyToMessageID: 'tm-msg-001',
            Body: 'Locked for noon.',
        });
        expect(teamsReply.ID).toContain('mock-teams-');
        const teamsRead = provider.MarkTeamsChatRead({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            LastReadAt: '2026-12-25T10:30:00.000Z',
        });
        expect(teamsRead.LastReadAt).toBe('2026-12-25T10:30:00.000Z');

        // Overlay reflects all mutations
        const overlayState = provider.LoadOrSeedMailbox(mailbox);
        const em1 = overlayState.Messages.find((m) => m.ID === 'em-001');
        expect(em1?.IsRead).toBe(true);
        expect(em1?.IsStarred).toBe(true);
        expect(em1?.IsArchived).toBe(true);
        expect(em1?.SnoozedUntil).toBe('2026-12-27T12:00:00.000Z');
        expect(overlayState.Messages.some((m) => m.Subject === 'Overlay Compose')).toBe(true);
        expect(overlayState.SlackMessages).toHaveLength(2);
        expect(overlayState.TeamsMessages).toHaveLength(2);

        // Disk fixture file is byte-for-byte untouched!
        expect(fs.readFileSync(fixturePath, 'utf8')).toBe(initialJson);

        // ResetOverlay restores the clean disk fixture
        provider.ResetOverlay(mailbox);
        const resetState = provider.LoadOrSeedMailbox(mailbox);
        expect(resetState.Messages).toHaveLength(1);
        expect(resetState.Messages[0].IsRead).toBe(false);
        expect(resetState.SlackMessages).toHaveLength(1);
        expect(resetState.TeamsMessages).toHaveLength(1);
    });

    it('persists multi-source mutations across provider restarts in disk write-back mode (PersistWrites: true)', async () => {
        const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
        fs.writeFileSync(filePath, JSON.stringify(createFixtureBundle(mailbox), null, 2), 'utf8');

        const firstInstance = new LocalJsonCommunicationProvider(tempDir, { PersistWrites: true });
        await firstInstance.MarkAsRead({ MessageIDs: ['em-001'], IsRead: true, ContextData: { Email: mailbox } });
        firstInstance.MarkSlackChannelRead({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            LastReadTs: '1766653200.000100',
        });
        firstInstance.MarkTeamsChatRead({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            LastReadAt: '2026-12-25T11:00:00.000Z',
        });
        firstInstance.PostTeamsMessage({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            Body: 'Persisted across restart.',
        });

        // Fresh provider instance simulates server restart
        const restarted = new LocalJsonCommunicationProvider(tempDir, { PersistWrites: true });
        const state = restarted.LoadOrSeedMailbox(mailbox);
        expect(state.Messages.find((m) => m.ID === 'em-001')?.IsRead).toBe(true);
        expect(state.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.LastReadTs).toBe('1766653200.000100');
        expect(state.TeamsChats?.find((c) => c.ID === 'tm-chat-1on1')?.LastReadAt).toBe('2026-12-25T11:00:00.000Z');
        expect(state.TeamsMessages?.some((m) => m.Body === 'Persisted across restart.')).toBe(true);
    });

    it('ingests Loom continuous-append chunks & NDJSON across all 4 sources without clobbering mutated state', async () => {
        const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
        fs.writeFileSync(filePath, JSON.stringify(createFixtureBundle(mailbox), null, 2), 'utf8');

        // Test in overlay mode AND verify disk mode parity
        const provider = new LocalJsonCommunicationProvider(tempDir, { PersistWrites: false });
        await provider.MarkAsRead({ MessageIDs: ['em-001'], IsRead: true, ContextData: { Email: mailbox } });
        provider.SnoozeMessages({
            MessageIDs: ['em-001'],
            SnoozedUntil: '2026-12-28T09:00:00.000Z',
            ContextData: { Email: mailbox },
        });
        provider.MarkSlackChannelRead({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            LastReadTs: '1766653200.000100',
        });
        provider.MarkTeamsChatRead({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            LastReadAt: '2026-12-25T09:20:00.000Z',
        });

        // Loom drops an atomic chunk with a duplicate em-001 (stale IsRead:false!) + new Email + new Calendar
        const chunkRes = AppendLocalJsonItems(
            tempDir,
            mailbox,
            {
                Messages: [
                    {
                        ID: 'em-001',
                        ThreadID: 'thr-em-001',
                        Folder: 'Inbox',
                        Direction: 'Inbound',
                        From: 'partner@external.example',
                        To: mailbox,
                        ToRecipients: [mailbox],
                        CCRecipients: [],
                        BCCRecipients: [],
                        Subject: 'Stale Duplicate Must Be Ignored',
                        Body: 'Must never overwrite existing em-001',
                        IsRead: false,
                        CreatedAt: '2026-12-25T09:00:00.000Z',
                    },
                    {
                        ID: 'em-002',
                        ThreadID: 'thr-em-002',
                        Folder: 'Inbox',
                        Direction: 'Inbound',
                        From: 'legal@meridian.example',
                        To: mailbox,
                        ToRecipients: [mailbox],
                        CCRecipients: [],
                        BCCRecipients: [],
                        Subject: 'Appended Email From Loom Chunk',
                        Body: 'Fresh chunk email.',
                        IsRead: false,
                        CreatedAt: '2026-12-25T10:01:00.000Z',
                        ReceivedAt: '2026-12-25T10:01:00.000Z',
                    },
                ],
                Events: [
                    {
                        ID: 'cal-002',
                        SeriesID: null,
                        ICalUID: 'ical-cal-002@meridian.example',
                        Subject: 'Appended Calendar Conflict',
                        Body: 'Overlaps Executive Forecast Review.',
                        StartTime: '2026-12-26T14:15:00.000Z',
                        EndTime: '2026-12-26T14:45:00.000Z',
                        TimeZone: 'UTC',
                        IsAllDay: false,
                        Location: 'Zoom',
                        Organizer: 'sales@meridian.example',
                        Attendees: [{ Email: mailbox, Required: true, Response: 'Tentative' }],
                        IsCancelled: false,
                        OnlineMeetingUrl: null,
                        ShowAs: 'Busy',
                        LastModified: '2026-12-25T10:02:00.000Z',
                    },
                ],
            },
            { Format: 'chunk' }
        );
        expect(chunkRes.AppendedCount).toBe(3);

        // Loom also appends Slack + Teams items via NDJSON
        const ndjsonRes = AppendLocalJsonItems(
            tempDir,
            mailbox,
            {
                SlackMessages: [
                    {
                        ID: 'sl-msg-002',
                        ChannelID: 'sl-ch-exec',
                        ThreadTs: null,
                        Ts: '1766656980.000200',
                        SenderEmail: 'ops@meridian.example',
                        SenderName: 'Ops Lead',
                        Body: 'Appended Slack alert via NDJSON.',
                        CreatedAt: '2026-12-25T10:03:00.000Z',
                        IsRead: false,
                    },
                ],
                TeamsMessages: [
                    {
                        ID: 'tm-msg-002',
                        ChatID: 'tm-chat-1on1',
                        ReplyToMessageID: null,
                        SenderEmail: 'cfo@meridian.example',
                        SenderName: 'Finance Lead',
                        Body: 'Appended Teams follow-up via NDJSON.',
                        CreatedAt: '2026-12-25T10:04:00.000Z',
                        IsRead: false,
                    },
                ],
            },
            { Format: 'ndjson' }
        );
        expect(ndjsonRes.AppendedCount).toBe(2);

        const merged = provider.LoadOrSeedMailbox(mailbox);
        // Existing em-001 state was NOT clobbered by the duplicate chunk item!
        const em1 = merged.Messages.find((m) => m.ID === 'em-001');
        expect(em1?.IsRead).toBe(true);
        expect(em1?.SnoozedUntil).toBe('2026-12-28T09:00:00.000Z');
        expect(em1?.Subject).toBe('Renewal Terms Review');
        // Existing Slack cursor & Teams watermark were NOT clobbered!
        expect(merged.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.LastReadTs).toBe('1766653200.000100');
        expect(merged.TeamsChats?.find((c) => c.ID === 'tm-chat-1on1')?.LastReadAt).toBe('2026-12-25T09:20:00.000Z');
        // All 4 appended sources are present and deduped!
        expect(merged.Messages.map((m) => m.ID)).toEqual(['em-001', 'em-002']);
        expect(merged.Events.map((e) => e.ID)).toEqual(['cal-001', 'cal-002']);
        expect(merged.SlackMessages?.map((m) => m.ID)).toEqual(['sl-msg-001', 'sl-msg-002']);
        expect(merged.TeamsMessages?.map((m) => m.ID)).toEqual(['tm-msg-001', 'tm-msg-002']);
    });

    it('isolates Slack thread read/archive/snooze actions from sibling threads and channel-level state', () => {
        const bundle = createFixtureBundle(mailbox);
        bundle.SlackMessages = [
            ...(bundle.SlackMessages ?? []),
            {
                ID: 'sl-thr-1',
                ChannelID: 'sl-ch-exec',
                ThreadTs: '1766654000.000100',
                Ts: '1766654000.000100',
                SenderEmail: 'ops@meridian.example',
                SenderName: 'Ops Lead',
                Body: 'Thread 1 message',
                CreatedAt: '2026-12-25T09:20:00.000Z',
                IsRead: false,
            },
            {
                ID: 'sl-thr-2',
                ChannelID: 'sl-ch-exec',
                ThreadTs: '1766655000.000200',
                Ts: '1766655000.000200',
                SenderEmail: 'ops@meridian.example',
                SenderName: 'Ops Lead',
                Body: 'Thread 2 message',
                CreatedAt: '2026-12-25T09:25:00.000Z',
                IsRead: false,
            },
        ];
        const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
        fs.writeFileSync(filePath, JSON.stringify(bundle, null, 2), 'utf8');

        const provider = new LocalJsonCommunicationProvider(tempDir, { PersistWrites: true });

        // Mark only thread 1 read — thread 2, channel-level msg, and channel.LastReadTs stay untouched
        const readRes = provider.MarkSlackChannelRead({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            ThreadTs: '1766654000.000100',
            IsRead: true,
        });
        expect(readRes.UpdatedCount).toBe(1);
        let state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-thr-1')?.IsRead).toBe(true);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-thr-2')?.IsRead).toBe(false);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-msg-001')?.IsRead).toBe(false);
        expect(state.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.LastReadTs).toBeNull();

        // Snooze only thread 1, then archive only thread 1 — thread 2 & channel.IsArchived stay untouched
        const snoozeUntil = '2026-12-28T15:00:00.000Z';
        const snoozeRes = provider.SnoozeSlackChannel({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            ThreadTs: '1766654000.000100',
            SnoozedUntil: snoozeUntil,
        });
        expect(snoozeRes.UpdatedCount).toBe(1);
        state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-thr-1')?.SnoozedUntil).toBe(snoozeUntil);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-thr-2')?.SnoozedUntil).toBeUndefined();
        expect(state.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.SnoozedUntil).toBeUndefined();

        const archRes = provider.ArchiveSlackChannel({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            ThreadTs: '1766654000.000100',
            IsArchived: true,
        });
        expect(archRes.UpdatedCount).toBe(1);
        state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-thr-1')?.IsArchived).toBe(true);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-thr-1')?.SnoozedUntil).toBeNull();
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-thr-2')?.IsArchived).toBeUndefined();
        expect(state.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.IsArchived).toBeUndefined();
    });

    it('persists and clears SnoozedUntil on Calendar and Teams, and treats no-op MarkCalendarEventState as UpdatedCount=0', async () => {
        const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
        fs.writeFileSync(filePath, JSON.stringify(createFixtureBundle(mailbox), null, 2), 'utf8');

        const provider = new LocalJsonCommunicationProvider(tempDir, { PersistWrites: true });

        // No-op Calendar update returns UpdatedCount=0
        const noop = provider.MarkCalendarEventState({ Identifier: mailbox, EventIDs: ['cal-001'] });
        expect(noop.Success).toBe(true);
        expect(noop.UpdatedCount).toBe(0);

        // Calendar Snooze + clear + RSVP comment
        const snoozeIso = '2026-12-27T10:00:00.000Z';
        const calSnooze = provider.MarkCalendarEventState({
            Identifier: mailbox,
            EventIDs: ['cal-001'],
            SnoozedUntil: snoozeIso,
        });
        expect(calSnooze.UpdatedCount).toBe(1);
        expect(provider.LoadOrSeedMailbox(mailbox).Events[0].SnoozedUntil).toBe(snoozeIso);

        provider.MarkCalendarEventState({
            Identifier: mailbox,
            EventIDs: ['cal-001'],
            IsArchived: false,
            SnoozedUntil: null,
        });
        expect(provider.LoadOrSeedMailbox(mailbox).Events[0].SnoozedUntil).toBeNull();

        const rsvp = await provider.RespondToCalendarEvent({
            Identifier: mailbox,
            EventID: 'cal-001',
            Response: 'Decline',
            Comment: 'Conflict with board prep',
            SendResponse: true,
        });
        expect(rsvp.Success).toBe(true);
        const updatedAttendee = provider.LoadOrSeedMailbox(mailbox).Events[0].Attendees.find(
            (a) => a.Email.toLowerCase() === mailbox
        );
        expect(updatedAttendee?.Response).toBe('Declined');
        expect(updatedAttendee?.ResponseComment).toBe('Conflict with board prep');

        // Teams Snooze + Reopen clear
        const teamsSnooze = provider.SnoozeTeamsChat({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            SnoozedUntil: snoozeIso,
        });
        expect(teamsSnooze.UpdatedCount).toBe(1);
        let state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.TeamsChats?.[0].SnoozedUntil).toBe(snoozeIso);
        expect(state.TeamsMessages?.[0].SnoozedUntil).toBe(snoozeIso);

        provider.ArchiveTeamsChat({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            IsArchived: false,
        });
        state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.TeamsChats?.[0].SnoozedUntil).toBeNull();
        expect(state.TeamsMessages?.[0].SnoozedUntil).toBeNull();
    });

    it('F-5: CompareSlackTs compares numerically by seconds then fraction, and MarkSlackChannelRead handles out-of-order chunk + NDJSON appends without moving LastReadTs backwards', () => {
        // Numeric comparison checks (seconds length, fraction length, missing fraction, equality)
        expect(CompareSlackTs('999999999.999999', '1766649800.000001')).toBeLessThan(0);
        expect(CompareSlackTs('1766649900.000100', '1766649800.000900')).toBeGreaterThan(0);
        expect(CompareSlackTs('1766649900.000020', '1766649900.000100')).toBeLessThan(0);
        expect(CompareSlackTs('1766649900.5', '1766649900.000100')).toBeGreaterThan(0);
        expect(CompareSlackTs('1766649900', '1766649900.000001')).toBeLessThan(0);
        expect(CompareSlackTs('1766649900.100', '1766649900.1')).toBe(0);

        const fixture = createFixtureBundle(mailbox);
        fixture.SlackMessages = [
            {
                ID: 'sl-base-high',
                ChannelID: 'sl-ch-exec',
                ThreadTs: null,
                Ts: '1766649900.000100',
                SenderEmail: 'ops@meridian.example',
                SenderName: 'Ops Lead',
                Body: 'Initial newer timestamp message.',
                CreatedAt: '2026-12-25T09:15:00.000Z',
                IsRead: false,
            },
        ];
        const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
        fs.writeFileSync(filePath, JSON.stringify(fixture, null, 2), 'utf8');

        // Append out-of-order messages via BOTH chunk AND NDJSON (oldest Ts ends up LAST in array!)
        AppendLocalJsonItems(
            tempDir,
            mailbox,
            {
                SlackMessages: [
                    {
                        ID: 'sl-chunk-highest',
                        ChannelID: 'sl-ch-exec',
                        ThreadTs: null,
                        Ts: '1766649950.000010',
                        SenderEmail: 'ops@meridian.example',
                        SenderName: 'Ops Lead',
                        Body: 'Highest Ts message from chunk.',
                        CreatedAt: '2026-12-25T09:16:00.000Z',
                        IsRead: false,
                    },
                    {
                        ID: 'sl-chunk-older',
                        ChannelID: 'sl-ch-exec',
                        ThreadTs: null,
                        Ts: '1766649800.000500',
                        SenderEmail: 'ops@meridian.example',
                        SenderName: 'Ops Lead',
                        Body: 'Older Ts message from chunk.',
                        CreatedAt: '2026-12-25T09:13:00.000Z',
                        IsRead: false,
                    },
                ],
            },
            { Format: 'chunk' }
        );
        AppendLocalJsonItems(
            tempDir,
            mailbox,
            {
                SlackMessages: [
                    {
                        ID: 'sl-ndjson-oldest',
                        ChannelID: 'sl-ch-exec',
                        ThreadTs: null,
                        Ts: '1766649700.999999',
                        SenderEmail: 'ops@meridian.example',
                        SenderName: 'Ops Lead',
                        Body: 'Oldest Ts message appended last via NDJSON.',
                        CreatedAt: '2026-12-25T09:11:00.000Z',
                        IsRead: false,
                    },
                ],
            },
            { Format: 'ndjson' }
        );

        const provider = new LocalJsonCommunicationProvider(tempDir, { PersistWrites: true });
        const readRes = provider.MarkSlackChannelRead({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
        });
        expect(readRes.Success).toBe(true);
        expect(readRes.UpdatedCount).toBe(4);
        expect(readRes.LastReadTs).toBe('1766649950.000010');

        let state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.LastReadTs).toBe('1766649950.000010');
        for (const id of ['sl-base-high', 'sl-chunk-highest', 'sl-chunk-older', 'sl-ndjson-oldest']) {
            expect(state.SlackMessages?.find((m) => m.ID === id)?.IsRead).toBe(true);
        }

        // Advance cursor beyond messages, then call MarkSlackChannelRead with no explicit cursor:
        // LastReadTs MUST NEVER move backwards!
        provider.MarkSlackChannelRead({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            LastReadTs: '1766655000.000000',
        });
        const noRewindRes = provider.MarkSlackChannelRead({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
        });
        expect(noRewindRes.LastReadTs).toBe('1766655000.000000');
        state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.LastReadTs).toBe('1766655000.000000');

        // Explicit cursor argument MAY intentionally rewind LastReadTs
        const explicitRewindRes = provider.MarkSlackChannelRead({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            LastReadTs: '1766649800.000500',
        });
        expect(explicitRewindRes.LastReadTs).toBe('1766649800.000500');
        state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.LastReadTs).toBe('1766649800.000500');
    });

    it('Cycle 4 F-2: MarkTeamsChatRead respects LastReadAt per message without defaulting to wall-clock time, and Slack/Teams MessageIDs scoping preserves unsynced newer & out-of-order older messages', () => {
        const fixture = createFixtureBundle(mailbox);
        fixture.SlackMessages = [
            {
                ID: 'sl-synced-1',
                ChannelID: 'sl-ch-exec',
                ThreadTs: null,
                Ts: '1766649900.000100',
                SenderEmail: 'ops@meridian.example',
                SenderName: 'Ops Lead',
                Body: 'Synced Slack message.',
                CreatedAt: '2026-12-25T09:15:00.000Z',
                IsRead: false,
            },
            {
                ID: 'sl-unsynced-newer',
                ChannelID: 'sl-ch-exec',
                ThreadTs: null,
                Ts: '1766650500.000100',
                SenderEmail: 'ops@meridian.example',
                SenderName: 'Ops Lead',
                Body: 'Unsynced newer Slack message.',
                CreatedAt: '2026-12-25T09:25:00.000Z',
                IsRead: false,
            },
            {
                ID: 'sl-unsynced-older-explicit',
                ChannelID: 'sl-ch-exec',
                ThreadTs: null,
                Ts: '1766649800.000100',
                SenderEmail: 'ops@meridian.example',
                SenderName: 'Ops Lead',
                Body: 'Out-of-order older Slack message with IsRead=false.',
                CreatedAt: '2026-12-25T09:13:00.000Z',
                IsRead: false,
            },
            {
                ID: 'sl-unsynced-older-implicit',
                ChannelID: 'sl-ch-exec',
                ThreadTs: null,
                Ts: '1766649850.000100',
                SenderEmail: 'ops@meridian.example',
                SenderName: 'Ops Lead',
                Body: 'Out-of-order older Slack message omitting IsRead.',
                CreatedAt: '2026-12-25T09:14:00.000Z',
            },
        ];
        fixture.TeamsMessages = [
            {
                ID: 'tm-synced-1',
                ChatID: 'tm-chat-1on1',
                ReplyToMessageID: null,
                SenderEmail: 'cfo@meridian.example',
                SenderName: 'CFO',
                Body: 'Synced Teams message.',
                CreatedAt: '2026-12-25T09:15:00.000Z',
                IsRead: false,
            },
            {
                ID: 'tm-unsynced-newer',
                ChatID: 'tm-chat-1on1',
                ReplyToMessageID: null,
                SenderEmail: 'cfo@meridian.example',
                SenderName: 'CFO',
                Body: 'Unsynced newer Teams message.',
                CreatedAt: '2026-12-25T09:25:00.000Z',
                IsRead: false,
            },
            {
                ID: 'tm-unsynced-older-explicit',
                ChatID: 'tm-chat-1on1',
                ReplyToMessageID: null,
                SenderEmail: 'cfo@meridian.example',
                SenderName: 'CFO',
                Body: 'Out-of-order older Teams message with IsRead=false.',
                CreatedAt: '2026-12-25T09:13:00.000Z',
                IsRead: false,
            },
            {
                ID: 'tm-unsynced-older-implicit',
                ChatID: 'tm-chat-1on1',
                ReplyToMessageID: null,
                SenderEmail: 'cfo@meridian.example',
                SenderName: 'CFO',
                Body: 'Out-of-order older Teams message omitting IsRead.',
                CreatedAt: '2026-12-25T09:14:00.000Z',
            },
        ];
        const filePath = path.join(tempDir, LocalJsonCommunicationProvider.SanitizeMailboxFilename(mailbox));
        fs.writeFileSync(filePath, JSON.stringify(fixture, null, 2), 'utf8');

        const provider = new LocalJsonCommunicationProvider(tempDir, { PersistWrites: true });

        // 1. Slack MessageIDs-scoped MarkRead marks ONLY synced msg, sets cursor to synced Ts, and preserves newer + older unsynced msgs unread!
        const slackRead = provider.MarkSlackChannelRead({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            LastReadTs: '1766649900.000100',
            IsRead: true,
            MessageIDs: ['sl-synced-1'],
        });
        expect(slackRead.UpdatedCount).toBe(1);
        expect(slackRead.LastReadTs).toBe('1766649900.000100');

        let state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.LastReadTs).toBe('1766649900.000100');
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-synced-1')?.IsRead).toBe(true);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-unsynced-newer')?.IsRead).toBe(false);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-unsynced-older-explicit')?.IsRead).toBe(false);
        // Out-of-order implicit-IsRead message is explicitly pinned false so advancing LastReadTs cannot swallow it!
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-unsynced-older-implicit')?.IsRead).toBe(false);

        // 2. Teams MessageIDs-scoped MarkRead derives watermark from synced CreatedAt (NOT wall-clock time!) and leaves unsynced msgs unread!
        const teamsRead = provider.MarkTeamsChatRead({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            IsRead: true,
            MessageIDs: ['tm-synced-1'],
        });
        expect(teamsRead.UpdatedCount).toBe(1);
        expect(teamsRead.LastReadAt).toBe('2026-12-25T09:15:00.000Z');

        state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.TeamsChats?.find((c) => c.ID === 'tm-chat-1on1')?.LastReadAt).toBe('2026-12-25T09:15:00.000Z');
        expect(state.TeamsMessages?.find((m) => m.ID === 'tm-synced-1')?.IsRead).toBe(true);
        expect(state.TeamsMessages?.find((m) => m.ID === 'tm-unsynced-newer')?.IsRead).toBe(false);
        expect(state.TeamsMessages?.find((m) => m.ID === 'tm-unsynced-older-explicit')?.IsRead).toBe(false);
        expect(state.TeamsMessages?.find((m) => m.ID === 'tm-unsynced-older-implicit')?.IsRead).toBe(false);

        // 3. Direct MarkTeamsChatRead with explicit watermark (no MessageIDs) respects LastReadAt per message!
        const watermarkRead = provider.MarkTeamsChatRead({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            LastReadAt: '2026-12-25T09:14:00.000Z',
            IsRead: true,
        });
        expect(watermarkRead.LastReadAt).toBe('2026-12-25T09:14:00.000Z');
        expect(watermarkRead.UpdatedCount).toBe(2); // only 09:13 and 09:14 <= 09:14!
        state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.TeamsMessages?.find((m) => m.ID === 'tm-unsynced-newer')?.IsRead).toBe(false);

        // 4. Archive & Snooze with MessageIDs only flag synced messages and leave unsynced messages & whole channel/chat unarchived/unsnoozed!
        const slackArch = provider.ArchiveSlackChannel({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            IsArchived: true,
            MessageIDs: ['sl-synced-1'],
        });
        expect(slackArch.UpdatedCount).toBe(1);
        const teamsArch = provider.ArchiveTeamsChat({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            IsArchived: true,
            MessageIDs: ['tm-synced-1'],
        });
        expect(teamsArch.UpdatedCount).toBe(1);

        state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-synced-1')?.IsArchived).toBe(true);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-unsynced-newer')?.IsArchived).toBeUndefined();
        expect(state.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.IsArchived).toBeUndefined();
        expect(state.TeamsMessages?.find((m) => m.ID === 'tm-synced-1')?.IsArchived).toBe(true);
        expect(state.TeamsMessages?.find((m) => m.ID === 'tm-unsynced-newer')?.IsArchived).toBeUndefined();
        expect(state.TeamsChats?.find((c) => c.ID === 'tm-chat-1on1')?.IsArchived).toBeUndefined();

        const snoozeIso = '2026-12-29T12:00:00.000Z';
        provider.SnoozeSlackChannel({
            Identifier: mailbox,
            ChannelID: 'sl-ch-exec',
            SnoozedUntil: snoozeIso,
            MessageIDs: ['sl-synced-1'],
        });
        provider.SnoozeTeamsChat({
            Identifier: mailbox,
            ChatID: 'tm-chat-1on1',
            SnoozedUntil: snoozeIso,
            MessageIDs: ['tm-synced-1'],
        });
        state = provider.LoadOrSeedMailbox(mailbox);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-synced-1')?.SnoozedUntil).toBe(snoozeIso);
        expect(state.SlackMessages?.find((m) => m.ID === 'sl-unsynced-newer')?.SnoozedUntil).toBeUndefined();
        expect(state.SlackChannels?.find((c) => c.ID === 'sl-ch-exec')?.SnoozedUntil).toBeUndefined();
        expect(state.TeamsMessages?.find((m) => m.ID === 'tm-synced-1')?.SnoozedUntil).toBe(snoozeIso);
        expect(state.TeamsMessages?.find((m) => m.ID === 'tm-unsynced-newer')?.SnoozedUntil).toBeUndefined();
        expect(state.TeamsChats?.find((c) => c.ID === 'tm-chat-1on1')?.SnoozedUntil).toBeUndefined();
    });
});
