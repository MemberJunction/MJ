import { useEffect, useRef } from "react";
import type {
  AgentRuleBuilderSimulatorCallbacks,
  AgentRuleBuilderSimulatorState,
} from "@memberjunction/agent-ux-core";
import { MJAgentRuleBuilderSimulatorController } from "@memberjunction/agent-ux-core/dom";

export interface MJAgentRuleBuilderSimulatorProps {
  State: AgentRuleBuilderSimulatorState;
  Callbacks?: AgentRuleBuilderSimulatorCallbacks;
}

export function MJAgentRuleBuilderSimulator(props: MJAgentRuleBuilderSimulatorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJAgentRuleBuilderSimulatorController | null>(null);
  const cbRef = useRef(props.Callbacks);
  cbRef.current = props.Callbacks;

  useEffect(() => {
    if (!hostRef.current) return;
    const ctrl = new MJAgentRuleBuilderSimulatorController({
      Container: hostRef.current,
      InitialState: props.State,
      Callbacks: {
        OnLoadPreset: (k) => cbRef.current?.OnLoadPreset?.(k),
        OnDraftNameChange: (n) => cbRef.current?.OnDraftNameChange?.(n),
        OnDraftFilterChange: (f) => cbRef.current?.OnDraftFilterChange?.(f),
        OnToggleCalendarFreeBusy: (e) => cbRef.current?.OnToggleCalendarFreeBusy?.(e),
        OnIsolationModeChange: (m) => cbRef.current?.OnIsolationModeChange?.(m),
        OnDailyCapChange: (c) => cbRef.current?.OnDailyCapChange?.(c),
        OnSaveRule: () => cbRef.current?.OnSaveRule?.(),
        OnEditSavedRule: (id) => cbRef.current?.OnEditSavedRule?.(id),
        OnToggleSavedRuleActive: (id, a) => cbRef.current?.OnToggleSavedRuleActive?.(id, a),
        OnSelectScenario: (k) => cbRef.current?.OnSelectScenario?.(k),
        OnSimFieldChange: (p) => cbRef.current?.OnSimFieldChange?.(p),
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
