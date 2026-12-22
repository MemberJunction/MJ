/**
 * @fileoverview React Native MJ UI Primitives (G3) & Native Swap-In Detection.
 *
 * Implements all 10 core RN widget primitives (`surface`, `row`, `badge`, `metric`,
 * `card`, `stat-tile`, `icon`, `empty-state`, `progress-ring`, `button`) backed by
 * `@memberjunction/ui-primitives-core` pure compute helpers and token mappings, plus
 * native swap-in detection for primitive-only `ComponentSpec` payloads.
 */

import * as React from 'react';
import { Pressable, Text, View, type AccessibilityRole, type TextStyle, type ViewStyle } from 'react-native';
import {
    BUILTIN_TONES,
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
    type PrimitiveDensity,
    type PrimitiveTone,
    type RowInputProps,
    type StatTileInputProps,
    type SurfaceInputProps,
} from '@memberjunction/ui-primitives-core/core';
import {
    MJBadge,
    MJCard,
    MJCardBody,
    MJCardFooter,
    MJCardHeader,
    MJIcon,
    MJMetric,
    MJRow,
    MJRowContent,
    MJRowLeading,
    MJRowTrailing,
    MJSurface,
    MJSurfaceBody,
    MJSurfaceFooter,
    MJSurfaceHeader,
    MJStatTile,
    type NativeBadgeProps,
    type NativeCardProps,
    type NativeIconProps,
    type NativeMetricProps,
    type NativePartProps,
    type NativeRowProps,
    type NativeStatTileProps,
    type NativeSurfaceProps,
    type NativeTokenTheme,
} from '@memberjunction/ui-primitives-core/react-native';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import { GetMountedMobileTheme } from '@/theme/ThemeContext';
import { BuildNativeTokenTheme, ControlHeights, IconSizes, Radius, Spacing, Type } from '@/theme/tokens';

/** Canonical ordered list of the 10 core MJ UI Primitives supported on React Native. */
export const CORE_RN_PRIMITIVE_SLUGS = [
    'surface',
    'row',
    'badge',
    'metric',
    'card',
    'stat-tile',
    'icon',
    'empty-state',
    'progress-ring',
    'button',
] as const;

/** Union of the 10 core RN widget primitive slugs. */
export type CoreRnPrimitiveSlug = (typeof CORE_RN_PRIMITIVE_SLUGS)[number];

/** Supported visual variants for {@link MobileButton}. */
export type MobileButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';

/** Supported size tokens for {@link MobileEmptyState} and {@link MobileProgressRing}. */
export type MobilePrimitiveSize = 'sm' | 'md' | 'lg';

const VALID_BUTTON_VARIANTS: readonly MobileButtonVariant[] = ['primary', 'secondary', 'outline', 'ghost', 'danger'];
const VALID_PRIMITIVE_SIZES: readonly MobilePrimitiveSize[] = ['sm', 'md', 'lg'];
const DEFAULT_PROGRESS_RING_MAX = 100; // Standard percentage denominator for progress-ring when Max is omitted
const MIN_COARSE_TOUCH_TARGET_PX = ControlHeights.Coarse.md; // 44px minimum coarse-pointer touch target per WCAG/HIG

function resolveTone(tone: PrimitiveTone | string | null | undefined): string {
    if (typeof tone === 'string' && tone.trim().length > 0) {
        const trimmed = tone.trim().toLowerCase();
        if ((BUILTIN_TONES as readonly string[]).includes(trimmed)) {
            return trimmed;
        }
        return trimmed;
    }
    return 'neutral';
}

function resolveTheme(theme?: NativeTokenTheme): NativeTokenTheme {
    return theme ?? GetMountedMobileTheme()?.NativeTokens ?? BuildNativeTokenTheme('light');
}

// ---------------------------------------------------------------------------
// 8. EmptyState
// ---------------------------------------------------------------------------

/** Input properties for {@link ComputeEmptyStateProps} and {@link MobileEmptyState}. */
export interface EmptyStateInputProps {
    Title: string;
    Message?: string | null;
    Icon?: string | null;
    Tone?: PrimitiveTone | null;
    Size?: MobilePrimitiveSize | null;
    ActionLabel?: string | null;
    Variant?: 'default' | 'error' | null;
}

/** Deterministic computed properties for `empty-state`. */
export interface ComputedEmptyStateProps {
    SafeTitle: string;
    SafeMessage: string | null;
    SafeIcon: string;
    SafeTone: string;
    SafeSize: MobilePrimitiveSize;
    SafeVariant: 'default' | 'error';
    ClassName: string;
    PaddingPx: number;
    IconSizePx: number;
    AriaLabel: string;
}

