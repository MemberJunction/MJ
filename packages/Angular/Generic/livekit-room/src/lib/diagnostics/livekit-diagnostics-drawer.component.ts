import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { LiveKitConnectionStats, LiveKitNoiseFilterBackend } from '@memberjunction/livekit-room-core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/**
 * Collapsible L1 presentational WebRTC diagnostics drawer (`<mj-livekit-diagnostics-drawer>`).
 * Displays live RTT, packet loss %, jitter, inbound/outbound bitrate, negotiated codecs, ICE
 * Direct vs. Relay transport status, and active noise-filter backend using semantic `--mj-*` tokens.
 */
@Component({
  selector: 'mj-livekit-diagnostics-drawer',
  standalone: true,
  imports: [MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="lk-diag" [class.lk-diag--expanded]="Expanded">
      <button
        type="button"
        class="lk-diag__toggle"
        data-testid="diagnostics-toggle"
        [attr.aria-expanded]="Expanded"
        aria-label="Toggle WebRTC connection diagnostics"
        title="WebRTC diagnostics"
        (click)="ToggleExpanded()"
      >
        <span class="lk-diag__dot" [class.lk-diag__dot--relay]="IsRelay" [class.lk-diag__dot--direct]="IsDirect"></span>
        <span class="lk-diag__summary">{{ SummaryLabel }}</span>
        <i class="fa-solid" [class.fa-chevron-down]="!Expanded" [class.fa-chevron-up]="Expanded" aria-hidden="true"></i>
      </button>

      @if (Expanded) {
        <section class="lk-diag__body" data-testid="diagnostics-drawer-body" aria-label="WebRTC connection diagnostics">
          <header class="lk-diag__head">
            <span class="lk-diag__title">
              <i class="fa-solid fa-wave-square" aria-hidden="true"></i>
              Connection Diagnostics
            </span>
            <div class="lk-diag__head-actions">
              <button
                type="button"
                mjButton
                Variant="icon"
                Size="sm"
                AriaLabel="Refresh diagnostics"
                title="Refresh stats"
                data-testid="diagnostics-refresh"
                (click)="RefreshRequested.emit()"
              >
                <i class="fa-solid fa-rotate" aria-hidden="true"></i>
              </button>
              <button
                type="button"
                mjButton
                Variant="icon"
                Size="sm"
                AriaLabel="Close diagnostics"
                title="Close diagnostics"
                (click)="SetExpanded(false)"
              >
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
          </header>

          <dl class="lk-diag__grid">
            <div class="lk-diag__metric">
              <dt>Transport</dt>
              <dd>
                <span
                  class="lk-diag__badge"
                  data-testid="diagnostics-transport-mode"
                  [class.lk-diag__badge--direct]="IsDirect"
                  [class.lk-diag__badge--relay]="IsRelay"
                >
                  {{ TransportLabel }}
                </span>
              </dd>
            </div>

            <div class="lk-diag__metric">
              <dt>RTT</dt>
              <dd data-testid="diagnostics-rtt">{{ RttDisplay }}</dd>
            </div>

            <div class="lk-diag__metric">
              <dt>Packet Loss</dt>
              <dd data-testid="diagnostics-packet-loss">{{ PacketLossDisplay }}</dd>
            </div>

            <div class="lk-diag__metric">
              <dt>Jitter</dt>
              <dd data-testid="diagnostics-jitter">{{ JitterDisplay }}</dd>
            </div>

            <div class="lk-diag__metric">
              <dt>Bitrate (In / Out)</dt>
              <dd data-testid="diagnostics-bitrate">{{ BitrateDisplay }}</dd>
            </div>

            <div class="lk-diag__metric">
              <dt>Codecs</dt>
              <dd data-testid="diagnostics-codec">{{ Stats?.CodecSummary || '—' }}</dd>
            </div>

            <div class="lk-diag__metric">
              <dt>Noise Filter</dt>
              <dd data-testid="diagnostics-noise-filter">{{ NoiseFilterLabel }}</dd>
            </div>

            <div class="lk-diag__metric">
              <dt>Encryption</dt>
              <dd data-testid="diagnostics-e2ee">{{ E2EEEnabled ? 'E2EE Active' : 'Standard (DTLS)' }}</dd>
            </div>
          </dl>
        </section>
      }
    </div>
  `,
  styles: [
    `
      .lk-diag {
        position: relative;
        display: inline-flex;
        align-items: center;
      }
      .lk-diag__toggle {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        /* A host that places the trigger on a dark scrim (the room's top bar) re-tints it via --lk-diag-toggle-*. */
        border: 1px solid var(--lk-diag-toggle-border, var(--mj-border-default));
        border-radius: var(--mj-radius-full);
        background: var(--lk-diag-toggle-bg, var(--mj-bg-surface-card));
        color: var(--lk-diag-toggle-text, var(--mj-text-secondary));
        font-size: 0.75rem;
        white-space: nowrap;
        cursor: pointer;
      }
      .lk-diag__toggle:hover {
        background: var(--lk-diag-toggle-bg-hover, var(--mj-bg-surface-hover));
        color: var(--lk-diag-toggle-text-hover, var(--mj-text-primary));
      }
      .lk-diag__toggle:focus-visible {
        outline: none;
        box-shadow: var(--mj-focus-ring);
      }
      .lk-diag__dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--mj-text-disabled);
      }
      .lk-diag__dot--direct {
        background: var(--mj-status-success);
      }
      .lk-diag__dot--relay {
        background: var(--mj-status-warning);
      }
      .lk-diag__summary {
        font-variant-numeric: tabular-nums;
      }
      .lk-diag__body {
        position: absolute;
        top: calc(100% + 8px);
        right: 0;
        z-index: 45;
        width: 320px;
        padding: 12px;
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        background: var(--mj-bg-surface-elevated);
        color: var(--mj-text-primary);
        box-shadow: var(--mj-shadow-lg);
      }
      .lk-diag__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 10px;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--mj-border-subtle);
      }
      .lk-diag__title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 0.82rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .lk-diag__title i {
        color: var(--mj-brand-primary);
      }
      .lk-diag__head-actions {
        display: inline-flex;
        align-items: center;
        gap: 2px;
      }
      .lk-diag__grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px 12px;
        margin: 0;
      }
      .lk-diag__metric {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 6px 8px;
        border-radius: 6px;
        background: var(--mj-bg-surface-card);
      }
      .lk-diag__metric dt {
        font-size: 0.68rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--mj-text-muted);
      }
      .lk-diag__metric dd {
        margin: 0;
        font-size: 0.8rem;
        font-weight: 600;
        color: var(--mj-text-primary);
        font-variant-numeric: tabular-nums;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .lk-diag__badge {
        display: inline-flex;
        align-items: center;
        padding: 1px 7px;
        border-radius: var(--mj-radius-full);
        font-size: 0.72rem;
        font-weight: 600;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        border: 1px solid var(--mj-border-default);
      }
      .lk-diag__badge--direct {
        background: var(--mj-status-success-bg);
        color: var(--mj-status-success-text);
        border-color: var(--mj-status-success-border);
      }
      .lk-diag__badge--relay {
        background: var(--mj-status-warning-bg);
        color: var(--mj-status-warning-text);
        border-color: var(--mj-status-warning-border);
      }
    `,
  ],
})
export class LiveKitDiagnosticsDrawerComponent {
  /** Latest WebRTC connection statistics snapshot. */
  @Input() public Stats: LiveKitConnectionStats | null = null;
  /** Whether the diagnostics drawer panel is expanded. */
  @Input() public Expanded = false;
  /** Active microphone noise cancellation backend (`'krisp'`, `'rnnoise-worklet'`, `'webrtc-native'`, or `'none'`). */
  @Input() public NoiseFilterBackend: LiveKitNoiseFilterBackend = 'none';
  /** Whether E2EE is currently enabled in this room. */
  @Input() public E2EEEnabled = false;

  /** Emits whenever the user toggles or closes the drawer. */
  @Output() public ExpandedChange = new EventEmitter<boolean>();
  /** Emits when the user clicks the refresh button inside the drawer. */
  @Output() public RefreshRequested = new EventEmitter<void>();

  /** True when the active ICE path is direct (host/srflx/prflx). */
  public get IsDirect(): boolean {
    return this.Stats?.TransportMode === 'direct';
  }

  /** True when the active ICE path is relayed through a TURN server. */
  public get IsRelay(): boolean {
    return this.Stats?.TransportMode === 'relay';
  }

  /** Human-readable ICE transport label (`Direct`, `Relay`, or `Unknown`). */
  public get TransportLabel(): string {
    switch (this.Stats?.TransportMode) {
      case 'direct':
        return 'Direct';
      case 'relay':
        return 'Relay';
      default:
        return 'Unknown';
    }
  }

  /** Compact pill label shown on the collapsed/expanded toggle trigger. */
  public get SummaryLabel(): string {
    const rtt = this.Stats?.RttMs != null ? `${Math.round(this.Stats.RttMs)} ms` : 'Stats';
    if (this.Stats?.TransportMode && this.Stats.TransportMode !== 'unknown') {
      return `${this.TransportLabel} · ${rtt}`;
    }
    return rtt;
  }

  /** Formatted round-trip latency string. */
  public get RttDisplay(): string {
    return this.Stats?.RttMs != null ? `${this.Stats.RttMs} ms` : '—';
  }

  /** Formatted packet loss percentage string. */
  public get PacketLossDisplay(): string {
    return this.Stats ? `${this.Stats.PacketLossPercent.toFixed(1)}%` : '—';
  }

  /** Formatted jitter string. */
  public get JitterDisplay(): string {
    return this.Stats?.JitterMs != null ? `${this.Stats.JitterMs.toFixed(1)} ms` : '—';
  }

  /** Formatted inbound/outbound bitrate string. */
  public get BitrateDisplay(): string {
    if (!this.Stats) {
      return '—';
    }
    return `↓ ${this.Stats.InboundBitrateKbps} / ↑ ${this.Stats.OutboundBitrateKbps} kbps`;
  }

  /** Human-readable label for the active microphone noise cancellation backend. */
  public get NoiseFilterLabel(): string {
    switch (this.NoiseFilterBackend) {
      case 'krisp':
        return 'Krisp (Cloud)';
      case 'rnnoise-worklet':
        return 'RNNoise (OSS)';
      case 'webrtc-native':
        return 'WebRTC Native';
      default:
        return 'Off';
    }
  }

  /** Toggles the expanded state and emits {@link ExpandedChange}. */
  public ToggleExpanded(): void {
    this.SetExpanded(!this.Expanded);
  }

  /** Sets the expanded state explicitly and emits {@link ExpandedChange}. */
  public SetExpanded(next: boolean): void {
    if (this.Expanded !== next) {
      this.Expanded = next;
      this.ExpandedChange.emit(next);
    }
  }
}
