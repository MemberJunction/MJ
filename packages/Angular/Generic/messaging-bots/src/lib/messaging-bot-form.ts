import {
    CheckMessagingBotInput,
    MakeBotPath,
    TEAMS_APP_TEXT_LIMITS,
    type MessagingBotAppSettings,
    type MessagingBotFieldError,
    type MessagingBotRow,
    type MessagingBotsDeleteOutput,
    type MessagingBotsSaveInput,
} from '@memberjunction/core-entities';
import type { RemoteOpResult } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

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

/** Name of a new main bot. */
export const DEFAULT_MAIN_BOT_NAME = 'MJ Bot';

/** The values of a new bot. An agent bot gets its texts from the agent; the main bot leaves them to the server defaults. */
export function NewBotForm(agent: FormAgent | null, defaultTenantID: string | null | undefined): MessagingBotFormValues {
    const description = (agent?.Description ?? '').replace(/\s+/g, ' ').trim();
    const firstSentence = description.split(/(?<=[.!?])\s/)[0] ?? '';
    const name = agent?.Name ?? DEFAULT_MAIN_BOT_NAME;
    return {
        BotID: null,
        AgentID: agent?.ID ?? null,
        Name: name,
        AppID: '',
        TenantID: defaultTenantID ?? '',
        ClientSecret: '',
        ShortName: agent ? name.slice(0, TEAMS_APP_TEXT_LIMITS.ShortName) : '',
        ShortDescription: agent ? firstSentence.slice(0, TEAMS_APP_TEXT_LIMITS.ShortDescription) : '',
        FullDescription: agent ? description.slice(0, TEAMS_APP_TEXT_LIMITS.FullDescription) : '',
        Scopes: [...DEFAULT_FORM_SCOPES],
        SendArtifactFiles: false,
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
        SavedAppSettings: { ...settings },
    };
}

/** The `MessagingBots.Save` input. Empty texts become null, so the server defaults apply. Saved settings that the bot forms do not show are kept. */
export function ToSaveInput(values: MessagingBotFormValues): MessagingBotsSaveInput {
    return {
        BotID: values.BotID,
        AgentID: values.AgentID,
        Name: values.Name.trim(),
        AppID: values.AppID.trim(),
        TenantID: values.TenantID.trim(),
        ClientSecret: values.ClientSecret,
        AppSettings: {
            ...values.SavedAppSettings,
            ShortName: values.ShortName.trim() || null,
            ShortDescription: values.ShortDescription.trim() || null,
            FullDescription: values.FullDescription.trim() || null,
            Scopes: [...values.Scopes],
            SendArtifactFiles: values.SendArtifactFiles,
        },
    };
}

/** The shared save checks, run in the browser before the save. The server runs them again. */
export function CheckBotForm(values: MessagingBotFormValues, bots: readonly MessagingBotRow[]): MessagingBotFieldError[] {
    return CheckMessagingBotInput(ToSaveInput(values), { Bots: bots, Platform: 'Teams', AgentProblem: null });
}

/** The messaging endpoint the bot has or will get. Null when Teams is off in the server. */
export function EndpointPreview(
    baseURL: string | null,
    values: MessagingBotFormValues,
    bots: readonly MessagingBotRow[],
    agentName: string | null,
): string | null {
    if (!baseURL) {
        return null;
    }
    const existing = values.BotID ? bots.find((bot) => UUIDsEqual(bot.ID, values.BotID)) : undefined;
    const taken = bots.filter((bot) => bot.Platform === 'Teams' && bot.Path).map((bot) => bot.Path ?? '');
    const path = existing ? existing.Path : values.AgentID ? MakeBotPath(agentName ?? values.Name, taken) : null;
    return path ? `${baseURL.replace(/\/+$/, '')}/${path}` : baseURL;
}

/** The message for one field, or null. */
export function ErrorFor(errors: readonly MessagingBotFieldError[], field: string): string | null {
    return errors.find((error) => error.Field === field)?.Message ?? null;
}

/** The error fields that the bot forms show next to an input. */
export const FORM_FIELD_NAMES: readonly string[] = [
    'Name',
    'AppID',
    'TenantID',
    'ClientSecret',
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
    return result.Output?.Deleted === false ? 'The bot was not found. Another user may have deleted it.' : null;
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

/** The number of changed fields. A typed tenant or secret counts as a change, because the saved values are not shown. */
export function ChangedFieldCount(initial: MessagingBotFormValues, current: MessagingBotFormValues): number {
    let count = COMPARED_TEXT_FIELDS.filter((field) => initial[field].trim() !== current[field].trim()).length;
    if (!sameScopes(initial.Scopes, current.Scopes)) {
        count++;
    }
    if (initial.SendArtifactFiles !== current.SendArtifactFiles) {
        count++;
    }
    if (current.TenantID.trim()) {
        count++;
    }
    if (current.ClientSecret.trim()) {
        count++;
    }
    return count;
}
