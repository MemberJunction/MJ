import {
    ILiveKitRoomSdk,
    LiveKitAudioFrame,
    LiveKitAvatarMediaChunk,
    LiveKitAvatarStatus,
    LiveKitConnectArgs,
    LiveKitConnectResult,
    LiveKitParticipant,
    LiveKitSdkDataMessage,
    LiveKitSdkRpcHandler,
    LiveKitSdkRpcRequest,
    LiveKitSdkTextStreamMessage,
    LiveKitVideoFrame,
    LiveKitVideoSourceEnd,
} from './livekit-sdk';

/**
 * In-memory implementation of {@link ILiveKitRoomSdk} with deterministic capture arrays and drive helpers
 * for unit and cross-stack tests with no network or native LiveKit bindings.
 */
export class FakeLiveKitRoomSdk implements ILiveKitRoomSdk {
    public Connected = false;
    public Disconnected = false;
    public LastConnectArgs?: LiveKitConnectArgs;
    public readonly PublishedAudio: ArrayBuffer[] = [];
    public readonly PublishedVideo: ArrayBuffer[] = [];
    public readonly PublishedScreen: ArrayBuffer[] = [];
    public readonly PublishedAvatar: LiveKitAvatarMediaChunk[] = [];
    public readonly DataMessages: string[] = [];
    public readonly PublishedDataPackets: Array<{ Text: string; Topic?: string }> = [];
    public readonly MutedParticipants: string[] = [];
    public readonly SentTexts: Array<{ Text: string; Topic?: string; Attributes?: Record<string, string> }> = [];
    public readonly AttributeUpdates: Array<Record<string, string>> = [];
    public readonly CurrentAttributes: Record<string, string> = {};
    public readonly PerformRpcCalls: Array<{
        DestinationIdentity: string;
        Method: string;
        Payload: string;
        ResponseTimeoutMs?: number;
    }> = [];
    public RpcHandler: (
        destinationIdentity: string,
        method: string,
        payload: string,
        responseTimeoutMs?: number,
    ) => Promise<string> = async (_dest, method, payload) => `ack:${method}:${payload}`;

    private avatarStatusCb?: (status: LiveKitAvatarStatus) => void;
    private participants: LiveKitParticipant[] = [];
    private audioCb?: (frame: LiveKitAudioFrame) => void;
    private videoCb?: (frame: LiveKitVideoFrame) => void;
    private videoEndCb?: (source: LiveKitVideoSourceEnd) => void;
    private joinCb?: (p: LiveKitParticipant) => void;
    private leaveCb?: (id: string) => void;
    private disconnectedCb?: (reason?: string) => void;
    private dataCb?: (message: LiveKitSdkDataMessage) => void;
    private textStreamCb?: (stream: LiveKitSdkTextStreamMessage) => void;
    private readonly rpcMethods = new Map<string, LiveKitSdkRpcHandler>();

    constructor(initialRoster: LiveKitParticipant[] = []) {
        this.participants = [...initialRoster];
    }

    public async connect(args: LiveKitConnectArgs): Promise<LiveKitConnectResult> {
        this.Connected = true;
        this.LastConnectArgs = args;
        // The bot becomes a participant on connect.
        if (!this.participants.some((p) => p.Identity === 'bot-1')) {
            this.participants.push({ Identity: 'bot-1', DisplayName: args.BotDisplayName, Role: 'Participant', IsLocal: true });
        }
        return { BotIdentity: 'bot-1', RoomName: 'room-alpha' };
    }

    public async disconnect(): Promise<void> {
        this.Disconnected = true;
        this.Connected = false;
    }

    public publishAudioFrame(pcm: ArrayBuffer): void { // case-violation-ok-legacy-back-compat: implements Providers/LiveKit ILiveKitRoomSdk
        this.PublishedAudio.push(pcm);
    }

    public flushOutboundAudio(): void { // case-violation-ok-legacy-back-compat: implements Providers/LiveKit ILiveKitRoomSdk
        /* cleared in-memory */
    }

    /** Not on the production interface: kept to detect accidental raw video publish calls in tests. */
    public PublishVideoFrame(frame: ArrayBuffer): void {
        this.PublishedVideo.push(frame);
    }

    /** Not on the production interface: kept to detect accidental raw screen-share publish calls in tests. */
    public PublishScreenFrame(frame: ArrayBuffer): void {
        this.PublishedScreen.push(frame);
    }

    public publishAvatarMedia(chunk: LiveKitAvatarMediaChunk): void {
        this.PublishedAvatar.push(chunk);
    }

    public onAvatarStatus(cb: (status: LiveKitAvatarStatus) => void): void {
        this.avatarStatusCb = cb;
    }

