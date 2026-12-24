import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DisconnectReason, RoomEvent, Track, type RemoteParticipant } from 'livekit-client';
import { FakeLiveKitRoomSdk, LiveKitRoomController } from '@memberjunction/livekit-room-core';
import {
    MJLiveKitSessionBinding,
    MJ_LIVEKIT_NO_CO_AGENT_MESSAGE,
    type MJLiveKitClientLike,
} from '@memberjunction/mj-livekit-core';

const hoisted = vi.hoisted(() => ({
    registerGlobalsCalls: 0,
}));

vi.mock('expo-audio', () => ({
    getRecordingPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
    requestRecordingPermissionsAsync: async () => ({ granted: true }),
    setAudioModeAsync: async () => undefined,
}));

vi.mock('expo-image-picker', () => ({
    getCameraPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
    requestCameraPermissionsAsync: async () => ({ granted: true }),
}));

vi.mock('@livekit/react-native', () => ({
    registerGlobals: () => {
        hoisted.registerGlobalsCalls += 1;
    },
    AndroidAudioTypePresets: {
        communication: { audioMode: 'inCommunication' },
        media: { audioMode: 'normal' },
    },
    AudioSession: {
        configureAudio: async () => undefined,
        startAudioSession: async () => undefined,
        stopAudioSession: async () => undefined,
        selectAudioOutput: async () => undefined,
        setDefaultRemoteAudioTrackVolume: async () => undefined,
    },
}));

import { EnsureLiveKitGlobalsRegistered, IsLiveKitGlobalsRegistered } from '@/voice/livekit-globals';
import {
    DescribeLiveKitDisconnect,
    MobileVoiceSession,
    type MobileVoiceAudioAdapter,
    type MobileVoiceCaption,
    type MobileVoiceConnectionState,
} from '@/voice/MobileVoiceSession';
import type { RealtimeAvatarNotice } from '@/voice/avatar-notice-presenter';
import type { MobileAudioRoute } from '@/voice/rn-audio-adapter';

interface TestHarness {
    session: MobileVoiceSession;
    fakeRoom: FakeLiveKitRoomSdk;
    liveKitClient: MJLiveKitClientLike;
    audioCalls: string[];
    remoteVolumes: number[];
    selectedRoutes: MobileAudioRoute[];
    setMicGranted: (granted: boolean) => void;
    setCamGranted: (granted: boolean) => void;
}

function createFakeRoomWithMediaState(roomName = 'room-northstar-1'): FakeLiveKitRoomSdk {
    const fakeRoom = new FakeLiveKitRoomSdk(roomName, 'user-alex', 'Alex Rivera');
    let micEnabled = false;
    let camEnabled = false;

    Object.defineProperty(fakeRoom.localParticipant, 'isMicrophoneEnabled', {
        configurable: true,
        get: () => micEnabled,
    });
    Object.defineProperty(fakeRoom.localParticipant, 'isCameraEnabled', {
        configurable: true,
        get: () => camEnabled,
    });
    fakeRoom.localParticipant.setMicrophoneEnabled = async (enabled: boolean) => {
        micEnabled = enabled;
        return undefined;
    };
    fakeRoom.localParticipant.setCameraEnabled = async (enabled: boolean) => {
        camEnabled = enabled;
        return undefined;
    };

    return fakeRoom;
}

