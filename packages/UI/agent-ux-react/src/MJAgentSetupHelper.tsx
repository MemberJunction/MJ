import { useEffect, useRef } from "react";
import type { AgentSetupHelperCallbacks, AgentSetupHelperState } from "@memberjunction/agent-ux-core";
import { MJAgentSetupHelperController } from "@memberjunction/agent-ux-core/dom";

export interface MJAgentSetupHelperProps {
  State: AgentSetupHelperState;
  Callbacks?: AgentSetupHelperCallbacks;
}

export function MJAgentSetupHelper(props: MJAgentSetupHelperProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJAgentSetupHelperController | null>(null);
  const cbRef = useRef(props.Callbacks);
  cbRef.current = props.Callbacks;

  useEffect(() => {
    if (!hostRef.current) return;
    const ctrl = new MJAgentSetupHelperController({
      Container: hostRef.current,
      InitialState: props.State,
      Callbacks: {
        OnClose: () => cbRef.current?.OnClose?.(),
        OnInputChange: (v) => cbRef.current?.OnInputChange?.(v),
        OnSend: (t) => cbRef.current?.OnSend?.(t),
        OnApplyDraft: (p) => cbRef.current?.OnApplyDraft?.(p),
      },
    });
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    ctrlRef.current?.SetState(props.State);
  }, [props.State]);

  return <div ref={hostRef} />;
}
