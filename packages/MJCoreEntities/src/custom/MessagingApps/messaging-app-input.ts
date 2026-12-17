import { UUIDsEqual } from '@memberjunction/global';
import {
    ExternalAppIDFormatProblem,
    IsValidTeamsTenant,
    IsValidWebhookPath,
    NormalizeMessagingProviderName,
    SLACK_APP_TEXT_LIMITS,
    SLACK_PROVIDER_NAME,
    TEAMS_APP_SCOPES,
    TEAMS_APP_TEXT_LIMITS,
    type MessagingAppConfiguration,
    type MessagingAppFieldError,
    type MessagingAppRow,
} from './messaging-app-rules';

/** Start of a Slack bot token. */
export const SLACK_BOT_TOKEN_PREFIX = 'xoxb-';

/** Start of a Slack app-level token. */
export const SLACK_APP_TOKEN_PREFIX = 'xapp-';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_SIZE_END = 24;

/** Values checked before saving a MessagingApp and its credential. */
export interface MessagingAppInputToCheck {
    AppID?: string | null;
    Name: string;
    ExternalAppID: string;
    RoutingMode?: 'All Agents' | 'Assigned Agents' | null;
    AgentIDs?: string[] | null;
    IsDefault?: boolean | null;
    WebhookPath?: string | null;
    TenantID?: string | null;
    ClientSecret?: string | null;
    BotToken?: string | null;
    SigningSecret?: string | null;
    AppToken?: string | null;
    Configuration?: MessagingAppConfiguration | null;
}

/** Existing state used when validating a MessagingApp save. */
export interface MessagingAppCheckContext {
    Apps: readonly MessagingAppRow[];
    ProviderID: string;
    ProviderName: string;
    /** Validation problem on any selected agent, or null. */
    AgentProblem: string | null;
    /** Whether the existing saved Slack credential already holds an app-level token. */
    HasStoredAppToken?: boolean;
    /** Whether the existing saved Slack credential already holds a signing secret. */
    HasStoredSigningSecret?: boolean;
}

/** Reads width and height from a PNG header, or null when not a PNG. */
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

/** Decodes base64 text, or returns null when invalid. */
export function Base64ToBytes(base64: string): Uint8Array | null {
    try {
        return Uint8Array.from(atob(base64.trim()), (char) => char.charCodeAt(0));
    } catch {
        return null;
    }
}

/** Validates a MessagingApp save input and returns field-level errors. */
export function CheckMessagingAppInput(input: MessagingAppInputToCheck, context: MessagingAppCheckContext): MessagingAppFieldError[] {
    const existing = input.AppID ? context.Apps.find((app) => UUIDsEqual(app.ID, input.AppID)) : undefined;
    const isSlack = NormalizeMessagingProviderName(context.ProviderName) === SLACK_PROVIDER_NAME;
    return [
        ...checkName(input, context),
        ...checkExternalAppID(input, context),
        ...checkWebhookPath(input, context),
        ...(isSlack ? checkSlackLogin(input, !existing, context) : checkTeamsLogin(input, !existing)),
        ...checkRoutingAndAgents(input, context),
        ...checkConfiguration(input.Configuration ?? null, isSlack),
    ];
}

function checkName(input: MessagingAppInputToCheck, context: MessagingAppCheckContext): MessagingAppFieldError[] {
    const name = input.Name.trim().toLowerCase();
    if (!name) {
        return [{ Field: 'Name', Message: 'Enter a name.' }];
    }
    const usedBy = context.Apps.find(
        (app) =>
            UUIDsEqual(app.CommunicationProviderID, context.ProviderID) &&
            app.Name.trim().toLowerCase() === name &&
            !(input.AppID && UUIDsEqual(app.ID, input.AppID)),
    );
    return usedBy ? [{ Field: 'Name', Message: `Another ${context.ProviderName} app has this name.` }] : [];
}

function checkExternalAppID(input: MessagingAppInputToCheck, context: MessagingAppCheckContext): MessagingAppFieldError[] {
    const formatProblem = ExternalAppIDFormatProblem(context.ProviderName, input.ExternalAppID);
    if (formatProblem) {
        return [{ Field: 'ExternalAppID', Message: formatProblem }];
    }
    const trimmed = input.ExternalAppID.trim();
    const usedBy = context.Apps.find(
        (app) =>
            UUIDsEqual(app.CommunicationProviderID, context.ProviderID) &&
            app.ExternalAppID.trim().toLowerCase() === trimmed.toLowerCase() &&
            !(input.AppID && UUIDsEqual(app.ID, input.AppID)),
    );
    return usedBy ? [{ Field: 'ExternalAppID', Message: `Another ${context.ProviderName} app uses this App ID.` }] : [];
}

function checkWebhookPath(input: MessagingAppInputToCheck, context: MessagingAppCheckContext): MessagingAppFieldError[] {
    const path = input.WebhookPath?.trim() || null;
    if (!path) {
        if (input.IsDefault === false) {
            return [{ Field: 'WebhookPath', Message: 'Enter a webhook path. Only the default app can leave the webhook path empty.' }];
        }
        return [];
    }
    if (!IsValidWebhookPath(path)) {
        return [{ Field: 'WebhookPath', Message: 'The webhook path can have only lowercase letters, digits and single hyphens.' }];
    }
    const usedBy = context.Apps.find(
        (app) =>
            UUIDsEqual(app.CommunicationProviderID, context.ProviderID) &&
            app.WebhookPath?.toLowerCase() === path.toLowerCase() &&
            !(input.AppID && UUIDsEqual(app.ID, input.AppID)),
    );
    return usedBy ? [{ Field: 'WebhookPath', Message: `Another ${context.ProviderName} app uses this webhook path.` }] : [];
}

