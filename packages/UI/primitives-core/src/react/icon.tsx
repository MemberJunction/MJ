import type { CSSProperties } from 'react';
import { ComputeIconProps, ResolveIconSvgPaths, type IconInputProps } from '../core/index.js';
import { MergeCssVarStyle } from './style-utils.js';

/** Props for the plain Web React `Icon` binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IconProps extends IconInputProps {
  className?: string;
  style?: CSSProperties;
  id?: string;
  'data-testid'?: string;
}

/**
 * Plain Web React binding for the shared MJ UI Primitives `icon` primitive.
 * Delegates sizing, tone tokens, and decorative/labelled ARIA semantics to `ComputeIconProps`.
 */
export function Icon(props: IconProps) {
  const { Name, Size, Tone, Decorative, AriaLabel, VisualRole, className, style, id, 'data-testid': dataTestId } = props;

  const computed = ComputeIconProps({
    Name,
    Size,
    Tone,
    Decorative,
    AriaLabel,
    VisualRole,
  });

  const combinedClassName = className ? `${computed.ClassName} ${className}` : computed.ClassName;
  const combinedStyle = MergeCssVarStyle(computed.CssVars, style);
  const svgPaths = ResolveIconSvgPaths(computed.SafeName);

  return (
    <span
      id={id}
      data-testid={dataTestId}
      data-icon-name={computed.SafeName}
      role={computed.AriaRole ?? undefined}
      aria-hidden={computed.AriaHidden ?? undefined}
      aria-label={computed.AriaLabel ?? undefined}
      className={combinedClassName}
      style={combinedStyle}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        {svgPaths.map((pathData) => (
          <path key={pathData} d={pathData} />
        ))}
      </svg>
    </span>
  );
}