function createHarness(overrides: {
    coAgentId?: string | null;
    startAgentSuccess?: boolean;
    startAgentError?: string;
    mintTokenSuccess?: boolean;
    roomName?: string;
    initialVoiceResponses?: boolean;
    OnCallEndedByAgent?: (reason?: string) => void;
} = {}): TestHarness {
    const fakeRoom = createFakeRoomWithMediaState(overrides.roomName ?? 'room-northstar-1');
    const audioCalls: string[] = [];
    const remoteVolumes: number[] = [];
    const selectedRoutes: MobileAudioRoute[] = [];
    let micGranted = true;
    let camGranted = true;

    const liveKitClient: MJLiveKitClientLike = {
        MintClientToken: vi.fn(async (input) => ({
            Success: overrides.mintTokenSuccess ?? true,
            ErrorMessage: overrides.mintTokenSuccess === false ? 'Token mint refused' : undefined,
            ServerUrl: 'wss://livekit.northstar-demo.example',
            Token: 'jwt-meet-token',
            RoomName: input.RoomName,
            Identity: 'user-alex',
        })),
        StartAgentRoomSession: vi.fn(async (input) => ({
            Success: overrides.startAgentSuccess ?? true,
            ErrorMessage: overrides.startAgentError,
            SessionBridgeID: 'bridge-001',
            RoomName: input.RoomName ?? 'room-northstar-1',
            ServerUrl: 'wss://livekit.northstar-demo.example',
            ClientToken: 'jwt-agent-token',
            Identity: 'user-alex',
            AgentIdentity: 'agent-sage-bot',
        })),
        StopAgentRoomSession: vi.fn(async () => true),
        EndRoom: vi.fn(async () => true),
        GetRoomAgents: vi.fn(async () => [
            {
                SessionBridgeID: 'bridge-existing-9',
                AgentSessionID: 'agent-session-9',
                TargetAgentID: 'agent-ops',
                Name: 'Northstar Ops',
                BotIdentity: 'agent-northstar-ops',
            },
        ]),
        GetRoomTurnState: vi.fn(async () => ({
            Success: true,
            RoomName: 'room-northstar-1',
            State: null,
        })),
        GetRealtimeModelVoices: vi.fn(async () => [
            {
                ModelID: '11111111-2222-3333-4444-555555555555',
                ModelName: 'Gemini Live 2.5',
                Voices: [{ ID: 'puck', Name: 'Puck' }],
            },
        ]),
        GetRecordingStorageStatus: vi.fn(async () => ({
            Configured: false,
            SupportedForLiveKitEgress: false,
        })),
        StartRecording: vi.fn(async () => ({ Success: false, EgressID: '', Status: 'failed' })),
        PauseRecording: vi.fn(async () => ({ Success: false, EgressID: '', Status: 'failed' })),
        ResumeRecording: vi.fn(async () => ({ Success: false, EgressID: '', Status: 'failed' })),
        StopRecording: vi.fn(async () => ({ Success: false, EgressID: '', Status: 'failed' })),
        SetAgentVision: vi.fn(async () => ({ Success: true })),
    };

    const binding = new MJLiveKitSessionBinding({
        LiveKitClient: liveKitClient,
        CoAgentResolver: async () => (overrides.coAgentId === undefined ? 'co-agent-rt-1' : overrides.coAgentId),
    });

    const audioAdapter: MobileVoiceAudioAdapter = {
        RequestMicrophonePermission: async () => {
            audioCalls.push('micPermission');
            return micGranted;
        },
        RequestCameraPermission: async () => {
            audioCalls.push('camPermission');
            return camGranted;
        },
        ConfigureAudioSession: async (_call, opts) => {
            audioCalls.push('configureAudioSession');
            if (typeof opts?.RemoteVolume === 'number') {
                remoteVolumes.push(opts.RemoteVolume);
            }
        },
        ResetAudioSession: async () => {
            audioCalls.push('resetAudioSession');
        },
        SelectAudioRoute: async (route) => {
            audioCalls.push(`route:${route}`);
            selectedRoutes.push(route);
        },
        SetRemoteAudioVolume: async (vol) => {
            audioCalls.push(`volume:${vol}`);
            remoteVolumes.push(vol);
        },
    };

    const session = new MobileVoiceSession({
        Binding: binding,
        RoomControllerFactory: () => new LiveKitRoomController({ RoomFactory: () => fakeRoom }),
        AudioAdapter: audioAdapter,
        InitialVoiceResponsesEnabled: overrides.initialVoiceResponses ?? true,
        OnCallEndedByAgent: overrides.OnCallEndedByAgent,
    });

    return {
        session,
        fakeRoom,
        liveKitClient,
        audioCalls,
        remoteVolumes,
        selectedRoutes,
        setMicGranted: (g) => {
            micGranted = g;
        },
        setCamGranted: (g) => {
            camGranted = g;
        },
    };
}

function attachAdjustableAudioTrack(participant: RemoteParticipant, volumeSpy: (v: number) => void): void {
    const fakePub = {
        source: Track.Source.Microphone,
        isMuted: false,
        audioTrack: {
            setVolume: volumeSpy,
        },
    };
    participant.getTrackPublication = ((source: Track.Source) =>
        source === Track.Source.Microphone ? fakePub : undefined) as typeof participant.getTrackPublication;
}

beforeEach(() => {
    vi.clearAllMocks();
});

