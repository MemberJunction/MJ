import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
  inject,
} from '@angular/core';
import { EntityInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

/** Event emitted when an ephemeral AI Smart Filter preview is generated. */
export interface AiFilterPreviewGeneratedEvent {
  Prompt: string;
  WhereClause: string;
  UserExplanation: string;
}

/** Narrow structural contract satisfied by GraphQLDataProvider for Smart Filter preview calls. */
interface SmartFilterPreviewCapableProvider {
  PreviewSmartFilter?(params: {
    EntityName: string;
    Prompt: string;
    AlternateBaseView?: string;
  }): Promise<{
    Success: boolean;
    WhereClause: string;
    UserExplanation: string;
    ErrorMessage?: string;
  }>;
}

/**
 * Natural-language AI filter bar invoking the ephemeral `PreviewSmartFilter` resolver
 * without creating or mutating a saved `MJ: User Views` record.
 */
@Component({
  standalone: false,
  selector: 'mj-ai-filter-bar',
  templateUrl: './ai-filter-bar.component.html',
  styleUrls: ['./ai-filter-bar.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AiFilterBarComponent extends BaseAngularComponent implements OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() Entity: EntityInfo | null = null;
  @Input() AlternateBaseView: string | null = null;
  @Input() Enabled: boolean = true;
  @Input() ActivePrompt: string = '';
  @Input() ActiveExplanation: string = '';

  @Output() PreviewGenerated = new EventEmitter<AiFilterPreviewGeneratedEvent>();
  @Output() PreviewCleared = new EventEmitter<void>();

  public PromptText: string = '';
  public IsGenerating: boolean = false;
  public ErrorMessage: string | null = null;

  public get SupportsSmartFilterPreview(): boolean {
    const provider = this.ProviderToUse as SmartFilterPreviewCapableProvider | null | undefined;
    return Boolean(this.Enabled && this.Entity && typeof provider?.PreviewSmartFilter === 'function');
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['ActivePrompt'] && !this.IsGenerating) {
      this.PromptText = this.ActivePrompt || '';
    }
    if (changes['Entity']) {
      this.ErrorMessage = null;
    }
  }

  public async OnSubmitPrompt(): Promise<void> {
    const trimmedPrompt = this.PromptText.trim();
    if (!this.Entity || !trimmedPrompt || this.IsGenerating) {
      return;
    }
    const previewProvider = this.ProviderToUse as SmartFilterPreviewCapableProvider | null | undefined;
    if (typeof previewProvider?.PreviewSmartFilter !== 'function') {
      this.ErrorMessage = 'AI filter preview is unavailable on the current data provider.';
      this.cdr.markForCheck();
      return;
    }

    this.IsGenerating = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    try {
      const response = await previewProvider.PreviewSmartFilter({
        EntityName: this.Entity.Name,
        Prompt: trimmedPrompt,
        ...(this.AlternateBaseView?.trim() ? { AlternateBaseView: this.AlternateBaseView.trim() } : {}),
      });

      if (!response.Success) {
        this.ErrorMessage = response.ErrorMessage || 'Could not generate an AI filter for this prompt.';
        return;
      }

      this.PreviewGenerated.emit({
        Prompt: trimmedPrompt,
        WhereClause: response.WhereClause,
        UserExplanation: response.UserExplanation,
      });
    } catch (error) {
      this.ErrorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      this.IsGenerating = false;
      this.cdr.markForCheck();
    }
  }

  public OnClearPreview(): void {
    this.PromptText = '';
    this.ErrorMessage = null;
    this.PreviewCleared.emit();
    this.cdr.markForCheck();
  }
}
