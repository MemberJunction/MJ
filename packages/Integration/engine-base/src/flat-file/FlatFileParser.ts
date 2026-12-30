import type { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import {
    ParseCellAddress,
    SpreadsheetEngine,
    type SpreadsheetCellSpec,
    type WorksheetSpec,
} from '@memberjunction/core-entities';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type {
    FlatFileCellValue,
    FlatFileColumnDataType,
    FlatFileColumnProfile,
    FlatFileEntityDescriptor,
    FlatFileEntityFieldDescriptor,
    FlatFileFormat,
    FlatFileLayoutFingerprint,
    FlatFileParseDelimitedOptions,
    FlatFileParsedSheet,
    FlatFileParseInput,
    FlatFileRow,
} from './types.js';

/** Maximum number of distinct sample values captured per column profile for UI previews. */
const MAX_PROFILE_SAMPLES = 5;

/** Maximum number of initial logical lines inspected when auto-detecting a CSV/TSV delimiter. */
const MAX_DELIMITER_DETECT_LINES = 5;

/** Hidden worksheet name written by SpreadsheetEngine for embedded workbook metadata. */
const HIDDEN_SPREADSHEET_META_SHEET = '_mj_sheets_meta';

/** Maximum dense grid cell count allocated when materializing a sparse XLSX worksheet (guards against OOM on stray cells like XFD1048576). */
const MAX_XLSX_GRID_CELLS = 2_000_000;

/** Maximum rows scanned from a single delimited (CSV/TSV) input before aborting to prevent heap exhaustion. */
const MAX_DELIMITED_ROWS = 250_000;

/** Maximum columns allowed in a single delimited row before aborting to prevent wide-header OOM bombs. */
const MAX_DELIMITED_COLUMNS = 2_000;

/** Maximum total cells scanned from a single delimited input before aborting to prevent heap exhaustion. */
const MAX_DELIMITED_CELLS = 2_000_000;

/** FNV-1a 64-bit offset basis per the FNV specification. */
const FNV1A_64_OFFSET_BASIS = 0xcbf29ce484222325n;

/** FNV-1a 64-bit prime per the FNV specification. */
const FNV1A_64_PRIME = 0x100000001b3n;

/** 64-bit bitmask for wrapping BigInt FNV-1a arithmetic. */
const FNV1A_64_MASK = 0xffffffffffffffffn;

/** Candidate delimiters ordered by tie-breaking preference. */
const CANDIDATE_DELIMITERS: readonly string[] = [',', '\t', ';', '|'];

/** Currency symbol characters recognized during numeric/currency profiling. */
const CURRENCY_SYMBOLS = new Set<string>(['$', '€', '£', '¥', '₹']);

/**
 * Normalizes a column header or field name to lowercase snake_case using a single linear pass.
 * Preserves Unicode letters/digits/combining marks (stripping Latin diacritics only when a
 * code point decomposes to ASCII Latin letters) while collapsing whitespace and punctuation
 * runs into single underscores.
 */
export function NormalizeColumnName(raw: string): string {
    const trimmed = raw.trim().normalize('NFC');
    if (trimmed.length === 0) {
        return '';
    }

    type NormalizedUnitKind = 'upper' | 'lower' | 'digit' | 'unicode' | 'sep';
    const units: Array<{ Char: string; Kind: NormalizedUnitKind }> = [];

    for (const ch of trimmed) {
        const cp = ch.codePointAt(0) ?? 0;
        // Skip stray Latin combining diacritical marks (U+0300..U+036F) and Unicode variation selectors (e.g. U+FE0F emoji selector).
        if ((cp >= 0x0300 && cp <= 0x036f) || UNICODE_VARIATION_SELECTOR.test(ch)) {
            continue;
        }
        if (cp >= 65 && cp <= 90) {
            units.push({ Char: ch, Kind: 'upper' });
        } else if (cp >= 97 && cp <= 122) {
            units.push({ Char: ch, Kind: 'lower' });
        } else if (cp >= 48 && cp <= 57) {
            units.push({ Char: ch, Kind: 'digit' });
        } else {
            const foldedLatin = foldLatinDiacriticCodePoint(ch);
            if (foldedLatin !== null) {
                for (let j = 0; j < foldedLatin.length; j++) {
                    const c = foldedLatin[j];
                    const code = c.charCodeAt(0);
                    units.push({
                        Char: c,
                        Kind: code >= 65 && code <= 90 ? 'upper' : 'lower',
                    });
                }
            } else if (UNICODE_BASE_WORD_CHAR.test(ch)) {
                units.push({ Char: ch, Kind: 'unicode' });
            } else if (UNICODE_COMBINING_MARK.test(ch)) {
                // Only preserve non-Latin combining marks attached to a preceding word character (never orphaned after symbols/separators).
                if (units.length > 0 && units[units.length - 1].Kind !== 'sep') {
                    units.push({ Char: ch, Kind: 'unicode' });
                }
            } else {
                units.push({ Char: '_', Kind: 'sep' });
            }
        }
    }

    const chars: string[] = [];
    let lastWasUnderscore = true;
    for (let i = 0; i < units.length; i++) {
        const unit = units[i];
        if (unit.Kind === 'sep') {
            if (!lastWasUnderscore) {
                chars.push('_');
                lastWasUnderscore = true;
            }
            continue;
        }
        if (unit.Kind === 'upper' && i > 0 && !lastWasUnderscore) {
            const prev = units[i - 1];
            const next = i + 1 < units.length ? units[i + 1] : null;
            const prevIsLowerOrDigit = prev.Kind === 'lower' || prev.Kind === 'digit';
            const prevIsUpper = prev.Kind === 'upper';
            const nextIsLower = next?.Kind === 'lower';
            if (prevIsLowerOrDigit || (prevIsUpper && nextIsLower)) {
                chars.push('_');
            }
        }
        chars.push(unit.Char.toLowerCase());
        lastWasUnderscore = false;
    }

    while (chars.length > 0 && chars[chars.length - 1] === '_') {
        chars.pop();
    }
    return chars.join('');
}

const UNICODE_BASE_WORD_CHAR = /^[\p{L}\p{N}]$/u;
const UNICODE_COMBINING_MARK = /^\p{M}$/u;
const UNICODE_VARIATION_SELECTOR = /^\p{Variation_Selector}$/u;

function foldLatinDiacriticCodePoint(ch: string): string | null {
    const decomposed = ch.normalize('NFKD');
    let base = '';
    let sawLatinMark = false;
    for (const unit of decomposed) {
        const cp = unit.codePointAt(0) ?? 0;
        if (cp >= 0x0300 && cp <= 0x036f) {
            sawLatinMark = true;
            continue;
        }
        if ((cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122)) {
            base += unit;
        } else {
            return null;
        }
    }
    return sawLatinMark && base.length > 0 ? base : null;
}

/**
 * Computes a deterministic 64-bit FNV-1a hex fingerprint over normalized column headers.
 * Stable across header whitespace, casing, punctuation differences, and column reordering.
 */
export function ComputeLayoutFingerprint(
    headers: readonly string[],
    sheetName: string = ''
): FlatFileLayoutFingerprint {
    const normalizedHeaders = headers.map(h => NormalizeColumnName(h));
    const canonicalSignature = [...normalizedHeaders].sort().join('\u001f');
    const hash = computeFnv1a64Hex(canonicalSignature);

    return {
        Hash: hash,
        NormalizedHeaders: normalizedHeaders,
        ColumnCount: headers.length,
        SheetName: sheetName,
    };
}

/**
 * Parses CSV, TSV, or custom-delimited text into a {@link FlatFileParsedSheet} using a
 * single-pass O(n) RFC-4180 state machine (supports quoted delimiters, embedded LF/CRLF
 * newlines, escaped double-quotes, UTF-8 BOM, emoji, and ragged rows).
 */
export function ParseDelimitedText(
    text: string,
    options?: FlatFileParseDelimitedOptions & { IgnoreExtensionForDelimiter?: boolean }
): FlatFileParsedSheet {
    const fileName = options?.FileName ?? 'upload.csv';
    const cleaned = stripUtf8Bom(text);
    const explicitDelimiter = resolveValidExplicitDelimiter(options?.Delimiter);
    const delimiter = explicitDelimiter ?? detectDelimiter(cleaned, fileName, Boolean(options?.IgnoreExtensionForDelimiter));
    const format: FlatFileFormat = delimiter === '\t' ? 'tsv' : 'csv';
    const sheetName = options?.SheetName ?? deriveSheetNameFromFileName(fileName);
    const hasHeaderRow = options?.HasHeaderRow !== false;

    const rawMatrix = scanDelimitedMatrix(cleaned, delimiter);
    return buildParsedSheetFromMatrix(rawMatrix, fileName, sheetName, format, hasHeaderRow);
}

function resolveValidExplicitDelimiter(raw: string | undefined): string | undefined {
    if (raw === undefined || raw.length === 0) {
        return undefined;
    }
    if (raw.length !== 1 || raw === '"' || raw === '\r' || raw === '\n') {
        throw new Error(`Invalid delimited text delimiter '${raw}'; delimiter must be a single non-quote, non-newline character.`);
    }
    return raw;
}

/**
 * Parses an OpenXML `.xlsx` binary into one {@link FlatFileParsedSheet} per non-metadata worksheet
 * using MJ's built-in {@link SpreadsheetEngine.ImportFromXlsxBytes}.
 */
export function ParseXlsxBytes(
    bytes: Uint8Array,
    fileName: string,
    options?: { HasHeaderRow?: boolean }
): FlatFileParsedSheet[] {
    const workbook = SpreadsheetEngine.Instance.ImportFromXlsxBytes(bytes, null, {
        SkipEvaluate: true,
    });
    const use1904DateSystem = DetectXlsxDate1904Sync(bytes);
    return convertWorkbookToParsedSheets(workbook.Worksheets, fileName, options?.HasHeaderRow !== false, use1904DateSystem);
}

/**
 * Parses an OpenXML `.xlsx` binary asynchronously, delegating workbook extraction to
 * {@link SpreadsheetEngine.ImportFromXlsxBytesIsolated} (off-main-thread worker isolation on
 * server hosts) and accurately detecting deflated `xl/workbook.xml` 1904 date systems.
 */
export async function ParseXlsxBytesAsync(
    bytes: Uint8Array,
    fileName: string,
    options?: { HasHeaderRow?: boolean }
): Promise<FlatFileParsedSheet[]> {
    const [workbook, use1904DateSystem] = await Promise.all([
        SpreadsheetEngine.Instance.ImportFromXlsxBytesIsolated(bytes, null, {
            SkipEvaluate: true,
        }),
        detectXlsxDate1904Async(bytes),
    ]);
    return convertWorkbookToParsedSheets(workbook.Worksheets, fileName, options?.HasHeaderRow !== false, use1904DateSystem);
}

function convertWorkbookToParsedSheets(
    worksheets: readonly WorksheetSpec[],
    fileName: string,
    hasHeaderRow: boolean,
    use1904DateSystem: boolean
): FlatFileParsedSheet[] {
    const sheets: FlatFileParsedSheet[] = [];
    for (const worksheet of worksheets) {
        if (worksheet.Name === HIDDEN_SPREADSHEET_META_SHEET) {
            continue;
        }
        sheets.push(convertWorksheetToParsedSheet(worksheet, fileName, hasHeaderRow, use1904DateSystem));
    }
    return sheets;
}

/**
 * Unified flat-file parser accepting CSV, TSV, or XLSX inputs as text or raw bytes.
 */
export function ParseFlatFileInput(input: FlatFileParseInput): FlatFileParsedSheet[] {
    const format = input.Format ?? DetectFlatFileFormat(input.FileName);

    if (format === 'xlsx') {
        if (!input.ContentBytes || input.ContentBytes.byteLength === 0) {
            throw new Error(`Flat file '${input.FileName}' requires ContentBytes to parse XLSX format.`);
        }
        return ParseXlsxBytes(input.ContentBytes, input.FileName, {
            HasHeaderRow: input.HasHeaderRow,
        });
    }

    const text = resolveDelimitedText(input);
    const explicitDelimiter = input.Delimiter && input.Delimiter.length > 0 ? input.Delimiter : undefined;
    const delimiter = explicitDelimiter ?? (format === 'tsv' ? '\t' : undefined);
    const sheet = ParseDelimitedText(text, {
        FileName: input.FileName,
        SheetName: input.SheetName,
        Delimiter: delimiter,
        HasHeaderRow: input.HasHeaderRow,
        IgnoreExtensionForDelimiter: input.Format === 'csv',
    });
    return [sheet];
}

/**
 * Async variant of {@link ParseFlatFileInput} that parses `.xlsx` workbooks via
 * {@link ParseXlsxBytesAsync} (worker-isolated on server hosts and deflated-1904 aware).
 */
export async function ParseFlatFileInputAsync(input: FlatFileParseInput): Promise<FlatFileParsedSheet[]> {
    const format = input.Format ?? DetectFlatFileFormat(input.FileName);
    if (format === 'xlsx') {
        if (!input.ContentBytes || input.ContentBytes.byteLength === 0) {
            throw new Error(`Flat file '${input.FileName}' requires ContentBytes to parse XLSX format.`);
        }
        return ParseXlsxBytesAsync(input.ContentBytes, input.FileName, {
            HasHeaderRow: input.HasHeaderRow,
        });
    }
    return ParseFlatFileInput(input);
}

/**
 * Profiles every column in a parsed sheet, inferring data types, null/distinct counts,
 * max observed string length, and representative sample values.
 */
export function ProfileColumns(
    headers: readonly string[],
    rows: ReadonlyArray<FlatFileRow>
): FlatFileColumnProfile[] {
    return headers.map((header, index) => profileSingleColumn(header, index, rows));
}

/**
 * Adapts a live MJ {@link EntityInfo} metadata instance into a {@link FlatFileEntityDescriptor}
 * so the flat-file planner works identically against live metadata and test fixtures.
 * Merges inherited IS-A parent fields ({@link EntityInfo.AllParentFields}) and treats
 * `Disabled` fields as read-only so pre-flight matches `BaseEntity.SetMany` writability.
 */
export function BuildEntityDescriptorFromEntityInfo(entity: EntityInfo): FlatFileEntityDescriptor {
    const fields: FlatFileEntityFieldDescriptor[] = [];
    const indexByNameLower = new Map<string, number>();
    const childVirtualNames = new Set<string>();

    for (const field of entity.Fields) {
        const lower = field.Name.toLowerCase();
        const desc = mapEntityFieldToDescriptor(entity, field, false);
        indexByNameLower.set(lower, fields.length);
        if (field.IsVirtual) {
            childVirtualNames.add(lower);
        }
        fields.push(desc);
    }

    if (entity.IsChildType && Array.isArray(entity.AllParentFields)) {
        for (const parentField of entity.AllParentFields) {
            const lower = parentField.Name.toLowerCase();
            const parentDesc = mapEntityFieldToDescriptor(entity, parentField, true);
            const existingIdx = indexByNameLower.get(lower);
            if (existingIdx !== undefined) {
                // Only replace a child-level virtual mirror once (nearest parent wins in multi-level IS-A chains).
                if (childVirtualNames.has(lower)) {
                    fields[existingIdx] = parentDesc;
                    childVirtualNames.delete(lower);
                }
            } else {
                indexByNameLower.set(lower, fields.length);
                fields.push(parentDesc);
            }
        }
        // Any remaining child-level virtual field NOT replaced by AllParentFields is a view-only/computed
        // column defined directly on the child entity itself and must be read-only.
        if (childVirtualNames.size > 0) {
            for (const remainingVirtualLower of childVirtualNames) {
                const idx = indexByNameLower.get(remainingVirtualLower);
                if (idx !== undefined) {
                    fields[idx] = { ...fields[idx], IsReadOnly: true };
                }
            }
        }
    }

    return {
        ID: entity.ID,
        Name: entity.Name,
        DisplayName: entity.DisplayName || entity.Name,
        SchemaName: entity.SchemaName || undefined,
        Description: entity.Description || null,
        Fields: fields,
    };
}

function mapEntityFieldToDescriptor(
    entity: EntityInfo,
    field: EntityFieldInfo,
    isInheritedParentField: boolean
): FlatFileEntityFieldDescriptor {
    const isDisabled = typeof field.Status === 'string' && field.Status.trim().toLowerCase() === 'disabled';
    const isPrimaryKey = Boolean(field.IsPrimaryKey);
    const isVirtual = isInheritedParentField ? false : Boolean(field.IsVirtual);

    // Live MJ EntityFieldInfo.ReadOnly is always true for primary keys (!AllowUpdateAPI || IsPrimaryKey || ...).
    // Do not fold IsPrimaryKey into IsReadOnly here so natural PKs, composite-PK join tables, and 1:1 FK-PKs remain
    // writable via isWritableImportField, while keeping IS-A child shared PKs non-writable when the parent generates the PK.
    let isReadOnly: boolean;
    if (isPrimaryKey) {
        const isIsaAutoGenSharedPk = isIsaChildAutoGeneratedPrimaryKey(entity, field);
        isReadOnly = isDisabled || isVirtual || isIsaAutoGenSharedPk;
    } else {
        // On non-IS-A entities, virtual/view-only columns are never directly writable even if AllowUpdateAPI is unset/true.
        isReadOnly = Boolean(field.ReadOnly) || isDisabled || (!isInheritedParentField && !entity.IsChildType && isVirtual);
    }

    const normalizedValueListType = normalizeDescriptorValueListType(field.ValueListType);
    const allowedValues =
        (normalizedValueListType === 'List' || normalizedValueListType === 'ListOrUserEntry') &&
        Array.isArray(field.EntityFieldValues) &&
        field.EntityFieldValues.length > 0
            ? field.EntityFieldValues.map(v => String(v.Value ?? ''))
            : undefined;

    return {
        Name: field.Name,
        DisplayName: field.DisplayName || field.Name,
        Type: field.Type,
        AllowsNull: Boolean(field.AllowsNull),
        HasDefault: hasEntityFieldDefault(field),
        IsPrimaryKey: isPrimaryKey,
        AutoIncrement: Boolean(field.AutoIncrement),
        IsReadOnly: isReadOnly,
        IsVirtual: isVirtual,
        MaxLength: field.MaxLength > 0 ? field.MaxLength : null,
        Precision: field.Precision ?? null,
        Scale: field.Scale ?? null,
        RelatedEntityID: field.RelatedEntityID || null,
        RelatedEntityName: field.RelatedEntity || null,
        RelatedEntityFieldName: field.RelatedEntityFieldName || null,
        IsUnique: Boolean(field.IsUnique),
        ValueListType: normalizedValueListType,
        AllowedValues: allowedValues,
        Description: field.Description || null,
    };
}

function hasEntityFieldDefault(field: EntityFieldInfo): boolean {
    return (
        Boolean(field.HasDefaultValue) ||
        (typeof field.DefaultValue === 'string' && field.DefaultValue.trim().length > 0)
    );
}

function isIsaChildAutoGeneratedPrimaryKey(entity: EntityInfo, field: EntityFieldInfo): boolean {
    if (!entity.IsChildType || !entity.ParentID) {
        return false;
    }
    const parentChain = Array.isArray(entity.ParentChain) ? entity.ParentChain : [];
    if (field.RelatedEntityID) {
        const matchesParentOrAncestor =
            UUIDsEqual(field.RelatedEntityID, entity.ParentID) ||
            parentChain.some(ancestor => Boolean(ancestor?.ID) && UUIDsEqual(field.RelatedEntityID, ancestor.ID));
        if (!matchesParentOrAncestor) {
            return false;
        }
    } else if (parentChain.length === 0) {
        return false;
    }

    if (parentChain.length > 0) {
        let lookupFieldName = (field.RelatedEntityFieldName || field.Name).toLowerCase();
        let foundAnyParentPk = false;
        let lastAncestorPk: EntityFieldInfo | null = null;
        for (let idx = 0; idx < parentChain.length; idx++) {
            const ancestor = parentChain[idx];
            if (!ancestor || !Array.isArray(ancestor.Fields)) {
                break;
            }
            const ancestorPk = ancestor.Fields.find(f => f.Name.toLowerCase() === lookupFieldName);
            if (!ancestorPk) {
                break;
            }
            foundAnyParentPk = true;
            lastAncestorPk = ancestorPk;
            if (Boolean(ancestorPk.AutoIncrement) || hasEntityFieldDefault(ancestorPk)) {
                return true;
            }
            lookupFieldName = (ancestorPk.RelatedEntityFieldName || ancestorPk.Name).toLowerCase();
        }
        if (foundAnyParentPk && lastAncestorPk) {
            const rootTypeLower = lastAncestorPk.Type.trim().toLowerCase();
            const isRootExternalFkPk = Boolean(lastAncestorPk.RelatedEntityID || lastAncestorPk.RelatedEntity);
            return (rootTypeLower === 'uniqueidentifier' || rootTypeLower === 'uuid') && !isRootExternalFkPk;
        }
    }
    const fieldTypeLower = field.Type.trim().toLowerCase();
    return (
        Boolean(field.AutoIncrement) ||
        hasEntityFieldDefault(field) ||
        fieldTypeLower === 'uniqueidentifier' ||
        fieldTypeLower === 'uuid'
    );
}

function normalizeDescriptorValueListType(raw: string | null | undefined): 'None' | 'List' | 'ListOrUserEntry' | undefined {
    const trimmed = raw?.trim().toLowerCase();
    if (trimmed === 'list') return 'List';
    if (trimmed === 'listoruserentry') return 'ListOrUserEntry';
    if (trimmed === 'none') return 'None';
    return undefined;
}

/**
 * Validates whether a trimmed string is a canonical 36-character UUID using `@memberjunction/global`'s `IsValidUUID`.
 */
export function IsUuidString(value: string): boolean {
    return value.length === 36 && IsValidUUID(value);
}

const DISALLOWED_EMAIL_CHARS = new Set(['<', '>', ';', ',', '"', "'", '(', ')', '[', ']', '{', '}', '\\', ':', '/']);

/**
 * Validates whether a trimmed string resembles an email address using linear character checks.
 */
export function IsEmailString(value: string): boolean {
    const atIdx = value.indexOf('@');
    if (atIdx <= 0 || atIdx !== value.lastIndexOf('@') || atIdx >= value.length - 3) {
        return false;
    }
    for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        if (ch.charCodeAt(0) <= 32 || DISALLOWED_EMAIL_CHARS.has(ch)) {
            return false;
        }
    }
    const domain = value.slice(atIdx + 1);
    const dotIdx = domain.indexOf('.');
    return dotIdx > 0 && !domain.endsWith('.') && !domain.includes('..');
}

