import assert from 'node:assert/strict';
import * as core from '../../LiveKitRoomCore/dist/index.js';
import * as server from '../../LiveKitRoomServer/dist/index.js';
import { LIVEKIT_MEDIA_DIAGNOSTICS_WORLD } from '../world/livekit-media-diagnostics-world.mjs';

/**
 * Cross-stack integration check verifying compiled LiveKitRoomCore + LiveKitRoomServer contracts
 * against multi-entity deployment profiles (Cloud vs. Self-Hosted vs. E2EE).
 */
export async function runLiveKitMediaDiagnosticsCheck() {
    let assertionsPassed = 0;

    // 1. Adaptive simulcast media defaults
    assert.equal(core.DEFAULT_SPEECH_ROOM_OPTIONS.adaptiveStream, true);
    assert.equal(core.DEFAULT_SPEECH_ROOM_OPTIONS.dynacast, true);
    assert.deepEqual(core.DEFAULT_SPEECH_ROOM_OPTIONS.videoCaptureDefaults?.resolution?.height, 720);
    assert.equal(core.DEFAULT_SPEECH_ROOM_OPTIONS.publishDefaults?.simulcast, true);
    assert.equal(core.DEFAULT_SPEECH_ROOM_OPTIONS.publishDefaults?.videoSimulcastLayers?.length, 2);
    assert.equal(core.DEFAULT_SPEECH_ROOM_OPTIONS.publishDefaults?.backupCodec, true);
    assert.equal(core.DEFAULT_SPEECH_ROOM_OPTIONS.publishDefaults?.stopMicTrackOnMute, false);
    assert.ok((core.DEFAULT_SPEECH_ROOM_OPTIONS.publishDefaults?.screenShareEncoding?.maxBitrate ?? 0) >= 3_000_000);
    assertionsPassed++;

    // 2. Krisp-to-OSS RNNoise AudioWorklet fallback across Cloud vs Self-Hosted deployments
    const cloudDep = LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.Deployments[0];
    const selfHostedDep = LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.Deployments[1];
    assert.equal(core.DetectKrispLicenseAvailable({ ServerUrl: cloudDep.ServerUrl }), true);
    assert.equal(core.DetectKrispLicenseAvailable({ ServerUrl: selfHostedDep.ServerUrl }), false);

    const appliedConstraints = [];
    const appliedProcessors = [];
    const fakeAudioTrack = {
        kind: 'audio',
        mediaStreamTrack: {
            id: 'mic-int-1',
            kind: 'audio',
            applyConstraints: async (c) => {
                appliedConstraints.push(c);
            },
        },
        setProcessor: async (p) => {
            appliedProcessors.push(p);
        },
        stopProcessor: async () => undefined,
    };

    const selfHostedResult = await core.ApplyNoiseFilterWithFallback(fakeAudioTrack, true, {
        ServerUrl: selfHostedDep.ServerUrl,
    });
    assert.equal(selfHostedResult.Applied, true);
    assert.equal(selfHostedResult.Backend, 'rnnoise-worklet');
    assert.equal(appliedConstraints[0]?.noiseSuppression, true);
    assert.equal(appliedProcessors[0]?.name, 'rnnoise-audioworklet');
    assertionsPassed++;

    // 3. BT/USB device hot-swap recovery (disconnect -> fallback -> reconnect)
    const mics = [...LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.Devices.filter((d) => d.Kind === 'audioinput')];
    let currentMic = mics[0].DeviceId;
    let activeList = mics;
    const hotSwapLog = [];
    const monitor = new core.LiveKitDeviceHotSwapMonitor({
        MediaDevices: null,
        GetActiveDeviceId: (kind) => (kind === 'audioinput' ? currentMic : null),
        ListDevices: async (kind) => (kind === 'audioinput' ? activeList : []),
        SwitchDevice: async (kind, id) => {
            if (kind === 'audioinput') currentMic = id;
        },
        OnHotSwap: (evt) => hotSwapLog.push(evt),
    });
    await monitor.Start();
    activeList = mics.slice(1); // unplug bt-airpods-pro
    await monitor.HandleDeviceChange();
    assert.equal(hotSwapLog[0]?.Action, 'switched-fallback');
    assert.equal(hotSwapLog[0]?.ActiveDeviceId, 'default');

    activeList = mics; // reconnect bt-airpods-pro
    await monitor.HandleDeviceChange();
    assert.equal(hotSwapLog[1]?.Action, 'reconnected');
    assert.equal(hotSwapLog[1]?.ActiveDeviceId, 'bt-airpods-pro');
    monitor.Dispose();
    assertionsPassed++;

    // 4. WebAudio RMS muted-speech detector
    const alerts = [];
    const detector = new core.MutedSpeechDetector({
        OnMutedSpeechChange: (speaking, rms) => alerts.push({ speaking, rms }),
    });
    detector.SetMuted(true);
    detector.EvaluateRms(0.004, 1000); // silence -> resets
    assert.equal(alerts.length, 0);
    detector.EvaluateRms(0.08, 1100);
    detector.EvaluateRms(0.09, 1160);
    assert.equal(detector.EvaluateRms(0.11, 1220), true);
    assert.equal(core.MUTED_SPEECH_ALERT_MESSAGE, 'You appear to be speaking — press Space to unmute');
    detector.SetMuted(false);
    assert.equal(detector.IsAlertActive, false);
    assertionsPassed++;

    // 5. WebRTC connection stats computation (Direct vs Relay, RTT, jitter, bitrates, packet loss, codecs)
    const directProfile = LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.StatsProfiles[0];
    const r1 = new Map([
        ['c-a', { id: 'c-a', type: 'codec', mimeType: 'audio/opus' }],
        ['c-v', { id: 'c-v', type: 'codec', mimeType: 'video/VP8' }],
        ['l-1', { id: 'l-1', type: 'local-candidate', candidateType: directProfile.LocalCandidateType }],
        ['r-1', { id: 'r-1', type: 'remote-candidate', candidateType: directProfile.RemoteCandidateType }],
        ['p-1', { id: 'p-1', type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'l-1', remoteCandidateId: 'r-1', currentRoundTripTime: directProfile.RttSeconds }],
        ['in', { id: 'in', type: 'inbound-rtp', kind: 'audio', codecId: 'c-a', bytesReceived: directProfile.InboundBytes1, packetsReceived: 100, packetsLost: 0, jitter: directProfile.JitterSeconds }],
        ['out', { id: 'out', type: 'outbound-rtp', kind: 'video', codecId: 'c-v', bytesSent: directProfile.OutboundBytes1, packetsSent: 100 }],
    ]);
    const s1 = core.ParseRtcStatsReports([r1], undefined, 'excellent', 1000);
    const r2 = new Map([
        ['c-a', { id: 'c-a', type: 'codec', mimeType: 'audio/opus' }],
        ['c-v', { id: 'c-v', type: 'codec', mimeType: 'video/VP8' }],
        ['l-1', { id: 'l-1', type: 'local-candidate', candidateType: directProfile.LocalCandidateType }],
        ['r-1', { id: 'r-1', type: 'remote-candidate', candidateType: directProfile.RemoteCandidateType }],
        ['p-1', { id: 'p-1', type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'l-1', remoteCandidateId: 'r-1', currentRoundTripTime: directProfile.RttSeconds }],
        ['in', { id: 'in', type: 'inbound-rtp', kind: 'audio', codecId: 'c-a', bytesReceived: directProfile.InboundBytes2, packetsReceived: 200, packetsLost: 0, jitter: directProfile.JitterSeconds }],
        ['out', { id: 'out', type: 'outbound-rtp', kind: 'video', codecId: 'c-v', bytesSent: directProfile.OutboundBytes2, packetsSent: 200 }],
    ]);
    const s2 = core.ParseRtcStatsReports([r2], s1.Cursor, 'excellent', 2000);
    assert.equal(s2.Stats.TransportMode, 'direct');
    assert.equal(s2.Stats.InboundBitrateKbps, 1000);
    assert.equal(s2.Stats.OutboundBitrateKbps, 2000);
    assert.equal(s2.Stats.CodecSummary, 'opus / vp8');

    const relayProfile = LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.StatsProfiles[1];
    const rRelay = new Map([
        ['l-r', { id: 'l-r', type: 'local-candidate', candidateType: relayProfile.LocalCandidateType }],
        ['r-r', { id: 'r-r', type: 'remote-candidate', candidateType: relayProfile.RemoteCandidateType }],
        ['p-r', { id: 'p-r', type: 'candidate-pair', state: 'succeeded', selected: true, localCandidateId: 'l-r', remoteCandidateId: 'r-r', currentRoundTripTime: relayProfile.RttSeconds }],
    ]);
    const sRelay = core.ParseRtcStatsReports([rRelay], undefined, 'good', 3000);
    assert.equal(sRelay.Stats.TransportMode, 'relay');
    assertionsPassed++;

    // 6. E2EE room token parity check across LiveKitRoomServer
    const e2eeDep = LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.Deployments[2];
    const tokenService = new server.LiveKitTokenService({
        ServerUrl: e2eeDep.ServerUrl,
        ApiKey: 'int-key-0001',
        ApiSecret: 'int-secret-0001-0002-0003',
    });
    const hostToken = await tokenService.MintClientToken(
        e2eeDep.RoomName,
        server.LiveKitUserIdentity(LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.Users[2].ID),
        LIVEKIT_MEDIA_DIAGNOSTICS_WORLD.Users[2].Name,
    );
    assert.ok(hostToken.Token.length > 20);
    await assert.rejects(
        () => tokenService.MintBotToken(e2eeDep.RoomName, 'agent-bot-1', 'Sage', undefined, { E2EEEnabled: e2eeDep.E2EEEnabled }),
        /E2EE/i,
    );
    assertionsPassed++;

    return { passed: true, assertionsPassed };
}
