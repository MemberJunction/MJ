import type { IMetadataProvider } from '@memberjunction/core';
import {
    MESSAGING_BOTS_ENTITY,
    MessagingBotsBuildAppPackageOperation,
    MessagingBotsGetIconOperation,
    MessagingBotsGetSlackManifestOperation,
    type MessagingBotsGetSlackManifestInput,
    type MessagingBotsGetSlackManifestOutput,
    SLACK_APP_ICON_SIZE,
    type MJMessagingBotEntity,
    type MJMessagingBotEntityExtended,
} from '@memberjunction/core-entities';
import { DownloadBase64File } from './download-base64-file';

/**
 * Sets the status of an app with a normal entity save.
 * @returns null when the app is saved, else the error message.
 */
export async function SetBotStatus(provider: IMetadataProvider, botID: string, status: MJMessagingBotEntity['Status']): Promise<string | null> {
    const record = await provider.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY, provider.CurrentUser);
    if (!(await record.Load(botID))) {
        return 'The app was not found.';
    }
    record.Status = status;
    if (!(await record.Save())) {
        return record.LatestResult?.CompleteMessage ?? 'The save failed.';
    }
    return null;
}

/**
 * Builds the Teams app package of an app and downloads it.
 * @returns null when the package is downloaded, else the error message.
 */
export async function DownloadBotPackage(provider: IMetadataProvider, botID: string): Promise<string | null> {
    const result = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: botID }, { provider });
    if (!result.Success || !result.Output) {
        return result.ErrorMessage ?? 'The Teams app could not be built.';
    }
    DownloadBase64File(result.Output.FileName, result.Output.ZipBase64);
    return null;
}

/** The file name of an app icon: the app name in lowercase with hyphens, then `-icon.png`. */
function iconFileName(appName: string): string {
    const base = appName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
    return `${base}-icon.png`;
}

/**
 * Downloads the 512 px icon of an agent, the size Slack needs. An empty agent gives the MJ icon.
 * @returns null when the icon is downloaded, else the error message.
 */
export async function DownloadAgentIcon(provider: IMetadataProvider, agentID: string | null, appName: string): Promise<string | null> {
    const result = await new MessagingBotsGetIconOperation().Execute({ AgentID: agentID, Size: SLACK_APP_ICON_SIZE }, { provider });
    if (!result.Success || !result.Output) {
        return result.ErrorMessage ?? 'The icon could not be made.';
    }
    DownloadBase64File(iconFileName(appName), result.Output.PngBase64, 'image/png');
    return null;
}

/** The result of a Slack manifest request: the manifest, or the error message. */
export type SlackManifestResult = { Output: MessagingBotsGetSlackManifestOutput; Error: null } | { Output: null; Error: string };

/** Asks the server for the Slack manifest of an app. */
export async function FetchSlackManifest(provider: IMetadataProvider, input: MessagingBotsGetSlackManifestInput): Promise<SlackManifestResult> {
    const result = await new MessagingBotsGetSlackManifestOperation().Execute(input, { provider });
    if (!result.Success || !result.Output) {
        return { Output: null, Error: result.ErrorMessage ?? 'The Slack manifest could not be made.' };
    }
    return { Output: result.Output, Error: null };
}
