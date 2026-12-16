import assert from 'node:assert/strict';
import * as core from '../../LiveKitRoomCore/dist/index.js';
import * as server from '../../LiveKitRoomServer/dist/index.js';
import * as bridgePkg from '../../AI/RealtimeBridge/Providers/LiveKit/dist/index.js';
import * as agentsPkg from '../../AI/Agents/dist/index.js';
import * as mjCore from '../../MJCore/dist/index.js';
import { LIVEKIT_PROTOCOL_WORLD } from '../world/livekit-protocol-world.mjs';

function decodeJwtPayload(jwt) {
    const [, body] = jwt.split('.');
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
}

/**
 * Cross-stack verification exercising real compiled exports across LiveKitRoomCore,
 * LiveKitRoomServer, ai-bridge-livekit, and ai-agents against a stateful entity store.
 */
export async function runLiveKitProtocolBridgeCheck() {
    let assertionsPassed = 0;

    // 1. Canonical topic & attribute registry parity + 1-release legacy lk-* read compat
    assert.deepEqual(bridgePkg.LIVEKIT_CANONICAL_TOPICS, core.LIVEKIT_CANONICAL_TOPICS);
    assert.deepEqual(bridgePkg.LIVEKIT_CANONICAL_ATTRIBUTES, core.LIVEKIT_CANONICAL_ATTRIBUTES);
    assert.equal(core.NormalizeLiveKitTopic('lk-chat'), 'mj.chat');
    assert.equal(core.NormalizeLiveKitTopic('lk-whiteboard'), 'mj.whiteboard');
    assert.equal(core.NormalizeLiveKitTopic('lk-agent-state'), 'lk.agent.state');
    assert.equal(core.IsChatTopic('lk-chat'), true);
    assert.equal(core.IsHandRaisedTopic('mj.handRaised'), true);
    assertionsPassed++;

    // 2. Selective D7 canUpdateOwnMetadata grant + E2EE refusal
    const lkConfig = {
        ServerUrl: 'wss://livekit.integration.example',
        ApiKey: 'integration-api-key-0001',
        ApiSecret: 'integration-api-secret-0001-0002-0003',
    };
    const tokenService = new server.LiveKitTokenService(lkConfig);
    const hostUser = LIVEKIT_PROTOCOL_WORLD.Users[0];
    const guestUser = LIVEKIT_PROTOCOL_WORLD.Users[1];
    const agent = LIVEKIT_PROTOCOL_WORLD.Agents[0];

    const hostToken = await tokenService.MintToken({
        RoomName: LIVEKIT_PROTOCOL_WORLD.Rooms[0].RoomName,
        Identity: server.LiveKitUserIdentity(hostUser.ID),
        DisplayName: hostUser.Name,
        Role: 'host',
    });
    const participantToken = await tokenService.MintClientToken(
        LIVEKIT_PROTOCOL_WORLD.Rooms[0].RoomName,
        server.LiveKitUserIdentity(guestUser.ID),
        guestUser.Name,
    );
    const botToken = await tokenService.MintBotToken(
        LIVEKIT_PROTOCOL_WORLD.Rooms[0].RoomName,
        `agent-${agent.SessionID}`,
        agent.Name,
        { [core.LIVEKIT_CANONICAL_ATTRIBUTES.AgentState]: 'initializing' },
    );

    assert.equal(decodeJwtPayload(hostToken.Token).video.canUpdateOwnMetadata, undefined);
    assert.equal(decodeJwtPayload(participantToken.Token).video.canUpdateOwnMetadata, undefined);
    assert.equal(decodeJwtPayload(botToken.Token).video.canUpdateOwnMetadata, true);
    assertionsPassed++;

    await assert.rejects(
        () =>
            tokenService.MintBotToken(
                LIVEKIT_PROTOCOL_WORLD.Rooms[1].RoomName,
                `agent-${agent.SessionID}`,
                agent.Name,
                undefined,
                { E2EEEnabled: true },
            ),
        /E2EE/i,
    );
    assertionsPassed++;

    // 3. Server-backed RoomServiceClient.mutePublishedTrack wiring & bot/room protocol
    const muteCalls = [];
    const participantSvc = new server.LiveKitParticipantService(lkConfig, {
        updateParticipant: async () => ({}),
        getParticipant: async (room, identity) => ({
            identity,
            tracks: [{ sid: `TR_MIC_${identity}`, type: 0, source: 2 }],
        }),
        mutePublishedTrack: async (room, identity, trackSid, muted) => {
            muteCalls.push({ room, identity, trackSid, muted });
            return { sid: trackSid, muted };
        },
        listRooms: async (names) => {
            const room = LIVEKIT_PROTOCOL_WORLD.Rooms.find((r) => names?.includes(r.RoomName));
            return room ? [{ name: room.RoomName, metadata: JSON.stringify({ e2eeEnabled: room.E2EEEnabled }) }] : [];
        },
    });
    assert.equal(await participantSvc.IsRoomE2EE(LIVEKIT_PROTOCOL_WORLD.Rooms[1].RoomName), true);
    assert.equal(await participantSvc.IsRoomE2EE(LIVEKIT_PROTOCOL_WORLD.Rooms[0].RoomName), false);
    assertionsPassed++;

    const sdk = new bridgePkg.FakeLiveKitRoomSdk([
        { Identity: server.LiveKitUserIdentity(hostUser.ID), DisplayName: hostUser.Name, Role: 'Host' },
        { Identity: server.LiveKitUserIdentity(guestUser.ID), DisplayName: guestUser.Name, Role: 'Participant' },
    ]);
    sdk.muteParticipant = async (participantId) => {
        const res = await participantSvc.MuteParticipantAudio(LIVEKIT_PROTOCOL_WORLD.Rooms[0].RoomName, participantId, true);
        assert.equal(res.Success, true);
    };

    const bridge = new bridgePkg.LiveKitBridge();
    bridge.SetSdkFactory(() => sdk);
    await bridge.Connect({
        Features: LIVEKIT_PROTOCOL_WORLD.Providers[0].SupportedFeatures,
        ProviderName: 'LiveKit',
        Address: lkConfig.ServerUrl,
        Configuration: {
            AccessToken: botToken.Token,
            BotDisplayName: agent.Name,
        },
    });

    assert.ok(sdk.AttributeUpdates.some((a) => a['lk.agent.state'] === 'initializing'));
    assert.ok(sdk.AttributeUpdates.some((a) => a['lk.agent.state'] === 'listening'));

    await bridge.SendChatMessage('Welcome to the planning sync.');
    assert.deepEqual(sdk.PublishedDataPackets[0], { Text: 'Welcome to the planning sync.', Topic: 'mj.chat' });

    const controls = bridge.GetMeetingControlsEventSource();
    assert.ok(controls);
    const handRaises = [];
    controls.OnHandRaiseChange((id, raised) => handRaises.push({ id, raised }));
    sdk.DriveDataMessage({
        Text: JSON.stringify({ participantId: participantToken.Identity, raised: true }),
        Topic: 'mj.handRaised',
        SenderIdentity: participantToken.Identity,
    });
    assert.deepEqual(handRaises, [{ id: participantToken.Identity, raised: true }]);

    await controls.MuteParticipant(participantToken.Identity);
    assert.equal(sdk.DataMessages.some((m) => m.includes('__mj_mute:')), false);
    assert.deepEqual(muteCalls, [
        {
            room: LIVEKIT_PROTOCOL_WORLD.Rooms[0].RoomName,
            identity: participantToken.Identity,
            trackSid: `TR_MIC_${participantToken.Identity}`,
            muted: true,
        },
    ]);
    assertionsPassed++;

    // 4. ParseParticipantIdentity + unified bridge room transcript sink cross-stack persistence checks (F11-F14)
    assert.deepEqual(agentsPkg.ParseParticipantIdentity(`user-${hostUser.ID}`), {
        Kind: 'user',
        UserID: hostUser.ID,
    });
    assert.deepEqual(agentsPkg.ParseParticipantIdentity(`agent-${agent.SessionID}`), {
        Kind: 'agent',
        AgentSessionID: agent.SessionID,
    });
    assert.deepEqual(agentsPkg.ParseParticipantIdentity(undefined), { Kind: 'unknown' });
    assertionsPassed++;

    const savedConversations = new Map();
    const savedDetails = new Map();
    let entitySeq = 0;
    const prevRunViewProvider = mjCore.RunView.Provider;
    mjCore.RunView.Provider = {
        async RunView(params) {
            if (params.EntityName === 'MJ: Conversations') {
                const matches = Array.from(savedConversations.values());
                return { Success: true, Results: matches };
            }
            if (params.EntityName === 'MJ: Conversation Types') {
                return { Success: true, Results: [{ ID: 'ct-meeting-room', Name: 'Meeting Room', Code: 'MEETING_ROOM' }] };
            }
            return { Success: true, Results: [] };
        },
        async RunViews(paramsArray) {
            return Promise.all(paramsArray.map((p) => this.RunView(p)));
        },
    };
    const provider = {
        GetEntityObject: async (entityName) => {
            const state = {
                ID: `${entityName === 'MJ: Conversations' ? 'conv' : 'det'}-${++entitySeq}`,
                NewRecord() {},
                async Load(id) {
                    const map = entityName === 'MJ: Conversations' ? savedConversations : savedDetails;
                    const existing = map.get(id);
                    if (!existing) return false;
                    for (const [k, v] of Object.entries(existing)) state[k] = v;
                    return true;
                },
                MarkServerAuthoredReply() {},
                async Save() {
                    const map = entityName === 'MJ: Conversations' ? savedConversations : savedDetails;
                    const clean = {};
                    for (const [k, v] of Object.entries(state)) {
                        if (typeof v !== 'function') clean[k] = v;
                    }
                    map.set(state.ID, clean);
                    return true;
                },
                LatestResult: { CompleteMessage: '' },
            };
            return state;
        },
    };
    const contextUser = { ID: hostUser.ID, Name: hostUser.Name, Email: hostUser.Email };
    const sink = agentsPkg.CreateBridgeRoomTranscriptSink({
        ConversationType: 'Meeting Room',
        ApplicationID: 'app-meet',
    });

    try {
        for (const item of LIVEKIT_PROTOCOL_WORLD.TranscriptSequence) {
            const speakerId =
                item.IsAgentSpeech
                    ? `agent-${agent.SessionID}`
                    : server.LiveKitUserIdentity(LIVEKIT_PROTOCOL_WORLD.Users[item.UserIndex].ID);
            await sink(
                {
                    RoomKey: LIVEKIT_PROTOCOL_WORLD.Rooms[0].RoomName,
                    AgentSessionID: agent.SessionID,
                    AgentID: agent.ID,
                    IsAgentSpeech: item.IsAgentSpeech,
                    SpeakerParticipantID: speakerId,
                    Text: item.Text,
                    ReplacesPrevious: item.ReplacesPrevious,
                    IsThought: item.IsThought,
                    Kind: item.Kind,
                    UtteranceStartMs: item.UtteranceStartMs,
                    UtteranceEndMs: item.UtteranceEndMs,
                },
                contextUser,
                provider,
            );
        }

        const details = Array.from(savedDetails.values());
        assert.equal(details.length, 3, 'IsThought dropped and ReplacesPrevious updated row in place');
        assert.equal(details[0].Message, 'Let us review the Q3 pipeline targets together.');
        assert.equal(details[0].UserID, hostUser.ID.toLowerCase());
        assert.equal(details[0].UtteranceStartMs, 1000);
        assert.equal(details[0].UtteranceEndMs, 2100);
        assert.equal(details[1].HiddenToUser, true, 'Kind narration sets HiddenToUser=true');
        assert.equal(details[1].Role, 'AI');
        assert.equal(details[2].UserID, guestUser.ID.toLowerCase());
        assert.equal(details[2].HiddenToUser, false);
        assertionsPassed++;

        await bridge.Disconnect('Explicit');
        return { passed: true, assertionsPassed, persistedDetailCount: details.length };
    } finally {
        mjCore.RunView.Provider = prevRunViewProvider;
    }
}
