/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot, Root } from 'react-dom/client';
// @ts-expect-error -- @babel/standalone ships no bundled TypeScript declarations
import * as BabelStandalone from '@babel/standalone';
import { ComponentSpec, JsonObject, ResolveComponentLanguage, ValidateComponentLanguageSpec } from '@memberjunction/interactive-component-types';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  ComponentCompiler,
  ComponentRegistry,
  ResolveBabelFilename,
  ResolveBabelPresetsForLanguage,
  ResolveSpecCodeLanguage,
  RuntimeContext,
  TSX_BABEL_PRESET,
} from '@memberjunction/react-runtime';
import { BridgeDataProvider } from '../lib/sandbox/bridge-data-provider';
import { ComponentFrameHost } from '../lib/sandbox/component-frame-host';
import {
  CreateReadyMessage,
  CreateRpcRequestMessage,
  IsSandboxDestroyMessage,
  IsSandboxInitMessage,
  IsSandboxRpcResponseMessage,
  SANDBOX_PROTOCOL_VERSION,
  SandboxErrorPayload,
  SandboxInitMessage,
  SandboxMessage,
  SandboxMessageHandler,
  SandboxTransportAdapter,
  SandboxTransportKind,
} from '../lib/sandbox/sandbox-protocol';
import { MJReactComponent } from '../lib/components/mj-react-component.component';
import { AngularAdapterService } from '../lib/services/angular-adapter.service';
import { ReactBridgeService } from '../lib/services/react-bridge.service';

interface BabelTransformOptions {
  presets?: Array<string | [string, Record<string, string | boolean>]>;
  plugins?: Array<string | [string, Record<string, string | boolean>]>;
  filename?: string;
  sourceMaps?: boolean;
  sourceType?: 'script' | 'module' | 'unambiguous';
}

interface BabelStandaloneModule {
  transform(code: string, options?: BabelTransformOptions): { code?: string | null };
  availablePresets?: Record<string, object>;
}

interface ConnectedSandboxPair {
  hostTransport: SandboxTransportAdapter;
  frameTransport: SandboxTransportAdapter;
  hostSentMessages: SandboxMessage[];
  frameSend: (msg: SandboxMessage) => void;
}

interface PrimitiveHostComponents {
  Surface: (props: { Level?: string; children?: React.ReactNode }) => React.ReactElement;
  Card: (props: { children?: React.ReactNode }) => React.ReactElement;
  Badge: (props: { Tone?: string; children?: React.ReactNode }) => React.ReactElement;
  Metric: (props: { Label: string; Value: string | number }) => React.ReactElement;
  Icon: (props: { Name: string }) => React.ReactElement;
}

const BABEL_INSTANCE = BabelStandalone as BabelStandaloneModule;

function createConnectedSandboxPair(channelId: string): ConnectedSandboxPair {
  const hostHandlers = new Set<SandboxMessageHandler>();
  const frameHandlers = new Set<SandboxMessageHandler>();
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
      for (const handler of Array.from(frameHandlers)) {
        handler(message);
      }
    },
    Subscribe: (handler: SandboxMessageHandler) => {
      hostHandlers.add(handler);
      return () => hostHandlers.delete(handler);
    },
    Close: () => {
      closed = true;
      hostHandlers.clear();
      frameHandlers.clear();
    },
  };

  const frameTransport: SandboxTransportAdapter = {
    TransportKind: 'custom' as SandboxTransportKind,
    ChannelId: channelId,
    get IsClosed() {
      return closed;
    },
    Send: (message: SandboxMessage) => {
      for (const handler of Array.from(hostHandlers)) {
        handler(message);
      }
    },
    Subscribe: (handler: SandboxMessageHandler) => {
      frameHandlers.add(handler);
      return () => frameHandlers.delete(handler);
    },
    Close: () => {
      closed = true;
      hostHandlers.clear();
      frameHandlers.clear();
    },
  };

  return {
    hostTransport,
    frameTransport,
    hostSentMessages,
    frameSend: (msg: SandboxMessage) => frameTransport.Send(msg),
  };
}

