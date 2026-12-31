import { useEffect, useRef } from "react";
import type { CommsTurnkeySetupCallbacks, CommsTurnkeySetupState } from "@memberjunction/agent-ux-core";
import { MJCommsTurnkeySetupController } from "@memberjunction/agent-ux-core/dom";

export interface MJCommsTurnkeySetupProps {
  State: CommsTurnkeySetupState;
  Callbacks?: CommsTurnkeySetupCallbacks;
}

export function MJCommsTurnkeySetup(props: MJCommsTurnkeySetupProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJCommsTurnkeySetupController | null>(null);
  const cbRef = useRef(props.Callbacks);
  cbRef.current = props.Callbacks;

  useEffect(() => {
    if (!hostRef.current) return;
    const ctrl = new MJCommsTurnkeySetupController({
      Container: hostRef.current,
      InitialState: props.State,
      Callbacks: {
        OnSelectStep: (k) => cbRef.current?.OnSelectStep?.(k),
        OnRefresh: () => cbRef.current?.OnRefresh?.(),
        OnEmergencyPauseToggle: (p) => cbRef.current?.OnEmergencyPauseToggle?.(p),
        OnOrgDailySpendCapChange: (v) => cbRef.current?.OnOrgDailySpendCapChange?.(v),
        OnPerSenderDailySpendCapChange: (v) => cbRef.current?.OnPerSenderDailySpendCapChange?.(v),
        OnColleagueDomainsChange: (t) => cbRef.current?.OnColleagueDomainsChange?.(t),
        OnSaveOrgPolicies: () => cbRef.current?.OnSaveOrgPolicies?.(),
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
