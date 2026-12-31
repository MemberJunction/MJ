import {
  BaseEntity,
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  EntityRelationshipInfo,
  ReadRelationshipShowCount,
  ReadRelationshipWhenEmpty,
  type IMetadataProvider,
  type RunViewParams,
  type UserInfo,
} from '@memberjunction/core';
import {
  IsFieldValueEmpty,
  ResolveChromeLayoutMode,
  SortFormSections,
  ToFormSectionKey,
  type FormEditorKind,
  type FormFieldOption,
  type FormFieldSchema,
  type FormLinkType,
  type FormRelatedSectionSchema,
  type FormSectionSchema,
  type IFormLayoutSchema,
} from '@memberjunction/forms-core';
import { EscapeSQLString } from '@memberjunction/global';

const TEXTAREA_MIN_LENGTH = 250; // Columns wider than 250 chars render as multi-line textarea inputs
const SYSTEM_SECTION_ORDER = 9999; // Always sorts system __mj_* metadata after business field sections

export interface FormSchemaAdapterOptions {
  /** Current user for Field-Level Security (CanRead / CanUpdate / CanCreate) evaluation. */
  ContextUser?: UserInfo | null;
  /** Whether the form is creating a new record (uses CreateAccess instead of UpdateAccess). */
  IsNewRecord?: boolean;
  /** Include __mj_* system audit fields in a collapsed System section (default: true). */
  IncludeSystemSection?: boolean;
  /** Include DisplayInForm related-entity sections (default: true). */
  IncludeRelatedSections?: boolean;
  /** Field names to omit entirely from the schema. */
  HiddenFieldNames?: readonly string[];
  /** Map of lowercase field name -> contribution key claiming that field (kept in schema, omitted from native sections). */
  ClaimedFields?: ReadonlyMap<string, string>;
}

/**
 * Builds canonical `RunViewParams` for a related-entity section or contribution.
 * When a matching `EntityRelationshipInfo` exists on `record.EntityInfo.RelatedEntities`,
 * delegates directly to `EntityInfo.BuildRelationshipViewParams` (handling One To Many,
 * Many To Many, `EntityKeyField`, multi-column `ReadRelationshipJoinFields`,
 * `InstanceCode` scoping, and `DisplayUserViewID`). Falls back to validated single-column
 * filtering for ad-hoc declarative `RelatedViewContribution`s.
 */
export function BuildRelatedSectionViewParams(
  rel: Pick<
    FormRelatedSectionSchema,
    'RelatedEntityName' | 'JoinField' | 'EntityKeyField' | 'RelationshipType' | 'JoinView' | 'JoinEntityJoinField' | 'JoinEntityInverseJoinField' | 'Filter'
  >,
  record: BaseEntity,
  provider: IMetadataProvider,
  maxRows?: number,
): RunViewParams | null {
  const parentEntity = record.EntityInfo;
  const cleanJoin = rel.JoinField.replace(/^\[|\]$/g, '').trim().toLowerCase();

  // Guard composite-key parents without explicit EntityKeyField
  if (!rel.EntityKeyField && parentEntity.PrimaryKeys.length !== 1) {
    return null;
  }
  const keyFieldName = rel.EntityKeyField || parentEntity.FirstPrimaryKey?.Name; // first-pk-ok: guarded by PrimaryKeys.length === 1 above
  if (!keyFieldName || IsFieldValueEmpty(record.Get(keyFieldName))) {
    return null;
  }

  const matchedRel = parentEntity.RelatedEntities.find(
    (candidate) =>
      candidate.RelatedEntity.toLowerCase() === rel.RelatedEntityName.toLowerCase() &&
      ((candidate.RelatedEntityJoinField ?? '').replace(/^\[|\]$/g, '').trim().toLowerCase() === cleanJoin ||
        cleanJoin.length === 0),
  );

  if (matchedRel && typeof record.FirstPrimaryKey === 'object') { // first-pk-ok: checking BaseEntity runtime accessor before delegating to EntityInfo.BuildRelationshipViewParams
    return EntityInfo.BuildRelationshipViewParams(record, matchedRel, rel.Filter, maxRows);
  }

  const filter = BuildRelatedSectionFilter(rel, record, provider);
  if (!filter) return null;
  return {
    EntityName: rel.RelatedEntityName,
    ExtraFilter: filter,
    ...(maxRows && maxRows > 0 ? { MaxRows: maxRows } : {}),
  };
}

