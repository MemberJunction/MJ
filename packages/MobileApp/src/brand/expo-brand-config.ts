/**
 * @fileoverview Thin Expo Constants adapter that reads `expoConfig.extra.mjBrand`
 * (populated by `app.config.ts` from `brand-stamped.json`) for runtime mobile boot.
 */

import Constants from 'expo-constants';
import { ReadStampedMobileBrandConfig, type StampedMobileBrandConfig } from '@/brand/runtime-brand-hydration';

/** Reads the stamped mobile brand fallback from `Constants.expoConfig.extra.mjBrand`. */
export function ReadExpoStampedMobileBrandConfig(): StampedMobileBrandConfig {
    const extra = Constants?.expoConfig?.extra as Record<string, unknown> | undefined;
    return ReadStampedMobileBrandConfig(extra?.['mjBrand']);
}
