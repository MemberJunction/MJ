import type { CSSProperties, ReactNode } from 'react';
import { mergeProps, useHover } from 'react-aria';
import { ComputeSurfaceProps, type SurfaceInputProps } from '../core/index.js';

/** Props for the plain Web React `Surface` binding. */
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

function mergeCssVarStyle(
  cssVars: Readonly<Record<string, string>>,
  userStyle?: CSSProperties,
): CSSProperties {
  const merged: Record<string, string | number | undefined> = {};
  for (const [key, value] of Object.entries(cssVars)) {
    if (Object.prototype.hasOwnProperty.call(cssVars, key)) {
      merged[key] = value;
    }
  }
  if (userStyle) {
    Object.assign(merged, userStyle);
  }
  return merged as CSSProperties;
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
    Padding,
    Radius,
    Tone,
    VisualRole,
  });

  const combinedClassName = className ? `${computed.ClassName} ${className}` : computed.ClassName;
  const combinedStyle = mergeCssVarStyle(computed.CssVars, style);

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
