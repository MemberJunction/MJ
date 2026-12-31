/**
 * `mj ai agents run --payload` / `--payload-file`: how a Flow agent is given its inputs from the CLI.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

/** The parts of `ExecuteAgentParams` these tests read back. */
interface RunParams {
    payload?: Record<string, unknown>;
    conversationMessages: Array<{ role: string; content: string }>;
    agentTypeParams?: { executionMode?: string };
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
        RunAgent(params: RunParams): Promise<unknown> {
            return mocks.runAgent(params);
        }
    },
}));

import { ReadAgentPayload } from '../lib/agent-payload';
import { AgentService } from '../services/AgentService';
import { ValidationService } from '../services/ValidationService';

let tempDir: string;
let originalCwd: string;

beforeEach(() => {
    // Each run writes its log under the working directory.
    originalCwd = process.cwd();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicli-payload-test-'));
    process.chdir(tempDir);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    mocks.runAgent.mockReset().mockResolvedValue({
        success: true,
        agentRun: { ID: 'run-1', Status: 'Completed', Message: 'All done', Steps: [] },
    });
});

afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('ReadAgentPayload', () => {
    it('reads the payload from the flag or from a file, and is undefined when neither is given', () => {
        fs.writeFileSync('payload.json', '{\n  "lead": { "name": "Ada" }\n}\n');

        expect(ReadAgentPayload({ Json: '{"topic":"Q3"}' })).toEqual({ topic: 'Q3' });
        expect(ReadAgentPayload({ FilePath: 'payload.json' })).toEqual({ lead: { name: 'Ada' } });
        expect(ReadAgentPayload({ Json: '{}' })).toEqual({});
        expect(ReadAgentPayload({})).toBeUndefined();
    });

    it.each([
        ['{topic: "Q3"}', /^--payload is not valid JSON: .+Example: /],
        ['', /^--payload is not valid JSON/],
        ['["Q3"]', /^--payload must be a JSON object, .+, not an array\.$/],
        ['"Q3"', /^--payload must be a JSON object, .+, not a string\.$/],
        ['null', /^--payload must be a JSON object, .+, not null\.$/],
    ])('refuses %j before the run starts', (Json, message) => {
        expect(() => ReadAgentPayload({ Json })).toThrow(message);
    });

    it('names the file it could not read or parse', () => {
        fs.writeFileSync('bad.json', '[1]');

        expect(() => ReadAgentPayload({ FilePath: 'missing.json' })).toThrow(/^--payload-file missing\.json could not be read: /);
        expect(() => ReadAgentPayload({ FilePath: 'bad.json' })).toThrow(/^--payload-file bad\.json must be a JSON object/);
    });
});

describe('AgentService with a payload', () => {
    const PAYLOAD = { lead: { name: 'Ada' } };
    const lastRun = (): RunParams => mocks.runAgent.mock.calls[0][0] as RunParams;

    it.each([{ verbose: false }, { verbose: true }])('starts the run with the payload and no user message (%o)', async (options) => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const result = await new AgentService().ExecuteAgent('Lead Intake Flow', '', { ...options, Payload: PAYLOAD });

        expect(result.success).toBe(true);
        expect(lastRun().payload).toEqual(PAYLOAD);
        expect(lastRun().conversationMessages).toEqual([]);
        expect(lastRun().agentTypeParams).toEqual({ executionMode: 'inRun' });
    });

    it('sends a prompt as well when both are given', async () => {
        await new AgentService().ExecuteAgent('Lead Intake Flow', 'Be brief', { Payload: PAYLOAD });

        expect(lastRun().payload).toEqual(PAYLOAD);
        expect(lastRun().conversationMessages).toEqual([{ role: 'user', content: 'Be brief' }]);
    });

    it('is unchanged without one: the prompt follows the conversation so far', async () => {
        const conversationMessages = [{ role: 'user' as const, content: 'Hi' }, { role: 'assistant' as const, content: 'Hello' }];
        await new AgentService().ExecuteAgent('Lead Intake Flow', 'Next', { conversationMessages });

        expect(lastRun().payload).toBeUndefined();
        expect(lastRun().conversationMessages).toEqual([...conversationMessages, { role: 'user', content: 'Next' }]);
        expect(conversationMessages).toHaveLength(2);
    });
});

describe('ValidationService with a payload', () => {
    it('makes the prompt optional, and still requires one of the two', async () => {
        const validator = new ValidationService();

        await expect(validator.ValidateAgentInput('Lead Intake Flow', undefined, false, true)).resolves.toBeUndefined();
        await expect(validator.ValidateAgentInput('Lead Intake Flow', undefined, false, false)).rejects.toThrow('No prompt or payload provided');
    });
});
