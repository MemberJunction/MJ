import { describe, it, expect, vi } from 'vitest';
import {
  BuildMeetAgentCatalog,
  BuildRosterTurnBadge,
  FilterMeetAgentOptions,
  IsAgentModelOverrideAllowed,
  ParseTurnAddressing,
  ParseTurnMode,
  ResolveAgentDefaultModelId,
  ShouldPollTurnState,
  TurnStatePoller,
} from '../index.js';

describe('@memberjunction/mj-livekit-core: agent catalog & turn-taking', () => {
  it('separates active Realtime co-agent from callable targets and merges model config layers', () => {
    const catalog = BuildMeetAgentCatalog(
      [
        {
          ID: 'co-1',
          Name: 'Realtime Co-Agent',
          Description: 'Voice bridge',
          Status: 'Active',
          TypeID: 'type-rt',
          TypeConfiguration: JSON.stringify({ realtime: { modelID: 'gpt-realtime', allowUserModelOverride: false } }),
        },
        {
          ID: 'target-b',
          Name: 'Ops Helper',
          Description: 'Handles ops runbooks',
          Status: 'Active',
          TypeID: 'type-loop',
          TypeConfiguration: JSON.stringify({ realtime: { allowUserModelOverride: true, modelPreference: 'gemini-live' } }),
        },
        {
          ID: 'target-a',
          Name: 'Acme Assistant',
          Description: 'General assistant',
          Status: 'Active',
          TypeID: 'type-loop',
        },
        {
          ID: 'disabled-1',
          Name: 'Archived Agent',
          Description: 'Inactive',
          Status: 'Disabled',
          TypeID: 'type-loop',
        },
      ],
      [
        { ID: 'type-rt', Name: 'Realtime', DefaultConfiguration: JSON.stringify({ realtime: { modelID: 'base-model' } }) },
        { ID: 'type-loop', Name: 'Loop' },
      ],
    );

    expect(catalog.CoAgentID).toBe('co-1');
    expect(catalog.Targets.map(t => t.Name)).toEqual(['Acme Assistant', 'Ops Helper']);
    expect(catalog.Targets[0].AllowModelOverride).toBe(false);
    expect(catalog.Targets[0].DefaultModelId).toBe('gpt-realtime');
    expect(catalog.Targets[1].AllowModelOverride).toBe(true);
    expect(catalog.Targets[1].DefaultModelId).toBe('gemini-live');

    expect(FilterMeetAgentOptions(catalog.Targets, 'runbooks')).toHaveLength(1);
    expect(IsAgentModelOverrideAllowed(null, null, null)).toBe(true);
    expect(ResolveAgentDefaultModelId(null, null, null)).toBeNull();
  });

  it('parses turn options, builds roster turn badges, and polls state safely', async () => {
    expect(ParseTurnMode('Hybrid')).toBe('Hybrid');
    expect(ParseTurnMode('invalid')).toBeNull();
    expect(ParseTurnAddressing('ModelSide')).toBe('ModelSide');
    expect(ParseTurnAddressing('')).toBeNull();
    expect(ShouldPollTurnState(true, 'room-1', 2, false)).toBe(true);
    expect(ShouldPollTurnState(true, 'room-1', 1, false)).toBe(false);
    expect(ShouldPollTurnState(true, 'room-1', 1, true)).toBe(true);

    const state = {
      RoomId: 'room-1',
      AgentSessionIds: ['sess-1'],
      FacilitatorAgentSessionId: null,
      FloorHolderAgentSessionId: 'sess-1',
      FloorHeldSinceMs: Date.now(),
      HumanSpeaking: false,
      PendingHandoffToAgentSessionId: null,
      ConsecutiveAgentTurns: 1,
      MaxConsecutiveAgentTurns: 5,
      LoopCapReached: false,
      BackchannelCount: 0,
      RecentEvents: [],
      Agents: [
        {
          AgentSessionID: 'sess-1',
          SessionBridgeID: 'bridge-1',
          Names: ['Contoso Assist'],
          TurnMode: 'Passive' as const,
          Addressing: 'ModelSide' as const,
          FullDuplex: true,
        },
      ],
    };

    expect(BuildRosterTurnBadge(state, 'BRIDGE-1')).toEqual({
      HasFloor: true,
      HasReservation: false,
      Label: 'Passive · Model-side',
    });

    const fetcher = vi.fn(async () => ({ Success: true, State: state }));
    const poller = new TurnStatePoller(fetcher, 500);
    poller.Start('room-1');
    await vi.waitFor(() => expect(poller.State).not.toBeNull());
    expect(poller.RoomName).toBe('room-1');
    expect(poller.State?.FloorHolderAgentSessionId).toBe('sess-1');
    poller.Dispose();
    expect(poller.IsRunning).toBe(false);
  });
});
