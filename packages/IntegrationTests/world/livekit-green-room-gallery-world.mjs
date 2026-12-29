// @world-module core-mj/livekit-green-room-gallery
/**
 * Multi-entity world fixture for LiveKit Pre-Join Green Room UserInfoEngine settings,
 * 9/16/25 gallery pagination with speaker bubbling & Host Spotlight (`mj.roomState`),
 * and Explorer cross-tab Floating PiP session state.
 */
export const LIVEKIT_GREEN_ROOM_GALLERY_WORLD = {
  Companies: [
    { ID: '21111111-1111-4111-8111-333333330001', Name: 'Horizon Financial Advisors' },
    { ID: '21111111-1111-4111-8111-333333330002', Name: 'Meridian Health Partners' },
  ],
  Users: [
    {
      ID: '41111111-1111-4111-8111-333333330001',
      CompanyID: '21111111-1111-4111-8111-333333330001',
      Name: 'Alice Host',
      Role: 'Host',
      GreenRoomSettings: {
        MicrophoneOn: true,
        CameraOn: true,
        MicrophoneDeviceID: 'mic-shure-mv7',
        CameraDeviceID: 'cam-sony-zv',
        SpeakerDeviceID: 'spk-studio-display',
        BackgroundEffect: 'blur',
        BackgroundImageUrl: null,
        NoiseFilterEnabled: true,
      },
    },
    {
      ID: '41111111-1111-4111-8111-333333330002',
      CompanyID: '21111111-1111-4111-8111-333333330001',
      Name: 'Ben Presenter',
      Role: 'Attendee',
      GreenRoomSettings: {
        MicrophoneOn: true,
        CameraOn: false,
        MicrophoneDeviceID: 'mic-airpods',
        CameraDeviceID: null,
        SpeakerDeviceID: 'spk-airpods',
        BackgroundEffect: 'image',
        BackgroundImageUrl: 'https://assets.example.test/bg-slate.svg',
        NoiseFilterEnabled: false,
      },
    },
    {
      ID: '41111111-1111-4111-8111-333333330003',
      CompanyID: '21111111-1111-4111-8111-333333330002',
      Name: 'Carla Mobile',
      Role: 'Attendee',
      UserAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15',
      GreenRoomSettings: {
        MicrophoneOn: false,
        CameraOn: true,
        MicrophoneDeviceID: 'default',
        CameraDeviceID: 'front-camera',
        SpeakerDeviceID: null,
        BackgroundEffect: 'none',
        BackgroundImageUrl: null,
        NoiseFilterEnabled: true,
      },
    },
  ],
  Participants: Array.from({ length: 22 }, (_, index) => ({
    Identity: index === 0 ? 'alice-host' : `attendee-${String(index).padStart(2, '0')}`,
    DisplayName: index === 0 ? 'Alice Host' : `Attendee ${index}`,
    IsLocal: index === 0,
    Role: index === 0 ? 'host' : 'participant',
    HasVideo: index % 2 === 0,
    IsSpeaking: index === 18,
    IsScreenSharing: index === 12,
  })),
  NavigationTransitions: [
    { FromTab: 'MeetingsResource', ToTab: 'Dashboards', ExpectFloatingPipVisible: true },
    { FromTab: 'Dashboards', ToTab: 'MeetingsResource', ExpectFloatingPipVisible: false },
  ],
};

export function countLiveKitGreenRoomGalleryWorldRecords() {
  return (
    LIVEKIT_GREEN_ROOM_GALLERY_WORLD.Companies.length +
    LIVEKIT_GREEN_ROOM_GALLERY_WORLD.Users.length +
    LIVEKIT_GREEN_ROOM_GALLERY_WORLD.Participants.length +
    LIVEKIT_GREEN_ROOM_GALLERY_WORLD.NavigationTransitions.length
  );
}
