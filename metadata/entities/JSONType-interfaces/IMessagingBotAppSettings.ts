/** Teams app fields for one messaging bot. Empty fields use defaults from the agent and the publisher details. */
export interface IMessagingBotAppSettings {
    /** Short app name, at most 30 characters. Default: the agent name, or "MemberJunction" for the main bot. */
    ShortName?: string | null;
    /** Full app name, at most 100 characters. */
    FullName?: string | null;
    /** Short description, at most 80 characters. */
    ShortDescription?: string | null;
    /** Full description, at most 4000 characters. */
    FullDescription?: string | null;
    /** Color icon: a 192×192 PNG as base64, without a data: prefix. Default: the MJ icon. */
    ColorIconPngBase64?: string | null;
    /** Where people can use the app. Default: personal and team. */
    Scopes?: Array<'personal' | 'team' | 'groupChat'> | null;
    /** Asks Teams for permission to read files that people attach. Default: false. */
    RequestFileUploadPermission?: boolean | null;
}
