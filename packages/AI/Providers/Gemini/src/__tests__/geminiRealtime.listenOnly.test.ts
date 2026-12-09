import { describe, it, expect } from 'vitest';
import { Modality } from '@google/genai';
import { GeminiRealtime, type GeminiConnectArgs, type GeminiLiveSession } from '../geminiRealtime';
import { GEMINI_LIVE_MODEL_PROFILES, ResolveGeminiLiveProfile } from '../geminiLiveProfiles';
import { ConfirmGeminiSetup } from './live-session-test-helpers';

class CaptureGeminiRealtime extends GeminiRealtime {
    public LastConnectArgs: GeminiConnectArgs | null = null;
    protected override async connectLiveSession(args: GeminiConnectArgs): Promise<GeminiLiveSession> {
        this.LastConnectArgs = args;
        ConfirmGeminiSetup(args);
        return { sendRealtimeInput: () => {}, sendClientContent: () => {}, sendToolResponse: () => {}, close: () => {} };
    }
}

describe('GeminiRealtime listen-only modality and WS 1007 guard', () => {
    it('marks native-audio Gemini Live profiles as SupportsTextOnlyResponseModality = false to prevent WS 1007', () => {
        for (const profile of GEMINI_LIVE_MODEL_PROFILES) {
            expect(typeof profile.SupportsTextOnlyResponseModality).toBe('boolean');
            if (profile.SupportsAudioOnly) {
                expect(profile.SupportsTextOnlyResponseModality).toBe(false);
            }
        }
        const nativeProfile = ResolveGeminiLiveProfile('gemini-2.5-flash-native-audio-preview-12-2025');
        expect(nativeProfile.SupportsTextOnlyResponseModality).toBe(false);
    });

    it('keeps Modality.AUDIO on native-audio models in listen-only mode (avoiding WS 1007) and disables automatic VAD unless vad-silent', async () => {
        const model = new CaptureGeminiRealtime('test-key');
        const session = await model.StartSession({
            Model: 'gemini-2.5-flash-native-audio-preview-12-2025',
            OutputMode: 'listen-only',
            ListenOnly: { TurnCadence: 'transcript-cadence' },
            Config: {
                // Even if raw config tries to force TEXT modality on a native-audio model, guard coerces back to AUDIO
                responseModalities: [Modality.TEXT],
            },
        });

        expect(model.LastConnectArgs?.Config?.responseModalities).toEqual([Modality.AUDIO]);
        expect(model.LastConnectArgs?.Config?.outputAudioTranscription).toBeDefined();
        expect(model.LastConnectArgs?.Config?.realtimeInputConfig?.automaticActivityDetection?.disabled).toBe(true);
        expect(session.Capabilities?.SupportsSilentAudioMode).toBe(true);
        expect(session.Capabilities?.SupportsTextOnlyOutput).toBe(false);
        await session.Close();
    });

    it('keeps automatic activity detection enabled when ListenOnly.TurnCadence is vad-silent', async () => {
        const model = new CaptureGeminiRealtime('test-key');
        const session = await model.StartSession({
            Model: 'gemini-2.5-flash-native-audio-preview-12-2025',
            OutputMode: 'listen-only',
            ListenOnly: { TurnCadence: 'vad-silent' },
        });

        expect(model.LastConnectArgs?.Config?.responseModalities).toEqual([Modality.AUDIO]);
        expect(model.LastConnectArgs?.Config?.realtimeInputConfig?.automaticActivityDetection?.disabled).not.toBe(true);
        await session.Close();
    });

    it('declares SupportsTrueTextOnlyOutput = false in static DriverFacts so auto-selection prefers text-only drivers in listen-only mode', () => {
        expect(GeminiRealtime.DriverFacts.SupportsTrueTextOnlyOutput).toBe(false);
    });
});
