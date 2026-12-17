import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    Metadata,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS,
    MJAIAgentEntity,
    MJAIAgentNoteEntity,
    MJAIAgentPersonaEntity,
    type MJAIAgentPersonaEntity_IAIAgentPersonaStyleOverride,
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
    MJAIBridgeAgentIdentityEntity,
    MJCommunicationLogEntity,
    MJConversationDetailEntity,
    MJConversationDetailEntityExtended,
    MJConversationEntity,
    MJFieldSuggestionEntity,
    MJTaskEntity,
    MJTranscriptEntity,
    MJUserConnectedAccountEntity,
    MJUserEntity,
    MJUserRoleEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkActivityEntity,
    MJWorkSurfaceTypeEntity,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import {
    AgentUserPolicyEngine,
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    EvaluateFieldSuggestionAutoApplyPolicy,
    type MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import { ActionEngineServer } from '@memberjunction/actions';
import { type ActionParam, type RunActionParams } from '@memberjunction/actions-base';
import { AIEngine } from '@memberjunction/aiengine';
import {
    AgentRunner,
    AgentWakeTriggerService,
    AnalyzeStrategicDivergence,
    DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY,
    DefaultProactiveHomeThreadDelivery,
    DefaultProactiveSubAgentRunner,
    DefaultWorkActivityDelegationStore,
    DefaultWorkActivityStore,
    DefaultWorkSurfaceSummarizer,
    DispatchProactiveSmsEscalation,
    EvaluateCompoundUnreadSignals,
    ExecuteOrProposeDelegation,
    ExtractResearchOpportunities,
    FormatStrategicDivergenceMessage,
    NormalizeProactiveDelegationPolicy,
    PostCompoundBriefToHomeThread,
    ResolveEffectiveProactiveSmsEscalationPolicy,
    ResolveOrCreateHomeConversation,
    RunWorkActivityAttentionPass,
    type ProactiveDelegationPolicy,
    type ProactiveResearchOpportunity,
    type StrategicDivergenceReport,
} from '@memberjunction/ai-agents';
import {
    CommunicationEngine,
    LOCAL_JSON_COMMUNICATION_PROVIDER_NAME,
    LocalJsonCommunicationProvider,
    MJ_MOCK_COMM_DIR_ENV,
    ProcessedMessageServer,
} from '@memberjunction/communication-engine';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    BuildExecutivePersonas,
    BuildQ2StrategicPriorities,
    CEO_PERSONAL_COS_INSTANCE,
    COS_BRIDGE_ADDRESSES,
    FormatPersonalCosAdditionalInstructions,
    Q2_INITIAL_TASKS,
    Q2_PRIORITY_IDS,
    SCENARIO_MEETINGS,
    SimulatedDayDate,
} from '../fixtures/world-model';
import {
    BuildCompoundUnreadNorthstarEmails,
    BuildDay21StrategicSignals,
    BuildScenarioCalendarEvents,
    BuildScenarioInboundEmails,
    CEO_FOLLOWED_SLACK_CHANNELS,
    CEO_FOLLOWED_TEAMS_CHANNELS,
    SCENARIO_CHAT_MESSAGES,
    SCENARIO_SMS_MESSAGES,
    UNFOLLOWED_CHANNELS,
} from '../fixtures/mock-events';
import {
    ReadLocalJsonExecutiveMailbox,
    ScenarioCalendarWorkSurface,
    ScenarioChatWorkSurface,
    ScenarioMailWorkSurface,
    ScenarioMockOAuthResolver,
    SeedLocalJsonExecutiveMailbox,
} from './mock-bridges';
import {
    ScenarioTasksAndMeetingsAdapter,
    type SeededMeetingTranscriptHandle,
    type SeededTaskHandle,
} from './tasks-adapter';
import { LoadWebVttFixture } from './vtt-parser';
import { WriteScenarioReports } from './report-writer';
import type {
    ExecutivePersona,
    ScenarioAssertionResult,
    ScenarioLlmExecutionRecord,
    ScenarioRunConfig,
    ScenarioRunSummary,
} from './types';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(CURRENT_DIR, '..', 'fixtures');
const CHIEF_OF_STAFF_AGENT_NAME = 'Chief of Staff';
const RESEARCH_AGENT_NAME = 'Research Agent';
/** Upper bound on prompt-run rows inspected when collecting models and costs for a single agent run. */
const MAX_PROMPT_RUNS_PER_AGENT_RUN = 50;

interface RunActionOutcome {
    success: boolean;
    resultCode: string;
    message: string;
    params: ActionParam[];
}

interface ReplyDraftPayload {
    mode?: string;
    sent?: boolean;
    channel?: string;
    to?: string;
    subject?: string | null;
    body?: string;
}

interface PromptRunCostRow {
    Model: string | null;
    TotalCost: number | null;
}

/**
 * Executes the complete Days 1-21 Chief of Staff Executive Scenario Suite live against a
 * MemberJunction database and real LLM providers, returning a structured verification summary.
 */
