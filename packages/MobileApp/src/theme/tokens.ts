/**
 * @fileoverview MemberJunction's design tokens for React Native, derived from
 * `@memberjunction/ui-primitives-core` (`MJ_RESOLVED_TOKENS_LIGHT`, `MJ_RESOLVED_TOKENS_DARK`,
 * `MJ_SPACING`, `MJ_RADII`, `MJ_TYPOGRAPHY`, `MJ_CONTROL_HEIGHTS`, `MJ_ICON_SIZES`).
 *
 * Preserves all backwards-compatible MobileApp exports (`Colors`, `ChatColors`, `Spacing`,
 * `Radius`, `Type`, `Shadow`, `ColorForAgent`) while eliminating hardcoded token duplication.
 */

import {
    MJ_CONTROL_HEIGHTS,
    MJ_ICON_SIZES,
    MJ_RADII,
    MJ_RESOLVED_TOKENS_DARK,
    MJ_RESOLVED_TOKENS_LIGHT,
    MJ_SPACING,
    MJ_TYPOGRAPHY,
} from '@memberjunction/ui-primitives-core/core';
import type { NativeTokenTheme } from '@memberjunction/ui-primitives-core/react-native';

/**
 * Semantic colour palette derived from `@memberjunction/ui-primitives-core`'s light token map
 * (`MJ_RESOLVED_TOKENS_LIGHT`).
 */
export const Colors = {
    // Surfaces
    /** `--mj-bg-page` */
    bg: MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-page'],
    /** `--mj-bg-surface` */
    surface: MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-surface'],
    /** `--mj-bg-surface-sunken` */
    surface2: MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-surface-sunken'],
    /** `--mj-bg-surface-hover`, used as the user-message ground on light rows. */
    userBg: MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-surface-hover'],

    // Text
    /** `--mj-text-primary` */
    ink: MJ_RESOLVED_TOKENS_LIGHT['--mj-text-primary'],
    /** `--mj-text-secondary` */
    ink2: MJ_RESOLVED_TOKENS_LIGHT['--mj-text-secondary'],
    /** `--mj-text-muted` */
    ink3: MJ_RESOLVED_TOKENS_LIGHT['--mj-text-muted'],
    /** `--mj-brand-on-primary` */
    inverse: MJ_RESOLVED_TOKENS_LIGHT['--mj-brand-on-primary'],

    // Lines
    /** `--mj-border-subtle` */
    line: MJ_RESOLVED_TOKENS_LIGHT['--mj-border-subtle'],
    /** `--mj-border-default` */
    line2: MJ_RESOLVED_TOKENS_LIGHT['--mj-border-default'],
    /** `--mj-border-strong` */
    line3: MJ_RESOLVED_TOKENS_LIGHT['--mj-border-strong'],

    // Brand
    /** `--mj-brand-primary` */
    brand: MJ_RESOLVED_TOKENS_LIGHT['--mj-brand-primary'],
    /** `--mj-brand-primary-hover` */
    brandHover: MJ_RESOLVED_TOKENS_LIGHT['--mj-brand-primary-hover'],
    /** `--mj-status-info-bg` */
    brandSoft: MJ_RESOLVED_TOKENS_LIGHT['--mj-status-info-bg'],

    // Per-agent identity, for avatars and mention chips.
    agentSkip: MJ_RESOLVED_TOKENS_LIGHT['--mj-brand-primary'],
    agentResearch: '#7c3aed',
    agentAnalyst: '#d97706',
    agentForecaster: MJ_RESOLVED_TOKENS_LIGHT['--mj-status-success-text'],
    agentEmailDrafter: MJ_RESOLVED_TOKENS_LIGHT['--mj-text-link'],
    agentFallback: MJ_RESOLVED_TOKENS_LIGHT['--mj-text-muted'],

    // Status
    /** `--mj-status-success-text` */
    positive: MJ_RESOLVED_TOKENS_LIGHT['--mj-status-success-text'],
    /** `--mj-status-success-bg` */
    positiveSoft: MJ_RESOLVED_TOKENS_LIGHT['--mj-status-success-bg'],
    /** `--mj-status-warning-border` */
    warn: MJ_RESOLVED_TOKENS_LIGHT['--mj-status-warning-border'],
    /** `--mj-status-warning-bg` */
    warnSoft: MJ_RESOLVED_TOKENS_LIGHT['--mj-status-warning-bg'],
    /** `--mj-status-error-text` */
    danger: MJ_RESOLVED_TOKENS_LIGHT['--mj-status-error-text'],
    /** `--mj-status-error-bg` */
    dangerSoft: MJ_RESOLVED_TOKENS_LIGHT['--mj-status-error-bg'],
} as const;

/**
 * Dark-mode semantic palette derived from `@memberjunction/ui-primitives-core`'s dark token map
 * (`MJ_RESOLVED_TOKENS_DARK`).
 */
