/**
 * `mj ai agents run --timeout`: the run is cancelled at the deadline, and the command reports a
 * failure that names the run instead of waiting for it indefinitely.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

/** The parts of `ExecuteAgentParams` these tests read back. */
interface RunParams {
    cancellationToken?: AbortSignal;
    maxExecutionTimeMs?: number;
    onAgentRunCreated?: (agentRunId: string) => void | Promise<void>;
    agentTypeParams?: { executionMode?: string };
}

interface RunResult {
    success: boolean;
    agentRun: { ID: string; Status: string; Message: string | null; Steps: unknown[] };
}

const mocks = vi.hoisted(() => ({ runAgent: vi.fn() }));

vi.mock('../lib/mj-provider', () => ({
    InitializeMJProvider: vi.fn(async () => ({})),
    CloseMJProvider: vi.fn(async () => undefined),
    FlushStdout: vi.fn(async () => undefined),
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: {
        Users: [{ ID: 'user-1', Name: 'Admin', Email: 'admin@example.com', IsActive: true, UserRoles: [] }],
    },
}));

vi.mock('@memberjunction/core', () => ({
    UserInfo: class {},
    Metadata: class {},
    RunView: class {
        async RunView(params: { EntityName: string }) {
            return {
                Success: true,
                Results: params.EntityName === 'MJ: AI Agents' ? [{ ID: 'agent-1', Name: 'Lead Intake Flow' }] : [],
            };
        }
    },
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJAIAgentRunEntity: class {},
    MJAIAgentRunStepEntity: class {},
    MJAIPromptRunEntity: class {},
}));

vi.mock('@memberjunction/ai-core-plus', () => ({ MJAIAgentEntityExtended: class {} }));

vi.mock('@memberjunction/ai-agents', () => ({
    AgentRunner: class {
        RunAgent(params: RunParams): Promise<RunResult> {
            return mocks.runAgent(params);
        }
    },
}));

import { AgentService } from '../services/AgentService';
import { CANCELLATION_GRACE_MS } from '../lib/run-deadline';

function runResult(status: 'Completed' | 'Cancelled', message: string | null): RunResult {
    return { success: status === 'Completed', agentRun: { ID: 'run-1', Status: status, Message: message, Steps: [] } };
}

function lastRunParams(): RunParams {
    return mocks.runAgent.mock.calls[mocks.runAgent.mock.calls.length - 1][0] as RunParams;
}

describe('AgentService — --timeout', () => {
    let tempDir: string;
    let originalCwd: string;

    beforeEach(() => {
        // Each run writes its log under the working directory.
        originalCwd = process.cwd();
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-timeout-test-'));
        process.chdir(tempDir);
        mocks.runAgent.mockReset();
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        process.chdir(originalCwd);
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('cancels the run when the timeout elapses, and reports a timeout that names the run', async () => {
        mocks.runAgent.mockImplementation((params: RunParams) => new Promise<RunResult>((resolve) => {
            void params.onAgentRunCreated?.('run-1');
            params.cancellationToken?.addEventListener('abort', () => resolve(runResult('Cancelled', null)));
        }));

        const pending = new AgentService().ExecuteAgent('Lead Intake Flow', 'go', { timeout: 1000 });
        await vi.advanceTimersByTimeAsync(1000);
        const result = await pending;

        const params = lastRunParams();
        expect(params.cancellationToken?.aborted).toBe(true);
        expect(String(params.cancellationToken?.reason)).toContain('--timeout of 1000ms elapsed');
        // The framework's own limit sits just past ours, so ours is the one that fires.
        expect(params.maxExecutionTimeMs).toBe(1000 + CANCELLATION_GRACE_MS);
        expect(result.success).toBe(false);
        expect(result.error).toContain('Timed out after 1000ms (--timeout). Agent run run-1 was cancelled.');
    });

    it('stops waiting for a run that ignores the cancellation, and says its record may not be final', async () => {
        mocks.runAgent.mockImplementation((params: RunParams) => {
            void params.onAgentRunCreated?.('run-7');
            return new Promise<RunResult>(() => undefined);
        });

        const pending = new AgentService().ExecuteAgent('Lead Intake Flow', 'go', { timeout: 1000 });
        await vi.advanceTimersByTimeAsync(1000 + CANCELLATION_GRACE_MS);
        const result = await pending;

        expect(result.success).toBe(false);
        expect(result.error).toContain('Agent run run-7 had not stopped');
        expect(result.error).toContain('may not be final');
    });

    it('keeps the result of a run that completes while it is being cancelled', async () => {
        mocks.runAgent.mockImplementation((params: RunParams) => new Promise<RunResult>((resolve) => {
            params.cancellationToken?.addEventListener('abort', () => resolve(runResult('Completed', 'All done')));
        }));

        const pending = new AgentService().ExecuteAgent('Lead Intake Flow', 'go', { timeout: 1000 });
        await vi.advanceTimersByTimeAsync(1000);

        expect(await pending).toMatchObject({ success: true, result: 'All done' });
    });

    it('does not cancel a run that finishes in time', async () => {
        mocks.runAgent.mockResolvedValue(runResult('Completed', 'All done'));

        const result = await new AgentService().ExecuteAgent('Lead Intake Flow', 'go', { timeout: 1000 });
        await vi.advanceTimersByTimeAsync(5000);

        expect(result).toMatchObject({ success: true, result: 'All done' });
        expect(lastRunParams().cancellationToken?.aborted).toBe(false);
    });

    it('sets no deadline when no timeout is given, and still runs flows in-process', async () => {
        mocks.runAgent.mockResolvedValue(runResult('Completed', 'All done'));

        await new AgentService().ExecuteAgent('Lead Intake Flow', 'go');

        expect(lastRunParams().maxExecutionTimeMs).toBeUndefined();
        expect(lastRunParams().cancellationToken).toBeUndefined();
        expect(lastRunParams().agentTypeParams).toEqual({ executionMode: 'inRun' });
    });
});
