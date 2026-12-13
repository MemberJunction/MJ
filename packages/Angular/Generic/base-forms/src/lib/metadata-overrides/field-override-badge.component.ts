import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  Input,
  OnDestroy,
  OnInit,
  Renderer2,
  ViewChild,
  inject,
} from '@angular/core';
import { BaseEntity } from '@memberjunction/core';
import { MJMetadataOverrideEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { Subscription } from 'rxjs';
import {
  CanOverrideLayerOver,
  FieldMetadataOverrideSummary,
  FormatOverrideLayerLabel,
  FormRecordMetadataOverridesCoordinatorService,
} from './form-record-metadata-overrides-coordinator.service';

const POPOVER_WIDTH_PX = 380;
const POPOVER_VIEWPORT_MARGIN_PX = 8;
const POPOVER_GAP_PX = 6;
const POPOVER_MIN_BELOW_SPACE_PX = 300;
const POPOVER_MAX_HEIGHT_CAP_PX = 480;
const POPOVER_MIN_HEIGHT_PX = 180;

/**
 * Inline field-level Metadata Override badge and interactive inspector popover.
 *
 * Strictly permission-gated via {@link FormRecordMetadataOverridesCoordinatorService}:
 * renders nothing when the user lacks `CanRead` on `MJ: Metadata Overrides` or when the field
 * has no participating override.
 */
@Component({
  standalone: false,
  selector: 'mj-field-override-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './field-override-badge.component.html',
  styleUrls: ['./field-override-badge.component.css'],
})
export class MjFieldOverrideBadgeComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly hostRef = inject(ElementRef<HTMLElement>);
  private readonly renderer = inject(Renderer2);
  private readonly coordinator = inject(FormRecordMetadataOverridesCoordinatorService, { optional: true });
  private subscription: Subscription | null = null;
  private portaledPopoverEl: HTMLElement | null = null;
  private destroyed = false;
  private removeGlobalListeners: (() => void) | null = null;

  @ViewChild('triggerBtn') private triggerBtn?: ElementRef<HTMLButtonElement>;

  private _fieldName = '';
  @Input()
  public get FieldName(): string {
    return this._fieldName;
  }
  public set FieldName(value: string) {
    this._fieldName = value ?? '';
    this.cdr.markForCheck();
  }

  private _record: BaseEntity | null = null;
  @Input()
  public get Record(): BaseEntity | null {
    return this._record;
  }
  public set Record(value: BaseEntity | null) {
    this._record = value;
    this.cdr.markForCheck();
  }

  public IsPopoverOpen = false;
  public IsEditing = false;
  public IsBusy = false;
  public EditValueInput = '';
  public EditReasonInput = '';
  public ActionError: string | null = null;
  public PopoverTop = 0;
  public PopoverLeft = 0;
  public PopoverMaxHeight = POPOVER_MAX_HEIGHT_CAP_PX;

  public ngOnInit(): void {
    if (this.coordinator) {
      this.subscription = this.coordinator.Changed$.subscribe(() => {
        if (!this.Summary) {
          this.closePopoverInternal();
        }
        this.cdr.markForCheck();
      });
    }
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.subscription?.unsubscribe();
    this.subscription = null;
    this.detachGlobalListeners();
    this.cleanupPortaledPopover();
  }

  public get Summary(): FieldMetadataOverrideSummary | null {
    if (!this.coordinator || !this.coordinator.CanRead) {
      return null;
    }
    return this.coordinator.GetFieldSummary(this._fieldName);
  }

  public get CanManage(): boolean {
    return this.coordinator?.CanManage === true;
  }

  public get CanEdit(): boolean {
    const summary = this.Summary;
    return Boolean(this.coordinator && summary && this.coordinator.CanEditSummary(summary));
  }

  public get CanAcceptCore(): boolean {
    return this.coordinator?.CanUpdate === true;
  }

  public get CanRevert(): boolean {
    const summary = this.Summary;
    return Boolean(this.coordinator && summary && this.coordinator.CanRevertSummary(summary));
  }

  public get CanSetPrecedence(): boolean {
    return this.coordinator?.CanUpdate === true;
  }

  public CanSetPrecedenceFor(preferredWinner: MJMetadataOverrideEntity): boolean {
    const summary = this.Summary;
    if (!this.CanSetPrecedence || !summary || this.IsWinner(preferredWinner)) {
      return false;
    }
    return this.findValidParentCandidate(summary, preferredWinner) !== null;
  }

  public get BadgeLabel(): string {
    switch (this.Summary?.Status) {
      case 'CoreChanged':
        return 'Core Changed';
      case 'Conflict':
        return 'Conflict';
      case 'Invalid':
        return 'Invalid Override';
      case 'Orphaned':
        return 'Orphaned';
      case 'Active':
      default:
        return 'Override';
    }
  }

  public get BadgeIcon(): string {
    switch (this.Summary?.Status) {
      case 'CoreChanged':
        return 'fa-solid fa-code-compare';
      case 'Conflict':
        return 'fa-solid fa-code-branch';
      case 'Invalid':
        return 'fa-solid fa-circle-exclamation';
      case 'Orphaned':
        return 'fa-solid fa-link-slash';
      case 'Active':
      default:
        return 'fa-solid fa-layer-group';
    }
  }

  public get BadgeModifierClass(): string {
    switch (this.Summary?.Status) {
      case 'CoreChanged':
        return 'mj-override-badge--warning';
      case 'Conflict':
        return 'mj-override-badge--conflict';
      case 'Invalid':
        return 'mj-override-badge--error';
      case 'Orphaned':
        return 'mj-override-badge--muted';
      case 'Active':
      default:
        return 'mj-override-badge--active';
    }
  }

  public TogglePopover(event: Event): void {
    event.stopPropagation();
    if (this.IsPopoverOpen) {
      this.closePopoverInternal();
    } else {
      this.openPopoverInternal();
    }
    this.cdr.markForCheck();
  }

  public ClosePopover(event?: Event): void {
    event?.stopPropagation();
    this.closePopoverInternal();
    this.cdr.markForCheck();
  }

  private openPopoverInternal(): void {
    this.computePopoverPosition();
    this.IsPopoverOpen = true;
    this.ActionError = null;
    this.attachGlobalListeners();
    this.portalPopoverToBody();
  }

  private closePopoverInternal(): void {
    this.IsPopoverOpen = false;
    this.IsEditing = false;
    this.ActionError = null;
    this.detachGlobalListeners();
    this.cleanupPortaledPopover();
  }

  private computePopoverPosition(): void {
    const trigger = this.triggerBtn?.nativeElement;
    if (!trigger || typeof window === 'undefined') {
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth || POPOVER_WIDTH_PX + POPOVER_VIEWPORT_MARGIN_PX * 2;
    const viewportHeight = window.innerHeight || 768;
    const effectiveWidth = Math.min(POPOVER_WIDTH_PX, Math.max(240, viewportWidth - POPOVER_VIEWPORT_MARGIN_PX * 2));

    const clampedLeft = Math.max(
      POPOVER_VIEWPORT_MARGIN_PX,
      Math.min(rect.left, viewportWidth - effectiveWidth - POPOVER_VIEWPORT_MARGIN_PX),
    );
    const spaceBelow = viewportHeight - rect.bottom - POPOVER_GAP_PX;
    const spaceAbove = rect.top - POPOVER_GAP_PX;
    const flipAbove = spaceBelow < POPOVER_MIN_BELOW_SPACE_PX && spaceAbove > spaceBelow;

    if (flipAbove) {
      const maxHeight = Math.max(
        POPOVER_MIN_HEIGHT_PX,
        Math.min(POPOVER_MAX_HEIGHT_CAP_PX, spaceAbove - POPOVER_VIEWPORT_MARGIN_PX),
      );
      this.PopoverMaxHeight = maxHeight;
      this.PopoverTop = Math.max(POPOVER_VIEWPORT_MARGIN_PX, rect.top - Math.min(maxHeight, 340) - POPOVER_GAP_PX);
    } else {
      this.PopoverMaxHeight = Math.max(
        POPOVER_MIN_HEIGHT_PX,
        Math.min(POPOVER_MAX_HEIGHT_CAP_PX, spaceBelow - POPOVER_VIEWPORT_MARGIN_PX),
      );
      this.PopoverTop = Math.max(POPOVER_VIEWPORT_MARGIN_PX, rect.bottom + POPOVER_GAP_PX);
    }
    this.PopoverLeft = clampedLeft;
  }

  private portalPopoverToBody(): void {
    if (typeof document === 'undefined' || this.portaledPopoverEl?.isConnected) {
      return;
    }
    const tryPortal = (retriesLeft: number): void => {
      if (this.destroyed || !this.IsPopoverOpen) {
        return;
      }
      const host = this.hostRef?.nativeElement;
      if (!host) {
        return;
      }
      const popover = host.querySelector('.mj-override-popover') as HTMLElement | null;
      if (popover) {
        if (popover.parentElement !== document.body) {
          this.renderer.appendChild(document.body, popover);
          this.portaledPopoverEl = popover;
        }
      } else if (retriesLeft > 0) {
        setTimeout(() => tryPortal(retriesLeft - 1), 0);
      }
    };
    Promise.resolve().then(() => tryPortal(5));
  }

  private cleanupPortaledPopover(): void {
    if (
      typeof document !== 'undefined' &&
      this.portaledPopoverEl &&
      this.portaledPopoverEl.parentElement === document.body
    ) {
      this.renderer.removeChild(document.body, this.portaledPopoverEl);
    }
    this.portaledPopoverEl = null;
  }

  private attachGlobalListeners(): void {
    this.detachGlobalListeners();
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    // Capture-phase window Escape listener (matches PR #7336): consumes Escape when the
    // popover is open so dismissing the popover never closes a parent <mj-dialog> / form modal.
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && this.IsPopoverOpen) {
        event.preventDefault();
        event.stopPropagation();
        this.closePopoverInternal();
        this.cdr.markForCheck();
      }
    };

    const onOutsidePointer = (event: Event): void => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (this.hostRef.nativeElement.contains(target)) {
        return;
      }
      if (this.portaledPopoverEl?.contains(target)) {
        return;
      }
      this.closePopoverInternal();
      this.cdr.markForCheck();
    };

    const onScroll = (event: Event): void => {
      const target = event.target as Node | null;
      if (this.portaledPopoverEl && target && this.portaledPopoverEl.contains(target)) {
        return;
      }
      this.closePopoverInternal();
      this.cdr.markForCheck();
    };

    const onResize = (): void => {
      this.closePopoverInternal();
      this.cdr.markForCheck();
    };

    window.addEventListener('keydown', onKeydown, true);
    document.addEventListener('pointerdown', onOutsidePointer, true);
    document.addEventListener('mousedown', onOutsidePointer, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);

    this.removeGlobalListeners = () => {
      window.removeEventListener('keydown', onKeydown, true);
      document.removeEventListener('pointerdown', onOutsidePointer, true);
      document.removeEventListener('mousedown', onOutsidePointer, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }

  private detachGlobalListeners(): void {
    if (this.removeGlobalListeners) {
      this.removeGlobalListeners();
      this.removeGlobalListeners = null;
    }
  }

  private findValidParentCandidate(
    summary: FieldMetadataOverrideSummary,
    preferredWinner: MJMetadataOverrideEntity,
  ): MJMetadataOverrideEntity | null {
    return (
      summary.CompetingLeaves.find(
        (candidate) => CanOverrideLayerOver(preferredWinner, candidate),
      ) ?? null
    );
  }

  public FormatLayerLabel(override: MJMetadataOverrideEntity): string {
    return FormatOverrideLayerLabel(override);
  }

  public FormatValueDisplay(value: string | null | undefined): string {
    if (value === null || value === undefined) {
      return '(NULL)';
    }
    return value.length > 0 ? value : '(empty string)';
  }

  public IsWinner(override: MJMetadataOverrideEntity): boolean {
    return this.Summary ? UUIDsEqual(this.Summary.WinningOverride.ID, override.ID) : false;
  }

  public BeginEdit(event: Event): void {
    event.stopPropagation();
    const summary = this.Summary;
    if (!summary) {
      return;
    }
    this.EditValueInput = summary.LiveOverrideValue ?? '';
    this.EditReasonInput = summary.Reason ?? '';
    this.ActionError = null;
    this.IsEditing = true;
    this.cdr.markForCheck();
  }

  public CancelEdit(event: Event): void {
    event.stopPropagation();
    this.IsEditing = false;
    this.ActionError = null;
    this.cdr.markForCheck();
  }

  public async SaveEdit(event: Event): Promise<void> {
    event.stopPropagation();
    const summary = this.Summary;
    if (!this.coordinator || !summary) {
      return;
    }
    this.IsBusy = true;
    this.ActionError = null;
    this.cdr.markForCheck();
    try {
      const result = await this.coordinator.UpdateOverrideValue(
        summary,
        this.EditValueInput,
        this.EditReasonInput.trim().length > 0 ? this.EditReasonInput.trim() : null,
        this._record,
      );
      if (!result.Success) {
        this.ActionError = result.Message;
      } else {
        this.IsEditing = false;
      }
    } finally {
      this.IsBusy = false;
      this.cdr.markForCheck();
    }
  }

  public async OnAcceptNewCore(event: Event): Promise<void> {
    event.stopPropagation();
    const summary = this.Summary;
    if (!this.coordinator || !summary) {
      return;
    }
    this.IsBusy = true;
    this.ActionError = null;
    this.cdr.markForCheck();
    try {
      const result = await this.coordinator.AcceptNewCore(summary, this._record);
      if (!result.Success) {
        this.ActionError = result.Message;
      }
    } finally {
      this.IsBusy = false;
      this.cdr.markForCheck();
    }
  }

  public async OnRevertToCore(event: Event): Promise<void> {
    event.stopPropagation();
    const summary = this.Summary;
    if (!this.coordinator || !summary) {
      return;
    }
    this.IsBusy = true;
    this.ActionError = null;
    this.cdr.markForCheck();
    try {
      const result = await this.coordinator.RevertToCore(summary, this._record);
      if (!result.Success) {
        this.ActionError = result.Message;
      } else {
        this.closePopoverInternal();
      }
    } finally {
      this.IsBusy = false;
      this.cdr.markForCheck();
    }
  }

  public async OnSetPrecedence(
    event: Event,
    preferredWinner: MJMetadataOverrideEntity,
  ): Promise<void> {
    event.stopPropagation();
    const summary = this.Summary;
    if (!this.coordinator || !summary || summary.CompetingLeaves.length < 2) {
      return;
    }
    const parentCandidate = this.findValidParentCandidate(summary, preferredWinner);
    if (!parentCandidate) {
      return;
    }
    this.IsBusy = true;
    this.ActionError = null;
    this.cdr.markForCheck();
    try {
      const result = await this.coordinator.SetPrecedence(preferredWinner, parentCandidate, this._record);
      if (!result.Success) {
        this.ActionError = result.Message;
      }
    } finally {
      this.IsBusy = false;
      this.cdr.markForCheck();
    }
  }
}
