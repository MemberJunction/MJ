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

/** The live state of one Teams bot in the server that answers. */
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
}

/** Input of `MessagingBots.GetSetupInfo`. The operation takes no values. */
export interface MessagingBotsGetSetupInfoInput {}

/** Output of `MessagingBots.GetSetupInfo`. */
export interface MessagingBotsGetSetupInfoOutput {
  /** True when this server runs the Teams extension. */
  TeamsEnabled: boolean;
  /** Public URL of the main bot's messaging endpoint. Agent bots add `/<path>`. Null when Teams is off. */
  EndpointBaseURL: string | null;
  PublisherDetails: MessagingBotsPublisherDetails | null;
  /** The required publisher fields that are empty. */
  MissingPublisherFields: string[];
  /** The live state of each bot. Empty when Teams is off or its state cannot be read. */
  BotStates: MessagingBotsBotState[];
}

/** Input of `MessagingBots.CheckLogin`. With `BotID`, empty values use the bot's stored values. */
export interface MessagingBotsCheckLoginInput {
  BotID?: string | null;
  AppID?: string | null;
  TenantID?: string | null;
  ClientSecret?: string | null;
}

/** Output of `MessagingBots.CheckLogin`. */
export interface MessagingBotsCheckLoginOutput {
  Success: boolean;
  /** Microsoft's error text when the login fails. Never holds the secret. */
  Message: string;
}

/** Input of `MessagingBots.Save`. */
export interface MessagingBotsSaveInput {
  /** Empty for a new bot. */
  BotID?: string | null;
  /** Empty for the main bot. An existing bot cannot change its agent. */
  AgentID?: string | null;
  Name: string;
  AppID: string;
  /** A tenant GUID, or botframework.com for a multi-tenant bot. Empty on an update keeps the stored tenant. */
  TenantID?: string | null;
  /** Empty on an update keeps the stored secret. */
  ClientSecret?: string | null;
  AppSettings?: MessagingBotsAppSettings | null;
}

/** Output of `MessagingBots.Save`. */
export interface MessagingBotsSaveOutput {
  /** False when a check failed. Then `Errors` names each field and nothing was saved. */
  Success: boolean;
  Errors: MessagingBotsFieldError[];
  BotID: string | null;
  Path: string | null;
  /** The messaging endpoint to paste in the Azure Bot. Null when Teams is off in this server. */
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

/** Input of `MessagingBots.GetIcon`. */
export interface MessagingBotsGetIconInput {
  /** Empty gives the MJ icon. */
  AgentID?: string | null;
}

/** Output of `MessagingBots.GetIcon`: the 192×192 color icon that Teams and Slack get. */
export interface MessagingBotsGetIconOutput {
  PngBase64: string;
  /** Where the icon comes from: the agent's logo, its Font Awesome icon, or the MJ icon. */
  Source: 'Logo' | 'FontAwesome' | 'MJ';
}
