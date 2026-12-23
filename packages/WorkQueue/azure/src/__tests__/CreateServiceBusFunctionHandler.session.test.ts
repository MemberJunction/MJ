import { describe, it, expect, vi } from 'vitest';
import { Outcome } from '@memberjunction/work-queue-core';

const scheduled = vi.hoisted(() => [] as unknown[]);
vi.mock('../gateway/serviceBusClient', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../gateway/serviceBusClient')>()),
    CreateServiceBusClient: () => ({
        createSender: () => ({
            scheduleMessages: async (message: unknown) => { scheduled.push(message); return [7]; },
            cancelScheduledMessages: async () => undefined,
            close: async () => undefined,
        }),
        close: async () => undefined,
    }),
}));

import { CreateServiceBusFunctionHandler } from '../functions/CreateServiceBusFunctionHandler';
import { TestAzureSubscriptionBinding, TestMessage } from '../testing/fixtures';

describe('CreateServiceBusFunctionHandler with a session-enabled subscription', () => {
    it('schedules a delayed retry although the SDK refuses renewMessageLock for a session message', async () => {
        const payload = TestMessage(1);
        const completeMessage = vi.fn(async () => undefined);
        const handler = CreateServiceBusFunctionHandler(() => ({ Handle: async () => Outcome.Retry('busy', 30) }), {
            Binding: TestAzureSubscriptionBinding(true),
            Env: { AzureWebJobsServiceBus: 'Endpoint=sb://x.servicebus.windows.net/;SharedAccessKeyName=n;SharedAccessKey=k' },
            EmitMetrics: () => undefined,
        });
        await handler([{ messageId: payload.MessageID, lockToken: 'lt-1', deliveryCount: 1, sessionId: 's', body: JSON.stringify(payload), applicationProperties: {} }], {
            getRemainingTimeInMillis: () => 60_000,
            actions: {
                completeMessage,
                abandonMessage: async () => undefined,
                // The error the @azure/service-bus session receiver throws for every renewMessageLock call.
                renewMessageLock: async () => { throw new Error('Renewing message lock is an invalid operation when working with sessions.'); },
            },
        });
        expect(scheduled).toHaveLength(1);
        expect(completeMessage).toHaveBeenCalledTimes(1);
    });
});
