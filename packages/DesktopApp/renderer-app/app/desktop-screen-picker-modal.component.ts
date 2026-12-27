import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  HostListener,
  Input,
  Output,
} from '@angular/core';
import type { DesktopCaptureSourceDescriptor } from '../../src/contracts/electron-host';
import type { DesktopDisplayPickerRequest } from './desktop-companion-bridge.service';

export type ScreenPickerTab = 'all' | 'screen' | 'window';

/**
 * In-app Electron `desktopCapturer` Screen & Window Picker modal.
 * Rendered whenever `session.setDisplayMediaRequestHandler` prompts the user for an explicit
 * display capture choice — guarantees we never silently capture an arbitrary monitor or window.
 * Follows MJ dialog button placement convention: Confirm/Share on LEFT, Cancel on RIGHT.
 */
@Component({
  selector: 'mj-desktop-screen-picker-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mj-sp-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mj-screen-picker-title"
      data-testid="desktop-screen-picker-modal"
      (click)="OnBackdropClick($event)"
    >
      <div class="mj-sp-dialog">
        <header class="mj-sp-header">
          <div class="mj-sp-title-group">
            <span class="mj-sp-icon" aria-hidden="true">
              <i class="fa-solid fa-display"></i>
            </span>
            <div>
              <h2 id="mj-screen-picker-title" class="mj-sp-title">Choose what to share</h2>
              <p class="mj-sp-subtitle">Select a screen or application window to share with the room.</p>
            </div>
          </div>
          <button
            type="button"
            class="mj-sp-close-btn"
            aria-label="Cancel screen share"
            data-testid="screen-picker-close-btn"
            (click)="OnCancel()"
          >
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
          </button>
        </header>

        <div class="mj-sp-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="mj-sp-tab"
            [class.active]="ActiveTab === 'all'"
            [attr.aria-selected]="ActiveTab === 'all'"
            data-testid="screen-picker-tab-all"
            (click)="ActiveTab = 'all'"
          >
            All ({{ Request.Sources.length }})
          </button>
          <button
            type="button"
            role="tab"
            class="mj-sp-tab"
            [class.active]="ActiveTab === 'screen'"
            [attr.aria-selected]="ActiveTab === 'screen'"
            data-testid="screen-picker-tab-screens"
            (click)="ActiveTab = 'screen'"
          >
            Screens ({{ ScreenCount }})
          </button>
          <button
            type="button"
            role="tab"
            class="mj-sp-tab"
            [class.active]="ActiveTab === 'window'"
            [attr.aria-selected]="ActiveTab === 'window'"
            data-testid="screen-picker-tab-windows"
            (click)="ActiveTab = 'window'"
          >
            Windows ({{ WindowCount }})
          </button>
        </div>

        <div class="mj-sp-grid" data-testid="screen-picker-grid">
          @for (source of FilteredSources; track source.Id) {
            <button
              type="button"
              class="mj-sp-card"
              [class.selected]="SelectedSourceId === source.Id"
              [attr.data-testid]="'screen-picker-source-' + source.Kind"
              (click)="SelectSource(source.Id)"
              (dblclick)="OnConfirmShare(source.Id)"
            >
              <div class="mj-sp-thumb-wrap">
                @if (source.ThumbnailDataUrl) {
                  <img
                    class="mj-sp-thumb"
                    [src]="source.ThumbnailDataUrl"
                    [alt]="source.Name"
                  />
                } @else {
                  <div class="mj-sp-thumb-fallback" aria-hidden="true">
                    <i
                      class="fa-solid"
                      [class.fa-desktop]="source.Kind === 'screen'"
                      [class.fa-window-maximize]="source.Kind === 'window'"
                    ></i>
                  </div>
                }
                <span class="mj-sp-kind-tag">
                  {{ source.Kind === 'screen' ? 'Screen' : 'Window' }}
                </span>
              </div>
              <div class="mj-sp-card-footer">
                @if (source.AppIconDataUrl) {
                  <img class="mj-sp-app-icon" [src]="source.AppIconDataUrl" alt="" />
                } @else {
                  <i
                    class="fa-solid mj-sp-card-icon"
                    [class.fa-display]="source.Kind === 'screen'"
                    [class.fa-window-restore]="source.Kind === 'window'"
                    aria-hidden="true"
                  ></i>
                }
                <span class="mj-sp-card-name" [title]="source.Name">{{ source.Name }}</span>
              </div>
            </button>
          } @empty {
            <div class="mj-sp-empty">
              No {{ ActiveTab === 'all' ? 'screens or windows' : ActiveTab + 's' }} available.
            </div>
          }
        </div>

        <footer class="mj-sp-footer">
          <div class="mj-sp-footer-actions">
            <button
              type="button"
              class="mj-sp-btn-primary"
              data-testid="screen-picker-share-btn"
              [disabled]="!EffectiveSelectedId"
              (click)="OnConfirmShare()"
            >
              <i class="fa-solid fa-share-from-square" aria-hidden="true"></i>
              <span>Share Selected</span>
            </button>
            <button
              type="button"
              class="mj-sp-btn-secondary"
              data-testid="screen-picker-cancel-btn"
              (click)="OnCancel()"
            >
              Cancel
            </button>
          </div>

          @if (Request.AudioRequested) {
            <label class="mj-sp-audio-toggle">
              <input
                type="checkbox"
                data-testid="screen-picker-audio-checkbox"
                [checked]="IncludeAudio"
                (change)="OnIncludeAudioChange($event)"
              />
              <span>Share system audio</span>
            </label>
          }
        </footer>
      </div>
    </div>
  `,
  styles: [`
    .mj-sp-backdrop {
      position: fixed;
      inset: 0;
      z-index: 9500;
      background: var(--mj-bg-overlay);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }

    .mj-sp-dialog {
      width: 100%;
      max-width: 720px;
      max-height: 82vh;
      border-radius: 14px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.35);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--mj-text-primary);
    }

    .mj-sp-header {
      padding: 14px 18px;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .mj-sp-title-group {
      display: flex;
      align-items: center;
      gap: 11px;
    }

    .mj-sp-icon {
      width: 34px;
      height: 34px;
      border-radius: 9px;
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 15px;
      flex-shrink: 0;
    }

    .mj-sp-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-sp-subtitle {
      margin: 2px 0 0;
      font-size: 12px;
      color: var(--mj-text-muted);
    }

    .mj-sp-close-btn {
      width: 30px;
      height: 30px;
      border-radius: 7px;
      border: 1px solid var(--mj-border-subtle);
      background: transparent;
      color: var(--mj-text-secondary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .mj-sp-close-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-sp-tabs {
      display: flex;
      gap: 6px;
      padding: 10px 18px;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
    }

    .mj-sp-tab {
      height: 30px;
      padding: 0 12px;
      border-radius: 7px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--mj-text-secondary);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }

    .mj-sp-tab:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-sp-tab.active {
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-brand-primary) 35%, transparent);
      color: var(--mj-brand-primary);
    }

    .mj-sp-grid {
      flex: 1;
      overflow-y: auto;
      padding: 16px 18px;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
      gap: 12px;
    }

    .mj-sp-card {
      padding: 8px;
      border-radius: 10px;
      border: 2px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      display: flex;
      flex-direction: column;
      gap: 8px;
      text-align: left;
      cursor: pointer;
      transition: border-color 0.14s ease, background 0.14s ease;
    }

    .mj-sp-card:hover {
      background: var(--mj-bg-surface-hover);
      border-color: var(--mj-border-strong);
    }

    .mj-sp-card.selected {
      border-color: var(--mj-brand-primary);
      background: color-mix(in srgb, var(--mj-brand-primary) 8%, var(--mj-bg-surface));
    }

    .mj-sp-thumb-wrap {
      position: relative;
      width: 100%;
      aspect-ratio: 16 / 9;
      border-radius: 6px;
      overflow: hidden;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .mj-sp-thumb {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }

    .mj-sp-thumb-fallback {
      font-size: 26px;
      color: var(--mj-text-muted);
    }

    .mj-sp-kind-tag {
      position: absolute;
      top: 6px;
      right: 6px;
      padding: 2px 6px;
      border-radius: 5px;
      font-size: 10px;
      font-weight: 600;
      background: var(--mj-bg-surface-elevated);
      color: var(--mj-text-secondary);
      border: 1px solid var(--mj-border-subtle);
    }

    .mj-sp-card-footer {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .mj-sp-app-icon {
      width: 16px;
      height: 16px;
      border-radius: 3px;
      flex-shrink: 0;
    }

    .mj-sp-card-icon {
      font-size: 12px;
      color: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .mj-sp-card-name {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-sp-empty {
      grid-column: 1 / -1;
      padding: 36px 16px;
      text-align: center;
      font-size: 13px;
      color: var(--mj-text-muted);
    }

    .mj-sp-footer {
      padding: 12px 18px;
      border-top: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .mj-sp-footer-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .mj-sp-btn-primary,
    .mj-sp-btn-secondary {
      height: 34px;
      padding: 0 14px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      cursor: pointer;
    }

    .mj-sp-btn-primary {
      border: none;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }

    .mj-sp-btn-primary:hover:not(:disabled) {
      background: var(--mj-brand-primary-hover);
    }

    .mj-sp-btn-primary:disabled {
      opacity: 0.45;
      cursor: default;
    }

    .mj-sp-btn-secondary {
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
    }

    .mj-sp-btn-secondary:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-sp-audio-toggle {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      color: var(--mj-text-secondary);
      cursor: pointer;
      user-select: none;
    }
  `],
})
export class DesktopScreenPickerModalComponent {
  private _request!: DesktopDisplayPickerRequest;

  @Input({ required: true })
  public set Request(value: DesktopDisplayPickerRequest) {
    this._request = value;
    this.IncludeAudio = value.AudioRequested;
    if (!this.SelectedSourceId || !value.Sources.some((s) => s.Id === this.SelectedSourceId)) {
      this.SelectedSourceId = value.Sources[0]?.Id ?? null;
    }
  }
  public get Request(): DesktopDisplayPickerRequest {
    return this._request;
  }

  @Output() public SourceSelected = new EventEmitter<{
    readonly RequestId: string;
    readonly SourceId: string;
    readonly IncludeAudio: boolean;
  }>();
  @Output() public Cancelled = new EventEmitter<string>();

  public ActiveTab: ScreenPickerTab = 'all';
  public SelectedSourceId: string | null = null;
  public IncludeAudio = false;

  public get ScreenCount(): number {
    return this.Request.Sources.filter((s) => s.Kind === 'screen').length;
  }

  public get WindowCount(): number {
    return this.Request.Sources.filter((s) => s.Kind === 'window').length;
  }

  public get FilteredSources(): readonly DesktopCaptureSourceDescriptor[] {
    if (this.ActiveTab === 'all') {
      return this.Request.Sources;
    }
    return this.Request.Sources.filter((s) => s.Kind === this.ActiveTab);
  }

  public get EffectiveSelectedId(): string | null {
    if (this.SelectedSourceId && this.Request.Sources.some((s) => s.Id === this.SelectedSourceId)) {
      return this.SelectedSourceId;
    }
    return null;
  }

  @HostListener('document:keydown.escape')
  public OnEscapeKey(): void {
    this.OnCancel();
  }

  public SelectSource(sourceId: string): void {
    this.SelectedSourceId = sourceId;
  }

  public OnIncludeAudioChange(event: Event): void {
    this.IncludeAudio = (event.target as HTMLInputElement).checked;
  }

  public OnConfirmShare(explicitSourceId?: string): void {
    const targetId = explicitSourceId ?? this.EffectiveSelectedId;
    if (!targetId) {
      return;
    }
    this.SourceSelected.emit({
      RequestId: this.Request.RequestId,
      SourceId: targetId,
      IncludeAudio: this.IncludeAudio,
    });
  }

  public OnCancel(): void {
    this.Cancelled.emit(this.Request.RequestId);
  }

  public OnBackdropClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) {
      this.OnCancel();
    }
  }
}
