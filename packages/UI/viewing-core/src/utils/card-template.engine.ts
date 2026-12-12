import type { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import type { CardsViewConfigSpec } from '../types/view-config-schemas.js';
import type { CardDisplayField, CardFieldType, CardTemplate, ViewingRecord } from '../types/view-metadata.types.js';

/** Grouped card section returned by {@link CardTemplateEngine.GroupCardsByField}. */
export interface CardRecordGroup {
  Key: string;
  Label: string;
  Records: ViewingRecord[];
}

/** Maximum number of secondary display fields shown inside an auto-generated card. */
const MAX_CARD_DISPLAY_FIELDS = 4; // UX density: keeps record cards scannable at standard grid heights
/** Minimum number of DefaultInView fields before falling back to metric-named fields. */
const MIN_DEFAULT_CARD_FIELDS = 2; // UX balance: supplements sparse DefaultInView metadata with numeric KPIs
/** Semantic token palette for deterministic record avatar coloring. */
const RECORD_AVATAR_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-brand-primary)',
  'var(--mj-status-error)',
  'var(--mj-brand-primary)',
  'var(--mj-text-muted)',
  'var(--mj-text-secondary)',
];

/**
 * Pure L0 engine for generating card templates from `EntityInfo` metadata and computing
 * framework-agnostic card presentation attributes (combined titles, initials, avatar tokens).
 */
export class CardTemplateEngine {
  /**
   * Auto-generates a {@link CardTemplate} from an entity's field metadata.
   */
  public static GenerateTemplate(entity: EntityInfo | null | undefined): CardTemplate | null {
    const fields = entity?.Fields;
    if (!entity || !fields || fields.length === 0) return null;

    const titleFields = this.findTitleFields(entity, fields);
    const subtitleField = this.findSubtitleField(fields, titleFields);
    const descriptionField = this.findDescriptionField(fields, titleFields);
    const badgeField = this.findBadgeField(fields, titleFields);
    const assignedFields = new Set<string>(
      [...titleFields, subtitleField, descriptionField, badgeField]
        .filter((f): f is string => Boolean(f))
        .map((f) => f.toLowerCase())
    );

    return {
      titleFields,
      subtitleField,
      descriptionField,
      displayFields: this.findDisplayFields(fields, assignedFields),
      thumbnailFields: this.findThumbnailFields(fields),
      badgeField,
    };
  }

  /**
   * Computes a two-character avatar initials string from a display title.
   */
  public static GetInitials(title: string | null | undefined): string {
    if (!title) return '?';
    const words = title.split(/\s+/).filter((w) => w.length > 0);
    if (words.length === 0) return '?';
    if (words.length === 1) return words[0].substring(0, 2).toUpperCase();
    return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  }

  /**
   * Deterministically maps a primary-key string to a `--mj-*` semantic color token.
   */
  public static ComputeRecordColor(pkString: string | null | undefined): string {
    if (!pkString) return 'var(--mj-brand-primary)';
    let hash = 0;
    for (let i = 0; i < pkString.length; i++) {
      hash = pkString.charCodeAt(i) + ((hash << 5) - hash);
    }
    return RECORD_AVATAR_TOKENS[Math.abs(hash) % RECORD_AVATAR_TOKENS.length];
  }

  /**
   * Joins all `template.titleFields` values on `record` with spaces.
   */
  public static GetCombinedTitle(
    record: ViewingRecord,
    template: CardTemplate | null | undefined,
    resolveFieldValue?: (rec: ViewingRecord, fieldName: string) => string
  ): string {
    if (!template?.titleFields?.length) return '';
    const parts = template.titleFields
      .map((f) => {
        if (resolveFieldValue) return resolveFieldValue(record, f);
        const raw = record[f];
        return raw == null ? '' : String(raw);
      })
      .filter((v) => v.trim().length > 0);
    return parts.join(' ');
  }

  /**
   * Applies explicit field-role overrides from {@link CardsViewConfigSpec} onto an auto-generated
   * {@link CardTemplate}, respecting entity field types for display/footer fields.
   */
  public static ApplyRoleConfig(
    entity: EntityInfo | null | undefined,
    baseTemplate: CardTemplate | null,
    config: CardsViewConfigSpec | null | undefined
  ): CardTemplate | null {
    const resolved = baseTemplate ?? this.GenerateTemplate(entity);
    if (!resolved) return null;
    if (!config) return resolved;

    const fieldMap = new Map<string, EntityFieldInfo>();
    for (const f of entity?.Fields ?? []) {
      fieldMap.set(f.Name.toLowerCase(), f);
    }

    const toDisplayField = (name: string): CardDisplayField => {
      const meta = fieldMap.get(name.toLowerCase());
      return {
        name: meta?.Name ?? name,
        type: meta ? this.GetCardFieldType(meta) : 'text',
        label: meta?.DisplayNameOrName ?? name,
      };
    };

    const nextDisplayFields: CardDisplayField[] =
      config.footerFields && config.footerFields.length > 0
        ? config.footerFields.map(toDisplayField)
        : [...resolved.displayFields];

    if (config.metricField) {
      const metricLower = config.metricField.toLowerCase();
      const filtered = nextDisplayFields.filter((df) => df.name.toLowerCase() !== metricLower);
      nextDisplayFields.length = 0;
      nextDisplayFields.push(toDisplayField(config.metricField), ...filtered);
    }

    return {
      titleFields: config.titleField ? [config.titleField] : resolved.titleFields,
      subtitleField: config.subtitleField !== undefined ? config.subtitleField : resolved.subtitleField,
      descriptionField: config.descriptionField !== undefined ? config.descriptionField : resolved.descriptionField,
      displayFields: nextDisplayFields,
      thumbnailFields: config.coverField ? [config.coverField] : resolved.thumbnailFields,
      badgeField: config.badgeField !== undefined ? config.badgeField : resolved.badgeField,
    };
  }

