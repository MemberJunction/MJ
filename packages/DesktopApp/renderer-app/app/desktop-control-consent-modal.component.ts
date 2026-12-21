import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  Output,
  ViewChild,
} from '@angular/core';
import {
  FormatPermissionLevelLabel,
  SupportPermissionLadder,
  type ControlLease,
  type SupportPermissionLevel,
} from '@memberjunction/ai-control-security-core';

const DURATION_OPTIONS_MINUTES: readonly number[] = [1, 5, 15, 30]; // Bounded opt-in durations (default 5 min, max 30 min per ADR-6)
const MS_PER_MINUTE = 60_000; // Milliseconds per minute conversion factor

interface PermissionTierOption {
  readonly Level: SupportPermissionLevel;
  readonly Label: string;
  readonly Description: string;
}

const SELECTABLE_TIERS: readonly PermissionTierOption[] = [
  {
    Level: 'SeeOnly',
    Label: 'View-Only',
    Description: 'Can inspect screen snapshots and window metadata only. Zero input allowed.',
  },
  {
    Level: 'CoBrowseHighlight',
    Label: 'Suggest & Highlight',
    Description: 'Can read screen state and draw guidance cues. Cannot click or type.',
  },
  {
    Level: 'ActWithApproval',
    Label: 'Guided Click',
    Description: 'Requires your explicit confirmation before every mouse or keyboard action.',
  },
  {
    Level: 'ActSupervised',
    Label: 'Autonomous (Supervised)',
    Description: 'Can click, scroll, and type directly while safety guards and kill-switches stay active.',
  },
];

/**
 * Explicit Time-Boxed Opt-In Modal for Agent / Operator OS Desktop Control (ADR-6).
 *
 * Security UX invariants:
 * - Default is ALWAYS Deny / Off (Escape key and backdrop click immediately deny).
 * - Displays requesting agent/operator name, permission tier, requested duration (default 5m, max 30m),
 *   MDM ceiling clamps, Sensitive-App Guard protections, and instant kill-switch shortcut.
 */
