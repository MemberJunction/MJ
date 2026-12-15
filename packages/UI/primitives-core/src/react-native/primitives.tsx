import type { ReactNode } from 'react';
import { Pressable, Text, View, type AccessibilityRole, type TextStyle, type ViewStyle } from 'react-native';
import {
  ComputeBadgeProps,
  ComputeCardProps,
  ComputeIconProps,
  ComputeMetricProps,
  ComputeRowProps,
  ComputeStatTileProps,
  ComputeSurfaceProps,
  type BadgeInputProps,
  type CardInputProps,
  type IconInputProps,
  type MetricInputProps,
  type PrimitiveAfterEvent,
  type PrimitiveBeforeEvent,
  type RowInputProps,
  type RowItemRole,
  type StatTileInputProps,
  type SurfaceInputProps,
} from '../core/index.js';

/** Semantic theme palette resolved to plain numeric/string React Native styles (no CSS/DOM). */
export interface NativeTokenTheme {
  BgSurface: string;
  BgSurfaceSunken: string;
  BgSurfaceElevated: string;
  BgSelected: string;
  BgHover: string;
  BorderDefault: string;
  BorderSubtle: string;
  BorderSelected: string;
  TextPrimary: string;
  TextDisabled: string;
  ToneColors: Readonly<Record<string, { Bg: string; Border: string; Text: string }>>;
}

/** Default numeric/token theme values for React Native tracer verification. */
export const DEFAULT_NATIVE_TOKEN_THEME: NativeTokenTheme = {
  BgSurface: 'rgb(255, 255, 255)',
  BgSurfaceSunken: 'rgb(241, 245, 249)',
  BgSurfaceElevated: 'rgb(255, 255, 255)',
  BgSelected: 'rgb(232, 244, 251)',
  BgHover: 'rgb(241, 245, 249)',
  BorderDefault: 'rgb(226, 232, 240)',
  BorderSubtle: 'rgb(241, 245, 249)',
  BorderSelected: 'rgb(0, 118, 182)',
  TextPrimary: 'rgb(30, 41, 59)',
  TextDisabled: 'rgb(148, 163, 184)',
  ToneColors: {
    success: { Bg: 'rgb(240, 253, 244)', Border: 'rgb(134, 239, 172)', Text: 'rgb(21, 128, 61)' },
    warning: { Bg: 'rgb(255, 251, 235)', Border: 'rgb(252, 211, 77)', Text: 'rgb(180, 83, 9)' },
    error: { Bg: 'rgb(254, 242, 242)', Border: 'rgb(252, 165, 165)', Text: 'rgb(185, 28, 28)' },
    info: { Bg: 'rgb(239, 246, 255)', Border: 'rgb(147, 197, 253)', Text: 'rgb(29, 78, 216)' },
  },
};

const NATIVE_DENSITY_HEIGHT: Readonly<Record<string, number>> = {
  xs: 28,
  sm: 32,
  md: 40,
  lg: 52,
};

const NATIVE_PADDING_MAP: Readonly<Record<string, number>> = {
  none: 0,
  xs: 8,
  sm: 12,
  md: 20,
  lg: 24,
};

function mapItemRoleToNativeAccessibilityRole(role: RowItemRole | null): AccessibilityRole | undefined {
  if (role === null) return undefined;
  if (role === 'menuitemradio') return 'radio';
  if (role === 'menuitem') return 'menuitem';
  if (role === 'option') return 'menuitem';
  return 'button';
}

