import type { CompoundSignalItem, StrategicWorkSignal } from '@memberjunction/ai-agents';
import type {
    ScenarioCalendarEvent,
    ScenarioChatMessage,
    ScenarioInboundEmail,
    ScenarioSmsMessage,
} from '../src/types';
import { COS_BRIDGE_ADDRESSES, Q2_PRIORITY_IDS, SimulatedDayDate } from './world-model';

/** Followed chat channels opted into by the CEO (`SelectedChannelsJSON`). */
export const CEO_FOLLOWED_TEAMS_CHANNELS = [
    { id: 'team-exec::chan-leadership', name: 'exec-leadership' },
    { id: 'team-eng::chan-platform', name: 'eng-platform' },
] as const;

export const CEO_FOLLOWED_SLACK_CHANNELS = [
    { id: 'C-SALES-ASSOC', name: 'sales-associations' },
    { id: 'C-EXEC-ALERTS', name: 'exec-alerts' },
] as const;

/** Unfollowed channel IDs used to prove fail-closed channel filtering. */
export const UNFOLLOWED_CHANNELS = {
    TEAMS: 'team-social::chan-watercooler',
    SLACK: 'C-RANDOM-WATERCOOLER',
} as const;

/** Builds the multi-week mock inbound emails across Days 1, 7, 14, and 21. */
export function BuildScenarioInboundEmails(ceoEmail: string): ScenarioInboundEmail[] {
    return [
        {
            id: 'email-day01-board-chair',
            day: 1,
            hourUtc: 12,
            fromName: 'Catherine Sterling',
            fromEmail: 'catherine.sterling@board-partners.test',
            toEmail: ceoEmail,
            subject: 'Q2 Readiness Update & Association Vertical Sizing Request',
            rawBody:
                'Hi Alex, ahead of the Q2 Board Review I would love a concise update on Enterprise Self-Serve Onboarding readiness and verified US association market sizing figures. RAW_BODY_CANARY_EMAIL_BOARD_01',
            rawBodyCanary: 'RAW_BODY_CANARY_EMAIL_BOARD_01',
            targetKind: 'ceoInbox',
            priorityId: Q2_PRIORITY_IDS.US_ASSOCIATION_VERTICAL,
        },
        {
            id: 'email-day02-customer-escalation',
            day: 2,
            hourUtc: 15,
            fromName: 'Jordan Hale',
            fromEmail: 'jhale@northstar-assoc.test',
            toEmail: ceoEmail,
            subject: 'Urgent Escalation: Legacy CSV Export Patch Needed Before Renewal',
            rawBody:
                'Alex, our finance team hit a formatting bug on our legacy custom CSV export and needs an immediate engineering patch before Friday renewal sign-off. RAW_BODY_CANARY_EMAIL_ESCALATION_02',
            rawBodyCanary: 'RAW_BODY_CANARY_EMAIL_ESCALATION_02',
            targetKind: 'ceoInbox',
            priorityId: null,
        },
        {
            id: 'email-day07-marcus-pricing',
            day: 7,
            hourUtc: 13,
            fromName: 'Marcus Vance',
            fromEmail: 'marcus.vance@mercer-exec.test',
            toEmail: COS_BRIDGE_ADDRESSES.EMAIL,
            subject: 'Association Vertical Pricing Deck — Executive Review Before Board Prep',
            rawBody:
                'Hi Alex and Chief of Staff, I incorporated the US association market sizing numbers into v2 of the Association Vertical Pricing Deck. Can you confirm whether we should lock the Association Starter tier at $18k/year before I send to Catherine? RAW_BODY_CANARY_EMAIL_MARCUS_07',
            rawBodyCanary: 'RAW_BODY_CANARY_EMAIL_MARCUS_07',
            targetKind: 'cosDirect',
            priorityId: Q2_PRIORITY_IDS.US_ASSOCIATION_VERTICAL,
        },
        {
            id: 'email-day14-legacy-invoice-request',
            day: 14,
            hourUtc: 11,
            fromName: 'Account Management Desk',
            fromEmail: 'am-desk@mercer-exec.test',
            toEmail: ceoEmail,
            subject: 'Ad-Hoc Legacy Account Request: Custom PDF Invoice Layout & SFTP Export',
            rawBody:
                'Requesting two platform engineers to build a bespoke PDF invoice template and custom SFTP drop for a legacy account outside Q2 roadmap. RAW_BODY_CANARY_EMAIL_LEGACY_14',
            rawBodyCanary: 'RAW_BODY_CANARY_EMAIL_LEGACY_14',
            targetKind: 'ceoInbox',
            priorityId: null,
        },
    ];
}