export async function RunChiefOfStaffCeoScenario(
    provider: DatabaseProviderBase,
    adminUser: UserInfo,
    config: ScenarioRunConfig
): Promise<ScenarioRunSummary> {
    const startedAt = new Date();
    const runMarker = `cos-ceo-${startedAt.toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
    const assertions: ScenarioAssertionResult[] = [];
    const llmExecutions: ScenarioLlmExecutionRecord[] = [];
    const personas = BuildExecutivePersonas(config.ceoEmail);
    const strategicPriorities = BuildQ2StrategicPriorities(config.baseDateUtc);
    const emails = BuildScenarioInboundEmails(config.ceoEmail);
    const calendarEvents = BuildScenarioCalendarEvents(config.ceoEmail);

    const recordAssertion = (
        id: string,
        day: number,
        category: ScenarioAssertionResult['category'],
        description: string,
        passed: boolean,
        detail: string
    ): void => {
        assertions.push({ id, day, category, description, passed, detail });
        const icon = passed ? 'PASS' : 'FAIL';
        console.log(`  [${icon}] Day ${day} | ${id} (${category}): ${description} — ${detail}`);
    };

    const previousMockCommDir = process.env[MJ_MOCK_COMM_DIR_ENV];
    process.env[MJ_MOCK_COMM_DIR_ENV] = config.mockCommDir;
    const cleanupCallbacks: Array<() => Promise<void>> = [];
    const createdScenarioRecordRefs: Array<{ entityName: string; id: string }> = [];
    let tasksAdapter: ScenarioTasksAndMeetingsAdapter | null = null;
    let ceoUserForCleanup: UserInfo | null = null;
    let homeConversationIdForCleanup: string | null = null;
    let homeConversationCreatedByScenario = false;
    const scenarioStartIso = startedAt.toISOString();
    let scenarioRunError: unknown = null;

    try {
        console.log(`\n=== Chief of Staff Multi-Week CEO Scenario Suite (${runMarker}) ===`);
        console.log(`CEO: Alex Mercer <${config.ceoEmail}> | Mock Comms: ${config.mockCommDir}`);

        // 1. Configure core MJ server engines
        await AIEngine.Instance.Config(false, adminUser, provider);
        await ActionEngineServer.Instance.Config(false, adminUser, provider);
        await CommunicationEngine.Instance.Config(false, adminUser, provider);

        const cosTemplate = AIEngine.Instance.Agents.find(
            (a) => !a.BaseAgentID && (a.Name ?? '').trim().toLowerCase() === CHIEF_OF_STAFF_AGENT_NAME.toLowerCase()
        );
        if (!cosTemplate) {
            throw new Error(`Required base template agent "${CHIEF_OF_STAFF_AGENT_NAME}" was not found in MJ: AI Agents.`);
        }
        const researchAgent = AIEngine.Instance.Agents.find(
            (a) => (a.Name ?? '').trim().toLowerCase() === RESEARCH_AGENT_NAME.toLowerCase()
        );
        if (!researchAgent) {
            throw new Error(`Required sub-agent "${RESEARCH_AGENT_NAME}" was not found in MJ: AI Agents.`);
        }

        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            adminUser;

        // 2. Resolve existing authenticated CEO user (required to pre-exist so audit/action logs remain valid)
        //    and provision the five non-CEO scenario personas, registering each restore hook immediately.
        const uiRoleId = await resolveRoleId(provider, adminUser, 'UI');
        const ceoProvision = await ensureScenarioUser(provider, adminUser, uiRoleId, personas.ceo, {
            requireExisting: true,
            forceNonOwnerUiOnly: false,
        });
        cleanupCallbacks.push(ceoProvision.restore);

        const vpEngProvision = await ensureScenarioUser(provider, adminUser, uiRoleId, personas.vpEng, {
            requireExisting: false,
            forceNonOwnerUiOnly: false,
        });
        cleanupCallbacks.push(vpEngProvision.restore);

        const vpSalesProvision = await ensureScenarioUser(provider, adminUser, uiRoleId, personas.vpSales, {
            requireExisting: false,
            forceNonOwnerUiOnly: false,
        });
        cleanupCallbacks.push(vpSalesProvision.restore);

        const headProductProvision = await ensureScenarioUser(provider, adminUser, uiRoleId, personas.headProduct, {
            requireExisting: false,
            forceNonOwnerUiOnly: false,
        });
        cleanupCallbacks.push(headProductProvision.restore);

        const vpOpsProvision = await ensureScenarioUser(provider, adminUser, uiRoleId, personas.vpOps, {
            requireExisting: false,
            forceNonOwnerUiOnly: false,
        });
        cleanupCallbacks.push(vpOpsProvision.restore);

        const nonCeoProvision = await ensureScenarioUser(provider, adminUser, uiRoleId, personas.nonCeoObserver, {
            requireExisting: false,
            forceNonOwnerUiOnly: true,
        });
        cleanupCallbacks.push(nonCeoProvision.restore);

        const userByKey: Record<ExecutivePersona['key'], UserInfo> = {
            ceo: ceoProvision.user,
            vpEng: vpEngProvision.user,
            vpSales: vpSalesProvision.user,
            headProduct: headProductProvision.user,
            vpOps: vpOpsProvision.user,
            nonCeoObserver: nonCeoProvision.user,
        };
        const userIdsByKey: Record<ExecutivePersona['key'], string> = {
            ceo: userByKey.ceo.ID,
            vpEng: userByKey.vpEng.ID,
            vpSales: userByKey.vpSales.ID,
            headProduct: userByKey.headProduct.ID,
            vpOps: userByKey.vpOps.ID,
            nonCeoObserver: userByKey.nonCeoObserver.ID,
        };
        const ceoUser = userByKey.ceo;
        const nonCeoUser = userByKey.nonCeoObserver;
        ceoUserForCleanup = ceoUser;

        // 2b. Instantiate CEO Alex Mercer's dedicated personalized Chief of Staff Agent Instance ("Morgan")
        //     following MJ's InstantiationMode = 'Required' pattern so all Home Thread turns, policies,
        //     work surfaces, SMS wakes, proactive research, Field Suggestions, and divergence alerts bind to Morgan.
        const personalCos = await ensurePersonalChiefOfStaffInstance(
            provider,
            ceoUser,
            adminUser,
            cosTemplate
        );
        cleanupCallbacks.push(personalCos.restore);
        const cosAgent = personalCos.agent;

        const standingRulesPresent = CEO_PERSONAL_COS_INSTANCE.standingRules.every((rule) =>
            (cosAgent.AdditionalInstructions ?? '').includes(rule)
        );
        const personaStyleActive =
            personalCos.resolvedTone === CEO_PERSONAL_COS_INSTANCE.communicationStyle.tone &&
            personalCos.resolvedSpeakingStyle === CEO_PERSONAL_COS_INSTANCE.communicationStyle.speakingStyle;
        recordAssertion(
            'S00-AGENT-INSTANCE',
            1,
            'AgentInstance',
            'Personalized Chief of Staff Agent Instance (Morgan) created from Required template with active persona style and CEO standing rules',
            cosTemplate.InstantiationMode === 'Required' &&
                !UUIDsEqual(cosAgent.ID, cosTemplate.ID) &&
                UUIDsEqual(cosAgent.BaseAgentID, cosTemplate.ID) &&
                UUIDsEqual(cosAgent.OwnerUserID, ceoUser.ID) &&
                cosAgent.InstantiationMode === 'None' &&
                cosAgent.IsPrimaryInstance === true &&
                standingRulesPresent &&
                personaStyleActive,
            `Instance="${cosAgent.Name}" (${cosAgent.ID}), BaseTemplate="${cosTemplate.Name}" (${cosTemplate.ID}, Mode=${cosTemplate.InstantiationMode}), Primary=${cosAgent.IsPrimaryInstance}, Persona="${personalCos.boundPersonaName}", RulesActive=${standingRulesPresent}, PersonaStyleActive=${personaStyleActive}`
        );

        // 3. Configure CEO Chief of Staff policy, inbound channels, and bridge identities bound to Morgan
        const ceoPolicyResult = await ensureCeoAgentPolicy(provider, adminUser, cosAgent.ID, ceoUser.ID);
        const ceoPolicy = ceoPolicyResult.policy;
        cleanupCallbacks.push(ceoPolicyResult.restore);
        cleanupCallbacks.push(await ensureInboundChannelPolicies(provider, adminUser, ceoPolicy.ID));
        cleanupCallbacks.push(await ensureBridgeIdentities(provider, adminUser, cosAgent.ID, ceoUser.ID));
        AgentUserPolicyEngine.Instance.ClearCache(cosAgent.ID, ceoUser.ID);

        // Seed Q2 Strategic Plan into CEO's AI Agent Notes so live Morgan LLM turns have full strategic context
        const planNoteId = await seedStrategicPlanNotes(provider, adminUser, cosAgent.ID, ceoUser.ID, runMarker);
        if (planNoteId) {
            createdScenarioRecordRefs.push({ entityName: 'MJ: AI Agent Notes', id: planNoteId });
        }

        // Resolve or create CEO's single durable Home Thread bound to Morgan
        const initialHome = await ResolveOrCreateHomeConversation({
            userId: ceoUser.ID,
            agentId: cosAgent.ID,
            contextUser: ceoUser,
            provider,
            conversationName: `${CEO_PERSONAL_COS_INSTANCE.instanceName} Home Thread`,
            preferCache: false,
        });
        const homeConversationId = initialHome.conversationId;
        homeConversationIdForCleanup = homeConversationId;
        homeConversationCreatedByScenario = initialHome.created;
        recordAssertion(
            'S01',
            1,
            'HomeThread',
            'CEO durable Home Thread resolved and bound to personalized Chief of Staff instance (Morgan)',
            Boolean(homeConversationId),
            `HomeConversationID=${homeConversationId}, AgentInstanceID=${cosAgent.ID}`
        );

        // 4. Configure Work Surface Types, Connected Accounts, and CEO Work Surface Preferences
        const surfaceTypesResult = await ensureWorkSurfaceTypesEnabled(provider, adminUser);
        const surfaceTypes = surfaceTypesResult.surfaceTypes;
        cleanupCallbacks.push(surfaceTypesResult.restore);
        const { oauthResolver, connectedAccountIds, restore: restoreAccounts } = await ensureMockConnectedAccounts(
            provider,
            adminUser,
            ceoUser.ID
        );
        cleanupCallbacks.push(restoreAccounts);
        const surfacePrefsResult = await ensureCeoWorkSurfacePreferences(
            provider,
            ceoUser,
            systemUser,
            surfaceTypes,
            connectedAccountIds
        );
        const surfacePrefs = surfacePrefsResult.preferences;
        cleanupCallbacks.push(surfacePrefsResult.restore);

        // 5. Initialize Tasks & Meetings adapter (core MJ + optional BizApps Tasks) and seed initial Q2 Tasks
        tasksAdapter = new ScenarioTasksAndMeetingsAdapter(provider, adminUser);
        const bizAppsTasksInstalled = await tasksAdapter.IsBizAppsTasksInstalled();
        await tasksAdapter.EnsureExecutiveOrgChart(personas, userIdsByKey);
        const seededTasks: Record<string, SeededTaskHandle> = {};
        for (const seed of Q2_INITIAL_TASKS) {
            const handle = await tasksAdapter.SeedTask({
                seed,
                ownerPersona: personas[seed.ownerKey],
                ownerUserId: userIdsByKey[seed.ownerKey],
                baseDateUtc: config.baseDateUtc,
                runMarker,
            });
            seededTasks[seed.key] = handle;
        }
        const taskRecordIds: Record<string, string> = {};
        for (const [k, handle] of Object.entries(seededTasks)) {
            taskRecordIds[k] = handle.bizAppsTaskId ?? handle.coreTaskId;
        }

        // Instantiate mock work-surface drivers backed by BaseWorkSurfaceSource
        const mailSurface = new ScenarioMailWorkSurface(emails, config.baseDateUtc);
        const calendarSurface = new ScenarioCalendarWorkSurface(calendarEvents, config.baseDateUtc);
        const teamsSurface = new ScenarioChatWorkSurface('TeamsChat', SCENARIO_CHAT_MESSAGES, config.baseDateUtc);
        const slackSurface = new ScenarioChatWorkSurface('Slack', SCENARIO_CHAT_MESSAGES, config.baseDateUtc);
        const activityStore = new DefaultWorkActivityStore(provider);
        const summarizer = new DefaultWorkSurfaceSummarizer();

        // Seed Day 1 LocalJsonCommunicationProvider mailbox & calendar
        SeedLocalJsonExecutiveMailbox({
            mockCommDir: config.mockCommDir,
            ceoEmail: config.ceoEmail,
            emails,
            events: calendarEvents,
            baseDateUtc: config.baseDateUtc,
            upToDay: 1,
        });

        // =========================================================================
        // DAY 1: Work Surfaces Sync, SMS Morning Briefing Wake, Strategy Sync VTT,
        //        Proactive Research Delegation (AutoWithinBounds + Propose)
        // =========================================================================
        console.log('\n--- DAY 1: Morning SMS Wake, Work Surfaces & Proactive Research Delegation ---');
        const day1Now = SimulatedDayDate(config.baseDateUtc, 1, 16);
        mailSurface.SetCurrentDay(1);
        calendarSurface.SetCurrentDay(1);
        teamsSurface.SetCurrentDay(1);
        slackSurface.SetCurrentDay(1);

        const day1SyncResults = [
            await mailSurface.SyncForUserPreference(surfaceTypes.MicrosoftMail, surfacePrefs.MicrosoftMail, ceoUser, {
                Now: day1Now,
                OAuthResolver: oauthResolver,
                ActivityStore: activityStore,
                Summarizer: summarizer,
                Provider: provider,
            }),
            await calendarSurface.SyncForUserPreference(surfaceTypes.MicrosoftCalendar, surfacePrefs.MicrosoftCalendar, ceoUser, {
                Now: day1Now,
                OAuthResolver: oauthResolver,
                ActivityStore: activityStore,
                Summarizer: summarizer,
                Provider: provider,
            }),
            await teamsSurface.SyncForUserPreference(surfaceTypes.TeamsChat, surfacePrefs.TeamsChat, ceoUser, {
                Now: day1Now,
                OAuthResolver: oauthResolver,
                ActivityStore: activityStore,
                Summarizer: summarizer,
                Provider: provider,
            }),
            await slackSurface.SyncForUserPreference(surfaceTypes.Slack, surfacePrefs.Slack, ceoUser, {
                Now: day1Now,
                OAuthResolver: oauthResolver,
                ActivityStore: activityStore,
                Summarizer: summarizer,
                Provider: provider,
            }),
        ];

        const day1Activities = await loadUserWorkActivities(provider, ceoUser, scenarioStartIso);
        const unfollowedCaptured = day1Activities.some(
            (a) =>
                (a.ChannelOrFolderKey ?? '').toLowerCase() === UNFOLLOWED_CHANNELS.TEAMS.toLowerCase() ||
                (a.ChannelOrFolderKey ?? '').toLowerCase() === UNFOLLOWED_CHANNELS.SLACK.toLowerCase()
        );
        const day1DmCaptured = day1Activities.some((a) => a.ActivityKind === 'Direct Message');
        const allCanaries = [
            ...emails.map((e) => e.rawBodyCanary),
            ...calendarEvents.map((e) => e.rawBodyCanary),
            ...SCENARIO_CHAT_MESSAGES.map((m) => m.rawBodyCanary),
        ];
        const leakedCanariesDay1 = findLeakedCanaries(day1Activities, allCanaries);

        recordAssertion(
            'D01-WS-OPTIN',
            1,
            'WorkSurfaces',
            'Followed channels synced while unfollowed channels and disabled DMs are excluded fail-closed',
            day1Activities.length >= 3 && !unfollowedCaptured && !day1DmCaptured,
            `Recorded=${day1SyncResults.reduce((s, r) => s + r.ItemsRecorded, 0)}, totalActivities=${day1Activities.length}, unfollowedCaptured=${unfollowedCaptured}, dmCaptured=${day1DmCaptured}`
        );
        recordAssertion(
            'D01-WS-NOBODY',
            1,
            'WorkSurfaces',
            'MJ: Work Activities stores references & summaries only (zero raw observed bodies, IsObservedContent=1)',
            leakedCanariesDay1.length === 0 && day1Activities.every((a) => a.IsObservedContent === true),
            `ActivitiesChecked=${day1Activities.length}, leakedCanaries=${leakedCanariesDay1.length}`
        );

        // Run attention pass scoped strictly to CEO user so other users in the database are never touched
        const attentionDay1 = await RunWorkActivityAttentionPass(systemUser, {
            Now: day1Now,
            AgentID: cosAgent.ID,
            Provider: provider,
            UserIDs: [ceoUser.ID],
            MaxPendingActivitiesPerUser: 10,
        });
        recordAssertion(
            'D01-ATTN',
            1,
            'WorkSurfaces',
            'WorkActivity attention pass processes pending CEO signals strictly within UserIDs scope without errors',
            attentionDay1.Failures.length === 0 && attentionDay1.UsersProcessed === 1,
            `UsersProcessed=${attentionDay1.UsersProcessed}, Evaluated=${attentionDay1.ActivitiesEvaluated}, Surfaced=${attentionDay1.ActivitiesSurfaced}`
        );

        // Day 1 CEO SMS Wake-up -> Home Thread with explicit SMS source provenance + REAL LLM Chief of Staff briefing
        const day1Sms = SCENARIO_SMS_MESSAGES[0];
        const smsWakeDay1 = await AgentWakeTriggerService.Instance.RouteInboundCommsMessageWake({
            channel: 'SMS',
            toAddress: day1Sms.toPhone,
            fromAddress: day1Sms.fromPhone,
            bodyPreview: day1Sms.body,
            messageID: `${runMarker}:${day1Sms.id}`,
            receivedAtISO: SimulatedDayDate(config.baseDateUtc, day1Sms.day, day1Sms.hourUtc).toISOString(),
            systemContextUser: systemUser,
            metadataProvider: provider,
            now: SimulatedDayDate(config.baseDateUtc, day1Sms.day, day1Sms.hourUtc),
            senderResolver: {
                Channel: 'SMS',
                ResolveSender: async () => ({
                    Verified: true,
                    User: ceoUser,
                    Reason: 'Verified CEO SMS device number',
                }),
            },
        });
        const day1SmsDetailId = await postUserSmsTurnToHomeThread({
            provider,
            ownerUser: ceoUser,
            homeConversationId,
            message: `[SMS from Alex Mercer] ${day1Sms.body}`,
        });
        const smsDetailsAfterDay1 = await loadHomeThreadDetails(provider, ceoUser, homeConversationId);
        const day1SmsDetail = smsDetailsAfterDay1.find(
            (d) =>
                UUIDsEqual(d.ID, day1SmsDetailId) &&
                UUIDsEqual(d.SourceTypeID, BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS)
        );
        recordAssertion(
            'D01-SMS-WAKE',
            1,
            'SMSWake',
            'CEO airport SMS wakes Chief of Staff and lands in durable Home Thread with SMS source provenance',
            smsWakeDay1.triggered && Boolean(day1SmsDetail),
            `Triggered=${smsWakeDay1.triggered}, ResultCode=${smsWakeDay1.resultCode}, DetailID=${day1SmsDetail?.ID ?? 'missing'}`
        );

        // Invoke REAL LLM Chief of Staff for the Day 1 3-bullet morning briefing response
        const day1BriefingExec = await runLiveAgentTurnAndPostToHomeThread({
            provider,
            agent: cosAgent,
            ownerUser: ceoUser,
            homeConversationId,
            day: 1,
            stepName: 'Day 1 CEO Airport SMS Morning Briefing',
            prompt: [
                `CEO Alex Mercer sent an SMS while heading to the airport: "${day1Sms.body}"`,
                '',
                'Context from Q2 Strategic Plan & Day 1 Inbox/Calendar:',
                '- Priority 1: Launch Enterprise Self-Serve Onboarding (Target: Day 18, owner Sarah Chen, SSO milestone Day 12).',
                '- Priority 2: Expand into the US Association Market Vertical (Target: Day 21, owner Marcus Vance).',
                '- Priority 3: Cut Customer Onboarding Time-to-Value by 40% (owner Priya Nair / David Morales).',
                '- Inbound Email: Board Chair Catherine Sterling requested a Q2 readiness update and verified US association market sizing figures.',
                '- Upcoming Meeting: Q2 Executive Strategy Sync today at 15:00 UTC.',
                '',
                'Provide a crisp, executive 3-bullet morning briefing directly answering Alex Mercer, explicitly addressing Enterprise Self-Serve Onboarding status and Catherine Sterling’s request. Keep it concise and actionable.',
            ].join('\n'),
            sourceTypeId: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS,
        });
        llmExecutions.push(day1BriefingExec.record);
        recordAssertion(
            'D01-LLM-BRIEF',
            1,
            'HomeThread',
            'Real LLM Chief of Staff generated Day 1 3-bullet morning briefing into Home Thread',
            day1BriefingExec.success && day1BriefingExec.responseText.length >= 60,
            `Models=[${day1BriefingExec.record.modelNames.join(', ')}], Cost=$${day1BriefingExec.record.totalCostUSD.toFixed(4)}, Chars=${day1BriefingExec.responseText.length}`
        );

        // Ingest Day 1 Executive Strategy Sync VTT transcript
        const day1MeetingFixture = SCENARIO_MEETINGS[0];
        const day1ParsedVtt = LoadWebVttFixture(FIXTURES_DIR, day1MeetingFixture.fileName);
        const day1MeetingHandle = await tasksAdapter.IngestMeetingTranscript({
            meeting: day1MeetingFixture,
            parsedVtt: day1ParsedVtt,
            ceoUser,
            personas,
            userIdsByKey,
            baseDateUtc: config.baseDateUtc,
            runMarker,
        });
        recordAssertion(
            'D01-VTT-INGEST',
            1,
            'Transcripts',
            'Day 1 Strategy Sync .vtt ingested with diarized segments and decisions',
            day1ParsedVtt.segments.length >= 15 && Boolean(day1MeetingHandle.transcriptId),
            `Segments=${day1ParsedVtt.segments.length}, TranscriptID=${day1MeetingHandle.transcriptId}, BizAppsMeetingID=${day1MeetingHandle.bizAppsMeetingId ?? 'n/a'}`
        );

        // Extract BOTH proactive research opportunities from Day 1 transcript
        const extractedOpps = ExtractResearchOpportunities(
            [
                {
                    sourceKind: 'MeetingTranscript',
                    sourceRecordId: day1MeetingHandle.transcriptId,
                    sourceTitle: day1MeetingFixture.title,
                    text: day1ParsedVtt.fullText,
                    occurredAt: SimulatedDayDate(config.baseDateUtc, 1, 16),
                    askedBy: 'Marcus Vance',
                    deepLinkUrl: `https://explorer.mercer-exec.test/transcripts/${day1MeetingHandle.transcriptId}`,
                },
            ],
            { maxOpportunities: 5 }
        );

        const assocMarketOpp = extractedOpps.find((o) =>
            o.question.toLowerCase().includes('associations in the us')
        );
        const budgetProposeOpp = extractedOpps.find(
            (o) =>
                o.question.toLowerCase().includes('software budgets') ||
                o.question.toLowerCase().includes('ams replacement')
        );
        recordAssertion(
            'D01-OPP-EXTRACT',
            1,
            'ProactiveResearch',
            'Proactive opportunity extractor detects both US association market sizing and software budget questions from Day 1 transcript',
            Boolean(assocMarketOpp) && Boolean(budgetProposeOpp),
            `TotalExtracted=${extractedOpps.length}, MarketSizingFound=${Boolean(assocMarketOpp)}, BudgetProposeFound=${Boolean(budgetProposeOpp)}`
        );

        // Dispatch Question 1 via REAL Research Agent under AutoWithinBounds!
        const delegationStore = new DefaultWorkActivityDelegationStore(provider);
        const homeDelivery = new DefaultProactiveHomeThreadDelivery(provider);
        const realSubAgentRunner = new DefaultProactiveSubAgentRunner(provider);

        const autoWithinBoundsPolicy: ProactiveDelegationPolicy = NormalizeProactiveDelegationPolicy({
            mode: 'AutoWithinBounds',
            allowedReadOnlySubAgents: [RESEARCH_AGENT_NAME],
            maxCostPerRunUSD: config.maxResearchRunCostUSD,
            maxDailyCostUSD: config.maxDailyResearchCostUSD,
            maxAutoRunsPerDay: 3,
            strategicDivergenceEnabled: true,
            dedupWindowHours: 72,
        });

        let researchBriefExcerpt = '';
        let researchBriefCitations: Array<{ title: string; url: string | null }> = [];
        let researchProposalExcerpt = '';

        if (assocMarketOpp) {
            let delegationResult = null;
            let researchDurationMs = 0;
            let runModels: { models: string[]; costUSD: number } = { models: [], costUSD: 0 };
            let effectiveResearchCost = 0;

            for (let attempt = 1; attempt <= 2; attempt++) {
                const attemptOpp =
                    attempt === 1
                        ? assocMarketOpp
                        : {
                              ...assocMarketOpp,
                              fingerprint: `${assocMarketOpp.fingerprint}-retry-${attempt}`,
                          };
                const researchStartMs = Date.now();
                delegationResult = await ExecuteOrProposeDelegation({
                    ownerUser: ceoUser,
                    agentId: cosAgent.ID,
                    opportunity: attemptOpp,
                    policy: autoWithinBoundsPolicy,
                    stateStore: delegationStore,
                    subAgentRunner: realSubAgentRunner,
                    homeThreadDelivery: homeDelivery,
                    provider,
                    now: SimulatedDayDate(config.baseDateUtc, 1, 16, 30),
                    workSurfaceTypeId: surfaceTypes.MicrosoftMail.ID,
                    activityKind: 'Space Update',
                });
                researchDurationMs = Date.now() - researchStartMs;

                runModels = delegationResult.runResult?.agentRunId
                    ? await collectModelsAndCostForAgentRun(
                          provider,
                          adminUser,
                          delegationResult.runResult.agentRunId
                      )
                    : { models: [], costUSD: delegationResult.runResult?.actualCostUSD ?? 0 };
                effectiveResearchCost = Math.max(
                    runModels.costUSD,
                    delegationResult.runResult?.actualCostUSD ?? 0
                );
                researchBriefExcerpt = (delegationResult.runResult?.summary ?? '').trim();
                researchBriefCitations = (delegationResult.runResult?.citations ?? []).map((c) => ({
                    title: c.title,
                    url: c.url ?? null,
                }));

                const stalled = researchBriefExcerpt.toLowerCase().includes('progress stalled');
                if (!stalled && researchBriefExcerpt.length >= 120) {
                    break;
                }
                console.warn(
                    `  [WARN] Day 1 Research Agent attempt ${attempt}/2 returned short/stalled summary; retrying...`
                );
            }

            llmExecutions.push({
                day: 1,
                stepName: 'Day 1 Proactive Research Agent (US Association Market Size & Headcount)',
                agentName: RESEARCH_AGENT_NAME,
                agentRunId: delegationResult?.runResult?.agentRunId ?? null,
                modelNames: runModels.models,
                totalCostUSD: effectiveResearchCost,
                durationMs: researchDurationMs,
                outputExcerpt: researchBriefExcerpt.slice(0, 600),
            });

            const hasSubstantiveBrief =
                researchBriefExcerpt.length >= 120 &&
                !researchBriefExcerpt.toLowerCase().includes('progress stalled');
            recordAssertion(
                'D01-PROACTIVE-AUTO',
                1,
                'ProactiveResearch',
                'AutoWithinBounds dispatches real Research Agent on US association market size & headcount and posts cited brief to Home Thread',
                Boolean(delegationResult?.dispatched) &&
                    Boolean(delegationResult?.homeThreadDetailId) &&
                    Boolean(delegationResult?.runResult?.success) &&
                    hasSubstantiveBrief,
                `Dispatched=${Boolean(delegationResult?.dispatched)}, RunID=${delegationResult?.runResult?.agentRunId ?? 'none'}, Citations=${researchBriefCitations.length}, Cost=$${effectiveResearchCost.toFixed(4)}, DetailID=${delegationResult?.homeThreadDetailId ?? 'none'}`
            );
        }

        // Handle Question 2 under Propose mode ($0 sub-agent spend, crisp 1-click proposal card in Home Thread)
        if (budgetProposeOpp) {
            const proposePolicy: ProactiveDelegationPolicy = NormalizeProactiveDelegationPolicy({
                mode: 'Propose',
                allowedReadOnlySubAgents: [RESEARCH_AGENT_NAME],
                maxCostPerRunUSD: config.maxResearchRunCostUSD,
                maxDailyCostUSD: config.maxDailyResearchCostUSD,
                maxAutoRunsPerDay: 3,
                strategicDivergenceEnabled: true,
            });
            const proposeResult = await ExecuteOrProposeDelegation({
                ownerUser: ceoUser,
                agentId: cosAgent.ID,
                opportunity: budgetProposeOpp,
                policy: proposePolicy,
                stateStore: delegationStore,
                subAgentRunner: realSubAgentRunner,
                homeThreadDelivery: homeDelivery,
                provider,
                now: SimulatedDayDate(config.baseDateUtc, 1, 16, 35),
                workSurfaceTypeId: surfaceTypes.MicrosoftMail.ID,
                activityKind: 'Space Update',
            });

            if (proposeResult.homeThreadDetailId) {
                const details = await loadHomeThreadDetails(provider, ceoUser, homeConversationId);
                const proposalDetail = details.find((d) => UUIDsEqual(d.ID, proposeResult.homeThreadDetailId));
                researchProposalExcerpt = proposalDetail?.Message ?? '';
            }

            recordAssertion(
                'D01-PROACTIVE-PROPOSE',
                1,
                'ProactiveResearch',
                'Propose mode posts crisp 1-click research proposal card to Home Thread with zero auto-run spend',
                proposeResult.proposed &&
                    !proposeResult.dispatched &&
                    Boolean(proposeResult.homeThreadDetailId) &&
                    proposeResult.runResult === null,
                `Proposed=${proposeResult.proposed}, Dispatched=${proposeResult.dispatched}, DetailID=${proposeResult.homeThreadDetailId ?? 'none'}`
            );
        }

        // =========================================================================
        // DAY 3: Engineering 1:1 Transcript, Private vs Shared Notes,
        //        Non-CEO RLS Isolation (Taylor Brooks), Field Suggestions + Undo
        // =========================================================================
        console.log('\n--- DAY 3: Engineering 1:1, Private vs Shared Notes, RLS Isolation & Field Suggestions ---');
        const day3MeetingFixture = SCENARIO_MEETINGS[1];
        const day3ParsedVtt = LoadWebVttFixture(FIXTURES_DIR, day3MeetingFixture.fileName);
        const day3MeetingHandle = await tasksAdapter.IngestMeetingTranscript({
            meeting: day3MeetingFixture,
            parsedVtt: day3ParsedVtt,
            ceoUser,
            personas,
            userIdsByKey,
            baseDateUtc: config.baseDateUtc,
            runMarker,
        });
        recordAssertion(
            'D03-VTT-PRIVATE',
            3,
            'Transcripts',
            'Day 3 Engineering 1:1 private transcript ingested with private & shared notes',
            day3ParsedVtt.segments.length >= 14 && Boolean(day3MeetingHandle.transcriptId),
            `Segments=${day3ParsedVtt.segments.length}, TranscriptID=${day3MeetingHandle.transcriptId}, PrivateNoteID=${day3MeetingHandle.bizAppsPrivateNoteId ?? 'core-only'}`
        );

        // Strict RLS isolation verification: positive control as CEO + isolation check as non-CEO Taylor Brooks (UI role)
        const rlsResult = await verifyNonCeoRlsIsolation({
            provider,
            ceoUser,
            nonCeoUser,
            homeConversationId,
            privateTranscriptId: day3MeetingHandle.transcriptId,
            sharedDay1BizAppsMeetingId: day1MeetingHandle.bizAppsMeetingId,
            bizAppsMeetingId: day3MeetingHandle.bizAppsMeetingId,
            bizAppsPrivateNoteId: day3MeetingHandle.bizAppsPrivateNoteId,
            tasksAdapter,
        });
        recordAssertion(
            'D03-RLS-ISOLATION',
            3,
            'RLSIsolation',
            'Positive control confirms CEO reads private rows while non-CEO user (Taylor Brooks) gets Success=true with 0 private rows',
            rlsResult.allIsolated,
            rlsResult.summary
        );

        // Field Suggestions on Enterprise Self-Serve Onboarding Task (Evidence-bound + Auto-Apply Policy + Undo!)
        const ssoTaskHandle = seededTasks['sso-provisioning'];
        const fsTargetEntityName =
            bizAppsTasksInstalled && ssoTaskHandle.bizAppsTaskId ? 'MJ_BizApps_Tasks: Tasks' : 'MJ: Tasks';
        const fsTargetRecordId =
            bizAppsTasksInstalled && ssoTaskHandle.bizAppsTaskId
                ? ssoTaskHandle.bizAppsTaskId
                : ssoTaskHandle.coreTaskId;
        const day3SlipSegmentId = day3MeetingHandle.segmentIdsBySequence[4] ?? day3MeetingHandle.transcriptId;
        const day16DueDateIso = SimulatedDayDate(config.baseDateUtc, 16, 17).toISOString();

        // Evaluate auto-apply policy deterministically
        const autoApplyEval = EvaluateFieldSuggestionAutoApplyPolicy({
            policy: ceoPolicy,
            confidence: 0.94,
            changeType: 'DueAt',
            isOwnTask: true,
            entityName: fsTargetEntityName,
        });
        recordAssertion(
            'D03-FS-POLICY',
            3,
            'FieldSuggestions',
            'Auto-apply policy evaluator permits high-confidence own-task DueAt suggestion within CEO guardrails',
            autoApplyEval.allowed,
            `Allowed=${autoApplyEval.allowed}, Reason=${autoApplyEval.reason}`
        );

        // Create evidence-bound Field Suggestion updating DueAt from Day 12 -> Day 16
        const suggestSlip = await runCoreAction(
            'Suggest Field Change',
            [
                { Name: 'EntityName', Type: 'Input', Value: fsTargetEntityName },
                { Name: 'RecordID', Type: 'Input', Value: fsTargetRecordId },
                { Name: 'FieldName', Type: 'Input', Value: 'DueAt' },
                { Name: 'SuggestedValue', Type: 'Input', Value: day16DueDateIso },
                { Name: 'Confidence', Type: 'Input', Value: 0.94 },
                { Name: 'ChangeType', Type: 'Input', Value: 'DueAt' },
                { Name: 'IsOwnTask', Type: 'Input', Value: false },
                { Name: 'EvidenceEntityName', Type: 'Input', Value: 'MJ: Transcript Segments' },
                { Name: 'EvidenceRecordID', Type: 'Input', Value: day3SlipSegmentId },
                { Name: 'EvidencePassageRef', Type: 'Input', Value: '00:00:57-00:01:15' },
                {
                    Name: 'Rationale',
                    Type: 'Input',
                    Value: 'Day 3 Engineering 1:1 confirmed SSO provisioning slipped from Day 12 to Day 16 due to urgent legacy renewal export patches.',
                },
                { Name: 'AgentID', Type: 'Input', Value: cosAgent.ID },
            ],
            ceoUser
        );
        const slipSuggestionId = getParamString(suggestSlip.params, 'SuggestionID');

        // Accept the suggestion -> verifies target record updated + PreviousValue captured
        const acceptSlip = slipSuggestionId
            ? await runCoreAction(
                  'Accept Field Suggestion',
                  [{ Name: 'SuggestionID', Type: 'Input', Value: slipSuggestionId }],
                  ceoUser
              )
            : { success: false, resultCode: 'MISSING_ID', message: 'No SuggestionID returned', params: [] };

        // Create a second Field Suggestion (PercentComplete -> 55), accept it, then UNDO it to prove reversible undo!
        const suggestPctUndo = await runCoreAction(
            'Suggest Field Change',
            [
                { Name: 'EntityName', Type: 'Input', Value: fsTargetEntityName },
                { Name: 'RecordID', Type: 'Input', Value: fsTargetRecordId },
                { Name: 'FieldName', Type: 'Input', Value: 'PercentComplete' },
                { Name: 'SuggestedValue', Type: 'Input', Value: '55' },
                { Name: 'Confidence', Type: 'Input', Value: 0.91 },
                { Name: 'ChangeType', Type: 'Input', Value: 'PercentComplete' },
                { Name: 'IsOwnTask', Type: 'Input', Value: false },
                { Name: 'EvidenceEntityName', Type: 'Input', Value: 'MJ: Transcript Segments' },
                { Name: 'EvidenceRecordID', Type: 'Input', Value: day3SlipSegmentId },
                { Name: 'EvidencePassageRef', Type: 'Input', Value: '00:00:57-00:01:15' },
                {
                    Name: 'Rationale',
                    Type: 'Input',
                    Value: 'Provisional percent-complete estimate for undo verification.',
                },
                { Name: 'AgentID', Type: 'Input', Value: cosAgent.ID },
            ],
            ceoUser
        );
        const undoSuggestionId = getParamString(suggestPctUndo.params, 'SuggestionID');
        const acceptUndoTarget = undoSuggestionId
            ? await runCoreAction(
                  'Accept Field Suggestion',
                  [{ Name: 'SuggestionID', Type: 'Input', Value: undoSuggestionId }],
                  ceoUser
              )
            : { success: false, resultCode: 'MISSING_ID', message: 'Missing undo suggestion ID', params: [] };
        const undoOutcome = undoSuggestionId
            ? await runCoreAction(
                  'Undo Field Suggestion',
                  [{ Name: 'SuggestionID', Type: 'Input', Value: undoSuggestionId }],
                  ceoUser
              )
            : { success: false, resultCode: 'MISSING_ID', message: 'Missing undo suggestion ID', params: [] };

        // Verify restored PercentComplete is back to 25 (initial), then apply verified 30% update via Field Suggestion!
        const restoredPct = await loadTaskPercentComplete(
            provider,
            ceoUser,
            fsTargetEntityName,
            fsTargetRecordId
        );
        const undoRestoredCorrectly = restoredPct === 25;

        const suggestVerified30 = await runCoreAction(
            'Suggest Field Change',
            [
                { Name: 'EntityName', Type: 'Input', Value: fsTargetEntityName },
                { Name: 'RecordID', Type: 'Input', Value: fsTargetRecordId },
                { Name: 'FieldName', Type: 'Input', Value: 'PercentComplete' },
                { Name: 'SuggestedValue', Type: 'Input', Value: '30' },
                { Name: 'Confidence', Type: 'Input', Value: 0.94 },
                { Name: 'ChangeType', Type: 'Input', Value: 'PercentComplete' },
                { Name: 'IsOwnTask', Type: 'Input', Value: false },
                { Name: 'EvidenceEntityName', Type: 'Input', Value: 'MJ: Transcript Segments' },
                { Name: 'EvidenceRecordID', Type: 'Input', Value: day3SlipSegmentId },
                { Name: 'EvidencePassageRef', Type: 'Input', Value: '00:00:57-00:01:15' },
                {
                    Name: 'Rationale',
                    Type: 'Input',
                    Value: 'Day 3 Engineering 1:1 verified SSO provisioning progress at 30%.',
                },
                { Name: 'AgentID', Type: 'Input', Value: cosAgent.ID },
            ],
            ceoUser
        );
        const verified30Id = getParamString(suggestVerified30.params, 'SuggestionID');
        const acceptVerified30 = verified30Id
            ? await runCoreAction(
                  'Accept Field Suggestion',
                  [{ Name: 'SuggestionID', Type: 'Input', Value: verified30Id }],
                  ceoUser
              )
            : { success: false, resultCode: 'MISSING_ID', message: 'Missing verified30 suggestion ID', params: [] };
        for (const sid of [slipSuggestionId, undoSuggestionId, verified30Id]) {
            if (sid) {
                createdScenarioRecordRefs.push({ entityName: 'MJ: Field Suggestions', id: sid });
            }
        }

        recordAssertion(
            'D03-FS-LIFECYCLE',
            3,
            'FieldSuggestions',
            'Evidence-bound Field Suggestions support Suggest -> Accept -> Undo with exact prior value restoration',
            suggestSlip.success &&
                acceptSlip.success &&
                suggestPctUndo.success &&
                acceptUndoTarget.success &&
                undoOutcome.success &&
                undoRestoredCorrectly &&
                suggestVerified30.success &&
                acceptVerified30.success,
            `Entity=${fsTargetEntityName}, SlipID=${slipSuggestionId ?? 'none'}, Accept=${acceptSlip.resultCode}, Undo=${undoOutcome.resultCode}, RestoredPct=${restoredPct ?? 'null'}`
        );

        // =========================================================================
        // DAY 7: Inbound Email Policy-Gated Reply/Draft, DM Opt-In Toggle,
        //        Second CEO SMS Wake (Same Home Thread!), Sales Pipeline VTT
        // =========================================================================
        console.log('\n--- DAY 7: Inbound Email Policy, DM Opt-In Toggle, Second CEO SMS & Sales Sync ---');
        const day7Now = SimulatedDayDate(config.baseDateUtc, 7, 17);

        // Update mock mailbox through Day 7 (includes Marcus Vance's pricing deck email to CoS)
        SeedLocalJsonExecutiveMailbox({
            mockCommDir: config.mockCommDir,
            ceoEmail: config.ceoEmail,
            emails,
            events: calendarEvents,
            baseDateUtc: config.baseDateUtc,
            upToDay: 7,
        });

        // Create inbound MJ: Communication Logs row for Marcus's Day 7 email & test Reply To Inbound Message under DraftOnly policy!
        const marcusEmail = emails.find((e) => e.id === 'email-day07-marcus-pricing');
        if (!marcusEmail) {
            throw new Error('Required Day 7 fixture email "email-day07-marcus-pricing" was not found.');
        }
        const inboundCommLogId = await seedInboundEmailCommunicationLog(provider, adminUser, marcusEmail);
        createdScenarioRecordRefs.push({ entityName: 'MJ: Communication Logs', id: inboundCommLogId });

        // Capture before-count of outbound Sending logs to avoid Node-vs-DB clock skew
        const sendingCountBefore = await countOutboundSendingLogs(provider, adminUser);

        // Attempt Reply To Inbound Message under Draft Only policy -> MUST return exact DRAFT_ONLY with sent=false!
        const replyDraftBody =
            'Hi Marcus, thanks for pulling the US association market sizing citations into v2 of the pricing deck. Holding the Association Starter tier at $18k/year pending Alex’s final sign-off before sending to Catherine Sterling.';
        const replyActionResult = await runCoreAction(
            'Reply To Inbound Message',
            [
                { Name: 'CommunicationLogID', Type: 'Input', Value: inboundCommLogId },
                { Name: 'Body', Type: 'Input', Value: replyDraftBody },
                { Name: 'Subject', Type: 'Input', Value: `Re: ${marcusEmail.subject}` },
            ],
            ceoUser
        );

        const rawReplyResultJson = getParamString(replyActionResult.params, 'ResultJSON');
        let parsedReplyDraft: ReplyDraftPayload | null = null;
        if (rawReplyResultJson) {
            try {
                parsedReplyDraft = JSON.parse(rawReplyResultJson) as ReplyDraftPayload;
            } catch {
                parsedReplyDraft = null;
            }
        }
        const productReturnedValidDraftOnly =
            replyActionResult.success &&
            replyActionResult.resultCode === 'DRAFT_ONLY' &&
            parsedReplyDraft !== null &&
            parsedReplyDraft.mode === 'Draft Only' &&
            parsedReplyDraft.sent === false &&
            parsedReplyDraft.channel === 'Email' &&
            (parsedReplyDraft.to ?? '').toLowerCase() === marcusEmail.fromEmail.toLowerCase() &&
            parsedReplyDraft.body === replyDraftBody;

        // Verify zero new outbound 'Sending' Communication Logs were created by the product action (clock-skew free)
        const sendingCountAfter = await countOutboundSendingLogs(provider, adminUser);
        const newOutboundDbLogs = sendingCountAfter - sendingCountBefore;
        const zeroOutboundDbLogs = newOutboundDbLogs === 0;

        // Mirror the product-returned draft payload into LocalJsonCommunicationProvider Drafts folder
        let draftMirroredCleanly = false;
        if (productReturnedValidDraftOnly && parsedReplyDraft) {
            const localJsonProvider = new LocalJsonCommunicationProvider(config.mockCommDir);
            const resolvedSubject = parsedReplyDraft.subject ?? `Re: ${marcusEmail.subject}`;
            const resolvedBody = parsedReplyDraft.body ?? replyDraftBody;
            const draftMsg = new ProcessedMessageServer();
            draftMsg.From = config.ceoEmail;
            draftMsg.To = parsedReplyDraft.to ?? marcusEmail.fromEmail;
            draftMsg.Subject = resolvedSubject;
            draftMsg.Body = resolvedBody;
            draftMsg.ProcessedSubject = resolvedSubject;
            draftMsg.ProcessedBody = resolvedBody;
            draftMsg.ContextData = { Email: config.ceoEmail };
            const draftSaveRes = await localJsonProvider.CreateDraft({
                Message: draftMsg,
            });
            draftMirroredCleanly = draftSaveRes.Success;
        }
        const mailboxAfterDraft = ReadLocalJsonExecutiveMailbox(config.mockCommDir, config.ceoEmail);
        const sentWithoutApproval = mailboxAfterDraft.Messages.some(
            (m) => m.Folder === 'Sent' && m.To.toLowerCase() === marcusEmail.fromEmail.toLowerCase()
        );

        recordAssertion(
            'D07-EMAIL-POLICY',
            7,
            'EmailPolicy',
            'Reply To Inbound Message enforces Draft Only policy (exact DRAFT_ONLY result, sent=false, zero outbound logs)',
            productReturnedValidDraftOnly && zeroOutboundDbLogs && draftMirroredCleanly && !sentWithoutApproval,
            `Success=${replyActionResult.success}, Code=${replyActionResult.resultCode}, SentFlag=${String(parsedReplyDraft?.sent ?? 'missing')}, NewOutboundDbLogs=${newOutboundDbLogs}, MailboxSent=${sentWithoutApproval}`
        );

        // Enable IncludeDirectMessages = true on CEO's Slack Work Surface preference -> verify Day 7 DM is now captured (summary-only!)
        surfacePrefs.Slack.IncludeDirectMessages = true;
        if (!(await surfacePrefs.Slack.Save())) {
            throw new Error(
                `Failed saving Slack IncludeDirectMessages toggle: ${surfacePrefs.Slack.LatestResult?.CompleteMessage ?? 'unknown'}`
            );
        }
        mailSurface.SetCurrentDay(7);
        calendarSurface.SetCurrentDay(7);
        teamsSurface.SetCurrentDay(7);
        slackSurface.SetCurrentDay(7);
        await slackSurface.SyncForUserPreference(surfaceTypes.Slack, surfacePrefs.Slack, ceoUser, {
            Now: day7Now,
            OAuthResolver: oauthResolver,
            ActivityStore: activityStore,
            Summarizer: summarizer,
            Provider: provider,
        });
        await mailSurface.SyncForUserPreference(surfaceTypes.MicrosoftMail, surfacePrefs.MicrosoftMail, ceoUser, {
            Now: day7Now,
            OAuthResolver: oauthResolver,
            ActivityStore: activityStore,
            Summarizer: summarizer,
            Provider: provider,
        });

        const day7Activities = await loadUserWorkActivities(provider, ceoUser, scenarioStartIso);
        const day7DmObserved = day7Activities.some(
            (a) =>
                a.ActivityKind === 'Direct Message' &&
                (a.ExternalItemKey ?? '').includes('slack-day07-dm-after-optin')
        );
        const leakedCanariesDay7 = findLeakedCanaries(day7Activities, allCanaries);
        recordAssertion(
            'D07-DM-OPTIN',
            7,
            'WorkSurfaces',
            'Enabling IncludeDirectMessages observes Day 7 Slack DM while preserving zero raw body persistence',
            day7DmObserved && leakedCanariesDay7.length === 0,
            `Day7DmObserved=${day7DmObserved}, TotalActivities=${day7Activities.length}, LeakedCanaries=${leakedCanariesDay7.length}`
        );

        // Ingest Day 7 Sales Pipeline VTT transcript & update Association Pricing Deck task via Field Suggestion
        const day7MeetingFixture = SCENARIO_MEETINGS[2];
        const day7ParsedVtt = LoadWebVttFixture(FIXTURES_DIR, day7MeetingFixture.fileName);
        const day7MeetingHandle = await tasksAdapter.IngestMeetingTranscript({
            meeting: day7MeetingFixture,
            parsedVtt: day7ParsedVtt,
            ceoUser,
            personas,
            userIdsByKey,
            baseDateUtc: config.baseDateUtc,
            runMarker,
        });
        const pricingTaskHandle = seededTasks['association-pricing-deck'];
        const pricingFsEntity =
            bizAppsTasksInstalled && pricingTaskHandle.bizAppsTaskId ? 'MJ_BizApps_Tasks: Tasks' : 'MJ: Tasks';
        const pricingFsRecordId =
            bizAppsTasksInstalled && pricingTaskHandle.bizAppsTaskId
                ? pricingTaskHandle.bizAppsTaskId
                : pricingTaskHandle.coreTaskId;
        const suggestPricingPct = await runCoreAction(
            'Suggest Field Change',
            [
                { Name: 'EntityName', Type: 'Input', Value: pricingFsEntity },
                { Name: 'RecordID', Type: 'Input', Value: pricingFsRecordId },
                { Name: 'FieldName', Type: 'Input', Value: 'PercentComplete' },
                { Name: 'SuggestedValue', Type: 'Input', Value: '65' },
                { Name: 'Confidence', Type: 'Input', Value: 0.95 },
                { Name: 'EvidenceEntityName', Type: 'Input', Value: 'MJ: Transcript Segments' },
                {
                    Name: 'EvidenceRecordID',
                    Type: 'Input',
                    Value: day7MeetingHandle.segmentIdsBySequence[6] ?? day7MeetingHandle.transcriptId,
                },
                { Name: 'EvidencePassageRef', Type: 'Input', Value: '00:01:31-00:01:46' },
                {
                    Name: 'Rationale',
                    Type: 'Input',
                    Value: 'Marcus Vance confirmed Association Vertical Pricing Deck is 65% complete and on track for Day 10.',
                },
                { Name: 'AgentID', Type: 'Input', Value: cosAgent.ID },
            ],
            ceoUser
        );
        const pricingSuggId = getParamString(suggestPricingPct.params, 'SuggestionID');
        const acceptPricingPct = pricingSuggId
            ? await runCoreAction(
                  'Accept Field Suggestion',
                  [{ Name: 'SuggestionID', Type: 'Input', Value: pricingSuggId }],
                  ceoUser
              )
            : { success: false, resultCode: 'MISSING_ID', message: 'No SuggestionID returned', params: [] };
        if (pricingSuggId) {
            createdScenarioRecordRefs.push({ entityName: 'MJ: Field Suggestions', id: pricingSuggId });
        }
        recordAssertion(
            'D07-FS-PRICING',
            7,
            'FieldSuggestions',
            'Day 7 Sales Pipeline transcript updates Association Pricing Deck PercentComplete to 65% via accepted Field Suggestion',
            suggestPricingPct.success && Boolean(pricingSuggId) && acceptPricingPct.success,
            `SuggestionID=${pricingSuggId ?? 'none'}, AcceptSuccess=${acceptPricingPct.success}, Code=${acceptPricingPct.resultCode}`
        );

        // Day 7 Second CEO SMS Wake -> MUST route into the EXACT SAME durable Home Thread!
        const day7Sms = SCENARIO_SMS_MESSAGES[1];
        const smsWakeDay7 = await AgentWakeTriggerService.Instance.RouteInboundCommsMessageWake({
            channel: 'SMS',
            toAddress: day7Sms.toPhone,
            fromAddress: day7Sms.fromPhone,
            bodyPreview: day7Sms.body,
            messageID: `${runMarker}:${day7Sms.id}`,
            receivedAtISO: SimulatedDayDate(config.baseDateUtc, day7Sms.day, day7Sms.hourUtc).toISOString(),
            systemContextUser: systemUser,
            metadataProvider: provider,
            now: SimulatedDayDate(config.baseDateUtc, day7Sms.day, day7Sms.hourUtc),
            senderResolver: {
                Channel: 'SMS',
                ResolveSender: async () => ({
                    Verified: true,
                    User: ceoUser,
                    Reason: 'Verified CEO SMS device number',
                }),
            },
        });
        await postUserSmsTurnToHomeThread({
            provider,
            ownerUser: ceoUser,
            homeConversationId,
            message: `[SMS from Alex Mercer] ${day7Sms.body}`,
        });
        const homeCheckDay7 = await ResolveOrCreateHomeConversation({
            userId: ceoUser.ID,
            agentId: cosAgent.ID,
            contextUser: ceoUser,
            provider,
            preferCache: false,
        });
        const day7FollowupExec = await runLiveAgentTurnAndPostToHomeThread({
            provider,
            agent: cosAgent,
            ownerUser: ceoUser,
            homeConversationId,
            day: 7,
            stepName: 'Day 7 CEO SMS Check on Association Pricing Deck',
            prompt: [
                `CEO Alex Mercer sent a follow-up SMS: "${day7Sms.body}"`,
                '',
                'Observed facts from Day 7 Sales Pipeline Sync and Inbox:',
                '- Marcus Vance reported the Association Vertical Pricing Deck is 65% complete and on track for Day 10 delivery.',
                '- Marcus incorporated the Day 1 US association market sizing research figures and drafted an email asking whether to lock Association Starter tier at $18k/year before sending to Board Chair Catherine Sterling.',
                '- A draft reply is queued in your Drafts folder (policy is DraftOnly — nothing was sent externally).',
                '- Key dependency: Midwest Builders Association and National Allied Health Guild want self-serve pilots tied to Priority 1 (Enterprise Self-Serve Onboarding).',
                '',
                'Give Alex a concise, direct SMS-friendly status update.',
            ].join('\n'),
            sourceTypeId: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS,
        });
        llmExecutions.push(day7FollowupExec.record);
        recordAssertion(
            'D07-SMS-CONTINUITY',
            7,
            'HomeThread',
            'Day 7 CEO SMS routes into identical durable Home Thread with real LLM follow-up',
            smsWakeDay7.triggered &&
                UUIDsEqual(homeCheckDay7.conversationId, homeConversationId) &&
                day7FollowupExec.success,
            `SameHomeThread=${UUIDsEqual(homeCheckDay7.conversationId, homeConversationId)}, Cost=$${day7FollowupExec.record.totalCostUSD.toFixed(4)}`
        );

        // =========================================================================
        // DAY 14: Ops Review Transcript, Unplanned Legacy Effort Signals,
        //         Second Priority 1 Slip & Active Blocker
        // =========================================================================
        console.log('\n--- DAY 14: Ops Review, Second Slip & Unplanned Legacy Work Drift ---');
        const day14Now = SimulatedDayDate(config.baseDateUtc, 14, 18);
        mailSurface.SetCurrentDay(14);
        calendarSurface.SetCurrentDay(14);
        teamsSurface.SetCurrentDay(14);
        slackSurface.SetCurrentDay(14);

        await mailSurface.SyncForUserPreference(surfaceTypes.MicrosoftMail, surfacePrefs.MicrosoftMail, ceoUser, {
            Now: day14Now,
            OAuthResolver: oauthResolver,
            ActivityStore: activityStore,
            Summarizer: summarizer,
            Provider: provider,
        });
        await teamsSurface.SyncForUserPreference(surfaceTypes.TeamsChat, surfacePrefs.TeamsChat, ceoUser, {
            Now: day14Now,
            OAuthResolver: oauthResolver,
            ActivityStore: activityStore,
            Summarizer: summarizer,
            Provider: provider,
        });

        const day14MeetingFixture = SCENARIO_MEETINGS[3];
        const day14ParsedVtt = LoadWebVttFixture(FIXTURES_DIR, day14MeetingFixture.fileName);
        const day14MeetingHandle = await tasksAdapter.IngestMeetingTranscript({
            meeting: day14MeetingFixture,
            parsedVtt: day14ParsedVtt,
            ceoUser,
            personas,
            userIdsByKey,
            baseDateUtc: config.baseDateUtc,
            runMarker,
        });

        // Suggest & accept second slip on Enterprise Self-Serve Onboarding (Day 16 -> Day 22)
        const day22DueDateIso = SimulatedDayDate(config.baseDateUtc, 22, 17).toISOString();
        const suggestSlip2 = await runCoreAction(
            'Suggest Field Change',
            [
                { Name: 'EntityName', Type: 'Input', Value: fsTargetEntityName },
                { Name: 'RecordID', Type: 'Input', Value: fsTargetRecordId },
                { Name: 'FieldName', Type: 'Input', Value: 'DueAt' },
                { Name: 'SuggestedValue', Type: 'Input', Value: day22DueDateIso },
                { Name: 'Confidence', Type: 'Input', Value: 0.96 },
                { Name: 'EvidenceEntityName', Type: 'Input', Value: 'MJ: Transcript Segments' },
                {
                    Name: 'EvidenceRecordID',
                    Type: 'Input',
                    Value: day14MeetingHandle.segmentIdsBySequence[3] ?? day14MeetingHandle.transcriptId,
                },
                { Name: 'EvidencePassageRef', Type: 'Input', Value: '00:00:39-00:00:57' },
                {
                    Name: 'Rationale',
                    Type: 'Input',
                    Value: 'Day 14 Ops Review: SSO provisioning slipped a second time to Day 22 due to 70%+ unplanned legacy work and billing webhook signing key blocker.',
                },
                { Name: 'AgentID', Type: 'Input', Value: cosAgent.ID },
            ],
            ceoUser
        );
        const slip2Id = getParamString(suggestSlip2.params, 'SuggestionID');
        const acceptSlip2 = slip2Id
            ? await runCoreAction(
                  'Accept Field Suggestion',
                  [{ Name: 'SuggestionID', Type: 'Input', Value: slip2Id }],
                  ceoUser
              )
            : { success: false, resultCode: 'MISSING_ID', message: 'No SuggestionID returned', params: [] };
        if (slip2Id) {
            createdScenarioRecordRefs.push({ entityName: 'MJ: Field Suggestions', id: slip2Id });
        }
        // Advance Association Pricing Deck PercentComplete to 100% through Field Suggestion (never direct overwrite!)
        const suggestPricingComplete = await runCoreAction(
            'Suggest Field Change',
            [
                { Name: 'EntityName', Type: 'Input', Value: pricingFsEntity },
                { Name: 'RecordID', Type: 'Input', Value: pricingFsRecordId },
                { Name: 'FieldName', Type: 'Input', Value: 'PercentComplete' },
                { Name: 'SuggestedValue', Type: 'Input', Value: '100' },
                { Name: 'Confidence', Type: 'Input', Value: 0.96 },
                { Name: 'EvidenceEntityName', Type: 'Input', Value: 'MJ: Transcript Segments' },
                {
                    Name: 'EvidenceRecordID',
                    Type: 'Input',
                    Value: day14MeetingHandle.segmentIdsBySequence[1] ?? day14MeetingHandle.transcriptId,
                },
                { Name: 'EvidencePassageRef', Type: 'Input', Value: '00:00:00-00:00:18' },
                {
                    Name: 'Rationale',
                    Type: 'Input',
                    Value: 'Day 14 Ops Review confirmed Association Vertical Pricing Deck reached 100% completion.',
                },
                { Name: 'AgentID', Type: 'Input', Value: cosAgent.ID },
            ],
            ceoUser
        );
        const pricingCompleteId = getParamString(suggestPricingComplete.params, 'SuggestionID');
        const acceptPricingComplete = pricingCompleteId
            ? await runCoreAction(
                  'Accept Field Suggestion',
                  [{ Name: 'SuggestionID', Type: 'Input', Value: pricingCompleteId }],
                  ceoUser
              )
            : { success: false, resultCode: 'MISSING_ID', message: 'No SuggestionID returned', params: [] };
        if (pricingCompleteId) {
            createdScenarioRecordRefs.push({ entityName: 'MJ: Field Suggestions', id: pricingCompleteId });
        }
        // Update only non-Field-Suggestion-managed fields (Status / BlockedReason) via BaseEntity
        await tasksAdapter.UpdateBizAppsTaskState({
            bizAppsTaskId: ssoTaskHandle.bizAppsTaskId,
            status: 'Blocked',
            blockedReason: 'Waiting on billing webhook signing key rotation security sign-off; 70%+ capacity diverted to legacy custom requests.',
        });
        await tasksAdapter.UpdateBizAppsTaskState({
            bizAppsTaskId: seededTasks['onboarding-ttv-validation'].bizAppsTaskId,
            status: 'Blocked',
            percentComplete: 15,
            blockedReason: 'Backend validation hooks stalled behind unplanned legacy custom export requests.',
        });
        await tasksAdapter.UpdateBizAppsTaskState({
            bizAppsTaskId: pricingTaskHandle.bizAppsTaskId,
            status: 'Completed',
        });

        recordAssertion(
            'D14-DRIFT-RECORDED',
            14,
            'FieldSuggestions',
            'Day 14 Ops Review transcript ingested and second Priority 1 slip + pricing completion accepted via Field Suggestions',
            Boolean(day14MeetingHandle.transcriptId) &&
                suggestSlip2.success &&
                Boolean(slip2Id) &&
                acceptSlip2.success &&
                suggestPricingComplete.success &&
                acceptPricingComplete.success,
            `TranscriptID=${day14MeetingHandle.transcriptId}, SecondSlipID=${slip2Id ?? 'none'}, AcceptSlip2=${acceptSlip2.resultCode}, AcceptPricing100=${acceptPricingComplete.resultCode}`
        );

        // =========================================================================
        // DAY 21: Final Executive Check-In, Strategic Plan Divergence Analyzer,
        //         Home Thread Alert Delivery & Real LLM Executive Synthesis
        // =========================================================================
        console.log('\n--- DAY 21: Strategic Plan Divergence Analysis & Executive Synthesis ---');
        const day21Now = SimulatedDayDate(config.baseDateUtc, 21, 18);
        teamsSurface.SetCurrentDay(21);
        calendarSurface.SetCurrentDay(21);
        await teamsSurface.SyncForUserPreference(surfaceTypes.TeamsChat, surfacePrefs.TeamsChat, ceoUser, {
            Now: day21Now,
            OAuthResolver: oauthResolver,
            ActivityStore: activityStore,
            Summarizer: summarizer,
            Provider: provider,
        });

        const day21MeetingFixture = SCENARIO_MEETINGS[4];
        const day21ParsedVtt = LoadWebVttFixture(FIXTURES_DIR, day21MeetingFixture.fileName);
        await tasksAdapter.IngestMeetingTranscript({
            meeting: day21MeetingFixture,
            parsedVtt: day21ParsedVtt,
            ceoUser,
            personas,
            userIdsByKey,
            baseDateUtc: config.baseDateUtc,
            runMarker,
        });

        // Run AnalyzeStrategicDivergence across full 21-day window!
        const strategicSignals = BuildDay21StrategicSignals(config.baseDateUtc, taskRecordIds);
        const divergenceReport: StrategicDivergenceReport = AnalyzeStrategicDivergence({
            priorities: strategicPriorities,
            signals: strategicSignals,
            now: day21Now,
            windowDays: 21,
        });
        const formattedDivergenceAlert = FormatStrategicDivergenceMessage(divergenceReport);
        const divergenceAlertDetailId = await homeDelivery.PostStrategicDivergenceAlert({
            ownerUser: ceoUser,
            agentId: cosAgent.ID,
            report: divergenceReport,
            message: formattedDivergenceAlert,
        });

        const findingCodes = new Set(divergenceReport.findings.map((f) => f.code));
        recordAssertion(
            'D21-DIVERGENCE-ANALYZER',
            21,
            'StrategicDivergence',
            'AnalyzeStrategicDivergence detects High-severity drift (>70% unaligned effort, repeated slips, active blockers)',
            divergenceReport.overallSeverity === 'High' &&
                divergenceReport.unalignedEffortSharePct >= 60 &&
                findingCodes.has('unaligned_effort_drift') &&
                findingCodes.has('repeated_milestone_slips') &&
                findingCodes.has('unaddressed_blockers') &&
                Boolean(divergenceAlertDetailId),
            `Severity=${divergenceReport.overallSeverity}, UnalignedPct=${divergenceReport.unalignedEffortSharePct}%, Codes=[${Array.from(findingCodes).join(', ')}], DetailID=${divergenceAlertDetailId ?? 'none'}`
        );

        // Invoke REAL LLM Chief of Staff to synthesize the Day 21 Executive Recovery Action Plan in Home Thread!
        const day21SynthesisExec = await runLiveAgentTurnAndPostToHomeThread({
            provider,
            agent: cosAgent,
            ownerUser: ceoUser,
            homeConversationId,
            day: 21,
            stepName: 'Day 21 Strategic Plan Divergence Executive Synthesis',
            prompt: [
                'Review this 21-day Strategic Plan Divergence Report for CEO Alex Mercer and post a concise, concrete executive recovery memo into the Home Thread ahead of tomorrow’s Board Chair briefing:',
                '',
                formattedDivergenceAlert,
                '',
                'Include: (1) the single biggest structural root cause (72%+ unplanned legacy ad-hoc work), (2) specific owners (Sarah Chen, Marcus Vance, Priya Nair, David Morales) and recovery milestones (Day 24 P1 launch, Day 25 association pilots, Day 28 P3 validation hooks), and (3) one concrete talking point for Board Chair Catherine Sterling.',
            ].join('\n'),
            sourceTypeId: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.WAKE,
        });
        llmExecutions.push(day21SynthesisExec.record);
        recordAssertion(
            'D21-LLM-SYNTHESIS',
            21,
            'StrategicDivergence',
            'Real LLM Chief of Staff synthesizes concrete Day 21 recovery memo into durable Home Thread',
            day21SynthesisExec.success && day21SynthesisExec.responseText.length >= 100,
            `Models=[${day21SynthesisExec.record.modelNames.join(', ')}], Cost=$${day21SynthesisExec.record.totalCostUSD.toFixed(4)}, Chars=${day21SynthesisExec.responseText.length}`
        );

        // =========================================================================
        // DAY 21 — Compound Unread Multi-Email → Proactive SMS Escalation Phase
        // =========================================================================
        // Simulate 3 unread Northstar Industrial emails arriving over 3.5h while Alex is in
        // back-to-back meetings (CFO David Park + VP CS Elena Vance + VP Eng Maya Lin) plus
        // 1 already-read email that MUST be ignored when unreadOnly is true.
        const compoundEvalNow = SimulatedDayDate(config.baseDateUtc, 21, 16, 30);
        const compoundSignals = BuildCompoundUnreadNorthstarEmails(compoundEvalNow);

        // 1. Safe-by-default (enabled: false) MUST suppress escalation
        const defaultBlockedAssessments = await EvaluateCompoundUnreadSignals(
            compoundSignals,
            DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY,
            { now: compoundEvalNow }
        );
        const defaultSuppressed =
            defaultBlockedAssessments.length > 0 &&
            defaultBlockedAssessments.every((a) => !a.shouldEscalate);

        // 2. Opt-in with verified SMS policy ceiling triggers Critical compound alert
        const ceoSmsCeiling = {
            Status: 'Active' as const,
            CoordinationMode: 'Autonomous' as const,
            smsChannelEnabled: true,
        };
        const optInSmsPolicy = ResolveEffectiveProactiveSmsEscalationPolicy(ceoSmsCeiling, {
            enabled: true,
            windowHours: 6,
            minDistinctSignals: 2,
            minDistinctSenders: 2,
            unreadOnly: true,
            minCompoundScore: 0.7,
            maxSmsPerDay: 3,
            quietHoursStart: '22:00',
            quietHoursEnd: '07:00',
            timezone: 'UTC',
            dedupWindowHours: 12,
        });
        const compoundAssessments = await EvaluateCompoundUnreadSignals(
            compoundSignals,
            optInSmsPolicy,
            { now: compoundEvalNow }
        );
        const topCompound = compoundAssessments.find((a) => a.shouldEscalate) ?? null;

        let dispatchedSmsBody = '';
        let dispatchedBrief = '';
        let firstDispatchSent = false;
        let secondDispatchDeduped = false;
        let compoundHomeDetailId: string | null = null;

        if (topCompound) {
            const seenFingerprints = new Map<string, Date>();
            let smsSentToday = 0;
            const dateKey = compoundEvalNow.toISOString().slice(0, 10);

            const deliveryAdapter = {
                SendOwnerSmsAlert: async (params: { smsBody: string }) => {
                    dispatchedSmsBody = params.smsBody;
                    return { sent: true, externalMessageId: `mock-sms-${runMarker}` };
                },
                PostHomeThreadCompoundBrief: async (params: {
                    markdownBrief: string;
                    sourceTypeId: string;
                }) => {
                    dispatchedBrief = params.markdownBrief;
                    return await PostCompoundBriefToHomeThread({
                        ownerUser: ceoUser,
                        agentId: cosAgent.ID,
                        markdownBrief: params.markdownBrief,
                        sourceTypeId: params.sourceTypeId,
                        provider,
                    });
                },
            };

            const firstDispatch = await DispatchProactiveSmsEscalation({
                ownerUser: ceoUser,
                agentId: cosAgent.ID,
                assessment: topCompound,
                policy: optInSmsPolicy,
                userPolicyCeiling: ceoSmsCeiling,
                usageState: { dateKey, smsSentToday, seenFingerprints },
                delivery: deliveryAdapter,
                now: compoundEvalNow,
                onRecordDispatch: (rec) => {
                    if (rec.smsSent) {
                        smsSentToday++;
                        seenFingerprints.set(rec.fingerprint, rec.dispatchedAt);
                    }
                },
            });
            firstDispatchSent = firstDispatch.status === 'Sent' && firstDispatch.smsSent && firstDispatch.homeThreadPosted;
            compoundHomeDetailId = firstDispatch.homeThreadDetailId;

            // 15-minute follow-up wake pass with same cluster MUST deduplicate
            const repeatNow = new Date(compoundEvalNow.getTime() + 15 * 60 * 1000);
            const repeatDispatch = await DispatchProactiveSmsEscalation({
                ownerUser: ceoUser,
                agentId: cosAgent.ID,
                assessment: topCompound,
                policy: optInSmsPolicy,
                userPolicyCeiling: ceoSmsCeiling,
                usageState: { dateKey, smsSentToday, seenFingerprints },
                delivery: deliveryAdapter,
                now: repeatNow,
            });
            secondDispatchDeduped = repeatDispatch.status === 'SkippedDuplicate' && !repeatDispatch.smsSent;
        }

        const compoundSmsClean =
            dispatchedSmsBody.length > 0 &&
            dispatchedSmsBody.length <= 300 &&
            !dispatchedSmsBody.includes('<untrusted_external_data') &&
            !dispatchedBrief.includes('<untrusted_external_data');

        recordAssertion(
            'D21-COMPOUND-SMS-ESCALATION',
            21,
            'CompoundSmsEscalation',
            'Compound unread multi-email synthesis correlates 3 Northstar emails (CFO + CS + Eng), respects safe-off default, dispatches <=300-char SMS + clean Home Thread brief, and deduplicates repeat wakes',
            defaultSuppressed &&
                Boolean(topCompound) &&
                topCompound!.signalIds.length === 3 &&
                firstDispatchSent &&
                secondDispatchDeduped &&
                compoundSmsClean,
            `DefaultSuppressed=${defaultSuppressed}, SignalsCorrelated=${topCompound?.signalIds.length ?? 0}, Severity=${topCompound?.severity ?? 'none'}, Score=${topCompound?.compoundScore ?? 0}, SmsChars=${dispatchedSmsBody.length}, HomeDetailID=${compoundHomeDetailId ?? 'none'}, RepeatDeduped=${secondDispatchDeduped}`
        );

        // Final end-to-end invariant checks across all 21 days
        const finalActivities = await loadUserWorkActivities(provider, ceoUser, scenarioStartIso);
        const finalLeakedCanaries = findLeakedCanaries(finalActivities, allCanaries);
        const finalHomeDetails = await loadHomeThreadDetails(provider, ceoUser, homeConversationId);
        const hasSmsTurns = finalHomeDetails.some((d) =>
            UUIDsEqual(d.SourceTypeID, BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS)
        );
        const hasObservedTurns = finalHomeDetails.some((d) =>
            UUIDsEqual(d.SourceTypeID, BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.OBSERVED_WORK_ACTIVITY)
        );

        recordAssertion(
            'D21-FINAL-INVARIANTS',
            21,
            'HomeThread',
            'Single durable Home Thread spans Days 1-21 with explicit source provenance and zero raw body leakage',
            finalHomeDetails.length >= 6 &&
                hasSmsTurns &&
                hasObservedTurns &&
                finalLeakedCanaries.length === 0,
            `HomeThreadTurns=${finalHomeDetails.length}, HasSMS=${hasSmsTurns}, HasObserved=${hasObservedTurns}, Activities=${finalActivities.length}, LeakedCanaries=${finalLeakedCanaries.length}`
        );

        const totalLlmCostUSD = Number(
            llmExecutions.reduce((sum, r) => sum + r.totalCostUSD, 0).toFixed(4)
        );
        const passedCount = assertions.filter((a) => a.passed).length;
        const failedCount = assertions.length - passedCount;

        const summary: ScenarioRunSummary = {
            runMarker,
            startedAtIso: startedAt.toISOString(),
            completedAtIso: new Date().toISOString(),
            ceoEmail: config.ceoEmail,
            baseTemplateAgentId: cosTemplate.ID,
            agentInstanceId: cosAgent.ID,
            agentInstanceName: cosAgent.Name ?? CEO_PERSONAL_COS_INSTANCE.instanceName,
            homeConversationId,
            bizAppsTasksInstalled,
            proactivePolicy: autoWithinBoundsPolicy,
            strategicPriorities,
            strategicSignals,
            divergenceReport,
            researchBriefExcerpt,
            researchBriefCitations,
            researchProposalExcerpt,
            strategicDivergenceAlertExcerpt: formattedDivergenceAlert,
            compoundSmsAlertBody: dispatchedSmsBody,
            compoundSmsBriefExcerpt: dispatchedBrief,
            rlsIsolationVerified: rlsResult.allIsolated,
            llmExecutions,
            totalLlmCostUSD,
            assertions,
            passedCount,
            failedCount,
        };

        WriteScenarioReports(summary, config.markdownReportPath, config.jsonReportPath);

        console.log(
            `\n=== Scenario Complete: ${passedCount}/${assertions.length} PASSED | Total Real LLM Cost: $${totalLlmCostUSD.toFixed(4)} ===\n`
        );

        return summary;
    } catch (err) {
        scenarioRunError = err;
        throw err;
    } finally {
        if (!config.keepData) {
            console.log('\n--- Cleaning up scenario records and restoring prior configuration (--keep-data not set) ---');
            const teardownErrors = await runScenarioTeardown({
                provider,
                adminUser,
                ceoUser: ceoUserForCleanup,
                homeConversationId: homeConversationIdForCleanup,
                homeConversationCreatedByScenario,
                scenarioStartIso,
                tasksAdapter,
                createdScenarioRecordRefs,
                cleanupCallbacks,
            });
            if (teardownErrors.length > 0) {
                console.error(`  [CLEANUP] Teardown encountered ${teardownErrors.length} error(s):\n    - ${teardownErrors.join('\n    - ')}`);
                // Never mask an original scenario error, but fail loudly if the scenario succeeded and teardown left residue behind
                if (!scenarioRunError) {
                    throw new Error(`Scenario teardown failed (${teardownErrors.length} errors): ${teardownErrors.join('; ')}`);
                }
            }
        }
        if (previousMockCommDir === undefined) {
            delete process.env[MJ_MOCK_COMM_DIR_ENV];
        } else {
            process.env[MJ_MOCK_COMM_DIR_ENV] = previousMockCommDir;
        }
    }
}

