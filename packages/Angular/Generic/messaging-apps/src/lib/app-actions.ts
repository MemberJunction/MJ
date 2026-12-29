import type { IMetadataProvider } from '@memberjunction/core';
import {
    MESSAGING_APPS_ENTITY,
    MessagingAppsBuildManifestOperation,
    SLACK_PROVIDER_NAME,
    TEAMS_PROVIDER_NAME,
    type MessagingAppsBuildManifestInput,
    type MessagingAppsBuildManifestOutput,
    type MJMessagingAppEntity,
    type MJMessagingAppEntityExtended,
} from '@memberjunction/core-entities';
import { DownloadBase64File } from './download-base64-file';

/**
 * Sets the status of an app with a normal entity save.
 * @returns null when the app is saved, else the error message.
 */
export async function SetAppStatus(provider: IMetadataProvider, appID: string, status: MJMessagingAppEntity['Status']): Promise<string | null> {
    const record = await provider.GetEntityObject<MJMessagingAppEntityExtended>(MESSAGING_APPS_ENTITY, provider.CurrentUser);
    if (!(await record.Load(appID))) {
        return 'The app was not found.';
    }
    record.Status = status;
    if (!(await record.Save())) {
        return record.LatestResult?.CompleteMessage ?? 'The save failed.';
    }
    return null;
}

/**
 * Deletes an app via standard `MJMessagingAppEntityExtended.Delete()`, which cascades its agent assignments
 * and cleans up its unreferenced credential.
 * @returns null when deleted, else the error message.
 */
export async function DeleteMessagingApp(provider: IMetadataProvider, appID: string): Promise<string | null> {
    const record = await provider.GetEntityObject<MJMessagingAppEntityExtended>(MESSAGING_APPS_ENTITY, provider.CurrentUser);
    if (!(await record.Load(appID))) {
        return 'The app was not found. Another user may have deleted it.';
    }
    if (!(await record.Delete())) {
        return record.LatestResult?.CompleteMessage ?? 'The delete failed.';
    }
    return null;
}

/**
 * Builds the Teams app package of an app and downloads it.
 * @returns null when the package is downloaded, else the error message.
 */
export async function DownloadTeamsAppPackage(provider: IMetadataProvider, appID: string): Promise<string | null> {
    const result = await new MessagingAppsBuildManifestOperation().Execute(
        { AppID: appID, ProviderName: TEAMS_PROVIDER_NAME },
        { provider },
    );
    if (!result.Success || !result.Output?.FileName || !result.Output?.ZipBase64) {
        return result.ErrorMessage ?? 'The Teams app could not be built.';
    }
    DownloadBase64File(result.Output.FileName, result.Output.ZipBase64);
    return null;
}

/** The result of a Slack manifest request: the manifest, or the error message. */
export type SlackManifestResult = { Output: MessagingAppsBuildManifestOutput; Error: null } | { Output: null; Error: string };

/** Asks the server for the Slack manifest of an app. */
export async function FetchSlackManifest(
    provider: IMetadataProvider,
    input: MessagingAppsBuildManifestInput,
): Promise<SlackManifestResult> {
    const result = await new MessagingAppsBuildManifestOperation().Execute(
        { ...input, ProviderName: SLACK_PROVIDER_NAME },
        { provider },
    );
    if (!result.Success || !result.Output?.ManifestJSON || !result.Output?.CreateAppURL) {
        return { Output: null, Error: result.ErrorMessage ?? 'The Slack manifest could not be made.' };
    }
    return { Output: result.Output, Error: null };
}
