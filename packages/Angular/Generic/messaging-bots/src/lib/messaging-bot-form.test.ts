import { describe, expect, it } from 'vitest';
import type { MessagingBotRow } from '@memberjunction/core-entities';
import { CheckBotForm, DeleteResultMessage, EditBotForm, EndpointPreview, IconFromLogoURL, NewBotForm, ToSaveInput, UnplacedErrors } from './messaging-bot-form';

const APP_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const SAGE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const BASE = 'https://api.example.org/webhook/teams';

function pngBase64(size: number): string {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, size);
    new DataView(bytes.buffer).setUint32(20, size);
    return btoa(String.fromCharCode(...bytes));
}

const sage = { ID: SAGE_ID, Name: 'Sage', Description: 'Answers questions about your data. It also builds queries.', LogoURL: null };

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
        expect(NewBotForm(null, null)).toMatchObject({ AgentID: null, Name: 'MJ Bot', ShortName: '', ShortDescription: '', TenantID: '' });
    });
});

describe('IconFromLogoURL', () => {
    it('uses a 192x192 PNG data URL as the color icon', () => {
        expect(IconFromLogoURL(`data:image/png;base64,${pngBase64(192)}`)).toBe(pngBase64(192));
    });
    it('ignores other logos', () => {
        expect(IconFromLogoURL(`data:image/png;base64,${pngBase64(64)}`)).toBeNull();
        expect(IconFromLogoURL('https://example.org/logo.png')).toBeNull();
        expect(IconFromLogoURL(null)).toBeNull();
    });
});

describe('EditBotForm and ToSaveInput', () => {
    it('leaves the tenant and secret empty so the saved values are kept', () => {
        const form = EditBotForm({ ID: 'B1', AgentID: SAGE_ID, Name: 'Sage', AppID: APP_ID, AppSettingsObject: { ShortName: 'Sage AI', Scopes: ['personal'] } });
        expect(form).toMatchObject({ BotID: 'B1', TenantID: '', ClientSecret: '', ShortName: 'Sage AI', Scopes: ['personal'] });
    });
    it('keeps the AppSettings fields that the dialog does not show', () => {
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
    it('returns the errors that have no field in the dialog', () => {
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
        expect(DeleteResultMessage({ Success: true, Output: { Deleted: false } })).toBe('The bot was not found. Another user may have deleted it.');
    });
});
