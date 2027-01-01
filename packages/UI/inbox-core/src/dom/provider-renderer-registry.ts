/**
 * L1 Optional Per-Provider Row & Detail Preview Renderer Override Registry.
 *
 * Allows any channel provider (Slack Block Kit, Teams Adaptive Cards, Google Chat Cards,
 * Notification Cards, or custom BizApps providers) to register optional middle-column row
 * or right-pane detail preview overrides keyed by `ChannelDriverClass`, while falling back
 * cleanly to the default `ConversationModel` renderer whenever no override is registered or
 * an override declines to handle a given thread.
 *
 * Pure L1 (zero Angular, React, or MJ runtime dependencies); L3A hosts may supply
 * `FallbackResolvers` backed by `MJGlobal.Instance.ClassFactory` (`@RegisterClass`).
 */

import type { ResolvedInboxChannelCapabilities } from '../engines/channel-capabilities.engine.js';
import type { InboxResolvedChannelContext } from '../engines/channel-context.engine.js';
import type { RecordOpenRequestedEventArgs } from '../events/inbox-events.js';
import type {
  InboxChannelTypeModel,
  InboxDensity,
  InboxThreadActionKind,
  InboxThreadModel,
} from '../types/inbox-models.js';
import type { InboxDomListenerBag } from './dom-helpers.js';

/** Context provided to an optional per-provider middle-column thread row renderer. */
export interface InboxProviderRowRenderContext {
  Document: Document;
  Thread: InboxThreadModel;
  Capabilities: ResolvedInboxChannelCapabilities;
  ChannelContext: InboxResolvedChannelContext;
  Density: InboxDensity;
  IsSelected: boolean;
  IsMultiSelected: boolean;
  IsMultiSelectEnabled: boolean;
  BusyChatCollapseThreshold: number;
  CurrentUserAddresses?: ReadonlyArray<string>;
  ChannelTypes?: ReadonlyArray<InboxChannelTypeModel>;
  Listeners: InboxDomListenerBag;
  OnResolveParticipantAvatar?: (accountID: string, userIdentifier: string) => Promise<string | null>;
  /**
   * Builds the standard default `ConversationModel` row so a custom renderer can wrap,
   * augment, or selectively defer to default rendering for specific threads.
   */
  RenderDefaultRow: () => HTMLButtonElement;
}

/** Optional per-provider middle-column row renderer override contract. */
export interface InboxProviderRowRenderer {
  /**
   * Render a custom row element (either a full `<button>` row or inner content element mounted
   * inside the standard accessible `<button role="option">` row) for a matching provider.
   *
   * Important accessibility & DOM contract:
   * - Non-button elements returned here are mounted inside `<button role="option">`; therefore,
   *   custom row content MUST NOT include nested interactive controls (`<button>`, `<a href>`, `<input>`).
   * - Attach any row-scoped DOM event listeners to `context.Listeners` (which is cleared automatically
   *   whenever the row is replaced or removed).
   * - Return `null` to fall back cleanly to the default `ConversationModel` row renderer.
   */
  RenderRow(context: InboxProviderRowRenderContext): HTMLElement | null;
}

/** Detailed outcome returned by {@link InboxProviderDetailRenderer.RenderDetail}. */
export interface InboxProviderDetailRenderResult {
  /** True when the custom renderer handled the detail pane; false falls back to default. */
  Handled: boolean;
  /** When true, hides the standard reply composer dock (e.g. read-only cards/notifications). */
  HideComposer?: boolean;
  /** Optional disposer invoked before the next render or when destroying the detail pane. */
  Cleanup?: () => void;
}

/** Context provided to an optional per-provider right-pane detail preview renderer. */
export interface InboxProviderDetailRenderContext {
  Document: Document;
  Container: HTMLElement;
  Thread: InboxThreadModel;
  Capabilities: ResolvedInboxChannelCapabilities;
  ChannelContext: InboxResolvedChannelContext;
  ChannelTypes?: ReadonlyArray<InboxChannelTypeModel>;
  CurrentUserID?: string | null;
  CurrentUserAddress?: string | null;
  AccountAddress?: string | null;
  IsLoadingThread: boolean;
  /** Invoke to render the standard default `ConversationModel` detail pane inside `Container`. */
  RenderDefaultDetail: () => void;
  OnExecuteThreadAction?: (threadID: string, action: InboxThreadActionKind) => Promise<void> | void;
  OnOpenAttachModal?: (thread: InboxThreadModel) => void;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
}

/** Optional per-provider right-pane detail preview renderer override contract. */
export interface InboxProviderDetailRenderer {
  /**
   * Render a custom right-pane detail preview into `context.Container`.
   * Return `true` or `{ Handled: true, HideComposer?, Cleanup? }` when handled,
   * or `false` / `{ Handled: false }` to fall back to the default `ConversationModel` renderer.
   */
  RenderDetail(
    context: InboxProviderDetailRenderContext,
  ): boolean | InboxProviderDetailRenderResult;
  /** Optional cleanup hook invoked when switching away from this provider or destroying the pane. */
  Destroy?(container: HTMLElement): void;
}

/** Optional external resolver hooks (e.g. `@memberjunction/global` ClassFactory `@RegisterClass`). */
export interface InboxProviderRendererFallbackResolvers {
  ResolveRowRenderer?: (driverClass: string) => InboxProviderRowRenderer | null;
  ResolveDetailRenderer?: (driverClass: string) => InboxProviderDetailRenderer | null;
}

function normalizeDriverKey(driverClass: string | null | undefined): string {
  return (driverClass ?? '').trim().toLowerCase();
}

