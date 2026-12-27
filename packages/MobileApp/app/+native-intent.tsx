import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import { LoadHostedMobileResources } from '@/host/registry';
import { RedirectPluginNativeIntentPath } from '@/navigation/plugin-deep-link-matcher';

/**
 * Expo Router `+native-intent` hook intercepting OS custom-scheme and Universal Link
 * deep links (e.g. `memberjunction://inbox/<key>`, `memberjunction://approval/<id>`,
 * `morecheese://events/session/<id>`) and rewriting enabled plugin URLs to valid
 * Expo Router routes before route resolution runs.
 */
// case-violation-ok-legacy-back-compat: Expo Router +native-intent framework export name
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
    LoadHostedMobileResources();
    const stampedBrand = ReadExpoStampedMobileBrandConfig();
    return RedirectPluginNativeIntentPath(path, stampedBrand.Capabilities.EnabledModules ?? null, initial);
}
