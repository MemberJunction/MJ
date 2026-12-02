/**
 * @fileoverview The two resolver paths a person answers an agent request through.
 *
 * `MJAIAgentRequestEntityServer` records a request's responder only for a save that is the user's own
 * client request, so both paths save inside a client CRUD boundary: `RespondToAgentRequest`, and the
 * conversation reply sync (`syncFeedbackRequestFromConversation`). The sync also never answers a
 * workflow step's request: the graph's own run is that request's provenance, so a follow-up message
 * to the run is not an answer to it.
 */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('type-graphql', () => {
    const decoratorFactory = (..._args: unknown[]) => (..._decorated: unknown[]) => undefined;
    const exportNames = [
        'Resolver', 'Query', 'Mutation', 'Subscription', 'Arg', 'Args', 'ArgsType', 'Ctx', 'Root',
        'Info', 'Field', 'FieldResolver', 'ObjectType', 'InputType', 'InterfaceType', 'Authorized',
        'UseMiddleware', 'Extensions', 'Directive', 'ID', 'Int', 'Float', 'GraphQLISODateTime',
        'GraphQLTimestamp', 'registerEnumType', 'createMethodDecorator', 'createParamDecorator',
        'buildSchema', 'buildSchemaSync', 'PubSub',
    ];
    return Object.fromEntries(exportNames.map((name) => [name, decoratorFactory]));
});

const hoisted = vi.hoisted(() => ({
    events: [] as string[],
    runAgentInConversation: vi.fn(),
}));

// The real ai-agents module (the plan card contract, the server request class), with the run itself replaced.
vi.mock('@memberjunction/ai-agents', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-agents')>();
    return {
        ...actual,
        AgentRunner: class {
            RunAgentInConversation(...args: unknown[]) {
                return hoisted.runAgentInConversation(...args);
            }
        },
        ArtifactToolManager: class {},
        CanAgentOwnSubAgentConsults: () => false,
        LoadOpenSubAgentConsults: async () => [],
    };
});

vi.mock('../realtimeWidget/widgetGuestElevation.js', () => ({
    ResolveWidgetGuestRunContext: vi.fn().mockResolvedValue(null),
    ElevateUserPayload: vi.fn(),
}));

import { RunView, ServerOperationScopeManager } from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RunAIAgentResolver } from '../resolvers/RunAIAgentResolver.js';
import type { AppContext } from '../types.js';

const USER = { ID: '44444444-4444-4444-8444-444444444444', Email: 'person@example.com' } as unknown as UserInfo;
const LAST_RUN_ID = '33333333-3333-4333-8333-333333333333';

/** A request row whose save records whether it ran as the caller's own client request. */
function recordingRequest(seen: { client?: boolean }): Record<string, unknown> {
    return {
        ID: 'req-1',
        Status: 'Requested',
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn(async () => {
            seen.client = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
            return true;
        }),
    };
}

interface SyncCallable {
    syncFeedbackRequestFromConversation(
        lastRunId: string, newRunId: string, userMessage: string | undefined, contextUser: UserInfo, provider: IMetadataProvider,
    ): Promise<void>;
}

describe('RunAIAgentResolver: a person answering an agent request', () => {
    let runViewMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        runViewMock = vi.fn();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewMock } as unknown as RunView);
    });

    it("the conversation reply sync skips workflow steps' requests and saves as the person's own request", async () => {
        const seen: { client?: boolean } = {};
        runViewMock.mockResolvedValue({ Success: true, Results: [recordingRequest(seen)] });
        const resolver = new RunAIAgentResolver() as unknown as SyncCallable;

        await resolver.syncFeedbackRequestFromConversation(LAST_RUN_ID, 'new-run', 'yes, go ahead', USER, {} as IMetadataProvider);

        const filter = (runViewMock.mock.calls[0][0] as { ExtraFilter: string }).ExtraFilter;
        expect(filter).toContain(`OriginatingAgentRunID='${LAST_RUN_ID}'`);
        expect(filter).toContain('OriginatingTaskID IS NULL');
        expect(seen.client).toBe(true);
    });

    it("RespondToAgentRequest saves the answer as the caller's own request", async () => {
        const seen: { client?: boolean } = {};
        const request = recordingRequest(seen);
        const provider = { GetEntityObject: vi.fn().mockResolvedValue(request) };
        const resolver = new RunAIAgentResolver();
        vi.spyOn(resolver as unknown as { GetUserFromPayload(): UserInfo }, 'GetUserFromPayload').mockReturnValue(USER);
        const ctx = { userPayload: {}, providers: [{ provider, type: 'Read-Write' }], dataSource: {} } as unknown as AppContext;

        const result = await resolver.RespondToAgentRequest('req-1', 'Approved', ctx);

        expect(result.success).toBe(true);
        expect(seen.client).toBe(true);
    });
});