  /**
   * Groups records into labeled sections by `groupByField` for sectioned Cards galleries.
   */
  public static GroupCardsByField(
    records: readonly ViewingRecord[],
    groupByField: string | null | undefined,
    blankLabel: string = 'Unassigned'
  ): CardRecordGroup[] {
    const trimmed = groupByField?.trim();
    if (!trimmed) {
      return [{ Key: '__all__', Label: 'All', Records: [...records] }];
    }
    const buckets = new Map<string, ViewingRecord[]>();
    for (const rec of records) {
      const raw = rec[trimmed];
      const key =
        raw !== null && raw !== undefined && String(raw).trim().length > 0
          ? String(raw).trim()
          : blankLabel;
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

  /**
   * Maps an `EntityFieldInfo` to a {@link CardFieldType}.
   */
  public static GetCardFieldType(field: EntityFieldInfo): CardFieldType {
    if (field.TSType === 'boolean' || field.Type?.toLowerCase() === 'bit') return 'boolean';
    if (field.TSType === 'number') return 'number';
    if (field.TSType === 'Date' || field.Type?.toLowerCase().includes('date')) return 'date';
    return 'text';
  }

  private static findTitleFields(entity: EntityInfo, fields: readonly EntityFieldInfo[]): string[] {
    const nameFields = fields
      .filter((f) => f.IsNameField)
      .sort((a, b) => (a.Sequence ?? 9999) - (b.Sequence ?? 9999));
    if (nameFields.length > 0) return nameFields.map((f) => f.Name);

    if (entity.NameField) return [entity.NameField.Name];

    const heuristic = fields.find(
      (f) =>
        (f.Name.toLowerCase() === 'name' || f.Name.toLowerCase() === 'title') &&
        f.TSType === 'string' &&
        !f.IsPrimaryKey
    );
    if (heuristic) return [heuristic.Name];

    const endsWithName = fields.find(
      (f) =>
        f.Name.toLowerCase().endsWith('name') &&
        f.TSType === 'string' &&
        !f.IsPrimaryKey &&
        !f.Name.toLowerCase().includes('file')
    );
    if (endsWithName) return [endsWithName.Name];

    const firstString = fields.find(
      (f) => f.TSType === 'string' && !f.IsPrimaryKey && !f.Name.toLowerCase().includes('id')
    );
    if (firstString) return [firstString.Name];

    const pk = fields.find((f) => f.IsPrimaryKey);
    return [pk?.Name || 'ID'];
  }

  private static isGuidOrRawForeignKey(field: EntityFieldInfo): boolean {
    const sqlType = (field.Type ?? '').trim().toLowerCase();
    if (sqlType === 'uniqueidentifier' || sqlType === 'uuid') return true;
    return Boolean(field.RelatedEntityID && !field.IsVirtual);
  }

  private static findSubtitleField(
    fields: readonly EntityFieldInfo[],
    titleFields: readonly string[] = []
  ): string | null {
    const titleSet = new Set(titleFields.map((t) => t.toLowerCase()));
    const keywords = [
      'status', 'type', 'category', 'state', 'stage',
      'company', 'billto', 'customer', 'account', 'organization', 'client',
    ];
    for (const keyword of keywords) {
      const field = fields.find(
        (f) =>
          f.Name.toLowerCase().includes(keyword) &&
          f.TSType === 'string' &&
          !f.IsPrimaryKey &&
          !this.isGuidOrRawForeignKey(f) &&
          !titleSet.has(f.Name.toLowerCase())
      );
      if (field) return field.Name;
    }
    return null;
  }

  private static findDescriptionField(
    fields: readonly EntityFieldInfo[],
    titleFields: readonly string[] = []
  ): string | null {
    const titleSet = new Set(titleFields.map((t) => t.toLowerCase()));
    const keywords = ['description', 'desc', 'summary', 'notes', 'comments'];
    for (const keyword of keywords) {
      const field = fields.find(
        (f) =>
          f.Name.toLowerCase().includes(keyword) &&
          f.TSType === 'string' &&
          !titleSet.has(f.Name.toLowerCase())
      );
      if (field) return field.Name;
    }
    return null;
  }

  private static findDisplayFields(
    fields: readonly EntityFieldInfo[],
    assignedFields: ReadonlySet<string> = new Set()
  ): CardDisplayField[] {
    const displayFields: CardDisplayField[] = [];
    const excludePatterns = [
      'id', 'name', 'title', 'description', 'desc', 'summary', 'notes',
      'status', 'type', 'category', 'state', 'stage', 'password', 'secret',
      '__mj_', 'createdat', 'updatedat', 'createdby', 'updatedby',
    ];

    const defaultInViewFields = fields.filter(
      (f) =>
        f.DefaultInView === true &&
        !f.IsPrimaryKey &&
        !f.IsNameField &&
        !this.isGuidOrRawForeignKey(f) &&
        !assignedFields.has(f.Name.toLowerCase()) &&
        !excludePatterns.some((p) => f.Name.toLowerCase().includes(p))
    );

    // Also allow readable descriptive DefaultInView fields (e.g. CompanyName, BillToName) that aren't title/PK
    const descriptiveFallbackFields = fields.filter(
      (f) =>
        f.DefaultInView === true &&
        !f.IsPrimaryKey &&
        !f.IsNameField &&
        !this.isGuidOrRawForeignKey(f) &&
        !assignedFields.has(f.Name.toLowerCase()) &&
        f.TSType === 'string' &&
        !f.Name.toLowerCase().startsWith('__mj_') &&
        !f.Name.toLowerCase().includes('password') &&
        !f.Name.toLowerCase().includes('secret') &&
        (f.Name.toLowerCase().includes('company') ||
          f.Name.toLowerCase().includes('billto') ||
          f.Name.toLowerCase().includes('customer') ||
          f.Name.toLowerCase().includes('account') ||
          f.Name.toLowerCase().includes('organization'))
    );

    // Prioritize primary currency/amount DefaultInView fields (e.g. TotalGross, Amount) + descriptive fields
    const primaryMetricFields = defaultInViewFields.filter((f) => {
      const lower = f.Name.toLowerCase();
      return (
        f.TSType === 'number' &&
        (lower.includes('total') ||
          lower.includes('amount') ||
          lower.includes('price') ||
          lower.includes('revenue') ||
          lower.includes('gross') ||
          lower.includes('net'))
      );
    });
    const remainingDefaultFields = defaultInViewFields.filter((f) => !primaryMetricFields.includes(f));

    for (const field of [...primaryMetricFields, ...descriptiveFallbackFields, ...remainingDefaultFields]) {
      if (displayFields.length >= MAX_CARD_DISPLAY_FIELDS) break;
      if (displayFields.some((df) => df.name === field.Name)) continue;
      displayFields.push({
        name: field.Name,
        type: this.GetCardFieldType(field),
        label: field.DisplayNameOrName,
      });
    }

    if (displayFields.length >= MIN_DEFAULT_CARD_FIELDS) return displayFields;

    const metricKeywords = [
      'amount', 'total', 'count', 'value', 'price', 'cost',
      'quantity', 'qty', 'balance', 'revenue', 'score',
    ];
    for (const field of fields) {
      if (displayFields.length >= MAX_CARD_DISPLAY_FIELDS) break;
      if (assignedFields.has(field.Name.toLowerCase())) continue;
      if (displayFields.some((df) => df.name === field.Name)) continue;
      if (metricKeywords.some((kw) => field.Name.toLowerCase().includes(kw))) {
        displayFields.push({
          name: field.Name,
          type: this.GetCardFieldType(field),
          label: field.DisplayNameOrName,
        });
      }
    }

    return displayFields;
  }

  private static findThumbnailFields(fields: readonly EntityFieldInfo[]): string[] {
    const images = fields
      .filter((f) => f.ExtendedType === 'Image' && f.TSType === 'string')
      .map((f) => f.Name);
    const imageSet = new Set(images);
    const icons = fields
      .filter((f) => f.ExtendedType === 'Icon' && f.TSType === 'string' && !imageSet.has(f.Name))
      .map((f) => f.Name);
    return [...images, ...icons];
  }

  private static findBadgeField(
    fields: readonly EntityFieldInfo[],
    titleFields: readonly string[] = []
  ): string | null {
    const titleSet = new Set(titleFields.map((t) => t.toLowerCase()));
    const keywords = ['priority', 'severity', 'importance', 'rating', 'rank', 'level'];
    for (const keyword of keywords) {
      const field = fields.find(
        (f) => f.Name.toLowerCase().includes(keyword) && !titleSet.has(f.Name.toLowerCase())
      );
      if (field) return field.Name;
    }
    return null;
  }
}
