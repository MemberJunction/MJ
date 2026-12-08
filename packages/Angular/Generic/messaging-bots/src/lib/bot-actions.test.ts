import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import { MESSAGING_BOTS_ENTITY, MessagingBotsBuildAppPackageOperation, MessagingBotsGetIconOperation } from '@memberjunction/core-entities';
import { DownloadAgentIcon, DownloadBotPackage, SetBotStatus } from './bot-actions';
import { DownloadBase64File } from './download-base64-file';

vi.mock('./download-base64-file', () => ({ DownloadBase64File: vi.fn() }));

const BOT_ID = 'BBBBBBBB-0000-0000-0000-000000000001';

interface FakeBotRecord {
    Status: string;
    Load: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
    LatestResult: { CompleteMessage: string } | null;
}

function fakeRecord(loaded: boolean, saved: boolean): FakeBotRecord {
    return {
        Status: 'Active',
        Load: vi.fn().mockResolvedValue(loaded),
        Save: vi.fn().mockResolvedValue(saved),
        LatestResult: saved ? null : { CompleteMessage: 'Save denied.' },
    };
}

/** A provider that has only the members the bot actions use. */
function fakeProvider(record: FakeBotRecord): { Provider: IMetadataProvider; GetEntityObject: ReturnType<typeof vi.fn> } {
    const getEntityObject = vi.fn().mockResolvedValue(record);
    const provider = { CurrentUser: { ID: 'user-1' }, GetEntityObject: getEntityObject };
    // IMetadataProvider is large; the actions use only CurrentUser and GetEntityObject.
    return { Provider: provider as unknown as IMetadataProvider, GetEntityObject: getEntityObject };
}

describe('SetBotStatus', () => {
    it('sets the status and saves the bot', async () => {
        const record = fakeRecord(true, true);
        const { Provider, GetEntityObject } = fakeProvider(record);
        expect(await SetBotStatus(Provider, BOT_ID, 'Disabled')).toBeNull();
        expect(GetEntityObject).toHaveBeenCalledWith(MESSAGING_BOTS_ENTITY, Provider.CurrentUser);
        expect(record.Load).toHaveBeenCalledWith(BOT_ID);
        expect(record.Status).toBe('Disabled');
        expect(record.Save).toHaveBeenCalled();
    });

    it('returns a message when the bot is not found', async () => {
        const record = fakeRecord(false, true);
        expect(await SetBotStatus(fakeProvider(record).Provider, BOT_ID, 'Disabled')).toBe('The app was not found.');
        expect(record.Save).not.toHaveBeenCalled();
    });

    it('returns the save message when the save fails', async () => {
        const record = fakeRecord(true, false);
        expect(await SetBotStatus(fakeProvider(record).Provider, BOT_ID, 'Active')).toBe('Save denied.');
    });
});

describe('DownloadBotPackage', () => {
    const provider = fakeProvider(fakeRecord(true, true)).Provider;
    let execute: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        execute = vi.spyOn(MessagingBotsBuildAppPackageOperation.prototype, 'Execute');
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.mocked(DownloadBase64File).mockReset();
    });

    it('downloads the package', async () => {
        execute.mockResolvedValue({ Success: true, Output: { FileName: 'sage.zip', ZipBase64: 'UEs=' } });
        expect(await DownloadBotPackage(provider, BOT_ID)).toBeNull();
        expect(execute).toHaveBeenCalledWith({ BotID: BOT_ID }, { provider });
        expect(DownloadBase64File).toHaveBeenCalledWith('sage.zip', 'UEs=');
    });

    it('returns the error message when the build fails', async () => {
        execute.mockResolvedValue({ Success: false, ErrorMessage: 'No publisher details.' });
        expect(await DownloadBotPackage(provider, BOT_ID)).toBe('No publisher details.');
        expect(DownloadBase64File).not.toHaveBeenCalled();
    });

    it('returns a default message when the build fails with no message', async () => {
        execute.mockResolvedValue({ Success: false });
        expect(await DownloadBotPackage(provider, BOT_ID)).toBe('The Teams app could not be built.');
    });
});

describe('DownloadAgentIcon', () => {
    const provider = fakeProvider(fakeRecord(true, true)).Provider;

    afterEach(() => {
        vi.restoreAllMocks();
        vi.mocked(DownloadBase64File).mockReset();
    });

    it('downloads the 512 px icon of the agent as a PNG', async () => {
        const execute = vi.spyOn(MessagingBotsGetIconOperation.prototype, 'Execute').mockResolvedValue({ Success: true, Output: { PngBase64: 'iVBO', Source: 'Logo' } });
        expect(await DownloadAgentIcon(provider, 'AGENT-1', 'Sage Bot')).toBeNull();
        expect(execute).toHaveBeenCalledWith({ AgentID: 'AGENT-1', Size: 512 }, { provider });
        expect(DownloadBase64File).toHaveBeenCalledWith('sage-bot-icon.png', 'iVBO', 'image/png');
    });

    it('returns the error message when the icon cannot be made', async () => {
        vi.spyOn(MessagingBotsGetIconOperation.prototype, 'Execute').mockResolvedValue({ Success: false, ErrorMessage: 'No icon.' });
        expect(await DownloadAgentIcon(provider, null, 'MJ')).toBe('No icon.');
        expect(DownloadBase64File).not.toHaveBeenCalled();
    });
});
