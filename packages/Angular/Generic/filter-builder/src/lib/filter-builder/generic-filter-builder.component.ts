/**
 * @fileoverview Thin L1A Angular wrapper mounting `@memberjunction/filter-core/dom`
 * `MJFilterBuilderController` and `MJFilterPillBarController` for generic field-schema rules.
 * @module @memberjunction/ng-filter-builder
 */

import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  ViewChild,
} from '@angular/core';
import type {
  CompositeFilterDescriptor,
  FilterFieldInfo,
  FilterOperator,
} from '@memberjunction/filter-core';
import {
  MJFilterBuilderController,
  MJFilterPillBarController,
} from '@memberjunction/filter-core/dom';

@Component({
  standalone: false,
  selector: 'mj-generic-filter-builder',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-generic-filter-builder', style: 'display:block;width:100%;' },
  template: `
    <div #pillHost style="margin-bottom:8px;"></div>
    <div #builderHost></div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GenericFilterBuilderComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('pillHost', { static: true }) private pillHost?: ElementRef<HTMLElement>;
  @ViewChild('builderHost', { static: true }) private builderHost?: ElementRef<HTMLElement>;

  @Input() public Fields: ReadonlyArray<FilterFieldInfo> = [];
  @Input() public Value: CompositeFilterDescriptor | null = null;
  @Input() public AllowedOperators?: ReadonlyArray<FilterOperator>;
  @Input() public AllowGroups = true;
  @Input() public MaxDepth = 3;
  @Input() public Disabled = false;
  @Input() public ShowSummary = true;
  @Input() public ShowPills = true;

  @Output() public readonly ValueChange = new EventEmitter<CompositeFilterDescriptor>();

  private pillCtrl: MJFilterPillBarController | null = null;
  private builderCtrl: MJFilterBuilderController | null = null;

  public ngAfterViewInit(): void {
    const onMutation = (next: CompositeFilterDescriptor) => {
      this.Value = next;
      this.pillCtrl?.Update({ Value: next });
      this.builderCtrl?.Update({ Value: next });
      this.ValueChange.emit(next);
    };

    if (this.pillHost?.nativeElement && this.ShowPills) {
      this.pillCtrl = new MJFilterPillBarController({
        Container: this.pillHost.nativeElement,
        Fields: this.Fields,
        Value: this.Value,
        Disabled: this.Disabled,
        OnChange: onMutation,
      });
    }
    if (this.builderHost?.nativeElement) {
      this.builderCtrl = new MJFilterBuilderController({
        Container: this.builderHost.nativeElement,
        Fields: this.Fields,
        Value: this.Value,
        AllowedOperators: this.AllowedOperators,
        AllowGroups: this.AllowGroups,
        MaxDepth: this.MaxDepth,
        Disabled: this.Disabled,
        ShowSummary: this.ShowSummary,
        OnChange: onMutation,
      });
    }
  }

  public ngOnChanges(): void {
    if (!this.ShowPills && this.pillCtrl) {
      this.pillCtrl.Destroy();
      this.pillCtrl = null;
    } else if (this.ShowPills && !this.pillCtrl && this.pillHost?.nativeElement && this.builderCtrl) {
      this.pillCtrl = new MJFilterPillBarController({
        Container: this.pillHost.nativeElement,
        Fields: this.Fields,
        Value: this.Value,
        Disabled: this.Disabled,
        OnChange: (next) => {
          this.Value = next;
          this.pillCtrl?.Update({ Value: next });
          this.builderCtrl?.Update({ Value: next });
          this.ValueChange.emit(next);
        },
      });
    } else {
      this.pillCtrl?.Update({ Fields: this.Fields, Value: this.Value, Disabled: this.Disabled });
    }
    this.builderCtrl?.Update({
      Fields: this.Fields,
      Value: this.Value,
      AllowedOperators: this.AllowedOperators,
      AllowGroups: this.AllowGroups,
      MaxDepth: this.MaxDepth,
      Disabled: this.Disabled,
      ShowSummary: this.ShowSummary,
    });
  }

  public ngOnDestroy(): void {
    this.pillCtrl?.Destroy();
    this.builderCtrl?.Destroy();
    this.pillCtrl = null;
    this.builderCtrl = null;
  }
}
