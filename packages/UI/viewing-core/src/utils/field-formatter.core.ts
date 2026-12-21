import { EntityFieldInfo, FormatDateOnly, IsDateOnlySQLType, IsValidCssColor } from '@memberjunction/core';
import type {
  MJUserViewEntity_IColumnFormat as ColumnFormat,
  MJUserViewEntity_IColumnTextStyle as ColumnTextStyle,
} from '@memberjunction/core-entities';
import type { ViewingFieldValue } from '../types/view-metadata.types.js';

/** Default truncation threshold for plain text display values in detail panels. */
const DEFAULT_TEXT_TRUNCATE_LENGTH = 100; // UX: bounds multi-paragraph values inside compact detail rows
/** Million threshold for compact card metric formatting. */
const COMPACT_MILLION_THRESHOLD = 1_000_000; // Display unit scale: 1M+ formatted as X.XM
/** Thousand threshold for compact card metric formatting. */
const COMPACT_THOUSAND_THRESHOLD = 1_000; // Display unit scale: 1K+ formatted as X.XK

const NAMED_CSS_COLOR_RE = /^[a-z]{3,30}$/i;
const HSL_CSS_COLOR_RE = /^hsla?\(\s*[\d.]+(deg)?\s*,\s*[\d.]+%\s*,\s*[\d.]+%\s*(,\s*[\d.]+%?\s*)?\)$/i;
const CSS_VAR_TOKEN_RE = /^var\(--[a-z0-9-]+\)$/i;

/**
 * Returns the trimmed value when it is a plain CSS color (named color, hex, rgb(), rgba(),
 * hsl(), hsla(), or a semantic CSS custom-property token like `var(--mj-status-success)`),
 * otherwise null. Prevents CSS injection from untrusted view grid state.
 */
