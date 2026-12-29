import type { FormFieldSchema } from './form-schema.js';

export type FieldValidationSeverity = 'Failure' | 'Warning';

export interface FieldValidationError {
  Source: string;
  Message: string;
  Type: FieldValidationSeverity;
}

export interface ForeignKeyTargetDescriptor {
  EntityName: string;
  RecordId: string;
  DisplayText: string;
}

export interface FieldRenderDescriptor {
  Field: FormFieldSchema;
  RawValue: unknown;
  FormattedValue: string;
  DisplayValue: string;
  EditMode: boolean;
  EffectiveReadOnly: boolean;
  CanRead: boolean;
  IsDirty: boolean;
  IsEmpty: boolean;
  IsRequiredEmpty: boolean;
  Errors: readonly FieldValidationError[];
  LinkHref: string | null;
  ForeignKeyTarget: ForeignKeyTargetDescriptor | null;
}

const DEFAULT_CURRENCY_SYMBOL = '$'; // Standard fallback symbol when schema does not declare CurrencySymbol
const DEFAULT_CURRENCY_DECIMALS = 2; // Standard ISO minor-unit display precision for currency values
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|T00:00:00(?:\.000)?(?:Z|[+-]00:00)?$)/;
const STRICT_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function isSimpleEmail(value: string): boolean {
  if (value.length === 0 || value.length > 254 || /\s/.test(value)) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const domain = value.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  return dot > 0 && dot < domain.length - 1;
}
const SAFE_CSS_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]+\)|[a-zA-Z]{3,24})$/;

/** Returns true when a value is a safe CSS color literal (rejects url(), expression(), etc.). */
export function IsSafeCssColor(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return SAFE_CSS_COLOR_RE.test(value.trim());
}

/** Returns true when a form field value is null, undefined, or blank whitespace. */
export function IsFieldValueEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  return false;
}

/** Parses a date-only string (`YYYY-MM-DD` or UTC midnight ISO) into local-calendar components without TZ shift. */
function parseCalendarDate(value: unknown): { Year: number; Month: number; Day: number } | null {
  if (typeof value === 'string') {
    const match = ISO_DATE_ONLY_RE.exec(value.trim());
    if (match) {
      return {
        Year: Number(match[1]),
        Month: Number(match[2]),
        Day: Number(match[3]),
      };
    }
  }
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  if (
    value instanceof Date &&
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  ) {
    return {
      Year: date.getUTCFullYear(),
      Month: date.getUTCMonth() + 1,
      Day: date.getUTCDate(),
    };
  }
  return {
    Year: date.getFullYear(),
    Month: date.getMonth() + 1,
    Day: date.getDate(),
  };
}

/** Formats a raw value for display according to the field schema and optional resolved FK text. */
export function FormatFieldValue(
  field: FormFieldSchema,
  value: unknown,
  fkDisplayText?: string | null,
): string {
  if (IsFieldValueEmpty(value)) {
    return '';
  }

  if (field.EditorKind === 'fk-autocomplete') {
    if (fkDisplayText && fkDisplayText.trim().length > 0) {
      return fkDisplayText;
    }
    return String(value);
  }

  if (field.EditorKind === 'checkbox') {
    return Boolean(value) ? 'Yes' : 'No';
  }

  if (field.EditorKind === 'dropdown' && field.Options && field.Options.length > 0) {
    const strVal = String(value);
    const match = field.Options.find((opt) => opt.Value === strVal);
    return match ? match.Label : strVal;
  }

  if (field.EditorKind === 'currency') {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isNaN(num)) {
      const symbol = field.CurrencySymbol ?? DEFAULT_CURRENCY_SYMBOL;
      const decimals = field.DecimalPlaces ?? DEFAULT_CURRENCY_DECIMALS;
      return `${symbol}${num.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      })}`;
    }
  }

  if (field.EditorKind === 'number') {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isNaN(num)) {
      return field.DecimalPlaces !== undefined
        ? num.toLocaleString(undefined, {
            minimumFractionDigits: field.DecimalPlaces,
            maximumFractionDigits: field.DecimalPlaces,
          })
        : num.toLocaleString();
    }
  }

  if (field.EditorKind === 'date') {
    const parts = parseCalendarDate(value);
    if (parts) {
      return new Date(parts.Year, parts.Month - 1, parts.Day).toLocaleDateString();
    }
  }

  if (field.EditorKind === 'datetime') {
    const date = value instanceof Date ? value : new Date(String(value));
    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleString();
    }
  }

  if (typeof value === 'object') {
    return JSON.stringify(value);
  }

  return String(value);
}

