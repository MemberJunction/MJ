import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@memberjunction/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core')>()),
    LogError: vi.fn(),
}));

import { LogError } from '@memberjunction/core';
import { SendAndAwaitClose, StartMediaSocketHarness, type MediaSocketHarness } from './mediaSocketHarness.js';
import { createTwilioTelephonyHandler, TWILIO_MEDIA_WSS_PATH } from '../telephony/TwilioTelephonyRouter.js';
import { createVonageTelephonyHandler, VONAGE_MEDIA_WSS_PATH } from '../telephony/VonageTelephonyRouter.js';

const OVERSIZED_MESSAGE = Buffer.alloc(64 * 1024 + 1, 0x61);

describe('Twilio Media-Streams socket server', () => {
    let harness: MediaSocketHarness;

    beforeEach(async () => {
        createTwilioTelephonyHandler('https://api.acme.com', {
            accountSid: 'AC1',
            authToken: 'tok',
            streamPublicUrl: 'wss://api.acme.com/telephony/twilio/media',
        }).attachMediaStreamServer();
        harness = await StartMediaSocketHarness();
    });

    afterEach(async () => {
        await harness.Close();
    });

    it('closes the socket with 1009 when a message is larger than 64 KiB', async () => {
        const result = await SendAndAwaitClose(harness.Url(TWILIO_MEDIA_WSS_PATH), OVERSIZED_MESSAGE);
        expect(result).toBe(1009);
    });
});

describe('Vonage media socket server', () => {
    let harness: MediaSocketHarness;

    beforeEach(async () => {
        createVonageTelephonyHandler('https://api.acme.com', {
            mediaPublicUrl: 'wss://api.acme.com/telephony/vonage/media',
        }).attachMediaStreamServer();
        harness = await StartMediaSocketHarness();
    });

    afterEach(async () => {
        await harness.Close();
    });

    it('closes the socket with 1009 when a message is larger than 64 KiB', async () => {
        const result = await SendAndAwaitClose(harness.Url(`${VONAGE_MEDIA_WSS_PATH}?call_uuid=CALL-1`), OVERSIZED_MESSAGE);
        expect(result).toBe(1009);
    });

    it('logs the call id as printable ASCII, cut to 100 characters, on a socket error', async () => {
        vi.mocked(LogError).mockClear();
        const rawCallId = `A\u001b[2J\nB${'x'.repeat(500)}`;
        await SendAndAwaitClose(harness.Url(`${VONAGE_MEDIA_WSS_PATH}?call_uuid=${encodeURIComponent(rawCallId)}`), OVERSIZED_MESSAGE);
        const line = vi.mocked(LogError).mock.calls.map((c) => String(c[0])).find((l) => l.includes('media socket error'));
        expect(line).toBeDefined();
        const shown = line!.slice(line!.indexOf('for call ') + 'for call '.length).split(':')[0];
        expect(shown).toMatch(/^[\x20-\x7E]*$/);
        expect(shown.length).toBeLessThanOrEqual(100);
    });
});
