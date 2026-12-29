/**
 * @module @memberjunction/messaging-adapters
 * @description Changes the progress message of an agent run, at most once per interval.
 */

import { LogError } from '@memberjunction/core';

/** Settings of a {@link StreamingMessageUpdater}. */
export interface StreamingMessageUpdaterOptions {
    /** The least time between two changes of the message, in milliseconds. */
    IntervalMs: number;
    /** The progress message, or `null` to send a new message at the first update. */
    MessageId: string | null;
    /** When the message was last sent or changed, in milliseconds since the epoch. */
    LastUpdateTime: number;
    /** Sends a new message (`messageId` is `null`) or changes the message, and gives its ID. */
    Send: (content: string, messageId: string | null) => Promise<string>;
}

/**
 * Changes the progress message of an agent run, at most once per interval.
 *
 * Content that comes before the interval ends waits, and newer content replaces it, so the newest
 * status is shown when the interval ends. Changes are sent one at a time, in order.
 */
export class StreamingMessageUpdater {
    private messageId: string | null;
    private lastUpdateTime: number;
    private waitingContent: string | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private sending: Promise<void> = Promise.resolve();
    private closed = false;

    constructor(private readonly options: StreamingMessageUpdaterOptions) {
        this.messageId = options.MessageId;
        this.lastUpdateTime = options.LastUpdateTime;
    }

    /** The progress message, or `null` when no message was sent. */
    public get MessageId(): string | null {
        return this.messageId;
    }

    /** Shows the content now, or when the interval ends. Does nothing after {@link Close}. */
    public Update(content: string): void {
        if (this.closed) {
            return;
        }
        this.waitingContent = content;
        const wait = this.lastUpdateTime + this.options.IntervalMs - Date.now();
        if (wait <= 0) {
            this.sendWaitingContent();
        } else if (!this.timer) {
            this.timer = setTimeout(() => {
                this.timer = null;
                this.sendWaitingContent();
            }, wait);
        }
    }

    /**
     * Stops all later changes, drops content that waits, and waits for the change that is being sent.
     * Call this before the final reply replaces the progress message.
     *
     * @returns The progress message, or `null` when no message was sent.
     */
    public async Close(): Promise<string | null> {
        this.closed = true;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.waitingContent = null;
        await this.sending;
        return this.messageId;
    }

    private sendWaitingContent(): void {
        if (this.closed || this.waitingContent == null) {
            return;
        }
        const content = this.waitingContent;
        this.waitingContent = null;
        this.lastUpdateTime = Date.now();
        this.sending = this.sending.then(() => this.send(content));
    }

    private async send(content: string): Promise<void> {
        if (this.closed) {
            return;
        }
        try {
            this.messageId = await this.options.Send(content, this.messageId);
        } catch (error) {
            LogError('Progress message update failed:', undefined, error);
        }
    }
}
