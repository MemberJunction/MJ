/**
 * Pure L0 field value formatter and safe CSS color sanitizer.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

import type { DisplayFieldValue, IDataFieldFormat, IDataFieldSchema } from '../types/dataset-schema.js';
import { CreateCurrencyFormatter } from '../types/view-type-config-schemas.js';
import { FormatIsoDateUtc } from './date-utils.js';
import { IsCurrencyFieldName as IsCurrencyFieldNameToken, IsNonGroupedIntegerFieldName } from './field-name-tokens.util.js';

const DEFAULT_TEXT_TRUNCATE_LENGTH = 100; // UX: bounds long text inside compact cells/cards
const COMPACT_MILLION_THRESHOLD = 1_000_000; // Display unit scale: 1M+ formatted as X.XM
const COMPACT_THOUSAND_THRESHOLD = 1_000; // Display unit scale: 1K+ formatted as X.XK
const NAMED_CSS_COLOR_RE = /^[a-z]{3,30}$/i;
const HEX_CSS_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_CSS_COLOR_RE = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/i;
const HSL_CSS_COLOR_RE = /^hsla?\(\s*[\d.]+(?:deg)?\s*,\s*[\d.]+%\s*,\s*[\d.]+%\s*(?:,\s*[\d.]+%?\s*)?\)$/i;
const CSS_VAR_TOKEN_RE = /^var\(--mj-[a-z0-9-]+\)$/i;

/** Options controlling plain display formatting. */
export interface FieldDisplayFormatOptions {
  EmptyPlaceholder?: string;
  MaxTextLength?: number;
  Locale?: string;
}

/** Validates that a CSS color value is safe (named color, hex, rgb/hsl, or `--mj-*` token). */
export function SafeCssColor(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v) return null;
  if (NAMED_CSS_COLOR_RE.test(v)) return v;
  if (HEX_CSS_COLOR_RE.test(v)) return v;
  if (CSS_VAR_TOKEN_RE.test(v)) return v;
  if (RGB_CSS_COLOR_RE.test(v)) return v;
  if (HSL_CSS_COLOR_RE.test(v)) return v;
  return null;
}