/** Props for the React Native `MJSurface` tracer binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NativeSurfaceProps extends SurfaceInputProps {
  children?: ReactNode;
  style?: ViewStyle;
  testID?: string;
  accessibilityLabel?: string;
  Theme?: NativeTokenTheme;
}

/** Props for the React Native `MJRow` tracer binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NativeRowProps extends RowInputProps {
  children?: ReactNode;
  style?: ViewStyle;
  testID?: string;
  accessibilityLabel?: string;
  CoarsePointer?: boolean;
  Theme?: NativeTokenTheme;
  OnBeforeSelect?: (event: PrimitiveBeforeEvent<'user'>) => void;
  OnAfterSelect?: (event: PrimitiveAfterEvent<'user'>) => void;
}

/** Props for React Native named part wrappers. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NativePartProps {
  children?: ReactNode;
  style?: ViewStyle;
  testID?: string;
}

/** Resolves React Native `ViewStyle` from `ComputeSurfaceProps` without any DOM APIs. */
export function ResolveNativeSurfaceStyle(
  input: SurfaceInputProps,
  theme: NativeTokenTheme = DEFAULT_NATIVE_TOKEN_THEME,
): ViewStyle {
  const computed = ComputeSurfaceProps(input);
  const levelBg =
    computed.SafeLevel === 'sunken'
      ? theme.BgSurfaceSunken
      : computed.SafeLevel === 'elevated' || computed.SafeLevel === 'overlay'
        ? theme.BgSurfaceElevated
        : theme.BgSurface;
  const toneColor = computed.SafeTone !== 'neutral' ? theme.ToneColors[computed.SafeTone] : undefined;
  const backgroundColor = computed.IsSelected
    ? theme.BgSelected
    : computed.IsHovered
      ? theme.BgHover
      : (toneColor?.Bg ?? levelBg);
  const borderColor = computed.IsSelected
    ? theme.BorderSelected
    : (toneColor?.Border ?? (computed.IsSunken ? theme.BorderSubtle : theme.BorderDefault));

  return {
    backgroundColor,
    borderColor,
    borderWidth: 1,
    borderRadius: computed.SafeRadius === 'none' ? 0 : 12,
    padding: NATIVE_PADDING_MAP[computed.SafePadding] ?? 20,
    gap: 16,
  };
}

/** Resolves React Native `ViewStyle` from `ComputeRowProps` without any DOM APIs. */
export function ResolveNativeRowStyle(
  input: RowInputProps & { CoarsePointer?: boolean },
  theme: NativeTokenTheme = DEFAULT_NATIVE_TOKEN_THEME,
): ViewStyle {
  const computed = ComputeRowProps(input);
  const baseHeight = NATIVE_DENSITY_HEIGHT[computed.SafeDensity] ?? 40;
  const minHeight = input.CoarsePointer && baseHeight < 44 ? 44 : baseHeight;
  const toneColor = computed.SafeTone !== 'neutral' ? theme.ToneColors[computed.SafeTone] : undefined;

  return {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight,
    paddingHorizontal: computed.SafeDensity === 'sm' ? 10 : computed.SafeDensity === 'lg' ? 16 : 12,
    paddingVertical: computed.SafeDensity === 'sm' ? 6 : computed.SafeDensity === 'lg' ? 12 : 10,
    borderRadius: Math.min(8, minHeight / 2),
    borderWidth: 1,
    borderColor: computed.IsHighlighted ? theme.BorderSelected : (toneColor?.Border ?? 'transparent'),
    backgroundColor: computed.IsHighlighted
      ? theme.BgSelected
      : computed.IsHovered
        ? theme.BgHover
        : (toneColor?.Bg ?? 'transparent'),
    gap: 12,
  };
}

/** React Native tracer binding for `surface` (DOM-free). */
export function MJSurface({ children, style, testID, accessibilityLabel, Theme, ...input }: NativeSurfaceProps) {
  const computed = ComputeSurfaceProps(input);
  const resolvedStyle = ResolveNativeSurfaceStyle(input, Theme);
  return (
    <View
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      style={[resolvedStyle, style]}
      // Metadata mirror for cross-surface G3 parity verification
      accessibilityHint={computed.ClassName}
    >
      {children}
    </View>
  );
}

