import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import type { Request, Response } from 'express';

vi.hoisted(() => {
    process.env.DB_HOST = process.env.DB_HOST || 'localhost';
    process.env.DB_DATABASE = process.env.DB_DATABASE || 'mj_unit_test';
    process.env.DB_USERNAME = process.env.DB_USERNAME || 'mj_unit_test_user';
    process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'mj_unit_test_pw';
});

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Resolver: noopDecorator, Mutation: noopDecorator, Query: noopDecorator, Subscription: noopDecorator,
        ObjectType: noopDecorator, InputType: noopDecorator, Field: noopDecorator, Arg: noopDecorator,
        Args: noopDecorator, Ctx: noopDecorator, PubSub: noopDecorator, Root: noopDecorator,
        Directive: noopDecorator, Authorized: noopDecorator, UseMiddleware: noopDecorator,
        createUnionType: () => class {},
        AuthorizationError: class AuthorizationError extends Error {},
        AuthenticationError: class AuthenticationError extends Error {},
        Float: class {}, Int: class {}, ID: class {},
    };
});

import { configInfo } from '../config.js';
import { CreateUnifiedAuthMiddleware } from '../context.js';
import { RunAIAgentResolver } from '../resolvers/RunAIAgentResolver.js';
import { SearchKnowledgeResolver } from '../resolvers/SearchKnowledgeResolver.js';
import { AIEngine } from '@memberjunction/aiengine';
import {
    ClearSearchContextPinningHooks,
    RegisterSearchContextPinningHook,
    SearchEngine,
} from '@memberjunction/search-engine';
import { UserInfo } from '@memberjunction/core';
import type { AppContext, UserPayload } from '../types.js';

function makeStreamingPostRequest(bodyText: string, path = '/'): { req: Request; readStarted: () => boolean } {
    const emitter = new EventEmitter();
    let started = false;
    const reqObj = Object.assign(emitter, {
        method: 'POST',
        path,
        url: path,
        headers: {
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(bodyText)),
        },
        readable: true,
        resume: vi.fn(),
        pause: vi.fn(),
        pipe: vi.fn(),
        unpipe: vi.fn(),
        destroy: vi.fn(),
        body: undefined as unknown,
    });
    const origOn = reqObj.on.bind(reqObj);
    reqObj.on = ((event: string | symbol, listener: (...args: unknown[]) => void) => {
        if (event === 'data') {
            started = true;
            queueMicrotask(() => {
                emitter.emit('data', Buffer.from(bodyText, 'utf8'));
                emitter.emit('end');
            });
        }
        return origOn(event, listener);
    }) as typeof reqObj.on;
    return { req: reqObj as unknown as Request, readStarted: () => started };
}

function makeMockResponse(): { res: Response; statusCode: () => number } {
    let code = 200;
    const res = {
        status: vi.fn((c: number) => {
            code = c;
            return res;
        }),
        json: vi.fn(() => res),
        setHeader: vi.fn(),
        getHeader: vi.fn(),
    } as unknown as Response;
    return { res, statusCode: () => code };
}

