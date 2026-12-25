/**
 * @fileoverview One-time startup registration of LiveKit React Native / WebRTC globals.
 *
 * `@livekit/react-native`'s `registerGlobals()` installs the native WebRTC primitives
 * (`RTCPeerConnection`, `MediaStream`, `navigator.mediaDevices`, etc.), configures the
 * `LiveKitReactNativeGlobal` marker consumed by `livekit-client`, and installs required
 * Hermes polyfills (`TextEncoder`/`TextDecoder`, `DOMException`, Web Streams).
 *
 * It MUST execute before any `livekit-client` `Room` or `LiveKitRoomController` is created.
 * Importing `@/polyfills` on line 1 of `app/_layout.tsx` calls {@link EnsureLiveKitGlobalsRegistered}.
 */

import { registerGlobals } from '@livekit/react-native';

let globalsRegistered = false;

/**
 * Registers `@livekit/react-native` globals once per process.
 * Idempotent: subsequent calls are safe no-ops.
 */
export function EnsureLiveKitGlobalsRegistered(): boolean {
    if (globalsRegistered) {
        return true;
    }
    registerGlobals();
    globalsRegistered = true;
    return true;
}

/** Whether {@link EnsureLiveKitGlobalsRegistered} has already completed in this process. */
export function IsLiveKitGlobalsRegistered(): boolean {
    return globalsRegistered;
}