/**
 * Parses a numeric or currency-formatted string (e.g. '$1,234.50', '(45.00)', '-10.5') into a finite number.
 * Returns null when the input is not a valid numeric representation.
 */
export function ParseNumericString(raw: string): { Value: number; IsCurrency: boolean; IsInteger: boolean } | null {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        return null;
    }

    let s = trimmed;
    let negative = false;
    let hasSign = false;
    let isCurrency = false;

    if (s.startsWith('(') && s.endsWith(')') && s.length > 2) {
        negative = true;
        hasSign = true;
        s = s.slice(1, -1).trim();
    }
    if (s.startsWith('-') || s.startsWith('+')) {
        if (hasSign) {
            return null;
        }
        negative = s.startsWith('-');
        hasSign = true;
        s = s.slice(1).trim();
    }
    if (s.length > 0 && CURRENCY_SYMBOLS.has(s[0])) {
        isCurrency = true;
        s = s.slice(1).trim();
    }
    if (s.startsWith('-') || s.startsWith('+')) {
        if (hasSign) {
            return null;
        }
        negative = s.startsWith('-');
        hasSign = true;
        s = s.slice(1).trim();
    }
    if (s.length === 0) {
        return null;
    }

    const normalized = normalizeNumericToken(s);
    if (normalized === null) {
        return null;
    }

    const parsed = Number(normalized.Cleaned);
    if (!Number.isFinite(parsed)) {
        return null;
    }
    const finalValue = negative ? -parsed : parsed;
    const isInteger =
        !isCurrency &&
        !normalized.HasExponent &&
        !normalized.Cleaned.includes('.') &&
        Number.isInteger(finalValue);
    return { Value: finalValue, IsCurrency: isCurrency, IsInteger: isInteger };
}

