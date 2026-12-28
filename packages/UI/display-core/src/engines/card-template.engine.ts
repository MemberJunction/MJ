/**
 * Pure L0 Cards template and grouping engine.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

import type { DisplayRecord, IDatasetSchema, IDataFieldSchema } from '../types/dataset-schema.js';
import type { CardsViewConfigSpec } from '../types/display-config.js';

/** Logical display type of a card metadata field. */
export type CardFieldType = 'number' | 'boolean' | 'text' | 'date';

/** Field rendered inside a card footer/body. */
export interface CardDisplayField {
  Name: string;
  Type: CardFieldType;
  Label: string;
}

/** Auto-generated or overridden card template descriptor. */
export interface CardTemplate {
  TitleFields: string[];
  SubtitleField: string | null;
  DescriptionField: string | null;
  DisplayFields: CardDisplayField[];
  ThumbnailFields: string[];
  BadgeField: string | null;
}

/** Grouped card section returned by {@link CardTemplateEngine.GroupCardsByField}. */
export interface CardRecordGroup {
  Key: string;
  Label: string;
  Records: DisplayRecord[];
}

const MAX_CARD_DISPLAY_FIELDS = 4; // UX density: keeps record cards scannable at standard heights
const RECORD_AVATAR_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-info)',
  'var(--mj-status-error)',
  'var(--mj-text-secondary)',
  'var(--mj-text-muted)',
];

/** Pure L0 engine for generating card templates, applying role overrides, and grouping cards. */
export class CardTemplateEngine {
  /** Auto-generates a {@link CardTemplate} from an {@link IDatasetSchema}. */
  public static GenerateTemplate(schema: IDatasetSchema | null | undefined): CardTemplate | null {
    if (!schema || schema.Fields.length === 0) return null;
    const fields = schema.Fields;
    const titleFields = this.findTitleFields(schema, fields);
    const titleSet = new Set(titleFields.map((t) => t.toLowerCase()));
    const subtitleField = this.findByRolesOrNames(fields, titleSet, ['status', 'category', 'subtitle'], ['status', 'type', 'category', 'stage']);
    const descriptionField = this.findByRolesOrNames(fields, titleSet, ['description'], ['description', 'summary', 'notes']);
    const badgeField = this.findByRolesOrNames(fields, titleSet, ['priority'], ['priority', 'severity', 'level']);
    const assigned = new Set<string>([...titleFields, subtitleField, descriptionField, badgeField].filter((f): f is string => Boolean(f)).map((f) => f.toLowerCase()));

    const fieldNameSet = new Set(fields.map((f) => f.Name.toLowerCase()));
    const displayFields: CardDisplayField[] = [];
    for (const f of fields) {
      if (displayFields.length >= MAX_CARD_DISPLAY_FIELDS) break;
      if (f.IsKey || f.Name.startsWith('__mj_') || f.DataType === 'binary' || f.DataType === 'vector' || f.DataType === 'uuid') continue;
      if (f.DisplayValueField && fieldNameSet.has(f.DisplayValueField.trim().toLowerCase())) continue;
      if (assigned.has(f.Name.toLowerCase())) continue;
      displayFields.push({ Name: f.Name, Type: this.GetCardFieldType(f), Label: f.DisplayName });
    }

    const thumbnailFields = fields
      .filter((f) => f.SemanticRole === 'image' || f.SemanticRole === 'icon')
      .map((f) => f.Name);

    return {
      TitleFields: titleFields,
      SubtitleField: subtitleField,
      DescriptionField: descriptionField,
      DisplayFields: displayFields,
      ThumbnailFields: thumbnailFields,
      BadgeField: badgeField,
    };
  }

  /** Applies explicit field-role overrides from {@link CardsViewConfigSpec}. */
  public static ApplyRoleConfig(
    schema: IDatasetSchema | null | undefined,
    baseTemplate: CardTemplate | null,
    config: CardsViewConfigSpec | null | undefined,
  ): CardTemplate | null {
    const resolved = baseTemplate ?? this.GenerateTemplate(schema);
    if (!resolved) return null;
    if (!config) return resolved;

    const fieldMap = new Map<string, IDataFieldSchema>();
    for (const f of schema?.Fields ?? []) fieldMap.set(f.Name.toLowerCase(), f);
    const toDisplayField = (name: string): CardDisplayField => {
      const meta = fieldMap.get(name.toLowerCase());
      return { Name: meta?.Name ?? name, Type: meta ? this.GetCardFieldType(meta) : 'text', Label: meta?.DisplayName ?? name };
    };

    const nextDisplay = config.footerFields && config.footerFields.length > 0
      ? config.footerFields.map(toDisplayField)
      : [...resolved.DisplayFields];
    if (config.metricField) {
      const lower = config.metricField.toLowerCase();
      const filtered = nextDisplay.filter((d) => d.Name.toLowerCase() !== lower);
      nextDisplay.length = 0;
      nextDisplay.push(toDisplayField(config.metricField), ...filtered);
    }

    return {
      TitleFields: config.titleField ? [config.titleField] : resolved.TitleFields,
      SubtitleField: config.subtitleField !== undefined ? config.subtitleField : resolved.SubtitleField,
      DescriptionField: config.descriptionField !== undefined ? config.descriptionField : resolved.DescriptionField,
      DisplayFields: nextDisplay,
      ThumbnailFields: config.coverField ? [config.coverField] : resolved.ThumbnailFields,
      BadgeField: config.badgeField !== undefined ? config.badgeField : resolved.BadgeField,
    };
  }

