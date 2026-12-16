import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { RealtimeWhiteboardHostComponent, WhiteboardState } from '@memberjunction/ng-whiteboard';
import { WhiteboardSyncCoordinator } from '../whiteboard-sync';
import type { LiveKitWhiteboardArtifactSaveRequest } from '../models';

/**
 * `mj-livekit-whiteboard-surface` — hosts the reusable `@memberjunction/ng-whiteboard` board inside the
 * LiveKit room and syncs it across participants over the room's **data channel** (last-writer-wins board
 * snapshots, debounced). The same board model (`WhiteboardState`) and agent tool API the conversations
 * realtime stack uses — so improvements to the whiteboard benefit both surfaces, and an agent in a LiveKit
 * realtime session can co-author the board (its tool calls are applied server-side and broadcast here).
 *
 * The component owns the `WhiteboardState` and is transport-agnostic: it emits {@link BoardChanged} (a JSON
 * snapshot) when the local board changes, and the host wires that to `controller.SendData(..., topic)`;
 * inbound snapshots arrive via {@link ApplyRemote}. Echo is suppressed while a remote snapshot is applied.
 */
@Component({
  selector: 'mj-livekit-whiteboard-surface',
  standalone: true,
  imports: [RealtimeWhiteboardHostComponent, MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (ShowStudioHeader) {
      <!-- The one slim Studio header: the board host's own header is off ([ShowHeader]="false"), so the title and the
           Save action never appear twice. -->
      <div class="lk-wbs__head" data-testid="whiteboard-studio-header">
        @if (AutoSaveLabel) {
          <span class="lk-wbs__saved" data-testid="whiteboard-autosave-badge">
            <i class="fa-solid fa-cloud-arrow-up" aria-hidden="true"></i>
            {{ AutoSaveLabel }}
          </span>
        }
        <span class="lk-wbs__spacer"></span>
        <button
          type="button"
          mjButton
          Variant="outline"
          Size="sm"
          data-testid="save-whiteboard-artifact-btn"
          [disabled]="SavingArtifact"
          (click)="OnSaveToArtifact()"
        >
          <i class="fa-solid fa-bookmark" aria-hidden="true"></i>
          {{ SavingArtifact ? 'Saving…' : 'Save to MJ Artifact' }}
        </button>
      </div>
    }
    <mj-realtime-whiteboard-host
      class="lk-wb"
      style="flex: 1; min-height: 0;"
      [State]="State"
      [AgentName]="AgentName"
      [BoardTitle]="BoardTitle"
      [ShowHeader]="false"
      [AgentActive]="AgentActive"
      [ShowFocusToggle]="false"
      (SceneDelta)="SceneDelta.emit($event)"
    ></mj-realtime-whiteboard-host>
  `,
  // The room has no stage to move the board to: the host's Focus toggle only emits FocusModeChange, which nothing
  // here services, so it is turned off rather than shipped as a button that does nothing.
  // Only the surface and its own Studio header are styled here. The board host lays itself out (a flex column filling
  // its parent: the board and its status bar); a rule on it from here outranks its own `:host` and would leave the
  // board with no height, so nothing here targets it (its flex sizing is an inline style).
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-height: 0;
      }
      .lk-wbs__head {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 10px;
        background: var(--mj-bg-surface);
        border-bottom: 1px solid var(--mj-border-subtle);
      }
      .lk-wbs__saved {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        border-radius: var(--mj-radius-full);
        font-size: 0.74rem;
        font-weight: 600;
        background: var(--mj-status-success-bg);
        border: 1px solid var(--mj-status-success-border);
        color: var(--mj-status-success-text);
      }
      .lk-wbs__spacer {
        flex: 1;
      }
    `,
  ],
})
export class LiveKitWhiteboardSurfaceComponent implements OnInit, OnDestroy {
  private _state = new WhiteboardState();
  private sync: WhiteboardSyncCoordinator | null = null;

  /**
   * The board state engine. A host that keeps the board across Stage ↔ Whiteboard switches (the room does) passes its
   * own long-lived instance, so destroying this surface never loses the drawing; without one the surface owns a fresh
   * board. Must be set before the surface initializes (an `@Input()` binding is).
   */
  @Input()
  public set State(value: WhiteboardState | null) {
    if (value && value !== this._state) {
      this._state = value;
    }
  }
  public get State(): WhiteboardState {
    return this._state;
  }

  /** The agent's display name (legend / chips / agent toast on the board). */
  @Input() public AgentName = 'Agent';
  /** The board title shown in the whiteboard header. */
  @Input() public BoardTitle = 'Whiteboard';
  /** Debounce (ms) before broadcasting a board snapshot after local changes. */
  @Input() public SyncDebounceMs = 350;
  /** True while persisting the current snapshot to `MJ: Artifacts`. */
  @Input() public SavingArtifact = false;
  /**
   * Whether an AI agent is in the room. When `false` the board hides its agent legend chip, "What the agent sees" and
   * the live-context indicator, which would otherwise describe an agent that is not there.
   */
  @Input() public AgentActive = true;
  /** Render the slim Studio header (auto-save badge + Save to MJ Artifact). */
  @Input() public ShowStudioHeader = true;
  /**
   * The auto-save badge text in the Studio header, or `null` to hide the badge (for a host that does not persist the
   * board on its own, so the badge never claims a save that does not happen).
   */
  @Input() public AutoSaveLabel: string | null = 'Auto-saved to Meeting Memory';

  /** Emits a JSON board snapshot to broadcast when the local board changes. */
  @Output() public BoardChanged = new EventEmitter<string>();
  /** Forwards the whiteboard's debounced scene-delta (agent-perception feed). */
  @Output() public SceneDelta = new EventEmitter<string>();
  /** Emits when the user clicks "Save to MJ Artifact". */
  @Output() public SaveArtifact = new EventEmitter<LiveKitWhiteboardArtifactSaveRequest>();

  /** Serializes the current whiteboard snapshot and emits {@link SaveArtifact}. */
  public OnSaveToArtifact(): void {
    this.SaveArtifact.emit({
      Title: this.BoardTitle || 'Meeting Whiteboard',
      SnapshotJson: this.State.ToJSON(),
    });
  }

  public ngOnInit(): void {
    this.sync = new WhiteboardSyncCoordinator(this.State, this.SyncDebounceMs, (json) => this.BoardChanged.emit(json));
    this.sync.Start();
  }

  public ngOnDestroy(): void {
    // Dispose flushes first: an edit made inside the sync debounce still reaches BoardChanged before teardown.
    this.sync?.Dispose();
    this.sync = null;
  }

  /**
   * Emits any board edits still waiting on the sync debounce right now (through {@link BoardChanged}) and returns that
   * snapshot, or `null` when nothing is pending. Hosts call it before leaving or saving.
   */
  public FlushPendingChanges(): string | null {
    return this.sync?.FlushPendingChanges() ?? null;
  }

  /**
   * Applies a remote board snapshot received over the data channel, suppressing the echo that would
   * otherwise re-broadcast it.
   *
   * @param json The JSON board snapshot from another participant.
   */
  public ApplyRemote(json: string): void {
    this.sync?.ApplyRemote(json);
  }
}
