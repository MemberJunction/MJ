import { AsyncPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  Input,
  OnChanges,
  OnInit,
  SimpleChanges,
  inject,
} from '@angular/core';
import {
  DesktopCompanionBridgeService,
  type DesktopScratchpadAnchorView,
} from './desktop-companion-bridge.service';

const NOTETAKER_HUD_PLACEMENT_ID = 'notetaker-scratchpad-hud';

/**
 * Bundled Tier 1 Pinned Desktop Widget surface (`app://mj-shell/widget.html#/widget/:placementId`).
 * Renders the interactive Notetaker Floating Scratchpad HUD when mounted for
 * `notetaker-scratchpad-hud`, or a translucent pinned widget host for other placements.
 */
@Component({
  selector: 'mj-desktop-pinned-widget',
  standalone: true,
  imports: [AsyncPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-pw-shell" data-testid="desktop-pinned-widget">
      <div class="mj-pw-card">
        <header class="mj-pw-header mj-desk-drag-region">
          <div class="mj-pw-title-wrap">
            @if (IsNotetakerScratchpadHud) {
              <i class="fa-solid fa-note-sticky mj-pw-pin-icon" aria-hidden="true"></i>
              <span class="mj-pw-title" data-testid="notetaker-scratchpad-title">
                Notetaker Scratchpad
              </span>
            } @else {
              <i class="fa-solid fa-thumbtack mj-pw-pin-icon" aria-hidden="true"></i>
              <span class="mj-pw-title">{{ PlacementId || 'Pinned Widget' }}</span>
            }
          </div>
          <div class="mj-pw-actions mj-desk-no-drag">
            <button
              type="button"
              class="mj-pw-icon-btn"
              title="Open in Main Window"
              (click)="OnOpenMain()"
            >
              <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
            </button>
            <button
              type="button"
              class="mj-pw-icon-btn"
              [title]="IsNotetakerScratchpadHud ? 'Close Scratchpad' : 'Unpin Widget'"
              (click)="OnUnpin()"
            >
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </div>
        </header>

        @if (IsNotetakerScratchpadHud) {
          @if (NotetakerState$ | async; as ntState) {
            <div class="mj-pw-scratchpad" data-testid="notetaker-scratchpad-hud">
              <div class="mj-pw-scratchpad-meta">
                <span class="mj-pw-badge">
                  @if (ntState.Status === 'recording') {
                    Recording
                  } @else if (ntState.Status === 'paused') {
                    Paused
                  } @else {
                    Scratchpad
                  }
                </span>
                <span class="mj-pw-count" data-testid="notetaker-scratchpad-count">
                  {{ ntState.Anchors.length }} {{ ntState.Anchors.length === 1 ? 'note' : 'notes' }}
                </span>
              </div>

              <div class="mj-pw-notes-list" data-testid="notetaker-scratchpad-list">
                @if (ntState.Anchors.length === 0) {
                  <p class="mj-pw-empty" data-testid="notetaker-scratchpad-empty">
                    Add timestamped notes here — saved locally across restarts.
                  </p>
                } @else {
                  @for (anchor of ntState.Anchors; track anchor.AnchorId) {
                    <div class="mj-pw-note-item" data-testid="notetaker-scratchpad-note">
                      <span class="mj-pw-note-time">{{ FormatAnchorTime(anchor) }}</span>
                      <span class="mj-pw-note-text">{{ anchor.NoteLine }}</span>
                    </div>
                  }
                }
              </div>

              @if (ErrorMessage) {
                <p class="mj-pw-error" role="alert" data-testid="notetaker-scratchpad-error">
                  {{ ErrorMessage }}
                </p>
              }

              <form class="mj-pw-composer mj-desk-no-drag" (submit)="OnAddNote($event)">
                <input
                  type="text"
                  class="mj-pw-input"
                  placeholder="Capture a quick note..."
                  aria-label="Notetaker scratchpad note"
                  data-testid="notetaker-scratchpad-input"
                  [value]="DraftNote"
                  [disabled]="IsSaving"
                  (input)="OnDraftInput($event)"
                />
                <button
                  type="submit"
                  class="mj-pw-submit-btn"
                  data-testid="notetaker-scratchpad-submit"
                  [disabled]="IsSaving || !DraftNote.trim()"
                >
                  Add
                </button>
              </form>
            </div>
          }
        } @else {
          <div class="mj-pw-body">
            <span class="mj-pw-badge">Desktop Widget</span>
            <p class="mj-pw-hint">
              Pinned to your desktop workspace via {{ (Summary$ | async)?.BrandDisplayName || 'Desktop Workspace' }}.
            </p>
          </div>
        }
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
      background: transparent;
    }

    .mj-pw-shell {
      width: 100%;
      height: 100%;
      padding: 6px;
      display: flex;
      background: transparent;
    }

    .mj-pw-card {
      width: 100%;
      height: 100%;
      border-radius: 12px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--mj-text-primary);
    }

    .mj-pw-header {
      height: 36px;
      padding: 0 10px 0 12px;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-shrink: 0;
    }

    .mj-pw-title-wrap {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }

    .mj-pw-pin-icon {
      font-size: 11px;
      color: var(--mj-brand-primary);
    }

    .mj-pw-title {
      font-size: 12px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-pw-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .mj-pw-icon-btn {
      width: 24px;
      height: 24px;
      border-radius: 5px;
      border: none;
      background: transparent;
      color: var(--mj-text-secondary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
    }

    .mj-pw-icon-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-pw-body {
      flex: 1;
      padding: 14px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 8px;
    }

    .mj-pw-scratchpad {
      flex: 1;
      min-height: 0;
      padding: 10px 12px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .mj-pw-scratchpad-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-shrink: 0;
    }

    .mj-pw-count {
      font-size: 11px;
      color: var(--mj-text-muted);
    }

    .mj-pw-notes-list {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding-right: 2px;
    }

    .mj-pw-empty {
      margin: auto 0;
      font-size: 12px;
      color: var(--mj-text-muted);
      line-height: 1.45;
      text-align: center;
      padding: 12px 8px;
    }

    .mj-pw-note-item {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 7px 9px;
      border-radius: 8px;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-subtle);
    }

    .mj-pw-note-time {
      font-size: 10px;
      font-weight: 600;
      color: var(--mj-text-muted);
    }

    .mj-pw-note-text {
      font-size: 12px;
      color: var(--mj-text-primary);
      line-height: 1.4;
      word-break: break-word;
    }

    .mj-pw-error {
      margin: 0;
      padding: 6px 8px;
      border-radius: 6px;
      font-size: 11px;
      background: var(--mj-status-error-bg);
      color: var(--mj-status-error-text);
    }

    .mj-pw-composer {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .mj-pw-input {
      flex: 1;
      min-width: 0;
      height: 32px;
      padding: 0 10px;
      border-radius: 7px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-primary);
      font-size: 12px;
      outline: none;
    }

    .mj-pw-input:focus {
      border-color: var(--mj-border-focus);
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--mj-brand-primary) 18%, transparent);
    }

    .mj-pw-submit-btn {
      height: 32px;
      padding: 0 12px;
      border-radius: 7px;
      border: none;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      flex-shrink: 0;
    }

    .mj-pw-submit-btn:hover:not(:disabled) {
      background: var(--mj-brand-primary-hover);
    }

    .mj-pw-submit-btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .mj-pw-badge {
      align-self: flex-start;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .mj-pw-hint {
      margin: 0;
      font-size: 12px;
      color: var(--mj-text-muted);
      line-height: 1.45;
    }
  `],
})
export class DesktopPinnedWidgetComponent implements OnInit, OnChanges {
  private readonly companion = inject(DesktopCompanionBridgeService);
  private readonly cdr = inject(ChangeDetectorRef);

  public readonly Summary$ = this.companion.CompanionSummary$;
  public readonly NotetakerState$ = this.companion.NotetakerState$;

  @Input() public PlacementId: string | null = null;

  public DraftNote = '';
  public IsSaving = false;
  public ErrorMessage: string | null = null;

  public get IsNotetakerScratchpadHud(): boolean {
    return this.PlacementId === NOTETAKER_HUD_PLACEMENT_ID;
  }

  public ngOnInit(): void {
    if (this.IsNotetakerScratchpadHud) {
      void this.companion.RefreshNotetakerState();
    }
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['PlacementId'] && this.IsNotetakerScratchpadHud) {
      void this.companion.RefreshNotetakerState();
    }
  }

  public OnDraftInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.DraftNote = target?.value ?? '';
    this.ErrorMessage = null;
  }

  public async OnAddNote(event: Event): Promise<void> {
    event.preventDefault();
    const trimmed = this.DraftNote.trim();
    if (!trimmed || this.IsSaving) {
      return;
    }
    this.IsSaving = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();
    try {
      await this.companion.AddNotetakerScratchpadAnchor(trimmed);
      this.DraftNote = '';
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Unable to save scratchpad note.';
    } finally {
      this.IsSaving = false;
      this.cdr.markForCheck();
    }
  }

  public FormatAnchorTime(anchor: DesktopScratchpadAnchorView): string {
    if (anchor.RecordingOffsetMs > 0) {
      const totalSec = Math.floor(anchor.RecordingOffsetMs / 1000);
      const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
      const ss = String(totalSec % 60).padStart(2, '0');
      return `${mm}:${ss}`;
    }
    const parsed = new Date(anchor.AnchoredAtIso);
    if (Number.isNaN(parsed.getTime())) {
      return 'Saved';
    }
    return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  public OnOpenMain(): void {
    void this.companion.OpenMainWindow();
  }

  public OnUnpin(): void {
    if (this.PlacementId) {
      void this.companion.UnpinDesktopWidget(this.PlacementId);
    }
  }
}