function createCompiledElement<TProps extends object>(
  component: React.ComponentType<TProps> | ((props: TProps) => React.ReactNode) | object,
  props: TProps,
): React.ReactElement {
  return React.createElement(component as React.ComponentType<TProps>, props);
}

function createReactRuntimeContext(): RuntimeContext {
  return {
    React,
    ReactDOM: { createRoot },
    libraries: {},
  };
}

function createHostPrimitives(): PrimitiveHostComponents {
  return {
    Surface: ({ Level = 'base', children }) =>
      React.createElement('section', { className: `mj-surface mj-surface-${Level}`, 'data-primitive': 'surface' }, children),
    Card: ({ children }) => React.createElement('article', { className: 'mj-card', 'data-primitive': 'card' }, children),
    Badge: ({ Tone = 'neutral', children }) =>
      React.createElement('span', { className: `mj-badge mj-badge-tone-${Tone}`, 'data-primitive': 'badge' }, children),
    Metric: ({ Label, Value }) =>
      React.createElement(
        'div',
        { className: 'mj-metric', 'data-primitive': 'metric' },
        React.createElement('span', { className: 'mj-metric-label' }, Label),
        React.createElement('strong', { className: 'mj-metric-value' }, String(Value)),
      ),
    Icon: ({ Name }) => React.createElement('i', { className: `mj-icon mj-icon-${Name}`, 'aria-hidden': 'true' }),
  };
}

function buildLegacyOmittedLanguageSpec(): ComponentSpec {
  return {
    name: 'LegacyAccountSummary',
    title: 'Legacy Account Summary',
    description: 'Pre-Wave-S0 JSX component omitting language and operations metadata',
    type: 'report',
    location: 'embedded',
    code: `
      function LegacyAccountSummary({ data, styles }) {
        const [expanded, setExpanded] = useState(false);
        const rows = data?.rows || [];
        return (
          <div
            data-testid="legacy-summary"
            style={{ color: styles?.colors?.text || 'var(--mj-text-primary)' }}
          >
            <h2>{data?.accountName || 'Unnamed Account'}</h2>
            <span data-testid="legacy-count">{rows.length}</span>
            <button type="button" onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Collapse' : 'Expand'}
            </button>
          </div>
        );
      }
    `,
    functionalRequirements: 'Renders account summary and row count',
    technicalDesign: 'Plain JSX without language field',
    exampleUsage: '<LegacyAccountSummary />',
    dataRequirements: {
      mode: 'views',
      entities: [
        {
          name: 'MJ: Tasks',
          displayFields: ['ID', 'Name'],
          fieldMetadata: [],
          permissionLevelNeeded: ['read'],
        },
      ],
      queries: [],
    },
  };
}

function buildExplicitJsxPrimitivesSpec(): ComponentSpec {
  return {
    name: 'ExplicitJsxPrimitivesWidget',
    title: 'Explicit JSX Primitives Widget',
    description: 'Explicit JSX component consuming host props.primitives and allowlisted utilities.ops',
    type: 'widget',
    location: 'embedded',
    language: 'jsx',
    code: `
      function ExplicitJsxPrimitivesWidget({ data, primitives, components, utilities }) {
        const { Surface, Card, Badge, Metric, Icon } = primitives;
        const [opStatus, setOpStatus] = useState('idle');

        async function runAllowed() {
          const res = await utilities.ops.Execute('Tasks.Reassign', { taskId: data.taskId, assigneeId: 'u-2' });
          setOpStatus(res.Success ? res.ResultCode : (res.ErrorMessage || res.ResultCode));
        }

        return (
          <Surface Level="elevated">
            <Card>
              <Icon Name="check" />
              <Badge Tone="info">JSX-Explicit</Badge>
              <Metric Label={data.label} Value={data.count} />
              <span data-testid="op-status">{opStatus}</span>
              <button type="button" data-testid="run-allowed-btn" onClick={runAllowed}>Reassign</button>
            </Card>
          </Surface>
        );
      }
    `,
    functionalRequirements: 'Renders host primitives and invokes Tasks.Reassign',
    technicalDesign: 'Explicit JSX using props.primitives and utilities.ops',
    exampleUsage: '<ExplicitJsxPrimitivesWidget />',
    dataRequirements: {
      mode: 'views',
      entities: [
        {
          name: 'MJ: Tasks',
          displayFields: ['ID', 'Name'],
          fieldMetadata: [],
          permissionLevelNeeded: ['read'],
        },
      ],
      queries: [],
      operations: [{ operationKey: 'Tasks.Reassign', executionMode: 'Sync' }],
    },
  };
}

