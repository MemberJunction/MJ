import { describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { AgentOperations } from '../AgentOperations.js';

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { Instance: { Config: vi.fn(), Agents: [{ Name: 'Example' }] } },
}));
vi.mock('@memberjunction/ai-agents', () => ({ AgentRunner: class { RunAgent = run; } }));

const detail = 'private execution details';
const caller = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Email: 'caller@example.com', IsActive: true });
const operations = new AgentOperations(caller, {} as IMetadataProvider);

describe('Failed task responses', () => {
    it('drops failed payloads, run diagnostics and final steps', async () => {
        run.mockResolvedValueOnce({ success: false, agentRun: { ErrorMessage: detail, FinalStep: detail }, payload: { detail } });
        const result = await operations.processOperation('executeAgent', { agentName: 'Example' });
        expect(JSON.stringify(result)).toBe(JSON.stringify({ success: false, errorMessage: 'The operation failed.' }));
    });

    it('does not treat an unmarked exception as a refusal', async () => {
        run.mockRejectedValueOnce(new Error('Access denied: ' + detail));
        const result = await operations.executeAgent({ agentName: 'Example' });
        expect(JSON.stringify(result)).toBe(JSON.stringify({ success: false, errorMessage: 'The operation failed.' }));
    });
});
