import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { mergeProps, useFocusRing, useHover } from 'react-aria';
import {
  ComputeStatTileProps,
  type PrimitiveAfterEvent,
  type PrimitiveBeforeEvent,
  type StatTileInputProps,
} from '../core/index.js';
import { Badge } from './badge.js';
import { Icon } from './icon.js';
import { Metric } from './metric.js';
import { IsOwnUnmodifiedKeyEvent } from './own-key-event.js';
import { MergeCssVarStyle } from './style-utils.js';

/** Props for the plain Web React `StatTile` binding. */
export interface StatTileProps extends StatTileInputProps {
  SparklineSlot?: ReactNode;
  FooterSlot?: ReactNode;
  className?: string;
  style?: CSSProperties;
  id?: string;
  'data-testid'?: string;
  OnBeforeActivate?: (event: PrimitiveBeforeEvent<'user'>) => void;
  OnAfterActivate?: (event: PrimitiveAfterEvent<'user'>) => void;
}

/**
 * Plain Web React binding for the shared MJ UI Primitives `stat-tile` composite primitive.
 * Delegates composed card, metric, badge, icon, and sparkline metadata to `ComputeStatTileProps`.
 */
export function StatTile(props: StatTileProps) {
  const {
    Level,
    Elevation,
    Interactive,
    Selected,
    Hovered,
    Pressed,
    Disabled,
    Size,
    Tone,
    VisualRole,
    AriaLabel,
    Label,
    Value,
    FormattedDelta,
    Trend,
    Unit,
    BadgeText,
    BadgeTone,
    BadgeVariant,
    IconName,
    IconTone,
    HasSparkline,
    SparklineValues,
    SparklineSlot,
    FooterSlot,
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

  const computed = ComputeStatTileProps({
    Level,
    Elevation,
    Interactive,
    Selected,
    Hovered: Boolean(Hovered) || isHovered,
    Pressed,
    Disabled,
    Size,
    Tone,
    VisualRole,
    AriaLabel,
    Label,
    Value,
    FormattedDelta,
    Trend,
    Unit,
    BadgeText,
    BadgeTone,
    BadgeVariant,
    IconName,
    IconTone,
    HasSparkline,
    SparklineValues,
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
      {(computed.Icon || computed.Badge) && (
        <div className="mj-stat-tile-header">
          {computed.Icon && (
            <span className="mj-stat-tile-icon">
              <Icon
                Name={computed.Icon.SafeName}
                Size={computed.Icon.SafeSize}
                Tone={computed.Icon.SafeTone}
                Decorative={true}
              />
            </span>
          )}
          {computed.Badge && (
            <span className="mj-stat-tile-badge">
              <Badge
                Tone={computed.Badge.SafeTone}
                Variant={computed.Badge.SafeVariant}
                Size={computed.Badge.SafeSize}
                Pill={computed.Badge.IsPill}
              >
                {computed.BadgeText}
              </Badge>
            </span>
          )}
        </div>
      )}
      <div className="mj-stat-tile-metric">
        <Metric
          Label={computed.Metric.SafeLabel}
          Value={computed.Metric.FormattedValue}
          FormattedDelta={computed.Metric.FormattedDelta}
          Trend={computed.Metric.SafeTrend}
          Unit={computed.Metric.SafeUnit}
          Size={computed.Metric.SafeSize}
          Density={computed.Metric.SafeDensity}
          Tone={computed.Metric.SafeTone}
        />
      </div>
      {computed.Sparkline.Enabled && (
        <div className="mj-stat-tile-sparkline" aria-hidden="true">
          {computed.Sparkline.SvgPolylinePoints && (
            <svg viewBox="0 0 100 24" preserveAspectRatio="none" width="100%" height="24">
              <polyline fill="none" stroke="currentColor" strokeWidth={2} points={computed.Sparkline.SvgPolylinePoints} />
            </svg>
          )}
          {SparklineSlot}
        </div>
      )}
      {FooterSlot && <div className="mj-stat-tile-footer">{FooterSlot}</div>}
    </div>
  );
}
