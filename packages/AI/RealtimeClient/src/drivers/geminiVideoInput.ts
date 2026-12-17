import type { JSONValue, RealtimeTrackDescriptor } from '@memberjunction/ai';
import { FrameSampler } from '../media/frameSampler';
import { DEFAULT_INBOUND_VIDEO_RATE } from '../media/videoPacing';
import { VideoSourceArbiter, type IVideoFrameSink } from '../media/videoSourceArbiter';

/** Both Gemini transports sample the Connect camera through the same arbiter as MJ screen shares. */
export function StartGeminiCamera(sink: IVideoFrameSink, stream: MediaStream, maxDimension?: number): () => void {
    const sourceID = 'connect-camera';
    const arbiter = VideoSourceArbiter.ForSink(sink);
    arbiter.RegisterSource({ SourceID: sourceID, Label: 'Camera', Kind: 'camera' });
    const sampler = new FrameSampler(stream, {
        Rate: sink.InboundVideoRate ?? DEFAULT_INBOUND_VIDEO_RATE,
        ...(maxDimension ? { MaxDimension: maxDimension } : {}),
        OnFrame: (frame) => arbiter.PushFrame(sourceID, frame.Data, frame.MimeType),
    });
    sampler.Start();
    return () => {
        sampler.Stop();
        arbiter.UnregisterSource(sourceID);
    };
}

/** The tracks the runtime asks the session for (`requestedTracks`); `undefined` when it sent no list. */
export function ReadGeminiRequestedTracks(raw: JSONValue | undefined): readonly RealtimeTrackDescriptor[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const list: RealtimeTrackDescriptor[] = [];
    for (const item of raw) {
        if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
            const modality = typeof item['Modality'] === 'string' ? item['Modality'] : undefined;
            const direction = item['Direction'];
            if (modality && (direction === 'inbound' || direction === 'outbound')) {
                list.push({
                    Modality: modality,
                    Direction: direction,
                    Encoding: typeof item['Encoding'] === 'string' ? item['Encoding'] : undefined,
                    Rate: typeof item['Rate'] === 'number' ? item['Rate'] : undefined,
                    RequiresConsent:
                        typeof item['RequiresConsent'] === 'boolean' ? item['RequiresConsent'] : undefined,
                    SourceID: typeof item['SourceID'] === 'string' ? item['SourceID'] : undefined,
                    Label: typeof item['Label'] === 'string' ? item['Label'] : undefined,
                });
            }
        }
    }
    return list;
}