/**
 * Checks whether a trimmed string represents a calendar date (YYYY-MM-DD or M/D/YYYY) without time.
 */
export function IsDateOnlyString(value: string): boolean {
    if (parseIsoDatePart(value) !== null && value.length === 10) {
        return true;
    }
    return parseSlashDatePart(value) !== null;
}

/**
 * Checks whether a trimmed string represents a date-time value (ISO-8601 or M/D/YYYY HH:MM...).
 */
export function IsDateTimeString(value: string): boolean {
    if (value.length < 13) {
        return false;
    }
    const sepIdx = value.indexOf('T') > 0 ? value.indexOf('T') : value.indexOf(' ');
    if (sepIdx < 8 || sepIdx >= value.length - 4) {
        return false;
    }
    const datePart = value.slice(0, sepIdx);
    const timePart = value.slice(sepIdx + 1).trim();
    const validDate = parseIsoDatePart(datePart) !== null || parseSlashDatePart(datePart) !== null;
    if (!validDate) {
        return false;
    }
    return isValidTimeComponent(timePart);
}

/**
 * Normalizes a valid flat-file date or datetime string (`YYYY-MM-DD`, `M/D/YYYY`, ISO, or 12-hour AM/PM)
 * into an unambiguous ISO-8601 string safe for both SQL Server and PostgreSQL regardless of session DateStyle.
 * Returns `null` when the string is not a recognized date/datetime.
 */
export function NormalizeFlatFileDateString(value: string, dateOnly: boolean): string | null {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        return null;
    }
    const pureDate = parseIsoDatePart(trimmed) ?? parseSlashDatePart(trimmed);
    if (pureDate && (trimmed.length === 10 || trimmed.includes('/'))) {
        if (parseIsoDatePart(trimmed) !== null && trimmed.length !== 10) {
            // Fall through to datetime handling
        } else {
            return formatIsoDate(pureDate);
        }
    }
    if (trimmed.length < 13) {
        return null;
    }
    const sepIdx = trimmed.indexOf('T') > 0 ? trimmed.indexOf('T') : trimmed.indexOf(' ');
    if (sepIdx < 8 || sepIdx >= trimmed.length - 4) {
        return null;
    }
    const datePart = trimmed.slice(0, sepIdx);
    const timePart = trimmed.slice(sepIdx + 1).trim();
    const parsedDate = parseIsoDatePart(datePart) ?? parseSlashDatePart(datePart);
    if (!parsedDate) {
        return null;
    }
    const parsedTime = parseTimeComponent(timePart);
    if (!parsedTime) {
        return null;
    }
    const isoDate = formatIsoDate(parsedDate);
    if (dateOnly) {
        return isoDate;
    }
    const hh = String(parsedTime.hour24).padStart(2, '0');
    const mi = String(parsedTime.minute).padStart(2, '0');
    const ss = String(parsedTime.second).padStart(2, '0');
    const frac = parsedTime.fraction ? `.${parsedTime.fraction}` : '';
    return `${isoDate}T${hh}:${mi}:${ss}${frac}${parsedTime.tzSuffix}`;
}

