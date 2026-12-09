import {
    CheckMessagingBotInput,
    IMPORTED_MAIN_BOT_NAME,
    MakeBotPath,
    SLACK_APP_TEXT_LIMITS,
    TEAMS_APP_TEXT_LIMITS,
    type MessagingBotAppSettings,
    type MessagingBotFieldError,
    type MessagingBotRow,
    type MessagingBotsDeleteOutput,
    type MessagingBotsGetSlackManifestInput,
    type MessagingBotsPlatform,
    type MessagingBotsSaveInput,
} from '@memberjunction/core-entities';
import type { RemoteOpResult } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { EndpointFor } from './bot-row-view';

/** Places where people can use a Teams app. */
export type TeamsAppScope = 'personal' | 'team' | 'groupChat';

/** The values of the publish panel and the edit panel. */
export interface MessagingBotFormValues {
    BotID: string | null;
    AgentID: string | null;
    Name: string;
    AppID: string;
    /** Empty on an edit keeps the saved tenant. */
    TenantID: string;
    /** Empty on an edit keeps the saved secret. */
    ClientSecret: string;
    ShortName: string;
    ShortDescription: string;
    FullDescription: string;
    Scopes: TeamsAppScope[];
    /** Puts file buttons on answers that have an artifact. */
    SendArtifactFiles: boolean;
    /** Slack: the Bot User OAuth Token. Empty on an edit keeps the saved token. */
    BotToken: string;
    /** Slack: the signing secret. Empty on an edit keeps the saved secret. */
    SigningSecret: string;
    /** Slack: the app-level token for Socket Mode. Empty on an edit keeps the saved token. */
    AppToken: string;
    /** Slack: the app connects with Socket Mode and needs no public request URL. */
    SocketMode: boolean;
    /** Slack: the path that `GetSlackManifest` gave a new agent app. */
    ManifestPath: string | null;
    /** The saved `AppSettings`. The save keeps the fields that the bot forms do not show. */
    SavedAppSettings: MessagingBotAppSettings;
}

/** The agent fields the bot forms use. */
export interface FormAgent {
    ID: string;
    Name: string | null;
    Description: string | null;
}

/** The bot fields the bot forms use. */
export interface FormBot {
    ID: string;
    AgentID: string | null;
    Name: string;
    AppID: string;
    AppSettingsObject: MessagingBotAppSettings | null;
}

/** Scopes of a new app: 1:1 chat and teams. */
export const DEFAULT_FORM_SCOPES: readonly TeamsAppScope[] = ['personal', 'team'];

/** The empty Slack fields of a form. */
const EMPTY_SLACK_FIELDS = { BotToken: '', SigningSecret: '', AppToken: '', ManifestPath: null } as const;

/** The app texts of a new app from the agent description, within the lengths of the platform. */
function newAppTexts(name: string, description: string, platform: MessagingBotsPlatform): Pick<MessagingBotFormValues, 'ShortName' | 'ShortDescription' | 'FullDescription'> {
    const firstSentence = description.split(/(?<=[.!?])\s/)[0] ?? '';
    if (platform === 'Slack') {
        const long = description.slice(0, SLACK_APP_TEXT_LIMITS.LongDescriptionMax);
        return {
            ShortName: name.slice(0, SLACK_APP_TEXT_LIMITS.AppName),
            ShortDescription: firstSentence.slice(0, SLACK_APP_TEXT_LIMITS.ShortDescription),
            FullDescription: long.length >= SLACK_APP_TEXT_LIMITS.LongDescriptionMin ? long : '',
        };
    }
    return {
        ShortName: name.slice(0, TEAMS_APP_TEXT_LIMITS.ShortName),
        ShortDescription: firstSentence.slice(0, TEAMS_APP_TEXT_LIMITS.ShortDescription),
        FullDescription: description.slice(0, TEAMS_APP_TEXT_LIMITS.FullDescription),
    };
}

/**
 * The values of a new app. An agent app gets its texts from the agent. The Teams All agents app leaves them to the
 * server defaults; the Slack All agents app needs them for its manifest.
 */
