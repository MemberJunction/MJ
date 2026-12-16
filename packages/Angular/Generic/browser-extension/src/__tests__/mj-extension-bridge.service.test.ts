import { describe, it, expect } from 'vitest';
import {
    ExtensionExternalMessageRequest,
    ExtensionPingResponse,
    IMJExtensionExternalTransport,
    MJExtensionBridgeService,
} from '../lib/services/mj-extension-bridge.service';
import { ExtensionSessionHandoffAck } from '@memberjunction/browser-extension-core';

describe('MJExtensionBridgeService', () => {
    it('pings the extension via externally_connectable and updates IsExtensionConnected$', async () => {
        const service = new MJExtensionBridgeService();
        const mockTransport: IMJExtensionExternalTransport = {
            SendExternalMessage: async <TResponse>(
                _extId: string,
                msg: ExtensionExternalMessageRequest
            ): Promise<TResponse> => {
                if (msg.Type === 'MJ_EXT_PING') {
                    const res: ExtensionPingResponse = {
                        Installed: true,
                        Version: '6.2.0',
                        BrandSlug: 'mj-copilot',
                        ActiveTopology: 'topology-a-shared-daemon',
                    };
                    return res as unknown as TResponse;
                }
                throw new Error('Unexpected message type');
            },
        };
        service.SetTransport(mockTransport);

        const ping = await service.PingExtension('ext-id-123');
        expect(ping.Installed).toBe(true);
        expect(ping.BrandSlug).toBe('mj-copilot');
        expect(service.IsExtensionConnected).toBe(true);
    });

    it('launches a Guided Cross-Site Playbook with Topology A 0ms shared daemon handoff', async () => {
        const service = new MJExtensionBridgeService();
        const sentMessages: ExtensionExternalMessageRequest[] = [];
        const mockTransport: IMJExtensionExternalTransport = {
            SendExternalMessage: async <TResponse>(
                _extId: string,
                msg: ExtensionExternalMessageRequest
            ): Promise<TResponse> => {
                sentMessages.push(msg);
                const ack: ExtensionSessionHandoffAck = {
                    Accepted: true,
                    ActiveTopology: msg.Payload?.Topology ?? 'topology-a-shared-daemon',
                    ZeroBlipGuaranteed: true,
                    ExtensionVersion: '6.2.0',
                    BrandSlug: 'mj-copilot',
                };
                return ack as unknown as TResponse;
            },
        };
        service.SetTransport(mockTransport);

        const ack = await service.LaunchGuidedPlaybook('ext-id-123', {
            PlaybookID: 'hubspot-oauth-setup',
            TargetUrl: 'https://app.hubspot.com/developer',
            SessionID: 'sess-live-01',
            ConversationID: 'conv-live-01',
            AgentID: 'agent-sage',
            HostOrigin: 'https://central.company.com',
        });

        expect(ack.Accepted).toBe(true);
        expect(ack.ZeroBlipGuaranteed).toBe(true);
        expect(sentMessages.length).toBe(1);
        expect(sentMessages[0].Payload?.ActivePlaybook?.PlaybookID).toBe('hubspot-oauth-setup');
        expect(sentMessages[0].Payload?.RunPrivacyMode).toBe('EphemeralPayload');
    });

    it('propagates RunPrivacyMode: EphemeralPayload by default on RequestSessionHandoff and preserves explicit Standard mode', async () => {
        const service = new MJExtensionBridgeService();
        const sentMessages: ExtensionExternalMessageRequest[] = [];
        const mockTransport: IMJExtensionExternalTransport = {
            SendExternalMessage: async <TResponse>(
                _extId: string,
                msg: ExtensionExternalMessageRequest
            ): Promise<TResponse> => {
                sentMessages.push(msg);
                const ack: ExtensionSessionHandoffAck = {
                    Accepted: true,
                    ActiveTopology: msg.Payload?.Topology ?? 'topology-a-shared-daemon',
                    ZeroBlipGuaranteed: true,
                    ExtensionVersion: '6.3.0',
                    BrandSlug: 'acme-assist',
                    RunPrivacyMode: msg.Payload?.RunPrivacyMode ?? 'EphemeralPayload',
                };
                return ack as unknown as TResponse;
            },
        };
        service.SetTransport(mockTransport);

        const defaultAck = await service.RequestSessionHandoff('ext-id-123', {
            Topology: 'topology-a-shared-daemon',
            SessionID: 'sess-default-1',
            ConversationID: 'conv-default-1',
            AgentID: 'agent-default',
            HostOrigin: 'https://portal.acme.example.com',
        });
        expect(sentMessages[0].Payload?.RunPrivacyMode).toBe('EphemeralPayload');
        expect(defaultAck.RunPrivacyMode).toBe('EphemeralPayload');

        const standardAck = await service.RequestSessionHandoff('ext-id-123', {
            Topology: 'topology-b-warm-resume',
            SessionID: 'sess-std-1',
            ConversationID: 'conv-std-1',
            AgentID: 'agent-default',
            HostOrigin: 'https://portal.acme.example.com',
            RunPrivacyMode: 'Standard',
        });
        expect(sentMessages[1].Payload?.RunPrivacyMode).toBe('Standard');
        expect(standardAck.RunPrivacyMode).toBe('Standard');
    });

    it('preserves the newest LastHandoffAck$ when an older handoff resolves after a newer handoff', async () => {
        const service = new MJExtensionBridgeService();
        let releaseOld!: (ack: ExtensionSessionHandoffAck) => void;
        const oldPending = new Promise<ExtensionSessionHandoffAck>((resolve) => {
            releaseOld = resolve;
        });

        let callCount = 0;
        const mockTransport: IMJExtensionExternalTransport = {
            SendExternalMessage: async <TResponse>(
                _extId: string,
                msg: ExtensionExternalMessageRequest
            ): Promise<TResponse> => {
                callCount += 1;
                if (callCount === 1) {
                    return (await oldPending) as unknown as TResponse;
                }
                const newerAck: ExtensionSessionHandoffAck = {
                    Accepted: true,
                    ActiveTopology: msg.Payload?.Topology ?? 'topology-a-shared-daemon',
                    ZeroBlipGuaranteed: true,
                    ExtensionVersion: '6.3.0',
                    BrandSlug: 'acme-assist',
                    RunPrivacyMode: 'EphemeralPayload',
                };
                return newerAck as unknown as TResponse;
            },
        };
        service.SetTransport(mockTransport);

        const observedAcks: Array<ExtensionSessionHandoffAck | null> = [];
        const sub = service.LastHandoffAck$.subscribe((ack) => {
            observedAcks.push(ack);
        });

        try {
            const oldReq = service.RequestSessionHandoff('ext-id-123', {
                Topology: 'topology-b-warm-resume',
                SessionID: 'sess-old',
                ConversationID: 'conv-old',
                AgentID: 'agent-1',
                HostOrigin: 'https://portal.example.org',
                RunPrivacyMode: 'Standard',
            });

            const newAck = await service.RequestSessionHandoff('ext-id-123', {
                Topology: 'topology-a-shared-daemon',
                SessionID: 'sess-new',
                ConversationID: 'conv-new',
                AgentID: 'agent-1',
                HostOrigin: 'https://portal.example.org',
                RunPrivacyMode: 'EphemeralPayload',
            });
            expect(newAck.ActiveTopology).toBe('topology-a-shared-daemon');
            expect(observedAcks[observedAcks.length - 1]).toMatchObject({
                ActiveTopology: 'topology-a-shared-daemon',
                RunPrivacyMode: 'EphemeralPayload',
            });

            releaseOld({
                Accepted: true,
                ActiveTopology: 'topology-b-warm-resume',
                ZeroBlipGuaranteed: false,
                ExtensionVersion: '6.3.0',
                BrandSlug: 'acme-assist',
                RunPrivacyMode: 'Standard',
            });
            await oldReq;

            expect(observedAcks[observedAcks.length - 1]).toMatchObject({
                ActiveTopology: 'topology-a-shared-daemon',
                ZeroBlipGuaranteed: true,
                RunPrivacyMode: 'EphemeralPayload',
            });
        } finally {
            sub.unsubscribe();
        }
    });
});
