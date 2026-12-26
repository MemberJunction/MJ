import {
  Component,
  EventEmitter,
  Input,
  Output,
  ViewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { IMetadataProvider, RunView } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  AfterActionClickArgs,
  AfterEventClickArgs,
  AfterEventCollapseArgs,
  AfterEventExpandArgs,
  AfterLoadArgs,
  BeforeActionClickArgs,
  BeforeEventClickArgs,
  BeforeEventCollapseArgs,
  BeforeEventExpandArgs,
  TimeSegmentGrouping,
  TimelineCardConfig,
  TimelineComponent,
  TimelineGroup,
  TimelineLayout,
  TimelineModule,
  TimelineOrientation,
  TimelineSortOrder,
  type TimelineGroupDataLoader,
} from '@memberjunction/ng-timeline';

/**
 * Declarative plain-object shape accepted by `<mj-entity-timeline>` (e.g. templates emitted
 * by CodeGen's `TimelineRelatedEntityGenerator`) in addition to `TimelineGroup` instances.
 */
export interface TimelineEntityGroupInput<T = Record<string, unknown>> {
  EntityName?: string;
  DataSourceType?: 'array' | 'entity';
  Filter?: string;
  OrderBy?: string;
  MaxRecords?: number;
  EntityObjects?: T[];
  TitleFieldName: string;
  DateFieldName: string;
  SubtitleFieldName?: string;
  DescriptionFieldName?: string;
  ImageFieldName?: string;
  IdFieldName?: string;
  GroupLabel?: string;
  DisplayIconMode?: 'standard' | 'custom';
  DisplayIcon?: string;
  DisplayColorMode?: 'auto' | 'manual';
  DisplayColor?: string;
  CardConfig?: TimelineCardConfig;
  DateOnlyFieldNames?: string[];
  DataLoader?: TimelineGroupDataLoader<T>;
}

/**
 * Creates a provider-scoped `TimelineGroupDataLoader` backed by `RunView.FromMetadataProvider`.
 * Pass this into pure L1A `<mj-timeline [DataLoader]="...">` whenever loading MJ entities
 * directly without using `<mj-entity-timeline>`.
 */
