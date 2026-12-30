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
  type CSSProperties,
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
    SelectedThreadID?: string | null;
  }) => void;
  GetLayoutPrefs: () => InboxWorkspaceLayoutPrefs | null;
  GetMultiSelectedThreadIDs: () => ReadonlyArray<string>;
  ClearMultiSelection: () => void;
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
}

/** Thin L1R React 19 wrapper mounting {@link MJInboxWorkspaceController}. */
export const MJInboxWorkspace = forwardRef<MJInboxWorkspaceHandle, MJInboxWorkspaceProps>(
  function MJInboxWorkspace(props, ref) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const ctrlRef = useRef<MJInboxWorkspaceController | null>(null);
    const isInitialSyncRef = useRef(true);
    const callbacks = useMemo(() => ({
      ...props.Callbacks,
      OnLayoutChange: props.OnLayoutChange ?? props.Callbacks?.OnLayoutChange,
    }), [props.Callbacks, props.OnLayoutChange]);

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
      });
      ctrl.Mount(host);
      ctrlRef.current = ctrl;
      isInitialSyncRef.current = true;
      return () => {
        ctrl.Destroy();
        ctrlRef.current = null;
      };
      // Mount once; subsequent Data/Callbacks updates sync imperatively below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Synchronize callbacks and identity BEFORE data atomically so replacement calendar/inbox loads
    // triggered by account or user changes always invoke the latest callbacks and scope.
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
      ctrl.UpdateData(props.Data);
    }, [callbacks, props.CurrentUserID, props.CurrentUserAddress, props.Data]);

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
        ApplyNavigationState: (state) => ctrlRef.current?.ApplyNavigationState(state),
        OpenComposeModal: () => ctrlRef.current?.OpenComposeModal(),
        OpenSearchModal: () => ctrlRef.current?.OpenSearchModal(),
        OpenGovernanceSettings: () => ctrlRef.current?.OpenGovernanceSettings(),
        OpenRulesModal: () => ctrlRef.current?.OpenRulesModal(),
        OpenChannelRegistry: () => ctrlRef.current?.OpenChannelRegistry(),
      }),
      [],
    );

    return (
      <div
        ref={hostRef}
        className={props.ClassName}
        style={{ width: '100%', height: '100%', ...props.Style }}
        data-mj-ui-layer="L1R"
        data-mj-ui-name="MJInboxWorkspace"
        data-testid={props.TestId ?? 'mj-inbox-react-workspace'}
      />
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
