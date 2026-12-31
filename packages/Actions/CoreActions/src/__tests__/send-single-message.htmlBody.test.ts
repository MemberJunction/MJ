import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SetMessageSendPolicy } from '../custom/communication/MessageSendPolicy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunActionParams, type ActionParam } from '@memberjunction/actions-base';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { Message } from '@memberjunction/communication-types';

const mockState = vi.hoisted(() => ({
    providerName: 'Test Mail',
    sendSingleMessage: vi.fn<
        (providerName: string, messageTypeName: string, message: Message) => Promise<{ Success: boolean; Error: string }>
    >(),
    config: vi.fn<(forceRefresh?: boolean, contextUser?: UserInfo) => Promise<void>>(),
}));

vi.mock('@memberjunction/communication-engine', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/communication-engine')>(
        '@memberjunction/communication-engine'
    );
    return {
        ...actual,
        CommunicationEngine: {
            Instance: {
                Loaded: true,
                Config: mockState.config,
                Providers: [
                    {
                        ID: '11111111-1111-4111-8111-111111111111',
                        Name: mockState.providerName,
                        MessageTypes: [
                            {
                                ID: '22222222-2222-4222-8222-222222222222',
                                Name: 'Email',
                            },
                        ],
                    },
                ],
                SendSingleMessage: mockState.sendSingleMessage,
            },
        },
    };
});

import { CommunicationEngine, ProcessedMessageServer } from '@memberjunction/communication-engine';
import { SendSingleMessageAction } from '../custom/communication/send-single-message.action';

const HERE = dirname(fileURLToPath(import.meta.url));
const ACTIONS_METADATA_PATH = resolve(HERE, '../../../../../metadata/actions/.actions.json');

interface ActionMetadataEntry {
    fields: {
        Name?: string;
        DriverClass?: string;
    };
    relatedEntities?: {
        'MJ: Action Params'?: Array<{
            fields: {
                Name?: string;
                Type?: string;
                ValueType?: string;
                IsRequired?: boolean;
                IsArray?: boolean;
            };
            primaryKey?: {
                ID?: string;
            };
        }>;
    };
}

function makeRunParams(entries: ActionParam[]): RunActionParams {
    const params = new RunActionParams();
    params.ContextUser = { ID: '33333333-3333-4333-8333-333333333333', Name: 'Tester', Email: 'tester@example.com' } as UserInfo;
    params.Provider = {} as IMetadataProvider;
    params.Params = entries;
    return params;
}

