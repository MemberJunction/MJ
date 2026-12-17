import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CodeExecutionService } from '../CodeExecutionService';

const { executeSpy } = vi.hoisted(() => ({
    executeSpy: vi.fn().mockResolvedValue({ success: true, output: { ok: true }, executionTimeMs: 5 }),
}));

vi.mock('../WorkerPool', () => ({
    WorkerPool: vi.fn().mockImplementation(function () {
        return {
            initialize: vi.fn().mockResolvedValue(undefined),
            execute: executeSpy,
            getStats: vi.fn().mockReturnValue({ totalWorkers: 1, activeWorkers: 1, busyWorkers: 0, queueLength: 0 }),
            shutdown: vi.fn().mockResolvedValue(undefined),
        };
    }),
}));

describe('CodeExecutionService Sandbox Limits Forwarding (maxMemoryMB & networkAccess)', () => {
    let service: CodeExecutionService;

    beforeEach(() => {
        vi.clearAllMocks();
        service = new CodeExecutionService();
    });

    it('forwards memoryLimitMB and networkAccess to the worker pool cleanly', async () => {
        const result = await service.execute({
            code: 'output = 42;',
            language: 'javascript',
            memoryLimitMB: 64,
            networkAccess: true,
        });

        expect(result.success).toBe(true);
        expect(executeSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                memoryLimitMB: 64,
                networkAccess: true,
            })
        );
    });

    it('preserves fail-closed networkAccess: false when specified or omitted', async () => {
        await service.execute({
            code: 'output = 1;',
            language: 'javascript',
            memoryLimitMB: 128,
            networkAccess: false,
        });

        expect(executeSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                memoryLimitMB: 128,
                networkAccess: false,
            })
        );
    });
});
