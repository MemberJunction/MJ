// The Media / Remote Browser channels import standalone Angular surfaces whose partial-compiled libraries
// need the JIT compiler in this node test environment, so load it FIRST.
import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { REALTIME_CHANNEL_CONTRACT_VERSION } from '@memberjunction/ai-core-plus';
import { ArtifactWorkspaceChannel } from '../lib/components/realtime/artifact-workspace/artifact-workspace-channel';
import { ClientContextChannel } from '../lib/components/realtime/channels/client-context-channel';
import { RealtimeWhiteboardChannel } from '../lib/components/realtime/whiteboard/whiteboard-channel';
import { RealtimeMediaChannel } from '../lib/components/realtime/media/media-channel';
import { RemoteBrowserChannel } from '../lib/components/realtime/remote-browser/remote-browser-channel';

/**
 * Descriptor contract for the four channels MJ ships. The point of these tests is the thing a descriptor
 * must never do: change what the model is told natively. Every verb is the channel's native tool, minus the
 * shared prefix, with the native tool name carried through — so the proxy and the native path reach the
 * same executor and no tool name moved.
 */
describe('shipped channel descriptors', () => {
  const channels = [
    { Name: 'Whiteboard', Channel: new RealtimeWhiteboardChannel(), Exposure: 'pixels' },
    { Name: 'Media', Channel: new RealtimeMediaChannel(), Exposure: 'state' },
    { Name: 'RemoteBrowser', Channel: new RemoteBrowserChannel(), Exposure: 'pixels' },
  ];

  for (const { Name, Channel, Exposure } of channels) {
    describe(Name, () => {
      it('is an authored (v2) descriptor keyed by the channel name', () => {
        const d = Channel.GetDescriptor();
        expect(d.Version).toBe(REALTIME_CHANNEL_CONTRACT_VERSION);
        expect(d.Key).toBe(Channel.ChannelName);
        expect(d.DisplayName).toBe(Channel.TabTitle);
        expect(d.Instructions.length).toBeGreaterThan(20);
      });

      it('keeps every native tool name exactly as it was, one verb per tool', () => {
        const d = Channel.GetDescriptor();
        const tools = Channel.GetToolDefinitions();
        expect(d.Verbs.map((v) => v.NativeToolName)).toEqual(tools.map((t) => t.Name));
        expect(d.Verbs.every((v) => v.Name.length > 0 && !v.Name.startsWith(Channel.ToolNamePrefix))).toBe(true);
        expect(d.Verbs.every((v) => v.InvokableBy === 'agent')).toBe(true);
        expect(d.Verbs.map((v) => v.ParametersSchema)).toEqual(tools.map((t) => t.ParametersSchema));
      });

      it('preserves today\'s scoping: on for every session, mounted with the session, and the right exposure ceiling', () => {
        const d = Channel.GetDescriptor();
        expect(d.DefaultAvailability).toBe('all-sessions');
        expect(d.DisplayPolicy).toBe('open-on-start');
        expect(d.MaxExposure).toBe(Exposure);
      });
    });
  }

  it('the whiteboard names its state and the events it emits', () => {
    const d = new RealtimeWhiteboardChannel().GetDescriptor();
    expect(d.Nouns.map((n) => n.Name)).toEqual(['pages']);
    expect(d.Events?.map((e) => e.Name)).toEqual(['state_changed', 'frame_pushed']);
  });

  it('the Remote Browser marks the verbs whose result shows what the page holds, so exposure policy can withhold them; the others only act', () => {
    const flags = Object.fromEntries(
      new RemoteBrowserChannel().GetDescriptor().Verbs.map((v) => [v.NativeToolName, v.ReturnsChannelData ?? null])
    );
    const returning = Object.entries(flags).filter(([, level]) => level !== null);
    expect(Object.fromEntries(returning)).toEqual({
      browser_GetPageText: 'state',
      browser_Inspect: 'state',
      browser_DescribePage: 'pixels',
      browser_LocateElement: 'pixels',
      browser_AchieveGoal: 'state',
    });
    expect(Object.entries(flags).filter(([, level]) => level === null).length).toBeGreaterThan(5);
  });

  it('the whiteboard marks only its widget verbs (they return widget contents) as returning state', () => {
    const returning = new RealtimeWhiteboardChannel().GetDescriptor().Verbs.filter((v) => v.ReturnsChannelData);
    expect(Object.fromEntries(returning.map((v) => [v.NativeToolName, v.ReturnsChannelData]))).toEqual({
      Whiteboard_InspectWidget: 'state',
      Whiteboard_OperateWidget: 'state',
      Whiteboard_CallWidget: 'state',
    });
  });

  it('no other shipped channel has a verb that returns channel data (the media verbs only act and report an id)', () => {
    for (const channel of [new RealtimeMediaChannel()]) {
      expect(channel.GetDescriptor().Verbs.filter((v) => v.ReturnsChannelData)).toEqual([]);
    }
  });

  it('marks only purely read-only channel tools and verbs as read-only (#6391)', () => {
    const browserChannel = new RemoteBrowserChannel();
    const browserReadOnlyTools = browserChannel.GetToolDefinitions().filter((t) => t.ReadsOnly === true).map((t) => t.Name);
    const browserReadOnlyVerbs = browserChannel
      .GetDescriptor()
      .Verbs.filter((v) => browserChannel.IsReadOnlyVerb(v.Name))
      .map((v) => v.NativeToolName);
    expect(browserReadOnlyTools).toEqual([
      'browser_Inspect',
      'browser_GetPageText',
      'browser_DescribePage',
      'browser_LocateElement',
    ]);
    expect(browserReadOnlyVerbs).toEqual(browserReadOnlyTools);
    expect(browserChannel.IsReadOnlyTool('browser_AchieveGoal')).toBe(false);
    expect(browserChannel.IsReadOnlyVerb('AchieveGoal')).toBe(false);

    const boardChannel = new RealtimeWhiteboardChannel();
    expect(boardChannel.GetToolDefinitions().filter((t) => t.ReadsOnly === true).map((t) => t.Name)).toEqual([
      'Whiteboard_InspectWidget',
    ]);
    expect(
      boardChannel
        .GetDescriptor()
        .Verbs.filter((v) => boardChannel.IsReadOnlyVerb(v.Name))
        .map((v) => v.NativeToolName),
    ).toEqual(['Whiteboard_InspectWidget']);
    expect(boardChannel.IsReadOnlyTool('Whiteboard_AddNote')).toBe(false);
    expect(boardChannel.IsReadOnlyTool('Whiteboard_OperateWidget')).toBe(false);

    const mediaChannel = new RealtimeMediaChannel();
    expect(mediaChannel.GetToolDefinitions().filter((t) => t.ReadsOnly === true)).toEqual([]);
    expect(mediaChannel.GetDescriptor().Verbs.filter((v) => mediaChannel.IsReadOnlyVerb(v.Name))).toEqual([]);

    const workspaceChannel = new ArtifactWorkspaceChannel();
    expect(workspaceChannel.GetDescriptor().Verbs.filter((v) => workspaceChannel.IsReadOnlyVerb(v.Name)).map((v) => v.Name)).toEqual(['get_state']);
  });

  it('a subclass that adds a tool gets a verb for it automatically (the descriptor cannot lie)', () => {
    class ExtendedBoard extends RealtimeWhiteboardChannel {
      public override GetToolDefinitions() {
        return [...super.GetToolDefinitions(), { Name: 'Whiteboard_Extra', Description: 'extra', ParametersSchema: { type: 'object' } }];
      }
    }
    const verbs = new ExtendedBoard().GetDescriptor().Verbs;
    expect(verbs.at(-1)).toMatchObject({ Name: 'Extra', NativeToolName: 'Whiteboard_Extra' });
  });

  it('every shipped channel is reachable through the proxy path: its verbs resolve back to native tool names', () => {
    for (const { Channel } of channels) {
      const d = Channel.GetDescriptor();
      expect(new Set(d.Verbs.map((v) => v.Name)).size).toBe(d.Verbs.length); // no verb-name collisions after prefix stripping
    }
  });

  it('the client-context proxy keeps its single stable tool and exposes no verbs', () => {
    const ch = new ClientContextChannel();
    expect(ch.GetToolDefinitions().map((t) => t.Name)).toEqual(['ContextTool']);
    expect(ch.GetDescriptor().Verbs).toEqual([]);
  });
});
