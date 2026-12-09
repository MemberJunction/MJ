import type { MessagingBotsPlatform } from '@memberjunction/core-entities';

/** A saved connection value that the user can replace. */
export type ReplaceableField = 'TenantID' | 'ClientSecret' | 'SigningSecret' | 'BotToken' | 'AppToken';

/** A connection field of a saved app. */
export type ConnectionField = 'AppID' | ReplaceableField;

/** The secret field that **Fix login** opens first. */
export function FixLoginField(platform: MessagingBotsPlatform): ReplaceableField {
    return platform === 'Slack' ? 'SigningSecret' : 'ClientSecret';
}

/**
 * The secret fields that open with the App ID field. A new app needs its own secrets.
 * A Slack app with Socket Mode also needs its own app-level token.
 */
export function AppIDChangeFields(platform: MessagingBotsPlatform, socketMode: boolean): ReplaceableField[] {
    if (platform === 'Teams') {
        return ['ClientSecret'];
    }
    return socketMode ? ['SigningSecret', 'BotToken', 'AppToken'] : ['SigningSecret', 'BotToken'];
}
