/**
 * Pure L0 Brand Kit application policy resolver for Media productions (Image, Video, Audio).
 *
 * Enforces Blueprint Decision D4:
 * - Pinned `BrandKitID` found in active kits → `{ Mode: 'pinned', BrandKit }`
 * - Exactly 1 active Brand Kit → `{ Mode: 'auto-applied', BrandKit: active[0] }`
 * - >1 active Brand Kits and none pinned → `{ Mode: 'selection-required', Candidates: active }` (never guess silently)
 * - 0 active Brand Kits → `{ Mode: 'neutral-fallback', Theme: NEUTRAL_EDITORIAL_BRAND_THEME, Notice }` (WCAG AA verified)
 */

import {
  ComputeWcagContrastRatio,
  DeriveThemeFromBrandKit,
  type BrandKitThemeBindingOptions,
  type BrandKitThemeInput,
  type DerivedBrandKitTheme,
} from '../brand/brand-kit-theme.js';
import { NormalizeUuid, UuidsEqual } from '../common/uuid.js';

/** Minimum WCAG 2.1 AA contrast ratio for normal-size text (4.5:1). */
export const WCAG_AA_NORMAL_TEXT_MIN_CONTRAST = 4.5; // WCAG 2.1 Level AA normal text threshold

/**
 * Brand Kit candidate accepted by {@link ResolveMediaBrandKitPolicy}.
 * Structurally satisfied by `BrandKitThemeInput` and `ResolvedBrandKit` from `@memberjunction/core-entities`.
 */
export interface MediaBrandKitCandidate extends BrandKitThemeInput {
  /** Optional status string (non-`'Active'` candidates are excluded when present). */
  Status?: string | null;
  /** Optional explicit active flag (`false` excludes the candidate). */
  IsActive?: boolean | null;
}

/**
 * WCAG 2.1 AA contrast-verified neutral editorial theme applied when zero active Brand Kits exist.
 *
 * Contrast ratios against `#ffffff` / `#f8fafc`:
 * - Text (`#0f172a`): 17.85:1 / 17.07:1 (AAA)
 * - Muted (`#475569`): 7.58:1 / 7.25:1 (AAA)
 * - Primary (`#1e3a8a`): 10.35:1 / 9.90:1 (AAA)
 * - Accent (`#0f766e`): 5.47:1 / 5.23:1 (AA+)
 */
export const NEUTRAL_EDITORIAL_BRAND_THEME: Readonly<DerivedBrandKitTheme> = Object.freeze({
  ThemeID: 'neutral-editorial-fallback',
  Name: 'Neutral Editorial (WCAG AA)',
  PrimaryColor: '#1e3a8a',
  AccentColor: '#0f766e',
  BackgroundColor: '#ffffff',
  SurfaceColor: '#f8fafc',
  TextColor: '#0f172a',
  MutedTextColor: '#475569',
  HeadingFont: 'Inter, system-ui, sans-serif',
  BodyFont: 'Inter, system-ui, sans-serif',
  BrandSeedSource: 'Neutral Editorial Fallback (WCAG AA)',
  SecondaryGradientColor: '#f1f5f9',
  BackgroundStyle: 'accent-strip',
  CardRadiusPx: 12,
  CardElevation: 'soft',
});

/** Visible notice surfaced to users when zero active Brand Kits exist. */
export const NEUTRAL_EDITORIAL_FALLBACK_NOTICE =
  'No active Brand Kit is configured. Using the WCAG AA Neutral Editorial fallback theme until a Brand Kit is activated.';

/** Discriminated resolution returned by {@link ResolveMediaBrandKitPolicy}. */
export type MediaBrandKitPolicyResult<T extends MediaBrandKitCandidate = MediaBrandKitCandidate> =
  | {
      Mode: 'pinned';
      BrandKit: T;
      DerivedTheme: DerivedBrandKitTheme;
    }
  | {
      Mode: 'auto-applied';
      BrandKit: T;
      DerivedTheme: DerivedBrandKitTheme;
      PinnedNotFoundID?: string;
    }
  | {
      Mode: 'selection-required';
      Candidates: T[];
      Notice: string;
      PinnedNotFoundID?: string;
    }
  | {
      Mode: 'neutral-fallback';
      Theme: Readonly<DerivedBrandKitTheme>;
      Notice: string;
      PinnedNotFoundID?: string;
    };

/** Detailed WCAG AA contrast verification report for a {@link DerivedBrandKitTheme}. */
export interface ThemeWcagVerificationResult {
  Passed: boolean;
  TextOnBackground: number | null;
  TextOnSurface: number | null;
  MutedOnBackground: number | null;
  MutedOnSurface: number | null;
  PrimaryOnBackground: number | null;
  AccentOnBackground: number | null;
}

function isCandidateActive(candidate: MediaBrandKitCandidate | null | undefined): candidate is MediaBrandKitCandidate {
  if (!candidate || !candidate.BrandKit || typeof candidate.BrandKit.ID !== 'string' || !candidate.BrandKit.ID.trim()) {
    return false;
  }
  if (candidate.IsActive === false) {
    return false;
  }
  if (typeof candidate.Status === 'string' && candidate.Status.trim().length > 0) {
    return candidate.Status.trim().toLowerCase() === 'active';
  }
  return true;
}