/** Pure compute helper for `empty-state` structure and accessibility parity. */
export function ComputeEmptyStateProps(input: EmptyStateInputProps): ComputedEmptyStateProps {
    const safeTitle = input.Title.trim() || 'Nothing to display';
    const safeMessage = typeof input.Message === 'string' && input.Message.trim().length > 0 ? input.Message.trim() : null;
    const safeVariant: 'default' | 'error' = input.Variant === 'error' ? 'error' : 'default';
    const safeTone = safeVariant === 'error' ? 'error' : resolveTone(input.Tone);
    const safeSize: MobilePrimitiveSize = input.Size && VALID_PRIMITIVE_SIZES.includes(input.Size) ? input.Size : 'md';
    const safeIcon = typeof input.Icon === 'string' && input.Icon.trim().length > 0
        ? input.Icon.trim()
        : safeVariant === 'error'
            ? 'alert-triangle'
            : 'inbox';
    const paddingPx = safeSize === 'sm' ? Spacing.md : safeSize === 'lg' ? Spacing.xxl : Spacing.xl;
    const iconSizePx = safeSize === 'sm' ? IconSizes.md : safeSize === 'lg' ? IconSizes.xl : IconSizes.lg;
    const classes = [
        'mj-empty-state',
        `mj-empty-state--size-${safeSize}`,
        `mj-empty-state--tone-${safeTone}`,
        `mj-empty-state--variant-${safeVariant}`,
    ];
    return {
        SafeTitle: safeTitle,
        SafeMessage: safeMessage,
        SafeIcon: safeIcon,
        SafeTone: safeTone,
        SafeSize: safeSize,
        SafeVariant: safeVariant,
        ClassName: classes.join(' '),
        PaddingPx: paddingPx,
        IconSizePx: iconSizePx,
        AriaLabel: safeMessage ? `${safeTitle}. ${safeMessage}` : safeTitle,
    };
}

/** Resolves React Native `ViewStyle` and semantic colors for `empty-state` from tokens. */
export function ResolveNativeEmptyStateStyle(
    input: EmptyStateInputProps,
    theme?: NativeTokenTheme,
): { ContainerStyle: ViewStyle; TitleColor: string; MessageColor: string; IconColor: string } {
    const resolvedTheme = resolveTheme(theme);
    const computed = ComputeEmptyStateProps(input);
    const toneColors = computed.SafeTone !== 'neutral' ? resolvedTheme.ToneColors[computed.SafeTone] : undefined;

    return {
        ContainerStyle: {
            alignItems: 'center',
            justifyContent: 'center',
            padding: computed.PaddingPx,
            borderRadius: Radius.lg,
            borderWidth: 1,
            borderColor: toneColors?.Border ?? resolvedTheme.BorderSubtle,
            backgroundColor: toneColors?.Bg ?? resolvedTheme.BgSurfaceSunken,
            gap: Spacing.sm,
        },
        TitleColor: toneColors?.Text ?? resolvedTheme.TextPrimary,
        MessageColor: resolvedTheme.TextDisabled,
        IconColor: toneColors?.Text ?? resolvedTheme.BorderSelected,
    };
}

/** React Native props for {@link MobileEmptyState}. */
export interface MobileEmptyStateProps extends EmptyStateInputProps {
    Theme?: NativeTokenTheme;
    style?: ViewStyle;  // case-violation-ok-legacy-back-compat: React Native ViewStyle prop convention
    testID?: string;  // case-violation-ok-legacy-back-compat: React Native testID prop convention
    OnAction?: () => void;
    ActionDisabled?: boolean;
}

/** React Native binding for `empty-state` (DOM-free). */
export function MobileEmptyState({
    Theme,
    style,
    testID,
    OnAction,
    ActionDisabled,
    ...input
}: MobileEmptyStateProps): React.ReactElement {
    const computed = ComputeEmptyStateProps(input);
    const resolved = ResolveNativeEmptyStateStyle(input, Theme);
    const children: React.ReactNode[] = [
        React.createElement(MJIcon, {
            key: 'icon',
            Name: computed.SafeIcon,
            Size: computed.SafeSize === 'sm' ? 'md' : computed.SafeSize === 'lg' ? 'xl' : 'lg',
            Tone: (computed.SafeTone === 'error' ? 'error' : 'neutral') as PrimitiveTone,
            Decorative: true,
            Theme: resolveTheme(Theme),
        }),
        React.createElement(
            Text,
            {
                key: 'title',
                style: {
                    fontSize: computed.SafeSize === 'sm' ? Type.small : Type.body,
                    fontWeight: Type.semibold,
                    color: resolved.TitleColor,
                    textAlign: 'center',
                },
            },
            computed.SafeTitle,
        ),
    ];

    if (computed.SafeMessage) {
        children.push(
            React.createElement(
                Text,
                {
                    key: 'message',
                    style: {
                        fontSize: Type.small,
                        color: resolved.MessageColor,
                        textAlign: 'center',
                        lineHeight: 19,
                    },
                },
                computed.SafeMessage,
            ),
        );
    }

    if (input.ActionLabel && OnAction) {
        children.push(
            React.createElement(MobileButton, {
                key: 'action',
                Label: input.ActionLabel,
                Variant: 'secondary',
                Size: 'sm',
                Disabled: ActionDisabled,
                OnPress: OnAction,
                Theme: resolveTheme(Theme),
            }),
        );
    }

    return React.createElement(
        View,
        {
            testID,
            accessible: true,
            accessibilityLabel: computed.AriaLabel,
            accessibilityHint: computed.ClassName,
            style: [resolved.ContainerStyle, style],
        },
        ...children,
    );
}

// ---------------------------------------------------------------------------
// 9. ProgressRing
// ---------------------------------------------------------------------------

/** Input properties for {@link ComputeProgressRingProps} and {@link MobileProgressRing}. */
export interface ProgressRingInputProps {
    Value: number;
    Max?: number | null;
    Size?: MobilePrimitiveSize | number | null;
    Thickness?: number | null;
    Tone?: PrimitiveTone | null;
    Label?: string | null;
    ShowValue?: boolean | null;
}

