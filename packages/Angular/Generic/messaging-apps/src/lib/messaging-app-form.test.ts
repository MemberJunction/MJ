import { describe, expect, it } from 'vitest';
import { SLACK_PROVIDER_NAME, TEAMS_PROVIDER_NAME, type MessagingAppRow } from '@memberjunction/core-entities';
import {
    AppTextFieldError,
    AppTextLength,
    ChangedFieldCount,
    CheckAppForm,
    EditAppForm,
    EndpointPreview,
    FreeAppName,
    NewAppForm,
    ToSaveInput,
    UnplacedErrors,
} from './messaging-app-form';

const EXTERNAL_APP_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '22222222-3333-4444-5555-666666666666';
const SAGE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
const TEAMS_PROVIDER_ID = 'CCCCCCCC-0000-0000-0000-000000000001';
const SLACK_PROVIDER_ID = 'CCCCCCCC-0000-0000-0000-000000000002';
const BASE = 'https://api.example.org/webhook/teams';

const sage = { ID: SAGE_ID, Name: 'Sage', Description: 'Answers questions about your data. It also builds queries.' };

describe('NewAppForm', () => {
    it('fills the Teams app fields from the agent and the tenant from the publisher details', () => {
        const form = NewAppForm(sage, TENANT_ID);
        expect(form).toMatchObject({
            AppID: null,
            RoutingMode: 'Assigned Agents',
            AgentIDs: [SAGE_ID],
            Name: 'Sage',
            TenantID: TENANT_ID,
            ClientSecret: '',
            ShortName: 'Sage',
            ShortDescription: 'Answers questions about your data.',
            FullDescription: 'Answers questions about your data. It also builds queries.',
            Scopes: ['personal', 'team'],
        });
    });

    it('leaves the All agents app texts empty so the server defaults apply', () => {
        expect(NewAppForm(null, null)).toMatchObject({
            RoutingMode: 'All Agents',
            AgentIDs: [],
            Name: 'MJ',
            ShortName: '',
            ShortDescription: '',
            TenantID: '',
        });
    });
});

describe('EditAppForm and ToSaveInput', () => {
    it('leaves the tenant and secret empty so the saved values are kept', () => {
        const form = EditAppForm({
            ID: 'A1',
            RoutingMode: 'Assigned Agents',
            AgentIDs: [SAGE_ID],
            Name: 'Sage',
            ExternalAppID: EXTERNAL_APP_ID,
            ConfigurationObject: { ShortName: 'Sage AI', Scopes: ['personal'] },
        });
        expect(form).toMatchObject({ AppID: 'A1', TenantID: '', ClientSecret: '', ShortName: 'Sage AI', Scopes: ['personal'] });
    });

    it('keeps the Configuration fields that the app forms do not show', () => {
        const form = EditAppForm({
            ID: 'A1',
            RoutingMode: 'Assigned Agents',
            AgentIDs: [SAGE_ID],
            Name: 'Sage',
            ExternalAppID: EXTERNAL_APP_ID,
            ConfigurationObject: { ShortName: 'Sage AI', FullName: 'Sage, the data agent', RequestFileUploadPermission: true, Scopes: ['personal'] },
        });
        const input = ToSaveInput({ ...form, ShortName: 'Sage 2' });
        expect(input.Configuration).toMatchObject({
            ShortName: 'Sage 2',
            FullName: 'Sage, the data agent',
            RequestFileUploadPermission: true,
            Scopes: ['personal'],
        });
    });

    it('reads and saves the switch that sends artifact files, which is off for a new app', () => {
        expect(NewAppForm(sage, null).SendArtifactFiles).toBe(false);
        const form = EditAppForm({
            ID: 'A1',
            RoutingMode: 'Assigned Agents',
            AgentIDs: [SAGE_ID],
            Name: 'Sage',
            ExternalAppID: EXTERNAL_APP_ID,
            ConfigurationObject: { SendArtifactFiles: true },
        });
        expect(form.SendArtifactFiles).toBe(true);
        expect(ToSaveInput({ ...form, SendArtifactFiles: false }).Configuration?.SendArtifactFiles).toBe(false);
        expect(ToSaveInput({ ...NewAppForm(sage, null), SendArtifactFiles: true }).Configuration?.SendArtifactFiles).toBe(true);
    });

    it('sends empty texts as null', () => {
        const input = ToSaveInput({ ...NewAppForm(null, null), ExternalAppID: ` ${EXTERNAL_APP_ID} `, TenantID: TENANT_ID, ClientSecret: 's' });
        expect(input.ExternalAppID).toBe(EXTERNAL_APP_ID);
        expect(input.Configuration).toMatchObject({ ShortName: null, ShortDescription: null, FullDescription: null, Scopes: ['personal', 'team'] });
    });

    it('omits AppVersion from ToSaveInput so saving does not roll back a package version bump', () => {
        const form = EditAppForm({
            ID: 'A1',
            RoutingMode: 'Assigned Agents',
            AgentIDs: [SAGE_ID],
            Name: 'Sage',
            ExternalAppID: EXTERNAL_APP_ID,
            ConfigurationObject: { AppVersion: '1.0.1', RequestFileUploadPermission: true },
        });
        const input = ToSaveInput({ ...form, ShortName: 'Sage Updated' });
        expect(input.Configuration).not.toHaveProperty('AppVersion');
        expect(input.Configuration?.RequestFileUploadPermission).toBe(true);
    });
});

