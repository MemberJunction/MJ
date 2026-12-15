import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { mergeProps, useFocusRing, useHover } from 'react-aria';
import { ComputeBadgeProps, type BadgeInputProps, type PrimitiveAfterEvent } from '../core/index.js';
import { Icon } from './icon.js';
import { MergeCssVarStyle } from './style-utils.js';

/** Props for the plain Web React `Badge` binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface BadgeProps extends BadgeInputProps {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  id?: string;
  'data-testid'?: string;
  OnActivated?: (event: PrimitiveAfterEvent<'user'>) => void;
}

/**
 * Plain Web React binding for the shared MJ UI Primitives `badge` primitive.
 * Delegates variant, size, dot/icon flags, and ARIA semantics to `ComputeBadgeProps`.
 */
export function Badge(props: BadgeProps) {
  const {
    Tone,
    Variant,
    Size,
    Dot,
    Icon: iconName,
    Pill,
    Interactive,
    VisualRole,
    AriaLabel,
    children,
    className,
    style,
    id,
    'data-testid': dataTestId,
    OnActivated,
  } = props;

  const isInteractive = Boolean(Interactive);
  const { hoverProps } = useHover({ isDisabled: !isInteractive });
  const { focusProps } = useFocusRing();

  const computed = ComputeBadgeProps({
    Tone,
    Variant,
    Size,
    Dot,
    Icon: iconName,
    Pill,
    Interactive,
    VisualRole,
    AriaLabel,
  });

  const combinedClassName = className ? `${computed.ClassName} ${className}` : computed.ClassName;
  const combinedStyle = MergeCssVarStyle(computed.CssVars, style);

  const activate = () => {
    if (computed.IsInteractive) {
      OnActivated?.({ Reason: 'user' });
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLSpanElement>) => {
    if (computed.IsInteractive && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      if (event.key === 'Enter') {
        activate();
      }
    }
  };

  const onKeyUp = (event: ReactKeyboardEvent<HTMLSpanElement>) => {
    if (computed.IsInteractive && event.key === ' ') {
      event.preventDefault();
      activate();
    }
  };

  const domProps = computed.IsInteractive
    ? mergeProps(hoverProps, focusProps, {
        id,
        role: computed.AriaRole ?? undefined,
        tabIndex: computed.TabIndex ?? undefined,
        'aria-label': computed.AriaLabel ?? undefined,
        'data-testid': dataTestId,
        onClick: activate,
        onKeyDown,
        onKeyUp,
      })
    : {
        id,
        'aria-label': computed.AriaLabel ?? undefined,
        'data-testid': dataTestId,
      };

  return (
    <span {...domProps} className={combinedClassName} style={combinedStyle}>
      {computed.HasDot && <span className="mj-badge-indicator" aria-hidden="true" />}
      {computed.SafeIcon && (
        <span className="mj-badge-icon" aria-hidden="true">
          <Icon Name={computed.SafeIcon} Size="xs" Decorative={true} />
        </span>
      )}
      <span className="mj-badge-label">{children}</span>
    </span>
  );
}