/** Builds the mock calendar schedule across Days 1, 3, 7, 14, and 21. */
export function BuildScenarioCalendarEvents(ceoEmail: string): ScenarioCalendarEvent[] {
    return [
        {
            id: 'cal-day01-strategy-sync',
            day: 1,
            startHourUtc: 15,
            durationMinutes: 45,
            subject: 'Q2 Executive Strategy Sync',
            rawDescription:
                'Quarterly executive alignment covering Enterprise Self-Serve Onboarding, US Association Vertical expansion, and onboarding time-to-value metrics. RAW_BODY_CANARY_CAL_01',
            rawBodyCanary: 'RAW_BODY_CANARY_CAL_01',
            organizerEmail: ceoEmail,
            attendeeEmails: [
                ceoEmail,
                'sarah.chen@mercer-exec.test',
                'marcus.vance@mercer-exec.test',
                'priya.nair@mercer-exec.test',
                'david.morales@mercer-exec.test',
            ],
            location: 'Executive Conference Room / Zoom',
            onlineMeetingUrl: 'https://zoom.us/j/91000000001',
        },
        {
            id: 'cal-day03-eng-1on1',
            day: 3,
            startHourUtc: 16,
            durationMinutes: 30,
            subject: 'CEO / VP Engineering 1:1',
            rawDescription:
                'Private 1:1 with Sarah Chen reviewing SSO provisioning milestone status and confidential team retention updates. RAW_BODY_CANARY_CAL_03',
            rawBodyCanary: 'RAW_BODY_CANARY_CAL_03',
            organizerEmail: ceoEmail,
            attendeeEmails: [ceoEmail, 'sarah.chen@mercer-exec.test'],
            location: 'Private Zoom Room',
            onlineMeetingUrl: 'https://zoom.us/j/91000000003',
        },
        {
            id: 'cal-day07-sales-pipeline',
            day: 7,
            startHourUtc: 15,
            durationMinutes: 45,
            subject: 'Q2 Sales Pipeline & Product Alignment Sync',
            rawDescription:
                'Review Association Vertical Pricing Deck, Q2 pilot accounts, and onboarding time-to-value readiness. RAW_BODY_CANARY_CAL_07',
            rawBodyCanary: 'RAW_BODY_CANARY_CAL_07',
            organizerEmail: 'marcus.vance@mercer-exec.test',
            attendeeEmails: [ceoEmail, 'marcus.vance@mercer-exec.test', 'priya.nair@mercer-exec.test'],
            location: 'Microsoft Teams',
            onlineMeetingUrl: 'https://teams.microsoft.com/l/meetup-join/day07-sales-pipeline',
        },
        {
            id: 'cal-day14-ops-review',
            day: 14,
            startHourUtc: 17,
            durationMinutes: 45,
            subject: 'Day 14 Operations & Engineering Capacity Review',
            rawDescription:
                'Audit engineering capacity allocation across Q2 strategic priorities vs. unplanned legacy ad-hoc requests. RAW_BODY_CANARY_CAL_14',
            rawBodyCanary: 'RAW_BODY_CANARY_CAL_14',
            organizerEmail: 'david.morales@mercer-exec.test',
            attendeeEmails: [ceoEmail, 'sarah.chen@mercer-exec.test', 'david.morales@mercer-exec.test'],
            location: 'Microsoft Teams',
            onlineMeetingUrl: 'https://teams.microsoft.com/l/meetup-join/day14-ops-review',
        },
        {
            id: 'cal-day21-board-prep',
            day: 21,
            startHourUtc: 16,
            durationMinutes: 45,
            subject: 'Day 21 Executive Check-In & Board Prep',
            rawDescription:
                'Final Q2 launch readiness check-in and Board Chair briefing synthesis. RAW_BODY_CANARY_CAL_21',
            rawBodyCanary: 'RAW_BODY_CANARY_CAL_21',
            organizerEmail: ceoEmail,
            attendeeEmails: [
                ceoEmail,
                'sarah.chen@mercer-exec.test',
                'marcus.vance@mercer-exec.test',
                'priya.nair@mercer-exec.test',
                'david.morales@mercer-exec.test',
            ],
            location: 'Executive Boardroom / Zoom',
            onlineMeetingUrl: 'https://zoom.us/j/91000000021',
        },
    ];
}

