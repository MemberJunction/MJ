import { describe, expect, it } from 'vitest';
import { NewBotForm, type MessagingBotFormValues } from './messaging-bot-form';
import { CanContinue, FirstPublishStep, StepForField } from './publish-steps';

const agent = { ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Sage', Description: 'Helps.' };
const choice = { Kind: 'Agent' as const, AgentID: agent.ID };

/** A Slack form with the given values. */
function form(overrides: Partial<MessagingBotFormValues> = {}): MessagingBotFormValues {
    return { ...NewBotForm(agent, '', 'Slack'), ...overrides };
}

describe('FirstPublishStep', () => {
    it('starts at step 2 when an agent is given', () => {
        expect(FirstPublishStep(agent.ID)).toBe(2);
        expect(FirstPublishStep(null)).toBe(1);
    });
});

describe('CanContinue for Teams', () => {
    it('needs a choice on step 1', () => {
        expect(CanContinue('Teams', 1, null, null)).toBe(false);
        expect(CanContinue('Teams', 1, null, { Kind: 'Main' })).toBe(true);
    });

    it('needs the App ID, tenant and secret on step 2', () => {
        const values = NewBotForm(agent, '');
        expect(CanContinue('Teams', 2, values, choice)).toBe(false);
        const filled = { ...values, AppID: 'x', TenantID: 'y', ClientSecret: 'z' };
        expect(CanContinue('Teams', 2, filled, choice)).toBe(true);
        expect(CanContinue('Teams', 2, { ...filled, ClientSecret: '  ' }, choice)).toBe(false);
    });

    it('needs at least one place to use the app on step 3', () => {
        const values = NewBotForm(agent, '');
        expect(CanContinue('Teams', 3, values, choice)).toBe(true);
        expect(CanContinue('Teams', 3, { ...values, Scopes: [] }, choice)).toBe(false);
    });
});

describe('CanContinue for Slack', () => {
    it('Slack step 3 needs xoxb- and, with Socket Mode, xapp-', () => {
        expect(CanContinue('Slack', 3, form({ AppID: 'A0X', SigningSecret: 's', BotToken: 'xoxb-1' }))).toBe(true);
        expect(CanContinue('Slack', 3, form({ AppID: 'A0X', SigningSecret: 's', BotToken: 'xapp-1' }))).toBe(false);
        expect(CanContinue('Slack', 3, form({ AppID: 'A0X', SigningSecret: 's', BotToken: 'xoxb-1', SocketMode: true, AppToken: '' }))).toBe(false);
        expect(CanContinue('Slack', 3, form({ AppID: 'A0X', SigningSecret: 's', BotToken: 'xoxb-1', SocketMode: true, AppToken: 'xapp-1' }))).toBe(true);
    });

    it('Slack step 3 needs a Slack App ID and a signing secret', () => {
        expect(CanContinue('Slack', 3, form({ AppID: 'abc', SigningSecret: 's', BotToken: 'xoxb-1' }))).toBe(false);
        expect(CanContinue('Slack', 3, form({ AppID: 'A0X', SigningSecret: ' ', BotToken: 'xoxb-1' }))).toBe(false);
    });

    it('Slack step 2 refuses a long description of 1-174 characters', () => {
        expect(CanContinue('Slack', 2, form({ FullDescription: '' }))).toBe(true);
        expect(CanContinue('Slack', 2, form({ FullDescription: 'x'.repeat(174) }))).toBe(false);
        expect(CanContinue('Slack', 2, form({ FullDescription: 'x'.repeat(175) }))).toBe(true);
        expect(CanContinue('Slack', 2, form({ FullDescription: 'x'.repeat(4001) }))).toBe(false);
    });

    it('Slack step 2 needs an app name and a short description within the Slack lengths', () => {
        expect(CanContinue('Slack', 2, form({ ShortName: '' }))).toBe(false);
        expect(CanContinue('Slack', 2, form({ ShortName: 'x'.repeat(36) }))).toBe(false);
        expect(CanContinue('Slack', 2, form({ ShortDescription: '' }))).toBe(false);
        expect(CanContinue('Slack', 2, form({ ShortDescription: 'x'.repeat(141) }))).toBe(false);
    });
});

describe('StepForField', () => {
    it('sends Teams login fields to step 2 and app fields to step 3', () => {
        expect(StepForField('Teams', 'ClientSecret')).toBe(2);
        expect(StepForField('Teams', 'AppID')).toBe(2);
        expect(StepForField('Teams', 'AppSettings.ShortName')).toBe(3);
        expect(StepForField('Teams', 'AgentID')).toBe(3);
    });

    it('sends Slack app fields to step 2 and login fields to step 3', () => {
        expect(StepForField('Slack', 'AppSettings.FullDescription')).toBe(2);
        expect(StepForField('Slack', 'BotToken')).toBe(3);
        expect(StepForField('Slack', 'AppToken')).toBe(3);
        expect(StepForField('Slack', 'AppID')).toBe(3);
    });
});
