import { describe, expect, it } from 'vitest';
import type { MessagingBotRow } from '@memberjunction/core-entities';
import { AppTextFieldError, AppTextLength, ChangedFieldCount, CheckBotForm, DeleteResultMessage, EditBotForm, EndpointPreview, FreeBotName, NewBotForm, ToSaveInput, UnplacedErrors } from './messaging-bot-form';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const SAGE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const BASE = 'https://api.example.org/webhook/teams';

const sage = { ID: SAGE_ID, Name: 'Sage', Description: 'Answers questions about your data. It also builds queries.' };

describe('NewBotForm', () => {
    it('fills the Teams app fields from the agent and the tenant from the publisher details', () => {
        const form = NewBotForm(sage, TENANT_ID);
        expect(form).toMatchObject({
            BotID: null, AgentID: SAGE_ID, Name: 'Sage', TenantID: TENANT_ID, ClientSecret: '',
            ShortName: 'Sage', ShortDescription: 'Answers questions about your data.',
            FullDescription: 'Answers questions about your data. It also builds queries.', Scopes: ['personal', 'team'],
        });
    });
    it('leaves the main bot texts empty so the server defaults apply', () => {
        expect(NewBotForm(null, null)).toMatchObject({ AgentID: null, Name: 'MJ', ShortName: '', ShortDescription: '', TenantID: '' });
    });
});

describe('EditBotForm and ToSaveInput', () => {
    it('leaves the tenant and secret empty so the saved values are kept', () => {
        const form = EditBotForm({ ID: 'B1', AgentID: SAGE_ID, Name: 'Sage', AppID: APP_ID, AppSettingsObject: { ShortName: 'Sage AI', Scopes: ['personal'] } });
        expect(form).toMatchObject({ BotID: 'B1', TenantID: '', ClientSecret: '', ShortName: 'Sage AI', Scopes: ['personal'] });
    });
    it('keeps the AppSettings fields that the bot forms do not show', () => {
        const form = EditBotForm({
            ID: 'B1', AgentID: SAGE_ID, Name: 'Sage', AppID: APP_ID,
            AppSettingsObject: { ShortName: 'Sage AI', FullName: 'Sage, the data agent', RequestFileUploadPermission: true, Scopes: ['personal'] },
        });
        const input = ToSaveInput({ ...form, ShortName: 'Sage 2' });
        expect(input.AppSettings).toMatchObject({ ShortName: 'Sage 2', FullName: 'Sage, the data agent', RequestFileUploadPermission: true, Scopes: ['personal'] });
    });
    it('reads and saves the switch that sends artifact files, which is off for a new bot', () => {
        expect(NewBotForm(sage, null).SendArtifactFiles).toBe(false);
        const form = EditBotForm({ ID: 'B1', AgentID: SAGE_ID, Name: 'Sage', AppID: APP_ID, AppSettingsObject: { SendArtifactFiles: true } });
        expect(form.SendArtifactFiles).toBe(true);
        expect(ToSaveInput({ ...form, SendArtifactFiles: false }).AppSettings?.SendArtifactFiles).toBe(false);
        expect(ToSaveInput({ ...NewBotForm(sage, null), SendArtifactFiles: true }).AppSettings?.SendArtifactFiles).toBe(true);
    });
    it('sends empty texts as null', () => {
        const input = ToSaveInput({ ...NewBotForm(null, null), AppID: ` ${APP_ID} `, TenantID: TENANT_ID, ClientSecret: 's' });
        expect(input.AppID).toBe(APP_ID);
        expect(input.AppSettings).toMatchObject({ ShortName: null, ShortDescription: null, FullDescription: null, Scopes: ['personal', 'team'] });
    });
});

describe('Slack forms', () => {
    const longText = 'x'.repeat(200);

    it('fills the Slack app fields within the Slack lengths', () => {
        const form = NewBotForm({ ID: SAGE_ID, Name: 'S'.repeat(40), Description: 'Short.' }, null, 'Slack');
        expect(form.ShortName).toHaveLength(35);
        expect(form.FullDescription).toBe('');
        expect(NewBotForm({ ...sage, Description: longText }, null, 'Slack').FullDescription).toBe(longText);
        expect(form).toMatchObject({ SocketMode: false, BotToken: '', SigningSecret: '', AppToken: '', ManifestPath: null });
    });

    it('sends the Slack logins, the manifest path and Socket Mode, and no Teams fields', () => {
        const form = { ...NewBotForm(sage, null, 'Slack'), AppID: 'A0SAGE', BotToken: 'xoxb-1', SigningSecret: 's', AppToken: 'xapp-1', SocketMode: true, ManifestPath: 'sage' };
        const input = ToSaveInput(form, 'Slack');
        expect(input).toMatchObject({ Platform: 'Slack', AppID: 'A0SAGE', BotToken: 'xoxb-1', SigningSecret: 's', AppToken: 'xapp-1', Path: 'sage' });
        expect(input.AppSettings?.SocketMode).toBe(true);
        expect(input.AppSettings?.Scopes).toBeUndefined();
        expect(input.ClientSecret).toBeUndefined();
    });

    it('reads Socket Mode of a saved Slack app and counts typed tokens as changes', () => {
        const initial = EditBotForm({ ID: 'B1', AgentID: SAGE_ID, Name: 'Sage', AppID: 'A0SAGE', AppSettingsObject: { SocketMode: true } });
        expect(initial.SocketMode).toBe(true);
        expect(ChangedFieldCount(initial, { ...initial, BotToken: 'xoxb-2', SigningSecret: 's2' })).toBe(2);
    });

    it('runs the Slack checks', () => {
        const form = { ...NewBotForm(sage, null, 'Slack'), AppID: 'A0SAGE', BotToken: 'bad', SigningSecret: 's' };
        expect(CheckBotForm(form, [], 'Slack').map((error) => error.Field)).toEqual(['BotToken']);
    });
});