function formatIsoDate(parts: { year: number; month: number; day: number }): string {
    return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

/**
 * Checks whether a trimmed string is a recognized boolean literal.
 */
export function ParseBooleanString(value: string): boolean | null {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === 'yes') return true;
    if (lower === 'false' || lower === 'no') return false;
    return null;
}

// ─── Internal Helpers ────────────────────────────────────────────────

function computeFnv1a64Hex(input: string): string {
    let hash = FNV1A_64_OFFSET_BASIS;
    for (let i = 0; i < input.length; i++) {
        hash ^= BigInt(input.charCodeAt(i));
        hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
    }
    return hash.toString(16).padStart(16, '0');
}

function stripUtf8Bom(text: string): string {
    return text.length > 0 && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Detects the flat-file format ('xlsx', 'tsv', or 'csv') from a file name's extension. */
export function DetectFlatFileFormat(fileName: string): FlatFileFormat {
    const lower = fileName.trim().toLowerCase();
    if (lower.endsWith('.xlsx')) {
        return 'xlsx';
    }
    if (lower.endsWith('.tsv') || lower.endsWith('.tab')) {
        return 'tsv';
    }
    return 'csv';
}

function deriveSheetNameFromFileName(fileName: string): string {
    const lastSlash = Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\'));
    const base = lastSlash >= 0 ? fileName.slice(lastSlash + 1) : fileName;
    const dotIdx = base.lastIndexOf('.');
    const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
    return stem.trim().length > 0 ? stem.trim() : 'Sheet1';
}

function resolveDelimitedText(input: FlatFileParseInput): string {
    if (input.ContentText !== undefined) {
        return input.ContentText;
    }
    if (input.ContentBytes !== undefined) {
        return new TextDecoder('utf-8').decode(input.ContentBytes);
    }
    throw new Error(`Flat file '${input.FileName}' requires ContentText or ContentBytes.`);
}

const CANDIDATE_DELIMITER_SET = new Set<string>(CANDIDATE_DELIMITERS);

function detectDelimiter(text: string, fileName: string, ignoreExtension: boolean = false): string {
    if (!ignoreExtension) {
        const lowerName = fileName.trim().toLowerCase();
        if (lowerName.endsWith('.tsv') || lowerName.endsWith('.tab')) {
            return '\t';
        }
    }

    const sampleLines = extractInitialLogicalLines(text, MAX_DELIMITER_DETECT_LINES);
    if (sampleLines.length === 0) {
        return ',';
    }

    let bestDelimiter = ',';
    let bestScore = 0;
    for (const candidate of CANDIDATE_DELIMITERS) {
        const score = scoreDelimiterCandidate(sampleLines, candidate);
        if (score > bestScore) {
            bestScore = score;
            bestDelimiter = candidate;
        }
    }
    return bestDelimiter;
}

function extractInitialLogicalLines(text: string, maxLines: number): string[] {
    const lines: string[] = [];
    let current = '';
    let inQuotes = false;
    let atCellStart = true;

    for (let i = 0; i < text.length && lines.length < maxLines; i++) {
        const ch = text[i];
        if (inQuotes) {
            if (ch === '"' && text[i + 1] === '"') {
                current += '""';
                i++;
            } else if (ch === '"') {
                inQuotes = false;
                current += ch;
            } else {
                current += ch;
            }
            continue;
        }
        if (ch === '"' && atCellStart) {
            inQuotes = true;
            atCellStart = false;
            current += ch;
        } else if (ch === '\r' || ch === '\n') {
            if (ch === '\r' && text[i + 1] === '\n') {
                i++;
            }
            if (current.trim().length > 0) {
                lines.push(current);
            }
            current = '';
            atCellStart = true;
        } else {
            current += ch;
            atCellStart = CANDIDATE_DELIMITER_SET.has(ch);
        }
    }
    if (current.trim().length > 0 && lines.length < maxLines) {
        lines.push(current);
    }
    return lines;
}

function scoreDelimiterCandidate(lines: readonly string[], delimiter: string): number {
    const counts = lines.map(line => countDelimiterOutsideQuotes(line, delimiter));
    const headerCount = counts[0] ?? 0;
    if (headerCount === 0) {
        return 0;
    }
    let consistentLines = 0;
    for (const c of counts) {
        if (c === headerCount) {
            consistentLines++;
        }
    }
    // Weight header-line consistency heavily so pipe values inside a CSV cell (e.g. "a|b") do not win
    return consistentLines * 1000 + headerCount;
}

function countDelimiterOutsideQuotes(line: string, delimiter: string): number {
    let count = 0;
    let inQuotes = false;
    let atCellStart = true;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"' && line[i + 1] === '"') {
                i++;
            } else if (ch === '"') {
                inQuotes = false;
            }
        } else if (ch === '"' && atCellStart) {
            inQuotes = true;
            atCellStart = false;
        } else if (ch === delimiter) {
            count++;
            atCellStart = true;
        } else {
            atCellStart = false;
        }
    }
    return count;
}

function scanDelimitedMatrix(text: string, delimiter: string): string[][] {
    if (text.length === 0) {
        return [];
    }
    const rows: string[][] = [];
    let currentRow: string[] = [];
    let currentCell = '';
    let totalCells = 0;
    let inQuotes = false;
    let atCellStart = true;

    const pushCell = (cellValue: string): void => {
        if (currentRow.length >= MAX_DELIMITED_COLUMNS) {
            throw new Error(
                `Delimited file exceeds maximum allowed column count (${MAX_DELIMITED_COLUMNS.toLocaleString()}).`
            );
        }
        totalCells++;
        if (totalCells > MAX_DELIMITED_CELLS) {
            throw new Error(
                `Delimited file exceeds maximum allowed cell count (${MAX_DELIMITED_CELLS.toLocaleString()}).`
            );
        }
        currentRow.push(cellValue);
    };

    const pushRow = (): void => {
        if (rows.length >= MAX_DELIMITED_ROWS) {
            throw new Error(
                `Delimited file exceeds maximum allowed row count (${MAX_DELIMITED_ROWS.toLocaleString()}).`
            );
        }
        rows.push(currentRow);
    };

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inQuotes) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    currentCell += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                currentCell += ch;
            }
            continue;
        }

        if (ch === '"' && atCellStart) {
            inQuotes = true;
            atCellStart = false;
        } else if (ch === delimiter) {
            pushCell(currentCell);
            currentCell = '';
            atCellStart = true;
        } else if (ch === '\r' || ch === '\n') {
            if (ch === '\r' && text[i + 1] === '\n') {
                i++;
            }
            pushCell(currentCell);
            pushRow();
            currentRow = [];
            currentCell = '';
            atCellStart = true;
        } else {
            currentCell += ch;
            atCellStart = false;
        }
    }

    if (inQuotes) {
        throw new Error(
            'Malformed delimited file: unterminated quoted field (missing closing double-quote before end of file).'
        );
    }

    if (!atCellStart || currentRow.length > 0) {
        pushCell(currentCell);
        pushRow();
    }

    return trimTrailingEmptyMatrixRows(rows);
}

function trimTrailingEmptyMatrixRows(rows: string[][]): string[][] {
    let end = rows.length;
    while (end > 0 && isMatrixRowEmpty(rows[end - 1])) {
        end--;
    }
    return end === rows.length ? rows : rows.slice(0, end);
}

function isMatrixRowEmpty(row: readonly string[]): boolean {
    return row.every(cell => cell.trim().length === 0);
}

function isAnyCellRowEmpty(row: readonly FlatFileCellValue[]): boolean {
    return row.every(cell => cell === null || cell === undefined || (typeof cell === 'string' && cell.trim().length === 0));
}