describe('SendSingleMessageAction HTMLBody support (#6761)', () => {
    afterEach(() => SetMessageSendPolicy(null));

    beforeEach(() => {
        SetMessageSendPolicy({ Reserve: async () => ({ Complete: vi.fn(async () => {}), Release: vi.fn(async () => {}) }) });
        mockState.config.mockReset().mockResolvedValue(undefined);
        mockState.sendSingleMessage.mockReset().mockResolvedValue({ Success: true, Error: '' });
    });

    function sendTo(to: string) {
        return new SendSingleMessageAction().Run(makeRunParams([
            { Name: 'Provider', Type: 'Input', Value: mockState.providerName },
            { Name: 'MessageType', Type: 'Input', Value: 'Email' },
            { Name: 'From', Type: 'Input', Value: 'sender@example.org' },
            { Name: 'To', Type: 'Input', Value: to },
            { Name: 'Body', Type: 'Input', Value: 'Test' },
        ]));
    }

    it('reserves all recipients once and settles according to delivery', async () => {
        const Complete = vi.fn(async () => {});
        const Release = vi.fn(async () => {});
        const Reserve = vi.fn(async () => ({ Complete, Release }));
        SetMessageSendPolicy({ Reserve });
        expect((await sendTo('A@example.org; b@example.org')).Success).toBe(true);
        expect(Reserve).toHaveBeenCalledWith(expect.objectContaining({
            Recipients: ['a@example.org', 'b@example.org'], MessageType: 'Email'
        }));
        expect(Complete).toHaveBeenCalledTimes(1);
        expect(Release).not.toHaveBeenCalled();
        mockState.sendSingleMessage.mockResolvedValueOnce({ Success: false, Error: 'a@example.org' });
        const response = await sendTo('a@example.org');
        expect(response.Success).toBe(false);
        expect(response.Message).not.toContain('a@example.org');
        expect(Release).toHaveBeenCalledTimes(1);
        expect(Complete).toHaveBeenCalledTimes(1);
    });

    it('refuses malformed, disabled-policy and over-quota sends before delivery', async () => {
        expect((await sendTo('a@example.org,')).Success).toBe(false);
        SetMessageSendPolicy(null);
        expect((await sendTo('a@example.org')).Success).toBe(false);
        SetMessageSendPolicy({ Reserve: async () => { throw new Error('a@example.org'); } });
        const result = await sendTo('a@example.org');
        expect(result.Success).toBe(false);
        expect(result.Message).not.toContain('a@example.org');
        expect(mockState.sendSingleMessage).not.toHaveBeenCalled();
    });

    it('supports WhatsApp, Messenger, push channels and standalone default policy without MJServer', async () => {
        SetMessageSendPolicy(undefined);
        const sendChannel = (messageType: string, to: string) => new SendSingleMessageAction().Run(makeRunParams([
            { Name: 'Provider', Type: 'Input', Value: mockState.providerName },
            { Name: 'MessageType', Type: 'Input', Value: messageType },
            { Name: 'From', Type: 'Input', Value: 'sender' },
            { Name: 'To', Type: 'Input', Value: to },
            { Name: 'Body', Type: 'Input', Value: 'Hello' },
        ]));
        CommunicationEngine.Instance.Providers[0].MessageTypes.push(
            { Name: 'WhatsApp', ID: 'mt-wa' } as never,
            { Name: 'Messenger', ID: 'mt-msg' } as never,
            { Name: 'Push', ID: 'mt-push' } as never,
        );
        expect((await sendChannel('WhatsApp', 'whatsapp:+14155552671')).Success).toBe(true);
        expect((await sendChannel('Messenger', 'psid_9876543210')).Success).toBe(true);
        expect((await sendChannel('Push', 'fcm-device-token-abc123')).Success).toBe(true);
    });

    it('passes HTMLBody through to Message.HTMLBody and ProcessedMessageServer.ProcessedHTMLBody', async () => {
        const html = '<p>hello</p>';
        const plain = 'hello';
        const action = new SendSingleMessageAction();
        const params = makeRunParams([
            { Name: 'Provider', Type: 'Input', Value: mockState.providerName },
            { Name: 'MessageType', Type: 'Input', Value: 'Email' },
            { Name: 'From', Type: 'Input', Value: 'sender@example.com' },
            { Name: 'To', Type: 'Input', Value: 'recipient@example.com' },
            { Name: 'Subject', Type: 'Input', Value: 'HTML test' },
            { Name: 'Body', Type: 'Input', Value: plain },
            { Name: 'HTMLBody', Type: 'Input', Value: html },
        ]);

        const result = await action.Run(params);

        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(mockState.sendSingleMessage).toHaveBeenCalledTimes(1);

        const [providerName, messageTypeName, message] = mockState.sendSingleMessage.mock.calls[0];
        expect(providerName).toBe(mockState.providerName);
        expect(messageTypeName).toBe('Email');
        expect(message.Subject).toBe('HTML test');
        expect(message.Body).toBe(plain);
        expect(message.HTMLBody).toBe(html);

        const processed = new ProcessedMessageServer(message);
        const processResult = await processed.Process(false, params.ContextUser);
        expect(processResult.Success).toBe(true);
        expect(processed.ProcessedHTMLBody).toBe(html);
        expect(processed.ProcessedBody).toBe(plain);
    });

    it('matches HTMLBody parameter name case-insensitively and trimmed', async () => {
        const html = '<h1>Hi</h1><p>World</p>';
        const action = new SendSingleMessageAction();
        const params = makeRunParams([
            { Name: 'Provider', Type: 'Input', Value: mockState.providerName },
            { Name: 'MessageType', Type: 'Input', Value: 'Email' },
            { Name: 'From', Type: 'Input', Value: 'sender@example.com' },
            { Name: 'To', Type: 'Input', Value: 'recipient@example.com' },
            { Name: '  htmlBody  ', Type: 'Input', Value: html },
        ]);

        const result = await action.Run(params);

        expect(result.Success).toBe(true);
        const [, , message] = mockState.sendSingleMessage.mock.calls[0];
        expect(message.HTMLBody).toBe(html);
        expect(message.Body).toBeUndefined();
    });

    it('preserves plain-text behavior when HTMLBody is omitted', async () => {
        const action = new SendSingleMessageAction();
        const params = makeRunParams([
            { Name: 'Provider', Type: 'Input', Value: mockState.providerName },
            { Name: 'MessageType', Type: 'Input', Value: 'Email' },
            { Name: 'From', Type: 'Input', Value: 'sender@example.com' },
            { Name: 'To', Type: 'Input', Value: 'recipient@example.com' },
            { Name: 'Subject', Type: 'Input', Value: 'Plain test' },
            { Name: 'Body', Type: 'Input', Value: 'plain text only' },
        ]);

        const result = await action.Run(params);

        expect(result.Success).toBe(true);
        const [, , message] = mockState.sendSingleMessage.mock.calls[0];
        expect(message.Body).toBe('plain text only');
        expect(message.HTMLBody).toBeUndefined();

        const processed = new ProcessedMessageServer(message);
        const processResult = await processed.Process(false, params.ContextUser);
        expect(processResult.Success).toBe(true);
        expect(processed.ProcessedBody).toBe('plain text only');
        expect(processed.ProcessedHTMLBody).toBe('');
    });

    it('declares optional HTMLBody input param in Send Single Message action metadata', () => {
        const raw = readFileSync(ACTIONS_METADATA_PATH, 'utf8');
        const entries = JSON.parse(raw) as ActionMetadataEntry[];
        const actionEntry = entries.find(
            e => e.fields.Name === 'Send Single Message' && e.fields.DriverClass === '__SendSingleMessage'
        );

        expect(actionEntry).toBeDefined();
        const actionParams = actionEntry?.relatedEntities?.['MJ: Action Params'] ?? [];
        const htmlBodyParam = actionParams.find(p => p.fields.Name === 'HTMLBody');

        expect(htmlBodyParam).toBeDefined();
        expect(htmlBodyParam?.fields.Type).toBe('Input');
        expect(htmlBodyParam?.fields.ValueType).toBe('Scalar');
        expect(htmlBodyParam?.fields.IsRequired).toBe(false);
        expect(htmlBodyParam?.fields.IsArray).toBe(false);
        expect(htmlBodyParam?.primaryKey?.ID).toBeTruthy();
    });
});
