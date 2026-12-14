/**
 * `TaskGraph.Cancel` and `TaskGraph.GetStatus`: who may act on a workflow run, and which IDs they accept.
 * `TaskGraph.Submit`: which sessions may call it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';

const hoisted = vi.hoisted(() => ({
    cancel: vi.fn(),
    submit: vi.fn(),
}));

vi.mock('../TaskGraphService', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../TaskGraphService')>();
    return {
        ...actual,
        TaskGraphService: class {
            Cancel(...args: unknown[]) {
                return hoisted.cancel(...args);
            }
            Submit(...args: unknown[]) {
                return hoisted.submit(...args);
            }
        },
    };
});

import { TaskGraphCancelServerOperation, TaskGraphGetStatusServerOperation, TaskGraphSubmitServerOperation } from '../operations/TaskGraphOperations';

const GRAPH_ID = '6F1D2C3B-4A5E-4F60-8172-93A4B5C6D7E8';
const OWNER_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_USER = { ID: '99999999-8888-4777-8666-555555555555', Type: 'User' } as unknown as UserInfo;

/** A provider whose `MJ: Tasks` rows are the graph's parent, submitted by `OWNER_ID`. */
function provider(): IMetadataProvider {
    return {
        GetEntityObject: vi.fn(async () => ({
            ID: GRAPH_ID,
            Status: 'In Progress',
            InputPayload: JSON.stringify({ submittedByUserID: OWNER_ID }),
            Load: async () => true,
        })),
    } as unknown as IMetadataProvider;
}

type Execute = (input: Record<string, unknown>, p: IMetadataProvider, u: UserInfo) => Promise<Record<string, unknown>>;

function execute(op: object, input: Record<string, unknown>, user: UserInfo): Promise<Record<string, unknown>> {
    const callable = op as unknown as { InternalExecute: Execute };
    return callable.InternalExecute.call(op, input, provider(), user);
}

const runView = vi.fn();

beforeEach(() => {
    hoisted.cancel.mockReset().mockResolvedValue({ Success: true, Cancelled: true, UncancelledTaskNames: [] });
    hoisted.submit.mockReset().mockResolvedValue({ Success: true, ParentTaskID: GRAPH_ID });
    runView.mockReset().mockResolvedValue({ Success: true, Results: [] });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView } as unknown as RunView);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('TaskGraph.Cancel', () => {
    it('returns success false for a user other than the run owner, and cancels nothing', async () => {
        const output = await execute(new TaskGraphCancelServerOperation(), { parentTaskID: GRAPH_ID }, OTHER_USER);

        expect(hoisted.cancel).not.toHaveBeenCalled();
        expect(output).toMatchObject({ success: false });
    });

    it('cancels for the run owner', async () => {
        const output = await execute(new TaskGraphCancelServerOperation(), { parentTaskID: GRAPH_ID }, { ID: OWNER_ID, Type: 'User' } as unknown as UserInfo);

        expect(hoisted.cancel).toHaveBeenCalled();
        expect(output).toMatchObject({ success: true });
    });
});

describe('TaskGraph.GetStatus', () => {
    it('returns success false for a user other than the run owner, and reads no steps', async () => {
        const output = await execute(new TaskGraphGetStatusServerOperation(), { parentTaskID: GRAPH_ID }, OTHER_USER);

        expect(runView).not.toHaveBeenCalled();
        expect(output).toMatchObject({ success: false });
    });
});

describe('parentTaskID must be a UUID', () => {
    const OWNER_TYPE_USER = { ID: OWNER_ID, Type: 'Owner' } as unknown as UserInfo;
    const NOT_A_UUID = "not-a-uuid'";

    it('GetStatus returns success false for an ID that is not a UUID and builds no filter from it', async () => {
        const output = await execute(new TaskGraphGetStatusServerOperation(), { parentTaskID: NOT_A_UUID }, OWNER_TYPE_USER);

        expect(runView).not.toHaveBeenCalled();
        expect(output).toMatchObject({ success: false });
    });

    it('Cancel returns success false for an ID that is not a UUID and cancels nothing', async () => {
        const output = await execute(new TaskGraphCancelServerOperation(), { parentTaskID: NOT_A_UUID }, OWNER_TYPE_USER);

        expect(hoisted.cancel).not.toHaveBeenCalled();
        expect(output).toMatchObject({ success: false });
    });
});

describe('TaskGraph.Submit', () => {
    const SPEC = { workflowName: 'W', continuation: 'none', tasks: [] };

    it.each([
        ['an anonymous Magic Link session', { IsMagicLinkAnonymous: true }],
        ['a resource-scoped Magic Link session', { MagicLinkScope: { ResourceID: 'r-1', ResourceType: 'Dashboards' } }],
    ])('returns success false for %s and submits nothing', async (_label, session) => {
        const user = { ID: OWNER_ID, Type: 'Owner', ...session } as unknown as UserInfo;

        const output = await execute(new TaskGraphSubmitServerOperation(), { spec: SPEC, environmentID: 'env' }, user);

        expect(hoisted.submit).not.toHaveBeenCalled();
        expect(output).toMatchObject({ success: false });
    });

    it('submits for a regular session', async () => {
        const output = await execute(new TaskGraphSubmitServerOperation(), { spec: SPEC, environmentID: 'env' }, OTHER_USER);

        expect(hoisted.submit).toHaveBeenCalled();
        expect(output).toMatchObject({ success: true });
    });
});