/** Formats a date or datetime value for native HTML `<input type="date" | "datetime-local">`. */
export function FormatDateInputValue(
  value: unknown,
  kind: 'date' | 'datetime',
): string {
  if (IsFieldValueEmpty(value)) return '';
  const pad = (n: number): string => String(n).padStart(2, '0');

  if (kind === 'date') {
    const parts = parseCalendarDate(value);
    if (!parts) return '';
    return `${parts.Year}-${pad(parts.Month)}-${pad(parts.Day)}`;
  }

  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Coerces user input into the canonical runtime value expected by the field schema. */
export function CoerceFieldValue(field: FormFieldSchema, rawInput: unknown): unknown {
  if (field.EditorKind === 'checkbox') {
    if ((rawInput === null || rawInput === undefined) && field.AllowsNull) {
      return null;
    }
    if (typeof rawInput === 'boolean') return rawInput;
    if (typeof rawInput === 'string') {
      const normalized = rawInput.trim().toLowerCase();
      return normalized === 'true' || normalized === '1' || normalized === 'yes';
    }
    return Boolean(rawInput);
  }

  if (rawInput === null || rawInput === undefined) {
    return null;
  }

  if (typeof rawInput === 'string' && rawInput.trim() === '') {
    if (
      field.AllowsNull ||
      field.EditorKind === 'number' ||
      field.EditorKind === 'currency' ||
      field.EditorKind === 'date' ||
      field.EditorKind === 'datetime' ||
      field.EditorKind === 'fk-autocomplete'
    ) {
      return null;
    }
    return '';
  }

  if (field.EditorKind === 'number' || field.EditorKind === 'currency') {
    if (typeof rawInput === 'number') {
      return Number.isNaN(rawInput) ? null : rawInput;
    }
    let normalized = String(rawInput).trim().replace(/,/g, '');
    if (field.EditorKind === 'currency') {
      const symbol = field.CurrencySymbol ?? DEFAULT_CURRENCY_SYMBOL;
      if (normalized.startsWith(symbol)) {
        normalized = normalized.slice(symbol.length).trim();
      } else if (normalized.startsWith(`-${symbol}`)) {
        normalized = `-${normalized.slice(symbol.length + 1).trim()}`;
      }
    }
    if (!STRICT_NUMBER_RE.test(normalized)) {
      return null;
    }
    const parsed = Number(normalized);
    return Number.isNaN(parsed) ? null : parsed;
  }

  if (field.EditorKind === 'date') {
    if (rawInput instanceof Date) {
      return Number.isNaN(rawInput.getTime()) ? null : rawInput;
    }
    const parts = parseCalendarDate(rawInput);
    if (!parts) return null;
    // Use UTC midnight so epoch-ms serialization (GraphQL/SQL date) never shifts a day East OR West of UTC
    return new Date(Date.UTC(parts.Year, parts.Month - 1, parts.Day));
  }

  if (field.EditorKind === 'datetime') {
    if (rawInput instanceof Date) {
      return Number.isNaN(rawInput.getTime()) ? null : rawInput;
    }
    const parsed = new Date(String(rawInput));
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  return rawInput;
}

/** Computes a safe href for linkable fields (rejects javascript:, query injection in mailto:, etc.). */
export function ComputeFieldLinkHref(field: FormFieldSchema, value: unknown): string | null {
  if (IsFieldValueEmpty(value) || !field.LinkType || field.LinkType === 'record') {
    return null;
  }
  const str = String(value).trim();
  if (field.LinkType === 'email') {
    if (str.includes('?') || str.includes('&') || /\s/.test(str)) {
      return null;
    }
    return isSimpleEmail(str) ? `mailto:${str}` : null;
  }
  if (field.LinkType === 'phone') {
    const cleaned = str.replace(/[^0-9+().\s-]/g, '').trim();
    return cleaned.length > 0 ? `tel:${cleaned}` : null;
  }
  if (field.LinkType === 'url') {
    const lower = str.toLowerCase();
    if (lower.startsWith('http://') || lower.startsWith('https://')) {
      return str;
    }
    if (!lower.includes(':')) {
      return `https://${str}`;
    }
    return null;
  }
  return null;
}