describe('SEC-28: unauthenticated pre-auth JSON body parsing & meetingGuestSharing default', () => {
    let originalMeetingGuest: typeof configInfo.magicLink;

    beforeEach(() => {
        originalMeetingGuest = configInfo.magicLink;
    });

    afterEach(() => {
        (configInfo as unknown as { magicLink: typeof configInfo.magicLink }).magicLink = originalMeetingGuest;
        vi.restoreAllMocks();
    });

    it('defaults magicLink.meetingGuestSharing.enabled to false (fail closed)', () => {
        expect(configInfo.magicLink?.meetingGuestSharing?.enabled).toBe(false);
    });

    it('rejects unauthenticated POST with 401 WITHOUT reading/parsing the body when meetingGuestSharing.enabled is false', async () => {
        (configInfo as unknown as { magicLink: { meetingGuestSharing: { enabled: boolean } } }).magicLink = {
            ...(originalMeetingGuest ?? {}),
            meetingGuestSharing: { enabled: false },
        };

        const middleware = CreateUnifiedAuthMiddleware([], { graphqlRootPath: '/' });
        const { req, readStarted } = makeStreamingPostRequest(
            JSON.stringify({ query: 'query { ResolveGuestMeetingPreview(joinCode: "ABC") { Success } }' }),
        );
        const { res, statusCode } = makeMockResponse();
        const next = vi.fn();

        await middleware(req, res, next);

        expect(readStarted()).toBe(false);
        expect(next).not.toHaveBeenCalled();
        expect(statusCode()).toBe(401);
    });

    it('rejects unauthenticated JSON bodies larger than 32kb even when meetingGuestSharing.enabled is true', async () => {
        (configInfo as unknown as { magicLink: { meetingGuestSharing: { enabled: boolean } } }).magicLink = {
            ...(originalMeetingGuest ?? {}),
            meetingGuestSharing: { enabled: true },
        };

        const middleware = CreateUnifiedAuthMiddleware([], { graphqlRootPath: '/' });
        const oversizedPadding = 'x'.repeat(40 * 1024);
        const oversizedBody = JSON.stringify({
            query: 'query { ResolveGuestMeetingPreview(joinCode: "ABC") { Success } }',
            variables: { pad: oversizedPadding },
        });
        const { req } = makeStreamingPostRequest(oversizedBody);
        const { res, statusCode } = makeMockResponse();
        const next = vi.fn();

        await middleware(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(statusCode()).toBe(401);
    });
});

describe('SEC-05 / SEC-07: RunAIAgentResolver refuses direct top-level invocation of Sub-Agent agents', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects child Sub-Agent and non-Flow Sub-Agent agents in validateAgent even when allowRootWorkflowSubAgent is true', async () => {
        const resolver = new RunAIAgentResolver();
        const validate = (
            resolver as unknown as {
                validateAgent: (
                    id: string,
                    user: UserInfo,
                    options?: { allowSubAgent?: boolean; allowRootWorkflowSubAgent?: boolean }
                ) => Promise<unknown>;
            }
        ).validateAgent.bind(resolver);
        const user = new UserInfo(null, { ID: 'u-1', Name: 'Alice', Email: 'a@example.com', Type: 'User' });

        const loopSubAgent = {
            ID: 'agent-sub-1',
            Name: 'Internal Sub-Agent',
            Status: 'Active',
            InvocationMode: 'Sub-Agent',
            ParentID: null,
            Type: 'Loop',
        };
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'GetAgentByID').mockReturnValue(loopSubAgent as never);
        vi.spyOn(AIEngine.Instance, 'CanUserRunAgent').mockResolvedValue(true);

        await expect(validate('agent-sub-1', user)).rejects.toThrow(/Sub-Agent.*cannot be invoked directly/i);
        await expect(validate('agent-sub-1', user, { allowRootWorkflowSubAgent: true })).rejects.toThrow(/Sub-Agent.*cannot be invoked directly/i);

        const childFlowSubAgent = {
            ID: 'agent-sub-flow-child',
            Name: 'Agent Spec Loader',
            Status: 'Active',
            InvocationMode: 'Sub-Agent',
            ParentID: 'parent-agent-1',
            Type: 'Flow',
        };
        vi.spyOn(AIEngine.Instance, 'GetAgentByID').mockReturnValue(childFlowSubAgent as never);
        await expect(validate('agent-sub-flow-child', user, { allowRootWorkflowSubAgent: true })).rejects.toThrow(/Sub-Agent.*cannot be invoked directly/i);
    });

    it('allows root Flow workflow Sub-Agents via RunAIAgent (allowRootWorkflowSubAgent) and any Sub-Agent via RunAIAgentSystemUser (allowSubAgent), while still refusing them in chat', async () => {
        const rootWorkflow = {
            ID: 'agent-workflow-1',
            Name: 'Inbox: Message Triage Workflow',
            Status: 'Active',
            InvocationMode: 'Sub-Agent',
            ParentID: null,
            Type: 'Flow',
        };
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'GetAgentByID').mockReturnValue(rootWorkflow as never);
        vi.spyOn(AIEngine.Instance, 'CanUserRunAgent').mockResolvedValue(true);

        const resolver = new RunAIAgentResolver();
        const validate = (
            resolver as unknown as {
                validateAgent: (
                    id: string,
                    user: UserInfo,
                    options?: { allowSubAgent?: boolean; allowRootWorkflowSubAgent?: boolean }
                ) => Promise<unknown>;
            }
        ).validateAgent.bind(resolver);
        const user = new UserInfo(null, { ID: 'u-1', Name: 'Alice', Email: 'a@example.com', Type: 'User' });

        // Chat / conversation path (default flags): refused
        await expect(validate('agent-workflow-1', user)).rejects.toThrow(/Sub-Agent.*cannot be invoked directly/i);
        // Workflows dashboard / RunAIAgent path: allowed for root Flow workflow
        await expect(validate('agent-workflow-1', user, { allowRootWorkflowSubAgent: true })).resolves.toBe(rootWorkflow);

        // System-user path (RunAIAgentSystemUser): allowed for any active Sub-Agent
        const childSubAgent = {
            ID: 'agent-sub-child',
            Name: 'Child Sub-Agent',
            Status: 'Active',
            InvocationMode: 'Sub-Agent',
            ParentID: 'parent-1',
            Type: 'Loop',
        };
        vi.spyOn(AIEngine.Instance, 'GetAgentByID').mockReturnValue(childSubAgent as never);
        await expect(validate('agent-sub-child', user, { allowSubAgent: true })).resolves.toBe(childSubAgent);
    });

    it('allows agents with InvocationMode === "Top-Level" or "Any"', async () => {
        const topAgent = {
            ID: 'agent-top-1',
            Name: 'Top Agent',
            Status: 'Active',
            InvocationMode: 'Top-Level',
        };
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'GetAgentByID').mockReturnValue(topAgent as never);
        vi.spyOn(AIEngine.Instance, 'CanUserRunAgent').mockResolvedValue(true);

        const resolver = new RunAIAgentResolver();
        const validate = (resolver as unknown as { validateAgent: (id: string, user: UserInfo) => Promise<unknown> }).validateAgent.bind(resolver);
        const user = new UserInfo(null, { ID: 'u-1', Name: 'Alice', Email: 'a@example.com', Type: 'User' });

        await expect(validate('agent-top-1', user)).resolves.toBe(topAgent);
    });
});