/**
 * A Plan step's card answered in the chat. Explorer's chat sends the card's answer as a `@{"_mode":"form",…}` token with
 * no `lastRunId`. When exactly one open Plan-step request of this agent was raised by a run on this conversation's
 * path, the resolver saves the answer on it (Approved/Rejected, the card's fields, as the person's own client save,
 * marked so that save does not also resume the agent), chains the turn to the run that presented the plan, and links
 * the request to the continuation run after it. No match leaves the message a plain one; several matches, a failed
 * lookup, a failed save, or a request that is not the server class refuse the turn. Harness: the resolver's seams
 * are replaced on the instance (`ResolverSeams`), `RunView` is spied, the request is a recording double built on the
 * real `MJAIAgentRequestEntityServer` prototype; casts where handed over.
 */
import { AgentFeedbackCoordinator, MJAIAgentRequestEntityServer, PLAN_APPROVAL_DECISIONS, type PlanApprovalDecision } from '@memberjunction/ai-agents';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
import type { PubSubEngine } from 'type-graphql';
import type { UserPayload } from '../types.js';

const PRESENTING_RUN = '16787b44-29f6-44a5-8bd4-fc1538e79275';
const PLAN_REQUEST = '26787b44-29f6-44a5-8bd4-fc1538e79275';
const OTHER_PLAN_REQUEST = '46787b44-29f6-44a5-8bd4-fc1538e79275';
const PLAN_STEP = '36787b44-29f6-44a5-8bd4-fc1538e79275';
const OTHER_PLAN_STEP = '56787b44-29f6-44a5-8bd4-fc1538e79275';
const NEW_RUN = '66787b44-29f6-44a5-8bd4-fc1538e79275';
const PLAN_TEXT = '## Plan\nPredict Renewed.';

type Fn = ReturnType<typeof vi.fn>;
interface ResolverSeams {
    CheckAPIKeyScopeAuthorization: Fn;
    GetUserFromPayload: Fn;
    executeAIAgent: Fn;
    executeAgentInBackground: Fn;
    findChainablePredecessor: Fn;
    validateAgent: Fn;
    sanitizeEdgePreDiscoveryInData: Fn;
    runPostExecutionNotifications: Fn;
    startConversationTurn: Fn;
}

/** The chat client's answer to the coordinator's own plan card: a field per question. */
function planCardToken(decision: PlanApprovalDecision, plan = PLAN_TEXT): string {
    const form = new AgentFeedbackCoordinator().BuildPlanApprovalForm(plan);
    const values: Record<string, string> = { plan, reason: '', decision };
    return ConversationUtility.CreateFormResponse('formSubmit', form.questions.map((q) => ({ name: q.id, value: values[q.id] ?? '', label: q.label })), form.title);
}

/** What a request double records about each save: its status, whether it was marked and the person's own. */
interface RecordedRequest extends MJAIAgentRequestEntityServer {
    Marked: boolean[];
    Clients: boolean[];
    SaveResult: boolean;
}

/** A Plan-step request double on the real server-class prototype, so `instanceof` holds; its fields are own values. */
function planRequest(): RecordedRequest {
    const r = Object.create(MJAIAgentRequestEntityServer.prototype) as RecordedRequest;
    let mark = false;
    const own: Record<string, unknown> = {
        ID: PLAN_REQUEST, Status: 'Requested', OriginatingAgentRunID: PRESENTING_RUN, ResumingAgentRunID: null,
        Response: null, ResponseData: null, RespondedAt: null, Marked: [], Clients: [], SaveResult: true,
        LatestResult: { CompleteMessage: 'save refused' },
        Load: vi.fn().mockResolvedValue(true),
        MarkAnsweredByConversationHost: vi.fn(() => { mark = true; }),
        Save: vi.fn(async () => {
            hoisted.events.push(`save:${String(r.Status)}${r.ResumingAgentRunID ? ':linked' : ''}`);
            r.Marked.push(mark);
            r.Clients.push(ServerOperationScopeManager.Instance.IsInDirectClientCrud());
            mark = false;
            return r.SaveResult;
        }),
    };
    for (const [key, value] of Object.entries(own)) Object.defineProperty(r, key, { value, writable: true, enumerable: true });
    return r;
}

