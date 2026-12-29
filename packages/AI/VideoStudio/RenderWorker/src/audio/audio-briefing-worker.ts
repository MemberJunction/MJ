/**
 * Dedicated Node `worker_threads` entrypoint for {@link RenderStandaloneAudioBriefing}
 * so multi-minute PCM mixing and FFmpeg orchestration never block the host API event loop (H7).
 */
import { parentPort, workerData } from 'node:worker_threads';
import { CreateFfmpegRunner } from './ffmpeg-audio.js';
import { RenderStandaloneAudioBriefing, type StandaloneAudioBriefingParams } from './audio-briefing-pipeline.js';

interface AudioBriefingWorkerData {
    FfmpegPath: string;
    FfmpegTimeoutMs?: number;
    Params: Omit<StandaloneAudioBriefingParams, 'Ffmpeg'>;
}

async function run(): Promise<void> {
    if (!parentPort) {
        throw new Error('audio-briefing-worker must be executed inside a worker_threads Worker.');
    }
    const port = parentPort;
    const data = workerData as AudioBriefingWorkerData;
    const controller = new AbortController();
    const onMessage = (msg: unknown): void => {
        if (msg && typeof msg === 'object' && (msg as { type?: string }).type === 'abort') {
            controller.abort();
        }
    };
    port.on('message', onMessage);
    try {
        const result = await RenderStandaloneAudioBriefing(
            {
                ...data.Params,
                Ffmpeg: CreateFfmpegRunner(data.FfmpegPath, {
                    TimeoutMs: data.FfmpegTimeoutMs,
                    MaxDurationSeconds: data.Params.MaxDurationSeconds,
                }),
            },
            controller.signal,
        );
        port.postMessage({ ok: true, result });
    } catch (err) {
        port.postMessage({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
        });
    } finally {
        // Pass2-H3: remove listener and close port so the worker thread exits immediately.
        port.off('message', onMessage);
        port.close();
    }
}

void run();