/** React Native named header part for `MJSurface`. */
export function MJSurfaceHeader({ children, style, testID }: NativePartProps) {
  return (
    <View testID={testID} style={[{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, style]}>
      {children}
    </View>
  );
}

/** React Native named body part for `MJSurface`. */
export function MJSurfaceBody({ children, style, testID }: NativePartProps) {
  return (
    <View testID={testID} style={[{ flexDirection: 'column', gap: 8 }, style]}>
      {children}
    </View>
  );
}

/** React Native named footer part for `MJSurface`. */
export function MJSurfaceFooter({ children, style, testID }: NativePartProps) {
  return (
    <View testID={testID} style={[{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, style]}>
      {children}
    </View>
  );
}

/** React Native tracer binding for `row` (DOM-free). */
export function MJRow({
  children,
  style,
  testID,
  accessibilityLabel,
  CoarsePointer,
  Theme,
  OnBeforeSelect,
  OnAfterSelect,
  ...input
}: NativeRowProps) {
  const computed = ComputeRowProps(input);
  const resolvedStyle = ResolveNativeRowStyle({ ...input, CoarsePointer }, Theme);

  const handlePress = () => {
    if (!computed.IsInteractive || computed.IsDisabled) {
      return;
    }
    const before: PrimitiveBeforeEvent<'user'> = { Cancel: false, Reason: 'user' };
    OnBeforeSelect?.(before);
    if (before.Cancel) {
      return;
    }
    OnAfterSelect?.({ Reason: 'user' });
  };

  if (!computed.IsInteractive) {
    return (
      <View testID={testID} accessibilityLabel={accessibilityLabel} style={[resolvedStyle, style]}>
        {children}
      </View>
    );
  }

  return (
    <Pressable
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={mapItemRoleToNativeAccessibilityRole(computed.AriaRole)}
      accessibilityState={{
        disabled: computed.IsDisabled,
        selected: computed.AriaSelected === 'true',
        checked: computed.AriaChecked === 'true',
      }}
      accessibilityHint={computed.ClassName}
      disabled={computed.IsDisabled}
      onPress={handlePress}
      style={[resolvedStyle, style]}
    >
      {children}
    </Pressable>
  );
}

/** React Native named leading part for `MJRow`. */
export function MJRowLeading({ children, style, testID }: NativePartProps) {
  return (
    <View testID={testID} style={[{ flexDirection: 'row', alignItems: 'center' }, style]}>
      {children}
    </View>
  );
}

/** React Native named content part for `MJRow`. */
export function MJRowContent({ children, style, testID }: NativePartProps) {
  return (
    <View testID={testID} style={[{ flex: 1, flexDirection: 'column', gap: 2 }, style]}>
      {typeof children === 'string' ? <Text>{children}</Text> : children}
    </View>
  );
}

/** React Native named trailing part for `MJRow`. */
export function MJRowTrailing({ children, style, testID }: NativePartProps) {
  return (
    <View testID={testID} style={[{ flexDirection: 'row', alignItems: 'center', gap: 8 }, style]}>
      {children}
    </View>
  );
}

/** Props for the React Native `MJIcon` binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NativeIconProps extends IconInputProps {
  style?: TextStyle;
  testID?: string;
  Theme?: NativeTokenTheme;
}

/** Resolved React Native style & accessibility metadata for `MJIcon`. */
export interface ResolvedNativeIconResult {
  SizePx: number;
  Color: string;
  ClassName: string;
  IsDecorative: boolean;
  AccessibilityRole: AccessibilityRole | undefined;
  AccessibilityLabel: string | undefined;
}

/** Resolves React Native icon dimensions, color, and accessibility props from `ComputeIconProps`. */
export function ResolveNativeIconProps(
  input: IconInputProps,
  theme: NativeTokenTheme = DEFAULT_NATIVE_TOKEN_THEME,
): ResolvedNativeIconResult {
  const computed = ComputeIconProps(input);
  const toneColor = computed.SafeTone !== 'neutral' ? theme.ToneColors[computed.SafeTone] : undefined;
  return {
    SizePx: computed.SizePx,
    Color: toneColor?.Text ?? theme.TextPrimary,
    ClassName: computed.ClassName,
    IsDecorative: computed.IsDecorative,
    AccessibilityRole: computed.AriaRole === 'img' ? 'image' : undefined,
    AccessibilityLabel: computed.AriaLabel ?? undefined,
  };
}

/** React Native binding for `icon` (DOM-free). */
export function MJIcon({ style, testID, Theme, ...input }: NativeIconProps) {
  const resolved = ResolveNativeIconProps(input, Theme);
  const computed = ComputeIconProps(input);
  return (
    <Text
      testID={testID}
      accessible={!resolved.IsDecorative}
      accessibilityRole={resolved.AccessibilityRole}
      accessibilityLabel={resolved.AccessibilityLabel}
      accessibilityHint={resolved.ClassName}
      style={[{ fontSize: resolved.SizePx, color: resolved.Color, lineHeight: resolved.SizePx }, style]}
    >
      {computed.SafeName}
    </Text>
  );
}

/** Props for the React Native `MJBadge` binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NativeBadgeProps extends BadgeInputProps {
  children?: ReactNode;
  style?: ViewStyle;
  testID?: string;
  Theme?: NativeTokenTheme;
  OnActivated?: (event: PrimitiveAfterEvent<'user'>) => void;
}

/** Resolves React Native container & text styles from `ComputeBadgeProps` (DOM-free). */
export function ResolveNativeBadgeStyle(
  input: BadgeInputProps,
  theme: NativeTokenTheme = DEFAULT_NATIVE_TOKEN_THEME,
): { ContainerStyle: ViewStyle; TextColor: string } {
  const computed = ComputeBadgeProps(input);
  const toneColor = computed.SafeTone !== 'neutral' ? theme.ToneColors[computed.SafeTone] : undefined;
  const minHeight = computed.SafeSize === 'xs' ? 18 : computed.SafeSize === 'md' ? 28 : 22;
  const paddingHorizontal = computed.SafeSize === 'xs' ? 6 : computed.SafeSize === 'md' ? 12 : 8;
  const isSolid = computed.SafeVariant === 'solid';
  const isOutline = computed.SafeVariant === 'outline';
  const solidBg = toneColor?.Text ?? theme.TextPrimary;
  const backgroundColor = isSolid ? solidBg : isOutline ? 'transparent' : (toneColor?.Bg ?? theme.BgSurfaceSunken);
  const borderColor = isSolid ? solidBg : (toneColor?.Border ?? theme.BorderDefault);
  const textColor = isSolid ? 'rgb(255, 255, 255)' : (toneColor?.Text ?? theme.TextPrimary);

  return {
    ContainerStyle: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight,
      paddingHorizontal,
      paddingVertical: 2,
      borderRadius: computed.IsPill ? 9999 : 4,
      borderWidth: 1,
      borderColor,
      backgroundColor,
      gap: 4,
    },
    TextColor: textColor,
  };
}

/** React Native binding for `badge` (DOM-free). */
export function MJBadge({ children, style, testID, Theme, OnActivated, ...input }: NativeBadgeProps) {
  const computed = ComputeBadgeProps(input);
  const { ContainerStyle, TextColor } = ResolveNativeBadgeStyle(input, Theme);
  const content = typeof children === 'string' ? <Text style={{ color: TextColor }}>{children}</Text> : children;

  if (!computed.IsInteractive) {
    return (
      <View
        testID={testID}
        accessibilityLabel={computed.AriaLabel ?? undefined}
        accessibilityHint={computed.ClassName}
        style={[ContainerStyle, style]}
      >
        {content}
      </View>
    );
  }

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={computed.AriaLabel ?? undefined}
      accessibilityHint={computed.ClassName}
      onPress={() => OnActivated?.({ Reason: 'user' })}
      style={[ContainerStyle, style]}
    >
      {content}
    </Pressable>
  );
}

