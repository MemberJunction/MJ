import { describe, it, expect } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJRecordProcessEntity } from '@memberjunction/core-entities';
import { RecordProcessExecutor } from '../RecordProcessExecutor';

describe('RecordProcessExecutor Status & OnDemandEnabled gates', () => {
    const exec = new RecordProcessExecutor();
    const user = { ID: 'u-1', Name: 'Admin' } as unknown as UserInfo;

    it('refuses to run a Record Process whose Status is not Active', async () => {
        const rp = {
            ID: 'rp-1',
            Name: 'Disabled Process',
            Status: 'Disabled',
            OnDemandEnabled: true,
        } as unknown as MJRecordProcessEntity;

        await expect(exec.Run(rp, { ContextUser: user, TriggeredBy: 'OnDemand' })).rejects.toThrow(
            /Status is 'Disabled'/,
        );
    });

    it('refuses OnDemand execution when OnDemandEnabled is false', async () => {
        const rp = {
            ID: 'rp-2',
            Name: 'Scheduled Only Process',
            Status: 'Active',
            OnDemandEnabled: false,
        } as unknown as MJRecordProcessEntity;

        await expect(exec.Run(rp, { ContextUser: user, TriggeredBy: 'OnDemand' })).rejects.toThrow(
            /OnDemandEnabled is false/,
        );
    });
});
