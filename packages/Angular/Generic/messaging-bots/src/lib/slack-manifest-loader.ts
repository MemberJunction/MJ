import type { MessagingBotsGetSlackManifestInput, MessagingBotsGetSlackManifestOutput } from '@memberjunction/core-entities';
import type { SlackManifestResult } from './bot-actions';
import { SlackManifestInput, type MessagingBotFormValues } from './messaging-bot-form';
import { SlackAppTextsValid } from './publish-steps';

/** The pause after the last edit before the loader asks the server for a new manifest. */
export const SLACK_MANIFEST_FETCH_DELAY_MS = 400; // 400 ms: one request after the user stops typing

/** Asks the server for the Slack manifest of the given input. */
export type SlackManifestFetch = (input: MessagingBotsGetSlackManifestInput) => Promise<SlackManifestResult>;

/** The last answer of the server, for the inputs of `Key`. */
interface SlackManifestAnswer {
    Key: string;
    Result: SlackManifestResult;
}

/**
 * Gets the Slack manifest of the form values before the user needs it, so **Create in Slack** can be a
 * plain link and **Copy manifest** can write the JSON in the click handler. A manifest counts only for
 * the values it was made from. The newest request wins.
 */
export class SlackManifestLoader {
    private answer: SlackManifestAnswer | null = null;
    private pendingKey: string | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;

    /**
     * @param fetch asks the server for a manifest.
     * @param changed runs after an answer arrives.
     */
    constructor(
        private readonly fetch: SlackManifestFetch,
        private readonly changed: () => void,
    ) {}

    /** The manifest of the values, or null when the server has not answered for these values. */
    public Ready(values: MessagingBotFormValues): MessagingBotsGetSlackManifestOutput | null {
        const answer = this.answer;
        return answer && answer.Key === manifestKey(values) ? answer.Result.Output : null;
    }

    /** The error of the last answer for the values, or null. */
    public ErrorFor(values: MessagingBotFormValues): string | null {
        const answer = this.answer;
        return answer && answer.Key === manifestKey(values) ? answer.Result.Error : null;
    }

    /** True while a request for the values runs. */
    public IsLoading(values: MessagingBotFormValues): boolean {
        return this.pendingKey !== null && this.pendingKey === manifestKey(values);
    }

    /** Asks now for the manifest of the values, when the texts are valid and no manifest or request has them. */
    public Request(values: MessagingBotFormValues): void {
        this.clearTimer();
        if (!SlackAppTextsValid(values)) {
            return;
        }
        const key = manifestKey(values);
        if (key === this.answer?.Key && this.answer.Result.Output) {
            this.pendingKey = null; // drops the answer of a request for other values
            return;
        }
        if (key === this.pendingKey) {
            return;
        }
        this.pendingKey = key;
        void this.load(key, SlackManifestInput(values));
    }

    /** Asks for the manifest of the values after a pause in the edits. */
    public RequestSoon(values: MessagingBotFormValues): void {
        this.clearTimer();
        this.timer = setTimeout(() => this.Request(values), SLACK_MANIFEST_FETCH_DELAY_MS);
    }

    /** Stops a waiting request. */
    public Dispose(): void {
        this.clearTimer();
    }

    private async load(key: string, input: MessagingBotsGetSlackManifestInput): Promise<void> {
        let result: SlackManifestResult;
        try {
            result = await this.fetch(input);
        } catch (error) {
            result = { Output: null, Error: error instanceof Error ? error.message : 'The Slack manifest could not be made.' };
        }
        if (this.pendingKey !== key) {
            return;
        }
        this.pendingKey = null;
        this.answer = { Key: key, Result: result };
        this.changed();
    }

    private clearTimer(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }
}

/** Keeps the path of the manifest in `values.ManifestPath` for the save of a new app. A saved app keeps its path. */
export function KeepManifestPath(values: MessagingBotFormValues, manifest: MessagingBotsGetSlackManifestOutput | null): void {
    if (manifest && !values.BotID) {
        values.ManifestPath = manifest.Path;
    }
}

/** The inputs of the manifest, as one string. */
function manifestKey(values: MessagingBotFormValues): string {
    return JSON.stringify(SlackManifestInput(values));
}