function buildTsxGenericSpec(): ComponentSpec {
  return {
    name: 'TsxTelemetryCard',
    title: 'TSX Telemetry Card',
    description: 'Typed TSX component using TypeScript interfaces, generics, and props.primitives',
    type: 'widget',
    location: 'embedded',
    language: 'tsx',
    erasableSyntaxOnly: true,
    tsxMetadata: {
      erasableSyntaxOnly: true,
      jsxTransform: 'react',
      targetTypeScriptVersion: '5.9',
    },
    code: `
      interface TelemetryMetric {
        ID: string;
        Label: string;
        Total: number;
      }

      type TelemetryTone = 'success' | 'warning';

      interface GenericEnvelopeProps<TItem> {
        heading: string;
        items: readonly TItem[];
        formatLabel: (item: TItem) => string;
      }

      const DEFAULT_TONE: TelemetryTone = 'success' as const;

      function GenericSummaryList<TItem>({ heading, items, formatLabel }: GenericEnvelopeProps<TItem>): JSX.Element {
        return (
          <ul data-testid="tsx-generic-list" aria-label={heading}>
            {items.map((entry: TItem, idx: number) => (
              <li key={idx}>{formatLabel(entry)}</li>
            ))}
          </ul>
        );
      }

      function TsxTelemetryCard({
        data,
        primitives,
      }: {
        data: { title: string; metrics: TelemetryMetric[] };
        primitives: {
          Surface: (p: { Level?: string; children?: unknown }) => JSX.Element;
          Card: (p: { children?: unknown }) => JSX.Element;
          Badge: (p: { Tone?: string; children?: unknown }) => JSX.Element;
          Metric: (p: { Label: string; Value: number }) => JSX.Element;
        };
      }): JSX.Element {
        const { Surface, Card, Badge, Metric } = primitives;
        const totalCount: number = data.metrics.reduce((sum: number, m: TelemetryMetric) => sum + m.Total, 0);

        return (
          <Surface Level="base">
            <Card>
              <Badge Tone={DEFAULT_TONE}>TSX-Typed</Badge>
              <Metric Label={data.title} Value={totalCount} />
              <GenericSummaryList<TelemetryMetric>
                heading={data.title}
                items={data.metrics}
                formatLabel={(item: TelemetryMetric) => item.Label + ':' + item.Total}
              />
            </Card>
          </Surface>
        );
      }
    `,
    functionalRequirements: 'Renders strongly-typed telemetry metrics with generics',
    technicalDesign: 'TSX component compiled with Babel typescript preset',
    exampleUsage: '<TsxTelemetryCard />',
    dataRequirements: {
      mode: 'views',
      entities: [
        {
          name: 'MJ: Tasks',
          displayFields: ['ID', 'Name'],
          fieldMetadata: [],
          permissionLevelNeeded: ['read'],
        },
      ],
      queries: [],
      operations: [{ operationKey: 'Metrics.Refresh', executionMode: 'Sync' }],
    },
  };
}