function turnResolver(userText: string): { resolver: RunAIAgentResolver; seams: ResolverSeams } {
    const resolver = new RunAIAgentResolver();
    const seams = resolver as unknown as ResolverSeams;
    seams.CheckAPIKeyScopeAuthorization = vi.fn().mockResolvedValue(undefined);
    seams.GetUserFromPayload = vi.fn().mockReturnValue(USER);
    seams.executeAIAgent = vi.fn(async () => { hoisted.events.push('dispatch'); return { success: true, result: '{}' }; });
    seams.executeAgentInBackground = vi.fn();
    seams.findChainablePredecessor = vi.fn().mockResolvedValue(null);
    seams.startConversationTurn = vi.fn().mockResolvedValue({
        Reply: { ID: 'reply-1', __mj_CreatedAt: new Date() }, BranchId: null, ConversationId: 'conv-1',
        MessagesJson: JSON.stringify([{ role: 'user', content: userText }]),
    });
    return { resolver, seams };
}

function turnContext(provider: Record<string, unknown> = {}): AppContext {
    return { userPayload: { sessionId: 'session-1', userRecord: USER } as unknown as UserPayload, providers: [{ type: 'Read-Write', provider }], dataSource: {} } as unknown as AppContext;
}
const pubSub = { publish: vi.fn() } as unknown as PubSubEngine;
/** Argument positions on `executeAIAgent`: lastRunId, auto-populate, and the plan request the turn answered. */
const SYNC_LAST_RUN = 10, SYNC_AUTO_POPULATE = 11, ANSWERED_PLAN_REQUEST_ARG = 28;

async function runTurn(resolver: RunAIAgentResolver, provider: Record<string, unknown> = {}) {
    return resolver.RunAIAgentFromConversationDetail(
        'detail-1', 'agent-1', turnContext(provider), 'session-1', pubSub,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        undefined, undefined, false, undefined, undefined, undefined,
    );
}

/** One open request row of the lookup's first read. */
function openRequestRow(id: string, step: string) {
    return { ID: id, OriginatingAgentRunID: PRESENTING_RUN, OriginatingAgentRunStepID: step };
}