/** Deterministic computed properties for `progress-ring`. */
export interface ComputedProgressRingProps {
    ClampedRatio: number;
    Percentage: number;
    DiameterPx: number;
    StrokeWidthPx: number;
    RadiusPx: number;
    Circumference: number;
    StrokeDashoffset: number;
    SafeTone: string;
    ShowValue: boolean;
    FormattedValue: string;
    ClassName: string;
    AriaLabel: string;
}

function resolveProgressRingDiameter(size: ProgressRingInputProps['Size']): number {
    if (typeof size === 'number' && Number.isFinite(size) && size > 0) {
        return Math.round(size);
    }
    if (size === 'sm') return 36;
    if (size === 'lg') return 72;
    return 52;
}

/** Pure compute helper for `progress-ring` geometry, clamping, and ARIA semantics. */
export function ComputeProgressRingProps(input: ProgressRingInputProps): ComputedProgressRingProps {
    const max = typeof input.Max === 'number' && Number.isFinite(input.Max) && input.Max > 0
        ? input.Max
        : DEFAULT_PROGRESS_RING_MAX;
    const rawValue = typeof input.Value === 'number' && Number.isFinite(input.Value) ? input.Value : 0;
    const ratio = Math.max(0, Math.min(1, rawValue / max));
    const percentage = Math.round(ratio * 100);
    const diameterPx = resolveProgressRingDiameter(input.Size);
    const strokeWidthPx =
        typeof input.Thickness === 'number' && Number.isFinite(input.Thickness) && input.Thickness > 0
            ? Math.max(2, Math.round(input.Thickness))
            : Math.max(4, Math.round(diameterPx * 0.12));
    const radiusPx = Math.max(1, (diameterPx - strokeWidthPx) / 2);
    const circumference = Number((2 * Math.PI * radiusPx).toFixed(2));
    const strokeDashoffset = Number((circumference * (1 - ratio)).toFixed(2));
    const safeTone = resolveTone(input.Tone);
    const showValue = input.ShowValue !== false;
    const formattedValue = `${percentage}%`;
    const labelPrefix = typeof input.Label === 'string' && input.Label.trim().length > 0 ? `${input.Label.trim()}: ` : '';
    const sizeToken = typeof input.Size === 'string' ? input.Size : 'custom';

    return {
        ClampedRatio: ratio,
        Percentage: percentage,
        DiameterPx: diameterPx,
        StrokeWidthPx: strokeWidthPx,
        RadiusPx: radiusPx,
        Circumference: circumference,
        StrokeDashoffset: strokeDashoffset,
        SafeTone: safeTone,
        ShowValue: showValue,
        FormattedValue: formattedValue,
        ClassName: `mj-progress-ring mj-progress-ring--size-${sizeToken} mj-progress-ring--tone-${safeTone}`,
        AriaLabel: `${labelPrefix}${formattedValue}`,
    };
}

/** Resolves React Native ring and label styles for `progress-ring` from tokens. */
export function ResolveNativeProgressRingStyle(
    input: ProgressRingInputProps,
    theme?: NativeTokenTheme,
): { TrackStyle: ViewStyle; IndicatorColor: string; TrackColor: string; ValueColor: string } {
    const resolvedTheme = resolveTheme(theme);
    const computed = ComputeProgressRingProps(input);
    const toneColors = computed.SafeTone !== 'neutral' ? resolvedTheme.ToneColors[computed.SafeTone] : undefined;
    const indicatorColor = toneColors?.Text ?? resolvedTheme.BorderSelected;
    const trackColor = resolvedTheme.BorderSubtle;

    return {
        TrackStyle: {
            width: computed.DiameterPx,
            height: computed.DiameterPx,
            borderRadius: Radius.pill,
            borderWidth: computed.StrokeWidthPx,
            borderColor: trackColor,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: resolvedTheme.BgSurface,
        },
        IndicatorColor: indicatorColor,
        TrackColor: trackColor,
        ValueColor: resolvedTheme.TextPrimary,
    };
}

/** React Native props for {@link MobileProgressRing}. */
export interface MobileProgressRingProps extends ProgressRingInputProps {
    Theme?: NativeTokenTheme;
    style?: ViewStyle;  // case-violation-ok-legacy-back-compat: React Native ViewStyle prop convention
    testID?: string;  // case-violation-ok-legacy-back-compat: React Native testID prop convention
}

/** React Native binding for `progress-ring` (DOM-free). */
export function MobileProgressRing({
    Theme,
    style,
    testID,
    ...input
}: MobileProgressRingProps): React.ReactElement {
    const computed = ComputeProgressRingProps(input);
    const resolved = ResolveNativeProgressRingStyle(input, Theme);
    const children: React.ReactNode[] = [];

    if (computed.ClampedRatio > 0) {
        children.push(
            React.createElement(View, {
                key: 'arc',
                style: {
                    position: 'absolute',
                    inset: -computed.StrokeWidthPx,
                    borderRadius: Radius.pill,
                    borderWidth: computed.StrokeWidthPx,
                    borderColor: 'transparent',
                    borderTopColor: resolved.IndicatorColor,
                    borderRightColor: computed.ClampedRatio >= 0.25 ? resolved.IndicatorColor : 'transparent',
                    borderBottomColor: computed.ClampedRatio >= 0.5 ? resolved.IndicatorColor : 'transparent',
                    borderLeftColor: computed.ClampedRatio >= 0.75 ? resolved.IndicatorColor : 'transparent',
                },
            }),
        );
    }

    if (computed.ShowValue) {
        children.push(
            React.createElement(
                Text,
                {
                    key: 'value',
                    style: {
                        fontSize: computed.DiameterPx <= 40 ? Type.caption : Type.small,
                        fontWeight: Type.bold,
                        color: resolved.ValueColor,
                    },
                },
                computed.FormattedValue,
            ),
        );
    }

    return React.createElement(
        View,
        {
            testID,
            accessible: true,
            accessibilityRole: 'progressbar' as AccessibilityRole,
            accessibilityLabel: computed.AriaLabel,
            accessibilityHint: computed.ClassName,
            accessibilityValue: { min: 0, max: 100, now: computed.Percentage },
            style: [resolved.TrackStyle, style],
        },
        ...children,
    );
}

