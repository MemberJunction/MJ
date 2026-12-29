import { describe, it, expect } from 'vitest';
import type { StartBridgeSessionParams } from '@memberjunction/ai-bridge-server';
import type { ITelephonyCallSdk } from '@memberjunction/ai-bridge-base';
import { BuildTelephonyCallConfiguration, type TelephonyCallStartArgs } from '../telephony/telephonyCallSession.js';
import { CallEndObserverSdk } from '../telephony/callEndObserver.js';

describe('telephony bridge Configuration typing', () => {
    it('BuildTelephonyCallConfiguration output is assignable to StartBridgeSessionParams.Configuration', () => {
        const built = BuildTelephonyCallConfiguration({ Direction: 'Outbound' } as Parameters<typeof BuildTelephonyCallConfiguration>[0]);
        const config: NonNullable<StartBridgeSessionParams['Configuration']> = built;
        expect(config).toBeDefined();
    });

    it('TelephonyCallStartArgs.Configuration is assignable to StartBridgeSessionParams.Configuration', () => {
        const argsConfig: TelephonyCallStartArgs['Configuration'] = BuildTelephonyCallConfiguration({
            Direction: 'Inbound',
            CallerNumber: '+14155550123',
            InboundCallId: 'CA1',
            Extra: { CarrierSampleRate: 16000 },
        });
        const bridgeConfig: NonNullable<StartBridgeSessionParams['Configuration']> = argsConfig;
        expect(bridgeConfig['Direction']).toBe('Inbound');
    });

    it('CallEndObserverSdk.dial accepts BridgeConfigurationRecord arguments matching ITelephonyCallSdk.dial', async () => {
        const receivedArgs: Array<Parameters<ITelephonyCallSdk['dial']>[2]> = [];
        const inner: ITelephonyCallSdk = {
            dial: async (_to, _from, args) => {
                receivedArgs.push(args);
                return 'CA-TYPED';
            },
            answer: async () => undefined,
            hangup: async () => undefined,
            sendAudioFrame: () => undefined,
            onAudioFrame: () => undefined,
            sendDtmf: async () => undefined,
            onDtmf: () => undefined,
            transfer: async () => undefined,
            onCallEnded: () => undefined,
        };
        const observer = new CallEndObserverSdk(inner, () => undefined);
        const dialArgs: Parameters<ITelephonyCallSdk['dial']>[2] = BuildTelephonyCallConfiguration({
            Direction: 'Outbound',
            AgentNumber: '+18005550100',
        });
        await observer.dial('+14155550199', '+18005550100', dialArgs);
        expect(receivedArgs[0]).toEqual({ Direction: 'Outbound', FromNumber: '+18005550100' });
    });
});
