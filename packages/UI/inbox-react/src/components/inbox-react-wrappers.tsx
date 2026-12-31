/**
 * Pure L1R React 19 Inbox components mounting the exact Vanilla DOM controllers from
 * `@memberjunction/inbox-core/dom`. ZERO duplicated HTML templates or widget rendering!
 */

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import type {
  InboxViewKey,
  InboxWorkspaceData,
  InboxWorkspaceLayoutPrefs,
} from '@memberjunction/inbox-core';
import {
  MJInboxAttachModalController,
  MJInboxAttachmentPreviewModalController,
  MJInboxChannelRegistryController,
  MJInboxComposeModalController,
  MJInboxComposerController,
  MJInboxRulesController,
  MJInboxThreadDetailController,
  MJInboxThreadListController,
  MJInboxWorkspaceController,
  type InboxAttachModalControllerOptions,
  type InboxAttachmentContentFetcher,
  type InboxAttachmentContentViewMode,
  type InboxAttachmentPreviewItem,
  type InboxAttachmentPreviewModalControllerOptions,
  type InboxChannelRegistryControllerOptions,
  type InboxComposeModalControllerOptions,
  type InboxComposerControllerOptions,
  type InboxRulesControllerOptions,
  type InboxThreadDetailControllerOptions,
  type InboxThreadListControllerOptions,
  type InboxWorkspaceControllerCallbacks,
} from '@memberjunction/inbox-core/dom';

/** Common host container attributes shared by all L1R React Inbox wrappers. */
export interface CommonInboxReactProps {
  ClassName?: string;
  Style?: CSSProperties;
  TestId?: string;
}

/** Imperative handle exposed by {@link MJInboxWorkspace}. */
export interface MJInboxWorkspaceHandle {
  ApplyNavigationState: (state: {
    View?: InboxViewKey;
    ChannelTypeID?: string | null;
    AccountID?: string | null;
    SelectedThreadID?: string | null;
  }) => void;
  GetLayoutPrefs: () => InboxWorkspaceLayoutPrefs | null;
  GetMultiSelectedThreadIDs: () => ReadonlyArray<string>;
  ClearMultiSelection: () => void;
  GetSchedulingActive: () => boolean;
  UpdateSchedulingActive: (active: boolean) => void;
  OpenComposeModal: () => void;
  OpenSearchModal: () => void;
  OpenGovernanceSettings: () => void;
  OpenRulesModal: () => void;
  OpenChannelRegistry: () => void;
}

/** Props for {@link MJInboxWorkspace}. */
export interface MJInboxWorkspaceProps extends CommonInboxReactProps {
  Data: InboxWorkspaceData;
  Callbacks?: InboxWorkspaceControllerCallbacks;
  CurrentUserAddress?: string | null;
  CurrentUserID?: string | null;
  EnableGlobalShortcuts?: boolean;
  LayoutPrefs?: Partial<InboxWorkspaceLayoutPrefs> | null;
  /** Direct controlled-layout callback. Takes precedence over Callbacks.OnLayoutChange. */
  OnLayoutChange?: InboxWorkspaceControllerCallbacks['OnLayoutChange'];
  OutboxSettlementRetryDelayMs?: number;
  /** Whether to show the Scheduling segment inside the single 3-tab workspace switcher. */
  ShowSchedulingTab?: boolean;
  /** Whether the host-managed Scheduling view is currently active below the unified topbar. */
  SchedulingActive?: boolean;
  /** Direct callback invoked when toggling Scheduling mode or exiting Scheduling to Inbox/Calendar. */
  OnSchedulingActiveChange?: InboxWorkspaceControllerCallbacks['OnSchedulingActiveChange'];
  /** Optional React content rendered directly below the unified topbar while `SchedulingActive` is true. */
  SchedulingContent?: ReactNode;
}

