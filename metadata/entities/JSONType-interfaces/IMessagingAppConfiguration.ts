/** Provider-specific manifest and runtime configuration of a MessagingApp. */
export interface IMessagingAppConfiguration {
    /** Teams only: semantic version of the last built Teams app package (for example "1.0.0"). */
    AppVersion?: string | null;
    /** Short app name. Teams: at most 30 characters. Slack: app name, at most 35 characters. */
    ShortName?: string | null;
    /** Full app name, at most 100 characters. Teams only. */
    FullName?: string | null;
    /** Short description. Teams: at most 80 characters. Slack: at most 140 characters. */
    ShortDescription?: string | null;
    /** Full description. Teams: at most 4000 characters. Slack: empty or 175 to 4000 characters. */
    FullDescription?: string | null;
    /** Where people can use the app. Teams only. Default: personal and team. */
    Scopes?: Array<'personal' | 'team' | 'groupChat'> | null;
    /** Requests permission to read files that users attach. Teams only. Default: false. */
    RequestFileUploadPermission?: boolean | null;
    /** Shows Excel, CSV, or JSON export buttons on replies with artifacts. Default: false. */
    SendArtifactFiles?: boolean | null;
    /** Slack only: connects with Socket Mode instead of a public Request URL. Default: false. */
    SocketMode?: boolean | null;
}