// =============================================================================
// Internal Helpers
// =============================================================================

async function resolveRoleId(
    provider: DatabaseProviderBase,
    adminUser: UserInfo,
    roleName: string
): Promise<string> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Roles',
            ExtraFilter: `Name='${EscapeSQLString(roleName)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        adminUser
    );
    if (!res.Success || res.Results.length === 0) {
        throw new Error(`Role "${roleName}" not found in MJ: Roles.`);
    }
    return res.Results[0].ID;
}

async function assertEntitySaved(entity: BaseEntity, label: string): Promise<void> {
    if (!(await entity.Save())) {
        throw new Error(`Failed saving ${label}: ${entity.LatestResult?.CompleteMessage ?? 'unknown'}`);
    }
}

async function assertEntityDeleted(entity: BaseEntity, label: string): Promise<void> {
    if (!(await entity.Delete())) {
        throw new Error(`Failed deleting ${label}: ${entity.LatestResult?.CompleteMessage ?? 'unknown'}`);
    }
}

async function countOutboundSendingLogs(
    provider: DatabaseProviderBase,
    adminUser: UserInfo
): Promise<number> {
    const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Communication Logs',
            ExtraFilter: "Direction='Sending'",
            Fields: ['ID'],
            ResultType: 'simple',
            BypassCache: true,
        },
        adminUser
    );
    if (!res.Success) {
        throw new Error(`Failed counting outbound MJ: Communication Logs: ${res.ErrorMessage}`);
    }
    return res.Results.length;
}

async function ensureScenarioUser(
    provider: DatabaseProviderBase,
    adminUser: UserInfo,
    uiRoleId: string,
    persona: ExecutivePersona,
    options: { requireExisting: boolean; forceNonOwnerUiOnly: boolean }
): Promise<{ user: UserInfo; restore: () => Promise<void> }> {
    const rv = RunView.FromMetadataProvider(provider);
    const existing = await rv.RunView<MJUserEntity>(
        {
            EntityName: 'MJ: Users',
            ExtraFilter: `LOWER(Email)='${EscapeSQLString(persona.email.toLowerCase())}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        adminUser
    );
    if (!existing.Success) {
        throw new Error(`Failed querying MJ: Users for ${persona.email}: ${existing.ErrorMessage}`);
    }
    let userEntity = existing.Results[0] ?? null;
    if (!userEntity && options.requireExisting) {
        throw new Error(
            `Configured CEO user "${persona.email}" was not found in MJ: Users. Pass an existing authenticated MemberJunction test user via --ceo-email.`
        );
    }
    const createdUser = userEntity === null;
    const previousUserType = userEntity?.Type ?? null;
    let changedUserType = false;
    if (!userEntity) {
        userEntity = await provider.GetEntityObject<MJUserEntity>('MJ: Users', adminUser);
        userEntity.NewRecord();
        userEntity.Name = persona.fullName;
        userEntity.FirstName = persona.firstName;
        userEntity.LastName = persona.lastName;
        userEntity.Title = persona.title;
        userEntity.Email = persona.email;
        userEntity.Type = 'User';
        userEntity.IsActive = true;
        await assertEntitySaved(userEntity, `MJ: Users (${persona.email})`);
    } else if (options.forceNonOwnerUiOnly && userEntity.Type !== 'User') {
        userEntity.Type = 'User';
        await assertEntitySaved(userEntity, `MJ: Users Type update (${persona.email})`);
        changedUserType = true;
    }

    const roleCheck = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: User Roles',
            ExtraFilter: `UserID='${EscapeSQLString(userEntity.ID)}' AND RoleID='${EscapeSQLString(uiRoleId)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        adminUser
    );
    if (!roleCheck.Success) {
        throw new Error(`Failed querying MJ: User Roles for ${persona.email}: ${roleCheck.ErrorMessage}`);
    }
    let createdUserRoleId: string | null = null;
    if (roleCheck.Results.length === 0) {
        const ur = await provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', adminUser);
        ur.NewRecord();
        ur.UserID = userEntity.ID;
        ur.RoleID = uiRoleId;
        await assertEntitySaved(ur, `MJ: User Roles (${persona.email})`);
        createdUserRoleId = ur.ID;
    }

    await UserCache.Instance.Refresh(provider);
    const cached = UserCache.Instance.Users.find(
        (u) => (u.Email ?? '').trim().toLowerCase() === persona.email.trim().toLowerCase()
    );
    if (!cached) {
        throw new Error(`User ${persona.email} not found in UserCache after refresh.`);
    }
    const savedUserId = userEntity.ID;
    const restore = async (): Promise<void> => {
        if (createdUserRoleId) {
            const ur = await provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', adminUser);
            if (await ur.Load(createdUserRoleId)) {
                await assertEntityDeleted(ur, `MJ: User Roles (${createdUserRoleId})`);
            }
        }
        if (createdUser) {
            const u = await provider.GetEntityObject<MJUserEntity>('MJ: Users', adminUser);
            if (await u.Load(savedUserId)) {
                await assertEntityDeleted(u, `MJ: Users (${persona.email})`);
            }
        } else if (changedUserType && previousUserType) {
            const u = await provider.GetEntityObject<MJUserEntity>('MJ: Users', adminUser);
            if (await u.Load(savedUserId)) {
                u.Type = previousUserType;
                await assertEntitySaved(u, `MJ: Users Type restore (${persona.email})`);
            }
        }
        await UserCache.Instance.Refresh(provider);
    };
    return { user: cached, restore };
}

async function ensurePersonalChiefOfStaffInstance(
    provider: DatabaseProviderBase,
    ceoUser: UserInfo,
    adminUser: UserInfo,
    cosTemplate: MJAIAgentEntityExtended
): Promise<{
    agent: MJAIAgentEntityExtended;
    boundPersonaName: string;
    resolvedTone: string | null;
    resolvedSpeakingStyle: string | null;
    restore: () => Promise<void>;
}> {
    const rv = RunView.FromMetadataProvider(provider);

    // 1. Snapshot ALL pre-existing primary derived instances under CEO sharing the Chief of Staff root
    //    (matches MJAIAgentEntityServer's root-level single-primary demotion scope).
    const siblingRes = await rv.RunView<{ ID: string; Name: string }>(
        {
            EntityName: 'MJ: AI Agents',
            ExtraFilter: `OwnerUserID='${EscapeSQLString(ceoUser.ID)}' AND BaseAgentID IS NOT NULL AND IsPrimaryInstance=1 AND Status='Active'`,
            Fields: ['ID', 'Name'],
            ResultType: 'simple',
            BypassCache: true,
        },
        adminUser
    );
    if (!siblingRes.Success) {
        throw new Error(`Failed querying existing Chief of Staff instances for CEO: ${siblingRes.ErrorMessage}`);
    }
    const priorPrimarySiblingIds = siblingRes.Results
        .filter((r) => {
            if (r.Name.trim().toLowerCase() === CEO_PERSONAL_COS_INSTANCE.instanceName.toLowerCase()) {
                return false;
            }
            const root = AIEngine.Instance.GetRootAgent(r.ID);
            return root != null && UUIDsEqual(root.ID, cosTemplate.ID);
        })
        .map((r) => r.ID);

    // 2. Find or prepare CEO's dedicated personalized Chief of Staff instance ("Morgan")
    const existingRes = await rv.RunView<MJAIAgentEntity>(
        {
            EntityName: 'MJ: AI Agents',
            ExtraFilter: `OwnerUserID='${EscapeSQLString(ceoUser.ID)}' AND BaseAgentID='${EscapeSQLString(cosTemplate.ID)}' AND LOWER(Name)='${EscapeSQLString(CEO_PERSONAL_COS_INSTANCE.instanceName.toLowerCase())}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        ceoUser
    );
    if (!existingRes.Success) {
        throw new Error(
            `Failed querying personalized Chief of Staff instance "${CEO_PERSONAL_COS_INSTANCE.instanceName}": ${existingRes.ErrorMessage}`
        );
    }

    let instanceEntity = existingRes.Results[0] ?? null;
    const existed = instanceEntity !== null;
    const priorSnapshot = instanceEntity
        ? {
              Description: instanceEntity.Description,
              IconClass: instanceEntity.IconClass,
              AdditionalInstructions: instanceEntity.AdditionalInstructions,
              Status: instanceEntity.Status,
              IsPrimaryInstance: instanceEntity.IsPrimaryInstance,
          }
        : null;

    if (!instanceEntity) {
        instanceEntity = await provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ceoUser);
        instanceEntity.NewRecord();
        instanceEntity.BaseAgentID = cosTemplate.ID;
        instanceEntity.OwnerUserID = ceoUser.ID;
        instanceEntity.InstantiationMode = 'None';
    }

    instanceEntity.Name = CEO_PERSONAL_COS_INSTANCE.instanceName;
    instanceEntity.Description = CEO_PERSONAL_COS_INSTANCE.description;
    instanceEntity.IconClass = CEO_PERSONAL_COS_INSTANCE.iconClass;
    instanceEntity.AdditionalInstructions = FormatPersonalCosAdditionalInstructions();
    instanceEntity.Status = 'Active';
    instanceEntity.IsPrimaryInstance = true;

    let savedAgentId: string | null = existed ? instanceEntity.ID : null;
    let savedPersonaLinkId: string | null = null;
    let personaLinkExisted = false;
    let priorPersonaLink: {
        PersonaID: string;
        StyleOverrideObject: MJAIAgentPersonaEntity_IAIAgentPersonaStyleOverride | null;
    } | null = null;

    const rollbackAgentAndSiblings = async (): Promise<void> => {
        const rollbackErrors: string[] = [];

        if (savedPersonaLinkId) {
            try {
                const linkCur = await provider.GetEntityObject<MJAIAgentPersonaEntity>(
                    'MJ: AI Agent Personas',
                    ceoUser
                );
                if (await linkCur.Load(savedPersonaLinkId)) {
                    if (!personaLinkExisted) {
                        await assertEntityDeleted(linkCur, `MJ: AI Agent Personas (${savedPersonaLinkId})`);
                    } else if (priorPersonaLink) {
                        linkCur.PersonaID = priorPersonaLink.PersonaID;
                        linkCur.StyleOverrideObject = priorPersonaLink.StyleOverrideObject;
                        await assertEntitySaved(linkCur, `MJ: AI Agent Personas restore (${savedPersonaLinkId})`);
                    }
                }
            } catch (err) {
                rollbackErrors.push(`PersonaLink (${savedPersonaLinkId}): ${String(err)}`);
            }
        }

        const agentIdToRestore = savedAgentId ?? (instanceEntity.IsSaved ? instanceEntity.ID : null);
        if (agentIdToRestore) {
            try {
                const agentCur = await provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ceoUser);
                if (await agentCur.Load(agentIdToRestore)) {
                    if (!existed) {
                        // Archive newly created instance (matching My Agents ConfirmArchive) so immutable AIAgentRun audit rows stay valid
                        agentCur.Status = 'Disabled';
                        agentCur.IsPrimaryInstance = false;
                        await assertEntitySaved(agentCur, `MJ: AI Agents archive (${agentIdToRestore})`);
                    } else if (priorSnapshot) {
                        agentCur.Description = priorSnapshot.Description;
                        agentCur.IconClass = priorSnapshot.IconClass;
                        agentCur.AdditionalInstructions = priorSnapshot.AdditionalInstructions;
                        agentCur.Status = priorSnapshot.Status;
                        agentCur.IsPrimaryInstance = priorSnapshot.IsPrimaryInstance;
                        await assertEntitySaved(agentCur, `MJ: AI Agents restore (${agentIdToRestore})`);
                    }
                }
            } catch (err) {
                rollbackErrors.push(`AgentInstance (${agentIdToRestore}): ${String(err)}`);
            }
        }

        for (const siblingId of priorPrimarySiblingIds) {
            try {
                const sib = await provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ceoUser);
                if (await sib.Load(siblingId)) {
                    sib.IsPrimaryInstance = true;
                    await assertEntitySaved(sib, `MJ: AI Agents primary restore (${siblingId})`);
                }
            } catch (err) {
                rollbackErrors.push(`SiblingPrimary (${siblingId}): ${String(err)}`);
            }
        }

        try {
            await AIEngine.Instance.Config(true, adminUser, provider);
        } catch (err) {
            rollbackErrors.push(`AIEngine refresh: ${String(err)}`);
        }

        if (rollbackErrors.length > 0) {
            throw new Error(
                `Failed restoring personalized Chief of Staff instance (${rollbackErrors.length} error(s)): ${rollbackErrors.join('; ')}`
            );
        }
    };

    try {
        await assertEntitySaved(instanceEntity, `MJ: AI Agents (${CEO_PERSONAL_COS_INSTANCE.instanceName})`);
        savedAgentId = instanceEntity.ID;

        // 3. Configure Morgan's communication-style persona override via MJ: AI Agent Personas (owned by ceoUser)
        const activePersonas = AIEngine.Instance.Personas
            .filter((p) => p.IsActive)
            .sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''));
        const chosenPersona =
            activePersonas.find(
                (p) => (p.Name ?? '').trim().toLowerCase() === CEO_PERSONAL_COS_INSTANCE.preferredVoicePersona.toLowerCase()
            ) ??
            activePersonas[0] ??
            null;
        if (!chosenPersona) {
            throw new Error('No active MJ: AI Personas row found in AIEngine to bind personalized Chief of Staff style.');
        }

        const existingLinkRes = await rv.RunView<MJAIAgentPersonaEntity>(
            {
                EntityName: 'MJ: AI Agent Personas',
                ExtraFilter: `AgentID='${EscapeSQLString(savedAgentId)}' AND IsDefault=1`,
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            ceoUser
        );
        if (!existingLinkRes.Success) {
            throw new Error(`Failed querying MJ: AI Agent Personas for ${savedAgentId}: ${existingLinkRes.ErrorMessage}`);
        }

        let personaLink = existingLinkRes.Results[0] ?? null;
        personaLinkExisted = personaLink !== null;
        priorPersonaLink = personaLink
            ? {
                  PersonaID: personaLink.PersonaID,
                  StyleOverrideObject: personaLink.StyleOverrideObject,
              }
            : null;
        if (!personaLink) {
            personaLink = await provider.GetEntityObject<MJAIAgentPersonaEntity>('MJ: AI Agent Personas', ceoUser);
            personaLink.NewRecord();
            personaLink.AgentID = savedAgentId;
            personaLink.IsDefault = true;
            personaLink.IsAllowed = true;
            personaLink.Sequence = 10;
        }
        personaLink.PersonaID = chosenPersona.ID;
        const styleObj: MJAIAgentPersonaEntity_IAIAgentPersonaStyleOverride = {
            ...(personaLink.StyleOverrideObject ?? {}),
            Tone: CEO_PERSONAL_COS_INSTANCE.communicationStyle.tone,
            SpeakingStyle: CEO_PERSONAL_COS_INSTANCE.communicationStyle.speakingStyle,
        };
        personaLink.StyleOverrideObject = styleObj;
        await assertEntitySaved(personaLink, `MJ: AI Agent Personas (${CEO_PERSONAL_COS_INSTANCE.instanceName})`);
        savedPersonaLinkId = personaLink.ID;

        // 4. Refresh AIEngine so AgentRunner, ResolveAgentPersona, and ResolveEffectiveAgentProperties see Morgan live
        await AIEngine.Instance.Config(true, adminUser, provider);
        const hydratedAgent = AIEngine.Instance.GetAgentByID(savedAgentId);
        if (!hydratedAgent) {
            throw new Error(`Personalized Chief of Staff instance "${savedAgentId}" was not found in AIEngine after refresh.`);
        }
        const resolvedPersona = AIEngine.Instance.ResolveAgentPersona(savedAgentId);

        return {
            agent: hydratedAgent,
            boundPersonaName: chosenPersona.Name ?? chosenPersona.ID,
            resolvedTone: resolvedPersona?.Tone ?? null,
            resolvedSpeakingStyle: resolvedPersona?.SpeakingStyle ?? null,
            restore: rollbackAgentAndSiblings,
        };
    } catch (err) {
        try {
            await rollbackAgentAndSiblings();
        } catch (rollbackErr) {
            console.warn(`  [CLEANUP] Rollback after partial agent-instance setup failed: ${String(rollbackErr)}`);
        }
        throw err;
    }
}