function checkTeamsLogin(input: MessagingAppInputToCheck, isNew: boolean): MessagingAppFieldError[] {
    const errors: MessagingAppFieldError[] = [];
    const tenant = input.TenantID?.trim() ?? '';
    if ((isNew || tenant) && !IsValidTeamsTenant(tenant)) {
        errors.push({ Field: 'TenantID', Message: 'The tenant ID must be a GUID, or botframework.com for a multi-tenant app.' });
    }
    if (isNew && !input.ClientSecret) {
        errors.push({ Field: 'ClientSecret', Message: 'Enter the client secret.' });
    }
    return errors;
}

function checkSlackLogin(input: MessagingAppInputToCheck, isNew: boolean, context: MessagingAppCheckContext): MessagingAppFieldError[] {
    const errors: MessagingAppFieldError[] = [];
    const isSocketMode = input.Configuration?.SocketMode === true;
    if (input.BotToken ? !input.BotToken.startsWith(SLACK_BOT_TOKEN_PREFIX) : isNew) {
        errors.push({ Field: 'BotToken', Message: `Enter the Bot User OAuth Token. It starts with ${SLACK_BOT_TOKEN_PREFIX}.` });
    }
    const needsSigningSecret = !isSocketMode && (isNew || context.HasStoredSigningSecret === false);
    if (needsSigningSecret && !input.SigningSecret?.trim()) {
        errors.push({ Field: 'SigningSecret', Message: 'Enter the signing secret.' });
    }
    const needsAppToken = isSocketMode && (isNew || context.HasStoredAppToken === false);
    if (isSocketMode && (input.AppToken ? !input.AppToken.startsWith(SLACK_APP_TOKEN_PREFIX) : needsAppToken)) {
        errors.push({ Field: 'AppToken', Message: `Socket Mode needs the app-level token. It starts with ${SLACK_APP_TOKEN_PREFIX}.` });
    }
    return errors;
}

function checkRoutingAndAgents(input: MessagingAppInputToCheck, context: MessagingAppCheckContext): MessagingAppFieldError[] {
    const routingMode = input.RoutingMode ?? ((input.AgentIDs?.length ?? 0) > 0 ? 'Assigned Agents' : 'All Agents');
    if (routingMode === 'Assigned Agents' && (!input.AgentIDs || input.AgentIDs.length === 0)) {
        return [{ Field: 'AgentIDs', Message: 'Select at least one agent for an Assigned Agents app.' }];
    }
    if (context.AgentProblem) {
        return [{ Field: 'AgentIDs', Message: context.AgentProblem }];
    }
    return [];
}

function checkConfiguration(config: MessagingAppConfiguration | null, isSlack: boolean): MessagingAppFieldError[] {
    if (!config) {
        return [];
    }
    return isSlack ? checkSlackConfig(config) : checkTeamsConfig(config);
}

function checkTeamsConfig(config: MessagingAppConfiguration): MessagingAppFieldError[] {
    const errors: MessagingAppFieldError[] = [];
    const textChecks: Array<[keyof MessagingAppConfiguration, number, string]> = [
        ['ShortName', TEAMS_APP_TEXT_LIMITS.ShortName, 'short name'],
        ['FullName', TEAMS_APP_TEXT_LIMITS.FullName, 'full name'],
        ['ShortDescription', TEAMS_APP_TEXT_LIMITS.ShortDescription, 'short description'],
        ['FullDescription', TEAMS_APP_TEXT_LIMITS.FullDescription, 'full description'],
    ];
    for (const [key, max, label] of textChecks) {
        const value = config[key];
        if (typeof value === 'string' && value.trim().length > max) {
            errors.push({ Field: `Configuration.${key}`, Message: `The ${label} can be at most ${max} characters.` });
        }
    }
    if (config.Scopes && config.Scopes.some((scope) => !TEAMS_APP_SCOPES.includes(scope))) {
        errors.push({ Field: 'Configuration.Scopes', Message: 'Unknown Teams scope selected.' });
    }
    return errors;
}

function checkSlackConfig(config: MessagingAppConfiguration): MessagingAppFieldError[] {
    const errors: MessagingAppFieldError[] = [];
    if (typeof config.ShortName === 'string' && config.ShortName.trim().length > SLACK_APP_TEXT_LIMITS.AppName) {
        errors.push({ Field: 'Configuration.ShortName', Message: `The Slack app name can be at most ${SLACK_APP_TEXT_LIMITS.AppName} characters.` });
    }
    if (typeof config.ShortDescription === 'string' && config.ShortDescription.trim().length > SLACK_APP_TEXT_LIMITS.ShortDescription) {
        errors.push({ Field: 'Configuration.ShortDescription', Message: `The short description can be at most ${SLACK_APP_TEXT_LIMITS.ShortDescription} characters.` });
    }
    if (typeof config.FullDescription === 'string' && config.FullDescription.trim().length > 0) {
        const len = config.FullDescription.trim().length;
        if (len < SLACK_APP_TEXT_LIMITS.LongDescriptionMin || len > SLACK_APP_TEXT_LIMITS.LongDescriptionMax) {
            errors.push({
                Field: 'Configuration.FullDescription',
                Message: `Slack long description must be empty or between ${SLACK_APP_TEXT_LIMITS.LongDescriptionMin} and ${SLACK_APP_TEXT_LIMITS.LongDescriptionMax} characters.`,
            });
        }
    }
    return errors;
}
