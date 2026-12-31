import { useEffect, useRef } from "react";
import type {
  CompositeFilterDescriptor,
  FilterFieldInfo,
  FilterOperator,
} from "@memberjunction/filter-core";
import { MJFilterBuilderController } from "@memberjunction/filter-core/dom";

export interface MJFilterBuilderProps {
  Fields: ReadonlyArray<FilterFieldInfo>;
  Value?: CompositeFilterDescriptor | null;
  AllowedOperators?: ReadonlyArray<FilterOperator>;
  AllowGroups?: boolean;
  MaxDepth?: number;
  Disabled?: boolean;
  ShowSummary?: boolean;
  OnChange?: (next: CompositeFilterDescriptor) => void;
  OnApply?: (current: CompositeFilterDescriptor) => void;
  OnClear?: () => void;
}

export function MJFilterBuilder(props: MJFilterBuilderProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJFilterBuilderController | null>(null);
  const onChangeRef = useRef(props.OnChange);
  const onApplyRef = useRef(props.OnApply);
  const onClearRef = useRef(props.OnClear);
  onChangeRef.current = props.OnChange;
  onApplyRef.current = props.OnApply;
  onClearRef.current = props.OnClear;

  useEffect(() => {
    if (!hostRef.current) return;
    const ctrl = new MJFilterBuilderController({
      Container: hostRef.current,
      Fields: props.Fields,
      Value: props.Value,
      AllowedOperators: props.AllowedOperators,
      AllowGroups: props.AllowGroups,
      MaxDepth: props.MaxDepth,
      Disabled: props.Disabled,
      ShowSummary: props.ShowSummary,
      OnChange: (n) => onChangeRef.current?.(n),
      OnApply: (c) => onApplyRef.current?.(c),
      OnClear: () => onClearRef.current?.(),
    });
    ctrlRef.current = ctrl;
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update({
      Fields: props.Fields,
      Value: props.Value,
      AllowedOperators: props.AllowedOperators,
      AllowGroups: props.AllowGroups,
      MaxDepth: props.MaxDepth,
      Disabled: props.Disabled,
      ShowSummary: props.ShowSummary,
    });
  }, [props.Fields, props.Value, props.AllowedOperators, props.AllowGroups, props.MaxDepth, props.Disabled, props.ShowSummary]);

  return <div ref={hostRef} />;
}
