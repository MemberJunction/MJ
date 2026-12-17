import { describe, it, expect } from 'vitest';
import { DataPacket_Kind, RoomEvent } from 'livekit-client';
import {
  DEFAULT_GALLERY_PAGE_SIZE,
  FakeLiveKitRoomSdk,
  GALLERY_PAGE_SIZES,
  IsRoomStateTopic,
  LIVEKIT_ROOM_STATE_TOPIC,
  LiveKitRoomController,
  ParseRoomStateMessage,
  SerializeRoomStateMessage,
  SortAndPaginateGalleryTiles,
  type GallerySortableParticipant,
} from '../index';

function makeParticipants(count: number): GallerySortableParticipant[] {
  return Array.from({ length: count }, (_, idx) => ({
    Identity: idx === 0 ? 'self-user' : `user-${idx}`,
    IsLocal: idx === 0,
    Role: idx === 0 ? 'self' : 'participant',
    HasVideo: idx % 2 === 0,
    IsSpeaking: false,
    IsScreenSharing: false,
  }));
}

describe('SortAndPaginateGalleryTiles & mj.roomState sync', () => {
  it('supports gallery page sizes 9, 16, and 25 with Prev/Next pagination bounds', () => {
    expect(GALLERY_PAGE_SIZES).toEqual([9, 16, 25]);
    expect(DEFAULT_GALLERY_PAGE_SIZE).toBe(9);

    const participants = makeParticipants(22);

    const page0 = SortAndPaginateGalleryTiles({ Participants: participants, PageSize: 9, PageIndex: 0 });
    expect(page0.PageItems).toHaveLength(9);
    expect(page0.TotalPages).toBe(3);
    expect(page0.HasPrev).toBe(false);
    expect(page0.HasNext).toBe(true);

    const page1 = SortAndPaginateGalleryTiles({ Participants: participants, PageSize: 9, PageIndex: 1 });
    expect(page1.PageItems).toHaveLength(9);
    expect(page1.HasPrev).toBe(true);
    expect(page1.HasNext).toBe(true);

    const page2 = SortAndPaginateGalleryTiles({ Participants: participants, PageSize: 9, PageIndex: 99 });
    expect(page2.PageIndex).toBe(2);
    expect(page2.PageItems).toHaveLength(4);
    expect(page2.HasNext).toBe(false);

    const size16 = SortAndPaginateGalleryTiles({ Participants: participants, PageSize: 16, PageIndex: 0 });
    expect(size16.PageItems).toHaveLength(16);
    expect(size16.TotalPages).toBe(2);

    const size25 = SortAndPaginateGalleryTiles({ Participants: participants, PageSize: 25, PageIndex: 0 });
    expect(size25.PageItems).toHaveLength(22);
    expect(size25.TotalPages).toBe(1);
    expect(size25.HasPrev).toBe(false);
    expect(size25.HasNext).toBe(false);
  });

  it('bubbles active speakers and recent speakers onto Page 1 ahead of non-speaking video tiles', () => {
    const participants = makeParticipants(20);
    // user-19 is audio-only at the very end, but actively speaking
    participants[19].IsSpeaking = true;

    const result = SortAndPaginateGalleryTiles({
      Participants: participants,
      ActiveSpeakerIdentities: ['user-17', 'user-19'],
      LastSpokeAtByIdentity: new Map([['user-15', 5000]]),
      PageSize: 9,
      PageIndex: 0,
    });

    const page1Ids = result.PageItems.map((p) => p.Identity);
    expect(page1Ids[0]).toBe('user-17');
    expect(page1Ids[1]).toBe('user-19');
    expect(page1Ids[2]).toBe('user-15');
  });

  it('applies HideSelfView and HideNonVideo view filters cleanly', () => {
    const participants = makeParticipants(10); // even indexes have video, odd indexes do not; index 0 is self

    const noSelf = SortAndPaginateGalleryTiles({
      Participants: participants,
      HideSelfView: true,
    });
    expect(noSelf.Filtered.some((p) => p.IsLocal)).toBe(false);
    expect(noSelf.TotalCount).toBe(9);

    const videoOnly = SortAndPaginateGalleryTiles({
      Participants: participants,
      HideSelfView: true,
      HideNonVideo: true,
    });
    expect(videoOnly.Filtered.every((p) => p.HasVideo)).toBe(true);
    expect(videoOnly.TotalCount).toBe(4);
  });

  it('gives HostSpotlightIdentity precedence over LocalPinnedIdentity and places spotlight first', () => {
    const participants = makeParticipants(15);
    const result = SortAndPaginateGalleryTiles({
      Participants: participants,
      HostSpotlightIdentity: 'user-14',
      LocalPinnedIdentity: 'user-3',
      PageSize: 9,
      PageIndex: 0,
    });

    expect(result.SpotlightIdentity).toBe('user-14');
    expect(result.PageItems[0].Identity).toBe('user-14');
  });

  it('serializes/parses mj.roomState and syncs Host Spotlight through LiveKitRoomController', async () => {
    expect(LIVEKIT_ROOM_STATE_TOPIC).toBe('mj.roomState');
    expect(IsRoomStateTopic('mj.roomState')).toBe(true);

    const raw = SerializeRoomStateMessage({
      Version: 1,
      SpotlightIdentity: 'presenter-1',
      UpdatedByIdentity: 'host-1',
      UpdatedAt: 1700000000000,
    });
    expect(ParseRoomStateMessage(raw)).toEqual({
      Version: 1,
      SpotlightIdentity: 'presenter-1',
      UpdatedByIdentity: 'host-1',
      UpdatedAt: 1700000000000,
    });
    expect(ParseRoomStateMessage('not-json')).toBeNull();

    const fakeRoom = new FakeLiveKitRoomSdk();
    const hostParticipant = fakeRoom.AddRemoteParticipant('host-1', { name: 'Host' });
    const controller = new LiveKitRoomController({ RoomFactory: () => fakeRoom });
    await controller.Connect('wss://livekit.example.com', 'tok');

    const sent = await controller.SetHostSpotlight('guest-42');
    expect(sent).toBe(true);
    expect(controller.State.HostSpotlightIdentity).toBe('guest-42');
    expect(fakeRoom.PublishedDataCalls.at(-1)?.Options?.topic).toBe('mj.roomState');
    expect(ParseRoomStateMessage(new TextDecoder().decode(fakeRoom.PublishedDataCalls.at(-1)?.Payload))).toMatchObject({
      Version: 1,
      SpotlightIdentity: 'guest-42',
    });

    // Inbound remote mj.roomState clears spotlight
    fakeRoom.Emit(
      RoomEvent.DataReceived,
      new TextEncoder().encode(SerializeRoomStateMessage({ Version: 1, SpotlightIdentity: null, UpdatedAt: 1700000005000 })),
      hostParticipant,
      DataPacket_Kind.RELIABLE,
      'mj.roomState'
    );
    expect(controller.State.HostSpotlightIdentity).toBeNull();

    controller.Dispose();
  });
});