/** Props for the React Native `MJMetric` binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NativeMetricProps extends MetricInputProps {
  style?: ViewStyle;
  testID?: string;
  Theme?: NativeTokenTheme;
}

/** Resolves React Native `ViewStyle` and color tokens from `ComputeMetricProps` (DOM-free). */
export function ResolveNativeMetricStyle(
  input: MetricInputProps,
  theme: NativeTokenTheme = DEFAULT_NATIVE_TOKEN_THEME,
): { ContainerStyle: ViewStyle; ValueFontSize: number; DeltaColor: string } {
  const computed = ComputeMetricProps(input);
  const toneColor = computed.SafeTone !== 'neutral' ? theme.ToneColors[computed.SafeTone] : undefined;
  const valueFontSize =
    computed.SafeSize === 'xs' ? 16 : computed.SafeSize === 'sm' ? 20 : computed.SafeSize === 'lg' ? 30 : 24;
  const deltaColor =
    computed.TrendTone === 'success'
      ? (theme.ToneColors.success?.Text ?? theme.TextPrimary)
      : computed.TrendTone === 'error'
        ? (theme.ToneColors.error?.Text ?? theme.TextPrimary)
        : theme.TextPrimary;

  return {
    ContainerStyle: {
      flexDirection: 'column',
      minHeight: computed.IsCompact ? 28 : undefined,
      gap: computed.IsCompact ? 2 : 4,
      backgroundColor: toneColor?.Bg ?? 'transparent',
    },
    ValueFontSize: valueFontSize,
    DeltaColor: deltaColor,
  };
}

