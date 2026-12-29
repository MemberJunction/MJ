import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  DeriveThemeFromBrandKit,
  NEUTRAL_EDITORIAL_BRAND_THEME,
  NEUTRAL_EDITORIAL_FALLBACK_NOTICE,
  VerifyThemeWcagAA,
  type DerivedBrandKitTheme,
  type MediaBrandKitCandidate,
} from '@memberjunction/artifacts-core';
import { UUIDsEqual } from '@memberjunction/global';
import { MJAlertComponent, MJButtonDirective, MJDialogActionsComponent, MJDialogComponent } from '@memberjunction/ng-ui-components';

/** Enriched picker option rendered inside {@link MediaBrandKitPickerModalComponent}. */
export interface MediaBrandKitOptionCard {
  Candidate: MediaBrandKitCandidate;
  Theme: DerivedBrandKitTheme;
  WcagPassed: boolean;
  Swatches: string[];
}

/**
 * Brand Kit selection modal implementing Blueprint Decision D4.
 * Prompted automatically when >1 active Brand Kits exist and none is pinned on the Media production,
 * or opened on demand from the Media Studio header Brand Kit badge.
 */
@Component({
  standalone: true,
  selector: 'mj-media-brand-kit-picker-modal',
  imports: [CommonModule, MJDialogComponent, MJDialogActionsComponent, MJButtonDirective, MJAlertComponent],
  templateUrl: './media-brand-kit-picker-modal.component.html',
  styleUrls: ['./media-brand-kit-picker-modal.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MediaBrandKitPickerModalComponent {
  private readonly cdr = inject(ChangeDetectorRef);

  private _visible = false;
  private _candidates: MediaBrandKitCandidate[] = [];
  private _selectedBrandKitId: string | null = null;

  public OptionCards: MediaBrandKitOptionCard[] = [];
  public DraftSelectedId: string | null = null;
  public readonly FallbackTheme = NEUTRAL_EDITORIAL_BRAND_THEME;
  public readonly FallbackNotice = NEUTRAL_EDITORIAL_FALLBACK_NOTICE;

  @Input() PromptReason: string | null = null;

  @Input()
  public get Visible(): boolean {
    return this._visible;
  }
  public set Visible(value: boolean) {
    const next = Boolean(value);
    if (next && !this._visible) {
      this.DraftSelectedId = this._selectedBrandKitId ?? this.OptionCards[0]?.Candidate.BrandKit.ID ?? null;
    }
    this._visible = next;
    this.cdr.markForCheck();
  }

  @Input()
  public get Candidates(): MediaBrandKitCandidate[] {
    return this._candidates;
  }
  public set Candidates(value: MediaBrandKitCandidate[] | null | undefined) {
    this._candidates = Array.isArray(value) ? [...value] : [];
    this.rebuildCards();
    this.cdr.markForCheck();
  }

  @Input()
  public get SelectedBrandKitID(): string | null {
    return this._selectedBrandKitId;
  }
  public set SelectedBrandKitID(value: string | null | undefined) {
    this._selectedBrandKitId = value?.trim() || null;
    if (this._selectedBrandKitId) {
      this.DraftSelectedId = this._selectedBrandKitId;
    }
    this.cdr.markForCheck();
  }

  @Output() BrandKitSelected = new EventEmitter<MediaBrandKitCandidate>();
  @Output() Cancelled = new EventEmitter<void>();

  public IsSelected(brandKitId: string): boolean {
    return Boolean(this.DraftSelectedId && UUIDsEqual(this.DraftSelectedId, brandKitId));
  }

  public SelectCard(brandKitId: string): void {
    this.DraftSelectedId = brandKitId;
    this.cdr.markForCheck();
  }

  public OnConfirm(): void {
    if (!this.DraftSelectedId) {
      return;
    }
    const chosen = this._candidates.find(
      (c) => c.BrandKit?.ID && UUIDsEqual(c.BrandKit.ID, this.DraftSelectedId),
    );
    if (chosen) {
      this.BrandKitSelected.emit(chosen);
    }
  }

  public OnCancel(): void {
    this.Cancelled.emit();
  }

  private rebuildCards(): void {
    this.OptionCards = this._candidates.map((candidate) => {
      const theme = DeriveThemeFromBrandKit(candidate);
      const wcag = VerifyThemeWcagAA(theme);
      const swatches = [
        theme.PrimaryColor,
        theme.AccentColor,
        theme.BackgroundColor,
        theme.SurfaceColor,
        theme.TextColor,
      ].filter((hex): hex is string => Boolean(hex && hex.trim()));
      return {
        Candidate: candidate,
        Theme: theme,
        WcagPassed: wcag.Passed,
        Swatches: Array.from(new Set(swatches)),
      };
    });

    if (!this.DraftSelectedId && this.OptionCards.length > 0) {
      this.DraftSelectedId = this.OptionCards[0].Candidate.BrandKit.ID;
    }
  }
}