export const ColorsDark = {
    bg: MJ_RESOLVED_TOKENS_DARK['--mj-bg-page'],
    surface: MJ_RESOLVED_TOKENS_DARK['--mj-bg-surface'],
    surface2: MJ_RESOLVED_TOKENS_DARK['--mj-bg-surface-sunken'],
    userBg: MJ_RESOLVED_TOKENS_DARK['--mj-bg-surface-hover'],
    ink: MJ_RESOLVED_TOKENS_DARK['--mj-text-primary'],
    ink2: MJ_RESOLVED_TOKENS_DARK['--mj-text-secondary'],
    ink3: MJ_RESOLVED_TOKENS_DARK['--mj-text-muted'],
    inverse: MJ_RESOLVED_TOKENS_DARK['--mj-brand-on-primary'],
    line: MJ_RESOLVED_TOKENS_DARK['--mj-border-subtle'],
    line2: MJ_RESOLVED_TOKENS_DARK['--mj-border-default'],
    line3: MJ_RESOLVED_TOKENS_DARK['--mj-border-strong'],
    brand: MJ_RESOLVED_TOKENS_DARK['--mj-brand-primary'],
    brandHover: MJ_RESOLVED_TOKENS_DARK['--mj-brand-primary-hover'],
    brandSoft: MJ_RESOLVED_TOKENS_DARK['--mj-status-info-bg'],
    positive: MJ_RESOLVED_TOKENS_DARK['--mj-status-success-text'],
    positiveSoft: MJ_RESOLVED_TOKENS_DARK['--mj-status-success-bg'],
    warn: MJ_RESOLVED_TOKENS_DARK['--mj-status-warning-border'],
    warnSoft: MJ_RESOLVED_TOKENS_DARK['--mj-status-warning-bg'],
    danger: MJ_RESOLVED_TOKENS_DARK['--mj-status-error-text'],
    dangerSoft: MJ_RESOLVED_TOKENS_DARK['--mj-status-error-bg'],
} as const;

/**
 * Builds a {@link NativeTokenTheme} backed directly by `@memberjunction/ui-primitives-core`
 * resolved light or dark tokens.
 */
export function BuildNativeTokenTheme(mode: 'light' | 'dark' = 'light'): NativeTokenTheme {
    const resolved = mode === 'dark' ? MJ_RESOLVED_TOKENS_DARK : MJ_RESOLVED_TOKENS_LIGHT;
    return {
        BgSurface: resolved['--mj-bg-surface'],
        BgSurfaceSunken: resolved['--mj-bg-surface-sunken'],
        BgSurfaceElevated: resolved['--mj-bg-surface-elevated'],
        BgSelected: resolved['--mj-surface-base-bg-selected'],
        BgHover: resolved['--mj-bg-surface-hover'],
        BorderDefault: resolved['--mj-border-default'],
        BorderSubtle: resolved['--mj-border-subtle'],
        BorderSelected: resolved['--mj-surface-base-border-selected'],
        TextPrimary: resolved['--mj-text-primary'],
        TextDisabled: resolved['--mj-text-disabled'],
        ToneColors: {
            success: {
                Bg: resolved['--mj-tone-success-bg'],
                Border: resolved['--mj-tone-success-border'],
                Text: resolved['--mj-tone-success-text'],
            },
            warning: {
                Bg: resolved['--mj-tone-warning-bg'],
                Border: resolved['--mj-tone-warning-border'],
                Text: resolved['--mj-tone-warning-text'],
            },
            error: {
                Bg: resolved['--mj-tone-error-bg'],
                Border: resolved['--mj-tone-error-border'],
                Text: resolved['--mj-tone-error-text'],
            },
            info: {
                Bg: resolved['--mj-tone-info-bg'],
                Border: resolved['--mj-tone-info-border'],
                Text: resolved['--mj-tone-info-text'],
            },
        },
    };
}

/**
 * Chat-specific tokens derived from `@memberjunction/ui-primitives-core` tokens.
 */
export const ChatColors = {
    /** `--mj-chat-bubble-user-bg` */
    bubbleUserBg: MJ_RESOLVED_TOKENS_LIGHT['--mj-brand-primary'],
    /** `--mj-chat-bubble-user-text` */
    bubbleUserText: MJ_RESOLVED_TOKENS_LIGHT['--mj-brand-on-primary'],
    /** `--mj-chat-bubble-agent-bg` */
    bubbleAgentBg: MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-page'],
    /** `--mj-chat-bubble-agent-text` */
    bubbleAgentText: MJ_RESOLVED_TOKENS_LIGHT['--mj-text-primary'],
    /** `--mj-chat-composer-bg` */
    composerBg: MJ_RESOLVED_TOKENS_LIGHT['--mj-bg-surface'],
    /** `--mj-chat-composer-border` */
    composerBorder: MJ_RESOLVED_TOKENS_LIGHT['--mj-border-default'],
    /** `--mj-chat-presence-pulse-color` */
    presencePulse: MJ_RESOLVED_TOKENS_LIGHT['--mj-brand-primary'],
    /** `--mj-chat-voice-thinking` */
    voiceThinking: MJ_RESOLVED_TOKENS_LIGHT['--mj-status-warning-border'],
} as const;