/** React Native binding for `metric` (DOM-free). */
export function MJMetric({ style, testID, Theme, ...input }: NativeMetricProps) {
  const computed = ComputeMetricProps(input);
  const { ContainerStyle, ValueFontSize, DeltaColor } = ResolveNativeMetricStyle(input, Theme);
  return (
    <View
      testID={testID}
      accessibilityLabel={computed.AriaLabel ?? undefined}
      accessibilityHint={computed.ClassName}
      style={[ContainerStyle, style]}
    >
      {computed.SafeLabel.length > 0 && <Text>{computed.SafeLabel}</Text>}
      <Text style={{ fontSize: ValueFontSize, fontWeight: '700' }}>
        {computed.SafeUnit ? `${computed.FormattedValue} ${computed.SafeUnit}` : computed.FormattedValue}
      </Text>
      {computed.FormattedDelta && <Text style={{ color: DeltaColor }}>{computed.FormattedDelta}</Text>}
    </View>
  );
}

/** Props for the React Native `MJCard` binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NativeCardProps extends CardInputProps {
  children?: ReactNode;
  style?: ViewStyle;
  testID?: string;
  Theme?: NativeTokenTheme;
  OnBeforeActivate?: (event: PrimitiveBeforeEvent<'user'>) => void;
  OnAfterActivate?: (event: PrimitiveAfterEvent<'user'>) => void;
}

/** Resolves React Native `ViewStyle` from `ComputeCardProps` (DOM-free). */
export function ResolveNativeCardStyle(
  input: CardInputProps,
  theme: NativeTokenTheme = DEFAULT_NATIVE_TOKEN_THEME,
): ViewStyle {
  const computed = ComputeCardProps(input);
  const levelBg =
    computed.SafeLevel === 'sunken'
      ? theme.BgSurfaceSunken
      : computed.SafeLevel === 'elevated' || computed.SafeLevel === 'overlay'
        ? theme.BgSurfaceElevated
        : theme.BgSurface;
  const toneColor = computed.SafeTone !== 'neutral' ? theme.ToneColors[computed.SafeTone] : undefined;
  const backgroundColor = computed.IsSelected
    ? theme.BgSelected
    : computed.IsHovered
      ? theme.BgHover
      : (toneColor?.Bg ?? levelBg);
  const borderColor = computed.IsSelected
    ? theme.BorderSelected
    : (toneColor?.Border ?? (computed.IsSunken ? theme.BorderSubtle : theme.BorderDefault));

  return {
    backgroundColor,
    borderColor,
    borderWidth: 1,
    borderRadius: computed.SafeRadius === 'none' ? 0 : 12,
    padding: NATIVE_PADDING_MAP[computed.SafePadding] ?? 16,
    gap: NATIVE_PADDING_MAP[computed.SafeGap] ?? 16,
  };
}

/** React Native binding for `card` (DOM-free). */
export function MJCard({
  children,
  style,
  testID,
  Theme,
  OnBeforeActivate,
  OnAfterActivate,
  ...input
}: NativeCardProps) {
  const computed = ComputeCardProps(input);
  const resolvedStyle = ResolveNativeCardStyle(input, Theme);

  const handlePress = () => {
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

  if (!computed.IsInteractive) {
    return (
      <View
        testID={testID}
        accessibilityLabel={computed.AriaLabel ?? undefined}
        accessibilityHint={computed.ClassName}
        style={[resolvedStyle, style]}
      >
        {children}
      </View>
    );
  }

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={computed.AriaLabel ?? undefined}
      accessibilityState={{
        disabled: computed.IsDisabled,
        selected: computed.IsSelected,
      }}
      accessibilityHint={computed.ClassName}
      disabled={computed.IsDisabled}
      onPress={handlePress}
      style={[resolvedStyle, style]}
    >
      {children}
    </Pressable>
  );
}