function filterAndDeduplicateActiveKits<T extends MediaBrandKitCandidate>(
  candidates: ReadonlyArray<T>,
): T[] {
  const seen = new Set<string>();
  const active: T[] = [];
  for (const item of candidates) {
    if (!isCandidateActive(item)) {
      continue;
    }
    const normalizedId = NormalizeUuid(item.BrandKit.ID);
    if (!normalizedId || seen.has(normalizedId)) {
      continue;
    }
    seen.add(normalizedId);
    active.push(item);
  }
  return active;
}

/**
 * Resolves the Brand Kit application policy for an Image, Video, or Audio production:
 * 1. If `pinnedBrandKitId` is provided and matches an active kit → `{ Mode: 'pinned', BrandKit }`.
 * 2. Else if exactly 1 active Brand Kit exists → `{ Mode: 'auto-applied', BrandKit: active[0] }`.
 * 3. Else if >1 active Brand Kits exist → `{ Mode: 'selection-required', Candidates: active }` (never silently guess).
 * 4. Else (0 active Brand Kits) → `{ Mode: 'neutral-fallback', Theme: NEUTRAL_EDITORIAL_BRAND_THEME, Notice }`.
 */
export function ResolveMediaBrandKitPolicy<T extends MediaBrandKitCandidate = MediaBrandKitCandidate>(
  activeBrandKits: ReadonlyArray<T>,
  pinnedBrandKitId?: string | null,
  themeOptions?: BrandKitThemeBindingOptions,
): MediaBrandKitPolicyResult<T> {
  const active = filterAndDeduplicateActiveKits(activeBrandKits);
  const trimmedPinnedId = typeof pinnedBrandKitId === 'string' ? pinnedBrandKitId.trim() : '';

  if (trimmedPinnedId) {
    const pinnedMatch = active.find((kit) => UuidsEqual(kit.BrandKit.ID, trimmedPinnedId));
    if (pinnedMatch) {
      return {
        Mode: 'pinned',
        BrandKit: pinnedMatch,
        DerivedTheme: DeriveThemeFromBrandKit(pinnedMatch, themeOptions),
      };
    }
  }

  const pinnedNotFound = trimmedPinnedId ? { PinnedNotFoundID: trimmedPinnedId } : {};

  if (active.length === 1) {
    return {
      Mode: 'auto-applied',
      BrandKit: active[0],
      DerivedTheme: DeriveThemeFromBrandKit(active[0], themeOptions),
      ...pinnedNotFound,
    };
  }

  if (active.length > 1) {
    const notice = trimmedPinnedId
      ? `Pinned Brand Kit "${trimmedPinnedId}" is unavailable. Select one of the ${active.length} active Brand Kits before generating.`
      : `${active.length} active Brand Kits are available. Select a Brand Kit before generating.`;
    return {
      Mode: 'selection-required',
      Candidates: active,
      Notice: notice,
      ...pinnedNotFound,
    };
  }

  const fallbackNotice = trimmedPinnedId
    ? `Pinned Brand Kit "${trimmedPinnedId}" is unavailable and no active Brand Kits are configured. Using the WCAG AA Neutral Editorial fallback theme.`
    : NEUTRAL_EDITORIAL_FALLBACK_NOTICE;

  return {
    Mode: 'neutral-fallback',
    Theme: NEUTRAL_EDITORIAL_BRAND_THEME,
    Notice: fallbackNotice,
    ...pinnedNotFound,
  };
}

/**
 * Verifies that all primary foreground/background color pairs on a derived theme meet
 * WCAG 2.1 Level AA normal-text contrast (`>= 4.5:1`).
 */
export function VerifyThemeWcagAA(
  theme: Pick<
    DerivedBrandKitTheme,
    'BackgroundColor' | 'SurfaceColor' | 'TextColor' | 'MutedTextColor' | 'PrimaryColor' | 'AccentColor'
  >,
): ThemeWcagVerificationResult {
  const textOnBackground = ComputeWcagContrastRatio(theme.TextColor, theme.BackgroundColor);
  const textOnSurface = ComputeWcagContrastRatio(theme.TextColor, theme.SurfaceColor);
  const mutedOnBackground = ComputeWcagContrastRatio(theme.MutedTextColor, theme.BackgroundColor);
  const mutedOnSurface = ComputeWcagContrastRatio(theme.MutedTextColor, theme.SurfaceColor);
  const primaryOnBackground = ComputeWcagContrastRatio(theme.PrimaryColor, theme.BackgroundColor);
  const accentOnBackground = ComputeWcagContrastRatio(theme.AccentColor, theme.BackgroundColor);

  const pairs = [
    textOnBackground,
    textOnSurface,
    mutedOnBackground,
    mutedOnSurface,
    primaryOnBackground,
    accentOnBackground,
  ];
  const passed = pairs.every((ratio) => ratio !== null && ratio >= WCAG_AA_NORMAL_TEXT_MIN_CONTRAST);

  return {
    Passed: passed,
    TextOnBackground: textOnBackground,
    TextOnSurface: textOnSurface,
    MutedOnBackground: mutedOnBackground,
    MutedOnSurface: mutedOnSurface,
    PrimaryOnBackground: primaryOnBackground,
    AccentOnBackground: accentOnBackground,
  };
}
