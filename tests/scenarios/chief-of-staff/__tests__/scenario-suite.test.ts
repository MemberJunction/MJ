import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import {
    AnalyzeStrategicDivergence,
    DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY,
    DefaultWorkSurfaceSummarizer,
    DispatchProactiveSmsEscalation,
    EvaluateCompoundUnreadSignals,
    EvaluateProactiveOpportunity,
    ExtractResearchOpportunities,
    FormatResearchProposalMessage,
    FormatStrategicDivergenceMessage,
    NormalizeProactiveDelegationPolicy,
    ResolveEffectiveProactiveSmsEscalationPolicy,
    type IWorkActivityStore,
    type ObservedWorkSurfaceItem,
} from '@memberjunction/ai-agents';
import type {
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkSurfaceTypeEntity,
} from '@memberjunction/core-entities';
import {
    BuildCompoundUnreadNorthstarEmails,
    BuildDay21StrategicSignals,
    BuildScenarioCalendarEvents,
    BuildScenarioInboundEmails,
    CEO_FOLLOWED_SLACK_CHANNELS,
    SCENARIO_CHAT_MESSAGES,
    UNFOLLOWED_CHANNELS,
} from '../fixtures/mock-events';
import {
    BuildQ2StrategicPriorities,
    CEO_PERSONAL_COS_INSTANCE,
    FormatPersonalCosAdditionalInstructions,
    SCENARIO_MEETINGS,
    SimulatedDayDate,
} from '../fixtures/world-model';
import { ParseScenarioCliArgs, ValidateScenarioDatabaseGuard } from '../src/cli-options';
import {
    ReadLocalJsonExecutiveMailbox,
    ScenarioCalendarWorkSurface,
    ScenarioChatWorkSurface,
    ScenarioMailWorkSurface,
    ScenarioMockOAuthResolver,
    SeedLocalJsonExecutiveMailbox,
} from '../src/mock-bridges';
import { FormatScenarioMarkdownReport } from '../src/report-writer';
import type { ScenarioRunSummary } from '../src/types';
import { LoadWebVttFixture, ParseVttTimestampMs } from '../src/vtt-parser';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(CURRENT_DIR, '..', 'fixtures');

interface RecordedActivityEntry {
    OwnerUserID: string;
    WorkSurfaceTypeID: string;
    UserConnectedAccountID: string | null;
    Item: ObservedWorkSurfaceItem;
    Summary: string;
}

function makeInMemoryActivityStore(): {
    store: IWorkActivityStore;
    recorded: RecordedActivityEntry[];
} {
    const recorded: RecordedActivityEntry[] = [];
    const seen = new Set<string>();
    const store: IWorkActivityStore = {
        ExistsByExternalKey: async (ownerUserId, workSurfaceTypeId, externalItemKey) =>
            seen.has(`${ownerUserId}:${workSurfaceTypeId}:${externalItemKey}`),
        InsertActivity: async (input) => {
            const key = `${input.OwnerUserID}:${input.WorkSurfaceTypeID}:${input.Item.ExternalItemKey}`;
            seen.add(key);
            recorded.push(input);
            return key;
        },
    };
    return { store, recorded };
}