/** Pure L0 formatter for display field values. */
export class FieldFormatterEngine {
  /** Formats a date or datetime respecting `IsDateOnly` UTC calendar-day semantics. */
  public static FormatDefaultDate(
    value: DisplayFieldValue,
    dateOnly: boolean = false,
    friendlyDates: boolean = false,
    locale: string = 'en-US',
  ): string {
    if (value === null || value === undefined || value === '') return '—';
    const date = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(date.getTime())) return String(value);
    if (!friendlyDates) return FormatIsoDateUtc(date);
    const options: Intl.DateTimeFormatOptions = {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      ...(dateOnly ? { timeZone: 'UTC' } : {}),
    };
    return new Intl.DateTimeFormat(locale, options).format(date);
  }

  /** Formats a display value using its schema metadata. */
  public static FormatDisplayValue(
    value: DisplayFieldValue,
    field: Pick<IDataFieldSchema, 'Name' | 'DataType' | 'IsDateOnly' | 'IsKey' | 'SemanticRole' | 'Format'>,
    options?: FieldDisplayFormatOptions,
  ): string {
    const empty = options?.EmptyPlaceholder ?? '-';
    if (value === null || value === undefined) return empty;
    if (field.Format) return this.FormatWithSpec(value, field.Format, Boolean(field.IsDateOnly), options?.Locale);
    if (value instanceof Date) {
      return this.FormatDefaultDate(value, Boolean(field.IsDateOnly || field.DataType === 'date'), true, options?.Locale);
    }
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (typeof value === 'number') {
      if (field.IsKey || (Number.isInteger(value) && IsNonGroupedIntegerFieldName(field.Name))) {
        return String(value);
      }
      if (field.SemanticRole === 'currency' || this.IsCurrencyFieldName(field.Name)) {
        const fmt = CreateCurrencyFormatter('USD', options?.Locale ?? 'en-US', 2);
        return fmt ? fmt(value) : `$${value.toLocaleString(options?.Locale)}`;
      }
      return value.toLocaleString(options?.Locale);
    }
    const str = String(value);
    const maxLen = options?.MaxTextLength ?? DEFAULT_TEXT_TRUNCATE_LENGTH;
    return maxLen > 0 && str.length > maxLen ? `${str.substring(0, maxLen)}...` : str;
  }

  /** Formats a value using an explicit {@link IDataFieldFormat} descriptor. */
  public static FormatWithSpec(
    value: DisplayFieldValue,
    spec: IDataFieldFormat,
    dateOnly: boolean = false,
    locale: string = 'en-US',
  ): string {
    if (value === null || value === undefined || value === '') return '—';
    switch (spec.Kind) {
      case 'currency': {
        const num = Number(value);
        if (!Number.isFinite(num)) return String(value);
        const fmt = CreateCurrencyFormatter(spec.CurrencyCode ?? 'USD', locale, spec.Decimals ?? 2);
        return fmt ? fmt(num) : num.toLocaleString(locale);
      }
      case 'percent': {
        const num = Number(value);
        if (!Number.isFinite(num)) return String(value);
        // When column-wide Scale is explicitly inferred ('fraction' | 'whole'), honor it uniformly across the column.
        // When Scale is omitted (e.g. unsampled entity schema), infer fraction vs whole safely so 0.15 renders as 15%.
        const normalized =
          spec.Scale === 'fraction'
            ? num
            : spec.Scale === 'whole'
              ? num / 100
              : Math.abs(num) > 1
                ? num / 100
                : num;
        return new Intl.NumberFormat(locale, {
          style: 'percent',
          minimumFractionDigits: spec.Decimals ?? 0,
          maximumFractionDigits: spec.Decimals ?? 0,
        }).format(normalized);
      }
      case 'integer': {
        const num = Number(value);
        if (!Number.isFinite(num)) return String(value);
        return new Intl.NumberFormat(locale, {
          maximumFractionDigits: 0,
          useGrouping: spec.UseGrouping ?? true,
        }).format(Math.round(num));
      }
      case 'decimal': {
        const num = Number(value);
        if (!Number.isFinite(num)) return String(value);
        const d = spec.Decimals ?? 2;
        return new Intl.NumberFormat(locale, {
          minimumFractionDigits: d,
          maximumFractionDigits: d,
          useGrouping: spec.UseGrouping ?? true,
        }).format(num);
      }
      case 'date':
        return this.FormatDefaultDate(value, true, true, locale);
      case 'datetime':
        return this.FormatDefaultDate(value, dateOnly, true, locale);
      case 'duration': {
        const num = Number(value);
        return Number.isFinite(num) ? `${num}${spec.Unit ?? 'd'}` : String(value);
      }
      case 'bytes': {
        const bytes = Number(value);
        if (!Number.isFinite(bytes)) return String(value);
        if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
        if (bytes >= 1_024) return `${(bytes / 1_024).toFixed(1)} KB`;
        return `${bytes} B`;
      }
      default:
        return String(value);
    }
  }

  /** Formats numeric KPIs compactly (`1.5M`, `-2.5M`, `12.3K`, or localized currency/number such as `-$500`). */
  public static FormatCompactNumber(value: DisplayFieldValue, fieldName: string): string {
    if (value === null || value === undefined) return '-';
    const num = Number(value);
    if (!Number.isFinite(num)) return String(value);
    const isCurrency = this.IsCurrencyFieldName(fieldName);
    const abs = Math.abs(num);
    const sign = num < 0 ? '-' : '';
    if (abs >= COMPACT_MILLION_THRESHOLD) {
      return `${sign}${(abs / COMPACT_MILLION_THRESHOLD).toFixed(1)}M`;
    }
    if (abs >= COMPACT_THOUSAND_THRESHOLD) {
      return `${sign}${(abs / COMPACT_THOUSAND_THRESHOLD).toFixed(1)}K`;
    }
    if (isCurrency) {
      const fmt = CreateCurrencyFormatter('USD', 'en-US', Number.isInteger(num) ? 0 : 2);
      return fmt ? fmt(num) : `${sign}$${abs.toLocaleString('en-US')}`;
    }
    return num.toLocaleString('en-US');
  }

  /** Heuristic check for currency-named columns (delegates to shared whole-token classifier). */
  public static IsCurrencyFieldName(fieldName: string): boolean {
    return IsCurrencyFieldNameToken(fieldName);
  }
}