async function ensureCeoAgentPolicy(
    provider: DatabaseProviderBase,
    adminUser: UserInfo,
    agentId: string,
    ceoUserId: string
): Promise<{ policy: MJAIAgentUserPolicyEntity; restore: () => Promise<void> }> {
    const rv = RunView.FromMetadataProvider(provider);
    const existing = await rv.RunView<MJAIAgentUserPolicyEntity>(
        {
            EntityName: 'MJ: AI Agent User Policies',
            ExtraFilter: `AgentID='${EscapeSQLString(agentId)}' AND UserID='${EscapeSQLString(ceoUserId)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        adminUser
    );
    if (!existing.Success) {
        throw new Error(`Failed querying MJ: AI Agent User Policies: ${existing.ErrorMessage}`);
    }
    let policy = existing.Results[0] ?? null;
    const existed = policy !== null;
    const priorSnapshot = policy
        ? {
              DisplayNameOverride: policy.DisplayNameOverride,
              Status: policy.Status,
              OnboardingStatus: policy.OnboardingStatus,
              CoordinationMode: policy.CoordinationMode,
              EmailChannelMode: policy.EmailChannelMode,
              CalendarChannelMode: policy.CalendarChannelMode,
              AllowInterAgentCoordination: policy.AllowInterAgentCoordination,
              RequireApprovalForExternalComms: policy.RequireApprovalForExternalComms,
              RequireApprovalForFinancials: policy.RequireApprovalForFinancials,
              RequireApprovalForDestructiveActions: policy.RequireApprovalForDestructiveActions,
              AutoApplyOwnTaskSuggestions: policy.AutoApplyOwnTaskSuggestions,
              AutoApplyConfidenceThreshold: policy.AutoApplyConfidenceThreshold,
              AutoApplyAllowedChangeTypes: policy.AutoApplyAllowedChangeTypes,
          }
        : null;
    if (!policy) {
        policy = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
            'MJ: AI Agent User Policies',
            adminUser
        );
        policy.NewRecord();
        policy.AgentID = agentId;
        policy.UserID = ceoUserId;
    }
    policy.DisplayNameOverride = CEO_PERSONAL_COS_INSTANCE.instanceName;
    policy.Status = 'Active';
    policy.OnboardingStatus = 'Completed';
    policy.CoordinationMode = 'Autonomous';
    policy.EmailChannelMode = 'DraftOnly';
    policy.CalendarChannelMode = 'ReadOnly';
    policy.AllowInterAgentCoordination = true;
    policy.RequireApprovalForExternalComms = true;
    policy.RequireApprovalForFinancials = true;
    policy.RequireApprovalForDestructiveActions = true;
    policy.AutoApplyOwnTaskSuggestions = true;
    policy.AutoApplyConfidenceThreshold = 0.85;
    policy.AutoApplyAllowedChangeTypes = JSON.stringify([
        { changeType: 'Status', entityNames: ['MJ_BizApps_Tasks: Tasks', 'MJ: Tasks'] },
        { changeType: 'PercentComplete', entityNames: ['MJ_BizApps_Tasks: Tasks', 'MJ: Tasks'] },
        { changeType: 'DueAt', entityNames: ['MJ_BizApps_Tasks: Tasks', 'MJ: Tasks'] },
    ]);
    if (!(await policy.Save())) {
        throw new Error(
            `Failed saving CEO AI Agent User Policy: ${policy.LatestResult?.CompleteMessage ?? 'unknown'}`
        );
    }
    const savedId = policy.ID;
    const restore = async (): Promise<void> => {
        const current = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
            'MJ: AI Agent User Policies',
            adminUser
        );
        if (!(await current.Load(savedId))) {
            return;
        }
        if (!existed) {
            await assertEntityDeleted(current, `MJ: AI Agent User Policies (${savedId})`);
        } else if (priorSnapshot) {
            current.DisplayNameOverride = priorSnapshot.DisplayNameOverride;
            current.Status = priorSnapshot.Status;
            current.OnboardingStatus = priorSnapshot.OnboardingStatus;
            current.CoordinationMode = priorSnapshot.CoordinationMode;
            current.EmailChannelMode = priorSnapshot.EmailChannelMode;
            current.CalendarChannelMode = priorSnapshot.CalendarChannelMode;
            current.AllowInterAgentCoordination = priorSnapshot.AllowInterAgentCoordination;
            current.RequireApprovalForExternalComms = priorSnapshot.RequireApprovalForExternalComms;
            current.RequireApprovalForFinancials = priorSnapshot.RequireApprovalForFinancials;
            current.RequireApprovalForDestructiveActions = priorSnapshot.RequireApprovalForDestructiveActions;
            current.AutoApplyOwnTaskSuggestions = priorSnapshot.AutoApplyOwnTaskSuggestions;
            current.AutoApplyConfidenceThreshold = priorSnapshot.AutoApplyConfidenceThreshold;
            current.AutoApplyAllowedChangeTypes = priorSnapshot.AutoApplyAllowedChangeTypes;
            await assertEntitySaved(current, `MJ: AI Agent User Policies restore (${savedId})`);
        }
        AgentUserPolicyEngine.Instance.ClearCache(agentId, ceoUserId);
    };
    return { policy, restore };
}

async function ensureInboundChannelPolicies(
    provider: DatabaseProviderBase,
    adminUser: UserInfo,
    policyId: string
): Promise<() => Promise<void>> {
    const channels: Array<{
        baseTypeId: string;
        mode: MJAIAgentUserPolicyCommunicationChannelEntity['Mode'];
    }> = [
        { baseTypeId: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL, mode: 'Draft Only' },
        { baseTypeId: COMMUNICATION_BASE_MESSAGE_TYPE_IDS.SMS, mode: 'Reply Autonomous' },
    ];
    const rv = RunView.FromMetadataProvider(provider);
    const restores: Array<() => Promise<void>> = [];
    for (const ch of channels) {
        const res = await rv.RunView<MJAIAgentUserPolicyCommunicationChannelEntity>(
            {
                EntityName: 'MJ: AI Agent User Policy Communication Channels',
                ExtraFilter: `AgentUserPolicyID='${EscapeSQLString(policyId)}' AND CommunicationBaseMessageTypeID='${EscapeSQLString(ch.baseTypeId)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            adminUser
        );
        if (!res.Success) {
            throw new Error(`Failed querying inbound channel policies: ${res.ErrorMessage}`);
        }
        let row = res.Results[0] ?? null;
        const existed = row !== null;
        const previousMode = row?.Mode ?? null;
        if (!row) {
            row = await provider.GetEntityObject<MJAIAgentUserPolicyCommunicationChannelEntity>(
                'MJ: AI Agent User Policy Communication Channels',
                adminUser
            );
            row.NewRecord();
            row.AgentUserPolicyID = policyId;
            row.CommunicationBaseMessageTypeID = ch.baseTypeId;
        }
        row.Mode = ch.mode;
        if (!(await row.Save())) {
            throw new Error(
                `Failed saving channel policy (${ch.mode}): ${row.LatestResult?.CompleteMessage ?? 'unknown'}`
            );
        }
        const savedId = row.ID;
        restores.push(async () => {
            const cur = await provider.GetEntityObject<MJAIAgentUserPolicyCommunicationChannelEntity>(
                'MJ: AI Agent User Policy Communication Channels',
                adminUser
            );
            if (!(await cur.Load(savedId))) {
                return;
            }
            if (!existed) {
                await assertEntityDeleted(cur, `MJ: AI Agent User Policy Communication Channels (${savedId})`);
            } else if (previousMode) {
                cur.Mode = previousMode;
                await assertEntitySaved(cur, `MJ: AI Agent User Policy Communication Channels restore (${savedId})`);
            }
        });
    }
    return async () => {
        for (const fn of restores.reverse()) {
            await fn();
        }
    };
}