describe('EnsureLiveKitGlobalsRegistered', () => {
    it('registers @livekit/react-native globals once and stays idempotent', () => {
        const before = hoisted.registerGlobalsCalls;
        expect(EnsureLiveKitGlobalsRegistered()).toBe(true);
        expect(IsLiveKitGlobalsRegistered()).toBe(true);
        const afterFirst = hoisted.registerGlobalsCalls;
        expect(afterFirst).toBeGreaterThanOrEqual(1);

        expect(EnsureLiveKitGlobalsRegistered()).toBe(true);
        expect(hoisted.registerGlobalsCalls).toBe(afterFirst);
        expect(afterFirst - before).toBeLessThanOrEqual(1);
    });
});

describe('MobileVoiceSession (LiveKit-only ADR-2)', () => {
    it('starts a 1:1 server-bridged agent voice session for any RealtimeBridge provider, publishes mic, and tears down cleanly', async () => {
        const h = createHarness();
        const states: MobileVoiceConnectionState[] = [];
        const sub = h.session.ConnectionState$.subscribe((s) => states.push(s));

        const ok = await h.session.StartAgentSession({
            TargetAgentID: 'agent-target-1',
            AgentName: 'Contoso Assist',
            DisplayName: 'Alex Rivera',
        });

        expect(ok).toBe(true);
        expect(h.liveKitClient.StartAgentRoomSession).toHaveBeenCalledTimes(1);
        expect(h.session.SessionMode).toBe('agent');
        expect(h.session.SessionBridgeID).toBe('bridge-001');
        expect(h.session.RoomName).toBe('room-northstar-1');
        expect(h.audioCalls).toEqual(['micPermission', 'configureAudioSession', 'route:speaker']);
        expect(states).toContain('connecting');
        expect(states.at(-1)).toBe('listening');

        await vi.waitFor(() => {
            let modelName: string | null = null;
            const s = h.session.ModelInfo$.subscribe((m) => {
                modelName = m.ModelName;
            });
            s.unsubscribe();
            expect(modelName).toBe('Gemini Live 2.5');
        });

        await h.session.EndSession();
        expect(h.liveKitClient.StopAgentRoomSession).toHaveBeenCalledWith('bridge-001');
        expect(h.audioCalls.at(-1)).toBe('resetAudioSession');
        expect(states.at(-1)).toBe('closed');
        sub.unsubscribe();
    });

    it('fails gracefully without touching AudioSession or RealtimeBridge when microphone permission is denied', async () => {
        const h = createHarness();
        h.setMicGranted(false);

        const ok = await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });
        expect(ok).toBe(false);
        expect(h.session.LastStartError?.message).toMatch(/permission/i);
        expect(h.audioCalls).toEqual(['micPermission']);
        expect(h.liveKitClient.StartAgentRoomSession).not.toHaveBeenCalled();
    });

    it('surfaces missing Realtime co-agent cleanly and releases AudioSession', async () => {
        const h = createHarness({ coAgentId: null });
        const ok = await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });

        expect(ok).toBe(false);
        expect(h.session.LastStartError?.message).toBe(MJ_LIVEKIT_NO_CO_AGENT_MESSAGE);
        expect(h.audioCalls).toEqual(['micPermission', 'configureAudioSession', 'resetAudioSession']);
    });

    it('tracks agent state attributes (thinking/speaking), audio levels, captions, and avatar-audio-only notices', async () => {
        const h = createHarness();
        await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });

        const states: MobileVoiceConnectionState[] = [];
        const captions: Array<readonly MobileVoiceCaption[]> = [];
        const notices: Array<RealtimeAvatarNotice | null> = [];
        const s1 = h.session.ConnectionState$.subscribe((s) => states.push(s));
        const s2 = h.session.Captions$.subscribe((c) => captions.push(c));
        const s3 = h.session.AvatarNotice$.subscribe((n) => notices.push(n));

        const agentBot = h.fakeRoom.AddRemoteParticipant('agent-sage-bot', {
            name: 'Contoso Assist',
            metadata: JSON.stringify({ mjRole: 'agent' }),
            attributes: {
                'lk.agent.state': 'thinking',
                'mj.agentAvatar': 'audio-only:bridged',
            },
        });
        agentBot.audioLevel = 0.65;
        h.fakeRoom.Emit(RoomEvent.ParticipantConnected, agentBot);

        expect(states.at(-1)).toBe('thinking');
        expect(notices.at(-1)).toEqual({ Reason: 'bridged' });
        expect(h.session.GetAudioActivity()?.OutputLevel).toBeCloseTo(0.65);

        Object.defineProperty(agentBot, 'attributes', {
            configurable: true,
            value: { ...agentBot.attributes, 'lk.agent.state': 'speaking' },
        });
        h.fakeRoom.Emit(RoomEvent.ParticipantAttributesChanged, {}, agentBot);
        expect(states.at(-1)).toBe('speaking');

        const txHandler = h.fakeRoom.TextHandlers.get('lk.transcription');
        expect(txHandler).toBeDefined();
        type ReaderArg = Parameters<NonNullable<typeof txHandler>>[0];
        await txHandler!(
            {
                info: {
                    id: 's1',
                    topic: 'lk.transcription',
                    mimeType: 'text/plain',
                    timestamp: Date.now(),
                    size: 12,
                    attributes: { 'lk.segment_id': 'seg-42', 'lk.transcription_final': 'false' },
                },
                readAll: async () => 'Working on it',
            } as unknown as ReaderArg,
            { identity: 'agent-sage-bot' },
        );
        await txHandler!(
            {
                info: {
                    id: 's2',
                    topic: 'lk.transcription',
                    mimeType: 'text/plain',
                    timestamp: Date.now(),
                    size: 24,
                    attributes: { 'lk.segment_id': 'seg-42', 'lk.transcription_final': 'true' },
                },
                readAll: async () => 'Working on it — all done!',
            } as unknown as ReaderArg,
            { identity: 'agent-sage-bot' },
        );

        const latestCaptions = captions.at(-1) ?? [];
        expect(latestCaptions).toHaveLength(1);
        expect(latestCaptions[0]).toMatchObject({
            Id: 'seg-42',
            Role: 'Agent',
            SpeakerName: 'Contoso Assist',
            Text: 'Working on it — all done!',
            IsFinal: true,
        });

        const payload = new TextEncoder().encode(
            JSON.stringify({ type: 'transcript', role: 'user', text: 'Summarize Q4 pipeline', id: 'u-1', isFinal: true }),
        );
        h.fakeRoom.Emit(RoomEvent.DataReceived, payload, undefined, undefined, 'mj.transcript');
        expect((captions.at(-1) ?? []).at(-1)).toMatchObject({
            Id: 'u-1',
            Role: 'User',
            Text: 'Summarize Q4 pipeline',
        });

        s1.unsubscribe();
        s2.unsubscribe();
        s3.unsubscribe();
        await h.session.EndSession();
    });

    it('wires mute/unmute, speaker/earpiece route toggle, and live pref.voiceResponses volume control', async () => {
        const h = createHarness({ initialVoiceResponses: true });
        await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });

        const volumeSpy = vi.fn();
        const agentBot = h.fakeRoom.AddRemoteParticipant('agent-sage-bot', {
            name: 'Contoso Assist',
            metadata: JSON.stringify({ mjRole: 'agent' }),
        });
        attachAdjustableAudioTrack(agentBot, volumeSpy);
        h.fakeRoom.Emit(RoomEvent.ParticipantConnected, agentBot);
        expect(volumeSpy).toHaveBeenLastCalledWith(1);

        await h.session.SetVoiceResponsesEnabled(false);
        expect(volumeSpy).toHaveBeenLastCalledWith(0);
        expect(h.remoteVolumes.at(-1)).toBe(0);

        await h.session.SetVoiceResponsesEnabled(true);
        expect(volumeSpy).toHaveBeenLastCalledWith(1);
        expect(h.remoteVolumes.at(-1)).toBe(1);

        expect(await h.session.ToggleMicrophone()).toBe(true);
        expect(await h.session.ToggleMicrophone()).toBe(false);

        expect(await h.session.ToggleAudioRoute()).toBe('earpiece');
        expect(await h.session.ToggleAudioRoute()).toBe('speaker');
        expect(h.selectedRoutes).toEqual(['speaker', 'earpiece', 'speaker']);

        await h.session.EndSession();
    });

    it('joins multi-person + agent MJ Meet rooms audio-first, toggles camera, adds agents, and leaves cleanly', async () => {
        const h = createHarness({ roomName: 'meet-northstar-weekly' });

        const ok = await h.session.JoinMeetRoom({
            RoomName: 'meet-northstar-weekly',
            DisplayName: 'Alex Rivera',
        });
        expect(ok).toBe(true);
        expect(h.session.SessionMode).toBe('join');
        expect(h.liveKitClient.MintClientToken).toHaveBeenCalledWith({
            RoomName: 'meet-northstar-weekly',
            DisplayName: 'Alex Rivera',
        });

        expect(await h.session.ToggleCamera()).toBe(true);
        expect(h.audioCalls).toContain('camPermission');
        expect(await h.session.ToggleCamera()).toBe(false);

        expect(await h.session.AddAgentToRoom({ TargetAgentID: 'agent-analyst', TargetAgentName: 'Analyst' })).toBe(true);
        expect(h.liveKitClient.StartAgentRoomSession).toHaveBeenCalledTimes(1);

        await h.session.EndSession();
        expect(h.liveKitClient.EndRoom).not.toHaveBeenCalled();
        expect(h.liveKitClient.StopAgentRoomSession).not.toHaveBeenCalled();
    });

    it('maps LiveKit disconnect reasons to clear user-facing copy', () => {
        expect(DescribeLiveKitDisconnect('client-initiated')).toBeNull();
        expect(DescribeLiveKitDisconnect('connection-lost')).toMatch(/connection lost/i);
        expect(DescribeLiveKitDisconnect('room-deleted')).toMatch(/room has ended/i);
        expect(DescribeLiveKitDisconnect('participant-removed')).toMatch(/removed/i);
        expect(DescribeLiveKitDisconnect('server-shutdown')).toMatch(/restarted/i);
        expect(DescribeLiveKitDisconnect('duplicate-identity')).toMatch(/another device/i);
    });

    it('surfaces unexpected remote disconnects as error state with a clear explanation', async () => {
        const h = createHarness();
        await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });

        const states: MobileVoiceConnectionState[] = [];
        const sub = h.session.ConnectionState$.subscribe((s) => states.push(s));

        h.fakeRoom.Emit(RoomEvent.Disconnected, DisconnectReason.ROOM_DELETED);
        expect(states.at(-1)).toBe('error');
        expect(h.session.LastSessionError).toMatch(/room has ended/i);

        sub.unsubscribe();
        await h.session.EndSession();
    });

    it('never accepts untrusted serverUrl or token from URL search params in app/voice-mode.tsx (P1-1)', () => {
        const src = readFileSync(resolve(__dirname, '../../app/voice-mode.tsx'), 'utf8');
        expect(src).not.toMatch(/PreMintedServerUrl\s*:\s*params\./);
        expect(src).not.toMatch(/PreMintedToken\s*:\s*params\./);
        expect(src).not.toMatch(/\bserverUrl\?\s*:\s*string/);
        expect(src).not.toMatch(/\btoken\?\s*:\s*string/);
    });

    it('aborts in-flight StartAgentSession, stops the late bridge, and never connects mic if EndSession ran mid-await (P1-2)', async () => {
        type StartResult = Awaited<ReturnType<MJLiveKitClientLike['StartAgentRoomSession']>>;
        let resolveStart!: (val: StartResult) => void;
        const h = createHarness();
        h.liveKitClient.StartAgentRoomSession = vi.fn(
            () =>
                new Promise<StartResult>((res) => {
                    resolveStart = res;
                }),
        );

        const startPromise = h.session.StartAgentSession({ AgentName: 'Contoso Assist' });
        await vi.waitFor(() => expect(h.liveKitClient.StartAgentRoomSession).toHaveBeenCalledTimes(1));

        await h.session.EndSession();

        resolveStart({
            Success: true,
            SessionBridgeID: 'bridge-late-1',
            RoomName: 'room-northstar-1',
            ServerUrl: 'wss://livekit.northstar-demo.example',
            ClientToken: 'jwt-agent-token',
            Identity: 'user-alex',
            AgentIdentity: 'agent-sage-bot',
        });

        expect(await startPromise).toBe(false);
        expect(h.liveKitClient.StopAgentRoomSession).toHaveBeenCalledWith('bridge-late-1');
        expect(h.fakeRoom.localParticipant.isMicrophoneEnabled).toBe(false);
        expect(h.session.SessionBridgeID).toBeNull();
    });

    it('aborts in-flight StartAgentSession if EndSession runs mid-Connect and never leaves mic active (P1-2)', async () => {
        let resolveConnect!: () => void;
        const h = createHarness();
        h.fakeRoom.connect = vi.fn(
            () =>
                new Promise<void>((res) => {
                    resolveConnect = res;
                }),
        );

        const startPromise = h.session.StartAgentSession({ AgentName: 'Contoso Assist' });
        await vi.waitFor(() => expect(h.fakeRoom.connect).toHaveBeenCalledTimes(1));

        await h.session.EndSession();
        resolveConnect();

        expect(await startPromise).toBe(false);
        expect(h.liveKitClient.StopAgentRoomSession).toHaveBeenCalledWith('bridge-001');
        expect(h.fakeRoom.localParticipant.isMicrophoneEnabled).toBe(false);
        expect(h.session.SessionBridgeID).toBeNull();
    });

    it('keeps human participants audible in MJ Meet rooms when pref.voiceResponses is false (P2-1)', async () => {
        const h = createHarness({ roomName: 'meet-northstar-weekly', initialVoiceResponses: false });
        await h.session.JoinMeetRoom({
            RoomName: 'meet-northstar-weekly',
            DisplayName: 'Alex Rivera',
            VoiceResponsesEnabled: false,
        });

        const humanVolumeSpy = vi.fn();
        const agentVolumeSpy = vi.fn();
        const colleague = h.fakeRoom.AddRemoteParticipant('user-jordan', {
            name: 'Jordan Lee',
            metadata: JSON.stringify({ mjRole: 'user' }),
        });
        const agentBot = h.fakeRoom.AddRemoteParticipant('agent-sage-bot', {
            name: 'Contoso Assist',
            metadata: JSON.stringify({ mjRole: 'agent' }),
        });
        attachAdjustableAudioTrack(colleague, humanVolumeSpy);
        attachAdjustableAudioTrack(agentBot, agentVolumeSpy);
        h.fakeRoom.Emit(RoomEvent.ParticipantConnected, colleague);
        h.fakeRoom.Emit(RoomEvent.ParticipantConnected, agentBot);

        expect(humanVolumeSpy).toHaveBeenLastCalledWith(1);
        expect(agentVolumeSpy).toHaveBeenLastCalledWith(0);
        expect(h.remoteVolumes.at(-1)).toBe(1);

        await h.session.SetVoiceResponsesEnabled(true);
        expect(humanVolumeSpy).toHaveBeenLastCalledWith(1);
        expect(agentVolumeSpy).toHaveBeenLastCalledWith(1);

        await h.session.SetVoiceResponsesEnabled(false);
        expect(humanVolumeSpy).toHaveBeenLastCalledWith(1);
        expect(agentVolumeSpy).toHaveBeenLastCalledWith(0);
        expect(h.remoteVolumes.at(-1)).toBe(1);

        await h.session.EndSession();
    });
});

