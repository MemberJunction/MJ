import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    MESSAGING_APPS_ENTITY,
    MessagingAppsBuildManifestOperation,
    SLACK_PROVIDER_NAME,
    TEAMS_PROVIDER_NAME,
} from '@memberjunction/core-entities';
import { DeleteMessagingApp, DownloadTeamsAppPackage, FetchSlackManifest, SetAppStatus } from './app-actions';
import { DownloadBase64File } from './download-base64-file';

vi.mock('./download-base64-file', () => ({ DownloadBase64File: vi.fn() }));

const APP_ID = 'BBBBBBBB-0000-0000-0000-000000000001';

interface FakeAppRecord {
    Status: string;
    Load: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
    Delete: ReturnType<typeof vi.fn>;
    LatestResult: { CompleteMessage: string } | null;
}

function fakeRecord(loaded: boolean, saved: boolean, deleted = true): FakeAppRecord {
    return {
        Status: 'Active',
        Load: vi.fn().mockResolvedValue(loaded),
        Save: vi.fn().mockResolvedValue(saved),
        Delete: vi.fn().mockResolvedValue(deleted),
        LatestResult: saved && deleted ? null : { CompleteMessage: saved ? 'Delete denied.' : 'Save denied.' },
    };
}

/** A provider that has only the members the app actions use. */
function fakeProvider(record: FakeAppRecord): { Provider: IMetadataProvider; GetEntityObject: ReturnType<typeof vi.fn> } {
    const getEntityObject = vi.fn().mockResolvedValue(record);
    const provider = { CurrentUser: { ID: 'user-1' }, GetEntityObject: getEntityObject };
    // IMetadataProvider is large; the actions use only CurrentUser and GetEntityObject.
    return { Provider: provider as unknown as IMetadataProvider, GetEntityObject: getEntityObject };
}

describe('SetAppStatus', () => {
    it('sets the status and saves the app', async () => {
        const record = fakeRecord(true, true);
        const { Provider, GetEntityObject } = fakeProvider(record);
        expect(await SetAppStatus(Provider, APP_ID, 'Disabled')).toBeNull();
        expect(GetEntityObject).toHaveBeenCalledWith(MESSAGING_APPS_ENTITY, Provider.CurrentUser);
        expect(record.Load).toHaveBeenCalledWith(APP_ID);
        expect(record.Status).toBe('Disabled');
        expect(record.Save).toHaveBeenCalled();
    });

    it('returns a message when the app is not found', async () => {
        const record = fakeRecord(false, true);
        expect(await SetAppStatus(fakeProvider(record).Provider, APP_ID, 'Disabled')).toBe('The app was not found.');
        expect(record.Save).not.toHaveBeenCalled();
    });

    it('returns the save message when the save fails', async () => {
        const record = fakeRecord(true, false);
        expect(await SetAppStatus(fakeProvider(record).Provider, APP_ID, 'Active')).toBe('Save denied.');
    });
});

describe('DeleteMessagingApp', () => {
    it('loads and deletes the app through standard entity Delete()', async () => {
        const record = fakeRecord(true, true, true);
        const { Provider, GetEntityObject } = fakeProvider(record);
        expect(await DeleteMessagingApp(Provider, APP_ID)).toBeNull();
        expect(GetEntityObject).toHaveBeenCalledWith(MESSAGING_APPS_ENTITY, Provider.CurrentUser);
        expect(record.Load).toHaveBeenCalledWith(APP_ID);
        expect(record.Delete).toHaveBeenCalled();
    });

    it('returns a message when the app is not found', async () => {
        const record = fakeRecord(false, true, true);
        expect(await DeleteMessagingApp(fakeProvider(record).Provider, APP_ID)).toBe(
            'The app was not found. Another user may have deleted it.',
        );
        expect(record.Delete).not.toHaveBeenCalled();
    });

    it('returns the delete error message when Delete() fails', async () => {
        const record = fakeRecord(true, true, false);
        expect(await DeleteMessagingApp(fakeProvider(record).Provider, APP_ID)).toBe('Delete denied.');
    });
});

describe('DownloadTeamsAppPackage', () => {
    const provider = fakeProvider(fakeRecord(true, true)).Provider;
    let execute: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        execute = vi.spyOn(MessagingAppsBuildManifestOperation.prototype, 'Execute');
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.mocked(DownloadBase64File).mockReset();
    });

    it('downloads the package', async () => {
        execute.mockResolvedValue({
            Success: true,
            Output: { ProviderName: TEAMS_PROVIDER_NAME, FileName: 'sage.zip', ZipBase64: 'UEs=' },
        });
        expect(await DownloadTeamsAppPackage(provider, APP_ID)).toBeNull();
        expect(execute).toHaveBeenCalledWith({ AppID: APP_ID, ProviderName: TEAMS_PROVIDER_NAME }, { provider });
        expect(DownloadBase64File).toHaveBeenCalledWith('sage.zip', 'UEs=');
    });

    it('returns the error message when the build fails', async () => {
        execute.mockResolvedValue({ Success: false, ErrorMessage: 'No publisher details.' });
        expect(await DownloadTeamsAppPackage(provider, APP_ID)).toBe('No publisher details.');
        expect(DownloadBase64File).not.toHaveBeenCalled();
    });

    it('returns a default message when the build fails with no message', async () => {
        execute.mockResolvedValue({ Success: false });
        expect(await DownloadTeamsAppPackage(provider, APP_ID)).toBe('The Teams app could not be built.');
    });
});

describe('FetchSlackManifest', () => {
    const provider = fakeProvider(fakeRecord(true, true)).Provider;

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('calls MessagingAppsBuildManifestOperation for Slack and returns the output', async () => {
        const execute = vi.spyOn(MessagingAppsBuildManifestOperation.prototype, 'Execute').mockResolvedValue({
            Success: true,
            Output: {
                ProviderName: SLACK_PROVIDER_NAME,
                ManifestJSON: '{"name":"Sage"}',
                CreateAppURL: 'https://api.slack.com/apps?new_app=1',
                WebhookPath: 'sage',
            },
        });
        const result = await FetchSlackManifest(provider, { Name: 'Sage', ShortDescription: 'Helps.' });
        expect(execute).toHaveBeenCalledWith({ Name: 'Sage', ShortDescription: 'Helps.', ProviderName: SLACK_PROVIDER_NAME }, { provider });
        expect(result.Error).toBeNull();
        expect(result.Output?.WebhookPath).toBe('sage');
    });
});
