import { useEffect, useRef } from "react";
import type { CompositeFilterDescriptor, FilterFieldInfo } from "@memberjunction/filter-core";
import { MJFilterPillBarController } from "@memberjunction/filter-core/dom";

export interface MJFilterPillBarProps {
  Fields: ReadonlyArray<FilterFieldInfo>;
  Value?: CompositeFilterDescriptor | null;
  Disabled?: boolean;
  OnChange?: (next: CompositeFilterDescriptor) => void;
  OnClearAll?: () => void;
}

export function MJFilterPillBar(props: MJFilterPillBarProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJFilterPillBarController | null>(null);
  const onChangeRef = useRef(props.OnChange);
  const onClearRef = useRef(props.OnClearAll);
  onChangeRef.current = props.OnChange;
  onClearRef.current = props.OnClearAll;

  useEffect(() => {
    if (!hostRef.current) return;
    const ctrl = new MJFilterPillBarController({
      Container: hostRef.current,
      Fields: props.Fields,
      Value: props.Value,
      Disabled: props.Disabled,
      OnChange: (n) => onChangeRef.current?.(n),
      OnClearAll: () => onClearRef.current?.(),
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
      Disabled: props.Disabled,
    });
  }, [props.Fields, props.Value, props.Disabled]);

  return <div ref={hostRef} />;
}
