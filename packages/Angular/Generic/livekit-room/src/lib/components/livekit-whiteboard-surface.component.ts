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
    <div style="display: flex; flex-direction: column; width: 100%; height: 100%;">
      <div style="display: flex; align-items: center; justify-content: space-between; padding: 6px 12px; background: var(--mj-bg-surface); border-bottom: 1px solid var(--mj-border-subtle);">
        <span style="font-size: 0.84rem; font-weight: 600; color: var(--mj-text-primary);">{{ BoardTitle }}</span>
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
      <mj-realtime-whiteboard-host
        class="lk-wb"
        style="flex: 1; min-height: 0;"
        [State]="State"
        [AgentName]="AgentName"
        [BoardTitle]="BoardTitle"
        [ShowFocusToggle]="false"
        (SceneDelta)="SceneDelta.emit($event)"
      ></mj-realtime-whiteboard-host>
    </div>
  `,
  // The room has no stage to move the board to: the host's Focus toggle only emits FocusModeChange, which nothing
  // here services, so it is turned off rather than shipped as a button that does nothing.
  // Only the surface is styled here. The board host lays itself out (a flex column filling its parent: its header, then
  // the board); a rule on it from here outranks its own `:host` and would leave the board with no height.
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        height: 100%;
      }
    `,
  ],
})
export class LiveKitWhiteboardSurfaceComponent implements OnInit, OnDestroy {
  /** The shared board state engine. One per surface instance. */
  public readonly State = new WhiteboardState();
  private sync: WhiteboardSyncCoordinator | null = null;

  /** The agent's display name (legend / chips / agent toast on the board). */
  @Input() public AgentName = 'Agent';
  /** The board title shown in the whiteboard header. */
  @Input() public BoardTitle = 'Whiteboard';
  /** Debounce (ms) before broadcasting a board snapshot after local changes. */
  @Input() public SyncDebounceMs = 350;
  /** True while persisting the current snapshot to `MJ: Artifacts`. */
  @Input() public SavingArtifact = false;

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
    this.sync?.Dispose();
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
