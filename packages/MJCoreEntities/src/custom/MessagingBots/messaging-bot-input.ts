import { UUIDsEqual } from '@memberjunction/global';
import {
    FindBotForAgent,
    FindMainBot,
    IsGuid,
    IsValidBotTenant,
    TEAMS_APP_SCOPES,
    TEAMS_APP_TEXT_LIMITS,
    TEAMS_COLOR_ICON_SIZE,
    type MessagingBotAppSettings,
    type MessagingBotFieldError,
    type MessagingBotPlatform,
    type MessagingBotRow,
} from './messaging-bot-rules';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** End of the PNG width and height fields: 8-byte signature, 8-byte IHDR chunk header, 8 bytes of size. */
const PNG_SIZE_END = 24;

/** Values of a bot save, as `MessagingBots.Save` and the Explorer dialog have them. */
export interface MessagingBotInputToCheck {
    /** Empty for a new bot. */
    BotID?: string | null;
    /** Empty for the main bot. */
    AgentID?: string | null;
    Name: string;
    AppID: string;
    /** Empty on an update keeps the stored tenant. */
    TenantID?: string | null;
    /** Empty on an update keeps the stored secret. */
    ClientSecret?: string | null;
    AppSettings?: MessagingBotAppSettings | null;
}

/** What the checks compare the input with. */
export interface MessagingBotCheckContext {
    /** All bots of every platform. */
    Bots: readonly MessagingBotRow[];
    Platform: MessagingBotPlatform;
    /** Why the agent cannot be published (not found, not active, not directly runnable), or null. */
    AgentProblem: string | null;
}

/** The width and height in a PNG header, or null when the bytes are not a PNG. */
export function ReadPngImageSize(bytes: Uint8Array): { Width: number; Height: number } | null {
    if (bytes.length < PNG_SIZE_END || PNG_SIGNATURE.some((value, index) => bytes[index] !== value)) {
        return null;
    }
    if (String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) !== 'IHDR') {
        return null;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { Width: view.getUint32(16), Height: view.getUint32(20) };
}

/** Decodes base64 text, or returns null when it is not base64. */
export function Base64ToBytes(base64: string): Uint8Array | null {
    try {
        return Uint8Array.from(atob(base64.trim()), (char) => char.charCodeAt(0));
    } catch {
        return null;
    }
}

/**
 * Checks the values of a bot save. Returns one error for each field that is wrong; an empty list
 * means the values can be saved. Field names of `AppSettings` fields start with `AppSettings.`.
 */
export function CheckMessagingBotInput(input: MessagingBotInputToCheck, context: MessagingBotCheckContext): MessagingBotFieldError[] {
    const existing = input.BotID ? context.Bots.find((bot) => UUIDsEqual(bot.ID, input.BotID)) : undefined;
    return [
        ...checkName(input, context),
        ...checkAppID(input, context),
        ...checkLogin(input, !existing),
        ...checkAgent(input, existing, context),
        ...checkAppSettings(input.AppSettings ?? null),
    ];
}

function checkName(input: MessagingBotInputToCheck, context: MessagingBotCheckContext): MessagingBotFieldError[] {
    const name = input.Name.trim().toLowerCase();
    if (!name) {
        return [{ Field: 'Name', Message: 'Enter a name.' }];
    }
    const usedBy = context.Bots.find(
        (bot) => bot.Platform === context.Platform && bot.Name.trim().toLowerCase() === name && !(input.BotID && UUIDsEqual(bot.ID, input.BotID)),
    );
    return usedBy ? [{ Field: 'Name', Message: `Another ${context.Platform} bot has this name.` }] : [];
}

function checkAppID(input: MessagingBotInputToCheck, context: MessagingBotCheckContext): MessagingBotFieldError[] {
    if (!IsGuid(input.AppID)) {
        return [{ Field: 'AppID', Message: 'The App ID must be a GUID: the Microsoft App ID of the Azure Bot.' }];
    }
    const usedBy = context.Bots.find(
        (bot) => bot.Platform === context.Platform && UUIDsEqual(bot.AppID, input.AppID.trim()) && !(input.BotID && UUIDsEqual(bot.ID, input.BotID)),
    );
    return usedBy ? [{ Field: 'AppID', Message: 'Another bot uses this App ID.' }] : [];
}

function checkLogin(input: MessagingBotInputToCheck, isNew: boolean): MessagingBotFieldError[] {
    const errors: MessagingBotFieldError[] = [];
    const tenant = input.TenantID?.trim() ?? '';
    if ((isNew || tenant) && !IsValidBotTenant(tenant)) {
        errors.push({ Field: 'TenantID', Message: 'The tenant ID must be a GUID, or botframework.com for a multi-tenant bot.' });
    }
    if (isNew && !input.ClientSecret) {
        errors.push({ Field: 'ClientSecret', Message: 'Enter the client secret.' });
    }
    return errors;
}

function checkAgent(input: MessagingBotInputToCheck, existing: MessagingBotRow | undefined, context: MessagingBotCheckContext): MessagingBotFieldError[] {
    if (existing) {
        const sameAgent = existing.AgentID && input.AgentID ? UUIDsEqual(existing.AgentID, input.AgentID) : !existing.AgentID && !input.AgentID;
        return sameAgent ? [] : [{ Field: 'AgentID', Message: 'A bot cannot change its agent. Delete it and add a new bot.' }];
    }
    if (!input.AgentID) {
        return FindMainBot(context.Bots, context.Platform) ? [{ Field: 'AgentID', Message: 'A main bot already exists.' }] : [];
    }
    if (context.AgentProblem) {
        return [{ Field: 'AgentID', Message: context.AgentProblem }];
    }
    return FindBotForAgent(context.Bots, input.AgentID, context.Platform) ? [{ Field: 'AgentID', Message: 'This agent already has a bot.' }] : [];
}

function checkAppSettings(settings: MessagingBotAppSettings | null): MessagingBotFieldError[] {
    if (!settings) {
        return [];
    }
    const errors: MessagingBotFieldError[] = [];
    const texts: Array<[keyof typeof TEAMS_APP_TEXT_LIMITS & keyof MessagingBotAppSettings, string | null | undefined]> = [
        ['ShortName', settings.ShortName],
        ['FullName', settings.FullName],
        ['ShortDescription', settings.ShortDescription],
        ['FullDescription', settings.FullDescription],
    ];
    for (const [field, value] of texts) {
        if (value && value.length > TEAMS_APP_TEXT_LIMITS[field]) {
            errors.push({ Field: `AppSettings.${field}`, Message: `At most ${TEAMS_APP_TEXT_LIMITS[field]} characters.` });
        }
    }
    if (settings.Scopes && (settings.Scopes.length === 0 || settings.Scopes.some((scope) => !TEAMS_APP_SCOPES.includes(scope)))) {
        errors.push({ Field: 'AppSettings.Scopes', Message: 'Select at least one place where people can use the app.' });
    }
    if (settings.ColorIconPngBase64 && !isColorIcon(settings.ColorIconPngBase64)) {
        errors.push({ Field: 'AppSettings.ColorIconPngBase64', Message: `The color icon must be a ${TEAMS_COLOR_ICON_SIZE}×${TEAMS_COLOR_ICON_SIZE} PNG.` });
    }
    return errors;
}

function isColorIcon(base64: string): boolean {
    const bytes = Base64ToBytes(base64);
    const size = bytes ? ReadPngImageSize(bytes) : null;
    return size?.Width === TEAMS_COLOR_ICON_SIZE && size.Height === TEAMS_COLOR_ICON_SIZE;
}
