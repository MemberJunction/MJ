/**
 * Pure L1R `<RecordCard />` containment wrapper delegating directly to
 * `@memberjunction/display-core/dom` `RenderRecordCardDom`.
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  InferExportColumnsFromRows,
  SchemaFieldsToExportColumns,
  type CardTemplate,
  type DisplayRecord,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import {
  ExecuteTabularExportDownload,
  RenderRecordCardDom,
  type CardSlotHooks,
  type ExportMenuFormat,
} from '@memberjunction/display-core/dom';
import { DisplayExportMenu } from './DisplayExportMenu.js';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** L1 security host options for {@link RecordCard}. */
export interface RecordCardHostProps {
  DeniedFields?: ReadonlySet<string> | readonly string[];
}

/** Strict-PascalCase props for {@link RecordCard}. */
export interface RecordCardProps extends RecordCardHostProps {
  Record: DisplayRecord;
  RecordKey: string;
  Schema?: IDatasetSchema | null;
  Template?: CardTemplate | null;
  Selected?: boolean;
  ShowQuickActions?: boolean;
  /** Set to `false` to hide the built-in user-facing Export menu control. Defaults to `false` on standalone RecordCard. */
  ShowExport?: boolean;
  /** Optional explicit title used for downloaded export filenames. */
  ExportTitle?: string;
  ClassName?: string;
  Style?: CSSProperties;
  AriaLabel?: string;
  AriaLabelledBy?: string;
  RenderCardBody?: (record: DisplayRecord, template: CardTemplate | null) => ReactNode;
  RenderCardActions?: (record: DisplayRecord, recordKey: string) => ReactNode;
  OnActivate?: (record: DisplayRecord, recordKey: string) => void;
  OnToggleSelect?: (record: DisplayRecord, recordKey: string) => void;
}

interface CardPortalState {
  BodyContainer: HTMLElement | null;
  ActionsContainer: HTMLElement | null;
}

interface TrackedListener {
  Target: EventTarget;
  Type: string;
  Listener: EventListenerOrEventListenerObject;
}

/** Standalone pure-DOM contained record card sharing identical DOM & CSS with `MJCardGalleryController`. */
export function RecordCard(props: RecordCardProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const [portalState, setPortalState] = useState<CardPortalState>({
    BodyContainer: null,
    ActionsContainer: null,
  });

  const hasCustomBody = Boolean(props.RenderCardBody);
  const hasCustomActions = Boolean(props.RenderCardActions);

  useIsomorphicLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const listeners: TrackedListener[] = [];
    let bodyContainer: HTMLElement | null = null;
    let actionsContainer: HTMLElement | null = null;

    const slots: Partial<CardSlotHooks> = {};
    if (hasCustomBody) {
      slots.RenderCardBody = (container) => {
        bodyContainer = container;
      };
    }
    if (hasCustomActions) {
      slots.RenderCardActions = (container) => {
        actionsContainer = container;
      };
    }

    const deniedSet = props.DeniedFields
      ? new Set(Array.from(props.DeniedFields, (f) => f.trim().toLowerCase()))
      : undefined;

    host.textContent = '';
    const cardEl = RenderRecordCardDom(host.ownerDocument, {
      Record: props.Record,
      CardKey: props.RecordKey,
      Schema: props.Schema ?? null,
      Template: props.Template ?? null,
      Selected: Boolean(props.Selected),
      ShowQuickActions: props.ShowQuickActions !== false,
      ShowSelectionCheckbox: Boolean(props.OnToggleSelect),
      DeniedFields: deniedSet,
      Slots: slots,
      RegisterListener: (target, type, listener) => {
        target.addEventListener(type, listener);
        listeners.push({ Target: target, Type: type, Listener: listener });
      },
      OnToggleSelect: (cardKey, record) => {
        propsRef.current.OnToggleSelect?.(record, cardKey);
      },
      OnOpen: (cardKey, record) => {
        propsRef.current.OnActivate?.(record, cardKey);
      },
      OnAction: (cardKey, _actionId, record) => {
        propsRef.current.OnActivate?.(record, cardKey);
      },
    });

    if (props.AriaLabelledBy) {
      cardEl.setAttribute('aria-labelledby', props.AriaLabelledBy);
      cardEl.removeAttribute('aria-label');
    } else if (props.AriaLabel) {
      cardEl.setAttribute('aria-label', props.AriaLabel);
    }

    host.appendChild(cardEl);
    setPortalState({ BodyContainer: bodyContainer, ActionsContainer: actionsContainer });

    return () => {
      for (const item of listeners) {
        item.Target.removeEventListener(item.Type, item.Listener);
      }
      host.textContent = '';
      setPortalState({ BodyContainer: null, ActionsContainer: null });
    };
  }, [
    props.Record,
    props.RecordKey,
    props.Schema,
    props.Template,
    props.Selected,
    props.ShowQuickActions,
    props.AriaLabel,
    props.AriaLabelledBy,
    props.DeniedFields,
    hasCustomBody,
    hasCustomActions,
  ]);

  const handleRecordExport = async (format: ExportMenuFormat): Promise<void> => {
    if (format === 'png') return;
    const doc = hostRef.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    const denied = new Set(Array.from(props.DeniedFields ?? [], (f) => f.trim().toLowerCase()));
    const cleanRecord: DisplayRecord = {};
    for (const [k, v] of Object.entries(props.Record)) {
      if (!denied.has(k.toLowerCase())) cleanRecord[k] = v;
    }
    const visibleSchemaFields = props.Schema?.Fields.filter((f) => !denied.has(f.Name.toLowerCase())) ?? [];
    const columns =
      visibleSchemaFields.length > 0
        ? SchemaFieldsToExportColumns(visibleSchemaFields)
        : InferExportColumnsFromRows([cleanRecord]);
    const title = props.ExportTitle?.trim() || props.Schema?.DisplayName?.trim() || props.AriaLabel?.trim() || 'Record';
    ExecuteTabularExportDownload(doc, format, { Columns: columns, Rows: [cleanRecord] }, title);
  };

  return (
    <>
      {props.ShowExport ? (
        <div className="mj-display-export-slot" data-mj-export-slot="true">
          <DisplayExportMenu
            Label={props.ExportTitle?.trim() || props.Schema?.DisplayName?.trim() || props.AriaLabel?.trim() || 'Record'}
            Formats={['csv', 'xlsx']}
            OnExport={handleRecordExport}
          />
        </div>
      ) : null}
      <div
        ref={hostRef}
        className={props.ClassName ? `mj-react-l1-host ${props.ClassName}` : 'mj-react-l1-host'}
        style={props.Style}
      />
      {portalState.BodyContainer && portalState.BodyContainer.isConnected && props.RenderCardBody
        ? createPortal(props.RenderCardBody(props.Record, props.Template ?? null), portalState.BodyContainer)
        : null}
      {portalState.ActionsContainer && portalState.ActionsContainer.isConnected && props.RenderCardActions
        ? createPortal(props.RenderCardActions(props.Record, props.RecordKey), portalState.ActionsContainer)
        : null}
    </>
  );
}