/** React Native named header part for `MJCard`. */
export function MJCardHeader({ children, style, testID }: NativePartProps) {
  return (
    <View testID={testID} style={[{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, style]}>
      {children}
    </View>
  );
}

/** React Native named body part for `MJCard`. */
export function MJCardBody({ children, style, testID }: NativePartProps) {
  return (
    <View testID={testID} style={[{ flexDirection: 'column', gap: 8 }, style]}>
      {children}
    </View>
  );
}

/** React Native named footer part for `MJCard`. */
export function MJCardFooter({ children, style, testID }: NativePartProps) {
  return (
    <View testID={testID} style={[{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, style]}>
      {children}
    </View>
  );
}

/** Props for the React Native `MJStatTile` binding. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NativeStatTileProps extends StatTileInputProps {
  style?: ViewStyle;
  testID?: string;
  CoarsePointer?: boolean;
  Theme?: NativeTokenTheme;
  OnBeforeActivate?: (event: PrimitiveBeforeEvent<'user'>) => void;
  OnAfterActivate?: (event: PrimitiveAfterEvent<'user'>) => void;
}

/** Resolves React Native `ViewStyle` from `ComputeStatTileProps` (DOM-free). */
export function ResolveNativeStatTileStyle(
  input: StatTileInputProps & { CoarsePointer?: boolean },
  theme: NativeTokenTheme = DEFAULT_NATIVE_TOKEN_THEME,
): ViewStyle {
  const computed = ComputeStatTileProps(input);
  const cardStyle = ResolveNativeCardStyle(
    {
      Level: computed.Card.SafeLevel,
      Elevation: computed.Card.SafeElevation,
      Interactive: computed.IsInteractive,
      Selected: computed.IsSelected,
      Hovered: computed.IsHovered,
      Disabled: computed.IsDisabled,
      Padding: computed.Card.SafePadding,
      Gap: computed.Card.SafeGap,
      Tone: computed.Card.SafeTone,
    },
    theme,
  );
  const baseMinHeight = NATIVE_DENSITY_HEIGHT[computed.SafeSize] ?? 40;
  const minHeight = input.CoarsePointer && baseMinHeight < 44 ? 44 : baseMinHeight;
  return {
    ...cardStyle,
    minHeight,
  };
}

/** React Native binding for `stat-tile` (DOM-free). */
export function MJStatTile({
  style,
  testID,
  CoarsePointer,
  Theme,
  OnBeforeActivate,
  OnAfterActivate,
  ...input
}: NativeStatTileProps) {
  const computed = ComputeStatTileProps(input);
  const resolvedStyle = ResolveNativeStatTileStyle({ ...input, CoarsePointer }, Theme);

  const handlePress = () => {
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

  const inner = (
    <>
      {computed.BadgeText && (
        <MJBadge Tone={computed.Badge?.SafeTone} Size={computed.Badge?.SafeSize} Pill={true}>
          {computed.BadgeText}
        </MJBadge>
      )}
      <MJMetric
        Label={computed.Metric.SafeLabel}
        Value={computed.Metric.FormattedValue}
        FormattedDelta={computed.Metric.FormattedDelta}
        Trend={computed.Metric.SafeTrend}
        Unit={computed.Metric.SafeUnit}
        Size={computed.Metric.SafeSize}
        Density={computed.Metric.SafeDensity}
        Tone={computed.Metric.SafeTone}
        Theme={Theme}
      />
    </>
  );

  if (!computed.IsInteractive) {
    return (
      <View
        testID={testID}
        accessibilityLabel={computed.AriaLabel ?? undefined}
        accessibilityHint={computed.ClassName}
        style={[resolvedStyle, style]}
      >
        {inner}
      </View>
    );
  }

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={computed.AriaLabel ?? undefined}
      accessibilityState={{
        disabled: computed.IsDisabled,
        selected: computed.IsSelected,
      }}
      accessibilityHint={computed.ClassName}
      disabled={computed.IsDisabled}
      onPress={handlePress}
      style={[resolvedStyle, style]}
    >
      {inner}
    </Pressable>
  );
}
