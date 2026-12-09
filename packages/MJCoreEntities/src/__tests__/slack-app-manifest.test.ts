import { describe, expect, it } from 'vitest';
import { BuildSlackAppManifest, SlackCreateAppURL, type SlackAppManifestOptions } from '../custom/MessagingBots/slack-app-manifest';

function opts(overrides: Partial<SlackAppManifestOptions> = {}): SlackAppManifestOptions {
    return {
        AppName: 'Sage',
        ShortDescription: 'Ask Sage',
        LongDescription: null,
        BackgroundColor: '#264FAF',
        SendArtifactFiles: false,
        SocketMode: true,
        EventsURL: null,
        InteractURL: null,
        SlashCommands: null,
        ...overrides,
    };
}

describe('BuildSlackAppManifest', () => {
    it('builds a Request URL manifest for an agent app', () => {
        const m = BuildSlackAppManifest(opts({ SocketMode: false, EventsURL: 'https://x/api/webhook/slack/apps/sage', InteractURL: 'https://x/api/webhook/slack/apps/sage/interact' }));
        expect(m.settings.event_subscriptions.request_url).toBe('https://x/api/webhook/slack/apps/sage');
        expect(m.settings.interactivity.request_url).toBe('https://x/api/webhook/slack/apps/sage/interact');
        expect(m.settings.socket_mode_enabled).toBe(false);
        expect(m.settings.org_deploy_enabled).toBe(false);
        expect(m.settings.token_rotation_enabled).toBe(false);
        expect(m.settings.interactivity.is_enabled).toBe(true);
        expect(m.settings.event_subscriptions.bot_events).toEqual(['app_mention', 'message.im', 'message.channels', 'message.groups']);
        expect(m.oauth_config.scopes.bot).toEqual(['app_mentions:read', 'channels:history', 'groups:history', 'im:history', 'chat:write', 'users:read', 'users:read.email']);
        expect(m.features.slash_commands).toBeUndefined();
        expect(m.features.bot_user).toEqual({ display_name: 'Sage', always_online: true });
        expect(m.features.app_home).toEqual({ messages_tab_enabled: true, messages_tab_read_only_enabled: false, home_tab_enabled: false });
        expect(m.display_information).toEqual({ name: 'Sage', description: 'Ask Sage', background_color: '#264FAF' });
    });

    it('a Socket Mode manifest has no URLs', () => {
        const m = BuildSlackAppManifest(opts({ SocketMode: true, EventsURL: 'https://x/e', InteractURL: 'https://x/i' }));
        expect(m.settings.socket_mode_enabled).toBe(true);
        expect(m.settings.event_subscriptions.request_url).toBeUndefined();
        expect(m.settings.interactivity.request_url).toBeUndefined();
        expect('request_url' in m.settings.event_subscriptions).toBe(false);
    });

    it('adds files:write only with SendArtifactFiles', () => {
        expect(BuildSlackAppManifest(opts({ SendArtifactFiles: true })).oauth_config.scopes.bot).toContain('files:write');
        expect(BuildSlackAppManifest(opts({ SendArtifactFiles: false })).oauth_config.scopes.bot).not.toContain('files:write');
    });

    it('the All agents manifest has the slash commands, commands and chat:write.customize', () => {
        const m = BuildSlackAppManifest(opts({
            SocketMode: false,
            EventsURL: 'https://x/api/webhook/slack',
            InteractURL: 'https://x/api/webhook/slack/interact',
            SlashCommands: [{ Command: '/sage', Description: 'Ask Sage', URL: 'https://x/api/webhook/slack/slash' }],
        }));
        expect(m.features.slash_commands).toEqual([{ command: '/sage', url: 'https://x/api/webhook/slack/slash', description: 'Ask Sage', should_escape: false }]);
        expect(m.oauth_config.scopes.bot).toContain('commands');
        expect(m.oauth_config.scopes.bot).toContain('chat:write.customize');
    });

    it('a Socket Mode All agents manifest has slash commands without a url', () => {
        const m = BuildSlackAppManifest(opts({
            SocketMode: true,
            SlashCommands: [{ Command: '/sage', Description: 'Ask Sage', URL: '/slash' }],
        }));
        expect(m.features.slash_commands).toEqual([{ command: '/sage', description: 'Ask Sage', should_escape: false }]);
        expect('url' in (m.features.slash_commands?.[0] ?? {})).toBe(false);
    });

    it('adds commands and chat:write.customize but no slash_commands for an empty list', () => {
        const m = BuildSlackAppManifest(opts({ SlashCommands: [] }));
        expect(m.features.slash_commands).toBeUndefined();
        expect(m.oauth_config.scopes.bot).toContain('commands');
        expect(m.oauth_config.scopes.bot).toContain('chat:write.customize');
    });

    it('leaves out long_description when it is null', () => {
        expect('long_description' in BuildSlackAppManifest(opts()).display_information).toBe(false);
        expect(BuildSlackAppManifest(opts({ LongDescription: 'Long text' })).display_information.long_description).toBe('Long text');
    });
});

describe('SlackCreateAppURL', () => {
    it('SlackCreateAppURL encodes the JSON', () => {
        const m = BuildSlackAppManifest(opts({ LongDescription: 'A & B ?=#' }));
        const url = SlackCreateAppURL(m);
        expect(url.startsWith('https://api.slack.com/apps?new_app=1&manifest_json=')).toBe(true);
        expect(JSON.parse(decodeURIComponent(url.split('manifest_json=')[1]))).toEqual(m);
    });
});
