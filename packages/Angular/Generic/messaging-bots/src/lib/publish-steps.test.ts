import { describe, expect, it } from 'vitest';
import { NewBotForm } from './messaging-bot-form';
import { CanContinue, FirstPublishStep, StepForField } from './publish-steps';

const agent = { ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Sage', Description: 'Helps.' };

describe('FirstPublishStep', () => {
    it('starts at step 2 when an agent is given', () => {
        expect(FirstPublishStep(agent.ID)).toBe(2);
        expect(FirstPublishStep(null)).toBe(1);
    });
});

describe('CanContinue', () => {
    it('needs a choice on step 1', () => {
        expect(CanContinue(1, null, null)).toBe(false);
        expect(CanContinue(1, { Kind: 'Main' }, null)).toBe(true);
    });

    it('needs the App ID, tenant and secret on step 2', () => {
        const values = NewBotForm(agent, '');
        expect(CanContinue(2, { Kind: 'Agent', AgentID: agent.ID }, values)).toBe(false);
        const filled = { ...values, AppID: 'x', TenantID: 'y', ClientSecret: 'z' };
        expect(CanContinue(2, { Kind: 'Agent', AgentID: agent.ID }, filled)).toBe(true);
        expect(CanContinue(2, { Kind: 'Agent', AgentID: agent.ID }, { ...filled, ClientSecret: '  ' })).toBe(false);
    });

    it('needs at least one place to use the app on step 3', () => {
        const values = NewBotForm(agent, '');
        expect(CanContinue(3, { Kind: 'Agent', AgentID: agent.ID }, values)).toBe(true);
        expect(CanContinue(3, { Kind: 'Agent', AgentID: agent.ID }, { ...values, Scopes: [] })).toBe(false);
    });
});

describe('StepForField', () => {
    it('sends login fields to step 2 and app fields to step 3', () => {
        expect(StepForField('ClientSecret')).toBe(2);
        expect(StepForField('AppID')).toBe(2);
        expect(StepForField('AppSettings.ShortName')).toBe(3);
        expect(StepForField('AgentID')).toBe(3);
    });
});
