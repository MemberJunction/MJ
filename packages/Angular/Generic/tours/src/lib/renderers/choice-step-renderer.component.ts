import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  ViewEncapsulation,
  inject,
  signal,
} from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { IChoiceOption, IChoiceStepConfig } from '@memberjunction/tours-runtime';
import { BaseTourStepRenderer } from './base-step-renderer';
import { TourProgressRailComponent, TourStepHeaderComponent } from './tour-step-chrome.component';

/**
 * `Choice` step renderer supporting 2–4+ branching cards with `1`–`9` keyboard selection
 * and optional `KnowledgeCheck` feedback before advancing (§5.3).
 */
@RegisterClass(BaseTourStepRenderer, 'Choice')
@Component({
  selector: 'mj-tour-choice-step',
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
      [attr.aria-describedby]="HostedInDialog ? null : (QuestionText ? StepBodyId : null)"
      (keydown)="OnStepKeyDown($event)"
    >
      <mj-tour-step-header
        [Step]="Step"
        [HeadingId]="StepHeadingId"
        (Dismiss)="OnDismiss()"
      />

      @if (QuestionText) {
        <div class="mjt-body" [id]="StepBodyId" [innerHTML]="FormatBodyHtml(QuestionText)"></div>
      }

      <div class="mjt-choice-list" role="radiogroup" [attr.aria-labelledby]="StepHeadingId">
        @for (option of Options; track option.Key) {
          <button
            type="button"
            class="mjt-choice-option"
            [class.mjt-choice-option--selected]="selectedOption()?.Key === option.Key"
            [attr.aria-checked]="selectedOption()?.Key === option.Key"
            role="radio"
            (click)="OnSelectOption(option)"
          >
            <span class="mjt-choice-icon" aria-hidden="true">
              @switch (ResolveOptionIcon(option)) {
                @case ('database') {
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <ellipse cx="12" cy="5" rx="9" ry="3" />
                    <path d="M3 5v14a9 3 0 0 0 18 0V5" />
                    <path d="M3 12a9 3 0 0 0 18 0" />
                  </svg>
                }
                @case ('dashboard') {
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <rect width="7" height="9" x="3" y="3" rx="1" />
                    <rect width="7" height="5" x="14" y="3" rx="1" />
                    <rect width="7" height="9" x="14" y="12" rx="1" />
                    <rect width="7" height="5" x="3" y="16" rx="1" />
                  </svg>
                }
                @case ('automation') {
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                  </svg>
                }
                @case ('ai') {
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
                  </svg>
                }
                @case ('search') {
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                }
                @default {
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="6" x2="6" y1="3" y2="15" />
                    <circle cx="18" cy="6" r="3" />
                    <circle cx="6" cy="18" r="3" />
                    <path d="M18 9a9 9 0 0 1-9 9" />
                  </svg>
                }
              }
            </span>
            <span class="mjt-choice-copy">
              <strong>{{ option.Label }}</strong>
              @if (option.Description) {
                <span class="mjt-hint">{{ option.Description }}</span>
              }
            </span>
            @if ($index < 9) {
              <kbd class="mjt-kbd" aria-hidden="true">{{ $index + 1 }}</kbd>
            }
          </button>
        }
      </div>

      @if (IsKnowledgeCheck && selectedOption(); as picked) {
        <div
          class="mjt-choice-feedback"
          [class.mjt-choice-feedback--correct]="picked.IsCorrect === true"
          [class.mjt-choice-feedback--incorrect]="picked.IsCorrect === false"
          role="status"
          aria-live="polite"
        >
          <strong>{{ picked.IsCorrect ? 'Correct' : 'Not quite' }}</strong>
          @if (picked.Feedback) {
            <span> — {{ picked.Feedback }}</span>
          }
        </div>
      }

      <div class="mjt-footer" [attr.aria-busy]="Session.IsTransitioning ? 'true' : null">
        <div class="mjt-footer-meta">
          <mj-tour-progress-rail
            [Session]="Session"
            (StepSelected)="StepSelected.emit($event)"
          />
        </div>
        <div class="mjt-footer-actions">
          @if (ShowContinueButton) {
            <button
              type="button"
              mjButton
              variant="primary"
              [disabled]="!!Session.IsTransitioning"
              (click)="OnConfirmChoice()"
            >
              {{ Session.IsTransitioning ? 'Loading…' : 'Continue' }}
            </button>
          }
          @if (Session.CanGoBack) {
            <button
              type="button"
              mjButton
              variant="secondary"
              [disabled]="!!Session.IsTransitioning"
              (click)="OnBack()"
            >
              Back
            </button>
          }
          <button
            type="button"
            mjButton
            variant="flat"
            [disabled]="!!Session.IsTransitioning"
            (click)="OnDismiss()"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  `,
})
export class ChoiceStepRenderer
  extends BaseTourStepRenderer<IChoiceStepConfig>
  implements AfterViewInit, OnDestroy
{
  private readonly hostEl: ElementRef<HTMLElement> = inject(ElementRef);
  private enclosingDialog: HTMLElement | null = null;
  private readonly onEnclosingDialogKeyDown = (event: KeyboardEvent): void => {
    // Only handle events dispatched directly on the enclosing dialog shell (e.g. immediately after
    // FocusStepDialog() focuses #floatingDialog). Events from children inside .mjt-step-content
    // are already handled by (keydown) on .mjt-step-content, avoiding double-firing.
    if (event.target === this.enclosingDialog) {
      this.OnStepKeyDown(event);
    }
  };

  protected readonly selectedOption = signal<IChoiceOption | null>(null);

  public ngAfterViewInit(): void {
    const host = this.hostEl.nativeElement;
    const dialog = host.closest('[role="dialog"]');
    if (dialog instanceof HTMLElement && dialog !== host && !host.contains(dialog)) {
      this.enclosingDialog = dialog;
      dialog.addEventListener('keydown', this.onEnclosingDialogKeyDown);
    }
  }

  public ngOnDestroy(): void {
    if (this.enclosingDialog) {
      this.enclosingDialog.removeEventListener('keydown', this.onEnclosingDialogKeyDown);
      this.enclosingDialog = null;
    }
  }

  public get QuestionText(): string {
    return this.Step?.Configuration?.Question ?? this.Step?.Body ?? '';
  }

  public get Options(): ReadonlyArray<IChoiceOption> {
    return this.Step?.Configuration?.Options ?? [];
  }

  public get IsKnowledgeCheck(): boolean {
    return Boolean(this.Step?.Configuration?.IsKnowledgeCheck);
  }

  public ResolveOptionIcon(option: IChoiceOption): 'database' | 'dashboard' | 'automation' | 'ai' | 'search' | 'branch' {
    const raw = (option.Icon ?? '').trim().toLowerCase();
    if (raw === 'database' || raw === 'data' || raw === 'table') return 'database';
    if (raw === 'dashboard' || raw === 'dashboards' || raw === 'pin' || raw === 'home') return 'dashboard';
    if (raw === 'automation' || raw === 'workflow' || raw === 'bolt' || raw === 'govern') return 'automation';
    if (raw === 'ai' || raw === 'sage' || raw === 'sparkles') return 'ai';
    if (raw === 'search' || raw === 'omnibar') return 'search';
    const key = option.Key.toLowerCase();
    if (key.includes('data') || key.includes('entity') || key.includes('view')) return 'database';
    if (key.includes('dash') || key.includes('pin') || key.includes('home')) return 'dashboard';
    if (key.includes('auto') || key.includes('workflow') || key.includes('admin') || key.includes('govern')) return 'automation';
    if (key.includes('ai') || key.includes('sage') || key.includes('agent')) return 'ai';
    if (key.includes('search') || key.includes('find')) return 'search';
    return 'branch';
  }

  public get ShowContinueButton(): boolean {
    return Boolean(
      this.selectedOption() &&
        (this.IsKnowledgeCheck || this.Step?.Configuration?.ShowFeedbackBeforeAdvance),
    );
  }

  public OnStepKeyDown(event: KeyboardEvent): void {
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const num = Number(event.key);
    if (Number.isInteger(num) && num >= 1 && num <= 9) {
      const option = this.Options[num - 1];
      if (option) {
        event.preventDefault();
        this.OnSelectOption(option);
      }
    }
  }

  public OnSelectOption(option: IChoiceOption): void {
    this.selectedOption.set(option);
    if (!this.IsKnowledgeCheck && !this.Step?.Configuration?.ShowFeedbackBeforeAdvance) {
      this.ChoiceMade.emit({
        StepKey: this.Step.StepKey,
        ChoiceKey: option.Key,
        IsCorrect: option.IsCorrect,
      });
    }
  }

  public OnConfirmChoice(): void {
    const picked = this.selectedOption();
    if (!picked) {
      return;
    }
    this.ChoiceMade.emit({
      StepKey: this.Step.StepKey,
      ChoiceKey: picked.Key,
      IsCorrect: picked.IsCorrect,
    });
  }

  public OnBack(): void {
    this.BackRequested.emit({ StepKey: this.Step.StepKey });
  }

  public OnDismiss(): void {
    this.DismissRequested.emit({ StepKey: this.Step.StepKey });
  }
}
