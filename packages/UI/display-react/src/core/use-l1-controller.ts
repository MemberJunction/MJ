/**
 * Shared React pure-containment hook mounting any `@memberjunction/display-core/dom`
 * (`L1`) controller inside a `<div className="mj-react-l1-host" />` host element.
 *
 * Responsibilities:
 * - Instantiates the L1 controller once and updates reactively via `controller.Update(...)`
 * - Bridges L1 `Before*` / `After*` events via latest-callback refs (zero listener churn)
 * - Exposes the full `DisplayWidgetHandle` imperative API via `useImperativeHandle`
 * - Bridges React slot render props (`RenderEmpty`, `RenderTooltip`, and modality slots)
 *   into L1-owned slot `HTMLElement` containers via `createPortal`
 * - Observes L1 live-region announcements and forwards them to `OnAnnouncement`
 * - Calls `controller.Destroy()` deterministically on unmount (StrictMode-safe)
 */

import {
  createElement,
  Fragment,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ForwardedRef,
  type MutableRefObject,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { SubscribeAnnouncements, type StructuralDocument } from '@memberjunction/ui-primitives-core/core';
import type {
  DisplayRecord,
  HierarchyNodeInput,
  IDatasetSchema,
} from '@memberjunction/display-core';
import {
  ExecuteImageExportDownload,
  ExecuteTabularExportDownload,
  type BaseDisplayController,
  type BaseDisplayControllerState,
  type BaseDisplayEventMap,
  type DisplaySlotHooks,
  type ExportMenuFormat,
} from '@memberjunction/display-core/dom';
import { DisplayExportMenu } from '../components/DisplayExportMenu.js';
import {
  AfterExportEventArgs,
  AfterSelectionChangeEventArgs,
  BeforeExportEventArgs,
  BeforeSelectionChangeEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from './events.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from './handle.js';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** Portal entry binding a React element into an L1-created slot container. */
export interface L1PortalEntry {
  readonly Id: string;
  readonly Container: HTMLElement;
  readonly Element: ReactNode;
}

/** Collector passed to slot hooks to register React portals inside L1 DOM containers. */
export interface L1PortalCollector {
  RegisterPortal(container: HTMLElement, element: ReactNode): void;
}

/** Options configuring {@link UseL1Controller} for a concrete L1 modality controller. */
export interface UseL1ControllerOptions<
  TConfig extends object,
  TState extends BaseDisplayControllerState<TConfig>,
  TEventMap extends BaseDisplayEventMap<TState>,
  TController extends BaseDisplayController<TConfig, TState, TEventMap>,
> {
  SourceName: string;
  CreateController: (portals: L1PortalCollector) => TController;
  RecreateKey: string;
  Records: readonly DisplayRecord[];
  Schema?: IDatasetSchema | null;
  Config: TConfig;
  KeyField?: string;
  DeniedFields?: ReadonlySet<string> | readonly string[];
  AriaLabel?: string;
  KeyboardNavigation?: boolean;
  EmptyMessage?: string;
  SelectedKeys?: readonly string[];
  /** Optional dependency key that re-runs {@link SyncController} when widget-specific controlled props change. */
  SyncKey?: string;
  SyncController?: (controller: TController) => void;
  BindEvents?: (controller: TController) => () => void;
  CommonProps: CommonDisplayWidgetProps;
  Ref: ForwardedRef<DisplayWidgetHandle>;
}

/** Result returned by {@link UseL1Controller}. */
export interface UseL1ControllerResult<TController> {
  HostRef: RefObject<HTMLDivElement | null>;
  ControllerRef: MutableRefObject<TController | null>;
  Portals: ReactNode;
}

/** Builds shared `DisplaySlotHooks` (`RenderEmpty`, `RenderTooltip`) backed by a latest-props ref. */
export function BuildBaseSlots(
  commonRef: MutableRefObject<CommonDisplayWidgetProps>,
  portals: L1PortalCollector,
): Partial<DisplaySlotHooks> {
  const slots: Partial<DisplaySlotHooks> = {};
  if (commonRef.current.RenderEmpty) {
    slots.RenderEmpty = (container: HTMLElement) => {
      const renderFn = commonRef.current.RenderEmpty;
      if (renderFn) {
        portals.RegisterPortal(container, renderFn());
      }
    };
  }
  if (commonRef.current.RenderTooltip) {
    slots.RenderTooltip = (container: HTMLElement, record: DisplayRecord) => {
      const renderFn = commonRef.current.RenderTooltip;
      if (renderFn) {
        const rawTitle = record['Name'] ?? record['Title'] ?? record['Label'] ?? '';
        portals.RegisterPortal(
          container,
          renderFn({
            Title: rawTitle === null || rawTitle === undefined ? '' : String(rawTitle),
            Record: record,
          }),
        );
      }
    };
  }
  return slots;
}

/** Converts explicit `HierarchyNodeInput[]` items into `DisplayRecord[]` for L1 Hierarchy/Tree controllers. */
export function HierarchyNodesToRecords(nodes: readonly HierarchyNodeInput[]): DisplayRecord[] {
  return nodes.map((node) => ({
    ID: node.ID,
    Name: node.Name,
    ParentID: node.ParentID ?? null,
    ...(node.Subtitle !== undefined ? { Subtitle: node.Subtitle } : {}),
    ...(node.Icon !== undefined ? { Icon: node.Icon } : {}),
    ...(node.Color !== undefined ? { Color: node.Color } : {}),
  }));
}

/** Looks up a record in a dataset by matching `keyField` (case-insensitive for UUIDs). */
export function FindRecordByKeyInDataset(
  records: readonly DisplayRecord[],
  key: string,
  keyField: string = 'ID',
): DisplayRecord {
  const normalizedTarget = key.trim().toLowerCase();
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    const raw = rec[keyField] ?? rec['ID'] ?? rec['id'] ?? String(i);
    if (String(raw).trim().toLowerCase() === normalizedTarget) {
      return rec;
    }
  }
  return {};
}

/** Resolves a stable key field name from explicit prop or dataset schema. */
export function ResolveKeyField(
  keyField?: string,
  schema?: IDatasetSchema | null,
): string {
  if (keyField && keyField.trim().length > 0) return keyField;
  if (schema?.KeyFields?.[0]) return schema.KeyFields[0];
  return 'ID';
}

/** Checks whether two string arrays have identical ordered members. */
function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Core pure-containment React hook mounting an L1 vanilla DOM controller into a host `<div>`,
 * syncing props via `controller.Update(...)`, bridging events, exposing `DisplayWidgetHandle`,
 * and managing React portals for slot overrides.
 */
export function UseL1Controller<
  TConfig extends object,
  TState extends BaseDisplayControllerState<TConfig>,
  TEventMap extends BaseDisplayEventMap<TState>,
  TController extends BaseDisplayController<TConfig, TState, TEventMap>,
>(
  options: UseL1ControllerOptions<TConfig, TState, TEventMap, TController>,
): UseL1ControllerResult<TController> {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<TController | null>(null);
  const commonRef = useRef<CommonDisplayWidgetProps>(options.CommonProps);
  const createControllerRef = useRef(options.CreateController);
  const bindEventsRef = useRef(options.BindEvents);
  const syncControllerRef = useRef(options.SyncController);
  const selectedKeysRef = useRef(options.SelectedKeys);

  commonRef.current = options.CommonProps;
  createControllerRef.current = options.CreateController;
  bindEventsRef.current = options.BindEvents;
  syncControllerRef.current = options.SyncController;
  selectedKeysRef.current = options.SelectedKeys;

  const [portals, setPortals] = useState<readonly L1PortalEntry[]>([]);
  const [exportSlotHost, setExportSlotHost] = useState<HTMLElement | null>(null);
  const portalListRef = useRef<L1PortalEntry[]>([]);
  const portalCounterRef = useRef<number>(0);
  const inRefreshRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(false);
  const syncingControlledSelectionRef = useRef<boolean>(false);
  const lastExportCanceledRef = useRef<boolean>(false);
  const initialSyncSkippedKeyRef = useRef<string | null>(null);

  const sourceName = options.SourceName;

  useIsomorphicLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    host.setAttribute('data-mj-ui-layer', 'L1R');
    host.setAttribute('data-mj-ui-name', sourceName);

    mountedRef.current = true;
    portalListRef.current = [];

    const portalCollector: L1PortalCollector = {
      RegisterPortal(container: HTMLElement, element: ReactNode): void {
        const id = `mj-l1-portal-${++portalCounterRef.current}`;
        // Own an isolated child mount node so imperative L1 clearing (textContent = "")
        // detaches portalHost intact and React unmount removeChild() NEVER throws NotFoundError.
        const doc = container.ownerDocument;
        const portalHost = doc.createElement("div");
        portalHost.className = "mj-react-portal-mount";
        portalHost.style.display = "contents";
        container.textContent = "";
        container.appendChild(portalHost);
        const next = portalListRef.current.filter(
          (entry) => entry.Container.parentElement !== container && (inRefreshRef.current || entry.Container.isConnected),
        );
        next.push({ Id: id, Container: portalHost, Element: element });
        portalListRef.current = next;
        if (!inRefreshRef.current && mountedRef.current) {
          setPortals([...next]);
        }
      },
    };

    const ctrl = createControllerRef.current(portalCollector);
    controllerRef.current = ctrl;

    const onBeforeRefresh = (): void => {
      inRefreshRef.current = true;
      const contentEl = ctrl.RootElement?.querySelector('[data-mj-content]');
      if (contentEl) {
        portalListRef.current = portalListRef.current.filter(
          (entry) => !contentEl.contains(entry.Container) && entry.Container.isConnected,
        );
      }
    };

    const onAfterRefresh = (): void => {
      inRefreshRef.current = false;
      const live = portalListRef.current.filter((entry) => entry.Container.isConnected);
      portalListRef.current = live;
      if (mountedRef.current) {
        setPortals([...live]);
      }
    };

    const onBeforeSelectionChange = (domArgs: TEventMap['BeforeSelectionChange']): void => {
      if (syncingControlledSelectionRef.current) return;
      const reactArgs = new BeforeSelectionChangeEventArgs(
        sourceName,
        domArgs.PreviousKeys,
        domArgs.NextKeys,
      );
      commonRef.current.OnBeforeSelectionChange?.(reactArgs);
      if (reactArgs.Cancel) {
        domArgs.Cancel = true;
        domArgs.CancelReason = reactArgs.CancelReason;
      }
    };

    const onAfterSelectionChange = (domArgs: TEventMap['AfterSelectionChange']): void => {
      if (syncingControlledSelectionRef.current) return;
      commonRef.current.OnAfterSelectionChange?.(
        new AfterSelectionChangeEventArgs(sourceName, domArgs.SelectedKeys),
      );
    };

    const onBeforeExport = (domArgs: TEventMap['BeforeExport']): void => {
      lastExportCanceledRef.current = false;
      const reactArgs = new BeforeExportEventArgs(sourceName, domArgs.Format);
      commonRef.current.OnBeforeExport?.(reactArgs);
      if (reactArgs.Cancel) {
        domArgs.Cancel = true;
        domArgs.CancelReason = reactArgs.CancelReason;
        lastExportCanceledRef.current = true;
      }
    };

    const onAfterStateApply = (domArgs: TEventMap['AfterStateApply']): void => {
      commonRef.current.OnStateChange?.(
        new DisplayStateChangeEventArgs(
          sourceName,
          domArgs.State as unknown as Record<string, unknown>,
        ),
      );
    };

    ctrl.On('BeforeRefresh', onBeforeRefresh);
    ctrl.On('AfterRefresh', onAfterRefresh);
    ctrl.On('BeforeSelectionChange', onBeforeSelectionChange);
    ctrl.On('AfterSelectionChange', onAfterSelectionChange);
    ctrl.On('BeforeExport', onBeforeExport);
    ctrl.On('AfterStateApply', onAfterStateApply);

    const unbindModality = bindEventsRef.current?.(ctrl);

    if (commonRef.current.AriaLabelledBy !== undefined) ctrl.AriaLabelledBy = commonRef.current.AriaLabelledBy;
    if (commonRef.current.Summary !== undefined) ctrl.Summary = commonRef.current.Summary;
    if (commonRef.current.HideTableToggle !== undefined) ctrl.HideTableToggle = commonRef.current.HideTableToggle;
    if (commonRef.current.Loading !== undefined) ctrl.SetLoading(commonRef.current.Loading);
    if (commonRef.current.ErrorMessage !== undefined) ctrl.SetError(commonRef.current.ErrorMessage);
    ctrl.Mount(host);
    initialSyncSkippedKeyRef.current = options.RecreateKey;

    if (selectedKeysRef.current && selectedKeysRef.current.length > 0) {
      syncingControlledSelectionRef.current = true;
      ctrl.SelectItems(selectedKeysRef.current);
      syncingControlledSelectionRef.current = false;
    }

    const unsubAnnouncements = SubscribeAnnouncements(
      (ev) => {
        if (ev.Source && ev.Source !== ctrl) return;
        if (ev.Message.length > 0) {
          commonRef.current.OnAnnouncement?.(ev.Message);
        }
      },
      host.ownerDocument as unknown as StructuralDocument,
    );

    return () => {
      mountedRef.current = false;
      unsubAnnouncements();
      unbindModality?.();
      ctrl.Off('BeforeRefresh', onBeforeRefresh);
      ctrl.Off('AfterRefresh', onAfterRefresh);
      ctrl.Off('BeforeSelectionChange', onBeforeSelectionChange);
      ctrl.Off('AfterSelectionChange', onAfterSelectionChange);
      ctrl.Off('BeforeExport', onBeforeExport);
      ctrl.Off('AfterStateApply', onAfterStateApply);
      ctrl.Destroy();
      controllerRef.current = null;
      portalListRef.current = [];
      setPortals([]);
      setExportSlotHost(null);
    };
  }, [options.RecreateKey, sourceName]);

  useIsomorphicLayoutEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl || ctrl.IsDestroyed) return;
    if (options.CommonProps.ShowExport === false) {
      ctrl.MountExportSlot(null);
      setExportSlotHost(null);
    } else {
      ctrl.MountExportSlot((slot) => {
        setExportSlotHost(slot);
      });
    }
  }, [options.CommonProps.ShowExport, options.RecreateKey, sourceName]);

  useIsomorphicLayoutEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl || ctrl.IsDestroyed) return;
    if (initialSyncSkippedKeyRef.current === options.RecreateKey) {
      initialSyncSkippedKeyRef.current = null;
      return;
    }

    ctrl.Update({
      Records: options.Records,
      Schema: options.Schema ?? null,
      Config: options.Config,
      ...(options.KeyField !== undefined ? { KeyField: options.KeyField } : {}),
      ...(options.DeniedFields !== undefined ? { DeniedFields: options.DeniedFields } : {}),
      ...(options.AriaLabel !== undefined ? { AriaLabel: options.AriaLabel } : {}),
      AriaLabelledBy: options.CommonProps.AriaLabelledBy,
      ExportTitle: options.CommonProps.ExportTitle,
      Summary: options.CommonProps.Summary,
      ...(options.CommonProps.HideTableToggle !== undefined ? { HideTableToggle: options.CommonProps.HideTableToggle } : {}),
      ...(options.CommonProps.Loading !== undefined ? { Loading: options.CommonProps.Loading } : {}),
      ...(options.CommonProps.ErrorMessage !== undefined ? { ErrorMessage: options.CommonProps.ErrorMessage } : {}),
      ...(options.KeyboardNavigation !== undefined
        ? { KeyboardNavigation: options.KeyboardNavigation }
        : {}),
      ...(options.EmptyMessage !== undefined ? { EmptyMessage: options.EmptyMessage } : {}),
    });

    syncControllerRef.current?.(ctrl);

    if (
      options.SelectedKeys !== undefined &&
      !stringArraysEqual(ctrl.SelectedKeys, options.SelectedKeys)
    ) {
      syncingControlledSelectionRef.current = true;
      ctrl.SelectItems(options.SelectedKeys);
      syncingControlledSelectionRef.current = false;
    }
  }, [
    options.RecreateKey,
    options.Records,
    options.Schema,
    options.Config,
    options.KeyField,
    options.DeniedFields,
    options.AriaLabel,
    options.CommonProps.ExportTitle,
    options.KeyboardNavigation,
    options.EmptyMessage,
    options.SelectedKeys,
    options.SyncKey,
  ]);

  useImperativeHandle(
    options.Ref,
    (): DisplayWidgetHandle => ({
      Refresh(): void {
        controllerRef.current?.Refresh();
      },
      ResetViewport(): void {
        controllerRef.current?.ResetViewport();
      },
      FitToView(): void {
        controllerRef.current?.FitToView();
      },
      ZoomIn(): void {
        controllerRef.current?.ZoomIn();
      },
      ZoomOut(): void {
        controllerRef.current?.ZoomOut();
      },
      SelectItems(keys: readonly string[]): void {
        controllerRef.current?.SelectItems(keys);
      },
      ClearSelection(): void {
        controllerRef.current?.ClearSelection();
      },
      ScrollToItem(key: string): boolean {
        return controllerRef.current?.ScrollToItem(key) ?? false;
      },
      ExpandAll(): void {
        controllerRef.current?.ExpandAll();
      },
      CollapseAll(): void {
        controllerRef.current?.CollapseAll();
      },
      Filter(predicate: ((record: DisplayRecord, index: number) => boolean) | null): void {
        controllerRef.current?.Filter(predicate);
      },
      Export(format: DisplayExportFormat): string {
        const ctrl = controllerRef.current;
        if (!ctrl) return '';
        lastExportCanceledRef.current = false;
        const output = ctrl.Export(format);
        if (!lastExportCanceledRef.current) {
          commonRef.current.OnAfterExport?.(
            new AfterExportEventArgs(sourceName, format, output),
          );
        }
        return output;
      },
      GetState(): Record<string, unknown> {
        const ctrl = controllerRef.current;
        if (!ctrl) return {};
        return ctrl.GetState() as unknown as Record<string, unknown>;
      },
      ApplyState(state: Record<string, unknown>): void {
        controllerRef.current?.ApplyState(state as Partial<TState>);
      },
    }),
    [sourceName],
  );

  const exportTitle =
    options.CommonProps.ExportTitle?.trim() ||
    options.Schema?.DisplayName?.trim() ||
    options.AriaLabel?.trim() ||
    sourceName;
  const supportsPng = Boolean(controllerRef.current?.SupportsImageExport);
  const exportFormats: readonly ExportMenuFormat[] = supportsPng ? ['csv', 'xlsx', 'png'] : ['csv', 'xlsx'];

  const handleWidgetExport = async (format: ExportMenuFormat): Promise<void> => {
    const ctrl = controllerRef.current;
    if (!ctrl || ctrl.IsDestroyed) return;
    if (!ctrl.EmitBeforeExport(format)) return;

    const doc = hostRef.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    const resolvedTitle =
      commonRef.current.ExportTitle?.trim() ||
      ctrl.ExportTitle ||
      exportTitle;

    if (format === 'png') {
      const blob = await ctrl.ExportImageBlob();
      const payload = await ExecuteImageExportDownload(doc, blob, resolvedTitle);
      const byteLen = payload.Content instanceof Blob ? payload.Content.size : 0;
      ctrl.EmitAfterExport('png', byteLen);
      commonRef.current.OnAfterExport?.(new AfterExportEventArgs(sourceName, 'png', ''));
      return;
    }

    const snapshot = ctrl.GetExportSnapshot();
    const payload = ExecuteTabularExportDownload(doc, format, snapshot, resolvedTitle);
    const payloadText = typeof payload.Content === 'string' ? payload.Content : '';
    const outputLen =
      typeof payload.Content === 'string'
        ? payload.Content.length
        : payload.Content instanceof Uint8Array
          ? payload.Content.byteLength
          : payload.Content.size;
    ctrl.EmitAfterExport(format, outputLen);
    commonRef.current.OnAfterExport?.(new AfterExportEventArgs(sourceName, format, payloadText));
  };

  const exportMenuPortal =
    options.CommonProps.ShowExport !== false && exportSlotHost && exportSlotHost.isConnected
      ? createPortal(
          createElement(DisplayExportMenu, {
            Id: options.CommonProps.Id ? `${options.CommonProps.Id}-export` : undefined,
            Label: exportTitle,
            Formats: exportFormats,
            OnExport: handleWidgetExport,
          }),
          exportSlotHost,
          'mj-export-menu-portal',
        )
      : null;

  const renderedPortals =
    portals.length > 0 || exportMenuPortal
      ? createElement(
          Fragment,
          null,
          exportMenuPortal,
          ...portals.map((entry) =>
            entry.Container.isConnected
              ? createPortal(entry.Element, entry.Container, entry.Id)
              : null,
          ),
        )
      : null;

  return {
    HostRef: hostRef,
    ControllerRef: controllerRef,
    Portals: renderedPortals,
  };
}

/** Props for {@link L1HostContainer}. */
export interface L1HostContainerProps {
  HostRef: RefObject<HTMLDivElement | null>;
  Portals: ReactNode;
  Id?: string;
  TestId?: string;
  ClassName?: string;
  Style?: CSSProperties;
}

/** Renders the L1 containment host `<div className="mj-react-l1-host" />` and any active React slot portals. */
export function L1HostContainer({
  HostRef,
  Portals,
  Id,
  TestId,
  ClassName,
  Style,
}: L1HostContainerProps): ReactElement {
  return createElement(
    Fragment,
    null,
    createElement('div', {
      ref: HostRef,
      id: Id,
      'data-testid': TestId,
      className: ClassName ? `mj-react-l1-host ${ClassName}` : 'mj-react-l1-host',
      style: Style,
    }),
    Portals,
  );
}
