import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { MJAIBridgeProviderEntity } from '@memberjunction/core-entities';
import type { ActiveBridgeSession, StartBridgeSessionParams } from '@memberjunction/ai-bridge-server';
import type { IRealtimeSession } from '@memberjunction/ai';
import { LiveKitAgentRoomCoordinator, LIVEKIT_BRIDGE_DRIVER_CLASS, type AgentRoomHostOptions, type BridgeOps, type RealtimeSessionStartContext } from '../livekit-agent-room-coordinator';
import { LiveKitTokenService } from '../livekit-token-service';

const CONFIG = { ServerUrl: 'wss://test.livekit.cloud', ApiKey: 'devkey', ApiSecret: 'devsecretdevsecretdevsecret123456' };

// Module-level so bridge ids stay unique across tests: the coordinator's room roster is a process-wide singleton.
let seq = 0;

function createStubSession(): IRealtimeSession {
  return {
    SendInput: () => {},
    RegisterTools: async () => {},
    OnOutput: () => {},
    OnTranscript: () => {},
    OnToolCall: () => {},
    SendToolResult: async () => {},
    OnInterruption: () => {},
    OnError: () => {},
    OnUsage: () => {},
    Close: async () => {},
  };
}

function makeBridgeOps() {
  const startCalls: StartBridgeSessionParams[] = [];
  const ops = {
    Config: vi.fn(async () => undefined),
    ProviderByDriverClass: vi.fn(() => ({ ID: 'p1', DriverClass: LIVEKIT_BRIDGE_DRIVER_CLASS } as unknown as MJAIBridgeProviderEntity)),
    StartBridgeSession: vi.fn(async (params: StartBridgeSessionParams) => {
      startCalls.push(params);
      return { SessionBridgeID: `bridge-${++seq}` } as unknown as ActiveBridgeSession;
    }),
    StopBridgeSession: vi.fn(async () => true),
    ReconfigureSessionToMeeting: vi.fn(() => true),
  } satisfies BridgeOps;
  return { ops, startCalls };
}