// ---------------------------------------------------------------------------
// 10. Button
// ---------------------------------------------------------------------------

/** Input properties for {@link ComputeButtonProps} and {@link MobileButton}. */
export interface ButtonInputProps {
    Label?: string;
    Variant?: MobileButtonVariant | null;
    Size?: PrimitiveDensity | null;
    Tone?: PrimitiveTone | null;
    Disabled?: boolean | null;
    Loading?: boolean | null;
    FullWidth?: boolean | null;
    CoarsePointer?: boolean | null;
    AccessibilityLabel?: string | null;
}

/** Deterministic computed properties for `button`. */
export interface ComputedButtonProps {
    SafeVariant: MobileButtonVariant;
    SafeSize: string;
    SafeTone: string;
    IsDisabled: boolean;
    IsLoading: boolean;
    IsFullWidth: boolean;
    MinHeightPx: number;
    PaddingHorizontalPx: number;
    Classes: readonly string[];
    ClassName: string;
    AriaDisabled: boolean;
    AriaLabel: string | null;
}

/** Pure compute helper for `button` variant, density, touch target, and ARIA semantics. */
export function ComputeButtonProps(input: ButtonInputProps = {}): ComputedButtonProps {
    const safeVariant: MobileButtonVariant =
        input.Variant && VALID_BUTTON_VARIANTS.includes(input.Variant) ? input.Variant : 'primary';
    const rawSize = typeof input.Size === 'string' && input.Size.trim().length > 0 ? input.Size.trim().toLowerCase() : 'md';
    const safeSize = rawSize === 'xs' || rawSize === 'sm' || rawSize === 'md' || rawSize === 'lg' ? rawSize : 'md';
    const safeTone = safeVariant === 'danger' ? 'error' : resolveTone(input.Tone);
    const isLoading = input.Loading === true;
    const isDisabled = input.Disabled === true || isLoading;
    const coarse = input.CoarsePointer !== false;

    const baseHeight =
        safeSize === 'xs'
            ? ControlHeights.Desktop.xs
            : safeSize === 'sm'
                ? ControlHeights.Desktop.sm
                : safeSize === 'lg'
                    ? ControlHeights.Desktop.lg
                    : ControlHeights.Desktop.md;
    const minHeightPx = coarse && baseHeight < MIN_COARSE_TOUCH_TARGET_PX ? MIN_COARSE_TOUCH_TARGET_PX : baseHeight;
    const paddingHorizontalPx =
        safeSize === 'xs' ? Spacing.sm : safeSize === 'sm' ? Spacing.md : safeSize === 'lg' ? Spacing.xl : Spacing.lg;

    const classes = [
        'mj-button',
        `mj-button--variant-${safeVariant}`,
        `mj-button--size-${safeSize}`,
        `mj-button--tone-${safeTone}`,
    ];
    if (isDisabled) classes.push('is-disabled');
    if (isLoading) classes.push('is-loading');
    if (input.FullWidth === true) classes.push('mj-button--full-width');

    const label =
        typeof input.AccessibilityLabel === 'string' && input.AccessibilityLabel.trim().length > 0
            ? input.AccessibilityLabel.trim()
            : typeof input.Label === 'string' && input.Label.trim().length > 0
                ? input.Label.trim()
                : null;

    return {
        SafeVariant: safeVariant,
        SafeSize: safeSize,
        SafeTone: safeTone,
        IsDisabled: isDisabled,
        IsLoading: isLoading,
        IsFullWidth: input.FullWidth === true,
        MinHeightPx: minHeightPx,
        PaddingHorizontalPx: paddingHorizontalPx,
        Classes: classes,
        ClassName: classes.join(' '),
        AriaDisabled: isDisabled,
        AriaLabel: label,
    };
}

