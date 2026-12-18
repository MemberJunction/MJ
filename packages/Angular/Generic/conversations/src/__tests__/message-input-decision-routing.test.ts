/**
 * @fileoverview Decision routing at the component that applies it (`MessageInputComponent`),
 * with `RunDecision` mocked.
 *
 * The pure pieces (the questions, the thresholds, the timeout) are pinned in
 * decision-routing.test.ts. These pin the wiring: with `EnableDecisionRouting` off (the default)
 * there is no call and routing is unchanged; with it on, a confident answer routes the turn, and
 * anything else keeps continuity; a tagged message or a form response makes no call; and a
 * confident artifact answer reaches the agent's run as its payload source. Only agents in the
 * '@' list (the person's permission-filtered set) are ever offered.
 *
 * The component is built by Angular's own injector, with typed doubles for the services these
 * paths use. Agents, conversation rows and agent runs are real entity objects on a minimal
 * entity definition, and the '@' list's cache is stubbed. Nothing is cast.
 */
import '@angular/compiler'; // JIT support — the component import evaluates Angular decorators in vitest's node env
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { Injector } from '@angular/core';
import type { ChoiceAnswer, DecisionAnswer, LikelihoodAnswer } from '@memberjunction/ai';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
    ConversationUtility,
    DECISION_ROUTING_TIMEOUT_MS,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    ROUTING_NO_AGENT,
    type ExecuteAgentResult,
    type RoutingAgent
} from '@memberjunction/ai-core-plus';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import { MJAIAgentRunSchema, MJAIAgentSchema, MJConversationDetailEntity, MJConversationDetailSchema } from '@memberjunction/core-entities';
import type { RunDecisionParams, RunDecisionResult } from '@memberjunction/graphql-dataprovider';

import { MessageInputComponent } from '../lib/components/message/message-input.component';
import { ExpectedAgentID, type ChatSendProgress } from '../lib/components/message/send-progress';
import type { PendingAttachment } from '@memberjunction/ng-composer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import type { BeforeAgentTurnEventArgs } from '../lib/events/chat-events';
import type { AgentTurnHandler } from '../lib/models/agent-turn.model';
import { ActiveTasksService } from '../lib/services/active-tasks.service';
import { ConversationAgentService } from '../lib/services/conversation-agent.service';
import { ConversationAttachmentService } from '../lib/services/conversation-attachment.service';
import { ConversationBridgeService } from '../lib/services/conversation-bridge.service';
import { ConversationStreamingService } from '../lib/services/conversation-streaming.service';
import { DataCacheService } from '../lib/services/data-cache.service';
import { DialogService } from '../lib/services/dialog.service';
import { MentionAutocompleteService } from '../lib/services/mention-autocomplete.service';
import { MentionParserService } from '../lib/services/mention-parser.service';
import { RealtimeSessionService } from '../lib/services/realtime-session.service';
import { ToastService } from '../lib/services/toast.service';
import { PlanModePreference } from '../lib/utils/plan-mode-preference';
import type { MentionParseResult } from '../lib/models/conversation-state.model';

/**
 * A minimal entity definition with the named fields, so the fixtures below are real entity objects:
 * the ID is the primary key, and every other field can be set and reads back what was set.
 */
function entityInfo(name: string, fieldNames: readonly string[]): EntityInfo {
    const entityId = `entity-${name}`;
    return new EntityInfo({
        ID: entityId, Name: name, SchemaName: '__mj', BaseTable: name, BaseView: `vw${name}`,
        Fields: fieldNames.map((field, index) => ({
            ID: `${entityId}-${field}`, EntityID: entityId, Sequence: index + 1, Name: field, Entity: name,
            Type: field === 'ID' ? 'uniqueidentifier' : 'nvarchar', IsPrimaryKey: field === 'ID', AllowUpdateAPI: true,
        })),
    });
}

const AGENT_ENTITY = entityInfo('MJ: AI Agents', Object.keys(MJAIAgentSchema.shape));
const AGENT_RUN_ENTITY = entityInfo('MJ: AI Agent Runs', Object.keys(MJAIAgentRunSchema.shape));
const DETAIL_ENTITY = entityInfo('MJ: Conversation Details', Object.keys(MJConversationDetailSchema.shape));

/** The agent fields routing reads. */
type AgentFields = Pick<MJAIAgentEntityExtended, 'ID' | 'Name' | 'Description' | 'Status' | 'IsRestricted'>;

function agent(fields: AgentFields): MJAIAgentEntityExtended {
    const row = new MJAIAgentEntityExtended(AGENT_ENTITY);
    row.Hydrate(fields);
    return row;
}

const MANAGER = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Sage', Description: 'Routes each request.', Status: 'Active', IsRestricted: false });
const RESEARCH = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000002', Name: 'Research', Description: 'Finds sources.', Status: 'Active', IsRestricted: false });
const WRITER = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000003', Name: 'Writer', Description: 'Drafts documents.', Status: 'Active', IsRestricted: false });
/** Answered earlier in the conversation, and has since been disabled. */
const RETIRED = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000004', Name: 'Archivist', Description: 'Files old drafts.', Status: 'Disabled', IsRestricted: false });
/** Active, but restricted to system use. */
const INTERNAL = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000005', Name: 'Scheduler', Description: 'Runs scheduled jobs.', Status: 'Active', IsRestricted: true });
const AGENTS = [MANAGER, RESEARCH, WRITER, RETIRED, INTERNAL];
/**
 * The '@' list's agents for this person (`GetAvailableAgents`): the active, unrestricted ones,
 * all of which the person may run. Routing offers participants only from this set.
 */
const RUNNABLE = [MANAGER, RESEARCH, WRITER];

const VERSION = 'BBBBBBBB-0000-0000-0000-000000000001';
const PROMPT_RUN = 'EEEEEEEE-0000-0000-0000-000000000001';
const CREATED_AT = new Date('2026-09-01T10:00:00.000Z');

/** A conversation row that saves and loads without a database. */
class TestDetail extends MJConversationDetailEntity {
    public override async Save(): Promise<boolean> {
        return true;
    }

    public override async Load(): Promise<boolean> {
        return true;
    }
}

function detail(id: string, role: MJConversationDetailEntity['Role'], message = '', agentId: string | null = null): TestDetail {
    const row = new TestDetail(DETAIL_ENTITY);
    row.Hydrate({
        ID: id, ConversationID: 'conv-1', Role: role, Message: message, Status: 'Complete', AgentID: agentId,
        ParentID: null, HiddenToUser: false, __mj_CreatedAt: CREATED_AT,
    });
    return row;
}

function chatResult(runId: string): ExecuteAgentResult<Record<string, unknown>> {
    const agentRun = new MJAIAgentRunEntityExtended(AGENT_RUN_ENTITY);
    agentRun.Hydrate({ ID: runId, AgentID: null, FinalStep: 'Chat', Message: 'done' });
    return { success: true, agentRun, payload: {} };
}

function mentionsOf(...agents: RoutingAgent[]): MentionParseResult {
    const mentions = agents.map(a => ({ type: 'agent' as const, id: a.ID, name: a.Name ?? '' }));
    return { mentions, agentMention: mentions[0] ?? null, userMentions: [], entityMentions: [], skillMentions: [] };
}

const NO_MENTIONS = mentionsOf();

function choice(value: string, confidence: number): ChoiceAnswer {
    return { Kind: 'Choice', Value: value, Confidence: confidence, Probabilities: { [value]: confidence } };
}

