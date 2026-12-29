// @world-module core-mj/unified-inbox-v3
/**
 * Deterministic multi-source Integration Test World for MemberJunction Unified Inbox v3.
 *
 * All identifiers are deterministic RFC-4122 UUIDs and all domains are reserved `.example`
 * test domains with zero production data or secrets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const UNIFIED_INBOX_FIXTURE_PATH = path.join(__dirname, 'fixtures', 'unified-inbox-world.json');

export const UNIFIED_INBOX_WORLD = {
    seedRunTag: 'unified-inbox-v3-world-v1',
    internalDomains: ['meridian.example'],
    principals: {
        exec: {
            ID: 'b1000001-1000-4000-8000-000000000001',
            Name: 'Claire Sterling',
            FirstName: 'Claire',
            LastName: 'Sterling',
            Email: 'inbox.exec@meridian.example',
            Type: 'User',
            IsActive: true,
        },
        restricted: {
            ID: 'b1000001-1000-4000-8000-000000000002',
            Name: 'Devon Brooks',
            FirstName: 'Devon',
            LastName: 'Brooks',
            Email: 'inbox.restricted@meridian.example',
            Type: 'User',
            IsActive: true,
        },
        collaborator: {
            ID: 'b1000001-1000-4000-8000-000000000003',
            Name: 'Marcus Hale',
            FirstName: 'Marcus',
            LastName: 'Hale',
            Email: 'marcus.hale@meridian.example',
            Type: 'User',
            IsActive: true,
        },
    },
    roles: {
        execGovernanceRole: {
            ID: 'b1000002-1000-4000-8000-000000000001',
            Name: 'IT Unified Inbox Executive',
            Description: 'Integration test role for Principal A (authorized executive with full read access).',
        },
        restrictedAnalystRole: {
            ID: 'b1000002-1000-4000-8000-000000000002',
            Name: 'IT Unified Inbox Restricted Analyst',
            Description: 'Integration test role for Principal B (lacks read permission on confidential companies and restricted fields).',
        },
    },
    channelTypes: {
        LocalJsonMultiSourceID: '875090E4-1967-4288-8771-2B341C1E7A20',
        MJCollaborationID: '93979ACB-FC63-4752-B0D1-AD6F7D168D34',
        Microsoft365UcaTypeCode: 'microsoft365',
    },
    connectedAccount: {
        UserConnectedAccountID: 'b1000003-1000-4000-8000-000000000001',
        Label: 'Claire Meridian Multi-Source',
        DisplayName: 'Claire Sterling (Meridian Fixture)',
        ExternalEmail: 'inbox.exec@meridian.example',
    },
    collaboration: {
        ConversationsResourceTypeID: '81D4BC3D-9FEB-EF11-B01A-286B35C04427',
        ConversationID: 'b1000004-1000-4000-8000-000000000001',
        ConversationName: 'Meridian Q1 Launch Space',
        ResourcePermissionID: 'b1000004-1000-4000-8000-000000000010',
        Details: [
            {
                ID: 'b1000004-1000-4000-8000-000000000021',
                Role: 'User',
                Message: 'Kickoff note in MJ Collaboration for Meridian Apex Holdings launch readiness.',
            },
            {
                ID: 'b1000004-1000-4000-8000-000000000022',
                Role: 'User',
                Message: 'Confirmed: product, legal, and finance milestones are aligned.',
            },
        ],
    },
    confidentialTarget: {
        EntityName: 'MJ: Companies',
        ID: 'b1000005-1000-4000-8000-000000000001',
        Name: 'Meridian Apex Holdings',
        Description: 'Confidential M&A target — account code MER-APEX-2026.',
        Domain: 'meridian-apex.example',
    },
    governancePolicies: {
        OrgPolicyID: 'b1000006-1000-4000-8000-000000000001',
        RolePolicyID: 'b1000006-1000-4000-8000-000000000002',
        UserPolicyID: 'b1000006-1000-4000-8000-000000000003',
    },
    rules: {
        SecurityRuleID: 'b1000007-1000-4000-8000-000000000001',
        SecurityRuleName: 'IT: Tag & Prioritize P0 Security Notices',
    },
    prompts: {
        OrgTriagePromptID: 'b1000008-1000-4000-8000-000000000001',
        OrgTriagePromptName: 'IT Inbox: Org Custom Triage Prompt',
        UserTriagePromptID: 'b1000008-1000-4000-8000-000000000002',
        UserTriagePromptName: 'IT Inbox: User Override Triage Prompt',
    },
    agent: {
        AgentID: 'b1000009-1000-4000-8000-000000000001',
        AgentName: 'IT Unified Inbox Test Agent',
        AgentRunID: 'b1000009-1000-4000-8000-000000000002',
        ActionExecutionLogID: 'b1000009-1000-4000-8000-000000000003',
    },
    resolver: {
        DeterministicT0ID: 'CDAC2EB0-2902-42BA-9E94-3D1D16977232',
    },
};

/** Load and return a fresh parsed copy of the checked-in multi-source JSON fixture. */
export function loadUnifiedInboxFixture() {
    const raw = fs.readFileSync(UNIFIED_INBOX_FIXTURE_PATH, 'utf8');
    return JSON.parse(raw);
}