describe('S3-Explorer Back-Compat: Legacy JSX, Explicit JSX (primitives + ops), and TSX Coexistence', () => {
  const activeRoots: Root[] = [];
  const activeContainers: HTMLElement[] = [];
  const activeBridges: BridgeDataProvider[] = [];
  const activePairs: ConnectedSandboxPair[] = [];

  beforeEach(() => {
    const bridgeStub: Pick<ReactBridgeService, 'getReactContext' | 'waitForReactReady'> = {
      getReactContext: vi.fn(() => new Promise<never>(() => {})),
      waitForReactReady: vi.fn(() => new Promise<never>(() => {})),
    };
    const registry = new ComponentRegistry();
    const adapterStub: Pick<AngularAdapterService, 'isInitialized' | 'getRegistry'> = {
      isInitialized: vi.fn(() => false),
      getRegistry: vi.fn(() => registry),
    };

    TestBed.configureTestingModule({
      imports: [CommonModule],
      declarations: [ComponentFrameHost, MJReactComponent],
      providers: [
        { provide: ReactBridgeService, useValue: bridgeStub },
        { provide: AngularAdapterService, useValue: adapterStub },
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
      ],
    });
  });

  afterEach(() => {
    for (const root of activeRoots.splice(0)) {
      root.unmount();
    }
    for (const el of activeContainers.splice(0)) {
      el.remove();
    }
    for (const bridge of activeBridges.splice(0)) {
      bridge.Dispose();
    }
    for (const pair of activePairs.splice(0)) {
      pair.hostTransport.Close();
    }
  });

  function mountReactTree(element: React.ReactElement): HTMLElement {
    const container = document.createElement('div');
    document.body.appendChild(container);
    activeContainers.push(container);
    const root = createRoot(container);
    activeRoots.push(root);
    flushSync(() => {
      root.render(element);
    });
    return container;
  }

  function createFrameHostFixture(): ComponentFixture<ComponentFrameHost> {
    return TestBed.createComponent(ComponentFrameHost);
  }

  describe('Group 1: Omitted codeLanguage defaults cleanly to jsx and compiles/renders legacy specs', () => {
    it('resolves omitted language/codeLanguage to jsx and preserves bit-for-bit compiler behavior', async () => {
      const legacySpec = buildLegacyOmittedLanguageSpec();

      expect(legacySpec.language).toBeUndefined();
      expect(ResolveComponentLanguage(legacySpec)).toBe('jsx');
      expect(ResolveSpecCodeLanguage(legacySpec)).toBe('jsx');
      expect(ResolveSpecCodeLanguage(undefined)).toBe('jsx');
      expect(ValidateComponentLanguageSpec(legacySpec).valid).toBe(true);
      expect(ValidateComponentLanguageSpec(legacySpec).resolved?.language).toBe('jsx');
      expect(ResolveBabelPresetsForLanguage(undefined)).toEqual(['react']);
      expect(ResolveBabelFilename(legacySpec.name, undefined)).toBe('LegacyAccountSummary.jsx');

      const compiler = new ComponentCompiler({ cache: false, sourceMaps: false });
      compiler.SetBabelInstance(BABEL_INSTANCE);

      const compiled = await compiler.Compile({
        componentName: legacySpec.name,
        componentCode: legacySpec.code,
        allLibraries: [],
      });

      expect(compiled.success).toBe(true);
      expect(compiled.component).toBeDefined();

      const runtimeObj = compiled.component!.factory(createReactRuntimeContext());
      const hostEl = mountReactTree(
        createCompiledElement(runtimeObj.component, {
          data: { accountName: 'Northstar Logistics', rows: [{ id: '1' }, { id: '2' }, { id: '3' }] },
          styles: { colors: { text: 'var(--mj-text-primary)' } },
          callbacks: {},
          components: {},
          utilities: {},
        }),
      );

      expect(hostEl.querySelector('[data-testid="legacy-summary"]')?.textContent).toContain('Northstar Logistics');
      expect(hostEl.querySelector('[data-testid="legacy-count"]')?.textContent).toBe('3');
    });

    it('mounts legacy omitted-language specs in ComponentFrameHost with Language="jsx" and empty AllowedOperations', async () => {
      const legacySpec = buildLegacyOmittedLanguageSpec();
      const fixture = createFrameHostFixture();
      let pair!: ConnectedSandboxPair;

      fixture.componentInstance.Component = legacySpec;
      fixture.componentInstance.TransportFactory = (channelId: string) => {
        pair = createConnectedSandboxPair(channelId);
        activePairs.push(pair);
        return pair.hostTransport;
      };
      fixture.detectChanges();

      const initMsg = pair.hostSentMessages.find((m): m is SandboxInitMessage => IsSandboxInitMessage(m));
      expect(initMsg).toBeDefined();
      expect(initMsg!.Payload.Language).toBe('jsx');
      expect(initMsg!.Payload.AllowedOperations).toEqual([]);

      // MJReactComponent defaults to in-realm and mounts ComponentFrameHost when opted into iframe-opaque
      const reactHostFixture = TestBed.createComponent(MJReactComponent);
      reactHostFixture.detectChanges();
      expect(reactHostFixture.componentInstance.SandboxMode).toBe('in-realm');
      reactHostFixture.componentInstance.SandboxMode = 'iframe-opaque';
      reactHostFixture.detectChanges();
      expect(reactHostFixture.componentInstance.SandboxMode).toBe('iframe-opaque');
      expect(reactHostFixture.nativeElement.querySelector('mj-component-frame-host')).not.toBeNull();
      reactHostFixture.destroy();

      // Legacy specs with no operations deny utilities.ops.Execute fail-closed
      const bridge = new BridgeDataProvider(pair.frameTransport, {
        AccessPolicy: fixture.componentInstance.GetAccessPolicy() ?? undefined,
      });
      activeBridges.push(bridge);
      const utilities = bridge.CreateUtilities();
      const denied = await utilities.ops.Execute('Tasks.Reassign', { taskId: 't-1' });
      expect(denied.Success).toBe(false);
      expect(denied.ResultCode).toBe('OPERATION_NOT_ALLOWED');

      fixture.destroy();
    });
  });

  describe('Group 2: Explicit jsx exposes isolated props.primitives and enforces utilities.ops allowlist', () => {
    it('delivers host props.primitives isolated from colliding user components and enforces ops allowlist', async () => {
      const explicitJsxSpec = buildExplicitJsxPrimitivesSpec();
      expect(ResolveSpecCodeLanguage({ codeLanguage: 'jsx' })).toBe('jsx');
      expect(ResolveSpecCodeLanguage(explicitJsxSpec)).toBe('jsx');

      const opExecutor = vi.fn(async (operationKey: string, input: JsonObject) => ({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: { operationKey, taskId: input['taskId'] ?? null },
      }));

      const fixture = createFrameHostFixture();
      let pair!: ConnectedSandboxPair;
      const frameErrors: SandboxErrorPayload[] = [];

      fixture.componentInstance.Component = explicitJsxSpec;
      fixture.componentInstance.OperationExecutor = opExecutor;
      fixture.componentInstance.FrameError.subscribe((err) => frameErrors.push(err));
      fixture.componentInstance.TransportFactory = (channelId: string) => {
        pair = createConnectedSandboxPair(channelId);
        activePairs.push(pair);
        return pair.hostTransport;
      };
      fixture.detectChanges();

      const initMsg = pair.hostSentMessages.find((m): m is SandboxInitMessage => IsSandboxInitMessage(m));
      expect(initMsg?.Payload.Language).toBe('jsx');
      expect(initMsg?.Payload.AllowedOperations).toEqual(['Tasks.Reassign']);

      const bridge = new BridgeDataProvider(pair.frameTransport, {
        AccessPolicy: fixture.componentInstance.GetAccessPolicy() ?? undefined,
      });
      activeBridges.push(bridge);
      const utilities = bridge.CreateUtilities();

      // Compile explicit JSX spec with ComponentCompiler and render with host primitives + colliding user Surface
      const compiler = new ComponentCompiler({ cache: false, sourceMaps: false });
      compiler.SetBabelInstance(BABEL_INSTANCE);
      const compiled = await compiler.Compile({
        componentName: explicitJsxSpec.name,
        componentCode: explicitJsxSpec.code,
        codeLanguage: 'jsx',
        allLibraries: [],
      });
      expect(compiled.success).toBe(true);

      const collidingUserSurface = () => React.createElement('div', { 'data-testid': 'user-colliding-surface' }, 'SHADOWED');
      const runtimeObj = compiled.component!.factory(createReactRuntimeContext());
      const hostEl = mountReactTree(
        createCompiledElement(runtimeObj.component, {
          data: { taskId: 'task-42', label: 'Open Items', count: 7 },
          primitives: createHostPrimitives(),
          components: { Surface: collidingUserSurface },
          utilities,
          callbacks: {},
        }),
      );

      // Host primitives rendered cleanly and were NOT shadowed by colliding user components.Surface
      expect(hostEl.querySelector('[data-testid="user-colliding-surface"]')).toBeNull();
      expect(hostEl.querySelector('.mj-surface-elevated')).not.toBeNull();
      expect(hostEl.querySelector('.mj-badge-tone-info')?.textContent).toBe('JSX-Explicit');
      expect(hostEl.querySelector('.mj-metric-value')?.textContent).toBe('7');

      // Trigger allowlisted utilities.ops.Execute from the rendered JSX button
      const btn = hostEl.querySelector('[data-testid="run-allowed-btn"]') as HTMLButtonElement;
      btn.click();
      await vi.waitFor(() => {
        expect(hostEl.querySelector('[data-testid="op-status"]')?.textContent).toBe('SUCCESS');
      });
      expect(opExecutor).toHaveBeenCalledTimes(1);
      expect(opExecutor).toHaveBeenCalledWith('Tasks.Reassign', { taskId: 'task-42', assigneeId: 'u-2' });

      // Disallowed and wildcard ops fail closed without invoking OperationExecutor
      const disallowedRes = await utilities.ops.Execute('Admin.DropWorkspace', { confirm: true });
      expect(disallowedRes.Success).toBe(false);
      expect(disallowedRes.ResultCode).toBe('OPERATION_NOT_ALLOWED');

      const wildcardRes = await utilities.ops.Execute('Tasks.*', {});
      expect(wildcardRes.Success).toBe(false);
      expect(wildcardRes.ResultCode).toBe('OPERATION_INVALID_KEY');
      expect(opExecutor).toHaveBeenCalledTimes(1);

      // Even if a frame bypasses client preflight and sends raw RPC, host BridgeHostDispatcher rejects it
      const channelId = fixture.componentInstance.GetActiveChannelId()!;
      const rawResponses: SandboxMessage[] = [];
      const unsub = pair.frameTransport.Subscribe((msg) => rawResponses.push(msg));
      pair.frameSend(
        CreateRpcRequestMessage(channelId, {
          RequestId: 'bypass-req-1',
          Method: 'ExecuteOperation',
          Params: { OperationKey: 'Admin.BypassPreflight', Input: {} },
        }),
      );
      await vi.waitFor(() => {
        const rpcResp = rawResponses.find((m) => IsSandboxRpcResponseMessage(m) && m.Payload.RequestId === 'bypass-req-1');
        expect(rpcResp).toBeDefined();
        expect(rpcResp && IsSandboxRpcResponseMessage(rpcResp) ? rpcResp.Payload.Success : undefined).toBe(false);
        expect(rpcResp && IsSandboxRpcResponseMessage(rpcResp) ? rpcResp.Payload.Error?.Code : undefined).toBe('OPERATION_NOT_ALLOWED');
      });
      unsub();
      expect(opExecutor).toHaveBeenCalledTimes(1);
      expect(frameErrors.some((err) => err.Source === 'policy' && err.Code === 'OPERATION_NOT_ALLOWED')).toBe(true);

      fixture.destroy();
    });
  });

  describe('Group 3: TSX with interfaces/generics coexists cleanly with legacy JSX in the same host', () => {
    it('compiles TSX interfaces/generics when codeLanguage="tsx" and rejects them in jsx mode', async () => {
      const tsxSpec = buildTsxGenericSpec();
      expect(ResolveSpecCodeLanguage({ codeLanguage: 'tsx' })).toBe('tsx');
      expect(ResolveSpecCodeLanguage(tsxSpec)).toBe('tsx');
      expect(ResolveBabelPresetsForLanguage('tsx')).toEqual(['react', TSX_BABEL_PRESET]);
      expect(ResolveBabelFilename(tsxSpec.name, 'tsx')).toBe('TsxTelemetryCard.tsx');

      const compiler = new ComponentCompiler({ cache: true, sourceMaps: false });
      compiler.SetBabelInstance(BABEL_INSTANCE);

      // Same TSX source must fail when compiled as legacy JSX
      const rejectedAsJsx = await compiler.Compile({
        componentName: tsxSpec.name,
        componentCode: tsxSpec.code,
        codeLanguage: 'jsx',
        allLibraries: [],
      });
      expect(rejectedAsJsx.success).toBe(false);

      // Compiles cleanly when codeLanguage === 'tsx'
      const compiledTsx = await compiler.Compile({
        componentName: tsxSpec.name,
        componentCode: tsxSpec.code,
        codeLanguage: 'tsx',
        allLibraries: [],
      });
      expect(compiledTsx.success).toBe(true);
      expect(compiledTsx.component).toBeDefined();

      const runtimeObj = compiledTsx.component!.factory(createReactRuntimeContext());
      const hostEl = mountReactTree(
        createCompiledElement(runtimeObj.component, {
          data: {
            title: 'Active Throughput',
            metrics: [
              { ID: 'm-1', Label: 'Northstar', Total: 18 },
              { ID: 'm-2', Label: 'Beacon', Total: 24 },
            ],
          },
          primitives: createHostPrimitives(),
          components: {},
          callbacks: {},
        }),
      );

      expect(hostEl.querySelector('.mj-badge-tone-success')?.textContent).toBe('TSX-Typed');
      expect(hostEl.querySelector('.mj-metric-value')?.textContent).toBe('42');
      expect(hostEl.querySelector('[data-testid="tsx-generic-list"]')?.textContent).toContain('Northstar:18');
      expect(hostEl.querySelector('[data-testid="tsx-generic-list"]')?.textContent).toContain('Beacon:24');
    });

    it('coexists across legacy JSX, TSX, and explicit JSX remounts inside the same ComponentFrameHost instance', async () => {
      const legacySpec = buildLegacyOmittedLanguageSpec();
      const tsxSpec = buildTsxGenericSpec();
      const explicitJsxSpec = buildExplicitJsxPrimitivesSpec();

      const opExecutor = vi.fn(async (operationKey: string) => ({
        Success: true,
        ResultCode: 'OK',
        Output: { operationKey },
      }));

      const transportHistory: ConnectedSandboxPair[] = [];
      const fixture = createFrameHostFixture();
      fixture.componentInstance.OperationExecutor = opExecutor;
      fixture.componentInstance.TransportFactory = (channelId: string) => {
        const pair = createConnectedSandboxPair(channelId);
        activePairs.push(pair);
        transportHistory.push(pair);
        return pair.hostTransport;
      };

      // 1. Mount legacy JSX spec (omitted language)
      fixture.componentInstance.Component = legacySpec;
      fixture.detectChanges();

      const legacyChannel = fixture.componentInstance.GetActiveChannelId()!;
      const legacyPair = transportHistory[0];
      const legacyInit = legacyPair.hostSentMessages.find((m): m is SandboxInitMessage => IsSandboxInitMessage(m));
      expect(legacyInit?.Payload.Language).toBe('jsx');
      expect(legacyInit?.Payload.AllowedOperations).toEqual([]);

      legacyPair.frameSend(
        CreateReadyMessage(legacyChannel, {
          ProtocolVersion: SANDBOX_PROTOCOL_VERSION,
          ComponentName: legacySpec.name,
          InitialHeightPx: 180,
        }),
      );
      fixture.detectChanges();
      expect(fixture.componentInstance.IsReady).toBe(true);
      expect(fixture.componentInstance.FrameHeightPx).toBe(180);

      // 2. Remount the SAME ComponentFrameHost instance to the new TSX spec
      fixture.componentInstance.Component = tsxSpec;
      fixture.detectChanges();

      expect(legacyPair.hostSentMessages.some((m) => IsSandboxDestroyMessage(m))).toBe(true);
      const tsxChannel = fixture.componentInstance.GetActiveChannelId()!;
      expect(tsxChannel).not.toBe(legacyChannel);

      const tsxPair = transportHistory[1];
      const tsxInit = tsxPair.hostSentMessages.find((m): m is SandboxInitMessage => IsSandboxInitMessage(m));
      expect(tsxInit?.Payload.Language).toBe('tsx');
      expect(tsxInit?.Payload.AllowedOperations).toEqual(['Metrics.Refresh']);

      tsxPair.frameSend(
        CreateReadyMessage(tsxChannel, {
          ProtocolVersion: SANDBOX_PROTOCOL_VERSION,
          ComponentName: tsxSpec.name,
          InitialHeightPx: 260,
        }),
      );
      fixture.detectChanges();
      expect(fixture.componentInstance.IsReady).toBe(true);
      expect(fixture.componentInstance.FrameHeightPx).toBe(260);

      // TSX policy allows Metrics.Refresh and denies Tasks.Reassign
      const tsxBridge = new BridgeDataProvider(tsxPair.frameTransport, {
        AccessPolicy: fixture.componentInstance.GetAccessPolicy() ?? undefined,
      });
      activeBridges.push(tsxBridge);
      expect((await tsxBridge.ExecuteOperation('Metrics.Refresh', {})).Success).toBe(true);
      expect((await tsxBridge.ExecuteOperation('Tasks.Reassign', {})).Success).toBe(false);

      // 3. Remount the SAME ComponentFrameHost instance back to explicit JSX spec
      fixture.componentInstance.Component = explicitJsxSpec;
      fixture.detectChanges();

      expect(tsxPair.hostSentMessages.some((m) => IsSandboxDestroyMessage(m))).toBe(true);
      const jsxChannel = fixture.componentInstance.GetActiveChannelId()!;
      expect(jsxChannel).not.toBe(tsxChannel);

      const jsxPair = transportHistory[2];
      const jsxInit = jsxPair.hostSentMessages.find((m): m is SandboxInitMessage => IsSandboxInitMessage(m));
      expect(jsxInit?.Payload.Language).toBe('jsx');
      expect(jsxInit?.Payload.AllowedOperations).toEqual(['Tasks.Reassign']);

      // Explicit JSX policy allows Tasks.Reassign and denies Metrics.Refresh (no policy bleed)
      const jsxBridge = new BridgeDataProvider(jsxPair.frameTransport, {
        AccessPolicy: fixture.componentInstance.GetAccessPolicy() ?? undefined,
      });
      activeBridges.push(jsxBridge);
      expect((await jsxBridge.ExecuteOperation('Tasks.Reassign', { taskId: 't-9' })).Success).toBe(true);
      expect((await jsxBridge.ExecuteOperation('Metrics.Refresh', {})).Success).toBe(false);

      expect(opExecutor).toHaveBeenCalledTimes(2);
      fixture.destroy();
    });
  });
});