/** Thin L1R React 19 wrapper mounting {@link MJInboxWorkspaceController}. */
export const MJInboxWorkspace = forwardRef<MJInboxWorkspaceHandle, MJInboxWorkspaceProps>(
  function MJInboxWorkspace(props, ref) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJInboxWorkspaceController | null>(null);
    const isInitialSyncRef = useRef(true);
    const isControlledScheduling = props.SchedulingActive !== undefined;
    const [internalSchedulingActive, setInternalSchedulingActive] = useState<boolean>(
      Boolean(props.SchedulingActive),
    );
    const [controlledSyncTick, setControlledSyncTick] = useState<number>(0);
    const effectiveSchedulingActive =
      props.ShowSchedulingTab === false
        ? false
        : isControlledScheduling
          ? Boolean(props.SchedulingActive)
          : internalSchedulingActive;

    const externalSchedulingHandler =
      props.OnSchedulingActiveChange ?? props.Callbacks?.OnSchedulingActiveChange;
    const callbacks = useMemo(() => {
      const hasIntegratedScheduling =
        props.ShowSchedulingTab === false
          ? false
          : Boolean(
              props.ShowSchedulingTab ||
                props.SchedulingActive !== undefined ||
                props.SchedulingContent !== undefined ||
                externalSchedulingHandler ||
                internalSchedulingActive,
            );
      return {
        ...props.Callbacks,
        OnLayoutChange: props.OnLayoutChange ?? props.Callbacks?.OnLayoutChange,
        OnSchedulingActiveChange: hasIntegratedScheduling
          ? (active: boolean, targetMode?: 'inbox' | 'calendar') => {
              if (!isControlledScheduling) {
                setInternalSchedulingActive(active);
              } else {
                setControlledSyncTick((n) => n + 1);
              }
              if (targetMode !== undefined) {
                externalSchedulingHandler?.(active, targetMode);
              } else {
                externalSchedulingHandler?.(active);
              }
            }
          : undefined,
      };
    }, [
      props.Callbacks,
      props.OnLayoutChange,
      props.ShowSchedulingTab,
      props.SchedulingActive,
      props.SchedulingContent,
      isControlledScheduling,
      internalSchedulingActive,
      externalSchedulingHandler,
    ]);

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const ctrl = new MJInboxWorkspaceController({
        Data: props.Data,
        Callbacks: callbacks,
        CurrentUserAddress: props.CurrentUserAddress,
        CurrentUserID: props.CurrentUserID,
        EnableGlobalShortcuts: props.EnableGlobalShortcuts,
        LayoutPrefs: props.LayoutPrefs,
        OutboxSettlementRetryDelayMs: props.OutboxSettlementRetryDelayMs,
        ShowSchedulingTab: props.ShowSchedulingTab,
        SchedulingActive: effectiveSchedulingActive,
        ControlledScheduling: isControlledScheduling,
      });
      ctrl.Mount(host);
      ctrlRef.current = ctrl;
      isInitialSyncRef.current = true;
      return () => {
        ctrl.Destroy();
        ctrlRef.current = null;
      };
      // Mount once; subsequent Data/Callbacks/Scheduling updates sync in strict order below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Synchronize callbacks, identity, and Scheduling mode BEFORE Data atomically so
    // Data updates while entering Scheduling never emit stale Inbox ViewStateChanged events (Astra M3),
    // and controlled SchedulingActive props always remain authoritative after clicks (Astra R3-M2).
    useEffect(() => {
      const ctrl = ctrlRef.current;
      if (!ctrl) return;
      if (isInitialSyncRef.current) {
        isInitialSyncRef.current = false;
        return;
      }
      ctrl.UpdateCallbacks(callbacks);
      ctrl.UpdateCurrentUserID(props.CurrentUserID ?? null);
      ctrl.UpdateCurrentUserAddress(props.CurrentUserAddress ?? null);
      ctrl.UpdateControlledScheduling(isControlledScheduling);
      ctrl.UpdateShowSchedulingTab(props.ShowSchedulingTab);
      if (props.ShowSchedulingTab === false) {
        if (!isControlledScheduling) {
          setInternalSchedulingActive(false);
        }
        ctrl.UpdateSchedulingActive(false);
      } else if (props.SchedulingActive !== undefined) {
        ctrl.UpdateSchedulingActive(props.SchedulingActive);
      }
      ctrl.UpdateData(props.Data);
    }, [
      callbacks,
      props.CurrentUserID,
      props.CurrentUserAddress,
      props.ShowSchedulingTab,
      props.SchedulingActive,
      isControlledScheduling,
      controlledSyncTick,
      props.Data,
    ]);

    useEffect(() => {
      if (props.LayoutPrefs) {
        ctrlRef.current?.UpdateLayoutPrefs(props.LayoutPrefs);
      }
    }, [props.LayoutPrefs]);

    useImperativeHandle(
      ref,
      () => ({
        GetLayoutPrefs: () => ctrlRef.current?.GetLayoutPrefs() ?? null,
        GetMultiSelectedThreadIDs: () => ctrlRef.current?.GetMultiSelectedThreadIDs() ?? [],
        ClearMultiSelection: () => ctrlRef.current?.ClearMultiSelection(),
        GetSchedulingActive: () => ctrlRef.current?.GetSchedulingActive() ?? false,
        UpdateSchedulingActive: (active) => {
          const next = Boolean(active);
          if (props.ShowSchedulingTab === false) {
            return;
          }
          if (isControlledScheduling) {
            setControlledSyncTick((n) => n + 1);
            if (next !== Boolean(props.SchedulingActive)) {
              externalSchedulingHandler?.(next);
            }
            return;
          }
          setInternalSchedulingActive(next);
          ctrlRef.current?.UpdateSchedulingActive(next);
        },
        ApplyNavigationState: (state) => ctrlRef.current?.ApplyNavigationState(state),
        OpenComposeModal: () => ctrlRef.current?.OpenComposeModal(),
        OpenSearchModal: () => ctrlRef.current?.OpenSearchModal(),
        OpenGovernanceSettings: () => ctrlRef.current?.OpenGovernanceSettings(),
        OpenRulesModal: () => ctrlRef.current?.OpenRulesModal(),
        OpenChannelRegistry: () => ctrlRef.current?.OpenChannelRegistry(),
      }),
      [isControlledScheduling, props.ShowSchedulingTab, props.SchedulingActive, externalSchedulingHandler],
    );

    const isSchedulingActive = effectiveSchedulingActive;

    return (
      <div
        className={props.ClassName}
        style={{
          display: 'flex',
          flexDirection: 'column',
          width: '100%',
          height: '100%',
          minHeight: 0,
          ...props.Style,
        }}
        data-mj-ui-layer="L1R"
        data-mj-ui-name="MJInboxWorkspace"
        data-testid={props.TestId ?? 'mj-inbox-react-workspace'}
      >
        <div
          ref={hostRef}
          style={{
            flex: isSchedulingActive ? '0 0 auto' : '1 1 auto',
            width: '100%',
            height: isSchedulingActive ? 'auto' : '100%',
            minHeight: 0,
          }}
        />
        {isSchedulingActive && props.SchedulingContent ? (
          <div
            data-testid="inbox-scheduling-slot"
            style={{
              flex: '1 1 auto',
              width: '100%',
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            {props.SchedulingContent}
          </div>
        ) : null}
      </div>
    );
  },
);

/** Props for {@link MJInboxThreadList}. */
export type MJInboxThreadListProps = InboxThreadListControllerOptions & CommonInboxReactProps;

/** Thin L1R React wrapper mounting {@link MJInboxThreadListController}. */
export function MJInboxThreadList(props: MJInboxThreadListProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxThreadListController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxThreadListController(props);
    ctrl.Mount(host);
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update(props);
  }, [props]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxThreadList"
      data-testid={props.TestId ?? 'mj-inbox-react-thread-list'}
    />
  );
}