describe('RunAIAgentResolver: the plan card answered in the chat', () => {
    let runViewMock: ReturnType<typeof vi.fn>;
    let runViewsMock: ReturnType<typeof vi.fn>;
    let request: RecordedRequest;
    let provider: Record<string, unknown>;

    beforeEach(() => {
        hoisted.events.length = 0;
        runViewMock = vi.fn().mockResolvedValue({ Success: true, Results: [openRequestRow(PLAN_REQUEST, PLAN_STEP)] });
        // the request's step (a Plan step) and its run (a presenting run), read as entity views
        runViewsMock = vi.fn().mockResolvedValue([{ Success: true, Results: [{ ID: PLAN_STEP }] }, { Success: true, Results: [{ ID: PRESENTING_RUN }] }]);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewMock, RunViews: runViewsMock } as unknown as RunView);
        request = planRequest();
        provider = { GetEntityObject: vi.fn().mockResolvedValue(request) };
    });

    describe('exactly one open plan request', () => {
        it('Approve settles it Approved with the card\'s fields BEFORE the run, as the person, marked, then chains the turn', async () => {
            const { resolver, seams } = turnResolver(planCardToken(PLAN_APPROVAL_DECISIONS.Approve));
            await runTurn(resolver, provider);
            expect(hoisted.events).toEqual(['save:Approved', 'dispatch']);
            expect(JSON.parse(String(request.ResponseData))).toEqual({ plan: PLAN_TEXT, reason: '', decision: PLAN_APPROVAL_DECISIONS.Approve });
            expect(request.RespondedAt).toBeInstanceOf(Date);
            expect(request.Clients[0]).toBe(true);
            expect(request.Marked[0]).toBe(true);
            const args = seams.executeAIAgent.mock.calls[0];
            expect(args[SYNC_LAST_RUN]).toBe(PRESENTING_RUN);
            expect(args[SYNC_AUTO_POPULATE]).toBe(true);
            expect(args[ANSWERED_PLAN_REQUEST_ARG]).toBe(request);
        });

        it('Reject settles it Rejected before the run', async () => {
            const { resolver } = turnResolver(planCardToken(PLAN_APPROVAL_DECISIONS.Reject));
            await runTurn(resolver, provider);
            expect(hoisted.events).toEqual(['save:Rejected', 'dispatch']);
        });

        it('reads the open requests, their Plan steps and their runs as entity views naming no schema', async () => {
            const { resolver } = turnResolver(planCardToken(PLAN_APPROVAL_DECISIONS.Approve));
            await runTurn(resolver, provider);
            const filter = (runViewMock.mock.calls[0][0] as { ExtraFilter: string }).ExtraFilter;
            expect(filter).toContain("AgentID='agent-1'");
            expect(filter).toContain("Status='Requested'");
            expect(filter).toContain('OriginatingTaskID IS NULL');
            const [stepRead, runRead] = runViewsMock.mock.calls[0][0] as Array<{ EntityName: string; ExtraFilter: string }>;
            expect(stepRead.EntityName).toBe('MJ: AI Agent Run Steps');
            expect(stepRead.ExtraFilter).toContain("StepType='Plan'");
            expect(runRead.EntityName).toBe('MJ: AI Agent Runs');
            for (const f of [filter, stepRead.ExtraFilter]) expect(f).not.toMatch(/\[__mj\]|\b__mj\.|\[vw/);
        });

        it('a failed save stops the turn with a clear error and does not continue', async () => {
            request.SaveResult = false;
            const { resolver, seams } = turnResolver(planCardToken(PLAN_APPROVAL_DECISIONS.Approve));
            const result = await runTurn(resolver, provider);
            expect(result.success).toBe(false);
            expect(result.errorMessage).toContain('save refused');
            expect(seams.executeAIAgent).not.toHaveBeenCalled();
            expect(seams.executeAgentInBackground).not.toHaveBeenCalled();
        });

        it('a request answered elsewhere since the lookup is not answered again and the turn does not continue', async () => {
            request.Status = 'Approved';
            const { resolver, seams } = turnResolver(planCardToken(PLAN_APPROVAL_DECISIONS.Approve));
            const result = await runTurn(resolver, provider);
            expect(result.success).toBe(false);
            expect(request.Save).not.toHaveBeenCalled();
            expect(seams.executeAIAgent).not.toHaveBeenCalled();
        });

        it('a request object that is not the server request class is an error, never a second continuation', async () => {
            const plain = { ID: PLAN_REQUEST, Status: 'Requested', Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true) };
            const { resolver, seams } = turnResolver(planCardToken(PLAN_APPROVAL_DECISIONS.Approve));
            const result = await runTurn(resolver, { GetEntityObject: vi.fn().mockResolvedValue(plain) });
            expect(result.success).toBe(false);
            expect(plain.Save).not.toHaveBeenCalled();
            expect(seams.executeAIAgent).not.toHaveBeenCalled();
        });
    });

    describe('no open plan request', () => {
        it('a plain chat message is not a plan answer: chained (or not) exactly as before', async () => {
            const { resolver, seams } = turnResolver('what features will you use?');
            await runTurn(resolver, provider);
            expect(runViewMock).not.toHaveBeenCalled();
            expect(seams.findChainablePredecessor).toHaveBeenCalledTimes(1);
            const args = seams.executeAIAgent.mock.calls[0];
            expect(args[SYNC_LAST_RUN]).toBeUndefined();
            expect(args[ANSWERED_PLAN_REQUEST_ARG]).toBeUndefined();
        });

        it('a card answer with no open Plan-step request is treated as a plain message', async () => {
            runViewMock.mockResolvedValue({ Success: true, Results: [] });
            const { resolver, seams } = turnResolver(planCardToken(PLAN_APPROVAL_DECISIONS.Approve));
            await runTurn(resolver, provider);
            expect(seams.findChainablePredecessor).toHaveBeenCalledTimes(1);
            expect(request.Save).not.toHaveBeenCalled();
            expect(seams.executeAIAgent.mock.calls[0][ANSWERED_PLAN_REQUEST_ARG]).toBeUndefined();
        });

        it('an open request whose step is not a Plan step does not match', async () => {
            runViewsMock.mockResolvedValue([{ Success: true, Results: [] }, { Success: true, Results: [{ ID: PRESENTING_RUN }] }]);
            const { resolver, seams } = turnResolver(planCardToken(PLAN_APPROVAL_DECISIONS.Approve));
            await runTurn(resolver, provider);
            expect(request.Save).not.toHaveBeenCalled();
            expect(seams.executeAIAgent.mock.calls[0][SYNC_LAST_RUN]).not.toBe(PRESENTING_RUN);
        });
    });

    describe('more than one open plan request', () => {
        it('settles none, does not continue, and tells the person several plans await an answer', async () => {
            runViewMock.mockResolvedValue({ Success: true, Results: [openRequestRow(PLAN_REQUEST, PLAN_STEP), openRequestRow(OTHER_PLAN_REQUEST, OTHER_PLAN_STEP)] });
            runViewsMock.mockResolvedValue([{ Success: true, Results: [{ ID: PLAN_STEP }, { ID: OTHER_PLAN_STEP }] }, { Success: true, Results: [{ ID: PRESENTING_RUN }] }]);
            const { resolver, seams } = turnResolver(planCardToken(PLAN_APPROVAL_DECISIONS.Approve));
            const result = await runTurn(resolver, provider);
            expect(result.success).toBe(false);
            expect(result.errorMessage).toMatch(/several plans/i);
            expect(request.Save).not.toHaveBeenCalled();
            expect(seams.executeAIAgent).not.toHaveBeenCalled();
            expect(seams.findChainablePredecessor).not.toHaveBeenCalled();
        });
    });

    it('a failed lookup stops the turn rather than treating the answer as a plain message', async () => {
        runViewMock.mockResolvedValue({ Success: false, ErrorMessage: 'view failed', Results: [] });
        const { resolver, seams } = turnResolver(planCardToken(PLAN_APPROVAL_DECISIONS.Approve));
        const result = await runTurn(resolver, provider);
        expect(result.success).toBe(false);
        expect(seams.executeAIAgent).not.toHaveBeenCalled();
    });
});

