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

export interface RecordPreviewData {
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

export function SelectPreviewCandidateFields<T extends RecordPreviewFieldDescriptor>(
    entity: RecordPreviewEntityDescriptor<T>
): T[] {
    const name = entity.NameField?.Name.toLowerCase();
    const eligible = entity.Fields.filter(field =>
        !field.IsPrimaryKey && !field.Name.startsWith('__mj_') && field.Name.toLowerCase() !== name &&
        field.Status !== 'Deprecated' && field.Status !== 'Disabled' &&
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
    return {
        EntityName: entity.Name, EntityDisplayName: label, EntityIcon: entity.Icon || 'fa-solid fa-table',
        RecordID: recordID, Title: FormatPreviewTitle(title, recordID, label), ...grid,
        CanEditRecord: allowed && (editable || grid.Fields.some(field => field.IsEditable)),
        NameFieldName: nameField?.Name ?? null, NameFieldEditable: editable
    };
}