describe('Slack forms', () => {
    const longText = 'x'.repeat(200);

    it('fills the Slack app fields within the Slack lengths', () => {
        const form = NewAppForm({ ID: SAGE_ID, Name: 'S'.repeat(40), Description: 'Short.' }, null, SLACK_PROVIDER_NAME);
        expect(form.ShortName).toHaveLength(35);
        expect(form.FullDescription).toBe('');
        expect(NewAppForm({ ...sage, Description: longText }, null, SLACK_PROVIDER_NAME).FullDescription).toBe(longText);
        expect(form).toMatchObject({ SocketMode: false, BotToken: '', SigningSecret: '', AppToken: '', ManifestWebhookPath: null });
    });

    it('sends the Slack logins, the manifest webhook path and Socket Mode, and no Teams fields', () => {
        const form = {
            ...NewAppForm(sage, null, SLACK_PROVIDER_NAME),
            ExternalAppID: 'A0SAGE',
            BotToken: 'xoxb-1',
            SigningSecret: 's',
            AppToken: 'xapp-1',
            SocketMode: true,
            ManifestWebhookPath: 'sage',
        };
        const input = ToSaveInput(form, SLACK_PROVIDER_NAME);
        expect(input).toMatchObject({
            ProviderName: SLACK_PROVIDER_NAME,
            ExternalAppID: 'A0SAGE',
            BotToken: 'xoxb-1',
            SigningSecret: 's',
            AppToken: 'xapp-1',
            WebhookPath: 'sage',
        });
        expect(input.Configuration?.SocketMode).toBe(true);
        expect(input.Configuration?.Scopes).toBeUndefined();
        expect(input.ClientSecret).toBeUndefined();
    });

    it('omits WebhookPath when editing an existing Slack app so the server preserves its path', () => {
        const form = EditAppForm({
            ID: 'A1',
            RoutingMode: 'Assigned Agents',
            AgentIDs: [SAGE_ID],
            Name: 'Sage',
            ExternalAppID: 'A0SAGE',
            ConfigurationObject: { SocketMode: false },
        });
        const input = ToSaveInput(form, SLACK_PROVIDER_NAME);
        expect(input.WebhookPath).toBeUndefined();
    });

    it('reads Socket Mode of a saved Slack app and counts typed tokens as changes', () => {
        const initial = EditAppForm({
            ID: 'A1',
            RoutingMode: 'Assigned Agents',
            AgentIDs: [SAGE_ID],
            Name: 'Sage',
            ExternalAppID: 'A0SAGE',
            ConfigurationObject: { SocketMode: true },
        });
        expect(initial.SocketMode).toBe(true);
        expect(ChangedFieldCount(initial, { ...initial, BotToken: 'xoxb-2', SigningSecret: 's2' })).toBe(2);
    });

    it('runs the Slack checks', () => {
        const form = { ...NewAppForm(sage, null, SLACK_PROVIDER_NAME), ExternalAppID: 'A0SAGE', BotToken: 'bad', SigningSecret: 's' };
        expect(CheckAppForm(form, [], SLACK_PROVIDER_ID, SLACK_PROVIDER_NAME).map((error) => error.Field)).toEqual(['BotToken']);
    });
});

describe('CheckAppForm', () => {
    it('reports the fields that fail the shared checks', () => {
        const errors = CheckAppForm(
            { ...NewAppForm(sage, null), ExternalAppID: 'abc', TenantID: TENANT_ID, ClientSecret: 's' },
            [],
            TEAMS_PROVIDER_ID,
            TEAMS_PROVIDER_NAME,
        );
        expect(errors.map((error) => error.Field)).toEqual(['ExternalAppID']);
    });
});

