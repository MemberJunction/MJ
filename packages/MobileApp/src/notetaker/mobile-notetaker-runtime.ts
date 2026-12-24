/**
 * @fileoverview Runtime factory wiring {@link MobileNotetakerController} for the Expo screen.
 *
 * Keeps native host dependencies injectable so a native dev-client build can supply an iOS Live
 * Activity / Android Foreground Service host, Keychain/Keystore AES-GCM shard store, and server
 * shard uploader while the JS shell operates cleanly with honest capability boundaries (never
 * persisting unencrypted audio bytes offline or pretending a mock upload succeeded).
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
    type QueuedMobileShardRecord,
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

/**
 * Fail-closed shard store used when no hardware-backed AES-GCM encrypted store is linked.
 * Refuses to write plaintext audio bytes to disk or pretend encryption succeeded.
 */
export function CreateFailClosedEncryptedShardStore(): IMobileEncryptedShardStore {
    return {
        async EncryptAndSave(): Promise<QueuedMobileShardRecord> {
            throw new Error(
                'Offline audio shard encryption requires a native Keychain/Keystore AES-GCM store in this build.',
            );
        },
        async ListPending(): Promise<QueuedMobileShardRecord[]> {
            return [];
        },
        async Decrypt(): Promise<Uint8Array> {
            throw new Error('No encrypted shard store is configured.');
        },
        async Purge(): Promise<void> {
            // No persisted shards exist when fail-closed.
        },
    };
}

/** Default fail-closed shard uploader used when no streaming shard transport is injected. */
export const DefaultUnavailableShardUploader: MobileShardUploadFn = async () => ({
    Acknowledged: false,
});

/** Options for {@link CreateMobileNotetakerController}. */
export interface CreateMobileNotetakerControllerOptions {
    BackgroundHost?: MobileBackgroundCaptureHost;
    ShardStore?: IMobileEncryptedShardStore;
    Uploader?: MobileShardUploadFn;
    OnBookmark?: (sessionId: string, bookmark: MobileScratchpadBookmark) => Promise<void> | void;
    Now?: () => Date;
}

/** Instantiates a {@link MobileNotetakerController} configured for the active mobile runtime. */
export function CreateMobileNotetakerController(
    options: CreateMobileNotetakerControllerOptions = {},
): MobileNotetakerController {
    const backgroundHost = options.BackgroundHost ?? CreateInAppBackgroundCaptureHost();
    const shardStore = options.ShardStore ?? CreateFailClosedEncryptedShardStore();
    const uploader = options.Uploader ?? DefaultUnavailableShardUploader;
    const queue = new EncryptedOfflineShardQueue(shardStore, uploader);
    return new MobileNotetakerController({
        BackgroundHost: backgroundHost,
        Queue: queue,
        OnBookmark: options.OnBookmark,
        Now: options.Now,
    });
}
