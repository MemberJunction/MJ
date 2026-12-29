import { describe, expect, it } from 'vitest';
import * as coreRegistry from '../topic-registry';
import * as bridgeRegistry from '../../../AI/RealtimeBridge/Providers/LiveKit/src/topic-registry';

describe('LiveKit canonical mj.*/lk.* topic-registry mirror parity & legacy lk-* compat', () => {
  it('maintains byte-for-byte constant parity between @memberjunction/livekit-room-core and @memberjunction/ai-bridge-livekit', () => {
    expect(bridgeRegistry.LIVEKIT_CANONICAL_TOPICS).toEqual(coreRegistry.LIVEKIT_CANONICAL_TOPICS);
    expect(bridgeRegistry.LIVEKIT_LEGACY_TOPICS).toEqual(coreRegistry.LIVEKIT_LEGACY_TOPICS);
    expect(bridgeRegistry.LIVEKIT_LEGACY_TOPIC_TO_CANONICAL).toEqual(coreRegistry.LIVEKIT_LEGACY_TOPIC_TO_CANONICAL);
    expect(bridgeRegistry.LIVEKIT_TOPIC_COMPAT_ALIASES).toEqual(coreRegistry.LIVEKIT_TOPIC_COMPAT_ALIASES);
    expect(bridgeRegistry.LIVEKIT_CANONICAL_ATTRIBUTES).toEqual(coreRegistry.LIVEKIT_CANONICAL_ATTRIBUTES);
    expect(bridgeRegistry.LIVEKIT_AGENT_STATES).toEqual(coreRegistry.LIVEKIT_AGENT_STATES);
  });

  it('defines exact canonical mj.* and lk.* names', () => {
    expect(coreRegistry.LIVEKIT_CANONICAL_TOPICS).toEqual({
      Chat: 'mj.chat',
      Whiteboard: 'mj.whiteboard',
      HandRaised: 'mj.handRaised',
      AgentState: 'lk.agent.state',
    });
    expect(coreRegistry.LIVEKIT_MODERATION_TOPIC).toBe('mj.moderation');
    expect(coreRegistry.LIVEKIT_CANONICAL_ATTRIBUTES).toMatchObject({
      AgentState: 'lk.agent.state',
      AgentInputs: 'lk.agent.inputs',
      AgentOutputs: 'lk.agent.outputs',
      PublishOnBehalf: 'lk.publish_on_behalf',
      SegmentId: 'lk.segment_id',
      TranscribedTrackId: 'lk.transcribed_track_id',
      TranscriptionFinal: 'lk.transcription_final',
      AgentCanSee: 'mj.agentCanSee',
      AgentWatches: 'mj.agentWatches',
      AgentAvatar: 'mj.agentAvatar',
    });
    expect(coreRegistry.LIVEKIT_AGENT_STATES).toEqual(['idle', 'initializing', 'listening', 'thinking', 'speaking']);
  });

  it('normalizes legacy lk-chat, lk-whiteboard, and lk-agent-state onto canonical names with matching predicates', () => {
    expect(coreRegistry.NormalizeLiveKitTopic('lk-chat')).toBe('mj.chat');
    expect(coreRegistry.NormalizeLiveKitTopic('lk-whiteboard')).toBe('mj.whiteboard');
    expect(coreRegistry.NormalizeLiveKitTopic('lk-agent-state')).toBe('lk.agent.state');
    expect(coreRegistry.NormalizeLiveKitTopic('mj.handRaised')).toBe('mj.handRaised');
    expect(coreRegistry.NormalizeLiveKitTopic(undefined)).toBeUndefined();
    expect(coreRegistry.NormalizeLiveKitTopic('   ')).toBe('');

    expect(coreRegistry.IsLegacyLiveKitTopic('lk-chat')).toBe(true);
    expect(coreRegistry.IsLegacyLiveKitTopic('mj.chat')).toBe(false);
    expect(coreRegistry.IsCanonicalLiveKitTopic('mj.chat')).toBe(true);
    expect(coreRegistry.IsCanonicalLiveKitTopic('lk-chat')).toBe(false);

    for (const reg of [coreRegistry, bridgeRegistry]) {
      expect(reg.IsChatTopic('mj.chat')).toBe(true);
      expect(reg.IsChatTopic('lk-chat')).toBe(true);
      expect(reg.IsChatTopic('mj.whiteboard')).toBe(false);

      expect(reg.IsWhiteboardTopic('mj.whiteboard')).toBe(true);
      expect(reg.IsWhiteboardTopic('lk-whiteboard')).toBe(true);
      expect(reg.IsWhiteboardTopic('mj.chat')).toBe(false);

      expect(reg.IsAgentStateTopic('lk.agent.state')).toBe(true);
      expect(reg.IsAgentStateTopic('lk-agent-state')).toBe(true);
      expect(reg.IsAgentStateTopic('mj.chat')).toBe(false);

      expect(reg.IsHandRaisedTopic('mj.handRaised')).toBe(true);
      expect(reg.ReadAgentStateAttribute({ 'lk.agent.state': 'initializing' })).toBe('initializing');
      expect(reg.ReadAgentStateAttribute({ 'lk.agent.state': 'thinking' })).toBe('thinking');
      expect(reg.ReadAgentStateAttribute({ 'lk.agent.state': 'unknown-value' })).toBeNull();
      expect(reg.ReadAgentStateAttribute(undefined)).toBeNull();
    }
  });

  it('validates, serializes, and parses mj.callControl L0 call-control messages', () => {
    expect(coreRegistry.LIVEKIT_CALL_CONTROL_TOPIC).toBe('mj.callControl');
    expect(coreRegistry.IsCallControlTopic('mj.callControl')).toBe(true);
    expect(coreRegistry.IsCallControlTopic('mj.chat')).toBe(false);
    expect(coreRegistry.IsValidCallControlAction('EndVoiceCall')).toBe(true);
    expect(coreRegistry.IsValidCallControlAction('StopScreenShare')).toBe(true);
    expect(coreRegistry.IsValidCallControlAction('StopCamera')).toBe(true);
    expect(coreRegistry.IsValidCallControlAction('UnknownAction')).toBe(false);

    const serialized = coreRegistry.SerializeCallControlMessage({
      Action: 'EndVoiceCall',
      Reason: 'User requested hangup',
      TimestampMs: 1234567890,
    });
    expect(coreRegistry.ParseCallControlMessage(serialized)).toEqual({
      Action: 'EndVoiceCall',
      Reason: 'User requested hangup',
      TimestampMs: 1234567890,
    });
    expect(coreRegistry.ParseCallControlMessage('{"Action":"Invalid"}')).toBeNull();
    expect(coreRegistry.ParseCallControlMessage('not-json')).toBeNull();
  });
});