export function NewBotForm(agent: FormAgent | null, defaultTenantID: string | null | undefined, platform: MessagingBotsPlatform = 'Teams'): MessagingBotFormValues {
    const description = (agent?.Description ?? '').replace(/\s+/g, ' ').trim();
    const name = agent?.Name ?? IMPORTED_MAIN_BOT_NAME;
    const texts = agent || platform === 'Slack' ? newAppTexts(name, description, platform) : { ShortName: '', ShortDescription: '', FullDescription: '' };
    return {
        BotID: null,
        AgentID: agent?.ID ?? null,
        Name: name,
        AppID: '',
        TenantID: defaultTenantID ?? '',
        ClientSecret: '',
        ...texts,
        Scopes: [...DEFAULT_FORM_SCOPES],
        SendArtifactFiles: false,
        ...EMPTY_SLACK_FIELDS,
        SocketMode: false,
        SavedAppSettings: {},
    };
}

/** A bot name that no taken name matches (trimmed, case ignored). A taken name gets " 2", " 3", … until it is free. */
export function FreeBotName(name: string, takenNames: Iterable<string>): string {
    const base = name.trim();
    const taken = new Set([...takenNames].map((taken) => taken.trim().toLowerCase()));
    let candidate = base;
    for (let suffix = 2; taken.has(candidate.toLowerCase()); suffix++) {
        candidate = `${base} ${suffix}`;
    }
    return candidate;
}

/** The values of an existing bot. The tenant and secret stay empty, so the saved values are kept. */
export function EditBotForm(bot: FormBot): MessagingBotFormValues {
    const settings = bot.AppSettingsObject ?? {};
    return {
        BotID: bot.ID,
        AgentID: bot.AgentID,
        Name: bot.Name,
        AppID: bot.AppID,
        TenantID: '',
        ClientSecret: '',
        ShortName: settings.ShortName ?? '',
        ShortDescription: settings.ShortDescription ?? '',
        FullDescription: settings.FullDescription ?? '',
        Scopes: settings.Scopes?.length ? [...settings.Scopes] : [...DEFAULT_FORM_SCOPES],
        SendArtifactFiles: settings.SendArtifactFiles === true,
        ...EMPTY_SLACK_FIELDS,
        SocketMode: settings.SocketMode === true,
        SavedAppSettings: { ...settings },
    };
}

/** The app settings of a save: the saved settings that the forms do not show, then the form texts. Empty texts become null. */
function saveAppSettings(values: MessagingBotFormValues): MessagingBotAppSettings {
    return {
        ...values.SavedAppSettings,
        ShortName: values.ShortName.trim() || null,
        ShortDescription: values.ShortDescription.trim() || null,
        FullDescription: values.FullDescription.trim() || null,
        SendArtifactFiles: values.SendArtifactFiles,
    };
}

/**
 * The `MessagingBots.Save` input. Empty texts become null, so the server defaults apply. Saved settings that the
 * forms do not show are kept. Empty secrets keep the saved secrets.
 */
export function ToSaveInput(values: MessagingBotFormValues, platform: MessagingBotsPlatform = 'Teams'): MessagingBotsSaveInput {
    const common = { Platform: platform, BotID: values.BotID, AgentID: values.AgentID, Name: values.Name.trim(), AppID: values.AppID.trim() };
    if (platform === 'Slack') {
        return {
            ...common,
            BotToken: values.BotToken.trim() || null,
            SigningSecret: values.SigningSecret.trim() || null,
            AppToken: values.AppToken.trim() || null,
            Path: values.ManifestPath,
            AppSettings: { ...saveAppSettings(values), SocketMode: values.SocketMode },
        };
    }
    return {
        ...common,
        TenantID: values.TenantID.trim(),
        ClientSecret: values.ClientSecret,
        AppSettings: { ...saveAppSettings(values), Scopes: [...values.Scopes] },
    };
}

/** The `MessagingBots.GetSlackManifest` input of a Slack form. The app name is the short name, else the record name. */
export function SlackManifestInput(values: MessagingBotFormValues): MessagingBotsGetSlackManifestInput {
    return {
        BotID: values.BotID,
        AgentID: values.AgentID,
        Name: values.ShortName.trim() || values.Name.trim(),
        ShortDescription: values.ShortDescription.trim(),
        FullDescription: values.FullDescription.trim() || null,
        SendArtifactFiles: values.SendArtifactFiles,
        SocketMode: values.SocketMode,
    };
}

/** The shared save checks, run in the browser before the save. The server runs them again. */
export function CheckBotForm(values: MessagingBotFormValues, bots: readonly MessagingBotRow[], platform: MessagingBotsPlatform = 'Teams'): MessagingBotFieldError[] {
    return CheckMessagingBotInput(ToSaveInput(values, platform), { Bots: bots, Platform: platform, AgentProblem: null });
}