describe('app.json background audio, OS permissions, and LiveKit Expo plugins', () => {
    it('configures iOS UIBackgroundModes audio, OS usage descriptions, Android mic/foreground permissions, and LiveKit plugins', () => {
        const appJsonPath = resolve(__dirname, '../../app.json');
        const parsed = JSON.parse(readFileSync(appJsonPath, 'utf8')) as {
            expo: {
                ios: { infoPlist: Record<string, unknown> };
                android: { permissions: string[] };
                plugins: Array<string | [string, Record<string, unknown>]>;
            };
        };

        const { infoPlist } = parsed.expo.ios;
        expect(infoPlist.UIBackgroundModes).toContain('audio');
        expect(typeof infoPlist.NSMicrophoneUsageDescription).toBe('string');
        expect(typeof infoPlist.NSCameraUsageDescription).toBe('string');
        expect(typeof infoPlist.NSFaceIDUsageDescription).toBe('string');

        const androidPerms = parsed.expo.android.permissions;
        expect(androidPerms).toContain('android.permission.RECORD_AUDIO');
        expect(androidPerms).toContain('android.permission.CAMERA');
        expect(androidPerms).toContain('android.permission.MODIFY_AUDIO_SETTINGS');
        expect(androidPerms).toContain('android.permission.FOREGROUND_SERVICE');
        expect(androidPerms).toContain('android.permission.FOREGROUND_SERVICE_MICROPHONE');

        const pluginNames = parsed.expo.plugins.map((entry) => (Array.isArray(entry) ? entry[0] : entry));
        expect(pluginNames).toContain('@livekit/react-native-expo-plugin');
        expect(pluginNames).toContain('@config-plugins/react-native-webrtc');
    });

    it('pins @livekit/react-native-expo-plugin to 1.1.0 with satisfied peer ranges for installed @livekit packages (F-1)', () => {
        const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as {
            dependencies: Record<string, string>;
        };
        expect(pkg.dependencies['@livekit/react-native-expo-plugin']).toBe('1.1.0');

        const pluginPkg = JSON.parse(
            readFileSync(resolve(__dirname, '../../node_modules/@livekit/react-native-expo-plugin/package.json'), 'utf8'),
        ) as { version: string; peerDependencies: Record<string, string> };
        const rnPkg = JSON.parse(
            readFileSync(resolve(__dirname, '../../node_modules/@livekit/react-native/package.json'), 'utf8'),
        ) as { version: string; peerDependencies: Record<string, string> };
        const rtcPkg = JSON.parse(
            readFileSync(resolve(__dirname, '../../node_modules/@livekit/react-native-webrtc/package.json'), 'utf8'),
        ) as { version: string };

        expect(pluginPkg.version).toBe('1.1.0');
        const rnMajor = Number.parseInt(rnPkg.version.split('.')[0], 10);
        // 1.1.0 accepts @livekit/react-native ^2.1.0 || ^3.0.0; 1.2.0 breaks on 2.x / webrtc 144.x.
        expect(pluginPkg.peerDependencies['@livekit/react-native']).toContain('^2.');
        expect(rnMajor).toBe(2);
        const rtcMajor = Number.parseInt(rtcPkg.version.split('.')[0], 10);
        expect(rnPkg.peerDependencies['@livekit/react-native-webrtc']).toContain(`^${rtcMajor}.`);
    });

    it('forwards ConversationID to StartAgentRoomSession and voice-mode passes params.conversationId (F-4)', async () => {
        const h = createHarness();
        const started = await h.session.StartAgentSession({
            TargetAgentID: 'target-agent-1',
            AgentName: 'Contoso Assist',
            ConversationID: 'conv-chat-42',
        });
        expect(started).toBe(true);
        expect(h.liveKitClient.StartAgentRoomSession).toHaveBeenCalledWith(
            expect.objectContaining({
                ConversationID: 'conv-chat-42',
            }),
        );

        const voiceModeSrc = readFileSync(resolve(__dirname, '../../app/voice-mode.tsx'), 'utf8');
        expect(voiceModeSrc).toMatch(/ConversationID:\s*params\.conversationId\?\.trim\(\)\s*\|\|\s*undefined/);

        await h.session.EndSession();
    });

    it('handles authorized mj.callControl EndVoiceCall, StopCamera, and StopScreenShare and ignores spoofed human senders (F-3)', async () => {
        const onCallEnded = vi.fn();
        const h = createHarness({ OnCallEndedByAgent: onCallEnded });
        await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });
        await h.session.SetCameraEnabled(true);
        expect(h.fakeRoom.localParticipant.isCameraEnabled).toBe(true);

        const encoder = new TextEncoder();
        const emitControl = (payload: Record<string, unknown>, fromIdentity: string) => {
            const participant = fromIdentity
                ? ({ identity: fromIdentity, name: fromIdentity } as RemoteParticipant)
                : undefined;
            h.fakeRoom.Emit(
                RoomEvent.DataReceived,
                encoder.encode(JSON.stringify(payload)),
                participant,
                undefined,
                'mj.callControl',
            );
        };

        // Human spoofing must be ignored for both EndVoiceCall and StopCamera.
        emitControl({ Action: 'EndVoiceCall', Reason: 'spoof' }, 'user-attacker');
        emitControl({ Action: 'StopCamera' }, 'user-attacker');
        await new Promise((r) => setTimeout(r, 10));
        expect(onCallEnded).not.toHaveBeenCalled();
        expect(h.liveKitClient.StopAgentRoomSession).not.toHaveBeenCalled();
        expect(h.fakeRoom.localParticipant.isCameraEnabled).toBe(true);

        // Authorized agent StopCamera turns off local camera.
        emitControl({ Action: 'StopCamera' }, 'agent-sage-bot');
        await vi.waitFor(() => expect(h.fakeRoom.localParticipant.isCameraEnabled).toBe(false));

        // StartAgentSession opts into mj.callControl via EnableCallControl: true (F-5).
        expect(h.liveKitClient.StartAgentRoomSession).toHaveBeenCalledWith(
            expect.objectContaining({
                EnableCallControl: true,
            }),
        );

        await h.session.EndSession();
    });

    it('defers EndVoiceCall teardown until the agent finishes speaking goodbye + drain grace, with bounded fallback and cancellation (F-7)', async () => {
        vi.useFakeTimers();
        try {
            const encoder = new TextEncoder();
            const emitControl = (fakeRoom: ReturnType<typeof createHarness>['fakeRoom'], payload: Record<string, unknown>, fromIdentity: string) => {
                const participant = fromIdentity
                    ? ({ identity: fromIdentity, name: fromIdentity } as RemoteParticipant)
                    : undefined;
                fakeRoom.Emit(
                    RoomEvent.DataReceived,
                    encoder.encode(JSON.stringify(payload)),
                    participant,
                    undefined,
                    'mj.callControl',
                );
            };

            // Case 1: Agent speaks goodbye -> finishes -> 350ms grace -> EndSession + callback
            {
                const onCallEnded = vi.fn();
                const h = createHarness({ OnCallEndedByAgent: onCallEnded });
                await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });

                const agent = h.fakeRoom.AddRemoteParticipant('agent-sage-bot', {
                    name: 'Contoso Assist',
                    metadata: JSON.stringify({ mjRole: 'agent' }),
                    attributes: { 'lk.agent.state': 'listening' },
                });
                emitControl(h.fakeRoom, { Action: 'EndVoiceCall', Reason: 'User said goodbye' }, '');

                // Does NOT disconnect immediately upon packet arrival.
                await vi.advanceTimersByTimeAsync(50);
                expect(onCallEnded).not.toHaveBeenCalled();
                expect(h.liveKitClient.StopAgentRoomSession).not.toHaveBeenCalled();

                // Agent begins saying goodbye.
                Object.defineProperty(agent, 'attributes', {
                    configurable: true,
                    value: { 'lk.agent.state': 'speaking' },
                });
                agent.isSpeaking = true;
                agent.audioLevel = 0.4;
                h.fakeRoom.Emit(RoomEvent.ParticipantAttributesChanged, { 'lk.agent.state': 'speaking' }, agent);
                await vi.advanceTimersByTimeAsync(1_200);
                expect(onCallEnded).not.toHaveBeenCalled();

                // Agent finishes speaking; audio level drops to 0.
                Object.defineProperty(agent, 'attributes', {
                    configurable: true,
                    value: { 'lk.agent.state': 'listening' },
                });
                agent.isSpeaking = false;
                agent.audioLevel = 0;
                h.fakeRoom.Emit(RoomEvent.ParticipantAttributesChanged, { 'lk.agent.state': 'listening' }, agent);

                // Still waiting during the 350ms drain grace window.
                await vi.advanceTimersByTimeAsync(250);
                expect(onCallEnded).not.toHaveBeenCalled();

                // After 350ms grace elapses, call ends cleanly and callback fires.
                await vi.advanceTimersByTimeAsync(150);
                expect(onCallEnded).toHaveBeenCalledWith('User said goodbye');
                expect(h.liveKitClient.StopAgentRoomSession).toHaveBeenCalledWith('bridge-001');
                expect(h.audioCalls).toContain('resetAudioSession');
            }

            // Case 2: Bounded max-wait fallback when agent never transitions to speaking (4500ms)
            {
                const onCallEnded = vi.fn();
                const h = createHarness({ OnCallEndedByAgent: onCallEnded });
                await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });

                emitControl(h.fakeRoom, { Action: 'EndVoiceCall', Reason: 'Silent hangup' }, '');
                await vi.advanceTimersByTimeAsync(4_400);
                expect(onCallEnded).not.toHaveBeenCalled();

                await vi.advanceTimersByTimeAsync(200);
                expect(onCallEnded).toHaveBeenCalledWith('Silent hangup');
                expect(h.liveKitClient.StopAgentRoomSession).toHaveBeenCalledWith('bridge-001');
            }

            // Case 3: Manual EndSession cancels pending EndVoiceCall so OnCallEndedByAgent does not fire
            {
                const onCallEnded = vi.fn();
                const h = createHarness({ OnCallEndedByAgent: onCallEnded });
                await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });

                emitControl(h.fakeRoom, { Action: 'EndVoiceCall', Reason: 'Agent hangup' }, '');
                await vi.advanceTimersByTimeAsync(200);
                await h.session.EndSession();

                await vi.advanceTimersByTimeAsync(5_000);
                expect(onCallEnded).not.toHaveBeenCalled();
            }

            // Case 4: Starting a new session cancels pending EndVoiceCall so the new session is not terminated
            {
                const onCallEnded = vi.fn();
                const h = createHarness({ OnCallEndedByAgent: onCallEnded });
                const latestStates: string[] = [];
                const sub = h.session.ConnectionState$.subscribe((s) => latestStates.push(s));
                await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });

                emitControl(h.fakeRoom, { Action: 'EndVoiceCall', Reason: 'Old hangup' }, '');
                await vi.advanceTimersByTimeAsync(200);
                await h.session.StartAgentSession({ AgentName: 'Contoso Assist' });

                await vi.advanceTimersByTimeAsync(5_000);
                expect(onCallEnded).not.toHaveBeenCalled();
                expect(latestStates.at(-1)).not.toBe('closed');
                sub.unsubscribe();
                await h.session.EndSession();
            }
        } finally {
            vi.useRealTimers();
        }
    });
});
