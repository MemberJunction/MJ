import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    SLACK_PROVIDER_NAME,
    type MessagingAppsBuildManifestInput,
    type MessagingAppsBuildManifestOutput,
} from '@memberjunction/core-entities';
import type { SlackManifestResult } from './app-actions';
import { NewAppForm, type MessagingAppFormValues } from './messaging-app-form';
import { KeepManifestPath, SLACK_MANIFEST_FETCH_DELAY_MS, SlackManifestLoader } from './slack-manifest-loader';

const sage = { ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Sage', Description: 'Answers questions about your data.' };

function output(name: string): MessagingAppsBuildManifestOutput {
    return {
        ProviderName: SLACK_PROVIDER_NAME,
        WebhookPath: 'sage',
        ManifestJSON: `{"name":"${name}"}`,
        CreateAppURL: `https://api.slack.com/apps?new_app=1&manifest_json=${name}`,
    };
}

/** A fetch whose answers the test sends. */
function deferredFetch() {
    const calls: { Input: MessagingAppsBuildManifestInput; Resolve: (result: SlackManifestResult) => void }[] = [];
    const fetch = (input: MessagingAppsBuildManifestInput) =>
        new Promise<SlackManifestResult>((resolve) => calls.push({ Input: input, Resolve: resolve }));
    return { calls, fetch };
}

async function settle(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
}

describe('SlackManifestLoader', () => {
    let values: MessagingAppFormValues;

    beforeEach(() => {
        vi.useFakeTimers();
        values = NewAppForm(sage, null, SLACK_PROVIDER_NAME);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('has no manifest until the server answers, then gives the manifest of the current values', async () => {
        const { calls, fetch } = deferredFetch();
        const loader = new SlackManifestLoader(fetch, () => undefined);
        loader.Request(values);
        expect(loader.Ready(values)).toBeNull();
        calls[0].Resolve({ Output: output('Sage'), Error: null });
        await settle();
        expect(loader.Ready(values)?.CreateAppURL).toBe(output('Sage').CreateAppURL);
    });

    it('has no manifest after a manifest field changes, until the new answer', async () => {
        const { calls, fetch } = deferredFetch();
        const loader = new SlackManifestLoader(fetch, () => undefined);
        loader.Request(values);
        calls[0].Resolve({ Output: output('Sage'), Error: null });
        await settle();
        values.ShortName = 'Sage Two';
        expect(loader.Ready(values)).toBeNull();
    });

    it('asks again after a pause in the edits, once', () => {
        const { calls, fetch } = deferredFetch();
        const loader = new SlackManifestLoader(fetch, () => undefined);
        values.ShortName = 'Sa';
        loader.RequestSoon(values);
        values.ShortName = 'Sag';
        loader.RequestSoon(values);
        expect(calls).toHaveLength(0);
        vi.advanceTimersByTime(SLACK_MANIFEST_FETCH_DELAY_MS);
        expect(calls).toHaveLength(1);
        expect(calls[0].Input.Name).toBe('Sag');
    });

    it('does not ask when the app texts cannot go in a manifest', () => {
        const { calls, fetch } = deferredFetch();
        const loader = new SlackManifestLoader(fetch, () => undefined);
        values.ShortDescription = '';
        loader.Request(values);
        expect(calls).toHaveLength(0);
    });

    it('keeps the newest answer when an older answer comes later', async () => {
        const { calls, fetch } = deferredFetch();
        const loader = new SlackManifestLoader(fetch, () => undefined);
        loader.Request(values);
        values.ShortName = 'Sage Two';
        loader.Request(values);
        calls[1].Resolve({ Output: output('Two'), Error: null });
        calls[0].Resolve({ Output: output('One'), Error: null });
        await settle();
        expect(loader.Ready(values)?.ManifestJSON).toBe(output('Two').ManifestJSON);
    });

    it('gives the manifest of the current values when the user goes back to values that have an answer', async () => {
        const { calls, fetch } = deferredFetch();
        const loader = new SlackManifestLoader(fetch, () => undefined);
        loader.Request(values);
        calls[0].Resolve({ Output: output('Sage'), Error: null });
        await settle();
        values.ShortName = 'Sage Two';
        loader.Request(values);
        values.ShortName = 'Sage';
        loader.Request(values);
        calls[1].Resolve({ Output: output('Two'), Error: null });
        await settle();
        expect(loader.Ready(values)?.ManifestJSON).toBe(output('Sage').ManifestJSON);
        expect(loader.IsLoading(values)).toBe(false);
    });

    it('keeps the error of the current values', async () => {
        const { calls, fetch } = deferredFetch();
        const loader = new SlackManifestLoader(fetch, () => undefined);
        loader.Request(values);
        calls[0].Resolve({ Output: null, Error: 'MJAPI has no public HTTPS address.' });
        await settle();
        expect(loader.ErrorFor(values)).toBe('MJAPI has no public HTTPS address.');
    });
});

describe('KeepManifestPath', () => {
    it('keeps the webhook path of the manifest for a new app', () => {
        const values = NewAppForm(sage, null, SLACK_PROVIDER_NAME);
        KeepManifestPath(values, output('Sage'));
        expect(values.ManifestWebhookPath).toBe('sage');
    });

    it('does not change the webhook path of a saved app', () => {
        const values = NewAppForm(sage, null, SLACK_PROVIDER_NAME);
        values.AppID = 'BBBBBBBB-0000-0000-0000-000000000001';
        values.ManifestWebhookPath = 'old-path';
        KeepManifestPath(values, output('Sage'));
        expect(values.ManifestWebhookPath).toBe('old-path');
    });

    it('does not change the webhook path when there is no manifest', () => {
        const values = NewAppForm(sage, null, SLACK_PROVIDER_NAME);
        values.ManifestWebhookPath = 'kept';
        KeepManifestPath(values, null);
        expect(values.ManifestWebhookPath).toBe('kept');
    });
});
