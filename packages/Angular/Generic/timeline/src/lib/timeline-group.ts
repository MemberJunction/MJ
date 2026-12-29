/**
 * @fileoverview Pure L1A TimelineGroup configuration class for `@memberjunction/ng-timeline`.
 * Zero MemberJunction runtime dependencies — accepts plain arrays or pluggable async loaders.
 */

import {
  DEFAULT_CARD_CONFIG,
  type TimelineCardConfig,
  type TimelineEventConfig,
} from './types';

/** Minimal structural metadata shape for date-only field detection without importing `@memberjunction/core`. */
export interface TimelineFieldMetadataLike {
  Name: string;
  Type?: string;
}

/** Minimal structural entity metadata shape for date-only field detection without importing `@memberjunction/core`. */
export interface TimelineEntityMetadataLike {
  Fields?: ReadonlyArray<TimelineFieldMetadataLike>;
}

/** Pluggable async loader callback allowing MJ wrappers (L2A/L3A) to supply RunView results cleanly. */
export type TimelineGroupDataLoader<T = Record<string, unknown>> = (group: TimelineGroup<T>) => Promise<T[]>;

/** Re-anchors a UTC-midnight SQL `date` value to local midnight of the same calendar day. */
function calendarDayAsLocalDate(date: Date): Date {
  if (Number.isNaN(date.getTime())) return date;
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** Pure date-only SQL type check mirroring MJ's calendar-day rule with zero MJ core dependency. */
function isDateOnlyType(sqlType?: string): boolean {
  if (!sqlType) return false;
  const normalized = sqlType.trim().toLowerCase();
  return normalized === 'date' || normalized === 'dateonly';
}

/** Reads a field value from either a plain object or an object implementing `.Get(fieldName)`. */
export function GetFieldValue(record: object | null | undefined, fieldName: string): unknown {
  if (record == null) {
    return undefined;
  }
  const candidate = record as { Get?: (name: string) => unknown } & Record<string, unknown>;
  if (typeof candidate.Get === 'function') {
    return candidate.Get(fieldName);
  }
  return candidate[fieldName];
}

/** @deprecated Use {@link GetFieldValue}. */
export function getFieldValue(record: object | null | undefined, fieldName: string): unknown {
  return GetFieldValue(record, fieldName);
}

/** Extracts a string identifier from a record, checking `idFieldName` and common ID keys. */
export function GetRecordId(record: object | null | undefined, idFieldName?: string): string {
  if (record == null) {
    return `generated-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
  }
  if (idFieldName) {
    const id = GetFieldValue(record, idFieldName);
    if (id != null) return String(id);
  }
  const commonIdFields = ['ID', 'id', 'Id', '_id', 'uuid', 'UUID'];
  for (const field of commonIdFields) {
    const id = GetFieldValue(record, field);
    if (id != null) return String(id);
  }
  return `generated-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

/** @deprecated Use {@link GetRecordId}. */
export function getRecordId(record: object | null | undefined, idFieldName?: string): string {
  return GetRecordId(record, idFieldName);
}

/**
 * Pure L1A timeline group configuration. Supports in-memory arrays (`DataSourceType: 'array'`)
 * and external async loading via `DataLoader` (keeping RunView out of L1A).
 */
export class TimelineGroup<T = Record<string, unknown>> {
  public EntityName?: string;
  public EntityInfo?: TimelineEntityMetadataLike;
  public DateOnlyFieldNames?: string[];
  public DataSourceType: 'array' | 'entity' = 'array';
  public Filter?: string;
  public EntityObjects: T[] = [];
  public OrderBy?: string;
  public MaxRecords?: number;
  public DataLoader?: TimelineGroupDataLoader<T>;

  public TitleFieldName!: string;
  public DateFieldName!: string;
  public SubtitleFieldName?: string;
  public DescriptionFieldName?: string;
  public ImageFieldName?: string;
  public IdFieldName?: string;

  public DisplayIconMode: 'standard' | 'custom' = 'standard';
  public DisplayIcon?: string;
  public DisplayColorMode: 'auto' | 'manual' = 'auto';
  public DisplayColor?: string;
  public GroupLabel?: string;
  public CardConfig?: TimelineCardConfig;

  public SummaryFunction?: (record: T) => string;
  public EventConfigFunction?: (record: T) => TimelineEventConfig;

  public GetEffectiveCardConfig(): TimelineCardConfig {
    return { ...DEFAULT_CARD_CONFIG, ...this.CardConfig };
  }

  /** @deprecated Use {@link GetEffectiveCardConfig}. */
  public getEffectiveCardConfig(): TimelineCardConfig {
    return this.GetEffectiveCardConfig();
  }

  public GetValue(record: T, fieldName: string): unknown {
    return GetFieldValue(record as object | null | undefined, fieldName);
  }

  /** @deprecated Use {@link GetValue}. */
  public getValue(record: T, fieldName: string): unknown {
    return this.GetValue(record, fieldName);
  }

  public GetId(record: T): string {
    return GetRecordId(record as object | null | undefined, this.IdFieldName);
  }

  /** @deprecated Use {@link GetId}. */
  public getId(record: T): string {
    return this.GetId(record);
  }

  public GetTitle(record: T): string {
    const value = this.GetValue(record, this.TitleFieldName);
    return value != null ? String(value) : '';
  }

  /** @deprecated Use {@link GetTitle}. */
  public getTitle(record: T): string {
    return this.GetTitle(record);
  }

  public GetDate(record: T): Date {
    const value = this.GetValue(record, this.DateFieldName);
    let date: Date;
    if (value instanceof Date) {
      date = value;
    } else if (typeof value === 'string' || typeof value === 'number') {
      date = new Date(value);
    } else {
      return new Date();
    }
    return this.isDateOnlyDateField(record) ? calendarDayAsLocalDate(date) : date;
  }

  /** @deprecated Use {@link GetDate}. */
  public getDate(record: T): Date {
    return this.GetDate(record);
  }

  public GetSubtitle(record: T): string | undefined {
    if (!this.SubtitleFieldName) return undefined;
    const value = this.GetValue(record, this.SubtitleFieldName);
    return value != null ? String(value) : undefined;
  }

  /** @deprecated Use {@link GetSubtitle}. */
  public getSubtitle(record: T): string | undefined {
    return this.GetSubtitle(record);
  }

  public GetDescription(record: T): string | undefined {
    if (this.SummaryFunction) return this.SummaryFunction(record);
    if (this.DescriptionFieldName) {
      const value = this.GetValue(record, this.DescriptionFieldName);
      return value != null ? String(value) : undefined;
    }
    return undefined;
  }

  /** @deprecated Use {@link GetDescription}. */
  public getDescription(record: T): string | undefined {
    return this.GetDescription(record);
  }

  public GetImageUrl(record: T): string | undefined {
    const fieldName = this.CardConfig?.imageField || this.ImageFieldName;
    if (!fieldName) return undefined;
    const value = this.GetValue(record, fieldName);
    return value != null ? String(value) : undefined;
  }

  /** @deprecated Use {@link GetImageUrl}. */
  public getImageUrl(record: T): string | undefined {
    return this.GetImageUrl(record);
  }

  public GetEventConfig(record: T): TimelineEventConfig {
    return this.EventConfigFunction ? this.EventConfigFunction(record) : {};
  }

  /** @deprecated Use {@link GetEventConfig}. */
  public getEventConfig(record: T): TimelineEventConfig {
    return this.GetEventConfig(record);
  }

  /**
   * Creates a `TimelineGroup` backed by a plain array of records.
   */
  public static FromArray<T = Record<string, unknown>>(
    data: T[],
    config: {
      titleField: string;
      dateField: string;
      subtitleField?: string;
      descriptionField?: string;
      imageField?: string;
      idField?: string;
      groupLabel?: string;
      icon?: string;
      color?: string;
      dateOnlyFieldNames?: string[];
    },
  ): TimelineGroup<T> {
    const group = new TimelineGroup<T>();
    group.DataSourceType = 'array';
    group.EntityObjects = data;
    group.TitleFieldName = config.titleField;
    group.DateFieldName = config.dateField;
    group.SubtitleFieldName = config.subtitleField;
    group.DescriptionFieldName = config.descriptionField;
    group.ImageFieldName = config.imageField;
    group.IdFieldName = config.idField;
    group.GroupLabel = config.groupLabel;
    group.DateOnlyFieldNames = config.dateOnlyFieldNames;

    if (config.icon) {
      group.DisplayIconMode = 'custom';
      group.DisplayIcon = config.icon;
    }
    if (config.color) {
      group.DisplayColorMode = 'manual';
      group.DisplayColor = config.color;
    }
    return group;
  }

  private isDateOnlyDateField(record: T): boolean {
    const fieldName = this.DateFieldName?.trim().toLowerCase();
    if (!fieldName) return false;
    const recordMeta = (record as { EntityInfo?: TimelineEntityMetadataLike } | null)?.EntityInfo;
    const entityInfo = recordMeta ?? this.EntityInfo;
    const field = entityInfo?.Fields?.find((f) => f.Name.trim().toLowerCase() === fieldName);
    if (field) {
      return isDateOnlyType(field.Type);
    }
    return this.DateOnlyFieldNames?.some((n) => n.trim().toLowerCase() === fieldName) ?? false;
  }
}