  /** Computes two-character avatar initials from a display title. */
  public static GetInitials(title: string | null | undefined): string {
    if (!title) return '?';
    const words = title.split(/\s+/).filter((w) => w.length > 0);
    if (words.length === 0) return '?';
    const first = words[0] ?? '';
    if (words.length === 1) return first.substring(0, 2).toUpperCase();
    const last = words[words.length - 1] ?? '';
    return `${first[0] ?? ''}${last[0] ?? ''}`.toUpperCase();
  }

  /** Deterministically maps a key string to a `--mj-*` semantic color token. */
  public static ComputeRecordColor(key: string | null | undefined): string {
    if (!key) return 'var(--mj-brand-primary)';
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = key.charCodeAt(i) + ((hash << 5) - hash);
    }
    return RECORD_AVATAR_TOKENS[Math.abs(hash) % RECORD_AVATAR_TOKENS.length] ?? 'var(--mj-brand-primary)';
  }

  /** Joins all `template.TitleFields` values on `record` with spaces. */
  public static GetCombinedTitle(record: DisplayRecord, template: CardTemplate | null | undefined): string {
    if (!template?.TitleFields.length) return '';
    return template.TitleFields
      .map((f) => {
        const raw = record[f];
        return raw === null || raw === undefined ? '' : String(raw).trim();
      })
      .filter((s) => s.length > 0)
      .join(' ');
  }

  /** Groups records into labeled sections by `groupByField`. */
  public static GroupCardsByField(
    records: readonly DisplayRecord[],
    groupByField: string | null | undefined,
    blankLabel: string = 'Unassigned',
  ): CardRecordGroup[] {
    const trimmed = groupByField?.trim();
    if (!trimmed) return [{ Key: '__all__', Label: 'All', Records: [...records] }];
    const buckets = new Map<string, DisplayRecord[]>();
    for (const rec of records) {
      const raw = rec[trimmed];
      const key = raw !== null && raw !== undefined && String(raw).trim().length > 0 ? String(raw).trim() : blankLabel;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push(rec);
    }
    return Array.from(buckets.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, list]) => ({ Key: key, Label: key, Records: list }));
  }

  /** Maps a schema field to a {@link CardFieldType}. */
  public static GetCardFieldType(field: IDataFieldSchema): CardFieldType {
    if (field.DataType === 'boolean') return 'boolean';
    if (field.DataType === 'number') return 'number';
    if (field.DataType === 'date' || field.DataType === 'datetime') return 'date';
    return 'text';
  }

  private static findTitleFields(schema: IDatasetSchema, fields: readonly IDataFieldSchema[]): string[] {
    if (schema.TitleField) return [schema.TitleField];
    const byRole = fields.find((f) => f.SemanticRole === 'title');
    if (byRole) return [byRole.Name];
    const byName = fields.find((f) => (f.Name.toLowerCase() === 'name' || f.Name.toLowerCase() === 'title') && !f.IsKey);
    if (byName) return [byName.Name];
    const firstStr = fields.find((f) => f.DataType === 'string' && !f.IsKey);
    if (firstStr) return [firstStr.Name];
    return fields[0] ? [fields[0].Name] : [];
  }

  private static findByRolesOrNames(
    fields: readonly IDataFieldSchema[],
    exclude: ReadonlySet<string>,
    roles: readonly string[],
    names: readonly string[],
  ): string | null {
    for (const role of roles) {
      const hit = fields.find((f) => f.SemanticRole === role && !exclude.has(f.Name.toLowerCase()));
      if (hit) return hit.Name;
    }
    for (const name of names) {
      const hit = fields.find((f) => f.Name.toLowerCase().includes(name) && f.DataType === 'string' && !f.IsKey && !exclude.has(f.Name.toLowerCase()));
      if (hit) return hit.Name;
    }
    return null;
  }
}
