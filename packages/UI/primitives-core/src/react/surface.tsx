import type { CSSProperties, ReactNode } from 'react';
import { mergeProps, useHover } from 'react-aria';
import { ComputeSurfaceProps, type SurfaceInputProps } from '../core/index.js';
import { MergeCssVarStyle } from './style-utils.js';

/** Props for the plain Web React `Surface` binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SurfaceProps extends SurfaceInputProps {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  id?: string;
  role?: string;
  tabIndex?: number;
  'aria-label'?: string;
  'data-testid'?: string;
  onClick?: () => void;
}

/**
 * Plain Web React binding for the shared MJ UI Primitives `surface` primitive (P4).
 * Computes state, sunken guards, and `--_mj-*` fallback variables via `ComputeSurfaceProps` in render.
 */
export function Surface(props: SurfaceProps) {
  const {
    Level,
    Elevation,
    Interactive,
    Selected,
    Hovered,
    Frameless,
    Padding,
    Radius,
    Tone,
    VisualRole,
    children,
    className,
    style,
    id,
    role,
    tabIndex,
    'aria-label': ariaLabel,
    'data-testid': dataTestId,
    onClick,
  } = props;

  const isSunken = (Level ?? 'base').trim() === 'sunken';
  const { hoverProps, isHovered } = useHover({ isDisabled: !Interactive || isSunken });

  const computed = ComputeSurfaceProps({
    Level,
    Elevation,
    Interactive,
    Selected,
    Hovered: Boolean(Hovered) || isHovered,
    Frameless,
    Padding,
    Radius,
    Tone,
    VisualRole,
  });

  const combinedClassName = className ? `${computed.ClassName} ${className}` : computed.ClassName;
  const combinedStyle = MergeCssVarStyle(computed.CssVars, style);

  const domProps = mergeProps(hoverProps, {
    id,
    role,
    tabIndex,
    'aria-label': ariaLabel,
    'data-testid': dataTestId,
    onClick: computed.IsInteractive ? onClick : undefined,
  });

  return (
    <div {...domProps} className={combinedClassName} style={combinedStyle}>
      {children}
    </div>
  );
}
