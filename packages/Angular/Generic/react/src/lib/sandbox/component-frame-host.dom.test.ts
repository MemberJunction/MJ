import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CommonModule, DOCUMENT } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { ComponentSpec, JsonObject } from '@memberjunction/interactive-component-types';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { SandboxHostMetadataProvider } from './bridge-data-provider';
import { ComponentFrameHost } from './component-frame-host';
import {
  CreateErrorMessage,
  CreateEventMessage,
  CreateHeightMessage,
  CreateReadyMessage,
  IsSandboxDestroyMessage,
  IsSandboxInitMessage,
  MessagePortSandboxTransport,
  SANDBOX_PROTOCOL_NAME,
  SANDBOX_PROTOCOL_VERSION,
  SandboxMessage,
  SandboxMessageHandler,
  SandboxTransportAdapter,
  SandboxTransportKind,
} from './sandbox-protocol';

function createConnectedPair(channelId: string): {
  hostTransport: SandboxTransportAdapter;
  frameSend: (msg: SandboxMessage) => void;
  hostSentMessages: SandboxMessage[];
} {
  const hostHandlers = new Set<SandboxMessageHandler>();
  const hostSentMessages: SandboxMessage[] = [];
  let closed = false;

  const hostTransport: SandboxTransportAdapter = {
    TransportKind: 'custom' as SandboxTransportKind,
    ChannelId: channelId,
    get IsClosed() {
      return closed;
    },
    Send: (message: SandboxMessage) => {
      hostSentMessages.push(message);
    },
    Subscribe: (handler: SandboxMessageHandler) => {
      hostHandlers.add(handler);
      return () => hostHandlers.delete(handler);
    },
    Close: () => {
      closed = true;
      hostHandlers.clear();
    },
  };

  const frameSend = (msg: SandboxMessage): void => {
    for (const handler of Array.from(hostHandlers)) {
      handler(msg);
    }
  };

  return { hostTransport, frameSend, hostSentMessages };
}

function buildTestSpec(): ComponentSpec {
  return {
    name: 'SandboxMetricCard',
    title: 'Sandbox Metric Card',
    description: 'Displays team KPI metrics inside an opaque sandbox',
    type: 'widget',
    location: 'embedded',
    code: 'export default function Card() { return null; }',
    language: 'tsx',
    functionalRequirements: 'Displays tasks count',
    technicalDesign: 'Uses RunView on MJ: Tasks',
    exampleUsage: '<SandboxMetricCard />',
    dataRequirements: {
      mode: 'views',
      entities: [
        {
          name: 'MJ: Tasks',
          displayFields: ['ID', 'Name', 'DueAt'],
          fieldMetadata: [],
          permissionLevelNeeded: ['read'],
        },
      ],
      queries: [],
      operations: [{ operationKey: 'Tasks.Ping' }],
    },
  };
}

