import { EntityFieldInfo, FormatDateOnly, IsDateOnlySQLType, IsValidCssColor } from '@memberjunction/core';
import type {
  MJUserViewEntity_IColumnFormat as ColumnFormat,
  MJUserViewEntity_IColumnTextStyle as ColumnTextStyle,
} from '@memberjunction/core-entities';
import {
  FieldFormatterEngine,
  SafeCssColor,
  type DisplayFieldValue,
  type IDataFieldSchema,
} from '@memberjunction/display-core';
import type { ViewingFieldValue } from '../types/view-metadata.types.js';

const CSS_VAR_TOKEN_RE = /^var\(--[a-z0-9-]+\)$/i;

const WEEKDAY_DATE_OPTIONS: Readonly<Record<'short' | 'medium' | 'long', Intl.DateTimeFormatOptions>> = {
  short: { weekday: 'short', month: 'numeric', day: 'numeric', year: '2-digit' },
  medium: { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' },
  long: { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' },
};

function toDisplayValue(value: ViewingFieldValue): DisplayFieldValue {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value instanceof Date
  ) {
    return value;
  }
  return String(value);
}

/**
 * Returns the trimmed value when it is a safe CSS color (delegating to `@memberjunction/display-core`'s
 * `SafeCssColor` with fallback for general CSS custom properties and `@memberjunction/core`'s `IsValidCssColor`).
 */
function safeCssColor(value: string | null | undefined): string | null {
  const safe = SafeCssColor(value);
  if (safe) return safe;
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (CSS_VAR_TOKEN_RE.test(trimmed)) return trimmed;
  return IsValidCssColor(trimmed) ? trimmed : null;
}

/**
 * Options controlling plain display formatting in {@link FieldFormatterCore.FormatDisplayValue}.
 */
export interface FieldDisplayFormatOptions {
  /** Placeholder rendered for `null` or `undefined` values (default `'-'`). */
  EmptyPlaceholder?: string;
  /** Truncation length for string values (default `100`; `0` disables truncation). */
  MaxTextLength?: number;
  /** Locale override (defaults to runtime locale / `'en-US'` for custom formats). */
  Locale?: string;
}

/**
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `FieldFormatterEngine`
 * for entity fields, custom `ColumnFormat` definitions, SQL `date` disambiguation, and `ColumnTextStyle` CSS conversion.
 */
export class FieldFormatterCore {
  private static readonly numberFormatters = new WeakMap<ColumnFormat, {
    Options: Intl.NumberFormatOptions;
    Formatter: Intl.NumberFormat;
  }>();

  /** Reuses one `Intl.NumberFormat` per live column format object, invalidating when settings mutate in place. */
  private static numberFormatter(format: ColumnFormat, options: Intl.NumberFormatOptions): Intl.NumberFormat {
    const saved = this.numberFormatters.get(format);
    const prior = saved?.Options;
    if (
      saved &&
      prior &&
      prior.style === options.style &&
      prior.currency === options.currency &&
      prior.minimumFractionDigits === options.minimumFractionDigits &&
      prior.maximumFractionDigits === options.maximumFractionDigits &&
      prior.useGrouping === options.useGrouping
    ) {
      return saved.Formatter;
    }
    const formatter = new Intl.NumberFormat('en-US', options);
    this.numberFormatters.set(format, { Options: options, Formatter: formatter });
    return formatter;
  }

  private static formatCachedNumber(
    value: ViewingFieldValue,
    format: ColumnFormat,
    options: Intl.NumberFormatOptions,
    divisor: number = 1,
  ): string {
    const num = Number(value);
    if (Number.isNaN(num)) return String(value);
    return FieldFormatterCore.numberFormatter(format, options).format(num / divisor);
  }

  /**
   * Formats a date-family value respecting SQL `date` (calendar day) vs timestamp (instant).
   */
  public static FormatDefaultDate(
    value: ViewingFieldValue,
    field: Pick<EntityFieldInfo, 'Type'>,
    friendlyDates: boolean = false,
  ): string {
    if (value == null) return '—';
    return FieldFormatterEngine.FormatDefaultDate(
      toDisplayValue(value),
      IsDateOnlySQLType(field.Type),
      friendlyDates,
    );
  }

  /**
   * Formats a field value for read-only display (record detail panels, cards, summary tooltips).
   */
  public static FormatDisplayValue(
    value: ViewingFieldValue,
    field: Pick<EntityFieldInfo, 'Name' | 'Type' | 'IsPrimaryKey'>,
    options?: FieldDisplayFormatOptions,
  ): string {
    if (value instanceof Date) {
      return IsDateOnlySQLType(field.Type)
        ? FormatDateOnly(value)
        : value.toLocaleDateString(options?.Locale);
    }
    if (typeof value === 'number' && !field.IsPrimaryKey && this.IsCurrencyFieldName(field.Name)) {
      return `$${value.toLocaleString(options?.Locale)}`;
    }
    const schemaField: Pick<IDataFieldSchema, 'Name' | 'DataType' | 'IsDateOnly' | 'IsKey' | 'SemanticRole' | 'Format'> = {
      Name: typeof value === 'number' ? '_' : field.Name,
      DataType: typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'string',
      IsDateOnly: IsDateOnlySQLType(field.Type),
      IsKey: field.IsPrimaryKey,
    };
    return FieldFormatterEngine.FormatDisplayValue(toDisplayValue(value), schemaField, options);
  }

  /**
   * Formats numeric metrics compactly for summary cards (`1.5M`, `12.3K`, or currency/locale integer).
   */
  public static FormatCompactNumber(value: ViewingFieldValue, fieldName: string): string {
    return FieldFormatterEngine.FormatCompactNumber(toDisplayValue(value), fieldName);
  }

  /**
   * Formats a value using an explicit `ColumnFormat` rule from `UserView.GridState`.
   */
  public static FormatWithCustomFormat(
    value: ViewingFieldValue,
    format: ColumnFormat,
    field: Pick<EntityFieldInfo, 'Type'>,
  ): string {
    if (value == null) return '—';
    switch (format.type) {
      case 'number':
        return this.FormatCustomNumber(value, format);
      case 'currency':
        return this.FormatCustomCurrency(value, format);
      case 'percent':
        return this.FormatCustomPercent(value, format);
      case 'date':
      case 'datetime':
        return this.FormatCustomDate(value, format, IsDateOnlySQLType(field.Type));
      case 'boolean':
        return this.FormatCustomBoolean(Boolean(value), format);
      default:
        return String(value);
    }
  }

  /** Formats a number with explicit decimals and thousands separator settings. */
  public static FormatCustomNumber(value: ViewingFieldValue, format: ColumnFormat): string {
    const decimals = format.decimals ?? 0;
    return this.formatCachedNumber(value, format, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping: format.thousandsSeparator ?? true,
    });
  }

  /** Formats a currency number with `currencyCode` (default `'USD'`) and decimals (default `2`). */
  public static FormatCustomCurrency(value: ViewingFieldValue, format: ColumnFormat): string {
    const decimals = format.decimals ?? 2;
    return this.formatCachedNumber(value, format, {
      style: 'currency',
      currency: format.currencyCode || 'USD',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  /** Formats a percentage value (expects `0..100` scale, dividing by `100` for `Intl.NumberFormat`). */
  public static FormatCustomPercent(value: ViewingFieldValue, format: ColumnFormat): string {
    const decimals = format.decimals ?? 0;
    return this.formatCachedNumber(
      value,
      format,
      { style: 'percent', minimumFractionDigits: decimals, maximumFractionDigits: decimals },
      100,
    );
  }

  /** Formats a date or datetime under `ColumnFormat`, pinning SQL `date` columns to UTC calendar day. */
  public static FormatCustomDate(
    value: ViewingFieldValue,
    format: ColumnFormat,
    dateOnly: boolean,
  ): string {
    const date = value instanceof Date ? value : new Date(value as string | number);
    if (Number.isNaN(date.getTime())) return String(value);

    const formatStr = format.dateFormat || 'medium';
    const includeWeekday = formatStr.includes('-weekday');
    const rawBase = formatStr.replace('-weekday', '');
    const baseFormat: 'short' | 'medium' | 'long' =
      rawBase === 'short' || rawBase === 'long' ? rawBase : 'medium';
    const withTime = format.type === 'datetime' && !dateOnly;

    const options: Intl.DateTimeFormatOptions = includeWeekday
      ? { ...WEEKDAY_DATE_OPTIONS[baseFormat], ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}) }
      : { dateStyle: baseFormat, ...(withTime ? { timeStyle: 'short' } : {}) };

    return dateOnly
      ? FormatDateOnly(date, options, 'en-US')
      : new Intl.DateTimeFormat('en-US', options).format(date);
  }

  /** Formats a boolean value according to `ColumnFormat` (`icon`, `checkbox`, or custom labels). */
  public static FormatCustomBoolean(value: boolean, format: ColumnFormat): string {
    if (format.booleanDisplay === 'icon') {
      const iconClass = value
        ? 'fa-solid fa-check cell-boolean-true'
        : 'fa-solid fa-xmark cell-boolean-false';
      return `<i class="${iconClass}"></i>`;
    }
    if (format.booleanDisplay === 'checkbox') {
      return value
        ? '<i class="fa-regular fa-square-check cell-boolean-true"></i>'
        : '<i class="fa-regular fa-square cell-boolean-false"></i>';
    }
    return value ? (format.trueLabel || 'Yes') : (format.falseLabel || 'No');
  }

  /** Heuristic check for currency-named numeric columns when no explicit `ColumnFormat` is attached. */
  public static IsCurrencyFieldName(fieldName: string): boolean {
    return FieldFormatterEngine.IsCurrencyFieldName(fieldName);
  }

  /** Converts a `ColumnTextStyle` descriptor into an inline CSS string. */
  public static BuildCssStyle(style: ColumnTextStyle): string {
    const parts: string[] = [];
    if (style.bold) parts.push('font-weight: bold');
    if (style.italic) parts.push('font-style: italic');
    if (style.underline) parts.push('text-decoration: underline');
    const color = safeCssColor(style.color);
    const backgroundColor = safeCssColor(style.backgroundColor);
    if (color) parts.push(`color: ${color}`);
    if (backgroundColor) parts.push(`background-color: ${backgroundColor}`);
    return parts.join('; ');
  }

  /** Converts a `ColumnTextStyle` descriptor into a camelCase CSS property map. */
  public static BuildStyleObject(style: ColumnTextStyle): Record<string, string> {
    const obj: Record<string, string> = {};
    if (style.bold) obj['fontWeight'] = 'bold';
    if (style.italic) obj['fontStyle'] = 'italic';
    if (style.underline) obj['textDecoration'] = 'underline';
    const color = safeCssColor(style.color);
    const backgroundColor = safeCssColor(style.backgroundColor);
    if (color) obj['color'] = color;
    if (backgroundColor) obj['backgroundColor'] = backgroundColor;
    return obj;
  }
}
