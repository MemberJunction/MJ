import type { RecordPreviewData, RecordPreviewFieldDescriptor } from './summary.js';

export type RecordPreviewDrafts = Record<string, string | undefined>;
type EditValue = string | number | boolean | null;

export interface BeforeRecordPreviewSaveEvent {
    Summary: RecordPreviewData;
    Drafts: RecordPreviewDrafts;
    Cancel: boolean;
}

export interface AfterRecordPreviewSavedEvent {
    Summary: RecordPreviewData;
    UpdatedFields: Record<string, EditValue>;
}

export function BuildInitialEditDrafts(summary: RecordPreviewData): RecordPreviewDrafts {
    const drafts: RecordPreviewDrafts = {};
    if (summary.NameFieldEditable && summary.NameFieldName) drafts[summary.NameFieldName] = summary.Title;
    for (const item of summary.Fields) {
        if (!item.IsEditable) continue;
        drafts[item.FieldName] = item.InputType === 'boolean'
            ? String(item.RawValue === true || item.RawValue === 1 || item.RawValue === 'true' || item.Value === 'Yes')
            : String(item.RawValue ?? item.Value);
    }
    return drafts;
}

export function CoercePreviewDraftValue(draft: string, field?: Pick<RecordPreviewFieldDescriptor, 'TSType'>): EditValue {
    if (field?.TSType === 'boolean') return /^(true|1|yes)$/i.test(draft.trim());
    if (field?.TSType !== 'number') return draft;
    if (!draft.trim()) return null;
    const parsed = Number(draft);
    return Number.isNaN(parsed) ? draft : parsed;
}

/** A provider can compare against freshly loaded values and supply its own column coercion. */
export function ComputeQuickEditDiff<T = EditValue>(
    summary: RecordPreviewData, drafts: RecordPreviewDrafts,
    currentValue?: (name: string) => unknown, coerce?: (draft: string, name: string) => T
): Record<string, T | EditValue> {
    const baseline = BuildInitialEditDrafts(summary);
    const changes: Record<string, T | EditValue> = {};
    for (const [name, draft] of Object.entries(drafts)) {
        // Preserve concurrent edits to untouched fields. Custom templates and save hooks can add drafts.
        const hasBaseline = Object.hasOwn(baseline, name);
        if (draft === undefined || (hasBaseline && draft === baseline[name])) continue;
        const field = summary.Fields.find(item => item.FieldName === name);
        const value = coerce ? coerce(draft, name) : CoercePreviewDraftValue(draft, { TSType: field?.InputType });
        const current = currentValue ? currentValue(name) : hasBaseline ? baseline[name] : undefined;
        if (String(current ?? '') === String(value ?? '')) continue;
        changes[name] = value;
    }
    return changes;
}
