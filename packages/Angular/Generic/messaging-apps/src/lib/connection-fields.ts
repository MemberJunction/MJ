import { SLACK_PROVIDER_NAME, type MessagingAppsPlatform } from '@memberjunction/core-entities';

/** A saved connection value that the user can replace. */
export type ReplaceableField = 'TenantID' | 'ClientSecret' | 'SigningSecret' | 'BotToken' | 'AppToken';

/** A connection field of a saved app. */
export type ConnectionField = 'ExternalAppID' | ReplaceableField;

/** The secret field that **Fix login** opens first. */
export function FixLoginField(platform: MessagingAppsPlatform): ReplaceableField {
    return platform === SLACK_PROVIDER_NAME ? 'SigningSecret' : 'ClientSecret';
}

/**
 * The secret fields that open with the External App ID field. A new app needs its own secrets.
 * A Slack app with Socket Mode also needs its own app-level token.
 */
export function ExternalAppIDChangeFields(platform: MessagingAppsPlatform, socketMode: boolean): ReplaceableField[] {
    if (platform !== SLACK_PROVIDER_NAME) {
        return ['ClientSecret'];
    }
    return socketMode ? ['SigningSecret', 'BotToken', 'AppToken'] : ['SigningSecret', 'BotToken'];
}
