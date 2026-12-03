/**
 * A provider-scoped MessagingBotEngine reads and writes the Teams publisher details through the
 * ApplicationSettingEngine of the same provider, not the global one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import { ApplicationSettingEngine } from '../engines/ApplicationSettingEngine';
import { MessagingBotEngine } from '../engines/MessagingBotEngine';

/** A setting engine stand-in that holds publisher details named `publisher`. */
function settingEngineWith(publisher: string) {
    return {
        GetSetting: vi.fn(() => JSON.stringify({ PublisherName: publisher, WebsiteURL: 'w', PrivacyURL: 'p', TermsURL: 't' })),
        SetSetting: vi.fn(async () => true),
    };
}

describe('MessagingBotEngine on a non-default provider', () => {
    const providerB = { InstanceConnectionString: 'mssql://messaging-bot-engine-b' } as unknown as IMetadataProvider;

    afterEach(() => vi.restoreAllMocks());

    it('reads and saves the publisher details through the setting engine of its provider', async () => {
        const globalSettings = settingEngineWith('Global');
        const scopedSettings = settingEngineWith('B');
        vi.spyOn(ApplicationSettingEngine, 'Instance', 'get').mockReturnValue(globalSettings as unknown as ApplicationSettingEngine);
        const lookup = vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue(scopedSettings as unknown as ApplicationSettingEngine);
        const engine = MessagingBotEngine.GetProviderInstance(providerB, MessagingBotEngine) as MessagingBotEngine;

        expect(engine.TeamsPublisherDetails?.PublisherName).toBe('B');
        await engine.SaveTeamsPublisherDetails({ PublisherName: 'B2', WebsiteURL: 'w', PrivacyURL: 'p', TermsURL: 't' });

        expect(lookup).toHaveBeenCalledWith(providerB, ApplicationSettingEngine);
        expect(scopedSettings.SetSetting).toHaveBeenCalled();
        expect(globalSettings.SetSetting).not.toHaveBeenCalled();
    });
});
