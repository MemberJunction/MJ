/** Standard 44-byte canonical PCM16 WAV header size. */
const WAV_HEADER_BYTES = 44;
/** Minimum RIFF container header size (`'RIFF'` + 4-byte size + `'WAVE'`). */
const RIFF_HEADER_BYTES = 12;
/** RIFF subchunk header size (4-byte chunk ID + 4-byte unsigned little-endian payload size). */
const RIFF_CHUNK_HEADER_BYTES = 8;
/** Minimum `'fmt '` subchunk payload length containing AudioFormat through BitsPerSample. */
const WAV_FMT_MIN_BYTES = 16;
/** WAV `fmt ` AudioFormat tag for uncompressed linear PCM. */
const WAV_AUDIO_FORMAT_PCM = 1;
/** WAV `fmt ` BitsPerSample for 16-bit signed little-endian PCM. */
const WAV_BITS_PER_SAMPLE_PCM16 = 16;

/** Target STT upload sample rate (16 kHz mono PCM16 cuts size 3x from 48 kHz while preserving speech fidelity). */
export const STT_TARGET_SAMPLE_RATE = 16_000;
/** Maximum bytes per STT upload window (20 MiB — leaves safe multipart headroom under OpenAI's 25 MiB hard ceiling). */
export const DEFAULT_STT_WINDOW_MAX_BYTES = 20 * 1024 * 1024;
/** Default PCM16 peak sample amplitude threshold below which a track is treated as silent (128 / 32768 ≈ -48 dBFS). */
export const DEFAULT_SILENCE_PEAK_THRESHOLD = 128;
/** Default PCM16 RMS sample amplitude threshold below which a track is treated as silent (32 / 32768 ≈ -60 dBFS). */
export const DEFAULT_SILENCE_RMS_THRESHOLD = 32;

/** One WAV window ready for upload to a provider capped at `maxWindowBytes`, with its exact start offset in ms. */
export interface SplitWavWindow {
    WavBytes: Buffer;
    StartOffsetMs: number;
    DurationMs: number;
}

/**
 * Inspects a PCM16 RIFF/WAVE buffer by walking RIFF subchunks (`fmt ` and `data`) with 2-byte
 * word alignment and returns `true` when the buffer is empty or is a verified PCM16 WAV whose
 * `data` chunk has zero samples or falls below both peak amplitude and RMS silence thresholds.
 *
 * Fails open (`false`) for any non-empty buffer that is NOT a recognized PCM16 RIFF/WAVE
 * container (e.g. WebM/Opus, Ogg/Opus, MP3, RIFF non-WAVE, float32 WAV, 8-bit WAV, or missing
 * `fmt `/`data` chunks) so unrecognized audio formats are never silently dropped before STT.
 */
export function IsSilentPcm16Wav(
    wav: Buffer,
    options?: { PeakThreshold?: number; RmsThreshold?: number }
): boolean {
    if (!wav || wav.byteLength === 0) {
        return true;
    }
    if (
        wav.byteLength < RIFF_HEADER_BYTES ||
        wav.toString('ascii', 0, 4) !== 'RIFF' ||
        wav.toString('ascii', 8, 12) !== 'WAVE'
    ) {
        return false;
    }

    let fmtValidPcm16 = false;
    let dataStart = -1;
    let dataEnd = -1;
    let offset = RIFF_HEADER_BYTES;

    while (offset + RIFF_CHUNK_HEADER_BYTES <= wav.byteLength) {
        const chunkId = wav.toString('ascii', offset, offset + 4);
        const chunkSize = wav.readUInt32LE(offset + 4);
        const chunkDataStart = offset + RIFF_CHUNK_HEADER_BYTES;

        if (chunkId === 'fmt ') {
            if (chunkSize < WAV_FMT_MIN_BYTES || chunkDataStart + WAV_FMT_MIN_BYTES > wav.byteLength) {
                return false;
            }
            const audioFormat = wav.readUInt16LE(chunkDataStart);
            const bitsPerSample = wav.readUInt16LE(chunkDataStart + 14);
            if (audioFormat !== WAV_AUDIO_FORMAT_PCM || bitsPerSample !== WAV_BITS_PER_SAMPLE_PCM16) {
                return false;
            }
            fmtValidPcm16 = true;
        } else if (chunkId === 'data') {
            dataStart = chunkDataStart;
            dataEnd = Math.min(chunkDataStart + chunkSize, wav.byteLength);
        }

        const paddedSize = chunkSize + (chunkSize % 2);
        const nextOffset = chunkDataStart + paddedSize;
        if (nextOffset <= offset) {
            break;
        }
        offset = nextOffset;
    }

    if (!fmtValidPcm16 || dataStart < 0 || dataEnd < dataStart) {
        return false;
    }

    const totalSamples = Math.floor((dataEnd - dataStart) / 2);
    if (totalSamples <= 0) {
        return true;
    }

    const peakThreshold = options?.PeakThreshold ?? DEFAULT_SILENCE_PEAK_THRESHOLD;
    const rmsThreshold = options?.RmsThreshold ?? DEFAULT_SILENCE_RMS_THRESHOLD;

    let peak = 0;
    let sumSquares = 0;
    for (let i = 0; i < totalSamples; i++) {
        const sample = wav.readInt16LE(dataStart + i * 2);
        const abs = sample < 0 ? -sample : sample;
        if (abs > peak) {
            peak = abs;
        }
        sumSquares += sample * sample;
    }
    const rms = Math.sqrt(sumSquares / totalSamples);
    return peak < peakThreshold && rms < rmsThreshold;
}