describe('RunAIAgentResolver.executeAIAgent: linking the answered plan request to the continuation run', () => {
    interface ExecuteCallable {
        executeAIAgent(...args: unknown[]): Promise<unknown>;
    }

    it('links the request it is handed to the run (ResumingAgentRunID) after the run', async () => {
        hoisted.events.length = 0;
        const request = planRequest();
        request.Status = 'Approved';
        const resolver = new RunAIAgentResolver();
        const seams = resolver as unknown as ResolverSeams;
        seams.GetUserFromPayload = vi.fn().mockReturnValue(USER);
        seams.validateAgent = vi.fn().mockResolvedValue({ ID: 'agent-1', Name: 'Planner' });
        seams.sanitizeEdgePreDiscoveryInData = vi.fn(async (d: unknown) => d);
        seams.runPostExecutionNotifications = vi.fn(async () => undefined);
        hoisted.runAgentInConversation.mockImplementation(async () => {
            hoisted.events.push('run');
            return { agentResult: { success: true, agentRun: { ID: NEW_RUN } }, conversationId: 'conv-1' };
        });
        const args: unknown[] = [{}, {}, 'agent-1', { sessionId: 's' }, JSON.stringify([{ role: 'user', content: 'x' }]), 's', pubSub];
        while (args.length <= ANSWERED_PLAN_REQUEST_ARG) args.push(undefined);
        args[SYNC_LAST_RUN] = PRESENTING_RUN;
        args[ANSWERED_PLAN_REQUEST_ARG] = request;

        await (resolver as unknown as ExecuteCallable).executeAIAgent(...args);

        expect(hoisted.events).toEqual(['run', 'save:Approved:linked']);
        expect(request.ResumingAgentRunID).toBe(NEW_RUN);
    });
});
