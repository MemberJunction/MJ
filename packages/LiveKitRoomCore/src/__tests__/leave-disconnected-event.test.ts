import { describe, expect, it, vi } from 'vitest';
import { ConnectionState, DisconnectReason, RoomEvent, type Room } from 'livekit-client';
import { LiveKitRoomController } from '../livekit-room-controller';

/** Emits `Disconnected` after an async step, as livekit-client does (it sends the leave first). */
class SlowRoom {
  public name = 'r';
  public state: ConnectionState = ConnectionState.Disconnected;
  public localParticipant = {
    identity: 'me', name: 'me', attributes: {}, isMicrophoneEnabled: false, isCameraEnabled: false, isScreenShareEnabled: false,
    setMicrophoneEnabled: async () => undefined, getTrackPublication: () => undefined, trackPublications: new Map(),
  };
  public remoteParticipants = new Map();
  public canPlaybackAudio = true;
  public HoldConnect = false;
  private rejectConnect: ((e: Error) => void) | null = null;
  private readonly handlers = new Map<RoomEvent, Array<(...a: unknown[]) => void>>();
  public on(e: RoomEvent, cb: (...a: unknown[]) => void): this {
    this.handlers.set(e, [...(this.handlers.get(e) ?? []), cb]);
    return this;
  }
  public async connect(): Promise<void> {
    this.state = ConnectionState.Connecting;
    if (this.HoldConnect) {
      await new Promise<void>((_r, reject) => (this.rejectConnect = reject));
    }
    this.state = ConnectionState.Connected;
  }
  public async disconnect(): Promise<void> {
    if (this.state === ConnectionState.Disconnected) {
      return;
    }
    this.rejectConnect?.(new Error('Client initiated disconnect'));
    await new Promise((r) => setTimeout(r, 5));
    this.state = ConnectionState.Disconnected;
    (this.handlers.get(RoomEvent.Disconnected) ?? []).forEach((cb) => cb(DisconnectReason.CLIENT_INITIATED));
  }
}

function setup() {
  const room = new SlowRoom();
  const controller = new LiveKitRoomController({ RoomFactory: () => room as unknown as Room });
  const disconnected = vi.fn();
  controller.Events.On('disconnected', disconnected);
  return { room, controller, disconnected };
}

describe('disconnected event when the user leaves', () => {
  it('is emitted once when Leave is pressed twice', async () => {
    const { controller, disconnected } = setup();
    await controller.Connect('wss://x', 't', { EnableMicrophone: false });
    await Promise.all([controller.Disconnect(), controller.Disconnect()]);
    expect(disconnected).toHaveBeenCalledTimes(1);
  });
  it('is emitted once when the user leaves while the room is still connecting', async () => {
    const { room, controller, disconnected } = setup();
    room.HoldConnect = true;
    const joining = controller.Connect('wss://x', 't', { EnableMicrophone: false }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    await controller.Disconnect();
    await joining;
    expect(disconnected).toHaveBeenCalledTimes(1);
  });
  it('is emitted once when the room reports no event of its own', async () => {
    const { room, controller, disconnected } = setup();
    await controller.Connect('wss://x', 't', { EnableMicrophone: false });
    room.state = ConnectionState.Disconnected;
    await controller.Disconnect();
    expect(disconnected).toHaveBeenCalledTimes(1);
  });
});
