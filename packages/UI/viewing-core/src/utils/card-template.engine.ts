import type { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import type { CardDisplayField, CardFieldType, CardTemplate } from '../types/view-metadata.types.js';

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

    return {
      titleFields: this.findTitleFields(entity, fields),
      subtitleField: this.findSubtitleField(fields),
      descriptionField: this.findDescriptionField(fields),
      displayFields: this.findDisplayFields(fields),
      thumbnailFields: this.findThumbnailFields(fields),
      badgeField: this.findBadgeField(fields),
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
    record: Record<string, unknown>,
    template: CardTemplate | null | undefined,
    resolveFieldValue?: (rec: Record<string, unknown>, fieldName: string) => string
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

  private static findSubtitleField(fields: readonly EntityFieldInfo[]): string | null {
    const keywords = ['status', 'type', 'category', 'state', 'stage'];
    for (const keyword of keywords) {
      const field = fields.find(
        (f) => f.Name.toLowerCase().includes(keyword) && f.TSType === 'string' && !f.IsPrimaryKey
      );
      if (field) return field.Name;
    }
    return null;
  }

  private static findDescriptionField(fields: readonly EntityFieldInfo[]): string | null {
    const keywords = ['description', 'desc', 'summary', 'notes', 'comments'];
    for (const keyword of keywords) {
      const field = fields.find((f) => f.Name.toLowerCase().includes(keyword) && f.TSType === 'string');
      if (field) return field.Name;
    }
    return null;
  }

  private static findDisplayFields(fields: readonly EntityFieldInfo[]): CardDisplayField[] {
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
        !excludePatterns.some((p) => f.Name.toLowerCase().includes(p))
    );

    for (const field of defaultInViewFields) {
      if (displayFields.length >= MAX_CARD_DISPLAY_FIELDS) break;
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

  private static findBadgeField(fields: readonly EntityFieldInfo[]): string | null {
    const keywords = ['priority', 'severity', 'importance', 'rating', 'rank', 'level'];
    for (const keyword of keywords) {
      const field = fields.find((f) => f.Name.toLowerCase().includes(keyword));
      if (field) return field.Name;
    }
    return null;
  }
}
