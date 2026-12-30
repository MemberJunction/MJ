export type RecordPreviewInputType = 'text' | 'number' | 'boolean' | 'select';

export interface RecordPreviewFieldDescriptor {
    Name: string;
    DisplayNameOrName?: string;
    IsPrimaryKey?: boolean;
    Status?: string;
    MaxLength?: number;
    DefaultInView?: boolean;
    ReadOnly?: boolean;
    IsVirtual?: boolean;
    AllowUpdateAPI?: boolean;
    RelatedEntity?: string | null;
    EntityIDFieldName?: string | null;
    RelatedEntityNameFieldMap?: string | null;
    TSType?: string;
    ExtendedType?: string | null;
    EntityFieldValues?: readonly { Value: string }[];
}

export interface RecordPreviewEntityDescriptor<T extends RecordPreviewFieldDescriptor = RecordPreviewFieldDescriptor> {
    Name: string;
    DisplayNameOrName?: string;
    Icon?: string | null;
    Fields: readonly T[];
    NameField?: T | null;
    AllowUpdateAPI?: boolean;
    UserPermissions?: { CanUpdate?: boolean };
}

export interface RecordPreviewFieldItemCore {
    FieldName: string;
    Label: string;
    Value: string;
    /** Untyped source column retained for provider-specific formatting and comparison. */
    RawValue?: unknown;
    IsStatusField: boolean;
    IsWide?: boolean;
    IsEditable?: boolean;
    InputType?: RecordPreviewInputType;
    PossibleValues?: string[];
}

/** Optional source and verification details shared by floating and docked previews. */
export interface RecordPreviewPresentation {
    BadgeLabel?: string | null;
    BadgeTone?: 'entity' | 'document' | 'warning' | 'neutral';
    VerificationLabel?: string | null;
    VerificationState?: 'verified' | 'confirmed' | 'suggested';
    RationaleText?: string | null;
    RationaleSourceLabel?: string | null;
    SubtitlePath?: string | null;
}

export interface RecordPreviewData extends RecordPreviewPresentation {
    EntityName: string;
    EntityDisplayName: string;
    EntityIcon: string;
    RecordID: string;
    Title: string;
    StatusValue: string | null;
    Fields: RecordPreviewFieldItemCore[];
    CanEditRecord?: boolean;
    NameFieldName?: string | null;
    NameFieldEditable?: boolean;
    /** Optional validated row-level avatar, photo, or logo URL (https:/http:/data:image/). */
    ImageURL?: string | null;
    /** Optional row-level icon class override (e.g. fa-solid fa-building) when no image is present. */
    RowIconClass?: string | null;
}

export interface RecordPreviewNavigateEvent {
    EntityName: string;
    RecordID: string;
    OpenInNewTab: boolean;
}

export function FormatCompactRecordID(value?: string | null): string {
    const raw = value?.trim() ?? '';
    return raw.length <= 12 ? raw : `${raw.slice(0, 6)}…${raw.slice(-4)}`;
}