/**
 * Builds a validated SQL ExtraFilter for a related-entity section or contribution,
 * handling `EntityKeyField`, single-column primary keys, composite-key safety,
 * and Many-to-Many `JoinView` relationships while validating column names against metadata.
 * Returns `null` if the relationship cannot be safely queried for the given record.
 */
export function BuildRelatedSectionFilter(
  rel: Pick<
    FormRelatedSectionSchema,
    'RelatedEntityName' | 'JoinField' | 'EntityKeyField' | 'RelationshipType' | 'JoinView' | 'JoinEntityJoinField' | 'JoinEntityInverseJoinField' | 'Filter'
  >,
  record: BaseEntity,
  provider: IMetadataProvider,
): string | null {
  const parentEntity = record.EntityInfo;
  const relatedEntity = provider.EntityByName(rel.RelatedEntityName);
  if (!relatedEntity) return null;

  // Determine parent key value: prefer explicit EntityKeyField, else single-column PK
  let parentKeyValue: unknown = null;
  if (rel.EntityKeyField) {
    const parentField = parentEntity.Fields.find(
      (f) => f.Name.toLowerCase() === rel.EntityKeyField?.toLowerCase(),
    );
    if (!parentField) return null;
    parentKeyValue = record.Get(parentField.Name);
  } else if (parentEntity.PrimaryKeys.length === 1) {
    const pkField = parentEntity.FirstPrimaryKey; // first-pk-ok: guarded by parentEntity.PrimaryKeys.length === 1
    if (!pkField) return null;
    parentKeyValue = record.Get(pkField.Name);
  } else {
    // Composite-key parent without explicit EntityKeyField cannot match a single-column join safely
    return null;
  }

  if (IsFieldValueEmpty(parentKeyValue)) return null;
  const escapedKey = EscapeSQLString(String(parentKeyValue));

  let baseFilter: string | null = null;

  if (rel.RelationshipType === 'ManyToMany') {
    const joinView = rel.JoinView?.trim();
    const joinField = rel.JoinEntityJoinField?.replace(/^\[|\]$/g, '').trim();
    const inverseField = rel.JoinEntityInverseJoinField?.replace(/^\[|\]$/g, '').trim();
    const cleanTargetField = rel.JoinField.replace(/^\[|\]$/g, '').trim();
    const targetFieldObj = relatedEntity.Fields.find((f) => f.Name.toLowerCase() === cleanTargetField.toLowerCase());
    const relatedTargetName = targetFieldObj?.Name ?? (relatedEntity.PrimaryKeys.length === 1 ? relatedEntity.FirstPrimaryKey?.Name : undefined); // first-pk-ok: fallback guarded by relatedEntity.PrimaryKeys.length === 1
    const validSimpleIdent = /^[A-Za-z_][A-Za-z0-9_]*$/;
    if (
      !joinView ||
      !joinField ||
      !inverseField ||
      !relatedTargetName ||
      !validSimpleIdent.test(joinField) ||
      !validSimpleIdent.test(inverseField)
    ) {
      return null;
    }
    const rawParts = joinView.split('.').map((part) => part.replace(/^[\["]|[\]"]$/g, '').trim()).filter((p) => p.length > 0);
    if (rawParts.length === 0 || rawParts.length > 2 || rawParts.some((part) => !validSimpleIdent.test(part))) {
      return null;
    }
    const joinEntity =
      rawParts.length === 1 && Array.isArray(provider.Entities)
        ? provider.Entities.find((e) => (e.BaseView ?? '').toLowerCase() === rawParts[0]!.toLowerCase())
        : undefined;
    const fallbackSchema = (joinEntity?.SchemaName ?? relatedEntity.SchemaName)?.trim();
    const qualifiedParts =
      rawParts.length === 1 && fallbackSchema && validSimpleIdent.test(fallbackSchema)
        ? [fallbackSchema, rawParts[0]!]
        : rawParts;
    const formattedJoinView = qualifiedParts.map((part) => `[${part}]`).join('.');
    baseFilter = `[${relatedTargetName}] IN (SELECT [${inverseField}] FROM ${formattedJoinView} WHERE [${joinField}] = '${escapedKey}')`;
  } else {
    const cleanJoinField = rel.JoinField.replace(/^\[|\]$/g, '').trim();
    const validatedField = relatedEntity.Fields.find(
      (f) => f.Name.toLowerCase() === cleanJoinField.toLowerCase(),
    );
    if (!validatedField) return null;
    baseFilter = `[${validatedField.Name}] = '${escapedKey}'`;
  }

  if (rel.Filter && rel.Filter.trim().length > 0) {
    return `(${baseFilter}) AND (${rel.Filter.trim()})`;
  }
  return baseFilter;
}

/**
 * Transforms MemberJunction `EntityInfo` metadata into a framework-agnostic L0
 * `IFormLayoutSchema`, enabling zero-codegen forms across Angular, React, and Svelte.
 */
export class MJFormSchemaAdapter {
  /** Builds a complete `IFormLayoutSchema` from `EntityInfo` metadata and optional user FLS context. */
  public static BuildFromEntityInfo(
    entityInfo: EntityInfo,
    options: FormSchemaAdapterOptions = {},
  ): IFormLayoutSchema {
    const includeSystem = options.IncludeSystemSection !== false;
    const includeRelated = options.IncludeRelatedSections !== false;
    const hiddenSet = new Set((options.HiddenFieldNames ?? []).map((n) => n.toLowerCase()));

    const categoryMap = new Map<string, FormFieldSchema[]>();
    const systemFields: FormFieldSchema[] = [];

    const sortedFields = [...entityInfo.Fields].sort((a, b) => a.Sequence - b.Sequence);

    for (const field of sortedFields) {
      const lowerName = field.Name.toLowerCase();
      if (hiddenSet.has(lowerName)) {
        continue;
      }
      if (!MJFormSchemaAdapter.CanUserReadField(field, entityInfo, options.ContextUser)) {
        continue;
      }
      if (MJFormSchemaAdapter.isRedundantJoinedDisplayField(field, entityInfo)) {
        continue;
      }

      const claimedBy = options.ClaimedFields?.get(lowerName);
      const schemaField = MJFormSchemaAdapter.MapFieldToSchema(
        field,
        entityInfo,
        options.ContextUser,
        options.IsNewRecord === true,
        claimedBy,
      );

      const rawCategory = (field.Category ?? '').trim();
      const lowerCategory = rawCategory.toLowerCase();
      if (schemaField.IsSystem || lowerCategory === 'system metadata' || lowerCategory === 'system') {
        if (includeSystem) {
          systemFields.push(schemaField);
        }
        continue;
      }

      const categoryName = rawCategory || 'Details';
      const bucket = categoryMap.get(categoryName);
      if (bucket) {
        bucket.push(schemaField);
      } else {
        categoryMap.set(categoryName, [schemaField]);
      }
    }

    const fieldSections: FormSectionSchema[] = [];
    let categoryOrder = 0;
    for (const [categoryName, fields] of categoryMap.entries()) {
      if (fields.length === 0) continue;
      const key = ToFormSectionKey(categoryName);
      fieldSections.push({
        Key: key,
        Name: categoryName,
        Icon: MJFormSchemaAdapter.inferSectionIcon(categoryName),
        Order: categoryOrder,
        DefaultExpanded: true,
        Variant: 'fields',
        Fields: fields,
      });
      categoryOrder++;
    }

    const relatedSections: FormRelatedSectionSchema[] = includeRelated
      ? MJFormSchemaAdapter.buildRelatedSections(entityInfo)
      : [];

    const systemSection: FormSectionSchema | undefined =
      includeSystem && systemFields.length > 0
        ? {
            Key: 'systemMetadata',
            Name: 'System Metadata',
            Icon: 'fa-solid fa-clock-rotate-left',
            Order: SYSTEM_SECTION_ORDER,
            DefaultExpanded: false,
            Variant: 'system',
            Fields: systemFields,
          }
        : undefined;

    const totalSectionCount =
      fieldSections.length + relatedSections.length + (systemSection ? 1 : 0);

    return {
      EntityName: entityInfo.Name,
      DisplayName: entityInfo.DisplayNameOrName,
      Description: entityInfo.Description ?? undefined,
      Icon: entityInfo.Icon ?? undefined,
      PrimaryKeyFields: entityInfo.PrimaryKeys.map((pk) => pk.Name),
      NameField: entityInfo.NameField?.Name,
      Sections: SortFormSections(fieldSections),
      RelatedSections: relatedSections,
      SystemSection: systemSection,
      DefaultLayoutMode: ResolveChromeLayoutMode({ SectionCount: totalSectionCount }),
    };
  }

  /**
   * Whether the user may read a field, declared columns hidden because of what they read included
   * (fails closed when reading the field can be restricted and the user is missing).
   */
  public static CanUserReadField(
    field: EntityFieldInfo,
    entityInfo: EntityInfo,
    contextUser?: UserInfo | null,
  ): boolean {
    if (!entityInfo.EffectiveReadFieldSecurityApplies || !entityInfo.IsReadRestrictable(field)) {
      return true;
    }
    if (!contextUser) {
      return false;
    }
    return entityInfo.IsFieldReadableByUser(field.Name, contextUser);
  }

  /** Evaluates Field-Level Security write access for a field on create or update. */
  public static CanUserWriteField(
    field: EntityFieldInfo,
    entityInfo: EntityInfo,
    contextUser?: UserInfo | null,
    isNewRecord = false,
  ): boolean {
    // Allow natural/user-supplied primary keys on new records when not auto-increment and no default value
    const isWritableNewNaturalPk =
      isNewRecord &&
      field.IsPrimaryKey &&
      !field.AutoIncrement &&
      IsFieldValueEmpty(field.DefaultValue) &&
      field.AllowUpdateAPI !== false;

    if (field.ReadOnly && !isWritableNewNaturalPk) {
      return false;
    }
    if (!entityInfo.EnableFieldLevelSecurity || !field.HasFieldPermissions) {
      return true;
    }
    if (!contextUser) {
      return false;
    }
    const perms = field.GetUserFieldPermissions(contextUser, entityInfo.EnableFieldLevelSecurity);
    return isNewRecord ? perms.CanCreate : perms.CanUpdate;
  }

  /** Maps a single `EntityFieldInfo` to a canonical L0 `FormFieldSchema`. */
  public static MapFieldToSchema(
    field: EntityFieldInfo,
    entityInfo: EntityInfo,
    contextUser?: UserInfo | null,
    isNewRecord = false,
    claimedByContribution?: string,
  ): FormFieldSchema {
    const isSystem =
      field.Name.startsWith('__mj_') ||
      field.IsSpecialDateField ||
      field.IsSpecialUserAuditField;

    const canWrite = MJFormSchemaAdapter.CanUserWriteField(field, entityInfo, contextUser, isNewRecord);
    const editorKind = MJFormSchemaAdapter.InferEditorKind(field, !canWrite);
    const linkType = MJFormSchemaAdapter.inferLinkType(field, editorKind);
    const options = MJFormSchemaAdapter.extractFieldOptions(field);
    const columnSpan =
      editorKind === 'textarea' ||
      editorKind === 'code' ||
      editorKind === 'html' ||
      editorKind === 'markdown'
        ? 2
        : 1;

    return {
      Name: field.Name,
      DisplayName: field.DisplayNameOrName,
      Description: field.Description ?? undefined,
      Category: field.Category ?? undefined,
      EditorKind: editorKind,
      // Include writable IS-A parent fields (IsVirtual=true, AllowUpdateAPI=true) in Required check
      Required: !field.AllowsNull && !isSystem && (canWrite || !field.IsVirtual) && (!field.IsPrimaryKey || (isNewRecord && canWrite)),
      AllowsNull: Boolean(field.AllowsNull),
      ReadOnly: !canWrite,
      Hidden: false,
      ClaimedByContribution: claimedByContribution,
      IsPrimaryKey: Boolean(field.IsPrimaryKey),
      IsVirtual: Boolean(field.IsVirtual),
      IsSystem: isSystem,
      MaxLength: field.MaxLength > 0 ? field.MaxLength : undefined,
      DecimalPlaces: field.Scale > 0 ? field.Scale : undefined,
      ColumnSpan: columnSpan,
      Options: options.length > 0 ? options : undefined,
      RelatedEntityName: field.RelatedEntity ?? undefined,
      RelatedEntityFieldName: field.RelatedEntityFieldName ?? undefined,
      DefaultInView: Boolean(field.DefaultInView),
      Sequence: field.Sequence,
      CodeLanguage: field.CodeType ? field.CodeType.toLowerCase() : undefined,
      LinkType: linkType,
    };
  }

  /** Infers the canonical `FormEditorKind` from SQL/TS types, ExtendedType, FKs, and value lists. */
  public static InferEditorKind(field: EntityFieldInfo, isReadOnly: boolean): FormEditorKind {
    if (field.RelatedEntity && field.RelatedEntity.trim().length > 0) {
      return 'fk-autocomplete';
    }

    if (field.EntityFieldValues && field.EntityFieldValues.length > 0) {
      return 'dropdown';
    }

    const extended = (field.ExtendedType ?? '').toLowerCase();
    if (extended === 'code') return 'code';
    if (extended === 'html') return 'html';
    if (extended === 'markdown') return 'markdown';
    if (extended === 'color') return 'color';
    if (extended === 'image' || extended === 'imageurl') return 'image';
    if (extended === 'url' || extended === 'email' || extended === 'tel') return 'link';

    if (field.TSType === EntityFieldTSType.Boolean) {
      return 'checkbox';
    }

    const sqlType = (field.Type ?? '').toLowerCase();
    if (sqlType === 'money' || sqlType === 'smallmoney') {
      return 'currency';
    }

    if (field.TSType === EntityFieldTSType.Number) {
      return 'number';
    }

    if (field.TSType === EntityFieldTSType.Date) {
      return sqlType === 'date' ? 'date' : 'datetime';
    }

    if (
      field.Length < 0 ||
      field.MaxLength > TEXTAREA_MIN_LENGTH ||
      sqlType === 'text' ||
      sqlType === 'ntext'
    ) {
      return 'textarea';
    }

    if (isReadOnly && field.IsPrimaryKey) {
      return 'readonly';
    }

    return 'textbox';
  }

  private static inferLinkType(field: EntityFieldInfo, editorKind: FormEditorKind): FormLinkType {
    if (editorKind === 'fk-autocomplete' || (field.RelatedEntity && field.RelatedEntity.length > 0)) {
      return 'record';
    }
    const extended = (field.ExtendedType ?? '').toLowerCase();
    if (extended === 'email') return 'email';
    if (extended === 'url') return 'url';
    if (extended === 'tel') return 'phone';
    return null;
  }

  private static extractFieldOptions(field: EntityFieldInfo): FormFieldOption[] {
    if (!field.EntityFieldValues || field.EntityFieldValues.length === 0) {
      return [];
    }
    return [...field.EntityFieldValues]
      .sort((a, b) => a.Sequence - b.Sequence)
      .map((item) => ({
        Value: item.Value,
        Label: item.Code && item.Code !== item.Value ? item.Code : item.Value,
        Sequence: item.Sequence,
      }));
  }

  private static isRedundantJoinedDisplayField(field: EntityFieldInfo, entityInfo: EntityInfo): boolean {
    if (!field.IsVirtual || field.AllowUpdateAPI) {
      return false;
    }
    const lowerName = field.Name.toLowerCase();
    return entityInfo.Fields.some(
      (candidate) =>
        Boolean(candidate.RelatedEntity) &&
        candidate.RelatedEntityNameFieldMap?.toLowerCase() === lowerName,
    );
  }

  private static buildRelatedSections(entityInfo: EntityInfo): FormRelatedSectionSchema[] {
    const visible = entityInfo.RelatedEntities.filter((rel) => rel.DisplayInForm);
    return visible
      .sort((a, b) => (a.Sequence ?? 0) - (b.Sequence ?? 0) || a.RelatedEntity.localeCompare(b.RelatedEntity))
      .map((rel: EntityRelationshipInfo, idx: number): FormRelatedSectionSchema => {
        const displayName = (rel.DisplayName ?? '').trim() || rel.RelatedEntity;
        const joinField = (rel.RelatedEntityJoinField ?? '').replace(/^\[|\]$/g, '');
        const key = ToFormSectionKey(`${rel.RelatedEntity}_${joinField || idx}`);
        const relType = (rel.Type ?? '').trim().toLowerCase() === 'many to many' ? 'ManyToMany' : 'OneToMany';
        return {
          SectionKey: key,
          RelatedEntityName: rel.RelatedEntity,
          RelatedEntityDisplayName: displayName,
          JoinField: joinField,
          EntityKeyField: rel.EntityKeyField ?? undefined,
          RelationshipType: relType,
          JoinView: rel.JoinView ?? undefined,
          JoinEntityJoinField: rel.JoinEntityJoinField ?? undefined,
          JoinEntityInverseJoinField: rel.JoinEntityInverseJoinField ?? undefined,
          Order: idx,
          Icon: 'fa-solid fa-table-list',
          ShowCount: ReadRelationshipShowCount(rel.Configuration, entityInfo.Configuration),
          WhenEmpty: ReadRelationshipWhenEmpty(rel.Configuration, entityInfo.Configuration),
        };
      });
  }

  private static inferSectionIcon(categoryName: string): string {
    const lower = categoryName.toLowerCase();
    if (lower.includes('contact') || lower.includes('email') || lower.includes('phone')) {
      return 'fa-solid fa-address-book';
    }
    if (lower.includes('billing') || lower.includes('payment') || lower.includes('financ')) {
      return 'fa-solid fa-credit-card';
    }
    if (lower.includes('address') || lower.includes('location')) {
      return 'fa-solid fa-location-dot';
    }
    if (lower.includes('setting') || lower.includes('config')) {
      return 'fa-solid fa-sliders';
    }
    return 'fa-solid fa-circle-info';
  }
}
