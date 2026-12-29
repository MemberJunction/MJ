/**
 * Canonical L0 framework-free, MJ-free form layout schema types.
 *
 * Describes sections, fields, related sections, and system metadata in a
 * declarative structure that any UI framework (Angular, React, Svelte, or
 * vanilla DOM) can render identically.
 */

export type FormEditorKind =
  | 'textbox'
  | 'textarea'
  | 'number'
  | 'currency'
  | 'date'
  | 'datetime'
  | 'checkbox'
  | 'dropdown'
  | 'fk-autocomplete'
  | 'code'
  | 'html'
  | 'markdown'
  | 'color'
  | 'image'
  | 'link'
  | 'readonly';

export type FormLinkType = 'url' | 'email' | 'phone' | 'record' | null;

export type FormSectionVariant = 'fields' | 'related-entity' | 'system' | 'contribution';

export type FormWhenEmptyMode = 'show' | 'hide' | 'more';

export type FormChromeLayoutMode = 'accordion' | 'left-nav';

export type FormWidthMode = 'centered' | 'full-width';

export type FormFieldColumnSpan = 1 | 2;

export type FormRelationshipKind = 'OneToMany' | 'ManyToMany';

export interface FormFieldOption {
  Value: string;
  Label: string;
  Sequence?: number;
}

export interface FormFieldSchema {
  Name: string;
  DisplayName: string;
  Description?: string;
  Category?: string;
  EditorKind: FormEditorKind;
  Required: boolean;
  AllowsNull: boolean;
  ReadOnly: boolean;
  Hidden: boolean;
  /** Contribution key claiming this field (omitted from native sections, still available to contributions). */
  ClaimedByContribution?: string;
  IsPrimaryKey: boolean;
  IsVirtual: boolean;
  IsSystem: boolean;
  MaxLength?: number;
  MinValue?: number;
  MaxValue?: number;
  DecimalPlaces?: number;
  CurrencySymbol?: string;
  ColumnSpan: FormFieldColumnSpan;
  Options?: readonly FormFieldOption[];
  RelatedEntityName?: string;
  RelatedEntityFieldName?: string;
  DefaultInView: boolean;
  Sequence: number;
  Placeholder?: string;
  CodeLanguage?: string;
  LinkType: FormLinkType;
}

export interface FormRelatedSectionSchema {
  SectionKey: string;
  RelatedEntityName: string;
  RelatedEntityDisplayName: string;
  JoinField: string;
  /** Optional parent-entity join column when the relationship joins on a non-PK field. */
  EntityKeyField?: string;
  RelationshipType: FormRelationshipKind;
  JoinView?: string;
  JoinEntityJoinField?: string;
  JoinEntityInverseJoinField?: string;
  Filter?: string;
  Order: number;
  Icon?: string;
  ShowCount: boolean;
  WhenEmpty: FormWhenEmptyMode;
}

export interface FormSectionSchema {
  Key: string;
  Name: string;
  Icon?: string;
  Description?: string;
  Order: number;
  DefaultExpanded: boolean;
  Variant: FormSectionVariant;
  Fields: readonly FormFieldSchema[];
  RelatedSection?: FormRelatedSectionSchema;
  ContributionKey?: string;
}

export interface IFormLayoutSchema {
  EntityName: string;
  DisplayName: string;
  Description?: string;
  Icon?: string;
  PrimaryKeyFields: readonly string[];
  NameField?: string;
  Sections: readonly FormSectionSchema[];
  RelatedSections: readonly FormRelatedSectionSchema[];
  SystemSection?: FormSectionSchema;
  DefaultLayoutMode: FormChromeLayoutMode;
}
