import type { IMetadataProvider } from '@memberjunction/core';
import {
    MESSAGING_BOTS_ENTITY,
    MessagingBotsBuildAppPackageOperation,
    type MJMessagingBotEntity,
    type MJMessagingBotEntityExtended,
} from '@memberjunction/core-entities';
import { DownloadBase64File } from './download-base64-file';

/**
 * Sets the status of a bot with a normal entity save.
 * @returns null when the bot is saved, else the error message.
 */
export async function SetBotStatus(provider: IMetadataProvider, botID: string, status: MJMessagingBotEntity['Status']): Promise<string | null> {
    const record = await provider.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY, provider.CurrentUser);
    if (!(await record.Load(botID))) {
        return 'The bot was not found.';
    }
    record.Status = status;
    if (!(await record.Save())) {
        return record.LatestResult?.CompleteMessage ?? 'The save failed.';
    }
    return null;
}

/**
 * Builds the Teams app package of a bot and downloads it.
 * @returns null when the package is downloaded, else the error message.
 */
export async function DownloadBotPackage(provider: IMetadataProvider, botID: string): Promise<string | null> {
    const result = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: botID }, { provider });
    if (!result.Success || !result.Output) {
        return result.ErrorMessage ?? 'The app package could not be built.';
    }
    DownloadBase64File(result.Output.FileName, result.Output.ZipBase64);
    return null;
}
