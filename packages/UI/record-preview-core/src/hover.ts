export interface RecordPreviewHoverRequest {
    SourceID: string;
    HoverDelayMs?: number;
}

export interface RecordPreviewHoverOptions<T extends RecordPreviewHoverRequest> {
    OnOpen: (request: T) => void;
    OnClose: () => void;
    IsLocked?: () => boolean;
    HoverDelayMs?: number;
    CloseDelayMs?: number;
}

/** One pending trigger and one visible card, shared across all links in a host. */
export class RecordPreviewHoverIntentMachine<T extends RecordPreviewHoverRequest = RecordPreviewHoverRequest> {
    private active: string | null = null;
    private pending: string | null = null;
    private openTimer?: ReturnType<typeof setTimeout>;
    private closeTimer?: ReturnType<typeof setTimeout>;
    private destroyed = false;

    constructor(private readonly options: RecordPreviewHoverOptions<T>) {}

    public get ActiveSourceID(): string | null {
        return this.active ?? this.pending;
    }

    public RequestOpen(request: T): void {
        if (this.destroyed || this.options.IsLocked?.()) return;
        this.CancelClose();
        this.CancelOpen();
        this.pending = request.SourceID;
        const open = () => {
            this.CancelOpen();
            if (this.destroyed || this.options.IsLocked?.()) return;
            this.active = request.SourceID;
            this.options.OnOpen(request);
        };
        const delay = request.HoverDelayMs ?? this.options.HoverDelayMs ?? 260;
        if (delay <= 0) open();
        else this.openTimer = setTimeout(open, delay);
    }

    public RequestClose(sourceID?: string, delayMs = this.options.CloseDelayMs ?? 180): void {
        if (this.destroyed) return;
        if (sourceID && sourceID !== this.pending && sourceID !== this.active) return;
        if (!sourceID || this.pending === sourceID) this.CancelOpen();
        if (!this.active || this.pending || this.options.IsLocked?.()) return;
        this.CancelClose();
        const close = () => {
            this.CancelClose();
            if (!this.options.IsLocked?.()) this.CloseImmediately();
        };
        if (delayMs <= 0) close();
        else this.closeTimer = setTimeout(close, delayMs);
    }

    public CancelOpen(): void {
        clearTimeout(this.openTimer);
        this.openTimer = undefined;
        this.pending = null;
    }

    public CancelClose(): void {
        clearTimeout(this.closeTimer);
        this.closeTimer = undefined;
    }

    public CloseImmediately(sourceID?: string): void {
        if (this.destroyed) return;
        if (!sourceID || this.pending === sourceID) this.CancelOpen();
        if (!this.active || (sourceID && sourceID !== this.active)) return;
        this.CancelClose();
        this.active = null;
        this.options.OnClose();
    }

    public Destroy(): void {
        this.destroyed = true;
        this.CancelOpen();
        this.CancelClose();
        this.active = null;
    }
}
