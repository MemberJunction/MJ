/**
 * Canonical L0 event argument hierarchy shared from L0 through L3 across Generic TS, Angular, and React.
 * Zero DOM dependencies, zero Angular/React/RN dependencies, zero MemberJunction runtime dependencies.
 */

/**
 * Base event argument class shared from L0 through L3 across Generic TS, Angular, and React.
 */
export class MJEventArgs<TSource = unknown> {
  /** Reference to the component/controller instance or identifier that raised the event. */
  public readonly Source: TSource;
  /** UTC timestamp when the event was created. */
  public readonly Timestamp: Date = new Date();

  /**
   * Creates a new event argument instance carrying the originating source.
   */
  constructor(source: TSource) {
    this.Source = source;
  }
}

/**
 * Canonical cancelable event argument base class for all `Before*` lifecycle events.
 * Recipients synchronously set `args.Cancel = true` (and optional `args.CancelReason`)
 * to prevent default behavior — powering clean containment patterns across every layer.
 */
export class MJCancellableEventArgs<TSource = unknown> extends MJEventArgs<TSource> {
  /** Set to `true` by any listener/container to cancel the pending operation. */
  public Cancel: boolean = false;
  /** Optional diagnostic or user-facing explanation for why the operation was canceled. */
  public CancelReason?: string;
  /** Optional flag allowing containers to alter or handle behavior without full cancellation. */
  public Handled: boolean = false;
}