/** Resolves React Native `ViewStyle` and `TextStyle` for `button` from tokens. */
export function ResolveNativeButtonStyle(
    input: ButtonInputProps = {},
    theme?: NativeTokenTheme,
): { ContainerStyle: ViewStyle; LabelStyle: TextStyle } {
    const resolvedTheme = resolveTheme(theme);
    const computed = ComputeButtonProps(input);

    const brandColor = resolvedTheme.BorderSelected;
    const inverseColor = resolvedTheme.BgSurface;

    let backgroundColor: string = brandColor;
    let borderColor: string = brandColor;
    let textColor: string = inverseColor;

    switch (computed.SafeVariant) {
        case 'secondary':
            backgroundColor = resolvedTheme.BgSurfaceSunken;
            borderColor = resolvedTheme.BorderDefault;
            textColor = resolvedTheme.TextPrimary;
            break;
        case 'outline':
            backgroundColor = 'transparent';
            borderColor = resolvedTheme.BorderDefault;
            textColor = resolvedTheme.TextPrimary;
            break;
        case 'ghost':
            backgroundColor = 'transparent';
            borderColor = 'transparent';
            textColor = brandColor;
            break;
        case 'danger':
            backgroundColor = resolvedTheme.ToneColors.error?.Text ?? brandColor;
            borderColor = backgroundColor;
            textColor = inverseColor;
            break;
        case 'primary':
        default:
            backgroundColor = brandColor;
            borderColor = brandColor;
            textColor = inverseColor;
            break;
    }

    if (computed.IsDisabled) {
        textColor = computed.SafeVariant === 'primary' || computed.SafeVariant === 'danger'
            ? inverseColor
            : resolvedTheme.TextDisabled;
    }

    return {
        ContainerStyle: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: computed.MinHeightPx,
            paddingHorizontal: computed.PaddingHorizontalPx,
            paddingVertical: Spacing.sm,
            borderRadius: Radius.md,
            borderWidth: computed.SafeVariant === 'ghost' ? 0 : 1,
            borderColor,
            backgroundColor,
            opacity: computed.IsDisabled ? 0.55 : 1,
            gap: Spacing.sm,
            ...(computed.IsFullWidth ? { width: '100%' } : {}),
        },
        LabelStyle: {
            fontSize: computed.SafeSize === 'xs' ? Type.caption : computed.SafeSize === 'lg' ? Type.body : Type.small,
            fontWeight: Type.semibold,
            color: textColor,
        },
    };
}

/** React Native props for {@link MobileButton}. */
export interface MobileButtonProps extends ButtonInputProps {
    children?: React.ReactNode;  // case-violation-ok-legacy-back-compat: React children JSX prop convention
    style?: ViewStyle;  // case-violation-ok-legacy-back-compat: React Native ViewStyle prop convention
    testID?: string;  // case-violation-ok-legacy-back-compat: React Native testID prop convention
    Theme?: NativeTokenTheme;
    OnPress?: () => void;
    onPress?: () => void;  // case-violation-ok-legacy-back-compat: React Native Pressable handler alias
    onClick?: () => void;  // case-violation-ok-legacy-back-compat: Web-parity button click alias
}

/** React Native binding for `button` (DOM-free). */
export function MobileButton({
    children,
    style,
    testID,
    Theme,
    OnPress,
    onPress,
    onClick,
    ...input
}: MobileButtonProps): React.ReactElement {
    const computed = ComputeButtonProps(input);
    const { ContainerStyle, LabelStyle } = ResolveNativeButtonStyle(input, Theme);
    const handler = OnPress ?? onPress ?? onClick;

    const content =
        children !== undefined && children !== null
            ? typeof children === 'string'
                ? React.createElement(Text, { style: LabelStyle }, children)
                : children
            : React.createElement(Text, { style: LabelStyle }, input.Label ?? '');

    return React.createElement(
        Pressable,
        {
            testID,
            accessibilityRole: 'button',
            accessibilityLabel: computed.AriaLabel ?? undefined,
            accessibilityHint: computed.ClassName,
            accessibilityState: {
                disabled: computed.IsDisabled,
                busy: computed.IsLoading,
            },
            disabled: computed.IsDisabled,
            onPress: computed.IsDisabled ? undefined : handler,
            style: [ContainerStyle, style],
        },
        content,
    );
}

// ---------------------------------------------------------------------------
// Themed mobile wrappers for primitives 1-7 from @memberjunction/ui-primitives-core
// ---------------------------------------------------------------------------

/** Mobile-themed wrapper around `MJSurface` injecting `BuildNativeTokenTheme()`. */
export function MobileSurface(props: NativeSurfaceProps): React.ReactElement {
    return React.createElement(MJSurface, { ...props, Theme: resolveTheme(props.Theme) });
}

/** Mobile-themed wrapper around `MJSurfaceHeader`. */
export function MobileSurfaceHeader(props: NativePartProps): React.ReactElement {
    return React.createElement(MJSurfaceHeader, props);
}

/** Mobile-themed wrapper around `MJSurfaceBody`. */
export function MobileSurfaceBody(props: NativePartProps): React.ReactElement {
    return React.createElement(MJSurfaceBody, props);
}

/** Mobile-themed wrapper around `MJSurfaceFooter`. */
export function MobileSurfaceFooter(props: NativePartProps): React.ReactElement {
    return React.createElement(MJSurfaceFooter, props);
}

/** Mobile-themed wrapper around `MJRow` defaulting `CoarsePointer: true` (44px target). */
export function MobileRow(props: NativeRowProps): React.ReactElement {
    return React.createElement(MJRow, {
        ...props,
        CoarsePointer: props.CoarsePointer ?? true,
        Theme: resolveTheme(props.Theme),
    });
}

/** Mobile-themed wrapper around `MJRowLeading`. */
export function MobileRowLeading(props: NativePartProps): React.ReactElement {
    return React.createElement(MJRowLeading, props);
}

/** Mobile-themed wrapper around `MJRowContent`. */
export function MobileRowContent(props: NativePartProps): React.ReactElement {
    return React.createElement(MJRowContent, props);
}

/** Mobile-themed wrapper around `MJRowTrailing`. */
export function MobileRowTrailing(props: NativePartProps): React.ReactElement {
    return React.createElement(MJRowTrailing, props);
}