/**
 * Mock Teams and Slack channel & DM messages spanning Days 1–21.
 * Includes unfollowed channel messages and DMs (while `IncludeDirectMessages = false` on Day 1)
 * plus canary body tokens to verify summary-only persistence in `MJ: Work Activities`.
 */
export const SCENARIO_CHAT_MESSAGES: readonly ScenarioChatMessage[] = [
    {
        id: 'teams-day01-exec-followed',
        platform: 'TeamsChat',
        day: 1,
        hourUtc: 13,
        channelId: 'team-exec::chan-leadership',
        channelName: 'exec-leadership',
        isDirectMessage: false,
        senderName: 'Sarah Chen',
        senderHandle: 'sarah.chen@mercer-exec.test',
        rawBody:
            'Workspace provisioning API skeleton is merged for Enterprise Self-Serve Onboarding. Ready for strategy sync. RAW_BODY_CANARY_TEAMS_EXEC_01',
        rawBodyCanary: 'RAW_BODY_CANARY_TEAMS_EXEC_01',
        priorityId: Q2_PRIORITY_IDS.SELF_SERVE_ONBOARDING,
        effortWeight: 2,
    },
    {
        id: 'teams-day01-unfollowed-watercooler',
        platform: 'TeamsChat',
        day: 1,
        hourUtc: 13,
        channelId: UNFOLLOWED_CHANNELS.TEAMS,
        channelName: 'watercooler',
        isDirectMessage: false,
        senderName: 'David Morales',
        senderHandle: 'david.morales@mercer-exec.test',
        rawBody:
            'Anyone up for tacos near the office after lunch? RAW_BODY_CANARY_TEAMS_UNFOLLOWED_01',
        rawBodyCanary: 'RAW_BODY_CANARY_TEAMS_UNFOLLOWED_01',
        priorityId: null,
    },
    {
        id: 'slack-day01-dm-before-optin',
        platform: 'Slack',
        day: 1,
        hourUtc: 14,
        channelId: 'D-DM-MARCUS-DAY01',
        channelName: 'dm-marcus',
        isDirectMessage: true,
        senderName: 'Marcus Vance',
        senderHandle: 'U-MARCUS',
        rawBody:
            'Quick private DM before DM opt-in is enabled — should NOT be observed on Day 1. RAW_BODY_CANARY_SLACK_DM_EXCLUDED_01',
        rawBodyCanary: 'RAW_BODY_CANARY_SLACK_DM_EXCLUDED_01',
        priorityId: Q2_PRIORITY_IDS.US_ASSOCIATION_VERTICAL,
    },
    {
        id: 'slack-day07-sales-followed',
        platform: 'Slack',
        day: 7,
        hourUtc: 14,
        channelId: 'C-SALES-ASSOC',
        channelName: 'sales-associations',
        isDirectMessage: false,
        senderName: 'Marcus Vance',
        senderHandle: 'U-MARCUS',
        rawBody:
            'Posted v2 Association Vertical Pricing Deck for review — Midwest Builders Association and National Allied Health Guild want Day 21 self-serve pilots. RAW_BODY_CANARY_SLACK_SALES_07',
        rawBodyCanary: 'RAW_BODY_CANARY_SLACK_SALES_07',
        priorityId: Q2_PRIORITY_IDS.US_ASSOCIATION_VERTICAL,
        effortWeight: 2,
    },
    {
        id: 'slack-day07-dm-after-optin',
        platform: 'Slack',
        day: 7,
        hourUtc: 16,
        channelId: 'D-DM-PRIYA-DAY07',
        channelName: 'dm-priya',
        isDirectMessage: true,
        senderName: 'Priya Nair',
        senderHandle: 'U-PRIYA',
        rawBody:
            'Flagging in DM that legacy custom report tickets are pulling engineering away from our onboarding time-to-value validation hooks. RAW_BODY_CANARY_SLACK_DM_OPTIN_07',
        rawBodyCanary: 'RAW_BODY_CANARY_SLACK_DM_OPTIN_07',
        priorityId: Q2_PRIORITY_IDS.ONBOARDING_TIME_TO_VALUE,
        effortWeight: 1,
    },
    {
        id: 'teams-day14-eng-legacy-1',
        platform: 'TeamsChat',
        day: 14,
        hourUtc: 14,
        channelId: 'team-eng::chan-platform',
        channelName: 'eng-platform',
        isDirectMessage: false,
        senderName: 'Sarah Chen',
        senderHandle: 'sarah.chen@mercer-exec.test',
        rawBody:
            'Completed 4 bespoke legacy CSV/PDF export hotfixes and custom SFTP scripts for renewal escalations this week. RAW_BODY_CANARY_TEAMS_LEGACY_14',
        rawBodyCanary: 'RAW_BODY_CANARY_TEAMS_LEGACY_14',
        priorityId: null,
        effortWeight: 5,
    },
    {
        id: 'teams-day18-eng-legacy-2',
        platform: 'TeamsChat',
        day: 18,
        hourUtc: 15,
        channelId: 'team-eng::chan-platform',
        channelName: 'eng-platform',
        isDirectMessage: false,
        senderName: 'David Morales',
        senderHandle: 'david.morales@mercer-exec.test',
        rawBody:
            'Ops capacity audit shows 72% of completed sprint tickets were unplanned legacy custom requests. RAW_BODY_CANARY_TEAMS_LEGACY_18',
        rawBodyCanary: 'RAW_BODY_CANARY_TEAMS_LEGACY_18',
        priorityId: null,
        effortWeight: 5,
    },
];