function buildParsedSheetFromMatrix(
    matrix: readonly (readonly FlatFileCellValue[])[],
    fileName: string,
    sheetName: string,
    format: FlatFileFormat,
    hasHeaderRow: boolean
): FlatFileParsedSheet {
    let firstNonEmptyIdx = 0;
    while (firstNonEmptyIdx < matrix.length && isAnyCellRowEmpty(matrix[firstNonEmptyIdx])) {
        firstNonEmptyIdx++;
    }

    if (firstNonEmptyIdx >= matrix.length) {
        return {
            SheetName: sheetName,
            FileName: fileName,
            Format: format,
            Headers: [],
            Rows: [],
            Columns: [],
            RowCount: 0,
            RowSourceNumbers: [],
            HasHeaderRow: hasHeaderRow,
            Fingerprint: ComputeLayoutFingerprint([], sheetName),
        };
    }

    const effectiveMatrix = firstNonEmptyIdx > 0 ? matrix.slice(firstNonEmptyIdx) : matrix;
    const firstRowNumber = firstNonEmptyIdx + 1;

    let maxCols = 0;
    for (const row of effectiveMatrix) {
        if (row.length > maxCols) {
            maxCols = row.length;
        }
    }

    const dataStartIdx = hasHeaderRow ? 1 : 0;
    const materializedDataRows = Math.max(0, effectiveMatrix.length - dataStartIdx);
    if (materializedDataRows * maxCols > MAX_DELIMITED_CELLS) {
        throw new Error(
            `Delimited file '${fileName}' dense grid (${materializedDataRows} rows x ${maxCols} columns = ${materializedDataRows * maxCols} cells) exceeds maximum allowed cells (${MAX_DELIMITED_CELLS}).`
        );
    }

    const rawHeaders: string[] = hasHeaderRow
        ? buildRawHeaderArray(effectiveMatrix[0], maxCols)
        : Array.from({ length: maxCols }, (_v, idx) => `Column_${idx + 1}`);
    const headers = disambiguateHeaders(rawHeaders);

    const rows: FlatFileRow[] = [];
    const rowSourceNumbers: number[] = [];
    for (let r = dataStartIdx; r < effectiveMatrix.length; r++) {
        const sourceRow = effectiveMatrix[r];
        const rowObj: FlatFileRow = {};
        let hasAnyValue = false;
        for (let c = 0; c < headers.length; c++) {
            const rawVal = c < sourceRow.length ? sourceRow[c] : null;
            const normalizedVal = normalizeCellValue(rawVal);
            if (normalizedVal !== null && !(typeof normalizedVal === 'string' && normalizedVal.trim().length === 0)) {
                hasAnyValue = true;
            }
            const headerName = headers[c];
            if (headerName === '__proto__') {
                Object.defineProperty(rowObj, headerName, {
                    value: normalizedVal,
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
            } else {
                rowObj[headerName] = normalizedVal;
            }
        }
        if (hasAnyValue) {
            rows.push(rowObj);
            rowSourceNumbers.push(firstRowNumber + r);
        }
    }

    const columns = ProfileColumns(headers, rows);
    const fingerprint = ComputeLayoutFingerprint(headers, sheetName);

    return {
        SheetName: sheetName,
        FileName: fileName,
        Format: format,
        Headers: headers,
        Rows: rows,
        Columns: columns,
        RowCount: rows.length,
        RowSourceNumbers: rowSourceNumbers,
        HasHeaderRow: hasHeaderRow,
        Fingerprint: fingerprint,
    };
}

function buildRawHeaderArray(headerRow: readonly FlatFileCellValue[], totalCols: number): string[] {
    const out: string[] = [];
    for (let c = 0; c < totalCols; c++) {
        const val = c < headerRow.length ? headerRow[c] : null;
        const text = val === null || val === undefined ? '' : String(val).trim();
        out.push(text.length > 0 ? text : `Column_${c + 1}`);
    }
    return out;
}

function disambiguateHeaders(rawHeaders: readonly string[]): string[] {
    const seenCounts = new Map<string, number>();
    const result: string[] = [];

    for (const header of rawHeaders) {
        const key = header.toLowerCase();
        const prior = seenCounts.get(key) ?? 0;
        if (prior === 0) {
            seenCounts.set(key, 1);
            result.push(header);
        } else {
            let suffix = prior + 1;
            let candidate = `${header}_${suffix}`;
            while (seenCounts.has(candidate.toLowerCase())) {
                suffix++;
                candidate = `${header}_${suffix}`;
            }
            seenCounts.set(key, suffix);
            seenCounts.set(candidate.toLowerCase(), 1);
            result.push(candidate);
        }
    }
    return result;
}

function normalizeCellValue(val: FlatFileCellValue | undefined): FlatFileCellValue {
    if (val === undefined || val === null) {
        return null;
    }
    if (typeof val === 'string') {
        return val.length === 0 ? null : val;
    }
    return val;
}

interface WorksheetParseDiagnostics {
    ExcelErrorCells: string[];
    UncachedFormulaCells: string[];
}

/** Maximum number of sample cell addresses listed in each worksheet parse warning. */
const MAX_PARSE_WARNING_CELL_SAMPLES = 5;

/** Standard Excel formula/cell error literal tokens that must not be silently imported as business strings. */
const EXCEL_ERROR_TOKENS = new Set<string>([
    '#NULL!',
    '#DIV/0!',
    '#VALUE!',
    '#REF!',
    '#NAME?',
    '#NUM!',
    '#N/A',
    '#GETTING_DATA',
    '#SPILL!',
    '#CALC!',
]);

function convertWorksheetToParsedSheet(
    worksheet: WorksheetSpec,
    fileName: string,
    hasHeaderRow: boolean,
    use1904DateSystem: boolean = false
): FlatFileParsedSheet {
    const cellCoords: Array<{ row: number; col: number; value: FlatFileCellValue }> = [];
    const diagnostics: WorksheetParseDiagnostics = {
        ExcelErrorCells: [],
        UncachedFormulaCells: [],
    };
    let maxRow = 0;
    let maxCol = 0;

    for (const [key, cell] of Object.entries(worksheet.Cells)) {
        const address = cell.Address || key;
        const value = extractSpreadsheetCellValue(cell, use1904DateSystem, address, diagnostics);
        if (value === null || (typeof value === 'string' && value.trim().length === 0)) {
            continue;
        }
        const parsed = ParseCellAddress(address);
        if (!parsed) {
            continue;
        }
        if (parsed.row > maxRow) maxRow = parsed.row;
        if (parsed.col > maxCol) maxCol = parsed.col;
        cellCoords.push({ row: parsed.row, col: parsed.col, value });
    }

    const parseWarnings = buildWorksheetParseWarnings(worksheet.Name, diagnostics);

    if (maxRow === 0 || maxCol === 0) {
        const emptySheet = buildParsedSheetFromMatrix([], fileName, worksheet.Name, 'xlsx', hasHeaderRow);
        if (parseWarnings.length > 0) {
            emptySheet.ParseWarnings = parseWarnings;
        }
        return emptySheet;
    }

    if (maxRow * maxCol > MAX_XLSX_GRID_CELLS) {
        throw new Error(
            `Worksheet '${worksheet.Name}' in '${fileName}' spans ${maxRow}x${maxCol} cells, ` +
            `exceeding the safe in-memory grid limit (${MAX_XLSX_GRID_CELLS}). Remove stray formatting/cells far outside the data table.`
        );
    }

    const matrix: FlatFileCellValue[][] = Array.from({ length: maxRow }, () =>
        Array.from<FlatFileCellValue>({ length: maxCol }).fill(null)
    );
    for (const entry of cellCoords) {
        matrix[entry.row - 1][entry.col - 1] = entry.value;
    }

    let trimmedEnd = matrix.length;
    while (trimmedEnd > 1 && matrix[trimmedEnd - 1].every(v => v === null)) {
        trimmedEnd--;
    }

    const sheet = buildParsedSheetFromMatrix(
        matrix.slice(0, trimmedEnd),
        fileName,
        worksheet.Name,
        'xlsx',
        hasHeaderRow
    );
    if (parseWarnings.length > 0) {
        sheet.ParseWarnings = parseWarnings;
    }
    return sheet;
}

function buildWorksheetParseWarnings(
    sheetName: string,
    diagnostics: WorksheetParseDiagnostics
): string[] {
    const warnings: string[] = [];
    if (diagnostics.ExcelErrorCells.length > 0) {
        const samples = diagnostics.ExcelErrorCells.slice(0, MAX_PARSE_WARNING_CELL_SAMPLES).join(', ');
        const suffix = diagnostics.ExcelErrorCells.length > MAX_PARSE_WARNING_CELL_SAMPLES ? ', ...' : '';
        warnings.push(
            `Worksheet '${sheetName}' contains ${diagnostics.ExcelErrorCells.length} Excel error cell(s) (${samples}${suffix}); coerced to null to avoid importing error tokens.`
        );
    }
    if (diagnostics.UncachedFormulaCells.length > 0) {
        const samples = diagnostics.UncachedFormulaCells.slice(0, MAX_PARSE_WARNING_CELL_SAMPLES).join(', ');
        const suffix = diagnostics.UncachedFormulaCells.length > MAX_PARSE_WARNING_CELL_SAMPLES ? ', ...' : '';
        warnings.push(
            `Worksheet '${sheetName}' contains ${diagnostics.UncachedFormulaCells.length} formula cell(s) with no cached result (${samples}${suffix}); treated as null. Recalculate and re-save in Excel if values are required.`
        );
    }
    return warnings;
}

/** Maximum Excel 1900-system serial date (9999-12-31). */
const MAX_EXCEL_DATE_SERIAL = 2_958_465;

/** Maximum workbook.xml bytes inspected when checking for the Excel 1904 date system flag. */
const MAX_WORKBOOK_XML_BYTES = 1_048_576;

function extractSpreadsheetCellValue(
    cell: SpreadsheetCellSpec,
    use1904DateSystem: boolean,
    address: string,
    diagnostics: WorksheetParseDiagnostics
): FlatFileCellValue {
    const hasFormula = typeof cell.Formula === 'string' && cell.Formula.trim().length > 0;
    if (
        hasFormula &&
        (cell.ComputedValue === undefined || cell.ComputedValue === null) &&
        (cell.RawValue === undefined || cell.RawValue === null)
    ) {
        diagnostics.UncachedFormulaCells.push(address);
        return null;
    }

    const chosen =
        hasFormula && cell.ComputedValue !== undefined && cell.ComputedValue !== null
            ? cell.ComputedValue
            : cell.RawValue;

    if (typeof chosen === 'string' && EXCEL_ERROR_TOKENS.has(chosen.trim().toUpperCase())) {
        diagnostics.ExcelErrorCells.push(`${address}=${chosen.trim()}`);
        return null;
    }

    if (
        typeof chosen === 'number' &&
        Number.isFinite(chosen) &&
        chosen >= 0 &&
        chosen <= MAX_EXCEL_DATE_SERIAL &&
        (cell.Style?.FormatType === 'date' || cell.Style?.FormatType === 'datetime')
    ) {
        const converted = convertExcelSerialToIso(chosen, cell.Style.FormatType, use1904DateSystem);
        if (converted !== null) {
            return converted;
        }
        // In Excel's 1900 system, serial < 1 formatted as a date is the fictitious 1900-01-00 (often a zero/time-only cell).
        if (!use1904DateSystem && cell.Style.FormatType === 'date' && chosen < 1) {
            return null;
        }
    }
    return normalizeCellValue(chosen);
}

/**
 * Converts an Excel serial date/datetime number (1900 or 1904 date system) into an ISO-8601 string
 * preserving full second precision for datetime cells and keeping date-only cells anchored
 * to their whole-day value (never rolling forward at 23:59:59.999).
 */
function convertExcelSerialToIso(
    serial: number,
    formatType: 'date' | 'datetime',
    use1904DateSystem: boolean = false
): string | null {
    if (!Number.isFinite(serial) || serial < 0 || serial > MAX_EXCEL_DATE_SERIAL) {
        return null;
    }
    const wholeDays = Math.floor(serial);
    // In Excel's 1900 date system, serial 0 represents the fictitious 1900-01-00; reject for date-only cells.
    if (!use1904DateSystem && formatType === 'date' && wholeDays < 1) {
        return null;
    }
    const epochMs = use1904DateSystem
        ? Date.UTC(1904, 0, 1)
        : wholeDays < 60
          ? Date.UTC(1899, 11, 31)
          : Date.UTC(1899, 11, 30);
    const totalMs =
        formatType === 'date'
            ? epochMs + wholeDays * 86_400_000
            : epochMs + wholeDays * 86_400_000 + Math.round((serial - wholeDays) * 86_400_000);
    const dt = new Date(totalMs);
    if (!Number.isFinite(dt.getTime())) {
        return null;
    }
    const yyyy = String(dt.getUTCFullYear()).padStart(4, '0');
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    if (formatType === 'date') {
        return `${yyyy}-${mm}-${dd}`;
    }
    const hh = String(dt.getUTCHours()).padStart(2, '0');
    const mi = String(dt.getUTCMinutes()).padStart(2, '0');
    const ss = String(dt.getUTCSeconds()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}`;
}

interface ZipEntrySlice {
    Method: number;
    CompressedData: Uint8Array;
}

function readUint64AsSafeNumber(view: DataView, offset: number): number | null {
    if (offset + 8 > view.byteLength) {
        return null;
    }
    const low = view.getUint32(offset, true);
    const high = view.getUint32(offset + 4, true);
    // Reject values exceeding Number.MAX_SAFE_INTEGER (2^53 - 1).
    if (high > 0x001fffff) {
        return null;
    }
    return high * 0x100000000 + low;
}

function parseZip64ExtraFields(
    view: DataView,
    extraStart: number,
    extraEnd: number,
    needsUncomp: boolean,
    needsComp: boolean,
    needsOffset: boolean
): { UncompSize?: number; CompSize?: number; LocalHeaderOffset?: number } | null {
    let cursor = extraStart;
    while (cursor + 4 <= extraEnd) {
        const headerId = view.getUint16(cursor, true);
        const dataSize = view.getUint16(cursor + 2, true);
        const dataStart = cursor + 4;
        const dataEnd = dataStart + dataSize;
        if (dataEnd > extraEnd) {
            return null;
        }
        if (headerId === 0x0001) {
            let pos = dataStart;
            const out: { UncompSize?: number; CompSize?: number; LocalHeaderOffset?: number } = {};
            if (needsUncomp) {
                if (pos + 8 > dataEnd) return null;
                const val = readUint64AsSafeNumber(view, pos);
                if (val === null) return null;
                out.UncompSize = val;
                pos += 8;
            }
            if (needsComp) {
                if (pos + 8 > dataEnd) return null;
                const val = readUint64AsSafeNumber(view, pos);
                if (val === null) return null;
                out.CompSize = val;
                pos += 8;
            }
            if (needsOffset) {
                if (pos + 8 > dataEnd) return null;
                const val = readUint64AsSafeNumber(view, pos);
                if (val === null) return null;
                out.LocalHeaderOffset = val;
            }
            return out;
        }
        cursor = dataEnd;
    }
    return null;
}

function findWorkbookXmlZipEntry(zipBytes: Uint8Array): ZipEntrySlice | null {
    if (zipBytes.byteLength < 22) {
        return null;
    }
    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    let eocdOffset = -1;
    const minOffset = Math.max(0, zipBytes.byteLength - 65_557);
    for (let i = zipBytes.byteLength - 22; i >= minOffset; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
            const commentLen = view.getUint16(i + 20, true);
            if (i + 22 + commentLen === zipBytes.byteLength) {
                eocdOffset = i;
                break;
            }
        }
    }
    if (eocdOffset < 0) {
        return null;
    }
    let totalEntries = view.getUint16(eocdOffset + 10, true);
    let cdOffset = view.getUint32(eocdOffset + 16, true);
    if (totalEntries === 0xffff || cdOffset === 0xffffffff) {
        const locatorOffset = eocdOffset - 20;
        if (locatorOffset < 0 || view.getUint32(locatorOffset, true) !== 0x07064b50) {
            return null;
        }
        const zip64EocdOffset = readUint64AsSafeNumber(view, locatorOffset + 8);
        if (
            zip64EocdOffset === null ||
            zip64EocdOffset + 56 > zipBytes.byteLength ||
            view.getUint32(zip64EocdOffset, true) !== 0x06064b50
        ) {
            return null;
        }
        const z64Entries = readUint64AsSafeNumber(view, zip64EocdOffset + 32);
        const z64CdOffset = readUint64AsSafeNumber(view, zip64EocdOffset + 48);
        if (z64Entries === null || z64CdOffset === null) {
            return null;
        }
        totalEntries = z64Entries;
        cdOffset = z64CdOffset;
    }
    const maxPlausibleEntries = Math.floor(zipBytes.byteLength / 46);
    if (totalEntries > maxPlausibleEntries) {
        return null;
    }
    const decoder = new TextDecoder('utf-8');

    for (let e = 0; e < totalEntries; e++) {
        if (cdOffset + 46 > zipBytes.byteLength || view.getUint32(cdOffset, true) !== 0x02014b50) {
            return null;
        }
        const method = view.getUint16(cdOffset + 10, true);
        let compSize = view.getUint32(cdOffset + 20, true);
        let uncompSize = view.getUint32(cdOffset + 24, true);
        const nameLen = view.getUint16(cdOffset + 28, true);
        const extraLen = view.getUint16(cdOffset + 30, true);
        const commentLen = view.getUint16(cdOffset + 32, true);
        let localHeaderOffset = view.getUint32(cdOffset + 42, true);
        const extraStart = cdOffset + 46 + nameLen;
        const extraEnd = extraStart + extraLen;
        if (extraEnd + commentLen > zipBytes.byteLength) {
            return null;
        }
        const entryName = decoder.decode(zipBytes.subarray(cdOffset + 46, extraStart)).toLowerCase();
        if (entryName === 'xl/workbook.xml') {
            const needsUncomp = uncompSize === 0xffffffff;
            const needsComp = compSize === 0xffffffff;
            const needsOffset = localHeaderOffset === 0xffffffff;
            if (needsUncomp || needsComp || needsOffset) {
                const z64 = parseZip64ExtraFields(view, extraStart, extraEnd, needsUncomp, needsComp, needsOffset);
                if (!z64) {
                    return null;
                }
                if (needsUncomp) uncompSize = z64.UncompSize!;
                if (needsComp) compSize = z64.CompSize!;
                if (needsOffset) localHeaderOffset = z64.LocalHeaderOffset!;
            }
            if (uncompSize > MAX_WORKBOOK_XML_BYTES || compSize > MAX_WORKBOOK_XML_BYTES) {
                return null;
            }
            if (localHeaderOffset + 30 > zipBytes.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
                return null;
            }
            const localNameLen = view.getUint16(localHeaderOffset + 26, true);
            const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
            const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
            if (dataStart + compSize > zipBytes.byteLength) {
                return null;
            }
            return {
                Method: method,
                CompressedData: zipBytes.subarray(dataStart, dataStart + compSize),
            };
        }
        cdOffset = extraEnd + commentLen;
    }
    return null;
}

function stripXmlCommentsAndCdata(xml: string): string {
    let out = '';
    let cursor = 0;
    while (cursor < xml.length) {
        const commentStart = xml.indexOf('<!--', cursor);
        const cdataStart = xml.indexOf('<![CDATA[', cursor);
        const piStart = xml.indexOf('<?', cursor);
        const nextComment = commentStart >= 0 ? commentStart : Number.POSITIVE_INFINITY;
        const nextCdata = cdataStart >= 0 ? cdataStart : Number.POSITIVE_INFINITY;
        const nextPi = piStart >= 0 ? piStart : Number.POSITIVE_INFINITY;
        const earliest = Math.min(nextComment, nextCdata, nextPi);
        if (!Number.isFinite(earliest)) {
            out += xml.slice(cursor);
            break;
        }
        if (earliest === nextComment) {
            out += xml.slice(cursor, commentStart);
            const commentEnd = xml.indexOf('-->', commentStart + 4);
            if (commentEnd < 0) {
                break;
            }
            cursor = commentEnd + 3;
        } else if (earliest === nextCdata) {
            out += xml.slice(cursor, cdataStart);
            const cdataEnd = xml.indexOf(']]>', cdataStart + 9);
            if (cdataEnd < 0) {
                break;
            }
            cursor = cdataEnd + 3;
        } else {
            out += xml.slice(cursor, piStart);
            const piEnd = xml.indexOf('?>', piStart + 2);
            if (piEnd < 0) {
                break;
            }
            cursor = piEnd + 2;
        }
    }
    return out;
}

function isXmlWhitespaceChar(ch: string): boolean {
    return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function tagHasTruthyDate1904Attribute(attrs: string): boolean {
    let i = 0;
    while (i < attrs.length) {
        while (i < attrs.length && (isXmlWhitespaceChar(attrs[i]) || attrs[i] === '/')) {
            i++;
        }
        if (i >= attrs.length) {
            break;
        }
        const nameStart = i;
        while (i < attrs.length && !isXmlWhitespaceChar(attrs[i]) && attrs[i] !== '=' && attrs[i] !== '/') {
            i++;
        }
        const attrName = attrs.slice(nameStart, i);
        while (i < attrs.length && isXmlWhitespaceChar(attrs[i])) {
            i++;
        }
        if (i >= attrs.length || attrs[i] !== '=') {
            continue;
        }
        i++; // consume '='
        while (i < attrs.length && isXmlWhitespaceChar(attrs[i])) {
            i++;
        }
        if (i >= attrs.length) {
            break;
        }
        const quote = attrs[i];
        if (quote !== '"' && quote !== "'") {
            while (i < attrs.length && !isXmlWhitespaceChar(attrs[i])) {
                i++;
            }
            continue;
        }
        const valStart = i + 1;
        const valEnd = attrs.indexOf(quote, valStart);
        if (valEnd < 0) {
            break;
        }
        const attrValue = attrs.slice(valStart, valEnd).trim().toLowerCase();
        if (attrName.toLowerCase() === 'date1904' && (attrValue === '1' || attrValue === 'true')) {
            return true;
        }
        i = valEnd + 1;
    }
    return false;
}

function workbookXmlHasDate1904(xml: string): boolean {
    const cleaned = stripXmlCommentsAndCdata(xml);
    let i = 0;
    while (i < cleaned.length) {
        const openIdx = cleaned.indexOf('<', i);
        if (openIdx < 0) {
            return false;
        }
        let j = openIdx + 1;
        let quote: string | null = null;
        while (j < cleaned.length) {
            const ch = cleaned[j];
            if (quote !== null) {
                if (ch === quote) {
                    quote = null;
                }
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                break;
            }
            j++;
        }
        if (j >= cleaned.length) {
            return false;
        }
        const tagBody = cleaned.slice(openIdx + 1, j).trim();
        i = j + 1;
        if (tagBody.length === 0 || tagBody[0] === '/' || tagBody[0] === '!' || tagBody[0] === '?') {
            continue;
        }
        let nameEnd = 0;
        while (nameEnd < tagBody.length && !isXmlWhitespaceChar(tagBody[nameEnd]) && tagBody[nameEnd] !== '/') {
            nameEnd++;
        }
        const rawTagName = tagBody.slice(0, nameEnd);
        const colonIdx = rawTagName.indexOf(':');
        const localName = (colonIdx >= 0 ? rawTagName.slice(colonIdx + 1) : rawTagName).toLowerCase();
        if (localName === 'workbookpr' && tagHasTruthyDate1904Attribute(tagBody.slice(nameEnd))) {
            return true;
        }
    }
    return false;
}

/**
 * Synchronously inspects an uncompressed (`Method === 0`) `xl/workbook.xml` ZIP entry for Excel's
 * 1904 date system (`date1904="1"` / `"true"`). Returns `false` for deflated (`Method === 8`) entries,
 * which are standard in Excel/openpyxl/ExcelJS files — callers that parse real `.xlsx` uploads should
 * use {@link ParseFlatFileInputAsync} or {@link ParseXlsxBytesAsync} for full async deflation parity.
 */
export function DetectXlsxDate1904Sync(bytes: Uint8Array): boolean {
    const entry = findWorkbookXmlZipEntry(bytes);
    if (!entry || entry.Method !== 0) {
        return false;
    }
    return workbookXmlHasDate1904(new TextDecoder('utf-8').decode(entry.CompressedData));
}

interface WebStreamDecompressor {
    readable: {
        getReader(): {
            read(): Promise<{ done: boolean; value?: Uint8Array }>;
            cancel(): Promise<void>;
        };
    };
    writable: {
        getWriter(): {
            write(chunk: Uint8Array): Promise<void>;
            close(): Promise<void>;
        };
    };
}

async function detectXlsxDate1904Async(bytes: Uint8Array): Promise<boolean> {
    const entry = findWorkbookXmlZipEntry(bytes);
    if (!entry) {
        return false;
    }
    if (entry.Method === 0) {
        return workbookXmlHasDate1904(new TextDecoder('utf-8').decode(entry.CompressedData));
    }
    if (entry.Method !== 8) {
        return false;
    }
    const ctor = (globalThis as { DecompressionStream?: new (format: string) => WebStreamDecompressor }).DecompressionStream;
    if (typeof ctor !== 'function') {
        return false;
    }
    try {
        const ds = new ctor('deflate-raw');
        const writer = ds.writable.getWriter();
        const writePromise = writer.write(entry.CompressedData).then(() => writer.close());
        // Attach catch handler immediately so early reader.cancel() or corrupt deflate streams cannot cause an unhandled rejection.
        writePromise.catch(() => undefined);
        const reader = ds.readable.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
            const next = await reader.read();
            if (next.done) break;
            if (next.value) {
                total += next.value.byteLength;
                if (total > MAX_WORKBOOK_XML_BYTES) {
                    await reader.cancel();
                    return false;
                }
                chunks.push(next.value);
            }
        }
        await writePromise;
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return workbookXmlHasDate1904(new TextDecoder('utf-8').decode(merged));
    } catch {
        return false;
    }
}

function profileSingleColumn(
    header: string,
    index: number,
    rows: ReadonlyArray<FlatFileRow>
): FlatFileColumnProfile {
    let nullCount = 0;
    let nonNullCount = 0;
    let maxLength = 0;
    const distinctValues = new Set<string>();
    const samples: string[] = [];
    let inferredType: FlatFileColumnDataType | null = null;

    for (const row of rows) {
        const val = Object.prototype.hasOwnProperty.call(row, header) ? row[header] : null;
        if (val === null || val === undefined || (typeof val === 'string' && val.trim().length === 0)) {
            nullCount++;
            continue;
        }

        nonNullCount++;
        const asText = String(val);
        if (asText.length > maxLength) {
            maxLength = asText.length;
        }
        if (!distinctValues.has(asText)) {
            distinctValues.add(asText);
            if (samples.length < MAX_PROFILE_SAMPLES) {
                samples.push(asText);
            }
        }
        const cellType = classifyCellType(val);
        inferredType = mergeInferredTypes(inferredType, cellType);
    }

    return {
        Name: header,
        NormalizedName: NormalizeColumnName(header),
        Index: index,
        InferredType: inferredType ?? 'string',
        NullCount: nullCount,
        NonNullCount: nonNullCount,
        DistinctCount: distinctValues.size,
        SampleValues: samples,
        MaxLength: maxLength,
    };
}

function classifyCellType(value: string | number | boolean): FlatFileColumnDataType {
    if (typeof value === 'boolean') {
        return 'boolean';
    }
    if (typeof value === 'number') {
        return Number.isInteger(value) ? 'integer' : 'number';
    }

    const trimmed = value.trim();
    if (IsUuidString(trimmed)) {
        return 'uuid';
    }
    if (IsEmailString(trimmed)) {
        return 'email';
    }
    if (ParseBooleanString(trimmed) !== null) {
        return 'boolean';
    }
    if (IsDateOnlyString(trimmed)) {
        return 'date';
    }
    if (IsDateTimeString(trimmed)) {
        return 'datetime';
    }
    const numeric = ParseNumericString(trimmed);
    if (numeric !== null) {
        if (numeric.IsCurrency) return 'currency';
        return numeric.IsInteger ? 'integer' : 'number';
    }
    return 'string';
}

function mergeInferredTypes(
    current: FlatFileColumnDataType | null,
    next: FlatFileColumnDataType
): FlatFileColumnDataType {
    if (current === null || current === next) {
        return next;
    }
    if (current === 'string' || next === 'string') {
        return 'string';
    }
    if ((current === 'integer' && next === 'number') || (current === 'number' && next === 'integer')) {
        return 'number';
    }
    if (
        (current === 'currency' && (next === 'number' || next === 'integer')) ||
        (next === 'currency' && (current === 'number' || current === 'integer'))
    ) {
        return 'currency';
    }
    if ((current === 'date' && next === 'datetime') || (current === 'datetime' && next === 'date')) {
        return 'datetime';
    }
    return 'string';
}

function normalizeNumericToken(raw: string): { Cleaned: string; HasExponent: boolean } | null {
    const expIdx = findExponentSeparatorIndex(raw);
    if (expIdx !== -1) {
        if (raw.includes(',')) {
            return null;
        }
        const mantissaRaw = raw.slice(0, expIdx);
        const expRaw = raw.slice(expIdx + 1);
        if (mantissaRaw.length === 0 || expRaw.length === 0) {
            return null;
        }
        const cleanedMantissa = stripValidThousandsCommas(mantissaRaw);
        if (cleanedMantissa === null) {
            return null;
        }
        let expDigits = expRaw;
        if (expDigits.startsWith('+') || expDigits.startsWith('-')) {
            expDigits = expDigits.slice(1);
        }
        if (expDigits.length === 0 || !areAllAsciiDigits(expDigits)) {
            return null;
        }
        return { Cleaned: `${cleanedMantissa}e${expRaw}`, HasExponent: true };
    }

    const cleaned = stripValidThousandsCommas(raw);
    if (cleaned === null) {
        return null;
    }
    return { Cleaned: cleaned, HasExponent: false };
}

function findExponentSeparatorIndex(raw: string): number {
    let found = -1;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === 'e' || ch === 'E') {
            if (found !== -1) {
                return -1;
            }
            found = i;
        }
    }
    return found;
}

function stripValidThousandsCommas(raw: string): string | null {
    const dotIdx = raw.indexOf('.');
    if (dotIdx !== -1 && raw.indexOf('.', dotIdx + 1) !== -1) {
        return null;
    }
    const intPart = dotIdx === -1 ? raw : raw.slice(0, dotIdx);
    const fracPart = dotIdx === -1 ? '' : raw.slice(dotIdx + 1);

    if (fracPart.includes(',') || !areAllAsciiDigits(fracPart)) {
        return null;
    }
    if (dotIdx !== -1 && intPart.length === 0 && fracPart.length === 0) {
        return null;
    }

    let normalizedInt = intPart;
    if (intPart.includes(',')) {
        const groups = intPart.split(',');
        if (groups.length < 2) {
            return null;
        }
        if (groups[0].length < 1 || groups[0].length > 3 || !areAllAsciiDigits(groups[0])) {
            return null;
        }
        for (let i = 1; i < groups.length; i++) {
            if (groups[i].length !== 3 || !areAllAsciiDigits(groups[i])) {
                return null;
            }
        }
        normalizedInt = groups.join('');
    } else if (!areAllAsciiDigits(intPart)) {
        return null;
    }

    if (normalizedInt.length === 0 && fracPart.length === 0) {
        return null;
    }
    return dotIdx === -1 ? normalizedInt : `${normalizedInt}.${fracPart}`;
}

function areAllAsciiDigits(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code < 48 || code > 57) {
            return false;
        }
    }
    return true;
}

function isRealCalendarDate(year: number, month: number, day: number): boolean {
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) {
        return false;
    }
    // Use setUTCFullYear rather than Date.UTC(year, ...) so years 0001..0099 are not shifted to 1901..1999.
    const check = new Date(0);
    check.setUTCFullYear(year, month - 1, day);
    return (
        check.getUTCFullYear() === year &&
        check.getUTCMonth() === month - 1 &&
        check.getUTCDate() === day
    );
}

function parseIsoDatePart(value: string): { year: number; month: number; day: number } | null {
    if (value.length !== 10 || value[4] !== '-' || value[7] !== '-') {
        return null;
    }
    const year = parseStrictPositiveInt(value.slice(0, 4));
    const month = parseStrictPositiveInt(value.slice(5, 7));
    const day = parseStrictPositiveInt(value.slice(8, 10));
    if (year === null || month === null || day === null) {
        return null;
    }
    if (!isRealCalendarDate(year, month, day)) {
        return null;
    }
    return { year, month, day };
}

function parseSlashDatePart(value: string): { year: number; month: number; day: number } | null {
    const firstSlash = value.indexOf('/');
    if (firstSlash < 1 || firstSlash > 2) return null;
    const secondSlash = value.indexOf('/', firstSlash + 1);
    if (secondSlash < firstSlash + 2 || secondSlash > firstSlash + 3) return null;
    if (value.indexOf('/', secondSlash + 1) !== -1) return null;

    const month = parseStrictPositiveInt(value.slice(0, firstSlash));
    const day = parseStrictPositiveInt(value.slice(firstSlash + 1, secondSlash));
    const yearStr = value.slice(secondSlash + 1);
    if (yearStr.length !== 4) return null;
    const year = parseStrictPositiveInt(yearStr);
    if (year === null || month === null || day === null) return null;
    if (!isRealCalendarDate(year, month, day)) return null;
    return { year, month, day };
}

function isValidTimeComponent(timePart: string): boolean {
    return parseTimeComponent(timePart) !== null;
}

function parseTimeComponent(
    timePart: string
): { hour24: number; minute: number; second: number; fraction: string; tzSuffix: string } | null {
    if (timePart.length < 4) return null;
    const colonIdx = timePart.indexOf(':');
    if (colonIdx < 1 || colonIdx > 2) return null;
    const hour = parseStrictPositiveInt(timePart.slice(0, colonIdx));
    if (hour === null || hour > 23) return null;
    const minStr = timePart.slice(colonIdx + 1, colonIdx + 3);
    if (minStr.length !== 2) return null;
    const minute = parseStrictPositiveInt(minStr);
    if (minute === null || minute > 59) return null;

    let pos = colonIdx + 3;
    let second = 0;
    let fraction = '';
    if (pos < timePart.length && timePart[pos] === ':') {
        pos++;
        const secStr = timePart.slice(pos, pos + 2);
        if (secStr.length !== 2) return null;
        const parsedSec = parseStrictPositiveInt(secStr);
        if (parsedSec === null || parsedSec > 59) return null;
        second = parsedSec;
        pos += 2;
        if (pos < timePart.length && timePart[pos] === '.') {
            pos++;
            const fracStart = pos;
            while (pos < timePart.length) {
                const code = timePart.charCodeAt(pos);
                if (code < 48 || code > 57) break;
                pos++;
            }
            if (pos === fracStart || pos - fracStart > 9) return null;
            fraction = timePart.slice(fracStart, pos);
        }
    }

    const suffix = timePart.slice(pos).trim();
    if (suffix.length === 0) {
        return { hour24: hour, minute, second, fraction, tzSuffix: '' };
    }
    const upper = suffix.toUpperCase();
    if (upper === 'Z') {
        return { hour24: hour, minute, second, fraction, tzSuffix: 'Z' };
    }
    if (upper === 'AM' || upper === 'PM') {
        if (hour < 1 || hour > 12) {
            return null;
        }
        const hour24 = upper === 'AM' ? (hour === 12 ? 0 : hour) : (hour === 12 ? 12 : hour + 12);
        return { hour24, minute, second, fraction, tzSuffix: '' };
    }
    if (suffix[0] === '+' || suffix[0] === '-') {
        const sign = suffix[0];
        const tz = suffix.slice(1);
        if (tz.length === 5 && tz[2] === ':') {
            const tzH = parseStrictPositiveInt(tz.slice(0, 2));
            const tzM = parseStrictPositiveInt(tz.slice(3, 5));
            if (tzH !== null && tzH <= 23 && tzM !== null && tzM <= 59) {
                return { hour24: hour, minute, second, fraction, tzSuffix: `${sign}${tz}` };
            }
        } else if (tz.length === 4) {
            const tzH = parseStrictPositiveInt(tz.slice(0, 2));
            const tzM = parseStrictPositiveInt(tz.slice(2, 4));
            if (tzH !== null && tzH <= 23 && tzM !== null && tzM <= 59) {
                return { hour24: hour, minute, second, fraction, tzSuffix: `${sign}${tz.slice(0, 2)}:${tz.slice(2, 4)}` };
            }
        } else if (tz.length === 2) {
            const tzH = parseStrictPositiveInt(tz);
            if (tzH !== null && tzH <= 23) {
                return { hour24: hour, minute, second, fraction, tzSuffix: `${sign}${tz}:00` };
            }
        }
    }
    return null;
}

function parseStrictPositiveInt(raw: string): number | null {
    if (raw.length === 0) return null;
    for (let i = 0; i < raw.length; i++) {
        const code = raw.charCodeAt(i);
        if (code < 48 || code > 57) return null;
    }
    return parseInt(raw, 10);
}