/**
 * Downsamples a canonical mono PCM16 WAV (e.g. 48 kHz -> 16 kHz when integer divisible) and splits
 * it into consecutive PCM16 WAV windows each strictly `<= maxWindowBytes` (default 20 MiB) so
 * multi-hour meetings never fail OpenAI's 25 MiB upload ceiling.
 */
export function SplitPcm16WavIntoWindows(
    wav: Buffer,
    maxWindowBytes: number = DEFAULT_STT_WINDOW_MAX_BYTES,
    targetSampleRate: number = STT_TARGET_SAMPLE_RATE
): SplitWavWindow[] {
    if (wav.byteLength <= WAV_HEADER_BYTES || wav.toString('ascii', 0, 4) !== 'RIFF') {
        return [{ WavBytes: wav, StartOffsetMs: 0, DurationMs: 0 }];
    }

    const sourceSampleRate = wav.readUInt32LE(24) || 48_000;
    const pcmByteLen = Math.max(0, wav.byteLength - WAV_HEADER_BYTES);
    const totalSourceSamples = Math.floor(pcmByteLen / 2);

    // Integer decimation (e.g. 48000 -> 16000 is factor 3) keeps timing sample-exact
    const decimation =
        targetSampleRate > 0 && sourceSampleRate > targetSampleRate && sourceSampleRate % targetSampleRate === 0
            ? sourceSampleRate / targetSampleRate
            : 1;
    const outRate = Math.floor(sourceSampleRate / decimation);
    const totalOutSamples = Math.floor(totalSourceSamples / decimation);
    if (totalOutSamples === 0) {
        return [{ WavBytes: wav, StartOffsetMs: 0, DurationMs: 0 }];
    }

    const maxDataBytesPerWindow = Math.max(2, maxWindowBytes - WAV_HEADER_BYTES);
    const maxSamplesPerWindow = Math.max(1, Math.floor(maxDataBytesPerWindow / 2));

    const windows: SplitWavWindow[] = [];
    for (let startOut = 0; startOut < totalOutSamples; startOut += maxSamplesPerWindow) {
        const count = Math.min(maxSamplesPerWindow, totalOutSamples - startOut);
        const dataBytes = count * 2;
        const outBuf = Buffer.alloc(WAV_HEADER_BYTES + dataBytes);
        writeMonoPcm16Header(outBuf, outRate, dataBytes);
        for (let i = 0; i < count; i++) {
            const srcIdx = (startOut + i) * decimation;
            let sampleSum = 0;
            for (let k = 0; k < decimation; k++) {
                sampleSum += wav.readInt16LE(WAV_HEADER_BYTES + (srcIdx + k) * 2);
            }
            const avg = Math.max(-32768, Math.min(32767, Math.round(sampleSum / decimation)));
            outBuf.writeInt16LE(avg, WAV_HEADER_BYTES + i * 2);
        }
        windows.push({
            WavBytes: outBuf,
            StartOffsetMs: Math.round((startOut / outRate) * 1000),
            DurationMs: Math.round((count / outRate) * 1000),
        });
    }
    return windows;
}

/**
 * Mixes two or more canonical mono PCM16 WAV tracks (e.g. `Mic` + `System`) into a single mono
 * PCM16 WAV (clamped sum) so retained audio preserves BOTH the local owner and remote participants.
 */
export function MixPcm16Wavs(wavs: ReadonlyArray<Buffer>): Buffer {
    const valid = wavs.filter((w) => w.byteLength > WAV_HEADER_BYTES && w.toString('ascii', 0, 4) === 'RIFF');
    if (valid.length === 0) {
        return wavs[0] ?? Buffer.alloc(0);
    }
    if (valid.length === 1) {
        return valid[0];
    }
    const sampleRate = valid[0].readUInt32LE(24) || 48_000;
    const maxSamples = Math.max(...valid.map((w) => Math.floor((w.byteLength - WAV_HEADER_BYTES) / 2)));
    const dataBytes = maxSamples * 2;
    const out = Buffer.alloc(WAV_HEADER_BYTES + dataBytes);
    writeMonoPcm16Header(out, sampleRate, dataBytes);
    for (let i = 0; i < maxSamples; i++) {
        let sum = 0;
        for (const w of valid) {
            const offset = WAV_HEADER_BYTES + i * 2;
            if (offset + 2 <= w.byteLength) {
                sum += w.readInt16LE(offset);
            }
        }
        const clamped = Math.max(-32768, Math.min(32767, sum));
        out.writeInt16LE(clamped, WAV_HEADER_BYTES + i * 2);
    }
    return out;
}

function writeMonoPcm16Header(buf: Buffer, sampleRate: number, dataBytes: number): void {
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(36 + dataBytes, 4);
    buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii');
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36, 'ascii');
    buf.writeUInt32LE(dataBytes, 40);
}
