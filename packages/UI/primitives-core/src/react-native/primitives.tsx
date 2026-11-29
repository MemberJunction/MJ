import type { ReactNode } from 'react';
import { Pressable, Text, View, type AccessibilityRole, type ViewStyle } from 'react-native';
import {
  ComputeRowProps,
  ComputeSurfaceProps,
  type PrimitiveAfterEvent,
  type PrimitiveBeforeEvent,
  type RowInputProps,
  type RowItemRole,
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
export interface NativeSurfaceProps extends SurfaceInputProps {
  children?: ReactNode;
  style?: ViewStyle;
  testID?: string;
  accessibilityLabel?: string;
  Theme?: NativeTokenTheme;
}

/** Props for the React Native `MJRow` tracer binding. */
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
