import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  Output,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  AfterJoinByCodeEventArgs,
  AfterMeetNowEventArgs,
  AfterQuickScheduleEventArgs,
  BeforeJoinByCodeEventArgs,
  BeforeMeetNowEventArgs,
  BeforeQuickScheduleEventArgs,
} from './meeting-widget-events';

/**
 * Pure L1 compact quick-launch Angular widget providing:
 * - 1-click **Meet Now** CTA
 * - **Join by Code** input + submit button
 * - **Schedule Meeting** CTA
 *
 * All actions follow the cancelable `Before*` / `After*` event contract with zero MJ Core or Router dependencies.
 */
@Component({
  selector: 'mj-quick-meet-widget',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, MJButtonDirective],
  template: `
    <section class="mj-qmw" data-testid="quick-meet-widget">
      <header class="mj-qmw__header">
        <div class="mj-qmw__icon">
          <i class="fa-solid fa-video"></i>
        </div>
        <div class="mj-qmw__headings">
          <h4 class="mj-qmw__title">{{ Title }}</h4>
          <p class="mj-qmw__subtitle">{{ Subtitle }}</p>
        </div>
      </header>

      @if (ErrorMessage) {
        <div class="mj-qmw__error" role="alert" data-testid="quick-meet-error">
          <i class="fa-solid fa-circle-exclamation"></i>
          <span>{{ ErrorMessage }}</span>
        </div>
      }

      <div class="mj-qmw__primary-actions">
        <button
          mjButton
          type="button"
          Variant="primary"
          data-testid="quick-meet-now-btn"
          [disabled]="StartingInstant || JoiningByCode"
          (click)="TriggerMeetNow()">
          <i class="fa-solid" [class.fa-bolt]="!StartingInstant" [class.fa-spinner]="StartingInstant" [class.fa-spin]="StartingInstant"></i>
          {{ StartingInstant ? 'Starting…' : 'Meet Now' }}
        </button>

        <button
          mjButton
          type="button"
          Variant="outline"
          data-testid="quick-meet-schedule-btn"
          [disabled]="StartingInstant || JoiningByCode"
          (click)="TriggerSchedule()">
          <i class="fa-solid fa-calendar-plus"></i>
          Schedule Meeting
        </button>
      </div>

      <form class="mj-qmw__join-form" (ngSubmit)="TriggerJoinByCode()">
        <label class="mj-qmw__sr-only" for="mj-qmw-code">Meeting Join Code</label>
        <input
          id="mj-qmw-code"
          name="JoinCodeInput"
          type="text"
          class="mj-qmw__code-input"
          data-testid="quick-meet-code-input"
          placeholder="Enter join code (e.g. ABCD234567)"
          [(ngModel)]="JoinCodeInput"
        />
        <button
          mjButton
          type="submit"
          Variant="outline"
          Size="sm"
          data-testid="quick-meet-join-code-btn"
          [disabled]="!CanSubmitJoinCode || JoiningByCode">
          <i class="fa-solid fa-arrow-right-to-bracket"></i>
          {{ JoiningByCode ? 'Joining…' : 'Join' }}
        </button>
      </form>
    </section>
  `,
  styles: [`
    .mj-qmw {
      display: flex;
      flex-direction: column;
      gap: 0.875rem;
      padding: 1rem 1.125rem;
      border-radius: 12px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-primary);
    }

    .mj-qmw__header {
      display: flex;
      align-items: center;
      gap: 0.75rem;
    }

    .mj-qmw__icon {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 2.25rem;
      height: 2.25rem;
      border-radius: 10px;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      flex-shrink: 0;
    }

    .mj-qmw__headings {
      display: flex;
      flex-direction: column;
      gap: 0.125rem;
    }

    .mj-qmw__title {
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-qmw__subtitle {
      margin: 0;
      font-size: 0.8125rem;
      color: var(--mj-text-secondary);
    }

    .mj-qmw__error {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.5rem 0.75rem;
      border-radius: 8px;
      background: var(--mj-status-error-bg);
      border: 1px solid var(--mj-status-error-border);
      color: var(--mj-status-error-text);
      font-size: 0.8125rem;
    }

    .mj-qmw__primary-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .mj-qmw__join-form {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }

    .mj-qmw__code-input {
      flex: 1 1 auto;
      min-width: 0;
      padding: 0.4375rem 0.75rem;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      font-size: 0.875rem;
    }

    .mj-qmw__code-input:focus {
      outline: 2px solid var(--mj-border-focus);
      outline-offset: 1px;
    }

    .mj-qmw__sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
    }
  `],
})
export class MJQuickMeetWidgetComponent {
  @Input() Title = 'Quick Meet';
  @Input() Subtitle = 'Start an instant room, join by code, or schedule a meeting.';
  @Input() DefaultInstantTitle = 'Instant Meeting';
  @Input() StartingInstant = false;
  @Input() JoiningByCode = false;
  @Input() ErrorMessage: string | null = null;

  @Output() BeforeMeetNow = new EventEmitter<BeforeMeetNowEventArgs>();
  @Output() AfterMeetNow = new EventEmitter<AfterMeetNowEventArgs>();
  @Output() BeforeJoinByCode = new EventEmitter<BeforeJoinByCodeEventArgs>();
  @Output() AfterJoinByCode = new EventEmitter<AfterJoinByCodeEventArgs>();
  @Output() BeforeSchedule = new EventEmitter<BeforeQuickScheduleEventArgs>();
  @Output() AfterSchedule = new EventEmitter<AfterQuickScheduleEventArgs>();

  public JoinCodeInput = '';

  public get CanSubmitJoinCode(): boolean {
    return this.JoinCodeInput.trim().length > 0;
  }

  public TriggerMeetNow(): void {
    const title = this.DefaultInstantTitle.trim() || 'Instant Meeting';
    const before = new BeforeMeetNowEventArgs(title);
    this.BeforeMeetNow.emit(before);
    if (before.Cancel) {
      return;
    }
    this.AfterMeetNow.emit(new AfterMeetNowEventArgs(title));
  }

  public TriggerJoinByCode(): void {
    const code = this.JoinCodeInput.trim().toUpperCase();
    if (!code) {
      return;
    }
    const before = new BeforeJoinByCodeEventArgs(code);
    this.BeforeJoinByCode.emit(before);
    if (before.Cancel) {
      return;
    }
    this.AfterJoinByCode.emit(new AfterJoinByCodeEventArgs(code));
  }

  public TriggerSchedule(): void {
    const before = new BeforeQuickScheduleEventArgs('quick-meet');
    this.BeforeSchedule.emit(before);
    if (before.Cancel) {
      return;
    }
    this.AfterSchedule.emit(new AfterQuickScheduleEventArgs('quick-meet'));
  }
}
