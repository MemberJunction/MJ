/** The platform of an app. */
export type MessagingBotsPlatform = 'Teams' | 'Slack';

/** A problem with one input field of `MessagingBots.Save`. App settings fields are named `AppSettings.<Field>`. */
export interface MessagingBotsFieldError {
  Field: string;
  Message: string;
}

/** The Teams publisher details of this MJ instance. */
export interface MessagingBotsPublisherDetails {
  PublisherName: string;
  WebsiteURL: string;
  PrivacyURL: string;
  TermsURL: string;
  DefaultTenantID?: string | null;
  AccentColor?: string | null;
}

/** The live state of one app in the server that answers. */
export interface MessagingBotsBotState {
  /** Null for the main bot. */
  Path: string | null;
  State: 'Running' | 'Disabled' | 'Failed';
  /** Why the bot is not running. */
  Reason?: string | null;
}

/** Teams app fields of a bot. Empty fields use the defaults from the agent and the publisher details. */
export interface MessagingBotsAppSettings {
  ShortName?: string | null;
  FullName?: string | null;
  ShortDescription?: string | null;
  FullDescription?: string | null;
  Scopes?: Array<'personal' | 'team' | 'groupChat'> | null;
  RequestFileUploadPermission?: boolean | null;
  /** Puts file buttons on answers that have an artifact. The file goes to the 1:1 chat of the person who selects a button. */
  SendArtifactFiles?: boolean | null;
  /** Slack only: the app connects with Socket Mode and needs no public request URL. */
  SocketMode?: boolean | null;
}

/** The state of one platform in the server that answers. */
export interface MessagingBotsPlatformInfo {
  Platform: MessagingBotsPlatform;
  /** True when this server runs the extension of the platform. */
  Enabled: boolean;
  /** Public URL of the All agents app endpoint. Agent apps add their path. Null when the platform is off. */
  EndpointBaseURL: string | null;
  /** The live state of each app. Empty when the platform is off or its state cannot be read. */
  States: MessagingBotsBotState[];
}

/** Input of `MessagingBots.GetSetupInfo`. The operation takes no values. */
export interface MessagingBotsGetSetupInfoInput {}

/** Output of `MessagingBots.GetSetupInfo`. */
export interface MessagingBotsGetSetupInfoOutput {
  /** One entry for each platform: Teams, then Slack. */
  Platforms: MessagingBotsPlatformInfo[];
  PublisherDetails: MessagingBotsPublisherDetails | null;
  /** The required publisher fields that are empty. */
  MissingPublisherFields: string[];
}

/** Input of `MessagingBots.CheckLogin`. With `BotID`, empty values use the app's stored values. */
export interface MessagingBotsCheckLoginInput {
  /** Empty means Teams. */
  Platform?: MessagingBotsPlatform | null;
  BotID?: string | null;
  AppID?: string | null;
  /** Teams only. */
  TenantID?: string | null;
  /** Teams only. */
  ClientSecret?: string | null;
  /** Slack only: the Bot User OAuth Token. */
  BotToken?: string | null;
}

/** Output of `MessagingBots.CheckLogin`. */
export interface MessagingBotsCheckLoginOutput {
  Success: boolean;
  /** Microsoft's or Slack's error text when the login fails. Never holds a secret or a token. */
  Message: string;
}

/** Input of `MessagingBots.Save`. */
export interface MessagingBotsSaveInput {
  /** Empty means Teams. */
  Platform?: MessagingBotsPlatform | null;
  /** Empty for a new app. */
  BotID?: string | null;
  /** Empty for the main bot. An existing bot cannot change its agent. */
  AgentID?: string | null;
  Name: string;
  AppID: string;
  /** A tenant GUID, or botframework.com for a multi-tenant bot. Empty on an update keeps the stored tenant. */
  TenantID?: string | null;
  /** Teams only. Empty on an update keeps the stored secret. */
  ClientSecret?: string | null;
  /** Slack only: the Bot User OAuth Token (`xoxb-`). Empty on an update keeps the stored token. */
  BotToken?: string | null;
  /** Slack only. Empty on an update keeps the stored secret. */
  SigningSecret?: string | null;
  /** Slack only: the app-level token (`xapp-`). Needed with Socket Mode. Empty on an update keeps the stored token. */
  AppToken?: string | null;
  /** Slack only: the path from `GetSlackManifest` for a new agent app. Ignored on an update. */
  Path?: string | null;
  AppSettings?: MessagingBotsAppSettings | null;
}

/** Output of `MessagingBots.Save`. */
export interface MessagingBotsSaveOutput {
  /** False when a check failed. Then `Errors` names each field and nothing was saved. */
  Success: boolean;
  Errors: MessagingBotsFieldError[];
  BotID: string | null;
  Path: string | null;
  /** Teams: the messaging endpoint to paste in the Azure Bot, or null when Teams is off. Slack: the request URL, or null with Socket Mode. */
  EndpointURL: string | null;
}

/** Input of `MessagingBots.BuildAppPackage`. */
export interface MessagingBotsBuildAppPackageInput {
  BotID: string;
}

/** Output of `MessagingBots.BuildAppPackage`. */
export interface MessagingBotsBuildAppPackageOutput {
  FileName: string;
  ZipBase64: string;
  /** The version saved on the bot. */
  AppVersion: string;
}

/** Input of `MessagingBots.Delete`. */
export interface MessagingBotsDeleteInput {
  BotID: string;
}

/** Output of `MessagingBots.Delete`. */
export interface MessagingBotsDeleteOutput {
  /** False when the bot was not found. */
  Deleted: boolean;
}

/** Input of `MessagingBots.GetSlackManifest`. */
export interface MessagingBotsGetSlackManifestInput {
  /** The existing app, which keeps its path. Empty for a new app. */
  BotID?: string | null;
  /** Empty for the All agents app. */
  AgentID?: string | null;
  Name: string;
  ShortDescription: string;
  FullDescription?: string | null;
  SendArtifactFiles?: boolean | null;
  SocketMode?: boolean | null;
}

/** Output of `MessagingBots.GetSlackManifest`. */
export interface MessagingBotsGetSlackManifestOutput {
  /** The path of the agent app, to pass to `Save` for a new app. Null for the All agents app. */
  Path: string | null;
  ManifestJSON: string;
  /** The Slack page that makes a new app from the manifest. */
  CreateAppURL: string;
}

/** Input of `MessagingBots.GetIcon`. */
export interface MessagingBotsGetIconInput {
  /** Empty gives the MJ icon. */
  AgentID?: string | null;
  /** 192 (default, Teams) or 512 (Slack). Other values give 192. */
  Size?: number | null;
}

/** Output of `MessagingBots.GetIcon`: the color icon that Teams and Slack get. */
export interface MessagingBotsGetIconOutput {
  PngBase64: string;
  /** Where the icon comes from: the agent's logo, its Font Awesome icon, or the MJ icon. */
  Source: 'Logo' | 'FontAwesome' | 'MJ';
}
