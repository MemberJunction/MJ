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
  Type: string;
  Required: boolean;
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
  entityName: { Type: 'string', Required: true },
  primaryKey: { Type: `${FORM_RECORD_TYPE} | null`, Required: true },
  record: { Type: FORM_RECORD_TYPE, Required: true },
  entityMetadata: {
    Type: '{ fields: Array<{ Name: string; Type?: string; AllowsNull?: boolean; [key: string]: MJJsonValue | undefined }>; displayName: string; nameField?: string }',
    Required: true,
  },
  mode: { Type: "'view' | 'edit' | 'create'", Required: true },
  canEdit: { Type: 'boolean', Required: true },
  canDelete: { Type: 'boolean', Required: true },
  canCreate: { Type: 'boolean', Required: true },
};

/** Props {@link FormPanelHostProps} adds on top of {@link FormHostProps}. */
type FormPanelExtraKeys = Exclude<keyof FormPanelHostProps, keyof FormHostProps>;

/** Text twin of the form-panel-only props of {@link FormPanelHostProps}. */
const FORM_PANEL_EXTRA_PROPS: Readonly<Record<FormPanelExtraKeys, HostRolePropDeclaration>> = {
  contribution: {
    Type: "{ key: string; slot: string; title: string; presentation: string; configuration: Record<string, MJJsonValue> }",
    Required: true,
  },
  related: {
    Type: '{ entityName: string; joinField?: string; viewParams: { EntityName: string; ExtraFilter: string; OrderBy?: string }; newRecordValues: Record<string, MJJsonValue> }',
    Required: false,
  },
  isExpanded: { Type: 'boolean', Required: true },
  layout: { Type: "'accordion' | 'left-nav'", Required: true },
};

const WIDGET_RECORD_KEY_TYPE =
  'ReadonlyArray<{ fieldName: string; value: string | number }> | Readonly<Record<string, string | number>>';

/** Text twin of {@link WidgetHostProps}; same drift guarantee as {@link FORM_HOST_PROPS}. */
const WIDGET_HOST_PROPS: Readonly<Record<keyof WidgetHostProps, HostRolePropDeclaration>> = {
  componentRole: { Type: "'widget'", Required: true },
  surface: { Type: literalUnion(WIDGET_SURFACES), Required: true },
  placementId: { Type: 'string', Required: true },
  sizeClass: { Type: `MJOpenAxis<${literalUnion(WIDGET_STANDARD_SIZE_CLASSES)}>`, Required: true },
  hostContext: {
    Type: "{ applicationId?: string; applicationName?: string; dashboardId?: string; organizationId?: string; userId?: string; themeMode?: 'light' | 'dark' | 'system'; locale?: string; timezone?: string; isReadOnly?: boolean; isCompact?: boolean; metadata?: Readonly<Record<string, MJJsonValue>> }",
    Required: true,
  },
  userSettings: { Type: 'Readonly<Record<string, MJJsonValue>>', Required: true },
  settingsSchema: { Type: 'Record<string, MJJsonValue>', Required: false },
  onOpenRecord: {
    Type: `(request: { entityName: string; primaryKey: ${WIDGET_RECORD_KEY_TYPE}; openMode?: 'default' | 'tab' | 'drawer' | 'modal' }) => void | Promise<void>`,
    Required: true,
  },
  onInvokeAction: {
    Type: '(request: { actionName: string; actionId?: string; params?: Record<string, MJJsonValue> }) => Promise<{ success: boolean; resultCode?: string; message?: string; output?: Record<string, MJJsonValue> }>',
    Required: true,
  },
  onNotify: {
    Type: "(request: { message: string; severity?: 'none' | 'success' | 'error' | 'warning' | 'info'; hideAfterMs?: number }) => void",
    Required: true,
  },
  onSaveUserSettings: { Type: '(settings: Record<string, MJJsonValue>) => Promise<void> | void', Required: true },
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
