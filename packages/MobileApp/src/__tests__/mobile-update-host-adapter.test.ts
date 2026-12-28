import { describe, expect, it, vi } from 'vitest';
import {
    IsUpdateHostAdapter,
    ValidateUpdateTransition,
    type UpdateStateSnapshot,
} from '@memberjunction/interactive-component-types';

vi.mock('expo-updates', () => ({
    isEnabled: true,
    checkForUpdateAsync: vi.fn(async () => ({ isAvailable: false })),
    fetchUpdateAsync: vi.fn(async () => ({ isNew: false })),
    reloadAsync: vi.fn(async () => undefined),
}));

vi.mock('expo-constants', () => ({
    default: { expoConfig: { version: '1.2.0' } },
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('@/components/Icon', () => ({
    Icons: new Proxy({}, { get: () => () => null }),
}));

import {
    CompareSemVer,
    IsVersionBelowMinimum,
    MobileUpdateHostAdapter,
    ParseSemVer,
    ResolveDefaultMobileStoreUrl,
    UpdateBannerController,
    type ExpoUpdatesClient,
} from '@/updates';

describe('P18 MobileUpdateHostAdapter & One-Tap Update Banner Controller (AC-MOB-5)', () => {
    it('evaluates SemVer 2.0.0 including prerelease identifiers for minSupportedClientVersion checks', () => {
        expect(ParseSemVer('v6.3.0-edge.2')).toEqual({
            Major: 6,
            Minor: 3,
            Patch: 0,
            Prerelease: ['edge', 2],
        });
        expect(CompareSemVer('6.3.0-edge.2', '6.3.0-edge.10')).toBe(-1);
        expect(CompareSemVer('6.3.0-edge.2', '6.3.0')).toBe(-1);
        expect(CompareSemVer('1.2.0', '1.2.0')).toBe(0);
        expect(CompareSemVer('1.3.0', '1.2.9')).toBe(1);

        expect(IsVersionBelowMinimum('1.1.9', '1.2.0')).toBe(true);
        expect(IsVersionBelowMinimum('1.2.0', '1.2.0')).toBe(false);
        expect(IsVersionBelowMinimum('6.3.0-edge.2', '6.3.0')).toBe(true);
    });

    it('conforms to UpdateHostAdapter and transitions cleanly through idle -> checking -> downloading -> ready-to-apply -> idle', async () => {
        const checkFn = vi.fn(async () => ({
            isAvailable: true,
            manifest: {
                id: 'upd-2026-11',
                extra: { expoClient: { version: '1.2.1' } },
            },
        }));
        const fetchFn = vi.fn(async () => ({
            isNew: true,
            manifest: {
                id: 'upd-2026-11',
                extra: { expoClient: { version: '1.2.1' } },
            },
        }));
        const reloadFn = vi.fn(async () => undefined);

        const mockClient: ExpoUpdatesClient = {
            IsEnabled: true,
            CheckForUpdateAsync: checkFn,
            FetchUpdateAsync: fetchFn,
            ReloadAsync: reloadFn,
        };

        const adapter = new MobileUpdateHostAdapter({
            CurrentVersion: '1.2.0',
            ExpoUpdates: mockClient,
            NowIso: () => '2026-11-29T10:00:00.000Z',
        });

        expect(IsUpdateHostAdapter(adapter)).toBe(true);
        expect(adapter.ToUpdateHostAdapter()).toBe(adapter);
        expect(adapter.platform).toBe('mobile');
        expect(adapter.CurrentSnapshot.status).toBe('idle');

        const observed: UpdateStateSnapshot[] = [adapter.CurrentSnapshot];
        const unsub = adapter.subscribe((snap) => observed.push(snap));

        const result = await adapter.checkForUpdates();
        expect(result.status).toBe('ready-to-apply');
        expect(result.targetVersion).toBe('1.2.1');
        expect(result.downloadProgress).toBe(100);
        expect(checkFn).toHaveBeenCalledTimes(1);
        expect(fetchFn).toHaveBeenCalledTimes(1);

        // Apply staged OTA update -> invokes Updates.reloadAsync() and resets to idle
        await adapter.applyUpdate();
        expect(reloadFn).toHaveBeenCalledTimes(1);
        expect(adapter.CurrentSnapshot.status).toBe('idle');
        expect(adapter.CurrentSnapshot.currentVersion).toBe('1.2.1');

        // Verify every observed snapshot transition satisfies Wave S0 ValidateUpdateTransition
        for (let i = 1; i < observed.length; i++) {
            const check = ValidateUpdateTransition(observed[i - 1], observed[i]);
            expect(check.valid, check.errors.join('; ')).toBe(true);
        }

        // Unsubscribe is idempotent
        unsub();
        unsub();
    });

    it('coalesces concurrent checkForUpdates calls (singleflight) and recovers cleanly on network failure', async () => {
        let resolveCheck: ((val: { isAvailable: boolean }) => void) | undefined;
        const checkFn = vi.fn(
            () =>
                new Promise<{ isAvailable: boolean }>((resolve) => {
                    resolveCheck = resolve;
                }),
        );
        const adapter = new MobileUpdateHostAdapter({
            CurrentVersion: '1.0.0',
            ExpoUpdates: {
                IsEnabled: true,
                CheckForUpdateAsync: checkFn,
                FetchUpdateAsync: vi.fn(async () => ({ isNew: false })),
                ReloadAsync: vi.fn(async () => undefined),
            },
            NowIso: () => '2026-11-29T10:05:00.000Z',
        });

        const p1 = adapter.checkForUpdates();
        const p2 = adapter.checkForUpdates();
        expect(checkFn).toHaveBeenCalledTimes(1);
        resolveCheck?.({ isAvailable: false });
        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1.status).toBe('idle');
        expect(r2.status).toBe('idle');

        // Failure recovers to idle with typed UpdateErrorDescriptor
        const failingAdapter = new MobileUpdateHostAdapter({
            CurrentVersion: '1.0.0',
            ExpoUpdates: {
                IsEnabled: true,
                CheckForUpdateAsync: async () => {
                    throw new Error('Network offline while contacting update server');
                },
                FetchUpdateAsync: async () => ({ isNew: false }),
                ReloadAsync: async () => undefined,
            },
            NowIso: () => '2026-11-29T10:06:00.000Z',
        });

        const failedSnap = await failingAdapter.checkForUpdates();
        expect(failedSnap.status).toBe('idle');
        expect(failedSnap.error?.code).toBe('network-offline');
        expect(failedSnap.error?.recoverable).toBe(true);
    });

    it('enforces minSupportedClientVersion -> store-upgrade-required and drives non-dismissible vs dismissible banner UX', async () => {
        const openUrl = vi.fn(async () => undefined);
        const fetchFn = vi.fn(async () => ({ isNew: true }));
        const reloadFn = vi.fn(async () => undefined);

        const adapter = new MobileUpdateHostAdapter({
            CurrentVersion: '1.1.0',
            MinSupportedClientVersion: '1.2.0',
            StoreUpgradeUrl: 'https://apps.apple.com/app/id123456',
            OpenUrl: openUrl,
            ExpoUpdates: {
                IsEnabled: true,
                CheckForUpdateAsync: async () => ({ isAvailable: true }),
                FetchUpdateAsync: fetchFn,
                ReloadAsync: reloadFn,
            },
        });

        const controller = new UpdateBannerController(adapter, adapter.CurrentSnapshot);
        expect(adapter.CurrentSnapshot.status).toBe('store-upgrade-required');
        expect(controller.GetPresentation()).toMatchObject({
            Visible: true,
            Mode: 'store-gate',
            ActionLabel: 'Update Now',
            CanDismiss: false,
        });

        // Dismissal is a strict no-op during store-upgrade-required
        controller.Dismiss();
        expect(controller.GetPresentation().Visible).toBe(true);

        // Checking for updates must NOT download/reload OTA when binary upgrade is required
        const snap = await controller.CheckForUpdates();
        expect(snap.status).toBe('store-upgrade-required');
        expect(fetchFn).not.toHaveBeenCalled();

        await controller.TapApply();
        expect(openUrl).toHaveBeenCalledWith('https://apps.apple.com/app/id123456');
        expect(reloadFn).not.toHaveBeenCalled();
        controller.Dispose();

        // Separate controller test for ready-to-apply dismissible pill UX
        const otaAdapter = new MobileUpdateHostAdapter({
            CurrentVersion: '1.2.0',
            ExpoUpdates: {
                IsEnabled: true,
                CheckForUpdateAsync: async () => ({
                    isAvailable: true,
                    manifest: { extra: { expoClient: { version: '1.2.2' } } },
                }),
                FetchUpdateAsync: async () => ({
                    isNew: true,
                    manifest: { extra: { expoClient: { version: '1.2.2' } } },
                }),
                ReloadAsync: reloadFn,
            },
        });
        const pillController = new UpdateBannerController(otaAdapter, otaAdapter.CurrentSnapshot);
        expect(pillController.GetPresentation().Visible).toBe(false);

        await pillController.CheckForUpdates();
        expect(pillController.GetPresentation()).toMatchObject({
            Visible: true,
            Mode: 'ready-pill',
            ActionLabel: 'Reload',
            CanDismiss: true,
        });

        pillController.Dismiss();
        expect(pillController.GetPresentation().Visible).toBe(false);

        // Escalating to store-upgrade-required overrides prior optional dismissal
        otaAdapter.SetMinSupportedClientVersion('1.3.0');
        expect(pillController.GetPresentation()).toMatchObject({
            Visible: true,
            Mode: 'store-gate',
            CanDismiss: false,
        });
        pillController.Dispose();
    });

    it('derives branded iOS App Store & Android Play Store URLs without hardcoded id0 or org.memberjunction.mobile fallbacks', async () => {
        expect(
            ResolveDefaultMobileStoreUrl('ios', {
                IosAppStoreId: '6501234567',
                AndroidPackage: 'org.acmeassoc.members',
            }),
        ).toBe('itms-apps://itunes.apple.com/app/id6501234567');

        expect(
            ResolveDefaultMobileStoreUrl('android', {
                IosAppStoreId: '6501234567',
                AndroidPackage: 'org.acmeassoc.members',
            }),
        ).toBe('market://details?id=org.acmeassoc.members');

        // Missing or placeholder id0 omits broken URL instead of returning id0
        expect(ResolveDefaultMobileStoreUrl('ios', { IosAppStoreId: '0' })).toBe('');
        expect(ResolveDefaultMobileStoreUrl('ios', { IosAppStoreId: null })).toBe('');
        expect(ResolveDefaultMobileStoreUrl('android', { AndroidPackage: '' })).toBe('');

        // Adapter without configured store URL emits a clean error instead of calling Linking.openURL with id0
        const openUrl = vi.fn(async () => undefined);
        const unconfiguredAdapter = new MobileUpdateHostAdapter({
            CurrentVersion: '1.0.0',
            MinSupportedClientVersion: '2.0.0',
            OpenUrl: openUrl,
        });
        expect(unconfiguredAdapter.StoreUpgradeUrl).toBe('');
        expect(unconfiguredAdapter.StoreUpgradeUrl).not.toContain('id0');
        await unconfiguredAdapter.applyUpdate();
        expect(openUrl).not.toHaveBeenCalled();
        expect(unconfiguredAdapter.CurrentSnapshot.error?.code).toBe('apply-failed');
    });
});
