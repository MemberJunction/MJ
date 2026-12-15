import type { CSSProperties } from 'react';
import { ComputeMetricProps, type MetricInputProps } from '../core/index.js';
import { Icon } from './icon.js';
import { MergeCssVarStyle } from './style-utils.js';

/** Props for the plain Web React `Metric` binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MetricProps extends MetricInputProps {
  className?: string;
  style?: CSSProperties;
  id?: string;
  'data-testid'?: string;
}

/**
 * Plain Web React binding for the shared MJ UI Primitives `metric` primitive.
 * Delegates value/delta/trend/unit formatting and compact `xs` density tokens to `ComputeMetricProps`.
 */
export function Metric(props: MetricProps) {
  const {
    Label,
    Value,
    FormattedDelta,
    Trend,
    Unit,
    Size,
    Density,
    Tone,
    VisualRole,
    AriaLabel,
    className,
    style,
    id,
    'data-testid': dataTestId,
  } = props;

  const computed = ComputeMetricProps({
    Label,
    Value,
    FormattedDelta,
    Trend,
    Unit,
    Size,
    Density,
    Tone,
    VisualRole,
    AriaLabel,
  });

  const combinedClassName = className ? `${computed.ClassName} ${className}` : computed.ClassName;
  const combinedStyle = MergeCssVarStyle(computed.CssVars, style);

  return (
    <div
      id={id}
      data-testid={dataTestId}
      aria-label={computed.AriaLabel ?? undefined}
      className={combinedClassName}
      style={combinedStyle}
    >
      {computed.SafeLabel.length > 0 && <span className="mj-metric-label">{computed.SafeLabel}</span>}
      <div className="mj-metric-value">
        <span>{computed.FormattedValue}</span>
        {computed.SafeUnit && <span className="mj-metric-unit">{computed.SafeUnit}</span>}
      </div>
      {computed.FormattedDelta && (
        <span className="mj-metric-delta">
          <Icon Name={computed.TrendIconName} Size="xs" Decorative={true} />
          <span>{computed.FormattedDelta}</span>
        </span>
      )}
    </div>
  );
}
