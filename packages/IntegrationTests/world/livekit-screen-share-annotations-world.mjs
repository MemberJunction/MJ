// @world-module core-mj/livekit-screen-share-annotations
/**
 * Multi-entity world fixture for Screen Share Audio, contentHint, Host SharePolicy,
 * and normalized 0..1 mj.annotate SVG vector annotations across viewports.
 */
export const LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD = {
  Companies: [
    { ID: '31111111-1111-4111-8111-444444440001', Name: 'Apex Systems Group' },
    { ID: '31111111-1111-4111-8111-444444440002', Name: 'Northstar Architecture Studio' },
  ],
  Users: [
    {
      ID: '51111111-1111-4111-8111-444444440001',
      CompanyID: '31111111-1111-4111-8111-444444440001',
      Identity: 'user-host-1',
      DisplayName: 'Elena Vance (Host)',
      Role: 'host',
    },
    {
      ID: '51111111-1111-4111-8111-444444440002',
      CompanyID: '31111111-1111-4111-8111-444444440001',
      Identity: 'user-presenter-1',
      DisplayName: 'Marcus Chen (Presenter)',
      Role: 'participant',
    },
    {
      ID: '51111111-1111-4111-8111-444444440003',
      CompanyID: '31111111-1111-4111-8111-444444440002',
      Identity: 'user-reviewer-1',
      DisplayName: 'Priya Nair (Reviewer)',
      Role: 'participant',
    },
    {
      ID: '51111111-1111-4111-8111-444444440004',
      CompanyID: '31111111-1111-4111-8111-444444440002',
      Identity: 'user-guest-1',
      DisplayName: 'Devon Brooks (Guest)',
      Role: 'participant',
    },
  ],
  SharePresets: [
    {
      Name: 'Architecture Deck (detail, no audio)',
      PreferredSurface: 'tab',
      IncludeAudio: false,
      ContentHint: 'detail',
      ExpectedVideoHint: 'detail',
      ExpectAudioTrack: false,
    },
    {
      Name: 'Product Demo Video (motion, with tab audio)',
      PreferredSurface: 'tab',
      IncludeAudio: true,
      ContentHint: 'motion',
      ExpectedVideoHint: 'motion',
      ExpectAudioTrack: true,
    },
  ],
  Viewports: [
    { Name: 'Desktop 16:9', ContainerWidth: 1920, ContainerHeight: 1080, MediaWidth: 1920, MediaHeight: 1080 },
    { Name: 'Laptop 16:10', ContainerWidth: 1280, ContainerHeight: 800, MediaWidth: 1920, MediaHeight: 1080 },
    { Name: 'Tablet Portrait', ContainerWidth: 800, ContainerHeight: 900, MediaWidth: 1920, MediaHeight: 1080 },
    { Name: 'Mobile Portrait', ContainerWidth: 390, ContainerHeight: 844, MediaWidth: 1920, MediaHeight: 1080 },
  ],
  AnnotationStrokes: [
    {
      ID: 'stroke-pen-1',
      AuthorIdentity: 'user-presenter-1',
      Tool: 'pen',
      Color: 'var(--mj-status-error)',
      Width: 4,
      Points: [
        { X: 0.1, Y: 0.2 },
        { X: 0.35, Y: 0.45 },
      ],
      CreatedAt: 1700000001000,
    },
    {
      ID: 'stroke-highlighter-1',
      AuthorIdentity: 'user-reviewer-1',
      Tool: 'highlighter',
      Color: 'var(--mj-status-warning)',
      Width: 4,
      Points: [
        { X: 0.2, Y: 0.3 },
        { X: 0.6, Y: 0.3 },
      ],
      CreatedAt: 1700000001100,
    },
    {
      ID: 'stroke-arrow-1',
      AuthorIdentity: 'user-reviewer-1',
      Tool: 'arrow',
      Color: 'var(--mj-brand-primary)',
      Width: 4,
      Points: [
        { X: 0.25, Y: 0.75 },
        { X: 0.65, Y: 0.5 },
      ],
      CreatedAt: 1700000001200,
    },
    {
      ID: 'stroke-box-1',
      AuthorIdentity: 'user-host-1',
      Tool: 'box',
      Color: 'var(--mj-status-success)',
      Width: 4,
      Points: [
        { X: 0.4, Y: 0.4 },
        { X: 0.8, Y: 0.8 },
      ],
      CreatedAt: 1700000001300,
    },
    {
      ID: 'stroke-laser-1',
      AuthorIdentity: 'user-host-1',
      Tool: 'laser',
      Color: 'var(--mj-status-error)',
      Width: 4,
      Points: [{ X: 0.5, Y: 0.5 }],
      CreatedAt: 1700000001400,
    },
  ],
  PolicyTransitions: [
    { Policy: 'Everyone', ActorRole: 'participant', ExpectAllowed: true },
    { Policy: 'HostOnly', ActorRole: 'participant', ExpectAllowed: false },
    { Policy: 'HostOnly', ActorRole: 'host', ExpectAllowed: true },
  ],
};

export function countLiveKitScreenShareAnnotationsWorldRecords() {
  return (
    LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD.Companies.length +
    LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD.Users.length +
    LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD.SharePresets.length +
    LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD.Viewports.length +
    LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD.AnnotationStrokes.length +
    LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD.PolicyTransitions.length
  );
}