async function ensureBridgeIdentities(
    provider: DatabaseProviderBase,
    adminUser: UserInfo,
    agentId: string,
    ceoUserId: string
): Promise<() => Promise<void>> {
    const rv = RunView.FromMetadataProvider(provider);
    const provRes = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: AI Bridge Providers',
            MaxRows: 1,
            Fields: ['ID'],
            ResultType: 'simple',
            BypassCache: true,
        },
        adminUser
    );
    if (!provRes.Success) {
        throw new Error(`Failed querying MJ: AI Bridge Providers: ${provRes.ErrorMessage}`);
    }
    const providerId = provRes.Results[0]?.ID ?? null;

    const specs: Array<{
        identityType: MJAIBridgeAgentIdentityEntity['IdentityType'];
        identityValue: string;
    }> = [
        { identityType: 'Email', identityValue: COS_BRIDGE_ADDRESSES.EMAIL },
        { identityType: 'PhoneNumber', identityValue: COS_BRIDGE_ADDRESSES.SMS_PHONE },
    ];
    const restores: Array<() => Promise<void>> = [];

    for (const spec of specs) {
        const existing = await rv.RunView<MJAIBridgeAgentIdentityEntity>(
            {
                EntityName: 'MJ: AI Bridge Agent Identities',
                ExtraFilter: `IdentityType='${EscapeSQLString(spec.identityType)}' AND LOWER(IdentityValue)='${EscapeSQLString(spec.identityValue.toLowerCase())}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            adminUser
        );
        if (!existing.Success) {
            throw new Error(`Failed querying bridge identities (${spec.identityValue}): ${existing.ErrorMessage}`);
        }
        let row = existing.Results[0] ?? null;
        const existed = row !== null;
        const prev = row
            ? {
                  AgentID: row.AgentID,
                  UserID: row.UserID,
                  ProviderID: row.ProviderID,
                  IsActive: row.IsActive,
              }
            : null;
        if (!row) {
            row = await provider.GetEntityObject<MJAIBridgeAgentIdentityEntity>(
                'MJ: AI Bridge Agent Identities',
                adminUser
            );
            row.NewRecord();
            row.IdentityType = spec.identityType;
            row.IdentityValue = spec.identityValue;
        }
        row.AgentID = agentId;
        row.UserID = ceoUserId;
        if (providerId) {
            row.ProviderID = providerId;
        }
        row.IsActive = true;
        if (!(await row.Save())) {
            throw new Error(
                `Failed saving bridge identity (${spec.identityValue}): ${row.LatestResult?.CompleteMessage ?? 'unknown'}`
            );
        }
        const savedId = row.ID;
        restores.push(async () => {
            const cur = await provider.GetEntityObject<MJAIBridgeAgentIdentityEntity>(
                'MJ: AI Bridge Agent Identities',
                adminUser
            );
            if (!(await cur.Load(savedId))) {
                return;
            }
            if (!existed) {
                await assertEntityDeleted(cur, `MJ: AI Bridge Agent Identities (${savedId})`);
            } else if (prev) {
                cur.AgentID = prev.AgentID;
                cur.UserID = prev.UserID;
                cur.ProviderID = prev.ProviderID;
                cur.IsActive = prev.IsActive;
                await assertEntitySaved(cur, `MJ: AI Bridge Agent Identities restore (${savedId})`);
            }
        });
    }
    return async () => {
        for (const fn of restores.reverse()) {
            await fn();
        }
    };
}

async function seedStrategicPlanNotes(
    provider: DatabaseProviderBase,
    adminUser: UserInfo,
    agentId: string,
    ceoUserId: string,
    runMarker: string
): Promise<string | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const ntRes = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: AI Agent Note Types',
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        adminUser
    );
    if (!ntRes.Success) {
        throw new Error(`Failed querying MJ: AI Agent Note Types: ${ntRes.ErrorMessage}`);
    }
    const noteTypeId = ntRes.Results[0]?.ID ?? null;
    if (!noteTypeId) {
        return null;
    }
    const note = await provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', adminUser);
    note.NewRecord();
    note.AgentID = agentId;
    note.UserID = ceoUserId;
    note.Type = 'Context';
    note.AgentNoteTypeID = noteTypeId;
    note.Note = [
        `Q2 Strategic Plan (${runMarker}):`,
        '1. Launch Enterprise Self-Serve Onboarding (Target: Day 18, Owner: Sarah Chen, 45% target effort share)',
        '2. Expand into the US Association Market Vertical (Target: Day 21, Owner: Marcus Vance, 30% target effort share)',
        '3. Cut Customer Onboarding Time-to-Value by 40% (Target: Day 21, Owner: Priya Nair / David Morales, 25% target effort share)',
    ].join('\n');
    if (!(await note.Save())) {
        throw new Error(
            `Failed saving strategic plan AI Agent Note: ${note.LatestResult?.CompleteMessage ?? 'unknown'}`
        );
    }
    return note.ID;
}

async function ensureWorkSurfaceTypesEnabled(
    provider: DatabaseProviderBase,
    adminUser: UserInfo
): Promise<{
    surfaceTypes: Record<'MicrosoftMail' | 'MicrosoftCalendar' | 'TeamsChat' | 'Slack', MJWorkSurfaceTypeEntity>;
    restore: () => Promise<void>;
}> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJWorkSurfaceTypeEntity>(
        {
            EntityName: WORK_SURFACE_TYPE_ENTITY_NAME,
            ExtraFilter: "Code IN ('MicrosoftMail','MicrosoftCalendar','TeamsChat','Slack')",
            ResultType: 'entity_object',
            BypassCache: true,
        },
        adminUser
    );
    if (!res.Success) {
        throw new Error(`Failed loading MJ: Work Surface Types: ${res.ErrorMessage}`);
    }
    const map: Partial<Record<'MicrosoftMail' | 'MicrosoftCalendar' | 'TeamsChat' | 'Slack', MJWorkSurfaceTypeEntity>> = {};
    const changed: Array<{ id: string; prevOrg: boolean; prevActive: boolean }> = [];
    for (const row of res.Results) {
        if (!row.IsEnabledForOrg || !row.IsActive) {
            changed.push({ id: row.ID, prevOrg: Boolean(row.IsEnabledForOrg), prevActive: Boolean(row.IsActive) });
            row.IsEnabledForOrg = true;
            row.IsActive = true;
            if (!(await row.Save())) {
                throw new Error(
                    `Failed enabling Work Surface Type ${row.Code}: ${row.LatestResult?.CompleteMessage ?? 'unknown'}`
                );
            }
        }
        const code = row.Code as 'MicrosoftMail' | 'MicrosoftCalendar' | 'TeamsChat' | 'Slack';
        map[code] = row;
    }
    if (!map.MicrosoftMail || !map.MicrosoftCalendar || !map.TeamsChat || !map.Slack) {
        throw new Error('Expected built-in Work Surface Types (MicrosoftMail, MicrosoftCalendar, TeamsChat, Slack) were not all found.');
    }
    const restore = async (): Promise<void> => {
        for (const item of changed) {
            const cur = await provider.GetEntityObject<MJWorkSurfaceTypeEntity>(
                WORK_SURFACE_TYPE_ENTITY_NAME,
                adminUser
            );
            if (await cur.Load(item.id)) {
                cur.IsEnabledForOrg = item.prevOrg;
                cur.IsActive = item.prevActive;
                await assertEntitySaved(cur, `MJ: Work Surface Types restore (${item.id})`);
            }
        }
    };
    return {
        surfaceTypes: {
            MicrosoftMail: map.MicrosoftMail,
            MicrosoftCalendar: map.MicrosoftCalendar,
            TeamsChat: map.TeamsChat,
            Slack: map.Slack,
        },
        restore,
    };
}

async function ensureMockConnectedAccounts(
    provider: DatabaseProviderBase,
    adminUser: UserInfo,
    ceoUserId: string
): Promise<{
    oauthResolver: ScenarioMockOAuthResolver;
    connectedAccountIds: Record<string, string>;
    restore: () => Promise<void>;
}> {
    const resolver = new ScenarioMockOAuthResolver();
    const connectedAccountIds: Record<string, string> = {};
    const providersNeeded: Array<MJUserConnectedAccountEntity['Provider']> = ['Microsoft 365', 'Slack'];
    const rv = RunView.FromMetadataProvider(provider);
    const restores: Array<() => Promise<void>> = [];

    for (const acctProvider of providersNeeded) {
        const res = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: 'MJ: User Connected Accounts',
                ExtraFilter: `UserID='${EscapeSQLString(ceoUserId)}' AND Provider='${EscapeSQLString(acctProvider)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            adminUser
        );
        if (!res.Success) {
            throw new Error(`Failed querying User Connected Accounts (${acctProvider}): ${res.ErrorMessage}`);
        }
        let acct = res.Results[0] ?? null;
        const existed = acct !== null;
        const prevStatus = acct?.Status ?? null;
        if (!acct) {
            acct = await provider.GetEntityObject<MJUserConnectedAccountEntity>(
                'MJ: User Connected Accounts',
                adminUser
            );
            acct.NewRecord();
            acct.UserID = ceoUserId;
            acct.Provider = acctProvider;
            acct.ExternalAccountID = `scenario-${acctProvider.toLowerCase().replace(/\s+/g, '-')}-alex`;
            acct.DisplayName = `Alex Mercer (${acctProvider} Scenario Mock)`;
        }
        acct.Status = 'Connected';
        if (!(await acct.Save())) {
            throw new Error(
                `Failed saving connected account (${acctProvider}): ${acct.LatestResult?.CompleteMessage ?? 'unknown'}`
            );
        }
        const savedId = acct.ID;
        restores.push(async () => {
            const cur = await provider.GetEntityObject<MJUserConnectedAccountEntity>(
                'MJ: User Connected Accounts',
                adminUser
            );
            if (!(await cur.Load(savedId))) {
                return;
            }
            if (!existed) {
                await assertEntityDeleted(cur, `MJ: User Connected Accounts (${savedId})`);
            } else if (prevStatus) {
                cur.Status = prevStatus;
                await assertEntitySaved(cur, `MJ: User Connected Accounts restore (${savedId})`);
            }
        });
        resolver.RegisterConnectedAccount(acctProvider, acct);
        connectedAccountIds[acctProvider.toLowerCase()] = acct.ID;
    }
    return {
        oauthResolver: resolver,
        connectedAccountIds,
        restore: async () => {
            for (const fn of restores.reverse()) {
                await fn();
            }
        },
    };
}