export function CreateTimelineEntityLoader<T = Record<string, unknown>>(
  provider: IMetadataProvider,
): TimelineGroupDataLoader<T> {
  return async (group: TimelineGroup<T>): Promise<T[]> => {
    if (!group.EntityName) {
      return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    const result = await rv.RunView<T>({
      EntityName: group.EntityName,
      ExtraFilter: group.Filter ?? '',
      OrderBy: group.OrderBy,
      MaxRows: group.MaxRecords,
      ResultType: 'entity_object',
    });
    if (!result.Success) {
      throw new Error(result.ErrorMessage || `Failed to load timeline entity "${group.EntityName}".`);
    }
    return result.Results ?? [];
  };
}

/**
 * Thin L2A MemberJunction wrapper over pure L1A `<mj-timeline>` (`@memberjunction/ng-timeline`).
 *
 * Responsibilities:
 * - Supplies a `RunView.FromMetadataProvider(this.ProviderToUse)` loader for `'entity'` groups
 * - Normalizes plain-object group literals (such as CodeGen templates) into `TimelineGroup` instances
 * - Attaches `EntityInfo` from `this.ProviderToUse` so date-only fields keep calendar-day semantics
 */
@Component({
  selector: 'mj-entity-timeline',
  standalone: true,
  imports: [CommonModule, TimelineModule],
  template: `
    <mj-timeline
      #innerTimeline
      [Groups]="NormalizedGroups"
      [DataLoader]="EntityDataLoader"
      [Orientation]="EffectiveOrientation"
      [Layout]="Layout"
      [SortOrder]="SortOrder"
      [SegmentGrouping]="SegmentGrouping"
      [segmentsCollapsible]="SegmentsCollapsible"
      [segmentsDefaultExpanded]="SegmentsDefaultExpanded"
      [AllowLoad]="AllowLoad"
      [SelectedEventId]="SelectedEventId"
      [ariaLabel]="AriaLabel"
      [emptyMessage]="EmptyMessage"
      [loadingMessage]="LoadingMessage"
      (BeforeEventClick)="BeforeEventClick.emit($event)"
      (AfterEventClick)="AfterEventClick.emit($event)"
      (BeforeEventExpand)="BeforeEventExpand.emit($event)"
      (AfterEventExpand)="AfterEventExpand.emit($event)"
      (BeforeEventCollapse)="BeforeEventCollapse.emit($event)"
      (AfterEventCollapse)="AfterEventCollapse.emit($event)"
      (BeforeActionClick)="BeforeActionClick.emit($event)"
      (AfterActionClick)="AfterActionClick.emit($event)"
      (AfterLoad)="AfterLoad.emit($event)">
    </mj-timeline>
  `,
  styles: [':host { display: block; width: 100%; height: 100%; }'],
})
export class EntityTimelineComponent<T = Record<string, unknown>> extends BaseAngularComponent {
  @ViewChild('innerTimeline', { static: false })
  public InnerTimeline?: TimelineComponent<T>;

  public NormalizedGroups: TimelineGroup<T>[] = [];

  /** Stable loader callback that resolves `this.ProviderToUse` at load time. */
  public readonly EntityDataLoader: TimelineGroupDataLoader<T> = (group: TimelineGroup<T>) => {
    if (group.EntityName && !group.EntityInfo) {
      group.EntityInfo = this.tryGetEntityInfo(group.EntityName);
    }
    return CreateTimelineEntityLoader<T>(this.ProviderToUse)(group);
  };

  private _groups: ReadonlyArray<TimelineGroup<T> | TimelineEntityGroupInput<T>> = [];
  @Input()
  public get Groups(): ReadonlyArray<TimelineGroup<T> | TimelineEntityGroupInput<T>> {
    return this._groups;
  }
  public set Groups(value: ReadonlyArray<TimelineGroup<T> | TimelineEntityGroupInput<T>> | null | undefined) {
    this._groups = value ?? [];
    this.NormalizedGroups = this._groups.map((item) => this.normalizeGroup(item));
  }

  /** Alias matching CodeGen `TimelineConfigInfo.DisplayOrientation`. */
  @Input() DisplayOrientation?: TimelineOrientation;
  @Input() Orientation?: TimelineOrientation;
  @Input() Layout: TimelineLayout = 'single';
  @Input() SortOrder: TimelineSortOrder = 'desc';
  @Input() SegmentGrouping: TimeSegmentGrouping = 'month';
  @Input() SegmentsCollapsible: boolean = true;
  @Input() SegmentsDefaultExpanded: boolean = true;
  @Input() AllowLoad: boolean = true;
  @Input() SelectedEventId: string | null = null;
  @Input() AriaLabel: string = 'Entity timeline';
  @Input() EmptyMessage: string = 'No events to display';
  @Input() LoadingMessage: string = 'Loading timeline...';

  @Output() BeforeEventClick = new EventEmitter<BeforeEventClickArgs<T>>();
  @Output() AfterEventClick = new EventEmitter<AfterEventClickArgs<T>>();
  @Output() BeforeEventExpand = new EventEmitter<BeforeEventExpandArgs<T>>();
  @Output() AfterEventExpand = new EventEmitter<AfterEventExpandArgs<T>>();
  @Output() BeforeEventCollapse = new EventEmitter<BeforeEventCollapseArgs<T>>();
  @Output() AfterEventCollapse = new EventEmitter<AfterEventCollapseArgs<T>>();
  @Output() BeforeActionClick = new EventEmitter<BeforeActionClickArgs<T>>();
  @Output() AfterActionClick = new EventEmitter<AfterActionClickArgs<T>>();
  @Output() AfterLoad = new EventEmitter<AfterLoadArgs>();

  public get EffectiveOrientation(): TimelineOrientation {
    return this.Orientation ?? this.DisplayOrientation ?? 'vertical';
  }

  public Refresh(force?: boolean): void {
    this.InnerTimeline?.Refresh(force);
  }

  private normalizeGroup(input: TimelineGroup<T> | TimelineEntityGroupInput<T>): TimelineGroup<T> {
    if (input instanceof TimelineGroup) {
      if (input.EntityName && !input.EntityInfo) {
        input.EntityInfo = this.tryGetEntityInfo(input.EntityName);
      }
      return input;
    }
    const group = new TimelineGroup<T>();
    group.EntityName = input.EntityName;
    group.DataSourceType = input.DataSourceType ?? (input.EntityName ? 'entity' : 'array');
    group.Filter = input.Filter;
    group.OrderBy = input.OrderBy;
    group.MaxRecords = input.MaxRecords;
    group.EntityObjects = input.EntityObjects ?? [];
    group.TitleFieldName = input.TitleFieldName;
    group.DateFieldName = input.DateFieldName;
    group.SubtitleFieldName = input.SubtitleFieldName;
    group.DescriptionFieldName = input.DescriptionFieldName;
    group.ImageFieldName = input.ImageFieldName;
    group.IdFieldName = input.IdFieldName;
    group.GroupLabel = input.GroupLabel;
    group.DisplayIconMode = input.DisplayIconMode ?? 'standard';
    group.DisplayIcon = input.DisplayIcon;
    group.DisplayColorMode = input.DisplayColorMode ?? 'auto';
    group.DisplayColor = input.DisplayColor;
    group.CardConfig = input.CardConfig;
    group.DateOnlyFieldNames = input.DateOnlyFieldNames;
    group.DataLoader = input.DataLoader;
    if (group.EntityName) {
      group.EntityInfo = this.tryGetEntityInfo(group.EntityName);
    }
    return group;
  }

  private tryGetEntityInfo(entityName: string): TimelineGroup<T>['EntityInfo'] {
    try {
      const entityInfo = this.ProviderToUse?.EntityByName(entityName);
      return entityInfo ?? undefined;
    } catch {
      return undefined;
    }
  }
}
