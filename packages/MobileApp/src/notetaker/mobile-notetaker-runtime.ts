/**
 * @fileoverview Runtime factory wiring {@link MobileNotetakerController} for the Expo screen.
 *
 * The M4 Expo build operates in typed-notes and timestamped-bookmarks mode without a microphone
 * audio capture pipeline (no native PCM streaming module or `NotetakerRecordingShard` server
 * endpoint is linked on `origin/next`). Native audio capture, Keychain/Keystore AES-GCM shard
 * storage, and server transcription are tracked for a dedicated native dev-client follow-up slice;
 * callers can inject a real {@link MobileNotetakerAudioShardPipeline} or {@link EncryptedOfflineShardQueue}
 * once those native/server seams exist.
 */

import { Platform } from 'react-native';
import {
    EncryptedOfflineShardQueue,
    MobileNotetakerController,
    type IMobileEncryptedShardStore,
    type MobileBackgroundCaptureHost,
    type MobileBackgroundControlsState,
    type MobileNotetakerPlatform,
    type MobileScratchpadBookmark,
    type MobileShardUploadFn,
} from './MobileNotetakerController';

/** Control action emitted by a background host or notification bar. */
export type MobileControlAction = 'pause' | 'resume' | 'stop' | 'bookmark';

/** Extended in-app host exposing active state inspection and manual action dispatch. */
export interface InAppBackgroundCaptureHost extends MobileBackgroundCaptureHost {
    GetActiveSession(): MobileBackgroundControlsState | null;
    TriggerControlAction(action: MobileControlAction): Promise<void>;
}

/**
 * In-app JS-layer {@link MobileBackgroundCaptureHost} tracking the active session state and
 * control listeners when native Live Activity / Foreground Service bindings are not yet linked.
 */
export function CreateInAppBackgroundCaptureHost(
    platform: MobileNotetakerPlatform = Platform.OS === 'android' ? 'android' : 'ios',
): InAppBackgroundCaptureHost {
    let activeSession: MobileBackgroundControlsState | null = null;
    const listeners = new Set<(action: MobileControlAction) => Promise<void> | void>();

    return {
        Platform: platform,
        async StartBackgroundSession(initial: MobileBackgroundControlsState): Promise<void> {
            activeSession = { ...initial };
        },
        async UpdateBackgroundSession(state: MobileBackgroundControlsState): Promise<void> {
            if (!activeSession || activeSession.SessionId !== state.SessionId) return;
            activeSession = { ...state };
        },
        async EndBackgroundSession(sessionId: string): Promise<void> {
            if (activeSession?.SessionId === sessionId) {
                activeSession = null;
            }
            listeners.clear();
        },
        OnControlAction(listener: (action: MobileControlAction) => Promise<void> | void): () => void {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        GetActiveSession(): MobileBackgroundControlsState | null {
            return activeSession ? { ...activeSession } : null;
        },
        async TriggerControlAction(action: MobileControlAction): Promise<void> {
            for (const listener of [...listeners]) {
                await listener(action);
            }
        },
    };
}

/** Paired native encrypted shard store and server uploader for dev-client audio capture builds. */
export interface MobileNotetakerAudioShardPipeline {
    ShardStore: IMobileEncryptedShardStore;
    Uploader: MobileShardUploadFn;
}

/** Options for {@link CreateMobileNotetakerController}. */
export interface CreateMobileNotetakerControllerOptions {
    BackgroundHost?: MobileBackgroundCaptureHost;
    /** Optional pre-built encrypted offline shard queue for native audio capture builds. */
    Queue?: EncryptedOfflineShardQueue;
    /** Optional paired encrypted shard store and server uploader (omitted in typed-notes mode). */
    AudioShardPipeline?: MobileNotetakerAudioShardPipeline;
    OnBookmark?: (sessionId: string, bookmark: MobileScratchpadBookmark) => Promise<void> | void;
    Now?: () => Date;
}

/** Instantiates a {@link MobileNotetakerController} configured for the active mobile runtime. */
export function CreateMobileNotetakerController(
    options: CreateMobileNotetakerControllerOptions = {},
): MobileNotetakerController {
    const backgroundHost = options.BackgroundHost ?? CreateInAppBackgroundCaptureHost();
    const queue =
        options.Queue ??
        (options.AudioShardPipeline
            ? new EncryptedOfflineShardQueue(
                  options.AudioShardPipeline.ShardStore,
                  options.AudioShardPipeline.Uploader,
              )
            : undefined);
    return new MobileNotetakerController({
        BackgroundHost: backgroundHost,
        Queue: queue,
        OnBookmark: options.OnBookmark,
        Now: options.Now,
    });
}