/** Props for {@link MJInboxThreadDetail}. */
export type MJInboxThreadDetailProps = InboxThreadDetailControllerOptions & CommonInboxReactProps;

/** Thin L1R React wrapper mounting {@link MJInboxThreadDetailController}. */
export function MJInboxThreadDetail(props: MJInboxThreadDetailProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxThreadDetailController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxThreadDetailController(props);
    ctrl.Mount(host);
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update(props);
  }, [props]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxThreadDetail"
      data-testid={props.TestId ?? 'mj-inbox-react-thread-detail'}
    />
  );
}

/** Props for {@link MJInboxComposer}. */
export type MJInboxComposerProps = InboxComposerControllerOptions & CommonInboxReactProps;

/** Thin L1R React wrapper mounting {@link MJInboxComposerController}. */
export function MJInboxComposer(props: MJInboxComposerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxComposerController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxComposerController(props);
    ctrl.Mount(host);
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update(props);
  }, [props]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxComposer"
      data-testid={props.TestId ?? 'mj-inbox-react-composer'}
    />
  );
}

/** Props for {@link MJInboxComposeModal}. */
export type MJInboxComposeModalProps = InboxComposeModalControllerOptions & CommonInboxReactProps;

/** Thin L1R React wrapper mounting {@link MJInboxComposeModalController}. */
export function MJInboxComposeModal(props: MJInboxComposeModalProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxComposeModalController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxComposeModalController(props);
    ctrl.Mount(host);
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update(props);
  }, [props]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxComposeModal"
      data-testid={props.TestId ?? 'mj-inbox-react-compose-modal'}
    />
  );
}

