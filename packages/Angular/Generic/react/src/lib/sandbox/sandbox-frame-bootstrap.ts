/**
 * @fileoverview Frame-side bootstrap helper for opaque-origin sandboxed interactive components.
 * Consumes a {@link SandboxInitPayload} sent by {@link ComponentFrameHost} and constructs
 * bridged `utilities`, `callbacks`, and host-isolated `primitives` (`L1R`) + `displays`
 * (`L1R`/`L2R`/`L3R`) registries backed by {@link CreateHostUIBundle} and {@link BridgeDataProvider}.
 * @module @memberjunction/ng-react/sandbox
 */

import type {
  ComponentCallbacks,
  JsonArray,
  JsonObject,
  JsonValue,
} from '@memberjunction/interactive-component-types';
import type { MJDisplayRegistry } from '@memberjunction/react-runtime';
import type { UIPrimitiveRegistry } from '@memberjunction/ui-primitives-core/component-spec';
import {
  CreateHostUIBundle,
  type HostReactModule,
} from '../displays/host-registries';
import {
  BridgeDataProvider,
  type BridgeEntityMetadata,
  type SandboxComponentUtilities,
} from './bridge-data-provider';
import type { ComponentAccessPolicy } from './component-access-policy';
import {
  CreateRpcRequestMessage,
  type SandboxInitPayload,
  type SandboxTransportAdapter,
} from './sandbox-protocol';

/** Options customizing frame-side sandbox bootstrap. */
export interface SandboxFrameBootstrapOptions {
  /** Optional client-side mirror policy (host always enforces authoritatively). */
  AccessPolicy?: ComponentAccessPolicy;
  /** Optional RPC request timeout in milliseconds. */
  TimeoutMs?: number;
  /** Optional callback invoked when the component persists user settings. */
  OnSaveUserSettings?: (settings: JsonObject) => void;
}

/** Fully wired props and runtime handles created inside a sandboxed frame. */
export interface SandboxFrameContext {
  /** Isolated prop bag ready to pass directly into the compiled React component. */
  readonly Props: Record<string, unknown>;
  /** Bridged `utilities` (`md`, `rv`, `rq`, `ops`, `views`, `queries`). */
  readonly Utilities: SandboxComponentUtilities;
  /** Bridged `callbacks` (`OpenEntityRecord`, `OpenUserView`, `CreateSimpleNotification`, `RegisterMethod`). */
  readonly Callbacks: ComponentCallbacks;
  /** Host-controlled `props.primitives` registry filtered to `InjectedPrimitives` when specified. */
  readonly Primitives: Partial<UIPrimitiveRegistry>;
  /** Host-controlled `props.displays` registry filtered to `InjectedDisplays` when specified. */
  readonly Displays: Partial<MJDisplayRegistry>;
  /** Underlying RPC bridge client. */
  readonly Bridge: BridgeDataProvider;
  /** Tears down the bridge transport subscription and rejects pending RPC calls. */
  readonly Dispose: () => void;
}

function parseSerializedEntityMetadata(raw: JsonArray | undefined): BridgeEntityMetadata[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const entities: BridgeEntityMetadata[] = [];
  for (const item of raw) {
    if (item && typeof item === 'object' && !Array.isArray(item) && typeof (item as JsonObject)['Name'] === 'string') {
      entities.push(item as unknown as BridgeEntityMetadata);
    }
  }
  return entities;
}

function pickInjectedEntries<TRegistry extends object>(
  registry: TRegistry,
  allowedNames: readonly string[] | undefined,
): Partial<TRegistry> {
  if (!allowedNames) {
    return Object.freeze({ ...registry });
  }
  const allowedSet = new Set(allowedNames);
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(registry)) {
    if (allowedSet.has(key)) {
      filtered[key] = value;
    }
  }
  return Object.freeze(filtered) as Partial<TRegistry>;
}

/**
 * Bootstraps a sandboxed component frame from the host's {@link SandboxInitPayload},
 * constructing bridged `utilities`/`callbacks` over `transport` and injecting the
 * host-controlled `props.primitives` and `props.displays` registries declared in
 * `initPayload.InjectedPrimitives` and `initPayload.InjectedDisplays`.
 */
export function BootstrapSandboxFrame(
  initPayload: SandboxInitPayload,
  transport: SandboxTransportAdapter,
  reactLib: HostReactModule,
  options?: SandboxFrameBootstrapOptions,
): SandboxFrameContext {
  const entities = parseSerializedEntityMetadata(initPayload.EntityMetadata);
  const bridge = new BridgeDataProvider(transport, {
    Entities: entities,
    AccessPolicy: options?.AccessPolicy,
    TimeoutMs: options?.TimeoutMs,
  });

  const utilities = bridge.CreateUtilities();
  const callbacks = bridge.CreateCallbacks();
  const bundle = CreateHostUIBundle(reactLib);
  const primitives = pickInjectedEntries(bundle.primitives, initPayload.InjectedPrimitives);
  const displays = pickInjectedEntries(bundle.displays, initPayload.InjectedDisplays);

  let saveCounter = 0;
  const onSaveUserSettings = (settings: Record<string, JsonValue>): void => {
    const jsonSettings = settings as JsonObject;
    options?.OnSaveUserSettings?.(jsonSettings);
    if (!transport.IsClosed) {
      transport.Send(
        CreateRpcRequestMessage(transport.ChannelId, {
          RequestId: `mj_settings_${++saveCounter}`,
          Method: 'SaveUserSettings',
          Params: { Settings: jsonSettings },
        }),
      );
    }
  };

  // Spread ComponentProps first so platform-isolated keys always win and cannot be shadowed.
  const props: Record<string, unknown> = {
    ...(initPayload.ComponentProps ?? {}),
    utilities,
    callbacks,
    primitives,
    displays,
    styles: initPayload.Styles,
    savedUserSettings: initPayload.SavedUserSettings,
    onSaveUserSettings,
  };

  return Object.freeze({
    Props: props,
    Utilities: utilities,
    Callbacks: callbacks,
    Primitives: primitives,
    Displays: displays,
    Bridge: bridge,
    Dispose: () => bridge.Dispose(),
  });
}
