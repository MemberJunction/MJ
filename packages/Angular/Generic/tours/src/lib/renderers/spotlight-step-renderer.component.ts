import { ChangeDetectionStrategy, Component, ViewEncapsulation } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { ISpotlightStepConfig } from '@memberjunction/tours-runtime';
import { BaseTourStepRenderer } from './base-step-renderer';
import { TourProgressRailComponent, TourStepHeaderComponent } from './tour-step-chrome.component';

@RegisterClass(BaseTourStepRenderer, 'Spotlight')
@Component({
  selector: 'mj-tour-spotlight-step',
  standalone: true,
  imports: [MJButtonDirective, TourStepHeaderComponent, TourProgressRailComponent],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mjt-step-content"
      [attr.role]="HostedInDialog ? null : 'dialog'"
      [attr.aria-modal]="HostedInDialog ? null : 'true'"
      [attr.aria-labelledby]="HostedInDialog ? null : StepHeadingId"
      [attr.aria-describedby]="HostedInDialog ? null : (Step.Body ? StepBodyId : null)"
    >
      <mj-tour-step-header
        [Step]="Step"
        [HeadingId]="StepHeadingId"
        [ShowProgress]="ShowProgress"
        (Dismiss)="OnDismiss()"
      />

      @if (Step.Body) {
        <div class="mjt-body" [id]="StepBodyId" [innerHTML]="FormatBodyHtml(Step.Body)"></div>
      }

      <div class="mjt-footer" [attr.aria-busy]="Session.IsTransitioning ? 'true' : null">
        <div class="mjt-footer-meta">
          @if (ShowProgress) {
            <mj-tour-progress-rail
              [Session]="Session"
              (StepSelected)="StepSelected.emit($event)"
            />
          }
          <span class="mjt-kbd-row" aria-hidden="true">
            <kbd class="mjt-kbd">&larr;</kbd>
            <kbd class="mjt-kbd">&rarr;</kbd>
            <kbd class="mjt-kbd">Esc</kbd>
          </span>
        </div>
        <div class="mjt-footer-actions">
          <button
            type="button"
            mjButton
            variant="primary"
            [disabled]="!!Session.IsTransitioning"
            (click)="OnNext()"
          >
            {{ Session.IsTransitioning ? 'Loading…' : NextLabel }}
          </button>
          @if (Session.CanGoBack) {
            <button
              type="button"
              mjButton
              variant="secondary"
              [disabled]="!!Session.IsTransitioning"
              (click)="OnBack()"
            >
              {{ BackLabel }}
            </button>
          }
          @if (!IsLastStep) {
            <button
              type="button"
              mjButton
              variant="flat"
              [disabled]="!!Session.IsTransitioning"
              (click)="OnDismiss()"
            >
              {{ DismissLabel }}
            </button>
          }
        </div>
      </div>
    </div>
  `,
})
export class SpotlightStepRenderer extends BaseTourStepRenderer<ISpotlightStepConfig> {
  public get ShowProgress(): boolean {
    return this.Step?.Configuration?.ShowProgress !== false;
  }

  public get NextLabel(): string {
    return this.Step?.Configuration?.NextButtonText ?? (this.IsLastStep ? 'Done' : 'Next');
  }

  public get BackLabel(): string {
    return this.Step?.Configuration?.BackButtonText ?? 'Back';
  }

  public get DismissLabel(): string {
    return this.Step?.Configuration?.DismissButtonText ?? 'Dismiss';
  }

  public get IsLastStep(): boolean {
    if (!this.Step) {
      return false;
    }
    return this.Step.IsLastStep ?? this.Step.StepIndex >= this.Step.TotalSteps - 1;
  }

  public OnNext(): void {
    this.NextRequested.emit({ StepKey: this.Step.StepKey });
  }

  public OnBack(): void {
    this.BackRequested.emit({ StepKey: this.Step.StepKey });
  }

  public OnDismiss(): void {
    this.DismissRequested.emit({ StepKey: this.Step.StepKey });
  }
}
