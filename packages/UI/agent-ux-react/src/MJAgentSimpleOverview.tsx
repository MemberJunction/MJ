/**
 * @fileoverview React 19 L1R wrapper mounting `MJAgentSimpleOverviewController`.
 * @module @memberjunction/agent-ux-react
 */

import { useEffect, useRef } from "react";
import type {
  AgentSimpleOverviewCallbacks,
  AgentSimpleOverviewState,
} from "@memberjunction/agent-ux-core";
import { MJAgentSimpleOverviewController } from "@memberjunction/agent-ux-core/dom";

export interface MJAgentSimpleOverviewProps {
  State: AgentSimpleOverviewState;
  Callbacks?: AgentSimpleOverviewCallbacks;
  ClassName?: string;
}

export function MJAgentSimpleOverview(props: MJAgentSimpleOverviewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJAgentSimpleOverviewController | null>(null);
  const callbacksRef = useRef<AgentSimpleOverviewCallbacks | undefined>(props.Callbacks);
  callbacksRef.current = props.Callbacks;

  useEffect(() => {
    if (!hostRef.current) return;
    const ctrl = new MJAgentSimpleOverviewController({
      Container: hostRef.current,
      InitialState: props.State,
      Callbacks: {
        OnOpenEmailEditor: () => callbacksRef.current?.OnOpenEmailEditor?.(),
        OnCloseEmailEditor: () => callbacksRef.current?.OnCloseEmailEditor?.(),
        OnEmailLocalPartChange: (v) => callbacksRef.current?.OnEmailLocalPartChange?.(v),
        OnCheckEmailAvailability: () => callbacksRef.current?.OnCheckEmailAvailability?.(),
        OnApplyEmailSuggestion: (s) => callbacksRef.current?.OnApplyEmailSuggestion?.(s),
        OnSaveEmail: () => callbacksRef.current?.OnSaveEmail?.(),
        OnOpenInbox: (id) => callbacksRef.current?.OnOpenInbox?.(id),
        OnOpenPresetEditor: () => callbacksRef.current?.OnOpenPresetEditor?.(),
        OnClosePresetEditor: () => callbacksRef.current?.OnClosePresetEditor?.(),
        OnSelectPreset: (k) => callbacksRef.current?.OnSelectPreset?.(k),
        OnApplyPreset: (k) => callbacksRef.current?.OnApplyPreset?.(k),
        OnOpenAdvancedTab: (t) => callbacksRef.current?.OnOpenAdvancedTab?.(t),
        OnTogglePause: () => callbacksRef.current?.OnTogglePause?.(),
      },
    });
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (ctrlRef.current) {
      ctrlRef.current.SetState(props.State);
    }
  }, [props.State]);

  return <div ref={hostRef} className={props.ClassName} data-testid="mj-agent-simple-overview-react" />;
}