/** Normalize a `boolean | InboxProviderDetailRenderResult` return value into a structured result. */
export function NormalizeProviderDetailRenderResult(
  raw: boolean | InboxProviderDetailRenderResult | null | undefined,
): InboxProviderDetailRenderResult {
  if (raw === true) {
    return { Handled: true, HideComposer: false };
  }
  if (!raw) {
    return { Handled: false, HideComposer: false };
  }
  return {
    Handled: Boolean(raw.Handled),
    HideComposer: Boolean(raw.HideComposer),
    Cleanup: typeof raw.Cleanup === 'function' ? raw.Cleanup : undefined,
  };
}

/**
 * Registry mapping `ChannelDriverClass` keys (case-insensitive) to optional middle-column
 * row renderers and right-pane detail preview renderers.
 *
 * Resolution order:
 * 1. Explicit registrations on this registry instance
 * 2. Optional parent registry (e.g. {@link DefaultInboxProviderRendererRegistry})
 * 3. Optional external fallback resolvers (e.g. MJ `@RegisterClass` ClassFactory bridge)
 */
let nextRegistryInstanceSeq = 1;

export class InboxProviderRendererRegistry {
  private readonly instanceId = nextRegistryInstanceSeq++;
  private readonly rowRenderers = new Map<string, InboxProviderRowRenderer>();
  private readonly detailRenderers = new Map<string, InboxProviderDetailRenderer>();
  private readonly parent: InboxProviderRendererRegistry | null;
  private readonly fallbackResolvers: InboxProviderRendererFallbackResolvers | null;
  private version = 0;

  constructor(options?: {
    Parent?: InboxProviderRendererRegistry | null;
    FallbackResolvers?: InboxProviderRendererFallbackResolvers | null;
  }) {
    this.parent = options?.Parent ?? null;
    this.fallbackResolvers = options?.FallbackResolvers ?? null;
  }

  /** Monotonic version counter used by L1 controllers to invalidate fingerprints on registry changes. */
  public GetVersion(): number {
    return this.version + (this.parent ? this.parent.GetVersion() : 0);
  }

  /** Instance-scoped cache key invalidating fingerprints both on mutations AND when swapping registry instances. */
  public GetCacheKey(): string {
    return `${this.instanceId}:${this.GetVersion()}`;
  }

  /** Bump the version counter manually when external resolvers (such as `@RegisterClass`) change. */
  public NotifyChanged(): void {
    this.version++;
  }

  /** Register an optional middle-column row renderer override for `driverClass`. */
  public RegisterRowRenderer(driverClass: string, renderer: InboxProviderRowRenderer): void {
    const key = normalizeDriverKey(driverClass);
    if (!key) return;
    this.rowRenderers.set(key, renderer);
    this.version++;
  }

  /** Remove a previously registered middle-column row renderer override for `driverClass`. */
  public UnregisterRowRenderer(driverClass: string): boolean {
    const key = normalizeDriverKey(driverClass);
    if (!key) return false;
    const deleted = this.rowRenderers.delete(key);
    if (deleted) this.version++;
    return deleted;
  }

  /** Resolve a middle-column row renderer override for `driverClass`, or `null` to use default. */
  public GetRowRenderer(driverClass: string | null | undefined): InboxProviderRowRenderer | null {
    const key = normalizeDriverKey(driverClass);
    if (!key) return null;
    const direct = this.rowRenderers.get(key);
    if (direct) return direct;
    const fromParent = this.parent?.GetRowRenderer(driverClass) ?? null;
    if (fromParent) return fromParent;
    if (this.fallbackResolvers?.ResolveRowRenderer) {
      try {
        return this.fallbackResolvers.ResolveRowRenderer((driverClass ?? '').trim()) ?? null;
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Return true when a middle-column row renderer override is available for `driverClass`. */
  public HasRowRenderer(driverClass: string | null | undefined): boolean {
    return this.GetRowRenderer(driverClass) !== null;
  }

  /** Register an optional right-pane detail preview renderer override for `driverClass`. */
  public RegisterDetailRenderer(driverClass: string, renderer: InboxProviderDetailRenderer): void {
    const key = normalizeDriverKey(driverClass);
    if (!key) return;
    this.detailRenderers.set(key, renderer);
    this.version++;
  }

  /** Remove a previously registered right-pane detail preview renderer override for `driverClass`. */
  public UnregisterDetailRenderer(driverClass: string): boolean {
    const key = normalizeDriverKey(driverClass);
    if (!key) return false;
    const deleted = this.detailRenderers.delete(key);
    if (deleted) this.version++;
    return deleted;
  }

  /** Resolve a right-pane detail preview renderer override for `driverClass`, or `null` to use default. */
  public GetDetailRenderer(driverClass: string | null | undefined): InboxProviderDetailRenderer | null {
    const key = normalizeDriverKey(driverClass);
    if (!key) return null;
    const direct = this.detailRenderers.get(key);
    if (direct) return direct;
    const fromParent = this.parent?.GetDetailRenderer(driverClass) ?? null;
    if (fromParent) return fromParent;
    if (this.fallbackResolvers?.ResolveDetailRenderer) {
      try {
        return this.fallbackResolvers.ResolveDetailRenderer((driverClass ?? '').trim()) ?? null;
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Return true when a right-pane detail preview renderer override is available for `driverClass`. */
  public HasDetailRenderer(driverClass: string | null | undefined): boolean {
    return this.GetDetailRenderer(driverClass) !== null;
  }

  /** Remove all direct registrations on this registry instance (does not clear parent). */
  public Clear(): void {
    if (this.rowRenderers.size === 0 && this.detailRenderers.size === 0) return;
    this.rowRenderers.clear();
    this.detailRenderers.clear();
    this.version++;
  }
}

/** Shared default L1 provider renderer override registry used when controllers receive no explicit registry. */
export const DefaultInboxProviderRendererRegistry = new InboxProviderRendererRegistry();
