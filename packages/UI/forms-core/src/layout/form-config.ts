import type { FormWidthMode } from '../types/form-schema.js';

/**
 * Pure L0 toolbar configuration knobs shared across Angular, React, and Svelte forms.
 */
export interface FormToolbarConfigSpec {
  ShowEditButton?: boolean;
  ShowSaveButton?: boolean;
  ShowCancelButton?: boolean;
  ShowDeleteButton?: boolean;
  ShowRefreshButton?: boolean;
  ShowFavoriteButton?: boolean;
  ShowHistoryButton?: boolean;
  ShowListButton?: boolean;
  ShowTagsButton?: boolean;
  ShowCloneButton?: boolean;
  ShowSectionSearch?: boolean;
  ShowWidthToggle?: boolean;
  ShowLayoutToggle?: boolean;
}

/**
 * Per-instance configuration for an entity form, independent of surface chrome
 * (full-page tab, modal dialog, slide-in drawer, or grid master-detail row).
 */
export interface FormConfigSpec {
  Toolbar?: Partial<FormToolbarConfigSpec> | null;
  ShowRelatedEntities?: boolean;
  CollapsibleSections?: boolean;
  HiddenSectionKeys?: readonly string[];
  VisibleSectionKeys?: readonly string[];
  WidthMode?: FormWidthMode;
  EnableRecordLinks?: boolean;
  StartInEditMode?: boolean;
}

export const TAB_FORM_CONFIG_SPEC: FormConfigSpec = {
  Toolbar: undefined,
  ShowRelatedEntities: true,
  CollapsibleSections: true,
  WidthMode: 'centered',
  EnableRecordLinks: true,
};

export const DIALOG_FORM_CONFIG_SPEC: FormConfigSpec = {
  Toolbar: null,
  ShowRelatedEntities: false,
  CollapsibleSections: true,
  WidthMode: 'centered',
  EnableRecordLinks: false,
};

export const SLIDEIN_FORM_CONFIG_SPEC: FormConfigSpec = {
  Toolbar: null,
  ShowRelatedEntities: false,
  CollapsibleSections: true,
  WidthMode: 'full-width',
  EnableRecordLinks: false,
};

/** Whether the in-form toolbar should render. Explicit `Toolbar: null` hides it. */
export function ResolveFormShowToolbar(config: FormConfigSpec | null | undefined): boolean {
  return config?.Toolbar !== null;
}

/** Merges a config toolbar partial over a base toolbar configuration. */
export function ResolveFormToolbarConfig<T extends Record<string, unknown>>(
  base: T,
  override: Partial<T> | null | undefined,
): T {
  if (!override) return base;
  return { ...base, ...override };
}

/** Whether related-entity sections are visible. Defaults to true. */
export function ResolveFormShowRelatedEntities(config: FormConfigSpec | null | undefined): boolean {
  return config?.ShowRelatedEntities !== false;
}

/** Whether section headers can collapse/expand. Defaults to true. */
export function ResolveFormCollapsibleSections(config: FormConfigSpec | null | undefined): boolean {
  return config?.CollapsibleSections !== false;
}

/** Resolves width mode, falling back to centered. */
export function ResolveFormWidthMode(
  config: FormConfigSpec | null | undefined,
  fallback: FormWidthMode = 'centered',
): FormWidthMode {
  return config?.WidthMode ?? fallback;
}

/** Whether FK record links emit navigation events. Defaults to true. */
export function ResolveFormEnableRecordLinks(config: FormConfigSpec | null | undefined): boolean {
  return config?.EnableRecordLinks !== false;
}

/**
 * Evaluates whether a section key should render given show-related, allow-list,
 * and deny-list settings. `VisibleSectionKeys` takes precedence over `HiddenSectionKeys`.
 */
export function IsFormSectionVisible(
  sectionKey: string,
  isRelatedEntity: boolean,
  options: {
    ShowRelatedEntities?: boolean;
    VisibleSectionKeys?: readonly string[];
    HiddenSectionKeys?: readonly string[];
  },
): boolean {
  if (isRelatedEntity && options.ShowRelatedEntities === false) {
    return false;
  }
  if (options.VisibleSectionKeys && options.VisibleSectionKeys.length > 0) {
    return options.VisibleSectionKeys.includes(sectionKey);
  }
  if (options.HiddenSectionKeys && options.HiddenSectionKeys.length > 0) {
    return !options.HiddenSectionKeys.includes(sectionKey);
  }
  return true;
}
