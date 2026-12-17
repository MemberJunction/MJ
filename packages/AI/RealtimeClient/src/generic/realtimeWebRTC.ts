// Structural subsets of browser WebRTC objects shared by realtime clients and their test doubles.

/** The subset of `RTCDataChannel` this client uses. */
export interface IRealtimeDataChannel {
    /** The channel's connection state (`'open'` once usable). */
    readonly readyState: RTCDataChannelState;
    onopen: ((event: Event) => void) | null;
    onmessage: ((event: MessageEvent) => void) | null;
    onerror: ((event: Event) => void) | null;
    onclose: ((event: Event) => void) | null;
    send(data: string): void;
    close(): void;
}

/** The subset of `RTCRtpSender` this client uses: moving a sender to another microphone track. */
export interface IRealtimeRtpSender {
    replaceTrack(track: MediaStreamTrack | null): Promise<void>; // case-violation-ok-legacy-back-compat: the platform's RTCRtpSender name, so a real sender satisfies this interface
}

/** The subset of `RTCPeerConnection` this client uses. */
export interface IRealtimePeerConnection {
    ontrack: ((event: RTCTrackEvent) => void) | null;
    /** The aggregate ICE/DTLS state; `'disconnected'` and `'failed'` are how a lost network path shows up. */
    readonly connectionState: RTCPeerConnectionState;
    onconnectionstatechange: ((event: Event) => void) | null;
    addTrack(track: MediaStreamTrack, stream: MediaStream): IRealtimeRtpSender;
    createDataChannel(label: string): IRealtimeDataChannel;
    createOffer(): Promise<RTCSessionDescriptionInit>;
    setLocalDescription(description: RTCSessionDescriptionInit): Promise<void>;
    setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void>;
    close(): void;
}

/** The subset of the hidden `<audio>` sink element this client uses. */
export interface IRealtimeAudioSink {
    srcObject: MediaProvider | null;
    remove(): void;
}