describe('CheckBotForm', () => {
    it('reports the fields that fail the shared checks', () => {
        const errors = CheckBotForm({ ...NewBotForm(sage, null), AppID: 'abc', TenantID: TENANT_ID, ClientSecret: 's' }, []);
        expect(errors.map((error) => error.Field)).toEqual(['AppID']);
    });
});

describe('EndpointPreview', () => {
    const taken: MessagingBotRow[] = [{ ID: 'B9', Platform: 'Teams', Name: 'Sage', AgentID: 'AAAAAAAA-0000-0000-0000-000000000009', AppID: APP_ID, Path: 'sage' }];

    it('shows the path a new agent bot will get', () => {
        expect(EndpointPreview(BASE, NewBotForm(sage, null), [], 'Sage')).toBe(`${BASE}/sage`);
        expect(EndpointPreview(BASE, NewBotForm(sage, null), taken, 'Sage')).toBe(`${BASE}/sage-2`);
    });
    it('shows the saved path of an existing bot and the base URL of the main bot', () => {
        const existing: MessagingBotRow = { ID: 'B1', Platform: 'Teams', Name: 'Sage', AgentID: SAGE_ID, AppID: APP_ID, Path: 'my-sage' };
        expect(EndpointPreview(BASE, { ...NewBotForm(sage, null), BotID: 'B1' }, [existing], 'Sage')).toBe(`${BASE}/my-sage`);
        expect(EndpointPreview(BASE, NewBotForm(null, null), [], null)).toBe(BASE);
    });
    it('returns null when Teams is off', () => {
        expect(EndpointPreview(null, NewBotForm(sage, null), [], 'Sage')).toBeNull();
    });
});

describe('UnplacedErrors', () => {
    it('returns the errors that have no field in the bot forms', () => {
        const errors = [
            { Field: 'Name', Message: 'Enter a name.' },
            { Field: 'BotID', Message: 'The bot was not found.' },
            { Field: 'AppSettings.ShortName', Message: 'Too long.' },
            { Field: 'AgentID', Message: 'The agent already has a bot.' },
            { Field: 'AppSettings.FullName', Message: 'Too long.' },
        ];
        expect(UnplacedErrors(errors).map((error) => error.Field)).toEqual(['BotID', 'AgentID', 'AppSettings.FullName']);
    });
});

describe('DeleteResultMessage', () => {
    it('says that the bot was not found when the delete removed nothing', () => {
        expect(DeleteResultMessage({ Success: true, Output: { Deleted: false } })).toBe('The app was not found. Another user may have deleted it.');
    });
});

describe('ChangedFieldCount', () => {
    it('counts the changed fields, and a typed secret or tenant as a change', () => {
        const initial = EditBotForm({ ID: 'B1', AgentID: null, Name: 'MJ Bot', AppID: 'A', AppSettingsObject: { ShortName: 'MJ' } });
        expect(ChangedFieldCount(initial, initial)).toBe(0);
        expect(ChangedFieldCount(initial, { ...initial, ShortName: 'MJ 2', ClientSecret: 's' })).toBe(2);
        expect(ChangedFieldCount(initial, { ...initial, Scopes: ['personal'] })).toBe(1);
        expect(ChangedFieldCount(initial, { ...initial, SendArtifactFiles: true })).toBe(1);
    });
});

describe('FreeBotName', () => {
    it('returns the trimmed name when no taken name matches it', () => {
        expect(FreeBotName('  Sage ', ['Research Agent'])).toBe('Sage');
    });

    it('adds " 2" when the name is taken, with the case and spaces ignored', () => {
        expect(FreeBotName('Sage', [' sage '])).toBe('Sage 2');
    });

    it('adds the first free number', () => {
        expect(FreeBotName('Sage', ['Sage', 'SAGE 2', 'Sage 3'])).toBe('Sage 4');
    });
});

describe('AppTextFieldError', () => {
    const slack = { ...NewBotForm(sage, null, 'Slack'), ShortDescription: '  ' };

    it('asks for a short description of a Slack app when it is empty', () => {
        expect(AppTextFieldError('Slack', 'ShortDescription', slack, [])).toBe('Enter a short description.');
    });
});

describe('AppTextLength', () => {
    it('counts the characters without the spaces at the start and the end, as the rules do', () => {
        expect(AppTextLength('  Sage  ')).toBe(4);
    });
});
