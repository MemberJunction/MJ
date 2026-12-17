import { describe, it, expect, vi } from 'vitest';
import { JsonObject, RuntimeValue } from '@memberjunction/interactive-component-types';
import {
  BuildSandboxMessage,
  CreateDestroyMessage,
  CreateErrorMessage,
  CreateEventMessage,
  CreateHeightMessage,
  CreateInitMessage,
  CreateReadyMessage,
  CreateRpcRequestMessage,
  CreateRpcResponseMessage,
  IsSandboxDestroyMessage,
  IsSandboxErrorMessage,
  IsSandboxEventMessage,
  IsSandboxHeightMessage,
  IsSandboxInitMessage,
  IsSandboxMessage,
  IsSandboxMessageType,
  IsSandboxProtocolVersion,
  IsSandboxReadyMessage,
  IsSandboxRpcMethod,
  IsSandboxRpcRequestMessage,
  IsSandboxRpcResponseMessage,
  MessagePortSandboxTransport,
  SANDBOX_PROTOCOL_NAME,
  SANDBOX_PROTOCOL_VERSION,
  SandboxMessage,
  ValidateSandboxMessage,
  WebViewBridgeEndpoint,
  WebViewSandboxTransport,
} from '../sandbox-protocol';

function createInMemoryWebViewPair(): {
  hostEndpoint: WebViewBridgeEndpoint;
  frameEndpoint: WebViewBridgeEndpoint;
} {
  const hostListeners = new Set<(raw: string | JsonObject) => void>();
  const frameListeners = new Set<(raw: string | JsonObject) => void>();

  const hostEndpoint: WebViewBridgeEndpoint = {
    PostMessage: (serialized: string) => {
      for (const listener of Array.from(frameListeners)) {
        listener(serialized);
      }
    },
    Subscribe: (listener) => {
      hostListeners.add(listener);
      return () => hostListeners.delete(listener);
    },
  };

  const frameEndpoint: WebViewBridgeEndpoint = {
    PostMessage: (serialized: string) => {
      for (const listener of Array.from(hostListeners)) {
        listener(serialized);
      }
    },
    Subscribe: (listener) => {
      frameListeners.add(listener);
      return () => frameListeners.delete(listener);
    },
  };

  return { hostEndpoint, frameEndpoint };
}

