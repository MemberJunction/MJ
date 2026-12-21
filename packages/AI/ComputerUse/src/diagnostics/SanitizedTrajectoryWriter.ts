/**
 * @fileoverview Isomorphic sanitized `traj.jsonl` diagnostic writer.
 *
 * Enforces closed-schema event projection via {@link ProjectSafeTrajectoryEvent},
 * configurable byte limits, ephemeral mode (disables all sink writes), and non-throwing
 * sink error reporting so diagnostic failures never repeat or block an effect.
 *
 * Supply a host-specific {@link TrajectoryLineSink} (e.g. Node `appendFileSync` wrapper
 * from `@memberjunction/computer-use-engine` or an in-memory buffer in browsers).
 *
 * @module @memberjunction/computer-use
 */

import type { TrajectoryEvent } from '../contracts/index.js';
import { ProjectSafeTrajectoryEvent } from '../controls/SafeEventProjector.js';

/** Default maximum byte cap for a single sanitized `traj.jsonl` diagnostic stream (2 MiB). */
export const DEFAULT_TRAJECTORY_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB default retention bound per sanitized traj.jsonl stream

/** Host-provided line sink receiving sanitized JSONL lines (newline-terminated). */
export interface TrajectoryLineSink {
    AppendLine(line: string): void;
}

/** Options configuring {@link SanitizedTrajectoryWriter}. */
export interface SanitizedTrajectoryWriterOptions {
    /** Destination sink for sanitized JSONL lines. Omit to accumulate in-memory only via {@link GetBufferedLines}. */
    readonly Sink?: TrajectoryLineSink;
    readonly MaxBytes?: number;
    readonly EphemeralMode?: boolean;
    readonly OnSinkError?: (reasonCode: string) => void;
}

/** Isomorphic JSONL writer persisting strictly sanitized {@link TrajectoryEvent} lines. */
export class SanitizedTrajectoryWriter {
    private readonly sink?: TrajectoryLineSink;
    private readonly maxBytes: number;
    private readonly ephemeralMode: boolean;
    private readonly onSinkError?: (reasonCode: string) => void;
    private readonly bufferedLines: string[] = [];
    private bytesWritten = 0;

    public constructor(options: SanitizedTrajectoryWriterOptions = {}) {
        this.sink = options.Sink;
        this.maxBytes =
            typeof options.MaxBytes === 'number' && Number.isFinite(options.MaxBytes) && options.MaxBytes > 0
                ? Math.floor(options.MaxBytes)
                : DEFAULT_TRAJECTORY_MAX_BYTES;
        this.ephemeralMode = options.EphemeralMode === true;
        this.onSinkError = options.OnSinkError;
    }

    /** Total sanitized UTF-8 bytes written during this writer instance lifetime. */
    public get BytesWritten(): number {
        return this.bytesWritten;
    }

    /** Returns sanitized JSONL lines buffered in memory when no external sink was supplied. */
    public GetBufferedLines(): readonly string[] {
        return [...this.bufferedLines];
    }

    /** Projects and writes one closed-schema JSONL line, honoring ephemeral mode and byte budget. */
    public Write(event: TrajectoryEvent): boolean {
        if (this.ephemeralMode) {
            return false;
        }
        const safeEvent = ProjectSafeTrajectoryEvent(event);
        const line = `${JSON.stringify(safeEvent)}\n`;
        const byteLen = utf8ByteLength(line);
        if (this.bytesWritten + byteLen > this.maxBytes) {
            this.onSinkError?.('trajectory_byte_limit_exceeded');
            return false;
        }
        try {
            if (this.sink) {
                this.sink.AppendLine(line);
            } else {
                this.bufferedLines.push(line);
            }
            this.bytesWritten += byteLen;
            return true;
        } catch {
            this.onSinkError?.('trajectory_write_failed');
            return false;
        }
    }
}

function utf8ByteLength(value: string): number {
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(value).byteLength;
    }
    return value.length;
}