/** Spacing scale in px derived from `MJ_SPACING` (`xs`=4 … `xxxl`=32). */
export const Spacing = {
    xs: MJ_SPACING['1'],
    sm: MJ_SPACING['2'],
    md: MJ_SPACING['3'],
    lg: MJ_SPACING['4'],
    xl: MJ_SPACING['5'],
    xxl: MJ_SPACING['6'],
    xxxl: MJ_SPACING['6'] + MJ_SPACING['2'],
} as const;

/** Corner-radius scale in px derived from `MJ_RADII`. */
export const Radius = {
    /** `--mj-radius-sm` */
    sm: MJ_RADII.sm,
    /** `--mj-radius-md` */
    md: MJ_RADII.md,
    /** `--mj-radius-lg` */
    lg: MJ_RADII.lg,
    /** `--mj-radius-xl` */
    xl: MJ_RADII.lg + MJ_SPACING['1'],
    /** `--mj-radius-2xl` */
    xxl: MJ_RADII.lg * 2,
    /** The composer's own rounding — `--mj-radius-lg`, matching the web's message box. */
    composer: MJ_RADII.lg,
    /** `--mj-radius-full` */
    pill: MJ_RADII.pill,
} as const;

/**
 * Typography tokens derived from `MJ_TYPOGRAPHY`: font sizes (`caption`…`display`, in px) and
 * font-weight strings (`regular`…`bold`) usable directly as RN `fontWeight` values.
 */
export const Type = {
    /** `--mj-text-xs` */
    caption: MJ_TYPOGRAPHY.sizes.xs,
    /** `--mj-text-sm` */
    small: MJ_TYPOGRAPHY.sizes.sm,
    /** `--mj-text-base` */
    body: MJ_TYPOGRAPHY.sizes.base,
    /** `--mj-text-lg` */
    bodyLarge: MJ_TYPOGRAPHY.sizes.lg,
    /** `--mj-text-xl` */
    title: MJ_TYPOGRAPHY.sizes.xl,
    /** `--mj-text-2xl` */
    heading: MJ_TYPOGRAPHY.sizes['2xl'],
    /** `--mj-text-3xl` */
    display: MJ_TYPOGRAPHY.sizes['3xl'],

    // Weights
    regular: '400',
    medium: MJ_TYPOGRAPHY.fontWeights.medium,
    semibold: MJ_TYPOGRAPHY.fontWeights.semibold,
    bold: MJ_TYPOGRAPHY.fontWeights.bold,
} as const;

/** Control height tokens derived from `MJ_CONTROL_HEIGHTS` (mobile coarse-pointer >= 44px). */
export const ControlHeights = {
    Coarse: {
        xs: MJ_CONTROL_HEIGHTS.coarse.xs,
        sm: MJ_CONTROL_HEIGHTS.coarse.sm,
        md: MJ_CONTROL_HEIGHTS.coarse.md,
        lg: MJ_CONTROL_HEIGHTS.coarse.lg,
    },
    Desktop: {
        xs: MJ_CONTROL_HEIGHTS.desktop.xs,
        sm: MJ_CONTROL_HEIGHTS.desktop.sm,
        md: MJ_CONTROL_HEIGHTS.desktop.md,
        lg: MJ_CONTROL_HEIGHTS.desktop.lg,
    },
} as const;

/** Icon size tokens derived from `MJ_ICON_SIZES`. */
export const IconSizes = {
    xs: MJ_ICON_SIZES.xs,
    sm: MJ_ICON_SIZES.sm,
    md: MJ_ICON_SIZES.md,
    lg: MJ_ICON_SIZES.lg,
    xl: MJ_ICON_SIZES.xl,
} as const;

/**
 * Elevation presets (iOS shadow* props + Android `elevation`) at three depths:
 * `card` (subtle), `cardLarge` (modals/inputs), and `fab` (floating action button).
 */
export const Shadow = {
    card: {
        shadowColor: '#071927',
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.04,
        shadowRadius: 8,
        elevation: 2,
    },
    cardLarge: {
        shadowColor: '#071927',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.06,
        shadowRadius: 20,
        elevation: 4,
    },
    fab: {
        shadowColor: '#071927',
        shadowOffset: { width: 0, height: 12 },
        shadowOpacity: 0.30,
        shadowRadius: 28,
        elevation: 12,
    },
} as const;

/**
 * Stable color resolver for an agent. Falls back to a neutral slate
 * when no specific mapping is registered.
 */
export function ColorForAgent(agentName: string | undefined | null): string {
    if (!agentName) return Colors.agentFallback;
    const key = agentName.trim().toLowerCase();
    if (key.includes('skip')) return Colors.agentSkip;
    if (key.includes('research')) return Colors.agentResearch;
    if (key.includes('analyst')) return Colors.agentAnalyst;
    if (key.includes('forecast')) return Colors.agentForecaster;
    if (key.includes('email')) return Colors.agentEmailDrafter;
    return Colors.agentFallback;
}

/** @deprecated Use {@link ColorForAgent}. */
export function colorForAgent(agentName: string | undefined | null): string {
    return ColorForAgent(agentName);
}
