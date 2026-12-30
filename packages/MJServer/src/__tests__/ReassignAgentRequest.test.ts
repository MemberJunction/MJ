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
    return {
        ...Object.fromEntries(exportNames.map((name) => [name, decoratorFactory])),
        AuthorizationError: class AuthorizationError extends Error {},
        AuthenticationError: class AuthenticationError extends Error {},
    };
});

vi.mock('../config.js', () => ({
    configInfo: {
        baseUrl: 'http://localhost',
        graphqlPort: 4000,
        graphqlRootPath: '/',
        apiRootPath: '/',
        databaseSettings: { requestTimeout: 30000 },
    },
    LoadConfig: vi.fn(),
    mj_core_schema: '__mj',
}));

const { mockSystemUser, mockAIEngineConfig, mockSendNotification } = vi.hoisted(() => ({
    mockSystemUser: {
        ID: '00000000-0000-4000-8000-000000000001',
        Email: 'system@memberjunction.com',
        Type: 'Owner',
    },
    mockAIEngineConfig: vi.fn().mockResolvedValue(undefined),
    mockSendNotification: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: {
        Instance: {
            GetSystemUser: vi.fn(() => mockSystemUser),
        },
    },
}));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: mockAIEngineConfig,
            Agents: [{ ID: 'agent-1', Name: 'Sage' }],
        },
    },
    GetAttachmentService: vi.fn(),
}));

vi.mock('@memberjunction/notifications', () => ({
    NotificationEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            SendNotification: mockSendNotification,
        },
    },
}));

import { EntityPermissionType, ServerOperationScopeManager, UserInfo } from '@memberjunction/core';
import { RunAIAgentResolver } from '../resolvers/RunAIAgentResolver.js';
import type { AppContext } from '../types.js';

interface FakeAgentRequest {
    ID: string;
    Status: string;
    RequestForUserID: string | null;
    AgentID: string;
    Request: string;
    Comments: string | null;
    Load: ReturnType<typeof vi.fn>;
    CheckPermissions: ReturnType<typeof vi.fn>;
    Validate: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
}

const CALLER_USER = {
    ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    Email: 'alice@example.com',
    Type: 'User',
} as UserInfo;

const NEW_ASSIGNEE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REQUEST_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function createFakeRequest(overrides?: Partial<FakeAgentRequest>): FakeAgentRequest {
    return {
        ID: REQUEST_ID,
        Status: 'Requested',
        RequestForUserID: CALLER_USER.ID,
        AgentID: 'agent-1',
        Request: 'Please approve deployment',
        Comments: null,
        Load: vi.fn().mockResolvedValue(true),
        CheckPermissions: vi.fn().mockReturnValue(true),
        Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
        Save: vi.fn().mockResolvedValue(true),
        ...overrides,
    };
}

describe('RunAIAgentResolver.ReassignAgentRequest — RLS + ImmutableOwnership trigger compatibility', () => {
    let resolver: RunAIAgentResolver;

    beforeEach(() => {
        vi.clearAllMocks();
        resolver = new RunAIAgentResolver();
        vi.spyOn(resolver, 'GetUserFromPayload').mockReturnValue(CALLER_USER);
    });

    it('validates under caller inside ClientCrudBoundary and persists under System user so immutable ownership trigger and UPDATE RLS allow authorized reassignment', async () => {
        let validateSawDirectClientCrud = false;
        let saveSawDirectClientCrud = false;

        const callerRequest = createFakeRequest({
            Validate: vi.fn().mockImplementation(() => {
                validateSawDirectClientCrud = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
                return { Success: true, Errors: [] };
            }),
        });
        const systemRequest = createFakeRequest({
            Save: vi.fn().mockImplementation(async () => {
                saveSawDirectClientCrud = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
                return true;
            }),
        });

        const getEntityObject = vi.fn().mockImplementation(async (_name: string, user: UserInfo) => {
            return user === CALLER_USER ? callerRequest : systemRequest;
        });

        const ctx = {
            userPayload: { email: CALLER_USER.Email, userRecord: CALLER_USER },
            providers: [{
                type: 'Read-Write',
                provider: {
                    GetEntityObject: getEntityObject,
                    RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: NEW_ASSIGNEE_ID }] }),
                },
            }],
        } as unknown as AppContext;

        const result = await resolver.ReassignAgentRequest(REQUEST_ID, NEW_ASSIGNEE_ID, ctx, 'Out on PTO');

        expect(result.success).toBe(true);
        expect(callerRequest.CheckPermissions).toHaveBeenCalledWith(EntityPermissionType.Update, false);
        expect(callerRequest.Validate).toHaveBeenCalledTimes(1);
        expect(validateSawDirectClientCrud).toBe(true);
        // Caller entity itself must NOT execute DB UPDATE directly (would trip trgAIAgentRequest_ImmutableOwnership + UPDATE RLS)
        expect(callerRequest.Save).not.toHaveBeenCalled();

        // System entity persists the validated reassignment inside ClientCrudBoundary
        expect(getEntityObject).toHaveBeenCalledWith('MJ: AI Agent Requests', CALLER_USER);
        expect(getEntityObject).toHaveBeenCalledWith('MJ: AI Agent Requests', mockSystemUser);
        expect(systemRequest.RequestForUserID).toBe(NEW_ASSIGNEE_ID);
        expect(systemRequest.Comments).toContain('Out on PTO');
        expect(systemRequest.Save).toHaveBeenCalledTimes(1);
        expect(saveSawDirectClientCrud).toBe(true);
    });

    it('rejects reassignment before elevating to System when caller Validate() fails (e.g. Canon frozen field or non-owner)', async () => {
        const callerRequest = createFakeRequest({
            Validate: vi.fn().mockReturnValue({
                Success: false,
                Errors: [{ Message: 'RequestForUserID on a Canon governance request is frozen after creation.' }],
            }),
        });
        const getEntityObject = vi.fn().mockResolvedValue(callerRequest);

        const ctx = {
            userPayload: { email: CALLER_USER.Email, userRecord: CALLER_USER },
            providers: [{
                type: 'Read-Write',
                provider: {
                    GetEntityObject: getEntityObject,
                    RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: NEW_ASSIGNEE_ID }] }),
                },
            }],
        } as unknown as AppContext;

        const result = await resolver.ReassignAgentRequest(REQUEST_ID, NEW_ASSIGNEE_ID, ctx);

        expect(result.success).toBe(false);
        expect(result.errorMessage).toContain('frozen after creation');
        // Never fetches or saves under System user
        expect(getEntityObject).toHaveBeenCalledTimes(1);
        expect(getEntityObject).toHaveBeenCalledWith('MJ: AI Agent Requests', CALLER_USER);
    });

    it('rejects reassignment before elevating to System when caller lacks Update entity permission', async () => {
        const callerRequest = createFakeRequest({
            CheckPermissions: vi.fn().mockReturnValue(false),
        });
        const getEntityObject = vi.fn().mockResolvedValue(callerRequest);

        const ctx = {
            userPayload: { email: CALLER_USER.Email, userRecord: CALLER_USER },
            providers: [{
                type: 'Read-Write',
                provider: {
                    GetEntityObject: getEntityObject,
                    RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: NEW_ASSIGNEE_ID }] }),
                },
            }],
        } as unknown as AppContext;

        const result = await resolver.ReassignAgentRequest(REQUEST_ID, NEW_ASSIGNEE_ID, ctx);

        expect(result.success).toBe(false);
        expect(result.errorMessage).toContain('permission to update');
        expect(callerRequest.Validate).not.toHaveBeenCalled();
        expect(getEntityObject).toHaveBeenCalledTimes(1);
    });
});