/** Props for {@link MJInboxAttachModal}. */
export type MJInboxAttachModalProps = InboxAttachModalControllerOptions & CommonInboxReactProps;

/** Thin L1R React wrapper mounting {@link MJInboxAttachModalController}. */
export function MJInboxAttachModal(props: MJInboxAttachModalProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxAttachModalController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxAttachModalController(props);
    ctrl.Mount(host);
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update(props);
  }, [props]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxAttachModal"
      data-testid={props.TestId ?? 'mj-inbox-react-attach-modal'}
    />
  );
}

/** Props for {@link MJInboxChannelRegistryModal}. */
export type MJInboxChannelRegistryModalProps = InboxChannelRegistryControllerOptions &
  CommonInboxReactProps;

/** Thin L1R React wrapper mounting {@link MJInboxChannelRegistryController}. */
export function MJInboxChannelRegistryModal(props: MJInboxChannelRegistryModalProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxChannelRegistryController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxChannelRegistryController(props);
    ctrl.Mount(host);
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update(props);
  }, [props]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxChannelRegistryModal"
      data-testid={props.TestId ?? 'mj-inbox-react-channel-registry-modal'}
    />
  );
}

/** Imperative handle exposed by {@link MJInboxAttachmentPreviewModal}. */
export interface MJInboxAttachmentPreviewModalHandle {
  OpenPreview: (item: InboxAttachmentPreviewItem, fetcher?: InboxAttachmentContentFetcher) => void;
  Close: () => void;
  GetContentViewMode: () => InboxAttachmentContentViewMode;
  SetContentViewMode: (mode: InboxAttachmentContentViewMode) => void;
}

/** Props for {@link MJInboxAttachmentPreviewModal}. */
export type MJInboxAttachmentPreviewModalProps = InboxAttachmentPreviewModalControllerOptions &
  CommonInboxReactProps;

/** Thin L1R React wrapper mounting {@link MJInboxAttachmentPreviewModalController}. */
export const MJInboxAttachmentPreviewModal = forwardRef<
  MJInboxAttachmentPreviewModalHandle,
  MJInboxAttachmentPreviewModalProps
>(function MJInboxAttachmentPreviewModal(props, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxAttachmentPreviewModalController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxAttachmentPreviewModalController(props);
    ctrl.Mount(host);
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update(props);
  }, [props]);

  useImperativeHandle(
    ref,
    () => ({
      OpenPreview: (item, fetcher) => ctrlRef.current?.OpenPreview(item, fetcher),
      Close: () => ctrlRef.current?.Close(),
      GetContentViewMode: () => ctrlRef.current?.GetContentViewMode() ?? 'preview',
      SetContentViewMode: (mode) => ctrlRef.current?.SetContentViewMode(mode),
    }),
    [],
  );

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxAttachmentPreviewModal"
      data-testid={props.TestId ?? 'mj-inbox-react-attachment-preview-modal'}
    />
  );
});

/** Props for {@link MJInboxRulesModal}. */
export type MJInboxRulesModalProps = InboxRulesControllerOptions & CommonInboxReactProps;

/** Thin L1R React wrapper mounting {@link MJInboxRulesController}. */
export function MJInboxRulesModal(props: MJInboxRulesModalProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxRulesController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxRulesController(props);
    ctrl.Mount(host);
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update(props);
  }, [props]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxRulesModal"
      data-testid={props.TestId ?? 'mj-inbox-react-rules-modal'}
    />
  );
}