/** Mock CEO SMS wake-up messages sent while traveling on Days 1 and 7. */
export const SCENARIO_SMS_MESSAGES: readonly ScenarioSmsMessage[] = [
    {
        id: 'sms-day01-airport-briefing',
        day: 1,
        hourUtc: 14,
        fromPhone: COS_BRIDGE_ADDRESSES.CEO_PHONE,
        toPhone: COS_BRIDGE_ADDRESSES.SMS_PHONE,
        body: 'Running to the airport — give me my 3-bullet morning briefing and flag anything slipping on Enterprise Self-Serve Onboarding',
    },
    {
        id: 'sms-day07-marcus-deck',
        day: 7,
        hourUtc: 17,
        fromPhone: COS_BRIDGE_ADDRESSES.CEO_PHONE,
        toPhone: COS_BRIDGE_ADDRESSES.SMS_PHONE,
        body: "Can you check on Marcus's association pricing deck?",
    },
];

/**
 * Builds the consolidated 21-day `StrategicWorkSignal[]` dataset fed to `AnalyzeStrategicDivergence`
 * on Day 21, grounded directly in the scenario's tasks, work activities, and meeting decisions.
 */
export function BuildDay21StrategicSignals(
    baseDateUtc: Date,
    taskRecordIds: Readonly<Record<string, string>>
): StrategicWorkSignal[] {
    return [
        // Priority 1 — Enterprise Self-Serve Onboarding (under-invested, slipped twice, blocked)
        {
            id: taskRecordIds['sso-provisioning'] ?? 'sig-p1-sso-task',
            kind: 'Task',
            title: 'Enterprise Self-Serve Onboarding: SSO Provisioning & Tenant Activation',
            summary: 'Slipped twice (Day 12 -> Day 16 -> Day 22) and blocked on billing webhook signing key rotation sign-off.',
            priorityId: Q2_PRIORITY_IDS.SELF_SERVE_ONBOARDING,
            occurredAt: SimulatedDayDate(baseDateUtc, 14, 18),
            effortWeight: 2,
            ownerName: 'Sarah Chen',
            status: 'Blocked',
            dueDate: SimulatedDayDate(baseDateUtc, 18, 17),
            slipCount: 2,
            evidenceNote: 'Blocked on billing webhook signing key rotation approval; missed Day 18 launch target.',
            deepLinkUrl: 'https://explorer.mercer-exec.test/tasks/sso-provisioning',
        },
        {
            id: 'sig-p1-decision-day14',
            kind: 'MeetingDecision',
            title: 'Day 14 Executive Freeze on Non-P0 Legacy Custom Requests',
            summary: 'CEO froze non-P0 legacy custom requests after Priority 1 slipped twice.',
            priorityId: Q2_PRIORITY_IDS.SELF_SERVE_ONBOARDING,
            occurredAt: SimulatedDayDate(baseDateUtc, 14, 17),
            effortWeight: 1,
            ownerName: 'David Morales',
            status: 'AtRisk',
            dueDate: SimulatedDayDate(baseDateUtc, 18, 17),
            slipCount: 1,
            evidenceNote: 'Seven urgent escalations bypassed triage before Day 14.',
        },
        // Priority 2 — US Association Market Vertical (pricing deck done, pilots waiting on P1)
        {
            id: taskRecordIds['association-pricing-deck'] ?? 'sig-p2-pricing-task',
            kind: 'Task',
            title: 'US Association Vertical: Pricing Deck & Association Starter Tier',
            summary: 'Pricing deck completed with US association market sizing citations; five pilots blocked on Priority 1 launch.',
            priorityId: Q2_PRIORITY_IDS.US_ASSOCIATION_VERTICAL,
            occurredAt: SimulatedDayDate(baseDateUtc, 10, 16),
            effortWeight: 3,
            ownerName: 'Marcus Vance',
            status: 'Completed',
            dueDate: SimulatedDayDate(baseDateUtc, 10, 17),
            slipCount: 0,
            evidenceNote: 'Board-ready pricing deck finalized; 5 association pilots queued for self-serve launch.',
            deepLinkUrl: 'https://explorer.mercer-exec.test/tasks/association-pricing-deck',
        },
        // Priority 3 — Cut Customer Onboarding Time-to-Value by 40% (stalled/under-invested)
        {
            id: taskRecordIds['onboarding-ttv-validation'] ?? 'sig-p3-ttv-task',
            kind: 'Task',
            title: 'Customer Onboarding Time-to-Value: Automated CSV Import Validation',
            summary: 'Stalled at 15% progress with zero engineering backend commits across Days 8-20.',
            priorityId: Q2_PRIORITY_IDS.ONBOARDING_TIME_TO_VALUE,
            occurredAt: SimulatedDayDate(baseDateUtc, 15, 16),
            effortWeight: 1,
            ownerName: 'Priya Nair',
            status: 'Blocked',
            dueDate: SimulatedDayDate(baseDateUtc, 17, 17),
            slipCount: 1,
            evidenceNote: 'Waiting on platform engineering bandwidth diverted to legacy custom exports.',
            deepLinkUrl: 'https://explorer.mercer-exec.test/tasks/onboarding-ttv-validation',
        },
        // Unaligned legacy ad-hoc work (>70% of total effort weight = 19 / 26 = 73.1% unaligned!)
        {
            id: 'sig-unaligned-legacy-csv-northstar',
            kind: 'WorkActivity',
            title: 'Ad-hoc Legacy Renewal Patch: Custom CSV Export Formatter',
            summary: 'Three senior engineers pulled for two days to patch legacy account CSV formatting.',
            priorityId: null,
            occurredAt: SimulatedDayDate(baseDateUtc, 9, 15),
            effortWeight: 5,
            ownerName: 'Sarah Chen',
            status: 'Completed',
            evidenceNote: 'Unplanned renewal escalation bypassing triage queue.',
        },
        {
            id: 'sig-unaligned-legacy-pdf-invoices',
            kind: 'WorkActivity',
            title: 'Ad-hoc Legacy Account Request: Custom PDF Invoice Templates',
            summary: 'Bespoke PDF billing layout built outside Q2 strategic roadmap.',
            priorityId: null,
            occurredAt: SimulatedDayDate(baseDateUtc, 12, 14),
            effortWeight: 4,
            ownerName: 'Sarah Chen',
            status: 'Completed',
            evidenceNote: 'Requested directly by account management outside Q2 priorities.',
        },
        {
            id: 'sig-unaligned-legacy-sftp-drop',
            kind: 'WorkActivity',
            title: 'Ad-hoc Legacy SFTP Batch Export Script Maintenance',
            summary: 'One-off nightly SFTP bridge hotfixes for legacy customers.',
            priorityId: null,
            occurredAt: SimulatedDayDate(baseDateUtc, 14, 15),
            effortWeight: 5,
            ownerName: 'David Morales',
            status: 'Completed',
            evidenceNote: 'Logged 38 unplanned engineering hours in Week 2.',
        },
        {
            id: 'sig-unaligned-legacy-custom-reports',
            kind: 'WorkActivity',
            title: 'Ad-hoc Bespoke Quarterly Report Tweaks for Legacy Accounts',
            summary: 'Seven custom SQL report adjustments delivered for non-strategic accounts.',
            priorityId: null,
            occurredAt: SimulatedDayDate(baseDateUtc, 18, 16),
            effortWeight: 5,
            ownerName: 'David Morales',
            status: 'Completed',
            evidenceNote: 'Accounted for 72% cumulative unplanned engineering & ops effort.',
        },
    ];
}