function likelihood(probability: number): LikelihoodAnswer {
    return { Kind: 'Likelihood', Probability: probability };
}

/** A successful decision, answered by Jev at the version routing's thread-likelihood calibration was fitted on. */
function answered(answers: Record<string, DecisionAnswer>): RunDecisionResult {
    return { Success: true, Answers: answers, ModelName: 'Jev', ResolvedModel: 'typesafe/jev-1.13-20260917' };
}

/** The part of each service the routing paths call. */
type AgentServiceDouble = Pick<ConversationAgentService,
    'RunDecision' | 'FindAgentArtifacts' | 'FindArtifactVersionById' | 'ProcessMessage' | 'invokeSubAgent'
    | 'FindConfigurationPresetForAgent' | 'FindLatestAgentOutputVersion'>;
type DataCacheDouble = Pick<DataCacheService, 'createConversationDetail' | 'getConversationDetail'>;
type ActiveTasksDouble = Pick<ActiveTasksService, 'add' | 'remove' | 'getByConversationDetailId' | 'updateStatusByConversationDetailId'>;
type StreamingDouble = Pick<ConversationStreamingService, 'registerMessageCallback' | 'unregisterMessageCallback'>;

interface ServiceDoubles {
    agentService: AgentServiceDouble;
    dataCache: DataCacheDouble;
    activeTasks: ActiveTasksDouble;
    streaming: StreamingDouble;
}

/** The component's constructor parameters, in order. */
const COMPONENT_DEPS = [
    DialogService, ToastService, ConversationAgentService, DataCacheService, ActiveTasksService,
    ConversationStreamingService, MentionParserService, ConversationAttachmentService, ConversationBridgeService,
    RealtimeSessionService,
];

/** Builds the component through Angular's injector, with the doubles in place of the services. */
function buildComponent(doubles: ServiceDoubles): MessageInputComponent {
    const injector = Injector.create({
        providers: [
            { provide: ConversationAgentService, useValue: doubles.agentService },
            { provide: DataCacheService, useValue: doubles.dataCache },
            { provide: ActiveTasksService, useValue: doubles.activeTasks },
            { provide: ConversationStreamingService, useValue: doubles.streaming },
            // The routing paths never reach these.
            ...[DialogService, ToastService, MentionParserService, ConversationAttachmentService, ConversationBridgeService, RealtimeSessionService]
                .map(token => ({ provide: token, useValue: {} })),
            { provide: MessageInputComponent, deps: COMPONENT_DEPS },
        ],
    });
    return injector.get(MessageInputComponent);
}

interface Harness {
    component: MessageInputComponent;
    before: BeforeAgentTurnEventArgs[];
    runDecision: Mock<ConversationAgentService['RunDecision']>;
    findArtifacts: Mock<ConversationAgentService['FindAgentArtifacts']>;
    findVersion: Mock<ConversationAgentService['FindArtifactVersionById']>;
    findPreset: Mock<ConversationAgentService['FindConfigurationPresetForAgent']>;
    processMessage: Mock<ConversationAgentService['ProcessMessage']>;
    invokeSubAgent: Mock<ConversationAgentService['invokeSubAgent']>;
    set(values: Partial<MessageInputComponent>): void;
    route(message: MJConversationDetailEntity, mentions?: MentionParseResult): Promise<void>;
}

function buildHarness(): Harness {
    let nextId = 0;
    const runDecision = vi.fn<ConversationAgentService['RunDecision']>(async () => answered({}));
    const findArtifacts = vi.fn<ConversationAgentService['FindAgentArtifacts']>(async () => []);
    const findVersion = vi.fn<ConversationAgentService['FindArtifactVersionById']>(async versionId => ({
        artifactId: 'artifact-1', versionId, versionNumber: 1, payload: { title: 'Press kit' },
    }));
    const findPreset = vi.fn<ConversationAgentService['FindConfigurationPresetForAgent']>(async () => undefined);
    const processMessage = vi.fn<ConversationAgentService['ProcessMessage']>(async () => chatResult('run-manager'));
    const invokeSubAgent = vi.fn<ConversationAgentService['invokeSubAgent']>(async () => chatResult('run-agent'));

    const component = buildComponent({
        agentService: {
            RunDecision: runDecision,
            FindAgentArtifacts: findArtifacts,
            FindArtifactVersionById: findVersion,
            ProcessMessage: processMessage,
            invokeSubAgent,
            FindConfigurationPresetForAgent: findPreset,
            FindLatestAgentOutputVersion: vi.fn<ConversationAgentService['FindLatestAgentOutputVersion']>(async () => null),
        },
        dataCache: {
            createConversationDetail: vi.fn<DataCacheService['createConversationDetail']>(async () => detail(`row-${++nextId}`, 'AI')),
            getConversationDetail: vi.fn<DataCacheService['getConversationDetail']>(async () => null),
        },
        activeTasks: {
            add: vi.fn<ActiveTasksService['add']>(() => 'task-1'),
            remove: vi.fn<ActiveTasksService['remove']>(),
            getByConversationDetailId: vi.fn<ActiveTasksService['getByConversationDetailId']>(() => undefined),
            updateStatusByConversationDetailId: vi.fn<ActiveTasksService['updateStatusByConversationDetailId']>(() => true),
        },
        streaming: {
            registerMessageCallback: vi.fn<ConversationStreamingService['registerMessageCallback']>(),
            unregisterMessageCallback: vi.fn<ConversationStreamingService['unregisterMessageCallback']>(),
        },
    });
    Object.assign(component, {
        ConversationId: 'conv-1',
        ConversationName: 'Test',
        CurrentUser: Object.assign(new UserInfo(), { ID: 'user-1' }),
        ConverationManagerAgent: MANAGER,
    });

    const before: BeforeAgentTurnEventArgs[] = [];
    component.BeforeAgentTurn.subscribe(e => before.push(e));

    return {
        component, before, runDecision, findArtifacts, findVersion, findPreset, processMessage, invokeSubAgent,
        set: values => Object.assign(component, values),
        // routeMessage is private; element access reaches it with its real signature.
        route: (message, mentions = NO_MENTIONS) => component['routeMessage'](message, mentions, false),
    };
}

function userMessage(text = 'Now turn it into a press release'): TestDetail {
    return detail('user-msg-1', 'User', text);
}

function reply(from: RoutingAgent, id: string, text: string): TestDetail {
    return detail(id, 'AI', text, from.ID);
}

/** Research answered, then Writer: continuity is Writer. */
const TWO_AGENTS = () => [
    detail('u1', 'User', 'Find sources'),
    reply(RESEARCH, 'a1', 'Here are five sources.'),
    detail('u2', 'User', 'Draft a summary'),
    reply(WRITER, 'a2', 'Summary drafted.'),
];

/** A confident move away from Writer, to the given agent. */
function leavesTo(to: RoutingAgent, extra: Record<string, DecisionAnswer> = {}): RunDecisionResult {
    return answered({ route: choice(to.ID, 0.9), continues: likelihood(0.1), ...extra });
}

function routeOptionValues(params: RunDecisionParams): string[] {
    const route = params.Questions['route'];
    return route?.Kind === 'Choice' ? route.Options.map(o => o.Value) : [];
}