/** Mobile-themed wrapper around `MJBadge`. */
export function MobileBadge(props: NativeBadgeProps): React.ReactElement {
    return React.createElement(MJBadge, { ...props, Theme: resolveTheme(props.Theme) });
}

/** Mobile-themed wrapper around `MJMetric`. */
export function MobileMetric(props: NativeMetricProps): React.ReactElement {
    return React.createElement(MJMetric, { ...props, Theme: resolveTheme(props.Theme) });
}

/** Mobile-themed wrapper around `MJCard`. */
export function MobileCard(props: NativeCardProps): React.ReactElement {
    return React.createElement(MJCard, { ...props, Theme: resolveTheme(props.Theme) });
}

/** Mobile-themed wrapper around `MJCardHeader`. */
export function MobileCardHeader(props: NativePartProps): React.ReactElement {
    return React.createElement(MJCardHeader, props);
}

/** Mobile-themed wrapper around `MJCardBody`. */
export function MobileCardBody(props: NativePartProps): React.ReactElement {
    return React.createElement(MJCardBody, props);
}

/** Mobile-themed wrapper around `MJCardFooter`. */
export function MobileCardFooter(props: NativePartProps): React.ReactElement {
    return React.createElement(MJCardFooter, props);
}

/** Mobile-themed wrapper around `MJStatTile` defaulting `CoarsePointer: true`. */
export function MobileStatTile(props: NativeStatTileProps): React.ReactElement {
    return React.createElement(MJStatTile, {
        ...props,
        CoarsePointer: props.CoarsePointer ?? true,
        Theme: resolveTheme(props.Theme),
    });
}

/** Mobile-themed wrapper around `MJIcon`. */
export function MobileIcon(props: NativeIconProps): React.ReactElement {
    return React.createElement(MJIcon, { ...props, Theme: resolveTheme(props.Theme) });
}

// ---------------------------------------------------------------------------
// Complete 10-Primitive Host Registry for props.primitives (P12)
// ---------------------------------------------------------------------------

/**
 * Full React Native `props.primitives` registry exposing all 10 core MJ UI Primitives
 * (`surface`, `row`, `badge`, `metric`, `card`, `stat-tile`, `icon`, `empty-state`,
 * `progress-ring`, `button`) and their slot parts.
 */
export interface MobileUIPrimitiveRegistry {
    Surface: React.ComponentType<NativeSurfaceProps>;
    SurfaceHeader: React.ComponentType<NativePartProps>;
    SurfaceBody: React.ComponentType<NativePartProps>;
    SurfaceFooter: React.ComponentType<NativePartProps>;
    Row: React.ComponentType<NativeRowProps>;
    RowLeading: React.ComponentType<NativePartProps>;
    RowContent: React.ComponentType<NativePartProps>;
    RowTrailing: React.ComponentType<NativePartProps>;
    Badge: React.ComponentType<NativeBadgeProps>;
    Metric: React.ComponentType<NativeMetricProps>;
    Card: React.ComponentType<NativeCardProps>;
    CardHeader: React.ComponentType<NativePartProps>;
    CardBody: React.ComponentType<NativePartProps>;
    CardFooter: React.ComponentType<NativePartProps>;
    StatTile: React.ComponentType<NativeStatTileProps>;
    Icon: React.ComponentType<NativeIconProps>;
    EmptyState: React.ComponentType<MobileEmptyStateProps>;
    ProgressRing: React.ComponentType<MobileProgressRingProps>;
    Button: React.ComponentType<MobileButtonProps>;
}

/** Options configuring {@link CreateMobileUIPrimitiveRegistry}. */
export interface MobileUIPrimitiveRegistryOptions {
    Theme?: NativeTokenTheme;
    Mode?: 'light' | 'dark';
    CoarsePointer?: boolean;
}

/**
 * Creates the host-controlled `props.primitives` registry for native React Native
 * component execution. Strictly isolated from user `props.components` (P12).
 */
export function CreateMobileUIPrimitiveRegistry(
    options: MobileUIPrimitiveRegistryOptions = {},
): MobileUIPrimitiveRegistry {
    const theme =
        options.Theme ??
        (options.Mode
            ? BuildNativeTokenTheme(options.Mode)
            : (GetMountedMobileTheme()?.NativeTokens ?? BuildNativeTokenTheme('light')));
    const coarsePointer = options.CoarsePointer ?? true;

    return {
        Surface: (props: NativeSurfaceProps) =>
            React.createElement(MJSurface, { ...props, Theme: props.Theme ?? theme }),
        SurfaceHeader: MobileSurfaceHeader,
        SurfaceBody: MobileSurfaceBody,
        SurfaceFooter: MobileSurfaceFooter,
        Row: (props: NativeRowProps) =>
            React.createElement(MJRow, {
                ...props,
                CoarsePointer: props.CoarsePointer ?? coarsePointer,
                Theme: props.Theme ?? theme,
            }),
        RowLeading: MobileRowLeading,
        RowContent: MobileRowContent,
        RowTrailing: MobileRowTrailing,
        Badge: (props: NativeBadgeProps) =>
            React.createElement(MJBadge, { ...props, Theme: props.Theme ?? theme }),
        Metric: (props: NativeMetricProps) =>
            React.createElement(MJMetric, { ...props, Theme: props.Theme ?? theme }),
        Card: (props: NativeCardProps) =>
            React.createElement(MJCard, { ...props, Theme: props.Theme ?? theme }),
        CardHeader: MobileCardHeader,
        CardBody: MobileCardBody,
        CardFooter: MobileCardFooter,
        StatTile: (props: NativeStatTileProps) =>
            React.createElement(MJStatTile, {
                ...props,
                CoarsePointer: props.CoarsePointer ?? coarsePointer,
                Theme: props.Theme ?? theme,
            }),
        Icon: (props: NativeIconProps) =>
            React.createElement(MJIcon, { ...props, Theme: props.Theme ?? theme }),
        EmptyState: (props: MobileEmptyStateProps) =>
            React.createElement(MobileEmptyState, { ...props, Theme: props.Theme ?? theme }),
        ProgressRing: (props: MobileProgressRingProps) =>
            React.createElement(MobileProgressRing, { ...props, Theme: props.Theme ?? theme }),
        Button: (props: MobileButtonProps) =>
            React.createElement(MobileButton, {
                ...props,
                CoarsePointer: props.CoarsePointer ?? coarsePointer,
                Theme: props.Theme ?? theme,
            }),
    };
}