describe('ComponentFrameHost (DOM)', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [CommonModule],
      declarations: [ComponentFrameHost],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
    });
  });

  function createFixture(): ComponentFixture<ComponentFrameHost> {
    return TestBed.createComponent(ComponentFrameHost);
  }

  it('mounts <iframe sandbox="allow-scripts" referrerpolicy="no-referrer"> with strict CSP srcdoc', () => {
    const fixture = createFixture();
    let activePair: ReturnType<typeof createConnectedPair> | null = null;

    fixture.componentInstance.Component = buildTestSpec();
    fixture.componentInstance.FrameConfig = {
      ScriptNonce: 'test-nonce-1',
      ScriptOrigins: ['app://mj-desktop', 'https://cdn.example.com'],
    };
    fixture.componentInstance.TransportFactory = (channelId: string) => {
      activePair = createConnectedPair(channelId);
      return activePair.hostTransport;
    };
    fixture.detectChanges();

    const iframe = fixture.componentInstance.GetFrameElement();
    expect(iframe).not.toBeNull();
    expect(iframe!.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe!.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe!.getAttribute('sandbox')).not.toContain('allow-top-navigation');
    expect(iframe!.getAttribute('sandbox')).not.toContain('allow-forms');
    expect(iframe!.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(iframe!.srcdoc).toContain("default-src 'none'");
    expect(iframe!.srcdoc).toContain("connect-src 'none'");
    expect(iframe!.srcdoc).toContain('app://mj-desktop');
    expect(iframe!.srcdoc).toContain('https://cdn.example.com');

    // Init message was dispatched with AllowedOperations and language
    expect(activePair).not.toBeNull();
    expect(activePair!.hostSentMessages.some((m) => IsSandboxInitMessage(m))).toBe(true);
    const initMsg = activePair!.hostSentMessages.find((m) => IsSandboxInitMessage(m));
    expect(initMsg?.Payload.AllowedOperations).toEqual(['Tasks.Ping']);
  });

  it('uses inject(DOCUMENT) for iframe creation so multi-window hosts isolate per-window documents', () => {
    const injectedDoc = TestBed.inject(DOCUMENT);
    const createSpy = vi.spyOn(injectedDoc, 'createElement');

    const fixture = createFixture();
    fixture.componentInstance.Component = buildTestSpec();
    fixture.componentInstance.TransportFactory = (channelId: string) => createConnectedPair(channelId).hostTransport;
    fixture.detectChanges();

    expect(createSpy).toHaveBeenCalledWith('iframe');
  });

  it('processes ready, height auto-resize, event, error, and destroy lifecycle cleanly', () => {
    const fixture = createFixture();
    let pair!: ReturnType<typeof createConnectedPair>;

    const readyEvents: number[] = [];
    const heightEvents: number[] = [];
    const componentEvents: string[] = [];
    const errorEvents: string[] = [];

    fixture.componentInstance.Component = buildTestSpec();
    fixture.componentInstance.TransportFactory = (channelId: string) => {
      pair = createConnectedPair(channelId);
      return pair.hostTransport;
    };
    fixture.componentInstance.Ready.subscribe((p) => readyEvents.push(p.ProtocolVersion));
    fixture.componentInstance.HeightChanged.subscribe((p) => heightEvents.push(p.HeightPx));
    fixture.componentInstance.ComponentEvent.subscribe((p) => componentEvents.push(p.EventName));
    fixture.componentInstance.FrameError.subscribe((p) => errorEvents.push(p.Code));

    fixture.detectChanges();
    const channelId = fixture.componentInstance.GetActiveChannelId()!;
    expect(fixture.nativeElement.querySelector('.mj-sandbox-loading')).not.toBeNull();

    // Frame sends ready + initial height
    pair.frameSend(
      CreateReadyMessage(channelId, {
        ProtocolVersion: SANDBOX_PROTOCOL_VERSION,
        ComponentName: 'SandboxMetricCard',
        InitialHeightPx: 280,
      }),
    );
    fixture.detectChanges();

    expect(fixture.componentInstance.IsReady).toBe(true);
    expect(fixture.componentInstance.FrameHeightPx).toBe(280);
    expect(fixture.componentInstance.GetFrameElement()?.style.height).toBe('280px');
    expect(fixture.nativeElement.querySelector('.mj-sandbox-loading')).toBeNull();
    expect(readyEvents).toEqual([1]);

    // Frame sends updated height & upward event
    pair.frameSend(CreateHeightMessage(channelId, { HeightPx: 410 }));
    pair.frameSend(CreateEventMessage(channelId, { EventName: 'RefreshClicked', Args: { tab: 'all' } }));
    fixture.detectChanges();

    expect(heightEvents).toEqual([410]);
    expect(componentEvents).toEqual(['RefreshClicked']);

    // Fatal error surfaces alert UI
    pair.frameSend(
      CreateErrorMessage(channelId, {
        Code: 'RUNTIME_CRASH',
        Message: 'Render failed inside sandbox',
        Source: 'runtime',
        Recoverable: false,
      }),
    );
    fixture.detectChanges();

    expect(fixture.componentInstance.HasError).toBe(true);
    expect(errorEvents).toEqual(['RUNTIME_CRASH']);
    expect(fixture.nativeElement.querySelector('.mj-sandbox-error')?.textContent).toContain('Render failed inside sandbox');

    // Destroy sends destroy message and removes iframe from DOM
    fixture.destroy();
    expect(pair.hostSentMessages.some((m) => IsSandboxDestroyMessage(m))).toBe(true);
    expect(fixture.componentInstance.GetFrameElement()).toBeNull();
  });

  it('threads custom entity metadata cleanly into the sandbox init payload', () => {
    const fixture = createFixture();
    const taskEntity = new EntityInfo({
      ID: 'ent-tasks',
      Name: 'MJ: Tasks',
      Fields: [],
    });
    const dueField = new EntityFieldInfo({
      Name: 'DueAt',
      Type: 'datetime',
    });
    taskEntity.Fields.push(dueField);

    const customProvider: SandboxHostMetadataProvider = {
      Entities: [taskEntity],
      CurrentUser: new UserInfo(undefined, { ID: 'u-custom', Name: 'Custom User' }),
      EntityByName: (name: string) => (name === 'MJ: Tasks' ? taskEntity : undefined),
      GetEntityObject: async () => {
        throw new Error('Not used');
      },
    };

    let capturedInit: SandboxMessage | undefined;
    fixture.componentInstance.HostMetadataProvider = customProvider;
    fixture.componentInstance.Component = buildTestSpec();
    fixture.componentInstance.TransportFactory = (channelId: string) => {
      const pair = createConnectedPair(channelId);
      const origSend = pair.hostTransport.Send.bind(pair.hostTransport);
      pair.hostTransport.Send = (msg: SandboxMessage) => {
        if (IsSandboxInitMessage(msg)) {
          capturedInit = msg;
        }
        origSend(msg);
      };
      return pair.hostTransport;
    };
    fixture.detectChanges();

    expect(capturedInit && IsSandboxInitMessage(capturedInit)).toBe(true);
    if (capturedInit && IsSandboxInitMessage(capturedInit)) {
      const entities = capturedInit.Payload.EntityMetadata as Array<JsonObject>;
      expect(entities).toHaveLength(1);
      expect(entities[0]['Name']).toBe('MJ: Tasks');
    }
  });

  it('connects default MessagePort RPC bridge with zero TransportFactory and zero FrameConfig (CR-1)', async () => {
    const fixture = createFixture();
    fixture.componentInstance.Component = buildTestSpec();
    // Intentionally leave FrameConfig and TransportFactory undefined
    fixture.detectChanges();

    const channelId = fixture.componentInstance.GetActiveChannelId()!;
    const iframe = fixture.componentInstance.GetFrameElement()!;
    const frameConfig = fixture.componentInstance.ActiveFrameConfig!;

    expect(channelId).toBeTruthy();
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frameConfig.BootstrapScriptNonce).toBeDefined();
    expect(frameConfig.ContentSecurityPolicy).toContain(`script-src 'nonce-${frameConfig.BootstrapScriptNonce}'`);
    expect(iframe.srcdoc).toContain(`<script nonce="${frameConfig.BootstrapScriptNonce}">`);
    expect(iframe.srcdoc).toContain("Type !== 'port-transfer'");
    expect(iframe.srcdoc).toContain(JSON.stringify(channelId));

    const postMessageSpy = vi.fn<(message: JsonObject, targetOrigin: string, transfer: Transferable[]) => void>();
    Object.defineProperty(iframe, 'contentWindow', {
      value: { postMessage: postMessageSpy },
      configurable: true,
    });

    iframe.dispatchEvent(new Event('load'));

    expect(postMessageSpy).toHaveBeenCalledTimes(1);
    const [payload, targetOrigin, transferList] = postMessageSpy.mock.calls[0];
    expect(payload['Protocol']).toBe(SANDBOX_PROTOCOL_NAME);
    expect(payload['ChannelId']).toBe(channelId);
    expect(payload['Type']).toBe('port-transfer');
    expect(targetOrigin).toBe('*');
    expect(transferList).toHaveLength(1);
    expect(transferList[0]).toBeInstanceOf(MessagePort);

    const transferredPort = transferList[0] as MessagePort;
    const frameTransport = new MessagePortSandboxTransport(transferredPort, channelId);
    const frameReceived: SandboxMessage[] = [];
    frameTransport.Subscribe((msg) => frameReceived.push(msg));

    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(frameReceived.some((msg) => IsSandboxInitMessage(msg))).toBe(true);

    frameTransport.Send(
      CreateReadyMessage(channelId, {
        ProtocolVersion: SANDBOX_PROTOCOL_VERSION,
        ComponentName: 'SandboxMetricCard',
        InitialHeightPx: 220,
      }),
    );

    await new Promise((resolve) => setTimeout(resolve, 25));
    fixture.detectChanges();

    expect(fixture.componentInstance.IsReady).toBe(true);
    expect(fixture.componentInstance.FrameHeightPx).toBe(220);

    frameTransport.Close();
    fixture.destroy();
  });

  it('resolves MessagePort from doc.defaultView realm so cross-window Electron ports are not dropped from transferList (CR-2)', () => {
    const injectedDoc = TestBed.inject(DOCUMENT);
    const realView = injectedDoc.defaultView!;

    class CrossRealmMessagePort {
      public postMessage = vi.fn();
      public addEventListener = vi.fn();
      public removeEventListener = vi.fn();
      public start = vi.fn();
      public close = vi.fn();
    }

    class CrossRealmMessageChannel {
      public port1 = new CrossRealmMessagePort();
      public port2 = new CrossRealmMessagePort();
    }

    const crossRealmView = new Proxy(realView, {
      get(target, prop) {
        if (prop === 'MessageChannel') {
          return CrossRealmMessageChannel;
        }
        if (prop === 'MessagePort') {
          return CrossRealmMessagePort;
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const viewSpy = vi.spyOn(injectedDoc, 'defaultView', 'get').mockReturnValue(crossRealmView);
    try {
      const fixture = createFixture();
      fixture.componentInstance.Component = buildTestSpec();
      fixture.detectChanges();

      const iframe = fixture.componentInstance.GetFrameElement()!;
      const postMessageSpy = vi.fn<(message: JsonObject, targetOrigin: string, transfer: Transferable[]) => void>();
      Object.defineProperty(iframe, 'contentWindow', {
        value: { postMessage: postMessageSpy },
        configurable: true,
      });

      iframe.dispatchEvent(new Event('load'));

      expect(postMessageSpy).toHaveBeenCalledTimes(1);
      const transferList = postMessageSpy.mock.calls[0][2];
      expect(transferList).toHaveLength(1);
      expect(transferList[0]).toBeInstanceOf(CrossRealmMessagePort);
      expect(transferList[0] instanceof MessagePort).toBe(false);

      fixture.destroy();
    } finally {
      viewSpy.mockRestore();
    }
  });
});
