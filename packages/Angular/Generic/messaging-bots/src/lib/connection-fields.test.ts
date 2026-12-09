import { describe, expect, it } from 'vitest';
import { AppIDChangeFields, FixLoginField } from './connection-fields';

describe('FixLoginField', () => {
    it('opens the Signing Secret of a Slack app, its first secret field', () => {
        expect(FixLoginField('Slack')).toBe('SigningSecret');
    });
});

describe('AppIDChangeFields', () => {
    it('opens the app-level token with the other Slack secrets when the app uses Socket Mode', () => {
        expect(AppIDChangeFields('Slack', true)).toEqual(['SigningSecret', 'BotToken', 'AppToken']);
    });
});
