import {
    CheckMessagingAppInput,
    DEFAULT_MAIN_APP_NAME,
    MakeWebhookPath,
    NormalizeMessagingProviderName,
    SLACK_APP_TEXT_LIMITS,
    SLACK_PROVIDER_NAME,
    TEAMS_APP_TEXT_LIMITS,
    TEAMS_PROVIDER_NAME,
    type MessagingAppConfiguration,
    type MessagingAppFieldError,
    type MessagingAppRow,
    type MessagingAppsBuildManifestInput,
    type MessagingAppsPlatform,
    type MessagingAppsSaveInput,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { EndpointFor } from './app-row-view';

/** Places where people can use a Teams app. */
export type TeamsAppScope = 'personal' | 'team' | 'groupChat';

/** The values of the add panel and the edit panel. */
export interface MessagingAppFormValues {
    AppID: string | null;
    RoutingMode: 'All Agents' | 'Assigned Agents';
    AgentIDs: string[];
    Name: string;
    ExternalAppID: string;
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
    /** Slack: the webhook path that `BuildManifest` reserved for a new agent app. */
    ManifestWebhookPath: string | null;
    /** The saved `Configuration`. The save keeps the fields that the app forms do not show. */
    SavedConfiguration: MessagingAppConfiguration;
}

/** The agent fields the app forms use. */
export interface FormAgent {
    ID: string;
    Name: string | null;
    Description: string | null;
}

/** The app fields the app forms use. */
export interface FormApp {
    ID: string;
    RoutingMode: 'All Agents' | 'Assigned Agents';
    AgentIDs: string[];
    Name: string;
    ExternalAppID: string;
    ConfigurationObject: MessagingAppConfiguration | null;
}

/** Scopes of a new app: 1:1 chat and teams. */
export const DEFAULT_FORM_SCOPES: readonly TeamsAppScope[] = ['personal', 'team'];

/** The empty Slack fields of a form. */
const EMPTY_SLACK_FIELDS = { BotToken: '', SigningSecret: '', AppToken: '', ManifestWebhookPath: null } as const;

/** The app texts of a new app from the agent description, within the lengths of the platform. */
function newAppTexts(
    name: string,
    description: string,
    platform: MessagingAppsPlatform,
): Pick<MessagingAppFormValues, 'ShortName' | 'ShortDescription' | 'FullDescription'> {
    const firstSentence = description.split(/(?<=[.!?])\s/)[0] ?? '';
    if (platform === SLACK_PROVIDER_NAME) {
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
export function NewAppForm(
    agent: FormAgent | null,
    defaultTenantID: string | null | undefined,
    platform: MessagingAppsPlatform = TEAMS_PROVIDER_NAME,
): MessagingAppFormValues {
    const description = (agent?.Description ?? '').replace(/\s+/g, ' ').trim();
    const name = agent?.Name ?? DEFAULT_MAIN_APP_NAME;
    const texts =
        agent || platform === SLACK_PROVIDER_NAME
            ? newAppTexts(name, description, platform)
            : { ShortName: '', ShortDescription: '', FullDescription: '' };
    return {
        AppID: null,
        RoutingMode: agent ? 'Assigned Agents' : 'All Agents',
        AgentIDs: agent ? [agent.ID] : [],
        Name: name,
        ExternalAppID: '',
        TenantID: defaultTenantID ?? '',
        ClientSecret: '',
        ...texts,
        Scopes: [...DEFAULT_FORM_SCOPES],
        SendArtifactFiles: false,
        ...EMPTY_SLACK_FIELDS,
        SocketMode: false,
        SavedConfiguration: {},
    };
}

/** An app name that no taken name matches (trimmed, case ignored). A taken name gets " 2", " 3", … until it is free. */
export function FreeAppName(name: string, takenNames: Iterable<string>): string {
    const base = name.trim();
    const taken = new Set([...takenNames].map((entry) => entry.trim().toLowerCase()));
    let candidate = base;
    for (let suffix = 2; taken.has(candidate.toLowerCase()); suffix++) {
        candidate = `${base} ${suffix}`;
    }
    return candidate;
}

/** The values of an existing app. The tenant and secret stay empty, so the saved values are kept. */
export function EditAppForm(app: FormApp): MessagingAppFormValues {
    const config = app.ConfigurationObject ?? {};
    return {
        AppID: app.ID,
        RoutingMode: app.RoutingMode,
        AgentIDs: app.RoutingMode === 'Assigned Agents' ? [...app.AgentIDs] : [],
        Name: app.Name,
        ExternalAppID: app.ExternalAppID,
        TenantID: '',
        ClientSecret: '',
        ShortName: config.ShortName ?? '',
        ShortDescription: config.ShortDescription ?? '',
        FullDescription: config.FullDescription ?? '',
        Scopes: config.Scopes?.length ? [...config.Scopes] : [...DEFAULT_FORM_SCOPES],
        SendArtifactFiles: config.SendArtifactFiles === true,
        ...EMPTY_SLACK_FIELDS,
        SocketMode: config.SocketMode === true,
        SavedConfiguration: { ...config },
    };
}

/** The configuration of a save: the saved settings that the forms do not show (except server-managed `AppVersion`), then the form texts. Empty texts become null. */
function saveConfiguration(values: MessagingAppFormValues): MessagingAppConfiguration {
    const { AppVersion: _ignoredAppVersion, ...preserved } = values.SavedConfiguration;
    return {
        ...preserved,
        ShortName: values.ShortName.trim() || null,
        ShortDescription: values.ShortDescription.trim() || null,
        FullDescription: values.FullDescription.trim() || null,
        SendArtifactFiles: values.SendArtifactFiles,
    };
}

/**
 * The `MessagingApps.Save` input. Empty texts become null, so the server defaults apply. Saved settings that the
 * forms do not show are kept. Empty secrets keep the saved secrets.
 */
export function ToSaveInput(values: MessagingAppFormValues, platform: MessagingAppsPlatform = TEAMS_PROVIDER_NAME): MessagingAppsSaveInput {
    const common = {
        ProviderName: platform,
        AppID: values.AppID,
        RoutingMode: values.RoutingMode,
        AgentIDs: values.RoutingMode === 'Assigned Agents' ? [...values.AgentIDs] : [],
        Name: values.Name.trim(),
        ExternalAppID: values.ExternalAppID.trim(),
    };
    if (platform === SLACK_PROVIDER_NAME) {
        return {
            ...common,
            BotToken: values.BotToken.trim() || null,
            SigningSecret: values.SigningSecret.trim() || null,
            AppToken: values.AppToken.trim() || null,
            ...(values.ManifestWebhookPath ? { WebhookPath: values.ManifestWebhookPath } : {}),
            Configuration: { ...saveConfiguration(values), SocketMode: values.SocketMode },
        };
    }
    return {
        ...common,
        TenantID: values.TenantID.trim() || null,
        ClientSecret: values.ClientSecret || null,
        Configuration: { ...saveConfiguration(values), Scopes: [...values.Scopes] },
    };
}

/** The `MessagingApps.BuildManifest` input of a Slack form. The app name is the short name, else the record name. */
export function SlackManifestInput(values: MessagingAppFormValues): MessagingAppsBuildManifestInput {
    return {
        AppID: values.AppID,
        ProviderName: SLACK_PROVIDER_NAME,
        AgentIDs: values.RoutingMode === 'Assigned Agents' ? [...values.AgentIDs] : [],
        Name: values.ShortName.trim() || values.Name.trim(),
        ShortDescription: values.ShortDescription.trim(),
        FullDescription: values.FullDescription.trim() || null,
        SendArtifactFiles: values.SendArtifactFiles,
        SocketMode: values.SocketMode,
    };
}

/** The shared save checks, run in the browser before the save. The server runs them again. */
export function CheckAppForm(
    values: MessagingAppFormValues,
    apps: readonly MessagingAppRow[],
    providerID: string,
    platform: MessagingAppsPlatform = TEAMS_PROVIDER_NAME,
): MessagingAppFieldError[] {
    return CheckMessagingAppInput(ToSaveInput(values, platform), {
        Apps: apps,
        ProviderID: providerID,
        ProviderName: platform,
        AgentProblem: null,
    });
}

function appMatchesProvider(app: MessagingAppRow, providerID: string, platform: MessagingAppsPlatform): boolean {
    if (providerID && app.CommunicationProviderID) {
        return UUIDsEqual(app.CommunicationProviderID, providerID);
    }
    return NormalizeMessagingProviderName(app.CommunicationProvider) === platform;
}

/** The endpoint the app has or will get. Null when the platform is off in the server. */
export function EndpointPreview(
    baseURL: string | null,
    values: MessagingAppFormValues,
    apps: readonly MessagingAppRow[],
    providerID: string,
    agentName: string | null,
    platform: MessagingAppsPlatform = TEAMS_PROVIDER_NAME,
): string | null {
    if (!baseURL) {
        return null;
    }
    const existing = values.AppID ? apps.find((app) => UUIDsEqual(app.ID, values.AppID)) : undefined;
    const taken = apps
        .filter((app) => appMatchesProvider(app, providerID, platform) && !!app.WebhookPath)
        .map((app) => app.WebhookPath ?? '');
    const newPath =
        values.RoutingMode === 'Assigned Agents'
            ? (values.ManifestWebhookPath ?? MakeWebhookPath(agentName ?? values.Name, taken))
            : null;
    return EndpointFor(baseURL, existing ? existing.WebhookPath : newPath, platform);
}

/** The message for one field, or null. */
export function ErrorFor(errors: readonly MessagingAppFieldError[], field: string): string | null {
    return errors.find((error) => error.Field === field)?.Message ?? null;
}

/** An app text field of the form. */
export type AppTextField = 'ShortName' | 'ShortDescription' | 'FullDescription';

/**
 * The error of an app text field: the form error, or for a Slack app an empty short description.
 * A Slack manifest needs a short description.
 */
export function AppTextFieldError(
    platform: MessagingAppsPlatform,
    field: AppTextField,
    values: MessagingAppFormValues,
    errors: readonly MessagingAppFieldError[],
): string | null {
    const error = ErrorFor(errors, `Configuration.${field}`);
    if (error || platform !== SLACK_PROVIDER_NAME || field !== 'ShortDescription') {
        return error;
    }
    return AppTextLength(values.ShortDescription) === 0 ? 'Enter a short description.' : null;
}

/** The length of an app text as the rules count it: without spaces at the start and the end. */
export function AppTextLength(value: string): number {
    return value.trim().length;
}

/** The error fields that the app forms show next to an input. */
export const FORM_FIELD_NAMES: readonly string[] = [
    'Name',
    'ExternalAppID',
    'TenantID',
    'ClientSecret',
    'BotToken',
    'SigningSecret',
    'AppToken',
    'Configuration.ShortName',
    'Configuration.ShortDescription',
    'Configuration.FullDescription',
    'Configuration.Scopes',
];

/** The errors that have no input in the app forms, such as `AppID` and `AgentIDs`. The panels show them at the top. */
export function UnplacedErrors(errors: readonly MessagingAppFieldError[]): MessagingAppFieldError[] {
    return errors.filter((error) => !FORM_FIELD_NAMES.includes(error.Field));
}

const COMPARED_TEXT_FIELDS: readonly ('ExternalAppID' | 'ShortName' | 'ShortDescription' | 'FullDescription')[] = [
    'ExternalAppID',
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
export function ChangedFieldCount(initial: MessagingAppFormValues, current: MessagingAppFormValues): number {
    let count = COMPARED_TEXT_FIELDS.filter((field) => initial[field].trim() !== current[field].trim()).length;
    if (!sameScopes(initial.Scopes, current.Scopes)) {
        count++;
    }
    if (initial.SendArtifactFiles !== current.SendArtifactFiles) {
        count++;
    }
    return count + REPLACING_FIELDS.filter((field) => current[field].trim().length > 0).length;
}
