/**
 * @fileoverview Shared MobileApp brand logo badge rendering a custom tenant logo URL,
 * white-label brand monogram, or the official MemberJunction bowtie/infinity SVG mark
 * (matching `packages/MJExplorer/src/favicon.svg` and DesktopApp `#8651`).
 */

import { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { GetActiveMobileTheme, UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Shadow, type MobileColorPalette } from '@/theme/tokens';

/** Official MemberJunction bowtie/infinity SVG viewBox (sourced from `packages/MJExplorer/src/favicon.svg`). */
export const MJ_BOWTIE_VIEWBOX = '0 0 230 230';

/**
 * Official two-path MemberJunction bowtie/infinity geometry with the source `favicon.svg`
 * translations (`47.5625, 61.875` and `150, 120`) pre-applied into absolute coordinates
 * so `react-native-svg` renders identically across iOS, Android, Web, and unit-test mocks
 * without requiring `<G>` or SVG `transform` parsing.
 */
export const MJ_BOWTIE_PATHS: readonly [string, string] = [
    'M47.5625 61.875 C48.7595 62.543 49.9565 63.211 51.1545 63.879 C59.7965 68.712 68.3545 73.68 76.8895 78.699 C84.8225 83.351 92.8315 87.855 100.8745 92.313 C101.4725 92.644 102.0695 92.975 102.6845 93.316 C108.7965 96.745 108.7965 96.745 115.0005 100 C117.2715 99.035 117.2715 99.035 119.8205 97.527 C120.8175 96.965 121.8155 96.402 122.8435 95.823 C123.9265 95.2 125.0095 94.578 126.1245 93.937 C127.2475 93.301 128.3705 92.664 129.5275 92.008 C137.9975 87.197 146.4025 82.276 154.8015 77.344 C165.8045 70.902 176.9565 64.732 188.1285 58.589 C189.9725 57.569 191.8105 56.537 193.6415 55.493 C194.4315 55.043 195.2215 54.593 196.0355 54.129 C196.7105 53.739 197.3865 53.349 198.0825 52.948 C204.0105 50.019 210.5985 50.199 216.7505 52.25 C223.2005 55.723 226.4775 59.163 229.0005 66 C229.5135 69.134 229.5085 72.183 229.4545 75.354 C229.4545 76.252 229.4555 77.151 229.4555 78.076 C229.4535 81.02 229.4225 83.963 229.3905 86.906 C229.3835 88.957 229.3775 91.009 229.3735 93.06 C229.3585 98.439 229.3195 103.818 229.2745 109.197 C229.2335 114.694 229.2155 120.191 229.1955 125.687 C229.1525 136.459 229.0845 147.229 229.0005 158 C226.1355 156.614 223.2915 155.201 220.4635 153.742 C218.2065 152.607 215.9115 151.546 213.5805 150.575 C210.1905 149.002 207.6825 147.611 205.0005 145 C203.3035 139.957 203.4555 135.119 203.6095 129.879 C203.6095 128.409 203.6035 126.939 203.5935 125.47 C203.5805 121.62 203.6385 117.774 203.7125 113.924 C203.7755 109.989 203.7695 106.055 203.7695 102.119 C203.7795 94.411 203.8655 86.707 204.0005 79 C200.0475 81.21 196.0965 83.421 192.1445 85.633 C191.0385 86.251 189.9325 86.87 188.7935 87.507 C179.4575 92.732 170.1635 98.026 160.8835 103.347 C155.2995 106.548 149.7125 109.743 144.1245 112.937 C143.5275 113.279 142.9295 113.621 142.3135 113.973 C134.3885 118.504 126.4515 123.015 118.5005 127.5 C110.0895 132.245 101.6955 137.019 93.3125 141.813 C92.7285 142.146 92.1435 142.48 91.5415 142.825 C85.5495 146.25 79.5585 149.678 73.5735 153.116 C61.9285 159.805 50.2695 166.469 38.5005 172.937 C37.5925 173.44 36.6845 173.942 35.7485 174.46 C34.9135 174.915 34.0785 175.371 33.2185 175.84 C32.4965 176.235 31.7735 176.631 31.0295 177.039 C25.2935 179.756 18.9605 179.824 12.9375 178 C8.1645 176.025 4.6815 172.366 2.0005 168 C2.0005 166.68 2.0005 165.36 2.0005 164 C2.5405 163.71 3.0815 163.42 3.6385 163.121 C15.4405 156.772 27.1065 150.238 38.6555 143.441 C47.5455 138.225 56.5375 133.208 65.5655 128.237 C71.9895 124.695 78.3395 121.061 84.6275 117.283 C87.0005 116 87.0005 116 89.0005 116 C89.0005 115.34 89.0005 114.68 89.0005 114 C88.2665 113.718 87.5335 113.436 86.7785 113.146 C84.2645 112.109 81.9305 110.968 79.5425 109.672 C78.2625 108.977 78.2625 108.977 76.9575 108.269 C76.0435 107.767 75.1295 107.266 74.1875 106.75 C73.2285 106.226 72.2695 105.701 71.2815 105.161 C62.0395 100.077 52.9325 94.772 43.8435 89.422 C39.4595 86.843 35.0535 84.306 30.6345 81.786 C29.6725 81.237 29.6725 81.237 28.6915 80.677 C27.1275 79.784 25.5635 78.892 24.0005 78 C24.0375 78.817 24.0755 79.634 24.1145 80.476 C24.4565 88.213 24.7145 95.946 24.8805 103.689 C24.9695 107.669 25.0885 111.643 25.2825 115.62 C26.5025 141.336 26.5025 141.336 22.3575 147.405 C18.4145 150.985 14.0455 152.871 8.9815 154.365 C6.4035 155.191 4.2805 156.563 2.0005 158 C1.3405 158 0.6805 158 0.0005 158 C-0.0925 146.421 -0.1635 134.842 -0.2075 123.263 C-0.2285 117.885 -0.2565 112.508 -0.3015 107.131 C-0.3455 101.937 -0.3695 96.744 -0.3795 91.55 C-0.3865 89.573 -0.4015 87.596 -0.4225 85.619 C-0.4525 82.84 -0.4555 80.062 -0.4545 77.283 C-0.4685 76.474 -0.4825 75.665 -0.4975 74.831 C-0.4505 68.223 1.1715 62.071 5.7395 57.111 C19.6675 44.409 33.7455 54.128 47.5625 61.875 Z',
    'M150 120 C152.051 120.961 152.051 120.961 154.098 122.16 C155.278 122.843 155.278 122.843 156.481 123.541 C157.333 124.043 158.185 124.545 159.062 125.062 C160.954 126.16 162.846 127.258 164.738 128.355 C166.255 129.24 166.255 129.24 167.803 130.142 C172.848 133.074 177.913 135.969 182.979 138.863 C184.753 139.877 186.525 140.892 188.297 141.907 C194.243 145.311 200.205 148.681 206.203 151.992 C207.347 152.625 208.491 153.258 209.669 153.911 C211.837 155.108 214.008 156.299 216.183 157.484 C217.154 158.02 218.125 158.557 219.125 159.109 C219.973 159.573 220.821 160.037 221.695 160.515 C224.149 162.096 226.015 163.87 228 166 C224.984 171.808 222.395 175.457 216.25 178.25 C204.159 181.04 194.857 175.778 184.625 169.75 C182.781 168.681 180.938 167.612 179.094 166.543 C178.114 165.972 177.134 165.402 176.125 164.814 C171.068 161.878 165.989 158.98 160.91 156.082 C159.13 155.065 157.35 154.048 155.57 153.03 C144.402 146.648 133.206 140.315 122 134 C122 133.34 122 132.68 122 132 C125.716 129.789 129.449 127.61 133.188 125.438 C134.243 124.809 135.298 124.181 136.385 123.533 C137.917 122.649 137.917 122.649 139.48 121.746 C140.418 121.196 141.355 120.646 142.321 120.08 C145.482 118.806 146.804 118.931 150 120 Z',
];

const DEFAULT_BADGE_SIZE = 80; // Matches login hero badge dimensions (80x80)
const DEFAULT_BADGE_RADIUS = 22; // Matches login hero rounded-square corner radius
const DEFAULT_ICON_SIZE = 54; // Scales bowtie SVG cleanly inside the 80x80 badge
const DEFAULT_MJ_SLUGS = new Set<string>(['memberjunction', 'mj-mobile']);

/** Props accepted by {@link MemberJunctionBowtieLogo}. */
export interface MemberJunctionBowtieLogoProps {
    readonly Size?: number;
    readonly Color?: string;
    readonly TestId?: string;
}

/** Props accepted by {@link MobileBrandLogo}. */
export interface MobileBrandLogoProps {
    readonly LogoUrl?: string | null;
    readonly BrandDisplayName: string;
    readonly BrandSlug?: string | null;
    readonly Size?: number;
    readonly BorderRadius?: number;
    readonly IconSize?: number;
    readonly Style?: StyleProp<ViewStyle>;
    readonly TestId?: string;
}

/**
 * Returns `true` when the active brand is a non-MemberJunction white-label tenant so
 * offline/fallback rendering never leaks the MemberJunction bowtie into branded builds.
 * When `brandSlug` is empty or the brand-neutral default (`'mj-mobile'` / `'memberjunction'`),
 * falls through to inspect `brandDisplayName` so tenants that only configure a display name
 * still render their own monogram rather than the MemberJunction bowtie.
 */
export function IsCustomMobileBrand(
    brandSlug?: string | null,
    brandDisplayName?: string | null,
): boolean {
    const slug = brandSlug?.trim().toLowerCase() ?? '';
    if (slug.length > 0 && !DEFAULT_MJ_SLUGS.has(slug)) {
        return true;
    }
    const name = brandDisplayName?.trim().toLowerCase() ?? '';
    if (name.length === 0) {
        return false;
    }
    return !name.includes('memberjunction');
}

/**
 * Computes a crisp 1-2 character uppercase monogram for white-label brands that do not
 * have a loaded remote logo URL.
 */
export function ComputeMobileBrandMonogram(displayName?: string | null): string {
    const words = (displayName ?? '')
        .trim()
        .split(/\s+/)
        .filter((word) => word.length > 0);
    if (words.length === 0) {
        return 'W';
    }
    if (words.length === 1) {
        return words[0]!.slice(0, 2).toUpperCase();
    }
    return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
}

/** Renders the official MemberJunction bowtie/infinity brand mark as a crisp `react-native-svg` vector. */
export function MemberJunctionBowtieLogo({
    Size = DEFAULT_ICON_SIZE,
    Color,
    TestId = 'mj-bowtie-logo',
}: MemberJunctionBowtieLogoProps): React.ReactElement {
    const resolvedColor = Color ?? GetActiveMobileTheme().Colors.inverse;
    return (
        <Svg
            width={Size}
            height={Size}
            viewBox={MJ_BOWTIE_VIEWBOX}
            testID={TestId}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
        >
            <Path d={MJ_BOWTIE_PATHS[0]} fill={resolvedColor} />
            <Path d={MJ_BOWTIE_PATHS[1]} fill={resolvedColor} />
        </Svg>
    );
}

/**
 * Shared MobileApp brand logo badge.
 * - Renders `LogoUrl` when provided and loaded cleanly (with `onError` fallback).
 * - Renders a concise monogram for white-label tenants without a remote logo (zero MJ brand leak).
 * - Renders the authentic MemberJunction bowtie/infinity SVG mark for MemberJunction branding.
 */
export function MobileBrandLogo({
    LogoUrl,
    BrandDisplayName,
    BrandSlug,
    Size = DEFAULT_BADGE_SIZE,
    BorderRadius = DEFAULT_BADGE_RADIUS,
    IconSize,
    Style,
    TestId = 'mobile-brand-logo',
}: MobileBrandLogoProps): React.ReactElement {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [logoFailed, setLogoFailed] = useState(false);

    useEffect(() => {
        setLogoFailed(false);
    }, [LogoUrl]);

    const resolvedIconSize = IconSize ?? Math.round(Size * 0.675);
    const hasCustomLogo = Boolean(LogoUrl && !logoFailed);
    const isCustomBrand = IsCustomMobileBrand(BrandSlug, BrandDisplayName);
    const monogramFontSize = Math.max(14, Math.round(Size * 0.4));

    return (
        <View
            testID={TestId}
            accessibilityLabel={BrandDisplayName}
            style={[
                styles.badge,
                { width: Size, height: Size, borderRadius: BorderRadius },
                hasCustomLogo && styles.badgeWithCustomLogo,
                Style,
            ]}
        >
            <View style={[styles.badgeInner, { borderRadius: BorderRadius }]}>
                {hasCustomLogo && LogoUrl ? (
                    <Image
                        testID="mobile-brand-custom-logo"
                        source={{ uri: LogoUrl }}
                        style={{ width: resolvedIconSize, height: resolvedIconSize }}
                        resizeMode="contain"
                        onError={() => setLogoFailed(true)}
                    />
                ) : isCustomBrand ? (
                    <Text
                        testID="mobile-brand-monogram"
                        style={[styles.monogram, { fontSize: monogramFontSize }]}
                    >
                        {ComputeMobileBrandMonogram(BrandDisplayName)}
                    </Text>
                ) : (
                    <MemberJunctionBowtieLogo Size={resolvedIconSize} Color={Colors.inverse} />
                )}
            </View>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        badge: {
            backgroundColor: Colors.brand,
            alignItems: 'center',
            justifyContent: 'center',
            ...Shadow.cardLarge,
        },
        badgeInner: {
            width: '100%',
            height: '100%',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
        },
        badgeWithCustomLogo: {
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        monogram: {
            color: Colors.inverse,
            fontWeight: '800',
            letterSpacing: -0.8,
        },
    });
