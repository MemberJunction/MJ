import { describe, it, expect, vi } from 'vitest';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
    };
});
vi.mock('@memberjunction/ai', async () => {
    const { BaseModel } = await import('../../../../Core/src/generic/baseModel');
    const baseRealtime = await import('../../../../Core/src/generic/baseRealtime');
    const realtimeMemory = await import('../../../../Core/src/generic/realtimeConversationMemory');
    const realtimeConnectionSetup = await import('../../../../Core/src/generic/realtimeConnectionSetup');
    const RealtimeDiagLog = () => { /* no-op in tests */ };
    const { IsTranscriptContinuation } = await import('../../../../Core/src/generic/transcriptContinuation');
    const { ResolveResponseDoneUsage, MapRealtimeUsageModalityDetail } = await import('../../../../Core/src/generic/realtimeUsage');
    const { NormalizeTurnDetectionSettings } = await import('../../../../Core/src/generic/turnDetectionSettings');
    const { RealtimeDroppedInputReporter } = await import('../../../../Core/src/generic/realtimeDroppedInputReporter');
    return {
        BaseModel,
        ...baseRealtime,
        ...realtimeMemory,
        ...realtimeConnectionSetup,
        RealtimeDiagLog,
        IsTranscriptContinuation,
        ResolveResponseDoneUsage,
        MapRealtimeUsageModalityDetail,
        NormalizeTurnDetectionSettings,
        RealtimeDroppedInputReporter,
    };
});
vi.mock('openai/realtime/websocket', () => ({ OpenAIRealtimeWebSocket: vi.fn() }));
vi.mock('openai', () => ({
    OpenAI: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
        return this;
    }),
}));

import {
    BuildSessionPayload,
    ExtractRealtimeFeatures,
    OpenAIRealtime,
    OPENAI_REALTIME_PROFILE,
    type IOpenAIRealtimeConnection,
} from '../models/openAIRealtime.js';
import type { RealtimeTranscript } from '@memberjunction/ai';
import type { RealtimeClientEvent, RealtimeServerEvent } from 'openai/resources/realtime/realtime';
import type { OpenAIRealtimeError } from 'openai/realtime/index';

class FakeOpenAIConnection implements IOpenAIRealtimeConnection {
    public readonly Sent: RealtimeClientEvent[] = [];
    public Closed = false;
    private readonly handlers: Record<string, Array<(arg: unknown) => void>> = {};

    public on(event: 'event', listener: (event: RealtimeServerEvent) => void): void;
    public on(event: 'error', listener: (error: OpenAIRealtimeError) => void): void;
    public on(event: string, listener: (arg: unknown) => void): void {
        if (!this.handlers[event]) {
            this.handlers[event] = [];
        }
        this.handlers[event].push(listener);
    }

    public off(event: string, listener: (arg: unknown) => void): void {
        if (!this.handlers[event]) {
            return;
        }
        this.handlers[event] = this.handlers[event].filter((h) => h !== listener);
    }

    public send(event: RealtimeClientEvent): void {
        this.Sent.push(event);
    }

    public close(): void {
        this.Closed = true;
    }

    public EmitEvent(event: Record<string, unknown>): void {
        for (const h of this.handlers['event'] ?? []) {
            h(event);
        }
    }
}

class TestOpenAIRealtime extends OpenAIRealtime {
    public readonly FakeConnection = new FakeOpenAIConnection();
    protected override createConnection(_model: string): IOpenAIRealtimeConnection {
        return this.FakeConnection;
    }
}

describe('OpenAIRealtime listen-only modality and wire helpers', () => {
    it('declares SupportsTrueTextOnlyOutput in static DriverFacts', () => {
        expect(OpenAIRealtime.DriverFacts.SupportsTrueTextOnlyOutput).toBe(true);
    });

    it('builds listen-only payload with text-only output_modalities, omitted audio.output, active transcription, and cadence-driven create_response', () => {
        const features = ExtractRealtimeFeatures(OPENAI_REALTIME_PROFILE, { voice: 'alloy' });

        // Default listen-only (transcript-cadence) disables auto-response and omits audio.output
        const payload = BuildSessionPayload(OPENAI_REALTIME_PROFILE, features, 'System instructions', 'listen-only');
        expect(payload.output_modalities).toEqual(['text']);
        expect(payload.audio?.output).toBeUndefined();
        expect(payload.audio?.input?.transcription).toBeDefined();
        expect(payload.audio?.input?.turn_detection?.create_response).toBe(false);

        // Explicit manual cadence also disables auto-response
        const manualPayload = BuildSessionPayload(OPENAI_REALTIME_PROFILE, features, undefined, 'listen-only', {
            TurnCadence: 'manual',
        });
        expect(manualPayload.output_modalities).toEqual(['text']);
        expect(manualPayload.audio?.output).toBeUndefined();
        expect(manualPayload.audio?.input?.turn_detection?.create_response).toBe(false);

        // vad-silent does NOT suppress auto-response (create_response is not false) while keeping output_modalities=['text']
        const vadPayload = BuildSessionPayload(OPENAI_REALTIME_PROFILE, features, undefined, 'listen-only', {
            TurnCadence: 'vad-silent',
        });
        expect(vadPayload.output_modalities).toEqual(['text']);
        expect(vadPayload.audio?.output).toBeUndefined();
        expect(vadPayload.audio?.input?.turn_detection?.create_response).not.toBe(false);
    });

    it('surfaces response.output_text.* and beta response.text.* transcripts and sends conversation.item.delete', async () => {
        const model = new TestOpenAIRealtime('test-key');
        const session = await model.StartSession({
            Model: 'gpt-realtime',
            OutputMode: 'listen-only',
        });

        expect(session.Capabilities?.SupportsTextOnlyOutput).toBe(true);
        expect(session.Capabilities?.SupportsSilentAudioMode).toBe(true);

        const transcripts: RealtimeTranscript[] = [];
        session.OnTranscript((t) => transcripts.push(t));

        model.FakeConnection.EmitEvent({ type: 'response.output_text.delta', delta: 'Account ' });
        model.FakeConnection.EmitEvent({ type: 'response.output_text.done', text: 'Account summary ready.' });
        model.FakeConnection.EmitEvent({ type: 'response.text.delta', delta: 'Beta ' });
        model.FakeConnection.EmitEvent({ type: 'response.text.done', text: 'Beta summary ready.' });

        expect(transcripts).toEqual([
            { Role: 'assistant', Text: 'Account ', IsFinal: false, ReplacesPrevious: false },
            { Role: 'assistant', Text: 'Account summary ready.', IsFinal: true, ReplacesPrevious: false },
            { Role: 'assistant', Text: 'Beta ', IsFinal: false, ReplacesPrevious: false },
            { Role: 'assistant', Text: 'Beta summary ready.', IsFinal: true, ReplacesPrevious: false },
        ]);

        const deleted = session.DeleteConversationItem?.('item_abc123');
        expect(deleted).toBe(true);
        const deleteEvent = model.FakeConnection.Sent.find(
            (e) => (e as { type?: string }).type === 'conversation.item.delete',
        ) as { type: string; item_id: string } | undefined;
        expect(deleteEvent).toEqual({ type: 'conversation.item.delete', item_id: 'item_abc123' });

        await session.Close();
    });
});
