import { describe, expect, it } from 'vitest';
import { SLACK_PROVIDER_NAME, TEAMS_PROVIDER_NAME } from '@memberjunction/core-entities';
import { ExternalAppIDChangeFields, FixLoginField } from './connection-fields';

describe('FixLoginField', () => {
    it('opens the Signing Secret of a Slack app, its first secret field', () => {
        expect(FixLoginField(SLACK_PROVIDER_NAME)).toBe('SigningSecret');
    });

    it('opens the Client Secret of a Teams app', () => {
        expect(FixLoginField(TEAMS_PROVIDER_NAME)).toBe('ClientSecret');
    });
});

describe('ExternalAppIDChangeFields', () => {
    it('opens the app-level token with the other Slack secrets when the app uses Socket Mode', () => {
        expect(ExternalAppIDChangeFields(SLACK_PROVIDER_NAME, true)).toEqual(['SigningSecret', 'BotToken', 'AppToken']);
    });

    it('opens only ClientSecret for Teams', () => {
        expect(ExternalAppIDChangeFields(TEAMS_PROVIDER_NAME, false)).toEqual(['ClientSecret']);
    });
});
