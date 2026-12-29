/** Supported messaging platform names (matching CommunicationProvider.Name). */
export type MessagingAppsPlatform = 'Microsoft Teams' | 'Slack';

/** A validation problem on one input field of `MessagingApps.Save`. */
export interface MessagingAppsFieldError {
  Field: string;
  Message: string;
}

/** Organization-wide Teams publisher details. */
export interface MessagingAppsPublisherDetails {
  PublisherName: string;
  WebsiteURL: string;
  PrivacyURL: string;
  TermsURL: string;
  DefaultTenantID?: string | null;
  AccentColor?: string | null;
}

/** Live runtime state of one messaging app on this server. */
export interface MessagingAppsAppState {
  AppID: string;
  WebhookPath: string | null;
  State: 'Running' | 'Disabled' | 'Failed';
  Reason?: string | null;
}

/** Provider-specific configuration of a MessagingApp. */
export interface MessagingAppsConfiguration {
  AppVersion?: string | null;
  ShortName?: string | null;
  FullName?: string | null;
  ShortDescription?: string | null;
  FullDescription?: string | null;
  Scopes?: Array<'personal' | 'team' | 'groupChat'> | null;
  RequestFileUploadPermission?: boolean | null;
  SendArtifactFiles?: boolean | null;
  SocketMode?: boolean | null;
}

/** Runtime status of one messaging provider on this server. */
export interface MessagingAppsProviderInfo {
  ProviderID: string;
  ProviderName: string;
  Enabled: boolean;
  EndpointBaseURL: string | null;
  States: MessagingAppsAppState[];
}

/** Input of `MessagingApps.GetStatus`. */
export interface MessagingAppsGetStatusInput {}

/** Output of `MessagingApps.GetStatus`. */
export interface MessagingAppsGetStatusOutput {
  Providers: MessagingAppsProviderInfo[];
  PublisherDetails: MessagingAppsPublisherDetails | null;
  MissingPublisherFields: string[];
}

/** Input of `MessagingApps.VerifyCredentials`. With `AppID`, omitted fields use stored credentials. */
export interface MessagingAppsVerifyCredentialsInput {
  CommunicationProviderID?: string | null;
  ProviderName?: MessagingAppsPlatform | null;
  AppID?: string | null;
  ExternalAppID?: string | null;
  TenantID?: string | null;
  ClientSecret?: string | null;
  BotToken?: string | null;
}

/** Output of `MessagingApps.VerifyCredentials`. */
export interface MessagingAppsVerifyCredentialsOutput {
  Success: boolean;
  Message: string;
}

/** Input of `MessagingApps.Save`. */
export interface MessagingAppsSaveInput {
  AppID?: string | null;
  CommunicationProviderID?: string | null;
  ProviderName?: MessagingAppsPlatform | null;
  Name: string;
  ExternalAppID: string;
  RoutingMode?: 'All Agents' | 'Assigned Agents' | null;
  /** Agent IDs served when RoutingMode is Assigned Agents (first or DefaultAgentID is marked IsDefault). */
  AgentIDs?: string[] | null;
  DefaultAgentID?: string | null;
  IsDefault?: boolean | null;
  Status?: 'Active' | 'Disabled' | null;
  WebhookPath?: string | null;
  /** Teams: tenant GUID or botframework.com. Empty on update keeps stored value. */
  TenantID?: string | null;
  /** Teams: client secret. Empty on update keeps stored value. */
  ClientSecret?: string | null;
  /** Slack: bot token (xoxb-). Empty on update keeps stored value. */
  BotToken?: string | null;
  /** Slack: signing secret. Empty on update keeps stored value. */
  SigningSecret?: string | null;
  /** Slack: app-level token (xapp-) for Socket Mode. Empty on update keeps stored value. */
  AppToken?: string | null;
  Configuration?: MessagingAppsConfiguration | null;
}

/** Output of `MessagingApps.Save`. */
export interface MessagingAppsSaveOutput {
  Success: boolean;
  Errors: MessagingAppsFieldError[];
  AppID: string | null;
  WebhookPath: string | null;
  EndpointURL: string | null;
}

/** Input of `MessagingApps.BuildManifest`. */
export interface MessagingAppsBuildManifestInput {
  /** Existing app ID. Required for Teams packages; optional for Slack new-app manifest previews. */
  AppID?: string | null;
  CommunicationProviderID?: string | null;
  ProviderName?: MessagingAppsPlatform | null;
  AgentIDs?: string[] | null;
  Name?: string | null;
  ShortDescription?: string | null;
  FullDescription?: string | null;
  SendArtifactFiles?: boolean | null;
  SocketMode?: boolean | null;
}

/** Output of `MessagingApps.BuildManifest`. */
export interface MessagingAppsBuildManifestOutput {
  ProviderName: string;
  /** Teams: zip file name. */
  FileName?: string | null;
  /** Teams: base64-encoded app package zip. */
  ZipBase64?: string | null;
  /** Teams: incremented package version saved on the app. */
  AppVersion?: string | null;
  /** Slack: manifest JSON string. */
  ManifestJSON?: string | null;
  /** Slack: prefilled Slack app creation URL. */
  CreateAppURL?: string | null;
  /** Slack: reserved webhook path for the new app. */
  WebhookPath?: string | null;
  /** Slack: public request URL (null in Socket Mode). */
  RequestURL?: string | null;
  /** Slack: public agent icon URL if available. */
  IconURL?: string | null;
}
