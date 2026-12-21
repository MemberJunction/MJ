import { describe, expect, it } from 'vitest';
import { SLACK_PROVIDER_NAME, TEAMS_PROVIDER_NAME } from '@memberjunction/core-entities';
import { NewAppForm, type MessagingAppFormValues } from './messaging-app-form';
import { CanContinue, FirstPublishStep, StepForField } from './publish-steps';

const agent = { ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Sage', Description: 'Helps.' };
const choice = { Kind: 'Agent' as const, AgentID: agent.ID };

/** A Slack form with the given values. */
function form(overrides: Partial<MessagingAppFormValues> = {}): MessagingAppFormValues {
    return { ...NewAppForm(agent, '', SLACK_PROVIDER_NAME), ...overrides };
}

describe('FirstPublishStep', () => {
    it('starts at step 2 when an agent is given', () => {
        expect(FirstPublishStep(agent.ID)).toBe(2);
        expect(FirstPublishStep(null)).toBe(1);
    });
});

describe('CanContinue for Teams', () => {
    it('needs a choice on step 1', () => {
        expect(CanContinue(TEAMS_PROVIDER_NAME, 1, null, null)).toBe(false);
        expect(CanContinue(TEAMS_PROVIDER_NAME, 1, null, { Kind: 'AllAgents' })).toBe(true);
    });

    it('needs the External App ID, tenant and secret on step 2', () => {
        const values = NewAppForm(agent, '');
        expect(CanContinue(TEAMS_PROVIDER_NAME, 2, values, choice)).toBe(false);
        const filled = { ...values, ExternalAppID: 'x', TenantID: 'y', ClientSecret: 'z' };
        expect(CanContinue(TEAMS_PROVIDER_NAME, 2, filled, choice)).toBe(true);
        expect(CanContinue(TEAMS_PROVIDER_NAME, 2, { ...filled, ClientSecret: '  ' }, choice)).toBe(false);
    });

    it('needs at least one place to use the app on step 3', () => {
        const values = NewAppForm(agent, '');
        expect(CanContinue(TEAMS_PROVIDER_NAME, 3, values, choice)).toBe(true);
        expect(CanContinue(TEAMS_PROVIDER_NAME, 3, { ...values, Scopes: [] }, choice)).toBe(false);
    });
});

describe('CanContinue for Slack', () => {
    it('Slack step 3 needs xoxb- and, with Socket Mode, xapp-', () => {
        expect(CanContinue(SLACK_PROVIDER_NAME, 3, form({ ExternalAppID: 'A0X', SigningSecret: 's', BotToken: 'xoxb-1' }))).toBe(true);
        expect(CanContinue(SLACK_PROVIDER_NAME, 3, form({ ExternalAppID: 'A0X', SigningSecret: 's', BotToken: 'xapp-1' }))).toBe(false);
        expect(CanContinue(SLACK_PROVIDER_NAME, 3, form({ ExternalAppID: 'A0X', SigningSecret: 's', BotToken: 'xoxb-1', SocketMode: true, AppToken: '' }))).toBe(false);
        expect(CanContinue(SLACK_PROVIDER_NAME, 3, form({ ExternalAppID: 'A0X', SigningSecret: 's', BotToken: 'xoxb-1', SocketMode: true, AppToken: 'xapp-1' }))).toBe(true);
    });

    it('Slack step 3 needs a Slack App ID and requires a signing secret only in HTTP mode', () => {
        expect(CanContinue(SLACK_PROVIDER_NAME, 3, form({ ExternalAppID: 'abc', SigningSecret: 's', BotToken: 'xoxb-1' }))).toBe(false);
        expect(CanContinue(SLACK_PROVIDER_NAME, 3, form({ ExternalAppID: 'A0X', SigningSecret: ' ', BotToken: 'xoxb-1' }))).toBe(false);
        expect(CanContinue(SLACK_PROVIDER_NAME, 3, form({ ExternalAppID: 'A0X', SigningSecret: '', BotToken: 'xoxb-1', SocketMode: true, AppToken: 'xapp-1' }))).toBe(true);
    });

    it('Slack step 2 refuses a long description of 1-174 characters', () => {
        expect(CanContinue(SLACK_PROVIDER_NAME, 2, form({ FullDescription: '' }))).toBe(true);
        expect(CanContinue(SLACK_PROVIDER_NAME, 2, form({ FullDescription: 'x'.repeat(174) }))).toBe(false);
        expect(CanContinue(SLACK_PROVIDER_NAME, 2, form({ FullDescription: 'x'.repeat(175) }))).toBe(true);
        expect(CanContinue(SLACK_PROVIDER_NAME, 2, form({ FullDescription: 'x'.repeat(4001) }))).toBe(false);
    });

    it('Slack step 2 needs an app name and a short description within the Slack lengths', () => {
        expect(CanContinue(SLACK_PROVIDER_NAME, 2, form({ ShortName: '' }))).toBe(false);
        expect(CanContinue(SLACK_PROVIDER_NAME, 2, form({ ShortName: 'x'.repeat(36) }))).toBe(false);
        expect(CanContinue(SLACK_PROVIDER_NAME, 2, form({ ShortDescription: '' }))).toBe(false);
        expect(CanContinue(SLACK_PROVIDER_NAME, 2, form({ ShortDescription: 'x'.repeat(141) }))).toBe(false);
    });
});

describe('StepForField', () => {
    it('sends Teams login fields to step 2 and app fields to step 3', () => {
        expect(StepForField(TEAMS_PROVIDER_NAME, 'ClientSecret')).toBe(2);
        expect(StepForField(TEAMS_PROVIDER_NAME, 'ExternalAppID')).toBe(2);
        expect(StepForField(TEAMS_PROVIDER_NAME, 'Configuration.ShortName')).toBe(3);
        expect(StepForField(TEAMS_PROVIDER_NAME, 'AgentIDs')).toBe(3);
    });

    it('sends Slack app fields to step 2 and login fields to step 3', () => {
        expect(StepForField(SLACK_PROVIDER_NAME, 'Configuration.FullDescription')).toBe(2);
        expect(StepForField(SLACK_PROVIDER_NAME, 'BotToken')).toBe(3);
        expect(StepForField(SLACK_PROVIDER_NAME, 'AppToken')).toBe(3);
        expect(StepForField(SLACK_PROVIDER_NAME, 'ExternalAppID')).toBe(3);
    });
});