describe('EndpointPreview', () => {
    const taken: MessagingAppRow[] = [
        {
            ID: 'A9',
            Name: 'Sage',
            CommunicationProviderID: TEAMS_PROVIDER_ID,
            CommunicationProvider: TEAMS_PROVIDER_NAME,
            ExternalAppID: EXTERNAL_APP_ID,
            WebhookPath: 'sage',
            RoutingMode: 'Assigned Agents',
            IsDefault: false,
            Status: 'Active',
        },
    ];

    it('shows the webhook path a new assigned-agent app will get', () => {
        expect(EndpointPreview(BASE, NewAppForm(sage, null), [], TEAMS_PROVIDER_ID, 'Sage')).toBe(`${BASE}/sage`);
        expect(EndpointPreview(BASE, NewAppForm(sage, null), taken, TEAMS_PROVIDER_ID, 'Sage')).toBe(`${BASE}/sage-2`);
    });

    it('shows the saved path of an existing app and the base URL of an All agents app', () => {
        const existing: MessagingAppRow = {
            ID: 'A1',
            Name: 'Sage',
            CommunicationProviderID: TEAMS_PROVIDER_ID,
            CommunicationProvider: TEAMS_PROVIDER_NAME,
            ExternalAppID: EXTERNAL_APP_ID,
            WebhookPath: 'my-sage',
            RoutingMode: 'Assigned Agents',
            IsDefault: false,
            Status: 'Active',
        };
        expect(EndpointPreview(BASE, { ...NewAppForm(sage, null), AppID: 'A1' }, [existing], TEAMS_PROVIDER_ID, 'Sage')).toBe(`${BASE}/my-sage`);
        expect(EndpointPreview(BASE, NewAppForm(null, null), [], TEAMS_PROVIDER_ID, null)).toBe(BASE);
    });

    it('returns null when Teams is off', () => {
        expect(EndpointPreview(null, NewAppForm(sage, null), [], TEAMS_PROVIDER_ID, 'Sage')).toBeNull();
    });
});

describe('UnplacedErrors', () => {
    it('returns the errors that have no field in the app forms', () => {
        const errors = [
            { Field: 'Name', Message: 'Enter a name.' },
            { Field: 'AppID', Message: 'The app was not found.' },
            { Field: 'Configuration.ShortName', Message: 'Too long.' },
            { Field: 'AgentIDs', Message: 'Select at least one agent.' },
            { Field: 'Configuration.FullName', Message: 'Too long.' },
        ];
        expect(UnplacedErrors(errors).map((error) => error.Field)).toEqual(['AppID', 'AgentIDs', 'Configuration.FullName']);
    });
});

describe('ChangedFieldCount', () => {
    it('counts the changed fields, and a typed secret or tenant as a change', () => {
        const initial = EditAppForm({
            ID: 'A1',
            RoutingMode: 'All Agents',
            AgentIDs: [],
            Name: 'MJ',
            ExternalAppID: 'A',
            ConfigurationObject: { ShortName: 'MJ' },
        });
        expect(ChangedFieldCount(initial, initial)).toBe(0);
        expect(ChangedFieldCount(initial, { ...initial, ShortName: 'MJ 2', ClientSecret: 's' })).toBe(2);
        expect(ChangedFieldCount(initial, { ...initial, Scopes: ['personal'] })).toBe(1);
        expect(ChangedFieldCount(initial, { ...initial, SendArtifactFiles: true })).toBe(1);
    });
});

describe('FreeAppName', () => {
    it('returns the trimmed name when no taken name matches it', () => {
        expect(FreeAppName('  Sage ', ['Research Agent'])).toBe('Sage');
    });

    it('adds " 2" when the name is taken, with the case and spaces ignored', () => {
        expect(FreeAppName('Sage', [' sage '])).toBe('Sage 2');
    });

    it('adds the first free number', () => {
        expect(FreeAppName('Sage', ['Sage', 'SAGE 2', 'Sage 3'])).toBe('Sage 4');
    });
});

describe('AppTextFieldError', () => {
    const slack = { ...NewAppForm(sage, null, SLACK_PROVIDER_NAME), ShortDescription: '  ' };

    it('asks for a short description of a Slack app when it is empty', () => {
        expect(AppTextFieldError(SLACK_PROVIDER_NAME, 'ShortDescription', slack, [])).toBe('Enter a short description.');
    });
});

describe('AppTextLength', () => {
    it('counts the characters without the spaces at the start and the end, as the rules do', () => {
        expect(AppTextLength('  Sage  ')).toBe(4);
    });
});
