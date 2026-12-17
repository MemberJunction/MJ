/**
 * D55: recording the fingerprint of an approved item that has none.
 *
 * Queries, components, user views and dashboards approved before fingerprints existed (and every
 * approved item a migration seeds) carry no `ApprovedFingerprint`. The Canon member adapters treat
 * such an item as approved and flag the evaluation with `FingerprintNotRecorded`. The first time the
 * server evaluates it, the server records the fingerprint of the definition as it stands then, marked
 * as recorded after the fact; from then on an edit makes the item stale as D20 says.
 *
 * Evaluation is shared code, so the write is a plug-in: the server registers a
 * {@link BaseCanonFingerprintRecorder} subclass (in `@memberjunction/core-entities-server`), and a
 * process with none registered (a browser client) records nothing. The adapters stay pure.
 */
import { LogError, type IMetadataProvider } from '@memberjunction/core';
import { BaseSingleton, MJGlobal, NormalizeUUID } from '@memberjunction/global';
import type { CanonMemberEvaluation } from './BaseCanonMemberAdapter';

/** The item whose fingerprint the server should record. */
export interface CanonFingerprintRecordRequest {
    /** One of the fingerprinted entities: `MJ: Queries`, `MJ: Components`, `MJ: User Views`, `MJ: Dashboards`. */
    EntityName: string;
    RecordID: string;
    /** The provider the evaluation ran against; the recorder may use it to load the record. */
    Provider?: IMetadataProvider;
    /**
     * True when a caller is waiting for this recording (the run gate, Finding 78). A foreground
     * recording never queues behind background ones; the recorder's limit on concurrent writes applies
     * to background recordings only.
     */
    Foreground?: boolean;
}

/**
 * Writes the fingerprint of an approved item that has none. The server registers the one subclass;
 * it loads the record as the server and writes through the entity's server class, which recomputes
 * the fingerprint from the stored definition and never trusts a value passed in.
 */
export abstract class BaseCanonFingerprintRecorder {
    /**
     * Records the fingerprint when the stored item is still Approved with none on record.
     * @returns true when a fingerprint was written
     */
    public abstract RecordMissingFingerprint(request: CanonFingerprintRecordRequest): Promise<boolean>;

    /**
     * A caller now waits for the recording of `entityName`/`recordId`, which was started in the
     * background and may still be queued: start it now, outside the background queue (Finding 78).
     * The default does nothing (a recorder with no queue).
     */
    public Prioritize(_entityName: string, _recordId: string): void {
        // A recorder without a queue has nothing to move.
    }
}

/**
 * Starts the recording for evaluations flagged `FingerprintNotRecorded`, at most once at a time per
 * item in this process. Recording never changes an evaluation: the item is Approved whether or not
 * the write succeeds, and a failed write is tried again the next time the item is evaluated.
 */
export class CanonFingerprintRecording extends BaseSingleton<CanonFingerprintRecording> {
    private readonly inFlight = new Map<string, Promise<boolean>>();
    private readonly recorded = new Set<string>();
    private recorder: BaseCanonFingerprintRecorder | null | undefined = undefined;

    protected constructor() {
        super();
    }

    public static get Instance(): CanonFingerprintRecording {
        return super.getInstance<CanonFingerprintRecording>();
    }

    /**
     * Starts recording the fingerprint of `entityName`/`recordId` when `evaluation` says none is on
     * record. Returns at once; {@link WhenIdle} waits for the writes started so far.
     */
    public RequestIfNeeded(
        evaluation: CanonMemberEvaluation | null | undefined,
        entityName: string,
        recordId: string | null | undefined,
        provider?: IMetadataProvider,
    ): void {
        if (!evaluation?.FingerprintNotRecorded) {
            return;
        }
        void this.startWrite(entityName, recordId, provider);
    }

    /**
     * D55 / Finding 63: triggers server-side fingerprint recording for `entityName`/`recordId` and
     * awaits completion, returning `true` when the fingerprint was recorded (or already recorded in
     * this process) and `false` when no recorder is available or the write did not succeed.
     */
    public async RecordMissingFingerprintAsync(
        entityName: string,
        recordId: string | null | undefined,
        provider?: IMetadataProvider,
        options: { Foreground?: boolean } = {},
    ): Promise<boolean> {
        const trimmedId = recordId?.trim();
        if (!trimmedId) {
            return false;
        }
        const key = this.cacheKey(entityName, trimmedId);
        if (this.recorded.has(key)) {
            return true;
        }
        const inFlight = this.inFlight.get(key);
        if (inFlight) {
            // A background recording of the same item may still be queued: a waiting caller moves it to the front.
            if (options.Foreground) {
                this.resolveRecorder()?.Prioritize(entityName, trimmedId);
            }
            return inFlight;
        }
        const write = this.startWrite(entityName, trimmedId, provider, options.Foreground === true);
        return write ? write : false;
    }

    /** Waits for every recording started so far. */
    public async WhenIdle(): Promise<void> {
        while (this.inFlight.size > 0) {
            await Promise.all(Array.from(this.inFlight.values()));
        }
    }

    /** Forgets which items were recorded in this process, so the next evaluation checks again. */
    public Reset(): void {
        this.recorded.clear();
        this.recorder = undefined;
    }

    private cacheKey(entityName: string, recordId: string): string {
        return `${entityName.trim().toLowerCase()}|${NormalizeUUID(recordId)}`;
    }

    private startWrite(
        entityName: string,
        recordId: string | null | undefined,
        provider?: IMetadataProvider,
        foreground = false,
    ): Promise<boolean> | null {
        const trimmedId = recordId?.trim();
        if (!trimmedId) {
            return null;
        }
        const key = this.cacheKey(entityName, trimmedId);
        if (this.inFlight.has(key) || this.recorded.has(key)) {
            return null;
        }
        const recorder = this.resolveRecorder();
        if (!recorder) {
            return null;
        }
        const write = recorder
            .RecordMissingFingerprint({ EntityName: entityName, RecordID: trimmedId, Provider: provider, Foreground: foreground })
            .then((written) => {
                if (written) {
                    this.recorded.add(key);
                }
                return written;
            })
            .catch((error: unknown) => {
                const message = error instanceof Error ? error.message : String(error);
                LogError(`Canon: recording the fingerprint of ${entityName} ${recordId} failed; it stays approved and is tried again: ${message}`);
                return false;
            })
            .finally(() => {
                this.inFlight.delete(key);
            });
        this.inFlight.set(key, write);
        return write;
    }

    private resolveRecorder(): BaseCanonFingerprintRecorder | null {
        if (!this.recorder) {
            const result = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseCanonFingerprintRecorder>(BaseCanonFingerprintRecorder);
            if (result.Resolved && result.Instance) {
                this.recorder = result.Instance;
            }
        }
        return this.recorder ?? null;
    }
}
