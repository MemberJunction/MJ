// @world-module core-mj/livekit-media-diagnostics
/**
 * Multi-entity world fixture for LiveKit adaptive media, Krisp-to-RNNoise fallback,
 * BT/USB device hot-swap recovery, muted-speech RMS detection, and WebRTC diagnostics integration checks.
 */
export const LIVEKIT_MEDIA_DIAGNOSTICS_WORLD = {
    Companies: [
        { ID: '11111111-1111-4111-8111-222222220001', Name: 'Northwind Advisory Group' },
        { ID: '11111111-1111-4111-8111-222222220002', Name: 'Contoso Clinical Ops' },
    ],
    Users: [
        { ID: '33333333-3333-4333-8333-222222220001', CompanyID: '11111111-1111-4111-8111-222222220001', Name: 'Elena Vance', Role: 'host' },
        { ID: '33333333-3333-4333-8333-222222220002', CompanyID: '11111111-1111-4111-8111-222222220001', Name: 'Marcus Chen', Role: 'participant' },
        { ID: '33333333-3333-4333-8333-222222220003', CompanyID: '11111111-1111-4111-8111-222222220002', Name: 'Priya Nair', Role: 'host' },
        { ID: '33333333-3333-4333-8333-222222220004', CompanyID: '11111111-1111-4111-8111-222222220002', Name: 'Devon Brooks', Role: 'participant' },
    ],
    Deployments: [
        { ID: '77777777-7777-4777-8777-222222220001', RoomName: 'northwind-cloud-sync', ServerUrl: 'wss://northwind.livekit.cloud', E2EEEnabled: false, ExpectedNoiseBackend: 'krisp' },
        { ID: '77777777-7777-4777-8777-222222220002', RoomName: 'contoso-selfhosted-ops', ServerUrl: 'wss://meet.contoso.internal:7880', E2EEEnabled: false, ExpectedNoiseBackend: 'rnnoise-worklet' },
        { ID: '77777777-7777-4777-8777-222222220003', RoomName: 'contoso-e2ee-consult', ServerUrl: 'wss://meet.contoso.internal:7880', E2EEEnabled: true, ExpectedNoiseBackend: 'rnnoise-worklet' },
    ],
    Devices: [
        { DeviceId: 'bt-airpods-pro', Label: 'AirPods Pro Hands-Free', Kind: 'audioinput' },
        { DeviceId: 'usb-jabra-link', Label: 'Jabra Evolve2 USB', Kind: 'audioinput' },
        { DeviceId: 'default', Label: 'Built-in Studio Microphone', Kind: 'audioinput' },
        { DeviceId: 'usb-brio-4k', Label: 'Logitech Brio 4K', Kind: 'videoinput' },
        { DeviceId: 'builtin-facetime', Label: 'FaceTime HD Camera', Kind: 'videoinput' },
        { DeviceId: 'hdmi-studio-out', Label: 'Studio Display Audio', Kind: 'audiooutput' },
    ],
    StatsProfiles: [
        { Label: 'Direct-SRFLX', LocalCandidateType: 'srflx', RemoteCandidateType: 'host', RttSeconds: 0.022, JitterSeconds: 0.003, InboundBytes1: 10000, InboundBytes2: 135000, OutboundBytes1: 20000, OutboundBytes2: 270000 },
        { Label: 'Relay-TURN', LocalCandidateType: 'relay', RemoteCandidateType: 'host', RttSeconds: 0.084, JitterSeconds: 0.011, InboundBytes1: 5000, InboundBytes2: 65000, OutboundBytes1: 10000, OutboundBytes2: 110000 },
        { Label: 'Lossy-Edge', LocalCandidateType: 'prflx', RemoteCandidateType: 'srflx', RttSeconds: 0.045, JitterSeconds: 0.014, InboundBytes1: 8000, InboundBytes2: 58000, OutboundBytes1: 12000, OutboundBytes2: 62000 },
    ],
    RmsFrames: [
        { Label: 'ambient-silence', Rms: 0.004, ShouldTrigger: false },
        { Label: 'keystroke-transient', Rms: 0.05, ShouldTrigger: false },
        { Label: 'sustained-voice-3', Rms: 0.11, ShouldTrigger: true },
    ],
};

export function countLiveKitMediaDiagnosticsWorldRecords() {
    return (
        LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.Companies.length +
        LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.Users.length +
        LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.Deployments.length +
        LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.Devices.length +
        LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.StatsProfiles.length +
        LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.RmsFrames.length
    );
}
