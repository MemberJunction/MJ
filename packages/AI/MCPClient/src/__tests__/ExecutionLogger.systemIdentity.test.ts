import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { ExecutionLogger } from '../ExecutionLogger.js';
import type { MCPLoggingConfig } from '../types.js';

/**
 * The tool-call log is the server's own record. A caller who may not write log rows (the stock `UI`
 * role) must still appear in it, and as themselves (#7920).
 */
const CALLER = { ID: 'caller-id', Name: 'Dana', Email: 'dana@example.com' } as unknown as UserInfo;
const SYSTEM = { ID: 'system-id', Name: 'System', Email: 'system@example.com' } as unknown as UserInfo;
const CONFIG = { logToolCalls: true, logInputParameters: false, logOutputContent: false } as MCPLoggingConfig;

/** A provider that saves log rows for the system user only. */
function stubProvider() {
    const row = {
        ID: 'log-1', UserID: '', Success: false, ErrorMessage: '', NewRecord: () => undefined, Load: async () => true,
        Save: async () => writers[writers.length - 1] === SYSTEM.ID, LatestResult: { Message: 'refused', CompleteMessage: 'refused' },
    };
    const writers: string[] = [];
    const provider = {
        GetEntityObject: async (_name: string, user: UserInfo) => { writers.push(user.ID); return row; },
    } as unknown as IMetadataProvider;
    return { provider, row, writers };
}

describe('ExecutionLogger identity', () => {
    let errors: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { errors = vi.spyOn(console, 'error').mockImplementation(() => undefined); });
    afterEach(() => vi.restoreAllMocks());

    it('logs a tool call by a caller who may not write log rows, under that caller\'s ID', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM);
        const { provider, row, writers } = stubProvider();
        const logger = new ExecutionLogger();
        const id = await logger.StartLog('conn-1', undefined, 'search', {}, CONFIG, CALLER, provider);
        expect(id).toBe('log-1');
        expect(row.UserID).toBe(CALLER.ID);
        await logger.FailLog(id, new Error('timed out'), 5, CALLER, provider);
        expect(row.ErrorMessage).toBe('timed out');
        expect(writers).toEqual([SYSTEM.ID, SYSTEM.ID]);
        expect(errors).not.toHaveBeenCalled();
    });

    it('writes as the caller when there is no system user, and reports a refused completion', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        const { provider, writers } = stubProvider();
        await new ExecutionLogger().FailLog('log-1', 'timed out', 5, CALLER, provider);
        expect(writers).toEqual([CALLER.ID]);
        expect(errors).toHaveBeenCalledTimes(1);
    });
});