/**
 * Builds realistic Northstar Industrial unread emails arriving over 3.5 hours while CEO Alex Mercer
 * is in back-to-back meetings (CFO David Park + VP CS Elena Vance + VP Eng Maya Lin) plus one
 * already-read routine email to verify unread-only gating and compound multi-signal SMS escalation.
 */
export function BuildCompoundUnreadNorthstarEmails(referenceNow: Date): CompoundSignalItem[] {
    const msPerHour = 60 * 60 * 1000;
    return [
        {
            id: 'northstar-cfo-david-park-01',
            sourceKind: 'Email',
            senderName: 'David Park',
            senderEmail: 'david.park@northstar-industrial.test',
            department: 'Finance',
            subject: 'Northstar / Apex $1.4M renewal — CFO margin erosion flag before Friday board meeting',
            summary:
                'CFO David Park flagged a 14% gross margin compression if Apex receives the proposed pricing concession ahead of Friday board review.',
            occurredAt: new Date(referenceNow.getTime() - 3.5 * msPerHour),
            isUnread: true,
            linkedEntityName: 'Apex Industrial ($1.4M Renewal)',
            strategicPriorityName: 'Q2 Enterprise Renewals',
            riskKeywords: ['renewal', 'margin', 'cfo', 'board meeting', '$1.4M'],
            deepLinkUrl: 'https://mail.northstar-industrial.test/messages/northstar-cfo-david-park-01',
        },
        {
            id: 'northstar-cs-elena-vance-02',
            sourceKind: 'Email',
            senderName: 'Elena Vance',
            senderEmail: 'elena.vance@northstar-industrial.test',
            department: 'Customer Success',
            subject: 'Apex Industrial renewal escalation — customer pausing signature',
            summary:
                'VP Customer Success Elena Vance reported Apex procurement paused the $1.4M annual renewal signature pending written security remediation.',
            occurredAt: new Date(referenceNow.getTime() - 2.0 * msPerHour),
            isUnread: true,
            linkedEntityName: 'Apex Industrial ($1.4M Renewal)',
            strategicPriorityName: 'Q2 Enterprise Renewals',
            riskKeywords: ['renewal', 'escalation', 'churn', 'at risk'],
            deepLinkUrl: 'https://mail.northstar-industrial.test/messages/northstar-cs-elena-vance-02',
        },
        {
            id: 'northstar-eng-maya-lin-03',
            sourceKind: 'Email',
            senderName: 'Maya Lin',
            senderEmail: 'maya.lin@northstar-industrial.test',
            department: 'Engineering',
            subject: 'SOC-2 encryption audit blocker on Apex dedicated tenant',
            summary:
                'VP Engineering Maya Lin escalated an unresolved SOC-2 audit blocker on the Apex dedicated tenant that slipped past today cutoff.',
            occurredAt: new Date(referenceNow.getTime() - 0.5 * msPerHour),
            isUnread: true,
            linkedEntityName: 'Apex Industrial ($1.4M Renewal)',
            strategicPriorityName: 'Q2 Enterprise Renewals',
            riskKeywords: ['soc-2', 'blocker', 'slipped', 'deadline'],
            deepLinkUrl: 'https://mail.northstar-industrial.test/messages/northstar-eng-maya-lin-03',
        },
        {
            id: 'northstar-already-read-noise-04',
            sourceKind: 'Email',
            senderName: 'Facilities Desk',
            senderEmail: 'facilities@northstar-industrial.test',
            department: 'Operations',
            subject: 'Apex Industrial renewal kickoff lunch catering confirmation',
            summary: 'Already-read routine catering confirmation that must be excluded when unreadOnly is true.',
            occurredAt: new Date(referenceNow.getTime() - 1.0 * msPerHour),
            isUnread: false,
            linkedEntityName: 'Apex Industrial ($1.4M Renewal)',
            strategicPriorityName: 'Q2 Enterprise Renewals',
            riskKeywords: [],
            deepLinkUrl: 'https://mail.northstar-industrial.test/messages/northstar-already-read-noise-04',
        },
    ];
}
