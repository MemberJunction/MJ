import type { CSSProperties, ReactNode } from 'react';

/** Props shared across plain Web React named layout part wrappers. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PrimitivePartProps {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  id?: string;
  role?: string;
  'aria-label'?: string;
}

function joinClasses(base: string, extra?: string): string {
  return extra ? `${base} ${extra}` : base;
}

/** Named header part for React `Surface`. */
export function SurfaceHeader({ children, className, style, id, role, 'aria-label': ariaLabel }: PrimitivePartProps) {
  return (
    <div id={id} role={role} aria-label={ariaLabel} className={joinClasses('mj-surface-header', className)} style={style}>
      {children}
    </div>
  );
}

/** Named body part for React `Surface`. */
export function SurfaceBody({ children, className, style, id, role, 'aria-label': ariaLabel }: PrimitivePartProps) {
  return (
    <div id={id} role={role} aria-label={ariaLabel} className={joinClasses('mj-surface-body', className)} style={style}>
      {children}
    </div>
  );
}

/** Named footer part for React `Surface`. */
export function SurfaceFooter({ children, className, style, id, role, 'aria-label': ariaLabel }: PrimitivePartProps) {
  return (
    <div id={id} role={role} aria-label={ariaLabel} className={joinClasses('mj-surface-footer', className)} style={style}>
      {children}
    </div>
  );
}

/** Named leading part for React `Row`. */
export function RowLeading({ children, className, style, id, role, 'aria-label': ariaLabel }: PrimitivePartProps) {
  return (
    <span id={id} role={role} aria-label={ariaLabel} className={joinClasses('mj-row-leading', className)} style={style}>
      {children}
    </span>
  );
}

/** Named content part for React `Row`. */
export function RowContent({ children, className, style, id, role, 'aria-label': ariaLabel }: PrimitivePartProps) {
  return (
    <span id={id} role={role} aria-label={ariaLabel} className={joinClasses('mj-row-content', className)} style={style}>
      {children}
    </span>
  );
}

/** Named trailing part for React `Row`. */
export function RowTrailing({ children, className, style, id, role, 'aria-label': ariaLabel }: PrimitivePartProps) {
  return (
    <span id={id} role={role} aria-label={ariaLabel} className={joinClasses('mj-row-trailing', className)} style={style}>
      {children}
    </span>
  );
}

/** Named header part for React `Card`. */
export function CardHeader({ children, className, style, id, role, 'aria-label': ariaLabel }: PrimitivePartProps) {
  return (
    <div id={id} role={role} aria-label={ariaLabel} className={joinClasses('mj-card-header', className)} style={style}>
      {children}
    </div>
  );
}

/** Named body part for React `Card`. */
export function CardBody({ children, className, style, id, role, 'aria-label': ariaLabel }: PrimitivePartProps) {
  return (
    <div id={id} role={role} aria-label={ariaLabel} className={joinClasses('mj-card-body', className)} style={style}>
      {children}
    </div>
  );
}

/** Named footer part for React `Card`. */
export function CardFooter({ children, className, style, id, role, 'aria-label': ariaLabel }: PrimitivePartProps) {
  return (
    <div id={id} role={role} aria-label={ariaLabel} className={joinClasses('mj-card-footer', className)} style={style}>
      {children}
    </div>
  );
}