    public onAudioTrack(cb: (frame: LiveKitAudioFrame) => void): void { // case-violation-ok-legacy-back-compat: implements Providers/LiveKit ILiveKitRoomSdk
        this.audioCb = cb;
    }

    public onVideoTrack(cb: (frame: LiveKitVideoFrame) => void): void { // case-violation-ok-legacy-back-compat: implements Providers/LiveKit ILiveKitRoomSdk
        this.videoCb = cb;
    }

    public onVideoSourceEnded(cb: (source: LiveKitVideoSourceEnd) => void): void {
        this.videoEndCb = cb;
    }

    public onParticipantJoin(cb: (p: LiveKitParticipant) => void): void {
        this.joinCb = cb;
    }

    public onParticipantLeave(cb: (id: string) => void): void {
        this.leaveCb = cb;
    }

    public async getParticipants(): Promise<LiveKitParticipant[]> {
        return [...this.participants];
    }

    public async sendDataMessage(text: string, topic?: string): Promise<void> { // case-violation-ok-legacy-back-compat: implements Providers/LiveKit ILiveKitRoomSdk
        this.DataMessages.push(text);
        this.PublishedDataPackets.push({ Text: text, Topic: topic });
    }

    public async muteParticipant(participantId: string): Promise<void> {
        this.MutedParticipants.push(participantId);
    }

    public async sendText(text: string, topic?: string, attributes?: Record<string, string>): Promise<void> {
        this.SentTexts.push({ Text: text, Topic: topic, Attributes: attributes ? { ...attributes } : undefined });
    }

    public async setAttributes(attributes: Record<string, string>): Promise<void> {
        const snapshot = { ...attributes };
        this.AttributeUpdates.push(snapshot);
        Object.assign(this.CurrentAttributes, snapshot);
    }

    public onDataReceived(cb: (message: LiveKitSdkDataMessage) => void): void {
        this.dataCb = cb;
    }

    public onTextStream(cb: (stream: LiveKitSdkTextStreamMessage) => void): void {
        this.textStreamCb = cb;
    }

    public registerRpcMethod(method: string, handler: LiveKitSdkRpcHandler): void {
        this.rpcMethods.set(method, handler);
    }

    public unregisterRpcMethod(method: string): void {
        this.rpcMethods.delete(method);
    }

    public async performRpc(
        destinationIdentity: string,
        method: string,
        payload: string,
        responseTimeoutMs?: number,
    ): Promise<string> {
        this.PerformRpcCalls.push({
            DestinationIdentity: destinationIdentity,
            Method: method,
            Payload: payload,
            ResponseTimeoutMs: responseTimeoutMs,
        });
        return this.RpcHandler(destinationIdentity, method, payload, responseTimeoutMs);
    }

    public onDisconnected(cb: (reason?: string) => void): void {
        this.disconnectedCb = cb;
    }

    // ── Test drive helpers ──────────────────────────────────────────────────────────

    /** Simulates an inbound audio frame from another participant. */
    public DriveInboundAudio(frame: LiveKitAudioFrame): void {
        this.audioCb?.(frame);
    }

    /** Simulates an inbound video frame from a participant watching feed. */
    public DriveVideoFrame(frame: LiveKitVideoFrame): void {
        this.videoCb?.(frame);
    }

    /** Simulates an inbound video source end event. */
    public DriveVideoSourceEnded(source: LiveKitVideoSourceEnd): void {
        this.videoEndCb?.(source);
    }

    /** Simulates an avatar status transition. */
    public DriveAvatarStatus(status: LiveKitAvatarStatus): void {
        this.avatarStatusCb?.(status);
    }

    /** Simulates a participant joining the room. */
    public DriveJoin(p: LiveKitParticipant): void {
        this.participants.push(p);
        this.joinCb?.(p);
    }

    /** Simulates a participant leaving the room. */
    public DriveLeave(id: string): void {
        this.participants = this.participants.filter((x) => x.Identity !== id);
        this.leaveCb?.(id);
    }

    /** Simulates an inbound data-channel message with optional topic and sender identity. */
    public DriveDataMessage(message: LiveKitSdkDataMessage): void {
        this.dataCb?.(message);
    }

    /** Simulates an inbound text stream payload. */
    public DriveTextStream(stream: LiveKitSdkTextStreamMessage): void {
        this.textStreamCb?.(stream);
    }

    /** Invokes a handler registered via {@link registerRpcMethod} in test harnesses. */
    public async InvokeRegisteredRpc(request: LiveKitSdkRpcRequest): Promise<string> {
        const handler = this.rpcMethods.get(request.Method);
        if (!handler) {
            throw new Error(`FakeLiveKitRoomSdk: RPC method "${request.Method}" is not registered.`);
        }
        return handler(request);
    }

    /** Simulates room disconnection. */
    public DriveRoomDisconnected(reason?: string): void {
        this.disconnectedCb?.(reason);
    }
}
