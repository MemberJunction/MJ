import { useEffect, useRef } from "react";
import type { AgentGuidedSetupCallbacks, AgentGuidedSetupState } from "@memberjunction/agent-ux-core";
import { MJAgentGuidedSetupWizardController } from "@memberjunction/agent-ux-core/dom";

export interface MJAgentGuidedSetupWizardProps {
  State: AgentGuidedSetupState;
  Callbacks?: AgentGuidedSetupCallbacks;
}

export function MJAgentGuidedSetupWizard(props: MJAgentGuidedSetupWizardProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJAgentGuidedSetupWizardController | null>(null);
  const cbRef = useRef(props.Callbacks);
  cbRef.current = props.Callbacks;

  useEffect(() => {
    if (!hostRef.current) return;
    const ctrl = new MJAgentGuidedSetupWizardController({
      Container: hostRef.current,
      InitialState: props.State,
      Callbacks: {
        OnClose: () => cbRef.current?.OnClose?.(),
        OnStepChange: (s) => cbRef.current?.OnStepChange?.(s),
        OnSelectAgent: (id) => cbRef.current?.OnSelectAgent?.(id),
        OnToggleCreateNew: (c) => cbRef.current?.OnToggleCreateNew?.(c),
        OnNewAgentNameChange: (n) => cbRef.current?.OnNewAgentNameChange?.(n),
        OnEmailLocalPartChange: (l) => cbRef.current?.OnEmailLocalPartChange?.(l),
        OnCheckEmail: () => cbRef.current?.OnCheckEmail?.(),
        OnApplyEmailSuggestion: (s) => cbRef.current?.OnApplyEmailSuggestion?.(s),
        OnPhoneChange: (p) => cbRef.current?.OnPhoneChange?.(p),
        OnTogglePhoneVerified: (v) => cbRef.current?.OnTogglePhoneVerified?.(v),
        OnSelectPreset: (k) => cbRef.current?.OnSelectPreset?.(k),
        OnSaveAndFinish: () => cbRef.current?.OnSaveAndFinish?.(),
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