@Component({
  selector: 'mj-desktop-control-consent-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mj-dc-backdrop"
      [class.mj-dc-backdrop--standalone]="Standalone"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mj-dc-consent-title"
      data-testid="desktop-control-consent-modal"
      (click)="OnBackdropClick($event)"
    >
      <div class="mj-dc-dialog" [class.mj-dc-dialog--standalone]="Standalone">
        <header class="mj-dc-header">
          <div class="mj-dc-title-group">
            <span class="mj-dc-shield" aria-hidden="true">
              <i class="fa-solid fa-shield-halved"></i>
            </span>
            <div>
              <span class="mj-dc-eyebrow">Opt-In Desktop Control Request</span>
              <h2 id="mj-dc-consent-title" class="mj-dc-title" data-testid="control-consent-requester">
                {{ Lease.RequesterName }} is requesting temporary control
              </h2>
            </div>
          </div>
          <button
            type="button"
            class="mj-dc-close-btn"
            aria-label="Deny control request"
            data-testid="control-consent-close-btn"
            (click)="OnDeny()"
          >
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
          </button>
        </header>

        <div class="mj-dc-body">
          @if (Lease.Reason) {
            <p class="mj-dc-reason" data-testid="control-consent-reason">{{ Lease.Reason }}</p>
          }

          @if (Lease.ClampedByMdm) {
            <div class="mj-dc-mdm-banner" role="status" data-testid="control-consent-mdm-banner">
              <i class="fa-solid fa-building-shield" aria-hidden="true"></i>
              <span>
                Organization policy capped this request to
                <strong>{{ FormatLevel(Lease.EffectiveLevel) }}</strong>.
              </span>
            </div>
          }

          <section class="mj-dc-section">
            <div class="mj-dc-section-label">Permission Tier</div>
            <div class="mj-dc-tier-grid" role="radiogroup" aria-label="Permission tier">
              @for (tier of TierOptions; track tier.Level) {
                <button
                  type="button"
                  role="radio"
                  class="mj-dc-tier-card"
                  [class.selected]="SelectedLevel === tier.Level"
                  [disabled]="IsTierDisabled(tier.Level)"
                  [attr.aria-checked]="SelectedLevel === tier.Level"
                  [attr.data-testid]="'control-tier-' + tier.Level"
                  (click)="SelectLevel(tier.Level)"
                >
                  <span class="mj-dc-tier-name">{{ tier.Label }}</span>
                  <span class="mj-dc-tier-desc">{{ tier.Description }}</span>
                </button>
              }
            </div>
          </section>

          <section class="mj-dc-section">
            <div class="mj-dc-section-label">Time-Boxed Lease Duration (Auto-Expires)</div>
            <div class="mj-dc-duration-row">
              @for (mins of DurationOptionsMinutes; track mins) {
                <button
                  type="button"
                  class="mj-dc-duration-pill"
                  [class.selected]="SelectedDurationMinutes === mins"
                  [disabled]="IsDurationDisabled(mins)"
                  [attr.data-testid]="'control-duration-' + mins"
                  (click)="SelectDurationMinutes(mins)"
                >
                  {{ mins }} min
                </button>
              }
            </div>
          </section>

          <ul class="mj-dc-safeguards" aria-label="Active safety protections">
            <li>
              <i class="fa-solid fa-keyboard" aria-hidden="true"></i>
              <span>
                Instant Kill-Switch: press <kbd>{{ ShortcutDisplay }}</kbd> anytime to revoke immediately.
              </span>
            </li>
            <li>
              <i class="fa-solid fa-computer-mouse" aria-hidden="true"></i>
              <span>Moving your mouse manually auto-pauses agent input immediately.</span>
            </li>
            <li>
              <i class="fa-solid fa-lock" aria-hidden="true"></i>
              <span>
                Sensitive-App Guard blocks password managers, Keychain/UAC prompts, banking, and password fields.
              </span>
            </li>
            <li>
              <i class="fa-solid fa-clipboard-list" aria-hidden="true"></i>
              <span>Every action is recorded in the redacted audit log (typed secrets are never logged).</span>
            </li>
          </ul>
        </div>

        <footer class="mj-dc-footer">
          <button
            type="button"
            class="mj-dc-btn-allow"
            data-testid="control-consent-allow-btn"
            (click)="OnAllow()"
          >
            <i class="fa-solid fa-check" aria-hidden="true"></i>
            <span>Allow for {{ SelectedDurationMinutes }} min</span>
          </button>
          <button
            #denyBtn
            type="button"
            class="mj-dc-btn-deny"
            data-testid="control-consent-deny-btn"
            autofocus
            (click)="OnDeny()"
          >
            Deny (Default)
          </button>
        </footer>
      </div>
    </div>
  `,
  styles: [`
    .mj-dc-backdrop {
      position: fixed;
      inset: 0;
      z-index: 9800;
      background: var(--mj-bg-overlay);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }

    .mj-dc-backdrop--standalone {
      padding: 0;
      background: var(--mj-bg-surface);
      align-items: stretch;
      justify-content: stretch;
    }

    .mj-dc-dialog {
      width: 100%;
      max-width: 580px;
      border-radius: 14px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-strong);
      box-shadow: var(--mj-shadow-xl);
      color: var(--mj-text-primary);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .mj-dc-dialog--standalone {
      max-width: none;
      height: 100vh;
      border-radius: 0;
      border: 0;
      box-shadow: none;
    }

    .mj-dc-header {
      padding: 16px 20px;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .mj-dc-title-group {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .mj-dc-shield {
      width: 38px;
      height: 38px;
      border-radius: 10px;
      background: var(--mj-status-warning-bg);
      border: 1px solid var(--mj-status-warning-border);
      color: var(--mj-status-warning-text);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 17px;
      flex-shrink: 0;
    }

    .mj-dc-eyebrow {
      display: block;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--mj-status-warning-text);
    }

    .mj-dc-title {
      margin: 2px 0 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-dc-close-btn {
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

    .mj-dc-close-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-dc-body {
      padding: 16px 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      flex: 1;
      overflow-y: auto;
      min-height: 0;
    }

    .mj-dc-reason {
      margin: 0;
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-subtle);
      font-size: 12px;
      color: var(--mj-text-secondary);
    }

    .mj-dc-mdm-banner {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      border-radius: 8px;
      background: var(--mj-status-info-bg);
      border: 1px solid var(--mj-status-info-border);
      color: var(--mj-status-info-text);
      font-size: 12px;
    }

    .mj-dc-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .mj-dc-section-label {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--mj-text-muted);
    }

    .mj-dc-tier-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }

    .mj-dc-tier-card {
      padding: 10px 12px;
      border-radius: 9px;
      border: 1.5px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      text-align: left;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 3px;
      transition: border-color 0.14s ease, background 0.14s ease;
    }

    .mj-dc-tier-card:hover:not(:disabled) {
      background: var(--mj-bg-surface-hover);
      border-color: var(--mj-border-strong);
    }

    .mj-dc-tier-card.selected {
      border-color: var(--mj-brand-primary);
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
    }

    .mj-dc-tier-card:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .mj-dc-tier-name {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-dc-tier-desc {
      font-size: 11px;
      line-height: 1.35;
      color: var(--mj-text-muted);
    }

    .mj-dc-duration-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .mj-dc-duration-pill {
      flex: 1;
      height: 32px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-secondary);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }

    .mj-dc-duration-pill:hover:not(:disabled) {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-dc-duration-pill.selected {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }

    .mj-dc-duration-pill:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .mj-dc-safeguards {
      margin: 0;
      padding: 10px 12px;
      list-style: none;
      border-radius: 9px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 11px;
      color: var(--mj-text-secondary);
    }

    .mj-dc-safeguards li {
      display: flex;
      align-items: flex-start;
      gap: 8px;
    }

    .mj-dc-safeguards i {
      margin-top: 2px;
      color: var(--mj-brand-primary);
      width: 14px;
      text-align: center;
      flex-shrink: 0;
    }

    .mj-dc-safeguards kbd {
      padding: 1px 5px;
      border-radius: 4px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-dc-footer {
      padding: 14px 20px;
      border-top: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 10px;
    }

    .mj-dc-btn-deny,
    .mj-dc-btn-allow {
      height: 36px;
      padding: 0 16px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 7px;
    }

    .mj-dc-btn-deny {
      border: 1px solid var(--mj-border-strong);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
    }

    .mj-dc-btn-deny:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-dc-btn-allow {
      border: none;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }

    .mj-dc-btn-allow:hover {
      background: var(--mj-brand-primary-hover, var(--mj-brand-primary));
    }
  `],
})
export class DesktopControlConsentModalComponent implements AfterViewInit {
  private _lease!: ControlLease;

  @ViewChild('denyBtn') private denyBtnRef?: ElementRef<HTMLButtonElement>;

  @Input({ required: true })
  public set Lease(value: ControlLease) {
    this._lease = value;
    this.SelectedLevel = value.EffectiveLevel === 'Disabled' ? 'SeeOnly' : value.EffectiveLevel;
    const requestedMins = Math.round((value.RequestedDurationMs || 5 * MS_PER_MINUTE) / MS_PER_MINUTE);
    this.SelectedDurationMinutes = this.closestAllowedDurationMinutes(requestedMins);
  }
  public get Lease(): ControlLease {
    return this._lease;
  }

  @Input() public MdmPermissionCeiling: SupportPermissionLevel | null = null;
  @Input() public MdmMaxLeaseDurationMs: number | null = null;
  @Input() public Platform: 'darwin' | 'win32' | 'linux' = 'darwin';
  /** When true, fills the standalone Electron consent window edge-to-edge without an outer dark backdrop frame. */
  @Input() public Standalone = false;

  @Output() public Approved = new EventEmitter<{
    readonly RequestId: string;
    readonly LeaseId: string;
    readonly ApprovedLevel: SupportPermissionLevel;
    readonly DurationMs: number;
  }>();
  @Output() public Denied = new EventEmitter<{
    readonly RequestId: string;
    readonly LeaseId: string;
  }>();

  public ngAfterViewInit(): void {
    this.denyBtnRef?.nativeElement.focus();
  }

  public readonly TierOptions = SELECTABLE_TIERS;
  public readonly DurationOptionsMinutes = DURATION_OPTIONS_MINUTES;
  public SelectedLevel: SupportPermissionLevel = 'ActWithApproval';
  public SelectedDurationMinutes = 5;

  public get ShortcutDisplay(): string {
    return this.Platform === 'darwin' ? '⌘⌥Esc' : 'Ctrl+Alt+Esc';
  }

  @HostListener('document:keydown.escape')
  public OnEscapeKey(): void {
    this.OnDeny();
  }

  public FormatLevel(level: SupportPermissionLevel): string {
    return FormatPermissionLevelLabel(level);
  }

  public IsTierDisabled(level: SupportPermissionLevel): boolean {
    if (!this.MdmPermissionCeiling) {
      return false;
    }
    return SupportPermissionLadder.RankOf(level) > SupportPermissionLadder.RankOf(this.MdmPermissionCeiling);
  }

  public IsDurationDisabled(mins: number): boolean {
    if (this.MdmMaxLeaseDurationMs === null) {
      return false;
    }
    return mins * MS_PER_MINUTE > this.MdmMaxLeaseDurationMs;
  }

  public SelectLevel(level: SupportPermissionLevel): void {
    if (!this.IsTierDisabled(level)) {
      this.SelectedLevel = level;
    }
  }

  public SelectDurationMinutes(mins: number): void {
    if (!this.IsDurationDisabled(mins)) {
      this.SelectedDurationMinutes = mins;
    }
  }

  public OnAllow(): void {
    this.Approved.emit({
      RequestId: this.Lease.RequestId,
      LeaseId: this.Lease.LeaseId,
      ApprovedLevel: this.SelectedLevel,
      DurationMs: this.SelectedDurationMinutes * MS_PER_MINUTE,
    });
  }

  public OnDeny(): void {
    this.Denied.emit({
      RequestId: this.Lease.RequestId,
      LeaseId: this.Lease.LeaseId,
    });
  }

  public OnBackdropClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) {
      this.OnDeny();
    }
  }

  private closestAllowedDurationMinutes(requestedMins: number): number {
    const allowed = DURATION_OPTIONS_MINUTES.filter((m) => !this.IsDurationDisabled(m));
    if (allowed.length === 0) {
      return 1;
    }
    let best = allowed[0];
    let bestDiff = Math.abs(best - requestedMins);
    for (const candidate of allowed) {
      const diff = Math.abs(candidate - requestedMins);
      if (diff < bestDiff) {
        best = candidate;
        bestDiff = diff;
      }
    }
    return best;
  }
}
