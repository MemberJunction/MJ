import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { mergeProps, useFocusRing, useHover } from 'react-aria';
import {
  ComputeCardProps,
  type CardInputProps,
  type PrimitiveAfterEvent,
  type PrimitiveBeforeEvent,
} from '../core/index.js';
import { IsOwnUnmodifiedKeyEvent } from './own-key-event.js';
import { MergeCssVarStyle } from './style-utils.js';

/** Props for the plain Web React `Card` binding. */
export interface CardProps extends CardInputProps {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  id?: string;
  'data-testid'?: string;
  OnBeforeActivate?: (event: PrimitiveBeforeEvent<'user'>) => void;
  OnAfterActivate?: (event: PrimitiveAfterEvent<'user'>) => void;
}

/**
 * Plain Web React binding for the shared MJ UI Primitives `card` primitive.
 * Integrates React Aria hover/focus-ring hooks with `ComputeCardProps` sunken/disabled/no-drag logic.
 */
export function Card(props: CardProps) {
  const {
    Level,
    Elevation,
    Interactive,
    Selected,
    Hovered,
    Pressed,
    Disabled,
    Frameless,
    Padding,
    Gap,
    Radius,
    Tone,
    VisualRole,
    AriaLabel,
    children,
    className,
    style,
    id,
    'data-testid': dataTestId,
    OnBeforeActivate,
    OnAfterActivate,
  } = props;

  const isSunken = (Level ?? 'elevated').trim() === 'sunken';
  const isDisabled = Boolean(Disabled);
  const { hoverProps, isHovered } = useHover({ isDisabled: !Interactive || isSunken || isDisabled });
  const { focusProps } = useFocusRing();

  const computed = ComputeCardProps({
    Level,
    Elevation,
    Interactive,
    Selected,
    Hovered: Boolean(Hovered) || isHovered,
    Pressed,
    Disabled,
    Frameless,
    Padding,
    Gap,
    Radius,
    Tone,
    VisualRole,
    AriaLabel,
  });

  const combinedClassName = className ? `${computed.ClassName} ${className}` : computed.ClassName;
  const combinedStyle = MergeCssVarStyle(computed.CssVars, style);

  const activate = () => {
    if (!computed.IsInteractive || computed.IsDisabled) {
      return;
    }
    const before: PrimitiveBeforeEvent<'user'> = { Cancel: false, Reason: 'user' };
    OnBeforeActivate?.(before);
    if (before.Cancel) {
      return;
    }
    OnAfterActivate?.({ Reason: 'user' });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!computed.IsInteractive || computed.IsDisabled || !IsOwnUnmodifiedKeyEvent(event)) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (event.key === 'Enter') {
        activate();
      }
    }
  };

  const onKeyUp = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!computed.IsInteractive || computed.IsDisabled || !IsOwnUnmodifiedKeyEvent(event)) {
      return;
    }
    if (event.key === ' ') {
      event.preventDefault();
      activate();
    }
  };

  const domProps = computed.IsInteractive
    ? mergeProps(hoverProps, focusProps, {
        id,
        role: computed.AriaRole ?? undefined,
        tabIndex: computed.TabIndex ?? undefined,
        'aria-pressed': computed.AriaPressed ?? undefined,
        'aria-disabled': computed.AriaDisabled ?? undefined,
        'aria-label': computed.AriaLabel ?? undefined,
        'data-testid': dataTestId,
        onClick: activate,
        onKeyDown,
        onKeyUp,
      })
    : {
        id,
        role: computed.AriaRole ?? undefined,
        'aria-label': computed.AriaLabel ?? undefined,
        'data-testid': dataTestId,
      };

  return (
    <div {...domProps} className={combinedClassName} style={combinedStyle}>
      {children}
    </div>
  );
}
