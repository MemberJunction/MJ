/**
 * `SelfHostSessionBackend` — the Self-Hosted Chrome implementation of the {@link ICdpSessionBackend} hook
 * surface the shared CDP session delegates its three backend-specific concerns to (hosted live-view URL,
 * native-AI delegation, backend release).
 *
 * It wraps the {@link ChromeContainerHandle} returned by the
 * {@link import('./chrome-container-runner').IChromeContainerRunner} and answers exactly the
 * Self-Hosted Chrome capability profile (per the `MJ: AI Remote Browser Providers` seed row
 * "Self-Hosted Chrome" / `DriverClass = 'SelfHostRemoteBrowser'`):
 * - **LiveView** is supported → {@link GetLiveViewUrl} returns the runner's MJ-hosted viewer URL (backed
 *   by the inherited CDP screencast). It does NOT throw — the seed marks LiveView supported.
 * - **NativeAIControl** is NOT supported → {@link InvokeNativeAIControl} throws
 *   {@link RemoteBrowserCapabilityNotSupportedError}; self-host has no first-party AI harness, so MJ's own
 *   computer-use loop drives the page.
 * - **Release** always tears down the underlying container handle.
 *
 * @module @memberjunction/remote-browser-selfhost
 * @author MemberJunction.com
 */

import {
    RemoteBrowserActionResult,
    RemoteBrowserAudioChunk,
    RemoteBrowserCapabilityNotSupportedError,
} from '@memberjunction/remote-browser-base';
import { ICdpAudioCaptureHandle, ICdpSessionBackend } from '@memberjunction/remote-browser-cdp';
import { AudioCaptureChunk, PlaywrightBrowserAdapter } from '@memberjunction/computer-use';
import { ChromeContainerHandle } from './chrome-container-runner';

/**
 * The backend display name carried in capability-error messages from this backend, matching the seed
 * row's `Name`.
 */
export const SELF_HOST_PROVIDER_NAME = 'Self-Hosted Chrome';

/**
 * The capability key reported when {@link SelfHostSessionBackend.InvokeNativeAIControl} is invoked — the
 * one feature Self-Hosted Chrome deliberately does not support.
 */
const NATIVE_AI_CONTROL_FEATURE = 'NativeAIControl';

/**
 * Self-Hosted Chrome's {@link ICdpSessionBackend}. Constructed by
 * {@link import('./selfhost-remote-browser').SelfHostRemoteBrowser.AcquireSession} around the running
 * container handle.
 */
export class SelfHostSessionBackend implements ICdpSessionBackend {
    /**
     * The running Chrome container handle this backend wraps — the source of the live-view URL and the
     * teardown hook.
     */
    private readonly containerHandle: ChromeContainerHandle;

    /** True only once the underlying container handle has confirmed release. */
    private released: boolean = false;

    /** Single-flight promise for an in-progress {@link Release} call. */
    private inFlightRelease: Promise<void> | null = null;

    /**
     * Constructs a {@link SelfHostSessionBackend} around a running container handle.
     *
     * @param containerHandle The handle returned by the Chrome-container runner's `Acquire`.
     */
    constructor(containerHandle: ChromeContainerHandle) {
        this.containerHandle = containerHandle;
    }

    /**
     * Begins capturing the browser's tab audio (Self-Hosted Chrome supports it) by delegating to the
     * shared adapter's in-page `MediaRecorder` capture mechanism, mapping each computer-use
     * {@link AudioCaptureChunk} to the Base {@link RemoteBrowserAudioChunk}. The returned handle's
     * `Stop` stops the adapter capture.
     *
     * Implementing this method is what advertises the audio capability for this backend (v1 gates audio
     * by backend implementation, not a metadata flag) — so {@link CdpRemoteBrowserSession.StartAudioStream}
     * starts rather than throws for Self-Hosted Chrome.
     *
     * @param adapter The connected Playwright/CDP adapter driving this session.
     * @param onChunk Callback invoked with each captured audio chunk (Base shape).
     * @returns A promise resolving to a handle whose `Stop` tears the capture down.
     */
    public async StartAudioCapture(
        adapter: PlaywrightBrowserAdapter,
        onChunk: (chunk: RemoteBrowserAudioChunk) => void,
    ): Promise<ICdpAudioCaptureHandle> {
        await adapter.StartAudioCapture((chunk: AudioCaptureChunk) => onChunk(this.mapAudioChunk(chunk)));
        return {
            Stop: async (): Promise<void> => {
                await adapter.StopAudioCapture();
            },
        };
    }

    /**
     * Maps a computer-use {@link AudioCaptureChunk} to the Base {@link RemoteBrowserAudioChunk}. The two
     * shapes are field-identical; this keeps the Base/CDP layers free of any computer-use dependency on the
     * audio path.
     *
     * @param chunk The computer-use audio chunk.
     * @returns The equivalent Base audio chunk.
     */
    private mapAudioChunk(chunk: AudioCaptureChunk): RemoteBrowserAudioChunk {
        return {
            DataBase64: chunk.DataBase64,
            Codec: chunk.Codec,
            SampleRate: chunk.SampleRate,
            Channels: chunk.Channels,
            SequenceNumber: chunk.SequenceNumber,
            DurationMs: chunk.DurationMs,
        };
    }

    /**
     * Returns the MJ-hosted, embeddable live-view URL — the runner's viewer page, whose frames come from
     * the inherited CDP screencast. Self-host has no provider-hosted live view of its own, so this is
     * MJ's own viewer backed by the screencast (the documented production binding seam).
     *
     * Does NOT throw: the seed row marks LiveView supported for Self-Hosted Chrome.
     *
     * @returns A promise resolving to the MJ-hosted viewer URL.
     */
    public async GetLiveViewUrl(): Promise<string> {
        return this.containerHandle.ViewerUrl;
    }

    /**
     * Always throws {@link RemoteBrowserCapabilityNotSupportedError}: Self-Hosted Chrome has no
     * first-party AI-control harness, so high-level intents are driven by MJ's own computer-use loop
     * rather than delegated to the backend. Matches the seed row, which does not enable
     * `NativeAIControl`.
     *
     * @param _intent The natural-language intent — ignored; the call is unconditionally unsupported.
     * @returns Never returns; always rejects.
     * @throws {RemoteBrowserCapabilityNotSupportedError} unconditionally.
     */
    public async InvokeNativeAIControl(_intent: string): Promise<RemoteBrowserActionResult> {
        throw new RemoteBrowserCapabilityNotSupportedError(
            NATIVE_AI_CONTROL_FEATURE,
            SELF_HOST_PROVIDER_NAME,
        );
    }

    /**
     * Tears down the Chrome container behind this session by delegating to the container handle's
     * `Release`. Idempotent — a second call after a successful release is a no-op, so teardown is safe to
     * run from both the session's `Close()` and the provider's `Disconnect()`.
     *
     * @returns A promise that resolves once the container has been released.
     */
    public async Release(): Promise<void> {
        if (this.released) {
            return;
        }
        if (this.inFlightRelease) {
            return this.inFlightRelease;
        }

        const runRelease = async (): Promise<void> => {
            try {
                await this.containerHandle.Release();
                // Mark released only when the underlying handle confirms teardown (or does not
                // expose release telemetry, preserving compatibility with simple handles/fakes).
                if (!this.containerHandle.IsReleased || this.containerHandle.IsReleased()) {
                    this.released = true;
                }
            } finally {
                this.inFlightRelease = null;
            }
        };

        this.inFlightRelease = runRelease();
        return this.inFlightRelease;
    }
}