describe('SandboxProtocol', () => {
  const channelId = 'chan-test-1';

  describe('protocol version & type guards', () => {
    it('validates SANDBOX_PROTOCOL_VERSION and rejects mismatched versions', () => {
      expect(IsSandboxProtocolVersion(SANDBOX_PROTOCOL_VERSION)).toBe(true);
      expect(IsSandboxProtocolVersion(2 as RuntimeValue)).toBe(false);
      expect(IsSandboxProtocolVersion('1' as RuntimeValue)).toBe(false);

      expect(IsSandboxMessageType('init')).toBe(true);
      expect(IsSandboxMessageType('rpc-request')).toBe(true);
      expect(IsSandboxMessageType('unknown-type')).toBe(false);

      expect(IsSandboxRpcMethod('RunView')).toBe(true);
      expect(IsSandboxRpcMethod('ExecuteOperation')).toBe(true);
      expect(IsSandboxRpcMethod('EvalArbitraryJs')).toBe(false);
    });

    it('creates and validates all 8 discriminated message types', () => {
      const initMsg = CreateInitMessage(channelId, {
        ComponentName: 'TaskSummaryWidget',
        Code: 'export default () => null;',
        Language: 'tsx',
        AllowedOperations: ['Tasks.Assign'],
      });
      const readyMsg = CreateReadyMessage(channelId, {
        ProtocolVersion: SANDBOX_PROTOCOL_VERSION,
        ComponentName: 'TaskSummaryWidget',
        InitialHeightPx: 240,
      });
      const reqMsg = CreateRpcRequestMessage(channelId, {
        RequestId: 'req-1',
        Method: 'RunView',
        Params: { EntityName: 'MJ: Tasks' },
      });
      const resMsg = CreateRpcResponseMessage(channelId, {
        RequestId: 'req-1',
        Success: true,
        Result: { Success: true, Results: [] },
      });
      const evtMsg = CreateEventMessage(channelId, {
        EventName: 'RecordOpenRequested',
        Args: { EntityName: 'MJ: Tasks', ID: '123' },
      });
      const heightMsg = CreateHeightMessage(channelId, { HeightPx: 420, WidthPx: 640 });
      const errMsg = CreateErrorMessage(channelId, {
        Code: 'OPERATION_NOT_ALLOWED',
        Message: 'Denied',
        Source: 'policy',
        Recoverable: true,
      });
      const destroyMsg = CreateDestroyMessage(channelId, { Reason: 'unmount' });

      expect(IsSandboxInitMessage(initMsg)).toBe(true);
      expect(IsSandboxReadyMessage(readyMsg)).toBe(true);
      expect(IsSandboxRpcRequestMessage(reqMsg)).toBe(true);
      expect(IsSandboxRpcResponseMessage(resMsg)).toBe(true);
      expect(IsSandboxEventMessage(evtMsg)).toBe(true);
      expect(IsSandboxHeightMessage(heightMsg)).toBe(true);
      expect(IsSandboxErrorMessage(errMsg)).toBe(true);
      expect(IsSandboxDestroyMessage(destroyMsg)).toBe(true);

      // Cross-discrimination remains strictly mutually exclusive
      expect(IsSandboxReadyMessage(initMsg)).toBe(false);
      expect(IsSandboxRpcRequestMessage(resMsg)).toBe(false);
    });

    it('rejects malformed envelopes, unknown protocols, and invalid payloads', () => {
      expect(IsSandboxMessage(null)).toBe(false);
      expect(IsSandboxMessage('string-payload')).toBe(false);

      const wrongProtocol = {
        Protocol: 'other-protocol',
        Version: 1,
        ChannelId: channelId,
        Type: 'ready',
        Payload: { ProtocolVersion: 1 },
      };
      expect(ValidateSandboxMessage(wrongProtocol).Valid).toBe(false);

      const wrongVersion = {
        Protocol: SANDBOX_PROTOCOL_NAME,
        Version: 99,
        ChannelId: channelId,
        Type: 'ready',
        Payload: { ProtocolVersion: 1 },
      };
      expect(ValidateSandboxMessage(wrongVersion).Valid).toBe(false);

      const negativeHeight = {
        Protocol: SANDBOX_PROTOCOL_NAME,
        Version: SANDBOX_PROTOCOL_VERSION,
        ChannelId: channelId,
        Type: 'height',
        Payload: { HeightPx: -10 },
      };
      expect(ValidateSandboxMessage(negativeHeight).Valid).toBe(false);

      const badRpcMethod = {
        Protocol: SANDBOX_PROTOCOL_NAME,
        Version: SANDBOX_PROTOCOL_VERSION,
        ChannelId: channelId,
        Type: 'rpc-request',
        Payload: { RequestId: 'r1', Method: 'NotAllowed', Params: {} },
      };
      expect(ValidateSandboxMessage(badRpcMethod).Valid).toBe(false);
    });

    it('throws when building a message with empty ChannelId', () => {
      expect(() => BuildSandboxMessage('   ', 'destroy', {})).toThrow(/ChannelId/i);
    });
  });

  describe('MessagePortSandboxTransport', () => {
    it('delivers valid messages across a real MessageChannel and drops foreign traffic', async () => {
      const channel = new MessageChannel();
      const onInvalidHost = vi.fn();
      const hostTransport = new MessagePortSandboxTransport(channel.port1, channelId, {
        OnInvalidMessage: onInvalidHost,
      });
      const frameTransport = new MessagePortSandboxTransport(channel.port2, channelId);

      const receivedByHost: SandboxMessage[] = [];
      const receivedByFrame: SandboxMessage[] = [];
      hostTransport.Subscribe((msg) => receivedByHost.push(msg));
      frameTransport.Subscribe((msg) => receivedByFrame.push(msg));

      const initMsg = CreateInitMessage(channelId, {
        ComponentName: 'WorkspaceDashboard',
        Code: 'export default function C() { return null; }',
        Language: 'tsx',
      });
      hostTransport.Send(initMsg);

      const readyMsg = CreateReadyMessage(channelId, {
        ProtocolVersion: SANDBOX_PROTOCOL_VERSION,
        ComponentName: 'WorkspaceDashboard',
      });
      frameTransport.Send(readyMsg);

      // Inject a foreign message with mismatched ChannelId directly on port2
      channel.port2.postMessage({
        Protocol: SANDBOX_PROTOCOL_NAME,
        Version: SANDBOX_PROTOCOL_VERSION,
        ChannelId: 'other-channel',
        Type: 'ready',
        Payload: { ProtocolVersion: 1 },
      });

      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(receivedByFrame).toHaveLength(1);
      expect(IsSandboxInitMessage(receivedByFrame[0])).toBe(true);
      expect(receivedByHost).toHaveLength(1);
      expect(IsSandboxReadyMessage(receivedByHost[0])).toBe(true);
      expect(onInvalidHost).toHaveBeenCalledTimes(1);

      hostTransport.Close();
      frameTransport.Close();
      expect(hostTransport.IsClosed).toBe(true);
      expect(() => hostTransport.Send(initMsg)).toThrow(/closed/i);
    });

    it('refuses sending messages whose ChannelId does not match the transport', () => {
      const channel = new MessageChannel();
      const transport = new MessagePortSandboxTransport(channel.port1, channelId);
      const foreignMsg = CreateDestroyMessage('different-channel', {});
      expect(() => transport.Send(foreignMsg)).toThrow(/Channel mismatch/i);
      transport.Close();
      channel.port2.close();
    });
  });

  describe('WebViewSandboxTransport', () => {
    it('serializes over JSON string WebView endpoints and ignores malformed payloads', () => {
      const { hostEndpoint, frameEndpoint } = createInMemoryWebViewPair();
      const onInvalid = vi.fn();
      const hostTransport = new WebViewSandboxTransport(hostEndpoint, channelId, {
        OnInvalidMessage: onInvalid,
      });
      const frameTransport = new WebViewSandboxTransport(frameEndpoint, channelId);

      const frameInbox: SandboxMessage[] = [];
      const hostInbox: SandboxMessage[] = [];
      frameTransport.Subscribe((msg) => frameInbox.push(msg));
      hostTransport.Subscribe((msg) => hostInbox.push(msg));

      hostTransport.Send(
        CreateInitMessage(channelId, {
          ComponentName: 'MobileSummary',
          Code: 'export default () => null;',
          Language: 'jsx',
        }),
      );
      frameTransport.Send(CreateHeightMessage(channelId, { HeightPx: 320 }));

      // Malformed JSON and wrong-channel message injected into host endpoint
      frameEndpoint.PostMessage('{not-valid-json');
      frameEndpoint.PostMessage(JSON.stringify(CreateHeightMessage('wrong-channel', { HeightPx: 100 })));

      expect(frameInbox).toHaveLength(1);
      expect(IsSandboxInitMessage(frameInbox[0])).toBe(true);
      expect(hostInbox).toHaveLength(1);
      expect(IsSandboxHeightMessage(hostInbox[0])).toBe(true);
      expect(onInvalid).toHaveBeenCalledTimes(2);

      hostTransport.Close();
      frameTransport.Close();
      expect(() => frameTransport.Send(CreateDestroyMessage(channelId))).toThrow(/closed/i);
    });
  });
});
