import type { FormWhenEmptyMode } from './form-schema.js';

export type FormPanelSlot =
  | 'header'
  | 'top-area'
  | 'before-fields'
  | 'after-fields'
  | 'after-related'
  | 'after-everything';

export type DeclarativeContributionKind =
  | 'kpi-strip'
  | 'field-group'
  | 'related-view'
  | 'embedded-display';

export type DeclarativeKpiTone = 'default' | 'brand' | 'success' | 'warning' | 'error' | 'info';

export type DeclarativeKpiFormat = 'number' | 'currency' | 'percent' | 'text';

export interface DeclarativeKpiItem {
  Key: string;
  Label: string;
  FieldName?: string;
  StaticValue?: string | number;
  Format?: DeclarativeKpiFormat;
  CurrencySymbol?: string;
  Icon?: string;
  Tone?: DeclarativeKpiTone;
}

export interface DeclarativeContributionBase {
  Key: string;
  Title: string;
  Subtitle?: string;
  Icon?: string;
  EntityNames?: readonly string[];
  Slot: FormPanelSlot;
  SortKey?: number;
  Priority?: number;
  ReplacesSectionKey?: string;
  ReplacesFieldNames?: readonly string[];
  WhenEmpty?: FormWhenEmptyMode;
  ShowCount?: boolean;
}

export interface KpiStripContribution extends DeclarativeContributionBase {
  Kind: 'kpi-strip';
  Items: readonly DeclarativeKpiItem[];
}

export interface FieldGroupContribution extends DeclarativeContributionBase {
  Kind: 'field-group';
  FieldNames: readonly string[];
  Columns?: 1 | 2;
}

export interface RelatedViewContribution extends DeclarativeContributionBase {
  Kind: 'related-view';
  RelatedEntityName: string;
  JoinField: string;
  SavedViewId?: string;
  ExtraFilter?: string;
  DisplayMode?: 'grid' | 'cards' | 'timeline';
  MaxRows?: number;
}

export interface EmbeddedDisplayContribution extends DeclarativeContributionBase {
  Kind: 'embedded-display';
  DisplayType: 'summary-card' | 'badge-list' | 'markdown';
  TemplateText?: string;
  FieldNames?: readonly string[];
}

export type DeclarativeFormContribution =
  | KpiStripContribution
  | FieldGroupContribution
  | RelatedViewContribution
  | EmbeddedDisplayContribution;