// ---------------------------------------------------------------------------
// Native Swap-In Detection for Primitive-Only Specs (G3)
// ---------------------------------------------------------------------------

/** Result of analyzing whether a `ComponentSpec` can swap directly into native RN primitives. */
export interface PrimitiveSwapInAnalysis {
    /** True when the spec uses MJ UI Primitives with zero browser-only DOM/canvas requirements. */
    CanUseNativePrimitives: boolean;
    /** True when `spec.code` references at least one `props.primitives` / `primitives.*` member. */
    UsesPrimitives: boolean;
    /** Canonical primitive slugs referenced anywhere in the spec hierarchy. */
    UsedPrimitives: readonly CoreRnPrimitiveSlug[];
    /** Reasons why native primitive swap-in was declined (empty when eligible). */
    Blockers: readonly string[];
}

const PRIMITIVE_REFERENCE_PATTERNS: ReadonlyArray<{ Slug: CoreRnPrimitiveSlug; Pattern: RegExp }> = [
    { Slug: 'surface', Pattern: /\bprimitives\s*\.\s*Surface(?:Header|Body|Footer)?\b/ },
    { Slug: 'row', Pattern: /\bprimitives\s*\.\s*Row(?:Leading|Content|Trailing)?\b/ },
    { Slug: 'badge', Pattern: /\bprimitives\s*\.\s*Badge\b/ },
    { Slug: 'metric', Pattern: /\bprimitives\s*\.\s*Metric\b/ },
    { Slug: 'card', Pattern: /\bprimitives\s*\.\s*Card(?:Header|Body|Footer)?\b/ },
    { Slug: 'stat-tile', Pattern: /\bprimitives\s*\.\s*StatTile\b/ },
    { Slug: 'icon', Pattern: /\bprimitives\s*\.\s*Icon\b/ },
    { Slug: 'empty-state', Pattern: /\bprimitives\s*\.\s*EmptyState\b/ },
    { Slug: 'progress-ring', Pattern: /\bprimitives\s*\.\s*ProgressRing\b/ },
    { Slug: 'button', Pattern: /\bprimitives\s*\.\s*Button\b/ },
];

const PRIMITIVE_EXPORT_TO_SLUG: Readonly<Record<string, CoreRnPrimitiveSlug>> = {
    Surface: 'surface',
    SurfaceHeader: 'surface',
    SurfaceBody: 'surface',
    SurfaceFooter: 'surface',
    Row: 'row',
    RowLeading: 'row',
    RowContent: 'row',
    RowTrailing: 'row',
    Badge: 'badge',
    Metric: 'metric',
    Card: 'card',
    CardHeader: 'card',
    CardBody: 'card',
    CardFooter: 'card',
    StatTile: 'stat-tile',
    Icon: 'icon',
    EmptyState: 'empty-state',
    ProgressRing: 'progress-ring',
    Button: 'button',
};

const PRIMITIVE_DESTRUCTURE_PATTERN =
    /(?:(?:const|let|var)\s*\{([^}]+)\}\s*=\s*(?:props\s*\.\s*)?primitives\b|\bprimitives\s*:\s*\{([^}]+)\})/g;

const BROWSER_ONLY_PATTERNS: ReadonlyArray<{ Reason: string; Pattern: RegExp }> = [
    { Reason: 'references browser document API', Pattern: /\bdocument\s*\.\s*(?:getElementById|querySelector|createElement|body)\b/ },
    { Reason: 'uses HTML canvas or SVG/iframe DOM tags', Pattern: /<\s*(?:canvas|iframe|svg)\b/i },
    { Reason: 'references browser HTML/DOM global classes', Pattern: /\b(?:HTMLCanvasElement|HTMLElement|SVGElement|ResizeObserver|MutationObserver)\b/ },
];

function collectHierarchySpecs(spec: ComponentSpec): ComponentSpec[] {
    const out: ComponentSpec[] = [];
    const seen = new Set<ComponentSpec>();
    const visit = (node: ComponentSpec | null | undefined): void => {
        if (!node || seen.has(node)) return;
        seen.add(node);
        out.push(node);
        for (const dep of node.dependencies ?? []) {
            visit(dep as ComponentSpec);
        }
    };
    visit(spec);
    return out;
}