export function IsUuidString(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

export function FormatPreviewTitle(title: string, recordID: string, entityLabel: string): string {
    if (!IsUuidString(title)) return title.trim();
    return `${entityLabel} · ${FormatCompactRecordID(IsUuidString(recordID) ? recordID : title)}`;
}

const IMAGE_FIELD_NAME_RE = /^(avatar|photo|image|logo|profile_?image|thumbnail|picture)_?url$/i;
const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i;
const ROW_ICON_FIELD_NAME_RE = /^(iconclass|icon)$/i;
const SAFE_ICON_CLASS_RE = /^[a-z0-9\-_\s]{2,80}$/i;

/**
 * Validate that a candidate image URL uses a safe scheme (`https:`, `http:`, or raster `data:image/*;base64,`).
 * Rejects `javascript:`, `data:text/html`, and `data:image/svg+xml`.
 */
export function IsSafePreviewImageUrl(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^https?:\/\/[^\s<>"\x27]+$/i.test(trimmed)) {
        return trimmed;
    }
    if (SAFE_IMAGE_DATA_URL_RE.test(trimmed)) {
        return trimmed;
    }
    return null;
}

/** Check whether a field descriptor represents a row-level image/avatar/logo field. */
export function IsPreviewImageField(field: RecordPreviewFieldDescriptor): boolean {
    const ext = (field.ExtendedType ?? '').trim().toLowerCase();
    return ext === 'image' || IMAGE_FIELD_NAME_RE.test(field.Name.trim());
}

/** Extract the first safe row-level image/avatar/logo URL from a record row using entity metadata. */
export function ExtractPreviewRowImageUrl<T extends RecordPreviewFieldDescriptor>(
    entity: RecordPreviewEntityDescriptor<T>,
    row: Record<string, unknown> | null
): string | null {
    if (!row) return null;
    for (const field of entity.Fields) {
        if (!IsPreviewImageField(field)) continue;
        const safe = IsSafePreviewImageUrl(row[field.Name]);
        if (safe) return safe;
    }
    for (const [key, value] of Object.entries(row)) {
        if (!IMAGE_FIELD_NAME_RE.test(key.trim())) continue;
        const safe = IsSafePreviewImageUrl(value);
        if (safe) return safe;
    }
    return null;
}

/** Extract a safe row-level CSS icon class (e.g. `fa-solid fa-star`) when present on the record row. */
export function ExtractPreviewRowIconClass<T extends RecordPreviewFieldDescriptor>(
    entity: RecordPreviewEntityDescriptor<T>,
    row: Record<string, unknown> | null
): string | null {
    if (!row) return null;
    for (const field of entity.Fields) {
        if (!ROW_ICON_FIELD_NAME_RE.test(field.Name.trim())) continue;
        const raw = row[field.Name];
        if (typeof raw === 'string') {
            const trimmed = raw.trim();
            if (trimmed && SAFE_ICON_CLASS_RE.test(trimmed) && /(?:^|\s)fa[a-z-]*\b/i.test(trimmed)) {
                return trimmed;
            }
        }
    }
    return null;
}

export function SelectPreviewCandidateFields<T extends RecordPreviewFieldDescriptor>(
    entity: RecordPreviewEntityDescriptor<T>
): T[] {
    const name = entity.NameField?.Name.toLowerCase();
    const eligible = entity.Fields.filter(field =>
        !field.IsPrimaryKey && !field.Name.startsWith('__mj_') && field.Name.toLowerCase() !== name &&
        field.Status !== 'Deprecated' && field.Status !== 'Disabled' &&
        !IsPreviewImageField(field) &&
        (field.MaxLength == null || (field.MaxLength >= 0 && field.MaxLength <= 500))
    );
    const preferred = eligible.filter(field => field.DefaultInView);
    // Four visible slots and one spare for a missing value or status badge.
    return (preferred.length >= 2 ? preferred : eligible).slice(0, 5);
}

export function IsPreviewStatusField(fieldName: string): boolean {
    return /^(status|state|stage|priority|health)$/i.test(fieldName.trim());
}

export function IsPreviewFieldWide(field: RecordPreviewFieldDescriptor, value: string): boolean {
    return /(email|url|website|uri|address|street|description|notes|summary|title|subject|headline|path)/i.test(field.Name)
        || value.includes('@') || /^https?:\/\//.test(value) || value.length > 22;
}

/** Expand a lone half-row before a full-width item or the end of the grid. */
export function BalancePreviewFieldGrid(fields: readonly RecordPreviewFieldItemCore[]): RecordPreviewFieldItemCore[] {
    let secondColumn = false;
    return fields.map((field, index) => {
        const wide = Boolean(field.IsWide || (!secondColumn && (!fields[index + 1] || fields[index + 1]?.IsWide)));
        secondColumn = !wide && !secondColumn;
        return { ...field, IsWide: wide };
    });
}

export function IsPreviewFieldQuickEditable(field: RecordPreviewFieldDescriptor | null | undefined, allowed: boolean): boolean {
    if (!allowed || !field || field.IsPrimaryKey || field.ReadOnly || field.IsVirtual || field.AllowUpdateAPI === false ||
        field.RelatedEntity || field.EntityIDFieldName) return false;
    return field.TSType === 'string' || field.TSType === 'number' || field.TSType === 'boolean';
}

export function ResolvePreviewFieldInputType(field: RecordPreviewFieldDescriptor): {
    InputType: RecordPreviewInputType;
    PossibleValues?: string[];
} {
    if (field.TSType === 'boolean') return { InputType: 'boolean', PossibleValues: ['true', 'false'] };
    if (field.EntityFieldValues?.length) return { InputType: 'select', PossibleValues: field.EntityFieldValues.map(v => v.Value) };
    return { InputType: field.TSType === 'number' ? 'number' : 'text' };
}

export function FormatPreviewFieldValue(value: unknown, field: RecordPreviewFieldDescriptor): string {
    if (value == null || value === '') return '';
    if (field.TSType === 'boolean') return value === true || value === 1 || value === 'true' ? 'Yes' : 'No';
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toLocaleDateString();
    if (field.TSType === 'Date' && typeof value === 'string') {
        const date = new Date(value);
        if (!Number.isNaN(date.getTime())) return date.toLocaleDateString();
    }
    const str = String(value).trim();
    return str.length > 80 ? `${str.slice(0, 77)}…` : str;
}

interface PreviewHooks<T> {
    IsWide: (field: T, value: string) => boolean;
    IsQuickEditable: (field: T | null | undefined, allowed: boolean) => boolean;
    ResolveInputType: (field: T) => ReturnType<typeof ResolvePreviewFieldInputType>;
    FormatValue: (value: unknown, field: T) => string;
}

function buildFields<T extends RecordPreviewFieldDescriptor>(
    candidates: readonly T[], row: Record<string, unknown>, allowed: boolean, hooks: PreviewHooks<T>
): Pick<RecordPreviewData, 'StatusValue' | 'Fields'> {
    let status: string | null = null;
    const fields: RecordPreviewFieldItemCore[] = [];
    for (const field of candidates) {
        const mapped = field.RelatedEntityNameFieldMap;
        const raw = row[field.Name];
        const value = hooks.FormatValue(mapped ? row[mapped] ?? raw : raw, field);
        if (!value) continue;
        const isStatus = IsPreviewStatusField(field.Name);
        if (isStatus) status ??= value;
        if (fields.length >= 4) continue;
        const editable = hooks.IsQuickEditable(field, allowed);
        fields.push({
            FieldName: field.Name, Label: field.DisplayNameOrName || field.Name,
            Value: value, RawValue: raw, IsStatusField: isStatus,
            IsWide: hooks.IsWide(field, value), IsEditable: editable,
            ...(editable ? hooks.ResolveInputType(field) : {})
        });
    }
    return { StatusValue: status, Fields: BalancePreviewFieldGrid(fields) };
}

export function BuildRecordPreviewData<T extends RecordPreviewFieldDescriptor>(
    entity: RecordPreviewEntityDescriptor<T>, recordID: string, row: Record<string, unknown> | null,
    displayName?: string | null, candidates: readonly T[] = SelectPreviewCandidateFields(entity),
    hooks: PreviewHooks<T> = {
        IsWide: IsPreviewFieldWide, IsQuickEditable: IsPreviewFieldQuickEditable,
        ResolveInputType: ResolvePreviewFieldInputType, FormatValue: FormatPreviewFieldValue
    }
): RecordPreviewData {
    const allowed = !!row && entity.AllowUpdateAPI !== false && entity.UserPermissions?.CanUpdate !== false;
    const label = entity.DisplayNameOrName || entity.Name;
    const name = entity.NameField;
    const nameField = entity.Fields.find(field => field.Name === name?.Name) ?? name;
    const raw = name ? row?.[name.Name] : null;
    const title = String(raw ?? '').trim() || displayName || recordID;
    const editable = allowed && !IsUuidString(title) && hooks.IsQuickEditable(nameField, allowed);
    const grid = buildFields(row ? candidates : [], row ?? {}, allowed, hooks);
    const imageURL = ExtractPreviewRowImageUrl(entity, row);
    const rowIconClass = ExtractPreviewRowIconClass(entity, row);
    return {
        EntityName: entity.Name, EntityDisplayName: label, EntityIcon: entity.Icon || 'fa-solid fa-table',
        RecordID: recordID, Title: FormatPreviewTitle(title, recordID, label), ...grid,
        CanEditRecord: allowed && (editable || grid.Fields.some(field => field.IsEditable)),
        NameFieldName: nameField?.Name ?? null, NameFieldEditable: editable,
        ...(imageURL ? { ImageURL: imageURL } : {}),
        ...(rowIconClass ? { RowIconClass: rowIconClass } : {})
    };
}