describe('MessageInputComponent — decision routing', () => {
    let h: Harness;

    beforeEach(() => {
        vi.spyOn(AIEngineBase.Instance, 'Agents', 'get').mockReturnValue(AGENTS);
        // The conversation-routing calibrations shipped on the Jev and LLM Decision AI models.
        vi.spyOn(AIEngineBase.Instance, 'GetDecisionCalibrations').mockImplementation((modelName: string) =>
            modelName === 'Jev'
                ? [{ Use: 'conversation-routing', Question: 'continues', ResolvedModel: 'typesafe/jev-1.13-20260917', A: 1.7757, B: -0.8385 }]
                : modelName === 'LLM Decision'
                    ? [{ Use: 'conversation-routing', Question: 'continues', ResolvedModel: 'GPT-OSS-120B', A: 1.6508, B: -0.3989 }]
                    : []
        );
        vi.spyOn(MentionAutocompleteService.Instance, 'GetAvailableAgents').mockReturnValue(RUNNABLE);
        vi.spyOn(PlanModePreference, 'IsEnabled').mockReturnValue(false);
        vi.spyOn(PlanModePreference, 'ClaimPendingNew').mockImplementation(() => undefined);
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        h = buildHarness();
        h.set({ ConversationHistory: TWO_AGENTS() });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    describe('background reply notifications', () => {
        const accepted = { ConversationDetailId: 'reply-1', CreatedAt: CREATED_AT };
        const notify = vi.fn<MJNotificationService['CreateRichNotification']>();
        const complete = vi.fn();
        let tasks: ActiveTasksService;
        let result: ExecuteAgentResult;

        beforeEach(() => {
            vi.useFakeTimers();
            tasks = new ActiveTasksService();
            notify.mockClear();
            complete.mockClear();
            const notifications: MJNotificationService = Object.create(MJNotificationService.prototype);
            notifications.CreateRichNotification = notify;
            vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(notifications);
            Object.assign(h.component, {
                activeTasks: tasks,
                bridge: { ActiveConversationID$: { value: 'elsewhere' } },
                engine: { Conversations: [] },
            });
            h.component.MessageComplete.subscribe(complete);
            vi.spyOn(TestDetail.prototype, 'IsSaved', 'get').mockReturnValue(true);
            vi.spyOn(TestDetail.prototype, 'LoadFromData').mockImplementation(async function (this: TestDetail, data) {
                this.Hydrate(data);
                return true;
            });
            vi.spyOn(TestDetail.prototype, 'Load').mockImplementation(async function (this: TestDetail) {
                this.Status = 'Complete';
                return true;
            });
            result = chatResult('run-1');
            result.agentRun.Status = 'AwaitingFeedback';
            result.agentRun.Message = 'Which date range?';
            result.feedbackRequestId = 'request-1';
            h.processMessage.mockImplementation(async (_id, _message, _history, accept) => {
                accept(accepted);
                return result;
            });
            h.invokeSubAgent.mockImplementation(async (_name, _id, _message, _history, _reason, accept) => {
                accept(accepted);
                return result;
            });
        });

        function expectSettled(): void {
            expect(complete).toHaveBeenCalledWith(expect.objectContaining({ conversationDetailId: accepted.ConversationDetailId }));
            expect(tasks.GetByConversationDetailId(accepted.ConversationDetailId)).toBeUndefined();
        }

        it.each(['manager', 'mention', 'continuation', 'awaiting input'] as const)(
            'settles the %s reply without announcing completion alongside a feedback request', async route => {
                if (route === 'manager') h.set({ ConversationHistory: [] });
                if (route === 'awaiting input') result.success = false;
                await h.route(userMessage(), route === 'mention' ? mentionsOf(WRITER) : NO_MENTIONS);
                expectSettled();
                expect(notify).not.toHaveBeenCalled();
            }
        );

        it('keeps a silent manager and the specialist asking for feedback out of completion notifications', async () => {
            h.runDecision.mockResolvedValue(leavesTo(MANAGER));
            h.processMessage.mockImplementation(async (_id, _message, _history, accept) => {
                accept({ ...accepted, ConversationDetailId: 'manager-reply' });
                const silent = chatResult('run-manager');
                silent.agentRun.Message = '';
                return silent;
            });
            await h.route(userMessage());
            expect(h.invokeSubAgent).toHaveBeenCalledOnce();
            expect(tasks.GetByConversationDetailId('manager-reply')).toBeUndefined();
            expectSettled();
            expect(notify).not.toHaveBeenCalled();
        });

        it('keeps an ordinary completion inline when the conversation is visible', async () => {
            Object.assign(h.component, {
                bridge: {
                    ActiveConversationID$: { value: 'conv-1' },
                    WorkspaceActive$: { value: true },
                    OverlayActive$: { value: false },
                },
            });
            result.feedbackRequestId = undefined;
            await h.route(userMessage(), mentionsOf(WRITER));
            expectSettled();
            expect(notify).not.toHaveBeenCalled();
        });

        it('keeps the feedback decision when a later poll settles the row', async () => {
            vi.mocked(TestDetail.prototype.Load).mockResolvedValueOnce(true);
            await h.route(userMessage(), mentionsOf(WRITER));
            expect(tasks.GetByConversationDetailId(accepted.ConversationDetailId)).toBeDefined();
            await vi.runAllTimersAsync();
            expectSettled();
            expect(notify).not.toHaveBeenCalled();
        });

        it('leaves completion to the target when the source hands off the turn', async () => {
            h.set({ ConversationHistory: [] });
            result.feedbackRequestId = undefined;
            result.agentRun.Status = 'Completed';
            result.agentRun.FinalStep = null;
            result.agentRun.Message = 'Passing this to Writer.';
            result.handoff = {
                sourceAgentId: MANAGER.ID, targetAgentId: WRITER.ID, targetAgentName: WRITER.Name ?? 'Writer',
                brief: 'Draft the release', reason: 'Writing', runStepId: 'handoff-1',
            };
            await h.route(userMessage());
            expectSettled();
            expect(notify).not.toHaveBeenCalled();
        });

        it('announces an ordinary Chat answer even when its run status is AwaitingFeedback', async () => {
            result.feedbackRequestId = undefined;
            result.agentRun.Message = 'Done.';
            await h.route(userMessage(), mentionsOf(WRITER));
            expectSettled();
            expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'Writer finished' }));
        });
    });

    describe('send progress', () => {
        const file: PendingAttachment = {
            id: 'file', file: null, dataUrl: 'data:text/plain;base64,', mimeType: 'text/plain', fileName: 'note.txt', sizeBytes: 0,
        };
        let progress: ChatSendProgress[];
        let transcript: string[];
        const stages = () => progress.map(p => p.Stage);

        beforeEach(() => {
            progress = [];
            transcript = [];
            Object.assign(h.component, {
                parseMentionsFromMessage: () => NO_MENTIONS,
                refocusTextarea: vi.fn(),
                toastService: { error: vi.fn() },
                attachmentService: { saveAttachments: vi.fn(async () => []) },
                AutoNameConversation: false,
            });
            h.component.SendProgress.subscribe(p => {
                progress.push(p);
                transcript.push(p.Stage);
            });
            h.component.MessageSent.subscribe(row => transcript.push(row.ID));
        });

        it('previews only an allowed first responder before a conversation exists', () => {
            const options = {
                Text: 'hello', ReplyMode: 'Always' as const, AllowedAgentIDs: null,
                HostDefaultAgentId: WRITER.ID, ConversationManagerAgentId: MANAGER.ID,
            };
            expect(ExpectedAgentID(options)).toBe(WRITER.ID);
            expect(ExpectedAgentID({ ...options, HostDefaultAgentId: null })).toBe(MANAGER.ID);
            expect(ExpectedAgentID({ ...options, AllowedAgentIDs: [] })).toBeUndefined();
            expect(ExpectedAgentID({ ...options, ReplyMode: 'MentionOnly' })).toBeUndefined();
            expect(ExpectedAgentID({ ...options, Text: '@Research hello', ReplyMode: 'MentionOnly' })).toBe(RESEARCH.ID);
            expect(ExpectedAgentID({ ...options, Text: '@{"type":"user","id":"person","name":"Lee"} hello' })).toBeUndefined();
        });

        it('previews a pinned agent immediately without dispatching a turn or a routing decision', async () => {
            h.set({ ConversationHistory: [], ConversationDefaultAgentId: WRITER.ID, DefaultAgentId: RESEARCH.ID });
            const send = h.component.OnTextSubmitted('hello');
            expect(progress[0].ExpectedAgentID).toBe(WRITER.ID);
            expect(h.before).toHaveLength(0);
            expect(h.runDecision).not.toHaveBeenCalled();
            await send;
            expect(h.before).toHaveLength(1);
        });

        it('previews the allowed mention in a mention-only chat', async () => {
            h.set({ AgentReplyMode: 'MentionOnly', AllowedAgentIDs: [RESEARCH.ID] });
            Object.assign(h.component, { parseMentionsFromMessage: () => mentionsOf(WRITER, RESEARCH) });
            const send = h.component.OnTextSubmitted('@Writer @Research');
            expect(progress[0].ExpectedAgentID).toBe(RESEARCH.ID);
            await send;
            expect(h.runDecision).not.toHaveBeenCalled();
        });

        it('keeps the manager preview through the first saved message until the reply placeholder', async () => {
            h.set({ ConversationHistory: [] });
            vi.spyOn(MJConversationDetailEntity.prototype, 'Sequence', 'get').mockReturnValue(1);
            await h.component.OnTextSubmitted('first');
            expect(transcript.slice(0, 5)).toEqual(['sending', 'saved', 'row-1', 'preparing', 'row-2']);
            expect(stages()).toEqual(['sending', 'saved', 'preparing', 'settled']);
            expect(progress.slice(0, 3).map(p => p.ExpectedAgentID)).toEqual([MANAGER.ID, MANAGER.ID, MANAGER.ID]);
            expect(progress[2].DetailID).toBe('row-1');
            expect(h.findPreset).not.toHaveBeenCalled();
            expect(h.processMessage).toHaveBeenCalledOnce();
        });

        it.each([[0, 'unknown'], [2, 'later'], [1, '@legacy']] as const)(
            'checks for a pinned preset when sequence %i or text %s leaves room for one', async (sequence, text) => {
                h.set({ ConversationHistory: [] });
                vi.spyOn(MJConversationDetailEntity.prototype, 'Sequence', 'get').mockReturnValue(sequence);
                await h.component.OnTextSubmitted(text);
                expect(h.findPreset).toHaveBeenCalledOnce();
            }
        );

        it('checks for a pinned preset on a rerun of the original first message', async () => {
            h.set({ ConversationHistory: [] });
            vi.spyOn(MJConversationDetailEntity.prototype, 'Sequence', 'get').mockReturnValue(1);
            await h.route(userMessage('first'));
            expect(h.findPreset).toHaveBeenCalledOnce();
        });

        it('announces the final redirected responder and settles if preparation fails', async () => {
            h.set({ ConversationHistory: [] });
            h.component.BeforeAgentTurn.subscribe(e => { e.RedirectAgentId = RESEARCH.ID; });
            Object.assign(h.component, { runAgentTurn: async () => { throw new Error('preparation failed'); } });
            await h.component.OnTextSubmitted('first');
            expect(stages()).toEqual(['sending', 'saved', 'preparing', 'settled']);
            expect(progress[2]).toMatchObject({ ExpectedAgentID: RESEARCH.ID, DetailID: 'row-1' });
        });

        it('does not announce a responder after a host declines the turn', async () => {
            h.set({ ConversationHistory: [] });
            h.component.BeforeAgentTurn.subscribe(e => { e.Cancel = true; });
            await h.component.OnTextSubmitted('first');
            expect(stages()).toEqual(['sending', 'saved', 'settled']);
            expect(h.processMessage).not.toHaveBeenCalled();
        });

        it('leaves the preview to a host handler even on a known first turn', async () => {
            h.set({ ConversationHistory: [], AgentTurnHandler: async () => ({ Success: true }) });
            await h.component.OnTextSubmitted('first');
            expect(stages()).toEqual(['sending', 'saved', 'settled']);
            expect(progress.every(p => !p.ExpectedAgentID)).toBe(true);
        });

        it('reports synchronously, hands off the saved ID before MessageSent and settles before the agent finishes', async () => {
            let finish = () => {};
            const gate = new Promise<void>(resolve => { finish = resolve; });
            let started = () => {};
            const running = new Promise<void>(resolve => { started = resolve; });
            h.runDecision.mockResolvedValue(leavesTo(RESEARCH));
            h.set({ AgentTurnHandler: async () => {
                started();
                await gate;
                return { Success: true };
            } });
            const send = h.component.OnTextSubmitted('  hello  ');
            expect(stages()).toEqual(['sending']);
            expect(progress[0]).toMatchObject({ ConversationID: 'conv-1', Text: 'hello', UserID: 'user-1' });
            expect(progress[0].ExpectedAgentID).toBeUndefined();
            await running;
            expect(stages()).toEqual(['sending', 'saved', 'routing', 'settled']);
            expect(transcript.slice(0, 3)).toEqual(['sending', 'saved', 'row-1']);
            expect(progress[1].DetailID).toBe('row-1');
            expect(new Set(progress.map(p => p.AttemptID)).size).toBe(1);
            finish();
            await send;
            expect(progress).toHaveLength(4);
        });

        it('does not suggest a decision for a human-only send or a declined fork', async () => {
            h.set({ AgentReplyMode: 'MentionOnly', EnableDecisionRouting: false, MessageText: 'hello' });
            await h.component.OnSend();
            expect(progress[0].ExpectedAgentID).toBeUndefined();
            expect(stages()).toEqual(['sending', 'saved', 'settled']);
            h.set({ ResolveTargetBranch: async () => undefined });
            await h.component.SendMessageWithText('next');
            expect(stages().slice(3)).toEqual(['sending', 'cancelled']);
            expect(h.runDecision).not.toHaveBeenCalled();
        });

        it('captures conversation and branch before waiting and avoids routing against a different conversation', async () => {
            h.set({ TargetBranchID: 'fork' });
            const send = h.component.SendMessageWithText('hello');
            h.set({ ConversationId: 'conv-2', TargetBranchID: null });
            expect(await send).toBe(true);
            expect(stages()).toEqual(['sending', 'saved', 'settled']);
            for (const event of progress) {
                expect(event).toMatchObject({ ConversationID: 'conv-1', BranchID: 'fork' });
            }
            expect(h.runDecision).not.toHaveBeenCalled();
        });

        it.each([true, false])('tracks the original send through navigation (detached = %s)', async detached => {
            const track = vi.fn<NonNullable<MessageInputComponent['TrackSend']>>();
            const next = vi.fn();
            h.set({ TrackSend: track, AgentReplyMode: 'MentionOnly', EnableDecisionRouting: false });
            const send = h.component.SendMessageWithText('hello');
            if (detached) h.component.MessageSent.complete();
            h.set({ ConversationHistory: [], TrackSend: next });
            expect(await send).toBe(true);
            expect(PlanModePreference.ClaimPendingNew).not.toHaveBeenCalled();
            expect(next).not.toHaveBeenCalled();
            expect(track.mock.calls.map(([turn]) => turn)).toEqual(progress);
            expect(track.mock.calls.map(call => call.length)).toEqual([1, detached ? 2 : 1, 1]);
            if (detached) {
                expect(track.mock.calls[1][1]?.ID).toBe('row-1');
                expect(transcript).toEqual(['sending', 'saved', 'settled']);
            } else {
                expect(transcript).toEqual(['sending', 'saved', 'row-1', 'settled']);
            }
        });

        it('leaves a detached failed send with the original tracker for recovery', async () => {
            const track = vi.fn<NonNullable<MessageInputComponent['TrackSend']>>();
            h.set({ TrackSend: track });
            vi.spyOn(TestDetail.prototype, 'Save').mockResolvedValue(false);
            const send = h.component.OnTextSubmitted('hello');
            h.component.SendProgress.complete();
            h.set({ TrackSend: undefined });
            await send;
            expect(track.mock.calls.map(([turn]) => turn.Stage)).toEqual(['sending', 'failed']);
            expect(h.component.MessageText).toBeFalsy();
        });

        it('sends an attachment-only initial payload once without needing a text binding', async () => {
            const save = vi.spyOn(TestDetail.prototype, 'Save');
            Object.assign(h.component, { _isComponentReady: true });
            h.set({ AgentReplyMode: 'MentionOnly', EnableDecisionRouting: false, ConversationHistory: [] });
            const settled = new Promise<void>(resolve => h.component.SendProgress.subscribe(turn => {
                if (turn.Stage === 'settled') resolve();
            }));
            h.component.InitialAttachments = [file];
            h.component.InitialAttachments = [file];
            await settled;
            expect(stages()).toEqual(['sending', 'uploading', 'saved', 'settled']);
            expect(progress[0]).toMatchObject({ Text: '', Attachments: [file] });
            expect(save).toHaveBeenCalledOnce();
        });

        it('preserves the first message and files on a failed save with no route or transcript row', async () => {
            vi.spyOn(TestDetail.prototype, 'Save').mockResolvedValue(false);
            Object.assign(h.component, { _isComponentReady: true });
            const failed = new Promise<void>(resolve => h.component.InitialMessageAutoSendFailed.subscribe(() => resolve()));
            h.component.InitialMessage = 'first';
            h.component.InitialAttachments = [file];
            await failed;
            expect(transcript).toEqual(['sending', 'failed']);
            expect(progress[1]).toMatchObject({ Text: 'first', Attachments: [file] });
            expect(h.component.MessageText).toBeFalsy(); // the retry card owns this unsent draft
            expect(h.runDecision).not.toHaveBeenCalled();
        });

        it.each([true, false])('only offers retry if the rejected upload was rolled back (deleted = %s)', async deleted => {
            const remove = vi.spyOn(TestDetail.prototype, 'Delete').mockResolvedValue(deleted);
            Object.assign(h.component, { attachmentService: { saveAttachments: vi.fn().mockRejectedValue(new Error('file rejected')) } });
            expect(await h.component.SendMessageWithText('', [file])).toBe(!deleted);
            expect(remove).toHaveBeenCalledOnce();
            expect(progress[1].DetailID).toBe('row-1');
            expect(progress[2].DetailID).toBe(deleted ? undefined : 'row-1');
            expect(stages()).toEqual(deleted ? ['sending', 'uploading', 'failed'] : ['sending', 'uploading', 'saved', 'settled']);
            expect(h.component.IsUploadingAttachments).toBe(false);
            expect(h.runDecision).not.toHaveBeenCalled();
        });

        it('never offers a second save after a dispatch error', async () => {
            Object.assign(h.component, { parseMentionsFromMessage: () => { throw new Error('routing unavailable'); } });
            expect(await h.component.SendMessageWithText('hello')).toBe(true);
            expect(stages()).toEqual(['sending', 'saved', 'settled']);
        });

        it('a retry ignores newer files, preserves draft text, and blocks a double click', async () => {
            h.set({ MessageText: 'next', EnableDecisionRouting: false, AgentReplyMode: 'MentionOnly' });
            const later = { ...file, id: 'later' };
            h.component.OnAttachmentsChanged([later]);
            const retry = () => h.component.SendMessageWithText('failed', [file], { IsRetry: true });
            const send = retry();
            expect(await retry()).toBe(false);
            expect(await send).toBe(true);
            expect(stages()).toEqual(['sending', 'uploading', 'saved', 'settled']);
            expect(progress[0].Attachments).toEqual([file]);
            expect(h.component.MessageText).toBe('next');
            expect(h.component['pendingAttachments']).toEqual([later]);
        });

        it('returns files and text to the composer when the fork is declined', async () => {
            vi.useFakeTimers();
            h.set({ ResolveTargetBranch: async () => undefined });
            const editor = { PendingAttachments: [], AttachmentsChanged: { emit: vi.fn() } };
            Object.assign(h.component, { InputBox: { MentionEditor: editor, getPlainTextWithJsonMentions: () => 'next' } });
            h.component.OnAttachmentsChanged([file]);
            const send = h.component.OnTextSubmitted('first');
            h.component.OnAttachmentsChanged([]);
            await send;
            expect(stages()).toEqual(['sending', 'cancelled']);
            expect(h.component.MessageText).toBe('next\nfirst');
            expect(editor.PendingAttachments).toEqual([file]);
        });

        it.each(['initial', 'retry'])('restores a cancelled %s send once', async source => {
            vi.useFakeTimers();
            h.set({ ResolveTargetBranch: async () => undefined });
            const changed = vi.fn();
            h.component.DraftStateChanged.subscribe(changed);
            if (source === 'initial') {
                Object.assign(h.component, { _isComponentReady: true });
                const failed = new Promise<void>(resolve => h.component.InitialMessageAutoSendFailed.subscribe(() => resolve()));
                h.component.InitialMessage = 'first';
                await failed;
            } else {
                await h.component.SendMessageWithText('first', [], { IsRetry: true });
            }
            expect(stages()).toEqual(['sending', 'cancelled']);
            expect(h.component.MessageText).toBe('first');
            expect(changed).toHaveBeenCalledExactlyOnceWith('first');
        });

        it('edits restore both text and files and cannot overwrite another draft', () => {
            vi.useFakeTimers();
            const editor = { PendingAttachments: [], AttachmentsChanged: { emit: vi.fn() } };
            Object.assign(h.component, { InputBox: { MentionEditor: editor, getPlainTextWithJsonMentions: () => '' } });
            expect(h.component.EditFailedSend('first', [file])).toBe(true);
            expect(h.component.EditFailedSend('second', [])).toBe(false);
            expect(h.component.MessageText).toBe('first');
            expect(editor.PendingAttachments).toEqual([file]);
            expect(editor.AttachmentsChanged.emit).toHaveBeenCalledWith([file]);
        });
    });

    describe('the default', () => {
        it('the input defaults to true', () => {
            expect(buildHarness().component.EnableDecisionRouting).toBe(true);
        });
    });

    describe('off', () => {
        beforeEach(() => h.set({ EnableDecisionRouting: false }));

        it('makes no call and routes to the last agent, exactly as before', async () => {
            h.runDecision.mockResolvedValue(leavesTo(RESEARCH));

            await h.route(userMessage());

            expect(h.runDecision).not.toHaveBeenCalled();
            expect(h.findArtifacts).not.toHaveBeenCalled();
            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
            expect(h.invokeSubAgent.mock.calls[0][0]).toBe('Writer');
            expect(h.invokeSubAgent.mock.calls[0][9]).toBeUndefined();
        });
    });

    describe('on', () => {
        beforeEach(() => h.set({ EnableDecisionRouting: true }));

        /**
         * Composers are cached per conversation. Opening another conversation rebinds this hidden
         * composer's history to [] and its pinned agent to null; the call does that, then answers.
         */
        function switchesAwayThenAnswers(result: RunDecisionResult): void {
            h.runDecision.mockImplementation(async () => {
                h.set({ ConversationHistory: [], ConversationDefaultAgentId: null });
                return result;
            });
        }

        it('a confident Choice of another agent routes the turn to it, labelled DecisionRouted', async () => {
            h.runDecision.mockResolvedValue(leavesTo(RESEARCH));

            await h.route(userMessage());

            expect(h.runDecision).toHaveBeenCalledOnce();
            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['DecisionRouted', RESEARCH.ID]]);
            expect(h.invokeSubAgent.mock.calls[0][0]).toBe('Research');
        });

        it('asks once, with the time limit, about the conversation as it is now', async () => {
            h.runDecision.mockResolvedValue(leavesTo(RESEARCH));

            await h.route(userMessage());

            const params = h.runDecision.mock.calls[0][0];
            expect(params.TimeoutMS).toBe(DECISION_ROUTING_TIMEOUT_MS);
            expect(routeOptionValues(params)).toEqual([WRITER.ID, RESEARCH.ID, MANAGER.ID]);
            expect(params.State).toContain('Writer: Summary drafted.');
            expect(params.State).toContain('Now turn it into a press release');
        });

        it('logs the verdict with the decision\'s prompt run, in verbose mode', async () => {
            vi.stubEnv('MJ_VERBOSE', 'true');
            const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
            h.runDecision.mockResolvedValue({ ...leavesTo(RESEARCH), PromptRunID: PROMPT_RUN });

            await h.route(userMessage());

            const lines = log.mock.calls.map(args => args.join(' '));
            expect(lines).toContain(`Decision routing: Routed, routed to Research (prompt run ${PROMPT_RUN})`);
        });

        it('choosing the conversation manager sends the turn down the manager path', async () => {
            h.runDecision.mockResolvedValue(leavesTo(MANAGER));

            await h.route(userMessage());

            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['ConversationManager', MANAGER.ID]]);
            expect(h.processMessage).toHaveBeenCalledOnce();
            expect(h.invokeSubAgent).not.toHaveBeenCalled();
        });

        it('never offers, or routes to, an agent that is no longer active or is restricted', async () => {
            h.set({ ConversationHistory: [reply(RETIRED, 'r1', 'Filed the old draft.'), reply(INTERNAL, 'r2', 'Export scheduled.'), ...TWO_AGENTS()] });
            h.runDecision.mockResolvedValue(leavesTo(RETIRED));

            await h.route(userMessage());

            expect(routeOptionValues(h.runDecision.mock.calls[0][0])).toEqual([WRITER.ID, RESEARCH.ID, MANAGER.ID]);
            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
            expect(h.findArtifacts.mock.calls.map(([, agentId]) => agentId)).toEqual([WRITER.ID, RESEARCH.ID]);
        });

        it('never offers, or routes to, an agent that answered here but that the person can\'t run', async () => {
            // Research answered in this (shared) conversation, but isn't in this person's '@' list.
            vi.spyOn(MentionAutocompleteService.Instance, 'GetAvailableAgents').mockReturnValue([MANAGER, WRITER]);
            h.runDecision.mockResolvedValue(leavesTo(RESEARCH));

            await h.route(userMessage());

            const params = h.runDecision.mock.calls[0][0];
            expect(routeOptionValues(params)).toEqual([WRITER.ID, MANAGER.ID]);
            expect(h.findArtifacts.mock.calls.map(([, agentId]) => agentId)).toEqual([WRITER.ID]);
            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
            expect(h.invokeSubAgent.mock.calls.map(call => call[0])).toEqual(['Writer']);
            // Its earlier reply is still part of the conversation the decision reads, under its name.
            expect(params.State).toContain('Research: Here are five sources.');
        });

        it('makes no call before the \'@\' list has loaded, which keeps today\'s routing', async () => {
            vi.spyOn(MentionAutocompleteService.Instance, 'GetAvailableAgents').mockReturnValue([]);
            h.runDecision.mockResolvedValue(leavesTo(RESEARCH));

            await h.route(userMessage());

            expect(h.runDecision).not.toHaveBeenCalled();
            expect(h.findArtifacts).not.toHaveBeenCalled();
            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
        });

        it('makes no call when the last agent is no longer active, which keeps today\'s routing', async () => {
            h.set({ ConversationHistory: [...TWO_AGENTS(), detail('u3', 'User', 'Tidy it'), reply(RETIRED, 'r1', 'Filed.')] });

            await h.route(userMessage());

            expect(h.runDecision).not.toHaveBeenCalled();
            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', RETIRED.ID]]);
        });

        it('ignores a routed agent the chat does not allow, and never offers it', async () => {
            h.set({ AllowedAgentIDs: [WRITER.ID, MANAGER.ID] });
            h.runDecision.mockResolvedValue(leavesTo(RESEARCH));

            await h.route(userMessage());

            expect(routeOptionValues(h.runDecision.mock.calls[0][0])).toEqual([WRITER.ID, MANAGER.ID]);
            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
        });

        it.each([
            ['a low-confidence Choice', async () => answered({ route: choice(RESEARCH.ID, 0.5), continues: likelihood(0.1) })],
            // Ambiguous after calibration: Jev's raw 0.6 is a calibrated 0.47 (a raw 0.3 is 0.09, a clear "leaves")
            ['an ambiguous Likelihood', async () => answered({ route: choice(RESEARCH.ID, 0.9), continues: likelihood(0.6) })],
            ['a failed decision', async (): Promise<RunDecisionResult> => ({ Success: false, ErrorMessage: 'no model', Answers: {} })],
            ['a call that throws', async (): Promise<RunDecisionResult> => { throw new Error('network down'); }],
        ])('%s keeps continuity', async (_label, answer) => {
            h.runDecision.mockImplementation(answer);

            await h.route(userMessage());

            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
            expect(h.invokeSubAgent.mock.calls[0][0]).toBe('Writer');
        });

        it('a failure while loading the artifacts keeps continuity, and makes no call', async () => {
            h.findArtifacts.mockRejectedValue(new Error('artifact query failed'));

            await h.route(userMessage());

            expect(h.runDecision).not.toHaveBeenCalled();
            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
            expect(h.invokeSubAgent.mock.calls[0][0]).toBe('Writer');
        });

        describe('when the person opens another conversation during the call', () => {
            it('a kept thread still goes to the last agent', async () => {
                switchesAwayThenAnswers(answered({ route: choice(WRITER.ID, 0.9), continues: likelihood(0.9) }));

                await h.route(userMessage());

                expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
                expect(h.invokeSubAgent.mock.calls[0][0]).toBe('Writer');
            });

            it('someone else still goes to the conversation\'s pinned agent', async () => {
                h.set({ ConversationDefaultAgentId: RESEARCH.ID });
                switchesAwayThenAnswers(leavesTo(MANAGER));

                await h.route(userMessage());

                expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['ConversationDefault', RESEARCH.ID]]);
            });
        });

        it('an answer slower than 250 ms keeps continuity', async () => {
            vi.useFakeTimers();
            h.runDecision.mockImplementation(() => new Promise<RunDecisionResult>(resolve =>
                setTimeout(() => resolve(leavesTo(RESEARCH)), DECISION_ROUTING_TIMEOUT_MS + 100)));

            const routed = h.route(userMessage());
            await vi.advanceTimersByTimeAsync(DECISION_ROUTING_TIMEOUT_MS + 1);
            await routed;

            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
        });

        it('makes no call for a message that tags an agent', async () => {
            await h.route(userMessage('@Research more sources'), mentionsOf(RESEARCH));

            expect(h.runDecision).not.toHaveBeenCalled();
            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Mention', RESEARCH.ID]]);
        });

        it('makes no call for a form response, which goes back to the last agent', async () => {
            const form = ConversationUtility.CreateFormResponse('submit', [{ name: 'tone', value: 'formal' }]);

            await h.route(userMessage(form));

            expect(h.runDecision).not.toHaveBeenCalled();
            expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
        });

        it('makes no call before any agent has answered', async () => {
            h.set({ ConversationHistory: [] });

            await h.route(userMessage());

            expect(h.runDecision).not.toHaveBeenCalled();
            expect(h.before.map(e => e.Route)).toEqual(['ConversationManager']);
        });

        describe('multi-party and MentionOnly routing', () => {
            it('makes no call under MentionOnly before any agent has answered (cold start requires @Agent)', async () => {
                h.set({ AgentReplyMode: 'MentionOnly', ConversationHistory: [] });

                await h.route(userMessage());

                expect(h.runDecision).not.toHaveBeenCalled();
                expect(h.before).toHaveLength(0);
            });

            it('asks Jev with a no_agent option under MentionOnly once an agent has answered, skips artifact queries, and stays silent on no_agent', async () => {
                h.set({ AgentReplyMode: 'MentionOnly' });
                h.runDecision.mockResolvedValue(answered({ route: choice(ROUTING_NO_AGENT, 0.92), continues: likelihood(0.1) }));

                await h.route(userMessage('Hey Marcus, can you check slide 4?'));

                expect(h.runDecision).toHaveBeenCalledOnce();
                expect(h.findArtifacts).not.toHaveBeenCalled();
                expect(routeOptionValues(h.runDecision.mock.calls[0][0])).toEqual([WRITER.ID, RESEARCH.ID, ROUTING_NO_AGENT]);
                expect(h.before).toHaveLength(0);
            });

            it('counts Sage as the continuity participant under MentionOnly when people @Sage', async () => {
                h.set({
                    AgentReplyMode: 'MentionOnly',
                    ConversationHistory: [
                        detail('u1', 'User', '@Sage summarize our Q3 plan'),
                        reply(MANAGER, 'a1', 'Here is the Q3 summary.'),
                    ],
                });
                h.runDecision.mockResolvedValue(answered({ route: choice(MANAGER.ID, 0.92), continues: likelihood(0.95) }));

                await h.route(userMessage('Can you make bullet 2 more specific?'));

                expect(h.runDecision).toHaveBeenCalledOnce();
                expect(routeOptionValues(h.runDecision.mock.calls[0][0])).toEqual([MANAGER.ID, ROUTING_NO_AGENT]);
                expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['DecisionRouted', MANAGER.ID]]);
            });

            it('continues with the active agent under MentionOnly when Jev confidently selects it', async () => {
                h.set({ AgentReplyMode: 'MentionOnly' });
                h.runDecision.mockResolvedValue(answered({ route: choice(WRITER.ID, 0.92), continues: likelihood(0.95) }));

                await h.route(userMessage('Make the second paragraph shorter'));

                expect(h.runDecision).toHaveBeenCalledOnce();
                expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['DecisionRouted', WRITER.ID]]);
            });

            it('switches to another active agent under MentionOnly when Jev confidently selects it', async () => {
                h.set({ AgentReplyMode: 'MentionOnly' });
                h.runDecision.mockResolvedValue(leavesTo(RESEARCH));

                await h.route(userMessage('Pull two more sources on renewals'));

                expect(h.runDecision).toHaveBeenCalledOnce();
                expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['DecisionRouted', RESEARCH.ID]]);
            });

            it('stays silent under MentionOnly when Jev is unsure or times out', async () => {
                h.set({ AgentReplyMode: 'MentionOnly' });
                h.runDecision.mockResolvedValue(answered({ route: choice(WRITER.ID, 0.5), continues: likelihood(0.95) }));

                await h.route(userMessage('Wait what do we think?'));

                expect(h.before).toHaveLength(0);
            });

            it('offers a restricted agent when the host explicitly allows it in AllowedAgentIDs and it is active and top-level', async () => {
                const subAgentRestricted = agent({ ID: 'AAAAAAAA-0000-0000-0000-000000000006', Name: 'Worker', Description: 'Sub-agent.', Status: 'Active', IsRestricted: true });
                subAgentRestricted.InvocationMode = 'Sub-Agent';
                vi.spyOn(AIEngineBase.Instance, 'Agents', 'get').mockReturnValue([...AGENTS, subAgentRestricted]);

                h.set({
                    AgentReplyMode: 'MentionOnly',
                    AllowedAgentIDs: [INTERNAL.ID, subAgentRestricted.ID],
                    ConversationHistory: [
                        detail('u1', 'User', '@Scheduler check status'),
                        reply(subAgentRestricted, 'a0', 'Sub-step done.'),
                        reply(INTERNAL, 'a1', 'All jobs green.'),
                    ],
                });
                h.runDecision.mockResolvedValue(answered({ route: choice(INTERNAL.ID, 0.92), continues: likelihood(0.95) }));

                await h.route(userMessage('What about the nightly export?'));

                expect(h.runDecision).toHaveBeenCalledOnce();
                expect(routeOptionValues(h.runDecision.mock.calls[0][0])).toEqual([INTERNAL.ID, ROUTING_NO_AGENT]);
                expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['DecisionRouted', INTERNAL.ID]]);
            });

            it('makes no call and starts no turn when a person is @-mentioned without an @Agent', async () => {
                h.set({ AgentReplyMode: 'MentionOnly' });
                const personMention: MentionParseResult = {
                    mentions: [{ type: 'user', id: 'user-2', name: 'Marcus Chen' }],
                    agentMention: null,
                    userMentions: [{ type: 'user', id: 'user-2', name: 'Marcus Chen' }],
                    entityMentions: [],
                    skillMentions: [],
                };

                await h.route(userMessage('@Marcus Chen what do you think?'), personMention);

                expect(h.runDecision).not.toHaveBeenCalled();
                expect(h.before).toHaveLength(0);
            });

            it('makes no call and routes directly to the parent agent when replying to a runnable AI message thread', async () => {
                h.set({ AgentReplyMode: 'MentionOnly' });
                const msg = userMessage('Can you expand on source #2?');
                msg.ParentID = 'a1'; // 'a1' is RESEARCH's reply in TWO_AGENTS()

                await h.route(msg);

                expect(h.runDecision).not.toHaveBeenCalled();
                expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['ThreadReply', RESEARCH.ID]]);
            });

            it('does not route a thread reply to an AI message whose agent is disabled or not runnable by the user', async () => {
                h.set({
                    AgentReplyMode: 'MentionOnly',
                    ConversationHistory: [reply(RETIRED, 'r1', 'Old archived reply.'), ...TWO_AGENTS()],
                });
                const msg = userMessage('Can you reopen that archive?');
                msg.ParentID = 'r1';

                await h.route(msg);

                expect(h.runDecision).not.toHaveBeenCalled();
                expect(h.before).toHaveLength(0);
            });

            it('makes no call and starts no turn when replying to another person\'s message thread without an @Agent, while allowing self-replies to route', async () => {
                const teammateRow = detail('u-teammate', 'User', 'Check slide 4');
                teammateRow.UserID = 'user-2';
                const ownRow = detail('u-self', 'User', 'My earlier question');
                ownRow.UserID = 'user-1';
                h.set({
                    AgentReplyMode: 'Always',
                    ConversationHistory: [teammateRow, ownRow, ...TWO_AGENTS()],
                });

                const replyToTeammate = userMessage('Good catch!');
                replyToTeammate.UserID = 'user-1';
                replyToTeammate.ParentID = 'u-teammate';
                await h.route(replyToTeammate);

                expect(h.runDecision).not.toHaveBeenCalled();
                expect(h.before).toHaveLength(0);

                const replyToSelf = userMessage('Adding one more detail to my question');
                replyToSelf.UserID = 'user-1';
                replyToSelf.ParentID = 'u-self';
                h.runDecision.mockResolvedValue(answered({ route: choice(WRITER.ID, 0.92), continues: likelihood(0.95) }));
                await h.route(replyToSelf);

                expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
            });

            it('uses messageDetail.ParentID rather than composer ParentMessageId so rerunning a top-level message does not inherit an open thread', async () => {
                const teammateRow = detail('u-teammate', 'User', 'Check slide 4');
                teammateRow.UserID = 'user-2';
                h.set({
                    AgentReplyMode: 'Always',
                    ParentMessageId: 'u-teammate',
                    ConversationHistory: [teammateRow, ...TWO_AGENTS()],
                });
                const topLevelRerun = userMessage('Summarize the sources');
                topLevelRerun.ParentID = null;
                h.runDecision.mockResolvedValue(answered({ route: choice(WRITER.ID, 0.92), continues: likelihood(0.95) }));

                await h.route(topLevelRerun);

                expect(h.before.map(e => [e.Route, e.AgentId])).toEqual([['Continuity', WRITER.ID]]);
            });
        });

        it('rebuilds the options from the conversation\'s agents for every message', async () => {
            h.set({ ConversationHistory: TWO_AGENTS().slice(0, 2) });
            await h.route(userMessage());
            h.set({ ConversationHistory: TWO_AGENTS() });
            await h.route(userMessage());

            expect(h.runDecision).toHaveBeenCalledTimes(2);
            expect(routeOptionValues(h.runDecision.mock.calls[0][0])).toEqual([RESEARCH.ID, MANAGER.ID]);
            expect(routeOptionValues(h.runDecision.mock.calls[1][0])).toEqual([WRITER.ID, RESEARCH.ID, MANAGER.ID]);
        });

        describe('artifact targeting', () => {
            beforeEach(() => {
                h.findArtifacts.mockImplementation(async (_conversationId, agentId) =>
                    agentId === WRITER.ID
                        ? [{ artifactId: 'artifact-1', artifactName: 'Summary', ArtifactType: 'Report', Versions: [{ versionId: VERSION, versionNumber: 1, versionName: null }] }]
                        : []);
            });

            it('adds the artifact question to the same call', async () => {
                await h.route(userMessage());

                expect(h.runDecision).toHaveBeenCalledOnce();
                const artifact = h.runDecision.mock.calls[0][0].Questions['artifact'];
                expect(artifact?.Kind === 'Choice' ? artifact.Options.map(o => o.Value) : []).toEqual([VERSION, 'none']);
            });

            it('a confident answer sets the version the agent continues from', async () => {
                h.runDecision.mockResolvedValue(answered({
                    route: choice(WRITER.ID, 0.9), continues: likelihood(0.9), artifact: choice(VERSION, 0.9),
                }));

                await h.route(userMessage());

                expect(h.findVersion).toHaveBeenCalledWith(VERSION);
                expect(h.invokeSubAgent.mock.calls[0][0]).toBe('Writer');
                expect(h.invokeSubAgent.mock.calls[0][9]).toBe(VERSION);
            });

            it.each([
                ['"none"', choice('none', 0.95)],
                ['a low-confidence answer', choice(VERSION, 0.5)],
            ])('%s leaves it unset', async (_label, artifact) => {
                h.runDecision.mockResolvedValue(answered({ route: choice(WRITER.ID, 0.9), continues: likelihood(0.9), artifact }));

                await h.route(userMessage());

                expect(h.findVersion).not.toHaveBeenCalled();
                expect(h.invokeSubAgent.mock.calls[0][9]).toBeUndefined();
            });

            it('keeps the version when the person opens another conversation during the call', async () => {
                switchesAwayThenAnswers(answered({
                    route: choice(WRITER.ID, 0.9), continues: likelihood(0.9), artifact: choice(VERSION, 0.9),
                }));

                await h.route(userMessage());

                expect(h.invokeSubAgent.mock.calls[0][0]).toBe('Writer');
                expect(h.invokeSubAgent.mock.calls[0][9]).toBe(VERSION);
            });

            describe('with a host AgentTurnHandler', () => {
                let handler: Mock<AgentTurnHandler>;

                beforeEach(() => {
                    handler = vi.fn<AgentTurnHandler>(async () => ({ Success: true }));
                    h.set({ AgentTurnHandler: handler });
                });

                it('hands the handler the version, since the host runs the turn', async () => {
                    h.runDecision.mockResolvedValue(answered({
                        route: choice(WRITER.ID, 0.9), continues: likelihood(0.9), artifact: choice(VERSION, 0.9),
                    }));

                    await h.route(userMessage());

                    expect(handler).toHaveBeenCalledOnce();
                    expect(handler.mock.calls[0][0]).toMatchObject({ AgentId: WRITER.ID, Route: 'Continuity', TargetArtifactVersionId: VERSION });
                    expect(h.invokeSubAgent).not.toHaveBeenCalled();
                });

                it('hands it no version for another agent\'s turn, or without a confident answer', async () => {
                    h.runDecision.mockResolvedValueOnce(leavesTo(RESEARCH, { artifact: choice(VERSION, 0.9) }));
                    await h.route(userMessage());
                    h.runDecision.mockResolvedValueOnce(answered({ route: choice(WRITER.ID, 0.9), continues: likelihood(0.9) }));
                    await h.route(userMessage());

                    expect(handler.mock.calls.map(([request]) => [request.AgentId, request.TargetArtifactVersionId]))
                        .toEqual([[RESEARCH.ID, null], [WRITER.ID, null]]);
                });
            });

            it('does not hand one agent\'s version to another agent\'s turn', async () => {
                h.runDecision.mockResolvedValue(leavesTo(RESEARCH, { artifact: choice(VERSION, 0.9) }));

                await h.route(userMessage());

                expect(h.invokeSubAgent.mock.calls[0][0]).toBe('Research');
                expect(h.findVersion).not.toHaveBeenCalled();
            });
        });
    });
});
