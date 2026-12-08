/** App fields of one Teams or Slack messaging bot. Empty fields use defaults from the agent and the publisher details. */
export interface IMessagingBotAppSettings {
    /** Short app name. Teams: at most 30 characters. Slack: the app name, at most 35 characters. Default: the agent name, or "MemberJunction" for the main bot. */
    ShortName?: string | null;
    /** Full app name, at most 100 characters. Teams only. */
    FullName?: string | null;
    /** Short description. Teams: at most 80 characters. Slack: at most 140 characters. */
    ShortDescription?: string | null;
    /** Full description. Teams: at most 4000 characters. Slack: the long description, empty or 175 to 4000 characters. */
    FullDescription?: string | null;
    /** Where people can use the app. Teams only. Default: personal and team. */
    Scopes?: Array<'personal' | 'team' | 'groupChat'> | null;
    /** Asks Teams for permission to read files that people attach. Teams only. Default: false. */
    RequestFileUploadPermission?: boolean | null;
    /**
     * Puts Excel, CSV or JSON buttons on answers that have an artifact, in 1:1 chats and channels.
     * The file is made with the MJ permissions of the person who selects a button, and goes to their
     * 1:1 chat with the bot. Default: false.
     */
    SendArtifactFiles?: boolean | null;
    /** True for a Slack app that connects with Socket Mode instead of a Request URL. Slack only. Default: false. */
    SocketMode?: boolean | null;
}
