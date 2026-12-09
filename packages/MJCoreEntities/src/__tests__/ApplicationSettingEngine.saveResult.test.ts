/**
 * A failed setting save gives the reason of the failure to the caller.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import { ApplicationSettingEngine } from '../engines/ApplicationSettingEngine';
import type { MJApplicationSettingEntity } from '../generated/entity_subclasses';

/** A setting record whose save fails with `message`. */
function failingSetting(message: string): MJApplicationSettingEntity {
    return {
        ID: 'setting-1',
        NewRecord: vi.fn(),
        Save: vi.fn(async () => false),
        LatestResult: { CompleteMessage: message },
    } as unknown as MJApplicationSettingEntity;
}

describe('ApplicationSettingEngine.SaveSetting', () => {
    afterEach(() => vi.restoreAllMocks());

    it('gives the reason when the save fails', async () => {
        const provider = {
            InstanceConnectionString: 'mssql://application-setting-save-result',
            GetEntityObject: vi.fn(async () => failingSetting('User does not have permission to create MJ: Application Settings')),
        } as unknown as IMetadataProvider;
        const engine = ApplicationSettingEngine.GetProviderInstance(provider, ApplicationSettingEngine) as ApplicationSettingEngine;
        vi.spyOn(engine, 'ApplicationSettings', 'get').mockReturnValue([]);

        const result = await engine.SaveSetting('Some Setting', 'value');

        expect(result).toEqual({ Success: false, ErrorMessage: 'User does not have permission to create MJ: Application Settings' });
    });
});