function collectUsedPrimitivesInCode(code: string, used: Set<CoreRnPrimitiveSlug>): void {
    for (const entry of PRIMITIVE_REFERENCE_PATTERNS) {
        if (entry.Pattern.test(code)) {
            used.add(entry.Slug);
        }
    }
    const destructureMatches = code.matchAll(PRIMITIVE_DESTRUCTURE_PATTERN);
    for (const match of destructureMatches) {
        const body = match[1] ?? match[2] ?? '';
        for (const part of body.split(',')) {
            const cleaned = part.trim().split(/[:=]/)[0]?.trim();
            if (cleaned && Object.prototype.hasOwnProperty.call(PRIMITIVE_EXPORT_TO_SLUG, cleaned)) {
                used.add(PRIMITIVE_EXPORT_TO_SLUG[cleaned]);
            }
        }
    }
}

/**
 * Inspects a {@link ComponentSpec} hierarchy to determine whether it is a primitive-only
 * spec eligible for zero-WebView native RN primitive rendering (G3 swap-in).
 *
 * A spec qualifies when it references `props.primitives.*` (directly or via destructured
 * `{ primitives }`), declares zero DOM/canvas-only libraries, and contains no browser-only
 * DOM APIs (`document.*`, `<canvas>`, `<iframe>`, `<svg>`, `ResizeObserver`).
 */
export function DetectPrimitiveOnlySpec(
    spec: ComponentSpec | null | undefined,
    isMobileLibrarySupported?: (lib: { name: string; globalVariable: string }) => boolean,
): PrimitiveSwapInAnalysis {
    if (!spec || typeof spec.code !== 'string' || !spec.code.trim()) {
        return {
            CanUseNativePrimitives: false,
            UsesPrimitives: false,
            UsedPrimitives: [],
            Blockers: ['ComponentSpec has no renderable code.'],
        };
    }

    const used = new Set<CoreRnPrimitiveSlug>();
    const blockers: string[] = [];
    const specs = collectHierarchySpecs(spec);

    for (const node of specs) {
        const code = typeof node.code === 'string' ? node.code : '';
        collectUsedPrimitivesInCode(code, used);
        for (const browserPattern of BROWSER_ONLY_PATTERNS) {
            if (browserPattern.Pattern.test(code) && !blockers.includes(browserPattern.Reason)) {
                blockers.push(browserPattern.Reason);
            }
        }
        if (isMobileLibrarySupported) {
            for (const lib of node.libraries ?? []) {
                if (!isMobileLibrarySupported({ name: lib.name, globalVariable: lib.globalVariable })) {
                    blockers.push(`requires browser-only library "${lib.name}"`);
                }
            }
        }
    }

    const usedPrimitives = CORE_RN_PRIMITIVE_SLUGS.filter((slug) => used.has(slug));
    const usesPrimitives = usedPrimitives.length > 0;
    if (!usesPrimitives) {
        blockers.push('spec does not reference props.primitives');
    }

    return {
        CanUseNativePrimitives: usesPrimitives && blockers.length === 0,
        UsesPrimitives: usesPrimitives,
        UsedPrimitives: usedPrimitives,
        Blockers: blockers,
    };
}

/**
 * Convenience predicate returning `true` when {@link DetectPrimitiveOnlySpec} determines
 * the spec should render via native RN MJ UI Primitives instead of `DomComponentHost`.
 */
export function ShouldUseNativePrimitivesRenderer(
    spec: ComponentSpec | null | undefined,
    isMobileLibrarySupported?: (lib: { name: string; globalVariable: string }) => boolean,
): boolean {
    return DetectPrimitiveOnlySpec(spec, isMobileLibrarySupported).CanUseNativePrimitives;
}

/**
 * Computes normalized core descriptor parity metadata for G3 tests across
 * `@memberjunction/ui-primitives-core` and MobileApp RN bindings.
 */
export function BuildPrimitiveParitySnapshot(): {
    Surface: ReturnType<typeof ComputeSurfaceProps>;
    Row: ReturnType<typeof ComputeRowProps>;
    Badge: ReturnType<typeof ComputeBadgeProps>;
    Metric: ReturnType<typeof ComputeMetricProps>;
    Card: ReturnType<typeof ComputeCardProps>;
    StatTile: ReturnType<typeof ComputeStatTileProps>;
    Icon: ReturnType<typeof ComputeIconProps>;
    EmptyState: ComputedEmptyStateProps;
    ProgressRing: ComputedProgressRingProps;
    Button: ComputedButtonProps;
} {
    return {
        Surface: ComputeSurfaceProps({ Level: 'base', Padding: 'md', Radius: 'surface' }),
        Row: ComputeRowProps({ Density: 'md', Interactive: true }),
        Badge: ComputeBadgeProps({ Tone: 'info', Variant: 'subtle', Size: 'sm' }),
        Metric: ComputeMetricProps({ Label: 'ARR', Value: 120000, Trend: 'up', FormattedDelta: '+12%' }),
        Card: ComputeCardProps({ Level: 'elevated', Interactive: true }),
        StatTile: ComputeStatTileProps({ Label: 'Active', Value: 42, BadgeText: 'Live', BadgeTone: 'success' }),
        Icon: ComputeIconProps({ Name: 'sparkles', Size: 'md' }),
        EmptyState: ComputeEmptyStateProps({ Title: 'Empty', Message: 'No records found' }),
        ProgressRing: ComputeProgressRingProps({ Value: 75, Label: 'Quota' }),
        Button: ComputeButtonProps({ Label: 'Apply', Variant: 'primary', CoarsePointer: true }),
    };
}