describe('Chief of Staff Multi-Week CEO Scenario Suite — Deterministic Verification', () => {
    const baseDateUtc = new Date('2026-11-15T12:00:00.000Z');
    const ceoUser = {
        ID: '11111111-1111-4111-8111-111111111111',
        Email: 'alex.mercer@mercer-exec.test',
        Name: 'Alex Mercer',
    } as UserInfo;

    it('parses all five multi-speaker WebVTT transcripts across Days 1-21', () => {
        expect(ParseVttTimestampMs('00:02:46.500')).toBe(166500);

        for (const meeting of SCENARIO_MEETINGS) {
            const parsed = LoadWebVttFixture(FIXTURES_DIR, meeting.fileName);
            expect(parsed.segments.length).toBeGreaterThanOrEqual(10);
            expect(parsed.speakers.length).toBeGreaterThanOrEqual(2);
            expect(parsed.durationMs).toBeGreaterThan(0);
            expect(parsed.totalWordCount).toBeGreaterThan(200);
        }
    });

    it('extracts both Day 1 open executive research questions and routes AutoWithinBounds vs Propose correctly', () => {
        const day1Vtt = LoadWebVttFixture(FIXTURES_DIR, 'day01-strategy-sync.vtt');
        const opportunities = ExtractResearchOpportunities(
            [
                {
                    sourceKind: 'MeetingTranscript',
                    sourceRecordId: 'transcript-day01',
                    sourceTitle: 'Q2 Executive Strategy Sync',
                    text: day1Vtt.fullText,
                    occurredAt: SimulatedDayDate(baseDateUtc, 1, 16),
                    askedBy: 'Marcus Vance',
                },
            ],
            { maxOpportunities: 5 }
        );

        const assocQuestion = opportunities.find((o) =>
            o.question.toLowerCase().includes('associations in the us')
        );
        const budgetQuestion = opportunities.find(
            (o) =>
                o.question.toLowerCase().includes('software budgets') ||
                o.question.toLowerCase().includes('ams replacement')
        );

        expect(assocQuestion).toBeDefined();
        expect(budgetQuestion).toBeDefined();

        const autoPolicy = NormalizeProactiveDelegationPolicy({
            mode: 'AutoWithinBounds',
            allowedReadOnlySubAgents: ['Research Agent'],
            maxCostPerRunUSD: 0.5,
            maxDailyCostUSD: 2.5,
            maxAutoRunsPerDay: 3,
        });
        const usageState = {
            utcDateKey: '2026-11-15',
            dailySpendUSD: 0,
            dailyAutoRuns: 0,
            seenFingerprints: new Set<string>(),
        };

        const autoDecision = EvaluateProactiveOpportunity(assocQuestion!, autoPolicy, usageState);
        expect(autoDecision.action).toBe('AutoDispatch');
        expect(autoDecision.reason).toBe('within_auto_dispatch_bounds');

        const proposePolicy = NormalizeProactiveDelegationPolicy({
            mode: 'Propose',
            allowedReadOnlySubAgents: ['Research Agent'],
        });
        const proposeDecision = EvaluateProactiveOpportunity(budgetQuestion!, proposePolicy, usageState);
        expect(proposeDecision.action).toBe('ProposeToUser');
        expect(proposeDecision.reason).toBe('policy_mode_propose');

        const proposalCard = FormatResearchProposalMessage(budgetQuestion!, proposeDecision);
        expect(proposalCard).toContain('### Proactive Research Proposal');
        expect(proposalCard).not.toContain('<untrusted_external_data');
        expect(proposalCard).toContain('Observed external summary — sanitized passive content');
    });

    it('detects High-severity Strategic Plan Divergence across the 21-day execution arc', () => {
        const priorities = BuildQ2StrategicPriorities(baseDateUtc);
        const signals = BuildDay21StrategicSignals(baseDateUtc, {
            'sso-provisioning': 'task-sso-1',
            'association-pricing-deck': 'task-pricing-2',
            'onboarding-ttv-validation': 'task-ttv-3',
        });

        const report = AnalyzeStrategicDivergence({
            priorities,
            signals,
            now: SimulatedDayDate(baseDateUtc, 21, 18),
            windowDays: 21,
        });

        expect(report.overallSeverity).toBe('High');
        expect(report.unalignedEffortSharePct).toBeGreaterThanOrEqual(65);
        const codes = new Set(report.findings.map((f) => f.code));
        expect(codes.has('unaligned_effort_drift')).toBe(true);
        expect(codes.has('repeated_milestone_slips')).toBe(true);
        expect(codes.has('unaddressed_blockers')).toBe(true);

        const alertText = FormatStrategicDivergenceMessage(report);
        expect(alertText).toContain('Strategic Plan Divergence');
        expect(alertText).toContain('Sarah Chen');
    });

    it('correlates 3 unread Northstar Industrial emails (CFO + CS + Eng over 3.5h) into a policy-gated <=300-char proactive SMS and clean Primary Thread brief', async () => {
        const evalNow = SimulatedDayDate(baseDateUtc, 21, 16, 30);
        const signals = BuildCompoundUnreadNorthstarEmails(evalNow);
        expect(signals).toHaveLength(4); // 3 unread + 1 already-read noise item

        // 1. Safe-by-default policy suppresses escalation
        const defaultBlocked = await EvaluateCompoundUnreadSignals(
            signals,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY,
            { now: evalNow }
        );
        expect(defaultBlocked.every((a) => !a.shouldEscalate)).toBe(true);

        // 2. Active CEO SMS ceiling + opt-in policy escalates ONLY the 3 unread signals
        const ceoCeiling = {
            Status: 'Active' as const,
            CoordinationMode: 'Autonomous' as const,
            smsChannelEnabled: true,
        };
        const policy = ResolveEffectiveProactiveSmsEscalationPolicy(ceoCeiling, {
            enabled: true,
            windowHours: 6,
            unreadOnly: true,
            maxSmsPerDay: 3,
            dedupWindowHours: 12,
        });
        const assessments = await EvaluateCompoundUnreadSignals(signals, policy, { now: evalNow });
        expect(assessments).toHaveLength(1);
        const top = assessments[0];
        expect(top.shouldEscalate).toBe(true);
        expect(top.severity).toBe('Critical');
        expect(top.signalIds).toHaveLength(3);
        expect(top.signalIds).not.toContain('northstar-already-read-noise-04');
        expect(top.distinctSenders).toEqual(['David Park', 'Elena Vance', 'Maya Lin']);
        expect(top.smsBody.length).toBeLessThanOrEqual(300);
        expect(top.homeThreadBriefMarkdown).not.toContain('<untrusted_external_data');
        expect(top.homeThreadBriefMarkdown).toContain('David Park');
        expect(top.homeThreadBriefMarkdown).toContain('Elena Vance');
        expect(top.homeThreadBriefMarkdown).toContain('Maya Lin');

        // 3. Dispatch sends SMS + mirrors Primary Thread brief, and deduplicates 15m follow-up pass
        const sentSmsBodies: string[] = [];
        const mirroredBriefs: string[] = [];
        const seenFingerprints = new Map<string, Date>();
        let smsSentToday = 0;
        const dateKey = evalNow.toISOString().slice(0, 10);

        const delivery = {
            SendOwnerSmsAlert: async (params: { smsBody: string }) => {
                sentSmsBodies.push(params.smsBody);
                return { sent: true, externalMessageId: 'sms-northstar-1' };
            },
            PostHomeThreadCompoundBrief: async (params: { markdownBrief: string }) => {
                mirroredBriefs.push(params.markdownBrief);
                return 'detail-northstar-1';
            },
        };

        const first = await DispatchProactiveSmsEscalation({
            ownerUser: ceoUser,
            agentId: '00000000-0000-4000-8000-000000000002',
            assessment: top,
            policy,
            userPolicyCeiling: ceoCeiling,
            usageState: { dateKey, smsSentToday, seenFingerprints },
            delivery,
            now: evalNow,
            onRecordDispatch: (rec) => {
                if (rec.smsSent) {
                    smsSentToday++;
                    seenFingerprints.set(rec.fingerprint, rec.dispatchedAt);
                }
            },
        });
        expect(first.status).toBe('Sent');
        expect(first.smsSent).toBe(true);
        expect(first.homeThreadPosted).toBe(true);
        expect(sentSmsBodies).toHaveLength(1);
        expect(mirroredBriefs).toHaveLength(1);

        const repeat = await DispatchProactiveSmsEscalation({
            ownerUser: ceoUser,
            agentId: '00000000-0000-4000-8000-000000000002',
            assessment: top,
            policy,
            userPolicyCeiling: ceoCeiling,
            usageState: { dateKey, smsSentToday, seenFingerprints },
            delivery,
            now: new Date(evalNow.getTime() + 15 * 60 * 1000),
        });
        expect(repeat.status).toBe('SkippedDuplicate');
        expect(repeat.smsSent).toBe(false);
        expect(sentSmsBodies).toHaveLength(1);
    });

    it('enforces channel opt-in, DM gating, and zero raw-body canary persistence in ScenarioChatWorkSurface', async () => {
        const oauth = new ScenarioMockOAuthResolver();
        oauth.RegisterConnectedAccount('Slack', { ID: 'acct-slack' } as MJUserConnectedAccountEntity);

        const slackSurfaceType = {
            ID: 'st-slack',
            Code: 'Slack',
            Name: 'Slack',
            ConnectedAccountProvider: 'Slack',
            SupportsChannelSelection: true,
            SupportsDirectMessages: true,
            IsActive: true,
            IsEnabledForOrg: true,
        } as MJWorkSurfaceTypeEntity;

        const slackSurface = new ScenarioChatWorkSurface('Slack', SCENARIO_CHAT_MESSAGES, baseDateUtc);
        const summarizer = new DefaultWorkSurfaceSummarizer();

        // 1. Fail closed when neither channels nor DMs are opted in
        const emptyStore = makeInMemoryActivityStore();
        const emptyPref = {
            ID: 'pref-empty',
            UserID: ceoUser.ID,
            WorkSurfaceTypeID: slackSurfaceType.ID,
            IsEnabled: true,
            IncludeDirectMessages: false,
            SelectedChannelsJSON: null,
            DailyCostCapUSD: 5,
            DailySpendUSD: 0,
            DailySpendDate: null,
            SyncCursor: null,
            Save: async () => true,
        } as MJUserWorkSurfacePreferenceEntity;

        slackSurface.SetCurrentDay(7);
        const emptySync = await slackSurface.SyncForUserPreference(slackSurfaceType, emptyPref, ceoUser, {
            Now: SimulatedDayDate(baseDateUtc, 7, 17),
            OAuthResolver: oauth,
            ActivityStore: emptyStore.store,
            Summarizer: summarizer,
        });
        expect(emptySync.ItemsRecorded).toBe(0);
        expect(emptyStore.recorded).toHaveLength(0);

        // 2. Followed channels only (IncludeDirectMessages = false): captures followed channels, excludes unfollowed + DMs
        const channelOnlyStore = makeInMemoryActivityStore();
        const channelPref = {
            ...emptyPref,
            ID: 'pref-chan',
            SelectedChannelsJSON: JSON.stringify(CEO_FOLLOWED_SLACK_CHANNELS),
            IncludeDirectMessages: false,
            Save: async () => true,
        } as MJUserWorkSurfacePreferenceEntity;

        const chanSync = await slackSurface.SyncForUserPreference(slackSurfaceType, channelPref, ceoUser, {
            Now: SimulatedDayDate(baseDateUtc, 7, 17),
            OAuthResolver: oauth,
            ActivityStore: channelOnlyStore.store,
            Summarizer: summarizer,
        });
        expect(chanSync.ItemsRecorded).toBeGreaterThanOrEqual(1);
        expect(
            channelOnlyStore.recorded.some(
                (r) => (r.Item.ChannelOrFolderKey ?? '').toLowerCase() === UNFOLLOWED_CHANNELS.SLACK.toLowerCase()
            )
        ).toBe(false);
        expect(channelOnlyStore.recorded.some((r) => r.Item.ActivityKind === 'Direct Message')).toBe(false);

        // 3. Enabling IncludeDirectMessages = true captures Day 7 DM without leaking ANY raw body canary
        const dmPref = {
            ...channelPref,
            IncludeDirectMessages: true,
            Save: async () => true,
        } as MJUserWorkSurfacePreferenceEntity;
        const dmSync = await slackSurface.SyncForUserPreference(slackSurfaceType, dmPref, ceoUser, {
            Now: SimulatedDayDate(baseDateUtc, 7, 17),
            OAuthResolver: oauth,
            ActivityStore: channelOnlyStore.store,
            Summarizer: summarizer,
        });
        expect(dmSync.ItemsRecorded).toBeGreaterThanOrEqual(1);
        expect(channelOnlyStore.recorded.some((r) => r.Item.ActivityKind === 'Direct Message')).toBe(true);

        const allChatCanaries = SCENARIO_CHAT_MESSAGES.map((m) => m.rawBodyCanary);
        for (const rec of channelOnlyStore.recorded) {
            const persistedBlob = [
                rec.Item.SubjectOrTitle ?? '',
                rec.Summary ?? '',
                JSON.stringify(rec.Item.Participants ?? []),
                rec.Item.ExternalItemKey ?? '',
                rec.Item.ExternalThreadKey ?? '',
                rec.Item.ChannelOrFolderKey ?? '',
                rec.Item.DeepLinkURL ?? '',
            ].join(' ');
            for (const canary of allChatCanaries) {
                expect(persistedBlob).not.toContain(canary);
            }
        }
    });

    it('gates ScenarioMailWorkSurface, ScenarioCalendarWorkSurface, and LocalJsonExecutiveMailbox by simulated day', async () => {
        const ceoEmail = 'alex.mercer@mercer-exec.test';
        const emails = BuildScenarioInboundEmails(ceoEmail);
        const events = BuildScenarioCalendarEvents(ceoEmail);

        const oauth = new ScenarioMockOAuthResolver();
        oauth.RegisterConnectedAccount('Microsoft 365', { ID: 'acct-m365' } as MJUserConnectedAccountEntity);

        const mailSurface = new ScenarioMailWorkSurface(emails, baseDateUtc);
        const calSurface = new ScenarioCalendarWorkSurface(events, baseDateUtc);
        const mailType = {
            ID: 'st-mail',
            Code: 'MicrosoftMail',
            Name: 'Microsoft Mail',
            ConnectedAccountProvider: 'Microsoft 365',
            IsActive: true,
            IsEnabledForOrg: true,
        } as MJWorkSurfaceTypeEntity;
        const calType = {
            ID: 'st-cal',
            Code: 'MicrosoftCalendar',
            Name: 'Microsoft Calendar',
            ConnectedAccountProvider: 'Microsoft 365',
            IsActive: true,
            IsEnabledForOrg: true,
        } as MJWorkSurfaceTypeEntity;
        const pref = {
            ID: 'pref-m365',
            UserID: ceoUser.ID,
            WorkSurfaceTypeID: mailType.ID,
            IsEnabled: true,
            IncludeDirectMessages: false,
            SelectedChannelsJSON: null,
            DailyCostCapUSD: 5,
            DailySpendUSD: 0,
            DailySpendDate: null,
            SyncCursor: null,
            Save: async () => true,
        } as MJUserWorkSurfacePreferenceEntity;

        const mailStore = makeInMemoryActivityStore();
        mailSurface.SetCurrentDay(1);
        await mailSurface.SyncForUserPreference(mailType, pref, ceoUser, {
            Now: SimulatedDayDate(baseDateUtc, 1, 16),
            OAuthResolver: oauth,
            ActivityStore: mailStore.store,
            Summarizer: new DefaultWorkSurfaceSummarizer(),
        });
        const day1MailCount = mailStore.recorded.length;
        expect(day1MailCount).toBe(emails.filter((e) => e.day <= 1).length);

        mailSurface.SetCurrentDay(7);
        await mailSurface.SyncForUserPreference(mailType, pref, ceoUser, {
            Now: SimulatedDayDate(baseDateUtc, 7, 17),
            OAuthResolver: oauth,
            ActivityStore: mailStore.store,
            Summarizer: new DefaultWorkSurfaceSummarizer(),
        });
        expect(mailStore.recorded.length).toBe(emails.filter((e) => e.day <= 7).length);

        const calStore = makeInMemoryActivityStore();
        calSurface.SetCurrentDay(3);
        await calSurface.SyncForUserPreference(calType, { ...pref, WorkSurfaceTypeID: calType.ID } as MJUserWorkSurfacePreferenceEntity, ceoUser, {
            Now: SimulatedDayDate(baseDateUtc, 3, 17),
            OAuthResolver: oauth,
            ActivityStore: calStore.store,
            Summarizer: new DefaultWorkSurfaceSummarizer(),
        });
        expect(calStore.recorded.length).toBe(events.filter((ev) => ev.day <= 3).length);

        // Verify LocalJsonExecutiveMailbox round-trip in an isolated temp directory
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-cos-scenario-unit-'));
        try {
            SeedLocalJsonExecutiveMailbox({
                mockCommDir: tmpDir,
                ceoEmail,
                emails,
                events,
                baseDateUtc,
                upToDay: 7,
            });
            const mailbox = ReadLocalJsonExecutiveMailbox(tmpDir, ceoEmail);
            expect(mailbox.Messages.length).toBe(emails.filter((e) => e.day <= 7).length);
            expect(mailbox.Events.length).toBe(events.filter((ev) => ev.day <= 7).length);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('enforces CLI database confirmation guard and explicit --keep-data / --cleanup parsing', () => {
        const defaults = ParseScenarioCliArgs([], {});
        expect(defaults.ceoEmail).toBe('');
        expect(defaults.confirmDb).toBeNull();
        expect(defaults.keepData).toBe(false);

        const parsed = ParseScenarioCliArgs(
            [
                '--ceo-email',
                'ceo@example.com',
                '--confirm-db',
                'MJ_COS_CEO_SCENARIO',
                '--keep-data',
                '--max-run-cost',
                '0.75',
            ],
            {}
        );
        expect(parsed.ceoEmail).toBe('ceo@example.com');
        expect(parsed.confirmDb).toBe('MJ_COS_CEO_SCENARIO');
        expect(parsed.keepData).toBe(true);
        expect(parsed.maxResearchRunCostUSD).toBe(0.75);

        const cleaned = ParseScenarioCliArgs(['--keep-data', '--cleanup'], {});
        expect(cleaned.keepData).toBe(false);

        // Database safety guard MUST fail without matching confirmation
        expect(() => ValidateScenarioDatabaseGuard(undefined, null)).toThrow(/DB_DATABASE/);
        expect(() => ValidateScenarioDatabaseGuard('ProductionDB', null)).toThrow(/--confirm-db/);
        expect(() => ValidateScenarioDatabaseGuard('ProductionDB', 'OtherDB')).toThrow(/mismatch/);
        expect(ValidateScenarioDatabaseGuard('MJ_COS_CEO_SCENARIO', 'mj_cos_ceo_scenario')).toBe(
            'MJ_COS_CEO_SCENARIO'
        );
    });

    it('guarantees DefaultWorkSurfaceSummarizer discards 100% of raw body canary tokens across email, calendar, and chat', async () => {
        const summarizer = new DefaultWorkSurfaceSummarizer();
        const emails = BuildScenarioInboundEmails('alex.mercer@mercer-exec.test');
        const events = BuildScenarioCalendarEvents('alex.mercer@mercer-exec.test');
        const surfaceType = { Name: 'Scenario Surface' } as MJWorkSurfaceTypeEntity;

        for (const email of emails) {
            const res = await summarizer.Summarize(
                {
                    ExternalItemKey: email.id,
                    ActivityKind: 'Email',
                    SubjectOrTitle: email.subject,
                    Participants: [{ name: email.fromName, address: email.fromEmail, role: 'from' }],
                    OccurredAt: SimulatedDayDate(baseDateUtc, email.day, email.hourUtc),
                    SnippetForSummary: email.rawBody,
                },
                surfaceType
            );
            expect(res.Summary).not.toContain(email.rawBodyCanary);
            expect(res.CostUSD).toBe(0);
        }

        for (const ev of events) {
            const res = await summarizer.Summarize(
                {
                    ExternalItemKey: ev.id,
                    ActivityKind: 'Calendar Event',
                    SubjectOrTitle: ev.subject,
                    Participants: [{ address: ev.organizerEmail, role: 'organizer' }],
                    OccurredAt: SimulatedDayDate(baseDateUtc, ev.day, ev.startHourUtc),
                    SnippetForSummary: ev.rawDescription,
                },
                surfaceType
            );
            expect(res.Summary).not.toContain(ev.rawBodyCanary);
        }

        for (const msg of SCENARIO_CHAT_MESSAGES) {
            const res = await summarizer.Summarize(
                {
                    ExternalItemKey: msg.id,
                    ActivityKind: msg.isDirectMessage ? 'Direct Message' : 'Chat Message',
                    SubjectOrTitle: msg.isDirectMessage
                        ? `Direct message from ${msg.senderName}`
                        : `Message in #${msg.channelName}`,
                    Participants: [{ name: msg.senderName, address: msg.senderHandle, role: 'from' }],
                    OccurredAt: SimulatedDayDate(baseDateUtc, msg.day, msg.hourUtc),
                    IsDirectMessage: msg.isDirectMessage,
                    SnippetForSummary: msg.rawBody,
                },
                surfaceType
            );
            expect(res.Summary).not.toContain(msg.rawBodyCanary);
        }
    });

    it('defines personalized Chief of Staff instance (Morgan) with explicit communication style and all four CEO standing rules', () => {
        expect(CEO_PERSONAL_COS_INSTANCE.personaName).toBe('Morgan');
        expect(CEO_PERSONAL_COS_INSTANCE.instanceName).toContain('Morgan');
        expect(CEO_PERSONAL_COS_INSTANCE.standingRules).toHaveLength(4);

        const instructions = FormatPersonalCosAdditionalInstructions();
        expect(instructions).toContain('Morgan');
        expect(instructions).toContain(CEO_PERSONAL_COS_INSTANCE.communicationStyle.tone);
        expect(instructions).toContain('3 bullets maximum');
        expect(instructions).toContain('Draft Only');
        expect(instructions).toContain('$0.50');
        expect(instructions).toContain('>50%');
    });

    it('formats a complete Markdown verification report without losing assertion or spend details', () => {
        const sampleSummary: ScenarioRunSummary = {
            runMarker: 'unit-test-marker',
            startedAtIso: '2026-12-05T18:00:00.000Z',
            completedAtIso: '2026-12-05T18:02:00.000Z',
            ceoEmail: 'alex.mercer@mercer-exec.test',
            baseTemplateAgentId: '00000000-0000-4000-8000-000000000001',
            agentInstanceId: '00000000-0000-4000-8000-000000000002',
            agentInstanceName: CEO_PERSONAL_COS_INSTANCE.instanceName,
            homeConversationId: '11111111-1111-4111-8111-111111111111',
            bizAppsTasksInstalled: true,
            proactivePolicy: NormalizeProactiveDelegationPolicy({ mode: 'AutoWithinBounds' }),
            strategicPriorities: BuildQ2StrategicPriorities(baseDateUtc),
            strategicSignals: [],
            divergenceReport: null,
            researchBriefExcerpt: 'US associations represent over 90,000 organizations employing millions.',
            researchBriefCitations: [{ title: 'ASAE Research', url: 'https://www.asaecenter.org' }],
            researchProposalExcerpt: 'Proactive Research Proposal — Research Agent',
            strategicDivergenceAlertExcerpt: 'Strategic Plan Divergence Alert',
            rlsIsolationVerified: true,
            llmExecutions: [
                {
                    day: 1,
                    stepName: 'Day 1 Briefing',
                    agentName: 'Chief of Staff',
                    agentRunId: '22222222-2222-4222-8222-222222222222',
                    modelNames: ['Scenario Test Model'],
                    totalCostUSD: 0.0125,
                    durationMs: 3200,
                    outputExcerpt: 'Morning briefing ready.',
                },
            ],
            totalLlmCostUSD: 0.0125,
            assertions: [
                {
                    id: 'S01',
                    day: 1,
                    category: 'HomeThread',
                    description: 'Home thread resolved',
                    passed: true,
                    detail: 'OK',
                },
            ],
            passedCount: 1,
            failedCount: 0,
        };

        const md = FormatScenarioMarkdownReport(sampleSummary);
        expect(md).toContain('Chief of Staff — Multi-Week CEO Scenario Verification Report');
        expect(md).toContain(CEO_PERSONAL_COS_INSTANCE.instanceName);
        expect(md).toContain('unit-test-marker');
        expect(md).toContain('ASAE Research');
        expect(md).toContain('1 passed / 0 failed');
    });
});
