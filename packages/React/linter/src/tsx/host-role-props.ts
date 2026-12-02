import {
  WIDGET_STANDARD_SIZE_CLASSES,
  WIDGET_SURFACES,
  type ComponentSpec,
  type WidgetHostProps,
} from '@memberjunction/interactive-component-types';
import type { FormHostProps, FormPanelHostProps } from '@memberjunction/interactive-component-types/forms';

/**
 * One host prop emitted into the generated `Props` interface for a role-bearing component.
 */
export interface HostRolePropDeclaration {
  /** TypeScript type text, written against the generated declaration prelude. */
  type: string;
  required: boolean;
}

function literalUnion(values: readonly string[]): string {
  return values.map((v) => `'${v}'`).join(' | ');
}

/** Shared declaration text for the plain-object snapshots the form host hands the component. */
const FORM_RECORD_TYPE = 'Record<string, MJRunViewCellValue>';

/**
 * Text twin of {@link FormHostProps}. Typed as `Record<keyof FormHostProps, …>` so a prop added to
 * the runtime contract fails this package's build until the declaration learns about it.
 */
const FORM_HOST_PROPS: Readonly<Record<keyof FormHostProps, HostRolePropDeclaration>> = {
  entityName: { type: 'string', required: true },
  primaryKey: { type: `${FORM_RECORD_TYPE} | null`, required: true },
  record: { type: FORM_RECORD_TYPE, required: true },
  entityMetadata: {
    type: '{ fields: Array<{ Name: string; Type?: string; AllowsNull?: boolean; [key: string]: MJJsonValue | undefined }>; displayName: string; nameField?: string }',
    required: true,
  },
  mode: { type: "'view' | 'edit' | 'create'", required: true },
  canEdit: { type: 'boolean', required: true },
  canDelete: { type: 'boolean', required: true },
  canCreate: { type: 'boolean', required: true },
};

/** Props {@link FormPanelHostProps} adds on top of {@link FormHostProps}. */
type FormPanelExtraKeys = Exclude<keyof FormPanelHostProps, keyof FormHostProps>;

/** Text twin of the form-panel-only props of {@link FormPanelHostProps}. */
const FORM_PANEL_EXTRA_PROPS: Readonly<Record<FormPanelExtraKeys, HostRolePropDeclaration>> = {
  contribution: {
    type: "{ key: string; slot: string; title: string; presentation: string; configuration: Record<string, MJJsonValue> }",
    required: true,
  },
  related: {
    type: '{ entityName: string; joinField?: string; viewParams: { EntityName: string; ExtraFilter: string; OrderBy?: string }; newRecordValues: Record<string, MJJsonValue> }',
    required: false,
  },
  isExpanded: { type: 'boolean', required: true },
  layout: { type: "'accordion' | 'left-nav'", required: true },
};

const WIDGET_RECORD_KEY_TYPE =
  'ReadonlyArray<{ fieldName: string; value: string | number }> | Readonly<Record<string, string | number>>';

/** Text twin of {@link WidgetHostProps}; same drift guarantee as {@link FORM_HOST_PROPS}. */
const WIDGET_HOST_PROPS: Readonly<Record<keyof WidgetHostProps, HostRolePropDeclaration>> = {
  componentRole: { type: "'widget'", required: true },
  surface: { type: literalUnion(WIDGET_SURFACES), required: true },
  placementId: { type: 'string', required: true },
  sizeClass: { type: `MJOpenAxis<${literalUnion(WIDGET_STANDARD_SIZE_CLASSES)}>`, required: true },
  hostContext: {
    type: "{ applicationId?: string; applicationName?: string; dashboardId?: string; organizationId?: string; userId?: string; themeMode?: 'light' | 'dark' | 'system'; locale?: string; timezone?: string; isReadOnly?: boolean; isCompact?: boolean; metadata?: Readonly<Record<string, MJJsonValue>> }",
    required: true,
  },
  userSettings: { type: 'Readonly<Record<string, MJJsonValue>>', required: true },
  settingsSchema: { type: 'Record<string, MJJsonValue>', required: false },
  onOpenRecord: {
    type: `(request: { entityName: string; primaryKey: ${WIDGET_RECORD_KEY_TYPE}; openMode?: 'default' | 'tab' | 'drawer' | 'modal' }) => void | Promise<void>`,
    required: true,
  },
  onInvokeAction: {
    type: '(request: { actionName: string; actionId?: string; params?: Record<string, MJJsonValue> }) => Promise<{ success: boolean; resultCode?: string; message?: string; output?: Record<string, MJJsonValue> }>',
    required: true,
  },
  onNotify: {
    type: "(request: { message: string; severity?: 'none' | 'success' | 'error' | 'warning' | 'info'; hideAfterMs?: number }) => void",
    required: true,
  },
  onSaveUserSettings: { type: '(settings: Record<string, MJJsonValue>) => Promise<void> | void', required: true },
};

/**
 * Returns the host props the runtime passes to a component because of its `componentRole`
 * (`form`, `form-panel`, `widget`), or an empty map for roles with no extra host contract.
 */
export function ResolveHostRoleProps(
  spec: Pick<ComponentSpec, 'componentRole'>,
): ReadonlyMap<string, HostRolePropDeclaration> {
  switch (spec.componentRole) {
    case 'form':
      return new Map(Object.entries(FORM_HOST_PROPS));
    case 'form-panel':
      return new Map([...Object.entries(FORM_HOST_PROPS), ...Object.entries(FORM_PANEL_EXTRA_PROPS)]);
    case 'widget':
      return new Map(Object.entries(WIDGET_HOST_PROPS));
    default:
      return new Map();
  }
}