describe('MJServer startup middleware hook registration', () => {
    it('registers PreDelete alongside PreRunView, PostRunView, and PreSave during middleware boot', () => {
        const src = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
        expect(src).toContain("RegisterDataHook('PreRunView', mw.PreRunView.bind(mw))");
        expect(src).toContain("RegisterDataHook('PostRunView', mw.PostRunView.bind(mw))");
        expect(src).toContain("RegisterDataHook('PreSave', mw.PreSave.bind(mw))");
        expect(src).toContain("RegisterDataHook('PreDelete', mw.PreDelete.bind(mw))");
    });
});

describe('SEC-08 (MJServer): SearchKnowledgeResolver applies SearchContextPinningHook before search', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        ClearSearchContextPinningHooks();
    });

    afterEach(() => {
        ClearSearchContextPinningHooks();
    });

    it('locks PrimaryScopeRecordID via registered SearchContextPinningHook on SearchKnowledge', async () => {
        const TENANT_A = '11111111-1111-4111-8111-111111111111';
        const TENANT_B = '22222222-2222-4222-8222-222222222222';
        RegisterSearchContextPinningHook((ctx) => ({
            ...ctx,
            PrimaryScopeRecordID: TENANT_A,
        }));

        const searchSpy = vi.spyOn(SearchEngine.Instance, 'Search').mockResolvedValue({
            Success: true,
            Results: [],
            TotalCount: 0,
            ElapsedMs: 1,
            SourceCounts: { Vector: 0, FullText: 0, Entity: 0, Storage: 0 },
            Providers: [],
        });

        const user = new UserInfo(null, { ID: 'u-1', Name: 'Alice', Email: 'a@example.com', Type: 'User' });
        const resolver = new SearchKnowledgeResolver();
        const ctx = {
            userPayload: { email: user.Email, userRecord: user, sessionId: 's1' } as UserPayload,
        } as AppContext;

        await resolver.SearchKnowledge(
            'test query',
            10,
            undefined,
            undefined,
            undefined,
            { PrimaryScopeRecordID: TENANT_B },
            undefined,
            ctx,
        );

        expect(searchSpy).toHaveBeenCalledTimes(1);
        expect(searchSpy.mock.calls[0][0].SearchContext?.PrimaryScopeRecordID).toBe(TENANT_A);
    });
});
