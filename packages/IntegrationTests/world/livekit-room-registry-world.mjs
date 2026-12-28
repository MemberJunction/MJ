// @world-module core-mj/livekit-room-registry
/**
 * Deterministic multi-entity world fixtures for two-MJAPI multi-instance LiveKit coordination,
 * optimistic CAS SIP room claims, extension watcher leadership leases, cross-instance
 * StopLiveKitAgentRoomSession authorization, mj.turn snapshot fallback, and idempotent egress_ended.
 */

export const LIVEKIT_ROOM_REGISTRY_WORLD = {
  Companies: [
    { ID: '77777777-1111-4777-8777-777777770001', Name: 'Northwind Operations LLC' },
    { ID: '77777777-1111-4777-8777-777777770002', Name: 'Contoso Logistics Group' },
  ],
  Instances: [
    { HostInstanceID: 'mjapi-west-1:4001:boot-a' },
    { HostInstanceID: 'mjapi-east-2:4001:boot-b' },
  ],
  Roles: [
    { ID: '77777777-2222-4777-8777-777777770001', Name: 'Room Host' },
    { ID: '77777777-2222-4777-8777-777777770002', Name: 'Meeting Participant' },
    { ID: '77777777-2222-4777-8777-777777770003', Name: 'External Caller' },
  ],
  Users: [
    {
      ID: '77777777-3333-4777-8777-777777770001',
      CompanyID: '77777777-1111-4777-8777-777777770001',
      Name: 'Alice Mercer (Host)',
      Email: 'alice.mercer.lkreg@example.com',
      Role: 'Room Host',
    },
    {
      ID: '77777777-3333-4777-8777-777777770002',
      CompanyID: '77777777-1111-4777-8777-777777770001',
      Name: 'Bob Lin (CoHost)',
      Email: 'bob.lin.lkreg@example.com',
      Role: 'Meeting Participant',
    },
    {
      ID: '77777777-3333-4777-8777-777777770003',
      CompanyID: '77777777-1111-4777-8777-777777770002',
      Name: 'Mallory Shaw (Outsider)',
      Email: 'mallory.shaw.lkreg@example.com',
      Role: 'External Caller',
    },
  ],
  Rooms: [
    {
      RoomName: 'call-lkreg-multi-instance-01',
      Kind: 'SIP',
      CallerNumber: '+14155550101',
      DialedNumber: '+18005550199',
      ParticipantIdentity: 'sip_+14155550101',
    },
    {
      RoomName: 'meet-lkreg-multi-instance-02',
      Kind: 'Meeting',
      BotIdentity: 'agent-sage-multi-02',
      AgentSessionID: '77777777-5555-4777-8777-777777770002',
      SessionBridgeID: '77777777-6666-4777-8777-777777770002',
    },
    {
      RoomName: 'meet-lkreg-egress-03',
      Kind: 'Meeting',
      EgressID: 'EG_MULTI_03',
      RecordingLocation: 's3://mj-recordings/meet-lkreg-egress-03.mp4',
    },
  ],
  WatcherLeaseKey: '__extension__:lkreg-it-watcher',
  PermissionBoundaries: [
    {
      Scenario: 'Two-Instance SIP CAS Claim',
      InstanceA: 'mjapi-west-1:4001:boot-a',
      InstanceB: 'mjapi-east-2:4001:boot-b',
      ExpectedWinnerCount: 1,
    },
    {
      Scenario: 'Cross-Instance StopLiveKitAgentRoomSession',
      Caller: 'mallory.shaw.lkreg@example.com',
      ExpectedAuthorized: false,
    },
    {
      Scenario: 'Cross-Instance StopLiveKitAgentRoomSession',
      Caller: 'alice.mercer.lkreg@example.com',
      ExpectedAuthorized: true,
    },
    {
      Scenario: 'Idempotent egress_ended across instances',
      EgressID: 'EG_MULTI_03',
      ExpectedRegisterCount: 1,
    },
  ],
};

export function countLiveKitRoomRegistryWorldRecords() {
  return (
    LIVEKIT_ROOM_REGISTRY_WORLD.Companies.length +
    LIVEKIT_ROOM_REGISTRY_WORLD.Instances.length +
    LIVEKIT_ROOM_REGISTRY_WORLD.Roles.length +
    LIVEKIT_ROOM_REGISTRY_WORLD.Users.length +
    LIVEKIT_ROOM_REGISTRY_WORLD.Rooms.length +
    LIVEKIT_ROOM_REGISTRY_WORLD.PermissionBoundaries.length +
    4 // cross-stack records created dynamically per run (registry rows, agent session, bridge row, conversation)
  );
}