/** The endpoint the app has or will get. Null when the platform is off in the server. */
export function EndpointPreview(
    baseURL: string | null,
    values: MessagingBotFormValues,
    bots: readonly MessagingBotRow[],
    agentName: string | null,
    platform: MessagingBotsPlatform = 'Teams',
): string | null {
    if (!baseURL) {
        return null;
    }
    const existing = values.BotID ? bots.find((bot) => UUIDsEqual(bot.ID, values.BotID)) : undefined;
    const taken = bots.filter((bot) => bot.Platform === platform && bot.Path).map((bot) => bot.Path ?? '');
    const newPath = values.AgentID ? (values.ManifestPath ?? MakeBotPath(agentName ?? values.Name, taken)) : null;
    return EndpointFor(baseURL, existing ? existing.Path : newPath, platform);
}

/** The message for one field, or null. */
export function ErrorFor(errors: readonly MessagingBotFieldError[], field: string): string | null {
    return errors.find((error) => error.Field === field)?.Message ?? null;
}

/** An app text field of the form. */
export type AppTextField = 'ShortName' | 'ShortDescription' | 'FullDescription';

/**
 * The error of an app text field: the form error, or for a Slack app an empty short description.
 * A Slack manifest needs a short description.
 */
export function AppTextFieldError(
    platform: MessagingBotsPlatform,
    field: AppTextField,
    values: MessagingBotFormValues,
    errors: readonly MessagingBotFieldError[],
): string | null {
    const error = ErrorFor(errors, `AppSettings.${field}`);
    if (error || platform !== 'Slack' || field !== 'ShortDescription') {
        return error;
    }
    return AppTextLength(values.ShortDescription) === 0 ? 'Enter a short description.' : null;
}

/** The length of an app text as the rules count it: without spaces at the start and the end. */
export function AppTextLength(value: string): number {
    return value.trim().length;
}

/** The error fields that the bot forms show next to an input. */
export const FORM_FIELD_NAMES: readonly string[] = [
    'Name',
    'AppID',
    'TenantID',
    'ClientSecret',
    'BotToken',
    'SigningSecret',
    'AppToken',
    'AppSettings.ShortName',
    'AppSettings.ShortDescription',
    'AppSettings.FullDescription',
    'AppSettings.Scopes',
];

/** The errors that have no input in the bot forms, such as `BotID` and `AgentID`. The panels show them at the top. */
export function UnplacedErrors(errors: readonly MessagingBotFieldError[]): MessagingBotFieldError[] {
    return errors.filter((error) => !FORM_FIELD_NAMES.includes(error.Field));
}

/** The message for a delete result, or null when the bot was deleted. */
export function DeleteResultMessage(result: Pick<RemoteOpResult<MessagingBotsDeleteOutput>, 'Success' | 'ErrorMessage' | 'Output'>): string | null {
    if (!result.Success) {
        return result.ErrorMessage ?? 'The delete failed.';
    }
    return result.Output?.Deleted === false ? 'The app was not found. Another user may have deleted it.' : null;
}

const COMPARED_TEXT_FIELDS: readonly ('AppID' | 'ShortName' | 'ShortDescription' | 'FullDescription')[] = [
    'AppID',
    'ShortName',
    'ShortDescription',
    'FullDescription',
];

function sameScopes(a: readonly TeamsAppScope[], b: readonly TeamsAppScope[]): boolean {
    const setA = new Set(a);
    const setB = new Set(b);
    return setA.size === setB.size && [...setA].every((scope) => setB.has(scope));
}

/** The typed values that replace saved values. Each counts as a change, because the saved values are not shown. */
const REPLACING_FIELDS: readonly ('TenantID' | 'ClientSecret' | 'BotToken' | 'SigningSecret' | 'AppToken')[] = [
    'TenantID',
    'ClientSecret',
    'BotToken',
    'SigningSecret',
    'AppToken',
];

/** The number of changed fields. A typed tenant, secret or token counts as a change, because the saved values are not shown. */
export function ChangedFieldCount(initial: MessagingBotFormValues, current: MessagingBotFormValues): number {
    let count = COMPARED_TEXT_FIELDS.filter((field) => initial[field].trim() !== current[field].trim()).length;
    if (!sameScopes(initial.Scopes, current.Scopes)) {
        count++;
    }
    if (initial.SendArtifactFiles !== current.SendArtifactFiles) {
        count++;
    }
    return count + REPLACING_FIELDS.filter((field) => current[field].trim().length > 0).length;
}