/** Deterministic count of seeded records in the Unified Inbox world + fixture bundle. */
export function countSeededUnifiedInboxWorldRecords() {
    const fixture = loadUnifiedInboxFixture();
    return (
        Object.keys(UNIFIED_INBOX_WORLD.principals).length +
        Object.keys(UNIFIED_INBOX_WORLD.roles).length +
        1 + // connected account
        1 + // collaboration conversation
        UNIFIED_INBOX_WORLD.collaboration.Details.length +
        1 + // confidential target company
        Object.keys(UNIFIED_INBOX_WORLD.governancePolicies).length +
        1 + // deterministic rule
        2 + // org + user triage prompt overrides
        fixture.Messages.length +
        fixture.Events.length +
        fixture.SlackChannels.length +
        fixture.SlackMessages.length +
        fixture.TeamsChats.length +
        fixture.TeamsMessages.length
    );
}

/** Build deterministic Loom continuous-append items across all 4 virtual sources. */
export function buildLoomAppendItems() {
    const mailbox = UNIFIED_INBOX_WORLD.principals.exec.Email;
    return {
        chunkBundle: {
            Messages: [
                {
                    ID: 'uibx-em-loom-001',
                    ThreadID: 'thr-uibx-em-loom-001',
                    Folder: 'Inbox',
                    Direction: 'Inbound',
                    From: 'elena.vance@northstar-partner.example',
                    FromName: 'Elena Vance',
                    To: mailbox,
                    ToRecipients: [mailbox],
                    CCRecipients: [],
                    BCCRecipients: [],
                    Subject: 'Loom Appended Email — Updated Counter-Signature',
                    Body: 'Fresh Loom email confirming counter-signature for Meridian Apex Holdings.',
                    HTMLBody: '<p>Fresh Loom email confirming counter-signature for Meridian Apex Holdings.</p>',
                    IsRead: false,
                    CreatedAt: '2026-12-25T11:00:00.000Z',
                    ReceivedAt: '2026-12-25T11:00:00.000Z',
                },
            ],
            Events: [
                {
                    ID: 'uibx-cal-loom-001',
                    SeriesID: null,
                    ICalUID: 'ical-uibx-cal-loom-001@meridian.example',
                    Subject: 'Loom Appended Calendar — Post-Signature Debrief',
                    Body: 'Debrief immediately after board sign-off.',
                    StartTime: '2026-12-26T16:00:00.000Z',
                    EndTime: '2026-12-26T16:30:00.000Z',
                    TimeZone: 'UTC',
                    IsAllDay: false,
                    Location: 'Virtual Room C',
                    Organizer: 'marcus.hale@meridian.example',
                    Attendees: [{ Email: mailbox, Name: 'Claire Sterling', Required: true, Response: 'None' }],
                    IsCancelled: false,
                    OnlineMeetingUrl: null,
                    ShowAs: 'Busy',
                    LastModified: '2026-12-25T11:01:00.000Z',
                    IsRead: false,
                },
            ],
        },
        ndjsonBundle: {
            SlackMessages: [
                {
                    ID: 'uibx-sl-loom-001',
                    ChannelID: 'uibx-sl-exec',
                    ThreadTs: '1766660520.000900',
                    Ts: '1766660520.000900',
                    SenderEmail: 'marcus.hale@meridian.example',
                    SenderName: 'Marcus Hale',
                    SenderHandle: '@marcus',
                    Body: 'Loom appended Slack update: Q1 board appendix uploaded.',
                    CreatedAt: '2026-12-25T11:02:00.000Z',
                    IsRead: false,
                },
            ],
            TeamsMessages: [
                {
                    ID: 'uibx-tm-loom-001',
                    ChatID: 'uibx-tm-1on1',
                    ReplyToMessageID: null,
                    SenderEmail: 'marcus.hale@meridian.example',
                    SenderName: 'Marcus Hale',
                    Body: 'Loom appended Teams update: 3:30 PM slot confirmed with Elena.',
                    CreatedAt: '2026-12-25T11:03:00.000Z',
                    IsRead: false,
                },
            ],
        },
    };
}
