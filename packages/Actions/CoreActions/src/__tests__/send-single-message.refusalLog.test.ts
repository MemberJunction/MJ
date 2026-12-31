import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunActionParams, type ActionParam } from '@memberjunction/actions-base';
import type { IMetadataProvider, LogErrorOptions, UserInfo } from '@memberjunction/core';

const mocks = vi.hoisted(() => ({
    logErrorEx: vi.fn<(options: LogErrorOptions) => void>(),
    send: vi.fn(async () => ({ Success: true, Error: '' })),
}));

vi.mock('@memberjunction/core', async () => ({
    ...(await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core')),
    LogErrorEx: mocks.logErrorEx,
}));

vi.mock('@memberjunction/communication-engine', () => ({
    CommunicationEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            Providers: [{ Name: 'Test Mail', MessageTypes: [{ Name: 'Email' }] }],
            SendSingleMessage: mocks.send,
        },
    },
}));

import { SetMessageSendPolicy } from '../custom/communication/MessageSendPolicy';
import { SendSingleMessageAction } from '../custom/communication/send-single-message.action';

const USER_ID = '33333333-3333-4333-8333-333333333333';
const REFUSED = { Success: false, ResultCode: 'MESSAGE_REFUSED', Message: 'Message could not be authorized.' };

function sendTo(to: string) {
    const params = new RunActionParams();
    params.ContextUser = { ID: USER_ID } as UserInfo;
    params.Provider = {} as IMetadataProvider;
    params.Params = Object.entries({ Provider: 'Test Mail', MessageType: 'Email', From: 'from@example.com', To: to, Body: 'Hi' })
        .map(([Name, Value]): ActionParam => ({ Name, Value, Type: 'Input' }));
    return new SendSingleMessageAction()['InternalRunAction'](params);
}

describe('Send Single Message refusal log', () => {
    beforeEach(() => {
        mocks.logErrorEx.mockClear();
        mocks.send.mockClear();
        SetMessageSendPolicy(undefined);
    });
    afterEach(() => SetMessageSendPolicy(undefined));

    it('names the daily recipient limit in the server log and keeps the generic refusal', async () => {
        const overLimit = Array.from({ length: 101 }, (_, i) => `person${i}@example.com`).join(',');

        expect(await sendTo(overLimit)).toEqual(REFUSED);

        expect(mocks.send).not.toHaveBeenCalled();
        expect(mocks.logErrorEx).toHaveBeenCalledTimes(1);
        const logged = mocks.logErrorEx.mock.calls[0][0].message;
        expect(logged).toContain('Daily message recipient limit exceeded.');
        expect(logged).toContain(USER_ID);
        expect(logged).toContain('101 recipient(s)');
        expect(logged).not.toContain('@example.com');
    });

    it("logs the host policy's own reason", async () => {
        SetMessageSendPolicy({
            Reserve: async () => { throw new Error('Usage limit exceeded: daily message recipient limit.'); },
        });

        expect(await sendTo('person@example.com')).toEqual(REFUSED);

        expect(mocks.logErrorEx.mock.calls[0][0].message).toContain('Usage limit exceeded: daily message recipient limit.');
    });

    it('logs nothing when the message is sent', async () => {
        expect(await sendTo('person@example.com')).toMatchObject({ Success: true });
        expect(mocks.logErrorEx).not.toHaveBeenCalled();
    });
});