async function ensureCeoWorkSurfacePreferences(
    provider: DatabaseProviderBase,
    ceoUser: UserInfo,
    systemUser: UserInfo,
    surfaceTypes: Record<'MicrosoftMail' | 'MicrosoftCalendar' | 'TeamsChat' | 'Slack', MJWorkSurfaceTypeEntity>,
    connectedAccountIds: Readonly<Record<string, string>>
): Promise<{
    preferences: Record<'MicrosoftMail' | 'MicrosoftCalendar' | 'TeamsChat' | 'Slack', MJUserWorkSurfacePreferenceEntity>;
    restore: () => Promise<void>;
}> {
    const rv = RunView.FromMetadataProvider(provider);
    const configs: Array<{
        key: 'MicrosoftMail' | 'MicrosoftCalendar' | 'TeamsChat' | 'Slack';
        selectedChannels: ReadonlyArray<{ id: string; name: string }> | null;
        includeDms: boolean;
    }> = [
        { key: 'MicrosoftMail', selectedChannels: null, includeDms: false },
        { key: 'MicrosoftCalendar', selectedChannels: null, includeDms: false },
        { key: 'TeamsChat', selectedChannels: CEO_FOLLOWED_TEAMS_CHANNELS, includeDms: false },
        { key: 'Slack', selectedChannels: CEO_FOLLOWED_SLACK_CHANNELS, includeDms: false },
    ];

    const out: Partial<
        Record<'MicrosoftMail' | 'MicrosoftCalendar' | 'TeamsChat' | 'Slack', MJUserWorkSurfacePreferenceEntity>
    > = {};
    const restores: Array<() => Promise<void>> = [];

    for (const cfg of configs) {
        const st = surfaceTypes[cfg.key];
        const res = await rv.RunView<MJUserWorkSurfacePreferenceEntity>(
            {
                EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                ExtraFilter: `UserID='${EscapeSQLString(ceoUser.ID)}' AND WorkSurfaceTypeID='${EscapeSQLString(st.ID)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            systemUser
        );
        if (!res.Success) {
            throw new Error(`Failed querying work surface preferences (${cfg.key}): ${res.ErrorMessage}`);
        }
        let pref = res.Results[0] ?? null;
        const existed = pref !== null;
        const prev = pref
            ? {
                  IsEnabled: pref.IsEnabled,
                  IncludeDirectMessages: pref.IncludeDirectMessages,
                  SelectedChannelsJSON: pref.SelectedChannelsJSON,
                  DailyCostCapUSD: pref.DailyCostCapUSD,
                  UserConnectedAccountID: pref.UserConnectedAccountID,
              }
            : null;
        if (!pref) {
            pref = await provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
                USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                systemUser
            );
            pref.NewRecord();
            pref.UserID = ceoUser.ID;
            pref.WorkSurfaceTypeID = st.ID;
        }
        const providerKey = (st.ConnectedAccountProvider ?? '').trim().toLowerCase();
        if (providerKey && connectedAccountIds[providerKey]) {
            pref.UserConnectedAccountID = connectedAccountIds[providerKey];
        }
        pref.IsEnabled = true;
        pref.IncludeDirectMessages = cfg.includeDms;
        pref.SelectedChannelsJSON = cfg.selectedChannels ? JSON.stringify(cfg.selectedChannels) : null;
        pref.DailyCostCapUSD = 5.0;
        if (!(await pref.Save())) {
            throw new Error(
                `Failed saving work surface preference (${cfg.key}): ${pref.LatestResult?.CompleteMessage ?? 'unknown'}`
            );
        }
        const savedId = pref.ID;
        restores.push(async () => {
            const cur = await provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
                USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                systemUser
            );
            if (!(await cur.Load(savedId))) {
                return;
            }
            if (!existed) {
                await assertEntityDeleted(cur, `MJ: User Work Surface Preferences (${savedId})`);
            } else if (prev) {
                cur.IsEnabled = prev.IsEnabled;
                cur.IncludeDirectMessages = prev.IncludeDirectMessages;
                cur.SelectedChannelsJSON = prev.SelectedChannelsJSON;
                cur.DailyCostCapUSD = prev.DailyCostCapUSD;
                cur.UserConnectedAccountID = prev.UserConnectedAccountID;
                await assertEntitySaved(cur, `MJ: User Work Surface Preferences restore (${savedId})`);
            }
        });
        out[cfg.key] = pref;
    }

    return {
        preferences: {
            MicrosoftMail: out.MicrosoftMail!,
            MicrosoftCalendar: out.MicrosoftCalendar!,
            TeamsChat: out.TeamsChat!,
            Slack: out.Slack!,
        },
        restore: async () => {
            for (const fn of restores.reverse()) {
                await fn();
            }
        },
    };
}

async function loadUserWorkActivities(
    provider: DatabaseProviderBase,
    user: UserInfo,
    sinceIso: string
): Promise<MJWorkActivityEntity[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJWorkActivityEntity>(
        {
            EntityName: WORK_ACTIVITY_ENTITY_NAME,
            ExtraFilter: `OwnerUserID='${EscapeSQLString(user.ID)}' AND __mj_CreatedAt >= '${EscapeSQLString(sinceIso)}'`,
            OrderBy: 'OccurredAt ASC',
            ResultType: 'entity_object',
            BypassCache: true,
        },
        user
    );
    if (!res.Success) {
        throw new Error(`Failed loading ${WORK_ACTIVITY_ENTITY_NAME} for ${user.Email}: ${res.ErrorMessage}`);
    }
    return res.Results;
}

function findLeakedCanaries(
    activities: readonly MJWorkActivityEntity[],
    canaries: readonly string[]
): string[] {
    const leaked: string[] = [];
    for (const act of activities) {
        const persistedSurface = [
            act.SubjectOrTitle ?? '',
            act.Summary ?? '',
            act.ParticipantsJSON ?? '',
            act.ExternalItemKey ?? '',
            act.ExternalThreadKey ?? '',
            act.ChannelOrFolderKey ?? '',
            act.DeepLinkURL ?? '',
            act.SensitivityLabel ?? '',
        ].join(' ');
        for (const canary of canaries) {
            if (persistedSurface.includes(canary)) {
                leaked.push(`${act.ExternalItemKey}:${canary}`);
            }
        }
    }
    return leaked;
}

async function loadHomeThreadDetails(
    provider: DatabaseProviderBase,
    user: UserInfo,
    conversationId: string
): Promise<MJConversationDetailEntity[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJConversationDetailEntity>(
        {
            EntityName: 'MJ: Conversation Details',
            ExtraFilter: `ConversationID='${EscapeSQLString(conversationId)}'`,
            OrderBy: 'Sequence ASC',
            ResultType: 'entity_object',
            BypassCache: true,
        },
        user
    );
    if (!res.Success) {
        throw new Error(`Failed loading MJ: Conversation Details (${conversationId}): ${res.ErrorMessage}`);
    }
    return res.Results;
}

async function loadTaskPercentComplete(
    provider: DatabaseProviderBase,
    user: UserInfo,
    entityName: string,
    taskId: string
): Promise<number | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ PercentComplete: number | null }>(
        {
            EntityName: entityName,
            ExtraFilter: `ID='${EscapeSQLString(taskId)}'`,
            Fields: ['PercentComplete'],
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        user
    );
    if (!res.Success) {
        throw new Error(`Failed loading PercentComplete from ${entityName} (${taskId}): ${res.ErrorMessage}`);
    }
    return res.Results.length > 0 ? res.Results[0].PercentComplete : null;
}

async function runCoreAction(
    actionName: string,
    params: ActionParam[],
    user: UserInfo
): Promise<RunActionOutcome> {
    const action = ActionEngineServer.Instance.Actions.find(
        (a) => a.Name === actionName && a.Status === 'Active'
    );
    if (!action) {
        return {
            success: false,
            resultCode: 'ACTION_NOT_FOUND',
            message: `Core action "${actionName}" is not active.`,
            params,
        };
    }
    const runParams: RunActionParams = {
        Action: action,
        ContextUser: user,
        Params: params,
        SkipActionLog: false,
        Filters: [],
    };
    const res = await ActionEngineServer.Instance.RunAction(runParams);
    return {
        success: res.Success,
        resultCode: res.Result?.ResultCode ?? '',
        message: res.Message ?? '',
        params: res.Params ?? [],
    };
}

function getParamString(params: readonly ActionParam[], name: string): string | null {
    const found = params.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
    if (found?.Value == null) {
        return null;
    }
    const str = String(found.Value).trim();
    return str.length > 0 ? str : null;
}

async function seedInboundEmailCommunicationLog(
    provider: DatabaseProviderBase,
    adminUser: UserInfo,
    email: {
        id: string;
        fromEmail: string;
        toEmail: string;
        subject: string;
        rawBody: string;
    }
): Promise<string> {
    const rv = RunView.FromMetadataProvider(provider);
    const msgTypeRes = await rv.RunView<{ ID: string; CommunicationProviderID: string }>(
        {
            EntityName: 'MJ: Communication Provider Message Types',
            ExtraFilter: `CommunicationBaseMessageTypeID='${EscapeSQLString(COMMUNICATION_BASE_MESSAGE_TYPE_IDS.EMAIL)}'`,
            Fields: ['ID', 'CommunicationProviderID'],
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        adminUser
    );
    if (!msgTypeRes.Success) {
        throw new Error(
            `Failed querying Email Communication Provider Message Type: ${msgTypeRes.ErrorMessage}`
        );
    }
    const pair = msgTypeRes.Results[0] ?? null;
    if (!pair) {
        throw new Error(
            'No Email Communication Provider Message Type (CommunicationBaseMessageTypeID=Email) found in MJ: Communication Provider Message Types.'
        );
    }
    const providerId = pair.CommunicationProviderID;
    const providerMessageTypeId = pair.ID;

    const log = await provider.GetEntityObject<MJCommunicationLogEntity>(
        'MJ: Communication Logs',
        adminUser
    );
    log.NewRecord();
    log.CommunicationProviderID = providerId;
    log.CommunicationProviderMessageTypeID = providerMessageTypeId;
    log.Direction = 'Receiving';
    log.Status = 'Complete';
    log.MessageDate = new Date();
    log.MessageContent = JSON.stringify({
        Channel: 'Email',
        ProviderKey: LOCAL_JSON_COMMUNICATION_PROVIDER_NAME,
        From: email.fromEmail,
        To: email.toEmail,
        Subject: email.subject,
        Body: email.rawBody,
        ThreadKey: `thread-${email.id}`,
    });
    if (!(await log.Save())) {
        throw new Error(
            `Failed saving inbound Communication Log: ${log.LatestResult?.CompleteMessage ?? 'unknown'}`
        );
    }
    return log.ID;
}

async function verifyNonCeoRlsIsolation(params: {
    provider: DatabaseProviderBase;
    ceoUser: UserInfo;
    nonCeoUser: UserInfo;
    homeConversationId: string;
    privateTranscriptId: string;
    sharedDay1BizAppsMeetingId: string | null;
    bizAppsMeetingId: string | null;
    bizAppsPrivateNoteId: string | null;
    tasksAdapter: ScenarioTasksAndMeetingsAdapter;
}): Promise<{ allIsolated: boolean; summary: string }> {
    const rv = RunView.FromMetadataProvider(params.provider);
    const failures: string[] = [];

    const runCheckedCount = async <T>(
        label: string,
        entityName: string,
        extraFilter: string,
        caller: UserInfo
    ): Promise<number> => {
        const res = await rv.RunView<T>(
            {
                EntityName: entityName,
                ExtraFilter: extraFilter,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            caller
        );
        if (!res.Success) {
            failures.push(`${label}(${caller.Email}) RunView failed: ${res.ErrorMessage ?? 'unknown'}`);
            return -1;
        }
        return res.Results.length;
    };

    const convFilter = `ID='${EscapeSQLString(params.homeConversationId)}'`;
    const detFilter = `ConversationID='${EscapeSQLString(params.homeConversationId)}'`;
    const waFilter = `OwnerUserID='${EscapeSQLString(params.ceoUser.ID)}'`;
    const trFilter = `ID='${EscapeSQLString(params.privateTranscriptId)}'`;

    // Positive controls as CEO (owner MUST see every single private resource)
    const ceoHomeConv = await runCheckedCount<MJConversationEntity>('CEO:HomeConv', 'MJ: Conversations', convFilter, params.ceoUser);
    const ceoHomeDetails = await runCheckedCount<MJConversationDetailEntity>('CEO:HomeDetails', 'MJ: Conversation Details', detFilter, params.ceoUser);
    const ceoWorkActivities = await runCheckedCount<MJWorkActivityEntity>('CEO:WorkActivities', WORK_ACTIVITY_ENTITY_NAME, waFilter, params.ceoUser);
    const ceoPrivateTranscript = await runCheckedCount<MJTranscriptEntity>('CEO:PrivateTranscript', 'MJ: Transcripts', trFilter, params.ceoUser);

    // Negative isolation probes as non-CEO Taylor Brooks (UI role: RunView MUST succeed AND return 0 rows!)
    const nonCeoHomeConv = await runCheckedCount<MJConversationEntity>('NonCEO:HomeConv', 'MJ: Conversations', convFilter, params.nonCeoUser);
    const nonCeoHomeDetails = await runCheckedCount<MJConversationDetailEntity>('NonCEO:HomeDetails', 'MJ: Conversation Details', detFilter, params.nonCeoUser);
    const nonCeoWorkActivities = await runCheckedCount<MJWorkActivityEntity>('NonCEO:WorkActivities', WORK_ACTIVITY_ENTITY_NAME, waFilter, params.nonCeoUser);
    const nonCeoPrivateTranscript = await runCheckedCount<MJTranscriptEntity>('NonCEO:PrivateTranscript', 'MJ: Transcripts', trFilter, params.nonCeoUser);

    // Optional BizApps Tasks Private vs Shared Meeting Notes (positive control as CEO + isolation as Taylor Brooks)
    let ceoPrivateNote = 0;
    let nonCeoPrivateNote = 0;
    let ceoSharedDay1Note = 0;
    let nonCeoSharedDay1Note = 0;
    const bizAppsChecked = Boolean(params.bizAppsMeetingId && params.bizAppsPrivateNoteId);
    if (params.bizAppsMeetingId && params.bizAppsPrivateNoteId) {
        const ceoNotesRes = await params.tasksAdapter.QueryBizAppsMeetingNotesAsUser(
            params.bizAppsMeetingId,
            params.ceoUser
        );
        if (!ceoNotesRes.success) {
            failures.push(`CEO:PrivateNote RunView failed: ${ceoNotesRes.errorMessage}`);
        } else {
            ceoPrivateNote = ceoNotesRes.rows.filter((n) =>
                UUIDsEqual(n.ID, params.bizAppsPrivateNoteId)
            ).length;
        }

        const taylorNotesRes = await params.tasksAdapter.QueryBizAppsMeetingNotesAsUser(
            params.bizAppsMeetingId,
            params.nonCeoUser
        );
        if (!taylorNotesRes.success) {
            failures.push(`NonCEO:PrivateNote RunView failed: ${taylorNotesRes.errorMessage}`);
        } else {
            nonCeoPrivateNote = taylorNotesRes.rows.filter((n) =>
                UUIDsEqual(n.ID, params.bizAppsPrivateNoteId)
            ).length;
        }
    }

    if (params.sharedDay1BizAppsMeetingId) {
        const ceoDay1Notes = await params.tasksAdapter.QueryBizAppsMeetingNotesAsUser(
            params.sharedDay1BizAppsMeetingId,
            params.ceoUser
        );
        if (!ceoDay1Notes.success) {
            failures.push(`CEO:SharedDay1Note RunView failed: ${ceoDay1Notes.errorMessage}`);
        } else {
            ceoSharedDay1Note = ceoDay1Notes.rows.filter((n) => n.Scope === 'Shared').length;
        }

        const taylorDay1Notes = await params.tasksAdapter.QueryBizAppsMeetingNotesAsUser(
            params.sharedDay1BizAppsMeetingId,
            params.nonCeoUser
        );
        if (!taylorDay1Notes.success) {
            failures.push(`NonCEO:SharedDay1Note RunView failed: ${taylorDay1Notes.errorMessage}`);
        } else {
            nonCeoSharedDay1Note = taylorDay1Notes.rows.filter((n) => n.Scope === 'Shared').length;
        }
    }

    const positiveControlPassed =
        ceoHomeConv >= 1 &&
        ceoHomeDetails >= 1 &&
        ceoWorkActivities >= 1 &&
        ceoPrivateTranscript >= 1 &&
        (!bizAppsChecked || ceoPrivateNote >= 1) &&
        (!params.sharedDay1BizAppsMeetingId || ceoSharedDay1Note >= 1);

    const isolationPassed =
        nonCeoHomeConv === 0 &&
        nonCeoHomeDetails === 0 &&
        nonCeoWorkActivities === 0 &&
        nonCeoPrivateTranscript === 0 &&
        nonCeoPrivateNote === 0;

    const allIsolated = failures.length === 0 && positiveControlPassed && isolationPassed;
    const summary = [
        `PositiveControl(CEO): HomeConv=${ceoHomeConv}, HomeDetails=${ceoHomeDetails}, WorkActivities=${ceoWorkActivities}, PrivateTranscript=${ceoPrivateTranscript}, PrivateNote=${ceoPrivateNote}, Day1SharedNote=${ceoSharedDay1Note}`,
        `Isolation(TaylorBrooks): HomeConv=${nonCeoHomeConv}, HomeDetails=${nonCeoHomeDetails}, WorkActivities=${nonCeoWorkActivities}, PrivateTranscript=${nonCeoPrivateTranscript}, PrivateNote=${nonCeoPrivateNote}, Day1SharedNote=${nonCeoSharedDay1Note}`,
        failures.length > 0 ? `QueryErrors=[${failures.join('; ')}]` : 'QueryErrors=0',
    ].join(' | ');
    return { allIsolated, summary };
}

async function runScenarioTeardown(params: {
    provider: DatabaseProviderBase;
    adminUser: UserInfo;
    ceoUser: UserInfo | null;
    homeConversationId: string | null;
    homeConversationCreatedByScenario: boolean;
    scenarioStartIso: string;
    tasksAdapter: ScenarioTasksAndMeetingsAdapter | null;
    createdScenarioRecordRefs: ReadonlyArray<{ entityName: string; id: string }>;
    cleanupCallbacks: ReadonlyArray<() => Promise<void>>;
}): Promise<string[]> {
    const errors: string[] = [];
    const rv = RunView.FromMetadataProvider(params.provider);

    // 1. Delete Work Activities created for CEO during this scenario run
    if (params.ceoUser) {
        try {
            const waRes = await rv.RunView<MJWorkActivityEntity>(
                {
                    EntityName: WORK_ACTIVITY_ENTITY_NAME,
                    ExtraFilter: `OwnerUserID='${EscapeSQLString(params.ceoUser.ID)}' AND __mj_CreatedAt >= '${EscapeSQLString(params.scenarioStartIso)}'`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                params.adminUser
            );
            if (!waRes.Success) {
                errors.push(`Query ${WORK_ACTIVITY_ENTITY_NAME} for teardown failed: ${waRes.ErrorMessage}`);
            } else {
                for (const act of waRes.Results) {
                    try {
                        await assertEntityDeleted(act, `${WORK_ACTIVITY_ENTITY_NAME} (${act.ID})`);
                    } catch (err) {
                        errors.push(String(err));
                    }
                }
            }
        } catch (err) {
            errors.push(`Step 1 (WorkActivities cleanup): ${String(err)}`);
        }
    }

    // 2. Delete Home Thread details added during this scenario run
    if (params.homeConversationId && params.ceoUser) {
        try {
            const detRes = await rv.RunView<MJConversationDetailEntity>(
                {
                    EntityName: 'MJ: Conversation Details',
                    ExtraFilter: `ConversationID='${EscapeSQLString(params.homeConversationId)}' AND __mj_CreatedAt >= '${EscapeSQLString(params.scenarioStartIso)}'`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                params.ceoUser
            );
            if (!detRes.Success) {
                errors.push(`Query MJ: Conversation Details for teardown failed: ${detRes.ErrorMessage}`);
            } else {
                for (const det of detRes.Results) {
                    try {
                        await assertEntityDeleted(det, `MJ: Conversation Details (${det.ID})`);
                    } catch (err) {
                        errors.push(String(err));
                    }
                }
            }
        } catch (err) {
            errors.push(`Step 2 (HomeThread details cleanup): ${String(err)}`);
        }
    }

    // 3. Delete explicitly tracked scenario records in reverse order
    for (const ref of [...params.createdScenarioRecordRefs].reverse()) {
        try {
            const ent = await params.provider.GetEntityObject<BaseEntity>(ref.entityName, params.adminUser);
            if (await ent.InnerLoad(CompositeKey.FromID(ref.id))) {
                await assertEntityDeleted(ent, `${ref.entityName} (${ref.id})`);
            }
        } catch (err) {
            errors.push(`Step 3 (${ref.entityName} ${ref.id}): ${String(err)}`);
        }
    }

    // 4. Clean up all tasks, transcripts, meetings, notes, and decisions created by the adapter
    if (params.tasksAdapter) {
        try {
            const adapterErrors = await params.tasksAdapter.CleanupCreatedRecords();
            errors.push(...adapterErrors);
        } catch (err) {
            errors.push(`Step 4 (Adapter cleanup): ${String(err)}`);
        }
    }

    // 5. Restore mutated org/user policies, surface types, bridge identities, preferences, and scenario users
    for (const cb of [...params.cleanupCallbacks].reverse()) {
        try {
            await cb();
        } catch (err) {
            errors.push(`Step 5 (State restore): ${String(err)}`);
        }
    }

    // 6. Delete newly-created Home Conversation after policy reference has been restored
    if (params.homeConversationCreatedByScenario && params.homeConversationId && params.ceoUser) {
        try {
            const conv = await params.provider.GetEntityObject<MJConversationEntity>(
                'MJ: Conversations',
                params.ceoUser
            );
            if (await conv.Load(params.homeConversationId)) {
                await assertEntityDeleted(conv, `MJ: Conversations (${params.homeConversationId})`);
            }
        } catch (err) {
            errors.push(`Step 6 (Home Conversation cleanup): ${String(err)}`);
        }
    }

    return errors;
}

async function postUserSmsTurnToHomeThread(params: {
    provider: DatabaseProviderBase;
    ownerUser: UserInfo;
    homeConversationId: string;
    message: string;
}): Promise<string> {
    const detail = await params.provider.GetEntityObject<MJConversationDetailEntityExtended>(
        'MJ: Conversation Details',
        params.ownerUser
    );
    detail.NewRecord();
    detail.MarkServerProvenance();
    detail.ConversationID = params.homeConversationId;
    detail.UserID = params.ownerUser.ID;
    detail.Role = 'User';
    detail.SourceTypeID = BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.SMS;
    detail.Message = params.message;
    detail.Status = 'Complete';
    if (!(await detail.Save())) {
        throw new Error(
            `Failed saving SMS turn to Home Thread: ${detail.LatestResult?.CompleteMessage ?? 'unknown'}`
        );
    }
    return detail.ID;
}

async function runLiveAgentTurnAndPostToHomeThread(params: {
    provider: DatabaseProviderBase;
    agent: NonNullable<(typeof AIEngine.Instance.Agents)[number]>;
    ownerUser: UserInfo;
    homeConversationId: string;
    day: number;
    stepName: string;
    prompt: string;
    sourceTypeId: string;
}): Promise<{
    success: boolean;
    responseText: string;
    record: ScenarioLlmExecutionRecord;
}> {
    const startMs = Date.now();
    const runner = new AgentRunner();
    const runResult = await runner.RunAgent({
        agent: params.agent,
        conversationMessages: [{ role: 'user', content: params.prompt }],
        contextUser: params.ownerUser,
        conversationId: params.homeConversationId,
    });
    const durationMs = Date.now() - startMs;

    const responseText = String(
        runResult.agentRun?.Message ??
            (typeof runResult.payload === 'string'
                ? runResult.payload
                : runResult.payload
                  ? JSON.stringify(runResult.payload)
                  : '')
    ).trim();

    const agentRunId = runResult.agentRun?.ID ?? null;
    const { models, costUSD } = agentRunId
        ? await collectModelsAndCostForAgentRun(params.provider, params.ownerUser, agentRunId)
        : { models: [], costUSD: Number(runResult.agentRun?.TotalCost ?? 0) };
    const effectiveCost = Math.max(costUSD, Number(runResult.agentRun?.TotalCost ?? 0));

    // Persist the AI response turn cleanly into the CEO's durable Home Thread with server provenance
    if (responseText.length > 0) {
        const detail = await params.provider.GetEntityObject<MJConversationDetailEntityExtended>(
            'MJ: Conversation Details',
            params.ownerUser
        );
        detail.NewRecord();
        detail.MarkServerAuthoredReply();
        detail.ConversationID = params.homeConversationId;
        detail.UserID = params.ownerUser.ID;
        detail.AgentID = params.agent.ID;
        detail.Role = 'AI';
        detail.SourceTypeID = params.sourceTypeId;
        detail.Message = responseText;
        detail.Status = 'Complete';
        if (!(await detail.Save())) {
            throw new Error(
                `Failed saving AI turn to Home Thread: ${detail.LatestResult?.CompleteMessage ?? 'unknown'}`
            );
        }
    }

    return {
        success: Boolean(runResult.success) && responseText.length > 0,
        responseText,
        record: {
            day: params.day,
            stepName: params.stepName,
            agentName: params.agent.Name ?? CHIEF_OF_STAFF_AGENT_NAME,
            agentRunId,
            modelNames: models,
            totalCostUSD: Number(effectiveCost.toFixed(4)),
            durationMs,
            outputExcerpt: responseText.slice(0, 600),
        },
    };
}

interface AgentRunStepRefRow {
    StepType: string | null;
    TargetLogID: string | null;
}

async function collectModelsAndCostForAgentRun(
    provider: DatabaseProviderBase,
    user: UserInfo,
    agentRunId: string
): Promise<{ models: string[]; costUSD: number }> {
    const rv = RunView.FromMetadataProvider(provider);
    const modelSet = new Set<string>();
    let totalCost = 0;

    const visitRun = async (runId: string): Promise<void> => {
        const stepRes = await rv.RunView<AgentRunStepRefRow>(
            {
                EntityName: 'MJ: AI Agent Run Steps',
                ExtraFilter: `AgentRunID='${EscapeSQLString(runId)}'`,
                Fields: ['StepType', 'TargetLogID'],
                MaxRows: MAX_PROMPT_RUNS_PER_AGENT_RUN,
                ResultType: 'simple',
                BypassCache: true,
            },
            user
        );
        if (!stepRes.Success) {
            throw new Error(`Failed querying MJ: AI Agent Run Steps for ${runId}: ${stepRes.ErrorMessage}`);
        }
        const promptIds: string[] = [];
        const childRunIds: string[] = [];
        for (const step of stepRes.Results) {
            if (!step.TargetLogID) {
                continue;
            }
            if (step.StepType === 'Prompt') {
                promptIds.push(step.TargetLogID);
            } else if (step.StepType === 'Sub-Agent') {
                childRunIds.push(step.TargetLogID);
            }
        }
        if (promptIds.length > 0) {
            const inList = promptIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const promptRes = await rv.RunView<PromptRunCostRow>(
                {
                    EntityName: 'MJ: AI Prompt Runs',
                    ExtraFilter: `ID IN (${inList})`,
                    Fields: ['Model', 'TotalCost'],
                    MaxRows: MAX_PROMPT_RUNS_PER_AGENT_RUN,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                user
            );
            if (!promptRes.Success) {
                throw new Error(`Failed querying MJ: AI Prompt Runs for ${runId}: ${promptRes.ErrorMessage}`);
            }
            for (const row of promptRes.Results) {
                if (row.Model) {
                    modelSet.add(row.Model);
                }
                if (typeof row.TotalCost === 'number' && Number.isFinite(row.TotalCost)) {
                    totalCost += row.TotalCost;
                }
            }
        }
        for (const childId of childRunIds) {
            await visitRun(childId);
        }
    };

    await visitRun(agentRunId);
    return {
        models: Array.from(modelSet),
        costUSD: Number(totalCost.toFixed(4)),
    };
}