function safeCssColor(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v) return null;
  if (NAMED_CSS_COLOR_RE.test(v)) return v;
  if (CSS_VAR_TOKEN_RE.test(v)) return v;
  if (/^hsla?\(/i.test(v)) return HSL_CSS_COLOR_RE.test(v) ? v : null;
  return IsValidCssColor(v) ? v : null;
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
 * Framework-agnostic L0 value formatter for entity fields, custom `ColumnFormat` definitions,
 * SQL `date` vs timestamp disambiguation, and `ColumnTextStyle` CSS conversion.
 */
export class FieldFormatterCore {
  private static readonly numberFormatters = new WeakMap<ColumnFormat, {
    Options: Intl.NumberFormatOptions;
    Formatter: Intl.NumberFormat;
  }>();

  /** A grid supplies the same settings object to every cell in a column.
   * Check all the options we set, since the user can edit that object in place. */
  private static numberFormatter(format: ColumnFormat, options: Intl.NumberFormatOptions): Intl.NumberFormat {
    const saved = this.numberFormatters.get(format);
    const prior = saved?.Options;
    if (saved && prior && prior.style === options.style && prior.currency === options.currency &&
        prior.minimumFractionDigits === options.minimumFractionDigits &&
        prior.maximumFractionDigits === options.maximumFractionDigits && prior.useGrouping === options.useGrouping) {
      return saved.Formatter;
    }
    const formatter = new Intl.NumberFormat('en-US', options);
    this.numberFormatters.set(format, { Options: options, Formatter: formatter });
    return formatter;
  }

  /**
   * Formats a date-family value respecting SQL `date` (calendar day) vs timestamp (instant).
   * A SQL `date` column arrives as UTC midnight and is formatted in UTC so readers west of
   * Greenwich do not see the previous calendar day.
   */
  public static FormatDefaultDate(
    value: ViewingFieldValue,
    field: Pick<EntityFieldInfo, 'Type'>,
    friendlyDates: boolean = false
  ): string {
    if (value == null) return '—';
    const date = value instanceof Date ? value : new Date(value as string | number);
    if (Number.isNaN(date.getTime())) return String(value);
    if (!friendlyDates) return date.toISOString().split('T')[0];
    const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };
    return IsDateOnlySQLType(field.Type)
      ? FormatDateOnly(date, options)
      : date.toLocaleDateString(undefined, options);
  }

  /**
   * Formats a field value for read-only display (record detail panels, cards, summary tooltips).
   */
  public static FormatDisplayValue(
    value: ViewingFieldValue,
    field: Pick<EntityFieldInfo, 'Name' | 'Type' | 'IsPrimaryKey'>,
    options?: FieldDisplayFormatOptions
  ): string {
    const empty = options?.EmptyPlaceholder ?? '-';
    if (value === null || value === undefined) return empty;

    if (value instanceof Date) {
      return IsDateOnlySQLType(field.Type)
        ? FormatDateOnly(value)
        : value.toLocaleDateString(options?.Locale);
    }

    if (typeof value === 'boolean') {
      return value ? 'Yes' : 'No';
    }

    if (typeof value === 'number') {
      if (field.IsPrimaryKey) {
        return String(value);
      }
      if (this.IsCurrencyFieldName(field.Name)) {
        return `$${value.toLocaleString(options?.Locale)}`;
      }
      return value.toLocaleString(options?.Locale);
    }

    const strValue = String(value);
    const maxLen = options?.MaxTextLength ?? DEFAULT_TEXT_TRUNCATE_LENGTH;
    if (maxLen > 0 && strValue.length > maxLen) {
      return `${strValue.substring(0, maxLen)}...`;
    }
    return strValue;
  }

  /**
   * Formats numeric metrics compactly for summary cards (`1.5M`, `12.3K`, or currency/locale integer).
   */
  public static FormatCompactNumber(value: ViewingFieldValue, fieldName: string): string {
    if (value === null || value === undefined) return '-';
    const num = Number(value);
    if (Number.isNaN(num)) return String(value);
    if (num >= COMPACT_MILLION_THRESHOLD) return `${(num / COMPACT_MILLION_THRESHOLD).toFixed(1)}M`;
    if (num >= COMPACT_THOUSAND_THRESHOLD) return `${(num / COMPACT_THOUSAND_THRESHOLD).toFixed(1)}K`;
    if (this.IsCurrencyFieldName(fieldName)) {
      return `$${num.toLocaleString()}`;
    }
    return num.toLocaleString();
  }

  /**
   * Formats a value using an explicit `ColumnFormat` rule from `UserView.GridState`.
   */
  public static FormatWithCustomFormat(
    value: ViewingFieldValue,
    format: ColumnFormat,
    field: Pick<EntityFieldInfo, 'Type'>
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

  /**
   * Formats a number with explicit decimals and thousands separator settings.
   */
  public static FormatCustomNumber(value: ViewingFieldValue, format: ColumnFormat): string {
    const num = Number(value);
    if (Number.isNaN(num)) return String(value);
    const options: Intl.NumberFormatOptions = {
      minimumFractionDigits: format.decimals ?? 0,
      maximumFractionDigits: format.decimals ?? 0,
      useGrouping: format.thousandsSeparator ?? true,
    };
    return FieldFormatterCore.numberFormatter(format, options).format(num);
  }

  /**
   * Formats a currency number with `currencyCode` (default `'USD'`) and decimals (default `2`).
   */
  public static FormatCustomCurrency(value: ViewingFieldValue, format: ColumnFormat): string {
    const num = Number(value);
    if (Number.isNaN(num)) return String(value);
    const options: Intl.NumberFormatOptions = {
      style: 'currency',
      currency: format.currencyCode || 'USD',
      minimumFractionDigits: format.decimals ?? 2,
      maximumFractionDigits: format.decimals ?? 2,
    };
    return FieldFormatterCore.numberFormatter(format, options).format(num);
  }

  /**
   * Formats a percentage value (expects `0..100` scale, dividing by `100` for `Intl.NumberFormat`).
   */
  public static FormatCustomPercent(value: ViewingFieldValue, format: ColumnFormat): string {
    const num = Number(value);
    if (Number.isNaN(num)) return String(value);
    const options: Intl.NumberFormatOptions = {
      style: 'percent',
      minimumFractionDigits: format.decimals ?? 0,
      maximumFractionDigits: format.decimals ?? 0,
    };
    return FieldFormatterCore.numberFormatter(format, options).format(num / 100);
  }

  /**
   * Formats a date or datetime under `ColumnFormat`, pinning SQL `date` columns to UTC calendar day.
   */
  public static FormatCustomDate(
    value: ViewingFieldValue,
    format: ColumnFormat,
    dateOnly: boolean
  ): string {
    const date = value instanceof Date ? value : new Date(value as string | number);
    if (Number.isNaN(date.getTime())) return String(value);

    const formatStr = format.dateFormat || 'medium';
    const includeWeekday = formatStr.includes('-weekday');
    const baseFormat = formatStr.replace('-weekday', '') as 'short' | 'medium' | 'long';
    const withTime = format.type === 'datetime' && !dateOnly;

    let options: Intl.DateTimeFormatOptions;
    if (includeWeekday) {
      if (baseFormat === 'short') {
        options = { weekday: 'short', month: 'numeric', day: 'numeric', year: '2-digit' };
      } else if (baseFormat === 'long') {
        options = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' };
      } else {
        options = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' };
      }
      if (withTime) {
        options.hour = 'numeric';
        options.minute = '2-digit';
      }
    } else {
      options = {
        dateStyle: baseFormat === 'short' ? 'short' : baseFormat === 'long' ? 'long' : 'medium',
      };
      if (withTime) {
        options.timeStyle = 'short';
      }
    }

    return dateOnly
      ? FormatDateOnly(date, options, 'en-US')
      : new Intl.DateTimeFormat('en-US', options).format(date);
  }

  /**
   * Formats a boolean value according to `ColumnFormat` (`icon`, `checkbox`, or custom labels).
   */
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

  /**
   * Heuristic check for currency-named numeric columns when no explicit `ColumnFormat` is attached.
   */
  public static IsCurrencyFieldName(fieldName: string): boolean {
    const lower = fieldName.toLowerCase();
    return (
      lower.includes('amount') ||
      lower.includes('price') ||
      lower.includes('cost') ||
      lower.includes('total') ||
      lower.includes('revenue') ||
      lower.includes('value')
    );
  }

  /**
   * Converts a `ColumnTextStyle` descriptor into an inline CSS string.
   */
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

  /**
   * Converts a `ColumnTextStyle` descriptor into a camelCase CSS property map.
   */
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