describe('LiveKitAgentRoomCoordinator host options (a host that owns the call)', () => {
  let coordinator: LiveKitAgentRoomCoordinator;
  let factoryCalls: RealtimeSessionStartContext[];
  let sessions: IRealtimeSession[];

  beforeEach(() => {
    coordinator = LiveKitAgentRoomCoordinator.Instance;
    coordinator.SetTokenService(new LiveKitTokenService(CONFIG));
    factoryCalls = [];
    sessions = [];
    coordinator.SetSessionFactory(async (ctx) => {
      factoryCalls.push(ctx);
      const session = createStubSession();
      sessions.push(session);
      return session;
    });
  });

  it('passes the host tools, framing and conversation to the model session', async () => {
    const { ops } = makeBridgeOps();
    coordinator.SetBridgeOps(ops);
    const history = [
      { role: 'user' as const, content: 'Earlier question' },
      { role: 'assistant' as const, content: 'Earlier answer' },
    ];
    const artifacts = [
      { ArtifactID: 'art-1', Name: 'Budget Sheet', Type: 'Sheet', LatestVersionID: 'ver-1', LatestVersionNumber: 1 },
    ];
    const host: AgentRoomHostOptions = {
      HostTools: [{ Name: 'transfer_call', Description: 'x', ParametersSchema: {} }],
      HostFraming: 'You are on a phone call.',
      ConversationID: 'conv-1',
      ConversationMessages: history,
      ConversationArtifacts: artifacts,
    };
    await coordinator.StartAgentRoomSession({ AgentSessionID: 's', RoomName: 'host-room-1', Host: host });
    expect(factoryCalls[0].HostTools).toEqual(expect.arrayContaining(host.HostTools!));
    expect(factoryCalls[0]).toMatchObject({
      ConversationID: 'conv-1',
      ConversationMessages: history,
      ConversationArtifacts: artifacts,
    });
    // The host's framing comes first; model-native mode (the default) appends the room-awareness framing after it.
    expect(factoryCalls[0].HostFraming?.startsWith('You are on a phone call.')).toBe(true);
    expect(factoryCalls[0].HostFraming).toContain('## Room awareness');
    expect(factoryCalls[0].PriorTranscript).toBeUndefined();
  });

  it('hands every model session it opens to the host, so tool handlers can be attached to each', async () => {
    const { ops, startCalls } = makeBridgeOps();
    coordinator.SetBridgeOps(ops);
    const seen: IRealtimeSession[] = [];
    await coordinator.StartAgentRoomSession({
      AgentSessionID: 's',
      RoomName: 'host-room-2',
      Host: { OnModelSession: (s) => seen.push(s), RecoverModelSession: true },
    });
    expect(seen).toEqual([sessions[0]]);

    // The engine re-opens the session after a drop; the replacement is seeded with the transcript and also reaches the host.
    const replacement = await startCalls[0].RecoverRealtimeSession({ PriorTranscript: 'User: hi', Attempt: 1, Reason: 'closed' });
    expect(replacement).toBe(sessions[1]);
    expect(factoryCalls[1].PriorTranscript).toBe('User: hi');
    expect(seen).toEqual([sessions[0], sessions[1]]);
  });

  it('forwards the transcript sink, barge-in policy, join method and direction to the bridge session', async () => {
    const { ops, startCalls } = makeBridgeOps();
    coordinator.SetBridgeOps(ops);
    const sink = vi.fn();
    const onBargeIn = vi.fn();
    await coordinator.StartAgentRoomSession({
      AgentSessionID: 's',
      RoomName: 'host-room-3',
      TurnMode: 'Active',
      Host: { TranscriptSink: sink, OnBargeIn: onBargeIn, JoinMethod: 'InboundRoute', Direction: 'Inbound' },
    });
    expect(startCalls[0]).toMatchObject({ TranscriptSink: sink, OnBargeIn: onBargeIn, JoinMethod: 'InboundRoute', Direction: 'Inbound', TurnMode: 'Active' });
  });

  it('does not offer model recovery unless the host asks for it', async () => {
    const { ops, startCalls } = makeBridgeOps();
    coordinator.SetBridgeOps(ops);
    await coordinator.StartAgentRoomSession({ AgentSessionID: 's', RoomName: 'host-room-4', Host: {} });
    expect(startCalls[0].RecoverRealtimeSession).toBeUndefined();
  });

  it('runs the host\'s end-of-session hook and drops the agent from the room roster when the engine ends the session on its own', async () => {
    const { ops, startCalls } = makeBridgeOps();
    coordinator.SetBridgeOps(ops);
    const ended = vi.fn();
    await coordinator.StartAgentRoomSession({ AgentSessionID: 's', RoomName: 'host-room-5', Host: { OnSessionEnded: ended } });
    await startCalls[0].OnSessionEnded('Janitor');
    expect(ended).toHaveBeenCalledWith('Janitor');
    // The roster is empty again, so ending the room finds no agents to stop.
    expect(await coordinator.StopAllAgentsInRoom('host-room-5')).toBe(0);
  });

  it('gives a plain Meet room (no host options) no turn tools, only the model-native room-awareness framing', async () => {
    const { ops, startCalls } = makeBridgeOps();
    coordinator.SetBridgeOps(ops);
    await coordinator.StartAgentRoomSession({ AgentSessionID: 's', RoomName: 'plain-room-1', AgentName: 'Sage' });
    expect(factoryCalls[0].HostTools).toBeUndefined();
    expect(factoryCalls[0].HostFraming).toContain('You are Sage.');
    expect(startCalls[0].TranscriptSink).toBeUndefined();
    expect(startCalls[0].RecoverRealtimeSession).toBeUndefined();
    expect(startCalls[0].JoinMethod).toBe('OnDemand');
  });
});
